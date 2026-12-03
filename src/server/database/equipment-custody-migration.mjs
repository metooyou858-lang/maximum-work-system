export const equipmentCustodyMigration = {
  version: 36,
  sql: `
    ALTER TABLE work_equipment ADD COLUMN transport_to_place_id bigint REFERENCES warehouse_places(id);
    ALTER TABLE warehouse_equipment_movements ADD COLUMN destination_object_id bigint REFERENCES work_objects(id);
    ALTER TABLE warehouse_equipment_movements ADD COLUMN transport_to_place_id bigint REFERENCES warehouse_places(id);
    ALTER TABLE warehouse_equipment_movements DROP CONSTRAINT warehouse_equipment_movements_check;
    ALTER TABLE warehouse_equipment_movements ADD CHECK (from_place_id IS NULL OR from_place_id<>to_place_id OR transport_to_place_id IS NOT NULL);
    CREATE TABLE equipment_handoffs (
      id bigserial PRIMARY KEY,
      equipment_id bigint NOT NULL REFERENCES work_equipment(id),
      shipment_line_id bigint REFERENCES supply_shipment_lines(id),
      from_employee_id bigint NOT NULL REFERENCES work_employees(id),
      to_employee_id bigint NOT NULL REFERENCES work_employees(id),
      destination_object_id bigint REFERENCES work_objects(id),
      opened_by bigint NOT NULL REFERENCES users(id),
      opened_at timestamptz NOT NULL DEFAULT now(),
      delivered_at text,
      status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','refused','cancelled')),
      resolved_by bigint REFERENCES users(id),
      resolved_at timestamptz,
      note text NOT NULL DEFAULT '',
      photo_name text,
      photo_mime text,
      photo_bytes bytea,
      CHECK ((photo_bytes IS NULL) = (photo_mime IS NULL)),
      CHECK ((status='pending') = (resolved_at IS NULL))
    );
    CREATE UNIQUE INDEX equipment_handoffs_pending ON equipment_handoffs(equipment_id) WHERE status='pending';
    CREATE INDEX equipment_handoffs_employee ON equipment_handoffs(to_employee_id,id DESC);
    CREATE INDEX equipment_handoffs_shipment ON equipment_handoffs(shipment_line_id,id DESC);
  `,
};
