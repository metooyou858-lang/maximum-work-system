import { validatePlanLink } from './employee-work-plans.mjs';
import { id, listWarehouseItemsForEmployee, movementCommandId, normalizeConsumptions, recordWarehouseReportConsumptions } from '../logistics/warehouse.mjs';
import { reportMeasurements } from './report-measurements.mjs';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

const itemRows = partFilter => `COALESCE((SELECT json_agg(json_build_object(
    'id', i.id, 'catalog_item_id',i.catalog_item_id, 'plan_item_id',i.plan_item_id::text, 'purpose_id',i.purpose_id, 'work_name', i.work_name, 'purpose_name', i.purpose_name, 'shape', i.shape,
    'diameter_mm', i.diameter_mm, 'width_mm', i.width_mm, 'height_mm', i.height_mm,
    'thickness_mm', i.thickness_mm, 'position', i.position, 'wall_height_group', i.wall_height_group,
    'work_zone', i.work_zone, 'work_level', i.work_level, 'work_height_mm', i.work_height_mm,
    'location_level_type', i.location_level_type, 'floor_number', i.floor_number,
    'location_part_type', i.location_part_type, 'part_number', i.part_number, 'section_number', i.section_number,
    'execution_method', i.execution_method, 'component_diameter_mm', i.component_diameter_mm,
    'component_hole_quantity', i.component_hole_quantity, 'quantity', i.quantity, 'comment_text', i.comment_text,
    'work_details',i.work_details
  ) ORDER BY i.id) FROM work_report_items i WHERE i.report_id=p.id AND ${partFilter}), '[]'::json)`;
const consumableRows = partFilter => `COALESCE((SELECT json_agg(json_build_object(
    'item_id', c.item_id::text, 'name', i.name, 'unit', i.unit, 'status', c.status, 'reason', c.reason,
    'requested_quantity', c.requested_quantity::text, 'available_quantity', c.available_quantity::text
  ) ORDER BY i.name,i.id) FROM warehouse_report_consumptions c JOIN warehouse_items i ON i.id=c.item_id
    WHERE c.report_id=p.id AND ${partFilter}), '[]'::json)`;
export const reportItemsSql = itemRows('i.addition_id IS NULL');
export const reportConsumablesSql = consumableRows('c.addition_id IS NULL');
export const reportAdditionsSql = `COALESCE((SELECT json_agg(json_build_object(
  'id', x.id::text, 'author_name', x.author_name, 'submitted_at', x.submitted_at, 'report_text', x.report_text,
  'report_items', ${itemRows('i.addition_id=x.id')}, 'consumables', ${consumableRows('c.addition_id=x.id')}
) ORDER BY x.id) FROM work_report_additions x WHERE x.report_id=p.id), '[]'::json)`;

const positiveInteger = (value, label, maximum = 5000) => {
  const number = typeof value === 'string' ? Number(value) : value;
  if (!Number.isInteger(number) || number < 1 || number > maximum) {
    const error = new Error(`Проверьте поле «${label}».`);
    error.status = 400;
    throw error;
  }
  return number;
};

function reportContent(input,allowEmpty) {
  const report = typeof input?.report_text === 'string' ? input.report_text.trim() : '';
  if (report.length > 2000 || report.includes('\0')) fail(400, 'Проверьте комментарий к отчёту (до 2000 символов).');
  if (!Array.isArray(input?.items) || (!allowEmpty && !input.items.length) || input.items.length > 50) fail(400, 'Добавьте от одной до 50 строк выполненных работ.');
  return { report, items: input.items };
}

