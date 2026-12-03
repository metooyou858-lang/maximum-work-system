import { NOT_HANDLED } from '../http/handler.mjs';
import { httpError, json, readJson, text } from '../http/messages.mjs';
import { equipmentFields, equipmentJoins } from '../logistics/equipment-custody.mjs';
import { assignWarehouseEquipmentPlace } from '../logistics/warehouse.mjs';
import { validatePermissions } from '../access/access.mjs';
import { photoFor } from '../employees/photos.mjs';

const privacyPolicyVersion = 'Тестовая политика 1.0';
const resources = {
  employees: {
    table: 'work_employees',
    permission: 'manage_employees',
    fields: [
      'full_name',
      'position',
      'email',
      'phone',
      'birth_date',
      'clothing_size',
      'shoe_size',
      'privacy_policy_version',
      'privacy_confirmed_at',
    ],
    labels: {
      full_name: 'ФИО',
      position: 'Должность',
      email: 'Личный email',
      phone: 'Телефон',
      birth_date: 'Дата рождения',
      clothing_size: 'Размер одежды',
      shoe_size: 'Размер обуви',
      privacy_confirmed_at: 'Подтверждение политики',
    },
  },
  equipment: {
    table: 'work_equipment',
    permission: 'manage_equipment',
    fields: ['name', 'inventory_number', 'equipment_type'],
    labels: { name: 'Название', inventory_number: 'Инвентарный номер', equipment_type: 'Тип оборудования' },
  },
};
const resourceFor = (pathname) => {
  const match = /^\/api\/manager\/(employees|equipment)(?:\/(\d+))?$/.exec(pathname);
  return match ? { key: match[1], id: match[2] ? Number(match[2]) : null, ...resources[match[1]] } : null;
};
const employeeResourceSelect = `SELECT e.id, ${resources.employees.fields.map((field) => 'e.' + field).join(', ')},
  e.photo_file, e.photo_mime, e.created_at, e.updated_at, a.state AS access_state, a.permissions
  FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id`;
const equipmentResourceSelect = 'SELECT ' + equipmentFields + equipmentJoins;

function readResourceRecord(db, resource, id) {
  const select = resource.key === 'employees' ? employeeResourceSelect : equipmentResourceSelect;
  return db.prepare(select + ' WHERE e.id=?').get(id);
}

async function insertRecord(tx, resource, input, actor, now, replacePhoto) {
  const { value, grantedPermissions, initialPlace } = input;
  const fields = Object.keys(value);
  const query =
    'INSERT INTO ' +
    resource.table +
    ' (' +
    fields.join(', ') +
    ', created_at, updated_at) VALUES (' +
    fields.map(() => '?').join(', ') +
    ', ?, ?) RETURNING id';
  const result = await tx.prepare(query).run(...Object.values(value), now, now);
  const id = result.lastInsertRowid;
  if (resource.key === 'employees') {
    await tx
      .prepare(
        "INSERT INTO work_employee_access (employee_id, state, permissions, created_at, updated_at) VALUES (?, 'pending_activation', ?, ?, ?)"
      )
      .run(id, grantedPermissions, now, now);
    await replacePhoto(tx, id, now);
  } else if (initialPlace != null) {
    await assignWarehouseEquipmentPlace(tx, actor, id, initialPlace);
  }
  await tx
    .prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)')
    .run(actor.id, 'create_' + resource.key, now);
  return id;
}

async function updateRecord(tx, resource, input, actor, now, replacePhoto) {
  const { value } = input;
  const fields = Object.keys(value)
    .map((field) => field + '=?')
    .join(', ');
  const result = await tx
    .prepare('UPDATE ' + resource.table + ' SET ' + fields + ', updated_at=? WHERE id=?')
    .run(...Object.values(value), now, resource.id);
  if (!result.changes) return false;
  await replacePhoto(tx, resource.id, now);
  await tx
    .prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)')
    .run(actor.id, 'update_' + resource.key, now);
  return true;
}

export function createResourceRoutes(db, { requirePermission }, photos) {
  const valueFor = async (resource, req) => {
    const input = await readJson(req);
    const photo = resource.key === 'employees' ? photoFor(input?.photo_data) : null;
    const writable =
      resource.key === 'employees'
        ? [...resource.fields.filter((field) => field !== 'privacy_policy_version'), 'photo_data', 'permissions']
        : [...resource.fields, 'serial_number', ...(!resource.id ? ['warehouse_place_id'] : [])];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => !writable.includes(key)))
      throw httpError(400, 'В карточке есть неподдерживаемые поля.');
    const value = Object.fromEntries(
      resource.fields.map((field) => [
        field,
        field === 'privacy_policy_version' ? privacyPolicyVersion : text(input[field], resource.labels[field]),
      ])
    );
    if (resource.key === 'equipment' && input.serial_number !== undefined) {
      value.serial_number = input.serial_number === '' ? '' : text(input.serial_number, 'Серийный номер');
    }
    if (resource.key === 'employees' && !/^\d{4}-\d{2}-\d{2}$/.test(value.birth_date))
      throw httpError(400, 'Укажите дату рождения.');
    if (resource.key === 'employees' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email))
      throw httpError(400, 'Укажите личный email в обычном формате.');
    if (resource.key === 'employees' && !/^[0-9+()\-\s]{7,30}$/.test(value.phone))
      throw httpError(400, 'Укажите телефон в обычном формате.');
    let grantedPermissions = ['employee_cabinet'];
    if (resource.key === 'employees' && input.permissions !== undefined) {
      await requirePermission('manage_access')(req);
      if (resource.id) throw httpError(400, 'Изменяйте права в разделе «Учётные записи и права».');
      grantedPermissions = validatePermissions(input.permissions);
    }
    return { value, photo, grantedPermissions, initialPlace: input.warehouse_place_id };
  };

  return async function (req, res, url) {
    const resource = resourceFor(url.pathname);
    if (!resource) return NOT_HANDLED;

    if (req.method === 'GET') {
      await requirePermission(resource.permission)(req);
      if (resource.id) {
        const record = await readResourceRecord(db, resource, resource.id);
        return record ? json(res, 200, record) : json(res, 404, { error: 'Карточка не найдена.' });
      }
      return json(
        res,
        200,
        resource.key === 'employees'
          ? await db.prepare(employeeResourceSelect + ' ORDER BY e.updated_at DESC, e.id DESC').all()
          : await db.prepare(equipmentResourceSelect + ' ORDER BY e.updated_at DESC,e.id DESC').all()
      );
    }

    const creating = req.method === 'POST' && !resource.id;
    const updating = req.method === 'PUT' && resource.id;
    if (!creating && !updating) return NOT_HANDLED;
    const actor = await requirePermission(resource.permission)(req);
    const input = await valueFor(resource, req);
    const now = new Date().toISOString();
    try {
      const result = await photos.withPhotoChange(input.photo, (replace) =>
        db.transaction((tx) =>
          creating
            ? insertRecord(tx, resource, input, actor, now, replace)
            : updateRecord(tx, resource, input, actor, now, replace)
        )
      );
      if (!creating && !result) return json(res, 404, { error: 'Карточка не найдена.' });
      return json(res, creating ? 201 : 200, await readResourceRecord(db, resource, creating ? result : resource.id));
    } catch (error) {
      if (error.code !== '23505') throw error;
      const message =
        creating && resource.key === 'employees' ? 'Такая запись уже существует.' : 'Такой инвентарный номер уже есть.';
      return json(res, 409, { error: message });
    }
  };
}
