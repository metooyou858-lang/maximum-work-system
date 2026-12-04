import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson } from '../http/messages.mjs';
import { canWorkAsEmployee, hasPermission } from '../access/request-access.mjs';
import * as warehouse from './warehouse.mjs';
import * as custody from './equipment-custody.mjs';
import { objectParticipants } from './object-participants.mjs';

export function createWarehouseRoutes(db, { requireEmployee, requirePermission, withCurrentAccess }) {
  const withWarehouseWrite = async (req, run) => {
    const actor = await requirePermission('manage_warehouse')(req);
    const input = await readJson(req);
    return withCurrentAccess(
      req,
      actor,
      (user) => hasPermission(user, 'manage_warehouse'),
      (tx, active) => run(tx, active, input)
    );
  };

  return async function (req, res, url) {
    const handoffPhoto = /^\/api\/warehouse\/equipment-handoffs\/(\d+)\/photo$/.exec(url.pathname);
    if (req.method === 'GET' && handoffPhoto) {
      const actor = await requireEmployee(req);
      return json(res, 200, await custody.handoffPhoto(db, actor, handoffPhoto[1]));
    }

    if (req.method === 'GET' && url.pathname === '/api/employee/stock') {
      const actor = await requireEmployee(req);
      const kit = await db.transaction(async (tx) => {
        await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
        return custody.personalKit(tx, actor.employee_id);
      });
      return json(res, 200, kit);
    }

    const transfer = /^\/api\/employee\/equipment\/(\d+)\/transfer$/.exec(url.pathname);
    const decision = /^\/api\/employee\/equipment-transfers\/(\d+)$/.exec(url.pathname);
    if (req.method === 'POST' && (transfer || decision)) {
      const actor = await requireEmployee(req);
      const input = await readJson(req);
      const result = await withCurrentAccess(req, actor, canWorkAsEmployee, (tx, user) =>
        transfer
          ? custody.requestEmployeeTransfer(tx, user, transfer[1], input)
          : custody.resolveHandoff(tx, user, decision[1], input)
      );
      return json(res, 200, result);
    }

    const participants = /^\/api\/manager\/objects\/(\d+)\/participants$/.exec(url.pathname);
    if (req.method === 'GET' && participants) {
      const actor = await requirePermission('view_objects')(req);
      return json(res, 200, await objectParticipants(db, participants[1], actor));
    }

    const objectWarehouseMatch = /^\/api\/manager\/objects\/(\d+)\/warehouse$/.exec(url.pathname);
    if (req.method === 'GET' && objectWarehouseMatch) {
      const actor = await requirePermission('view_objects')(req);
      const canViewStock = actor.permissions.includes('view_warehouse') || actor.permissions.includes('manage_warehouse');
      const includeLegacyEquipment = canViewStock || actor.permissions.includes('manage_equipment');
      const includeWorkEquipment = actor.permissions.includes('view_work_reports');
      if (!includeLegacyEquipment && !includeWorkEquipment)
        return json(res, 403, { error: 'Нет доступа к складским данным объекта.' });
      return json(res, 200, await warehouse.objectWarehouseSummary(db, objectWarehouseMatch[1], canViewStock, {
        includeWorkEquipment, includeLegacyEquipment,
      }));
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/equipment/places') {
      await requirePermission('manage_equipment')(req);
      return json(res, 200, { places: await warehouse.listWarehousePlaces(db) });
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/warehouse') {
      await requirePermission('view_warehouse')(req);
      const [places, items, balances, movements, reviews, equipment, equipment_movements, pending_review_count] =
        await Promise.all([
          warehouse.listWarehousePlaces(db),
          warehouse.listWarehouseItems(db),
          warehouse.listWarehouseBalances(db),
          warehouse.listWarehouseMovements(db),
          warehouse.listWarehouseReviews(db, { status: url.searchParams.get('review_status') ?? 'pending' }),
          warehouse.listWarehouseEquipment(db),
          warehouse.listWarehouseEquipmentMovements(db),
          warehouse.countPendingWarehouseReviews(db),
        ]);
      return json(res, 200, {
        places,
        items,
        balances,
        movements,
        reviews,
        equipment,
        equipment_movements,
        pending_review_count,
      });
    }

    const itemHistory = /^\/api\/manager\/warehouse\/items\/(\d+)\/movements$/.exec(url.pathname);
    if (req.method === 'GET' && itemHistory) {
      await requirePermission('view_warehouse')(req);
      return json(res, 200, { movements: await warehouse.listWarehouseMovements(db, { item_id: itemHistory[1], limit: 100 }) });
    }

    if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/items') {
      const item = await withWarehouseWrite(req, (tx, _actor, input) => warehouse.createWarehouseItem(tx, input));
      return json(res, 201, item);
    }
    if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/receipts') {
      return json(res, 201, await withWarehouseWrite(req, warehouse.receiveWarehouseItem));
    }

    const thresholdMatch = /^\/api\/manager\/warehouse\/items\/(\d+)\/thresholds$/.exec(url.pathname);
    if (req.method === 'PUT' && thresholdMatch) {
      const balance = await withWarehouseWrite(req, (tx, _actor, input) =>
        warehouse.setWarehouseThresholdInTransaction(tx, thresholdMatch[1], input)
      );
      return json(res, 200, balance);
    }

    if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/movements') {
      const result = await withWarehouseWrite(req, async (tx, actor, input) => {
        const movement = await warehouse.recordWarehouseMovement(tx, actor, input);
        return { ...movement, balances: await warehouse.listMovementBalances(tx, movement) };
      });
      return json(res, 201, result);
    }

    const cancelHandoff = /^\/api\/manager\/warehouse\/equipment-handoffs\/(\d+)\/cancel$/.exec(url.pathname);
    if (req.method === 'POST' && cancelHandoff) {
      const result = await withWarehouseWrite(req, (tx, actor) => custody.cancelWarehouseHandoff(tx, actor, cancelHandoff[1]));
      return json(res, 200, result);
    }

    if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/equipment/movements') {
      const equipment = await withWarehouseWrite(req, (tx, actor, input) =>
        warehouse.assignWarehouseEquipmentPlace(tx, actor, input?.equipment_id, input?.place_id, input)
      );
      return json(res, 200, equipment);
    }

    const reviewMatch = /^\/api\/manager\/warehouse\/reviews\/(\d+)$/.exec(url.pathname);
    if (req.method === 'POST' && reviewMatch) {
      const review = await withWarehouseWrite(req, (tx, actor, input) =>
        warehouse.resolveWarehouseReview(tx, actor, reviewMatch[1], input)
      );
      return json(res, 200, review);
    }
    return NOT_HANDLED;
  };
}
