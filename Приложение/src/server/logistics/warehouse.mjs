import { randomUUID } from 'node:crypto';

const maxQuantityThousandths = 99999999999999n;
const maximumId = '9223372036854775807';
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const movementTypes = ['receipt', 'issue', 'return', 'adjustment', 'reconcile_holder'];
const movementFields = ['type', 'item_id', 'quantity', 'from_place_id', 'to_place_id', 'comment', 'actor_id', 'report_id', 'object_id'];

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

export function id(value, label) {
  const digits = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof digits !== 'string' || !/^[1-9][0-9]{0,18}$/.test(digits) || (digits.length === 19 && digits > maximumId)) {
    fail(400, `Проверьте поле «${label}».`);
  }
  return digits;
}

function text(value, label, limit, { required = false } = {}) {
  if (typeof value !== 'string' || value.includes('\0') || value.trim().length > limit || (required && !value.trim())) {
    fail(400, `Проверьте поле «${label}».`);
  }
  return value.trim();
}

function thousandths(value) {
  return BigInt(value.replace('.', ''));
}

export function quantity(value, label, { signed = false, zero = false } = {}) {
  const digits = typeof value === 'number' ? String(value) : value;
  const parts = typeof digits === 'string' && digits.length <= 40
    ? /^(-?)([0-9]+)(?:\.([0-9]{1,3}))?$/.exec(digits.trim())
    : null;
  if (!parts) fail(400, `Укажите поле «${label}» числом с точностью до трёх знаков.`);
  const [, sign, integer, fractional = ''] = parts;
  const whole = integer.replace(/^0+(?=[0-9])/, '');
  const absolute = `${whole}.${fractional.padEnd(3, '0')}`;
  if (whole.length > 11 || (!zero && absolute === '0.000') || (!signed && sign === '-')) {
    fail(400, `Проверьте поле «${label}».`);
  }
  return `${sign}${absolute}`;
}

async function getPlace(db, placeId) {
  const place = await db.prepare('SELECT id,kind,object_id,employee_id FROM warehouse_places WHERE id=?').get(placeId);
  if (!place) fail(404, 'Место склада не найдено.');
  return place;
}

export async function requireOpenObject(tx, objectId) {
  const object = await tx.prepare('SELECT closed_at FROM work_objects WHERE id=? FOR SHARE').get(objectId);
  if (!object) fail(404, 'Объект не найден.');
  if (object.closed_at) fail(409, 'Выберите действующий объект или базу.');
}

export async function lockItem(tx, itemId) {
  if (!await tx.prepare('SELECT id FROM warehouse_items WHERE id=? FOR NO KEY UPDATE').get(itemId)) {
    fail(404, 'Складская позиция не найдена.');
  }
}

async function adjustBalance(tx, itemId, placeId, delta) {
  const balance = await tx.prepare('SELECT quantity FROM warehouse_balances WHERE item_id=? AND place_id=?').get(itemId, placeId);
  const next = thousandths(balance?.quantity ?? '0.000') + thousandths(delta);
  if (next < 0n) fail(409, 'Недостаточно остатка в выбранном месте.');
  if (next > maxQuantityThousandths) fail(409, 'Остаток превысит допустимое количество.');
  await tx.prepare(`INSERT INTO warehouse_balances(item_id,place_id,quantity) VALUES(?,?,?::numeric)
    ON CONFLICT (item_id,place_id) DO UPDATE SET quantity=EXCLUDED.quantity`)
    .run(itemId, placeId, formatQuantity(next));
}

function formatQuantity(scaled) {
  const digits = String(scaled).padStart(4, '0');
  return `${digits.slice(0, -3)}.${digits.slice(-3)}`;
}

// Call with the item row locked for the duration of the transaction.
export async function applyMovement(tx, movement) {
  const { command_id, type, item_id, quantity, from_place_id, to_place_id, comment, actor_id, report_id, created_at } = movement;
  if (from_place_id) await adjustBalance(tx, item_id, from_place_id, `-${quantity}`);
  if (to_place_id) await adjustBalance(tx, item_id, to_place_id, quantity);
  return tx.prepare(`INSERT INTO warehouse_movements(command_id,type,item_id,quantity,from_place_id,to_place_id,comment,actor_id,report_id,created_at,supply_shipment_line_id,addition_id,delivered_at,object_id)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *`)
    .get(command_id, type, item_id, quantity, from_place_id, to_place_id, comment, actor_id, report_id, created_at, movement.supply_shipment_line_id ?? null, movement.addition_id ?? null, movement.delivered_at ?? null, movement.object_id ?? null);
}

