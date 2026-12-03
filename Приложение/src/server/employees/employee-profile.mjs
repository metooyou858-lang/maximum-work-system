import { normalizeContactPhone } from '../../../public/manager/shared/phone.js';

const profileColumns = 'full_name, position, email, phone, birth_date, clothing_size, shoe_size, callsign';
const ownEmployeeId = '(SELECT employee_id FROM users WHERE id=?)';
const editableFields = ['full_name', 'birth_date', 'callsign', 'phone', 'email', 'clothing_size', 'shoe_size'];
const workCalendar = new Intl.DateTimeFormat('en-CA', { timeZone:'Asia/Vladivostok' });
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

export function readEmployeeProfile(db, userId) {
  return db.prepare(`SELECT ${profileColumns} FROM work_employees WHERE id=${ownEmployeeId}`).get(userId);
}

function profileValue(field, raw) {
  if (typeof raw !== 'string' || !raw.isWellFormed() || /[\x00-\x1f\x7f]/u.test(raw)) {
    fail(400, 'Проверьте значение поля профиля.');
  }
  const value = raw.trim();
  if (field === 'full_name' && (!value || value.length > 200)) fail(400, 'Укажите ФИО длиной до 200 символов.');
  if (field === 'birth_date') {
    const timestamp = Date.parse(`${value}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0,10) !== value || value > workCalendar.format(new Date())) {
      fail(400, 'Укажите существующую дату рождения не позднее сегодняшнего дня.');
    }
  }
  if (field === 'callsign' && value.length > 40) fail(400, 'Позывной может содержать до 40 символов.');
  if (field === 'phone') {
    try {
      const phone = value.length <= 32 && normalizeContactPhone(value);
      if (phone) return phone;
    } catch { /* Use the validation message for the employee's own phone. */ }
    fail(400, 'Укажите полный номер телефона.');
  }
  if (field === 'email' && (value.length > 200 || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(value))) {
    fail(400, 'Укажите личный email в обычном формате.');
  }
  if (field === 'clothing_size' && !/^(?:4[02468]|5[02468]|6[02])$/.test(value)) {
    fail(400, 'Выберите размер одежды из списка.');
  }
  if (field === 'shoe_size' && !/^(?:3[5-9]|4[0-7])$/.test(value)) {
    fail(400, 'Выберите размер обуви из списка.');
  }
  return value;
}

export async function updateEmployeeProfile(tx, userId, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, 'Проверьте поля профиля.');
  const fields = Object.keys(input);
  if (!fields.length || fields.some(field => !editableFields.includes(field))) fail(400, 'Укажите только изменяемые поля профиля.');
  const values = fields.map(field => profileValue(field, input[field]));
  const now = new Date().toISOString();
  let record;
  try {
    record = await tx.prepare(`UPDATE work_employees SET ${fields.map(field => `${field}=?`).join(', ')}, updated_at=?
      WHERE id=${ownEmployeeId} RETURNING id, ${profileColumns}`).get(...values, now, userId);
  } catch (error) {
    if (error.code === '23505') fail(409, 'Не удалось сохранить эту почту. Проверьте адрес.');
    throw error;
  }
  if (!record) fail(404, 'Карточка сотрудника не найдена.');
  const { id, ...profile } = record;
  await tx.prepare(`INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details)
    VALUES(?,'update_own_profile',?,'employee',?,?)`).run(userId, now, id, JSON.stringify({ fields }));
  return profile;
}