export async function validateWorkItems(db, items, context = {}) {
  const validatedItems = [];
  for (const raw of items) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(400, 'Проверьте строку работы.');
    if (raw.unit != null && raw.unit !== 'шт') fail(400, 'Укажите количество выполненных работ в штуках.');
    const catalogId = positiveInteger(raw.catalog_item_id, 'Работа');
    const catalog = await db.prepare('SELECT id, code, name, shape FROM work_catalog_items WHERE id=? AND active=1').get(catalogId);
    if (!catalog) fail(400, 'Выберите работу из действующего справочника.');
    const purposeId = catalog.shape === 'linear' ? null : positiveInteger(raw.purpose_id, 'Назначение');
    const purpose = purposeId && await db.prepare('SELECT id, name FROM work_purposes WHERE id=? AND active=1').get(purposeId);
    if (purposeId && !purpose) fail(400, 'Выберите назначение из действующего справочника.');
    const position = ['floor', 'wall', 'ceiling'].includes(raw.position) ? raw.position : null;
    if (!position) fail(400, 'Выберите положение: пол, стена или потолок.');
    const levelLabels = { basement: 'Подвал', technical_floor: 'Технический этаж', attic: 'Чердак', roof: 'Кровля', none: 'Без отдельного уровня' };
    const locationLevelType = ['floor', ...Object.keys(levelLabels)].includes(raw.location_level_type) ? raw.location_level_type : null;
    if (!locationLevelType) fail(400, 'Укажите этаж или уровень работы.');
    const floorNumber = locationLevelType === 'floor' && raw.floor_number !== '' && raw.floor_number !== undefined && raw.floor_number !== null ? Number(raw.floor_number) : null;
    if (locationLevelType === 'floor' && (!Number.isSafeInteger(floorNumber) || floorNumber < -2147483648 || floorNumber > 2147483647)) fail(400, 'Укажите конкретный номер этажа.');
    const locationPartType = ['house', 'building', 'parking', 'commercial'].includes(raw.location_part_type) ? raw.location_part_type : null;
    if (raw.location_part_type && !locationPartType) fail(400, 'Выберите часть объекта из списка.');
    const numberedPart = locationPartType === 'house' || locationPartType === 'building';
    const partNumber = numberedPart ? positiveInteger(raw.part_number, locationPartType === 'house' ? 'Номер дома' : 'Номер корпуса', 10000) : null;
    const sectionNumber = numberedPart && raw.section_number !== '' && raw.section_number !== undefined && raw.section_number !== null
      ? positiveInteger(raw.section_number, 'Секция', 10000)
      : null;
    const partLabels = { house: 'Дом', building: 'Корпус', parking: 'Паркинг', commercial: 'Коммерческие помещения' };
    const workZone = locationPartType ? `${partLabels[locationPartType]}${partNumber ? ` ${partNumber}` : ''}${sectionNumber ? `, секция ${sectionNumber}` : ''}` : '';
    const workLevel = locationLevelType === 'floor' ? `${floorNumber} этаж` : levelLabels[locationLevelType];
    const workHeightMeters = Number(raw.work_height_m);
    const elevatedPosition = position === 'wall' || position === 'ceiling';
    const workHeight = elevatedPosition && Number.isFinite(workHeightMeters) && workHeightMeters > 0 && workHeightMeters <= 50 ? Math.round(workHeightMeters * 1000) : null;
    if (elevatedPosition && !workHeight) fail(400, 'Для стены или потолка укажите высоту работы в метрах.');
    const wallHeightGroup = position === 'wall' ? (workHeight <= 2000 ? 'up_to_2m' : 'above_2m') : null;
    const item = {
      catalog_item_id: catalogId, purpose_id: purposeId, work_name: catalog.name, purpose_name: purpose?.name || '', shape: catalog.shape,
      diameter_mm: null, width_mm: null, height_mm: null,
      thickness_mm: positiveInteger(raw.thickness_mm, 'Толщина конструкции'), position, wall_height_group: wallHeightGroup,
      work_zone: workZone, work_level: workLevel, work_height_mm: workHeight, location_level_type: locationLevelType,
      floor_number: floorNumber, location_part_type: locationPartType, part_number: partNumber, section_number: sectionNumber,
      component_diameter_mm: null, component_hole_quantity: null,
      execution_method: null, quantity: positiveInteger(raw.quantity, 'Количество', 10000),
      comment_text: typeof raw.comment_text === 'string' ? raw.comment_text.trim() : '',
    };
    if (item.comment_text.length > 500) fail(400, 'Комментарий к работе должен быть не длиннее 500 символов.');
    item.work_details = await reportMeasurements(db,raw,catalog,context);
    if (catalog.shape === 'round') {
      item.diameter_mm = positiveInteger(raw.diameter_mm, 'Диаметр');
      if (!await db.prepare('SELECT 1 FROM work_diameters WHERE diameter_mm=? AND active=1').get(item.diameter_mm)) fail(400, 'Выберите диаметр из справочника.');
    }
    else if (catalog.shape === 'linear') item.execution_method = 'cutting';
    else {
      item.width_mm = positiveInteger(raw.width_mm, 'Ширина'); item.height_mm = positiveInteger(raw.height_mm, 'Высота');
      item.execution_method = ['drilling', 'cutting', 'combined'].includes(raw.execution_method) ? raw.execution_method : null;
      if (!item.execution_method) fail(400, 'Выберите способ выполнения прямоугольного отверстия.');
      if (item.execution_method !== 'cutting') {
        item.component_diameter_mm = positiveInteger(raw.component_diameter_mm, 'Диаметр составляющих отверстий');
        item.component_hole_quantity = positiveInteger(raw.component_hole_quantity, 'Количество составляющих отверстий', 10000);
        if (!await db.prepare('SELECT 1 FROM work_diameters WHERE diameter_mm=? AND active=1').get(item.component_diameter_mm)) fail(400, 'Выберите диаметр составляющих отверстий из справочника.');
      }
    }
    await validatePlanLink(db,raw,item,context);
    validatedItems.push(item);
  }
  return validatedItems;
}

