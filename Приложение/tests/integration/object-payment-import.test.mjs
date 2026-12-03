import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { crc32 } from 'node:zlib';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';
import { paymentImportLimits } from '../../src/server/objects/object-payment-import.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

// Generate a small Word package without a binary fixture or a dependency on Word.
function sampleWord() {
  const parts = {
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    'word/document.xml': '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>ИНН: 001234567890</w:t></w:r></w:p><w:p><w:r><w:t>БИК: 000987654</w:t></w:r></w:p></w:body></w:document>',
  };
  const items = [];
  const directory = [];
  let offset = 0;
  for (const [path, contents] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const xml = Buffer.from(contents);
    const crc = crc32(xml);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(xml.length, 18);
    local.writeUInt32LE(xml.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(xml.length, 20);
    entry.writeUInt32LE(xml.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    items.push(local, name, xml);
    directory.push(entry, name);
    offset += local.length + name.length + xml.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(directory.reduce((size, entry) => size + entry.length, 0), 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...items, ...directory, end]);
}

test('импорт предлагает реквизиты по правам без записи в объект и без хранения файла', async () => {
  const schema = 'test_payment_' + randomBytes(8).toString('hex');
  const dataDirectory = await mkdtemp(join(tmpdir(), 'maximum-payment-test-'));
  const administrator = new pg.Pool({ connectionString: database, max: 1 });
  let app;
  await administrator.query('CREATE SCHEMA ' + schema);
  try {
    const password = randomBytes(22).toString('base64url');
    app = await createWorkApp({ database, databaseSchema: schema, dataDirectory, bootstrapAdmin: { login: 'payment.owner', password } });
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + app.server.address().port;
    const request = (path, { token, body, method = body === undefined ? 'GET' : 'POST', raw = false, headers = {} } = {}) => fetch(origin + path, {
      method, body: body === undefined || raw ? body : JSON.stringify(body), headers: {
        ...(body === undefined ? {} : { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' }),
        ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers,
      },
    });
    const login = async name => {
      const response = await request('/api/auth/login', { body: { login: name, password } });
      assert.equal(response.status, 201);
      return (await response.json()).token;
    };
    const token = await login('payment.owner');
    const user = await app.db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES(?,?,'employee','active',?) RETURNING id").run('payment.reader', createPasswordHash(password), new Date().toISOString());
    for (const permission of ['view_objects', 'view_object_contract']) await app.db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES(?,?)').run(user.lastInsertRowid, permission);
    const reader = await login('payment.reader');
    const created = await request('/api/manager/objects', { token, body: { name: 'Объект для импорта', customer_inn: '000000000001' } });
    assert.equal(created.status, 201);
    const object = await created.json();
    const path = '/api/manager/objects/' + object.id;
    const importPath = path + '/payment-import';
    const word = sampleWord();
    const filesBefore = await readdir(dataDirectory, { recursive: true });
    const rawRequest = (headers = {}, actorToken = token) => {
      let incoming;
      const response = new Promise((resolve, reject) => {
        incoming = httpRequest(origin + importPath, {
          method: 'POST', headers: { Authorization: 'Bearer ' + actorToken, 'Content-Type': 'application/octet-stream', ...headers },
        }, res => {
          res.resume();
          res.on('end', () => resolve(res.statusCode));
          res.on('error', reject);
        });
        incoming.setTimeout(5000, () => incoming.destroy(new Error('Upload request timed out')));
        incoming.on('error', reject);
      });
      return { incoming, response };
    };

    assert.equal((await request(importPath, { body: word, raw: true })).status, 401);
    assert.equal((await request(importPath, { token: reader, body: word, raw: true })).status, 403);
    assert.equal((await request('/api/manager/objects/999999/payment-import', { token, body: word, raw: true })).status, 404);
    assert.equal((await request(importPath, { token, body: word, raw: true, headers: { Origin: origin.replace('http:', 'https:') } })).status, 403);
    assert.equal((await request(importPath, { token, body: word, raw: true, headers: { Origin: 'https://example.test' } })).status, 403);
    assert.equal((await request(importPath, { token, body: Buffer.alloc(1), raw: true })).status, 415);
    assert.equal((await request(importPath, { token, body: Buffer.alloc(0), raw: true })).status, 400);
    const declared = rawRequest({ 'Content-Length': paymentImportLimits.bytes + 1 });
    declared.incoming.flushHeaders();
    assert.equal(await declared.response, 413);
    declared.incoming.destroy();
    const chunked = rawRequest({ 'Transfer-Encoding': 'chunked' });
    chunked.incoming.write(Buffer.alloc(paymentImportLimits.bytes + 1));
    assert.equal(await chunked.response, 413);
    chunked.incoming.destroy();

    const waitForSlot = async busy => {
      for (let attempt = 0; attempt < 40; attempt++) {
        const response = await request(importPath, { token, body: Buffer.from('no document'), raw: true });
        if (response.status === (busy ? 429 : 415)) return;
        await delay(25);
      }
      assert.fail('Слот распознавания не сменил состояние');
    };
    const pending = rawRequest();
    const cancelled = assert.rejects(pending.response);
    pending.incoming.write(word.subarray(0, 8));
    try { await waitForSlot(true); } finally { pending.incoming.destroy(); }
    await cancelled;
    await waitForSlot(false);

    await app.db.prepare("INSERT INTO user_permissions(user_id,permission) VALUES(?,'edit_object_contract')").run(user.lastInsertRowid);
    const revocable = rawRequest({}, reader);
    revocable.incoming.write(word.subarray(0, 8));
    try {
      await waitForSlot(true);
      await app.db.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='edit_object_contract'").run(user.lastInsertRowid);
      revocable.incoming.end(word.subarray(8));
      assert.equal(await revocable.response, 403);
    } finally {
      revocable.incoming.destroy();
    }

    const imported = await request(importPath, { token, body: word, raw: true, headers: { Origin: origin } });
    assert.equal(imported.status, 200);
    const result = await imported.json();
    assert.deepEqual(result, {
      values: { customer_inn: '001234567890', customer_bank_bik: '000987654' },
      ambiguous: [], multipleOrganizations: false, usedOcr: false,
    });
    const after = await (await request(path, { token })).json();
    assert.equal(after.customer_inn, object.customer_inn);
    assert.equal(after.customer_bank_bik, '');
    assert.equal(after.version, object.version);
    assert.deepEqual(after.history, object.history);
    assert.deepEqual(await readdir(dataDirectory, { recursive: true }), filesBefore);
    const saved = await request(path, { token, method: 'PUT', body: { version: after.version, customer_bank_bik: result.values.customer_bank_bik } });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).customer_bank_bik, '000987654');
    assert.equal((await request(path, { token, method: 'PUT', body: { version: after.version, customer_inn: result.values.customer_inn } })).status, 409);
  } finally {
    if (app) await app.close();
    await administrator.query('DROP SCHEMA ' + schema + ' CASCADE');
    await administrator.end();
    assert.ok(resolve(dataDirectory).startsWith(resolve(tmpdir()) + sep));
    await rm(dataDirectory, { recursive: true, force: true });
  }
});
