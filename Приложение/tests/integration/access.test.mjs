import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { setEmployeePermissions } from '../../src/server/access/access.mjs';
import { permissionKeys } from '../../public/manager/shared/access-policy.js';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

async function isolated(callback) {
  const schema = `access_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = createPostgresDatabase(database, { searchPath: schema });
  try { await callback(db); }
  finally { await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
}

async function employee(db, label, permissions, state = 'active', configured = permissions) {
  const { lastInsertRowid: employeeId } = await db.prepare("INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES(?,?,'phone','1990-01-01','50','42','test','before','before','before') RETURNING id").run(label, `${label}@example.test`);
  let userId = null;
  if (state !== 'pending_activation') {
    userId = (await db.prepare("INSERT INTO users(login,password_hash,role,status,employee_id,created_at) VALUES(?,'unused','employee','active',?,'before') RETURNING id").run(label, employeeId)).lastInsertRowid;
    await db.prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,permission FROM unnest(?::TEXT[]) AS permission').run(userId, permissions);
  }
  await db.prepare("INSERT INTO work_employee_access(employee_id,user_id,state,permissions,created_at,updated_at) VALUES(?,?,?,?,'before','before')").run(employeeId, userId, state, configured);
  return { employeeId, userId };
}

const effective = async (db, userId) => (await db.prepare('SELECT permission FROM user_permissions WHERE user_id=? ORDER BY permission').all(userId)).map(row => row.permission);
const configured = async (db, employeeId) => (await db.prepare('SELECT permissions FROM work_employee_access WHERE employee_id=?').get(employeeId)).permissions;

async function migrateThrough(db, version) {
  await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)');
  for (const migration of migrations.filter(item => item.version <= version)) {
    await db.exec(migration.sql);
    await db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(migration.version, 'before');
  }
}

test('migration12 сохраняет фактические права, историю и переводит только назначенные объекты', async () => isolated(async db => {
  await migrateThrough(db, 11);
  const manager = await employee(db, 'legacy', ['manage_objects', 'manage_settings']);
  const limited = await employee(db, 'limited', ['employee_cabinet'], 'active', ['manage_objects', 'manage_settings']);
  const pending = await employee(db, 'pending', [], 'pending_activation', ['manage_objects', 'manage_settings']);
  await db.exec("INSERT INTO work_objects(name,address,description,official_name,created_at,updated_at) VALUES('Назначенный','Адрес','Заметка','Договор','before','before'),('Подготовка','','','','before','before')");
  await db.prepare("INSERT INTO work_day_assignments(work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at) VALUES('2026-11-01',?,1,'Исторический сотрудник','Историческое имя','Заказчик',48,135,150,?,'assignment-time','before')").run(manager.employeeId, manager.userId);
  const history = await db.prepare('SELECT * FROM work_day_assignments').get();
  await db.prepare("INSERT INTO audit_log(user_id,event,created_at) VALUES(?,'legacy_event','before')").run(manager.userId);
  await migrateDatabase(db);
  const rights = await effective(db, manager.userId);
  assert.deepEqual(rights, [...permissionKeys.slice(0, 14), 'manage_settings', 'manage_access', 'download_object_documents'].sort());
  assert.deepEqual((await configured(db, manager.employeeId)).sort(), rights);
  assert.deepEqual(await configured(db, limited.employeeId), ['employee_cabinet']);
  assert.deepEqual((await configured(db, pending.employeeId)).sort(), rights);
  assert.equal(rights.includes('manage_objects'), false);
  assert.equal(rights.includes('manage_object_stages'), false, 'Новое право не выдаётся legacy-пользователю автоматически');
  assert.equal(rights.includes('view_object_contact_notes'), false);
  assert.equal(rights.includes('edit_object_contact_notes'), false);
  await assert.rejects(db.prepare("INSERT INTO user_permissions(user_id,permission) VALUES(?,'manage_objects')").run(manager.userId), error => error.code === '23514');
  const production = await db.prepare('SELECT * FROM work_objects WHERE id=1').get();
  assert.equal(production.stage, 'production');
  assert.equal(production.production_version, 1);
  assert.equal(production.release_origin, 'existing_assignment');
  assert.equal(production.released_by, null);
  assert.equal(production.released_at, 'assignment-time');
  assert.equal(production.production_snapshot.description, 'Заметка');
  assert.equal(production.production_snapshot.official_name, 'Договор');
  assert.equal(production.production_snapshot.contact_details, '');
  assert.equal((await db.prepare('SELECT stage FROM work_objects WHERE id=2').get()).stage, 'preparation');
  const migratedHistory = await db.prepare('SELECT * FROM work_day_assignments').get();
  for (const key of Object.keys(history)) assert.deepEqual(migratedHistory[key], history[key], key);
  assert.equal(migratedHistory.cancelled_at, null); assert.equal(migratedHistory.cancelled_by, null); assert.equal(migratedHistory.cancelled_reason, '');
  assert.deepEqual((await db.prepare("SELECT details FROM audit_log WHERE event='legacy_event'").get()).details, {});
  await db.prepare("UPDATE work_objects SET name='Дополнение',version=2 WHERE id=1").run();
  await migrateDatabase(db);
  assert.deepEqual((await db.prepare('SELECT production_snapshot FROM work_objects WHERE id=1').get()).production_snapshot, production.production_snapshot);
  const fresh=await db.prepare("INSERT INTO work_objects(name,created_at,updated_at) VALUES('Новая заявка','now','now') RETURNING stage").get();
  assert.equal(fresh.stage,'request');
  assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations').get()).count, migrations.length);
}));

test('право сдачи документов после обновления получают только выбранные сотрудники', async () => isolated(async db => {
  await migrateThrough(db, 38);
  const manager = await employee(db, 'access-manager', ['manage_access']);
  const active = await employee(db, 'active-worker', ['employee_cabinet']);
  const pending = await employee(db, 'invited-worker', [], 'pending_activation', ['employee_cabinet']);
  await assert.rejects(db.prepare("INSERT INTO user_permissions(user_id,permission) VALUES(?,'submit_object_documents')").run(active.userId), error => error.code === '23514');

  await migrateDatabase(db);
  assert.deepEqual(await effective(db, manager.userId), ['manage_access']);
  assert.deepEqual(await effective(db, active.userId), ['employee_cabinet']);
  assert.deepEqual(await configured(db, active.employeeId), ['employee_cabinet']);
  assert.deepEqual(await configured(db, pending.employeeId), ['employee_cabinet']);
  const rights = ['employee_cabinet', 'submit_object_documents'];
  for (const worker of [active, pending]) {
    await setEmployeePermissions(db, manager.userId, worker.employeeId, rights);
    assert.deepEqual(await configured(db, worker.employeeId), rights);
  }
  assert.deepEqual(await effective(db, active.userId), rights);
  await setEmployeePermissions(db, manager.userId, active.employeeId, ['employee_cabinet']);
  await migrateDatabase(db);
  assert.deepEqual(await effective(db, active.userId), ['employee_cabinet']);
  assert.deepEqual(await configured(db, active.employeeId), ['employee_cabinet']);
  assert.deepEqual(await configured(db, pending.employeeId), rights);
}));

test('обновление разово сохраняет скачивание у прежних обладателей обоих прав просмотра', async () => isolated(async db => {
  await migrateThrough(db, 39);
  const oldDownload = ['view_object_contract', 'view_objects'];
  const newDownload = 'download_object_documents';
  const manager = await employee(db, 'document-manager', ['manage_access']);
  const full = await employee(db, 'document-full', oldDownload, 'active', ['view_objects']);
  const limited = await employee(db, 'document-limited', ['view_objects'], 'active', oldDownload);
  const submitter = await employee(db, 'document-submitter', ['employee_cabinet', 'submit_object_documents']);
  const invitation = await employee(db, 'document-invite-full', [], 'pending_activation', oldDownload);
  const limitedInvitation = await employee(db, 'document-invite-limited', [], 'pending_activation', ['view_object_contract']);
  await assert.rejects(db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES(?,?)').run(full.userId, newDownload), error => error.code === '23514');

  await migrateDatabase(db);
  assert.deepEqual(await effective(db, full.userId), [newDownload, ...oldDownload]);
  assert.deepEqual((await configured(db, full.employeeId)).filter(key => key === newDownload), [newDownload]);
  assert.deepEqual(await effective(db, limited.userId), ['view_objects']);
  assert.deepEqual(await configured(db, limited.employeeId), oldDownload);
  assert.deepEqual(await effective(db, submitter.userId), ['employee_cabinet', 'submit_object_documents']);
  assert.deepEqual((await configured(db, invitation.employeeId)).sort(), [newDownload, ...oldDownload]);
  assert.deepEqual(await configured(db, limitedInvitation.employeeId), ['view_object_contract']);

  const fresh = await employee(db, 'document-fresh', oldDownload);
  await setEmployeePermissions(db, manager.userId, full.employeeId, oldDownload);
  await setEmployeePermissions(db, manager.userId, invitation.employeeId, oldDownload);
  await setEmployeePermissions(db, manager.userId, limitedInvitation.employeeId, [newDownload]);
  await migrateDatabase(db);
  for (const worker of [full, fresh]) {
    assert.deepEqual(await effective(db, worker.userId), oldDownload);
    assert.deepEqual((await configured(db, worker.employeeId)).sort(), oldDownload);
  }
  assert.deepEqual((await configured(db, invitation.employeeId)).sort(), oldDownload);
  assert.deepEqual(await configured(db, limitedInvitation.employeeId), [newDownload]);
}));

test('права меняются атомарно с актуальной авторизацией и защитой последнего управляющего', async () => isolated(async db => {
  await migrateDatabase(db);
  const manager = await employee(db, 'manager', ['manage_access']);
  const worker = await employee(db, 'worker', ['employee_cabinet']);
  await assert.rejects(setEmployeePermissions(db, worker.userId, manager.employeeId, []), error => error.status === 403);
  await assert.rejects(setEmployeePermissions(db, manager.userId, manager.employeeId, []), error => error.status === 409);
  assert.deepEqual(await effective(db, manager.userId), ['manage_access']);
  assert.deepEqual(await setEmployeePermissions(db, manager.userId, worker.employeeId, permissionKeys), { ok: true });
  assert.deepEqual(await effective(db, worker.userId), [...permissionKeys].sort());
  assert.deepEqual(await configured(db, worker.employeeId), permissionKeys);
  await setEmployeePermissions(db, manager.userId, worker.employeeId, ['view_objects']);
  assert.deepEqual(await effective(db, worker.userId), ['view_objects']);
  await assert.rejects(setEmployeePermissions(db, worker.userId, manager.employeeId, []), error => error.status === 403);
  await assert.rejects(setEmployeePermissions(db, manager.userId, worker.employeeId, ['edit_object_prices']), error => error.status === 400);
  assert.deepEqual(await effective(db, worker.userId), ['view_objects']);
  const pending = await employee(db, 'pending2', [], 'pending_activation', []);
  await setEmployeePermissions(db, manager.userId, pending.employeeId, ['employee_cabinet']);
  assert.deepEqual(await configured(db, pending.employeeId), ['employee_cabinet']);
  await db.exec("ALTER TABLE audit_log ADD CONSTRAINT rollback_probe CHECK(event<>'update_permissions') NOT VALID");
  await assert.rejects(setEmployeePermissions(db, manager.userId, worker.employeeId, ['employee_cabinet']), error => error.code === '23514');
  assert.deepEqual(await effective(db, worker.userId), ['view_objects']);
  assert.deepEqual(await configured(db, worker.employeeId), ['view_objects']);
}));

test('два одновременных отзыва не оставляют систему без управляющего доступом', async () => isolated(async db => {
  await migrateDatabase(db);
  const first = await employee(db, 'first', ['manage_access']);
  const second = await employee(db, 'second', ['manage_access']);
  const result = await Promise.allSettled([
    setEmployeePermissions(db, first.userId, first.employeeId, []),
    setEmployeePermissions(db, second.userId, second.employeeId, []),
  ]);
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(result.find(item => item.status === 'rejected').reason.status, 409);
  const remaining = await db.prepare("SELECT COUNT(*)::INTEGER AS count FROM users u JOIN user_permissions p ON p.user_id=u.id WHERE u.status='active' AND p.permission='manage_access'").get();
  assert.equal(remaining.count, 1);
}));