async function saveWorkItems(tx, reportId, additionId, items, now) {
  for (const item of items) await tx.prepare(`INSERT INTO work_report_items
    (plan_item_id, report_id, addition_id, catalog_item_id, purpose_id, work_name, purpose_name, shape, diameter_mm, width_mm, height_mm, thickness_mm, position, wall_height_group, work_zone, work_level, work_height_mm, location_level_type, floor_number, location_part_type, part_number, section_number, execution_method, component_diameter_mm, component_hole_quantity, quantity, comment_text, created_at, work_details)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)`)
    .run(item.plan_item_id ?? null,reportId, additionId, item.catalog_item_id, item.purpose_id, item.work_name, item.purpose_name, item.shape,
      item.diameter_mm, item.width_mm, item.height_mm, item.thickness_mm, item.position, item.wall_height_group,
      item.work_zone, item.work_level, item.work_height_mm, item.location_level_type, item.floor_number, item.location_part_type,
      item.part_number, item.section_number, item.execution_method, item.component_diameter_mm, item.component_hole_quantity,
      item.quantity, item.comment_text, now, JSON.stringify(item.work_details));
}

export const todaySql = "(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date";
const visitStartedSql = `a.cancelled_at IS NULL AND v.work_date<=${todaySql} AND o.closed_at IS NULL`;
export const visitSubmitAvailableSql = `${visitStartedSql} AND o.stage IN ('production','work_completed')`;
export const visitAdditionAvailableSql = `${visitStartedSql} AND o.stage='production'`;
export const additionAvailableSql = `a.cancelled_at IS NULL AND o.stage='production' AND o.closed_at IS NULL AND a.work_date<=${todaySql}`;

export const reportAssignmentSql = `SELECT v.id AS visit_id,v.object_id FROM work_day_assignments a
  JOIN work_day_arrivals v ON v.assignment_id=a.id AND v.employee_id=a.employee_id
  JOIN work_objects o ON o.id=v.object_id WHERE a.id=? AND a.employee_id=? AND ${visitSubmitAvailableSql}`;

function ownVisit(db, actor, visitId, lock = false) {
  return db.prepare(`SELECT v.id,v.assignment_id,v.object_id,v.employee_id,v.problems,e.full_name,p.id AS report_id,
      (${visitSubmitAvailableSql}) AS can_submit,(${visitAdditionAvailableSql}) AS can_append
    FROM work_day_arrivals v JOIN work_objects o ON o.id=v.object_id
    JOIN work_employees e ON e.id=v.employee_id JOIN users u ON u.employee_id=v.employee_id
    LEFT JOIN work_day_assignments a ON a.id=v.assignment_id LEFT JOIN work_day_reports p ON p.visit_id=v.id
    WHERE v.id=? AND u.id=? ${lock ? 'FOR SHARE OF o,v' : ''}`).get(id(visitId, 'Посещение'), actor.id);
}

export async function listVisitWarehouseItems(db, actor, visitId) {
  const visit = await ownVisit(db, actor, visitId);
  if (!visit) fail(404, 'Посещение не найдено.');
  if (!(visit.report_id ? visit.can_append : visit.can_submit)) fail(409, 'Расходники недоступны для этого посещения.');
  return listWarehouseItemsForEmployee(db, visit.employee_id);
}

export function reportCommand(input,allowEmpty = false) {
  const { report, items } = reportContent(input,allowEmpty);
  const consumables = normalizeConsumptions(input.consumables === undefined ? [] : input.consumables);
  return { report, items, consumables, payload: JSON.stringify({ report, items, consumables }) };
}

export function checkDowntimeReport(problems,items,consumables) {
  const fullDay = problems?.some(problem => problem.full_day);
  if (fullDay && (items.length || consumables.length)) fail(400,'При простое всё посещение выработка и расход должны быть нулевыми. Уточните интервал, если работа выполнена.');
  if (!fullDay && !items.length) fail(400,'Добавьте выполненную работу или укажите причину простоя за всё посещение.');
}

