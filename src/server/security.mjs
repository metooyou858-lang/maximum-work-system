import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export const minimumPasswordLength = 14;

export function normalizeLogin(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{2,63}$/i.test(value)
    ? value.toLowerCase()
    : null;
}

export function createPasswordHash(password) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(password, salt, 32).toString('hex')}`;
}

export function verifyPassword(password, stored) {
  const [saltHex, hashHex] = String(stored).split(':');
  if (!saltHex || !hashHex) return false;
  const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), 32);
  const expected = Buffer.from(hashHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function digestToken(token, salt) {
  return scryptSync(String(token), salt, 32).toString('hex');
}
