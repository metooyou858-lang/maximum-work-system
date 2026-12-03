import { bindReturns, correctionSeed, employeeRevision } from './reports/report-revision.js';
import { bindWorkPlan, planRows, workPlanPage } from './employee/employee-work-plan.js';
import { bindVisitEvents, fullDowntime, problemList, visitEventPanel } from './employee/employee-visit-events.js';
import { employeeFrame, employeeReportOrigin, employeeReportHref, parseEmployeeRoute, reportsPage, mountDocumentTasks, historyPage, arrivalPage, arrivalButton, arrivalPauseNotice, practiceReportButton, shiftDetails, objectsPage, objectPage, profilePage, profileDetailsPage, futurePage, migrateProfileDraft, savedReportDraft } from './employee/employee-cabinet.js';
import { bindEmployeeProfilePhoto } from './employee/employee-profile-photo.js';
import { mountProfileYear } from './employee/employee-profile-results.js';
import { mountPersonalStock } from './employee/employee-stock.js';
import { employeeReportView, compactStock, compactReportLine, reportLineFields, readReportLine, repeatedDrillingParameters, bindCompactReport } from './employee/employee-report.js';
import { bindMeasurements, bindReportDownloads, measurementFiles, measurementPayload } from './reports/report-measurements.js';
import { objectEditor, objectDetails, loadObjectReportList, reportItemSummary, reportAdditionsView, objectContactEditorRow, documentChangeLabel } from './objects/object-editor.js';
import { getContactLevels, mountContactLevelSettings } from './settings/contact-level-settings.js';
import { bindDocumentSubmissions } from './shared/document-submission.js';
import { documentTasksPanel as managerOwnDocumentsPanel } from './employee/employee-cabinet.js';
import { objectInput as readObjectInput, sameObjectValue, canEditObjectDraftField, objectEditSectionFields, allowedDocumentAction, rebaseDocumentAction } from './objects/object-form.js';
import { initializeObjectMap } from './objects/object-map.js';
import { canSubmitObjectDocuments, permissionOptions, objectFieldGroups } from './shared/access-policy.js';
import { objectsList, objectListResults, objectResultsUpdater } from './objects/objects-list.js';
import { phoneMask, maskContactPhone, normalizeContactPhone, bindContactPhoneInput } from './shared/phone.js';
import { mountObjectMaterials } from './objects/object-materials.js';
import { mountWarehouse, warehousePage, consumableFields, submittedConsumables, openOperation, warehousePopup, warehousePopupHeader, warehouseEquipmentHistory, equipmentLocationFacts, canMoveEquipment, canCancelEquipmentHandoff, equipmentMoveLabel, bindObjectWarehouse } from './warehouse/warehouse-view.js';
import { bindPaymentImport } from './objects/object-payment-import.js';

const root = document.querySelector('#cabinet');
bindReportDownloads(root,api);
const resources = {
  workday: { title: 'Рабочий день' },
  objects: { title: 'Объекты', singular: 'объект', action: 'Добавить объект', fields: [] },
  employees: {
    title: 'Сотрудники', singular: 'сотрудника', action: 'Добавить сотрудника',
    columns: [['full_name', 'ФИО'], ['birth_date', 'Дата рождения'], ['clothing_size', 'Одежда'], ['shoe_size', 'Обувь']],
    fields: [
      ['full_name', 'ФИО', 'text'],
      ['position', 'Должность', 'text'],
      ['email', 'Личный email', 'email'],
      ['phone', 'Телефон', 'tel'],
      ['photo', 'Фотография', 'file'],
      ['birth_date', 'Дата рождения', 'date'],
      ['clothing_size', 'Размер одежды', 'select', ['40', '42', '44', '46', '48', '50', '52', '54', '56', '58', '60', '62']],
      ['shoe_size', 'Размер обуви', 'select', ['35', '36', '37', '38', '39', '40', '41', '42', '43', '44', '45', '46', '47']],
    ],
  },
  equipment: { title: 'Оборудование', action: 'Добавить оборудование', fields: [['name', 'Название'], ['inventory_number', 'Инвентарный номер'], ['equipment_type', 'Тип оборудования'], ['serial_number', 'Серийный номер']] },
  warehouse: { title: 'Склад' },
  settings: { title: 'Системные настройки' },
};
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
let token = sessionStorage.getItem('maximum-work-token');
let user = null;
let current = 'workday';
let items = [];
const objectListState = { query: '', stage: '', order: 'recent', view: 'grid' };
let objectListReturn = null;
let renderedManagerScreen = '';
let editing = null;
let objectEditBase = null;
let objectDialogState = null;
let objectFormSaving = false;
let objectDialogClosing = false;
let objectDialogAnimations = [];
let objectPendingContractFile = null;
let paymentImportController = null;
let materialsController = null;
let viewing = null;
let animatedObjectId = null;
let objectEntryAnimations = [];
let photoUrl = null;
const routeKey = 'maximum-work-route';
const mobileMenuViewport = matchMedia('(max-width: 760px)');
const accessOptions = permissionOptions;
let settingsSection = 'access';
let accessEmployeeId = null;
let emailFormOpen = false;
let workDayDate = new Date().toLocaleDateString('en-CA');
let employeeProfile = null;
let employeeDay = null;
let employeeCatalog = { works: [], purposes: [] };
let employeePlans = {items:[],schedule:[]};
let activeCorrection = null;
let reportDraft = [];
let reportSummaryDraft = '';
let employeeStock = [];
let employeeStockError = '';
let employeeStockRequest = 0;
let draftOwner = '';
let editingAddition = false;
let employeeRoute = null;
let employeeSites = [];
let employeeArrivalPaused = false;
let employeeDeliveryDraft = null;
let openReportLine = 0;
let employeeLoadVersion = 0;
let stockTimer;
let checkingStock = false;
const employeeToday = () => new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Vladivostok'});
function workStorageId(work) {
  if (work.practice_object_id) return 'practice-site-' + work.practice_object_id;
  if (work.practice_report_id) return 'practice-report-' + work.practice_report_id;
  return work.assignment_id ?? (work.visit_id != null ? 'visit-' + work.visit_id : work.id);
}
const reportCommandKey = (work,kind) => 'maximum-report-' + kind + ':' + user.id + ':' + workStorageId(work);
const arrivalCommandKey = () => 'maximum-visit-arrival:' + user.id;
const employeeWorkApi = work => work.visit_id != null
  ? '/api/employee/visits/' + work.visit_id : '/api/employee/work-day/' + work.id;
const consumptionDraft = new Map();
let warehouseView = 'stock';
const canViewMaterials = () => can('view_warehouse') || can('manage_warehouse');
const can = permission => user?.permissions?.includes(permission);
const hasManagerAccess = () => ['manage_employees', 'view_objects', 'manage_equipment', 'manage_assignments', 'manage_settings', 'manage_access', 'view_warehouse', 'manage_warehouse'].some(can);
const sectionAllowed = key => ({workday:can('manage_assignments'),warehouse:canViewMaterials() || can('manage_equipment'),objects:can('view_objects'),employees:can('manage_employees'),equipment:can('manage_equipment'),settings:can('manage_settings') || can('manage_access')})[key];
const firstSection = () => ['workday','objects','employees','warehouse','settings'].find(sectionAllowed);
const apiRoot = '/manager';

