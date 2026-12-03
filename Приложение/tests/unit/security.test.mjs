import assert from 'node:assert/strict';
import test from 'node:test';
import { createPasswordHash, digestToken, normalizeLogin, verifyPassword } from '../../src/server/access/security.mjs';

test('логин нормализуется и ограничивается безопасным алфавитом', () => {
  assert.equal(normalizeLogin('Manager.Maximum'), 'manager.maximum');
  assert.equal(normalizeLogin('ab'), null);
  assert.equal(normalizeLogin("manager'--"), null);
});

test('пароль хранится как уникальный солёный хэш', () => {
  const first = createPasswordHash('correct-horse-battery-2026');
  const second = createPasswordHash('correct-horse-battery-2026');
  assert.notEqual(first, second);
  assert.equal(first.includes('correct-horse'), false);
  assert.equal(verifyPassword('correct-horse-battery-2026', first), true);
  assert.equal(verifyPassword('wrong-password', first), false);
});

test('токены хэшируются детерминированно внутри своего назначения', () => {
  assert.equal(digestToken('token', 'session'), digestToken('token', 'session'));
  assert.notEqual(digestToken('token', 'session'), digestToken('token', 'activation'));
});
