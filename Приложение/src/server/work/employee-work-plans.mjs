import { randomUUID } from 'node:crypto';
import { planTable } from '../database/employee-work-plans-migration.mjs';
import { calculatePlanFacts } from './work-plan-facts.mjs';
import { id, movementCommandId } from '../logistics/warehouse.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const todaySql = "(statement_timestamp() AT TIME ZONE 'Asia/Vladivostok')::date";
const createdWorkDateSql = "((p.history->0->>'changed_at')::timestamptz AT TIME ZONE 'Asia/Vladivostok')::date";

function forecastText(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500 || value.includes('\0')) {
    fail(400, `Укажите ${label} (до 500 символов).`);
  }
  return value.trim();
}

function normalizeDates(raw) {
  if (!Array.isArray(raw) || raw.length > 366) fail(400, 'Выберите до 366 рабочих дат.');
  for (const date of raw) {
    if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)
      || Number.isNaN(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) fail(400, 'Проверьте рабочие даты.');
  }
  return [...new Set(raw)].sort();
}

const workFields = ['catalog_item_id','location','equipment','planned_quantity','unit'];

function checkFields(input, fields) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k=>!fields.includes(k))) {
    fail(400, 'Проверьте поля плана работ.');
  }
}

function fieldList(input, editing) {
  if (input && Object.hasOwn(input,'finish')) fail(400,'Выполнение плана подтверждается сданным отчётом. В плане можно менять даты выходов.');
  const grouped = input && Object.hasOwn(input,'items');
  const fields = editing ? ['command_id','version',grouped ? 'items' : 'work_dates'] :
    ['command_id','object_id','work_dates',...(grouped ? ['items'] : workFields)];
  checkFields(input,fields);
  if (grouped) {
    if (!Array.isArray(input.items) || !input.items.length) fail(400,'Добавьте хотя бы одну работу в план.');
    for (const item of input.items) checkFields(item,workFields);
  }
}

export function lockEmployeeSchedule(tx, employeeId, practice=false) {
  return tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(planTable(practice) + ':' + employeeId);
}

const conflict = date => fail(409, `На ${date} уже запланирована работа на другом объекте. Измените выбранные даты.`);

async function occupyDates(tx, actor, site, dates, practice) {
  if (!dates.length) return;
  if (practice) {
    const clash = await tx.prepare(`SELECT day::text AS day FROM local_practice_work_plans p CROSS JOIN unnest(p.work_dates) AS day
      WHERE employee_id=? AND object_id<>? AND day=ANY(?::date[]) ORDER BY day LIMIT 1`).get(actor.employee_id,site.id,dates);
    if (clash) conflict(clash.day);
    return;
  }
  const existing = await tx.prepare(`SELECT work_date::text AS date,object_id FROM work_day_assignments
    WHERE employee_id=? AND work_date=ANY(?::date[]) AND cancelled_at IS NULL ORDER BY work_date FOR UPDATE`).all(actor.employee_id,dates);
  const assigned = new Set();
  for (const slot of existing) {
    if (slot.object_id !== site.id) conflict(slot.date);
    assigned.add(slot.date);
  }
  const missing = dates.filter(d=>!assigned.has(d));
  if (missing.length) await tx.prepare(`INSERT INTO work_day_assignments
    (work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,
      created_by,created_at,updated_at,from_employee_plan)
    SELECT day,e.id,?,e.full_name,?,?,?,?,?,?,statement_timestamp()::text,statement_timestamp()::text,true
    FROM unnest(?::date[]) AS day CROSS JOIN work_employees e WHERE e.id=?`)
    .run(site.id,site.name,site.contractor_name,site.latitude,site.longitude,site.radius,actor.id,missing,actor.employee_id);
}

async function releaseDates(tx, actor, siteId, removed) {
  if (!removed.length) return;
  await tx.prepare(`UPDATE work_day_assignments a SET cancelled_at=statement_timestamp()::text,cancelled_by=?,
    cancelled_reason='Сотрудник уточнил будущие дни плана',updated_at=statement_timestamp()::text
    WHERE a.employee_id=? AND a.object_id=? AND a.work_date=ANY(?::date[]) AND a.work_date>${todaySql}
      AND a.from_employee_plan AND a.cancelled_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM employee_work_plans p WHERE p.employee_id=a.employee_id AND p.object_id=a.object_id AND a.work_date=ANY(p.work_dates))
      AND NOT EXISTS(SELECT 1 FROM work_day_arrivals v WHERE v.assignment_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM work_day_reports r WHERE r.assignment_id=a.id)`).run(actor.id,actor.employee_id,siteId,removed);
}