export function movementCommandId(command) {
  const value = command?.command_id;
  if (typeof value !== 'string' || !uuidPattern.test(value)) fail(400, 'Проверьте ключ движения.');
  return value.toLowerCase();
}

function normalizeMovement(actor, command, commandId) {
  const type = command.type;
  if (!movementTypes.includes(type)) fail(400, 'Выберите тип складского движения.');
  return {
    command_id: commandId,
    type,
    item_id: id(command.item_id, 'Складская позиция'),
    quantity: quantity(command.quantity, 'Количество', { signed: type === 'adjustment' }),
    from_place_id: command.from_place_id == null ? null : id(command.from_place_id, 'Откуда'),
    to_place_id: id(command.to_place_id, 'Куда'),
    object_id: command.object_id == null ? null : id(command.object_id, 'Объект назначения'),
    comment: text(command.comment ?? '', 'Комментарий', 500, { required: ['adjustment','reconcile_holder'].includes(type) }),
    actor_id: id(actor?.id, 'Исполнитель'),
    report_id: null,
    created_at: new Date().toISOString(),
  };
}

async function lockMovementCommand(tx, commandId) {
  // Serialize retries even when they supply a different item or run on different connections.
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(`warehouse:movement:${commandId}`);
  return tx.prepare('SELECT * FROM warehouse_movements WHERE command_id=?').get(commandId);
}

function movementConflict() {
  fail(409, 'Этот ключ уже использован для другого складского движения.');
}

async function recordMovement(tx, movement, existing) {
  if (existing) {
    if (movementFields.some(field => existing[field] !== movement[field])) movementConflict();
    return existing;
  }

  const { type } = movement;
  const from = movement.from_place_id ? await getPlace(tx, movement.from_place_id) : null;
  const to = await getPlace(tx, movement.to_place_id);
  const validPlaces = (type === 'receipt' && !from && to.kind === 'base')
    || (type === 'issue' && from?.kind === 'base' && to.kind === 'employee')
    || (type === 'return' && from?.kind === 'employee' && to.kind === 'base')
    || (type === 'reconcile_holder' && from?.kind === 'object' && to.kind === 'employee')
    || (type === 'adjustment' && !from && ['base','employee'].includes(to.kind));
  if (!validPlaces) fail(400, 'Выберите места, соответствующие типу движения.');
  if (movement.object_id) {
    if (type !== 'issue') fail(400, 'Объект назначения указывается при выдаче.');
    await requireOpenObject(tx, movement.object_id);
  }
  await lockItem(tx, movement.item_id);
  const saved = await applyMovement(tx, movement);
  await tx.prepare(`INSERT INTO warehouse_movement_balances(movement_id,place_id,place_name,quantity)
    SELECT ?,p.id,COALESCE(e.full_name,o.name,'База'),b.quantity FROM warehouse_places p
    JOIN warehouse_balances b ON b.place_id=p.id LEFT JOIN work_employees e ON e.id=p.employee_id
    LEFT JOIN work_objects o ON o.id=p.object_id WHERE b.item_id=? AND p.id IN (?,?)`)
    .run(saved.id, saved.item_id, saved.from_place_id, saved.to_place_id);
  return saved;
}

export async function recordWarehouseMovement(tx, actor, command) {
  const movement = normalizeMovement(actor, command, movementCommandId(command));
  return recordMovement(tx, movement, await lockMovementCommand(tx, movement.command_id));
}

function warehouseItemFields(input) {
  return {
    name: text(input?.name, 'Название', 200, { required: true }),
    unit: text(input?.unit, 'Единица измерения', 40, { required: true }),
  };
}

