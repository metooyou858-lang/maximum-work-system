import { revisionHistory, returnControl } from '../reports/report-revision.js';
import { managerPlan } from '../employee/employee-work-plan.js';
import { problemList } from '../employee/employee-visit-events.js';
import { canDownloadObjectDocuments, canSubmitObjectDocuments, canViewField } from '../shared/access-policy.js';
import { maskContactPhone, normalizeContactPhone } from '../shared/phone.js';
import { submittedConsumables } from '../warehouse/warehouse-view.js';
import { measurementSummary, measurementFiles } from '../reports/report-measurements.js';
import { allowedDocumentAction, canEditObjectDraftField, closedObjectDraftFields, contactLevelNames, objectEditSectionFields } from './object-form.js';
import { paymentFieldLabels, paymentFields, paymentImportMarkup } from './object-payment-import.js';
import { submissionControl, signedFileControl } from '../shared/document-submission.js';
import { documentTasksPanel } from '../employee/employee-cabinet.js';

const fieldLabels = {
  name: 'Рабочее название', description: 'Заметка по заявке', contractor_name: 'Заказчик',
  official_name: 'Название по договору', contract_number: 'Номер договора', contract_details: 'Прежние сведения о договоре',
  contact_details: 'Прежние сведения о контактах', price_details: 'Прежняя запись о стоимости', address: 'Место работ',
  contact_name: 'Контакт от заказчика', contact_phone: 'Телефон контакта',
  ...paymentFieldLabels,
};

const sectionTitles = {
  information: 'Основные сведения', contacts: 'Контакты заказчика', contract: 'Договор',
  location: 'Место работ', payment: 'Реквизиты оплаты', handover: 'Документы для сдачи объекта',
};

const documentTypes = { act: 'Акт физических объёмов', ks: 'КС', executive: 'Исполнительная документация', other: 'Другой документ' };
const applicabilityLabels = { unknown: 'Не определено', required: 'Требуется', not_required: 'Не требуется' };
const controlIcon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="${name === 'plus' ? 'M12 5v14M5 12h14' : 'm6 6 12 12M18 6 6 18'}"/></svg>`;
const rowKey = value => String(value).replace(/[^a-zA-Z0-9_-]/g, '_');
const options = (values, selected, escapeHtml) => Object.entries(values).map(([value, label]) => `<option value="${escapeHtml(value)}"${value === selected ? ' selected' : ''}>${escapeHtml(label)}</option>`).join('');

function contactHierarchyFields(contact, prefix, escapeHtml, levels) {
  const selected = contact.level_id || (contact.level ? 'legacy' : '');
  const choices = [{ id: '', name: 'Без уровня' }, ...levels];
  if (selected && !choices.some(level => level.id === selected)) {
    choices.push({ id: selected, name: contact.level_name || (contact.level ? `Уровень ${contact.level}` : 'Прежний уровень') });
  }
  const options = choices.map(({ id, name }) => `<option value="${escapeHtml(id)}"${id === selected ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('');
  const legacy = selected === 'legacy' ? ` data-legacy-level="${escapeHtml(contact.level)}" data-legacy-name="${escapeHtml(contact.level_name || '')}"` : '';
  return `<div class="control"><label for="${prefix}-level">Уровень</label><select id="${prefix}-level" data-contact-field="level_id"${legacy}>${options}</select></div>
    <div class="control object-edit-wide"><label for="${prefix}-call-note">Когда звонить</label><textarea id="${prefix}-call-note" data-contact-field="call_note" rows="2" maxlength="400">${escapeHtml(contact.call_note ?? '')}</textarea></div>`;
}

export function contactInternalNote(id, item, permissions, escapeHtml, editing) {
  if (!id || !canViewField(permissions, 'contact_internal_notes')) return '';
  const notes = item.contact_internal_notes || {};
  const value = Object.hasOwn(notes, id) ? notes[id] : '';
  if (!editing || !canEditObjectDraftField(permissions, 'contact_internal_notes', item)) {
    return value ? `<p class="object-contact-note"><strong>Внутренняя пометка</strong> · ${escapeHtml(value)}</p>` : '';
  }
  const inputId = `contact-internal-note-${escapeHtml(id)}`;
  const conflicts = item._conflicts?.contact_internal_notes || {};
  const hasConflict = Object.hasOwn(conflicts, id);
  return `<div class="control object-edit-wide"><label for="${inputId}">Внутренняя пометка</label><textarea id="${inputId}" data-contact-internal-note="${escapeHtml(id)}" rows="2" maxlength="2000"${hasConflict ? ` aria-describedby="${inputId}-conflict"` : ''}>${escapeHtml(value)}</textarea>${hasConflict ? `<p class="field-conflict" id="${inputId}-conflict">Сейчас сохранено: <span>${escapeHtml(conflicts[id] || 'Пометка пуста')}</span>. Проверьте свой вариант перед сохранением.</p>` : ''}</div>`;
}

export function objectContactEditorRow(contact, key, escapeHtml, contactLevels = [], internalNote = '') {
  const prefix = `object-contact-${rowKey(key)}`;
  const text = (field, label, max) => `<div class="control"><label for="${prefix}-${field}">${label}</label><input id="${prefix}-${field}" data-contact-field="${field}"${field === 'phone' ? ' type="tel" inputmode="tel" autocomplete="tel" placeholder="+7 (999) 999-99-99" pattern="\\+7 \\([0-9]{3}\\) [0-9]{3}-[0-9]{2}-[0-9]{2}" title="Телефон полностью: +7 (999) 999-99-99"' : ` maxlength="${max}"`} value="${escapeHtml(field === 'phone' ? maskContactPhone(contact[field]) : contact[field] ?? '')}"></div>`;
  return `<div class="object-contact-editor" data-object-contact-row data-contact-id="${escapeHtml(contact.id ?? '')}"><div class="object-contact-editor-heading"><p>Дополнительный контакт</p><button type="button" class="object-inline-icon" data-remove-object-contact data-contact-id="${escapeHtml(contact.id ?? '')}" aria-label="Удалить дополнительный контакт" data-tip="Удалить контакт">${controlIcon('close')}</button></div>${text('position', 'Должность', 200)}${text('name', 'ФИО', 200)}${text('phone', 'Телефон', 32)}${contactHierarchyFields(contact, prefix, escapeHtml, contactLevels)}<label class="object-checkbox" for="${prefix}-show"><input id="${prefix}-show" type="checkbox" data-contact-field="show_to_workers"${contact.show_to_workers ? ' checked' : ''}><span>Показывать назначенному рабочему</span></label>${internalNote}</div>`;
}

function documentAssigneeSelect(requirement, prefix, employees, escapeHtml) {
  const assignedId = String(requirement.responsible_employee_id ?? '');
  const choices = employees.map(person => {
    const id = String(person.id);
    const label = [person.full_name, person.position, '№ ' + id, person.cabinet_available === false ? 'Ожидает активации кабинета' : ''].filter(Boolean).join(' · ');
    return `<option value="${escapeHtml(id)}"${id === assignedId ? ' selected' : ''}>${escapeHtml(label)}</option>`;
  });
  let previous = '', previousName = '';
  if (assignedId && !employees.some(person => String(person.id) === assignedId)) {
    previousName = requirement.responsible || 'Сотрудник № ' + assignedId;
    previous = `<option value="${escapeHtml(assignedId)}" selected disabled hidden>Выберите ответственного</option>`;
  } else if (!assignedId && requirement.responsible) {
    previousName = requirement.responsible;
    previous = `<option value="legacy" data-previous-name="${escapeHtml(previousName)}" selected disabled hidden>Выберите ответственного</option>`;
  }
  const history = previous ? `<small id="${prefix}-previous" class="field-note">Прежняя запись: ${escapeHtml(previousName)}</small>` : '';
  return `<div class="control"><label for="${prefix}-responsible">Ответственный</label><select id="${prefix}-responsible" data-document-field="responsible_employee_id"${previous ? ` aria-describedby="${prefix}-previous"` : ''}>${previous}<option value="">Без ответственного</option>${choices.join('')}</select>${history}</div>`;
}

