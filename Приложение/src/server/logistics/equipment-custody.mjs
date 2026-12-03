import { contractUpload } from '../objects/object-information.mjs';
import { id, listWarehouseItemsForEmployee, requireOpenObject } from './warehouse.mjs';
import * as supply from './supply.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), {status});
}

function noteText(input) {
  if (typeof input !== 'string' || input.length > 1000 || input.includes('\0')) fail(400, 'Введите замечание до 1000 символов.');
  return input.trim();
}

function placeLabel(p, person, site) {
  return `CASE ` + p + `.kind WHEN 'employee' THEN ` + person + `.full_name WHEN 'object' THEN ` + site +
    `.name WHEN 'base' THEN 'База' WHEN 'service' THEN 'Сервис' END`;
}

export const equipmentFields = `e.*,
  CASE WHEN e.supply_shipment_line_id IS NOT NULL OR e.transport_to_place_id IS NOT NULL THEN 'transit' ELSE p.kind END AS kind,
  p.object_id,COALESCE(person.id,courier.id) AS holder_employee_id,COALESCE(person.full_name,courier.full_name) AS holder_name,
  h.id AS pending_transfer_id,receiver.full_name AS pending_recipient_name,transport_dest.kind AS transport_destination_kind,
  CASE WHEN e.supply_shipment_line_id IS NOT NULL OR e.transport_to_place_id IS NOT NULL THEN 'В пути'
    ELSE ` + placeLabel('p','person','site') + ` END AS place_name`;
export const equipmentJoins = ` FROM work_equipment e LEFT JOIN warehouse_places p ON p.id=e.warehouse_place_id
  LEFT JOIN work_employees person ON person.id=p.employee_id LEFT JOIN work_objects site ON site.id=p.object_id
  LEFT JOIN supply_shipment_lines sl ON sl.id=e.supply_shipment_line_id LEFT JOIN supply_shipments s ON s.id=sl.shipment_id
  LEFT JOIN users u ON u.id=s.courier_user_id LEFT JOIN work_employees courier ON courier.id=COALESCE(s.courier_employee_id,u.employee_id)
  LEFT JOIN equipment_handoffs h ON h.equipment_id=e.id AND h.status='pending'
  LEFT JOIN work_employees receiver ON receiver.id=h.to_employee_id
  LEFT JOIN warehouse_places transport_dest ON transport_dest.id=e.transport_to_place_id`;

export function equipmentList(db) {
  return db.prepare('SELECT ' + equipmentFields + equipmentJoins + ' ORDER BY e.name,e.id').all();
}