export async function createWarehouseItem(db, input) {
  const { name, unit } = warehouseItemFields(input);
  const item = await db.prepare(`WITH created AS (
      INSERT INTO warehouse_items(name,unit,created_at) VALUES(?,?,?) ON CONFLICT DO NOTHING RETURNING *
    ), balance AS (
      INSERT INTO warehouse_balances(item_id,place_id)
      SELECT created.id,p.id FROM created CROSS JOIN warehouse_places p WHERE p.kind='base'
    ) SELECT * FROM created`).get(name, unit, new Date().toISOString());
  if (!item) fail(409, 'Позиция с таким названием и единицей измерения уже есть.');
  return item;
}

export async function receiveWarehouseItem(tx, actor, command) {
  const commandId = movementCommandId(command);
  const hasNewItem = Object.hasOwn(command, 'new_item');
  if (hasNewItem === Object.hasOwn(command, 'item_id')) fail(400, 'Выберите складскую позицию или укажите новую.');
  const candidate = hasNewItem ? warehouseItemFields(command.new_item) : null;
  const existing = await lockMovementCommand(tx, commandId);
  const base = await tx.prepare("SELECT id FROM warehouse_places WHERE kind='base'").get();
  if (!base) fail(404, 'Место склада не найдено.');

  let item;
  if (candidate) {
    if (existing) {
      item = await tx.prepare('SELECT id,name,unit,created_at FROM warehouse_items WHERE id=?').get(existing.item_id);
      if (item.name !== candidate.name || item.unit !== candidate.unit) movementConflict();
    } else {
      item = await createWarehouseItem(tx, candidate);
    }
  }
  const incoming = normalizeMovement(actor, {
    type: 'receipt', item_id: item?.id ?? command.item_id, to_place_id: base.id,
    quantity: command.quantity, comment: command.comment,
  }, commandId);
  const movement = await recordMovement(tx, incoming, existing);
  if (!item) item = await tx.prepare('SELECT id,name,unit,created_at FROM warehouse_items WHERE id=?').get(movement.item_id);
  return { item, movement, balances: await listMovementBalances(tx, movement) };
}

export function listMovementBalances(db, movement) {
  return db.prepare(`SELECT place_id,place_name,quantity FROM warehouse_movement_balances WHERE movement_id=?
    ORDER BY CASE WHEN place_id=? THEN 0 ELSE 1 END`).all(movement.id, movement.from_place_id);
}

export function listWarehouseItems(db) {
  return db.prepare(`SELECT i.*,COALESCE(t.in_transit,0.000) AS in_transit,
      COALESCE(t.requested_remaining,0.000) AS requested_remaining
    FROM warehouse_items i LEFT JOIN (
      SELECT l.item_id,SUM(l.in_transit) AS in_transit,
        SUM(l.to_dispatch) FILTER (WHERE r.closed_at IS NULL AND r.recipient_employee_id IS NOT NULL) AS requested_remaining
      FROM supply_line_totals l JOIN supply_requests r ON r.id=l.request_id WHERE l.item_id IS NOT NULL GROUP BY l.item_id
    ) t ON t.item_id=i.id ORDER BY i.name,i.id`).all();
}

export function listWarehousePlaces(db) {
  return db.prepare(`SELECT p.id,p.kind,p.object_id,p.employee_id,
      COALESCE(e.full_name,o.name,CASE WHEN p.kind='service' THEN 'Сервис' ELSE 'База' END) AS name,(o.closed_at IS NOT NULL) AS closed
    FROM warehouse_places p LEFT JOIN work_objects o ON o.id=p.object_id LEFT JOIN work_employees e ON e.id=p.employee_id
    ORDER BY p.kind,name,p.id`).all();
}

const balanceSelection = `SELECT b.*,i.name,i.unit,p.kind,p.object_id,p.employee_id,COALESCE(e.full_name,o.name,'База') AS place_name,
  CASE WHEN p.kind='base' AND b.quantity<b.minimum THEN 'purchase' END AS shortage
  FROM warehouse_balances b JOIN warehouse_items i ON i.id=b.item_id JOIN warehouse_places p ON p.id=b.place_id
  LEFT JOIN work_objects o ON o.id=p.object_id LEFT JOIN work_employees e ON e.id=p.employee_id`;