// A foreman's explicit change removes that day from the affected forecasts and retains their prior versions.
export async function removeAssignmentPlanDate(tx, assignmentId, actorId) {
  await tx.prepare(`UPDATE employee_work_plans p SET work_dates=array_remove(p.work_dates,a.work_date),version=p.version+1,
    history=p.history || jsonb_build_array(jsonb_build_object('version',p.version+1,'work_dates',array_remove(p.work_dates,a.work_date),
      'changed_at',statement_timestamp(),'changed_by',?::bigint,'reason','assignment_changed'))
    FROM work_day_assignments a WHERE a.id=? AND a.employee_id=p.employee_id AND a.object_id=p.object_id AND a.work_date=ANY(p.work_dates)`)
    .run(actorId,assignmentId);
}

function fullDayStop(practice) {
  const submittedVisit = practice ? 'local_practice_visits v JOIN local_practice_reports r ON r.id=v.report_id' :
    'work_day_arrivals v JOIN work_day_reports r ON r.visit_id=v.id';
  return `EXISTS(SELECT 1 FROM ${submittedVisit}
    WHERE v.object_id=p.object_id AND v.employee_id=p.employee_id AND v.work_date=ANY(p.work_dates)
    AND v.problems @> '[{"full_day":true}]'::jsonb
    AND r.submitted_at::timestamptz >= (p.history->0->>'changed_at')::timestamptz)`;
}

function submittedLines(practice) {
  if (practice) return `SELECT r.employee_id,r.object_id,(i.line->>'catalog_item_id')::bigint AS catalog_item_id,
    i.line->>'plan_item_id' AS plan_item_id,i.line->>'work_name' AS work_name,
    (i.line->>'quantity')::integer AS quantity,COALESCE(i.line->>'unit','шт') AS unit,
    COALESCE(v.work_date,(r.submitted_at AT TIME ZONE 'Asia/Vladivostok')::date) AS work_date,
    r.submitted_at,r.id AS report_order,i.ordinality AS line_order FROM local_practice_reports r
    LEFT JOIN local_practice_visits v ON v.report_id=r.id
    CROSS JOIN LATERAL jsonb_array_elements(r.report_items) WITH ORDINALITY AS i(line,ordinality)`;
  return `SELECT COALESCE(v.employee_id,a.employee_id) AS employee_id,COALESCE(v.object_id,a.object_id) AS object_id,
    i.catalog_item_id,i.plan_item_id::text,i.work_name,i.quantity,'шт' AS unit,COALESCE(v.work_date,a.work_date) AS work_date,
    i.created_at::timestamptz AS submitted_at,r.id AS report_order,i.id AS line_order
    FROM work_day_reports r JOIN work_report_items i ON i.report_id=r.id
    LEFT JOIN work_day_arrivals v ON v.id=r.visit_id LEFT JOIN work_day_assignments a ON a.id=r.assignment_id`;
}

const planColumns = `p.id::text,p.group_id,p.version,p.employee_id::text,e.full_name AS employee_name,p.object_id::text,o.name AS object_name,
  p.catalog_item_id::text,p.work_name,p.location,p.equipment,p.planned_quantity,p.unit,p.work_dates::text[] AS work_dates,
  p.original_dates::text[] AS original_dates,p.history`;
const planNames = 'JOIN work_objects o ON o.id=p.object_id JOIN work_employees e ON e.id=p.employee_id';