function documentEditorList(requirements, employees, escapeHtml) {
  const rows = requirements ?? [];
  if (!rows.length) {
    const confirmed = Array.isArray(requirements);
    return `<div class="document-editor-empty"><p>${confirmed ? 'Документы не требуются.' : 'Комплект не определён.'}</p>
      <button type="button" data-document-action="empty">${confirmed ? 'Изменить решение' : 'Указать, что документы не требуются'}</button></div>`;
  }
  const displayOrder = [...rows.filter(row => row.status !== 'done'),...rows.filter(row => row.status === 'done')];
  return `<ul id="object-document-requirements" class="document-editor-list">${displayOrder.map(row => {
    const title = row.title || documentTypes[row.type] || 'Документ';
    const person = employees.find(item => String(item.id) === String(row.responsible_employee_id));
    const completed = row.status === 'done';
    const assignable = !completed || (!row.responsible_employee_id && !row.signed_file);
    const assignmentLabel = row.responsible_employee_id ? 'Переназначить' : 'Назначить';
    let assignee = 'Ответственный не назначен';
    if (completed && row.responsible) assignee = 'Ответственный: ' + row.responsible;
    else if (person) assignee = 'Ответственный: ' + person.full_name + (person.cabinet_available === false ? ' · Ожидает активации кабинета' : '');
    else if (row.responsible_employee_id) assignee = 'Ответственный не назначен · Требуется переназначение';
    const state = row.applicability === 'required' ? '' : applicabilityLabels[row.applicability];
    const deadline = row.due_date ? 'Сдать до ' + documentDate(row.due_date) : 'Срок не указан';
    const submittedDay = row.done_at ? 'Сдан ' + documentDate(localDocumentDay.format(new Date(row.done_at))) : 'Сдан';
    const timing = completed ? [submittedDay,row.done_by_name] : [state,deadline];
    const repeatedAuthor = completed && row.done_at && row.done_by_name && row.done_by_name === (row.responsible || person?.full_name);
    const editLabel = completed && row.applicability !== 'unknown' ? 'Срок и примечание' : 'Редактировать';
    const button = (mode, label) => `<button type="button" data-document-action="${mode}" aria-label="${escapeHtml(label + ' · ' + title)}">${label}</button>`;
    return `<li data-document-requirement-row data-requirement-id="${escapeHtml(row.id)}"${completed ? ' data-submitted-document' : ''}>
      <div class="document-row-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(timing.filter(Boolean).join(' · '))}</span>${repeatedAuthor ? '' : `<span>${escapeHtml(assignee)}</span>`}</div>
      <div class="document-row-actions">${button('edit',editLabel)}${assignable ? button('assign',assignmentLabel) : ''}</div></li>`;
  }).join('')}</ul>`;
}

export function objectDocumentRequirementEditorRow(requirement, key, escapeHtml, documentAssignees = [], mode = 'edit') {
  const prefix = `object-document-${rowKey(key)}`;
  const title = requirement.title || documentTypes[requirement.type] || 'Документ';
  const submitted = requirement.status === 'done';
  const assign = mode === 'add' || mode === 'assign';
  const canAssign = !submitted || (!requirement.signed_file && !requirement.responsible_employee_id);
  const assignee = assign && canAssign ? documentAssigneeSelect(requirement, prefix, documentAssignees, escapeHtml) : '';
  const catalogNote = assignee && !documentAssignees.length ? '<p class="field-note object-edit-wide">Нет сотрудников с правом «Сдавать документы по объектам». Право можно выдать в настройках доступа.</p>' : '';
  let fields = '';
  if (mode !== 'assign') {
    const type = requirement.type || 'other';
    const typeField = mode === 'add'
      ? `<div class="control object-edit-wide"><label for="object-document-type">Вид документа</label><select id="object-document-type" data-document-field="type">${options(documentTypes,type,escapeHtml)}</select></div>`
      : `<input type="hidden" data-document-field="type" value="${escapeHtml(type)}">`;
    const textTitle = !submitted && (type === 'other' || mode === 'add')
      ? `<div class="control object-edit-wide" data-document-title${type === 'other' ? '' : ' hidden'}><label for="${prefix}-title">Название документа</label><input id="${prefix}-title" data-document-field="title" maxlength="200" required${type === 'other' ? '' : ' disabled'} value="${escapeHtml(type === 'other' ? requirement.title ?? '' : title)}"></div>`
      : `<input type="hidden" data-document-field="title" value="${escapeHtml(title)}">`;
    const applicability = requirement.applicability === 'unknown' || (!submitted && requirement.applicability !== 'required')
      ? `<div class="control"><label for="${prefix}-applicability">Для этого объекта</label><select id="${prefix}-applicability" data-document-field="applicability">${options(applicabilityLabels, requirement.applicability || 'unknown', escapeHtml)}</select></div>`
      : `<input type="hidden" data-document-field="applicability" value="${escapeHtml(requirement.applicability)}">`;
    fields = `${typeField}${textTitle}${applicability}
      <div class="control"><label for="${prefix}-due">Сдать до</label><input type="date" id="${prefix}-due" data-document-field="due_date" value="${escapeHtml(requirement.due_date ?? '')}"></div>
      ${assignee}<div class="control object-edit-wide"><label for="${prefix}-note">Примечание</label><textarea id="${prefix}-note" data-document-field="note" maxlength="2000" rows="2">${escapeHtml(requirement.note ?? '')}</textarea></div>`;
  }
  const facts = submitted ? `<p class="document-editor-facts">${escapeHtml([documentTiming(requirement) || 'Сдан',requirement.signed_file?.name || 'Файл не прикреплён'].join(' · '))}</p>` : '';
  return `<div class="object-document-editor document-editor-detail" data-document-requirement-row data-requirement-id="${escapeHtml(requirement.id ?? '')}"${submitted ? ' data-submitted-document' : ''}>
    ${mode === 'add' ? '' : `<div class="object-edit-wide"><h3>${escapeHtml(title)}</h3>${facts}</div>`}
    ${mode === 'assign' ? assignee : fields}${catalogNote}
    ${mode === 'edit' && !submitted ? '<div class="object-edit-wide"><button type="button" data-remove-document-requirement>Убрать из комплекта</button></div>' : ''}
  </div>`;
}

function contractFile(attachment, escapeHtml, { compact = false } = {}) {
  const size = Number(attachment.size);
  const sizeText = Number.isFinite(size) && size >= 0 ? ` · ${size < 1024 * 1024 ? `${Math.ceil(size / 1024)} КБ` : `${(size / (1024 * 1024)).toFixed(1)} МБ`}` : '';
  if (compact) return `<div class="object-contract-file is-compact"><button type="button" class="object-contract-download object-contract-file-link" data-contract-download data-file-id="${escapeHtml(attachment.id ?? '')}" aria-label="Скачать договор: ${escapeHtml(attachment.name || 'Договор')}">${escapeHtml(attachment.name || 'Договор')}</button>${sizeText ? `<span class="object-contract-file-size">${sizeText.slice(3)}</span>` : ''}</div>`;
  return `<div class="object-contract-file"><div><p>${escapeHtml(attachment.name || 'Договор')}</p><span>${escapeHtml(attachment.mime || '')}${sizeText}</span></div><button type="button" class="object-contract-download" data-contract-download data-file-id="${escapeHtml(attachment.id ?? '')}">Скачать</button></div>`;
}

function contactPhone(phone, escapeHtml, card) {
  if (!String(phone ?? '').trim()) return '';
  try {
    const number = normalizeContactPhone(phone);
    const label = escapeHtml(maskContactPhone(number));
    if (!card) return `<a class="object-contact-phone" href="tel:${number}">${label}</a>`;
    return `<span class="object-contact-dial"><span data-contact-number>${label}</span>
      <a class="object-contact-phone" href="tel:${number}" aria-label="Позвонить по номеру ${label}" title="Позвонить"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 3h3l2 5-2.5 1.8a15 15 0 0 0 6.7 6.7L16 14l5 2v3a2 2 0 0 1-2.2 2A19 19 0 0 1 3 5.2 2 2 0 0 1 5 3Z"/></svg></a></span>`;
  } catch {
    return `<span class="object-contact-phone-legacy">${escapeHtml(phone)}</span>`;
  }
}

function contactRows(contacts, escapeHtml, card, renderNote, labelledBy = '') {
  const rows = contacts.map(contact => {
    const position = contact.position ? `<span>${escapeHtml(contact.position)}</span>` : '';
    const phone = contactPhone(contact.phone, escapeHtml, card);
    const meta = card && (position || phone) ? `<div class="object-contact-meta">${position}${phone}</div>` : position;
    return `<li>
      <div class="object-contact-copy">
        <div class="object-contact-identity"><strong>${escapeHtml(contact.name || 'Контакт без имени')}</strong>${meta}</div>
        ${contact.call_note ? `<p class="object-contact-note">${escapeHtml(contact.call_note)}</p>` : ''}
        ${renderNote(contact.id)}
      </div>
      ${card ? '' : phone}
    </li>`;
  });
  return `<ul class="object-contact-list"${labelledBy ? ` aria-labelledby="${labelledBy}"` : ''}>${rows.join('')}</ul>`;
}