export async function equipmentHistory(db, {equipment_id, limit = 50} = {}) {
  const unitId = equipment_id == null ? null : id(equipment_id,'Оборудование');
  const count = Number(id(limit,'Количество'));
  if (count > 100) fail(400,'Максимум 100 движений.');
  const movements = await db.prepare(`SELECT m.id,m.equipment_id,m.from_place_id,m.to_place_id,m.actor_id,m.created_at,
    m.destination_object_id,m.transport_to_place_id,m.supply_type,m.supply_shipment_line_id,m.delivered_at,
    CASE WHEN private_note.id IS NULL THEN m.reason END AS reason,
    e.name,e.inventory_number,u.login AS actor_login,
    site.name AS destination_object_name,site.name AS object_name,carrier.full_name AS courier_name,
    CASE WHEN m.supply_type IN ('supply_delivery','supply_return') THEN 'В пути' ELSE `+placeLabel('p1','a','o1')+` END AS from_place_name,
    CASE WHEN m.supply_type='supply_dispatch' THEN 'В пути' WHEN dest.kind='service' THEN 'В пути в сервис' WHEN dest.kind='base' THEN 'В пути на базу' ELSE `+placeLabel('p2','b','o2')+` END AS to_place_name
    FROM warehouse_equipment_movements m JOIN work_equipment e ON e.id=m.equipment_id JOIN users u ON u.id=m.actor_id
    LEFT JOIN warehouse_places p1 ON p1.id=m.from_place_id LEFT JOIN work_employees a ON a.id=p1.employee_id LEFT JOIN work_objects o1 ON o1.id=p1.object_id
    LEFT JOIN warehouse_places p2 ON p2.id=m.to_place_id LEFT JOIN work_employees b ON b.id=p2.employee_id LEFT JOIN work_objects o2 ON o2.id=p2.object_id
    LEFT JOIN warehouse_places dest ON dest.id=m.transport_to_place_id
    LEFT JOIN supply_shipment_lines sl ON sl.id=m.supply_shipment_line_id LEFT JOIN supply_shipments s ON s.id=sl.shipment_id
    LEFT JOIN users driver ON driver.id=s.courier_user_id
    LEFT JOIN work_employees carrier ON carrier.id=COALESCE(s.courier_employee_id,driver.employee_id)
    LEFT JOIN work_objects site ON site.id=m.destination_object_id
    LEFT JOIN LATERAL (SELECT h.id FROM equipment_handoffs h WHERE h.equipment_id=m.equipment_id AND h.status='accepted'
      AND h.shipment_line_id IS NULL AND h.resolved_by=m.actor_id AND h.from_employee_id=p1.employee_id
      AND h.to_employee_id=p2.employee_id AND h.note=m.reason LIMIT 1) private_note ON m.reason IS NOT NULL
    WHERE (?::bigint IS NULL OR m.equipment_id=?) ORDER BY m.id DESC LIMIT ?`).all(unitId,unitId,count);
  const transfers = await db.prepare(`SELECT concat('handoff-',h.id,'-',event.status) AS id,h.equipment_id,
    e.name,e.inventory_number,event.status AS handoff_status,event.at AS created_at,u.login AS actor_login,
    a.full_name AS from_place_name,b.full_name AS to_place_name,site.name AS destination_object_name,site.name AS object_name
    FROM equipment_handoffs h JOIN work_equipment e ON e.id=h.equipment_id
    JOIN work_employees a ON a.id=h.from_employee_id JOIN work_employees b ON b.id=h.to_employee_id
    LEFT JOIN work_objects site ON site.id=h.destination_object_id
    CROSS JOIN LATERAL (VALUES ('pending',h.opened_at,h.opened_by),(h.status,h.resolved_at,h.resolved_by)) event(status,at,actor_id)
    JOIN users u ON u.id=event.actor_id
    WHERE h.shipment_line_id IS NULL AND (?::bigint IS NULL OR h.equipment_id=?)
    ORDER BY event.at DESC,h.id DESC LIMIT ?`).all(unitId,unitId,count);
  return [...transfers,...movements].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at)).slice(0,count);
}

async function lockUnit(tx, unitId) {
  const unit = await tx.prepare(`SELECT e.*,p.employee_id,p.kind AS place_kind FROM work_equipment e
    LEFT JOIN warehouse_places p ON p.id=e.warehouse_place_id WHERE e.id=? FOR UPDATE OF e`).get(id(unitId,'Оборудование'));
  if (!unit) fail(404,'Карточка оборудования не найдена.');
  return unit;
}

async function targetPlace(tx, placeId) {
  const place = await tx.prepare('SELECT * FROM warehouse_places WHERE id=?').get(id(placeId,'Место'));
  if (!place || place.kind === 'object') fail(400,'Выберите сотрудника, базу или сервис.');
  return place;
}

async function employeePlace(tx, employeeId) {
  const place = await tx.prepare("SELECT * FROM warehouse_places WHERE kind='employee' AND employee_id=?").get(id(employeeId,'Сотрудник'));
  if (!place) fail(400,'Сотрудник не найден.');
  return place;
}

async function activeReceiver(tx, employeeId) {
  const user = await tx.prepare(`SELECT u.id FROM users u JOIN work_employee_access a ON a.user_id=u.id AND a.employee_id=u.employee_id
    JOIN user_permissions p ON p.user_id=u.id AND p.permission='employee_cabinet'
    WHERE u.employee_id=? AND u.status='active' AND a.state='active'`).get(employeeId);
  if (!user) fail(409,'Для подтверждения приёма у сотрудника должен быть действующий личный кабинет.');
}

async function setLocation(tx, unit, placeId, actorId, {objectId=null,note='',transportTo=null} = {}) {
  const now = new Date().toISOString();
  const row = await tx.prepare(`UPDATE work_equipment SET warehouse_place_id=?,
    warehouse_initial_place_id=COALESCE(warehouse_initial_place_id,?),warehouse_location_set_by=COALESCE(warehouse_location_set_by,?),
    warehouse_location_set_at=COALESCE(warehouse_location_set_at,?),updated_at=?,transport_to_place_id=? WHERE id=? RETURNING *`)
    .get(placeId,placeId,actorId,now,now,transportTo,unit.id);
  await tx.prepare(`INSERT INTO warehouse_equipment_movements(equipment_id,from_place_id,to_place_id,actor_id,created_at,destination_object_id,reason,transport_to_place_id)
    VALUES(?,?,?,?,?,?,?,?)`).run(unit.id,unit.warehouse_place_id,placeId,actorId,now,objectId,note || null,transportTo);
  return row;
}