function savedRoute() {
  const settings = /^#settings\/(access|email|contact-levels)$/.exec(location.hash);
  if (settings) return { current: 'settings', mode: settings[1] };
  const warehouse = /^#warehouse\/(list|equipment|journal|reviews|supply)$/.exec(location.hash);
  if (warehouse) return {current:'warehouse',mode:warehouse[1]};
  const hash = /^#(workday|objects|employees|equipment|warehouse)\/(list|view|edit|create)(?:\/(\d+))?$/.exec(location.hash);
  if (hash) return { current: hash[1], mode: hash[2], id: hash[3] ? (hash[1] === 'equipment' ? hash[3] : Number(hash[3])) : null };
  try {
    const route = JSON.parse(sessionStorage.getItem(routeKey));
    return route && resources[route.current] ? route : null;
  } catch { return null; }
}
function storeRoute() {
  const record = viewing || editing;
  const mode = current === 'warehouse' ? (warehouseView === 'stock' ? 'list' : warehouseView) : viewing ? 'view' : editing?.id ? 'edit' : editing && !(current === 'objects' && objectDialogState?.creating) ? 'create' : 'list';
  const route = { current, mode: current === 'settings' ? settingsSection : mode, id: record?.id || null };
  sessionStorage.setItem(routeKey, JSON.stringify(route));
  const hash = `#${route.current}/${route.mode}${route.id ? `/${route.id}` : ''}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
}

async function api(path, input, method = 'POST', timeout = 10000) {
  let response;
  try {
    response = await fetch(`${apiRoot}${path}`, { method, signal: AbortSignal.timeout(timeout), headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(input === undefined ? {} : { body: JSON.stringify(input) }) });
  } catch { throw new Error(`Не удалось связаться с сервером за ${timeout / 1000} секунд. Проверьте соединение и повторите попытку.`); }
  if (response.status === 204) return null;
  let result;
  try { result = await response.json(); } catch { throw new Error('Сервер вернул некорректный ответ. Перезапустите приложение и повторите попытку.'); }
  if (!response.ok) { const error = new Error(result.error || 'Не удалось выполнить действие.'); error.status = response.status; error.code = result.code; throw error; }
  return result;
}
function loginView(message = '') {
  document.title = 'Вход · MAXIMUM';
  draftOwner = ''; consumptionDraft.clear();
  employeeRoute = null; employeeDay = null; employeeProfile = null; employeeDeliveryDraft = null; editingAddition = false; ++employeeLoadVersion;
  clearTimeout(stockTimer);
  materialsController?.destroy(); materialsController = null;
  if (/^#activate=/.test(location.hash)) return activationView(message);
  root.innerHTML = `<main class="login cabinet-signin"><section aria-labelledby="signin-title">
    <header><p class="signin-brand">MAXIMUM <span>Учёт работ</span></p><h1 id="signin-title">Вход в кабинет</h1></header>
    ${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}
    <form id="login-form">
      <div class="control"><label for="login">Логин</label><input id="login" name="login" autocomplete="username" maxlength="64" required></div>
      <div class="control"><label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="current-password" aria-describedby="password-hint"><small id="password-hint" class="field-note">При временном входе без пароля оставьте поле пустым.</small></div>
      <button class="primary" type="submit">Войти</button>
    </form>
  </section></main>`;
  document.querySelector('#login-form').onsubmit = submitLogin;
}
function noAccessView() {
  root.innerHTML = `<main class="login"><section><h1>Доступ ещё не выдан</h1><p>Учётная запись активна. Сотрудник с правом управления доступом может открыть нужные разделы.</p><button class="primary" id="refresh-access">Проверить доступ</button><button id="logout">Выйти</button></section></main>`;
  document.querySelector('#refresh-access').onclick = restore;
  document.querySelector('#logout').onclick = logoutToLogin;
}
function passwordSetupView(message = '') {
  root.innerHTML = `<main class="login"><section><p class="eyebrow">MAXIMUM · первый вход</p><h1>Создайте пароль</h1><p>Для безопасности задайте постоянный пароль. Без этого открыть кабинет нельзя.</p><div id="password-setup-error">${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}</div><form id="password-setup-form"><div class="control"><label for="new-password">Новый пароль</label><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="14" aria-describedby="new-password-hint" required><small id="new-password-hint" class="field-note">Не менее 14 символов.</small></div><div class="control"><label for="password-confirmation">Повторите пароль</label><input id="password-confirmation" name="password_confirmation" type="password" autocomplete="new-password" minlength="14" required></div><button class="primary" type="submit">Сохранить пароль и войти</button><button class="login-secondary" id="password-setup-logout" type="button">Вернуться ко входу</button></form></section></main>`;
  document.querySelector('#password-setup-form').onsubmit = submitPasswordSetup;
  document.querySelector('#password-setup-logout').onclick = logoutToLogin;
}
function activationView(message = '') {
  root.innerHTML = `<main class="login"><section><p class="eyebrow">MAXIMUM · приглашение</p><h1>Активируйте учётную запись</h1><p>Придумайте логин и пароль для входа в рабочий кабинет.</p>${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}<form id="activation-form"><div class="control"><label for="login">Логин</label><input id="login" name="login" autocomplete="username" maxlength="64" required></div><div class="control"><label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="14" required></div><button class="primary" type="submit">Активировать учётную запись</button></form></section></main>`;
  document.querySelector('#activation-form').onsubmit = submitActivation;
}
async function submitLogin(event) {
  event.preventDefault();
  const form = event.currentTarget; const button = form.querySelector('button'); button.disabled = true;
  try {
    const result = await api('/api/auth/login', Object.fromEntries(new FormData(form)));
    token = result.token; user = result.user; sessionStorage.setItem('maximum-work-token', token);
    if (user.password_change_required) passwordSetupView();
    else await openOwnCabinet();
  } catch (error) { token = null; user = null; sessionStorage.removeItem('maximum-work-token'); loginView(error.message); }
}
function openOwnCabinet() {
  const personal = can('employee_cabinet') && user.employee_id;
  if (personal && (location.hash.startsWith('#employee/') || !hasManagerAccess())) return loadEmployee();
  if (hasManagerAccess()) return load(true);
  noAccessView();
}
async function logoutToLogin() {
  if (user) {
    sessionStorage.removeItem(profileDraftKey());
    for (const section of profileSections) sessionStorage.removeItem(profileDraftKey(section));
  }
  try { await api('/api/auth/logout', {}, 'POST'); } finally { token = null; user = null; sessionStorage.removeItem('maximum-work-token'); sessionStorage.removeItem(routeKey); history.replaceState(null, '', location.pathname); loginView(); }
}
async function submitPasswordSetup(event) {
  event.preventDefault();
  const form = event.currentTarget; const button = form.querySelector('[type="submit"]'); const error = document.querySelector('#password-setup-error'); button.disabled = true; error.innerHTML = '';
  let passwordChanged = false;
  try {
    const result = await api('/api/auth/password', Object.fromEntries(new FormData(form)), 'PUT');
    passwordChanged = true;
    token = result.token; user = result.user; sessionStorage.setItem('maximum-work-token', token);
    await openOwnCabinet();
  } catch (caught) {
    if (passwordChanged) { token = null; user = null; sessionStorage.removeItem('maximum-work-token'); return loginView('Пароль сохранён. Войдите с новым паролем.'); }
    button.disabled = false; error.innerHTML = `<div class="error" role="alert">${escapeHtml(caught.message)}</div>`;
  }
}
async function submitActivation(event) {
  event.preventDefault();
  const form = event.currentTarget; const button = form.querySelector('button'); button.disabled = true;
  const input = Object.fromEntries(new FormData(form));
  try {
    await api('/api/auth/activate', { ...input, token: decodeURIComponent(location.hash.slice('#activate='.length)) });
    history.replaceState(null, '', location.pathname);
    const result = await api('/api/auth/login', input);
    token = result.token; user = result.user; sessionStorage.setItem('maximum-work-token', token);
    await openOwnCabinet();
  } catch (error) { button.disabled = false; activationView(error.message); }
}
async function restore() {
  if (!token) return loginView();
  try {
    const session = await api('/api/auth/session', undefined, 'GET'); user = session.user;
    if (user.password_change_required) passwordSetupView();
    else await openOwnCabinet();
  } catch { token = null; sessionStorage.removeItem('maximum-work-token'); loginView('Сеанс завершён. Войдите снова.'); }
}
function openObjectReports(object, trigger) {
  if (root.querySelector('dialog[open]')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'object-edit-dialog warehouse-dialog object-reports-dialog';
  dialog.setAttribute('aria-labelledby', 'object-reports-title');
  dialog.innerHTML = warehousePopupHeader('Отчёты сотрудников', object.official_name || object.name, 'object-reports-title')
    + '<div class="object-edit-fields warehouse-detail-body"></div>';
  const body = dialog.querySelector('.warehouse-detail-body');
  const popup = warehousePopup(dialog, { onDismiss: () => popup.close(() => {
    dialog.remove();
    if (trigger.isConnected) trigger.focus({ preventScroll:true });
  }) });
  async function load() {
    dialog.querySelector('h2').focus({ preventScroll:true });
    body.innerHTML = '<p class="object-warehouse-empty" role="status">Загружаем отчёты…</p>';
    try {
      const html = await loadObjectReportList(object.id, api, escapeHtml,can('manage_assignments'));
      if (dialog.isConnected && !popup.closing) {
        body.innerHTML=html;
        bindReturns(body,{api,reload:load});
      }
    } catch (error) {
      if (!dialog.isConnected || popup.closing) return;
      body.innerHTML = `<p class="object-warehouse-empty" role="alert">${escapeHtml(error.message)}</p>`;
      if (!error.status || error.status >= 500) {
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.textContent = 'Повторить загрузку';
        retry.addEventListener('click', load);
        body.append(retry);
      }
    }
  }
  root.append(dialog);
  popup.open();
  void load();
}

function draftFromReportForm() {
  const form = document.querySelector('#report-form');
  if (!form) return reportDraft;
  reportSummaryDraft = form.querySelector('[name="report_text"]')?.value || '';
  return [...form.querySelectorAll('.report-line')].map(readReportLine);
}

const employeeTitles = {reports:'Отчёты', history:'Вся история', arrival:'Я на объекте', visit:'Посещение', visitEdit:'Отчёт', practiceEdit:'Отчёт', practiceReport:'Сданный отчёт', objects:'Объекты', object:'Объект', chat:'Чат', knowledge:'База знаний', profile:'Профиль', personal:'Личные данные', results:'Итоги работы', documents:'Документы и допуски', equipment:'Техника и спецодежда', report:'Смена', edit:'Отчёт за смену'};

function openEmployeeReport(hash, replace = false) {
  const origin = employeeReportOrigin(parseEmployeeRoute(hash), employeeRoute, employeeDay, history.state?.employeeReport, user.employee_id);
  const state = origin ? {employeeReport:origin} : null;
  if (origin?.href === '#employee/reports/history' && history.state?.profileHistory) state.profileHistory = true;
  if (replace) history.replaceState(state, '', hash);
  else history.pushState(state, '', hash);
  return loadEmployee();
}

root.addEventListener('click', event => {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const control = event.target.closest?.('.employee-app :is(a[href],button[data-employee-route])');
  if (!control || control.target || !employeeRoute) return;
  const buttonRoute = control.dataset.employeeRoute;
  const hash = buttonRoute || control.hash;
  const target = parseEmployeeRoute(hash)?.section;
  if (target === 'history' && ['profile','report','visit','practiceEdit','practiceReport'].includes(employeeRoute.section)) {
    event.preventDefault();
    const state = employeeRoute.section === 'profile' ? {profileHistory:true} :
      {employeeHistoryFocus:location.hash, profileHistory:Boolean(history.state?.profileHistory)};
    history.pushState(state, '', hash);
    void loadEmployee();
    return;
  }
  if (!['report','edit','visit','visitEdit','practiceEdit','practiceReport'].includes(target)) {
    if (buttonRoute && target) location.hash = hash;
    return;
  }
  if (employeeRoute.section === 'history') {
    history.replaceState({...history.state, employeeHistoryFocus:hash}, '');
  }
  event.preventDefault();
  void openEmployeeReport(hash);
});

function employeeShell(content, title = employeeTitles[employeeRoute.section]) {
  const {section, id} = employeeRoute;
  const origin = employeeReportOrigin(employeeRoute, null, employeeDay, history.state?.employeeReport, user.employee_id);
  let reportParent = ['reports','Отчёты'];
  if (origin?.href === '#employee/reports/history') reportParent = ['reports/history','К истории'];
  if (origin?.href === '#employee/reports/arrival') reportParent = ['reports/arrival','К выбору объекта'];
  if (origin?.href.startsWith('#employee/objects/')) reportParent = [origin.href.slice('#employee/'.length),'К объекту'];
  const editLabel = employeeDay?.assignment?.status === 'reported' ? 'К отчёту' : section === 'visitEdit' ? 'К посещению' : 'К смене';
  const parents = {objects:['reports','К отчётам'], object:['objects','Объекты'], arrival:['reports','Отчёты'], history:['reports','Отчёты'], practiceEdit:reportParent, practiceReport:reportParent, visit:reportParent, visitEdit:['reports/visits/' + id,editLabel], report:reportParent, edit:['shifts/' + id,editLabel], documents:['profile','Профиль']};
  const fromProfile = ['personal','equipment','results'].includes(section) || (section === 'history' && history.state?.profileHistory);
  const parent = section === 'workPlan' ? ['reports','К журналу'] : fromProfile ? ['profile','К профилю'] : parents[section];
  const deliveries = root.querySelector('[data-my-supply-shipments]');
  if (deliveries) {
    const unsubmitted = deliveries.querySelector('[data-delivery-form]') ||
      [...deliveries.querySelectorAll('[name="delivered_at"]')].some(field => field.value);
    employeeDeliveryDraft = unsubmitted && deliveries.getAttribute('aria-busy') !== 'true' ? deliveries : null;
  }
  document.title = `${title} · MAXIMUM`;
  root.innerHTML = employeeFrame({route:employeeRoute, title, content, dayDate:employeeDay?.date, backHref:parent && '#employee/' + parent[0], backLabel:parent?.[1], managerAccess:hasManagerAccess()});
  root.querySelector('#logout')?.addEventListener('click',logoutToLogin);
  root.querySelector('#manager-cabinet')?.addEventListener('click',() => { location.hash = '#' + firstSection() + '/list'; });
}

employeeTitles.workPlan = 'План работ';

function reportDraftKey(assignment) {
  if(activeCorrection) return 'maximum-work-correction:'+user.id+':'+workStorageId(assignment)+':'+activeCorrection.version+':'+activeCorrection.itemId;
  return `maximum-work-draft:${user.id}:${workStorageId(assignment)}:${assignment.status === 'reported' ? 'addition' : 'primary'}`;
}

function hasReportDraft(work) {
  return Boolean(savedReportDraft(sessionStorage.getItem(reportDraftKey(work))));
}

function persistReportDraft() {
  if (!draftOwner) return;
  const draft = {items:reportDraft, text:reportSummaryDraft, stock:[...consumptionDraft], open:openReportLine};
  if (employeeDay?.assignment?.practice_object_id) {
    draft.practice_saved_at = new Date().toISOString();
    draft.practice_visit_id = employeeDay.assignment.practice_visit_id;
  }
  sessionStorage.setItem(draftOwner, JSON.stringify(draft));
}

function employeeJournalOptions() {
  return {day:employeeDay,hasDraft:hasReportDraft,draftSites:employeeDay.draftSites,permissions:user.permissions,
    readPracticeDraft:id => sessionStorage.getItem(reportDraftKey({practice_object_id:id}))};
}

function restoreReportDraft(assignment) {
  draftOwner = reportDraftKey(assignment);
  let draft;
  try { draft = JSON.parse(sessionStorage.getItem(draftOwner)); } catch { sessionStorage.removeItem(draftOwner); }
  reportDraft = Array.isArray(draft?.items) ? draft.items : [];
  reportSummaryDraft = draft?.text || '';
  openReportLine = draft && (draft.open === null || Number.isInteger(draft.open)) ? draft.open : 0;
  consumptionDraft.clear();
  for (const [id, quantity] of draft?.stock || []) consumptionDraft.set(id, quantity);
}

function employeeEditor(work) {
  const idle = fullDowntime(work);
  if (!idle && !employeeCatalog.works.length) return '<p role="alert">В справочнике пока нет работ для отчёта.</p>';
  if (!idle && !reportDraft.length) reportDraft = [{}];
  const lines = (idle && !activeCorrection ? [] : reportDraft).map((row,index) => {
    const name = employeeCatalog.works.find(work => String(work.id) === String(row.catalog_item_id))?.name;
    const fields = reportLineFields(row,index,employeeCatalog,!activeCorrection && reportDraft.length > 1);
    return compactReportLine(fields,row,index,index === openReportLine,name);
  }).join('');
  const stock = compactStock(consumableFields(employeeStock,consumptionDraft,employeeStockError),consumptionDraft);
  const submitLabel = editingAddition ? 'Сохранить дополнение' : 'Сдать отчёт';
  if(activeCorrection) return `<form id="report-form" class="employee-report"><h2>Исправить строку</h2><p>${escapeHtml(work.revision.history.at(-1).reason)}</p><div class="report-lines">${lines}</div><button type="submit" class="primary submit-report">Сдать исправление</button><button id="cancel-addition" class="ec-secondary" type="button">Отменить ввод</button><p id="employee-error" role="alert"></p></form>`;
  const summaryLabel = editingAddition ? 'Комментарий к дополнению' : 'Итог смены';
  return `<form id="report-form" class="employee-report">
    ${idle ? '<h2 class="employee-review-heading">Отчёт о простое</h2>' : ''}
    <div class="report-lines">${lines}</div>
    <div class="employee-report-review">
      ${idle ? '' : stock}
      <details class="employee-summary-note"${reportSummaryDraft ? ' open' : ''}>
        <summary>${summaryLabel}</summary><textarea id="employee-report-text" aria-label="${summaryLabel}" name="report_text" maxlength="2000" rows="2">${escapeHtml(reportSummaryDraft)}</textarea>
      </details>
      <button class="primary submit-report" type="submit">${submitLabel}</button>
      ${idle ? '' : '<button class="add-report-line" id="add-report-line" type="button">Добавить работу</button>'}
      <button type="button" id="cancel-addition" class="ec-secondary">Отменить ввод</button>
    </div><div id="employee-error" role="alert"></div></form>`;
}

function showEmployeeShift(assignment) {
  const reported = assignment.status === 'reported';
  const editing = ['edit','visitEdit','practiceEdit'].includes(employeeRoute.section);
  const practice = assignment.practice_object_id || assignment.practice_report_id;
  const title = practice ? employeeTitles[employeeRoute.section] :
    editing ? (reported ? 'Дополнение к отчёту' : 'Отчёт за смену') : (reported ? 'Сданный отчёт' : assignment.visit_id ? 'Посещение' : 'Смена');
  const reportDate = String(assignment.report_work_date || assignment.visit_work_date || employeeDay.date).slice(0,10);
  const year = editing && reportDate.slice(0,4) === employeeToday().slice(0,4) ? undefined : 'numeric';
  const date = new Date(reportDate + 'T12:00:00Z').toLocaleDateString('ru-RU',{day:'numeric',month:'long',year,timeZone:'UTC'});
  const time = assignment.arrived_at && new Date(assignment.arrived_at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Vladivostok'});
  const stamp = time && !reported ? ' · Прибытие в ' + time : '';
  const context = `<div class="ec-shift-context"><strong>${escapeHtml(assignment.object_name)}</strong><span>${escapeHtml(date + stamp + (practice ? ' · Демо' : ''))}</span></div>`;
  const href = employeeReportHref(assignment);
  const canSubmit = ['arrived','practice'].includes(assignment.status) && assignment.can_submit_report;
  const pending = reported && sessionStorage.getItem(reportCommandKey(assignment,'addition'));
  const primaryPending = sessionStorage.getItem(reportCommandKey(assignment,'primary'));
  const retry = '<p role="status">Отправка дополнения ещё не подтверждена.</p><button type="button" id="retry-addition">Проверить сохранение</button>';
  let content;
  if (activeCorrection) {
    content=employeeEditor(assignment);
  } else if (primaryPending) {
    content = '<p role="status">Отправка отчёта ещё не подтверждена.</p><button type="button" id="retry-primary">Проверить сохранение</button><p id="employee-error" role="alert"></p>';
  } else if (reported && !editing) {
    const view = pending ? {...assignment,can_operate:false} : assignment;
    content = employeeReportView({assignment:view,escapeHtml,reportItemSummary,submittedConsumables,reportAdditionsView}) + (pending ? retry : '') + '<p id="addition-notice" role="alert"></p>';
  } else if (pending) {
    content = retry + '<p id="addition-notice" role="alert"></p>';
  } else if (editing && (canSubmit || (reported && assignment.can_operate && !fullDowntime(assignment)))) {
    content = employeeEditor(assignment);
  } else if (!editing && canSubmit) {
    content = `<a class="ec-primary" href="${href}/edit">${hasReportDraft(assignment) ? 'Продолжить черновик' : 'Заполнить отчёт'}</a>`;
  } else if (!editing && assignment.status === 'assigned' && assignment.can_operate && employeeDay.date === employeeToday()) {
    content = employeeArrivalPaused ? practiceReportButton(assignment.object_id,hasReportDraft) + arrivalButton(null,true) + arrivalPauseNotice : '<a class="ec-primary" href="#employee/reports">Отметить прибытие</a>';
  } else {
    const message = assignment.status === 'cancelled' ? 'Назначение отменено.' : assignment.status === 'assigned' ? 'Прибытие по этой смене не отмечено.' : 'Смена доступна для просмотра.';
    content = `<p>${message}</p>`;
  }
  const storageKey = 'maximum-visit-event:'+user.id+':'+workStorageId(assignment);
  if(reported && !activeCorrection && !editing) content=employeeRevision(assignment,href)+content;
  const events = activeCorrection ? '' : visitEventPanel(assignment,{escapeHtml,paused:employeeArrivalPaused,pending:sessionStorage.getItem(storageKey)});
  const details = editing || activeCorrection ? '' : shiftDetails(assignment);
  const body = reported && !editing ? events + content : content + events;
  employeeShell(context + body + details,activeCorrection ? 'Исправление отчёта' : title);
  bindVisitEvents(root,assignment,{api,storageKey,onSaved:row => {
    if (assignment.practice_object_id && row.practice_report_id) {
      employeeDay.assignment = row;
      void openEmployeeReport(employeeReportHref(row),true);
      return;
    }
    Object.assign(assignment,row);
    renderEmployee();
  }});
  root.querySelector('#retry-addition')?.addEventListener('click',() => sendEmployeeReport(assignment,'addition'));
  root.querySelector('#retry-primary')?.addEventListener('click',() => sendEmployeeReport(assignment,'primary'));
  if (root.querySelector('#report-form')) bindEmployeeEditor(assignment);
}

const profileSections = ['identity','contacts','sizes'];
function profileDraftKey(section) {
  const key = 'maximum-work-profile-draft:' + user.id;
  return section ? key + ':' + section : key;
}
const pendingProfileSaves = new Map();

function profileChanges(form, initialValues) {
  return Object.fromEntries([...new FormData(form)].filter(([key,value]) => initialValues.get(key) !== value));
}

function clearProfileFieldError(field) {
  field.closest('label')?.querySelector('.ec-profile-field-error')?.remove();
  field.removeAttribute('aria-invalid');
  field.removeAttribute('aria-describedby');
}

function showProfileFieldError(field, text, focus = true) {
  clearProfileFieldError(field);
  const feedback = document.createElement('small');
  feedback.className = 'ec-profile-field-error';
  feedback.id = 'profile-' + field.name + '-error';
  feedback.textContent = text;
  field.after(feedback);
  field.setAttribute('aria-invalid','true');
  field.setAttribute('aria-describedby',feedback.id);
  if (focus) field.focus();
}

function profileFieldError(field) {
  const value = field.value.trim();
  if (field.name === 'full_name' && (!value || value.length > 200)) return 'Укажите ФИО длиной до 200 символов.';
  if (field.name === 'birth_date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value > employeeToday() || field.validity.badInput)) {
    return 'Укажите дату рождения не позже сегодняшнего дня.';
  }
  if (field.name === 'callsign' && value.length > 40) return 'Введите позывной длиной до 40 символов.';
  if (field.name === 'phone') {
    try { if (normalizeContactPhone(value)) return ''; } catch { /* Show a field-specific hint below. */ }
    return 'Введите полный номер, например +7 (999) 123-45-67.';
  }
  if (field.name === 'email' && (!field.validity.valid || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(value))) {
    return 'Введите адрес целиком, например name@example.ru.';
  }
  return field.tagName === 'SELECT' && !value ? 'Выберите размер из списка.' : '';
}

function bindEmployeeProfileForm(form) {
  const editor = form.closest('details');
  const message = form.closest('.ec-profile-group').querySelector('[data-profile-message]');
  const birthday = form.elements.namedItem('birth_date');
  if (birthday) {
    birthday.min = '0001-01-01';
    birthday.max = employeeToday();
  }
  // A legacy value in an untouched field must not block a partial update.
  form.noValidate = true;
  const initialValues = new FormData(form);
  const key = profileDraftKey(form.dataset.employeeProfileForm);
  const stored = sessionStorage.getItem(key);
  if (stored) {
    try {
      const changes = JSON.parse(stored);
      for (const [field,value] of Object.entries(changes)) {
        if (form.elements.namedItem(field)) form.elements.namedItem(field).value = value;
      }
      const hasChanges = Object.keys(profileChanges(form,initialValues)).length > 0;
      editor.open = hasChanges;
      editor.toggleAttribute('data-has-draft',hasChanges);
      if (!hasChanges) sessionStorage.removeItem(key);
    } catch { sessionStorage.removeItem(key); }
  }
  const remember = event => {
    if (event.target.hasAttribute('aria-invalid')) clearProfileFieldError(event.target);
    message.textContent = '';
    const changes = profileChanges(form,initialValues);
    const hasChanges = Object.keys(changes).length > 0;
    editor.toggleAttribute('data-has-draft',hasChanges);
    if (hasChanges) sessionStorage.setItem(key,JSON.stringify(changes));
    else sessionStorage.removeItem(key);
  };
  form.addEventListener('input',remember);
  form.addEventListener('change',remember);
  form.querySelector('[data-profile-cancel]')?.addEventListener('click',() => {
    form.reset();
    for (const field of form.querySelectorAll('[aria-invalid]')) clearProfileFieldError(field);
    sessionStorage.removeItem(key);
    editor.removeAttribute('data-has-draft');
    message.textContent = '';
    editor.open = false;
    editor.querySelector('summary').focus({preventScroll:true});
  });
  form.addEventListener('submit',event => saveEmployeeProfile(event,initialValues));
}

async function saveEmployeeProfile(event, initialValues) {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.inert) return;
  const group = form.closest('.ec-profile-group');
  const message = group.querySelector('[data-profile-message]');
  const changes = profileChanges(form,initialValues);
  const section = form.dataset.employeeProfileForm;
  const key = profileDraftKey(section);
  if (!Object.keys(changes).length) { message.textContent = 'Изменений нет.'; return; }
  message.textContent = '';
  for (const name of Object.keys(changes)) {
    const field = form.elements.namedItem(name);
    const invalid = profileFieldError(field);
    if (invalid) { showProfileFieldError(field,invalid); return; }
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  form.inert = true;
  message.textContent = 'Сохраняем изменения…';
  const request = api('/api/employee/profile',changes,'PATCH');
  pendingProfileSaves.set(key,request);
  const shouldFocus = () => document.activeElement === document.body || group.contains(document.activeElement);
  try {
    const profile = await request;
    if (sessionStorage.getItem(key) === JSON.stringify(changes)) sessionStorage.removeItem(key);
    if (!form.isConnected) return;
    // Two PATCH responses may arrive out of order. Refresh only the section that saved.
    for (const name of Object.keys(changes)) employeeProfile[name] = profile[name];
    const template = document.createElement('template');
    template.innerHTML = profileDetailsPage(employeeProfile, section === 'sizes' ? 'equipment' : 'personal');
    const saved = template.content.querySelector(`[data-employee-profile-form="${section}"]`);
    const savedGroup = saved.closest('.ec-profile-group');
    const focus = shouldFocus();
    group.replaceWith(savedGroup);
    bindEmployeeProfileForm(saved);
    savedGroup.querySelector('[data-profile-message]').textContent = 'Изменения сохранены.';
    if (focus) saved.closest('details').querySelector('summary').focus({preventScroll:true});
  } catch (error) {
    if (!form.isConnected) return;
    button.disabled = false;
    form.inert = false;
    form.closest('details').open = true;
    if (error.status === 409 && Object.hasOwn(changes,'email')) {
      message.textContent = '';
      showProfileFieldError(form.elements.namedItem('email'),error.message,shouldFocus());
    } else {
      message.textContent = error.message;
      if (shouldFocus()) button.focus({preventScroll:true});
    }
  } finally {
    if (pendingProfileSaves.get(key) === request) pendingProfileSaves.delete(key);
  }
}

function renderEmployee() {
  const section = employeeRoute.section;
  const work = employeeDay?.assignment;
  if (section === 'reports') {
    employeeShell(reportsPage(employeeJournalOptions()) + '<section data-my-supply-shipments hidden></section>');
    const deliveries = root.querySelector('[data-my-supply-shipments]');
    if (employeeDeliveryDraft) deliveries.replaceWith(employeeDeliveryDraft);
    else void loadSupplyView(deliveries,'mountMySupplyShipments',{onConfirmed:refreshReportStock});
  } else if (section === 'workPlan') {
    const sites = employeeSites.filter(site => !site.document_only);
    employeeShell(workPlanPage(employeePlans,sites,employeeCatalog.works));
    bindWorkPlan(root,{userId:user.id,data:employeePlans,apiPath:'/api/employee/' + (employeePlans.practice?'practice-work-plans':'work-plans'),api,reload:loadEmployee,sites,works:employeeCatalog.works});
  } else if (section === 'arrival') {
    employeeShell(arrivalPage(employeeSites,employeeArrivalPaused,hasReportDraft),employeeArrivalPaused ? 'Выбор объекта' : employeeTitles.arrival);
  } else if (section === 'history') {
    employeeShell(historyPage(employeeJournalOptions()));
  } else if (section === 'objects') {
    employeeShell(objectsPage(employeeSites,employeeDay.history));
  } else if (section === 'object') {
    const active = employeeSites.find(item => String(item.id) === employeeRoute.id);
    const shift = employeeDay.history.find(item => String(item.object_id) === employeeRoute.id) ||
      employeeDay.practice_reports?.find(item => String(item.object_id) === employeeRoute.id);
    const site = active || (shift && {id:shift.object_id,name:shift.object_name,historical:true});
    employeeShell(objectPage(site,employeeDay.history,hasReportDraft,employeeArrivalPaused,employeeDay.practice_reports,user.permissions),site?.name || 'Объект');
  } else if (section === 'profile') {
    employeeShell(profilePage(employeeProfile));
    bindEmployeeProfilePhoto(root,{api,apiRoot,token});
    void mountProfileYear(root.querySelector('[data-profile-year]'),{read:api,detailed:false});
  } else if (section === 'personal' || section === 'equipment') {
    migrateProfileDraft(sessionStorage,profileDraftKey());
    employeeShell(profileDetailsPage(employeeProfile,section));
    if (section === 'equipment') void mountPersonalStock(root.querySelector('[data-personal-stock]'),api);
    root.querySelectorAll('[data-employee-profile-form]').forEach(bindEmployeeProfileForm);
  } else if (section === 'results') {
    employeeShell('<section data-profile-year><p role="status">Загрузка показателей…</p></section>');
    void mountProfileYear(root.querySelector('[data-profile-year]'),{read:api,year:employeeRoute.id,detailed:true});
  } else if (['chat','knowledge','documents'].includes(section)) {
    employeeShell(futurePage(section));
  } else {
    showEmployeeShift(work);
  }
  if (['reports','arrival','object'].includes(section)) bindVisitArrival();
  if (section === 'reports' || section === 'object') {
    void mountDocumentTasks(root.querySelector('[data-document-tasks]'),{api,apiRoot,getToken:()=>token});
  }
}

function bindVisitArrival() {
  if (employeeArrivalPaused) return;
  const buttons = root.querySelectorAll('[data-arrive-object]');
  const pending = sessionStorage.getItem(arrivalCommandKey());
  if (pending) {
    const command = JSON.parse(pending);
    const block = document.createElement('section');
    block.className = 'ec-arrival-retry';
    block.innerHTML = `<p role="status">Прибытие на «${escapeHtml(command.name)}» ожидает подтверждения.</p>
      <button type="button" class="ec-primary">Проверить отметку</button><p role="alert"></p>`;
    root.querySelector('.ec-content').prepend(block);
    block.querySelector('button').onclick = event => sendVisitArrival(command,event.currentTarget);
    for (const button of buttons) button.disabled = true;
    const planned = root.querySelector('#mark-arrival');
    if (planned) planned.disabled = true;
    return;
  }
  const plan = employeeDay?.assignment;
  root.querySelector('#mark-arrival')?.addEventListener('click',event => markEmployeeArrival(event.currentTarget,plan.object_id,plan.assignment_id ?? plan.id));
  for (const button of buttons) {
    button.addEventListener('click',() => {
      const site = employeeSites.find(item => String(item.id) === button.dataset.arriveObject);
      if (!site || !window.confirm(`Отметить прибытие на «${site.name}»${site.location ? ' по адресу ' + site.location : ''}?`)) return;
      void markEmployeeArrival(button,site.id,null);
    });
  }
}

function bindEmployeeEditor(assignment) {
  const form = root.querySelector('#report-form');
  function capture() {
    const rows = draftFromReportForm();
    if (!fullDowntime(assignment)) reportDraft = rows;
    persistReportDraft();
  }
  bindMeasurements(form,assignment,api);
  bindCompactReport(form,{onLineOpen:index => {
    openReportLine = index;
    if (sessionStorage.getItem(draftOwner)) persistReportDraft();
  }});
  form.addEventListener('input',event => {
    if (event.target.hasAttribute('data-consumable')) consumptionDraft.set(event.target.dataset.consumable,event.target.value);
    capture();
  });
  form.addEventListener('change',capture);
  form.addEventListener('submit',event => submitEmployeeReport(event,assignment));
  form.addEventListener('click',event => { if (event.target.id === 'retry-employee-stock') void refreshReportStock(); });
  form.querySelector('#cancel-addition').addEventListener('click',() => {
    sessionStorage.removeItem(draftOwner);
    if(activeCorrection){location.hash=employeeReportHref(assignment);return;}
    if (assignment.practice_object_id) {
      location.hash = root.querySelector('.ec-back').hash;
      return;
    }
    void openEmployeeReport(employeeReportHref(assignment));
  });
  const redraw = selector => {
    persistReportDraft();
    renderEmployee();
    root.querySelector(selector)?.focus({preventScroll:true});
  };
  form.querySelector('#add-report-line')?.addEventListener('click',() => {
    reportDraft = draftFromReportForm();
    openReportLine = reportDraft.length;
    reportDraft.push({});
    redraw(`[data-work-select="${openReportLine}"]`);
    root.querySelector(`[data-report-line="${openReportLine}"]`)?.scrollIntoView({block:'start'});
  });
  form.querySelectorAll('[data-remove-report-line]').forEach(button => button.onclick = () => {
    const index = Number(button.dataset.removeReportLine);
    reportDraft = draftFromReportForm().filter((_,i) => i !== index);
    openReportLine = Math.min(index,reportDraft.length - 1);
    redraw(`[data-edit-line="${openReportLine}"] > summary`);
    root.querySelector(`[data-edit-line="${openReportLine}"] > summary`)?.scrollIntoView({block:'nearest'});
  });
  form.querySelectorAll('[data-repeat-parameters]').forEach(button => button.onclick = () => {
    if (button.hidden) return;
    const index = Number(button.dataset.repeatParameters);
    reportDraft = draftFromReportForm();
    reportDraft[index] = repeatedDrillingParameters(reportDraft[index - 1]);
    openReportLine = index;
    const quantity = `[data-edit-line="${index}"] [name="quantity"]`;
    redraw(quantity);
    root.querySelector(quantity)?.scrollIntoView({block:'center'});
  });
  form.querySelectorAll('[data-work-select]').forEach(select => select.onchange = () => {
    reportDraft = draftFromReportForm();
    const index = Number(select.dataset.workSelect);
    Object.assign(reportDraft[index],{catalog_item_id:Number(select.value),diameter_mm:'',width_mm:'',height_mm:'',execution_method:'',component_diameter_mm:'',component_hole_quantity:''});
    redraw(`[data-work-select="${index}"]`);
  });
  form.querySelectorAll('[data-method-select]').forEach(select => select.onchange = () => {
    reportDraft = draftFromReportForm();
    const index = Number(select.dataset.methodSelect);
    if (select.value === 'cutting') Object.assign(reportDraft[index],{component_diameter_mm:'',component_hole_quantity:''});
    redraw(`[data-method-select="${index}"]`);
  });
  form.querySelectorAll('[data-location-toggle]').forEach(button => button.onclick = () => { const line = button.closest('.report-line'); const details = line.querySelector('.location-details'); const select = details.querySelector('[name="location_part_type"]'); const opening = details.hidden; details.hidden = !opening; button.setAttribute('aria-expanded', String(opening)); button.textContent = opening ? 'Убрать уточнение места' : 'Уточнить корпус, секцию или зону'; select.required = opening; if (!opening) { select.value = ''; details.querySelectorAll('input').forEach(input => { input.value = ''; input.required = false; }); details.querySelectorAll('.part-number-control, .section-number-control').forEach(control => { control.hidden = true; }); } });
  form.querySelectorAll('[data-level-select]').forEach(select => select.onchange = () => { const line = select.closest('.report-line'); const control = line.querySelector('.floor-number-control'); const input = control.querySelector('input'); const floor = select.value === 'floor'; control.hidden = !floor; input.required = floor; if (!floor) input.value = ''; });
  form.querySelectorAll('[data-part-select]').forEach(select => select.onchange = () => { const line = select.closest('.report-line'); const numberControl = line.querySelector('.part-number-control'); const sectionControl = line.querySelector('.section-number-control'); const numberInput = numberControl.querySelector('input'); const sectionInput = sectionControl.querySelector('input'); const numbered = select.value === 'house' || select.value === 'building'; numberControl.hidden = !numbered; sectionControl.hidden = !numbered; numberInput.required = numbered; if (!numbered) { numberInput.value = ''; sectionInput.value = ''; } });
  form.querySelectorAll('[data-position-select]').forEach(select => select.onchange = () => { const line = select.closest('.report-line'); const control = line.querySelector('.work-height-control'); const input = control.querySelector('input'); const elevated = select.value === 'wall' || select.value === 'ceiling'; control.hidden = !elevated; input.required = elevated; if (!elevated) input.value = ''; });
  form.addEventListener('click',event => { if (event.target.closest('[data-location-toggle]')) capture(); });

}
async function readEmployeeStock(assignment) {
  const sessionToken = token;
  const request = ++employeeStockRequest;
  let items;
  let errorMessage = '';
  try {
    items = (await api(employeeWorkApi(assignment) + '/warehouse-items',undefined,'GET')).items;
  } catch (error) {
    errorMessage = error.message;
  }
  if (token !== sessionToken || employeeDay?.assignment !== assignment || request !== employeeStockRequest) return false;
  if (items) employeeStock = items;
  employeeStockError = errorMessage;
  return true;
}
async function refreshReportStock() {
  if(activeCorrection) return;
  const assignment = employeeDay?.assignment;
  if (!assignment || (assignment.status !== 'arrived' && !editingAddition)) return;
  const before = JSON.stringify([employeeStock,employeeStockError]);
  if (!root.querySelector('#report-form') || !await readEmployeeStock(assignment)) return;
  if (before === JSON.stringify([employeeStock,employeeStockError])) return;
  const form = root.querySelector('#report-form');
  const section = form?.querySelector('.warehouse-consumables');
  if (!section) return;
  const active = document.activeElement;
  const restoreFocus = section.contains(active);
  const expanded = section.querySelector('[data-stock-toggle]')?.getAttribute('aria-expanded') === 'true';
  section.outerHTML = compactStock(consumableFields(employeeStock,consumptionDraft,employeeStockError),consumptionDraft,expanded);
  if (restoreFocus) {
    const itemId = active.dataset.consumable;
    const selector = itemId ? `[data-consumable="${CSS.escape(itemId)}"]` : active.hasAttribute('data-stock-toggle') ? '[data-stock-toggle]' : '#retry-employee-stock';
    const target = form.querySelector(selector) || form.querySelector('.warehouse-consumables h3');
    if (!target) return;
    if (itemId && !target.getClientRects().length) {
      const toggle = target.closest('.warehouse-consumables')?.querySelector('[data-stock-toggle]');
      if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    }
    if (target.tagName === 'H3') target.tabIndex = -1;
    target.focus({preventScroll:true});
  }
}
function scheduleStockCheck() {
  clearTimeout(stockTimer);
  if (!activeCorrection && !document.hidden && !employeeDay?.assignment?.practice_object_id && root.querySelector('#report-form')) stockTimer = setTimeout(checkOpenStock,5000);
}
async function checkOpenStock() {
  if (document.hidden || checkingStock || !root.querySelector('#report-form')) return;
  checkingStock = true;
  try { await refreshReportStock(); }
  finally { checkingStock = false; scheduleStockCheck(); }
}
document.addEventListener('visibilitychange',() => { if (document.hidden) clearTimeout(stockTimer); else void checkOpenStock(); });
window.addEventListener('focus',() => void checkOpenStock());
async function loadEmployee() {
  const [routeHash,query] = location.hash.split('?');
  let route = parseEmployeeRoute(routeHash);
  const requestedLine = new URLSearchParams(query).get('correct');
  const correctionId = ['visit','report','practiceReport'].includes(route?.section) && /^[1-9]\d*$/.test(requestedLine || '') ? requestedLine : null;
  activeCorrection = null;
  if (route?.section === 'contacts') {
    history.replaceState(history.state,'','#employee/profile/personal');
    route = {section:'personal',id:''};
  }
  if (!route || ['today','shifts'].includes(route.section)) {
    history.replaceState(null,'','#employee/reports');
    route = {section:'reports',id:''};
  }
  const generation = ++employeeLoadVersion;
  const session = token;
  const active = () => token === session && employeeLoadVersion === generation;
  const moved = employeeRoute?.section !== route.section || employeeRoute?.id !== route.id;
  employeeRoute = route;
  draftOwner = '';
  editingAddition = false;
  clearTimeout(stockTimer);
  employeeShell('<p role="status">Загрузка…</p>');
  if (moved) window.scrollTo(0,0);
  const read = path => api('/api/employee/' + path,undefined,'GET');
  try {
    const {section,id} = route;
    const needsProfile = ['profile','personal','equipment'].includes(section);
    if (needsProfile) {
      const writes = profileSections.map(name => pendingProfileSaves.get(profileDraftKey(name))).filter(Boolean);
      if (writes.length) {
        await Promise.allSettled(writes);
        if (!active()) return;
      }
    }
    const legacy = section === 'report' || section === 'edit';
    const isVisit = section === 'visit' || section === 'visitEdit';
    const isEditor = Boolean(correctionId) || section === 'edit' || section === 'visitEdit' || section === 'practiceEdit';
    const needsVisits = ['reports','history','objects','object'].includes(section);
    const [day,sites,profile,catalog,currentSession] = await Promise.all([
      legacy ? read('work-day?' + new URLSearchParams({date:employeeToday(),assignment_id:id})) :
        section === 'practiceEdit' ? read('practice-sites/' + id) :
        section === 'practiceReport' ? read('practice-reports/' + id) :
        isVisit ? read('visits/' + id) : needsVisits ? read('visits') : null,
      ['arrival','objects','object','workPlan'].includes(section) ? read('objects') : null,
      needsProfile ? read('profile') : null,
      isEditor || section === 'workPlan' ? read('work-catalog') : null,
      ['reports','objects','object'].includes(section) ? api('/api/auth/session',undefined,'GET') : null,
    ]);
    if (!active()) return;
    if (currentSession) user = currentSession.user;
    if (day?.arrival_paused && ['reports','history'].includes(section) &&
      Object.keys(sessionStorage).some(key => key.startsWith('maximum-work-draft:'+user.id+':practice-site-'))) {
      try {
        day.draftSites = (await read('objects')).items;
      } catch (error) {
        if (error.status === 401) throw error;
        // Server journal entries remain available without the site list for local drafts.
      }
      if (!active()) return;
    }
    if (section === 'workPlan') {
      const plans = await read(sites?.arrival_paused ? 'practice-work-plans' : 'work-plans');
      if (!active()) return;
      employeePlans = plans;
    }
    employeeDay = day;
    employeeArrivalPaused = Boolean(day?.arrival_paused || sites?.arrival_paused);
    if (sites) employeeSites = canSubmitObjectDocuments(user.permissions) ? sites.items : sites.items.filter(site => !site.document_only);
    if (profile) employeeProfile = profile;
    if (catalog) employeeCatalog = catalog;
    if (correctionId && day?.assignment) {
      const a=day.assignment;
      const rows=[...(a.report_items||[]),...(a.additions||[]).flatMap(g=>g.report_items||[])];
      const line=rows.find((r,i)=>String(r.id||i+1)===correctionId);
      if(!line || a.revision?.action!=='returned') {
        history.replaceState(null,'',routeHash);
        return loadEmployee();
      }
      activeCorrection={itemId:correctionId,line,version:a.revision.version,
        path:'/api/employee/'+(a.practice_report_id?'practice-reports/':'reports/')+(a.practice_report_id||a.report_id)+'/correct'};
    }
    if (isEditor && day.assignment) {
      const equipment = await read('report-equipment?' + new URLSearchParams({object_id:day.assignment.object_id}));
      if (!active()) return;
      employeeCatalog.equipment = equipment.items;
      editingAddition = day.assignment.status === 'reported';
      restoreReportDraft(day.assignment);
      if(activeCorrection && !reportDraft.length) reportDraft=[correctionSeed(activeCorrection.line)];
      employeeStock = day.warehouse_items ?? [];
      employeeStockError = '';
      if (!activeCorrection && section !== 'practiceEdit' && (day.assignment.can_submit_report || (editingAddition && day.assignment.can_operate))) await readEmployeeStock(day.assignment);
    }
    if (!active()) return;
    renderEmployee();
    if (moved) {
      const returnHref = section === 'history' && history.state?.employeeHistoryFocus;
      const row = typeof returnHref === 'string' && [...root.querySelectorAll('.ec-journal-row')].find(
        link => link.hash.replace(/\/edit$/, '') === returnHref.replace(/\/edit$/, '')
      );
      if (row) {
        row.focus({preventScroll:true});
        row.scrollIntoView({block:'center'});
      } else root.querySelector('h1')?.focus({preventScroll:true});
    }
    scheduleStockCheck();
  } catch (error) {
    if (!active()) return;
    if (error.status === 401) {
      token = null; user = null; sessionStorage.removeItem('maximum-work-token');
      loginView('Сеанс завершён. Войдите снова.');
      return;
    }
    employeeShell(`<p role="alert">${escapeHtml(error.message)}</p><button id="retry-employee-view" type="button">Повторить загрузку</button>`);
    root.querySelector('#retry-employee-view').onclick = loadEmployee;
  }
}

window.addEventListener('hashchange',() => {
  if (!user || user.password_change_required || !token || !can('employee_cabinet') || !user.employee_id) return;
  if (location.hash.startsWith('#employee') || !hasManagerAccess()) { void loadEmployee(); return; }
  if (!employeeRoute) return;
  ++employeeLoadVersion;
  employeeRoute = null;
  clearTimeout(stockTimer);
  const generation = employeeLoadVersion;
  void load(true).catch(error => {
    if (generation !== employeeLoadVersion) return;
    history.replaceState(null,'','#employee/profile');
    void loadEmployee().then(() => {
      const message = root.querySelector('[data-profile-message]');
      if (message) message.textContent = error.message;
    });
  });
});

async function markEmployeeArrival(button,objectId,assignmentId) {
  const session = token;
  const error = root.querySelector('#employee-error');
  const arrivalButtons = [...root.querySelectorAll('[data-arrive-object],#mark-arrival')];
  const label = button.innerHTML;
  arrivalButtons.forEach(control => { control.disabled = true; });
  button.textContent = 'Получаем геопозицию…';
  try {
    if (!navigator.geolocation) throw new Error('Этот браузер не поддерживает геопозицию.');
    const position = await new Promise((resolve,reject) => navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,timeout:15000,maximumAge:0}));
    if (!button.isConnected || token !== session) return;
    const siteName = assignmentId ? employeeDay.assignment.object_name : employeeSites.find(site => String(site.id) === String(objectId))?.name;
    const payload = {object_id:objectId,command_id:crypto.randomUUID(),latitude:position.coords.latitude,longitude:position.coords.longitude,accuracy:position.coords.accuracy};
    if (assignmentId) payload.assignment_id = assignmentId;
    const key = arrivalCommandKey();
    const saved = sessionStorage.getItem(key);
    if (saved) { renderEmployee(); return; }
    const command = {name:siteName,payload};
    sessionStorage.setItem(key,JSON.stringify(command));
    await sendVisitArrival(command,button);
  } catch (failure) {
    arrivalButtons.forEach(control => { control.disabled = false; });
    button.innerHTML = label;
    error.textContent = failure.code ? 'Не удалось получить геопозицию. Разрешите доступ к местоположению и повторите.' : failure.message;
  }
}

async function sendVisitArrival(command,button) {
  const generation = employeeLoadVersion;
  const key = arrivalCommandKey();
  button.disabled = true;
  button.textContent = 'Сохраняем отметку…';
  try {
    const visit = await api('/api/employee/visits',command.payload);
    sessionStorage.removeItem(key);
    if (generation !== employeeLoadVersion) return;
    const day = employeeDay ?? {history:[]};
    employeeDay = {...day,assignment:visit,history:[visit,...(day.history || [])]};
    await openEmployeeReport(employeeReportHref(visit));
  } catch (failure) {
    if (failure.code === 'arrival_paused') {
      if (generation === employeeLoadVersion) await loadEmployee();
      return;
    }
    const rejected = failure.status >= 400 && failure.status < 500 && failure.status !== 408 && failure.status !== 429;
    if (rejected) sessionStorage.removeItem(key);
    if (generation !== employeeLoadVersion) return;
    renderEmployee();
    let feedback = root.querySelector('.ec-arrival-retry [role="alert"],#employee-error');
    if (!feedback) {
      feedback = document.createElement('p');
      feedback.setAttribute('role','alert');
      root.querySelector('.ec-content').prepend(feedback);
    }
    feedback.textContent = failure.message;
  }
}

async function submitEmployeeReport(event,work) {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('.submit-report');
  if (button.disabled || !form.reportValidity()) return;
  const items = draftFromReportForm().map(measurementPayload);
  const body = {command_id:crypto.randomUUID(),report_text:reportSummaryDraft,items,
    consumables:fullDowntime(work) ? [] : [...consumptionDraft].filter(([,quantity]) => quantity !== '').map(([item_id,quantity]) => ({item_id,quantity}))};
  if(activeCorrection){
    const correction=activeCorrection;
    const actionKey=reportDraftKey(work)+':command';
    const payload={item:items[0],item_id:correction.itemId,version:correction.version};
    const serialized=JSON.stringify(payload);
    const prior=JSON.parse(sessionStorage.getItem(actionKey)||'null');
    const command=prior?.body===serialized?prior.command:crypto.randomUUID();
    sessionStorage.setItem(actionKey,JSON.stringify({body:serialized,command}));
    button.disabled=true;
    const savedKey=draftOwner;
    try {
      await api(correction.path,{...payload,command_id:command});
      sessionStorage.removeItem(actionKey);sessionStorage.removeItem(savedKey);
      if(form.isConnected) location.hash=employeeReportHref(work);
    }catch(error){if(form.isConnected){form.querySelector('#employee-error').textContent=error.message;button.disabled=false;}}
    return;
  }
  if (work.practice_object_id) body.object_id = work.practice_object_id;
  if (work.practice_visit_id) body.practice_visit_id = work.practice_visit_id;
  const kind = editingAddition ? 'addition' : 'primary';
  const key = reportCommandKey(work,kind);
  if (!sessionStorage.getItem(key)) sessionStorage.setItem(key,JSON.stringify(body));
  button.disabled = true;
  form.inert = true;
  return sendEmployeeReport(work,kind);
}

async function sendEmployeeReport(work,kind) {
  const key = reportCommandKey(work,kind);
  const body = JSON.parse(sessionStorage.getItem(key));
  if (!body) return;
  const retry = root.querySelector('#retry-addition,#retry-primary');
  if (retry) retry.disabled = true;
  const generation = employeeLoadVersion;
  const storedDraft = reportDraftKey({...work,status:kind === 'addition' ? 'reported' : 'arrived'});
  const apiPath = work.practice_object_id ? '/api/employee/practice-reports' :
    employeeWorkApi(work) + (kind === 'addition' ? '/report-additions' : '/report');
  try {
    const result = await api(apiPath,body);
    sessionStorage.removeItem(key);
    sessionStorage.removeItem(storedDraft);
    if (generation !== employeeLoadVersion) return;
    if (work.practice_object_id) employeeDay = {...employeeDay,assignment:result};
    await openEmployeeReport(employeeReportHref(work.practice_object_id ? result : work),true);
  } catch (error) {
    if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429) sessionStorage.removeItem(key);
    if (generation !== employeeLoadVersion) return;
    renderEmployee();
    const notice = root.querySelector('#addition-notice, #employee-error');
    if (notice) notice.textContent = error.message;
  }
}
const sidebarIcons = {
  workday: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 4v4m8-4v4M4 10h16m-12 4h3"/>',
  resources: '<path d="m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/>',
  objects: '<path d="M4 20h16m-14 0V9l6-4 6 4v11m-8 0v-5h4v5M9 11h.01M15 11h.01"/>',
  employees: '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
  warehouse: '<path d="m3 10 9-6 9 6v10H3zM7 20v-7h10v7M7 16h10"/>',
  equipment: '<path d="M15 5a5 5 0 0 0-6 6L4 16a2.8 2.8 0 0 0 4 4l5-5a5 5 0 0 0 6-6l-3 3-4-4 3-3Z"/>',
  account: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  settings: '<path d="M5 6h14M5 12h14M5 18h14"/><path d="M9 4v4m6 2v4m-5 2v4"/>',
  logout: '<path d="M10 4H5v16h5m3-12 4 4-4 4m-5-4h12"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

function sidebarIcon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${sidebarIcons[name]}</svg>`;
}

