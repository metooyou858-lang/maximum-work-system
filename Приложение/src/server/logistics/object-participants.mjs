import { hasPermission } from '../access/request-access.mjs';
import { httpError } from '../http/messages.mjs';
import { todaySql } from '../work/work-reports.mjs';
import { equipmentJoins } from './equipment-custody.mjs';
import { id } from './warehouse.mjs';

export function objectParticipants(db, objectId, actor) {
  if (!hasPermission(actor, 'manage_assignments')) throw httpError(403, 'role');
  const key = id(objectId, 'Объект');
  const canViewItems = hasPermission(actor, 'view_warehouse');
  const canViewEquipment = canViewItems || hasPermission(actor, 'manage_equipment');
  return db.transaction(async tx => {
    await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const site = await tx.prepare(`SELECT ${todaySql}::text AS date FROM work_objects WHERE id=?`).get(key);
    if (!site) throw httpError(404, 'Объект не найден.');
    const employees = await tx.prepare(`WITH visits AS (
        SELECT v.id,v.employee_id,v.object_id,v.work_date,v.departed_at,
          CASE WHEN arrival_local_date(v.arrived_at) IS NOT NULL THEN v.arrived_at::timestamptz END AS started_at
        FROM work_day_arrivals v WHERE v.work_date<=? AND v.employee_id IN (
          SELECT employee_id FROM work_day_arrivals WHERE object_id=?
        )
      ), timeline AS (
        SELECT visits.*,lead(work_date) OVER (
          PARTITION BY employee_id ORDER BY work_date,started_at NULLS FIRST,id
        ) AS next_visit_date FROM visits
      ), last_site_visit AS (
        SELECT DISTINCT ON (employee_id) employee_id,work_date,
          LEAST((departed_at AT TIME ZONE 'Asia/Vladivostok')::date,next_visit_date) AS left_on
        FROM timeline WHERE object_id=? ORDER BY employee_id,work_date DESC,started_at DESC NULLS LAST,id DESC
      ), roster AS (
        SELECT employee_id,CASE WHEN left_on IS NULL THEN 'arrived' ELSE 'departed' END AS status
        FROM last_site_visit WHERE left_on IS NULL OR left_on>=? OR work_date=?
      ), planned AS (
        SELECT employee_id FROM work_day_assignments WHERE object_id=? AND work_date=? AND cancelled_at IS NULL
      )
      SELECT employee_id,e.full_name AS name,COALESCE(roster.status,'assigned') AS status
      FROM roster FULL JOIN planned USING(employee_id) JOIN work_employees e ON e.id=employee_id
      ORDER BY e.full_name,e.id`).all(site.date,key,key,site.date,site.date,key,site.date);
    const byId = new Map(employees.map(employee => [employee.employee_id, employee]));
    const ids = [...byId.keys()];
    if (canViewItems && ids.length) {
      for (const employee of employees) employee.items = [];
      const items = await tx.prepare(`SELECT p.employee_id,i.id,i.name,i.unit,b.quantity FROM warehouse_places p
        JOIN warehouse_balances b ON b.place_id=p.id JOIN warehouse_items i ON i.id=b.item_id
        WHERE p.employee_id=ANY(?::bigint[]) AND b.quantity>0 ORDER BY i.name,i.id`).all(ids);
      for (const {employee_id,...item} of items) byId.get(employee_id).items.push(item);
    }
    if (canViewEquipment && ids.length) {
      for (const employee of employees) employee.equipment = [];
      const equipment = await tx.prepare(`SELECT COALESCE(person.id,courier.id) AS employee_id,
        e.id,e.name,e.inventory_number,e.serial_number,
        (e.supply_shipment_line_id IS NOT NULL OR e.transport_to_place_id IS NOT NULL) AS in_transit
        ${equipmentJoins} WHERE COALESCE(person.id,courier.id)=ANY(?::bigint[]) ORDER BY e.name,e.id`).all(ids);
      for (const {employee_id,...unit} of equipment) byId.get(employee_id).equipment.push(unit);
    }
    return {date:site.date, employees};
  });
}