export function listWarehouseBalances(db, { place_id, search } = {}) {
  const placeId = place_id == null ? null : id(place_id, 'Место');
  const term = text(search ?? '', 'Поиск', 200);
  return db.prepare(`${balanceSelection} WHERE (CAST(? AS bigint) IS NULL OR b.place_id=?)
    AND strpos(lower(i.name),lower(?))>0
    ORDER BY i.name,i.id,p.kind,o.name,p.id`).all(placeId, placeId, term);
}

export function setWarehouseThreshold(db, itemId, input) {
  return db.transaction(tx => setWarehouseThresholdInTransaction(tx, itemId, input));
}

export async function setWarehouseThresholdInTransaction(tx, itemId, input) {
  const item = id(itemId, 'Складская позиция');
  const place = id(input?.place_id, 'Место');
  const minimum = quantity(input.minimum, 'Минимум', { zero: true });
  const target = await getPlace(tx, place);
  if (target.kind !== 'base') fail(400, 'Минимальный остаток устанавливается на базе.');
  await lockItem(tx, item);
  await tx.prepare(`INSERT INTO warehouse_balances(item_id,place_id,minimum) VALUES(?,?,?)
    ON CONFLICT (item_id,place_id) DO UPDATE SET minimum=EXCLUDED.minimum`).run(item, place, minimum);
  return tx.prepare(`${balanceSelection} WHERE b.item_id=? AND b.place_id=?`).get(item, place);
}

export function listWarehouseMovements(db, { item_id, place_id, limit = 50 } = {}) {
  const itemId = item_id == null ? null : id(item_id, 'Складская позиция');
  const placeId = place_id == null ? null : id(place_id, 'Место');
  const count = Number(id(limit, 'Число движений'));
  if (count > 100) fail(400, 'Выберите от 1 до 100 движений.');
  return db.prepare(`SELECT m.*,i.name,i.unit,u.login AS actor_login,r.work_date::text AS work_date,
      p1.kind AS from_place_kind,p2.kind AS to_place_kind,
      COALESCE(m.object_id,v.object_id,a.object_id,sr.object_id,p1.object_id,p2.object_id) AS object_id,
      COALESCE(v.object_name,a.object_name,context.name,o1.name,o2.name) AS object_name,
      source_balance.quantity AS from_balance_after,destination_balance.quantity AS to_balance_after,
      CASE WHEN m.type IN ('supply_delivery','supply_return') THEN 'В пути'
        WHEN p1.id IS NOT NULL THEN COALESCE(e1.full_name,v.object_name,o1.name,'База') END AS from_place_name,
      CASE WHEN m.type='supply_dispatch' THEN 'В пути' WHEN p2.id IS NOT NULL THEN COALESCE(e2.full_name,o2.name,'База') END AS to_place_name
    FROM warehouse_movements m JOIN warehouse_items i ON i.id=m.item_id JOIN users u ON u.id=m.actor_id
    LEFT JOIN warehouse_movement_balances source_balance ON source_balance.movement_id=m.id AND source_balance.place_id=m.from_place_id
    LEFT JOIN warehouse_movement_balances destination_balance ON destination_balance.movement_id=m.id AND destination_balance.place_id=m.to_place_id
    LEFT JOIN work_day_reports r ON r.id=m.report_id LEFT JOIN work_day_arrivals v ON v.id=r.visit_id
    LEFT JOIN work_day_assignments a ON a.id=r.assignment_id
    LEFT JOIN supply_shipment_lines sl ON sl.id=m.supply_shipment_line_id
    LEFT JOIN supply_request_lines rl ON rl.id=sl.request_line_id LEFT JOIN supply_requests sr ON sr.id=rl.request_id
    LEFT JOIN work_objects context ON context.id=COALESCE(m.object_id,sr.object_id)
    LEFT JOIN warehouse_places p1 ON p1.id=m.from_place_id LEFT JOIN work_objects o1 ON o1.id=p1.object_id
    LEFT JOIN work_employees e1 ON e1.id=p1.employee_id
    LEFT JOIN warehouse_places p2 ON p2.id=m.to_place_id LEFT JOIN work_objects o2 ON o2.id=p2.object_id
    LEFT JOIN work_employees e2 ON e2.id=p2.employee_id
    WHERE (CAST(? AS bigint) IS NULL OR m.item_id=?)
      AND (CAST(? AS bigint) IS NULL OR m.from_place_id=? OR m.to_place_id=?
        OR COALESCE(m.object_id,v.object_id,a.object_id,sr.object_id)=(SELECT object_id FROM warehouse_places WHERE id=?))
    ORDER BY m.id DESC LIMIT ?`).all(itemId, itemId, placeId, placeId, placeId, placeId, count);
}

