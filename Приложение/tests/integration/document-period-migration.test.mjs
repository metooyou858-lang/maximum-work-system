import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

test('миграция удаляет период из сохранённых документов и снимков передачи', async () => {
  const schema = `document_period_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(item => item.version <= 36)) {
      await db.exec(migration.sql);
      await db.prepare("INSERT INTO schema_migrations VALUES (?, 'before')").run(migration.version);
    }
    const first = { id: 'one', due_date: '2026-12-05', responsible_employee_id: '7', status: 'done', done_at: '2026-12-03T09:00:00Z', done_by: '2', done_by_name: 'Мастер', done_due_date: '2026-12-02' };
    const second = { id: 'two', note: 'Примечание', status: 'pending' };
    const current = [{ ...second, period: '' }, first];
    const historical = [{ ...first, period: 'Май' }, { ...second, period: null }];
    const snapshot = { name: 'Снимок', period: 'Другой реквизит', document_requirements: historical };
    const unaffected = [
      [null, { document_requirements: null }],
      [[], { document_requirements: [] }],
      [[first], { name: 'Без комплекта' }],
      [null, { document_requirements: { period: 'Нестандартное значение' } }],
    ];
    const insert = db.prepare(`INSERT INTO work_objects
      (name, document_requirements, version, stage, production_snapshot, production_version, release_origin, released_at, created_at, updated_at)
      VALUES(?, ?, 7, 'production', ?, 5, 'existing_assignment', 'before', 'before', 'before')`);
    for (const [index, [rows, savedSnapshot]] of [[current, snapshot], ...unaffected].entries()) {
      await insert.run(`Объект ${index}`, rows === null ? null : JSON.stringify(rows), JSON.stringify(savedSnapshot));
    }
    await db.exec("INSERT INTO work_objects(name, created_at, updated_at) VALUES ('Заявка', 'before', 'before')");
    const objects = () => db.prepare('SELECT * FROM work_objects ORDER BY id').all();
    const [changed, ...others] = await objects();
    const expected = [{ ...changed, document_requirements: [second, first], production_snapshot: { ...snapshot, document_requirements: [first, second] } }, ...others]
      .map(row => ({ ...row, contact_internal_notes: {} }));
    await migrateDatabase(db);
    assert.deepEqual(await objects(), expected);
    await migrateDatabase(db);
    assert.deepEqual(await objects(), expected);
  } finally {
    await db.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
});