function nav() {
  const resourceKeys = ['objects', 'employees', 'warehouse'].filter(sectionAllowed);
  const item = (key, title = resources[key].title, id = '') =>
    `<button type="button" class="nav-item" data-section="${key}"${id ? ` id="${id}"` : ''}${key === current ? ' aria-current="page"' : ''}>${sidebarIcon(key)}<span>${title}</span></button>`;
  const group = resourceKeys.length ? `<details class="sidebar-group"${resourceKeys.includes(current) ? ' open' : ''}>
    <summary class="nav-item">${sidebarIcon('resources')}<span>Объекты и ресурсы</span><span class="sidebar-chevron">${sidebarIcon('chevron')}</span></summary>
    <div class="sidebar-subnav">${resourceKeys.map(key => item(key)).join('')}</div>
  </details>` : '';
  return `<aside class="sidebar" id="cabinet-sidebar" aria-labelledby="sidebar-title"${mobileMenuViewport.matches ? ' inert' : ''}>
    <div class="sidebar-head"><span id="sidebar-title">Учёт работ</span><button type="button" class="menu-icon close-menu" id="close-menu" aria-label="Закрыть меню">${sidebarIcon('close')}</button></div>
    <nav aria-label="Основные разделы">${sectionAllowed('workday') ? item('workday') : ''}${group}${can('employee_cabinet') && user.employee_id ? `<button class="nav-item" id="personal-day">${sidebarIcon('workday')}<span>Мой рабочий день</span></button>` : ''}</nav>
    <div class="sidebar-foot">
      <p class="sidebar-account"><span>${sidebarIcon('account')}</span><span>${escapeHtml(user.login)}</span></p>
      ${sectionAllowed('settings') ? item('settings', 'Настройки', 'open-settings') : ''}
      <button type="button" class="nav-item" id="logout">${sidebarIcon('logout')}<span>Выйти</span></button>
    </div>
  </aside>`;
}