export { moveEquipment as assignWarehouseEquipmentPlace, equipmentHistory as listWarehouseEquipmentMovements,
  equipmentList as listWarehouseEquipment } from './equipment-custody.mjs';

export function listWarehouseItemsForObject(db, objectId) {
  return db.prepare(`SELECT i.id,i.name,i.unit,b.quantity FROM warehouse_places p
    JOIN warehouse_balances b ON b.place_id=p.id JOIN warehouse_items i ON i.id=b.item_id
    WHERE p.object_id=? ORDER BY i.name,i.id`).all(id(objectId, 'Объект'));
}

export function listWarehouseItemsForEmployee(db, employeeId) {
  return db.prepare(`SELECT i.id,i.name,i.unit,b.quantity FROM warehouse_places p
    JOIN warehouse_balances b ON b.place_id=p.id JOIN warehouse_items i ON i.id=b.item_id
    WHERE p.employee_id=? ORDER BY i.name,i.id`).all(id(employeeId, 'Сотрудник'));
}

async function objectReportEquipment(db, objectId, includeWorkEquipment) {
  const works = includeWorkEquipment ? 'array_agg(DISTINCT i.work_name)' : 'ARRAY[]::text[]';
  const rows = await db.prepare(`SELECT e.id,
      COALESCE(NULLIF(i.work_details->>'equipment_name',''),e.name,'Машина по отчёту') AS name,
      e.equipment_type,e.inventory_number,NULLIF(i.work_details->>'equipment_serial','') AS serial_number,
      ${works} AS work_names
    FROM work_day_reports r LEFT JOIN work_day_arrivals v ON v.id=r.visit_id
    LEFT JOIN work_day_assignments a ON a.id=r.assignment_id JOIN work_report_items i ON i.report_id=r.id
    LEFT JOIN work_equipment e ON e.id::text=i.work_details->>'equipment_id'
    WHERE COALESCE(v.object_id,a.object_id)=? AND (? OR NULLIF(i.work_details->>'equipment_serial','') IS NOT NULL)
    GROUP BY 1,2,3,4,5 ORDER BY name,e.id,serial_number`).all(objectId,includeWorkEquipment);
  const equipment = [];
  const byWork = new Map();
  for (const { work_names, ...machine } of rows) {
    if (machine.serial_number) equipment.push(machine);
    for (const work of work_names) {
      if (!byWork.has(work)) byWork.set(work,[]);
      if (machine.serial_number) {
        const { id, name, inventory_number, serial_number } = machine;
        byWork.get(work).push({ id, name, inventory_number, serial_number });
      }
    }
  }
  if (!includeWorkEquipment) return { equipment };
  const work_equipment = Array.from(byWork, ([work_name, equipment]) => ({work_name,equipment}));
  work_equipment.sort((a,b) => a.work_name.localeCompare(b.work_name,'ru'));
  return { equipment, work_equipment };
}

