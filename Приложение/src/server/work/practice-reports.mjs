import {revisionProjection} from './report-revisions.mjs';
import { id, listWarehouseItemsForEmployee, movementCommandId } from '../logistics/warehouse.mjs';
import { checkDowntimeReport, reportCommand, todaySql, validateWorkItems } from './work-reports.mjs';
import { createVisitCommands, visitStateColumns } from '../database/visit-events-migration.mjs';
import { saveVisitEvent } from './visit-events.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const inputFields = new Set(['object_id', 'command_id', 'report_text', 'items', 'consumables','practice_visit_id']);
const workDate = "COALESCE(v.work_date,(p.submitted_at AT TIME ZONE 'Asia/Vladivostok')::date)::text";
const historyFrom = 'FROM local_practice_reports p LEFT JOIN local_practice_visits v ON v.report_id=p.id';
const summaryFields = `p.id AS practice_report_id,p.object_id,p.object_name,p.submitted_at,v.id AS practice_visit_id,
  v.finished_at,v.departed_at,v.departure_position,COALESCE(v.problems,'[]'::jsonb) AS problems,
  ${workDate} AS work_date,${workDate} AS report_work_date,'reported' AS status,
  false AS can_operate,false AS can_submit_report`;

// Only called by the local development profile. These records do not feed the attendance or warehouse registers.
export async function ensurePracticeReports(db) {
  await db.transaction(async tx => {
    await tx.prepare("SELECT pg_advisory_xact_lock(hashtextextended('practice-ddl:' || current_schema(),0))").get();
    await tx.exec(`CREATE TABLE IF NOT EXISTS local_practice_reports (
      id BIGSERIAL PRIMARY KEY,
      employee_id BIGINT NOT NULL REFERENCES work_employees(id) ON DELETE CASCADE,
      object_id BIGINT NOT NULL,
      object_name TEXT NOT NULL,
      command_id UUID NOT NULL UNIQUE,
      payload JSONB NOT NULL,
      report_text TEXT NOT NULL,
      report_items JSONB NOT NULL,
      consumables JSONB NOT NULL,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT statement_timestamp()
    );
    CREATE INDEX IF NOT EXISTS local_practice_reports_employee_time
      ON local_practice_reports(employee_id,submitted_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS local_practice_visits (
      id BIGSERIAL PRIMARY KEY, employee_id BIGINT NOT NULL REFERENCES work_employees(id) ON DELETE CASCADE,
      object_id BIGINT NOT NULL, work_date DATE NOT NULL DEFAULT (${todaySql}),
      report_id BIGINT UNIQUE REFERENCES local_practice_reports(id) ON DELETE CASCADE, ${visitStateColumns});
    CREATE UNIQUE INDEX IF NOT EXISTS local_practice_open ON local_practice_visits(employee_id,object_id) WHERE report_id IS NULL;
    ${createVisitCommands('local_practice_visit_commands','local_practice_visits')}`);
  });
}

export function listPracticeReports(db, employeeId) {
  return db.prepare(`SELECT ${summaryFields},NULL::bigint AS practice_object_id ${historyFrom} WHERE p.employee_id=?
    UNION ALL SELECT NULL,v.object_id,o.name,NULL,v.id,v.finished_at,v.departed_at,v.departure_position,v.problems,
      v.work_date::text,NULL,'practice',false,true,v.object_id
      FROM local_practice_visits v JOIN work_objects o ON o.id=v.object_id WHERE v.employee_id=? AND v.report_id IS NULL
    ORDER BY work_date DESC,submitted_at DESC NULLS FIRST,practice_visit_id DESC`).all(employeeId,employeeId);
}

export async function readPracticeReport(db, employeeId, reportId) {
  const row = await db.prepare(`SELECT ${summaryFields},${revisionProjection(true)} AS revision,report_text,report_items,consumables,'[]'::jsonb AS additions
    ${historyFrom} WHERE p.employee_id=? AND p.id=?`).get(employeeId, id(reportId, 'Учебный отчёт'));
  if (!row) fail(404, 'Учебный отчёт не найден.');
  return row;
}

export function readPracticeDraft(db,employeeId,objectId) {
  return db.prepare(`SELECT id AS practice_visit_id,work_date::text AS work_date,finished_at,departed_at,departure_position,problems
    FROM local_practice_visits WHERE employee_id=? AND object_id=? AND report_id IS NULL`).get(employeeId,objectId);
}

