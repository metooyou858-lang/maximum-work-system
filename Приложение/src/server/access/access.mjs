import { permissionKeys, permissionErrors } from '../../../public/manager/shared/access-policy.js';

const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };

const permissionLock = 742513901;

// Take before checking transactional access or locking user rows during a dispatch.
export function lockPermissionSnapshot(tx) {
  return tx.exec(`SELECT pg_advisory_xact_lock_shared(${permissionLock})`);
}

export function validatePermissions(input) {
  if (!Array.isArray(input) || input.length > permissionKeys.length || input.some(key => typeof key !== 'string' || !permissionKeys.includes(key))) fail(400, 'Проверьте выбранные права доступа.');
  const permissions = permissionKeys.filter(key => input.includes(key));
  const errors = permissionErrors(permissions);
  if (errors.length) fail(400, errors.join(' '));
  return permissions;
}

export async function setEmployeePermissions(db, actorUserId, employeeId, input) {
  const permissions = validatePermissions(input);
  if (!Number.isSafeInteger(Number(employeeId)) || Number(employeeId) <= 0) fail(400, 'Проверьте сотрудника.');
  return db.transaction(async transaction => {
    // Serialize permission changes so two managers cannot concurrently remove the last manager.
    await transaction.exec(`SELECT pg_advisory_xact_lock(${permissionLock})`);
    const actor = await transaction.prepare("SELECT u.id FROM users u JOIN user_permissions p ON p.user_id=u.id WHERE u.id=? AND u.status='active' AND p.permission='manage_access' FOR UPDATE OF u").get(actorUserId);
    if (!actor) fail(403, 'Недостаточно прав для управления доступом.');
    const access = await transaction.prepare('SELECT employee_id, user_id, state, permissions FROM work_employee_access WHERE employee_id=? FOR UPDATE').get(employeeId);
    if (!access) fail(404, 'Сотрудник не найден.');
    if (access.user_id) {
      const target = await transaction.prepare('SELECT status FROM users WHERE id=? FOR UPDATE').get(access.user_id);
      const current = await transaction.prepare('SELECT permission FROM user_permissions WHERE user_id=? ORDER BY permission').all(access.user_id);
      if (target.status === 'active' && current.some(row => row.permission === 'manage_access') && !permissions.includes('manage_access')) {
        const other = await transaction.prepare("SELECT u.id FROM users u JOIN user_permissions p ON p.user_id=u.id WHERE u.status='active' AND p.permission='manage_access' AND u.id<>? LIMIT 1").get(access.user_id);
        if (!other) fail(409, 'Нельзя отозвать право управления доступом у последнего активного управляющего.');
      }
      await transaction.prepare('DELETE FROM user_permissions WHERE user_id=?').run(access.user_id);
      await transaction.prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,permission FROM unnest(?::TEXT[]) AS permission').run(access.user_id, permissions);
    }
    const now = new Date().toISOString();
    await transaction.prepare('UPDATE work_employee_access SET permissions=?,updated_at=? WHERE employee_id=?').run(permissions, now, employeeId);
    await transaction.prepare("INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,'update_permissions',?,'employee',?,?::JSONB)").run(actorUserId, now, employeeId, JSON.stringify({ before: access.permissions, after: permissions }));
    return { ok: true };
  });
}
