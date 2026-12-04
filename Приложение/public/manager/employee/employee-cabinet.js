import { escapeHtml } from '../shared/html.js';
import { maskContactPhone } from '../shared/phone.js';
import { canDownloadObjectDocuments, canSubmitObjectDocuments } from '../shared/access-policy.js';
import { bindDocumentSubmissions, signedFileControl, submissionControl } from '../shared/document-submission.js';

const tabs = [
  ['reports', 'Отчёты'], ['chat', 'Чат'], ['knowledge', 'База знаний'], ['profile', 'Профиль'],
];
const parentTab = {
  workPlan:'reports', today: 'reports', shifts: 'reports', history: 'reports', arrival: 'reports', visit: 'reports', visitEdit: 'reports',
  report: 'reports', edit: 'reports', practiceEdit: 'reports', practiceReport: 'reports',
  objects: 'reports', object: 'reports', documents: 'profile', equipment: 'profile', personal:'profile', contacts:'profile', results:'profile',
};
const statusNames = { assigned: 'Есть назначение', arrived: 'Прибытие отмечено', reported: 'Отчёт сдан', cancelled: 'Назначение отменено' };
const paths = {
  objects: 'M19.4 9.8c0 5-7.4 11-7.4 11s-7.4-6-7.4-11a7.4 7.4 0 1 1 14.8 0Z M14.4 9.8a2.4 2.4 0 1 1-4.8 0 2.4 2.4 0 0 1 4.8 0Z',
  reports: 'M8 3.5h11.5v15H8z M4.5 7v14.5H16 M11 8h5.5 M11 12h5.5',
  chat: 'M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5.5 4v-5a2 2 0 0 1-.5-1.3V6.5a2 2 0 0 1 2-2z M7 9h10 M7 13h6',
  knowledge: 'M12 6c-2.4-1.7-5.9-2.3-9-1.4v14c3.1-.9 6.6-.3 9 1.4 2.4-1.7 5.9-2.3 9-1.4v-14c-3.1-.9-6.6-.3-9 1.4z M12 6v14',
  profile: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z M4.5 20.5v-1.2a7.5 6.5 0 0 1 15 0v1.2',
  next: 'm9 5.5 6.5 6.5L9 18.5',
  back: 'M19 12H5 M11 5.5 4.5 12l6.5 6.5',
  logout: 'M10 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h5 M9 12h12 M16 7l5 5-5 5',
  camera: 'M3 8h4l1.8-3h6.4L17 8h4v11H3z M15.5 13.4a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z',
};
const validId = id => /^[1-9]\d*$/.test(String(id));
const icon = name => `<svg class="ec-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${paths[name]}"/></svg>`;

export function parseEmployeeRoute(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#employee/')) return null;
  const parts = hash.slice('#employee/'.length).split('/');
  const [group, child, detail, action] = parts;
  if (parts.length === 1 && (tabs.some(([key]) => key === group) || ['objects','today','shifts'].includes(group))) {
    return { section: group, id: '' };
  }
  if (parts.length === 2) {
    if (group === 'reports' && child === 'plan') return {section:'workPlan',id:''};
    if (group === 'reports' && child === 'arrival') return { section: 'arrival', id: '' };
    if (group === 'reports' && child === 'history') return { section: 'history', id: '' };
    if (group === 'profile' && ['personal','contacts','equipment','documents','results'].includes(child)) return { section: child, id: '' };
    if (group === 'objects' && validId(child)) return { section: 'object', id: child };
    if (group === 'shifts' && validId(child)) return { section: 'report', id: child };
  }
  if (parts.length === 3 && group === 'profile' && child === 'results' && /^[0-9]{4}$/.test(detail) && detail !== '0000') {
    return {section:'results', id:detail};
  }
  if (group === 'reports' && child === 'visits' && validId(detail)) {
    if (parts.length === 3) return { section: 'visit', id: detail };
    if (parts.length === 4 && action === 'edit') return { section: 'visitEdit', id: detail };
  }
  if (group === 'reports' && validId(detail)) {
    if (child === 'practice-sites' && parts.length === 4 && action === 'edit') return {section:'practiceEdit', id:detail};
    if (child === 'practice' && parts.length === 3) return {section:'practiceReport', id:detail};
  }
  if (parts.length === 3 && group === 'shifts' && validId(child) && detail === 'edit') {
    return { section: 'edit', id: child };
  }
  return null;
}

function reportKey(section) {
  if (section === 'practiceEdit') return 'practiceSiteId';
  if (section === 'practiceReport') return 'practiceReportId';
  if (section === 'visit' || section === 'visitEdit') return 'visitId';
  if (section === 'report' || section === 'edit') return 'shiftId';
  return null;
}

