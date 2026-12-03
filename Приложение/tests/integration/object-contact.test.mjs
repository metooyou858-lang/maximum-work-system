import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';
import { attachConcludedContract } from './object-contract-fixture.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

async function fixture(run) {
  const schema = `object_contact_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  const dataDirectory = mkdtempSync(join(tmpdir(), 'maximum-contact-test-'));
  let app;
  await admin.query(`CREATE SCHEMA ${schema}`);
  try {
    const password = randomBytes(24).toString('base64url');
    app = await createWorkApp({ database, databaseSchema: schema, dataDirectory, bootstrapAdmin: { login: 'contact.owner', password }, yandexMapsApiKey: '', yandexGeocoderApiKey: '' });
    await new Promise(done => app.server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const request = async (path, body, token, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: response.status === 204 ? null : await response.json() };
    };
    const login = async name => {
      const result = await request('/api/auth/login', { login: name, password });
      assert.equal(result.status, 201);
      return result.data.token;
    };
    const actor = async (name, permissions) => {
      const row = await app.db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES(?,?,'employee','active',?) RETURNING id").run(name, createPasswordHash(password), new Date().toISOString());
      for (const permission of permissions) await app.db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES(?,?)').run(row.lastInsertRowid, permission);
      return login(name);
    };
    await run({ app, request, actor, owner: await login('contact.owner'), origin });
  } finally {
    if (app) await app.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    assert.ok(resolve(dataDirectory).startsWith(resolve(tmpdir()) + sep));
    rmSync(dataDirectory, { recursive: true, force: true });
  }
}

function assertContactsHidden(value) {
  const serialized = JSON.stringify(value);
  for (const field of ['contact_name', 'contact_phone', 'contact_details']) assert.equal(serialized.includes(`"${field}":`), false, field);
  for (const marker of ['Контакт-А', '+79991234567', 'LEGACY-CONTACT']) assert.equal(serialized.includes(marker), false, marker);
}

test('контакт заказчика: права, канонизация, очистка, конфликт и неизменный снимок', async () => fixture(async ({ app, request, actor, owner, origin }) => {
  const creatorOnly = await actor('contact.creator', ['view_objects', 'create_objects']);
  const contactCreator = await actor('contact.editor', ['view_objects', 'create_objects', 'view_object_contacts', 'edit_object_contacts']);
  const readOnly = await actor('contact.reader', ['view_objects', 'view_object_contacts']);
  const simple = await request('/api/manager/objects', { name: 'Без контакта' }, creatorOnly);
  assert.equal(simple.status, 201); assertContactsHidden(simple.data);
  const beforeDenied = (await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM work_objects').get()).count;
  for (const fields of [{ contact_name: 'Контакт-А' }, { contact_phone: '+79991234567' }, { contact_details: 'LEGACY-CONTACT' }]) {
    assert.equal((await request('/api/manager/objects', { name: 'Запрет контактов', ...fields }, creatorOnly)).status, 403);
  }
  assert.equal((await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM work_objects').get()).count, beforeDenied);
  const created = await request('/api/manager/objects', { name: 'Объект с контактом', contact_name: '  Контакт-А  ', contact_phone: '8 (999) 123-45-67' }, contactCreator);
  assert.equal(created.status, 201);
  assert.equal(created.data.contact_name, 'Контакт-А'); assert.equal(created.data.contact_phone, '+79991234567');
  const path = `/api/manager/objects/${created.data.id}`;
  const legacy = '  LEGACY-CONTACT\nисходный свободный текст  ';
  await app.db.prepare('UPDATE work_objects SET contact_details=? WHERE id=?').run(legacy, created.data.id);
  assert.equal((await request(path, undefined, contactCreator)).data.contact_details, legacy);
  assert.equal((await request('/api/manager/objects', undefined, contactCreator)).data.find(item => item.id === created.data.id).contact_phone, '+79991234567');
  assertContactsHidden((await request(path, undefined, creatorOnly)).data);
  assertContactsHidden((await request('/api/manager/objects', undefined, creatorOnly)).data);
  for (const phone of ['+7999', '+19991234567', '+799912345678', '+79991234567x', 79991234567, null]) {
    assert.equal((await request(path, { version: created.data.version, contact_phone: phone }, contactCreator, 'PUT')).status, 400);
  }
  assert.equal((await request(path, { version: 1, contact_name: 'Запрет чтения' }, readOnly, 'PUT')).status, 403);
  assert.equal((await request(path, { version: 1, contact_name: 'Запрет создания' }, creatorOnly, 'PUT')).status, 403);
  const changed = await request(path, { version: 1, contact_name: 'Контакт-Б' }, contactCreator, 'PUT');
  assert.equal(changed.status, 200); assert.equal(changed.data.contact_phone, '+79991234567'); assert.equal(changed.data.contact_details, legacy);
  assert.equal((await request(path, { version: 1, contact_phone: '+79990000000' }, contactCreator, 'PUT')).status, 409);
  const concluded = await attachConcludedContract(request, path, owner);
  const released = await request(`${path}/release`, { version: concluded.version }, owner);
  assert.equal(released.status, 200);
  assert.equal(released.data.production_snapshot.contact_name, 'Контакт-Б');
  assert.equal(released.data.production_snapshot.contact_phone, '+79991234567');
  assert.equal(released.data.production_snapshot.contact_details, legacy);
  const snapshotBefore = (await app.db.prepare('SELECT production_snapshot::TEXT AS snapshot FROM work_objects WHERE id=?').get(created.data.id)).snapshot;
  const edited = await request(path, { version: released.data.version, contact_phone: '9997654321' }, contactCreator, 'PUT');
  assert.equal(edited.status, 200); assert.equal(edited.data.contact_phone, '+79997654321'); assert.equal(edited.data.contact_name, 'Контакт-Б'); assert.equal(edited.data.contact_details, legacy);
  const cleared = await request(path, { version: edited.data.version, contact_name: '', contact_phone: '' }, contactCreator, 'PUT');
  assert.equal(cleared.status, 200); assert.equal(cleared.data.contact_name, ''); assert.equal(cleared.data.contact_phone, ''); assert.equal(cleared.data.contact_details, legacy);
  assert.equal((await app.db.prepare('SELECT production_snapshot::TEXT AS snapshot FROM work_objects WHERE id=?').get(created.data.id)).snapshot, snapshotBefore);
  assertContactsHidden((await request(path, undefined, creatorOnly)).data);
  assertContactsHidden((await request('/api/manager/objects', undefined, creatorOnly)).data);
  const phoneBytes = readFileSync(new URL('../../public/manager/shared/phone.js', import.meta.url));
  for (const url of ['/manager/phone.js', '/phone.js']) {
    const response = await fetch(origin + url);
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), phoneBytes);
  }
}));

test('миграция13→14 сохраняет legacy-текст и старый снимок без заполнения новых полей', async () => {
  const schema = `object_contact_migration_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(item => item.version <= 13)) {
      await db.exec(migration.sql);
      await db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)').run(migration.version, 'before');
    }
    const legacy = '  LEGACY-CONTACT\nне разбирать телефон +7 999 123-45-67  ';
    const oldSnapshot = { name: 'Прежний объект', contact_details: legacy };
    const row = await db.prepare("INSERT INTO work_objects(name,contact_details,stage,production_snapshot,production_version,release_origin,released_at,created_at,updated_at) VALUES(?,?,'production',?,1,'existing_assignment','before','before','before') RETURNING id").run('Прежний объект', legacy, JSON.stringify(oldSnapshot));
    const before = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid);
    await migrateDatabase(db);
    const after = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid);
    for (const key of Object.keys(before)) assert.deepEqual(after[key], before[key], key);
    assert.equal(after.contact_name, ''); assert.equal(after.contact_phone, '');
    assert.equal(Object.hasOwn(after.production_snapshot, 'contact_name'), false); assert.equal(Object.hasOwn(after.production_snapshot, 'contact_phone'), false);
    await assert.rejects(db.prepare('UPDATE work_objects SET contact_name=? WHERE id=?').run('я'.repeat(201), row.lastInsertRowid));
    await assert.rejects(db.prepare('UPDATE work_objects SET contact_phone=? WHERE id=?').run('+7999', row.lastInsertRowid));
    await migrateDatabase(db);
    assert.deepEqual(await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid), after);
    assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations WHERE version=14').get()).count, 1);
  } finally {
    await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
  }
});
