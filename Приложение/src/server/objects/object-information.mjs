import { randomUUID } from 'node:crypto';
import { normalizeContactPhone } from '../../../public/manager/shared/phone.js';
import { contactAssignment } from './contact-levels.mjs';
import { id as databaseId } from '../logistics/warehouse.mjs';

const invalid = message => { const error = new Error(message); error.status = 400; throw error; };
const text = (value, label, max, required = false) => {
  if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim())) invalid(`Проверьте поле «${label}».`);
  return value.trim();
};
const record = (value, keys, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid(`Проверьте ${label}.`);
};
const identifier = value => value === undefined ? randomUUID() : text(value, 'Идентификатор строки', 64, true);
const unique = rows => {
  if (new Set(rows.map(row => row.id)).size !== rows.length) invalid('Строки не должны повторять идентификаторы.');
  return rows;
};

export function customerContacts(value, previous = [], levels = []) {
  if (!Array.isArray(value) || value.length > 20) invalid('Можно добавить не более 20 контактов заказчика.');
  const contacts = value.map((row, index) => {
    record(row, ['id', 'position', 'name', 'phone', 'show_to_workers', 'level_id', 'level', 'level_name', 'call_note'], 'контакт заказчика');
    if (row.show_to_workers !== undefined && typeof row.show_to_workers !== 'boolean') invalid('Проверьте видимость контакта.');
    let phone;
    try { phone = normalizeContactPhone(text(row.phone ?? '', 'Телефон контакта', 32)); }
    catch { invalid('Укажите полный телефон контакта или оставьте его пустым.'); }
    const contact = {
      id: identifier(row.id),
      position: text(row.position ?? '', 'Должность контакта', 200),
      name: text(row.name ?? '', 'ФИО контакта', 200, index > 0),
      phone,
      show_to_workers: row.show_to_workers ?? false,
      ...contactAssignment(row, previous.find(item => item.id === row.id), levels),
    };
    const callNote = text(row.call_note ?? '', 'Заметка для звонка', 400);
    if (callNote) contact.call_note = callNote;
    return contact;
  });
  return unique(contacts);
}

export function displayedContacts(row, levels = []) {
  if (Array.isArray(row.customer_contacts)) return row.customer_contacts.map(contact => {
    const index = contact.level_id ? levels.findIndex(level => level.id === contact.level_id) : -1;
    return index < 0 ? contact : { ...contact, level: index + 1, level_name: levels[index].name };
  });
  return row.contact_name || row.contact_phone ? [{ id: 'primary', position: '', name: row.contact_name || '', phone: row.contact_phone || '', show_to_workers: false }] : [];
}

export function contactInternalNotes(input, previous, contacts) {
  const submitted = Object.hasOwn(input, 'contact_internal_notes');
  const notes = submitted ? input.contact_internal_notes : previous.contact_internal_notes ?? {};
  if (!notes || typeof notes !== 'object' || Array.isArray(notes)) invalid('Проверьте внутренние пометки к контактам.');
  const ids = new Set(contacts.map(contact => contact.id));
  const entries = [];
  for (const [id, value] of Object.entries(notes)) {
    if (!ids.has(id)) {
      if (submitted) invalid('Контакт для внутренней пометки отсутствует в карточке.');
      continue;
    }
    const note = text(value, 'Внутренняя пометка', 2000);
    if (note) entries.push([id, note]);
  }
  return Object.fromEntries(entries);
}

export const documentTypes = { act: 'Акт физических объёмов', ks: 'КС', executive: 'Исполнительная документация', other: 'Другой документ' };
export function displayedRequirements(row) {
  return row.document_requirements ?? null;
}

function employeeId(value) {
  return value == null || value === '' ? null : databaseId(value, 'Ответственный за документ');
}