export function employeeReportOrigin(target, source, day, stored, employeeId) {
  const key = reportKey(target?.section);
  if (!key || !employeeId) return null;
  const origin = href => ({employeeId, [key]:target.id, href});
  if (source?.section === 'history') return origin('#employee/reports/history');
  if (source?.section === 'arrival' && key === 'practiceSiteId') return origin('#employee/reports/arrival');
  if (['reports', 'arrival', 'today', 'shifts'].includes(source?.section)) {
    return origin('#employee/reports');
  }
  const matchesTarget = row => {
    if (key === 'practiceReportId') return String(row?.practice_report_id) === target.id;
    if (key === 'practiceSiteId') return String(row?.practice_object_id) === target.id;
    const id = key === 'visitId' ? row?.visit_id : (row?.assignment_id ?? (row?.visit_id ? null : row?.id));
    return String(id) === target.id;
  };
  const rows = key === 'practiceReportId' ? day?.practice_reports : day?.history;
  const record = rows?.find(matchesTarget) ?? (matchesTarget(day?.assignment) ? day.assignment : null);
  const objectId = key === 'practiceSiteId' ? target.id : String(record?.object_id);
  if (source?.section === 'object') {
    return objectId === source.id ? origin('#employee/objects/' + source.id) : null;
  }
  if (source?.section === 'practiceEdit' && key === 'practiceReportId') {
    if (stored?.employeeId !== employeeId || stored.practiceSiteId !== source.id || objectId !== source.id) return null;
    if (stored.href === '#employee/reports/history') return origin(stored.href);
    return origin(stored.href === '#employee/objects/' + source.id ? stored.href : '#employee/reports');
  }
  if (source && (reportKey(source.section) !== key || source.id !== target.id)) return null;
  if (stored?.employeeId !== employeeId || stored[key] !== target.id) return null;
  const back = parseEmployeeRoute(stored.href);
  if (back?.section === 'arrival' && key === 'practiceSiteId') return origin('#employee/reports/arrival');
  if (back?.section === 'history') return origin('#employee/reports/history');
  if (back?.section === 'reports' || back?.section === 'today') return origin('#employee/reports');
  if (back?.section !== 'object') return null;
  return objectId === back.id || (!record && key !== 'practiceSiteId') ? stored : null;
}

export function employeeFrame({ route, title, content, backHref, backLabel, managerAccess, dayDate }) {
  const active = parentTab[route.section] || route.section;
  const nav = tabs.map(([section, label]) =>
    `<a href="#employee/${section}"${section === active ? ' aria-current="page"' : ''}>${icon(section)}<span>${label}</span></a>`
  ).join('');
  const back = parseEmployeeRoute(backHref)
    ? `<a class="ec-back" href="${escapeHtml(backHref)}">${icon('back')}<span>${escapeHtml(backLabel || 'Назад')}</span></a>` : '';
  const account = route.section === 'profile' ? `<footer class="ec-account">
    ${managerAccess ? '<button type="button" id="manager-cabinet" class="ec-secondary">Кабинет руководителя</button>' : ''}
    <button type="button" id="logout" class="ec-primary primary">${icon('logout')}Выйти из кабинета</button>
  </footer>` : '';
  const date = route.section === 'reports' && dateLabel(dayDate, dayHeadingDate);
  return `<main class="employee-home employee-app" data-employee-section="${escapeHtml(route.section)}">
    <div class="ec-bar"><div class="ec-bar-inner"><div class="ec-brand" lang="en">MAXIMUM</div><nav class="ec-nav" aria-label="Разделы кабинета">${nav}</nav></div></div>
    <div class="ec-workspace"><header class="ec-page-head">${back}<h1 tabindex="-1">${escapeHtml(title)}</h1>${date ? `<p class="ec-day-date">${date}</p>` : ''}</header>
      <div class="ec-content">${content}</div>${account}
    </div>
  </main>`;
}

const dayHeadingDate = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
const shortDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const localTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Vladivostok' });
const idOrder = new Intl.Collator('en', {numeric:true});

