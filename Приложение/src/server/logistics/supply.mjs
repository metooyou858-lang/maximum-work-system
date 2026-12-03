import { equipmentJoins, offerShipmentEquipment, cancelShipmentEquipmentOffer } from './equipment-custody.mjs';
import { randomUUID } from 'node:crypto';
import { lockPermissionSnapshot } from '../access/access.mjs';
import { applyMovement, id, lockItem, movementCommandId, quantity, requireOpenObject } from './warehouse.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function dueDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    fail(400, 'Проверьте срок заявки.');
  }
  const day = new Date(value.slice(0, 10));
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime()) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) {
    fail(400, 'Проверьте срок заявки.');
  }
  return instant.toISOString();
}

function reason(value) {
  if (typeof value !== 'string' || value.includes('\0') || !value.trim() || value.trim().length > 500) {
    fail(400, 'Укажите причину длиной до 500 знаков.');
  }
  return value.trim();
}

function normalizeLines(lines, reference) {
  if (!Array.isArray(lines) || !lines.length) fail(400, 'Добавьте позиции.');
  const keys = new Set();
  const result = lines.map(line => {
    if (!line || typeof line !== 'object') fail(400, 'Проверьте позицию.');
    let key = reference;
    if (!key) {
      if (Object.hasOwn(line, 'item_id') === Object.hasOwn(line, 'equipment_id')) fail(400, 'Выберите материал или технику.');
      key = Object.hasOwn(line, 'item_id') ? 'item_id' : 'equipment_id';
    }
    const identifier = id(line[key], 'Позиция');
    const amount = quantity(key === 'equipment_id' && line.quantity === undefined ? 1 : line.quantity, 'Количество');
    if (key === 'equipment_id' && amount !== '1.000') fail(400, 'Укажите одну единицу техники.');
    const unique = key + ':' + identifier;
    if (keys.has(unique)) fail(400, 'Каждая позиция указывается один раз.');
    keys.add(unique);
    return { [key]: identifier, quantity: amount };
  });
  return result.sort((a, b) => {
    const ak = Object.keys(a)[0], bk = Object.keys(b)[0];
    return ak.localeCompare(bk) || a[ak].length - b[bk].length || a[ak].localeCompare(b[bk]);
  });
}

async function command(tx, actor, input, operation, payload, execute) {
  const key = movementCommandId(input);
  const actorId = id(actor?.id, 'Исполнитель');
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('supply:' + key);
  const encoded = JSON.stringify(payload);
  const previous = await tx.prepare(`SELECT result,operation=? AND actor_id=? AND payload=?::jsonb AS identical
    FROM supply_commands WHERE command_id=?`).get(operation, actorId, encoded, key);
  if (previous) {
    if (!previous.identical) fail(409, 'Этот ключ уже использован для другой операции.');
    return previous.result;
  }
  const result = await execute(actorId);
  const now = new Date().toISOString();
  await tx.prepare('INSERT INTO supply_commands(command_id,operation,actor_id,payload,result,created_at) VALUES(?,?,?,?::jsonb,?::jsonb,?)')
    .run(key, operation, actorId, encoded, JSON.stringify(result), now);
  return result;
}

export { command as runStockCommand };

async function lockRequest(tx, requestId) {
  const request = await tx.prepare('SELECT * FROM supply_requests WHERE id=? FOR NO KEY UPDATE').get(requestId);
  if (!request) fail(404, 'Заявка не найдена.');
  return request;
}

function requireActive(request) {
  if (request.closed_at) fail(409, 'Заявка закрыта.');
}