async function openPracticeVisit(tx,employeeId,objectId,visitId) {
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('practice-visit:'+employeeId+':'+objectId);
  if (visitId) {
    const visit = await tx.prepare('SELECT * FROM local_practice_visits WHERE id=? AND employee_id=? AND object_id=? FOR UPDATE')
      .get(visitId,employeeId,objectId);
    if (!visit) fail(404,'Учебное посещение не найдено.');
    return visit;
  }
  const open = await tx.prepare('SELECT * FROM local_practice_visits WHERE employee_id=? AND object_id=? AND report_id IS NULL FOR UPDATE')
    .get(employeeId,objectId);
  return open || tx.prepare('INSERT INTO local_practice_visits(employee_id,object_id) VALUES(?,?) RETURNING *').get(employeeId,objectId);
}

export async function recordPracticeEvent(tx,actor,objectId,reportId,action,input,objects) {
  const key = movementCommandId(input);
  const {practice_visit_id,...event} = input;
  const visitId = practice_visit_id == null ? null : id(practice_visit_id,'Учебное посещение');
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('local_practice_visit_commands:'+key);
  let visit;
  if (reportId) {
    visit = await tx.prepare('SELECT * FROM local_practice_visits WHERE report_id=? AND employee_id=? FOR UPDATE').get(reportId,actor.employee_id);
    if (!visit) fail(404,'Учебное посещение не найдено.');
  } else {
    const previous = await tx.prepare(`SELECT v.* FROM local_practice_visit_commands c JOIN local_practice_visits v ON v.id=c.visit_id
      WHERE c.command_id=? AND v.employee_id=? AND v.object_id=? FOR UPDATE OF v`).get(key,actor.employee_id,objectId);
    if (!previous && !await objects.employeeSite(tx,objectId,{lock:true})) fail(409,'Учебная площадка недоступна.');
    visit = previous || await openPracticeVisit(tx,actor.employee_id,objectId,visitId);
  }
  if (visitId && String(visit.id) !== String(visitId)) fail(409,'Отметка относится к другому учебному посещению.');
  const created = await saveVisitEvent(tx,visit,action,event,{practice:true,reported:Boolean(visit.report_id)});
  const row = visit.report_id ? await readPracticeReport(tx,actor.employee_id,visit.report_id) :
    await readPracticeDraft(tx,actor.employee_id,objectId);
  return {created,row};
}

async function snapshotConsumables(tx, employeeId, rows) {
  if (!rows.length) return [];
  const stock = await listWarehouseItemsForEmployee(tx, employeeId);
  const byId = new Map(stock.map(item => [item.id, item]));
  return rows.map(row => {
    const item = byId.get(row.item_id);
    if (!item) fail(400, 'Выберите расходник из личного комплекта.');
    return { item_id:item.id, name:item.name, unit:item.unit, status:'practice',
      requested_quantity:row.quantity, available_quantity:item.quantity };
  });
}

export async function submitPracticeReport(tx, actor, input, objects) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !inputFields.has(key))) {
    fail(400, 'Проверьте поля учебного отчёта.');
  }
  const objectId = id(input.object_id, 'Объект');
  const key = movementCommandId(input);
  const { report, items, consumables, payload } = reportCommand(input,true);
  const visitId = input.practice_visit_id == null ? null : id(input.practice_visit_id,'Учебное посещение');
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('practice-report:' + key);
  const previous = await tx.prepare(`SELECT id,(employee_id=? AND object_id=? AND payload=?::jsonb AND (?::bigint IS NULL OR EXISTS(
      SELECT 1 FROM local_practice_visits v WHERE v.report_id=local_practice_reports.id AND v.id=?))) AS identical
    FROM local_practice_reports WHERE command_id=?`)
    .get(actor.employee_id, objectId, payload,visitId,visitId,key);
  if (previous) {
    if (!previous.identical) fail(409, 'Этот ключ уже использован для другого учебного отчёта.');
    return { created:false, id:previous.id };
  }
  const site = await objects.employeeSite(tx, objectId, { lock:true });
  if (!site) fail(409, 'Площадка недоступна для нового учебного отчёта.');
  const visit = await openPracticeVisit(tx,actor.employee_id,objectId,visitId);
  if (visit.report_id) fail(409,'За это учебное посещение уже сдан отчёт.');
  checkDowntimeReport(visit.problems,items,consumables);
  const work = await validateWorkItems(tx, items,{employeeId:actor.employee_id,objectId,practice:true});
  const stock = await snapshotConsumables(tx, actor.employee_id, consumables);
  const row = await tx.prepare(`INSERT INTO local_practice_reports
    (employee_id,object_id,object_name,command_id,payload,report_text,report_items,consumables)
    VALUES(?,?,?,?,?::jsonb,?,?::jsonb,?::jsonb) RETURNING id`)
    .get(actor.employee_id, objectId, site.name, key, payload, report, JSON.stringify(work), JSON.stringify(stock));
  await tx.prepare('UPDATE local_practice_visits SET report_id=? WHERE id=?').run(row.id,visit.id);
  return { created:true, id:row.id };
}
