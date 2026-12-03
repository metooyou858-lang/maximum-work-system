import {revisionProjection} from './report-revisions.mjs';
import { id, movementCommandId } from '../logistics/warehouse.mjs';
import { reportAdditionsSql, reportConsumablesSql, reportItemsSql, todaySql, visitAdditionAvailableSql, visitSubmitAvailableSql } from './work-reports.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
export const assignmentStatus = `CASE WHEN a.cancelled_at IS NOT NULL THEN 'cancelled' WHEN p.id IS NOT NULL THEN 'reported'
  WHEN r.id IS NOT NULL THEN 'arrived' ELSE 'assigned' END AS status`;
const reportFields = `p.id AS report_id,${revisionProjection()} AS revision,p.report_text,p.submitted_at,${reportItemsSql} AS report_items,
  ${reportConsumablesSql} AS consumables,${reportAdditionsSql} AS additions`;
const assignmentFields = `SELECT a.id,a.id AS assignment_id,r.id AS visit_id,r.work_date::text AS visit_work_date,
  p.work_date::text AS report_work_date,
  a.work_date,a.employee_id,a.object_id,a.employee_name,a.object_name,a.contractor_name,
  a.object_latitude,a.object_longitude,a.object_radius,a.created_at,a.updated_at,a.cancelled_at,a.cancelled_reason,
  r.arrived_at,r.accuracy,r.distance_meters,r.within_radius,r.finished_at,r.departed_at,r.departure_position,r.problems,${reportFields},${assignmentStatus}`;
const assignmentFrom = ' FROM work_day_assignments a LEFT JOIN work_day_arrivals r ON r.assignment_id=a.id';
const assignmentReports = ' LEFT JOIN work_day_reports p ON p.assignment_id=a.id';
export const assignmentSelect = assignmentFields + assignmentFrom + assignmentReports;

const visitFrom = `FROM work_day_arrivals v JOIN work_objects o ON o.id=v.object_id
  LEFT JOIN work_day_assignments a ON a.id=v.assignment_id
  LEFT JOIN work_day_reports p ON p.visit_id=v.id`;
const canOperate = "a.cancelled_at IS NULL AND o.stage='production' AND o.closed_at IS NULL";
const visitAvailability = `(${visitAdditionAvailableSql}) AS can_operate,(p.id IS NULL AND ${visitSubmitAvailableSql}) AS can_submit_report`;
const visitFields = `v.id,v.id AS visit_id,v.assignment_id,v.work_date::text AS work_date,
  v.object_id,v.object_name,v.arrived_at,p.work_date::text AS report_work_date,CASE WHEN p.id IS NULL THEN 'arrived' ELSE 'reported' END AS status,
  v.finished_at,v.departed_at,v.departure_position,v.problems,${visitAvailability}`;

export async function readVisit(db, employeeId, visitId, objects) {
  const visit = await db.prepare(`SELECT ${visitFields},
    v.employee_id,v.employee_name,v.contractor_name,v.object_latitude,v.object_longitude,v.object_radius,
    v.latitude,v.longitude,v.accuracy,v.distance_meters,v.within_radius,v.arrived_at AS created_at,v.arrived_at AS updated_at,
    a.cancelled_at,COALESCE(a.cancelled_reason,'') AS cancelled_reason,${reportFields}
    ${visitFrom} WHERE v.id=? AND v.employee_id=?`).get(visitId, employeeId);
  if (!visit) fail(404, 'Посещение не найдено.');
  visit.shared_customer_contacts = visit.assignment_id && visit.can_operate ? await objects.sharedContacts(visit.object_id, db) : [];
  return visit;
}

