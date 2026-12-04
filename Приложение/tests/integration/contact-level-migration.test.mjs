import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

async function isolated(callback) {
  const schema = `contact_level_migration_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = createPostgresDatabase(database, { searchPath: schema });
  try { await callback(db); }
  finally { await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
}

async function settings(db) {
  assert.ok((await db.prepare("SELECT to_regclass('contact_level_settings') AS name").get()).name, 'Миграция создаёт общий справочник');
  return db.prepare('SELECT singleton, version, levels FROM contact_level_settings').all();
}

test('новый справочник уровней пуст и содержит одну версионированную запись', async () => isolated(async db => {
  await migrateDatabase(db);
  assert.deepEqual(await settings(db), [{ singleton: true, version: 1, levels: [] }]);
}));

test('переход с версии 32 связывает однозначные уровни между объектами и сохраняет прежние данные и снимки', async () => isolated(async db => {
  await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  for (const migration of migrations.filter(item => item.version <= 32)) {
    await db.exec(migration.sql);
    await db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(migration.version, 'before');
  }
  const first = [
    { id: 'primary', name: 'Заказчик', level: 99, level_name: 'Директор', phone: '+79990000001', show_to_workers: true, call_note: 'Днём' },
    { id: 'second', name: 'Секретарь', level: 1, level_name: 'Приёмная' },
    { id: 'two-meanings', level: 2, level_name: 'Техника' },
    { id: 'two-ranks', level: 3, level_name: 'Снабжение' },
    { id: 'orphan', level: 8 },
    { id: 'plain' },
  ];
  const second = [
    { id: 'same-rank', level: 1 },
    { id: 'same-name', level: 1, level_name: 'приёмная' },
    { id: 'conflict', level: 2, level_name: 'Отдел' },
    { id: 'duplicate', level: 4, level_name: 'СНАБЖЕНИЕ' },
    { id: 'also-ambiguous', level: 5, level_name: 'отдел' },
    { id: 'out-of-range', level: 100, level_name: 'Иное' },
    { id: 'malformed-rank', level: '1', level_name: 'Приёмная' },
  ];
  const insert = db.prepare(`INSERT INTO work_objects
    (name, customer_contacts, version, stage, production_snapshot, production_version, release_origin, released_at, created_at, updated_at)
    VALUES(?, ?, 7, 'production', ?, 5, 'existing_assignment', 'before', 'before', 'before')`);
  for (const [name, contacts] of [['Первый', first], ['Второй', second], ['Старый', null], ['Пустой', []]]) {
    await insert.run(name, contacts === null ? null : JSON.stringify(contacts), JSON.stringify({ name, customer_contacts: contacts }));
  }
  const objects = () => db.prepare('SELECT *, production_snapshot::text AS snapshot_bytes FROM work_objects ORDER BY id').all();
  const before = await objects();
  await migrateDatabase(db);
  const [catalog] = await settings(db);
  assert.deepEqual(catalog.levels.map(level => level.name), ['Приёмная', 'Директор']);
  const [reception, director] = catalog.levels.map(level => level.id);
  for (const id of [reception, director]) assert.match(id, /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i);
  assert.notEqual(reception, director);
  const expected = [
    [{ id: 'primary', name: 'Заказчик', phone: '+79990000001', show_to_workers: true, call_note: 'Днём', level_id: director },
      { id: 'second', name: 'Секретарь', level_id: reception }, ...first.slice(2)],
    [{ id: 'same-rank', level_id: reception }, { id: 'same-name', level_id: reception }, ...second.slice(2)],
    null, [],
  ];
  assert.deepEqual(await objects(), before.map((row, index) => ({ ...row, customer_contacts: expected[index], contact_internal_notes: {} })));
  await migrateDatabase(db);
  assert.deepEqual(await settings(db), [catalog]);
}));