function setMobileMenu(open) {
  const sidebar = root.querySelector('#cabinet-sidebar');
  if (!sidebar) return;
  const trigger = root.querySelector('#open-menu');
  const content = root.querySelector('.content');
  const wasOpen = sidebar.classList.contains('open');
  const mobile = mobileMenuViewport.matches;
  const visible = mobile && open;
  const previousFocus = document.activeElement;
  sidebar.classList.toggle('open', visible);
  root.querySelector('#scrim').classList.toggle('visible', visible);
  trigger.setAttribute('aria-expanded', String(visible));
  sidebar.inert = mobile && !visible;
  content.inert = visible;

  if (visible) {
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    sidebar.querySelector('#close-menu').focus();
  } else {
    sidebar.removeAttribute('role');
    sidebar.removeAttribute('aria-modal');
    if (mobile && (wasOpen || sidebar.contains(previousFocus))) trigger.focus();
    if (!mobile && wasOpen && (!sidebar.contains(previousFocus) || previousFocus.id === 'close-menu')) {
      const activeItem = sidebar.querySelector('[aria-current="page"]');
      const collapsedGroup = activeItem?.closest('details:not([open])');
      (collapsedGroup?.querySelector('summary') || activeItem || sidebar.querySelector('.nav-item'))?.focus();
    }
  }
}

const sectionExitDuration = 180;
const selectionMoveDuration = 500;
const sectionMotion = matchMedia('(prefers-reduced-motion: no-preference)');

function sidebarItemBox(sidebar, item) {
  const frame = sidebar.getBoundingClientRect();
  const box = item.getBoundingClientRect();
  return {
    x: box.left - frame.left + sidebar.scrollLeft - sidebar.clientLeft,
    y: box.top - frame.top + sidebar.scrollTop - sidebar.clientTop,
    width: box.width,
    height: box.height,
  };
}

function beginSidebarSelection(sidebar, target) {
  if (mobileMenuViewport.matches) return null;
  const previousMarker = sidebar.querySelector('.sidebar-selection-motion');
  const source = previousMarker || sidebar.querySelector('[aria-current="page"]');
  if (!source || source.closest('details:not([open])')) return null;
  const from = sidebarItemBox(sidebar, source);
  const to = sidebarItemBox(sidebar, target);
  if (!from.width || !to.width || !to.height) return null;

  const distance = to.y - from.y;
  const extension = Math.min(Math.abs(distance), to.height + 8);
  const drift = (Math.abs(distance) - extension) * .4;
  const left = Math.min(from.x, to.x);
  const stretch = {
    x: left,
    y: distance < 0 ? from.y - extension - drift : from.y + drift,
    width: Math.max(from.x + from.width, to.x + to.width) - left,
    height: Math.max(from.height, to.height + extension),
  };

  const marker = document.createElement('span');
  marker.className = 'sidebar-selection-motion';
  marker.setAttribute('aria-hidden', 'true');
  Object.assign(marker.style, { width: `${to.width}px`, height: `${to.height}px` });
  const transform = box => `translate(${box.x}px, ${box.y}px) scale(${box.width / to.width}, ${box.height / to.height})`;
  previousMarker?.getAnimations().forEach(animation => animation.cancel());
  previousMarker?.remove();
  sidebar.prepend(marker);
  const animation = marker.animate([
    { transform: transform(from), offset: 0 },
    { transform: transform(stretch), offset: .42 },
    { transform: transform(to), offset: 1 },
  ], { duration: selectionMoveDuration, easing: 'cubic-bezier(.3,.15,.25,1)', fill: 'both' });

  const listeners = new AbortController();
  const interrupt = () => animation.cancel();
  window.addEventListener('resize', interrupt, { signal: listeners.signal });
  sectionMotion.addEventListener('change', interrupt, { signal: listeners.signal });
  document.addEventListener('visibilitychange', interrupt, { signal: listeners.signal });
  const cleanup = () => {
    listeners.abort();
    marker.remove();
  };
  animation.finished.then(cleanup, cleanup);
  return { marker, animation, to };
}

const objectBlockEntryFrames = [
  { opacity: 0, transform: 'translateY(24px) scale(.985)' },
  { opacity: 1, transform: 'translateY(0) scale(1)' },
];
const objectBodyEntryFrames = [
  { opacity: 0, transform: 'translateY(16px)', clipPath: 'inset(0 0 100% 0)' },
  { opacity: 1, transform: 'translateY(0)', clipPath: 'inset(0)' },
];

function animateObjectTitle(page, play, duration) {
  const letters = page.querySelectorAll('.object-title-letter');
  const stagger = Math.min(22, 700 / Math.max(1, letters.length - 1));
  letters.forEach((letter, index) => play(letter,
    [{ transform: 'translateY(115%) rotate(6deg)' }, { transform: 'translateY(0) rotate(0)' }],
    { duration, delay: index * stagger },
  ));
}

function objectsListEntryAnimations(page) {
  // Measure before animating. Entries below the fold are ready immediately on scroll.
  const visibleEntries = [];
  for (const entry of page.querySelectorAll('.objects-grid > li, .objects-table tbody > tr, .objects-empty')) {
    const bounds = entry.getBoundingClientRect();
    if (bounds.top >= window.innerHeight) break;
    if (bounds.bottom > 0) visibleEntries.push(entry);
  }
  const style = getComputedStyle(page);
  const timing = name => parseFloat(style.getPropertyValue('--object-motion-' + name));
  const easing = style.getPropertyValue('--object-motion-entry-ease').trim();
  const animations = [];
  const play = (node, frames, options) => {
    animations.push(node.animate(frames, { fill: 'backwards', easing, ...options }));
  };
  animateObjectTitle(page, play, timing('title'));
  const controlDuration = timing('text');
  const controls = page.querySelectorAll('.objects-heading p, #create, .objects-toolbar > *, .objects-filters > button, #objects-result-count, .objects-table thead');
  controls.forEach((control, index) => play(control,
    [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }],
    { duration: controlDuration, delay: 60 + index * 40 },
  ));

  const blockDuration = timing('entry');
  const textDuration = timing('body');
  const stagger = timing('stagger');
  visibleEntries.forEach((entry, index) => {
    const delay = 360 + Math.min(index * stagger, 650);
    play(entry, objectBlockEntryFrames, { duration: blockDuration, delay });
    const parts = entry.querySelectorAll('.objects-card-head, .objects-card-facts > div, .objects-card-note, .objects-card-stage, footer, td, :scope.objects-empty > *');
    parts.forEach((part, step) => play(part, objectBodyEntryFrames, { duration: textDuration, delay: delay + 100 + step * 65 }));
  });
  return animations;
}

function animateSectionEntry(page) {
  const isObjectsList = page.classList.contains('object-list-page');
  const entrance = isObjectsList ? objectsListEntryAnimations(page) : Array.from(page.children).filter(group => group.getClientRects().length).map((group, index) => group.animate(
    [{ opacity: 0, transform: 'translateY(18px)' }, { opacity: 1, transform: 'none' }],
    { duration: 480, delay: Math.min(index, 5) * 60, easing: 'cubic-bezier(.16,1,.3,1)', fill: 'backwards' },
  ));
  const listener = new AbortController();
  const finish = () => entrance.forEach(animation => animation.finish());
  page.addEventListener(isObjectsList ? 'click' : 'pointerdown', finish, { capture: isObjectsList, signal: listener.signal });
  page.addEventListener('focusin', event => {
    if (!isObjectsList || event.target.matches(':focus-visible')) finish();
  }, { signal: listener.signal });
  if (isObjectsList) page.addEventListener('input', finish, { capture: true, signal: listener.signal });
  sectionMotion.addEventListener('change', finish, { signal: listener.signal });
  document.addEventListener('visibilitychange', finish, { signal: listener.signal });
  Promise.allSettled(entrance.map(animation => animation.finished)).then(() => listener.abort());
}

