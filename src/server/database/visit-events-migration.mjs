const columns = ['finished_at TIMESTAMPTZ','departed_at TIMESTAMPTZ','departure_position JSONB',"problems JSONB NOT NULL DEFAULT '[]'::jsonb"];
export const visitStateColumns = columns.join(', ');

export function createVisitCommands(table, visits) {
  return `CREATE TABLE IF NOT EXISTS ${table} (
    command_id UUID PRIMARY KEY, visit_id BIGINT NOT NULL REFERENCES ${visits}(id) ON DELETE CASCADE,
    action TEXT NOT NULL, payload JSONB NOT NULL)`;
}

export const visitEventsMigration = {
  version:29,
  sql:`ALTER TABLE work_day_arrivals ${columns.map(column => 'ADD COLUMN '+column).join(', ')};
    ${createVisitCommands('work_visit_commands','work_day_arrivals')};`,
};