async function savePrimary(tx, actor, visit, input, key) {
  const { report, items, consumables, payload } = reportCommand(input,true);
  checkDowntimeReport(visit.problems,items,consumables);
  const now = new Date().toISOString();
  const created = visit.can_submit && await tx.prepare(`INSERT INTO work_day_reports
    (visit_id,assignment_id,command_id,payload,report_text,submitted_at)
    VALUES(?,?,?,?::jsonb,?,?) ON CONFLICT DO NOTHING RETURNING id`)
    .get(visit.id, visit.assignment_id, key, key ? payload : null, report, now);
  if (!created) {
    if (key && await tx.prepare('SELECT 1 FROM work_day_reports WHERE command_id=? AND visit_id=? AND payload=?::jsonb').get(key, visit.id, payload)) return false;
    if (!visit.can_submit) fail(409, 'Сдача отчёта за это посещение недоступна.');
    fail(409, 'Отчёт за это посещение уже сдан или ключ команды уже использован.');
  }
  const validatedItems = await validateWorkItems(tx, items,{employeeId:actor.employee_id,objectId:visit.object_id});
  if (consumables.length) await recordWarehouseReportConsumptions(tx, actor, created.id, consumables);
  await saveWorkItems(tx, created.id, null, validatedItems, now);
  await tx.prepare('INSERT INTO audit_log(user_id,event,created_at) VALUES(?,?,?)').run(actor.id, 'submit_work_report', now);
  return true;
}

export async function submitVisitReport(tx, actor, visitId, input) {
  const visit = await ownVisit(tx, actor, visitId, true);
  if (!visit) fail(404, 'Посещение не найдено.');
  return savePrimary(tx, actor, visit, input, movementCommandId(input));
}

export async function submitReport(tx, actor, assignmentId, input) {
  const visit = await tx.prepare(`SELECT v.id,v.assignment_id,v.object_id,v.employee_id,v.problems,(${visitSubmitAvailableSql}) AS can_submit
    FROM work_day_arrivals v JOIN work_day_assignments a ON a.id=v.assignment_id
    JOIN work_objects o ON o.id=v.object_id WHERE a.id=? AND v.employee_id=? AND a.employee_id=v.employee_id
    FOR SHARE OF o,v,a`).get(assignmentId, actor.employee_id);
  if (!visit) fail(409, 'Сначала отметьте прибытие на объект.');
  return savePrimary(tx, actor, visit, input, input?.command_id === undefined ? null : movementCommandId(input));
}

export async function appendReport(tx, actor, assignmentId, input) {
  const assignment = await tx.prepare(`SELECT p.id AS report_id,v.object_id,v.problems,e.full_name,
      (v.id IS NOT NULL AND a.work_date<=${todaySql} AND ${visitAdditionAvailableSql}) AS can_append
    FROM work_day_assignments a JOIN work_objects o ON o.id=a.object_id
    JOIN users u ON u.employee_id=a.employee_id JOIN work_employees e ON e.id=a.employee_id
    LEFT JOIN work_day_reports p ON p.assignment_id=a.id
    LEFT JOIN work_day_arrivals v ON v.id=p.visit_id AND v.employee_id=a.employee_id AND v.object_id=a.object_id
    WHERE a.id=? AND u.id=? FOR SHARE OF o,a`).get(assignmentId, actor.id);
  if (!assignment) fail(404, 'Назначение не найдено.');
  return saveAddition(tx, actor, assignment, input);
}

export async function appendVisitReport(tx, actor, visitId, input) {
  const visit = await ownVisit(tx, actor, visitId, true);
  if (!visit) fail(404, 'Посещение не найдено.');
  return saveAddition(tx, actor, visit, input);
}

async function saveAddition(tx, actor, entry, input) {
  if (!entry.report_id) fail(409, 'Сначала сдайте основной отчёт.');
  if (entry.problems?.some(problem => problem.full_day)) fail(409,'За это посещение сдан отчёт о полном простое.');
  const key = movementCommandId(input);
  const { report, items, consumables, payload } = reportCommand(input);
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('report-addition:' + key);
  const previous = await tx.prepare(`SELECT author_id=? AND report_id=? AND payload=?::jsonb AS identical
    FROM work_report_additions WHERE command_id=?`).get(actor.id, entry.report_id, payload, key);
  if (previous) {
    if (!previous.identical) fail(409, 'Этот ключ уже использован для другого дополнения.');
    return false;
  }
  if (!entry.can_append) fail(409, 'Дополнение доступно в начавшуюся смену, пока объект в производстве.');
  const validated = await validateWorkItems(tx, items,{employeeId:actor.employee_id,objectId:entry.object_id});
  const now = new Date().toISOString();
  const addition = await tx.prepare(`INSERT INTO work_report_additions(report_id,command_id,payload,author_id,author_name,report_text,submitted_at)
    VALUES(?,?,?::jsonb,?,?,?,?) RETURNING id`).get(entry.report_id, key, payload, actor.id, entry.full_name, report, now);
  await saveWorkItems(tx, entry.report_id, addition.id, validated, now);
  if (consumables.length) await recordWarehouseReportConsumptions(tx, actor, entry.report_id, consumables, addition.id);
  await tx.prepare('INSERT INTO audit_log(user_id,event,created_at) VALUES(?,?,?)').run(actor.id, 'append_work_report', now);
  return true;
}
