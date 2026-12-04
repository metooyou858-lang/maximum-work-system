import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { setEmployeePermissions } from '../../src/server/access/access.mjs';
import { digestToken } from '../../src/server/access/security.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

test('активация и одновременный отзыв не оставляют отозванное право действующим', { timeout: 20000 }, async () => {
  const suffix = randomBytes(6).toString('hex'); const schema = `activation_race_${suffix}`;
  const admin = new pg.Pool({ connectionString: database, max: 2 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const dataDirectory = mkdtempSync(join(tmpdir(), 'maximum-activation-test-'));
  const password = randomBytes(24).toString('base64url');
  const app = await createWorkApp({ database, databaseSchema: schema, dataDirectory, bootstrapAdmin: { login: 'activation.owner', password } });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body, token) => {
    const response = await fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const lockKey = randomBytes(4).readUInt32BE(); const gate = await admin.connect();
  let activation; let update; let gateHeld = false;
  try {
    const login = await request('/api/auth/login', { login: 'activation.owner', password });
    assert.ok(login.data.user.permissions.includes('download_object_documents'));
    assert.ok(!login.data.user.permissions.includes('submit_object_documents'));
    const owner = await app.db.prepare("SELECT id FROM users WHERE login='activation.owner'").get();
    const employee = await request('/api/manager/employees', { full_name: 'Учебный сотрудник активации', position: 'Учебная запись', email: 'activation@example.test', phone: '+79000000000', birth_date: '1990-01-01', clothing_size: '50', shoe_size: '42', privacy_confirmed_at: 'test' }, login.data.token);
    assert.equal(employee.status, 201);
    const employeeId = Number(employee.data.id);
    await setEmployeePermissions(app.db, owner.id, employeeId, ['manage_access']);
    const invitation = randomBytes(32).toString('base64url');
    await app.db.prepare('UPDATE work_employee_access SET activation_token_hash=?,activation_expires_at=? WHERE employee_id=?').run(digestToken(invitation, 'maximum-activation-v1'), Date.now() + 60000, employeeId);
    await app.db.exec(`CREATE FUNCTION hold_activation_permission() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN IF NEW.permission='manage_access' THEN PERFORM pg_advisory_xact_lock(${lockKey}::BIGINT); END IF; RETURN NEW; END $$;
      CREATE TRIGGER hold_activation AFTER INSERT ON user_permissions FOR EACH ROW EXECUTE FUNCTION hold_activation_permission();`);
    await gate.query('SELECT pg_advisory_lock($1::BIGINT)', [lockKey]); gateHeld = true;
    activation = request('/api/auth/activate', { login: `activation.${suffix}`, password, token: invitation });
    const deadline = Date.now() + 5000;
    let waiting = false;
    while (Date.now() < deadline) {
      const result = await admin.query("SELECT 1 FROM pg_locks WHERE locktype='advisory' AND objid=$1::OID AND NOT granted", [lockKey]);
      if (result.rowCount) { waiting = true; break; }
      await setTimeout(10);
    }
    assert.equal(waiting, true, 'Тест остановил активацию непосредственно на копировании разрешения.');
    let updateFinished = false; let setterPid = null;
    const setterDb = { transaction: callback => app.db.transaction(async transaction => {
      setterPid = Number((await transaction.prepare('SELECT pg_backend_pid() AS pid').get()).pid);
      return callback(transaction);
    }) };
    update = setEmployeePermissions(setterDb, owner.id, employeeId, ['employee_cabinet']).then(value => { updateFinished = true; return value; });
    // Before the fix the setter completed while activation held a stale copied permission.
    // With the fix it waits on the same employee-access row; either ordering is observed deterministically.
    const updateDeadline = Date.now() + 8000;
    let accessWaitObserved = false;
    while (Date.now() < updateDeadline && !updateFinished) {
      const result = await admin.query("SELECT 1 FROM pg_stat_activity WHERE pid=$1 AND wait_event_type='Lock' AND query LIKE 'SELECT%FROM work_employee_access WHERE employee_id=%FOR UPDATE'", [setterPid]);
      if (result.rowCount) { accessWaitObserved = true; break; }
      await setTimeout(10);
    }
    assert.equal(updateFinished || accessWaitObserved, true, 'Наблюдается завершение старого пути либо блокировка нового.');
    await gate.query('SELECT pg_advisory_unlock($1::BIGINT)', [lockKey]); gateHeld = false;
    assert.equal((await activation).status, 201);
    assert.deepEqual(await update, { ok: true });
    const access = await app.db.prepare('SELECT user_id,state,permissions FROM work_employee_access WHERE employee_id=?').get(employeeId);
    const effective = await app.db.prepare('SELECT permission FROM user_permissions WHERE user_id=? ORDER BY permission').all(access.user_id);
    assert.equal(access.state, 'active');
    assert.deepEqual(access.permissions, ['employee_cabinet']);
    assert.deepEqual(effective.map(row => row.permission), ['employee_cabinet']);
    assert.equal(accessWaitObserved, true, 'Отзыв сериализован с активацией на строке доступа.');
  } finally {
    if (gateHeld) await gate.query('SELECT pg_advisory_unlock($1::BIGINT)', [lockKey]);
    gate.release();
    await Promise.allSettled([activation, update].filter(Boolean));
    await app.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
    rmdirSync(dataDirectory);
  }
});