function dateLabel(value, format = shortDate) {
  if (!value) return '';
  const iso = String(value).slice(0, 10);
  const date = new Date(iso + 'T12:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== iso) return '';
  return `<time datetime="${iso}">${escapeHtml(format.format(date))}</time>`;
}

function statusLabel(status) {
  if (!Object.hasOwn(statusNames, status)) return '';
  return `<span class="ec-status" data-status="${escapeHtml(status)}">${statusNames[status]}</span>`;
}

function emptyState(title, message = '') {
  return `<div class="ec-empty"><h2>${escapeHtml(title)}</h2>${message ? `<p>${escapeHtml(message)}</p>` : ''}</div>`;
}

export function employeeReportHref(row) {
  if (!row) return '';
  if (row.practice_report_id != null) return validId(row.practice_report_id) ? '#employee/reports/practice/' + row.practice_report_id : '';
  if (row.practice_object_id != null) return validId(row.practice_object_id) ? '#employee/reports/practice-sites/' + row.practice_object_id + '/edit' : '';
  if (row.visit_id != null) return validId(row.visit_id) ? '#employee/reports/visits/' + row.visit_id : '';
  const id = row.assignment_id ?? row.id;
  return validId(id) ? '#employee/shifts/' + id : '';
}

function assignedContacts(assignment, title = 'Контакты на объекте') {
  if (!assignment.can_operate || assignment.status === 'cancelled' || assignment.cancelled_at) return '';
  const contacts = (assignment.shared_customer_contacts || []).filter(contact => contact?.name || contact?.position || contact?.phone);
  if (!contacts.length) return '';
  const rows = contacts.map(contact => {
    const number = String(contact.phone ?? '').replace(/[\s()-]/g, '');
    const phone = escapeHtml(maskContactPhone(contact.phone));
    const dial = /^\+?\d+$/.test(number) ? `<a href="tel:${number}">${phone}</a>` : phone;
    const identity = [escapeHtml(contact.name), escapeHtml(contact.position)].filter(Boolean).join(' · ');
    return `<li><span>${identity}</span>${dial}</li>`;
  }).join('');
  return `<section class="ec-section"><h2>${escapeHtml(title)}</h2><ul class="ec-contacts">${rows}</ul></section>`;
}

function arrivalTime(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? localTime.format(date) : '';
}

function arrivalDateIfDifferent(row) {
  if (!row.report_work_date || !arrivalTime(row.arrived_at)) return '';
  const localDate = new Date(row.arrived_at).toLocaleDateString('en-CA',{timeZone:'Asia/Vladivostok'});
  return localDate === String(row.report_work_date).slice(0,10) ? '' : dateLabel(localDate);
}

function arrivalFacts(assignment) {
  const time = arrivalTime(assignment.arrived_at);
  const stamp = [arrivalDateIfDifferent(assignment), time].filter(Boolean).join(' · ');
  const { within_radius: within, distance_meters: distance } = assignment;
  const area = within === 1 || within === true ? 'В радиусе объекта' : within === 0 || within === false ? 'Вне радиуса' : '';
  const meters = /^\d+$/.test(String(distance)) ? `${distance} м от точки объекта` : '';
  const geo = [area, meters].filter(Boolean).join(' · ');
  if (!time && !geo) return '';
  return `<dl class="ec-facts">${time ? `<div><dt>Прибытие</dt><dd>${stamp}</dd></div>` : ''}${geo ? `<div><dt>Геопроверка</dt><dd>${escapeHtml(geo)}</dd></div>` : ''}</dl>`;
}

export function shiftDetails(assignment) {
  if (!assignment) return '';
  const content = arrivalFacts(assignment) + assignedContacts(assignment);
  return content ? `<details class="ec-shift-details"><summary>Сведения о смене${icon('next')}</summary>${content}</details>` : '';
}

function rowText(heading, detail) {
  return `<span class="ec-row-text"><strong>${heading}</strong>${detail ? `<span>${detail}</span>` : ''}</span>`;
}

function listLink(href, heading, detail, end = '') {
  return `<li><a class="ec-row" href="${escapeHtml(href)}">${rowText(heading, detail)}${end}${icon('next')}</a></li>`;
}

function rowsList(rows) {
  return `<ul class="ec-list">${rows.join('')}</ul>`;
}

function reportAction(row, hasDraft) {
  const href = employeeReportHref(row);
  if (row.practice_object_id) return {href,label:row.status === 'practice_draft' || hasDraft?.(row) ? 'Продолжить черновик' : 'Заполнить отчёт',edit:true};
  if (row.practice_report_id) return {href, label:'Открыть отчёт'};
  if (row.status === 'reported') {
    if (row.can_operate && hasDraft?.(row)) return {href:href + '/edit', label:'Продолжить дополнение', edit:true};
    return {href, label:'Открыть отчёт'};
  }
  if (row.status === 'arrived' && (row.can_submit_report ?? row.can_operate)) {
    return {href:href + '/edit', label:hasDraft?.(row) ? 'Продолжить черновик' : 'Заполнить отчёт', edit:true};
  }
  return {href, label:row.visit_id ? 'Открыть посещение' : 'Посмотреть смену'};
}

function entryDate(row) {
  return String(row.visit_work_date || row.work_date || row.report_work_date || '').slice(0,10);
}

function journalTime(row) {
  return row.practice_report_id ? row.submitted_at : row.arrived_at;
}

export function savedReportDraft(raw) {
  if (!raw) return null;
  let draft;
  try { draft = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(draft?.items)) return null;
  const filled = value => typeof value === 'string' ? value.trim().length > 0 : typeof value === 'number' || Boolean(value?.id);
  const work = draft.items.some(row => row && Object.entries(row).some(([name,value]) =>
    name !== 'plan_item_id' && name !== 'location_details_open' && filled(value)));
  const stock = Array.isArray(draft.stock) && draft.stock.some(entry => Array.isArray(entry) && filled(entry[1]));
  return work || stock || filled(draft.text) ? draft : null;
}

function journalEntries(day, draftSites = [], readPracticeDraft) {
  const entries = new Map();
  const assignment = day.assignment;
  const href = employeeReportHref(assignment);
  if (href && !assignment.visit_on_another_date) {
    entries.set(href, {work_date:day.date, ...assignment});
  }
  for (const row of day.history || []) {
    const key = employeeReportHref(row);
    if (key) entries.set(key, entries.has(key) ? {...entries.get(key), ...row} : row);
  }
  if (day.arrival_paused) {
    const records = day.practice_reports || [];
    for (const row of records) {
      const key = employeeReportHref(row);
      if (key) entries.set(key,row);
    }
    for (const site of draftSites) {
      const row = {practice_object_id:site.id,object_name:site.name,status:'practice_draft'};
      const key = employeeReportHref(row);
      if (!key || site.historical || site.document_only || entries.has(key)) continue;
      const draft = savedReportDraft(readPracticeDraft?.(site.id));
      if (!draft) continue;
      const saved = Date.parse(draft.practice_saved_at);
      const submitted = records.some(record => record.practice_report_id && String(record.object_id) === String(site.id) &&
        ((draft.practice_visit_id && String(record.practice_visit_id) === String(draft.practice_visit_id)) ||
          !Number.isFinite(saved) || !(Date.parse(record.submitted_at) < saved)));
      if (submitted) continue;
      if (Number.isFinite(saved)) row.work_date = new Date(saved).toLocaleDateString('en-CA',{timeZone:'Asia/Vladivostok'});
      entries.set(key,row);
    }
  }
  return [...entries.values()].sort((a,b) =>
    entryDate(b).localeCompare(entryDate(a)) || (Date.parse(journalTime(b)) || 0) - (Date.parse(journalTime(a)) || 0) ||
    idOrder.compare(b.visit_id ?? b.practice_report_id ?? b.assignment_id ?? b.id,a.visit_id ?? a.practice_report_id ?? a.assignment_id ?? a.id)
  );
}

function journalRow(row, hasDraft, onSite) {
  const practice = Boolean(row.practice_report_id || row.practice_object_id);
  const action = reportAction(row, hasDraft);
  const timestamp = journalTime(row);
  const time = arrivalTime(timestamp);
  let note = '';
  if (action.edit) note = practice && action.label === 'Продолжить черновик' && !onSite ? 'Продолжить черновик · Демо' : action.label;
  else if (practice && !onSite) note = time ? 'Демо' : 'Отчёт сдан · Демо';
  else if (row.status === 'assigned') note = 'Прибытие не отмечено';
  else if (row.status === 'cancelled') note = statusNames.cancelled;
  else if (row.status === 'arrived') note = 'Без отчёта';
  else if (!practice && row.status === 'reported' && !row.visit_id && !time) note = 'Архивный отчёт без отметки';
  const siteTitle = practice ? (row.practice_report_id ? 'Сданный отчёт · Демо' : 'Отчёт · Демо') : statusNames[row.status] || 'Смена';
  const title = onSite ? siteTitle : row.object_name || 'Объект смены';
  const originalDate = row.report_work_date && String(row.report_work_date).slice(0,10) !== entryDate(row)
    ? 'Отчёт за ' + dateLabel(row.report_work_date) : '';
  if (row.status === 'reported' && !practice && !onSite && !note && !originalDate) note = 'Отчёт сдан';
  const state = row.departed_at ? 'Убыл в '+arrivalTime(row.departed_at) : row.finished_at ? 'Закончил работу в '+arrivalTime(row.finished_at) : '';
  const description = [note !== title && note, originalDate, state].filter(Boolean).join(' · ');
  const stamp = time ? `<time class="ec-journal-time" datetime="${escapeHtml(timestamp)}" aria-label="${practice ? 'Сдан' : 'Прибытие'} в ${time}">${practice ? 'Сдан' : 'Прибыл'} ${time}</time>` : '';
  return `<li><a class="ec-row ec-journal-row" href="${escapeHtml(action.href)}" data-status="${escapeHtml(row.status || '')}">
    <span class="ec-row-text ec-journal-copy"><strong>${escapeHtml(title)}</strong>${description ? `<span class="ec-journal-note">${description}</span>` : ''}</span>${stamp}${icon('next')}</a></li>`;
}

function journalGroups(rows, hasDraft, onSite = false) {
  const groups = new Map();
  for (const row of rows) {
    const date = entryDate(row);
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date).push(journalRow(row, hasDraft, onSite));
  }
  return [...groups].map(([date, links]) => `<div class="ec-journal-group">
    <h3 class="ec-journal-date">${dateLabel(date) || 'Дата не указана'}</h3>
    <ul class="ec-list ec-journal-list">${links.join('')}</ul></div>`).join('');
}

