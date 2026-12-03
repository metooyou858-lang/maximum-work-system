import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');
export async function fixture(run, { localArrivalPaused = false } = {}) {
  const schema = `object_lifecycle_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  const dataDirectory = mkdtempSync(join(tmpdir(), 'maximum-lifecycle-test-'));
  let app;
  await admin.query(`CREATE SCHEMA ${schema}`);
  try {
    const password = randomBytes(24).toString('base64url');
    const restart = async () => {
      if (app) await app.close();
      app = undefined;
      app = await createWorkApp({ database, localArrivalPaused, databaseSchema: schema, dataDirectory, bootstrapAdmin: { login: 'lifecycle.owner', password }, yandexMapsApiKey: '', yandexGeocoderApiKey: '' });
      await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    };
    await restart();
    const requestRaw = (path, token, options = {}) => fetch(`http://127.0.0.1:${app.server.address().port}${path}`, {
      ...options, headers: { ...options.headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    });
    const request = async (path, body, token, method = body === undefined ? 'GET' : 'POST') => {
      const response = await requestRaw(path, token, { method, headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: response.status === 204 ? null : await response.json() };
    };
    const login = async name => {
      const result = await request('/api/auth/login', { login: name, password });
      assert.equal(result.status, 201, 'Вход синтетического участника');
      assert.equal(typeof result.data.token, 'string');
      return result.data.token;
    };
    const actor = async (name, permissions) => {
      const now = new Date().toISOString();
      const employee = await app.db.prepare("INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES(?,?,'+79000000000','1990-01-01','50','42','test',?,?,?) RETURNING id").run(`Синтетический ${name}`, `${name}@example.test`, now, now, now);
      const employeeId = employee.lastInsertRowid;
      const user = await app.db.prepare("INSERT INTO users(login,password_hash,role,status,employee_id,created_at) VALUES(?,?,'employee','active',?,?) RETURNING id").run(name, createPasswordHash(password), employeeId, now);
      for (const permission of permissions) await app.db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES(?,?)').run(user.lastInsertRowid, permission);
      await app.db.prepare("INSERT INTO work_employee_access(employee_id,user_id,state,permissions,created_at,updated_at) VALUES(?,?,'active',?,?,?)").run(employeeId, user.lastInsertRowid, permissions, now, now);
      return { employeeId, userId: user.lastInsertRowid, token: await login(name) };
    };
    const owner = await login('lifecycle.owner');
    const create = async (fields = {}) => {
      const result = await request('/api/manager/objects', { name: 'Синтетический объект', ...fields }, owner);
      assert.equal(result.status, 201, 'Неполный объект сразу создаётся');
      return result.data;
    };
    await run({ get app() { return app; }, request, requestRaw, actor, owner, create, restart });
  } finally {
    if (app) await app.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    assert.ok(resolve(dataDirectory).startsWith(resolve(tmpdir()) + sep));
    rmSync(dataDirectory, { recursive: true, force: true });
  }
}

export async function workDate(db, offset = 0) {
  return (await db.prepare("SELECT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date + ?::integer)::text AS date").get(offset)).date;
}
