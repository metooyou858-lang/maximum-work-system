import { manager } from '../management/manager-state.js';
import { warehouseState } from './warehouse-state.js';
import { can, api, auth, canViewMaterials } from '../shared/session.js';
import { root } from '../shared/cabinet-dom.js';
import { mountWarehouse } from './warehouse-view.js';
import { loadSupplyView } from './supply-loader.js';
import { openWarehouseEquipment, equipmentMovements, warehouseEquipmentRequests } from './equipment-dialog.js';
import { storeRoute } from '../management/route.js';

export function linkedEquipmentRoute(legacyEquipmentRoute) {
  return (
    legacyEquipmentRoute &&
    manager.current === 'warehouse' &&
    warehouseState.view === 'equipment' &&
    can('manage_equipment') &&
    (legacyEquipmentRoute.mode === 'create' ||
      (legacyEquipmentRoute.id && ['view', 'edit'].includes(legacyEquipmentRoute.mode)))
  );
}

export function mountWarehouseScreen(legacyEquipmentRoute, linkedEquipment) {
  const warehouse = root.querySelector('[data-warehouse]');
  if (warehouse)
    mountWarehouse(warehouse, api, can('manage_warehouse'), {
      initialView: warehouseState.view,
      stockFilterOwner: auth.user.id,
      canViewMaterials: canViewMaterials(),
      canManageEquipment: can('manage_equipment'),
      onSupply: (target, onReviewCount) => loadSupplyView(target, 'mountSupplyQueue', { onReviewCount }),
      onCreateEquipment: (trigger, refresh) => openWarehouseEquipment(warehouse, { trigger, refresh }),
      onOpenEquipment: (id, trigger, refresh, history) =>
        openWarehouseEquipment(warehouse, { id, trigger, refresh, history }),
      onReady: (refresh, data) => {
        if (!linkedEquipment || warehouseState.view !== 'equipment') return;
        const { mode, id } = legacyEquipmentRoute;
        if (mode === 'create') openWarehouseEquipment(warehouse, { refresh, fromLink: true });
        else if (id && (mode === 'view' || mode === 'edit'))
          openWarehouseEquipment(warehouse, {
            id,
            mode,
            refresh,
            history: equipmentMovements(data.equipment_movements, id),
            fromLink: true,
          });
      },
      onViewChange: (view) => {
        if (!warehouse.isConnected) return;
        if (view !== 'equipment') warehouseEquipmentRequests.get(warehouse)?.();
        warehouseState.view = view;
        storeRoute();
        window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
      },
    });
}
