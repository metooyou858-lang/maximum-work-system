import {revisionProjection} from '../work/report-revisions.mjs';
import { normalizeContactPhone } from '../../../public/manager/shared/phone.js';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractUpload, customerContacts, displayedContacts, displayedRequirements, documentRequirements } from './object-information.mjs';
import { objectWorkPlan } from '../work/employee-work-plans.mjs';
import { displayDocumentAssignees, documentCabinetAccess, documentChanges, resolveDocumentAssignees } from './object-documents.mjs';
import { lockPermissionSnapshot } from '../access/access.mjs';
import { reportAdditionsSql, reportConsumablesSql } from '../work/work-reports.mjs';

const invalid = message => { const error = new Error(message); error.status = 400; throw error; };

// The legacy contractor_name key is retained for compatible clients and assignment snapshots.
const paymentFields = ['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account'];
export const objectFields = ['name', 'description', 'official_name', 'contractor_name', ...paymentFields, 'address', 'latitude', 'longitude', 'radius', 'address_verified', 'contact_name', 'contact_phone', 'contact_details', 'contract_details', 'price_details', 'contract_number', 'contract_concluded', 'work_without_contract', 'customer_contacts', 'document_requirements'];
const jsonFields = new Set(['customer_contacts', 'document_requirements']);
const storedValue = (field, value) => jsonFields.has(field) && value !== null ? JSON.stringify(value) : value;

export function objectValues(input, previous = {}, levels = []) {
  const values = { ...previous, ...input };
  // An older client knows only the address; its first save still needs a readable name.
  if (input.name === undefined && !previous.name) values.name = input.address;
  const string = (field, label, max, required = false) => {
    const value = values[field] ?? '';
    if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) invalid(`Проверьте поле «${label}».`);
    return value.trim();
  };
  const number = (field, min, max, integer = false) => {
    const raw = values[field];
    if (raw === undefined || raw === null || raw === '') return null;
    if (!['string', 'number'].includes(typeof raw) || (typeof raw === 'string' && !raw.trim())) invalid('Проверьте координаты и радиус объекта.');
    const value = Number(raw);
    if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) invalid('Проверьте координаты и радиус объекта.');
    return value;
  };
  for (const field of ['contact_name', 'contact_phone']) {
    if (Object.hasOwn(input, field) && typeof input[field] !== 'string') invalid('Проверьте контактное лицо и его телефон.');
  }
  for (const field of paymentFields) {
    if (Object.hasOwn(input, field) && typeof input[field] !== 'string') invalid('Реквизиты заказчика должны быть текстом.');
  }
  let contactPhone;
  try { contactPhone = normalizeContactPhone(string('contact_phone', 'Телефон ответственного', 32)); }
  catch { invalid('Укажите полный телефон ответственного в формате +7 (999) 123-45-67 или оставьте поле пустым.'); }
  const result = {
    name: string('name', 'Рабочее название', 200, true),
    description: string('description', 'Заметка по заявке', 5000),
    official_name: string('official_name', 'Название по договору', 500),
    contractor_name: string('contractor_name', 'Заказчик', 200),
    customer_inn: string('customer_inn', 'ИНН заказчика', 32),
    customer_kpp: string('customer_kpp', 'КПП заказчика', 32),
    customer_bank_name: string('customer_bank_name', 'Банк заказчика', 200),
    customer_bank_bik: string('customer_bank_bik', 'БИК банка заказчика', 32),
    customer_bank_account: string('customer_bank_account', 'Расчётный счёт заказчика', 32),
    customer_correspondent_account: string('customer_correspondent_account', 'Корреспондентский счёт', 32),
    address: string('address', 'Место / адрес', 200),
    contact_name: string('contact_name', 'Ответственный со стороны заказчика', 200),
    contact_phone: contactPhone,
    // Legacy contact notes are opaque: unrelated contact edits must not trim or rewrite them.
    contact_details: !Object.hasOwn(input, 'contact_details') && Object.hasOwn(previous, 'contact_details') ? previous.contact_details : string('contact_details', 'Контакты заказчика', 2000),
    contract_details: string('contract_details', 'Договорные сведения', 5000),
    contract_number: string('contract_number', 'Номер договора', 200),
    contract_concluded: values.contract_concluded ?? false,
    work_without_contract: values.work_without_contract === undefined ? false : values.work_without_contract,
    customer_contacts: previous.customer_contacts ?? null,
    document_requirements: Object.hasOwn(input, 'document_requirements') ? documentRequirements(input.document_requirements, previous.document_requirements) : previous.document_requirements ?? null,
    price_details: string('price_details', 'Цены и условия', 5000),
    latitude: number('latitude', -90, 90),
    longitude: number('longitude', -180, 180),
    radius: number('radius', 10, 5000, true),
    address_verified: values.address_verified === true || (input.address_verified === undefined && Number(previous.address_verified) === 1) ? 1 : 0,
  };
  if (typeof result.contract_concluded !== 'boolean') invalid('Проверьте отметку о заключении договора.');
  if (typeof result.work_without_contract !== 'boolean') invalid('Проверьте разрешение на работу без договора.');
  if (result.radius !== null && ![200, 300, 400, 500].includes(result.radius) && Number(previous.radius) !== result.radius) invalid('Выберите радиус 200, 300, 400 или 500 м.');
  if (Object.hasOwn(input, 'customer_contacts')) {
    result.customer_contacts = customerContacts(input.customer_contacts, previous.customer_contacts ?? [], levels);
    const primary = result.customer_contacts[0];
    if ((Object.hasOwn(input, 'contact_name') && result.contact_name !== (primary?.name || '')) || (Object.hasOwn(input, 'contact_phone') && result.contact_phone !== (primary?.phone || ''))) invalid('Основной контакт не должен содержать противоречивые значения.');
    result.contact_name = primary?.name || ''; result.contact_phone = primary?.phone || '';
  } else if (Array.isArray(previous.customer_contacts) && ['contact_name', 'contact_phone'].some(field => Object.hasOwn(input, field))) {
    const contacts = previous.customer_contacts.map(row => ({ ...row }));
    if (contacts.length || result.contact_name || result.contact_phone) contacts[0] = { id: 'primary', position: '', show_to_workers: false, ...contacts[0], name: result.contact_name, phone: result.contact_phone };
    result.customer_contacts = contacts;
  }
  if ((result.latitude === null) !== (result.longitude === null)) invalid('Укажите обе координаты объекта или оставьте точку пустой.');
  if (result.address_verified && (!result.address || result.latitude === null)) invalid('Для подтверждённого места нужны название и точка на карте.');
  // Editing free text or moving the marker cannot retain a previous Yandex confirmation.
  if (input.address_verified === undefined && ['address', 'latitude', 'longitude'].some(field => input[field] !== undefined && String(result[field]) !== String(previous[field]))) result.address_verified = 0;
  return result;
}
import { canViewField, canEditField } from '../../../public/manager/shared/access-policy.js';