async function pending(tx, equipmentId) {
  return tx.prepare("SELECT * FROM equipment_handoffs WHERE equipment_id=? AND status='pending'").get(equipmentId);
}

async function offer(tx, {equipmentId,fromEmployeeId,toEmployeeId,actorId,shipmentLineId=null,deliveredAt=null,objectId=null}) {
  const current = await pending(tx,equipmentId);
  if (current) {
    if (current.to_employee_id === toEmployeeId && current.shipment_line_id === shipmentLineId && current.destination_object_id === objectId) return current;
    fail(409,'Дождитесь решения по текущей передаче.');
  }
  await activeReceiver(tx,toEmployeeId);
  return tx.prepare(`INSERT INTO equipment_handoffs
    (equipment_id,from_employee_id,to_employee_id,opened_by,shipment_line_id,delivered_at,destination_object_id)
    VALUES(?,?,?,?,?,?,?) RETURNING id,equipment_id,status,to_employee_id,from_employee_id`)
    .get(equipmentId,fromEmployeeId,toEmployeeId,actorId,shipmentLineId,deliveredAt,objectId);
}

export async function offerShipmentEquipment(tx, values) {
  const unit = await lockUnit(tx, values.equipmentId);
  if (unit.supply_shipment_line_id !== values.shipmentLineId) fail(409,'Единица уже принята или возвращена.');
  return offer(tx,values);
}

export async function cancelShipmentEquipmentOffer(tx, shipmentLineId) {
  await tx.prepare("UPDATE equipment_handoffs SET status='cancelled',resolved_at=now() WHERE shipment_line_id=? AND status='pending'").run(shipmentLineId);
}

export function moveEquipment(tx, actor, unitId, placeId, input = {}) {
  if (input.command_id != null) {
    const {command_id, ...payload} = input;
    return supply.runStockCommand(tx,actor,{command_id},'equipment_move',payload,
      () => applyEquipmentMove(tx,actor,unitId,placeId,input));
  }
  return applyEquipmentMove(tx,actor,unitId,placeId,input);
}

async function applyEquipmentMove(tx, actor, unitId, placeId, input) {
  const unit = await lockUnit(tx,unitId);
  if (Object.hasOwn(input,'expected_place_id')) {
    const expected=input.expected_place_id===null ? null : id(input.expected_place_id,'Прежнее место');
    if (unit.warehouse_place_id !== expected) fail(409,'Место оборудования изменилось. Обновите карточку.');
  }
  const place = await targetPlace(tx,placeId);
  if (unit.supply_shipment_line_id) fail(409,'Техника в пути. Откройте её доставку.');
  const objectId = input.object_id ? id(input.object_id,'Объект назначения') : null;
  if (objectId) await requireOpenObject(tx,objectId);
  const note = noteText(input.comment ?? '');
  if ((unit.place_kind === 'object' || (unit.place_kind == null && input.equipment_id)) && !note) fail(400,'Укажите основание сверки прежнего места.');
  const current = await pending(tx,unit.id);
  if (current) {
    if (place.employee_id === current.to_employee_id && !input.transport && current.destination_object_id === objectId) return {...unit,pending_transfer_id:current.id};
    fail(409,'По этой единице ожидается подтверждение приёма.');
  }
  if (unit.transport_to_place_id) {
    if (input.transport && unit.transport_to_place_id === place.id && String(input.courier_employee_id) === unit.employee_id) return unit;
    if (input.transport || unit.transport_to_place_id !== place.id) fail(409,'Завершите текущую перевозку.');
    return setLocation(tx,unit,place.id,actor.id,{note});
  }
  if (input.transport) {
    if (!['base','service'].includes(place.kind) || place.id === unit.warehouse_place_id) fail(400,'Укажите место назначения перевозки.');
    const courier = await employeePlace(tx,input.courier_employee_id);
    // With a personal holder, a different courier must first accept the individual unit.
    if (unit.employee_id && unit.employee_id !== courier.employee_id) fail(409,'Сначала передайте единицу перевозчику с подтверждением приёма.');
    return setLocation(tx,unit,courier.id,actor.id,{transportTo:place.id,note,objectId});
  }
  if (place.id === unit.warehouse_place_id) return unit;
  if (unit.employee_id && place.employee_id) {
    const handoff = await offer(tx,{equipmentId:unit.id,fromEmployeeId:unit.employee_id,toEmployeeId:place.employee_id,actorId:actor.id,objectId});
    return {...unit,pending_transfer_id:handoff.id};
  }
  return setLocation(tx,unit,place.id,actor.id,{objectId,note});
}