async function selectPlans(db, condition, args, { practice=false, facts=true, objectId }={}) {
  const table = planTable(practice);
  if (!facts) {
    const items = await db.prepare(`SELECT ${planColumns} FROM ${table} p ${planNames}
      WHERE ${condition} ORDER BY p.id DESC`).all(...args);
    return {items};
  }

  // A single snapshot includes competing positions even for a one-position or one-day view.
  // Object views additionally include work for which no employee forecast exists.
  const lineFilter = objectId !== undefined ? 'w.object_id=?' :
    'EXISTS(SELECT 1 FROM scope s WHERE (s.employee_id,s.object_id,s.catalog_item_id)=(w.employee_id,w.object_id,w.catalog_item_id))';
  const snapshot = await db.prepare(`WITH selected AS (
      SELECT p.id,p.employee_id,p.object_id,p.catalog_item_id FROM ${table} p WHERE ${condition}
    ), scope AS (SELECT DISTINCT employee_id,object_id,catalog_item_id FROM selected), plans AS (
      SELECT ${planColumns},p.id AS sort_id,t.id IS NOT NULL AS visible,${fullDayStop(practice)} AS full_day_stop,
        ${createdWorkDateSql} AS created_work_date
      FROM scope s JOIN ${table} p USING(employee_id,object_id,catalog_item_id)
      ${planNames} LEFT JOIN selected t ON t.id=p.id
    ), reported AS (${submittedLines(practice)}), work AS (
      SELECT w.employee_id::text,w.object_id::text,w.catalog_item_id::text,w.plan_item_id,w.work_name,w.quantity,w.unit,
        w.work_date,w.submitted_at,w.report_order,w.line_order FROM reported w WHERE ${lineFilter}
    ) SELECT COALESCE((SELECT jsonb_agg(to_jsonb(p)-'sort_id' ORDER BY p.sort_id DESC) FROM plans p),'[]') AS plans,
      COALESCE((SELECT jsonb_agg(to_jsonb(w)-'report_order'-'line_order'
        ORDER BY w.submitted_at,w.report_order,w.line_order) FROM work w),'[]') AS work`)
    .get(...args,...(objectId === undefined ? [] : [objectId]));
  const extra_work = calculatePlanFacts(snapshot.plans,snapshot.work);
  const items = snapshot.plans.filter(row => row.visible);
  for (const row of items) delete row.visible;
  return {items,extra_work};
}

export async function listEmployeeWorkPlans(db, employeeId, practice=false) {
  const { date } = await db.prepare(`SELECT ${todaySql}::text AS date`).get();
  const {items} = await selectPlans(db,'p.employee_id=?',[employeeId],{practice});
  const schedule = practice ? await db.prepare(`SELECT DISTINCT d::text AS work_date,p.object_id,o.name AS object_name
    FROM local_practice_work_plans p JOIN work_objects o ON o.id=p.object_id CROSS JOIN unnest(p.work_dates) d
    WHERE p.employee_id=? AND d>=? ORDER BY work_date`).all(employeeId,date) :
    await db.prepare(`SELECT work_date::text AS work_date,object_id,object_name FROM work_day_assignments
      WHERE employee_id=? AND work_date>=? AND cancelled_at IS NULL ORDER BY work_date`).all(employeeId,date);
  return { items,schedule,date,practice };
}

export async function dayWorkPlans(db, date, options) {
  const onDate = `?::date=ANY(p.work_dates) AND COALESCE(${createdWorkDateSql},'-infinity'::date)<=?::date`;
  return (await selectPlans(db,onDate,[date,date],options)).items;
}

export async function objectWorkPlan(db, objectId, { practice=false, facts=true }={}) {
  const forecast = await selectPlans(db,'p.object_id=?',[objectId],{practice,facts,objectId});
  const {items} = forecast;
  const work_dates = [...new Set(items.flatMap(row=>row.work_dates))].sort();
  const {date}=await db.prepare(`SELECT ${todaySql}::text AS date`).get();
  const remainingDates = work_dates.filter(d => d >= date);
  return { ...forecast,work_dates,day_count:work_dates.length,remaining_day_count:remainingDates.length,
    last_remaining_date:remainingDates.at(-1)??null,last_date:work_dates.at(-1) ?? null };
}