function journalSection(title, body, link = '') {
  return `<section class="ec-section ec-journal"><div class="ec-section-head"><h2>${title}</h2>${link}</div>${body}</section>`;
}

function documentTaskRow(task, onObject, {permissions = []} = {}) {
  const date = dateLabel(task.due_date);
  const objectLink = !onObject && validId(task.object_id)
    ? `<a href="#employee/objects/${task.object_id}">${escapeHtml(task.object_name)}</a>` : '';
  const state = task.status === 'done' ? 'Сдан' : task.can_submit ? 'К сдаче' : 'Ожидает сдачи';
  const download = canDownloadObjectDocuments(permissions) ? signedFileControl(task.signed_file) : '';
  const receipt = task.status === 'done' && !download
    ? `<span>${task.signed_file ? escapeHtml(task.signed_file.name || 'Файл сохранён') : 'Файл не прикреплён'}</span>` : '';
  const action = task.can_submit ? submissionControl(task.object_id, task.id) : download;
  return `<li class="ec-row ec-document-task"><div class="ec-row-text">
    <strong>${escapeHtml(task.title)}</strong>${objectLink}
    <span>${date ? `Сдать до ${date}` : 'Срок не указан'}</span><span>${state}</span>${receipt}
  </div>${action}</li>`;
}