export async function createSupplyRequest(tx, actor, objectId, input) {
  const object = id(objectId, 'Объект');
  const due = dueDate(input?.due_at);
  const lines = normalizeLines(input?.lines);
  // A pre-migration retry must still match its saved command. New writes require an assignee.
  const payload = { object, due, lines };
  if (input?.warehouse_assignee_id != null) payload.warehouse_assignee_id = id(input.warehouse_assignee_id, 'Кладовщик');
  if (input?.recipient_employee_id != null) payload.recipient_employee_id = id(input.recipient_employee_id, 'Получатель');
  await lockPermissionSnapshot(tx);
  return command(tx, actor, input, 'create', payload, async actorId => {
    if (!payload.warehouse_assignee_id) fail(400, 'Выберите кладовщика.');
    if (!payload.recipient_employee_id) fail(400, 'Выберите получателя.');
    if (!await tx.prepare('SELECT id FROM work_employees WHERE id=? FOR KEY SHARE').get(payload.recipient_employee_id)) {
      fail(409, 'Получатель не найден.');
    }
    const assignee = await tx.prepare(`SELECT u.id ${warehouseAssigneeSelection} AND u.id=? FOR SHARE OF u,a,p`)
      .get(payload.warehouse_assignee_id);
    if (!assignee) fail(409, 'Выбранный кладовщик недоступен. Выберите другого сотрудника.');
    await requireOpenObject(tx, object);
    const now = new Date().toISOString();
    const request = await tx.prepare(`INSERT INTO supply_requests(object_id,due_at,created_by,created_at,warehouse_assignee_id,recipient_employee_id)
      VALUES(?,?,?,?,?,?) RETURNING *`).get(object, due, actorId, now, assignee.id, payload.recipient_employee_id);
    const saved = [];
    for (const line of lines) {
      const source = line.item_id ? 'warehouse_items' : 'work_equipment';
      if (!await tx.prepare('SELECT id FROM ' + source + ' WHERE id=? FOR KEY SHARE').get(line.item_id ?? line.equipment_id)) {
        fail(404, 'Позиция заявки не найдена.');
      }
      saved.push(await tx.prepare(`INSERT INTO supply_request_lines(request_id,item_id,equipment_id,quantity)
        VALUES(?,?,?,?) RETURNING *`).get(request.id, line.item_id ?? null, line.equipment_id ?? null, line.quantity));
    }
    return { ...request, lines: saved };
  });
}

export async function markSupplyOpened(tx, actor, requestId) {
  const request = await lockRequest(tx, id(requestId, 'Заявка'));
  if (request.opened_at) return request;
  return tx.prepare('UPDATE supply_requests SET opened_by=?,opened_at=? WHERE id=? RETURNING *')
    .get(id(actor?.id, 'Исполнитель'), new Date().toISOString(), request.id);
}

export async function takeSupplyRequest(tx, actor, requestId) {
  const request = await lockRequest(tx, id(requestId, 'Заявка'));
  if (request.taken_at) return request;
  requireActive(request);
  const actorId = id(actor?.id, 'Исполнитель');
  const now = new Date().toISOString();
  return tx.prepare(`UPDATE supply_requests SET taken_by=?,taken_at=?,status='in_progress',
    opened_by=COALESCE(opened_by,?),opened_at=COALESCE(opened_at,?) WHERE id=? RETURNING *`)
    .get(actorId, now, actorId, now, request.id);
}

const activeStaffSelection = `FROM users u
  JOIN work_employee_access a ON a.user_id=u.id AND a.employee_id=u.employee_id
  JOIN user_permissions p ON p.user_id=u.id
  WHERE u.status='active' AND a.state='active'`;
const activeCourierSelection = activeStaffSelection + " AND p.permission='employee_cabinet'";
const warehouseAssigneeSelection = activeStaffSelection + " AND p.permission='manage_warehouse' AND NOT u.password_change_required";

function activeCourier(db, courierId, { lock = false } = {}) {
  return db.prepare(`SELECT u.id,u.employee_id ${activeCourierSelection} AND u.id=?${lock ? ' FOR SHARE OF u,a,p' : ''}`).get(courierId);
}

async function requireCourier(tx, courierId) {
  const user = await activeCourier(tx, courierId, { lock: true });
  if (!user) fail(409, 'Выберите действующего сотрудника с доступом к кабинету.');
  return user;
}

export async function requireSupplyCabinet(db, courierId, options) {
  if (!await activeCourier(db, courierId, options)) fail(403, 'role');
}