export async function saveEmployeePlan(tx, actor, objects, input, target, practice=false) {
  const table = planTable(practice);
  fieldList(input,Boolean(target));
  const key = movementCommandId(input);
  const { command_id, ...changes } = input;
  const payload = JSON.stringify({target,changes});
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(table + '-command:' + key);
  await lockEmployeeSchedule(tx,actor.employee_id,practice);
  const previous = await tx.prepare(`SELECT plan_id,employee_id=? AND payload=?::jsonb AS identical FROM ${table}_commands WHERE command_id=?`)
    .get(actor.employee_id,payload,key);
  const read = async planId => (await selectPlans(tx,'p.id=? AND p.employee_id=?',[planId,actor.employee_id],{practice})).items[0];
  if (previous) {
    if (!previous.identical) fail(409,'Этот ключ уже использован для другой команды планирования.');
    return {created:false,plan:await read(previous.plan_id)};
  }
  const { date } = await tx.prepare(`SELECT ${todaySql}::text AS date`).get();
  const members = target ? (await selectPlans(tx,
    `p.employee_id=? AND p.group_id=(SELECT group_id FROM ${table} WHERE id=? AND employee_id=?)`,
    [actor.employee_id,target,actor.employee_id],{practice})).items : [];
  const current = members.find(row => row.id===target);
  if (target && !current) fail(404,'Позиция плана не найдена.');
  if (target && (!Number.isSafeInteger(input.version) || input.version<1)) fail(400,'Укажите версию плана.');
  if (target && members.some(row => row.version!==input.version)) fail(409,'План уже изменился. Загрузите его снова.');
  const appending = Boolean(current && input.items);
  const dates = appending ? current.work_dates : normalizeDates(input.work_dates);
  if (appending && !dates.some(day=>day>=date)) fail(409,'Добавить работу можно в план с выходом сегодня или в будущем.');
  if (!target && !dates.length) fail(400,'Выберите хотя бы один рабочий день.');
  if (!target && dates.some(d=>d<date)) fail(400,'Новую работу можно планировать с сегодняшнего дня.');
  if (target && (current.work_dates.some(d=>d<=date && !dates.includes(d)) || dates.some(d=>d<=date && !current.work_dates.includes(d)))) {
    fail(409,'Изменить можно только будущие дни. Сохраните уже начавшиеся даты.');
  }
  const objectId = current?.object_id ?? id(input.object_id,'Объект');
  const added = dates.filter(d=>!current?.work_dates.includes(d));
  if (current && (appending || added.length) && members.every(row => row.planned_quantity == null)) {
    fail(409,'В этом плане не указан объём. Для новых работ и выходов составьте отдельный план с объёмом.');
  }
  if (current && (appending || added.length) && members.every(row => row.finished)) fail(409,'План уже выполнен по отчётам. Можно снять оставшиеся будущие выходы.');
  // Removing future days must also work after the site advances to work_completed.
  if (!current || appending || added.length) {
    const site = await objects.employeeSite(tx,objectId,{lock:true});
    if (!site) fail(409,'Объект недоступен для планирования.');
    await occupyDates(tx,actor,site,added,practice);
  }
  const version = (current?.version ?? 0)+1;
  const change = {version,work_dates:dates,changed_by:actor.id,changed_at:new Date().toISOString()};
  if (current) {
    const history = JSON.stringify([{...change,reason:appending ? 'items_added' : 'updated'}]);
    await tx.prepare(`UPDATE ${table} SET work_dates=?::date[],history=history || ?::jsonb,version=? WHERE group_id=? AND employee_id=?`)
      .run(dates,history,version,current.group_id,actor.employee_id);
    if (!practice && !appending) await releaseDates(tx,actor,objectId,current.work_dates.filter(d=>!dates.includes(d)));
  }
  let planId = target;
  if (!current || appending) {
    const groupId = current?.group_id ?? randomUUID();
    const history = JSON.stringify([{...change,reason:'created'}]);
    for (const item of input.items ?? [input]) {
      const quantity = item.planned_quantity;
      if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 2147483647) {
        fail(400,'Укажите плановый объём работы — целое положительное количество.');
      }
      const catalog = await tx.prepare('SELECT id,name FROM work_catalog_items WHERE id=? AND active=1')
        .get(id(item.catalog_item_id,'Вид работы'));
      if (!catalog) fail(400,'Выберите вид работы из действующего справочника.');
      if (item.unit!==undefined && item.unit!=='шт') fail(400,'Количество для этой работы указывается в штуках.');
      const saved = await tx.prepare(`INSERT INTO ${table}(group_id,employee_id,object_id,catalog_item_id,work_name,location,equipment,
        planned_quantity,unit,work_dates,original_dates,history,version) VALUES(?,?,?,?,?,?,?,?,'шт',?::date[],?::date[],?::jsonb,?) RETURNING id`)
        .get(groupId,actor.employee_id,objectId,catalog.id,catalog.name,forecastText(item.location,'место работ'),
          forecastText(item.equipment,'планируемое оборудование'),quantity,dates,dates,history,version);
      planId ??= saved.id;
    }
  }
  await tx.prepare(`INSERT INTO ${table}_commands(command_id,plan_id,employee_id,payload) VALUES(?,?,?,?::jsonb)`).run(key,planId,actor.employee_id,payload);
  return {created:!current,plan:await read(planId)};
}

export async function validatePlanLink(tx, raw, item, { employeeId,objectId,practice=false }={}) {
  if (raw.plan_item_id==null || raw.plan_item_id==='') return;
  const planId = id(raw.plan_item_id,'Позиция плана');
  const plan = await tx.prepare(`SELECT catalog_item_id,unit FROM ${planTable(practice)}
    WHERE id=? AND employee_id=? AND object_id=? FOR SHARE`).get(planId,employeeId,objectId);
  if (!plan || String(plan.catalog_item_id)!==String(item.catalog_item_id) || plan.unit!=='шт') {
    fail(400,'Выберите свою позицию плана на фактическом объекте с тем же видом работ и единицей.');
  }
  item.plan_item_id=planId;
}