export function documentTasksContent(tasks, loadError = false, onObject = false, options = {}) {
  if (loadError) return `<p role="alert">Не удалось загрузить список документов.</p>
    <button type="button" class="ec-secondary" data-document-tasks-retry>Повторить загрузку</button>`;
  if (!tasks) return '<p class="ec-muted" role="status">Загрузка поручений…</p>';
  if (!tasks.length) return '<p class="ec-muted">Поручений по документам нет.</p>';
  return `<ul class="ec-list">${tasks.map(task => documentTaskRow(task,onObject,options)).join('')}</ul>`;
}

export function documentTasksPanel(permissions = [], objectId = '') {
  if (!canSubmitObjectDocuments(permissions)) return '';
  const title = objectId ? 'Мои документы по объекту' : 'Поручения по документам';
  return `<section class="ec-section ec-journal" data-document-tasks="${escapeHtml(objectId)}" aria-labelledby="ec-document-tasks-title">
    <header class="ec-section-head"><h2 id="ec-document-tasks-title" tabindex="-1">${title}</h2></header>
    <div data-document-tasks-content>${documentTasksContent()}</div><div role="status" data-document-tasks-message></div>
  </section>`;
}

export function mountDocumentTasks(panel, options) {
  if (!panel) return;
  const content = panel.querySelector('[data-document-tasks-content]');
  const message = panel.querySelector('[data-document-tasks-message]');
  const heading = panel.querySelector('h2');
  const objectId = panel.dataset.documentTasks;
  const endpoint = '/api/employee/document-tasks' + (objectId ? '?object_id=' + encodeURIComponent(objectId) : '');

  async function load(retryButton) {
    if (retryButton) retryButton.disabled = true;
    try {
      const tasks = await options.api(endpoint, undefined, 'GET');
      if (!panel.isConnected) return;
      if (!Array.isArray(tasks)) throw new Error('Некорректный список поручений');
      const visibleTasks = options.separateSubmittedFiles ? tasks.filter(task => !task.signed_file) : tasks;
      panel.hidden = !visibleTasks.length && !retryButton;
      content.innerHTML = documentTasksContent(visibleTasks,false,Boolean(objectId),options);
      bindDocumentSubmissions(content,{...options,onSubmitted(saved,control) {
        if (!panel.isConnected) return;
        const task = tasks.find(item => String(item.id) === control.dataset.requirementId && String(item.object_id) === control.dataset.documentSubmission);
        const row = control.closest('li');
        if (objectId && !options.separateSubmittedFiles) {
          row.insertAdjacentHTML('afterend',documentTaskRow({...task,can_submit:false,status:'done',signed_file:saved.signed_file},true,options));
          const replacement = row.nextElementSibling;
          bindDocumentSubmissions(replacement,options);
        }
        row.remove();
        if (!content.querySelector('li')) content.innerHTML = documentTasksContent([]);
        const download = !objectId && canDownloadObjectDocuments(options.permissions) ? signedFileControl(saved.signed_file) : '';
        message.innerHTML = `Документ «${escapeHtml(task.title)}» сдан.${download}`;
        if (download) bindDocumentSubmissions(message,options);
        options.onSubmitted?.();
        if (panel.ownerDocument.activeElement === panel.ownerDocument.body) heading.focus({preventScroll:true});
      }});
      if (retryButton) heading.focus();
    } catch (error) {
      if (!panel.isConnected) return;
      if (error.status === 403) { panel.hidden = true; return; }
      panel.hidden = false;
      content.innerHTML = documentTasksContent(null, true);
      const retry = content.querySelector('[data-document-tasks-retry]');
      retry.onclick = () => load(retry);
      if (retryButton) retry.focus();
    }
  }
  return load();
}

export function historyPage({day = {}, hasDraft, draftSites, readPracticeDraft} = {}) {
  const rows = journalEntries(day,draftSites,readPracticeDraft);
  return rows.length ? `<section class="ec-journal"><h2 class="ec-sr-only">Записи по дням</h2>${journalGroups(rows,hasDraft)}</section>` : emptyState('В истории пока нет записей');
}

const arrivalError = '<div id="employee-error" role="alert"></div>';
export const arrivalPauseNotice = '<p id="ec-arrival-paused" class="ec-arrival-paused">Деморежим · без GPS и учёта явки.</p>';

export function practiceReportButton(objectId, hasDraft) {
  const {href,label} = reportAction({practice_object_id:objectId},hasDraft);
  return href ? `<a class="ec-primary" href="${href}">${label}${icon('next')}</a>` : '';
}

export function arrivalButton(objectId, arrivalPaused = false) {
  const target = objectId == null ? 'id="mark-arrival"' : `data-arrive-object="${escapeHtml(objectId)}"`;
  const paused = arrivalPaused ? ' disabled aria-describedby="ec-arrival-paused"' : '';
  return `<button type="button" class="ec-primary primary" ${target}${paused}>Отметить прибытие</button>`;
}

