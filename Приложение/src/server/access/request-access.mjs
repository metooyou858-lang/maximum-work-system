import { digestToken } from './security.mjs';
import { lockPermissionSnapshot } from './access.mjs';
import { httpError } from '../http/messages.mjs';

export const tokenHash = (token) => digestToken(token, 'maximum-session-v1');
export const requestTokenHash = (req) => tokenHash((req.headers.authorization || '').replace(/^Bearer /, ''));
export const activationTokenHash = (token) => digestToken(token, 'maximum-activation-v1');

export const hasPermission = (user, permission) =>
  user.permissions.includes(permission) || (permission === 'view_warehouse' && user.permissions.includes('manage_warehouse'));
export const canUseEmployeeCabinet = (user) => hasPermission(user, 'employee_cabinet');
export const canWorkAsEmployee = (user) => user.employee_id && canUseEmployeeCabinet(user);

export function createRequestAccess(db) {
  const currentUser = async (req) => {
    const row = await db
      .prepare(
        `SELECT u.id, u.login, u.role, u.employee_id, u.password_change_required, s.session_kind,
      COALESCE(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions
      FROM work_sessions s JOIN users u ON u.id=s.user_id
      LEFT JOIN user_permissions p ON p.user_id=u.id
      WHERE s.token_hash=? AND s.expires_at>? AND u.status=?
      GROUP BY u.id, s.session_kind`
      )
      .get(requestTokenHash(req), Date.now(), 'active');
    return row || null;
  };
  async function requireFullSession(req) {
    const user = await currentUser(req);
    if (!user) throw httpError(401, 'auth');
    if (user.password_change_required || user.session_kind !== 'full') {
      throw httpError(403, 'Сначала задайте новый пароль.');
    }
    return user;
  }

  const requirePermission = (permission, alternative) => async (req) => {
    const user = await requireFullSession(req);
    if (!hasPermission(user, permission) && !alternative?.(user)) throw httpError(403, 'role');
    return user;
  };

  async function requireEmployee(req) {
    const user = await requireFullSession(req);
    if (!canWorkAsEmployee(user)) throw httpError(403, 'role');
    return user;
  }

  const withCurrentAccess = (req, actor, permits, run) =>
    db.transaction(async (tx) => {
      await lockPermissionSnapshot(tx);
      const active = await tx
        .prepare(
          `SELECT u.id,u.employee_id FROM users u JOIN work_sessions s ON s.user_id=u.id
      WHERE u.id=? AND u.status='active' AND NOT u.password_change_required
        AND s.token_hash=? AND s.expires_at>? AND s.session_kind='full' FOR SHARE OF u`
        )
        .get(actor.id, requestTokenHash(req), Date.now());
      if (!active) throw httpError(403, 'role');
      const rights = await tx.prepare('SELECT permission FROM user_permissions WHERE user_id=?').all(active.id);
      const current = { ...active, permissions: rights.map((row) => row.permission) };
      if (!permits(current)) throw httpError(403, 'role');
      return run(tx, current);
    });

  return { currentUser, requirePermission, requireEmployee, withCurrentAccess };
}

export function audit(db, userId, event) {
  return db
    .prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)')
    .run(userId, event, new Date().toISOString());
}
