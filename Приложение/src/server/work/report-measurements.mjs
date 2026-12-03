import { createHash, randomUUID } from 'node:crypto';
import { contractUpload } from '../objects/object-information.mjs';
import { id } from '../logistics/warehouse.mjs';

const fail = message => { throw Object.assign(new Error(message), {status:400}); };
const missing = () => { throw Object.assign(new Error('Файл не найден.'),{status:404}); };
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function measurement(value, label, max = 100000) {
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n <= 0 || n > max) fail(`Проверьте поле «${label}».`);
  return n;
}

function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/u.test(value)) fail(`Укажите поле «${label}».`);
  return value.trim();
}

export function siteReportEquipment(db) {
  return db.prepare(`SELECT id,name,serial_number,inventory_number FROM work_equipment
    WHERE btrim(serial_number)<>'' ORDER BY name,serial_number,id`).all();
}

async function fileReference(tx, value, context, kind) {
  const label = kind === 'photo' ? 'фото выполненной работы' : 'размерный чертёж';
  if (!uuid.test(value?.id || '')) fail('Приложите ' + label + '.');
  const row = await tx.prepare(`UPDATE work_report_files SET submitted=true
    WHERE id=? AND employee_id=? AND object_id=? AND practice=? RETURNING id,name,mime`)
    .get(value.id,context.employeeId,context.objectId,Boolean(context.practice));
  if (!row || (kind === 'photo' && !row.mime.startsWith('image/'))) fail('Приложите ' + label + ' к этой работе.');
  return row;
}

export async function reportMeasurements(tx, raw, work, context) {
  const details = {material:requiredText(raw.material,'Материал конструкции',120)};
  const serial = requiredText(raw.equipment_serial,'Серийный номер машины',200);
  details.equipment_serial = serial;
  const previous = context.previousDetails;
  if (previous?.equipment_serial === serial && (!raw.equipment_id || String(previous.equipment_id) === String(raw.equipment_id))) {
    if (previous.equipment_id) Object.assign(details,{equipment_id:previous.equipment_id,equipment_name:previous.equipment_name});
  } else {
    const machines = await siteReportEquipment(tx);
    const matched = machines.filter(machine => machine.serial_number === serial);
    if (matched.length > 1 && !raw.equipment_id) fail('В парке несколько машин с таким серийным номером. Выберите машину по инвентарному номеру.');
    const machine = raw.equipment_id ? matched.find(row => String(row.id) === String(raw.equipment_id)) :
      matched.length === 1 ? matched[0] : null;
    if (raw.equipment_id && !machine) fail('Выберите фактически использованную машину или введите её серийный номер.');
    if (machine) Object.assign(details,{equipment_id:machine.id,equipment_name:machine.name});
  }
  const drilling = work.shape === 'round' || ['combined','drilling'].includes(raw.execution_method) && work.shape !== 'linear';
  const cutting = work.shape === 'linear' || ['combined','cutting'].includes(raw.execution_method) && work.shape !== 'round';
  if (drilling) details.depth_mm = measurement(raw.depth_mm,'Глубина сверления, мм');
  if (cutting) {
    if (!Array.isArray(raw.cut_lengths_mm) || !raw.cut_lengths_mm.length || raw.cut_lengths_mm.length > 1000) fail('Укажите длину каждого реза в миллиметрах (до 1000 резов).');
    details.cut_lengths_mm = raw.cut_lengths_mm.map(n => measurement(n,'Длина реза, мм',1000000));
    details.total_cut_length_mm = details.cut_lengths_mm.reduce((sum,n) => sum + n,0);
    if (work.shape === 'linear' && Number(raw.quantity) !== details.cut_lengths_mm.length) fail('Количество резов должно совпадать с числом указанных длин.');
  }
  if (work.code === 'opening_enlargement') {
    details.initial_width_mm = measurement(raw.initial_width_mm,'Исходная ширина',5000);
    details.initial_height_mm = measurement(raw.initial_height_mm,'Исходная высота',5000);
    if (Number(raw.width_mm) < details.initial_width_mm || Number(raw.height_mm) < details.initial_height_mm ||
        Number(raw.width_mm) === details.initial_width_mm && Number(raw.height_mm) === details.initial_height_mm) fail('При расширении укажите увеличенные размеры проёма.');
  }
  if (cutting || work.code === 'opening_enlargement') details.photo = await fileReference(tx,raw.photo,context,'photo');
  if (['opening_enlargement','nonstandard_opening'].includes(work.code)) details.drawing = await fileReference(tx,raw.drawing,context,'drawing');
  return details;
}

export async function uploadReportFile(tx, actor, input, practiceEnabled, sites) {
  const objectId = id(input?.object_id,'Объект');
  if (typeof input.practice !== 'boolean' || input.practice && !practiceEnabled) fail('Учебная загрузка недоступна.');
  const site = await sites.employeeSite(tx,objectId,{lock:true});
  const ownVisit = !site && !input.practice && await tx.prepare('SELECT 1 FROM work_day_arrivals WHERE object_id=? AND employee_id=? LIMIT 1').get(objectId,actor.employee_id);
  if (!site && !ownVisit) fail('Площадка для отчёта недоступна.');
  let file;
  try { file = contractUpload({name:input.name,mime:input.mime,data_base64:input.data_base64}); }
  catch { fail('Выберите файл JPG, PNG или PDF до 5 МБ.'); }
  const digest = createHash('sha256').update(file.bytes).digest('hex');
  await tx.prepare("DELETE FROM work_report_files WHERE employee_id=? AND NOT submitted AND created_at<now()-interval '30 days'").run(actor.employee_id);
  return tx.prepare(`INSERT INTO work_report_files(id,employee_id,object_id,practice,name,mime,bytes,digest) VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(employee_id,object_id,practice,name,digest) DO UPDATE SET created_at=now() RETURNING id,name,mime`)
    .get(randomUUID(),actor.employee_id,objectId,input.practice,file.name,file.mime,file.bytes,digest);
}

export async function readReportFile(db, actor, fileId, practiceEnabled) {
  if (!uuid.test(fileId)) missing();
  const readsObjects = actor.permissions.includes('view_objects') && actor.permissions.includes('view_work_reports');
  const readsDay = actor.permissions.includes('manage_assignments') && actor.permissions.includes('view_work_reports');
  const row = await db.prepare(`SELECT name,mime,bytes FROM work_report_files WHERE id=? AND
    (NOT practice OR ?) AND ((employee_id=? AND ?) OR (submitted AND ((NOT practice AND ?) OR (practice AND ?))))`)
    .get(fileId,practiceEnabled,actor.employee_id,actor.permissions.includes('employee_cabinet'),readsObjects || readsDay,readsObjects);
  if (!row) missing();
  return {name:row.name,mime:row.mime,data_base64:row.bytes.toString('base64')};
}