function contactList(contacts, escapeHtml, { compact = false, empty = 'Дополнительных контактов нет.', renderNote } = {}) {
  if (!contacts.length) return `<p class="object-placeholder">${escapeHtml(empty)}</p>`;
  const groups = new Map();
  const legacyNames = contactLevelNames(contacts);
  for (const contact of contacts) {
    const name = contact.level_name || (!contact.level_id && legacyNames.get(contact.level)) || '';
    const key = contact.level_id || JSON.stringify([contact.level || null, name]);
    if (!groups.has(key)) groups.set(key, { linked: Boolean(contact.level_id), level: contact.level, name, members: [] });
    groups.get(key).members.push(contact);
  }
  const ordered = [...groups.values()].sort((a, b) => Number(b.linked) - Number(a.linked) || (a.level ?? Infinity) - (b.level ?? Infinity));
  const sections = ordered.map(({ linked, level, name, members }) => {
    let title = groups.size > 1 ? 'Без уровня' : '';
    if (level) title = linked && name ? name : [`Уровень ${level}`, name].filter(Boolean).join(' — ');
    if (level) members.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'ru'));
    return { title, members };
  });
  const renderGroup = (title, members, headingId = '') => {
    const rows = contactRows(members, escapeHtml, compact, renderNote);
    return title ? `<section class="object-contact-group"><h4${headingId ? ` id="${headingId}"` : ''}>${escapeHtml(title)}</h4>${rows}</section>` : rows;
  };
  const previewSize = 2;
  if (!compact || contacts.length <= previewSize) return sections.map(({ title, members }) => renderGroup(title, members)).join('');
  const preview = [];
  const remaining = [];
  let slots = previewSize;
  for (const { title, members } of sections) {
    const visible = members.slice(0, slots);
    const hidden = members.slice(slots);
    const headingId = title && visible.length && hidden.length ? 'object-contact-split-level' : '';
    if (visible.length) preview.push(renderGroup(title, visible, headingId));
    if (hidden.length) remaining.push(visible.length ? contactRows(hidden, escapeHtml, compact, renderNote, headingId) : renderGroup(title, hidden));
    slots -= visible.length;
  }
  const count = contacts.length - previewSize;
  const noun = { one: 'контакт', few: 'контакта', many: 'контактов' }[new Intl.PluralRules('ru').select(count)];
  return `${preview.join('')}<details class="object-contact-others"><summary><span class="object-contact-expand">Ещё ${count} ${noun}</span><span class="object-contact-collapse">Свернуть список</span></summary>${remaining.join('')}</details>`;
}

const contactAudience = value => value ? 'Доступен назначенному рабочему' : 'Для сотрудников с доступом к контактам';
const contactLevelLabel = contact => contact.level ? [`Уровень ${contact.level}`, contact.level_name].filter(Boolean).join(' · ') : '';
function contactDescription(contact, includeAudience = true) {
  return [contact.name, contact.position, maskContactPhone(contact.phone), contactLevelLabel(contact), contact.call_note && `Когда звонить: ${contact.call_note}`,
    includeAudience && Object.hasOwn(contact, 'show_to_workers') ? contactAudience(contact.show_to_workers) : ''].filter(Boolean).join(' · ');
}

function contactsForHistory(contacts) {
  const names = contactLevelNames(contacts);
  return contacts.map(contact => {
    if (contact.level_id) return contact;
    const levelName = names.get(Number(contact.level));
    return levelName && !contact.level_name ? { ...contact, level_name: levelName } : contact;
  });
}

function contactHistoryChanges(snapshot, item) {
  const current = contactsForHistory(Array.isArray(item.customer_contacts) ? item.customer_contacts : []);
  const attributes = { name: 'ФИО', position: 'Должность', phone: 'Телефон', level: 'Уровень', level_name: 'Название уровня', call_note: 'Когда звонить', show_to_workers: 'Видимость' };
  const value = (contact, field) => field === 'show_to_workers' ? contactAudience(contact[field]) : field === 'phone' ? maskContactPhone(contact[field]) : String(contact[field] ?? '').trim();
  const meaningful = (contact, field) => field === 'show_to_workers' ? contact[field] === true : Boolean(String(contact[field] ?? '').trim());
  const changes = [];
  if (!Array.isArray(snapshot.customer_contacts)) {
    // Legacy scalar fields already cover the primary name and phone, but not its new attributes.
    if (current[0]) for (const field of ['position', 'level', 'level_name', 'call_note', 'show_to_workers']) {
      if (meaningful(current[0], field)) changes.push({ label: `Основной контакт · ${attributes[field]}`, before: null, current: value(current[0], field) });
    }
    current.slice(1).forEach((contact, index) => changes.push({ label: `Дополнительный контакт ${index + 1}`, before: null, current: contactDescription(contact) }));
    return changes;
  }
  const saved = contactsForHistory(snapshot.customer_contacts);
  const key = (contact, index) => contact.id ? `id:${contact.id}` : `position:${index}`;
  const previous = new Map(saved.map((contact, index) => [key(contact, index), { contact, index }]));
  const next = new Map(current.map((contact, index) => [key(contact, index), { contact, index }]));
  if (saved[0] && current[0] && key(saved[0], 0) !== key(current[0], 0)) changes.push({ label: 'Основной контакт', before: String(saved[0].name || 'Без имени'), current: String(current[0].name || 'Без имени') });
  for (const [id, entry] of next) {
    const before = previous.get(id)?.contact;
    const label = entry.index === 0 ? 'Основной контакт' : `Дополнительный контакт ${entry.index}`;
    if (!before) {
      changes.push({ label, before: 'Не было в сохранённом списке', current: contactDescription(entry.contact) });
      continue;
    }
    for (const field of Object.keys(attributes)) {
      if (before.level_id && before.level_id === entry.contact.level_id && ['level', 'level_name'].includes(field)) continue;
      const recorded = Object.hasOwn(before, field);
      if (!recorded && !meaningful(entry.contact, field)) continue;
      changes.push({ label: `${label} · ${attributes[field]}`, before: recorded ? value(before, field) : null, current: value(entry.contact, field) });
    }
  }
  for (const [id, entry] of previous) if (!next.has(id)) changes.push({ label: entry.index === 0 ? 'Основной контакт' : `Дополнительный контакт ${entry.index}`, before: contactDescription(entry.contact), current: 'Удалён из текущего списка' });
  return changes;
}

function documentRequirementSummary(requirements) {
  if (requirements == null) return 'Комплект не определён';
  if (!requirements.length) return 'Документы не требуются';
  return requirements.map(requirement => [
    requirement.title || documentTypes[requirement.type] || 'Документ',
    applicabilityLabels[requirement.applicability] || applicabilityLabels.unknown,
    requirement.applicability === 'required' ? requirement.status === 'done' ? 'Выполнено' : 'Не выполнено' : '',
    requirement.responsible_employee_id ? `Ответственный: ${requirement.responsible || 'Сотрудник'} · № ${requirement.responsible_employee_id}` : requirement.responsible ? `Ответственный: ${requirement.responsible}` : '',
    requirement.due_date ? `Сдать до ${documentDate(requirement.due_date)}` : '',
    requirement.note ? `Примечание: ${requirement.note}` : '',
  ].filter(Boolean).join(' · ')).join('\n');
}

function documentHistorySummary(requirements) {
  const originalTypes = ['act', 'ks', 'executive'];
  // Старый сервер записывал эти три строки в снимок даже при пустом комплекте.
  const originalDefaults = requirements?.length === originalTypes.length
    && originalTypes.every(type => requirements.some(row =>
      row.id === type && row.type === type && row.title === documentTypes[type]
      && row.applicability === 'unknown' && row.status === 'pending'
      && row.responsible === '' && row.note === '' && !row.due_date && !row.responsible_employee_id));
  return documentRequirementSummary(originalDefaults ? null : requirements);
}

const localDocumentDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Vladivostok', year: 'numeric', month: '2-digit', day: '2-digit' });
const documentDate = iso => iso.split('-').reverse().join('.');

function documentDates(row) {
  const done = row.status === 'done';
  const due = done && row.done_at ? row.done_due_date : row.due_date;
  const day = row.done_at && localDocumentDay.format(new Date(row.done_at));
  const compare = done ? day : localDocumentDay.format(new Date());
  const daysLate = due && compare && compare > due ? (Date.parse(compare) - Date.parse(due)) / 86400000 : 0;
  return { due, day, daysLate };
}

function documentTiming(row) {
  const { due, day, daysLate } = documentDates(row);
  const info = [];
  if (due) info.push(`Сдать до ${documentDate(due)}`);
  else if (row.status !== 'done') info.push('Срок не указан');
  if (row.status === 'done' && day) info.push(`Сдан ${documentDate(day)}${row.done_by_name ? ' · ' + row.done_by_name : ''}`);
  if (daysLate) info.push(`Просрочка ${daysLate} дн.`);
  return info.join(' · ');
}

export function documentChangeLabel({title, before, after}) {
  if (!after) return `Документ убран из комплекта · ${title}`;
  const changes = [title];
  if (!before) changes.push('Добавлен в комплект');
  if (before?.responsible !== after.responsible || before?.responsible_employee_id !== after.responsible_employee_id) {
    const assignee = row => row?.responsible_employee_id ? `${row.responsible || 'Сотрудник'} · № ${row.responsible_employee_id}` : row?.responsible || 'Не назначен';
    changes.push(before ? `Ответственный: ${assignee(before)} → ${assignee(after)}` : `Ответственный: ${assignee(after)}`);
  }
  if (before?.due_date !== after.due_date && (before?.due_date || after.due_date)) {
    const deadline = row => row?.due_date ? documentDate(row.due_date) : 'Без срока';
    changes.push(before ? `Срок: ${deadline(before)} → ${deadline(after)}` : `Сдать до ${deadline(after)}`);
  }
  if (after.status === 'done' && before?.status !== 'done') changes.push(documentTiming(after) || 'Отмечена сдача');
  if (before && after.applicability && before.applicability !== after.applicability) changes.push(applicabilityLabels[after.applicability]);
  if (after.signed_file && after.signed_file.id !== before?.signed_file?.id) changes.push(`Прикреплён файл: ${after.signed_file.name}`);
  if (before?.status === 'done' && after.status === 'pending') changes.push('Возвращён в работу');
  return changes.join(' · ');
}