const fail = (status, message) => { const error = new Error(message); error.status = status; throw error; };
const metadata = ['id', 'version', 'stage', 'production_version', 'released_at', 'release_origin', 'completed_at', 'closed_at', 'created_at', 'updated_at'];
const viewField = canViewField;
const editField = (permissions, field) => canEditField(permissions, field) && (field !== 'document_requirements' || permissions.includes('manage_object_stages'));
export const canEditDocumentRequirements = actor => editField(actor.permissions, 'document_requirements');
export const canReadDocumentRequirements = actor => viewField(actor.permissions, 'document_requirements');
const closurePermissions = ['manage_object_stages', 'release_objects', 'view_work_reports', 'view_object_contract', 'edit_object_contract'];
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value;
const sameData = (left, right) => JSON.stringify(ordered(left)) === JSON.stringify(ordered(right));

export function visibleObject(record, permissions) {
  const result = Object.fromEntries([...metadata, ...[...objectFields, 'contract_attachment'].filter(field => viewField(permissions, field))].filter(field => record[field] !== undefined).map(field => [field, record[field]]));
  if (record.production_snapshot) {
    result.production_snapshot = Object.fromEntries([...objectFields, 'contract_attachment'].filter(field => viewField(permissions, field)).filter(field => record.production_snapshot[field] !== undefined).map(field => [field, record.production_snapshot[field]]));
  }
  if (record.is_new !== undefined) result.is_new = record.is_new;
  return result;
}