export function requestEmployeeTransfer(tx, actor, equipmentId, input) {
  if (input.command_id == null) return applyEmployeeTransfer(tx,actor,equipmentId,input);
  const {command_id,...payload}=input;
  return supply.runStockCommand(tx,actor,{command_id},'employee_equipment_transfer',
    {...payload,equipment_id:id(equipmentId,'Оборудование')},()=>applyEmployeeTransfer(tx,actor,equipmentId,payload));
}

async function applyEmployeeTransfer(tx, actor, equipmentId, input) {
  const unit = await lockUnit(tx,equipmentId);
  if (!unit.employee_id || unit.employee_id !== actor.employee_id) fail(403,'Единица числится за другим сотрудником.');
  if (unit.supply_shipment_line_id) fail(409,'Откройте доставку снабжения.');
  if (input.action === 'depart' || input.action === 'arrive') {
    if (!['base','service'].includes(input.destination)) fail(400,'Выберите базу или сервис.');
    const target=await tx.prepare('SELECT id FROM warehouse_places WHERE kind=?').get(input.destination);
    if (input.action === 'arrive' && unit.transport_to_place_id !== target.id) fail(409,'У оборудования нет перевозки в выбранное место.');
    return applyEquipmentMove(tx,actor,unit.id,target.id,{transport:input.action==='depart',courier_employee_id:actor.employee_id});
  }
  if (input.action != null) fail(400,'Выберите действие с оборудованием.');
  if (unit.transport_to_place_id) fail(409,'Сначала завершите перевозку.');
  if (input.destination === 'base') {
    const base = await tx.prepare("SELECT id FROM warehouse_places WHERE kind='base'").get();
    return moveEquipment(tx,actor,unit.id,base.id,{comment:input.comment});
  }
  const receiver = await employeePlace(tx,input.recipient_employee_id);
  if (receiver.employee_id === unit.employee_id) fail(400,'Выберите коллегу для передачи.');
  return offer(tx,{equipmentId:unit.id,fromEmployeeId:unit.employee_id,toEmployeeId:receiver.employee_id,actorId:actor.id});
}

export function cancelWarehouseHandoff(tx, actor, handoffId) {
  if (!actor.permissions?.includes('manage_warehouse')) fail(403,'Недостаточно прав для отмены передачи.');
  return settleHandoff(tx,actor,handoffId,{decision:'cancelled'},true);
}

export function resolveHandoff(tx, actor, handoffId, input) {
  return settleHandoff(tx,actor,handoffId,input,false);
}

async function settleHandoff(tx, actor, handoffId, input, warehouseCancellation) {
  const cancelling=input.decision==='cancelled';
  if (!cancelling && !['accepted','refused'].includes(input.decision)) fail(400,'Выберите результат приёмки.');
  const key=id(handoffId,'Передача');
  const info=await tx.prepare(`SELECT h.equipment_id,h.from_employee_id,h.to_employee_id,h.shipment_line_id,s.request_id FROM equipment_handoffs h
    LEFT JOIN supply_shipment_lines sl ON sl.id=h.shipment_line_id LEFT JOIN supply_shipments s ON s.id=sl.shipment_id WHERE h.id=?`).get(key);
  if (!info) fail(404,'Передача не найдена.');
  if (cancelling) {
    if (!warehouseCancellation && info.from_employee_id !== actor.employee_id) fail(403,'Отменить передачу может её отправитель.');
    if (info.shipment_line_id) fail(409,'Для доставки оформите возврат снабжения.');
    if (input.note || input.photo) fail(400,'Замечание и фото прикладывает получатель.');
  } else if (info.to_employee_id !== actor.employee_id) fail(403,'Передача назначена другому получателю.');
  if (info.request_id) await tx.prepare('SELECT id FROM supply_requests WHERE id=? FOR UPDATE').get(info.request_id);
  const unit = await lockUnit(tx,info.equipment_id);
  const row = await tx.prepare('SELECT * FROM equipment_handoffs WHERE id=? FOR UPDATE').get(key);
  const note=noteText(input.note ?? '');
  let photo=null;
  if (input.photo) {
    try { photo=contractUpload(input.photo); } catch { fail(400,'Выберите фотографию в формате JPG или PNG до 5 МБ.'); }
    if (!photo.mime.startsWith('image/')) fail(400,'Поддерживаются фотографии JPG и PNG.');
  }
  if (row.status !== 'pending') {
    if (row.status===input.decision && row.note===note && (photo ? row.photo_name===photo.name && row.photo_mime===photo.mime && row.photo_bytes?.equals(photo.bytes) : !row.photo_bytes)) return {id:row.id,equipment_id:row.equipment_id,status:row.status};
    fail(409,'По передаче уже принято решение.');
  }
  if (cancelling && !warehouseCancellation && unit.employee_id !== actor.employee_id) fail(409,'Держатель оборудования изменился.');
  if (input.decision==='accepted') {
    if (row.shipment_line_id) {
      await supply.acceptShipmentEquipment(tx,actor,row.shipment_line_id,row.delivered_at);
    } else {
      if (unit.employee_id !== row.from_employee_id) fail(409,'Держатель оборудования изменился.');
      const place=await employeePlace(tx,actor.employee_id);
      await setLocation(tx,unit,place.id,actor.id,{objectId:row.destination_object_id});
    }
  }
  return tx.prepare(`UPDATE equipment_handoffs SET status=?,resolved_by=?,resolved_at=now(),note=?,photo_name=?,photo_mime=?,photo_bytes=?
    WHERE id=? RETURNING id,equipment_id,status`).get(input.decision,actor.id,note,photo?.name,photo?.mime,photo?.bytes,key);
}