async function navigateSection(button, sidebar, shell) {
  const section = button.dataset.section;
  if (shell.inert || !sectionAllowed(section)) return;
  const previous = { current, items, editing, viewing, objectEditBase, settingsSection };
  const sectionChanged = section !== current;
  const sidebarScroll = sidebar.scrollTop;
  const groupWasOpen = sidebar.querySelector('.sidebar-group')?.open;
  const page = shell.querySelector('.content > .page');
  let selection;
  setMobileMenu(false);
  shell.inert = true;
  shell.setAttribute('aria-busy', 'true');
  current = section;
  if (section === 'settings') settingsSection = can('manage_access') ? 'access' : 'email';
  editing = null;
  viewing = null;

  let loaded = false;
  try {
    await load(false, async () => {
      if (!sectionChanged || current !== section || !sectionMotion.matches || document.hidden || !page) return;
      selection = beginSidebarSelection(sidebar, button);
      const exit = page.animate(
        [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-8px)' }],
        { duration: sectionExitDuration, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' },
      );
      const finishExit = () => exit.finish();
      sectionMotion.addEventListener('change', finishExit, { once: true });
      document.addEventListener('visibilitychange', finishExit, { once: true });
      await exit.finished.catch(() => {});
      sectionMotion.removeEventListener('change', finishExit);
      document.removeEventListener('visibilitychange', finishExit);
    });
    loaded = true;
  } catch (error) {
    if (sectionAllowed(previous.current)) {
      ({ current, items, editing, viewing, objectEditBase, settingsSection } = previous);
    } else {
      items = [];
      objectEditBase = null;
    }
    render(error.message);
  } finally {
    shell.inert = false;
    shell.removeAttribute('aria-busy');
  }

  const nextSidebar = root.querySelector('#cabinet-sidebar');
  if (!nextSidebar || nextSidebar === sidebar) return;
  const group = nextSidebar.querySelector('.sidebar-group');
  if (group && groupWasOpen) group.open = true;
  nextSidebar.scrollTop = sidebarScroll;
  const active = nextSidebar.querySelector('[aria-current="page"]');
  if (mobileMenuViewport.matches) root.querySelector('#open-menu')?.focus({ preventScroll: true });
  else active?.focus({ preventScroll: true });

  if (!loaded || !sectionChanged || active?.dataset.section !== section || !sectionMotion.matches || document.hidden) {
    selection?.animation.cancel();
    return;
  }
  if (selection?.animation.playState === 'running' && !mobileMenuViewport.matches) {
    const target = sidebarItemBox(nextSidebar, active);
    const sameTrack = ['x', 'y', 'width', 'height'].every(key => Math.abs(target[key] - selection.to[key]) < 2);
    if (sameTrack) nextSidebar.prepend(selection.marker);
    else selection.animation.cancel();
  }
  const nextPage = root.querySelector('.content > .page');
  if (nextPage && !nextPage.classList.contains('object-list-page')) animateSectionEntry(nextPage);
}

function handleSidebarKey(event) {
  const sidebar = event.currentTarget;
  if (!sidebar.classList.contains('open')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    setMobileMenu(false);
  }
  if (event.key === 'Tab') {
    const controls = Array.from(sidebar.querySelectorAll('button, summary'))
      .filter(control => control.matches('summary') || !control.closest('details:not([open])'));
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first || !event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
}

function format(field, value) {
  if (field === 'birth_date' && value) return new Date(`${value}T00:00:00`).toLocaleDateString('ru-RU');
  if (field === 'phone') return phoneMask(value);
  return value;
}
function initials(value) { return String(value || '').split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]).join('').toUpperCase() || '—'; }
function clearPhotoUrl() { if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = null; }
async function showEmployeePhoto(employee) {
  clearPhotoUrl();
  const image = document.querySelector('#employee-photo');
  const fallback = document.querySelector('#employee-initials');
  if (!image || !employee.photo_file) return;
  try {
    const response = await fetch(`${apiRoot}/api/manager/employees/${employee.id}/photo`, { signal: AbortSignal.timeout(10000), headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) return;
    photoUrl = URL.createObjectURL(await response.blob());
    image.src = photoUrl; image.hidden = false; fallback.hidden = true;
  } catch { /* Карточка остаётся с инициалами, если фотография временно недоступна. */ }
}
function list() {
  if (current === 'warehouse') return warehousePage({initialView:warehouseView,canViewMaterials:canViewMaterials()});
  if (current === 'settings') return systemSettings();
  if (current === 'workday') return workDayView();
  if (current === 'objects') return objectsList(items, escapeHtml, { permissions: user.permissions, state: objectListState });
  const resource = resources[current];
  const emptyText = current === 'employees' ? 'Добавьте карточку сотрудника, затем создайте для него приглашение в карточке.' : 'Создайте первую запись — она появится в общем списке.';
  return `<section class="page"><header class="page-head"><div><h1>${resource.title}</h1><p>${items.length ? `Записей: ${items.length}` : 'Записей пока нет'}</p></div><button class="primary" id="create">${resource.action}</button></header>${items.length ? `<div class="table-wrap"><table><thead><tr>${resource.columns.map(([, label]) => `<th>${label}</th>`).join('')}<th aria-label="Открыть карточку"></th></tr></thead><tbody>${items.map(item => `<tr data-record="${item.id}" tabindex="0">${resource.columns.map(([field, label]) => `<td data-label="${escapeHtml(label)}">${escapeHtml(format(field, item[field]))}</td>`).join('')}<td class="open-mark" aria-hidden="true">›</td></tr>`).join('')}</tbody></table></div>` : `<section class="empty-state"><h2>Здесь пока пусто</h2><p>${emptyText}</p></section>`}</section>`;
}
function bindRecordLinks() {
  document.querySelectorAll('[data-record]').forEach(row => {
    const open = async event => {
      if (row.tagName === 'A') {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
      }
      const section = current;
      const rowIsCurrent = () => row.isConnected && !row.closest('[inert]') && current === section;
      if (!rowIsCurrent() || row.getAttribute('aria-busy') === 'true') return;
      row.setAttribute('aria-busy', 'true');
      try {
        const record = await api(`/api/manager/${section}/${row.dataset.record}`, undefined, 'GET');
        if (!rowIsCurrent()) return;
        viewing = record;
        editing = null;
        if (current === 'objects') {
          objectListReturn = {id:viewing.id,scroll:window.scrollY};
          items = items.map(item => Number(item.id) === Number(viewing.id) ? { ...item, is_new: false } : item);
        }
        render();
      } catch (error) {
        if (!rowIsCurrent()) return;
        render(error.message);
        document.querySelector(`[data-record="${row.dataset.record}"]`)?.focus();
      }
    };
    row.onclick = open;
    if (row.tagName !== 'A') row.onkeydown = event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(event); } };
  });
}
function bindObjectsList() {
  const results = document.querySelector('#objects-results');
  if (!results) return;
  const replaceResults = objectResultsUpdater(results, sectionMotion);
  const update = change => {
    const result = objectListResults(items, escapeHtml, { permissions: user.permissions, state: objectListState });
    replaceResults(result.html, change);
    document.querySelector('#objects-result-count').textContent = result.status;
    document.querySelectorAll('[data-objects-stage]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.objectsStage === objectListState.stage)));
    document.querySelectorAll('[data-objects-view]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.objectsView === objectListState.view)));
    bindRecordLinks();
  };
  results.addEventListener('click', event => {
    if (!event.target.closest('[data-objects-reset]')) return;
    objectListState.query = ''; objectListState.stage = '';
    const search = document.querySelector('#objects-search');
    search.value = '';
    update('stage');
    document.querySelector('.objects-filters').scrollLeft = 0;
    search.focus();
  });
  document.querySelector('#objects-search').addEventListener('input', event => { objectListState.query = event.currentTarget.value; update(); });
  document.querySelector('#objects-order').addEventListener('change', event => { objectListState.order = event.currentTarget.value; update('sort'); });
  document.querySelectorAll('[data-objects-stage]').forEach(button => button.onclick = () => {
    if (objectListState.stage === button.dataset.objectsStage) return;
    objectListState.stage = button.dataset.objectsStage;
    update('stage');
  });
  document.querySelectorAll('[data-objects-view]').forEach(button => button.onclick = () => { objectListState.view = button.dataset.objectsView; update(); });
}
function workDayView() {
  const { assignments = [], employees = [], objects = [] } = items;
  const statusLabel = assignment => assignment.status === 'cancelled' ? 'Назначение снято' : assignment.status === 'reported' ? 'Отчёт сдан' : assignment.status === 'arrived' ? 'Прибыл' : 'Назначен';
const rows = assignments.map(assignment => `<tr><td data-label="Сотрудник"><strong>${escapeHtml(assignment.employee_name)}</strong></td><td data-label="Объект"><div>${escapeHtml(assignment.object_name)}<small>${escapeHtml(assignment.contractor_name)}</small></div></td><td data-label="Статус"><div><span class="status-text" data-status="${escapeHtml(assignment.status)}">${statusLabel(assignment)}</span>${assignment.status === 'assigned' ? `<button type="button" data-cancel-assignment="${assignment.id}">Снять назначение</button>` : assignment.status === 'cancelled' ? `<small>${escapeHtml(assignment.cancelled_reason || '')}</small>` : ''}${assignment.arrived_at ? `<small>${escapeHtml(new Date(assignment.arrived_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }))} · ${assignment.within_radius === 1 ? 'в радиусе' : `вне радиуса, ${assignment.distance_meters} м`}</small>` : ''}</div></td><td data-label="Отчёт"><div>${assignment.report_items?.length ? `<ul class="compact-work-list">${assignment.report_items.map(item => `<li>${escapeHtml(reportItemSummary(item))}${measurementFiles(item.work_details)}${item.comment_text ? `<small>${escapeHtml(item.comment_text)}</small>` : ''}</li>`).join('')}</ul>` : assignment.problems?.length ? '' : '—'}${problemList(assignment.problems,escapeHtml)}${assignment.report_text ? `<p class="report-shift-summary"><strong>Итог смены:</strong> ${escapeHtml(assignment.report_text)}</p>` : ''}</div></td></tr>`).join('');
  const form = employees.length && objects.length ? `<form id="assignment-form" class="assignment-form"><div class="control"><label for="assignment-employee">Сотрудник</label><select id="assignment-employee" name="employee_id" required><option value="">Выберите сотрудника</option>${employees.map(employee => `<option value="${employee.id}">${escapeHtml(employee.full_name)}</option>`).join('')}</select></div><div class="control"><label for="assignment-object">Объект</label><select id="assignment-object" name="object_id" required><option value="">Выберите объект</option>${objects.map(object => `<option value="${object.id}">${escapeHtml(object.name)}</option>`).join('')}</select></div><input type="hidden" name="date" value="${workDayDate}"><button class="primary" type="submit">Назначить</button><div id="assignment-error" role="alert"></div></form>` : `<div class="empty-state"><p>Для назначения нужны активированный сотрудник и объект.</p></div>`;
  const dayPlan = (rows, label) => rows?.length ? '<section class="workday-list"><h2>' + label + '</h2>' + planRows(rows,{manager:true}) + '</section>' : '';
  const myDocuments = workDayDate === employeeToday() && user.employee_id ? managerOwnDocumentsPanel(user.permissions) : '';
  return `<section class="page workday-page"><header class="objects-heading workday-head"><h1>Рабочий день</h1><div class="date-navigator" role="group" aria-label="Дата рабочего дня"><button id="previous-day" type="button" aria-label="Предыдущий день">←</button><label for="workday-date">Дата</label><input id="workday-date" type="date" value="${workDayDate}"><button id="next-day" type="button" aria-label="Следующий день">→</button><button id="today" type="button">Сегодня</button></div></header><section class="assignment-panel"><h2>Назначить сотрудника</h2>${form}</section><section class="workday-list"><div class="section-heading"><h2>Сотрудники</h2><span>${assignments.length}</span></div>${assignments.length ? `<div class="table-wrap"><table><thead><tr><th>Сотрудник</th><th>Объект</th><th>Статус</th><th>Отчёт</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state"><h2>Назначений нет</h2><p>Выберите сотрудника и объект выше.</p></div>`}</section>${myDocuments}${dayPlan(items.work_plans,'Работы по плану')}${dayPlan(items.practice_work_plans,'Учебные работы по плану')}</section>`;
}
function editor() {
  const resource = resources[current]; const item = editing || {};
  const title = item.id ? `Карточка: ${item.full_name || item.name || item.address}` : resource.action;
  const field = ([name, label, type, options]) => {
    const value = name === 'phone' ? phoneMask(item[name]) : item[name] || '';
    if (type === 'file') return `<div class="control"><label for="${name}">${label}</label><input id="${name}" type="file" accept="image/jpeg,image/png,image/webp"><p class="field-note">JPG, PNG или WebP до 5 МБ${item.photo_file ? '. Фотография уже загружена' : ''}.</p></div>`;
    if (type !== 'select') {
      const hint = name === 'email' ? ' autocomplete="email" placeholder="name@example.ru"' : name === 'phone' ? ' autocomplete="tel" inputmode="tel" placeholder="+7 (999) 999-99-99" pattern="\\+7 \\(\\d{3}\\) \\d{3}-\\d{2}-\\d{2}"' : '';
      return `<div class="control"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" maxlength="200" required${hint} value="${escapeHtml(value)}"></div>`;
    }
    return `<div class="control"><label for="${name}">${label}</label><select id="${name}" name="${name}" required><option value="" disabled ${value ? '' : 'selected'}>Выберите размер</option>${options.map(option => `<option value="${option}" ${option === value ? 'selected' : ''}>${option}</option>`).join('')}</select></div>`;
  };
  const accessFields = '';
  return `<section class="page form-page"><header class="page-head"><div><button class="back" id="cancel">← К списку</button><h1>${escapeHtml(title)}</h1></div></header><form id="record-form">${resource.fields.map(field).join('')}${current === 'employees' ? `<section class="privacy"><h2>Персональные данные</h2><p>Личный email используется для приглашения сотрудника. Версия политики: «Тестовая политика 1.0».</p><label class="check"><input id="privacy-confirmed" type="checkbox" ${item.privacy_confirmed_at ? 'checked' : ''} required> Подтверждение ознакомления с политикой зафиксировано</label></section>${accessFields}` : ''}<div id="form-error" role="alert"></div><div class="form-actions"><button type="button" id="cancel-bottom">Отменить</button><button class="primary" type="submit">${item.id ? 'Сохранить изменения' : 'Создать карточку'}</button></div></form></section>`;
}
function details() {
  const resource = resources[current]; const item = viewing;
  if (current === 'employees') {
    const personalField = (name, label, wide = false) => `<div class="employee-field ${wide ? 'wide' : ''}"><dt>${label}</dt><dd>${escapeHtml(format(name, item[name]) || 'Не указано')}</dd></div>`;
    const sizeField = (name, label) => `<div class="employee-size"><dt>${label}</dt><dd>${escapeHtml(item[name] || '—')}</dd></div>`;
    const access = item.access_state === 'active' ? 'Учётная запись активирована' : 'Учётная запись ещё не активирована';
    const invitationAction = item.access_state === 'active' ? '' : '<button id="send-invitation" type="button">Отправить приглашение</button>';
    const invitationBlock = `<div class="employee-invitation"><div><h2>Доступ сотрудника</h2><p>${access}</p></div>${invitationAction}<div id="invitation-result" role="status"></div></div>`;
    return `<section class="page employee-detail-page"><article class="employee-card"><header class="employee-card-head"><div class="employee-photo"><span id="employee-initials">${initials(item.full_name)}</span><img id="employee-photo" alt="Фотография сотрудника" hidden></div><div class="employee-card-identity"><p class="employee-card-kicker">Карточка сотрудника</p><h1>${escapeHtml(item.full_name)}</h1></div></header><div class="employee-card-body"><section class="employee-section"><div class="employee-section-heading"><h2>Личные данные</h2><p>4 поля</p></div><dl class="employee-field-grid">${personalField('full_name', 'ФИО', true)}${personalField('email', 'Личный email')}${personalField('phone', 'Телефон')}${personalField('birth_date', 'Дата рождения')}</dl></section><section class="employee-section"><div class="employee-section-heading"><h2>Размеры</h2><p>для экипировки</p></div><dl class="employee-size-grid">${sizeField('clothing_size', 'Размер одежды')}${sizeField('shoe_size', 'Размер обуви')}</dl></section>${invitationBlock}<div class="employee-card-actions"><button class="primary" id="edit">Редактировать данные</button></div></div></article></section>`;
  }
  const visibleFields = resource.fields.filter(([, , type]) => type !== 'file');
  const heading = `<div><button class="back" id="back-list">← К списку</button><h1>${escapeHtml(item.full_name || item.name || item.address)}</h1></div>`;
  if (current === 'objects') {
    return `<section class="page detail-page object-page">${objectDetails(item, escapeHtml, { permissions: user.permissions, employeeId: user.employee_id, productionActions: objectProductionActions(item), stageDetails: objectStageDetails(item), viewHistory: objectViewHistory(item) })}</section>`;
  }
  return `<section class="page detail-page"><header class="page-head detail-head">${heading}<button class="primary" id="edit">Редактировать</button></header><dl class="record-details">${visibleFields.map(([name, label]) => `<div><dt>${label}</dt><dd>${escapeHtml(format(name, item[name]))}</dd></div>`).join('')}</dl></section>`;
}
function finishObjectEntry() {
  for (const animation of objectEntryAnimations) {
    if (animation.playState !== 'idle' && animation.playState !== 'finished') animation.finish();
  }
  objectEntryAnimations = [];
}

function animateObjectEntry() {
  finishObjectEntry();
  const page = document.querySelector('.object-page');
  const objectId = page ? viewing?.id : null;
  const changed = objectId !== animatedObjectId;
  animatedObjectId = objectId;
  if (!page || !changed || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const openedAt = performance.now();
  const lookup = selector => page.querySelector(selector);
  const groups = [
    ...page.querySelectorAll('.object-metric'),
    ...['.object-overview-heading', '.object-phases', '.object-information',
      '.object-completion-documents', '.object-materials', '.object-record-trail'].map(lookup).filter(Boolean),
  ];
  const style = getComputedStyle(page);
  const entryEase = style.getPropertyValue('--object-motion-entry-ease').trim();
  const blockStagger = parseFloat(style.getPropertyValue('--object-motion-stagger'));
  const play = (node, frames, timing) => {
    if (node) objectEntryAnimations.push(node.animate(frames, { fill: 'backwards', easing: entryEase, ...timing }));
  };
  groups.forEach((node, index) => play(node,
    objectBlockEntryFrames,
    { duration: parseFloat(style.getPropertyValue('--object-motion-entry')), delay: index < 4 ? 120 + index * blockStagger : 500 + (index - 4) * 110 },
  ));
  animateObjectTitle(page, play, parseFloat(style.getPropertyValue('--object-motion-title')));
  const textFrames = [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }];
  const textDuration = parseFloat(style.getPropertyValue('--object-motion-text'));
  [page.querySelector('.object-kicker'), page.querySelector('.object-stage-badge')].forEach((node, index) => play(node, textFrames, { duration: textDuration, delay: index * 45 }));
  const bodyDuration = parseFloat(style.getPropertyValue('--object-motion-body'));
  const revealText = (node, delay, duration = bodyDuration) => play(node,
    objectBodyEntryFrames,
    { duration, delay, easing: 'cubic-bezier(.22,.61,.36,1)' },
  );
  page.querySelectorAll('.object-metric').forEach((tile, index) => {
    const offset = index * blockStagger;
    revealText(tile.querySelector('.object-metric-label'), 270 + offset);
    revealText(tile.querySelector(':scope > strong'), 410 + offset);
    revealText(tile.querySelector(':scope > p'), 540 + offset);
    revealText(tile.querySelector('.object-metric-availability'), 650 + offset);
  });
  revealText(page.querySelector('.object-overview-heading h2'), 620);
  revealText(page.querySelector('.object-overview-heading > span'), 700);
  revealText(page.querySelector('.object-phases > .object-section-title h2'), 720);
  revealText(page.querySelector('.object-information .object-section-title h2'), 830);
  page.querySelectorAll('.object-phase-list > li').forEach((phase, index) => {
    const start = 850 + index * 100;
    play(phase.querySelector('.object-phase-marker'), [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 1, transform: 'scale(1)' }], { duration: 550, delay: start - 60 });
    revealText(phase.querySelector('.object-phase-heading'), start);
    phase.querySelectorAll(':scope > div > p').forEach((paragraph, line) => revealText(paragraph, start + 110 + line * 50));
    revealText(phase.querySelector('.object-production'), start + 180);
  });
  const informationRows = page.querySelectorAll([
    '.object-info-group-heading', '.object-info-values > div', '.object-info-note > p',
    '.object-contact-list > li', '.object-info-group > p',
    '.object-info-group > .object-contract-file', '.object-location-meta > p',
  ].join(', '));
  const rowStagger = Math.min(75, 650 / Math.max(1, informationRows.length - 1));
  informationRows.forEach((row, index) => {
    const start = 950 + index * rowStagger;
    const label = row.querySelector(':scope > dt');
    revealText(label || row, start);
    if (label) revealText(row.querySelector(':scope > dd'), start + 90);
  });
  const revealRows = (selector, start) => {
    const rows = page.querySelectorAll(selector);
    const step = Math.min(70, (1700 - start) / Math.max(1, rows.length - 1));
    rows.forEach((row, index) => revealText(row, start + index * step));
  };
  revealRows('.object-handover-heading, .object-document-list > li, .object-completion-documents > .object-placeholder', 1080);
  revealRows('.object-transfer-heading, .object-transfer-match, .object-transfer-change, .object-openings > summary', 1150);

  const animations = objectEntryAnimations;
  const finish = () => {
    page.removeEventListener('focusin', finishOnFocus);
    page.removeEventListener('click', finish);
    if (animations === objectEntryAnimations) finishObjectEntry();
  };
  const finishOnFocus = event => {
    if (event.target.matches(':focus-visible')) finish();
  };
  // Finish after activation so pointerdown cannot move the target before pointerup.
  page.addEventListener('click', finish);
  page.addEventListener('focusin', finishOnFocus);
  return panel => {
    if (!panel.isConnected || animations !== objectEntryAnimations || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const elapsed = performance.now() - openedAt;
    const firstDelay = Math.max(0, 1080 - elapsed);
    panel.querySelectorAll('.materials-heading .object-section-title, .materials-actions, .materials-empty, .materials-summary > li').forEach((row, index) => {
      const delay = firstDelay + Math.min(index * 50, 400);
      const duration = Math.min(bodyDuration, 2400 - elapsed - delay);
      if (duration > 0) revealText(row, delay, duration);
    });
  };
}

function objectEditorDirty() {
  const form = document.querySelector('[data-object-editor]');
  const mode = form?.dataset.documentAction;
  if (mode === 'remove') return false;
  if (mode === 'add') {
    const row = objectInput(form).document_requirements?.find(item => item.id === form.dataset.requirementId);
    return !sameObjectValue('document_requirements',[row],[objectDialogState.documentAction.initial]);
  }
  return Boolean(form && (objectPendingContractFile || Object.entries(objectInput(form)).some(([field, value]) => field !== 'version' && !sameObjectValue(field, value, objectEditBase?.[field]))));
}
function guardObjectEditorUnload(event) {
  if (objectFormSaving || objectEditorDirty()) { event.preventDefault(); event.returnValue = ''; }
}
function objectDialogFrames(frame, ease) {
  return Array.from({ length: 33 }, (_, index) => ({ ...frame(ease(index / 32)), offset: index / 32 }));
}
function clearObjectDialogAnimations() {
  objectDialogAnimations.forEach(animation => animation.cancel());
  objectDialogAnimations = [];
}
function animateObjectDialogOpen(dialog, origin) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const mobile = matchMedia('(max-width: 760px)').matches;
  const bounds = dialog.getBoundingClientRect();
  const x = !mobile && origin ? origin.x + origin.width / 2 - bounds.x - bounds.width / 2 : 0;
  const y = mobile ? 80 : origin ? origin.y + origin.height / 2 - bounds.y - bounds.height / 2 : 18;
  const scale = mobile ? 1 : origin ? .6 : .97;
  const backOut = time => { const remaining = time - 1; return 1 + remaining * remaining * (2.5 * remaining + 1.5); };
  objectDialogAnimations.push(dialog.animate(objectDialogFrames(progress => ({ opacity: Math.min(1, Math.max(0, progress)), transform: `translate3d(${x * (1 - progress)}px, ${y * (1 - progress)}px, 0) scale(${scale + (1 - scale) * progress})` }), backOut), { duration: 450, easing: 'linear', fill: 'both' }));
  const fields = [...dialog.querySelectorAll('.object-edit-fields .control, .object-edit-fields .object-checkbox, .object-document-picker > button, [data-payment-import]')]
    .filter(field => !field.closest('[hidden]'));
  const stagger = Math.min(30, 480 / Math.max(1, fields.length - 1));
  fields.forEach((field, index) => {
    objectDialogAnimations.push(field.animate(objectDialogFrames(progress => ({ opacity: progress, transform: `translateY(${10 * (1 - progress)}px)` }), time => 1 - (1 - time) ** 4), { duration: 550, delay: 120 + index * stagger, easing: 'linear', fill: 'both' }));
  });
}
function confirmObjectDiscard(onDiscard, question) {
  const confirmation = document.querySelector('#object-discard-confirmation');
  confirmation.hidden = false;
  confirmation.setAttribute('role', 'alert');
  confirmation.querySelector('p').textContent = question;
  document.querySelector('#discard-object-edit').onclick = onDiscard;
  document.querySelector('#continue-object-edit').focus();
}
async function closeObjectEditor(discard = false, saved = null) {
  if (objectFormSaving || objectDialogClosing) return;
  if (!discard && objectEditorDirty()) {
    confirmObjectDiscard(() => closeObjectEditor(true), 'Изменения не сохранены. Закрыть окно без сохранения?');
    return;
  }
  const state = objectDialogState;
  const dialog = document.querySelector('#object-edit-dialog');
  paymentImportController?.stop();
  paymentImportController = null;
  objectDialogClosing = true;
  if (dialog) {
    const style = getComputedStyle(dialog);
    const transform = new DOMMatrixReadOnly(style.transform);
    const opacity = Number(style.opacity);
    const scale = Math.hypot(transform.a, transform.b);
    objectDialogAnimations.forEach(animation => animation.pause());
    dialog.classList.add('is-closing');
    dialog.classList.remove('is-open');
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const mobile = matchMedia('(max-width: 760px)').matches;
      const endY = mobile ? 60 : 12; const endScale = mobile ? 1 : .98;
      const closing = dialog.animate(objectDialogFrames(progress => ({ opacity: opacity * (1 - progress), transform: `translate3d(${transform.e * (1 - progress)}px, ${transform.f + (endY - transform.f) * progress}px, 0) scale(${scale + (endScale - scale) * progress})` }), time => time ** 3), { duration: 220, easing: 'linear', fill: 'both' });
      objectDialogAnimations.push(closing);
      await closing.finished.catch(() => {});
    }
  }
  clearObjectDialogAnimations();
  dialog?.close(); dialog?.remove();
  window.removeEventListener('beforeunload', guardObjectEditorUnload);
  if (state) { document.body.style.overflow = state.overflow; document.body.style.paddingRight = state.paddingRight; }
  objectDialogState = null; objectDialogClosing = false; editing = null; objectEditBase = null; objectPendingContractFile = null;
  if (saved) viewing = saved;
  if (saved || state?.refreshCard) {
    render();
    for (const [selector, open] of state?.disclosures || []) { const disclosure = document.querySelector(selector); if (disclosure) disclosure.open = open; }
  } else storeRoute();
  if (state && !(saved && state.creating)) window.scrollTo(state.scrollX, state.scrollY);
  const focus = state?.focus?.isConnected ? state.focus : document.querySelector(state?.creating && !saved ? '#create' : state?.triggerSelector || '#edit');
  if (focus) focus.focus({ preventScroll: true });
  else if (state?.section && !state.creating) {
    const heading = document.querySelector(state.section === 'handover' ? '#object-handover-title' : `#object-section-${state.section} h3`) || document.querySelector('.object-page h1');
    heading?.setAttribute('tabindex', '-1'); heading?.focus({ preventScroll: true });
  }
  else if (saved && state?.creating) { const title = document.querySelector('.object-page h1'); title?.setAttribute('tabindex', '-1'); title?.focus({ preventScroll: true }); }
}
function assigneesForObjectEditor(section, record) {
  return section === 'handover' && canEditObjectDraftField(user.permissions, 'document_requirements', record)
    ? api('/api/manager/object-document-assignees', undefined, 'GET') : [];
}

function levelsForObjectEditor(section, record) {
  if (record.id && section === 'contacts' && can('view_object_contacts')) {
    return getContactLevels(api).then(catalog => catalog.levels);
  }
  return [];
}