export async function objectWarehouseSummary(db, objectId, includeBalances, { includeWorkEquipment = false, includeLegacyEquipment = true } = {}) {
  const key = id(objectId, 'Объект');
  const object = await db.prepare('SELECT id FROM work_objects WHERE id=?').get(key);
  if (!object) fail(404, 'Объект не найден.');
  const summary = await objectReportEquipment(db,key,includeWorkEquipment);
  if (includeLegacyEquipment) summary.legacy_equipment = await db.prepare(`SELECT e.id,e.name,e.equipment_type,e.inventory_number,e.serial_number
    FROM warehouse_places p JOIN work_equipment e ON e.warehouse_place_id=p.id
    WHERE p.object_id=? ORDER BY e.name,e.id`).all(key);
  if (!includeBalances) return summary;
  const balances = db.prepare(`SELECT i.name,i.unit,b.quantity,b.minimum,NULL::text AS shortage
    FROM warehouse_places p JOIN warehouse_balances b ON b.place_id=p.id JOIN warehouse_items i ON i.id=b.item_id
    WHERE p.object_id=? ORDER BY i.name,i.id`).all(key);
  const spent = db.prepare(`SELECT i.id AS item_id,i.name,i.unit,SUM(m.quantity) AS quantity
    FROM warehouse_movements m JOIN warehouse_items i ON i.id=m.item_id JOIN work_day_reports r ON r.id=m.report_id
    LEFT JOIN work_day_arrivals v ON v.id=r.visit_id LEFT JOIN work_day_assignments a ON a.id=r.assignment_id
    LEFT JOIN warehouse_places p ON p.id=m.from_place_id
    WHERE m.type='report_consumption' AND COALESCE(m.object_id,v.object_id,a.object_id,p.object_id)=?
    GROUP BY i.id ORDER BY i.name,i.id`).all(key);
  const [stock, consumptions] = await Promise.all([balances, spent]);
  return { ...summary, balances:stock, consumptions };
}

export function normalizeConsumptions(input) {
  if (!Array.isArray(input) || input.length > 50) fail(400, 'Добавьте до 50 строк расхода.');
  const rows = input.map(row => ({
    item_id: id(row?.item_id, 'Складская позиция'),
    quantity: quantity(row.quantity, 'Количество'),
  }));
  if (new Set(rows.map(row => row.item_id)).size !== rows.length) fail(400, 'Укажите расход каждой позиции одной строкой.');
  return rows.sort((a, b) => a.item_id.length - b.item_id.length || a.item_id.localeCompare(b.item_id));
}

function postConsumption(tx, { item_id, place_id, requested_quantity, report_id, addition_id, object_id }, actorId, now, comment) {
  return applyMovement(tx, {
    command_id: randomUUID(), type: 'report_consumption', item_id, quantity: requested_quantity,
    from_place_id: place_id, to_place_id: null, comment, actor_id: actorId, report_id, addition_id, object_id, created_at: now,
  });
}

export async function recordWarehouseReportConsumptions(tx, actor, reportId, input, additionId = null) {
  const rows = normalizeConsumptions(input);
  const report = id(reportId, 'Отчёт');
  const actorId = id(actor?.id, 'Исполнитель');
  const source = await tx.prepare(`SELECT p.id AS place_id,COALESCE(v.object_id,a.object_id) AS object_id,COALESCE(x.submitted_at,r.submitted_at) AS submitted_at,
      EXISTS(SELECT 1 FROM users u WHERE u.id=? AND u.employee_id=v.employee_id) AS own_visit
    FROM work_day_reports r
    LEFT JOIN work_day_arrivals v ON v.id=r.visit_id LEFT JOIN work_day_assignments a ON a.id=r.assignment_id
    LEFT JOIN warehouse_places p ON p.employee_id=COALESCE(v.employee_id,a.employee_id)
    LEFT JOIN work_report_additions x ON x.report_id=r.id AND x.id=?
    WHERE r.id=? AND (?::bigint IS NULL OR x.id IS NOT NULL) FOR NO KEY UPDATE OF r`).get(actorId, additionId, report, additionId);
  if (!source) fail(404, 'Отчёт не найден.');

  const existing = await tx.prepare('SELECT * FROM warehouse_report_consumptions WHERE report_id=? AND addition_id IS NOT DISTINCT FROM ? ORDER BY item_id').all(report, additionId);
  if (existing.length) {
    if (rows.length !== existing.length || existing.some((entry, index) => entry.item_id !== rows[index].item_id
      || entry.requested_quantity !== rows[index].quantity || entry.submitted_by !== actorId)) {
      fail(409, 'Расход в этом отчёте уже зарегистрирован.');
    }
    return existing;
  }
  if (!source.own_visit) fail(409, 'Для учёта нового расхода нужна личная отметка прибытия по этому отчёту.');

  const recorded = [];
  for (const row of rows) {
    const placeId = source.place_id;
    await lockItem(tx, row.item_id);
    const balance = await tx.prepare('SELECT quantity FROM warehouse_balances WHERE item_id=? AND place_id=?').get(row.item_id, placeId);
    if (!balance) fail(400, 'Выберите расходник из личного комплекта.');
    const current = balance.quantity;
    const sufficient = thousandths(current) >= thousandths(row.quantity);
    const reason = sufficient ? '' : 'Недостаточно остатка у сотрудника.';
    const movement = sufficient ? await postConsumption(tx, {
      item_id: row.item_id, place_id: placeId, requested_quantity: row.quantity, report_id: report, addition_id: additionId, object_id: source.object_id,
    }, actorId, source.submitted_at, '') : null;
    recorded.push(await tx.prepare(`INSERT INTO warehouse_report_consumptions
      (report_id,addition_id,item_id,place_id,requested_quantity,available_quantity,status,reason,movement_id,submitted_by,submitted_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) RETURNING *`).get(report, additionId, row.item_id, placeId, row.quantity, current,
      sufficient ? 'posted' : 'pending', reason, movement?.id ?? null, actorId, source.submitted_at));
  }
  return recorded;
}