export async function personalKit(db, employeeId) {
  const [items,equipment,transfers,recipients] = await Promise.all([
    listWarehouseItemsForEmployee(db,employeeId),
    db.prepare(`SELECT `+equipmentFields+`,
      concat(COALESCE((SELECT max(m.id) FROM warehouse_equipment_movements m WHERE m.equipment_id=e.id),0),
        ':',COALESCE(settled.last_id,0)) AS custody_revision`+equipmentJoins+`
      LEFT JOIN (SELECT equipment_id,max(id) AS last_id FROM equipment_handoffs
        WHERE status<>'pending' GROUP BY equipment_id) settled ON settled.equipment_id=e.id
      WHERE person.id=? OR courier.id=? ORDER BY e.name,e.id`).all(employeeId,employeeId),
    db.prepare(`SELECT h.id,h.equipment_id,h.status,h.opened_at,h.resolved_at,h.shipment_line_id,h.note,h.photo_bytes IS NOT NULL AS has_photo,h.from_employee_id,h.to_employee_id,
      e.name,e.inventory_number,a.full_name AS from_name,b.full_name AS to_name
      FROM equipment_handoffs h JOIN work_equipment e ON e.id=h.equipment_id JOIN work_employees a ON a.id=h.from_employee_id
      JOIN work_employees b ON b.id=h.to_employee_id WHERE (h.status='pending' AND (h.to_employee_id=? OR h.from_employee_id=?))
      OR h.id IN (SELECT id FROM equipment_handoffs WHERE status<>'pending' AND (to_employee_id=? OR from_employee_id=?) ORDER BY resolved_at DESC,id DESC LIMIT 30)
      ORDER BY COALESCE(h.resolved_at,h.opened_at) DESC,h.id DESC`).all(employeeId,employeeId,employeeId,employeeId),
    db.prepare(`SELECT e.id,e.full_name AS name FROM work_employees e JOIN users u ON u.employee_id=e.id AND u.status='active'
      JOIN work_employee_access a ON a.user_id=u.id AND a.employee_id=e.id AND a.state='active'
      JOIN user_permissions p ON p.user_id=u.id AND p.permission='employee_cabinet' WHERE e.id<>? ORDER BY e.full_name,e.id`).all(employeeId),
  ]);
  return {employee_id:employeeId,items,equipment,incoming:transfers.filter(r=>r.to_employee_id===employeeId && r.status==='pending'),
    history:transfers.filter(r=>r.status!=='pending'),recipients:equipment.length ? recipients : []};
}

export async function handoffPhoto(db,actor,key) {
  const row=await db.prepare(`SELECT photo_name AS name,photo_mime AS mime,photo_bytes FROM equipment_handoffs WHERE id=?
    AND photo_bytes IS NOT NULL AND (from_employee_id=? OR to_employee_id=?)`)
    .get(id(key,'Передача'),actor.employee_id,actor.employee_id);
  if (!row) fail(404,'Фото не найдено.');
  return {name:row.name,mime:row.mime,data_base64:row.photo_bytes.toString('base64')};
}