function documentRequirementList(requirements, escapeHtml, object, employeeId, canDownload = false) {
  if (requirements == null) return '<p class="object-placeholder">Комплект не определён.</p>';
  const selected = requirements.filter(row => row.applicability === 'required');
  const unknown = requirements.filter(row => row.applicability === 'unknown');
  if (!selected.length && !unknown.length) return '<p class="object-placeholder">Документы не требуются.</p>';
  const pending = selected.filter(row => row.status !== 'done');
  const done = selected.filter(row => row.status === 'done');
  const title = row => escapeHtml(row.title || documentTypes[row.type] || 'Документ');
  const group = (label, rows, contents) => rows.length ? `<div class="handover-group">
    <h3 class="handover-group-title">${label}</h3>
    <ul class="object-document-list">${rows.map(contents).join('')}</ul></div>` : '';
  const upload = row => {
    const allowed = object?.stage === 'work_completed' && !object.closed_at && !row.signed_file && row.document_assignee_eligible !== false
      && employeeId != null && row.responsible_employee_id != null && String(employeeId) === String(row.responsible_employee_id);
    return allowed ? submissionControl(object.id, row.id) : '';
  };
  const date = iso => `<time datetime="${escapeHtml(iso)}">${escapeHtml(documentDate(iso))}</time>`;
  const awaiting = group('Ожидают сдачи', pending, row => {
    const { due, daysLate } = documentDates(row);
    const assigned = row.responsible_employee_id && row.document_assignee_eligible !== false;
    const person = assigned ? escapeHtml(row.responsible || 'Сотрудник') + ' № ' + escapeHtml(row.responsible_employee_id) : 'Не назначен';
    return `<li class="handover-pending"><strong class="handover-name">${title(row)}</strong>
      <dl class="handover-facts"><div><dt>Ответственный</dt><dd>${person}${assigned && row.cabinet_available === false ? ' (ожидает активации)' : ''}</dd></div>
      <div><dt>Сдать до</dt><dd>${due ? date(due) : 'Срок не указан'}${daysLate ? `<span class="handover-late">Просрочка ${daysLate} дн.</span>` : ''}</dd></div></dl>
      ${row.note ? `<details class="handover-note"><summary>Примечание</summary><p>${escapeHtml(row.note)}</p></details>` : ''}${upload(row)}</li>`;
  });
  const submitted = group('Сдано', done, row => {
    const { due, day, daysLate } = documentDates(row);
    const file = row.signed_file;
    return `<li class="handover-signed${file ? ' object-document-with-file' : ''}">
      <details class="handover-receipt"><summary><span><strong class="handover-name">${title(row)}</strong>
      <span class="handover-file-name">${file ? escapeHtml(file.name || 'Файл сохранён') : 'Файл не прикреплён'}</span></span></summary>
      <dl class="handover-facts"><div><dt>Сдал</dt><dd>${escapeHtml(row.done_by_name || 'Автор не указан')}${day ? `, ${date(day)}` : ''}</dd></div>
      <div><dt>Срок на момент сдачи</dt><dd>${due ? date(due) : 'Срок не указан'}${daysLate ? `<span class="handover-late">Просрочка ${daysLate} дн.</span>` : ''}</dd></div></dl>
      ${signedDocumentAssignee(row, escapeHtml)}${row.note ? `<p>${escapeHtml(row.note)}</p>` : ''}</details>
      ${file && canDownload ? signedFileControl(file, { compact: true }) : upload(row)}</li>`;
  });
  const unresolved = unknown.length ? `<details class="handover-note"><summary>Не уточнено: ${unknown.length}</summary>
    <ul>${unknown.map(row => `<li>${title(row)}</li>`).join('')}</ul></details>` : '';
  return awaiting + submitted + unresolved;
}

function signedDocumentAssignee(row, escapeHtml) {
  if (row.responsible_employee_id) {
    const label = row.responsible || 'Сотрудник';
    return `<p>Ответственный: ${escapeHtml(label)} № ${escapeHtml(row.responsible_employee_id)}</p>`;
  }
  return row.responsible ? `<p>Ответственный: ${escapeHtml(row.responsible)}</p>` : '';
}

function hasPoint(item) {
  return [item.latitude, item.longitude].every(value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value)));
}

function pointText(item) {
  return hasPoint(item) ? `${Number(item.latitude).toFixed(6)}, ${Number(item.longitude).toFixed(6)}${Number(item.address_verified) === 1 ? ' · место подтверждено' : ' · место не подтверждено'}` : 'Не указана';
}

function savedDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function objectEditor(item, escapeHtml, { permissions = [], section = 'information', contactLevels = [], documentAssignees = [], documentAction = null } = {}) {
  const creating = !item.id;
  const activeSection = Object.hasOwn(objectEditSectionFields, section) ? section : 'information';
  const contacts = Array.isArray(item.customer_contacts) ? item.customer_contacts : [];
  const primaryContact = contacts[0] || {};
  if (!creating && activeSection === 'contacts' && Array.isArray(item.customer_contacts)) {
    item = { ...item, contact_name: primaryContact.name || '', contact_phone: primaryContact.phone || '' };
  }
  const sectionFields = creating ? ['name', 'contact_name', 'contact_phone', 'description'] : objectEditSectionFields[activeSection];
  const handover = !creating && activeSection === 'handover';
  const visible = field => sectionFields.includes(field) && canViewField(permissions, field);
  const editable = field => canEditObjectDraftField(permissions, field, item) || (field === 'name' && !item.id && permissions.includes('create_objects'));
  const conflictValue = field => {
    const value = item._conflicts[field];
    if (field === 'contract_concluded') return value ? 'Заключение договора подтверждено' : 'Заключение договора не подтверждено';
    if (field === 'work_without_contract') return value ? 'Работа без договора разрешена' : 'Работа без договора не разрешена';
    if (field === 'contract_attachment') return value?.name || 'Файл не загружен';
    if (field === 'customer_contacts') return (Array.isArray(value) ? value : []).map(contact => contactDescription(contact, false)).join('; ') || 'Контактов нет';
    if (field === 'document_requirements') return documentRequirementSummary(documentAction?.id && Array.isArray(value) ? value.filter(row => row.id === documentAction.id) : value);
    return field === 'contact_phone' ? maskContactPhone(value) : String(value ?? '') || 'Не указано';
  };
  const conflict = field => visible(field) && Object.hasOwn(item._conflicts || {}, field)
    ? `<p class="field-conflict" id="${field}-conflict">Сейчас сохранено: <span>${escapeHtml(conflictValue(field))}</span>. Проверьте свой вариант перед сохранением.</p>` : '';
  const describedBy = field => conflict(field) ? ` aria-describedby="${field}-conflict"` : '';
  const fieldClass = field => {
    return ['name', 'contractor_name', 'official_name', 'contract_number', 'description', 'address', 'contact_details', 'contract_details', 'price_details', 'customer_bank_name'].includes(field) ? ' object-edit-wide' : '';
  };
  const readOnly = (field, label = fieldLabels[field]) => `<div class="control object-readonly${fieldClass(field)}"><p class="object-field-label">${label}</p><p class="object-field-value">${escapeHtml((field === 'contact_phone' ? maskContactPhone(item[field]) : String(item[field] ?? '')) || 'Не указано')}</p>${conflict(field)}</div>`;
  const input = (field, max) => {
    if (!visible(field)) return '';
    if (!editable(field)) return readOnly(field);
    const phone = field === 'contact_phone';
    const numeric = paymentFields.includes(field) && field !== 'customer_bank_name';
    return `<div class="control${fieldClass(field)}"><label for="${field}">${fieldLabels[field]}</label><input id="${field}" name="${field}"${phone ? ' type="tel" inputmode="tel" autocomplete="tel" placeholder="+7 (999) 999-99-99" pattern="\\+7 \\([0-9]{3}\\) [0-9]{3}-[0-9]{2}-[0-9]{2}" title="Телефон полностью: +7 (999) 999-99-99"' : numeric ? ' inputmode="numeric"' : ''}${phone ? '' : ` maxlength="${max}"`} value="${escapeHtml(phone ? maskContactPhone(item[field]) : item[field] ?? '')}"${field === 'name' ? ' required autofocus' : ''}${describedBy(field)}>${conflict(field)}</div>`;
  };
  const textarea = (field, max, placeholder = '') => {
    if (!visible(field)) return '';
    if (!editable(field)) return readOnly(field);
    return `<div class="control${fieldClass(field)}"><label for="${field}">${fieldLabels[field]}${creating ? ' <span class="optional">необязательно</span>' : ''}</label><textarea id="${field}" name="${field}" rows="2" maxlength="${max}"${creating && placeholder ? ` placeholder="${placeholder}"` : ''}${describedBy(field)}>${escapeHtml(item[field] ?? '')}</textarea>${conflict(field)}</div>`;
  };
  const controls = {
    name: input('name', 200),
    description: textarea('description', 5000, 'Что нужно сделать, примерный объём или срочность'),
    contractor_name: input('contractor_name', 200),
    official_name: input('official_name', 500),
    contract_number: input('contract_number', 200),
    contact_name: input('contact_name', 200),
    contact_phone: input('contact_phone', 32),
  };
  let address = ''; let radius = ''; let point = ''; let map = '';
  if (!creating && visible('address')) {
    address = editable('address') ? `<div class="control address-control-wrap${fieldClass('address')}"><label for="address">Место работ</label><div class="address-control"><input id="address" name="address" maxlength="200" autocomplete="off" value="${escapeHtml(item.address ?? '')}"${describedBy('address')}><div id="address-suggestions" class="address-suggestions" role="listbox" aria-label="Найденные места" hidden></div></div>${conflict('address')}</div>` : readOnly('address');
    point = `<div class="control object-readonly"><p class="object-field-label">Точка на карте</p><p${editable('address') ? ' id="object-point"' : ''} class="object-field-value map-point">${pointText(item)}</p>${conflict('latitude')}${conflict('longitude')}${conflict('address_verified')}</div>`;
    const radiusValues = Object.fromEntries([200, 300, 400, 500].map(value => [String(value), `${value} м`]));
    const savedRadius = item.radius === null || item.radius === undefined ? '' : String(item.radius);
    if (savedRadius && !Object.hasOwn(radiusValues, savedRadius)) radiusValues[savedRadius] = `${savedRadius} м — сохранённое значение`;
    radius = editable('address') ? `<div class="control"><label for="radius">Зона отметки прибытия</label><select id="radius" name="radius"${describedBy('radius')}><option value=""${!savedRadius ? ' selected' : ''}>Не задана</option>${options(radiusValues, savedRadius, escapeHtml)}</select>${conflict('radius')}</div>` : `<div class="control object-readonly"><p class="object-field-label">Зона отметки прибытия</p><p class="object-field-value">${savedRadius ? `${escapeHtml(savedRadius)} м` : 'Не задана'}</p></div>`;
    if (editable('address')) map = `<div id="object-map-status" class="map-status" role="status">Карта не обязательна для сохранения объекта.</div><div id="object-map" class="object-map" aria-label="Карта объекта"></div><input id="latitude" name="latitude" type="hidden" value="${escapeHtml(item.latitude ?? '')}"><input id="longitude" name="longitude" type="hidden" value="${escapeHtml(item.longitude ?? '')}"><input id="address-confirmed" name="address_confirmed" type="hidden" value="${Number(item.address_verified) === 1 ? 'true' : ''}">`;
  }
  let customerContacts = '';
  if (!creating && visible('customer_contacts')) {
    const mayEdit = editable('customer_contacts');
    const renderNote = id => contactInternalNote(id, item, permissions, escapeHtml, true);
    const primaryExtra = mayEdit
      ? `<div class="control"><label for="primary-contact-position">Должность контакта</label><input id="primary-contact-position" name="primary_contact_position" data-contact-id="${escapeHtml(primaryContact.id || 'primary')}" maxlength="200" value="${escapeHtml(primaryContact.position ?? '')}"></div>
        ${contactHierarchyFields(primaryContact, 'primary-contact', escapeHtml, contactLevels)}
        <label class="object-checkbox" for="primary-contact-show"><input id="primary-contact-show" name="primary_contact_show" type="checkbox"${primaryContact.show_to_workers ? ' checked' : ''}><span>Показывать назначенному рабочему</span></label>`
      : [['Должность контакта', primaryContact.position], ['Уровень', contactLevelLabel(primaryContact)], ['Когда звонить', primaryContact.call_note]].filter(([, value]) => value).map(([label, value]) => `<div class="control object-readonly"><p class="object-field-label">${label}</p><p class="object-field-value">${escapeHtml(value)}</p></div>`).join('');
    const primaryNote = renderNote(primaryContact.id || (mayEdit ? 'primary' : ''));
    const extras = contacts.slice(1);
    const extraRows = mayEdit
      ? extras.map((contact, index) => objectContactEditorRow(contact, `saved-${index}`, escapeHtml, contactLevels, renderNote(contact.id))).join('')
      : contactList(extras, escapeHtml, { renderNote });
    customerContacts = `${primaryExtra}${primaryNote}<div class="object-extra-contacts object-edit-wide"><div class="object-form-section-heading"><p>Дополнительные контакты</p>${mayEdit ? `<button class="object-inline-icon" type="button" data-add-object-contact aria-label="Добавить контакт заказчика" data-tip="Добавить контакт">${controlIcon('plus')}</button>` : ''}</div><div id="object-extra-contacts">${extraRows}</div>${conflict('customer_contacts')}</div>`;
  }
  const legacy = !creating ? ['contact_details', 'contract_details', 'price_details'].filter(field => visible(field) && String(item[field] ?? '').trim()).map(field => readOnly(field)).join('') : '';
  let contract = '';
  if (!creating && visible('contract_attachment')) {
    const attachment = item.contract_attachment;
    const file = attachment && typeof attachment === 'object' ? contractFile(attachment, escapeHtml) : '<p class="object-placeholder">Файл договора не загружен.</p>';
    contract = `<div class="object-contract-editor object-edit-wide"><div class="object-form-section-heading"><p>Договор</p></div>${file}${editable('contract_attachment') ? '<div class="control"><label for="contract_file">Загрузить договор</label><input id="contract_file" name="contract_file" type="file" accept="application/pdf,image/jpeg,image/png"><p class="field-note">PDF, JPEG или PNG, до 5 МБ. Выбранный файл загрузится при сохранении.</p><p id="contract-file-state" class="field-note" role="status"></p><p id="contract-upload-status" class="field-note" role="status"></p></div>' : ''}${visible('contract_concluded') ? editable('contract_concluded') ? `<label class="object-checkbox" for="contract_concluded"><input id="contract_concluded" name="contract_concluded" type="checkbox"${item.contract_concluded ? ' checked' : ''}${!attachment ? ' disabled' : ''}><span>Договор заключён</span></label><p class="field-note" id="contract-conclusion-note">${attachment ? 'Загрузка файла и подтверждение заключения договора — отдельные действия.' : 'Сначала выберите файл договора, затем подтвердите его заключение.'}</p>${conflict('contract_concluded')}` : `<p class="object-contract-state">${item.contract_concluded ? 'Договор заключён' : 'Заключение договора не подтверждено'}</p>` : ''}${conflict('contract_attachment')}</div>`;
  }
  if (!creating && visible('work_without_contract')) {
    const permission = editable('work_without_contract')
      ? `<label class="object-checkbox" for="work_without_contract"><input id="work_without_contract" name="work_without_contract" type="checkbox"${item.work_without_contract ? ' checked' : ''}><span>Разрешить работу без договора</span></label>`
      : `<p class="object-contract-state">${item.work_without_contract ? 'Работа без договора разрешена' : 'Работа без договора не разрешена'}</p>`;
    contract += `<div class="object-edit-wide">${permission}${conflict('work_without_contract')}</div>`;
  }
  let documents = '', documentMode = '', documentSubmit = '', documentHeading = '';
  if (handover && visible('document_requirements')) {
    const requirements = item.document_requirements;
    const row = requirements?.find(requirement => requirement.id === documentAction?.id);
    const canChange = editable('document_requirements');
    const active = canChange && documentAction && (documentAction.mode === 'add' || allowedDocumentAction(documentAction,requirements));
    documentMode = active ? documentAction.mode : '';
    const title = row?.title || documentTypes[row?.type] || '';
    let body = '';
    if (!canChange) body = documentRequirementList(requirements, escapeHtml);
    else if (!documentMode) {
      body = `<div class="object-document-picker"><button type="button" data-add-document-requirement>Добавить документ</button></div>${documentEditorList(requirements, documentAssignees, escapeHtml)}`;
    } else if (documentMode === 'empty') {
      documentHeading = 'Нужны ли документы';
      documentSubmit = 'Сохранить решение';
      body = `<div id="object-no-documents-choice"><label class="object-checkbox" for="object-no-documents"><input id="object-no-documents" type="checkbox"${Array.isArray(requirements) ? ' checked' : ''}><span>Документы не требуются</span></label><p class="field-note">Снимите отметку, если комплект ещё предстоит определить.</p></div>`;
    } else if (documentMode === 'remove') {
      documentHeading = 'Убрать документ из комплекта?';
      documentSubmit = 'Убрать документ';
      body = `<p class="document-editor-remove-title">${escapeHtml(title)}</p>`;
    } else {
      const current = row || {id: documentAction.id, type:documentAction.type, status:'pending', applicability:'required'};
      const assign = current.responsible_employee_id ? 'Переназначить' : 'Назначить';
      documentHeading = {edit:'Редактировать документ',assign:assign + ' ответственного',add:'Добавить документ'}[documentMode];
      documentSubmit = {edit:'Сохранить',assign,add:'Добавить документ'}[documentMode];
      body = objectDocumentRequirementEditorRow(current, current.id, escapeHtml, documentAssignees, documentMode);
    }
    const decision = active && item._conflicts?.document_requirements
      ? '<label class="object-checkbox"><input type="checkbox" required><span>Я сверил изменения и подтверждаю свою правку</span></label>' : '';
    documents = `<div class="object-documents-editor object-edit-wide">${!documentMode ? '<p class="document-operation-status" data-document-operation-status role="status"></p>' : ''}${body}${conflict('document_requirements')}${decision}</div>`;
  }
  const location = `${address}${visible('address') ? `<div id="object-location" class="object-edit-location object-edit-wide"><div class="object-location-controls">${point}${radius}</div>${map}</div>` : ''}`;
  const sectionContent = {
    information: `${controls.official_name}${controls.name}${controls.contractor_name}${controls.description}${legacy}`,
    contacts: `${controls.contact_name}${controls.contact_phone}${customerContacts}${legacy}`,
    contract: `${controls.contract_number}${contract}${legacy}`,
    location,
    payment: `${!creating && editable('customer_inn') ? paymentImportMarkup() : ''}${paymentFields.map(field => input(field, field === 'customer_bank_name' ? 200 : 32)).join('')}${legacy}`,
    handover: documents,
  };
  const hasConflicts = Object.keys(item._conflicts || {}).some(visible);
  const canSave = sectionFields.filter(field => !['contact_details', 'contract_details', 'price_details'].includes(field)).some(field => visible(field) && editable(field));
  const closedNotice = handover ? 'Объект закрыт: требования к сдаваемым документам доступны только для чтения до возобновления объекта.' : 'Объект закрыт: изменения номера и основания договора, загрузка договора заблокированы до возобновления объекта.';
  const fields = `
      ${item.id ? `<input type="hidden" name="version" value="${escapeHtml(item.version ?? '')}">` : ''}
      ${hasConflicts ? '<div class="error object-conflicts" role="alert">Объект изменился, пока вы его дополняли. Ваш ввод сохранён в форме. Сравните отмеченные поля с текущими значениями.</div>' : ''}
      ${!creating && item.closed_at && closedObjectDraftFields.some(visible) ? `<div class="control object-readonly object-edit-wide" role="note"><p class="field-note">${closedNotice}</p></div>` : ''}
      ${creating ? `${controls.name}${editable('contact_name') ? controls.contact_name : ''}${editable('contact_phone') ? controls.contact_phone : ''}${editable('description') ? controls.description : ''}` : sectionContent[activeSection] || `<p class="object-placeholder">${handover ? 'Нет доступа к требованиям для сдачи объекта.' : 'Нет доступа к этому разделу объекта.'}</p>`}
      <div id="form-error" role="alert" tabindex="-1"></div>`;
  const cancelLabel = handover ? documentMode ? 'К списку документов' : 'Закрыть' : 'Отменить';
  const submitLabel = handover ? documentSubmit : canSave ? item.id ? 'Сохранить изменения' : 'Создать объект' : '';
  const actions = `<button type="button" id="cancel-bottom">${cancelLabel}</button>${submitLabel ? `<button class="primary" type="submit">${submitLabel}</button>` : ''}`;
  const operation = documentMode ? ` data-document-action="${documentMode}" data-requirement-id="${escapeHtml(documentAction.id ?? '')}"` : '';
  return `<dialog class="object-edit-dialog object-form-page${creating ? ' object-create-dialog' : ' object-section-dialog'}" id="object-edit-dialog" aria-labelledby="object-edit-title" aria-describedby="object-edit-description"><header class="object-edit-header"><div><h2 id="object-edit-title">${creating ? 'Добавить объект' : documentHeading || sectionTitles[activeSection]}</h2><p id="object-edit-description">${creating ? 'Для начала достаточно рабочего названия. Остальное можно добавить позже.' : escapeHtml(item.name ?? '')}</p></div><button class="object-edit-close" id="close-object-editor" data-tip="Закрыть" type="button" aria-label="${creating ? 'Закрыть создание объекта' : `Закрыть: ${sectionTitles[activeSection]}`}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18"/></svg></button></header><form id="record-form" class="object-edit-form" data-object-editor${operation} data-object-section="${creating ? 'create' : activeSection}" data-record-id="${escapeHtml(item.id ?? '')}"><div class="object-edit-fields">${fields}</div><footer class="object-edit-footer"><div class="object-discard-confirmation" id="object-discard-confirmation" hidden><p>Изменения не сохранены. Закрыть окно без сохранения?</p><div><button id="continue-object-edit" type="button">Продолжить редактирование</button><button id="discard-object-edit" type="button">Не сохранять</button></div></div><div class="form-actions">${actions}</div></footer></form></dialog>`;
}