function documentDate(value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid('Укажите дату «Сдать до».');
  const date = new Date(value + 'T00:00:00Z');
  if (value.startsWith('0000') || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid('Проверьте дату «Сдать до».');
  return value;
}

export function documentRequirements(value, previous = []) {
  const conflict = message => { throw Object.assign(new Error(message), { status: 409 }); };
  if (value !== null && (!Array.isArray(value) || value.length > 50)) invalid('Можно указать не более 50 требований к документам.');
  if ((previous ?? []).some(row => row.status === 'done' && !value?.some(item => item?.id === row.id))) {
    conflict('Сданный документ нельзя удалить из комплекта.');
  }
  if (value === null) return null;
  return unique(value.map(row => {
    record(row, ['id', 'type', 'title', 'applicability', 'status', 'note', 'responsible', 'period', 'responsible_employee_id', 'due_date', 'done_at', 'done_by', 'done_by_name', 'done_due_date', 'cabinet_available', 'document_assignee_eligible', 'signed_file'], 'требование к документу');
    if (!Object.hasOwn(documentTypes, row.type) || !['unknown', 'required', 'not_required'].includes(row.applicability) || !['pending', 'done'].includes(row.status)) invalid('Проверьте применимость и состояние документа.');
    const title = row.type === 'other' ? row.title : row.title ?? documentTypes[row.type];
    const prior = previous?.find(item => item.id === row.id);
    if (row.status === 'done' && prior?.status !== 'done') conflict('Для сдачи документа ответственный должен загрузить подписанный файл.');
    const result = {
      id: identifier(row.id),
      type: row.type,
      title: text(title, 'Название документа', 200, true),
      applicability: row.applicability,
      status: row.status,
      note: text(row.note ?? '', 'Примечание к документу', 2000),
      responsible: text(row.responsible ?? prior?.responsible ?? '', 'Ответственный за документ', 200),
    };
    const assignee = employeeId(Object.hasOwn(row, 'responsible_employee_id') ? row.responsible_employee_id : prior?.responsible_employee_id);
    const due = documentDate(Object.hasOwn(row, 'due_date') ? row.due_date : prior?.due_date);
    if (assignee) result.responsible_employee_id = assignee;
    else if (prior?.responsible_employee_id) result.responsible = '';
    else if (result.responsible && result.responsible !== prior?.responsible) invalid('Выберите ответственного из списка сотрудников.');
    if (due) result.due_date = due;
    if (prior?.status === 'done') {
      if (['status', 'type', 'title'].some(key => result[key] !== prior[key]) ||
          (prior.applicability !== 'unknown' && result.applicability !== prior.applicability) ||
          (prior.responsible_employee_id && result.responsible_employee_id !== prior.responsible_employee_id)) {
        conflict('Сданный документ нельзя заменить или переназначить.');
      }
      for (const key of ['done_at', 'done_by', 'done_by_name', 'done_due_date']) {
        if (Object.hasOwn(prior, key)) result[key] = prior[key];
      }
    }
    return result;
  }));
}

export function contractUpload(input, { signedDocument = false } = {}) {
  record(input, signedDocument ? ['name', 'mime', 'data_base64'] : ['version', 'name', 'mime', 'data_base64'], 'данные файла');
  const name = text(input.name, 'Название файла', 200, true);
  if (/[\x00-\x1f\x7f]/u.test(name) || !name.isWellFormed() || typeof input.data_base64 !== 'string' || input.data_base64.length > Math.ceil(5 * 1024 * 1024 / 3) * 4 || input.data_base64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.data_base64)) invalid('Не удалось прочитать файл.');
  const bytes = Buffer.from(input.data_base64, 'base64');
  if (bytes.toString('base64') !== input.data_base64) invalid('Не удалось прочитать файл.');
  const formats = {
    'application/pdf': { extension: 'pdf', matches: () => bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) },
    'image/jpeg': { extension: 'jpg', matches: () => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
    'image/png': { extension: 'png', matches: () => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  };
  const format = typeof input.mime === 'string' && Object.hasOwn(formats, input.mime) && formats[input.mime];
  if (!format || !bytes.length || bytes.length > 5 * 1024 * 1024 || !format.matches()) invalid('Загрузите PDF, JPG или PNG размером до 5 МБ.');
  return { name, mime: input.mime, bytes, extension: format.extension };
}
