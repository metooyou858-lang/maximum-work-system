import { httpError } from '../http/messages.mjs';
import { lockEmployeeSchedule, removeAssignmentPlanDate } from './employee-work-plans.mjs';
import { assignmentHasWork, assignmentSelect } from './work-visits.mjs';

export function workDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))
    throw httpError(400, 'Проверьте дату рабочего дня.');
  return value;
}

async function assignmentSnapshot(db, date, employeeId, objectId) {
  const [employee, object, existing] = await Promise.all([
    db
      .prepare(
        "SELECT e.id, e.full_name FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id WHERE e.id=? AND a.state='active'"
      )
      .get(employeeId),
    db
      .prepare(
        'SELECT id, name, address, contractor_name, latitude, longitude, radius, address_verified, stage FROM work_objects WHERE id=?'
      )
      .get(objectId),
    db
      .prepare(
        `SELECT a.id,a.updated_at,r.id AS arrival_id FROM work_day_assignments a
          LEFT JOIN work_day_arrivals r ON r.assignment_id=a.id
          WHERE a.work_date=? AND a.employee_id=? AND a.cancelled_at IS NULL`
      )
      .get(date, employeeId),
  ]);
  if (!employee) throw httpError(409, 'Сначала активируйте учётную запись сотрудника.');
  if (!object) throw httpError(404, 'Объект не найден.');
  if (object.stage !== 'production') throw httpError(409, 'Сначала зафиксируйте объект и передайте его на производство.');
  const latitude = Number(object.latitude);
  const longitude = Number(object.longitude);
  const radius = Number(object.radius);
  if (
    Number(object.address_verified) !== 1 ||
    object.latitude === null ||
    object.longitude === null ||
    !Number.isFinite(latitude) ||
    !Number.isFinite(longitude) ||
    !Number.isInteger(radius) ||
    radius < 10 ||
    radius > 5000
  ) {
    throw httpError(409, 'Перед назначением дополните объект: выберите место на карте и укажите радиус.');
  }
  if (existing?.arrival_id) throw httpError(409, 'Нельзя изменить назначение после отметки прибытия.');
  return { employee, object, existing, latitude, longitude, radius };
}

async function lockSlot(tx, date, employeeId, existing) {
  await lockEmployeeSchedule(tx, employeeId);
  const slot = await tx
    .prepare('SELECT id,updated_at FROM work_day_assignments WHERE employee_id=? AND work_date=? AND cancelled_at IS NULL')
    .get(employeeId, date);
  if (existing?.id !== slot?.id || existing?.updated_at !== slot?.updated_at) {
    throw httpError(409, 'Назначение на ' + date + ' изменилось. Обновите рабочий день.');
  }
}

async function persistAssignment(tx, date, manager, snapshot, now) {
  const { employee, object, existing, latitude, longitude, radius } = snapshot;
  const fields = [object.id, employee.full_name, object.name, object.contractor_name, latitude, longitude, radius];
  if (!existing) {
    const created = await tx
      .prepare(
        `INSERT INTO work_day_assignments
      (work_date, employee_id, object_id, employee_name, object_name, contractor_name, object_latitude,
       object_longitude, object_radius, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
      )
      .run(date, employee.id, ...fields, manager.id, now, now);
    return created.lastInsertRowid;
  }
  const live = await tx.prepare('SELECT object_id,cancelled_at FROM work_day_assignments WHERE id=? FOR UPDATE').get(existing.id);
  if (!live || live.cancelled_at || (await assignmentHasWork(tx, existing.id))) {
    throw httpError(409, 'Назначение изменилось, прибытие уже отмечено или отчёт сдан. Обновите рабочий день.');
  }
  if (live.object_id !== object.id) await removeAssignmentPlanDate(tx, existing.id, manager.id);
  await tx
    .prepare(
      `UPDATE work_day_assignments SET from_employee_plan=false, object_id=?, employee_name=?,
    object_name=?, contractor_name=?, object_latitude=?, object_longitude=?, object_radius=?, updated_at=?
    WHERE id=? AND cancelled_at IS NULL`
    )
    .run(...fields, now, existing.id);
  return existing.id;
}

export async function saveAssignment(db, objectService, manager, input) {
  const date = workDate(input.date);
  const employeeId = Number(input.employee_id);
  const objectId = Number(input.object_id);
  if (!Number.isInteger(employeeId) || !Number.isInteger(objectId)) throw httpError(400, 'Выберите сотрудника и объект.');
  const snapshot = await assignmentSnapshot(db, date, employeeId, objectId);
  const now = new Date().toISOString();
  const assignmentId = await db.transaction(async (tx) => {
    await lockSlot(tx, date, employeeId, snapshot.existing);
    const current = await tx.prepare('SELECT stage FROM work_objects WHERE id=? FOR SHARE').get(objectId);
    if (current?.stage !== 'production')
      throw httpError(409, 'Объект больше не находится на производстве. Обновите рабочий день.');
    await objectService.assertWorkAdmission(tx, objectId, manager);
    const id = await persistAssignment(tx, date, manager, snapshot, now);
    const event = snapshot.existing ? 'update_work_assignment' : 'create_work_assignment';
    await tx.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(manager.id, event, now);
    return id;
  });
  return { created: !snapshot.existing, assignment: await db.prepare(assignmentSelect + ' WHERE a.id=?').get(assignmentId) };
}

export async function cancelAssignment(db, actor, id, input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => key !== 'reason') ||
    typeof input.reason !== 'string' ||
    !input.reason.trim() ||
    input.reason.trim().length > 500
  ) {
    throw httpError(400, 'Укажите причину отмены до 500 символов.');
  }
  await db.transaction(async (tx) => {
    const first = await tx.prepare('SELECT object_id,employee_id FROM work_day_assignments WHERE id=?').get(id);
    if (!first) throw httpError(404, 'Назначение не найдено.');
    await lockEmployeeSchedule(tx, first.employee_id);
    await tx.prepare('SELECT id FROM work_objects WHERE id=? FOR SHARE').get(first.object_id);
    const row = await tx.prepare('SELECT object_id,cancelled_at FROM work_day_assignments WHERE id=? FOR UPDATE').get(id);
    if (row.object_id !== first.object_id || (await assignmentHasWork(tx, id)))
      throw httpError(409, 'Отмена доступна только до прибытия и сдачи отчёта. Обновите рабочий день.');
    if (row.cancelled_at) return;
    const now = new Date().toISOString();
    await removeAssignmentPlanDate(tx, id, actor.id);
    await tx
      .prepare('UPDATE work_day_assignments SET cancelled_at=?,cancelled_by=?,cancelled_reason=?,updated_at=? WHERE id=?')
      .run(now, actor.id, input.reason.trim(), now, id);
    await tx
      .prepare(
        "INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,'cancel_work_assignment',?,'work_assignment',?,?)"
      )
      .run(actor.id, now, id, JSON.stringify({ reason: input.reason.trim() }));
  });
  return db.prepare(assignmentSelect + ' WHERE a.id=?').get(id);
}
