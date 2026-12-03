export const reportAdditionsMigration = {
  version: 23,
  sql: `
    CREATE TABLE work_report_additions (
      id BIGSERIAL PRIMARY KEY,
      report_id BIGINT NOT NULL REFERENCES work_day_reports(id) ON DELETE CASCADE,
      command_id UUID NOT NULL UNIQUE,
      payload JSONB NOT NULL,
      author_id BIGINT NOT NULL REFERENCES users(id),
      author_name TEXT NOT NULL,
      report_text TEXT NOT NULL CHECK(char_length(report_text)<=2000),
      submitted_at TEXT NOT NULL,
      UNIQUE(report_id,id)
    );
    ALTER TABLE work_report_items
      ADD COLUMN addition_id BIGINT,
      ADD FOREIGN KEY(report_id,addition_id) REFERENCES work_report_additions(report_id,id) ON DELETE CASCADE;
    ALTER TABLE warehouse_movements
      ADD COLUMN addition_id BIGINT,
      ADD CHECK(addition_id IS NULL OR report_id IS NOT NULL),
      ADD FOREIGN KEY(report_id,addition_id) REFERENCES work_report_additions(report_id,id);
    ALTER TABLE warehouse_report_consumptions
      ADD COLUMN addition_id BIGINT,
      ADD FOREIGN KEY(report_id,addition_id) REFERENCES work_report_additions(report_id,id);
    DROP INDEX warehouse_movement_report_item;
    CREATE UNIQUE INDEX warehouse_movement_report_item ON warehouse_movements(report_id,addition_id,item_id)
      NULLS NOT DISTINCT WHERE report_id IS NOT NULL;
    ALTER TABLE warehouse_report_consumptions DROP CONSTRAINT warehouse_report_consumptions_report_id_item_id_key;
    ALTER TABLE warehouse_report_consumptions ADD UNIQUE NULLS NOT DISTINCT(report_id,addition_id,item_id);
  `,
};