async function showObjectEditor(section = objectDialogState?.section || 'information') {
  if (!editing || objectDialogClosing) return;
  root.querySelector('[data-contact-catalog-status]')?.remove();
  const record = editing;
  const isHandover = section === 'handover';
  const trigger = isHandover ? root.querySelector('#edit-handover-documents') : section === 'contacts' ? root.querySelector('#edit-object-contacts') : null;
  const notice = document.createElement('div');
  if (trigger) {
    notice.dataset.contactCatalogStatus = '';
    notice.className = 'field-note';
    notice.setAttribute('role', 'status');
    notice.textContent = isHandover ? 'Загружаем список сотрудников…' : 'Загружаем уровни контактов…';
    trigger.parentElement.after(notice);
  }
  try {
    const [levels, assignees] = await Promise.all([levelsForObjectEditor(section, record), assigneesForObjectEditor(section, record)]);
    if (current !== 'objects' || record !== editing || (trigger && !notice.isConnected)) return;
    notice.remove();
    displayObjectEditor(section, levels, assignees);
  } catch (error) {
    if (!notice.isConnected || record !== editing) return;
    if (isHandover && error.status === 403 && !objectDialogState) {
      try {
        await load(true);
        return;
      } catch (refreshError) {
        error = refreshError;
      }
    }
    notice.className = 'error';
    notice.setAttribute('role', 'alert');
    notice.innerHTML = `<p>Не удалось загрузить ${isHandover ? 'список сотрудников' : 'уровни контактов'}. ${escapeHtml(error.message)}</p><button type="button">Повторить загрузку</button>`;
    notice.querySelector('button').onclick = () => showObjectEditor(section);
  }
}

function displayObjectEditor(section, contactLevels, documentAssignees) {
  if (objectDialogClosing) return;
  if (!objectDialogState) {
    objectPendingContractFile = null;
    const creating = !editing.id;
    const triggerSelector = creating ? '#create' : section === 'handover' ? '#edit-handover-documents' : `#edit-object-${section}`;
    const trigger = document.querySelector(triggerSelector);
    objectDialogState = { creating, section, triggerSelector, focus: trigger, origin: document.activeElement === trigger ? trigger.getBoundingClientRect().toJSON() : null, scrollX: window.scrollX, scrollY: window.scrollY, overflow: document.body.style.overflow, paddingRight: document.body.style.paddingRight, disclosures: ['.object-openings'].map(selector => [selector, Boolean(document.querySelector(selector)?.open)]) };
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbar > 0) document.body.style.paddingRight = `${parseFloat(getComputedStyle(document.body).paddingRight) + scrollbar}px`;
    document.body.style.overflow = 'hidden';
    window.addEventListener('beforeunload', guardObjectEditorUnload);
  }
  const replacing = Boolean(document.querySelector('#object-edit-dialog'));
  paymentImportController?.stop();
  paymentImportController = null;
  clearObjectDialogAnimations();
  document.querySelector('#object-edit-dialog')?.remove();
  objectDialogState.documentAssignees = documentAssignees;
  root.insertAdjacentHTML('beforeend', objectEditor(editing, escapeHtml, { permissions: user.permissions, section: objectDialogState.section, contactLevels, documentAssignees, documentAction: objectDialogState.documentAction }));
  const dialog = document.querySelector('#object-edit-dialog');
  document.querySelector('#close-object-editor').onclick = () => closeObjectEditor();
  document.querySelector('#cancel-bottom').onclick = () => objectDialogState.documentAction ? changeDocumentAction(null) : closeObjectEditor();
  document.querySelector('#continue-object-edit').onclick = () => { document.querySelector('#object-discard-confirmation').hidden = true; document.querySelector('#close-object-editor').focus(); };
  document.querySelector('#discard-object-edit').onclick = () => closeObjectEditor(true);
  dialog.addEventListener('cancel', event => { event.preventDefault(); closeObjectEditor(); });
  dialog.addEventListener('keydown', event => { if (objectDialogClosing) event.preventDefault(); });
  let backdropPressed = false;
  dialog.addEventListener('pointerdown', event => { backdropPressed = event.target === dialog; });
  dialog.addEventListener('click', event => { if (event.target === dialog && backdropPressed) closeObjectEditor(); backdropPressed = false; });
  bindObjectEditor(contactLevels);
  if (replacing) dialog.classList.add('is-open');
  dialog.showModal();
  if (!replacing) {
    getComputedStyle(dialog, '::backdrop').opacity;
    dialog.classList.add('is-open');
    animateObjectDialogOpen(dialog, objectDialogState.origin);
  }
  const initial = (section === 'handover' && !objectDialogState.documentAction ? dialog.querySelector('[data-document-action="edit"]') : null) || dialog.querySelector('input:not([type="hidden"]):not([hidden]):not(#payment-import-file), select, textarea') || dialog.querySelector('.object-edit-close');
  initial?.focus({ preventScroll: true });
  storeRoute();
}
function bindObjectEditor(contactLevels) {
  const form = document.querySelector('[data-object-editor]');
  if (!form) return;
  form.addEventListener('submit', save);
  form.querySelectorAll('#contact_phone, [data-contact-field="phone"]').forEach(bindContactPhoneInput);
  bindObjectCollections(form, contactLevels);
  const typeChoice = form.querySelector('#object-document-type');
  if (typeChoice) {
    const title = form.querySelector('[data-document-field="title"]');
    let customTitle = typeChoice.value === 'other' ? title.value : '';
    typeChoice.onchange = () => {
      if (!title.disabled) customTitle = title.value;
      title.disabled = typeChoice.value !== 'other';
      title.closest('[data-document-title]').hidden = title.disabled;
      title.value = title.disabled ? typeChoice.selectedOptions[0].textContent : customTitle;
      if (!title.disabled) title.focus();
    };
  }
  if (form.dataset.documentAction === 'assign') {
    const select = form.querySelector('[data-document-field="responsible_employee_id"]');
    const submit = form.querySelector('[type="submit"]');
    const assignLabel = submit.textContent;
    const update = () => {
      submit.disabled = Boolean(select.selectedOptions[0]?.disabled) || !objectEditorDirty();
      submit.textContent = select.value === '' && !submit.disabled ? 'Снять назначение' : assignLabel;
    };
    select.onchange = update;
    update();
  }
  if (form.dataset.objectSection === 'payment') {
    paymentImportController = bindPaymentImport(form, {
      endpoint: `${apiRoot}/api/manager/objects/${encodeURIComponent(form.dataset.recordId)}/payment-import`,
      getToken: () => token,
    });
  }
  if (!form.querySelector('#object-map')) return;
  const locationPanel = form.querySelector('#object-location');
  initializeObjectMap(api).catch(() => {
    if (!locationPanel.isConnected) return;
    const status = locationPanel.querySelector('#object-map-status');
    if (status) status.textContent = 'Карта недоступна. Адрес можно указать вручную.';
    locationPanel.querySelector('#object-map').hidden = true;
  });
}

function changeDocumentAction(action, {discard = false, message = ''} = {}) {
  if (objectFormSaving || objectDialogClosing) return;
  if (!discard && objectEditorDirty()) {
    confirmObjectDiscard(() => changeDocumentAction(action,{discard:true}), 'Изменения документа не сохранены. Продолжить без сохранения?');
    return;
  }
  const previous = objectDialogState.documentAction;
  if (action && (!canEditObjectDraftField(user.permissions,'document_requirements',objectEditBase) || !allowedDocumentAction(action,objectEditBase.document_requirements))) return;
  editing = {...objectEditBase};
  objectDialogState.documentAction = action;
  displayObjectEditor('handover',[],objectDialogState.documentAssignees);
  const form = document.querySelector('[data-object-editor]');
  if (action?.mode === 'add') action.initial = objectInput(form).document_requirements.find(row => row.id === action.id);
  if (!action && previous?.id) {
    const row = [...form.querySelectorAll('[data-requirement-id]')].find(item => item.dataset.requirementId === previous.id);
    (row?.querySelector(`[data-document-action="${previous.mode}"]`) || row?.querySelector('button') || form.querySelector('[data-add-document-requirement]'))?.focus({preventScroll:true});
  }
  if (message) {
    const status = form.querySelector('[data-document-operation-status]') || form.querySelector('#form-error');
    status.textContent = message;
  }
}

function bindObjectCollections(form, contactLevels) {
  form.addEventListener('click', event => {
    if (objectFormSaving) return;
    const button = event.target.closest('button');
    if (!button) return;
    if (button.matches('[data-add-object-contact]')) {
      const id = crypto.randomUUID();
      const list = form.querySelector('#object-extra-contacts');
      list.insertAdjacentHTML('beforeend', objectContactEditorRow({ id, position: '', name: '', phone: '', show_to_workers: false }, id, escapeHtml, contactLevels));
      const row = list.lastElementChild;
      bindContactPhoneInput(row.querySelector('[data-contact-field="phone"]'));
      row.querySelector('input')?.focus();
    } else if (button.matches('[data-remove-object-contact]')) {
      const row = button.closest('[data-object-contact-row]');
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      (next?.querySelector('input') || form.querySelector('[data-add-object-contact]'))?.focus();
    } else if (button.matches('[data-add-document-requirement]')) {
      changeDocumentAction({mode:'add',id:crypto.randomUUID(),type:'act'});
    } else if (button.matches('[data-remove-document-requirement]')) {
      changeDocumentAction({mode:'remove',id:form.dataset.requirementId});
    } else if (button.matches('[data-document-action]')) {
      changeDocumentAction({mode:button.dataset.documentAction,id:button.closest('[data-requirement-id]')?.dataset.requirementId});
    }
  });
  const file = form.querySelector('#contract_file');
  if (file && objectPendingContractFile) {
    const status = form.querySelector('#contract-upload-status');
    if (status) status.textContent = `Выбран файл: ${objectPendingContractFile.name}. Он сохранён в вашем черновике.`;
    const concluded = form.querySelector('#contract_concluded');
    if (concluded) concluded.disabled = false;
  }
  file?.addEventListener('change', () => {
    const chosen = file.files[0];
    objectPendingContractFile = chosen || null;
    const error = chosen && (!['application/pdf', 'image/jpeg', 'image/png'].includes(chosen.type) || chosen.size > 5 * 1024 * 1024) ? 'Выберите PDF, JPG или PNG размером до 5 МБ.' : '';
    file.setCustomValidity(error);
    const status = form.querySelector('#contract-upload-status');
    if (status) status.textContent = error || (chosen ? `Выбран файл: ${chosen.name}. Он будет прикреплён при сохранении.` : '');
    const concluded = form.querySelector('#contract_concluded');
    if (concluded) { concluded.checked = chosen ? false : Boolean(editing.contract_concluded); concluded.disabled = Boolean(error) || (!chosen && !editing.contract_attachment); }
  });
  bindContractDownloads(form);
}

function bindContractDownloads(scope) {
  scope.querySelectorAll('[data-contract-download]').forEach(button => button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const object = editing || viewing;
      const response = await fetch(`${apiRoot}/api/manager/objects/${object.id}/contract-files/${button.dataset.fileId}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10000) });
      if (!response.ok) { const result = await response.json().catch(() => ({})); throw new Error(result.error || 'Не удалось скачать договор.'); }
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement('a');
      link.href = url; link.download = object.contract_attachment?.name || 'Договор';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) {
      const target = scope.querySelector('#form-error') || document.querySelector('#object-action-error');
      if (target) target.textContent = error.message;
    } finally { if (button.isConnected && !objectFormSaving) button.disabled = false; }
  }));
}
const equipmentMovements = (rows, id) => rows?.filter(row => String(row.equipment_id) === String(id));
const warehouseEquipmentRequests = new WeakMap();

function openWarehouseEquipment(panel, { id = null, trigger, refresh, history, mode = 'view', fromLink = false } = {}) {
  if (!can('manage_equipment') || !panel.isConnected || warehouseEquipmentRequests.has(panel) || panel.querySelector('dialog[open]')) return;
  const equipment = resources.equipment;
  const endpoint = `/api/manager/equipment${id == null ? '' : `/${encodeURIComponent(id)}`}`;
  const creating = id == null;
  let editingUnit = creating || mode === 'edit';
  let saving = false;
  let unit, places;
  const dialog = document.createElement('dialog');
  dialog.className = 'object-edit-dialog warehouse-dialog warehouse-equipment-detail';
  const titleId = 'warehouse-equipment-detail-title';
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.innerHTML = `${warehousePopupHeader(creating ? equipment.action : equipment.title, '', titleId)}<form class="object-edit-form"><div class="object-edit-fields"></div><footer class="object-edit-footer" hidden><div class="form-actions"></div></footer></form>`;
  const popup = warehousePopup(dialog, { onDismiss: () => close(), canDismiss: () => !saving });
  const heading = dialog.querySelector('h2');
  const form = dialog.querySelector('form');
  const fields = form.querySelector('.object-edit-fields');
  const footer = form.querySelector('footer');
  const actions = footer.querySelector('.form-actions');
  const currentPlace = () => places.find(place => String(place.id) === String(unit.warehouse_place_id));
  const placeName = () => currentPlace()?.name || unit.place_name;
  const canMove = () => unit.id && can('manage_warehouse') && canMoveEquipment(unit,places);

  function finishClose(savedId) {
    dialog.remove();
    if (!panel.isConnected) return;
    if (fromLink) storeRoute();
    const retry = panel.querySelector('[data-retry]');
    if (retry) { retry.focus(); return; }
    const card = savedId == null ? null : panel.querySelector(`[data-open-equipment="${CSS.escape(String(savedId))}"]`);
    const original = trigger?.isConnected ? trigger : null;
    const fallback = panel.querySelector('[data-create-equipment]') || panel.querySelector('[data-view][aria-pressed="true"]');
    (card || original || fallback)?.focus({ preventScroll: true });
  }

  function close(savedId = unit?.id ?? id) {
    if (!dialog.open || popup.closing) return;
    warehouseEquipmentRequests.get(panel)?.();
    popup.close(() => finishClose(savedId));
  }

  function showLoaded() {
    heading.textContent = creating ? equipment.action : editingUnit ? 'Редактировать оборудование' : unit.name;
    footer.hidden = false;
    let move = canMove() ? `<button type="button" data-operation="move" data-id="${escapeHtml(unit.id)}">${escapeHtml(equipmentMoveLabel(unit,places))}</button>` : '';
    if (can('manage_warehouse') && canCancelEquipmentHandoff(unit)) {
      move = `<button type="button" data-operation="cancel_handoff" data-id="${escapeHtml(unit.id)}" data-place="${escapeHtml(unit.pending_transfer_id)}">Отменить передачу</button>`;
    }
    if (editingUnit) {
      const openPlaces = places.filter(place => !place.closed && place.kind !== 'object');
      const controls = equipment.fields.map(([key, label]) => `<label>${label}<input name="${key}" type="text" maxlength="200"${key === 'serial_number' ? '' : ' required'} value="${escapeHtml(unit[key])}"></label>`).join('');
      const placeControl = creating
        ? `<label>Место хранения<select name="warehouse_place_id" required${openPlaces.length ? '' : ' disabled'}><option value="">${openPlaces.length ? 'Выберите место' : 'Нет доступных мест хранения'}</option>${openPlaces.map(place => `<option value="${escapeHtml(place.id)}">${escapeHtml(place.name)}</option>`).join('')}</select></label>`
        : `<p class="warehouse-form-context"><strong>Место хранения</strong><span data-equipment-location>${escapeHtml(placeName() || 'Не указано')}</span></p>`;
      fields.innerHTML = `${controls}${placeControl}<p role="alert"></p>`;
      actions.innerHTML = `${move}<button type="button" data-cancel-equipment>Отмена</button><button class="primary" type="submit"${creating && !openPlaces.length ? ' disabled' : ''}>${creating ? 'Создать карточку' : 'Сохранить изменения'}</button>`;
    } else {
      const values = equipment.fields.filter(([key]) => key !== 'name').map(([key, label]) => [label, unit[key]]);
      const details = equipmentLocationFacts(unit,places) + values.map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value || 'Не указано')}</dd></div>`).join('');
      const trail = warehouseEquipmentHistory(history);
      fields.innerHTML = `<section class="object-panel object-edit-wide"><h3 class="object-section-title">Паспорт оборудования</h3><dl class="warehouse-passport-fields">${details}</dl></section>${trail}`;
      actions.innerHTML = `${move}<button class="primary" type="button" data-edit-equipment>Редактировать</button>`;
    }
  }

  async function loadUnit(source) {
    if (warehouseEquipmentRequests.has(panel)) return;
    const previousBusy = source?.getAttribute('aria-busy');
    const clearRequest = () => {
      warehouseEquipmentRequests.delete(panel);
      if (previousBusy == null) source?.removeAttribute('aria-busy');
      else source.setAttribute('aria-busy', previousBusy);
    };
    warehouseEquipmentRequests.set(panel, clearRequest);
    source?.setAttribute('aria-busy', 'true');
    let result, failure;
    try {
      result = await Promise.all([
        api('/api/manager/equipment/places', undefined, 'GET'),
        creating ? {} : api(endpoint, undefined, 'GET'),
      ]);
    } catch (error) {
      failure = error;
    }
    if (warehouseEquipmentRequests.get(panel) !== clearRequest) return;
    clearRequest();
    if (!panel.isConnected || current !== 'warehouse' || warehouseView !== 'equipment' || popup.closing) return;
    if (!dialog.open && panel.querySelector('dialog[open]')) return;
    if (failure) {
      fields.innerHTML = '<p role="alert"></p><button type="button" data-retry-equipment>Повторить загрузку</button>';
      fields.querySelector('[role="alert"]').textContent = failure.message;
    } else {
      const [locations, record] = result;
      places = locations.places;
      unit = record;
      showLoaded();
    }
    if (!dialog.open) {
      panel.append(dialog);
      popup.open();
    }
    const focus = failure ? fields.querySelector('[data-retry-equipment]') : editingUnit ? form.elements.name : heading;
    focus.focus({ preventScroll: true });
  }

  function moveUnit(button) {
    const scrollTop = fields.scrollTop;
    let latest;
    let needsRefresh = false;
    popup.close(() => {
      if (!dialog.isConnected) return;
      openOperation(panel, button, { equipment: [{ ...unit, place_name: placeName() }], places }, api, async (quiet, options) => {
        latest = await refresh(quiet, options);
        needsRefresh = options?.afterOperation && !latest;
        return latest;
      }, {
        replacing: true,
        keepLayer: () => !needsRefresh,
        onClose: updated => {
          if (!dialog.isConnected) return;
          if (needsRefresh) { finishClose(unit.id); return; }
          places = latest?.places || places;
          history = equipmentMovements(latest?.equipment_movements, unit.id) ?? history;
          const located = latest?.equipment.find(row => String(row.id) === String(unit.id)) || updated;
          if (located) {
            unit = { ...unit, ...located };
            if (editingUnit) {
              fields.querySelector('[data-equipment-location]').textContent = placeName() || 'Не указано';
              button.hidden = button.dataset.operation === 'cancel_handoff' ? !canCancelEquipmentHandoff(unit) : !canMove();
            } else showLoaded();
          }
          popup.open({ replacing: true });
          (actions.querySelector('[data-operation="move"]:not([hidden])') || heading).focus({ preventScroll: true });
          fields.scrollTop = scrollTop;
        },
      });
    }, { replacing: true });
  }

  dialog.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button || saving || popup.closing) return;
    if (button.hasAttribute('data-retry-equipment')) loadUnit(button);
    else if (button.hasAttribute('data-edit-equipment')) {
      editingUnit = true;
      showLoaded();
      form.elements.name.focus({ preventScroll: true });
    }
    else if (button.hasAttribute('data-cancel-equipment')) {
      if (creating || mode === 'edit') close();
      else { editingUnit = false; showLoaded(); actions.querySelector('[data-edit-equipment]').focus({ preventScroll: true }); }
    } else if (['move','cancel_handoff'].includes(button.dataset.operation)) moveUnit(button);
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (saving || popup.closing || !dialog.open || !editingUnit || !unit || !form.reportValidity()) return;
    const input = Object.fromEntries(new FormData(form));
    const controls = [...dialog.querySelectorAll('input, select, button')].filter(control => !control.disabled);
    const submit = actions.querySelector('[type="submit"]');
    const errorNotice = fields.querySelector('[role="alert"]');
    const submitLabel = submit.textContent;
    saving = true;
    controls.forEach(control => { control.disabled = true; });
    form.setAttribute('aria-busy', 'true');
    submit.textContent = 'Сохраняем…';
    errorNotice.textContent = '';
    let saved;
    try {
      saved = await api(endpoint, input, creating ? 'POST' : 'PUT');
    } catch (error) {
      if (!dialog.isConnected) return;
      errorNotice.textContent = error.message;
      controls.forEach(control => { control.disabled = false; });
      form.removeAttribute('aria-busy');
      submit.textContent = submitLabel;
      saving = false;
      submit.focus();
      return;
    }
    if (!dialog.isConnected) return;
    try {
      await refresh(true, {afterOperation: true});
    } finally {
      close(saved.id);
    }
  });
  loadUnit(trigger || panel.querySelector('[data-view="equipment"]'));
}
function returnToList() {
  editing = null; viewing = null; render();
}
async function loadSupplyView(target, method, options) {
  if (!target.hidden) target.textContent = 'Загружаем заявки…';
  const manager = method === 'mountSupplyQueue' || method === 'bindObjectSupply';
  const sessionToken = token;
  try {
    const [supply,actor] = await Promise.all([
      import('./warehouse/supply-view.js'),
      manager ? api('/api/auth/session',undefined,'GET').then(session => session.user) : user,
    ]);
    if (!target.isConnected || sessionToken !== token) return;
    const has = permission => actor.permissions?.includes(permission);
    if (method === 'bindObjectSupply' && !(has('view_objects') && has('manage_supply_requests'))) {
      target.replaceChildren();
      return;
    }
    const access = method === 'mountSupplyQueue' ? {canManage:has('manage_warehouse')}
      : method === 'bindObjectSupply' ? {canRequest:true} : {};
    supply[method](target,{...options,...access,api,actorId:actor.id});
  } catch (error) {
    if (!target.isConnected || target.hidden) return;
    if (manager && (error.status === 401 || error.status === 403)) {
      options.onReviewCount?.();
      const message = error.status === 401 ? 'Сеанс завершён. Войдите снова, чтобы открыть заявки.' : 'Доступ к заявкам закрыт.';
      target.innerHTML = `<p role="alert">${message}</p>`;
      return;
    }
    target.innerHTML = '<p role="alert">Не удалось загрузить интерфейс снабжения.</p><button type="button">Повторить загрузку</button>';
    target.querySelector('button').onclick = () => loadSupplyView(target,method,options);
  }
}

