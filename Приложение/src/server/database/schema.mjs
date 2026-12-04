import { permissionKeys, objectFieldGroups } from '../../../public/manager/shared/access-policy.js';
import { employeePlanGroupsMigration, employeeWorkPlansMigration } from './employee-work-plans-migration.mjs';
import { revisionsMigration } from '../work/report-revisions.mjs';
import { visitEventsMigration } from './visit-events-migration.mjs';
import { reportDetailsMigration } from './report-details-migration.mjs';
import { reportAdditionsMigration } from './report-additions-migration.mjs';
import { deliveryTimeMigration } from './delivery-time-migration.mjs';
import { warehouseCustodyMigration } from './warehouse-custody-migration.mjs';
import { supplyRecipientMigration } from './supply-recipient-migration.mjs';
import { equipmentCustodyMigration } from './equipment-custody-migration.mjs';
import { contactLevelMigration } from './contact-level-migration.mjs';

const permissionListSql = permissionKeys.filter(key => !['manage_supply_requests', 'submit_object_documents', 'download_object_documents', 'view_object_contact_notes', 'edit_object_contact_notes'].includes(key)).map(key => `'${key}'`).join(',');
const objectPermissionListSql = [...new Set([
  ...objectFieldGroups.filter(group => group.key !== 'contact_notes').flatMap(group => [group.read, group.write]),
  'create_objects', 'release_objects', 'view_work_reports', 'view_object_history',
])].map(key => `'${key}'`).join(',');