export async function listVisits(db, employeeId, objects) {
  const { date } = await db.prepare(`SELECT ${todaySql}::text AS date`).get();
  const history = await db.prepare(`SELECT ${visitFields}
    ${visitFrom} WHERE v.employee_id=? AND v.work_date<=?
    UNION ALL
    SELECT a.id,NULL::bigint AS visit_id,a.id AS assignment_id,a.work_date::text AS work_date,
      a.object_id,a.object_name,NULL AS arrived_at,p.work_date::text AS report_work_date,${assignmentStatus},
      NULL::timestamptz,NULL::timestamptz,NULL::jsonb,'[]'::jsonb,(${canOperate} AND p.id IS NULL) AS can_operate,false AS can_submit_report
    FROM work_day_assignments a JOIN work_objects o ON o.id=a.object_id
    LEFT JOIN work_day_arrivals r ON r.assignment_id=a.id
    LEFT JOIN work_day_reports p ON p.assignment_id=a.id AND p.visit_id IS NULL
    WHERE a.employee_id=? AND a.work_date<=? AND r.id IS NULL
    ORDER BY work_date DESC,arrived_at DESC NULLS LAST,id DESC`).all(employeeId, date, employeeId, date);
  const assignment = await db.prepare(`${assignmentFields},EXISTS(SELECT 1 FROM work_day_arrivals v WHERE v.assignment_id=a.id) AS has_linked_visit,
    (${canOperate}) AS contacts_open
    ${assignmentFrom} AND r.work_date=a.work_date ${assignmentReports} AND (p.visit_id IS NULL OR p.visit_id=r.id)
    JOIN work_objects o ON o.id=a.object_id
    WHERE a.employee_id=? AND a.work_date=? AND a.cancelled_at IS NULL AND o.stage IN ('production','work_completed')`).get(employeeId, date);
  if (assignment) {
    const row = history.find(entry => entry.assignment_id === assignment.id && entry.work_date === date);
    assignment.work_date = date;
    assignment.can_operate = row?.can_operate ?? false;
    assignment.can_submit_report = row?.can_submit_report ?? false;
    assignment.can_arrive = assignment.status === 'assigned' && !assignment.has_linked_visit && Boolean(await objects.employeeSite(db, assignment.object_id));
    assignment.visit_on_another_date = assignment.has_linked_visit && assignment.visit_id === null;
    assignment.shared_customer_contacts = assignment.contacts_open ? await objects.sharedContacts(assignment.object_id, db) : [];
    delete assignment.has_linked_visit;
    delete assignment.contacts_open;
  }
  return { date, assignment: assignment ?? null, history };
}

export function coordinate(value, min, max) {
  if (typeof value === 'string' && value.trim()) value = Number(value);
  if (!Number.isFinite(value) || value < min || value > max) fail(400, 'Не удалось получить корректную геопозицию.');
  return value;
}

export function distanceMeters(fromLatitude, fromLongitude, toLatitude, toLongitude) {
  const radians = degrees => degrees * Math.PI / 180;
  const latitudeDelta = radians(toLatitude - fromLatitude);
  const longitudeDelta = radians(toLongitude - fromLongitude);
  const a = Math.sin(latitudeDelta / 2) ** 2 + Math.cos(radians(fromLatitude)) * Math.cos(radians(toLatitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return Math.round(6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(a))));
}

// Call after locking the assignment so this statement sees arrivals committed while the lock was pending.
export function assignmentHasWork(tx, assignmentId) {
  return tx.prepare(`SELECT 1 FROM work_day_arrivals WHERE assignment_id=?
    UNION ALL SELECT 1 FROM work_day_reports WHERE assignment_id=? LIMIT 1`).get(assignmentId, assignmentId);
}

