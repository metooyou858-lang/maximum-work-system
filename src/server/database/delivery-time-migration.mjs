export const deliveryTimeMigration = {
  version: 24,
  sql: `
    ALTER TABLE warehouse_movements ADD COLUMN delivered_at TEXT
      CHECK (delivered_at IS NULL OR type='supply_delivery');
    ALTER TABLE warehouse_equipment_movements ADD COLUMN delivered_at TEXT
      CHECK (delivered_at IS NULL OR supply_type IS NOT DISTINCT FROM 'supply_delivery');
  `,
};