export function reportsPage({ day = {}, hasDraft, draftSites, readPracticeDraft, permissions = [] } = {}) {
  const {assignment} = day;
  const history = journalEntries(day,draftSites,readPracticeDraft);
  const latest = history.find(row => row.visit_id && entryDate(row) === day.date);
  const hasPlan = assignment?.status === 'assigned' && !assignment.cancelled_at &&
    !assignment.visit_on_another_date && validId(assignment.id);
  const canMark = hasPlan && (assignment.can_arrive ?? assignment.can_operate);
  const legacyRecord = !assignment?.visit_on_another_date && !assignment?.visit_id &&
    ['reported','arrived'].includes(assignment?.status) ? assignment : null;
  const practiceVisit = history.find(row => row.practice_object_id && row.status !== 'practice_draft' && entryDate(row) === day.date);
  const current = latest || legacyRecord || (hasPlan ? assignment : practiceVisit);
  const action = current && current.status !== 'assigned' ? reportAction(current, hasDraft) : null;
  const assignButton = canMark ? (day.arrival_paused ? practiceReportButton(assignment.object_id,hasDraft) : '') + arrivalButton(null, day.arrival_paused) : '';
  const mainAction = action ? `<a class="ec-primary" href="${action.href}">${action.label}${icon('next')}</a>` : assignButton;
  const pickerLabel = day.arrival_paused ? 'Выбрать объект для отчёта' : latest ? 'Отметить ещё одно прибытие' : 'Я на объекте';
  const other = `<a class="${mainAction ? 'ec-secondary' : 'ec-primary'}" href="#employee/reports/arrival">${pickerLabel}${icon('next')}</a>`;
  const title = current?.object_name || 'Объект смены';
  const time = arrivalTime(current?.arrived_at);
  const unavailable = hasPlan && !canMark ? '<p class="ec-contractor">Прибытие по назначению недоступно</p>' : '';
  const showPlan = latest && hasPlan && (canMark || String(latest.object_id) !== String(assignment.object_id));
  const plan = showPlan
    ? `<div class="ec-plan"><div><h3>Назначение на сегодня</h3><p>${escapeHtml(assignment.object_name || 'Объект смены')}</p>${unavailable}</div>${assignButton}</div>` : '';
  const currentObject = current ? `<div class="ec-day-body">${statusLabel(current.status)}<h2>${escapeHtml(title)}</h2>
    ${time ? `<p class="ec-contractor">Прибытие в ${time}</p>` : ''}
    ${hasPlan && !latest && assignment.contractor_name ? `<p class="ec-contractor">${escapeHtml(assignment.contractor_name)}</p>` : ''}${!latest ? unavailable : ''}</div>` : '';
  const card = `<section class="ec-day" aria-label="Работа на объекте">${currentObject}
    <div class="ec-day-action">${mainAction}${other}</div>${plan}${day.arrival_paused ? arrivalPauseNotice : canMark ? arrivalError : ''}
  </section>`;
  const currentHref = employeeReportHref(current);
  const previous = history.filter(row => employeeReportHref(row) !== currentHref);
  const isPending = row => row.practice_object_id || (row.status === 'arrived' && (row.can_submit_report ?? row.can_operate));
  const pending = previous.filter(isPending);
  const recent = previous.filter(row => !isPending(row) && (row.visit_id || row.practice_report_id)).slice(0,3);
  const historyButton = '<button type="button" class="ec-secondary ec-compact-action" data-employee-route="#employee/reports/history">Вся история</button>';
  const pendingSection = pending.length ? journalSection('Нужно сдать',journalGroups(pending,hasDraft)) : '';
  const recentSection = recent.length ? journalSection('Последние записи',journalGroups(recent,hasDraft),historyButton) :
    history.length ? historyButton : '';
  const contactsTitle = latest && assignment && String(assignment.object_id) !== String(latest.object_id)
    ? 'Контакты · ' + (assignment.object_name || 'Объект назначения') : undefined;
  const contacts = assignment ? assignedContacts(assignment,contactsTitle) : '';
  const planButton = '<button type="button" class="ec-secondary ec-plan-button" data-employee-route="#employee/reports/plan">Открыть план работ</button>';
  const objectsLink = '<a class="ec-secondary ec-plan-button" href="#employee/objects">Мои объекты</a>';
  return `<div class="ec-journal-board"><div>${card}${planButton}${objectsLink}</div><div class="ec-journal-ledger">${documentTasksPanel(permissions)}${pendingSection}${recentSection}</div></div>${contacts}`;
}

export function arrivalPage(sites = [], arrivalPaused = false, hasDraft) {
  const rows = sites.filter(site => !site.historical && !site.document_only && validId(site.id)).map(site => {
    const name = escapeHtml(site.name || 'Объект');
    const address = escapeHtml(site.location);
    if (arrivalPaused) {
      const work = {practice_object_id:site.id};
      const resume = hasDraft?.(work) ? '<span class="ec-row-action">Продолжить черновик</span>' : '';
      return listLink(employeeReportHref(work), name, address, resume);
    }
    return `<li><button type="button" class="ec-row" data-arrive-object="${site.id}">${rowText(name,address)}${icon('next')}</button></li>`;
  });
  if (!rows.length) return emptyState('Нет доступных объектов', arrivalPaused ? 'Сейчас нет площадок для отчёта.' : 'Сейчас нет площадок, на которых можно отметить прибытие.');
  return arrivalPaused ? arrivalPauseNotice + rowsList(rows) : rowsList(rows) + arrivalError;
}

