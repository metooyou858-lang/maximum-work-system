import { NOT_HANDLED } from '../http/handler.mjs';
import { httpError, json, readJson } from '../http/messages.mjs';
import { canUseEmployeeCabinet, hasPermission } from '../access/request-access.mjs';
import * as supply from './supply.mjs';
import { countPendingWarehouseReviews } from './warehouse.mjs';

const canOrganizeSupply = (user) => hasPermission(user, 'view_objects') && hasPermission(user, 'manage_supply_requests');
const canReadSupplyWarehouse = (user) => hasPermission(user, 'view_warehouse');
const canManageWarehouse = (user) => hasPermission(user, 'manage_warehouse');
const canReadSupplyCatalog = (user) => canReadSupplyWarehouse(user) || canOrganizeSupply(user);

export function createSupplyRoutes({ requireEmployee, requirePermission, withCurrentAccess }) {
  const requireSupplyOrganizer = async (req) => {
    const user = await requirePermission('manage_supply_requests')(req);
    if (!canOrganizeSupply(user)) throw httpError(403, 'role');
    return user;
  };

  return async function (req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/employee/supply-shipments') {
      const actor = await requireEmployee(req);
      const shipments = await withCurrentAccess(req, actor, canUseEmployeeCabinet, async (tx, active) => {
        await supply.requireSupplyCabinet(tx, active.id, { lock: true });
        return supply.listEmployeeSupplyShipments(tx, active.id);
      });
      return json(res, 200, { shipments });
    }

    const supplyDelivery = /^\/api\/employee\/supply-shipments\/(\d+)\/deliver$/.exec(url.pathname);
    if (req.method === 'POST' && supplyDelivery) {
      const actor = await requireEmployee(req);
      const input = await readJson(req);
      const shipment = await withCurrentAccess(req, actor, canUseEmployeeCabinet, async (tx, active) => {
        await supply.requireSupplyCabinet(tx, active.id, { lock: true });
        await supply.requireSupplyShipmentOwner(tx, supplyDelivery[1], active.id);
        return supply.deliverSupply(tx, active, supplyDelivery[1], input);
      });
      return json(res, 200, { ok: true, shipment });
    }

    const objectSupply = /^\/api\/manager\/objects\/(\d+)\/supply-requests(?:\/(\d+)\/close)?$/.exec(url.pathname);
    if (req.method === 'GET' && objectSupply && !objectSupply[2]) {
      const actor = await requireSupplyOrganizer(req);
      const requests = await withCurrentAccess(req, actor, canOrganizeSupply, (tx) =>
        supply.listSupplyRequests(tx, { objectId: objectSupply[1] })
      );
      return json(res, 200, { requests });
    }
    if (req.method === 'POST' && objectSupply) {
      const actor = await requireSupplyOrganizer(req);
      const input = await readJson(req);
      const [, objectId, requestId] = objectSupply;
      const request = await withCurrentAccess(req, actor, canOrganizeSupply, (tx, active) =>
        requestId
          ? supply.closeSupplyRequest(tx, active, objectId, requestId, input)
          : supply.createSupplyRequest(tx, active, objectId, input)
      );
      return json(res, requestId ? 200 : 201, { ok: true, request });
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/warehouse/supply-catalog') {
      const actor = await requirePermission('view_warehouse', canOrganizeSupply)(req);
      const catalog = await withCurrentAccess(req, actor, canReadSupplyCatalog, (tx, active) =>
        supply.listSupplyCatalog(tx, {
          warehouse: canReadSupplyWarehouse(active),
          dispatch: canManageWarehouse(active),
          organize: canOrganizeSupply(active),
        })
      );
      return json(res, 200, catalog);
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/warehouse/supply-requests') {
      const actor = await requirePermission('view_warehouse')(req);
      const result = await withCurrentAccess(req, actor, canReadSupplyWarehouse, async (tx) => ({
        requests: await supply.listSupplyRequests(tx, { warehouse: true }),
        pending_review_count: await countPendingWarehouseReviews(tx),
      }));
      return json(res, 200, result);
    }

    const warehouseSupply = /^\/api\/manager\/warehouse\/supply-requests\/(\d+)\/(open|take|dispatch)$/.exec(url.pathname);
    if (req.method === 'POST' && warehouseSupply) {
      const actor = await requirePermission('manage_warehouse')(req);
      const input = await readJson(req);
      const [, requestId, action] = warehouseSupply;
      if (action === 'dispatch') {
        const shipment = await withCurrentAccess(req, actor, canManageWarehouse, (tx, active) =>
          supply.dispatchSupply(tx, active, requestId, input)
        );
        return json(res, 201, { ok: true, shipment });
      }
      const recordAction = action === 'open' ? supply.markSupplyOpened : supply.takeSupplyRequest;
      const request = await withCurrentAccess(req, actor, canManageWarehouse, (tx, active) =>
        recordAction(tx, active, requestId)
      );
      return json(res, 200, { ok: true, request });
    }

    const supplyReturn = /^\/api\/manager\/warehouse\/supply-shipments\/(\d+)\/return$/.exec(url.pathname);
    if (req.method === 'POST' && supplyReturn) {
      const actor = await requirePermission('manage_warehouse')(req);
      const input = await readJson(req);
      const shipment = await withCurrentAccess(req, actor, canManageWarehouse, (tx, active) =>
        supply.returnSupply(tx, active, supplyReturn[1], input)
      );
      return json(res, 200, { ok: true, shipment });
    }
    return NOT_HANDLED;
  };
}