// Every route and representation uses the same field policy; no raw object row leaves this service.
export function createObjectService(db, { dataDirectory, localArrivalPaused = false } = {}) {
  const fileDirectory = dataDirectory ? join(dataDirectory, 'object-contracts') : null;
  const audit = (tx, userId, event, objectId, details = {}) => tx.prepare('INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,?,?,?,?,?)').run(userId, event, new Date().toISOString(), 'object', objectId, JSON.stringify(details));
  const auditDocuments = async (tx, actor, objectId, previous, next, event = 'object_document_changed') => {
    for (const document_change of documentChanges(previous, next)) {
      await audit(tx, actor.id, event, objectId, { document_change });
    }
  };
  const liveActor = async (tx, user) => {
    if (!await tx.prepare("SELECT id FROM users WHERE id=? AND status='active' FOR SHARE").get(user.id)) fail(403, 'Доступ к объекту больше не разрешён.');
    const rows = await tx.prepare('SELECT permission FROM user_permissions WHERE user_id=?').all(user.id);
    const actor = { ...user, permissions: rows.map(row => row.permission) };
    if (!actor.permissions.includes('view_objects')) fail(403, 'Нет права просмотра объектов.');
    return actor;
  };
  const checkInput = (input, actor, creating) => {
    if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Проверьте данные объекта.');
    if (Object.keys(input).some(key => !objectFields.includes(key) && key !== 'version')) fail(400, 'В карточке есть неподдерживаемые поля.');
    for (const field of Object.keys(input).filter(key => key !== 'version')) {
      const createBase = creating && actor.permissions.includes('create_objects') && ['name', 'contractor_name', 'address', 'latitude', 'longitude', 'radius', 'address_verified'].includes(field);
      if (!createBase && !editField(actor.permissions, field)) fail(403, 'Нет права изменять одно из переданных полей объекта.');
    }
  };
  const expectedVersion = input => {
    if (!Number.isInteger(input?.version) || input.version < 1) fail(400, 'Обновите карточку перед сохранением: нужна её текущая версия.');
    return input.version;
  };
  const fileMetadata = async (tx, row) => row.contract_attachment_id ? await tx.prepare('SELECT id,name,mime,size FROM object_contract_files WHERE id=? AND object_id=?').get(row.contract_attachment_id, row.id) || null : null;
  const represented = async (tx, row) => ({ ...row, customer_contacts: displayedContacts(row, row.contact_levels), document_requirements: displayedRequirements(row), contract_attachment: await fileMetadata(tx, row) });
  const objectWithLevels = 'SELECT o.*,s.levels AS contact_levels FROM work_objects o CROSS JOIN contact_level_settings s WHERE o.id=?';
  const valuesForWrite = async (tx, input, previous) => {
    // A settings writer checks all live assignments under an exclusive lock on this same row.
    const catalog = Object.hasOwn(input, 'customer_contacts')
      ? await tx.prepare('SELECT levels FROM contact_level_settings WHERE singleton FOR SHARE').get()
      : null;
    const value = objectValues(input, previous, catalog?.levels);
    if (Object.hasOwn(input, 'document_requirements')) {
      const assignedArchives = (previous.document_requirements ?? []).filter(prior => prior.status === 'done' && !prior.responsible_employee_id
        && value.document_requirements?.some(row => row.id === prior.id && row.responsible_employee_id));
      if (assignedArchives.length && await tx.prepare('SELECT 1 FROM object_document_files WHERE object_id=? AND requirement_id=ANY(?::text[])')
        .get(previous.id, assignedArchives.map(row => row.id))) fail(409, 'Документ с подписанным файлом нельзя переназначить.');
      await resolveDocumentAssignees(tx, value.document_requirements, previous.document_requirements);
    }
    return value;
  };
  const admissionError = user => fail(409, viewField(user.permissions, 'contract_concluded') ? 'Для начала работ подтвердите заключение договора и загрузите его файл либо разрешите работу без договора.' : 'Начало работ пока недоступно. Обратитесь к сотруднику с доступом к условиям допуска.');
  const admissionForFile = (row, storedName) => {
    const contract = Boolean(row?.contract_concluded && fileDirectory && /^[a-f0-9]{36}\.(pdf|jpg|png)$/.test(storedName) && existsSync(join(fileDirectory, storedName)));
    return { contract, allowed: contract || row?.work_without_contract === true };
  };
  const employeeSiteSql = `SELECT o.id,o.name,o.address AS location,o.contractor_name,o.latitude,o.longitude,o.radius,
    o.contract_concluded,o.work_without_contract,f.stored_name FROM work_objects o
    LEFT JOIN object_contract_files f ON f.id=o.contract_attachment_id AND f.object_id=o.id
    WHERE o.stage='production' AND o.closed_at IS NULL AND o.address_verified=1
      AND o.latitude BETWEEN -90 AND 90 AND o.longitude BETWEEN -180 AND 180 AND o.radius BETWEEN 10 AND 5000`;
  const workAdmission = async (tx, row) => {
    const file = row?.contract_concluded && row.contract_attachment_id
      ? await tx.prepare('SELECT stored_name FROM object_contract_files WHERE id=? AND object_id=?').get(row.contract_attachment_id, row.id)
      : null;
    return admissionForFile(row, file?.stored_name);
  };
  const assertWorkAdmission = async (tx, id, user) => {
    const row = await tx.prepare('SELECT id,contract_concluded,contract_attachment_id,work_without_contract FROM work_objects WHERE id=? FOR SHARE').get(id);
    if (!(await workAdmission(tx, row)).allowed) admissionError(user);
  };
  const completionChecks = async (tx, row, user) => {
    const documents = displayedRequirements(row);
    const unknown = documents === null ? 1 : documents.filter(item => item.applicability === 'unknown').length;
    const pending = (documents ?? []).filter(item => item.applicability === 'required' && item.status !== 'done').length;
    const reports = user.permissions.includes('view_work_reports') ? (await tx.prepare(`SELECT COUNT(*)::integer AS count FROM (
      SELECT v.id FROM work_day_arrivals v LEFT JOIN work_day_assignments a ON a.id=v.assignment_id
      WHERE v.object_id=? AND a.cancelled_at IS NULL AND NOT EXISTS(SELECT 1 FROM work_day_reports p WHERE p.visit_id=v.id)
      UNION ALL
      SELECT a.id FROM work_day_assignments a WHERE a.object_id=? AND a.cancelled_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM work_day_arrivals v WHERE v.assignment_id=a.id)
        AND NOT EXISTS(SELECT 1 FROM work_day_reports p WHERE p.assignment_id=a.id)
    ) AS pending`).get(row.id, row.id)).count : null;
    const { contract: ready, allowed } = await workAdmission(tx, row);
    return {
      can_release: user.permissions.includes('release_objects') && ['request', 'preparation'].includes(row.stage) && allowed,
      can_complete_work: user.permissions.includes('manage_object_stages') && row.stage === 'production',
      can_reopen: user.permissions.includes('manage_object_stages') && user.permissions.includes('release_objects') && row.stage === 'work_completed' && allowed,
      can_close: closurePermissions.every(permission => user.permissions.includes(permission)) && row.stage === 'work_completed' && !row.closed_at && unknown === 0 && pending === 0 && reports === 0,
      ...(viewField(user.permissions, 'document_requirements') ? { contract_ready: ready, work_admission_ready: allowed, documents_unknown: unknown, documents_pending: pending } : {}),
      ...(reports !== null ? { reports_pending: reports } : {}),
    };
  };
  const get = async (id, user, markSeen = true) => {
    const row = await db.prepare(`SELECT object.*,ARRAY(SELECT jsonb_build_object(
      'requirement_id',f.requirement_id,'id',f.id,'name',f.name,'mime',f.mime,'size',f.size)
      FROM object_document_files f WHERE f.object_id=object.id) AS signed_files
      FROM (${objectWithLevels}) AS object`).get(id);
    if (!row) fail(404, 'Объект не найден.');
    const result = visibleObject(await represented(db, row), user.permissions);
    if (result.document_requirements) result.document_requirements = await displayDocumentAssignees(db, result.document_requirements, row.signed_files);
    result.completion_checks = await completionChecks(db, row, user);
    if (markSeen) {
      const now = new Date().toISOString();
      await db.prepare('INSERT INTO work_object_views(object_id,user_id,first_opened_at,last_opened_at,seen_version) VALUES(?,?,?,?,?) ON CONFLICT(object_id,user_id) DO UPDATE SET last_opened_at=EXCLUDED.last_opened_at,seen_version=EXCLUDED.seen_version').run(id, user.id, now, now, row.version);
    }
    result.is_new = false;
    const facts = user.permissions.includes('view_work_reports');
    if (user.permissions.includes('manage_assignments')) {
      result.work_plan = await objectWorkPlan(db,id,{facts});
      if (localArrivalPaused) result.practice_work_plan = await objectWorkPlan(db,id,{practice:true,facts});
    }
    if (user.permissions.includes('view_work_reports')) result.work_history = await db.prepare(`SELECT p.id AS report_id,${revisionProjection()} AS revision,
      p.work_date::text AS work_date,COALESCE(v.employee_name,a.employee_name) AS employee_name,p.submitted_at,p.report_text,
      v.finished_at,v.departed_at,v.problems,
      i.plan_item_id,i.work_name,i.purpose_name,i.shape,i.diameter_mm,i.width_mm,i.height_mm,i.thickness_mm,i.position,i.wall_height_group,
      i.work_zone,i.work_level,i.work_height_mm,i.location_level_type,i.floor_number,i.location_part_type,i.part_number,i.section_number,
      i.execution_method,i.component_diameter_mm,i.component_hole_quantity,i.quantity,i.comment_text,i.work_details,
      ${reportConsumablesSql} AS consumables,${reportAdditionsSql} AS additions
      FROM work_day_reports p LEFT JOIN work_day_arrivals v ON v.id=p.visit_id LEFT JOIN work_day_assignments a ON a.id=p.assignment_id
      LEFT JOIN work_report_items i ON i.report_id=p.id AND i.addition_id IS NULL
      WHERE COALESCE(v.object_id,a.object_id)=? ORDER BY p.work_date DESC,p.submitted_at DESC,i.id`).all(id);
    if (user.permissions.includes('view_object_history')) {
      result.views = await db.prepare(`SELECT COALESCE(e.full_name,u.login) AS name,v.first_opened_at,v.last_opened_at
        FROM work_object_views v JOIN users u ON u.id=v.user_id LEFT JOIN work_employees e ON e.id=u.employee_id
        WHERE v.object_id=? ORDER BY v.first_opened_at,u.id`).all(id);
      const canReadDocuments = viewField(user.permissions, 'document_requirements');
      result.history = await db.prepare(`SELECT l.event,l.created_at,COALESCE(e.full_name,u.login) AS actor,
        l.details->>'material_id' AS material_id,l.details->>'material_name' AS material_name
        ${canReadDocuments ? ",l.details->'work_without_contract' AS work_without_contract,l.details->'document_change' AS document_change" : ''}
        FROM audit_log l LEFT JOIN users u ON u.id=l.user_id LEFT JOIN work_employees e ON e.id=u.employee_id
        WHERE l.target_type='object' AND l.target_id=? ${canReadDocuments ? '' : "AND l.event NOT IN ('object_document_changed','object_document_file_uploaded')"} ORDER BY l.id`).all(id);
    }
    return result;
  };
  return {
    get,
    assertWorkAdmission,
    async completeEmployeeDocument(tx, actor, objectId, requirementId, input) {
      if (!(await documentCabinetAccess(tx, actor)).canSubmit) fail(403, 'Нет права сдавать документы по объектам.');
      const object = await tx.prepare('SELECT stage,closed_at,document_requirements FROM work_objects WHERE id=? FOR UPDATE').get(objectId);
      const previous = object?.document_requirements;
      const item = previous?.find(row => row.id === requirementId);
      if (!item || item.responsible_employee_id !== actor.employee_id || item.applicability !== 'required') fail(404, 'Поручение не найдено.');
      if (object.stage !== 'work_completed' || object.closed_at) fail(409, 'Сдача документа на этом этапе недоступна.');
      const upload = contractUpload(input, { signedDocument: true });
      if (item.status === 'done') {
        const stored = await tx.prepare(`SELECT id,name,mime,size,(name=? AND mime=? AND bytes=?) AS matches
          FROM object_document_files WHERE object_id=? AND requirement_id=?`)
          .get(upload.name, upload.mime, upload.bytes, objectId, requirementId);
        if (stored) {
          const { matches, ...signed_file } = stored;
          if (!matches) fail(409, 'Этот документ уже сдан.');
          return { done_at: item.done_at ?? null, signed_file };
        }
      }
      const now = new Date().toISOString();
      const signed_file = await tx.prepare(`INSERT INTO object_document_files(id,object_id,requirement_id,name,mime,bytes)
        VALUES(?,?,?,?,?,?) RETURNING id,name,mime,size`).get(randomUUID(), objectId, requirementId, upload.name, upload.mime, upload.bytes);
      let completed = item;
      if (item.status !== 'done') {
        const author = await tx.prepare('SELECT full_name FROM work_employees WHERE id=?').get(actor.employee_id);
        completed = { ...item, status: 'done', done_at: now, done_by: actor.id, done_by_name: author.full_name, done_due_date: item.due_date ?? null };
      }
      const next = previous.map(row => row.id === requirementId ? completed : row);
      await tx.prepare('UPDATE work_objects SET document_requirements=?,version=version+1,updated_at=? WHERE id=?').run(JSON.stringify(next), now, objectId);
      const event = item.status === 'done' ? 'object_document_file_uploaded' : 'object_document_changed';
      await auditDocuments(tx, actor, objectId, [item], [{ ...completed, signed_file }], event);
      return { done_at: completed.done_at ?? null, signed_file };
    },
    async readEmployeeDocumentFile(tx, actor, fileId) {
      const manager = canReadDocumentRequirements(actor);
      if (!manager && !(await documentCabinetAccess(tx, actor)).active) fail(403, 'Нет доступа к документу.');
      const file = await tx.prepare(`SELECT f.name,f.mime,f.bytes FROM object_document_files f JOIN work_objects o ON o.id=f.object_id
        WHERE f.id=? AND (? OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.document_requirements) d WHERE
          d->>'id'=f.requirement_id AND d->>'applicability'='required' AND d->>'responsible_employee_id'=?::text))`)
        .get(fileId, manager, actor.employee_id);
      if (!file) fail(404, 'Файл документа не найден.');
      return file;
    },
    async listEmployeeSites(tx, actor) {
      const sites = await tx.prepare(employeeSiteSql + ' ORDER BY o.name,o.id').all();
      const workplaces = sites.filter(site => admissionForFile(site, site.stored_name).allowed)
        .map(({ id, name, location }) => ({ id, name, location }));
      const { active, canSubmit } = await documentCabinetAccess(tx, actor);
      if (!active) return workplaces;
      const documentSites = await tx.prepare(`SELECT o.id,o.name,true AS document_only FROM work_objects o
        WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(o.document_requirements) d
          WHERE d->>'applicability'='required' AND d->>'responsible_employee_id'=?::text
            AND (? OR (d->>'status'='done' AND EXISTS (SELECT 1 FROM object_document_files f
              WHERE f.object_id=o.id AND f.requirement_id=d->>'id'))))
        ORDER BY o.name,o.id`).all(actor.employee_id, canSubmit);
      const workplaceIds = new Set(workplaces.map(row => row.id));
      return workplaces.concat(documentSites.filter(row => !workplaceIds.has(row.id)));
    },
    async employeeSite(tx, objectId, { lock = false } = {}) {
      const site = await tx.prepare(employeeSiteSql + ' AND o.id=?' + (lock ? ' FOR SHARE OF o' : '')).get(objectId);
      return site && admissionForFile(site, site.stored_name).allowed ? site : null;
    },
    async sharedContacts(objectId, tx = db) {
      const row = await tx.prepare('SELECT customer_contacts,contact_name,contact_phone FROM work_objects WHERE id=?').get(objectId);
      return row ? displayedContacts(row).filter(contact => contact.show_to_workers === true).map(({ position, name, phone }) => ({ position, name, phone })) : [];
    },
    async list(user) {
      const rows = await db.prepare('SELECT o.*,s.levels AS contact_levels,NOT EXISTS(SELECT 1 FROM work_object_views v WHERE v.object_id=o.id AND v.user_id=?) AS is_new FROM work_objects o CROSS JOIN contact_level_settings s ORDER BY o.updated_at DESC,o.id DESC').all(user.id);
      return Promise.all(rows.map(async row => {
        const value = visibleObject({ ...row, customer_contacts: displayedContacts(row, row.contact_levels), document_requirements: displayedRequirements(row) }, user.permissions);
        if (value.production_snapshot) delete value.production_snapshot.contract_attachment;
        return { ...value, completion_checks: await completionChecks(db, row, user) };
      }));
    },
    async create(input, user) {
      const id = await db.transaction(async tx => {
        if (Object.hasOwn(input ?? {}, 'document_requirements')) await lockPermissionSnapshot(tx);
        const actor = await liveActor(tx, user);
        if (!actor.permissions.includes('create_objects')) fail(403, 'Нет права создавать объекты.');
        checkInput(input, actor, true);
        const now = new Date().toISOString();
        const value = await valuesForWrite(tx, input, {});
        if (value.contract_concluded) fail(409, 'Сначала сохраните объект и загрузите файл заключённого договора.');
        const row = await tx.prepare(`INSERT INTO work_objects(${objectFields.join(',')},created_at,updated_at) VALUES(${objectFields.map(() => '?').join(',')},?,?) RETURNING id`).run(...objectFields.map(field => storedValue(field, value[field])), now, now);
        await audit(tx, actor.id, 'create_objects', row.lastInsertRowid, { version: 1, ...(value.work_without_contract ? { work_without_contract: { before: false, after: true } } : {}) });
        await auditDocuments(tx, actor, row.lastInsertRowid, null, value.document_requirements);
        return row.lastInsertRowid;
      });
      return get(id, user);
    },
    async update(id, input, user) {
      await db.transaction(async tx => {
        if (Object.hasOwn(input ?? {}, 'document_requirements')) await lockPermissionSnapshot(tx);
        const actor = await liveActor(tx, user);
        checkInput(input, actor, false); const version = expectedVersion(input);
        if (!objectFields.some(field => Object.hasOwn(input, field))) fail(400, 'Нет изменений для сохранения.');
        const previous = await tx.prepare('SELECT * FROM work_objects WHERE id=? FOR UPDATE').get(id);
        if (!previous) fail(404, 'Объект не найден.');
        if (previous.version !== version) fail(409, 'Другой сотрудник изменил объект. Ваш ввод сохранён; загрузите актуальную версию и проверьте правки.');
        const now = new Date().toISOString();
        const value = await valuesForWrite(tx, input, previous);
        if (previous.closed_at && ((Object.hasOwn(input, 'document_requirements') && !sameData(value.document_requirements, previous.document_requirements)) || value.contract_concluded !== previous.contract_concluded || value.work_without_contract !== previous.work_without_contract || value.contract_number !== previous.contract_number)) fail(409, 'Сначала возобновите объект, чтобы изменить условия его закрытия.');
        if (value.contract_concluded && !(await workAdmission(tx, { ...previous, contract_concluded: true })).contract) fail(409, 'Сначала загрузите файл заключённого договора.');
        await tx.prepare(`UPDATE work_objects SET ${objectFields.map(field => `${field}=?`).join(',')},version=version+1,updated_at=? WHERE id=?`).run(...objectFields.map(field => storedValue(field, value[field])), now, id);
        await audit(tx, actor.id, 'update_objects', id, { previous_version: version, version: version + 1, fields: objectFields.filter(field => Object.hasOwn(input, field)), ...(value.work_without_contract !== previous.work_without_contract ? { work_without_contract: { before: previous.work_without_contract, after: value.work_without_contract } } : {}) });
        if (Object.hasOwn(input, 'document_requirements')) await auditDocuments(tx, actor, id, previous.document_requirements, value.document_requirements);
      });
      return get(id, user);
    },
    async uploadContract(id, input, user) {
      let savedPath;
      try {
        await db.transaction(async tx => {
          const actor = await liveActor(tx, user);
          if (!editField(actor.permissions, 'contract_number')) fail(403, 'Нет права изменять договорные данные.');
          const version = expectedVersion(input); const upload = contractUpload(input);
          const row = await tx.prepare('SELECT * FROM work_objects WHERE id=? FOR UPDATE').get(id);
          if (!row) fail(404, 'Объект не найден.');
          if (row.closed_at) fail(409, 'Сначала возобновите объект, чтобы заменить договор.');
          if (row.version !== version) fail(409, 'Объект изменился. Обновите карточку перед загрузкой договора.');
          if (!fileDirectory) fail(500, 'Хранилище документов недоступно.');
          const storedName = `${randomBytes(18).toString('hex')}.${upload.extension}`;
          mkdirSync(fileDirectory, { recursive: true }); savedPath = join(fileDirectory, storedName);
          writeFileSync(savedPath, upload.bytes, { flag: 'wx', mode: 0o600 });
          const now = new Date().toISOString();
          const file = await tx.prepare('INSERT INTO object_contract_files(object_id,name,mime,size,stored_name,uploaded_by,uploaded_at) VALUES(?,?,?,?,?,?,?) RETURNING id').run(id, upload.name, upload.mime, upload.bytes.length, storedName, actor.id, now);
          await tx.prepare('UPDATE work_objects SET contract_attachment_id=?,contract_concluded=FALSE,version=version+1,updated_at=? WHERE id=?').run(file.lastInsertRowid, now, id);
          await audit(tx, actor.id, 'upload_object_contract', id, { file_id: file.lastInsertRowid, previous_version: version, version: version + 1 });
        });
      } catch (error) { if (savedPath) rmSync(savedPath, { force: true }); throw error; }
      return get(id, user);
    },
    async readContractFile(id, fileId, user) {
      const actor = await liveActor(db, user);
      if (!viewField(actor.permissions, 'contract_number')) fail(403, 'Нет права просмотра договорных данных.');
      const file = await db.prepare('SELECT name,mime,size,stored_name FROM object_contract_files WHERE id=? AND object_id=?').get(fileId, id);
      if (!file || !fileDirectory || !/^[a-f0-9]{36}\.(pdf|jpg|png)$/.test(file.stored_name) || !existsSync(join(fileDirectory, file.stored_name))) fail(404, 'Файл договора не найден.');
      return { name: file.name, mime: file.mime, bytes: readFileSync(join(fileDirectory, file.stored_name)) };
    },
    async release(id, input, user) {
      await db.transaction(async tx => {
        const actor = await liveActor(tx, user);
        if (!actor.permissions.includes('release_objects')) fail(403, 'Нет права передавать объект на производство.');
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'version')) fail(400, 'Проверьте данные передачи.');
        const version = expectedVersion(input);
        const row = await tx.prepare(objectWithLevels + ' FOR UPDATE OF o').get(id);
        if (!row) fail(404, 'Объект не найден.');
        await assertWorkAdmission(tx, id, actor);
        if (['production', 'work_completed'].includes(row.stage)) return;
        if (row.version !== version) fail(409, 'Объект изменился. Откройте актуальную карточку перед передачей на производство.');
        const current = await represented(tx, row);
        const snapshot = Object.fromEntries([...objectFields, 'contract_attachment'].map(field => [field, current[field]])); const now = new Date().toISOString();
        await tx.prepare("UPDATE work_objects SET stage='production',production_snapshot=?,production_version=?,released_at=?,released_by=?,release_origin='explicit',version=version+1,updated_at=? WHERE id=?").run(JSON.stringify(snapshot), row.version, now, actor.id, now, id);
        await audit(tx, actor.id, 'release_object', id, { previous_version: row.version, version: row.version + 1 });
      });
      return get(id, user);
    },
    async changeStage(id, input, user) {
      await db.transaction(async tx => {
        const actor = await liveActor(tx, user);
        if (!actor.permissions.includes('manage_object_stages')) fail(403, 'Нет права изменять этап объекта.');
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['stage', 'version', 'physical_completion_confirmed'].includes(key)) || !['request', 'preparation', 'production', 'work_completed'].includes(input.stage)) fail(400, 'Проверьте выбранный этап объекта.');
        if (input.stage === 'work_completed' && input.physical_completion_confirmed !== true) fail(400, 'Подтвердите, что физические работы всех сотрудников по объекту завершены.');
        if (input.stage === 'production' && !actor.permissions.includes('release_objects')) fail(403, 'Нет права возобновлять производство.');
        const version = expectedVersion(input);
        const row = await tx.prepare('SELECT * FROM work_objects WHERE id=? FOR UPDATE').get(id);
        if (!row) fail(404, 'Объект не найден.');
        if (row.stage === input.stage) return;
        if (row.version !== version) fail(409, 'Объект изменился. Откройте актуальную карточку перед переходом.');
        const transition = `${row.stage}:${input.stage}`;
        const events = { 'request:preparation': 'start_object_preparation', 'production:work_completed': 'complete_object_work', 'work_completed:production': 'reopen_object_work' };
        if (!events[transition]) fail(409, 'Такой переход недоступен. Для открытия производства зафиксируйте объект.');
        if (input.stage === 'production') await assertWorkAdmission(tx, id, actor);
        const now = new Date().toISOString();
        await tx.prepare('UPDATE work_objects SET stage=?,completed_at=?,completed_by=?,closed_at=NULL,closed_by=NULL,version=version+1,updated_at=? WHERE id=?').run(input.stage, input.stage === 'work_completed' ? now : null, input.stage === 'work_completed' ? actor.id : null, now, id);
        await audit(tx, actor.id, events[transition], id, { from: row.stage, to: input.stage, previous_version: row.version, version: row.version + 1, ...(input.stage === 'work_completed' ? { physical_completion_confirmed: true } : {}) });
      });
      return get(id, user);
    },
    async close(id, input, user) {
      await db.transaction(async tx => {
        const actor = await liveActor(tx, user);
        if (!closurePermissions.every(permission => actor.permissions.includes(permission))) fail(403, 'Недостаточно прав для полного закрытия объекта.');
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['version', 'confirm_obligations'].includes(key)) || input.confirm_obligations !== true) fail(400, 'Подтвердите исполнение оставшихся обязательств, включая расчёты.');
        const version = expectedVersion(input);
        const row = await tx.prepare('SELECT * FROM work_objects WHERE id=? FOR UPDATE').get(id);
        if (!row) fail(404, 'Объект не найден.');
        if (row.version !== version) fail(409, 'Объект изменился. Обновите карточку перед закрытием.');
        if (row.closed_at) return;
        if (!(await completionChecks(tx, row, actor)).can_close) fail(409, 'Полное закрытие недоступно: проверьте завершение работ, применимость и готовность документов, сдачу отчётов.');
        const now = new Date().toISOString();
        await tx.prepare('UPDATE work_objects SET closed_at=?,closed_by=?,version=version+1,updated_at=? WHERE id=?').run(now, actor.id, now, id);
        await audit(tx, actor.id, 'close_object', id, { previous_version: version, version: version + 1, confirm_obligations: true });
      });
      return get(id, user);
    },
  };
}