async function allocatedLines(tx, table, parent, lines, reference) {
  const available = table === 'request'
    ? await tx.prepare('SELECT id,item_id,equipment_id,to_dispatch AS available FROM supply_line_totals WHERE request_id=? ORDER BY item_id,equipment_id').all(parent)
    : await tx.prepare(`SELECT s.id,r.item_id,r.equipment_id,s.quantity-s.delivered-s.returned AS available
      FROM supply_shipment_lines s JOIN supply_request_lines r ON r.id=s.request_line_id
      WHERE s.shipment_id=? ORDER BY r.item_id,r.equipment_id`).all(parent);
  const selected = new Map(lines.map(line => [line[reference], line.quantity]));
  const rows = available.filter(line => selected.has(line.id));
  if (rows.length !== lines.length) fail(400, 'Позиция не принадлежит выбранному документу.');
  // Always lock stock in item-id order, then equipment-id order, across different requests.
  for (const row of rows) {
    row.quantity = selected.get(row.id);
    if (row.equipment_id && row.quantity !== '1.000') fail(400, 'Укажите одну единицу техники.');
    if (Number(row.quantity) > Number(row.available)) fail(409, 'Количество превышает остаток по позиции.');
  }
  return rows;
}

async function moveLine(tx, line, shipmentLineId, type, place, actorId, now, objectId, comment = '', deliveredAt = null) {
  const outgoing = type === 'supply_dispatch';
  const from = outgoing ? place : null;
  const to = outgoing ? null : place;
  if (line.item_id) {
    await lockItem(tx, line.item_id);
    await applyMovement(tx, {
      command_id: randomUUID(), type, item_id: line.item_id, quantity: line.quantity,
      from_place_id: from, to_place_id: to, object_id: objectId, comment, actor_id: actorId, created_at: now,
      report_id: null, supply_shipment_line_id: shipmentLineId, delivered_at:deliveredAt,
    });
    return;
  }
  const equipment = await tx.prepare(`SELECT warehouse_place_id,supply_shipment_line_id,transport_to_place_id FROM work_equipment
    WHERE id=? FOR NO KEY UPDATE`).get(line.equipment_id);
  if (outgoing ? equipment.warehouse_place_id !== from : equipment.supply_shipment_line_id !== shipmentLineId) {
    fail(409, 'Техника уже перемещена или находится в другом месте.');
  }
  if (outgoing && (equipment.transport_to_place_id || await tx.prepare("SELECT 1 FROM equipment_handoffs WHERE equipment_id=? AND status='pending'").get(line.equipment_id))) {
    fail(409, 'Техника уже передаётся.');
  }
  await tx.prepare('UPDATE work_equipment SET warehouse_place_id=?,supply_shipment_line_id=?,updated_at=? WHERE id=?')
    .run(to, outgoing ? shipmentLineId : null, now, line.equipment_id);
  await tx.prepare(`INSERT INTO warehouse_equipment_movements
    (equipment_id,from_place_id,to_place_id,actor_id,created_at,supply_type,supply_shipment_line_id,reason,delivered_at,destination_object_id)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).run(line.equipment_id, from, to, actorId, now, type, shipmentLineId, comment || null,deliveredAt,objectId);
}

export async function dispatchSupply(tx, actor, requestId, input) {
  const requestKey = id(requestId, 'Заявка');
  const courier = id(input?.courier_user_id, 'Доставщик');
  const lines = normalizeLines(input?.lines, 'request_line_id');
  await lockPermissionSnapshot(tx);
  return command(tx, actor, input, 'dispatch', { requestKey, courier, lines }, async actorId => {
    const request = await lockRequest(tx, requestKey);
    requireActive(request);
    if (!request.recipient_employee_id) fail(409, 'Для новой отправки создайте заявку с указанным получателем.');
    if (!request.taken_at) fail(409, 'Возьмите заявку в работу перед отправкой.');
    await requireOpenObject(tx, request.object_id);
    const carrier = await requireCourier(tx, courier);
    const base = await tx.prepare("SELECT id FROM warehouse_places WHERE kind='base'").get();
    const selected = await allocatedLines(tx, 'request', requestKey, lines, 'request_line_id');
    if (selected.some(line => line.equipment_id)) {
      const receiver = await tx.prepare(`SELECT u.id ${activeCourierSelection} AND u.employee_id=? FOR SHARE OF u,a,p`).get(request.recipient_employee_id);
      if (!receiver) fail(409, 'Для приёмки техники получателю нужен действующий личный кабинет.');
    }
    const now = new Date().toISOString();
    const shipment = await tx.prepare(`INSERT INTO supply_shipments(request_id,courier_user_id,courier_employee_id,dispatched_by,dispatched_at)
      VALUES(?,?,?,?,?) RETURNING *`).get(requestKey, courier, carrier.employee_id, actorId, now);
    const saved = [];
    for (const line of selected) {
      const entry = await tx.prepare(`INSERT INTO supply_shipment_lines(shipment_id,request_line_id,quantity)
        VALUES(?,?,?) RETURNING *`).get(shipment.id, line.id, line.quantity);
      await moveLine(tx, line, entry.id, 'supply_dispatch', base.id, actorId, now, request.object_id);
      saved.push(entry);
    }
    return { ...shipment, lines: saved };
  });
}

function settleShipment(tx, actor, shipmentId, input, returning) {
  const shipmentKey = id(shipmentId, 'Отправка');
  const lines = normalizeLines(input?.lines, 'shipment_line_id');
  const comment = returning ? reason(input?.reason) : '';
  const type = returning ? 'supply_return' : 'supply_delivery';
  const payload = { shipmentKey, lines, comment };
  // Older clients sent no actual time. Keep their existing command keys replayable.
  if (!returning && Object.hasOwn(input,'delivered_at')) {
    const at = input.delivered_at;
    if (!(typeof at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(at)
      && Number.isFinite(Date.parse(at)) && new Date(at).toISOString().slice(0,19) === at.slice(0,19))) {
      fail(400,'Проверьте дату и время доставки.');
    }
    payload.delivered_at = new Date(at).toISOString();
  }
  return command(tx, actor, input, type, payload, async actorId => {
    const shipment = await tx.prepare('SELECT * FROM supply_shipments WHERE id=?').get(shipmentKey);
    if (!shipment) fail(404, 'Отправка не найдена.');
    if (!returning && shipment.courier_user_id !== actorId) fail(403, 'Отправка назначена другому сотруднику.');
    const request = await lockRequest(tx, shipment.request_id);
    requireActive(request);
    const place = returning
      ? await tx.prepare("SELECT id FROM warehouse_places WHERE kind='base'").get()
      : request.recipient_employee_id
        ? await tx.prepare('SELECT id FROM warehouse_places WHERE employee_id=?').get(request.recipient_employee_id)
        : await tx.prepare('SELECT id FROM warehouse_places WHERE object_id=?').get(request.object_id);
    const selected = await allocatedLines(tx, 'shipment', shipmentKey, lines, 'shipment_line_id');
    const now = new Date().toISOString();
    const deliveredAt = payload.delivered_at ?? null;
    if (deliveredAt && (deliveredAt < shipment.dispatched_at || deliveredAt > now)) {
      fail(400, 'Время доставки должно быть между отправкой и текущим временем.');
    }
    const field = returning ? 'returned' : 'delivered';
    const saved = [];
    for (const line of selected) {
      if (line.equipment_id && request.recipient_employee_id) {
        if (returning) {
          await cancelShipmentEquipmentOffer(tx,line.id);
        } else {
          if (await tx.prepare("SELECT 1 FROM equipment_handoffs WHERE shipment_line_id=? AND status='pending'").get(line.id)) {
            fail(409,'Получатель ещё не подтвердил приёмку техники.');
          }
          const handoff = await offerShipmentEquipment(tx,{equipmentId:line.equipment_id,shipmentLineId:line.id,
            fromEmployeeId:shipment.courier_employee_id,toEmployeeId:request.recipient_employee_id,
            actorId,deliveredAt,objectId:request.object_id});
          saved.push({...await tx.prepare('SELECT * FROM supply_shipment_lines WHERE id=?').get(line.id),pending_transfer_id:handoff.id});
          continue;
        }
      }
      await moveLine(tx, line, line.id, type, place.id, actorId, now, request.object_id, comment,deliveredAt);
      saved.push(await tx.prepare('UPDATE supply_shipment_lines SET ' + field + '=' + field + '+? WHERE id=? RETURNING *')
        .get(line.quantity, line.id));
    }
    if (!returning) await completeDeliveredRequest(tx, request.id, actorId, now);
    return { ...shipment, lines: saved };
  });
}

function completeDeliveredRequest(tx, requestId, actorId, now) {
  return tx.prepare(`UPDATE supply_requests SET status='completed',closed_by=?,closed_at=? WHERE id=?
    AND NOT EXISTS (SELECT 1 FROM supply_line_totals WHERE request_id=? AND delivered<quantity)`)
    .run(actorId, now, requestId, requestId);
}

// resolveHandoff holds the request, equipment and pending handoff locks in this transaction.
export async function acceptShipmentEquipment(tx, actor, shipmentLineId, deliveredAt) {
  const line = await tx.prepare(`SELECT sl.id,sl.quantity,r.equipment_id,s.request_id,q.object_id,p.id AS place_id
    FROM supply_shipment_lines sl JOIN supply_request_lines r ON r.id=sl.request_line_id
    JOIN supply_shipments s ON s.id=sl.shipment_id JOIN supply_requests q ON q.id=s.request_id
    JOIN warehouse_places p ON p.employee_id=q.recipient_employee_id
    WHERE sl.id=? AND q.recipient_employee_id=? AND q.closed_at IS NULL
      AND r.equipment_id IS NOT NULL AND sl.delivered=0 AND sl.returned=0`).get(shipmentLineId,actor.employee_id);
  if (!line) fail(409,'Приёмка этой строки недоступна.');
  const now = new Date().toISOString();
  await moveLine(tx,line,line.id,'supply_delivery',line.place_id,actor.id,now,line.object_id,'',deliveredAt);
  await tx.prepare('UPDATE supply_shipment_lines SET delivered=quantity WHERE id=?').run(line.id);
  await completeDeliveredRequest(tx,line.request_id,actor.id,now);
}

export function deliverSupply(tx, actor, shipmentId, input) {
  return settleShipment(tx, actor, shipmentId, input, false);
}

export function returnSupply(tx, actor, shipmentId, input) {
  return settleShipment(tx, actor, shipmentId, input, true);
}

export function closeSupplyRequest(tx, actor, objectId, requestId, input) {
  const object = id(objectId, 'Объект');
  const requestKey = id(requestId, 'Заявка');
  const comment = reason(input?.reason);
  return command(tx, actor, input, 'close', { object, requestKey, comment }, async actorId => {
    const request = await lockRequest(tx, requestKey);
    if (request.object_id !== object) fail(404, 'Заявка объекта не найдена.');
    requireActive(request);
    if (await tx.prepare('SELECT 1 FROM supply_line_totals WHERE request_id=? AND in_transit>0 LIMIT 1').get(requestKey)) {
      fail(409, 'Сначала подтвердите доставку или возврат отправленного.');
    }
    return tx.prepare("UPDATE supply_requests SET status='closed',closed_by=?,closed_at=?,close_reason=? WHERE id=? RETURNING *")
      .get(actorId, new Date().toISOString(), comment, requestKey);
  });
}

const shipmentLineView = ({ employee = false } = {}) => `SELECT
  CASE
    WHEN bool_or(sl.delivered+sl.returned < sl.quantity) THEN 'in_transit'
    WHEN bool_and(sl.delivered=sl.quantity) THEN 'delivered'
    WHEN bool_and(sl.returned=sl.quantity) THEN 'returned'
    ELSE 'settled'
  END AS status,
  jsonb_agg(jsonb_build_object(
    'id',sl.id::text, 'name',COALESCE(i.name,e.name), 'unit',COALESCE(i.unit,'шт'),
    'inventory_number',e.inventory_number,
    ${employee ? '' : `'shipment_id',sl.shipment_id::text, 'request_line_id',sl.request_line_id::text,
      'item_id',r.item_id::text, 'equipment_id',r.equipment_id::text, 'serial_number',e.serial_number,`}
    'quantity',sl.quantity::text, 'delivered',sl.delivered::text, 'returned',sl.returned::text,
    'in_transit',(sl.quantity-sl.delivered-sl.returned)::text
  ) || CASE WHEN transfers.history IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('handoffs',transfers.history) END ORDER BY sl.id) AS lines
  FROM supply_shipment_lines sl JOIN supply_request_lines r ON r.id=sl.request_line_id
  LEFT JOIN warehouse_items i ON i.id=r.item_id LEFT JOIN work_equipment e ON e.id=r.equipment_id
  LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('status',h.status,'opened_at',h.opened_at,
    'resolved_at',h.resolved_at,'delivered_at',h.delivered_at) ORDER BY h.id) AS history
    FROM equipment_handoffs h WHERE h.shipment_line_id=sl.id) transfers ON r.equipment_id IS NOT NULL
  WHERE sl.shipment_id=s.id`;

const shipmentMovementRows = `FROM supply_shipment_lines sl JOIN (
    SELECT id,supply_shipment_line_id,type,quantity::text,created_at,actor_id,NULLIF(comment,'') AS reason,delivered_at
    FROM warehouse_movements
    UNION ALL
    SELECT id,supply_shipment_line_id,supply_type,'1.000',created_at,actor_id,NULLIF(reason,''),delivered_at
    FROM warehouse_equipment_movements
  ) m ON m.supply_shipment_line_id=sl.id`;

const shipmentMovementView = `SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'shipment_line_id',sl.id::text, 'type',m.type, 'quantity',m.quantity,
    'created_at',m.created_at, 'actor_id',m.actor_id::text, 'actor_name',COALESCE(e.full_name,u.login), 'reason',m.reason
  ) || CASE WHEN m.delivered_at IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('delivered_at',m.delivered_at) END ORDER BY m.created_at,sl.id,m.id),'[]'::jsonb) AS movements
  ${shipmentMovementRows}
  JOIN users u ON u.id=m.actor_id LEFT JOIN work_employees e ON e.id=u.employee_id
  WHERE sl.shipment_id=s.id`;

const courierDeliveryMarks = `SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'shipment_line_id',event.line_id::text,'quantity',event.quantity,'created_at',event.created_at,'delivered_at',event.delivered_at
  ) ORDER BY event.created_at,event.line_id,event.id),'[]'::jsonb) AS delivery_marks
  FROM (
    SELECT sl.id AS line_id,m.id,m.quantity,m.created_at::timestamptz AS created_at,m.delivered_at
    ${shipmentMovementRows}
    WHERE sl.shipment_id=s.id AND m.actor_id=s.courier_user_id AND m.type='supply_delivery'
      AND NOT EXISTS (SELECT 1 FROM equipment_handoffs h WHERE h.shipment_line_id=sl.id)
    UNION ALL
    SELECT h.shipment_line_id,h.id,'1.000',h.opened_at,h.delivered_at FROM equipment_handoffs h
    JOIN supply_shipment_lines sl ON sl.id=h.shipment_line_id
    WHERE sl.shipment_id=s.id AND h.opened_by=s.courier_user_id
  ) event`;

const objectView = `jsonb_build_object('id',o.id::text, 'name',o.name, 'closed_at',o.closed_at)`;
const baseBalanceJoin = `LEFT JOIN warehouse_balances b ON b.item_id=i.id
  AND b.place_id=(SELECT id FROM warehouse_places WHERE kind='base')`;
const requestLineBaseAvailability = `CASE WHEN t.item_id IS NOT NULL THEN COALESCE(b.quantity,0.000)::text
  WHEN p.kind='base' THEN '1.000' ELSE '0.000' END`;

const recipientKit = () => `SELECT COALESCE(jsonb_agg(to_jsonb(kit) ORDER BY kit.name,kit.item_id,kit.equipment_id),'[]'::jsonb) AS items
  FROM (
    SELECT i.id::text AS item_id,NULL::text AS equipment_id,i.name,i.unit,b.quantity::text,
      NULL::text AS inventory_number,NULL::text AS serial_number,false AS in_transit
    FROM warehouse_places p JOIN warehouse_balances b ON b.place_id=p.id JOIN warehouse_items i ON i.id=b.item_id
    WHERE p.employee_id=r.recipient_employee_id AND b.quantity>0
    UNION ALL
    SELECT NULL,e.id::text,e.name,'шт','1.000',e.inventory_number,e.serial_number,
      e.supply_shipment_line_id IS NOT NULL OR e.transport_to_place_id IS NOT NULL
    ${equipmentJoins}
    WHERE COALESCE(person.id,courier.id)=r.recipient_employee_id
  ) kit`;

export async function listSupplyRequests(db, { objectId, warehouse = false } = {}) {
  const object = objectId == null ? null : id(objectId, 'Объект');
  if (object && !await db.prepare('SELECT 1 FROM work_objects WHERE id=?').get(object)) fail(404, 'Объект не найден.');
  return db.prepare(`SELECT r.id,r.object_id,r.due_at,r.status,r.created_by,r.created_at,
    r.opened_by,r.opened_at,r.taken_by,r.taken_at,r.closed_by,r.closed_at,r.close_reason,${objectView} AS object,
    r.recipient_employee_id,re.full_name AS recipient_name,${warehouse ? 'kit.items AS recipient_kit,' : ''}
    r.warehouse_assignee_id,COALESCE(we.full_name,wu.login) AS warehouse_assignee_name,
    COALESCE(ce.full_name,cu.login) AS created_by_name, COALESCE(oe.full_name,ou.login) AS opened_by_name,
    COALESCE(te.full_name,tu.login) AS taken_by_name, COALESCE(xe.full_name,xu.login) AS closed_by_name,
    COALESCE(plan.lines,'[]'::jsonb) AS lines, COALESCE(shipments.list,'[]'::jsonb) AS shipments
    FROM supply_requests r JOIN work_objects o ON o.id=r.object_id
    LEFT JOIN work_employees re ON re.id=r.recipient_employee_id
    ${warehouse ? `CROSS JOIN LATERAL (${recipientKit()}) kit` : ''}
    JOIN users cu ON cu.id=r.created_by LEFT JOIN work_employees ce ON ce.id=cu.employee_id
    LEFT JOIN users wu ON wu.id=r.warehouse_assignee_id LEFT JOIN work_employees we ON we.id=wu.employee_id
    LEFT JOIN users ou ON ou.id=r.opened_by LEFT JOIN work_employees oe ON oe.id=ou.employee_id
    LEFT JOIN users tu ON tu.id=r.taken_by LEFT JOIN work_employees te ON te.id=tu.employee_id
    LEFT JOIN users xu ON xu.id=r.closed_by LEFT JOIN work_employees xe ON xe.id=xu.employee_id
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id',t.id::text, 'request_id',t.request_id::text, 'item_id',t.item_id::text, 'equipment_id',t.equipment_id::text,
        'name',COALESCE(i.name,e.name), 'unit',COALESCE(i.unit,'шт'),
        'inventory_number',e.inventory_number, 'serial_number',e.serial_number,
        ${warehouse ? `'available_on_base',${requestLineBaseAvailability},` : ''}
        'quantity',t.quantity::text, 'dispatched',t.dispatched::text, 'delivered',t.delivered::text,
        'returned',t.returned::text, 'in_transit',t.in_transit::text, 'to_dispatch',t.to_dispatch::text
      ) ORDER BY t.id) AS lines
      FROM supply_line_totals t LEFT JOIN warehouse_items i ON i.id=t.item_id
      LEFT JOIN work_equipment e ON e.id=t.equipment_id
      ${warehouse ? `${baseBalanceJoin} LEFT JOIN warehouse_places p ON p.id=e.warehouse_place_id` : ''}
      WHERE t.request_id=r.id
    ) plan
    CROSS JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
        'id',s.id::text, 'request_id',s.request_id::text, 'courier_user_id',s.courier_user_id::text, 'courier_name',COALESCE(ke.full_name,ku.login),
        'dispatched_by',s.dispatched_by::text, 'dispatched_by_name',COALESCE(de.full_name,du.login),
        'dispatched_at',s.dispatched_at, 'status',sent.status, 'lines',sent.lines, 'movements',history.movements
      ) ORDER BY s.id) AS list
      FROM supply_shipments s
      JOIN users ku ON ku.id=s.courier_user_id LEFT JOIN work_employees ke ON ke.id=COALESCE(s.courier_employee_id,ku.employee_id)
      JOIN users du ON du.id=s.dispatched_by LEFT JOIN work_employees de ON de.id=du.employee_id
      CROSS JOIN LATERAL (${shipmentLineView()}) sent
      CROSS JOIN LATERAL (${shipmentMovementView}) history
      WHERE s.request_id=r.id
    ) shipments
    WHERE (?::bigint IS NULL OR r.object_id=?)
    ORDER BY r.id DESC`).all(object, object);
}

export async function listSupplyCatalog(db, { warehouse = false, dispatch = false, organize = false } = {}) {
  const [items, equipment, couriers, warehouseAssignees, recipients] = await Promise.all([
    db.prepare(`SELECT i.id,i.name,i.unit${warehouse ? ',COALESCE(b.quantity,0.000) AS available_on_base' : ''}
      FROM warehouse_items i ${warehouse ? baseBalanceJoin : ''} ORDER BY i.name,i.id`).all(),
    db.prepare(`SELECT e.id,e.name,e.inventory_number,e.serial_number,e.equipment_type${warehouse ? `,
        CASE WHEN e.supply_shipment_line_id IS NOT NULL OR e.transport_to_place_id IS NOT NULL THEN 'transit' ELSE p.kind END AS kind,
        (CASE WHEN p.kind='base' THEN 1.000 ELSE 0.000 END)::text AS available_on_base` : ''}
      FROM work_equipment e ${warehouse ? 'LEFT JOIN warehouse_places p ON p.id=e.warehouse_place_id' : ''}
      ORDER BY e.name,e.id`).all(),
    dispatch ? db.prepare(`SELECT u.id,e.full_name AS name
      FROM work_employees e JOIN (SELECT u.id,u.employee_id ${activeCourierSelection}) u ON u.employee_id=e.id
      ORDER BY e.full_name,u.id`).all() : undefined,
    organize ? db.prepare(`SELECT u.id,e.full_name AS name
      FROM work_employees e JOIN (SELECT u.id,u.employee_id ${warehouseAssigneeSelection}) u ON u.employee_id=e.id
      ORDER BY e.full_name,u.id`).all() : undefined,
    organize ? db.prepare('SELECT id,full_name AS name FROM work_employees ORDER BY full_name,id').all() : undefined,
  ]);
  return { items, equipment, ...(couriers ? { couriers } : {}), ...(organize ? { warehouse_assignees: warehouseAssignees, recipients } : {}) };
}

const shipmentCourier = `JOIN users carrier ON carrier.id=s.courier_user_id
  AND (s.courier_employee_id IS NULL OR carrier.employee_id=s.courier_employee_id)`;

export function listEmployeeSupplyShipments(db, courierId) {
  return db.prepare(`SELECT s.id,s.request_id,s.dispatched_at,r.due_at,r.recipient_employee_id,recipient.full_name AS recipient_name,
    ${objectView} AS object,sent.status,sent.lines,marks.delivery_marks
    FROM supply_shipments s ${shipmentCourier}
    JOIN supply_requests r ON r.id=s.request_id JOIN work_objects o ON o.id=r.object_id
    LEFT JOIN work_employees recipient ON recipient.id=r.recipient_employee_id
    CROSS JOIN LATERAL (${shipmentLineView({ employee: true })}) sent
    CROSS JOIN LATERAL (${courierDeliveryMarks}) marks
    WHERE s.courier_user_id=? ORDER BY s.id DESC`).all(courierId);
}

export async function requireSupplyShipmentOwner(db, shipmentId, courierId) {
  const shipment = id(shipmentId, 'Отправка');
  if (!await db.prepare(`SELECT 1 FROM supply_shipments s ${shipmentCourier} WHERE s.id=? AND s.courier_user_id=?`).get(shipment, courierId)) {
    fail(404, 'Отправка не найдена.');
  }
}