export function objectsPage(items = [], history = []) {
  const sites = items.filter(site => validId(site.id));
  const rows = sites.filter(site => !site.document_only).map(site =>
    listLink('#employee/objects/' + site.id, escapeHtml(site.name || 'Объект'), escapeHtml(site.location))
  );
  const documentRows = sites.filter(site => site.document_only).map(site =>
    listLink('#employee/objects/' + site.id, escapeHtml(site.name || 'Объект'), '')
  );
  const listedIds = new Set(sites.map(site => String(site.id)));
  const pastRows = [];
  for (const shift of history) {
    const id = String(shift.object_id);
    if (!validId(id) || !validId(shift.id) || listedIds.has(id)) continue;
    listedIds.add(id);
    pastRows.push(listLink('#employee/objects/' + id, escapeHtml(shift.object_name || 'Объект смены'), ''));
  }
  if (!pastRows.length && !documentRows.length) {
    return rows.length ? rowsList(rows) : emptyState('Нет доступных объектов', 'Здесь появятся площадки, допущенные к полевым работам.');
  }
  const available = rows.length
    ? `<section class="ec-section"><h2>Доступны для новых работ</h2>${rowsList(rows)}</section>`
    : '<p class="ec-muted">Сейчас нет площадок для новых работ.</p>';
  const documents = documentRows.length ? `<section class="ec-section"><h2>Объекты по документам</h2>${rowsList(documentRows)}</section>` : '';
  const past = pastRows.length ? `<section class="ec-section"><h2>Объекты из моих смен</h2>${rowsList(pastRows)}</section>` : '';
  return available + documents + past;
}

export function objectPage(site, history = [], hasDraft, arrivalPaused = false, practiceReports = [], permissions = []) {
  if (!site || !validId(site.id)) return emptyState('Объект недоступен', 'Вернитесь к списку доступных объектов.');
  const ownShifts = history.filter(shift => String(shift.object_id) === String(site.id));
  const context = site.historical || site.document_only
    ? '<p class="ec-muted">Площадка недоступна для новых работ.</p>'
    : `<div class="ec-site-location">${icon('objects')}<span>${escapeHtml(site.location || 'Место не указано')}</span></div>
      <div class="ec-day-action">${arrivalPaused ? practiceReportButton(site.id,hasDraft) : ''}${arrivalButton(site.id,arrivalPaused)}</div>${arrivalPaused ? arrivalPauseNotice : arrivalError}`;
  const rows = journalEntries({history:ownShifts,arrival_paused:arrivalPaused,
    practice_reports:practiceReports.filter(report => String(report.object_id) === String(site.id))});
  return context + documentTasksPanel(permissions, site.id) + (rows.length ? journalSection('История',journalGroups(rows,hasDraft,true)) : '');
}

function sizeSelect(name, label, current, sizes) {
  const value = String(current ?? '');
  const options = sizes.map(String);
  if (value && !options.includes(value)) options.unshift(value);
  return `<label>${label}<select name="${name}"><option value="">Выберите размер</option>${options.map(size =>
    `<option value="${escapeHtml(size)}"${size === value ? ' selected' : ''}>${escapeHtml(size)}</option>`
  ).join('')}</select></label>`;
}

