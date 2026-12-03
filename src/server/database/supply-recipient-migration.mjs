export const supplyRecipientMigration = {
  version: 35,
  sql: `
    ALTER TABLE supply_requests ADD COLUMN recipient_employee_id BIGINT REFERENCES work_employees(id);
    ALTER TABLE supply_shipments ADD COLUMN courier_employee_id BIGINT REFERENCES work_employees(id);
  `,
};