function render(message = '', legacyEquipmentRoute = null) {
  employeeRoute = null;
  document.title = 'Кабинет управления · MAXIMUM';
  materialsController?.destroy(); materialsController = null;
  paymentImportController?.stop(); paymentImportController = null;
  const objectForm = document.querySelector('[data-object-editor]');
  if (current === 'objects' && editing && objectForm?.dataset.recordId === String(editing.id || '')) {
    const draft = objectInput(objectForm);
    editing = { ...editing, ...draft };
  }
  const linkedEquipment = legacyEquipmentRoute && current === 'warehouse' && warehouseView === 'equipment' && can('manage_equipment')
    && (legacyEquipmentRoute.mode === 'create' || (legacyEquipmentRoute.id && ['view','edit'].includes(legacyEquipmentRoute.mode)));
  const screen = JSON.stringify([current,viewing ? 'view' : editing && current !== 'objects' ? 'edit' : 'list',
    viewing?.id ?? (current !== 'objects' ? editing?.id : null) ?? null,current === 'settings' ? settingsSection : null]);
  const screenChanged = screen !== renderedManagerScreen || !root.querySelector('.shell');
  renderedManagerScreen = screen;
  if (!linkedEquipment) storeRoute();
  root.innerHTML = `<div class="shell">${nav()}<div class="scrim" id="scrim" aria-hidden="true"></div><main class="content"><header class="mobile-head"><button type="button" class="menu-icon" id="open-menu" aria-label="Открыть меню" aria-controls="cabinet-sidebar" aria-expanded="false">${sidebarIcon('menu')}</button><span>${resources[current].title}</span></header>${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}${viewing ? details() : editing === null || current === 'objects' ? list() : editor()}</main></div>`;
  if (screenChanged) window.scrollTo({top:0,left:0,behavior:'instant'});
  const objectsListPage = root.querySelector('.object-list-page');
  if (objectsListPage && screenChanged && !editing) queueMicrotask(() => {
    // Returning to a record restores scroll and focus synchronously after render.
    if (objectsListPage.isConnected && !objectsListPage.contains(document.activeElement) && sectionMotion.matches && !document.hidden) {
      animateSectionEntry(objectsListPage);
    }
  });
  const warehouse = root.querySelector('[data-warehouse]');
  if (warehouse) mountWarehouse(warehouse, api, can('manage_warehouse'), {
    initialView: warehouseView,
    stockFilterOwner: user.id,
    canViewMaterials: canViewMaterials(),
    canManageEquipment: can('manage_equipment'),
    onSupply: (target,onReviewCount) => loadSupplyView(target,'mountSupplyQueue',{onReviewCount}),
    onCreateEquipment: (trigger, refresh) => openWarehouseEquipment(warehouse, { trigger, refresh }),
    onOpenEquipment: (id, trigger, refresh, history) => openWarehouseEquipment(warehouse, { id, trigger, refresh, history }),
    onReady: (refresh, data) => {
      if (!linkedEquipment || warehouseView !== 'equipment') return;
      const { mode, id } = legacyEquipmentRoute;
      if (mode === 'create') openWarehouseEquipment(warehouse, { refresh, fromLink: true });
      else if (id && (mode === 'view' || mode === 'edit')) openWarehouseEquipment(warehouse, {
        id, mode, refresh, history: equipmentMovements(data.equipment_movements, id), fromLink: true,
      });
    },
    onViewChange: view => {
      if (!warehouse.isConnected) return;
      if (view !== 'equipment') warehouseEquipmentRequests.get(warehouse)?.();
      warehouseView = view;
      storeRoute();
      window.scrollTo({top:0,left:0,behavior:'instant'});
    },
  });
  root.querySelector('#personal-day')?.addEventListener('click', () => { location.hash = '#employee/reports'; });
  const materialPanel = root.querySelector('[data-object-materials]');
  const onSummaryReady = animateObjectEntry();
  if (materialPanel && current === 'objects' && viewing) materialsController = mountObjectMaterials(materialPanel, { objectId: viewing.id, getToken: () => token, api, canEdit: () => can('edit_objects'), onSummaryReady });
  const sidebar = root.querySelector('#cabinet-sidebar');
  const shell = sidebar.closest('.shell');
  sidebar.querySelectorAll('[data-section]').forEach(button => {
    button.onclick = () => navigateSection(button, sidebar, shell);
  });
  sidebar.addEventListener('keydown', handleSidebarKey);
  root.querySelector('#open-menu').onclick = () => setMobileMenu(true);
  sidebar.querySelector('#close-menu').onclick = () => setMobileMenu(false);
  root.querySelector('#scrim').onclick = () => setMobileMenu(false);
  document.querySelector('#logout').onclick = async () => { try { await api('/api/auth/logout', {}, 'POST'); } finally { token = null; user = null; sessionStorage.removeItem('maximum-work-token'); sessionStorage.removeItem(routeKey); history.replaceState(null, '', location.pathname); loginView(); } };
  document.querySelector('#create')?.addEventListener('click', () => { viewing = null; editing = {}; objectEditBase = null; if (current === 'objects') showObjectEditor(); else render(); });
  bindRecordLinks();
  bindObjectsList();
  const personalDocuments = root.querySelector('[data-document-tasks]');
  if (personalDocuments) void mountDocumentTasks(personalDocuments,{api,apiRoot,getToken:()=>token});
  if (current === 'objects' && viewing) {
    bindContractDownloads(root);
    const reports = root.querySelector('[data-object-reports]');
    reports?.addEventListener('click', () => openObjectReports(viewing, reports));
    const objectId = viewing.id, closed = Boolean(viewing.closed_at);
    const handover = root.querySelector('.object-completion-documents');
    if (handover) bindDocumentSubmissions(handover, {api,apiRoot,getToken:()=>token,onSubmitted:()=>refreshSubmittedDocuments(handover,objectId)});
    const canRequest = can('view_objects') && can('manage_supply_requests');
    bindObjectWarehouse(root,{objectId,objectName:viewing.official_name || viewing.name,withStock:canViewMaterials(),
      withSummary:canViewMaterials() || can('manage_equipment'), api,
      onSupply:canRequest ? (target,createOnOpen) => loadSupplyView(target,'bindObjectSupply',{objectId,closed,createOnOpen}) : null,
    });
  }
  document.querySelector('#back-list')?.addEventListener('click', async () => {
    if (current === 'settings') { current = firstSection(); await load(); return; }
    const previous = current === 'objects' && String(viewing?.id) === String(objectListReturn?.id) ? objectListReturn : null;
    returnToList();
    if (!previous) return;
    const link = root.querySelector(`[data-record="${CSS.escape(String(previous.id))}"]`);
    if (!link) return;
    window.scrollTo({top:previous.scroll,left:0,behavior:'instant'});
    const bounds = link.getBoundingClientRect();
    link.focus({preventScroll:bounds.bottom > 0 && bounds.top < window.innerHeight});
  });
  document.querySelector('#edit')?.addEventListener('click', () => {
    editing = { ...viewing }; viewing = null; render();
  });
  document.querySelector('#edit-handover-documents')?.addEventListener('click', () => {
    objectEditBase = { ...viewing }; editing = { ...viewing };
    showObjectEditor('handover');
  });
  document.querySelectorAll('[data-object-edit-section]').forEach(button => button.addEventListener('click', () => {
    const section = button.dataset.objectEditSection;
    if (!Object.hasOwn(objectEditSectionFields, section)) return;
    objectEditBase = { ...viewing }; editing = { ...viewing };
    showObjectEditor(section);
  }));
  document.querySelector('#cancel')?.addEventListener('click', returnToList);
  document.querySelector('#cancel-bottom')?.addEventListener('click', returnToList);
  if (current !== 'objects') document.querySelector('#record-form')?.addEventListener('submit', save);
  document.querySelector('#release-object')?.addEventListener('click', changeObjectStage);
  document.querySelectorAll('[data-object-stage]').forEach(button => button.addEventListener('click', changeObjectStage));
  document.querySelector('#close-object')?.addEventListener('click', closeCompletedObject);
  document.querySelectorAll('[data-cancel-assignment]').forEach(button => button.addEventListener('click', cancelAssignment));
  document.querySelector('#access-form')?.addEventListener('change', updatePermissionDependencies);
  document.querySelector('#assignment-form')?.addEventListener('submit', saveAssignment);
  document.querySelector('#workday-date')?.addEventListener('change', event => changeWorkDay(event.currentTarget.value));
  document.querySelector('#previous-day')?.addEventListener('click', () => shiftWorkDay(-1));
  document.querySelector('#next-day')?.addEventListener('click', () => shiftWorkDay(1));
  document.querySelector('#today')?.addEventListener('click', () => changeWorkDay(new Date().toLocaleDateString('en-CA')));
  document.querySelector('#email-form')?.addEventListener('submit', saveEmailSettings);
  document.querySelector('#add-email-service')?.addEventListener('click', () => { emailFormOpen = true; render(); });
  document.querySelector('#cancel-email-service')?.addEventListener('click', () => { emailFormOpen = false; render(); });
  document.querySelector('#send-invitation')?.addEventListener('click', sendInvitation);
  document.querySelector('#access-form')?.addEventListener('submit', saveAccessSettings);
  document.querySelectorAll('[data-access-employee]').forEach(button => button.onclick = () => { accessEmployeeId = Number(button.dataset.accessEmployee); render(); });
  const settingsTabs = [...root.querySelectorAll('[data-settings-tab]')];
  function selectSettingsTab(button) {
    if (settingsSection === button.dataset.settingsTab) return;
    settingsSection = button.dataset.settingsTab;
    emailFormOpen = false;
    render();
    document.getElementById(button.id)?.focus();
  }
  settingsTabs.forEach((button, index) => {
    button.onclick = () => selectSettingsTab(button);
    button.onkeydown = event => {
      const count = settingsTabs.length;
      const target = { ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      selectSettingsTab(settingsTabs[target]);
    };
  });
  const contactLevelPanel = root.querySelector('#settings-contact-levels');
  if (contactLevelPanel && can('manage_settings')) mountContactLevelSettings(contactLevelPanel, api, escapeHtml);
  document.querySelector('#phone')?.addEventListener('input', event => { event.currentTarget.value = phoneMask(event.currentTarget.value); });
  if (viewing?.photo_file && current === 'employees') showEmployeePhoto(viewing);
  else clearPhotoUrl();
  if (editing !== null && current === 'objects') {
    showObjectEditor();
  }
}
function systemSettings() {
  const email = items.email || {};
  const employees = items.access || []; const selected = employees.find(employee => String(employee.id) === String(accessEmployeeId)) || employees[0]; if (selected) accessEmployeeId = selected.id;
  const accessPanel = `<div class="access-settings"><section class="access-list"><h2>Учётные записи и права</h2><p>Сотрудник появляется здесь после создания карточки.</p>${employees.map(employee => `<button data-access-employee="${employee.id}" class="access-person ${employee.id === selected?.id ? 'active' : ''}"><strong>${escapeHtml(employee.full_name)}</strong><span>${escapeHtml(employee.position || 'Должность не указана')}</span></button>`).join('')}</section>${selected ? `<form id="access-form" class="privacy"><h2>${escapeHtml(selected.full_name)}</h2><p>${escapeHtml(selected.position || 'Должность не указана')}</p><p class="field-note">Права назначаются сотруднику, независимо от должности. Изменение сведений требует права их просмотра.</p>${permissionGrid(selected.permissions || [])}<div id="access-error" role="alert"></div><div class="form-actions"><button class="primary" type="submit">Сохранить права</button></div></form>` : `<section class="empty-state"><h2>Сотрудников пока нет</h2><p>После создания карточки сотрудник появится здесь.</p></section>`}</div>`;
  const providerName = String(email.host || '').includes('gmail.com') ? 'Gmail' : email.host || 'Почтовый сервис';
  const currentEmailService = email.configured
    ? `<article class="mail-service"><header><div><p>Подключённый сервис</p><h2>${escapeHtml(providerName)}</h2></div><span class="mail-service-state">Работает</span></header><dl><div><dt>Адрес отправителя</dt><dd>${escapeHtml(email.sender)}</dd></div><div><dt>Подключение</dt><dd>${escapeHtml(email.host)}:${escapeHtml(email.port)}</dd></div></dl></article>`
    : `<section class="mail-empty"><h2>Почтовый сервис не подключён</h2><p>Добавьте сервис, чтобы отправлять сотрудникам приглашения.</p></section>`;
  const emailForm = emailFormOpen
    ? `<form id="email-form" class="mail-service-form"><header><h2>Добавить почтовый сервис</h2><p>Новый сервис станет рабочим только после успешной проверки. Текущее подключение до этого продолжит работать.</p></header><div class="control"><label for="smtp-host">SMTP-сервер</label><input id="smtp-host" name="host" required placeholder="smtp.example.ru"></div><div class="control"><label for="smtp-port">Порт</label><input id="smtp-port" name="port" type="number" min="1" max="65535" required value="465"></div><div class="control"><label for="smtp-username">Логин</label><input id="smtp-username" name="username" required autocomplete="username"></div><div class="control"><label for="smtp-password">Пароль приложения</label><input id="smtp-password" name="password" type="password" required autocomplete="new-password"></div><div class="control"><label for="mail-sender">Адрес отправителя</label><input id="mail-sender" name="sender" type="email" required autocomplete="email" placeholder="noreply@example.ru"></div><label class="check"><input name="secure" type="checkbox" checked> Использовать защищённое соединение TLS</label><div id="email-error" role="alert"></div><div class="form-actions"><button id="cancel-email-service" type="button">Отменить</button><button class="primary" type="submit">Проверить и подключить</button></div></form>`
    : '<button id="add-email-service" class="primary mail-add-button" type="button">Добавить сервис</button>';
  const emailPanel = !email.configured && !email.storage_ready
    ? `<div class="error">Защищённое хранилище почтовых настроек не подготовлено на сервере.</div>`
    : `<section class="mail-settings" aria-labelledby="mail-settings-title"><div class="mail-settings-heading"><h2 id="mail-settings-title">Почтовый сервис</h2><p>Используется для отправки приглашений сотрудникам.</p></div>${currentEmailService}${emailForm}</section>`;
  const tabs = [
    ['access', 'Учётные записи и права', 'manage_access', accessPanel],
    ['email', 'Почтовый сервис', 'manage_settings', emailPanel],
    ['contact-levels', 'Иерархия контактов', 'manage_settings', ''],
  ].filter(([, , permission]) => can(permission));
  const active = tabs.find(([key]) => key === settingsSection) || tabs[0];
  const buttons = tabs.map(([key, title]) => {
    const selected = active[0] === key;
    return `<button id="show-${key}" data-settings-tab="${key}" type="button" role="tab" aria-selected="${selected}" aria-controls="settings-${key}" tabindex="${selected ? 0 : -1}" class="${selected ? 'active' : ''}">${title}</button>`;
  }).join('');
  return `<section class="page settings-page"><header class="page-head"><div><button class="back" id="back-list">← К рабочим разделам</button><h1>Настройки</h1></div></header><nav class="settings-tabs" aria-label="Разделы настроек" role="tablist">${buttons}</nav><section id="settings-${active[0]}" class="settings-panel" role="tabpanel" aria-labelledby="show-${active[0]}">${active[3]}</section></section>`;
}
async function load(restoreRoute = false, beforeRender) {
  const generation = employeeLoadVersion;
  const sessionToken = token;
  const stillHere = () => sessionToken === token && generation === employeeLoadVersion;
  const session = await api('/api/auth/session', undefined, 'GET');
  if (!stillHere()) return;
  user = session.user;
  if (!hasManagerAccess()) { if (can('employee_cabinet') && user.employee_id) return loadEmployee(); return noAccessView(); }
  const saved = restoreRoute ? savedRoute() : null;
  const legacyEquipmentRoute = saved?.current === 'equipment' ? saved : null;
  const requested = legacyEquipmentRoute ? { current: 'warehouse', mode: 'equipment' } : saved;
  const route = requested && sectionAllowed(requested.current) ? requested : null;
  if (route) current = route.current;
  if (!sectionAllowed(current)) current = firstSection();
  if (current === 'warehouse') {
    if (!canViewMaterials()) warehouseView = 'equipment';
    else if (route) warehouseView = ['equipment','journal','reviews','supply'].includes(route.mode) ? route.mode : 'stock';
  }
  let nextItems;
  if (current === 'settings') {
    if (route && ['access', 'email', 'contact-levels'].includes(route.mode)) settingsSection = route.mode;
    if (!can(settingsSection === 'access' ? 'manage_access' : 'manage_settings')) settingsSection = can('manage_access') ? 'access' : 'email';
    nextItems = { email: can('manage_settings') ? (await api('/api/manager/settings', undefined, 'GET')).email : null, access: can('manage_access') ? await api('/api/manager/settings/access', undefined, 'GET') : [] };
  } else if (current === 'warehouse') nextItems = [];
  else if (current === 'workday') nextItems = await api(`/api/manager/work-day?date=${workDayDate}`, undefined, 'GET');
  else nextItems = await api(`/api/manager/${current}`, undefined, 'GET');
  if (!stillHere()) return;
  items = nextItems;
  editing = null; viewing = null; objectEditBase = null;
  if (current !== 'settings' && current !== 'warehouse') {
    const record = route?.id ? items.find(item => String(item.id) === String(route.id)) : null;
    if ((route?.mode === 'view' || route?.mode === 'edit') && record) {
      const full = await api(`/api/manager/${current}/${record.id}`, undefined, 'GET');
      if (!stillHere()) return;
      if (route.mode === 'edit' && current !== 'objects') { editing = { ...full }; objectEditBase = { ...full }; } else viewing = full;
    }
    if (route?.mode === 'create' && (current !== 'objects' || can('create_objects'))) editing = {};
  }
  if (beforeRender) await beforeRender();
  if (stillHere()) render('', legacyEquipmentRoute);
}
async function changeWorkDay(date) { workDayDate = date; await load(); }
async function shiftWorkDay(days) { const date = new Date(`${workDayDate}T12:00:00`); date.setDate(date.getDate() + days); await changeWorkDay(date.toLocaleDateString('en-CA')); }
async function saveAssignment(event) {
  event.preventDefault(); const form = event.currentTarget; const button = form.querySelector('button[type="submit"]'); button.disabled = true;
  const input = Object.fromEntries(new FormData(form)); input.employee_id = Number(input.employee_id); input.object_id = Number(input.object_id);
  try { await api('/api/manager/work-day/assignments', input); await load(); }
  catch (error) { button.disabled = false; document.querySelector('#assignment-error').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`; }
}
async function saveEmailSettings(event) {
  event.preventDefault(); const form = event.currentTarget; const button = form.querySelector('[type="submit"]'); button.disabled = true;
  const input = Object.fromEntries(new FormData(form)); input.port = Number(input.port); input.secure = input.secure === 'on';
  try { await api('/api/manager/settings/email', input, 'PUT'); emailFormOpen = false; await load(); }
  catch (error) { button.disabled = false; document.querySelector('#email-error').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`; }
}
async function sendInvitation(event) {
  const button = event.currentTarget; const result = document.querySelector('#invitation-result'); button.disabled = true; result.textContent = '';
  try { await api(`/api/manager/employees/${viewing.id}/invitation`, {}, 'POST'); button.disabled = false; button.textContent = 'Отправить повторно'; result.textContent = 'Приглашение отправлено на личный email сотрудника.'; }
  catch (error) { button.disabled = false; result.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`; }
}
async function saveAccessSettings(event) { event.preventDefault(); const form = event.currentTarget; const button = form.querySelector('button'); button.disabled = true; const permissions = [...form.querySelectorAll('input[name="permission"]:checked')].map(input => input.value); try { await api(`/api/manager/settings/access/${accessEmployeeId}`, { permissions }, 'PUT'); await load(); } catch (error) { button.disabled = false; document.querySelector('#access-error').innerHTML = `<div class="error">${escapeHtml(error.message)}</div>`; } }
async function save(event) {
  event.preventDefault(); const form = event.currentTarget;
  if (objectFormSaving || objectDialogClosing || !form.reportValidity()) return;
  paymentImportController?.stop();
  const modalEdit = current === 'objects' && Boolean(document.querySelector('#object-edit-dialog'));
  const input = current === 'objects' ? objectInput(form) : Object.fromEntries(new FormData(form));
  const contractFile = current === 'objects' ? objectPendingContractFile : null;
  if (current === 'objects' && editing.id) {
    for (const field of Object.keys(input)) if (field !== 'version' && sameObjectValue(field, input[field], objectEditBase?.[field])) delete input[field];
    if (!contractFile && Object.keys(input).every(field => field === 'version')) {
      if (modalEdit && form.dataset.documentAction) changeDocumentAction(null,{discard:true});
      else if (modalEdit) closeObjectEditor(true);
      else { viewing = objectEditBase; editing = null; render(); }
      return;
    }
  }
  if (current === 'employees') input.privacy_confirmed_at = new Date().toISOString();
  const button = form.querySelector('[type="submit"]');
  const buttonText = button.textContent;
  const enabledControls = modalEdit ? [...document.querySelector('#object-edit-dialog').querySelectorAll('input, textarea, select, button')].filter(control => !control.disabled) : [button];
  enabledControls.forEach(control => { control.disabled = true; });
  if (modalEdit) { objectFormSaving = true; form.setAttribute('aria-busy', 'true'); button.textContent = 'Сохраняем…'; }
  let contractUploaded = false;
  try {
    let uploadedObject = null;
    if (contractFile) {
      if (!['application/pdf', 'image/jpeg', 'image/png'].includes(contractFile.type) || contractFile.size > 5 * 1024 * 1024) throw new Error('Выберите PDF, JPG или PNG размером до 5 МБ.');
      const data_base64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = () => reject(new Error('Не удалось прочитать файл договора.')); reader.readAsDataURL(contractFile); });
      uploadedObject = await api(`/api/manager/objects/${editing.id}/contract-file`, { version: Number(input.version), name: contractFile.name, mime: contractFile.type, data_base64 });
      contractUploaded = true;
      input.version = Number(uploadedObject.version);
      objectEditBase = { ...uploadedObject };
      editing = { ...editing, version: uploadedObject.version, contract_attachment: uploadedObject.contract_attachment, contract_concluded: uploadedObject.contract_concluded };
      viewing = uploadedObject; objectDialogState.refreshCard = true;
      form.querySelector('[name="version"]').value = uploadedObject.version;
      form.querySelector('#contract_file').value = ''; objectPendingContractFile = null;
      const uploadStatus = form.querySelector('#contract-upload-status');
      if (uploadStatus) uploadStatus.textContent = `Файл «${uploadedObject.contract_attachment.name}» прикреплён. Сохраняем остальные изменения.`;
    }
    const photo = form.querySelector('#photo')?.files[0];
    if (photo) {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type) || photo.size > 5 * 1024 * 1024) throw new Error('Загрузите JPG, PNG или WebP размером до 5 МБ.');
      const base64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1]); reader.onerror = reject; reader.readAsDataURL(photo); });
      input.photo_data = { type: photo.type, base64 };
    }
    const isEdit = Boolean(editing.id);
    const saved = uploadedObject && Object.keys(input).every(field => field === 'version' || sameObjectValue(field, input[field], uploadedObject[field])) ? uploadedObject : await api(`/api/manager/${current}${isEdit ? `/${editing.id}` : ''}`, input, isEdit ? 'PUT' : 'POST');
    if (isEdit || current === 'objects') {
      items = isEdit ? items.map(item => item.id === saved.id ? saved : item) : [saved, ...items];
      if (modalEdit && form.dataset.documentAction) {
        objectFormSaving = false;
        objectEditBase = {...saved}; viewing = saved; objectDialogState.refreshCard = true;
        const messages = {edit:'Изменения документа сохранены.',assign:'Назначение сохранено.',add:'Документ добавлен в комплект.',remove:'Документ убран из комплекта.',empty:'Решение сохранено.'};
        changeDocumentAction(null,{discard:true,message:messages[form.dataset.documentAction]});
      } else if (modalEdit) { objectFormSaving = false; closeObjectEditor(true, saved); }
      else { editing = null; viewing = saved; render(); }
    }
    else await load();
  }
  catch (error) {
    objectFormSaving = false; enabledControls.forEach(control => { control.disabled = false; });
    form.removeAttribute('aria-busy'); button.textContent = buttonText;
    if (contractUploaded) {
      const status = form.querySelector('#contract-upload-status');
      if (status) status.textContent = 'Файл договора уже прикреплён. Остальные изменения пока не сохранены; исправьте ошибку и повторите сохранение.';
    }
    const target = document.querySelector('#form-error');
    target.innerHTML = `<div class="error">${escapeHtml(error.message)}</div>${current === 'objects' && editing?.id && [403,409].includes(error.status) ? `<button type="button" id="refresh-object-conflict">${error.status === 403 ? 'Проверить права и обновить объект' : 'Загрузить свежую версию'}</button>` : ''}`;
    document.querySelector('#refresh-object-conflict')?.addEventListener('click', refreshObjectConflict);
    if (modalEdit) target.focus();
  }
}
function permissionGrid(granted) {
  const sections = [
    ['Объект', ['view_objects','create_objects','edit_objects','release_objects','manage_object_stages']],
    ...objectFieldGroups.filter(group => group.key !== 'base').map(group => [group.label, [group.read,group.write]]),
    ['Работа и история', ['manage_assignments','view_work_reports','view_object_history','employee_cabinet','submit_object_documents']],
    ['Склад', ['view_warehouse','manage_warehouse','manage_supply_requests']],
    ['Управление', ['manage_employees','manage_equipment','manage_access','manage_settings']],
  ];
  return sections.map(([title, keys]) => `<fieldset class="access-permission-group"><legend>${title}</legend><div class="access-grid">${keys.map(key => `<label class="check"><input type="checkbox" name="permission" value="${key}" ${granted.includes(key) ? 'checked' : ''}> ${escapeHtml(accessOptions.find(option => option[0] === key)[1])}</label>`).join('')}</div></fieldset>`).join('');
}
function updatePermissionDependencies(event) {
  const input = event.target; if (input.name !== 'permission') return;
  const form = event.currentTarget; const set = (key,value) => { const item = form.querySelector(`input[value="${key}"]`); if (item) item.checked = value; };
  const isObject = key => ['create_objects','edit_objects','release_objects','manage_object_stages','view_work_reports','view_object_history','manage_supply_requests'].includes(key) || key.startsWith('view_object_') || key.startsWith('edit_object_');
  if (input.checked && isObject(input.value)) set('view_objects',true);
  if (input.value === 'submit_object_documents' && input.checked) set('employee_cabinet',true);
  if (input.value === 'employee_cabinet' && !input.checked) set('submit_object_documents',false);
  for (const group of objectFieldGroups) {
    if (input.value === group.write && input.checked) set(group.read,true);
    if (input.value === group.read && !input.checked) set(group.write,false);
  }
  if (input.value === 'view_objects' && !input.checked) for (const item of form.querySelectorAll('input[name="permission"]')) if (isObject(item.value)) item.checked = false;
}
function objectProductionActions(item) {
  const checks = item.completion_checks || {};
  const disabled = key => checks[key] === false ? ' disabled' : '';
  const actions = {
    request: can('manage_object_stages') ? '<button class="primary" data-object-stage="preparation" type="button">Начать подготовку</button>' : '',
    preparation: can('release_objects') ? `<button class="primary" id="release-object" type="button"${disabled('can_release')}>Передать в производство</button>` : '',
    production: can('manage_object_stages') ? `<button class="primary" data-object-stage="work_completed" type="button"${disabled('can_complete_work')}>Завершить физические работы</button>` : '',
    work_completed: `${!item.closed_at && can('manage_object_stages') && can('release_objects') && can('view_work_reports') && can('edit_object_contract') ? `<button class="primary" id="close-object" type="button"${disabled('can_close')}>Закрыть объект</button>` : ''}${can('manage_object_stages') && can('release_objects') ? `<button data-object-stage="production" type="button"${disabled('can_reopen')}>Возобновить работы</button>` : ''}`,
  };
  return `<section class="object-production"><div id="object-action-error" role="alert"></div>${actions[item.stage] || ''}</section>`;
}
function objectStageDetails(item) {
  const checks = item.completion_checks || {};
  const contract = Object.hasOwn(checks, 'contract_ready') ? checks.contract_ready ? 'Договор прикреплён, заключение подтверждено.' : item.work_without_contract === true ? 'Работа без договора разрешена.' : 'Для допуска прикрепите договор и подтвердите его заключение либо разрешите работу без договора.' : 'Допуск проверяется сотрудником с правами на договор.';
  const remaining = [];
  if (checks.documents_unknown) remaining.push(item.document_requirements === null ? 'Определите комплект документов для сдачи.' : `Не уточнены требования к документам: ${Number(checks.documents_unknown)}.`);
  if (checks.documents_pending) remaining.push(`Требуется сдать документов: ${Number(checks.documents_pending)}.`);
  if (checks.reports_pending) remaining.push(`Не сданы отчёты сотрудников: ${Number(checks.reports_pending)}.`);
  const finish = item.closed_at ? `Объект закрыт ${new Date(item.closed_at).toLocaleString('ru-RU')}.` : item.stage === 'work_completed' ? remaining.join(' ') || (checks.can_close ? 'Отчёты и требуемые документы сданы. Можно подтвердить закрытие остальных обязательств.' : 'Полное закрытие выполняется сотрудником с соответствующими правами.') : 'Завершение физических работ и закрытие объекта учитываются отдельно.';
  return { request: `<p>Создан ${escapeHtml(new Date(item.created_at).toLocaleDateString('ru-RU'))}.</p>`, preparation: `<p>${escapeHtml(contract)}</p>`, production: `<p>${item.released_at ? `Передан ${escapeHtml(new Date(item.released_at).toLocaleString('ru-RU'))}.` : 'Начало работ доступно после допуска.'}</p>`, work_completed: `<p>${item.completed_at ? `Физические работы завершены ${escapeHtml(new Date(item.completed_at).toLocaleDateString('ru-RU'))}. ` : ''}${escapeHtml(finish)}</p>` };
}
function objectViewHistory(item) {
  if (!can('view_object_history')) return '';
  const labels = {create_objects:'Объект создан',update_objects:'Сведения дополнены',upload_object_contract:'Прикреплён договор',release_object:'Передан на производство',start_object_preparation:'Начата подготовка',complete_object_work:'Физические работы завершены',close_object:'Объект закрыт',reopen_object_work:'Работы возобновлены'};
  Object.assign(labels, { upload_object_material: 'Добавлен материал', update_object_material_caption: 'Изменено пояснение материала', archive_object_material: 'Материал перемещён в архив', restore_object_material: 'Материал восстановлен' });
  const eventLabel = entry => {
    if (['object_document_changed','object_document_file_uploaded'].includes(entry.event) && can('view_object_contract') && entry.document_change) {
      return documentChangeLabel(entry.document_change);
    }
    const change = can('view_object_contract') && entry.work_without_contract;
    return change && typeof change.before === 'boolean' && typeof change.after === 'boolean' && change.before !== change.after
      ? change.after ? 'Разрешена работа без договора' : 'Разрешение на работу без договора снято'
      : `${labels[entry.event] || entry.event}${entry.material_name ? `: ${entry.material_name}` : ''}`;
  };
  return `<details class="object-openings"><summary>История и ознакомление</summary><h2>Кто открыл объект</h2>${item.views?.length ? `<ul>${item.views.map(view => `<li>${escapeHtml(view.name)} · ${escapeHtml(new Date(view.first_opened_at).toLocaleString('ru-RU'))}</li>`).join('')}</ul>` : '<p>Карточку ещё не открывали.</p>'}<h2>Изменения</h2><ul>${(item.history || []).map(entry => `<li>${escapeHtml(eventLabel(entry))} · ${escapeHtml(entry.actor || '')} · ${escapeHtml(new Date(entry.created_at).toLocaleString('ru-RU'))}</li>`).join('')}</ul></details>`;
}
async function changeObjectStage(event) {
  const button = event.currentTarget;
  const stage = button.dataset.objectStage;
  if (stage === 'work_completed' && !confirm('Подтвердите, что физические работы на объекте закончены. Несданные отчёты и документы останутся обязательствами до полного закрытия.')) return;
  button.disabled = true;
  try { const saved = await api(`/api/manager/objects/${viewing.id}/${stage ? 'stage' : 'release'}`, {version:Number(viewing.version), ...(stage ? {stage} : {}), ...(stage === 'work_completed' ? {physical_completion_confirmed:true} : {})}); viewing = saved; items = items.map(item => item.id === saved.id ? saved : item); render(); }
  catch (error) { button.disabled = false; document.querySelector('#object-action-error').textContent = error.message; }
}
async function closeCompletedObject(event) {
  if (!confirm('Отчёты и требуемые документы сданы. Подтвердите, что остальные обязательства по объекту, включая расчёты, также закрыты. Это отметка ответственного сотрудника; финансовый расчёт автоматически не выполняется.')) return;
  const button = event.currentTarget; button.disabled = true;
  try { const saved = await api(`/api/manager/objects/${viewing.id}/close`, {version:Number(viewing.version),confirm_obligations:true}); viewing = saved; items = items.map(item => item.id === saved.id ? saved : item); render(); }
  catch (error) { button.disabled = false; document.querySelector('#object-action-error').textContent = error.message; }
}
async function cancelAssignment(event) {
  const reason = prompt('Почему снимается назначение? История назначения сохранится.');
  if (!reason?.trim()) return;
  const button = event.currentTarget; button.disabled = true;
  try { await api(`/api/manager/work-day/assignments/${button.dataset.cancelAssignment}/cancel`, {reason:reason.trim()}); await load(); }
  catch (error) { button.disabled = false; const target = document.querySelector('#assignment-error'); if (target) target.textContent = error.message; }
}
function objectInput(form) {
  return readObjectInput(form, objectEditBase || editing || {});
}
async function refreshSubmittedDocuments(panel, objectId) {
  try {
    const updated = await api(`/api/manager/objects/${objectId}`,undefined,'GET');
    if (!panel.isConnected || viewing?.id !== objectId) return;
    viewing = updated;
    items = items.map(item => item.id === objectId ? updated : item);
    if (objectDialogState) { objectDialogState.refreshCard = true; return; }
    render();
  } catch {
    if (!panel.isConnected) return;
    let retry = panel.querySelector('[data-refresh-submission]');
    if (!retry) {
      panel.insertAdjacentHTML('beforeend','<p role="status">Файл сохранён. Не удалось обновить карточку.</p><button type="button" data-refresh-submission>Обновить карточку</button>');
      retry = panel.querySelector('[data-refresh-submission]');
    }
    retry.onclick = () => refreshSubmittedDocuments(panel,objectId);
  }
}
async function refreshObjectConflict() {
  const form = document.querySelector('#record-form'); const original = objectEditBase || {};
  try {
    user = (await api('/api/auth/session',undefined,'GET')).user;
    if (!form.isConnected || objectDialogClosing) return;
    const section = objectDialogState.section;
    const [latest, levels, assignees] = await Promise.all([
      api(`/api/manager/objects/${editing.id}`,undefined,'GET'), levelsForObjectEditor(section, editing), assigneesForObjectEditor(section, editing),
    ]);
    if (!form.isConnected || objectDialogClosing) return;
    const draft = objectInput(form); const preserved = {}; const conflicts = {};
    const documentAction = objectDialogState.documentAction;
    if (documentAction) {
      const allowed = canEditObjectDraftField(user.permissions,'document_requirements',latest);
      const updated = allowed && rebaseDocumentAction(documentAction,original.document_requirements,draft.document_requirements,latest.document_requirements);
      objectEditBase = {...latest}; viewing = latest; objectDialogState.refreshCard = true;
      if (!updated?.available) {
        objectDialogState.documentAssignees = assignees;
        changeDocumentAction(null,{discard:true,message:'Объект обновлён. Выбранное действие больше недоступно.'});
        return;
      }
      editing = {...latest, document_requirements:updated.rows};
      if (updated.conflict) editing._conflicts = {document_requirements:latest.document_requirements};
      displayObjectEditor(section,levels,assignees);
      const status = document.querySelector('#form-error');
      status.textContent = updated.conflict ? 'Сверьте свою правку с сохранённым значением и подтвердите выбор.' : 'Загружена свежая версия. Проверьте документ перед сохранением.';
      status.focus();
      return;
    }
    const unavailableFile = objectPendingContractFile && !canEditObjectDraftField(user.permissions,'contract_attachment',latest);
    if (unavailableFile) objectPendingContractFile = null;
    let unavailableDraft = false;
    for (const field of Object.keys(draft)) if (field !== 'version' && !sameObjectValue(field,draft[field],original[field])) {
      if (!canEditObjectDraftField(user.permissions,field,latest)) { unavailableDraft = true; continue; }
      preserved[field] = draft[field];
      if (!sameObjectValue(field,latest[field],original[field]) && !sameObjectValue(field,draft[field],latest[field])) conflicts[field] = latest[field];
    }
    objectEditBase = { ...latest }; editing = { ...latest, ...preserved, _conflicts:conflicts };
    viewing = latest; objectDialogState.refreshCard = true; displayObjectEditor(section, levels, assignees); document.querySelector('.field-conflict')?.scrollIntoView({ block: 'center' });
    if (unavailableFile || unavailableDraft) document.querySelector('#form-error').textContent = `${unavailableFile ? 'Выбранный файл не загружен. ' : ''}${latest.closed_at ? 'Объект закрыт; изменения условий договора и документов не перенесены в форму.' : 'Правки полей, для которых больше нет прав, не перенесены в форму.'} Другие разрешённые правки сохранены. Показаны актуальные сохранённые сведения.`;
  } catch (error) {
    if (!form.isConnected) return;
    const target = form.querySelector('#form-error');
    target.innerHTML = `<div class="error">${escapeHtml(error.message)}</div><button type="button">Повторить обновление</button>`;
    target.querySelector('button').onclick = refreshObjectConflict;
  }
}
mobileMenuViewport.addEventListener('change', () => setMobileMenu(false));
restore();