export function listWarehouseReviews(db, { status = 'pending' } = {}) {
  if (!['pending', 'posted', 'dismissed'].includes(status)) fail(400, 'Проверьте статус расхода.');
  return db.prepare(`SELECT r.*,i.name,i.unit,COALESCE(v.object_id,a.object_id,p.object_id) AS object_id,
      COALESCE(v.object_name,a.object_name,o.name) AS object_name,p.employee_id,e.full_name AS employee_name,
      COALESCE(e.full_name,v.object_name,a.object_name,o.name) AS place_name,report.work_date::text AS work_date,
      author.login AS submitted_by_login,resolver.login AS resolved_by_login
    FROM warehouse_report_consumptions r JOIN warehouse_items i ON i.id=r.item_id
    JOIN work_day_reports report ON report.id=r.report_id LEFT JOIN work_day_arrivals v ON v.id=report.visit_id
    LEFT JOIN work_day_assignments a ON a.id=report.assignment_id
    JOIN warehouse_places p ON p.id=r.place_id LEFT JOIN work_objects o ON o.id=p.object_id LEFT JOIN work_employees e ON e.id=p.employee_id
    JOIN users author ON author.id=r.submitted_by LEFT JOIN users resolver ON resolver.id=r.resolved_by
    WHERE r.status=? ORDER BY r.id DESC`).all(status);
}

export async function countPendingWarehouseReviews(db) {
  const row = await db.prepare("SELECT COUNT(*) AS count FROM warehouse_report_consumptions WHERE status='pending'").get();
  return Number(row.count);
}

export async function resolveWarehouseReview(tx, actor, reviewId, input) {
  const review = id(reviewId, 'Расхождение');
  const actorId = id(actor?.id, 'Исполнитель');
  const action = input?.action;
  if (!['post', 'dismiss'].includes(action)) fail(400, 'Выберите действие по расхождению.');
  const comment = text(input.comment ?? '', 'Причина', 500, { required: action === 'dismiss' });
  const entry = await tx.prepare(`SELECT c.*,COALESCE(v.object_id,a.object_id,p.object_id) AS object_id
    FROM warehouse_report_consumptions c JOIN work_day_reports r ON r.id=c.report_id
    LEFT JOIN work_day_arrivals v ON v.id=r.visit_id LEFT JOIN work_day_assignments a ON a.id=r.assignment_id
    JOIN warehouse_places p ON p.id=c.place_id WHERE c.id=? FOR UPDATE OF c`).get(review);
  if (!entry) fail(404, 'Расхождение не найдено.');
  if (entry.status !== 'pending') fail(409, 'Расхождение уже обработано.');
  const now = new Date().toISOString();
  let movement = null;
  if (action === 'post') {
    await lockItem(tx, entry.item_id);
    movement = await postConsumption(tx, entry, actorId, now, comment);
  }
  return tx.prepare(`UPDATE warehouse_report_consumptions SET status=?,resolved_by=?,resolved_at=?,
    resolution_comment=?,movement_id=? WHERE id=? RETURNING *`)
    .get(action === 'post' ? 'posted' : 'dismissed', actorId, now, comment, movement?.id ?? null, review);
}
