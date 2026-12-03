import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';
import { attachConcludedContract } from './object-contract-fixture.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

test('старые объекты сохраняются при переходе к регистрации заявки', async () => {
  const schema = `object_migration_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(item => item.version <= 10)) {
      await db.exec(migration.sql);
      await db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)').run(migration.version,'before');
    }
    await db.exec(`INSERT INTO work_objects(contractor_name,address,latitude,longitude,radius,address_verified,created_at,updated_at)
      VALUES('Прежнее значение','Существующий адрес',48.4,135.1,150,1,'before','before');
      CREATE TABLE saved_assignment(object_id BIGINT REFERENCES work_objects(id),object_name TEXT);
      INSERT INTO saved_assignment VALUES(1,'Историческое название');`);
    const original = await db.prepare('SELECT * FROM work_objects WHERE id=1').get();
    await migrateDatabase(db);
    const migrated = await db.prepare('SELECT * FROM work_objects WHERE id=1').get();
    for (const key of Object.keys(original)) assert.equal(migrated[key], original[key], key);
    assert.equal(migrated.name, original.address);
    assert.equal(migrated.description, '');
    assert.equal(migrated.official_name, '');
    assert.equal((await db.prepare('SELECT object_name FROM saved_assignment').get()).object_name, 'Историческое название');
    await db.prepare("INSERT INTO work_objects(name,address,created_at,updated_at) VALUES (?,?,?,?)").run('Другой объект', original.address, 'now', 'now');
    await migrateDatabase(db);
    assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM work_objects').get()).count, 2);
    assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations').get()).count, migrations.length);
  } finally { await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});

test('объект: быстрая регистрация, дополнение, права и исторический снимок', async () => {
  const schema = `object_intake_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const dataDirectory = mkdtempSync(join(tmpdir(), 'maximum-object-test-'));
  const app = await createWorkApp({ database, databaseSchema: schema, dataDirectory, bootstrapAdmin: { login: 'object.manager', password: 'object-test-password-2026' } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body, token, method = body === undefined ? 'GET' : 'POST') => {
    if (method === 'PUT' && /^\/api\/manager\/objects\/\d+$/.test(path) && body && !Array.isArray(body) && body.version === undefined) {
      const current = await fetch(origin + path, {headers:{Authorization:`Bearer ${token}`}}).then(response => response.json());
      body = {...body,version:current.version || 1};
    }
    const response = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, data: await response.json() };
  };
  try {
    const token = (await request('/api/auth/login', { login: 'object.manager', password: 'object-test-password-2026' })).data.token;
    assert.equal((await request('/api/manager/objects', { name: 'Без входа' })).status, 401);
    for (const body of [{}, [], null, { name: '' }, { name: 'x', unknown: true }, { name: 'x', radius: -1 }, { name: 'x', latitude: 48 }]) assert.equal((await request('/api/manager/objects', body, token)).status, 400);
    const created = await request('/api/manager/objects', { name: 'Учебный объект', description: 'Осмотреть проём\nОбъём уточним' }, token);
    assert.equal(created.status, 201);
    const id = created.data.id; const path = `/api/manager/objects/${id}`;
    assert.equal(created.data.latitude, null);
    assert.equal((await request(path, undefined, token)).data.description, created.data.description);
    const updated = await request(path, { contractor_name: 'Учебный заказчик', official_name: 'Полное договорное наименование', address: 'Неполный строительный адрес' }, token, 'PUT');
    assert.equal(updated.status, 200);
    assert.equal(updated.data.id, id);
    assert.equal(updated.data.name, created.data.name);
    assert.equal(updated.data.description, created.data.description);
    const sameAddress = await request('/api/manager/objects', { name: 'Другой заказ', address: updated.data.address }, token);
    assert.equal(sameAddress.status, 201);
    assert.notEqual(sameAddress.data.id, id);
    assert.equal((await request(path, { name: '' }, token, 'PUT')).status, 400);
    assert.equal((await request(path, undefined, token)).data.name, created.data.name);

    const worker = await app.db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES(?,?,'employee','active',?) RETURNING id").run('object.worker', createPasswordHash('worker-test-password-2026'), new Date().toISOString());
    await app.db.prepare("INSERT INTO user_permissions(user_id,permission) VALUES(?,'employee_cabinet')").run(worker.lastInsertRowid);
    const workerToken = (await request('/api/auth/login', { login: 'object.worker', password: 'worker-test-password-2026' })).data.token;
    for (const method of ['GET', 'PUT']) assert.equal((await request(path, method === 'PUT' ? { description: 'Запрещено' } : undefined, workerToken, method)).status, 403);
    assert.equal((await request('/api/manager/objects', { name: 'Запрещено' }, workerToken)).status, 403);

    const employee = await app.db.prepare("INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES('Учебный сотрудник','object@example.test','+79000000000','1990-01-01','50','42','test','now','now','now') RETURNING id").run();
    await app.db.prepare("INSERT INTO work_employee_access(employee_id,state,created_at,updated_at) VALUES(?,'active','now','now')").run(employee.lastInsertRowid);
    const assignmentInput = { date: '2026-11-09', employee_id: employee.lastInsertRowid, object_id: id };
    assert.equal((await request('/api/manager/work-day/assignments', assignmentInput, token)).status, 409);
    const located = await request(path, { address: 'Найденное место', latitude: 48.4, longitude: 135.1, radius: 200, address_verified: true }, token, 'PUT');
    assert.equal(located.status, 200);
    const concluded = await attachConcludedContract(request, path, token);
    assert.equal((await request(`${path}/release`, {version:concluded.version}, token)).status, 200);
    const assignment = await request('/api/manager/work-day/assignments', assignmentInput, token);
    assert.equal(assignment.status, 201);
    assert.equal(assignment.data.object_name, created.data.name);
    await request(path, { name: 'Обновлённое название', description: '<script>опасный текст</script>' }, token, 'PUT');
    const day = (await request('/api/manager/work-day?date=2026-11-09', undefined, token)).data;
    assert.equal(day.assignments[0].object_name, created.data.name);
    assert.equal(day.objects.find(x => x.id === id).name, 'Обновлённое название');
    const events = await app.db.prepare("SELECT event FROM audit_log WHERE event IN ('create_objects','update_objects')").all();
    assert.ok(events.some(x => x.event === 'create_objects'));
    assert.ok(events.some(x => x.event === 'update_objects'));
    assert.equal((await request('/api/manager/objects/999999', { name: 'Нет объекта' }, token, 'PUT')).status, 404);
  } finally { await app.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); rmSync(dataDirectory, { recursive: true, force: true }); }
});
