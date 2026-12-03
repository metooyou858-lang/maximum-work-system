export const warehouseCustodyMigration = {
  version: 34,
  sql: `
    ALTER TABLE warehouse_places DROP CONSTRAINT warehouse_places_kind_check,
      ADD COLUMN employee_id BIGINT UNIQUE REFERENCES work_employees(id) ON DELETE CASCADE,
      ADD CHECK (kind IN ('base','object','employee','service')),
      ADD CHECK ((kind='employee') = (employee_id IS NOT NULL));
    CREATE UNIQUE INDEX warehouse_single_service ON warehouse_places(kind) WHERE kind='service';
    INSERT INTO warehouse_places(kind) VALUES('service');

    CREATE FUNCTION register_warehouse_employee_place() RETURNS trigger
      LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
    BEGIN
      INSERT INTO warehouse_places(kind,employee_id) VALUES('employee',NEW.id);
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER warehouse_employee_place AFTER INSERT ON work_employees
      FOR EACH ROW EXECUTE FUNCTION register_warehouse_employee_place();
    INSERT INTO warehouse_places(kind,employee_id) SELECT 'employee',id FROM work_employees ORDER BY id;

    CREATE TABLE warehouse_movement_balances (
      movement_id BIGINT NOT NULL REFERENCES warehouse_movements(id),
      place_id BIGINT NOT NULL REFERENCES warehouse_places(id),
      place_name TEXT NOT NULL,
      quantity NUMERIC(14,3) NOT NULL,
      PRIMARY KEY(movement_id,place_id)
    );
    -- Recover old balances from current stock and all subsequent movements at that place.
    WITH deltas AS (
      SELECT id,type,item_id,from_place_id AS place_id,-quantity AS delta FROM warehouse_movements WHERE from_place_id IS NOT NULL
      UNION ALL
      SELECT id,type,item_id,to_place_id,quantity FROM warehouse_movements WHERE to_place_id IS NOT NULL
    ), later AS (
      SELECT *,SUM(delta) OVER (PARTITION BY item_id,place_id ORDER BY id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS subsequent
      FROM deltas
    )
    INSERT INTO warehouse_movement_balances(movement_id,place_id,place_name,quantity)
      SELECT m.id,m.place_id,COALESCE(o.name,'База'),COALESCE(b.quantity,0.000)-COALESCE(m.subsequent,0.000)
      FROM later m JOIN warehouse_places p ON p.id=m.place_id LEFT JOIN work_objects o ON o.id=p.object_id
      LEFT JOIN warehouse_balances b ON b.item_id=m.item_id AND b.place_id=m.place_id
      WHERE m.type IN ('receipt','issue','return','adjustment');

    ALTER TABLE warehouse_movements ADD COLUMN object_id BIGINT REFERENCES work_objects(id);
    ALTER TABLE warehouse_movements DROP CONSTRAINT warehouse_movement_endpoints;
    ALTER TABLE warehouse_movements ADD CONSTRAINT warehouse_movement_endpoints CHECK (
      (supply_shipment_line_id IS NULL AND (
        (type='receipt' AND quantity>0 AND from_place_id IS NULL AND to_place_id IS NOT NULL AND report_id IS NULL)
        OR (type IN ('issue','return','reconcile_holder') AND quantity>0 AND from_place_id IS NOT NULL
          AND to_place_id IS NOT NULL AND from_place_id<>to_place_id AND report_id IS NULL
          AND (type<>'reconcile_holder' OR trim(comment)<>''))
        OR (type='adjustment' AND from_place_id IS NULL AND to_place_id IS NOT NULL AND trim(comment)<>'' AND report_id IS NULL)
        OR (type='report_consumption' AND quantity>0 AND from_place_id IS NOT NULL AND to_place_id IS NULL AND report_id IS NOT NULL)))
      OR (supply_shipment_line_id IS NOT NULL AND quantity>0 AND report_id IS NULL AND (
        (type='supply_dispatch' AND from_place_id IS NOT NULL AND to_place_id IS NULL)
        OR (type IN ('supply_delivery','supply_return') AND from_place_id IS NULL AND to_place_id IS NOT NULL)))
    );
  `,
};