export const migrations = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS users (id BIGSERIAL PRIMARY KEY, login TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('administrator','employee')), status TEXT NOT NULL CHECK(status IN ('active','suspended')), employee_id BIGINT UNIQUE, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_sessions (token_hash TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES users(id), expires_at BIGINT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit_log (id BIGSERIAL PRIMARY KEY, user_id BIGINT REFERENCES users(id), event TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_objects (id BIGSERIAL PRIMARY KEY, contractor_name TEXT NOT NULL DEFAULT '', address TEXT NOT NULL UNIQUE, latitude DOUBLE PRECISION, longitude DOUBLE PRECISION, radius INTEGER, address_verified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_employees (id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, position TEXT NOT NULL DEFAULT '', email TEXT NOT NULL UNIQUE, phone TEXT NOT NULL, birth_date TEXT NOT NULL, clothing_size TEXT NOT NULL, shoe_size TEXT NOT NULL, photo_file TEXT, photo_mime TEXT, privacy_policy_version TEXT NOT NULL, privacy_confirmed_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_equipment (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, inventory_number TEXT NOT NULL UNIQUE, equipment_type TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS work_employee_access (employee_id BIGINT PRIMARY KEY REFERENCES work_employees(id), user_id BIGINT UNIQUE REFERENCES users(id), state TEXT NOT NULL CHECK(state IN ('pending_activation','active','suspended')), created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS user_permissions (user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE, permission TEXT NOT NULL, PRIMARY KEY (user_id, permission));
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
      ALTER TABLE user_permissions DROP CONSTRAINT IF EXISTS user_permissions_permission_check;
      DELETE FROM user_permissions WHERE permission IN ('manage_registry', 'manage_access');
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check CHECK (permission IN ('manage_employees','manage_objects','manage_equipment','manage_settings','manage_assignments','employee_cabinet'));
      ALTER TABLE work_employee_access ADD COLUMN IF NOT EXISTS activation_token_hash TEXT;
      ALTER TABLE work_employee_access ADD COLUMN IF NOT EXISTS activation_expires_at BIGINT;
      ALTER TABLE work_employee_access ADD COLUMN IF NOT EXISTS permissions TEXT[] NOT NULL DEFAULT ARRAY['employee_cabinet']::TEXT[];
      ALTER TABLE work_employees ADD COLUMN IF NOT EXISTS position TEXT NOT NULL DEFAULT '';
      INSERT INTO user_permissions (user_id, permission)
        SELECT id, permission FROM users CROSS JOIN unnest(ARRAY['manage_employees','manage_objects','manage_equipment','manage_settings','manage_assignments','employee_cabinet']) AS permission
        WHERE role='administrator' ON CONFLICT DO NOTHING;
      INSERT INTO user_permissions (user_id, permission)
        SELECT id, permission FROM users CROSS JOIN unnest(ARRAY['manage_employees','manage_objects','manage_equipment','employee_cabinet']) AS permission
        WHERE role IN ('manager','foreman') ON CONFLICT DO NOTHING;
      UPDATE users SET role='employee' WHERE role IN ('administrator','manager','foreman');
      ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role='employee');
    `,
  },
  {
    version: 3,
    sql: `
      CREATE SEQUENCE IF NOT EXISTS users_id_seq OWNED BY users.id;
      ALTER TABLE users ALTER COLUMN id SET DEFAULT nextval('users_id_seq');
      SELECT setval('users_id_seq', COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM users;
      CREATE SEQUENCE IF NOT EXISTS audit_log_id_seq OWNED BY audit_log.id;
      ALTER TABLE audit_log ALTER COLUMN id SET DEFAULT nextval('audit_log_id_seq');
      SELECT setval('audit_log_id_seq', COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM audit_log;
      CREATE SEQUENCE IF NOT EXISTS work_objects_id_seq OWNED BY work_objects.id;
      ALTER TABLE work_objects ALTER COLUMN id SET DEFAULT nextval('work_objects_id_seq');
      SELECT setval('work_objects_id_seq', COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM work_objects;
      CREATE SEQUENCE IF NOT EXISTS work_employees_id_seq OWNED BY work_employees.id;
      ALTER TABLE work_employees ALTER COLUMN id SET DEFAULT nextval('work_employees_id_seq');
      SELECT setval('work_employees_id_seq', COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM work_employees;
      CREATE SEQUENCE IF NOT EXISTS work_equipment_id_seq OWNED BY work_equipment.id;
      ALTER TABLE work_equipment ALTER COLUMN id SET DEFAULT nextval('work_equipment_id_seq');
      SELECT setval('work_equipment_id_seq', COALESCE(MAX(id), 1), MAX(id) IS NOT NULL) FROM work_equipment;
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE work_day_assignments (
        id BIGSERIAL PRIMARY KEY,
        work_date DATE NOT NULL,
        employee_id BIGINT NOT NULL REFERENCES work_employees(id),
        object_id BIGINT NOT NULL REFERENCES work_objects(id),
        employee_name TEXT NOT NULL,
        object_name TEXT NOT NULL,
        contractor_name TEXT NOT NULL,
        object_latitude DOUBLE PRECISION NOT NULL,
        object_longitude DOUBLE PRECISION NOT NULL,
        object_radius INTEGER NOT NULL,
        created_by BIGINT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (work_date, employee_id)
      );
      CREATE TABLE work_day_arrivals (
        id BIGSERIAL PRIMARY KEY,
        assignment_id BIGINT NOT NULL UNIQUE REFERENCES work_day_assignments(id),
        latitude DOUBLE PRECISION NOT NULL,
        longitude DOUBLE PRECISION NOT NULL,
        accuracy DOUBLE PRECISION NOT NULL,
        distance_meters INTEGER NOT NULL,
        within_radius INTEGER NOT NULL CHECK(within_radius IN (0, 1)),
        arrived_at TEXT NOT NULL
      );
      CREATE TABLE work_day_reports (
        id BIGSERIAL PRIMARY KEY,
        assignment_id BIGINT NOT NULL UNIQUE REFERENCES work_day_assignments(id),
        report_text TEXT NOT NULL,
        submitted_at TEXT NOT NULL
      );
      CREATE INDEX work_day_assignments_date_idx ON work_day_assignments(work_date);
    `,
  },
  {
    version: 5,
    sql: `
      CREATE TABLE work_catalog_items (
        id BIGSERIAL PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        shape TEXT NOT NULL CHECK(shape IN ('round','rectangular')),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE work_purposes (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO work_catalog_items (code, name, shape, created_at, updated_at) VALUES
        ('technical_round', 'Круглое технологическое отверстие', 'round', NOW()::TEXT, NOW()::TEXT),
        ('technical_rectangular', 'Прямоугольное технологическое отверстие', 'rectangular', NOW()::TEXT, NOW()::TEXT);
      INSERT INTO work_purposes (name, created_at, updated_at) VALUES
        ('Для электриков', NOW()::TEXT, NOW()::TEXT),
        ('Для кондиционирования', NOW()::TEXT, NOW()::TEXT);
      ALTER TABLE work_day_reports ALTER COLUMN report_text SET DEFAULT '';
      CREATE TABLE work_report_items (
        id BIGSERIAL PRIMARY KEY,
        report_id BIGINT NOT NULL REFERENCES work_day_reports(id) ON DELETE CASCADE,
        catalog_item_id BIGINT NOT NULL REFERENCES work_catalog_items(id),
        purpose_id BIGINT NOT NULL REFERENCES work_purposes(id),
        work_name TEXT NOT NULL,
        purpose_name TEXT NOT NULL,
        shape TEXT NOT NULL CHECK(shape IN ('round','rectangular')),
        diameter_mm INTEGER,
        width_mm INTEGER,
        height_mm INTEGER,
        thickness_mm INTEGER NOT NULL,
        position TEXT NOT NULL CHECK(position IN ('floor','wall')),
        wall_height_group TEXT CHECK(wall_height_group IN ('up_to_2m','above_2m')),
        execution_method TEXT CHECK(execution_method IN ('drilling','cutting','combined')),
        quantity INTEGER NOT NULL CHECK(quantity > 0),
        created_at TEXT NOT NULL,
        CHECK(
          (shape='round' AND diameter_mm IS NOT NULL AND width_mm IS NULL AND height_mm IS NULL AND execution_method IS NULL)
          OR
          (shape='rectangular' AND diameter_mm IS NULL AND width_mm IS NOT NULL AND height_mm IS NOT NULL AND execution_method IS NOT NULL)
        ),
        CHECK((position='floor' AND wall_height_group IS NULL) OR (position='wall' AND wall_height_group IS NOT NULL))
      );
      CREATE INDEX work_report_items_report_idx ON work_report_items(report_id);
    `,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE work_diameters (
        diameter_mm INTEGER PRIMARY KEY CHECK(diameter_mm > 0),
        active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0, 1))
      );
      INSERT INTO work_diameters (diameter_mm) VALUES
        (52), (62), (70), (75), (76), (80), (82), (90), (100), (132), (150), (152), (200), (350);
      ALTER TABLE work_report_items ADD COLUMN comment_text TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_comment_length CHECK(char_length(comment_text) <= 500);
      ALTER TABLE work_report_items DROP CONSTRAINT work_report_items_position_check;
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_position_check CHECK(position IN ('floor','wall','ceiling'));
      ALTER TABLE work_report_items DROP CONSTRAINT work_report_items_check1;
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_position_height_check CHECK(
        (position='wall' AND wall_height_group IS NOT NULL)
        OR (position IN ('floor','ceiling') AND wall_height_group IS NULL)
      );
    `,
  },
  {
    version: 7,
    sql: `
      INSERT INTO work_purposes (name, created_at, updated_at)
      VALUES ('Для канализации', NOW()::TEXT, NOW()::TEXT)
      ON CONFLICT (name) DO NOTHING;
    `,
  },
  {
    version: 8,
    sql: `
      UPDATE work_purposes SET name='Электротехнические', updated_at=NOW()::TEXT WHERE name='Для электриков';
      UPDATE work_purposes SET name='Для систем кондиционирования', updated_at=NOW()::TEXT WHERE name='Для кондиционирования';
      UPDATE work_purposes SET name='Сантехнические', updated_at=NOW()::TEXT WHERE name='Для канализации';
      INSERT INTO work_purposes (name, created_at, updated_at) VALUES
        ('Вентиляционные', NOW()::TEXT, NOW()::TEXT),
        ('Для систем пожарной безопасности', NOW()::TEXT, NOW()::TEXT)
      ON CONFLICT (name) DO NOTHING;
      INSERT INTO work_diameters (diameter_mm) VALUES (42), (50), (102), (180), (225), (300)
      ON CONFLICT (diameter_mm) DO NOTHING;

      ALTER TABLE work_report_items ADD COLUMN work_zone TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_report_items ADD COLUMN work_level TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_report_items ADD COLUMN work_height_mm INTEGER;
      ALTER TABLE work_report_items ADD COLUMN component_diameter_mm INTEGER;
      ALTER TABLE work_report_items ADD COLUMN component_hole_quantity INTEGER;
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_zone_length CHECK(char_length(work_zone) <= 100);
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_level_length CHECK(char_length(work_level) <= 50);
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_height_check CHECK(work_height_mm IS NULL OR work_height_mm > 0);
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_component_pair_check CHECK(
        (component_diameter_mm IS NULL AND component_hole_quantity IS NULL)
        OR (component_diameter_mm > 0 AND component_hole_quantity > 0)
      );
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_component_shape_check CHECK(
        component_diameter_mm IS NULL
        OR (shape='rectangular' AND execution_method IN ('drilling','combined'))
      );
    `,
  },
  {
    version: 9,
    sql: `
      ALTER TABLE users ADD COLUMN password_change_required BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;
      ALTER TABLE users ADD CONSTRAINT users_password_state_check CHECK (
        (password_change_required=TRUE AND password_hash IS NULL)
        OR (password_change_required=FALSE AND password_hash IS NOT NULL)
      );
      ALTER TABLE work_sessions ADD COLUMN session_kind TEXT NOT NULL DEFAULT 'full';
      ALTER TABLE work_sessions ADD CONSTRAINT work_sessions_kind_check CHECK(session_kind IN ('full','password_setup'));
    `,
  },
  {
    version: 10,
    sql: `
      ALTER TABLE work_report_items ADD COLUMN location_level_type TEXT;
      ALTER TABLE work_report_items ADD COLUMN floor_number INTEGER;
      ALTER TABLE work_report_items ADD COLUMN location_part_type TEXT;
      ALTER TABLE work_report_items ADD COLUMN part_number INTEGER;
      ALTER TABLE work_report_items ADD COLUMN section_number INTEGER;
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_location_level_check CHECK(
        (location_level_type IS NULL AND floor_number IS NULL)
        OR (location_level_type='floor' AND floor_number IS NOT NULL)
        OR (location_level_type IN ('basement','technical_floor','attic','roof','none') AND floor_number IS NULL)
      );
      ALTER TABLE work_report_items ADD CONSTRAINT work_report_items_location_part_check CHECK(
        (location_part_type IS NULL AND part_number IS NULL AND section_number IS NULL)
        OR (location_part_type IN ('house','building') AND part_number IS NOT NULL AND part_number > 0 AND (section_number IS NULL OR section_number > 0))
        OR (location_part_type IN ('parking','commercial') AND part_number IS NULL AND section_number IS NULL)
      );
    `,
  },
  {
    version: 11,
    sql: `
      ALTER TABLE work_objects ADD COLUMN name TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD COLUMN description TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD COLUMN official_name TEXT NOT NULL DEFAULT '';
      UPDATE work_objects SET name=address;
      ALTER TABLE work_objects DROP CONSTRAINT IF EXISTS work_objects_address_key;
      ALTER TABLE work_objects ALTER COLUMN address SET DEFAULT '';
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_name_length CHECK(char_length(trim(name)) BETWEEN 1 AND 200);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_description_length CHECK(char_length(description) <= 5000);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_official_name_length CHECK(char_length(official_name) <= 500);
    `,
  },
  {
    version: 12,
    sql: `
      ALTER TABLE work_objects ADD COLUMN contact_details TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD COLUMN contract_details TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD COLUMN price_details TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0);
      ALTER TABLE work_objects ADD COLUMN stage TEXT NOT NULL DEFAULT 'preparation' CHECK(stage IN ('preparation','production'));
      ALTER TABLE work_objects ADD COLUMN production_snapshot JSONB;
      ALTER TABLE work_objects ADD COLUMN production_version INTEGER;
      ALTER TABLE work_objects ADD COLUMN released_at TEXT;
      ALTER TABLE work_objects ADD COLUMN released_by BIGINT REFERENCES users(id);
      ALTER TABLE work_objects ADD COLUMN release_origin TEXT CHECK(release_origin IN ('explicit','existing_assignment'));
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_contact_details_length CHECK(char_length(contact_details) <= 5000);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_contract_details_length CHECK(char_length(contract_details) <= 10000);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_price_details_length CHECK(char_length(price_details) <= 10000);

      UPDATE work_objects o SET stage='production', production_version=1,
        release_origin='existing_assignment', released_by=NULL,
        released_at=(SELECT MIN(a.created_at) FROM work_day_assignments a WHERE a.object_id=o.id),
        production_snapshot=jsonb_build_object(
          'name',o.name,'description',o.description,'official_name',o.official_name,
          'contractor_name',o.contractor_name,'address',o.address,
          'latitude',o.latitude,'longitude',o.longitude,'radius',o.radius,'address_verified',o.address_verified,
          'contact_details',o.contact_details,'contract_details',o.contract_details,'price_details',o.price_details)
        WHERE EXISTS(SELECT 1 FROM work_day_assignments a WHERE a.object_id=o.id);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_production_state_check CHECK(
        (stage='preparation' AND production_snapshot IS NULL AND production_version IS NULL AND released_at IS NULL AND released_by IS NULL AND release_origin IS NULL)
        OR (stage='production' AND production_snapshot IS NOT NULL AND production_version IS NOT NULL AND production_version > 0 AND production_version <= version AND released_at IS NOT NULL AND release_origin IS NOT NULL
          AND ((release_origin='existing_assignment' AND released_by IS NULL) OR (release_origin='explicit' AND released_by IS NOT NULL)))
      );

      CREATE TABLE work_object_views (
        object_id BIGINT NOT NULL REFERENCES work_objects(id) ON DELETE CASCADE,
        user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        first_opened_at TEXT NOT NULL,
        last_opened_at TEXT NOT NULL,
        seen_version INTEGER NOT NULL CHECK(seen_version > 0),
        PRIMARY KEY(object_id,user_id)
      );
      ALTER TABLE audit_log ADD COLUMN target_type TEXT;
      ALTER TABLE audit_log ADD COLUMN target_id BIGINT;
      ALTER TABLE audit_log ADD COLUMN details JSONB NOT NULL DEFAULT '{}'::JSONB;
      CREATE INDEX audit_log_target_idx ON audit_log(target_type,target_id,id);

      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      INSERT INTO user_permissions(user_id,permission)
        SELECT p.user_id, caps.permission FROM user_permissions p
        CROSS JOIN unnest(ARRAY[${objectPermissionListSql}]::TEXT[]) AS caps(permission)
        WHERE p.permission='manage_objects' ON CONFLICT DO NOTHING;
      INSERT INTO user_permissions(user_id,permission)
        SELECT user_id,'manage_access' FROM user_permissions WHERE permission='manage_settings' ON CONFLICT DO NOTHING;
      DELETE FROM user_permissions WHERE permission='manage_objects';
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check CHECK(permission IN (${permissionListSql}));

      UPDATE work_employee_access a SET permissions=ARRAY(
        SELECT DISTINCT expanded.permission FROM unnest(a.permissions) AS old(permission)
        CROSS JOIN LATERAL unnest(CASE
          WHEN old.permission='manage_objects' THEN ARRAY[${objectPermissionListSql}]::TEXT[]
          WHEN old.permission='manage_settings' THEN ARRAY['manage_settings','manage_access']::TEXT[]
          ELSE ARRAY[old.permission]::TEXT[] END) AS expanded(permission)
        ORDER BY expanded.permission);
      UPDATE work_employee_access a SET permissions=ARRAY(
        SELECT p.permission FROM user_permissions p WHERE p.user_id=a.user_id ORDER BY p.permission)
        WHERE a.state='active' AND EXISTS(SELECT 1 FROM users u WHERE u.id=a.user_id AND u.status='active');
    `,
  },
  {
    version: 13,
    sql: `
      ALTER TABLE work_objects DROP CONSTRAINT work_objects_stage_check;
      ALTER TABLE work_objects DROP CONSTRAINT work_objects_production_state_check;
      ALTER TABLE work_objects ALTER COLUMN stage SET DEFAULT 'request';
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_stage_check CHECK(stage IN ('request','preparation','production','work_completed'));
      ALTER TABLE work_objects ADD COLUMN completed_at TEXT;
      ALTER TABLE work_objects ADD COLUMN completed_by BIGINT REFERENCES users(id);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_production_state_check CHECK(
        (stage IN ('request','preparation') AND production_snapshot IS NULL AND production_version IS NULL AND released_at IS NULL AND released_by IS NULL AND release_origin IS NULL)
        OR (stage IN ('production','work_completed') AND production_snapshot IS NOT NULL AND production_version IS NOT NULL AND production_version > 0 AND production_version <= version AND released_at IS NOT NULL AND release_origin IS NOT NULL
          AND ((release_origin='existing_assignment' AND released_by IS NULL) OR (release_origin='explicit' AND released_by IS NOT NULL)))
      );
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_completion_state_check CHECK(
        (stage='work_completed' AND completed_at IS NOT NULL AND completed_by IS NOT NULL)
        OR (stage<>'work_completed' AND completed_at IS NULL AND completed_by IS NULL)
      );
      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check CHECK(permission IN (${permissionListSql}));
    `,
  },
  {
    version: 14,
    sql: `
      ALTER TABLE work_objects ADD COLUMN contact_name TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD COLUMN contact_phone TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_contact_name_length CHECK(char_length(contact_name) <= 200);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_contact_phone_format CHECK(contact_phone='' OR contact_phone ~ '^[+]7[0-9]{10}$');
    `,
  },
  {
    version: 15,
    sql: `
      ALTER TABLE work_objects ADD COLUMN contract_number TEXT NOT NULL DEFAULT '' CHECK(char_length(contract_number) <= 200);
      ALTER TABLE work_objects ADD COLUMN contract_concluded BOOLEAN NOT NULL DEFAULT FALSE;
      ALTER TABLE work_objects ADD COLUMN contract_attachment_id BIGINT;
      ALTER TABLE work_objects ADD COLUMN customer_contacts JSONB CHECK(customer_contacts IS NULL OR jsonb_typeof(customer_contacts)='array');
      ALTER TABLE work_objects ADD COLUMN document_requirements JSONB CHECK(document_requirements IS NULL OR jsonb_typeof(document_requirements)='array');
      ALTER TABLE work_objects ADD COLUMN closed_at TEXT;
      ALTER TABLE work_objects ADD COLUMN closed_by BIGINT REFERENCES users(id);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_closed_state CHECK((closed_at IS NULL AND closed_by IS NULL) OR (closed_at IS NOT NULL AND closed_by IS NOT NULL AND stage='work_completed'));
      ALTER TABLE work_day_assignments ADD COLUMN cancelled_at TEXT;
      ALTER TABLE work_day_assignments ADD COLUMN cancelled_by BIGINT REFERENCES users(id);
      ALTER TABLE work_day_assignments ADD COLUMN cancelled_reason TEXT NOT NULL DEFAULT '';
      ALTER TABLE work_day_assignments ADD CONSTRAINT work_day_cancellation_state CHECK((cancelled_at IS NULL AND cancelled_by IS NULL AND cancelled_reason='') OR (cancelled_at IS NOT NULL AND cancelled_by IS NOT NULL AND char_length(trim(cancelled_reason)) BETWEEN 1 AND 500));
      ALTER TABLE work_day_assignments DROP CONSTRAINT work_day_assignments_work_date_employee_id_key;
      CREATE UNIQUE INDEX work_day_active_employee_date ON work_day_assignments(work_date,employee_id) WHERE cancelled_at IS NULL;
      CREATE TABLE object_contract_files (
        id BIGSERIAL PRIMARY KEY,
        object_id BIGINT NOT NULL REFERENCES work_objects(id),
        name TEXT NOT NULL,
        mime TEXT NOT NULL CHECK(mime IN ('application/pdf','image/jpeg','image/png')),
        size INTEGER NOT NULL CHECK(size BETWEEN 1 AND 5242880),
        stored_name TEXT NOT NULL UNIQUE,
        uploaded_by BIGINT NOT NULL REFERENCES users(id),
        uploaded_at TEXT NOT NULL,
        UNIQUE(id,object_id)
      );
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_contract_file_owner FOREIGN KEY(contract_attachment_id,id) REFERENCES object_contract_files(id,object_id);
      ALTER TABLE work_objects ADD CONSTRAINT work_objects_concluded_file CHECK(NOT contract_concluded OR contract_attachment_id IS NOT NULL);
    `,
  },
  {
    version: 16,
    sql: `
      ALTER TABLE work_objects ADD COLUMN customer_inn TEXT NOT NULL DEFAULT '' CHECK(char_length(customer_inn) <= 32);
      ALTER TABLE work_objects ADD COLUMN customer_kpp TEXT NOT NULL DEFAULT '' CHECK(char_length(customer_kpp) <= 32);
      ALTER TABLE work_objects ADD COLUMN customer_bank_name TEXT NOT NULL DEFAULT '' CHECK(char_length(customer_bank_name) <= 200);
      ALTER TABLE work_objects ADD COLUMN customer_bank_bik TEXT NOT NULL DEFAULT '' CHECK(char_length(customer_bank_bik) <= 32);
      ALTER TABLE work_objects ADD COLUMN customer_bank_account TEXT NOT NULL DEFAULT '' CHECK(char_length(customer_bank_account) <= 32);
      ALTER TABLE work_objects ADD COLUMN customer_correspondent_account TEXT NOT NULL DEFAULT '' CHECK(char_length(customer_correspondent_account) <= 32);
    `,
  },
  {
    version: 17,
    sql: `
      ALTER TABLE work_objects ADD COLUMN work_without_contract BOOLEAN NOT NULL DEFAULT FALSE;
    `,
  },
  {
    version: 18,
    sql: `
      CREATE TABLE object_materials (
        id BIGSERIAL PRIMARY KEY,
        object_id BIGINT NOT NULL REFERENCES work_objects(id),
        name TEXT NOT NULL CHECK(char_length(name) BETWEEN 1 AND 200),
        mime TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('photo','document','video')),
        size BIGINT NOT NULL CHECK(size BETWEEN 1 AND 104857600),
        stored_name TEXT NOT NULL UNIQUE,
        caption TEXT NOT NULL DEFAULT '' CHECK(char_length(caption) <= 2000),
        fingerprint TEXT NOT NULL CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
        client_upload_id UUID NOT NULL,
        version INTEGER NOT NULL DEFAULT 1 CHECK(version > 0),
        uploaded_by BIGINT NOT NULL REFERENCES users(id), uploaded_at TEXT NOT NULL,
        updated_by BIGINT NOT NULL REFERENCES users(id), updated_at TEXT NOT NULL,
        archived_by BIGINT REFERENCES users(id), archived_at TEXT,
        CHECK((archived_by IS NULL) = (archived_at IS NULL)),
        UNIQUE(object_id,uploaded_by,client_upload_id)
      );
      CREATE INDEX object_materials_object_order ON object_materials(object_id,uploaded_at DESC,id DESC);
    `,
  },
  {
    version: 19,
    sql: `
      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check CHECK(permission IN (${permissionListSql}));

      CREATE TABLE warehouse_places (
        id BIGSERIAL PRIMARY KEY,
        kind TEXT NOT NULL CHECK(kind IN ('base','object')),
        object_id BIGINT UNIQUE REFERENCES work_objects(id),
        CHECK((kind='object') = (object_id IS NOT NULL))
      );
      CREATE UNIQUE INDEX warehouse_single_base ON warehouse_places(kind) WHERE kind='base';
      INSERT INTO warehouse_places(kind) VALUES('base');
     CREATE FUNCTION register_warehouse_object_place() RETURNS trigger
        LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
      BEGIN
        INSERT INTO warehouse_places(kind,object_id) VALUES('object',NEW.id);
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER warehouse_object_place AFTER INSERT ON work_objects
        FOR EACH ROW EXECUTE FUNCTION register_warehouse_object_place();
      INSERT INTO warehouse_places(kind,object_id) SELECT 'object',id FROM work_objects;

      ALTER TABLE work_equipment ADD COLUMN serial_number TEXT NOT NULL DEFAULT '' CHECK(char_length(serial_number) <= 200);
      ALTER TABLE work_equipment ADD COLUMN warehouse_place_id BIGINT REFERENCES warehouse_places(id);
      ALTER TABLE work_equipment ADD COLUMN warehouse_initial_place_id BIGINT REFERENCES warehouse_places(id);
      ALTER TABLE work_equipment ADD COLUMN warehouse_location_set_by BIGINT REFERENCES users(id);
      ALTER TABLE work_equipment ADD COLUMN warehouse_location_set_at TEXT;
      ALTER TABLE work_equipment ADD CONSTRAINT work_equipment_warehouse_location_check CHECK(
        (warehouse_place_id IS NULL AND warehouse_initial_place_id IS NULL AND warehouse_location_set_by IS NULL AND warehouse_location_set_at IS NULL)
        OR (warehouse_place_id IS NOT NULL AND warehouse_initial_place_id IS NOT NULL AND warehouse_location_set_by IS NOT NULL AND warehouse_location_set_at IS NOT NULL)
      );

      CREATE TABLE warehouse_equipment_movements (
        id BIGSERIAL PRIMARY KEY,
        equipment_id BIGINT NOT NULL REFERENCES work_equipment(id),
        from_place_id BIGINT REFERENCES warehouse_places(id),
        to_place_id BIGINT NOT NULL REFERENCES warehouse_places(id),
        actor_id BIGINT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        CHECK(from_place_id IS NULL OR from_place_id<>to_place_id)
      );
      CREATE INDEX warehouse_equipment_movements_order ON warehouse_equipment_movements(equipment_id,id DESC);

      CREATE TABLE warehouse_items (
        id BIGSERIAL PRIMARY KEY,
        name TEXT NOT NULL CHECK(char_length(trim(name)) BETWEEN 1 AND 200),
        unit TEXT NOT NULL CHECK(char_length(trim(unit)) BETWEEN 1 AND 40),
        created_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX warehouse_item_name_unit ON warehouse_items(lower(name),lower(unit));
      CREATE TABLE warehouse_balances (
        item_id BIGINT NOT NULL REFERENCES warehouse_items(id),
        place_id BIGINT NOT NULL REFERENCES warehouse_places(id),
        quantity NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK(quantity BETWEEN 0 AND 99999999999.999),
        minimum NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK(minimum BETWEEN 0 AND 99999999999.999),
        PRIMARY KEY(item_id,place_id)
      );
      CREATE INDEX warehouse_balances_place ON warehouse_balances(place_id,item_id);
      CREATE TABLE warehouse_movements (
        id BIGSERIAL PRIMARY KEY,
        command_id UUID NOT NULL UNIQUE,
        type TEXT NOT NULL CHECK(type IN ('receipt','issue','return','adjustment','report_consumption')),
        item_id BIGINT NOT NULL REFERENCES warehouse_items(id),
        quantity NUMERIC(14,3) NOT NULL CHECK(quantity BETWEEN -99999999999.999 AND 99999999999.999 AND quantity<>0),
        from_place_id BIGINT REFERENCES warehouse_places(id),
        to_place_id BIGINT REFERENCES warehouse_places(id),
        comment TEXT NOT NULL CHECK(char_length(comment) <= 500),
        actor_id BIGINT NOT NULL REFERENCES users(id),
        report_id BIGINT REFERENCES work_day_reports(id),
        created_at TEXT NOT NULL,
        CHECK(
          (type='receipt' AND quantity>0 AND from_place_id IS NULL AND to_place_id IS NOT NULL AND report_id IS NULL)
          OR (type IN ('issue','return') AND quantity>0 AND from_place_id IS NOT NULL AND to_place_id IS NOT NULL AND from_place_id<>to_place_id AND report_id IS NULL)
          OR (type='adjustment' AND from_place_id IS NULL AND to_place_id IS NOT NULL AND trim(comment)<>'' AND report_id IS NULL)
          OR (type='report_consumption' AND quantity>0 AND from_place_id IS NOT NULL AND to_place_id IS NULL AND report_id IS NOT NULL)
        )
      );
      CREATE UNIQUE INDEX warehouse_movement_report_item ON warehouse_movements(report_id,item_id) WHERE report_id IS NOT NULL;
      CREATE INDEX warehouse_movements_item_order ON warehouse_movements(item_id,id DESC);
      CREATE INDEX warehouse_movements_from_order ON warehouse_movements(from_place_id,id DESC);
      CREATE INDEX warehouse_movements_to_order ON warehouse_movements(to_place_id,id DESC);

      CREATE TABLE warehouse_report_consumptions (
        id BIGSERIAL PRIMARY KEY,
        report_id BIGINT NOT NULL REFERENCES work_day_reports(id),
        item_id BIGINT NOT NULL REFERENCES warehouse_items(id),
        place_id BIGINT NOT NULL REFERENCES warehouse_places(id),
        requested_quantity NUMERIC(14,3) NOT NULL CHECK(requested_quantity BETWEEN 0.001 AND 99999999999.999),
        available_quantity NUMERIC(14,3) NOT NULL CHECK(available_quantity BETWEEN 0 AND 99999999999.999),
        status TEXT NOT NULL CHECK(status IN ('posted','pending','dismissed')),
        reason TEXT NOT NULL CHECK(char_length(reason) <= 500),
        movement_id BIGINT UNIQUE REFERENCES warehouse_movements(id),
        submitted_by BIGINT NOT NULL REFERENCES users(id),
        submitted_at TEXT NOT NULL,
        resolved_by BIGINT REFERENCES users(id),
        resolved_at TEXT,
        resolution_comment TEXT NOT NULL DEFAULT '' CHECK(char_length(resolution_comment) <= 500),
        UNIQUE(report_id,item_id),
        CHECK((status='posted') = (movement_id IS NOT NULL)),
        CHECK((resolved_at IS NULL) = (resolved_by IS NULL)),
        CHECK((requested_quantity>available_quantity) = (trim(reason)<>'')),
        CHECK(
          (status='pending' AND reason<>'' AND resolved_by IS NULL AND resolution_comment='')
          OR (status='dismissed' AND reason<>'' AND resolved_by IS NOT NULL AND trim(resolution_comment)<>'')
          OR (status='posted' AND ((reason='' AND resolved_by IS NULL AND resolution_comment='') OR (reason<>'' AND resolved_by IS NOT NULL)))
        )
      );
      CREATE INDEX warehouse_report_consumptions_status_order ON warehouse_report_consumptions(status,id DESC);
    `,
  },
  {
    version: 20,
    sql: `
      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check CHECK(permission IN (${permissionListSql},'manage_supply_requests'));

      CREATE TABLE supply_requests (
        id BIGSERIAL PRIMARY KEY,
        object_id BIGINT NOT NULL REFERENCES work_objects(id),
        due_at TEXT NOT NULL,
        created_by BIGINT NOT NULL REFERENCES users(id),
        created_at TEXT NOT NULL,
        opened_by BIGINT REFERENCES users(id), opened_at TEXT,
        taken_by BIGINT REFERENCES users(id), taken_at TEXT,
        closed_by BIGINT REFERENCES users(id), closed_at TEXT, close_reason TEXT,
        status TEXT NOT NULL DEFAULT 'new' CHECK(status IN ('new','in_progress','completed','closed')),
        CHECK((opened_at IS NULL) = (opened_by IS NULL)),
        CHECK((taken_at IS NULL) = (taken_by IS NULL)),
        CHECK((closed_at IS NULL) = (closed_by IS NULL)),
        CHECK((closed_at IS NOT NULL) = (status IN ('closed','completed'))),
        CHECK((status='closed') = (close_reason IS NOT NULL)),
        CHECK(char_length(trim(close_reason)) BETWEEN 1 AND 500)
      );
      CREATE INDEX supply_requests_object ON supply_requests(object_id,id DESC);
      CREATE TABLE supply_request_lines (
        id BIGSERIAL PRIMARY KEY,
        request_id BIGINT NOT NULL REFERENCES supply_requests(id),
        item_id BIGINT REFERENCES warehouse_items(id),
        equipment_id BIGINT REFERENCES work_equipment(id),
        quantity NUMERIC(14,3) NOT NULL CHECK(quantity BETWEEN 0.001 AND 99999999999.999),
        CHECK(num_nonnulls(item_id,equipment_id)=1),
        CHECK(equipment_id IS NULL OR quantity=1),
        UNIQUE(request_id,item_id), UNIQUE(request_id,equipment_id)
      );
      CREATE TABLE supply_shipments (
        id BIGSERIAL PRIMARY KEY,
        request_id BIGINT NOT NULL REFERENCES supply_requests(id),
        courier_user_id BIGINT NOT NULL REFERENCES users(id),
        dispatched_by BIGINT NOT NULL REFERENCES users(id),
        dispatched_at TEXT NOT NULL
      );
      CREATE INDEX supply_shipments_courier ON supply_shipments(courier_user_id,id DESC);
      CREATE INDEX supply_shipments_request ON supply_shipments(request_id,id);
      CREATE TABLE supply_shipment_lines (
        id BIGSERIAL PRIMARY KEY,
        shipment_id BIGINT NOT NULL REFERENCES supply_shipments(id),
        request_line_id BIGINT NOT NULL REFERENCES supply_request_lines(id),
        quantity NUMERIC(14,3) NOT NULL CHECK(quantity BETWEEN 0.001 AND 99999999999.999),
        delivered NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK(delivered>=0),
        returned NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK(returned>=0),
        CHECK(delivered+returned<=quantity),
        UNIQUE(shipment_id,request_line_id)
      );
      CREATE INDEX supply_shipment_lines_plan ON supply_shipment_lines(request_line_id);
      CREATE VIEW supply_line_totals AS
        SELECT r.*,COALESCE(SUM(s.quantity),0.000) AS dispatched,COALESCE(SUM(s.delivered),0.000) AS delivered,
          COALESCE(SUM(s.returned),0.000) AS returned,COALESCE(SUM(s.quantity-s.delivered-s.returned),0.000) AS in_transit,
          r.quantity-COALESCE(SUM(s.quantity-s.returned),0.000) AS to_dispatch
        FROM supply_request_lines r LEFT JOIN supply_shipment_lines s ON s.request_line_id=r.id GROUP BY r.id;
      CREATE TABLE supply_commands (
        command_id UUID PRIMARY KEY,
        operation TEXT NOT NULL,
        actor_id BIGINT NOT NULL REFERENCES users(id),
        payload JSONB NOT NULL,
        result JSONB NOT NULL,
        created_at TEXT NOT NULL
      );

      ALTER TABLE work_equipment ADD COLUMN supply_shipment_line_id BIGINT UNIQUE REFERENCES supply_shipment_lines(id);
      ALTER TABLE work_equipment DROP CONSTRAINT work_equipment_warehouse_location_check;
      ALTER TABLE work_equipment ADD CONSTRAINT work_equipment_warehouse_location_check CHECK(
        (num_nonnulls(warehouse_place_id,supply_shipment_line_id)=0 AND warehouse_initial_place_id IS NULL
          AND warehouse_location_set_by IS NULL AND warehouse_location_set_at IS NULL)
        OR (num_nonnulls(warehouse_place_id,supply_shipment_line_id)=1 AND warehouse_initial_place_id IS NOT NULL
          AND warehouse_location_set_by IS NOT NULL AND warehouse_location_set_at IS NOT NULL)
      );
      ALTER TABLE warehouse_equipment_movements ALTER COLUMN to_place_id DROP NOT NULL;
      ALTER TABLE warehouse_equipment_movements ADD COLUMN supply_shipment_line_id BIGINT REFERENCES supply_shipment_lines(id);
      ALTER TABLE warehouse_equipment_movements ADD COLUMN supply_type TEXT;
      ALTER TABLE warehouse_equipment_movements ADD COLUMN reason TEXT;
      ALTER TABLE warehouse_equipment_movements ADD CONSTRAINT equipment_supply_movement CHECK(
        (supply_type IS NULL AND supply_shipment_line_id IS NULL AND to_place_id IS NOT NULL)
        OR (supply_type IS NOT NULL AND supply_shipment_line_id IS NOT NULL AND
          ((supply_type='supply_dispatch' AND from_place_id IS NOT NULL AND to_place_id IS NULL)
           OR (supply_type IN ('supply_delivery','supply_return') AND from_place_id IS NULL AND to_place_id IS NOT NULL)))
      );
      ALTER TABLE warehouse_movements ADD COLUMN supply_shipment_line_id BIGINT REFERENCES supply_shipment_lines(id);
      ALTER TABLE warehouse_movements DROP CONSTRAINT warehouse_movements_type_check;
      ALTER TABLE warehouse_movements DROP CONSTRAINT warehouse_movements_check;
      ALTER TABLE warehouse_movements ADD CONSTRAINT warehouse_movement_endpoints CHECK(
        (supply_shipment_line_id IS NULL AND (
          (type='receipt' AND quantity>0 AND from_place_id IS NULL AND to_place_id IS NOT NULL AND report_id IS NULL)
          OR (type IN ('issue','return') AND quantity>0 AND from_place_id IS NOT NULL AND to_place_id IS NOT NULL AND from_place_id<>to_place_id AND report_id IS NULL)
          OR (type='adjustment' AND from_place_id IS NULL AND to_place_id IS NOT NULL AND trim(comment)<>'' AND report_id IS NULL)
          OR (type='report_consumption' AND quantity>0 AND from_place_id IS NOT NULL AND to_place_id IS NULL AND report_id IS NOT NULL)))
        OR (supply_shipment_line_id IS NOT NULL AND quantity>0 AND report_id IS NULL AND (
          (type='supply_dispatch' AND from_place_id IS NOT NULL AND to_place_id IS NULL)
          OR (type IN ('supply_delivery','supply_return') AND from_place_id IS NULL AND to_place_id IS NOT NULL)))
      );
    `,
  },
  {
    version: 21,
    sql: `ALTER TABLE supply_requests ADD COLUMN warehouse_assignee_id BIGINT REFERENCES users(id);`,
  },
  reportAdditionsMigration,
  deliveryTimeMigration,
  {
    version: 25,
    sql: `
      ALTER TABLE work_day_arrivals
        ALTER COLUMN assignment_id DROP NOT NULL,
        ADD COLUMN employee_id BIGINT REFERENCES work_employees(id),
        ADD COLUMN object_id BIGINT REFERENCES work_objects(id),
        ADD COLUMN work_date DATE,
        ADD COLUMN employee_name TEXT,
        ADD COLUMN object_name TEXT,
        ADD COLUMN contractor_name TEXT,
        ADD COLUMN object_latitude DOUBLE PRECISION,
        ADD COLUMN object_longitude DOUBLE PRECISION,
        ADD COLUMN object_radius INTEGER,
        ADD COLUMN command_id UUID UNIQUE,
        ADD COLUMN command_payload JSONB,
        ADD CHECK ((command_id IS NULL) = (command_payload IS NULL));
      UPDATE work_day_arrivals v SET
        (employee_id,object_id,work_date,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius) =
        (a.employee_id,a.object_id,a.work_date,a.employee_name,a.object_name,a.contractor_name,a.object_latitude,a.object_longitude,a.object_radius)
        FROM work_day_assignments a WHERE a.id=v.assignment_id;
      ALTER TABLE work_day_arrivals
        ALTER COLUMN employee_id SET NOT NULL, ALTER COLUMN object_id SET NOT NULL, ALTER COLUMN work_date SET NOT NULL,
        ALTER COLUMN employee_name SET NOT NULL, ALTER COLUMN object_name SET NOT NULL, ALTER COLUMN contractor_name SET NOT NULL,
        ALTER COLUMN object_latitude SET NOT NULL, ALTER COLUMN object_longitude SET NOT NULL, ALTER COLUMN object_radius SET NOT NULL;
      CREATE INDEX work_day_arrivals_employee_date ON work_day_arrivals(employee_id,work_date DESC,id DESC);
      CREATE INDEX work_day_arrivals_object ON work_day_arrivals(object_id);

      CREATE FUNCTION fill_legacy_arrival() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        SELECT a.employee_id,a.object_id,a.work_date,a.employee_name,a.object_name,a.contractor_name,
          a.object_latitude,a.object_longitude,a.object_radius
        INTO NEW.employee_id,NEW.object_id,NEW.work_date,NEW.employee_name,NEW.object_name,NEW.contractor_name,
          NEW.object_latitude,NEW.object_longitude,NEW.object_radius
        FROM work_day_assignments a WHERE a.id=NEW.assignment_id;
        RETURN NEW;
      END $$;
      CREATE TRIGGER fill_legacy_arrival BEFORE INSERT ON work_day_arrivals FOR EACH ROW
        WHEN (NEW.assignment_id IS NOT NULL AND NEW.employee_id IS NULL) EXECUTE FUNCTION fill_legacy_arrival();

      ALTER TABLE work_day_reports
        ALTER COLUMN assignment_id DROP NOT NULL,
        ADD COLUMN visit_id BIGINT UNIQUE REFERENCES work_day_arrivals(id),
        ADD COLUMN command_id UUID UNIQUE, ADD COLUMN payload JSONB,
        ADD CHECK ((command_id IS NULL) = (payload IS NULL)),
        ADD CHECK (assignment_id IS NOT NULL OR visit_id IS NOT NULL);
      UPDATE work_day_reports p SET visit_id=v.id FROM work_day_arrivals v WHERE v.assignment_id=p.assignment_id;
      CREATE FUNCTION link_report_visit() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE planned BIGINT;
      BEGIN
        IF NEW.visit_id IS NULL THEN
          SELECT id INTO NEW.visit_id FROM work_day_arrivals WHERE assignment_id=NEW.assignment_id;
        ELSE
          SELECT assignment_id INTO planned FROM work_day_arrivals WHERE id=NEW.visit_id;
          IF NEW.assignment_id IS NOT NULL AND NEW.assignment_id IS DISTINCT FROM planned THEN
            RAISE EXCEPTION 'Report and visit assignments differ' USING ERRCODE='23514';
          END IF;
          NEW.assignment_id := planned;
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER link_report_visit BEFORE INSERT ON work_day_reports FOR EACH ROW EXECUTE FUNCTION link_report_visit();
    `,
  },
  {
    version: 26,
    sql: `
      ALTER TABLE work_day_reports ADD COLUMN work_date DATE;
      UPDATE work_day_reports p SET work_date=COALESCE(
        (SELECT work_date FROM work_day_assignments a WHERE a.id=p.assignment_id),
        (SELECT work_date FROM work_day_arrivals v WHERE v.id=p.visit_id));
      ALTER TABLE work_day_reports ALTER COLUMN work_date SET NOT NULL;
      CREATE FUNCTION stamp_report_work_date() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.work_date := COALESCE(
          (SELECT work_date FROM work_day_arrivals WHERE id=NEW.visit_id),
          (SELECT work_date FROM work_day_assignments WHERE id=NEW.assignment_id));
        RETURN NEW;
      END $$;
      -- Alphabetic BEFORE INSERT trigger order places this after link_report_visit.
      CREATE TRIGGER stamp_report_work_date BEFORE INSERT ON work_day_reports FOR EACH ROW
        WHEN (NEW.work_date IS NULL) EXECUTE FUNCTION stamp_report_work_date();

      CREATE FUNCTION arrival_local_date(stamp TEXT) RETURNS date LANGUAGE sql STABLE STRICT AS $$
        SELECT CASE WHEN stamp ~* '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9:]+([.][0-9]+)?(Z|[+-][0-9]{2}(:?[0-9]{2})?)$'
          AND pg_input_is_valid(stamp, 'timestamptz') THEN (stamp::timestamptz AT TIME ZONE 'Asia/Vladivostok')::date END
      $$;
      UPDATE work_day_arrivals SET work_date=arrival_local_date(arrived_at) WHERE work_date<>arrival_local_date(arrived_at);
      CREATE FUNCTION stamp_legacy_arrival_date() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.work_date := COALESCE(arrival_local_date(NEW.arrived_at),NEW.work_date);
        RETURN NEW;
      END $$;
      CREATE TRIGGER stamp_legacy_arrival_date BEFORE INSERT ON work_day_arrivals FOR EACH ROW
        WHEN (NEW.assignment_id IS NOT NULL AND NEW.command_id IS NULL) EXECUTE FUNCTION stamp_legacy_arrival_date();
    `,
  },
  {
    version: 27,
    sql: `ALTER TABLE work_employees ADD COLUMN callsign TEXT NOT NULL DEFAULT '';`,
  },
  employeeWorkPlansMigration,
  visitEventsMigration,
  reportDetailsMigration,
  revisionsMigration,
  employeePlanGroupsMigration,
  contactLevelMigration,
  warehouseCustodyMigration,
  supplyRecipientMigration,
  equipmentCustodyMigration,
  {
    version: 37,
    sql: `
      UPDATE work_objects
      SET document_requirements = (
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(entry) = 'object' THEN entry - 'period' ELSE entry END ORDER BY position)
        FROM jsonb_array_elements(document_requirements) WITH ORDINALITY AS documents(entry, position)
      )
      WHERE jsonb_path_exists(document_requirements, '$[*] ? (@.type() == "object" && exists(@.period))');

      UPDATE work_objects
      SET production_snapshot = jsonb_set(production_snapshot, '{document_requirements}', (
        SELECT jsonb_agg(CASE WHEN jsonb_typeof(entry) = 'object' THEN entry - 'period' ELSE entry END ORDER BY position)
        FROM jsonb_array_elements(production_snapshot->'document_requirements') WITH ORDINALITY AS documents(entry, position)
      ), false)
      WHERE jsonb_typeof(production_snapshot->'document_requirements') = 'array'
        AND jsonb_path_exists(production_snapshot->'document_requirements', '$[*] ? (@.type() == "object" && exists(@.period))');
    `,
  },
  {
    version: 38,
    sql: `
      CREATE TABLE object_document_files (
        id UUID PRIMARY KEY,
        object_id BIGINT NOT NULL REFERENCES work_objects(id),
        requirement_id TEXT NOT NULL CHECK (length(requirement_id) BETWEEN 1 AND 64),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
        mime TEXT NOT NULL CHECK (mime IN ('application/pdf','image/jpeg','image/png')),
        bytes BYTEA NOT NULL CHECK (octet_length(bytes) BETWEEN 1 AND 5242880),
        size INTEGER GENERATED ALWAYS AS (octet_length(bytes)) STORED,
        UNIQUE(object_id, requirement_id)
      );
    `,
  },
  {
    version: 39,
    sql: `
      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check
        CHECK(permission IN (${permissionListSql},'manage_supply_requests','submit_object_documents'));
    `,
  },
  {
    version: 40,
    sql: `
      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check
        CHECK(permission IN (${permissionListSql},'manage_supply_requests','submit_object_documents','download_object_documents'));

      INSERT INTO user_permissions(user_id,permission)
        SELECT objects.user_id,'download_object_documents'
        FROM user_permissions objects
        JOIN user_permissions contracts ON contracts.user_id=objects.user_id AND contracts.permission='view_object_contract'
        WHERE objects.permission='view_objects'
        ON CONFLICT DO NOTHING;

      UPDATE work_employee_access a
        SET permissions=array_append(a.permissions,'download_object_documents')
        WHERE NOT a.permissions @> ARRAY['download_object_documents']::TEXT[]
          AND (
            EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id=a.user_id AND p.permission='download_object_documents')
            OR (a.user_id IS NULL AND a.state='pending_activation'
              AND a.permissions @> ARRAY['view_objects','view_object_contract']::TEXT[])
          );
    `,
  },
  {
    version: 41,
    sql: `
      ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check;
      ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check
        CHECK(permission IN (${permissionListSql},'manage_supply_requests','submit_object_documents','download_object_documents','view_object_contact_notes','edit_object_contact_notes'));
      ALTER TABLE work_objects ADD COLUMN contact_internal_notes JSONB NOT NULL DEFAULT '{}'::jsonb
        CHECK(jsonb_typeof(contact_internal_notes)='object');
    `,
  },
];

export async function migrateDatabase(db) {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
  const applied = new Set((await db.prepare('SELECT version FROM schema_migrations').all()).map(row => row.version));
  for (const migration of migrations) {
    if (applied.has(migration.version)) continue;
    await db.transaction(async transaction => {
      await transaction.exec(migration.sql);
      await transaction.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(migration.version, new Date().toISOString());
    });
  }
}