async function lockVisitPlan(tx, employeeId, objectId, assignmentId) {
  const fields = 'SELECT id,object_id,work_date::text AS work_date FROM work_day_assignments WHERE employee_id=? AND cancelled_at IS NULL';
  const readClock = () => tx.prepare(`SELECT statement_timestamp() AS instant,
    (statement_timestamp() AT TIME ZONE 'Asia/Vladivostok')::date::text AS date,
    full_name AS employee_name FROM work_employees WHERE id=?`).get(employeeId);
  if (assignmentId) {
    const plan = await tx.prepare(fields + ' AND id=? FOR UPDATE').get(employeeId, assignmentId);
    if (!plan) fail(404, 'Назначение не найдено.');
    const clock = await readClock();
    if (plan.object_id !== objectId || plan.work_date !== clock.date) fail(409, 'Назначение не соответствует объекту или сегодняшней дате.');
    return { plan, ...clock };
  }
  let clock = await readClock();
  while (true) {
    const day = clock.date;
    const plan = await tx.prepare(fields + ' AND object_id=? AND work_date=? FOR UPDATE').get(employeeId, objectId, day);
    clock = await readClock();
    // If waiting for the plan crossed midnight, match the employee's new working day.
    if (clock.date === day) return { plan, ...clock };
  }
}

// Both entry points lock the object before the assignment, as do scheduling and cancellation.
export async function recordVisit(tx, actor, input, objects, legacyAssignmentId = null) {
  const allowed = ['latitude','longitude','accuracy','command_id', ...(legacyAssignmentId ? [] : ['assignment_id','object_id'])];
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !allowed.includes(key))) {
    fail(400, 'В отметке прибытия есть неподдерживаемые поля.');
  }
  const latitude = coordinate(input.latitude, -90, 90);
  const longitude = coordinate(input.longitude, -180, 180);
  const accuracy = coordinate(input.accuracy, 0, 10000);
  const commandId = legacyAssignmentId && !Object.hasOwn(input, 'command_id') ? null : movementCommandId(input);
  const assignmentId = legacyAssignmentId ?? (input.assignment_id == null ? null : id(input.assignment_id, 'Назначение'));
  let objectId = legacyAssignmentId ? null : id(input.object_id, 'Объект');
  if (legacyAssignmentId) {
    const plan = await tx.prepare('SELECT object_id FROM work_day_assignments WHERE id=? AND employee_id=? AND cancelled_at IS NULL').get(assignmentId, actor.employee_id);
    if (!plan) fail(404, 'Назначение не найдено.');
    objectId = plan.object_id;
  }
  const payload = JSON.stringify({ object_id: objectId, assignment_id: assignmentId, latitude, longitude, accuracy });
  if (commandId) {
    await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('work-visit:' + commandId);
    const previous = await tx.prepare(`SELECT id,employee_id=? AND command_payload=?::jsonb AS identical
      FROM work_day_arrivals WHERE command_id=?`).get(actor.employee_id, payload, commandId);
    if (previous) {
      if (!previous.identical) fail(409, 'Этот ключ уже использован для другого прибытия.');
      return { created: false, id: previous.id };
    }
  }
  const site = await objects.employeeSite(tx, objectId, { lock: true });
  if (!site) fail(409, 'Площадка недоступна для прибытия. Обновите список объектов.');
  const { plan, instant, date, employee_name } = await lockVisitPlan(tx, actor.employee_id, objectId, assignmentId);
  const now = instant.toISOString();
  let linkedPlan = plan?.id ?? null;
  if (plan) {
    const occupied = await assignmentHasWork(tx, plan.id);
    if (occupied && assignmentId) fail(409, 'Прибытие по назначению уже отмечено или отчёт сдан.');
    if (occupied) linkedPlan = null;
  }
  const distance = distanceMeters(latitude, longitude, site.latitude, site.longitude);
  const visit = await tx.prepare(`INSERT INTO work_day_arrivals
    (assignment_id,employee_id,object_id,work_date,employee_name,object_name,contractor_name,object_latitude,object_longitude,
      object_radius,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at,command_id,command_payload)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?::jsonb) RETURNING id`).get(
    linkedPlan,actor.employee_id,site.id,date,employee_name,site.name,site.contractor_name,
    site.latitude,site.longitude,site.radius,latitude,longitude,accuracy,distance,Number(distance <= site.radius),now,commandId,commandId ? payload : null);
  await tx.prepare("INSERT INTO audit_log(user_id,event,created_at) VALUES(?,'mark_arrival',?)").run(actor.id, now);
  return { created: true, id: visit.id };
}
