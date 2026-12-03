export const reportDetailsMigration = {
  version: 30,
  sql: `
    ALTER TABLE work_catalog_items DROP CONSTRAINT work_catalog_items_shape_check,
      ADD CHECK(shape IN ('round','rectangular','linear'));
    INSERT INTO work_catalog_items(code,name,shape,created_at,updated_at) VALUES
      ('slab_cut','Резка / подрезка плиты','linear',now()::text,now()::text),
      ('opening_enlargement','Расширение проёма','rectangular',now()::text,now()::text),
      ('nonstandard_opening','Нестандартный проём','rectangular',now()::text,now()::text);
    ALTER TABLE work_report_items DROP CONSTRAINT work_report_items_shape_check,
      DROP CONSTRAINT work_report_items_check,
      ALTER COLUMN purpose_id DROP NOT NULL,
      ADD COLUMN work_details jsonb NOT NULL DEFAULT '{}',
      ADD CHECK(shape IN ('round','rectangular','linear')),
      ADD CHECK(
        (shape='round' AND diameter_mm IS NOT NULL AND width_mm IS NULL AND height_mm IS NULL AND execution_method IS NULL)
        OR (shape='rectangular' AND diameter_mm IS NULL AND width_mm IS NOT NULL AND height_mm IS NOT NULL AND execution_method IS NOT NULL)
        OR (shape='linear' AND diameter_mm IS NULL AND width_mm IS NULL AND height_mm IS NULL AND execution_method='cutting'));
    CREATE TABLE work_report_files (
      id UUID PRIMARY KEY, employee_id BIGINT NOT NULL REFERENCES work_employees(id),
      object_id BIGINT NOT NULL REFERENCES work_objects(id), practice BOOLEAN NOT NULL,
      name TEXT NOT NULL, mime TEXT NOT NULL, bytes BYTEA NOT NULL, digest TEXT NOT NULL,
      submitted BOOLEAN NOT NULL DEFAULT FALSE, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(employee_id,object_id,practice,name,digest)
    );
  `,
};
