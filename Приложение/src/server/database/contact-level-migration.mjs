export const contactLevelMigration = {
  version: 33,
  sql: `
    CREATE TABLE contact_level_settings (
      singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton),
      version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
      levels JSONB NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(levels) = 'array')
    );
    LOCK TABLE work_objects IN SHARE ROW EXCLUSIVE MODE;
    WITH entries AS (
      SELECT o.id AS object_id, c.contact, c.ordinality,
        CASE WHEN jsonb_typeof(c.contact->'level') = 'number' AND c.contact->>'level' ~ '^[1-9][0-9]?$'
          AND NOT (c.contact ? 'level_id')
          AND COALESCE(jsonb_typeof(c.contact->'level_name'), 'null') IN ('string', 'null')
          THEN (c.contact->>'level')::integer END AS rank,
        NULLIF(btrim(c.contact->>'level_name'), '') AS name
      FROM work_objects o CROSS JOIN LATERAL jsonb_array_elements(o.customer_contacts) WITH ORDINALITY AS c(contact, ordinality)
    ), spellings AS (
      -- The first saved spelling supplies the display name independently of the database locale.
      SELECT DISTINCT ON (rank, lower(name COLLATE "und-x-icu"))
        rank, lower(name COLLATE "und-x-icu") AS folded_name, name
      FROM entries WHERE rank IS NOT NULL AND name IS NOT NULL
      ORDER BY rank, lower(name COLLATE "und-x-icu"), object_id, ordinality
    ), occurrences AS (
      SELECT rank, name, count(*) OVER (PARTITION BY rank) AS names_at_rank,
        count(*) OVER (PARTITION BY folded_name) AS ranks_for_name FROM spellings
    ), imported AS MATERIALIZED (
      SELECT rank, name, gen_random_uuid() AS id FROM occurrences
      WHERE names_at_rank = 1 AND ranks_for_name = 1 AND char_length(name) <= 80
    ), initialize_settings AS (
      INSERT INTO contact_level_settings (levels)
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', id, 'name', name) ORDER BY rank), '[]'::jsonb)
      FROM imported
    ), linked AS (
      SELECT object_id, jsonb_agg(
        CASE WHEN imported.id IS NULL THEN contact
          ELSE (contact - 'level' - 'level_name') || jsonb_build_object('level_id', imported.id) END
        ORDER BY ordinality) AS contacts
      FROM entries LEFT JOIN imported USING (rank)
      GROUP BY object_id HAVING count(imported.id) > 0
    )
    UPDATE work_objects o SET customer_contacts = linked.contacts FROM linked WHERE o.id = linked.object_id;
  `,
};