function profileGroup(key, title, formLabel, fields, facts) {
  const rows = facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${value || 'Не указано'}</dd></div>`).join('');
  return `<section class="ec-profile-group"><details class="ec-edit">
    <summary><h2 class="ec-profile-group-heading"><span class="ec-edit-title">${title}</span><span class="ec-edit-action">
      <span class="ec-edit-start">Изменить</span><span class="ec-edit-resume">Продолжить</span><span class="ec-edit-close">Свернуть</span>
    </span></h2></summary>
    <form data-employee-profile-form="${key}" aria-label="${formLabel}"><div class="ec-form-fields">${fields}</div>
      <div class="ec-profile-actions"><button type="submit" class="ec-primary primary">Сохранить</button>
        <button type="button" data-profile-cancel class="ec-secondary">Отменить</button></div></form>
    </details><dl class="ec-profile-facts">${rows}</dl><p data-profile-message role="status" aria-live="polite"></p></section>`;
}

export function migrateProfileDraft(storage, key) {
  const raw = storage.getItem(key);
  if (raw === null) return;
  let draft;
  try { draft = JSON.parse(raw); } catch { /* An unreadable draft has no recoverable fields. */ }
  const groups = {contacts:['phone','email'], sizes:['clothing_size','shoe_size']};
  for (const [section,names] of Object.entries(groups)) {
    const target = key + ':' + section;
    if (storage.getItem(target) !== null) continue;
    const entries = names.filter(name => typeof draft?.[name] === 'string').map(name => [name,draft[name]]);
    if (entries.length) storage.setItem(target,JSON.stringify(Object.fromEntries(entries)));
  }
  storage.removeItem(key);
}

export function profilePage(profile = {}) {
  const fullName = String(profile.full_name || 'Сотрудник');
  const initials = fullName.trim().split(/\s+/u).slice(0,2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase('ru-RU');
  return `<article class="ec-id-card" data-profile-photo aria-label="Карточка сотрудника">
    <div class="ec-id-main"><div class="ec-id-portrait">
      <span data-photo-initials aria-hidden="true">${escapeHtml(initials)}</span><img data-photo-image alt="Фотография сотрудника" hidden>
      <label class="ec-photo-pick">${icon('camera')}<span class="ec-sr-only" data-photo-action>Добавить фотографию</span>
        <input class="ec-sr-only" type="file" data-photo-input accept="image/jpeg,image/png,image/webp"></label>
    </div><div class="ec-id-text"><h2>${escapeHtml(fullName)}</h2><p>${escapeHtml(profile.position || 'Должность не указана')}</p>
      ${profile.callsign ? `<p class="ec-id-callsign">Позывной <strong>${escapeHtml(profile.callsign)}</strong></p>` : ''}</div></div>
    <p role="status" data-photo-message></p></article>
    <section class="ec-profile-work"><header class="ec-section-head"><h2 data-year-heading>Итоги работы</h2>
      <button type="button" class="ec-secondary ec-compact-action" data-employee-route="#employee/profile/results">Все итоги</button></header>
      <div data-profile-year><p class="ec-muted" role="status">Загрузка показателей…</p></div></section>
    <nav class="ec-profile-menu" aria-label="Разделы профиля">${rowsList([
      listLink('#employee/profile/personal','Личные данные',''),
      listLink('#employee/profile/equipment','Техника и спецодежда','Выданные расходники и оборудование'),
      listLink('#employee/reports/history','Мои выезды и отчёты',''),
      listLink('#employee/profile/documents','Документы и допуски','В разработке'),
    ])}</nav>`;
}

export function profileDetailsPage(profile = {}, section) {
  if (section === 'equipment') {
    const fields = sizeSelect('clothing_size','Размер одежды',profile.clothing_size,[40,42,44,46,48,50,52,54,56,58,60,62])
      + sizeSelect('shoe_size','Размер обуви',profile.shoe_size,[35,36,37,38,39,40,41,42,43,44,45,46,47]);
    const sizes = [['Размер одежды',escapeHtml(profile.clothing_size)],['Размер обуви',escapeHtml(profile.shoe_size)]];
    return `<section class="ec-section" data-personal-stock><h2>Что мне выдано</h2>
      <div data-stock-content><p role="status">Загрузка комплекта…</p></div><p role="status" data-stock-message></p></section>
      <div class="ec-person">${profileGroup('sizes','Мои размеры','Мои размеры',fields,sizes)}</div>`;
  }
  if (section !== 'personal') return '';
  const name = escapeHtml(profile.full_name || 'Сотрудник');
  const contacts = [
    ['Телефон', escapeHtml(maskContactPhone(profile.phone))], ['Личная почта', escapeHtml(profile.email).replace('@', '@<wbr>')],
  ];
  const birthdayLabel = dateLabel(profile.birth_date);
  const birthdayValue = birthdayLabel ? String(profile.birth_date).slice(0,10) : '';
  const identityTitle = `<span class="ec-profile-name">${name}</span><span class="ec-profile-role">${escapeHtml(profile.position || 'Должность не указана')}</span>`;
  const identityFields = `<label>ФИО<input name="full_name" type="text" autocomplete="name" maxlength="200" value="${escapeHtml(profile.full_name)}"></label>
    <label>Дата рождения<input name="birth_date" type="date" autocomplete="bday" value="${escapeHtml(birthdayValue)}"></label>
    <label><span>Позывной <span class="ec-field-optional">(необязательно)</span></span><input name="callsign" type="text" autocomplete="nickname" maxlength="40" value="${escapeHtml(profile.callsign)}"></label>`;
  const contactFields = `<label>Телефон<input name="phone" type="tel" autocomplete="tel" maxlength="32" value="${escapeHtml(profile.phone)}"></label>
        <label>Личная почта<input name="email" type="email" autocomplete="email" maxlength="200" value="${escapeHtml(profile.email)}"></label>`;
  const birthday = birthdayLabel || (profile.birth_date ? 'Проверьте дату' : 'Не указана');
  const identityFacts = [['Дата рождения', birthday], ['Позывной', escapeHtml(profile.callsign) || 'Не указан']];
  return `<div class="ec-person">${profileGroup('identity',identityTitle,'Личные данные',identityFields,identityFacts)}
    ${profileGroup('contacts','Контакты','Контакты',contactFields,contacts)}</div>`;
}

export function futurePage(section) {
  const descriptions = {
    chat: 'Здесь появится рабочая переписка.',
    knowledge: 'Здесь появятся инструкции и памятки для работы на объекте.',
    documents: 'Здесь можно будет посмотреть документы, допуски к работам и сроки их действия.',
  };
  return Object.hasOwn(descriptions,section) ? emptyState('В разработке',descriptions[section]) : '';
}