const stageLabels = { request: 'Заявка', preparation: 'Подготовка', production: 'Производство', work_completed: 'Работы завершены' };
export const objectStageLabel = stage => stageLabels[stage] || 'Этап не определён';

const floorLabel = value => `${Number(value) < 0 ? `−${Math.abs(Number(value))}` : Number(value)} этаж`;
const reportLocationSummary = item => {
  if (!item.location_level_type) return [item.work_zone, item.work_level].filter(Boolean).join(' · ');
  const partLabels = { house: 'Дом', building: 'Корпус', parking: 'Паркинг', commercial: 'Коммерческие помещения' };
  const levelLabels = { basement: 'Подвал', technical_floor: 'Технический этаж', attic: 'Чердак', roof: 'Кровля', none: 'Без отдельного уровня' };
  const part = item.location_part_type ? `${partLabels[item.location_part_type]}${item.part_number ? ` ${item.part_number}` : ''}${item.section_number ? `, секция ${item.section_number}` : ''}` : '';
  const level = item.location_level_type === 'floor' ? floorLabel(item.floor_number) : levelLabels[item.location_level_type];
  return [part, level].filter(Boolean).join(' · ');
};
export const reportItemSummary = item => {
  const size = item.shape === 'linear' ? '' : item.shape === 'round' ? `Ø${item.diameter_mm} мм` : `${item.width_mm}×${item.height_mm} мм`;
  const height = item.work_height_mm ? ` · высота ${Number(item.work_height_mm / 1000).toLocaleString('ru-RU')} м` : '';
  const legacyHeight = !height && item.position === 'wall' ? (item.wall_height_group === 'above_2m' ? ' · выше 2 м' : ' · до 2 м') : '';
  const place = item.position === 'floor' ? 'пол' : item.position === 'ceiling' ? `потолок${height}` : `стена${height}${legacyHeight}`;
  const method = item.execution_method === 'drilling' ? ' · сверление' : item.execution_method === 'cutting' ? ' · резка' : item.execution_method === 'combined' ? ' · комбинированно' : '';
  const components = item.component_diameter_mm ? ` · составляющие Ø${item.component_diameter_mm} мм, ${item.component_hole_quantity} шт.` : '';
  const location = reportLocationSummary(item);
  return [location,item.work_name,size,`толщина ${item.thickness_mm} мм`,place+method+components,`${item.quantity} шт.`,item.purpose_name,measurementSummary(item.work_details)].filter(Boolean).join(' · ');
};

const reportDate = new Intl.DateTimeFormat('ru-RU', { day:'numeric', month:'long', year:'numeric', timeZone:'UTC' });

export function reportAdditionsView(additions = [], escapeHtml) {
  return additions.map(addition => {
    const items = addition.report_items.map(item => `<li>${escapeHtml(reportItemSummary(item))}${measurementFiles(item.work_details)}${item.comment_text ? '<p>'+escapeHtml(item.comment_text)+'</p>' : ''}</li>`).join('');
    const time = new Date(addition.submitted_at).toLocaleString('ru-RU', {timeZone:'Asia/Vladivostok'});
    return `<section class="report-addition"><header><h4>Дополнение к отчёту</h4><p>${escapeHtml(addition.author_name)} · <time datetime="${escapeHtml(addition.submitted_at)}">${escapeHtml(time)}</time></p></header>
      <ul class="compact-work-list">${items}</ul>${submittedConsumables(addition.consumables)}
      ${addition.report_text ? '<p class="report-shift-summary">'+escapeHtml(addition.report_text)+'</p>' : ''}</section>`;
  }).join('');
}

export async function loadObjectReportList(objectId, api, escapeHtml, mayReturn=false) {
  const object = await api(`/api/manager/objects/${encodeURIComponent(objectId)}`, undefined, 'GET');
  if (!Object.hasOwn(object, 'work_history')) return '<p class="object-warehouse-empty" role="status">Нет доступа к отчётам сотрудников.</p>';
  const canReturn=mayReturn && object.stage==='production' && !object.closed_at;
  let html=objectReportList(object.work_history, escapeHtml, canReturn);
  if(Object.hasOwn(object,'practice_work_plan')){
    const practice=await api('/api/manager/objects/'+encodeURIComponent(objectId)+'/practice-reports',undefined,'GET');
    if(practice.items.length){
      const rows=practice.items.flatMap(r=>(r.report_items.length?r.report_items:[{}]).map(item=>({...r,...item})));
      html+='<h3>Учебные отчёты</h3>'+objectReportList(rows,escapeHtml,canReturn);
    }
  }
  return html;
}

export function objectReportList(rows, escapeHtml, mayReturn=false) {
  if (!rows.length) return '<p class="object-warehouse-empty">На объекте пока нет сданных отчётов с работами.</p>';
  const reports = new Map();
  for (const row of rows) {
    if (!reports.has(row.report_id)) reports.set(row.report_id, []);
    reports.get(row.report_id).push(row);
  }
  return Array.from(reports.values(), works => {
    const report = works[0];
    const date = reportDate.format(new Date(report.work_date));
    const items = works.filter(work => work.work_name).map(work => {
      const comment = work.comment_text ? `<p class="object-report-comment">${escapeHtml(work.comment_text)}</p>` : '';
      return `<li>${escapeHtml(reportItemSummary(work))}${measurementFiles(work.work_details)}${comment}</li>`;
    }).join('');
    const summary = report.report_text
      ? `<p class="report-shift-summary"><strong>Итог смены</strong>${escapeHtml(report.report_text)}</p>` : '';
    return `<section class="object-report"><header><h3>${escapeHtml(report.employee_name)}</h3><time datetime="${escapeHtml(report.work_date)}">${escapeHtml(date)}</time></header><ul class="compact-work-list">${items}</ul>${problemList(report.problems,escapeHtml)}${summary}${reportAdditionsView(report.additions,escapeHtml)}${revisionHistory(report.revision)}${mayReturn && works.some(w=>w.work_name||w.additions?.some(a=>a.report_items?.length)) ? returnControl(report) : ''}</section>`;
  }).join('');
}

