import { NOT_HANDLED } from '../http/handler.mjs';
import { httpError, json, readJson } from '../http/messages.mjs';
import { randomBytes } from 'node:crypto';
import { activationTokenHash, audit, requestTokenHash, tokenHash } from './request-access.mjs';
import { createPasswordHash, minimumPasswordLength, normalizeLogin, verifyPassword } from './security.mjs';
import { validatePermissions } from './access.mjs';

const sessionDays = 7;

async function activateEmployee(transaction, input, login, now) {
  // Activation and ACL updates serialize on the same employee-access row.
  const access = await transaction
    .prepare(
      "SELECT employee_id,permissions FROM work_employee_access WHERE activation_token_hash=? AND activation_expires_at>? AND state='pending_activation' FOR UPDATE"
    )
    .get(activationTokenHash(input.token), Date.now());
  if (!access) throw httpError(400, 'Ссылка приглашения недействительна или истекла. Обратитесь к руководителю за новой.');
  const grantedPermissions = validatePermissions(access.permissions);
  const created = await transaction
    .prepare(
      'INSERT INTO users (login, password_hash, role, status, employee_id, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id'
    )
    .run(login, createPasswordHash(input.password), 'employee', 'active', access.employee_id, now);
  await transaction
    .prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,unnest(?::TEXT[])')
    .run(created.lastInsertRowid, grantedPermissions);
  await transaction
    .prepare(
      "UPDATE work_employee_access SET user_id=?, state='active', activation_token_hash=NULL, activation_expires_at=NULL, updated_at=? WHERE employee_id=?"
    )
    .run(created.lastInsertRowid, now, access.employee_id);
  await transaction
    .prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)')
    .run(created.lastInsertRowid, 'activate_employee', now);
  return created.lastInsertRowid;
}

export function createSessionRoutes(db, { currentUser }) {
  return async function (req, res) {
    if (req.method === 'GET' && req.url === '/api/auth/session') {
      const user = await currentUser(req);
      return user ? json(res, 200, { user }) : json(res, 401, { error: 'Требуется вход.' });
    }

    if (req.method === 'POST' && req.url === '/api/auth/login') {
      const input = await readJson(req);
      const login = normalizeLogin(input.login);
      if (!login || typeof input.password !== 'string') return json(res, 400, { error: 'Проверьте логин и пароль.' });
      const user = await db.prepare('SELECT * FROM users WHERE login=?').get(login);
      const passwordSetup = Boolean(user?.password_change_required && user.password_hash === null && input.password === '');
      if (!user || user.status !== 'active' || (!passwordSetup && !verifyPassword(input.password, user.password_hash)))
        return json(res, 401, { error: 'Неверный логин или пароль.' });
      const token = randomBytes(32).toString('base64url');
      await db.prepare('DELETE FROM work_sessions WHERE expires_at<=?').run(Date.now());
      const sessionKind = passwordSetup ? 'password_setup' : 'full';
      const expiresAt = Date.now() + (passwordSetup ? 15 * 60000 : sessionDays * 86400000);
      await db
        .prepare('INSERT INTO work_sessions (token_hash, user_id, expires_at, created_at, session_kind) VALUES (?, ?, ?, ?, ?)')
        .run(tokenHash(token), user.id, expiresAt, new Date().toISOString(), sessionKind);
      await audit(db, user.id, passwordSetup ? 'password_setup_login' : 'login');
      const sessionUser = await currentUser({ headers: { authorization: `Bearer ${token}` } });
      return json(res, 201, { token, user: sessionUser });
    }

    if (req.method === 'PUT' && req.url === '/api/auth/password') {
      const user = await currentUser(req);
      if (!user) return json(res, 401, { error: 'Требуется вход.' });
      if (!user.password_change_required || user.session_kind !== 'password_setup')
        return json(res, 409, { error: 'Новый пароль уже установлен.' });
      const input = await readJson(req);
      if (typeof input.password !== 'string' || input.password.length < minimumPasswordLength)
        return json(res, 400, { error: `Пароль должен содержать не менее ${minimumPasswordLength} символов.` });
      if (input.password !== input.password_confirmation) return json(res, 400, { error: 'Пароли не совпадают.' });
      const now = new Date().toISOString();
      const nextToken = randomBytes(32).toString('base64url');
      await db.transaction(async (transaction) => {
        const changed = await transaction
          .prepare(
            'UPDATE users SET password_hash=?, password_change_required=FALSE WHERE id=? AND password_change_required=TRUE'
          )
          .run(createPasswordHash(input.password), user.id);
        if (changed.changes !== 1) throw httpError(409, 'Новый пароль уже установлен.');
        await transaction.prepare('DELETE FROM work_sessions WHERE user_id=?').run(user.id);
        await transaction
          .prepare(
            "INSERT INTO work_sessions (token_hash, user_id, expires_at, created_at, session_kind) VALUES (?, ?, ?, ?, 'full')"
          )
          .run(tokenHash(nextToken), user.id, Date.now() + sessionDays * 86400000, now);
        await transaction
          .prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)')
          .run(user.id, 'password_setup_completed', now);
      });
      return json(res, 200, { token: nextToken, user: await currentUser({ headers: { authorization: `Bearer ${nextToken}` } }) });
    }

    if (req.method === 'POST' && req.url === '/api/auth/activate') {
      const input = await readJson(req);
      const login = normalizeLogin(input.login);
      if (
        typeof input.token !== 'string' ||
        !login ||
        typeof input.password !== 'string' ||
        input.password.length < minimumPasswordLength
      )
        return json(res, 400, {
          error: `Проверьте ссылку приглашения, логин и пароль не короче ${minimumPasswordLength} символов.`,
        });
      const now = new Date().toISOString();
      try {
        const userId = await db.transaction((tx) => activateEmployee(tx, input, login, now));
        return json(res, 201, { user: { id: userId, login, role: 'employee' } });
      } catch (error) {
        if (error.code === '23505') return json(res, 409, { error: 'Такой логин уже занят.' });
        throw error;
      }
    }

    if (req.method === 'POST' && req.url === '/api/auth/logout') {
      const user = await currentUser(req);
      if (user) {
        await db.prepare('DELETE FROM work_sessions WHERE token_hash=?').run(requestTokenHash(req));
        await audit(db, user.id, 'logout');
      }
      return json(res, 204, {});
    }
    return NOT_HANDLED;
  };
}