export function objectTitleLetters(name, escapeHtml) {
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ru', { granularity: 'grapheme' }) : null;
  return name.split(/(\s+)/u).map(word => {
    if (!word || /^\s+$/u.test(word)) return escapeHtml(word);
    const letters = segmenter ? [...segmenter.segment(word)].map(part => part.segment) : Array.from(word);
    // Individual masks also keep long, wrapping words clipped during the reveal.
    return `<span class="object-title-word" aria-hidden="true">${letters.map(letter => `<span class="object-title-letter-mask"><span class="object-title-letter">${escapeHtml(letter)}</span></span>`).join('')}</span>`;
  }).join('');
}

export function objectDetails(item, escapeHtml, { permissions = [], employeeId = null, productionActions = '', viewHistory = '', stageDetails = {} } = {}) {
  const visible = field => canViewField(permissions, field);
  const text = field => String(item[field] ?? '').trim();
  const paragraph = (field, empty) => `<p class="${text(field) ? 'object-copy' : 'object-placeholder'}">${escapeHtml(text(field) || empty)}</p>`;
  const icon = name => {
    const paths = {
      brief: '<path d="M8 4H5v16h14V4h-3M9 3h6v4H9zM8 12h8M8 16h5"/>',
      photo: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m3 15 5-5 4 4 3-3 6 6"/>',
      document: '<path d="M14 3H5v18h14V8l-5-5ZM14 3v6h5M8 13h8M8 17h6"/>',
      layers: '<path d="m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/>',
      people: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
      equipment: '<path d="m14 6 4 4m-7 3-7 7-2-2 7-7M14 3a6 6 0 0 0-5 8l4 4a6 6 0 0 0 8-5l-4 2-5-5 2-4Z"/>',
      back: '<path d="M19 12H5m7-7-7 7 7 7"/>',
      check: '<path d="m5 12 4 4L19 6"/>',
      flag: '<path d="M6 21V3h12l-3 4 3 4H6"/>',
      current: '<circle cx="12" cy="12" r="3" fill="currentColor" stroke="none"/>',
    };
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  };
  const stageOrder = Object.keys(stageLabels);
  const stageIndex = stageOrder.indexOf(item.stage);
  const production = ['production', 'work_completed'].includes(item.stage);
  const released = savedDate(item.released_at);
  const snapshot = item.production_snapshot && typeof item.production_snapshot === 'object' && !Array.isArray(item.production_snapshot) ? item.production_snapshot : null;
  const canViewReports = permissions.includes('view_objects') && permissions.includes('view_work_reports');
  const canViewObjectStock = permissions.includes('view_warehouse') || permissions.includes('manage_warehouse');
  const canViewExpenses = permissions.includes('view_objects') && (canViewObjectStock || permissions.includes('manage_equipment') || canViewReports);
  const canViewParticipants = permissions.includes('view_objects') && permissions.includes('manage_assignments');
  const canPlanSupply = permissions.includes('view_objects') && permissions.includes('manage_supply_requests');
  const headingName = visible('official_name') && text('official_name') ? text('official_name') : text('name');
  const title = objectTitleLetters(headingName, escapeHtml);
  const metric = (label, value, detail, symbol, tone, availability = 'Пока недоступно', trigger = '') => {
    const tag = trigger ? 'button' : 'div';
    const action = trigger ? ` type="button" ${trigger} aria-haspopup="dialog"` : '';
    return `<${tag} class="object-metric ${tone}"${action}><span class="object-metric-label"><span>${icon(symbol)}</span>${label}</span><strong>${escapeHtml(value)}</strong><span class="object-metric-detail">${detail}</span><span class="object-metric-availability">${availability}</span></${tag}>`;
  };
  const metrics = [
    metric('Отчёты', 'Отчёты сотрудников', 'Выполненные работы по объекту', 'document', 'tone-blue', canViewReports ? 'Открыть' : 'Нет доступа', canViewReports ? 'data-object-reports' : ''),
    metric('Отчёт руководителя', 'Физические объёмы', 'Итоговый документ для заказчика', 'brief', 'tone-mint'),
    metric('Сотрудники', 'Состав на сегодня', 'Назначения, прибытия и убытия', 'people', 'tone-rose',
      canViewParticipants ? 'Открыть' : 'Нет доступа', canViewParticipants ? 'data-object-participants' : ''),
    metric('Расходы по объекту', canViewObjectStock ? 'Расходники и техника' : 'Чем работали',
      canViewObjectStock ? 'Списанные материалы и техника в работах' : 'Техника в выполненных работах', 'equipment', 'tone-sand',
      canViewExpenses ? 'Открыть' : 'Нет доступа', canViewExpenses ? 'data-object-warehouse' : ''),
  ].join('');
  const fact = (field, label = fieldLabels[field]) => visible(field) ? `<div><dt>${label}</dt><dd${text(field) ? '' : ' class="object-placeholder"'}>${escapeHtml((field === 'contact_phone' ? maskContactPhone(text(field)) : text(field)) || 'Не указано')}</dd></div>` : '';
  const sectionAction = key => objectEditSectionFields[key].some(field => !['contact_details', 'contract_details', 'price_details'].includes(field) && canEditObjectDraftField(permissions, field, item))
    ? `<button id="edit-object-${key}" class="object-section-edit" type="button" data-object-edit-section="${key}" aria-haspopup="dialog" aria-label="Изменить: ${sectionTitles[key]}" data-tip="Изменить: ${sectionTitles[key]}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m16 3 5 5M4 20l4-1L21 6a2.1 2.1 0 0 0-3-3L5 16l-1 4Z"/></svg></button>` : '';
  const infoGroup = (key, content) => objectEditSectionFields[key].some(visible)
    ? `<section class="object-info-group" id="object-section-${key}" data-object-info-section="${key}"><div class="object-info-group-heading"><h3 tabindex="-1">${sectionTitles[key]}</h3>${sectionAction(key)}</div>${content}</section>` : '';
  const facts = ['official_name', 'name', 'contractor_name'].map(field => fact(field)).join('');
  const geo = `${visible('address') ? `<p class="object-location-address${text('address') ? '' : ' object-placeholder'}">${escapeHtml(text('address') || 'Адрес не указан')}</p>` : ''}<div class="object-location-meta">${visible('latitude') && visible('longitude') ? `<p class="object-location-summary">${hasPoint(item) ? `Точка на карте: ${escapeHtml(pointText(item))}` : 'Точка на карте не задана'}</p>` : ''}${visible('radius') ? `<p>Зона отметки прибытия: ${item.radius ? `${escapeHtml(item.radius)} м` : 'не задана'}</p>` : ''}</div>`;
  const contacts = Array.isArray(item.customer_contacts)
    ? visible('customer_contacts') ? item.customer_contacts : []
    : (visible('contact_name') && text('contact_name')) || (visible('contact_phone') && text('contact_phone'))
      ? [{ name: visible('contact_name') ? text('contact_name') : '', phone: visible('contact_phone') ? text('contact_phone') : '' }] : [];
  const legacyFact = field => visible(field) && text(field) ? fact(field) : '';
  const renderNote = id => contactInternalNote(id, item, permissions, escapeHtml, false);
  const contactInfo = `${contactList(contacts, escapeHtml, { compact: true, empty: 'Контакты не указаны.', renderNote })}${legacyFact('contact_details') ? `<dl class="object-info-values object-legacy-values">${legacyFact('contact_details')}</dl>` : ''}`;
  const contractInfo = `<p class="object-contract-summary">${visible('contract_number') ? `<span class="object-contract-number">${text('contract_number') ? `№ ${escapeHtml(text('contract_number'))}` : 'Номер не указан'}</span>` : ''}${visible('contract_concluded') ? `<span class="object-contract-state">${item.contract_concluded ? 'Заключение подтверждено' : 'Заключение не подтверждено'}</span>` : ''}</p>${visible('work_without_contract') ? `<p class="object-contract-state">${item.work_without_contract ? 'Работа без договора разрешена' : 'Работа без договора не разрешена'}</p>` : ''}${visible('contract_attachment') ? item.contract_attachment && typeof item.contract_attachment === 'object' ? contractFile(item.contract_attachment, escapeHtml, { compact: true }) : '<p class="object-placeholder">Файл договора не загружен.</p>' : ''}${legacyFact('contract_details') ? `<dl class="object-info-values object-legacy-values">${legacyFact('contract_details')}</dl>` : ''}`;
  const visiblePaymentFields = paymentFields.filter(visible);
  const paymentInfo = `${visiblePaymentFields.length ? visiblePaymentFields.some(field => text(field)) ? `<dl class="object-info-values object-payment-values">${visiblePaymentFields.map(field => fact(field)).join('')}</dl>` : '<p class="object-placeholder">Реквизиты не заполнены</p>' : ''}${legacyFact('price_details') ? `<dl class="object-info-values object-legacy-values">${legacyFact('price_details')}</dl>` : ''}`;
  const information = [
    infoGroup('information', `<dl class="object-info-values">${facts}</dl>${visible('description') ? `<div class="object-info-note"><p class="object-field-label">Заметка по заявке</p>${paragraph('description', 'Не указана')}</div>` : ''}`),
    infoGroup('contacts', contactInfo),
    infoGroup('contract', contractInfo),
    paymentInfo ? infoGroup('payment', paymentInfo) : '',
    infoGroup('location', geo),
  ].join('');
  const canDownload = canDownloadObjectDocuments(permissions);
  const submittedFiles = canDownload ? `<section class="object-panel" aria-labelledby="object-submitted-title">
    <div class="object-section-title">${icon('document')}<h2 id="object-submitted-title">Документы для сдачи объекта</h2></div>
    <div data-object-submitted-files><p role="status">Загрузка файлов…</p></div></section>` : '';
  const documents = visible('document_requirements') ? `<section class="object-completion-documents object-panel" aria-labelledby="object-handover-title">
    <div class="object-handover-heading">
      <div class="object-section-title">${icon('document')}<h2 id="object-handover-title">Документы для сдачи объекта</h2></div>
      ${canEditObjectDraftField(permissions, 'document_requirements', item) ? `<button id="edit-handover-documents" type="button" aria-haspopup="dialog">${item.document_requirements == null ? 'Собрать комплект' : 'Изменить комплект'}</button>` : ''}
    </div>
    ${documentRequirementList(item.document_requirements, escapeHtml, item, canSubmitObjectDocuments(permissions) ? employeeId : null, canDownload)}
  </section>` : (employeeId ? documentTasksPanel(permissions, item.id) : '') + submittedFiles;
  const stage = item.closed_at ? 'Объект закрыт' : objectStageLabel(item.stage);
  const fixation = released ? 'Передан на производство.' : production && item.release_origin === 'existing_assignment' ? 'Этап восстановлен по существующим назначениям.' : 'Объект на этапе производства.';
  let transferHistory = '';
  if (snapshot) {
    const compared = ['name', 'description', 'contractor_name', 'contact_details', 'official_name', 'contract_details', 'price_details', 'address']
      .filter(visible).map(field => ({ field, label: fieldLabels[field], before: String(snapshot[field] ?? '').trim(), current: text(field) }));
    const structuredContacts = Array.isArray(snapshot.customer_contacts) && Array.isArray(item.customer_contacts);
    for (const field of (structuredContacts ? [] : ['contact_name', 'contact_phone']).filter(visible)) {
      const recorded = Object.hasOwn(snapshot, field);
      if (recorded || text(field)) compared.push({ field, label: fieldLabels[field], before: recorded ? String(snapshot[field] ?? '').trim() : null, current: text(field) });
    }
    for (const field of paymentFields.filter(visible)) {
      const recorded = Object.hasOwn(snapshot, field);
      if (recorded || text(field)) compared.push({ field, label: fieldLabels[field], before: recorded ? String(snapshot[field] ?? '').trim() : null, current: text(field) });
    }
    for (const [field, label, format, meaningful] of [
      ['contract_number', fieldLabels.contract_number, value => String(value ?? '').trim(), value => Boolean(String(value ?? '').trim())],
      ['contract_concluded', 'Заключение договора', value => value ? 'Подтверждено' : 'Не подтверждено', value => value === true],
      ['work_without_contract', 'Работа без договора', value => value ? 'Разрешена' : 'Не разрешена', value => value === true],
      ['document_requirements', 'Документы для сдачи объекта', documentHistorySummary, Array.isArray],
    ]) {
      if (!visible(field)) continue;
      const recorded = Object.hasOwn(snapshot, field);
      if (recorded || meaningful(item[field])) compared.push({ field, label, before: recorded ? format(snapshot[field]) : null, current: format(item[field]) });
    }
    if (visible('customer_contacts')) compared.push(...contactHistoryChanges(snapshot, item));
    if (visible('latitude') && visible('longitude')) compared.push({ label: 'Геоточка', before: pointText(snapshot), current: pointText(item) });
    if (visible('radius')) compared.push({ label: 'Радиус', before: snapshot.radius ? `${snapshot.radius} м` : 'Не указан', current: item.radius ? `${item.radius} м` : 'Не указан' });
    const changes = compared.filter(field => field.before !== field.current);
    const displayed = (value, field) => field === 'contact_phone' ? maskContactPhone(value) : value;
    transferHistory = `<section class="object-transfer-history" id="object-transfer-history" aria-labelledby="object-transfer-heading"><div class="object-transfer-heading"><h2 id="object-transfer-heading">Передача на производство</h2>${released ? `<time datetime="${escapeHtml(item.released_at)}">${escapeHtml(released)}</time>` : ''}</div>${changes.length ? `<div class="object-transfer-changes">${changes.map(field => `<section class="object-transfer-change"><h3>${escapeHtml(field.label)}</h3><dl><div><dt>При передаче</dt><dd>${escapeHtml(field.before === null ? 'Не фиксировалось в этой версии' : displayed(field.before, field.field) || 'Не указано')}</dd></div><div><dt>Сейчас</dt><dd>${escapeHtml(displayed(field.current, field.field) || 'Не указано')}</dd></div></dl></section>`).join('')}</div>` : '<p class="object-transfer-match">Сведения, сохранённые при передаче и доступные вам, совпадают с текущими.</p>'}</section>`;
  }
  const explanations = {
    request: '<p>Объект зарегистрирован для дальнейшей подготовки.</p>',
    preparation: '<p>Подготовка к передаче на производство.</p>',
    production: `<p>${production ? fixation : 'Допуск к физическим работам.'}</p>`,
    work_completed: `<p>${item.stage === 'work_completed' ? `${item.completed_at ? `Завершены ${escapeHtml(savedDate(item.completed_at))}. ` : ''}Физические работы окончены.` : 'Фиксация завершения физических работ.'} Акты и расчёты ведутся отдельно.</p>`,
  };
  const phases = stageOrder.map((key, index) => {
    const current = index === stageIndex;
    const complete = index < stageIndex;
    const finished = current && key === 'work_completed';
    const state = complete ? 'Завершена' : current ? 'Текущий этап' : index === stageIndex + 1 ? 'Следующий этап' : 'Позже';
    return `<li class="${complete ? 'is-complete' : current ? `is-current${finished ? ' is-finished' : ''}` : 'is-upcoming'}"${current ? ' aria-current="step"' : ''}><span class="object-phase-marker">${icon(complete || finished ? 'check' : current ? 'current' : 'flag')}</span><div><div class="object-phase-heading"><h3>${stageLabels[key]}</h3><span>${state}</span></div>${stageDetails[key] ?? explanations[key]}${current ? productionActions : ''}</div></li>`;
  }).join('');
  const createSupply = canPlanSupply && !item.closed_at ? '<button class="primary" type="button" data-create-object-supply aria-haspopup="dialog">Создать заявку на доставку</button>' : '';
  const supplyActions = canPlanSupply ? `<div class="object-supply-actions"><button type="button" data-list-object-supply aria-haspopup="dialog">Заявки на доставку</button>${createSupply}</div>` : '';
return `<header class="object-card-header"><div class="object-title-row"><div class="object-title-identity"><button class="object-icon-control" id="back-list" type="button" aria-label="К списку объектов" data-tip="К списку объектов">${icon('back')}</button><div><p class="object-kicker">Объект № ${escapeHtml(item.id)}</p><div class="object-name-row"><h1 aria-label="${escapeHtml(headingName)}">${title}</h1><span class="object-stage-badge${production ? ' is-production' : ''}">${stage}</span></div></div></div>${supplyActions}</div></header>
    <div class="object-details">
      <section class="object-metrics" aria-label="Разделы объекта">${metrics}</section>
      ${managerPlan(item.work_plan)}${managerPlan(item.practice_work_plan,true)}
      <div class="object-overview-heading"><h2>Обзор объекта</h2><span>Текущие сведения</span></div>
      <div class="object-overview-grid">
        <div class="object-main-column">
          <section class="object-phases object-panel"><div class="object-section-title">${icon('layers')}<h2>Этапы объекта</h2></div>
            <ol class="object-phase-list" aria-label="Путь объекта">${phases}</ol>
          </section>
          ${documents}
        </div>
        ${information ? `<section class="object-information object-panel"><div class="object-section-title">${icon('brief')}<h2>Информация об объекте</h2></div>${information}</section>` : ''}
      </div>
      ${permissions.includes('view_objects') ? `<section class="object-materials object-panel" data-object-materials data-object-id="${escapeHtml(item.id)}" aria-label="Материалы объекта"><div class="materials-heading"><div class="object-section-title materials-section-title">${icon('photo')}<h2>Материалы объекта</h2></div></div><p role="status">Загружаем материалы…</p></section>` : ''}
      ${transferHistory || viewHistory ? `<div class="object-record-trail">${transferHistory}${viewHistory}</div>` : ''}
    </div>`;
}
