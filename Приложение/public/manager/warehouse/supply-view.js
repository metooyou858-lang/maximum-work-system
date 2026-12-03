import { supplyMovements, warehousePopup, warehousePopupHeader } from './warehouse-view.js';

const warehouse = '/api/manager/warehouse';
const states = {new:'Новая',in_progress:'В работе',completed:'Доставлена',closed:'Остаток закрыт'};
const shipmentStates = {in_transit:'В пути',delivered:'Доставлена',returned:'Возвращена',settled:'Доставка завершена'};
const actionNames = {create:'Новая заявка',dispatch:'Отправить с базы',return:'Вернуть на базу',close:'Закрыть остаток',take:'Взять в работу'};
const saved = {create:'Заявка создана.',dispatch:'Отправка проведена.',return:'Возврат проведён.',close:'Остаток закрыт.',take:'Заявка взята в работу.',open:'Ознакомление зафиксировано.'};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const dateFormat = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short'});
const detailDateFormat = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'medium'});
const date = (value,format = dateFormat) => value ? `<time datetime="${escape(value)}">${format.format(new Date(value))}</time>` : '—';
const quantity = (value, unit) => `${Number(value).toLocaleString('ru-RU',{maximumFractionDigits:3})} ${escape(unit)}`.trim();
const fact = (label,value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
const control = (key,text,primary = false) => `<button type="button" data-supply-action="${key}"${primary ? ' class="primary"' : ''}>${text}</button>`;
const inputLabel = line => [line.name,line.inventory_number && 'Инв. № ' + line.inventory_number,line.serial_number && 'Сер. № ' + line.serial_number].filter(Boolean).map(escape).join(' · ');
const supplyStatus = (state, label) => `<span class="supply-status" data-state="${escape(state)}">${label}</span>`;
function positionCopy(row, details = []) {
  const metadata = [row.inventory_number && 'Инв. № ' + escape(row.inventory_number),
    row.serial_number && 'Сер. № ' + escape(row.serial_number), ...details].filter(Boolean);
  return `<span class="supply-position-copy"><strong class="supply-position-name">${escape(row.name)}</strong>${metadata.length
    ? `<span class="supply-position-meta">${metadata.map(text => `<span>${text}</span>`).join('')}</span>` : ''}</span>`;
}
const recipientLabel = row => row.recipient_name || 'Получатель не указан';
const handoffStates = {pending:'Ожидает приёмки',accepted:'Принято получателем',refused:'Получатель отказался',cancelled:'Передача отменена'};
function handoffHistory(line) {
  return (line.handoffs || []).map(entry =>
    fact(handoffStates[entry.status],date(entry.resolved_at || entry.opened_at,detailDateFormat))).join('');
}
const active = request => ['new','in_progress'].includes(request.status);
const hasRemaining = (lines,key) => lines.some(line => Number(line[key]) > 0);
const keeperLabel = (name,id) => id == null ? 'Не назначен' : `${name} · № ${id}`;

export function supplyInput(action,fields) {
  if (action === 'close') return {reason:fields.get('reason')};
  const input = {lines:[]};
  if (action === 'create') {
    input.due_at = new Date(fields.get('due_at')).toISOString();
    input.warehouse_assignee_id = fields.get('warehouse_assignee_id');
    if (!input.warehouse_assignee_id) throw new Error('Выберите кладовщика.');
    input.recipient_employee_id = fields.get('recipient_employee_id');
    if (!input.recipient_employee_id) throw new Error('Выберите получателя.');
  }
  if (action === 'dispatch') input.courier_user_id = fields.get('courier_user_id');
  if (action === 'return') input.reason = fields.get('reason');
  for (const [name,value] of fields) {
    const [kind,id] = name.split(':');
    if (!id || !value || Number(value) <= 0) continue;
    if (kind === 'unit') input.lines.push({equipment_id:id});
    if (kind === 'item') input.lines.push({item_id:id,quantity:value});
    if (kind === 'line') input.lines.push({[action === 'return' ? 'shipment_line_id' : 'request_line_id']:id,quantity:value});
  }
  if (!input.lines.length) throw new Error('Выберите технику или укажите количество материала.');
  return input;
}

export function supplyDraftFields(action,input) {
  const fields = {};
  if (action === 'create') {
    const due = new Date(input.due_at);
    // datetime-local expects wall time in the current browser timezone.
    fields.due_at = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0,16);
    if (input.recipient_employee_id) fields.recipient_employee_id = input.recipient_employee_id;
    if (input.warehouse_assignee_id) fields.warehouse_assignee_id = input.warehouse_assignee_id;
  }
  if (input.courier_user_id) fields.courier_user_id = input.courier_user_id;
  if (input.reason) fields.reason = input.reason;
  for (const line of input.lines || []) {
    if (line.equipment_id) fields['unit:' + line.equipment_id] = '1';
    else if (line.item_id) fields['item:' + line.item_id] = line.quantity;
    else fields['line:' + (line.request_line_id ?? line.shipment_line_id)] = line.quantity;
  }
  return fields;
}

export function restoreSupplyDraft(command,form) {
  const missing = [];
  const titles = {due_at:'Срок доставки',reason:'Причина',courier_user_id:'Доставщик',warehouse_assignee_id:'Кладовщик',recipient_employee_id:'Получатель'};
  for (const [name,value] of Object.entries(supplyDraftFields(command.action,command.input))) {
    const field = form?.elements.namedItem(name);
    const available = field && !field.disabled
      && (field.type !== 'select-one' || [...field.options].some(option => !option.disabled && option.value === value))
      && (field.type !== 'number' || !field.max || Number(value) <= Number(field.max));
    if (available) {
      if (field.type === 'checkbox') field.checked = true;
      else field.value = value;
      continue;
    }
    const label = command.labels?.[name];
    const title = titles[name] || label || 'Позиция № ' + name.split(':')[1];
    const original = ['courier_user_id','warehouse_assignee_id','recipient_employee_id'].includes(name) ? label || '№ ' + value : value;
    missing.push(fact(escape(title),escape(original)));
  }
  return missing.length ? '<section aria-label="Отклонённый черновик"><h4>Исключено из повторной операции</h4><dl class="supply-facts">' + missing.join('') + '</dl></section>' : '';
}

function lineRows(lines,counts) {
  return `<ul class="supply-lines">${lines.map(line => {
    const amounts = counts.map(([key,label]) => fact(label,quantity(line[key],line.unit)));
    if (line.available_on_base != null) {
      amounts.push(fact('На базе',quantity(line.available_on_base,line.unit)));
      const shortage = Number(line.to_dispatch) - Number(line.available_on_base);
      if (shortage > 0) amounts.push(fact('Не хватает',quantity(shortage,line.unit)));
    }
    return `<li>${positionCopy(line)}<dl class="supply-facts">${amounts.join('')}${handoffHistory(line)}</dl></li>`;
  }).join('')}</ul>`;
}

function shipmentHistory({lines,movements = []}) {
  const byId = new Map(lines.map(line => [line.id,line]));
  const rows = movements.map(movement => {
    const line = byId.get(movement.shipment_line_id);
    if (!line || !Object.hasOwn(supplyMovements,movement.type)) return '';
    const details = fact('Позиция',inputLabel(line))
      + fact('Количество',quantity(movement.quantity,line.unit))
      + fact('Исполнитель',escape(movement.actor_name || '—'))
      + (movement.delivered_at ? fact('Доставлено',date(movement.delivered_at,detailDateFormat)) : '')
      + fact(movement.type === 'supply_delivery' ? 'Отметка внесена' : 'Проведено',date(movement.created_at,detailDateFormat))
      + (movement.reason ? fact('Причина возврата',escape(movement.reason)) : '');
    return `<li><strong>${supplyMovements[movement.type]}</strong><dl class="supply-facts">${details}</dl></li>`;
  }).join('');
  return rows ? `<details class="supply-history"><summary>История движений</summary><ul class="supply-lines">${rows}</ul></details>` : '';
}

export function requestDetails(request,{canManage,canRequest}) {
  const who = (label,name,at) => at ? fact(label,`${escape(name)} · ${date(at,detailDateFormat)}`) : '';
  const metadata = fact('Куда',escape(request.object.name)) + fact('Состояние',supplyStatus(request.status,states[request.status]))
    + fact('Получатель',escape(recipientLabel(request))) + fact('Срок',date(request.due_at)) + fact('Кладовщик',escape(keeperLabel(request.warehouse_assignee_name,request.warehouse_assignee_id)));
  const lifecycle = who('Создал',request.created_by_name,request.created_at) + who('Ознакомился',request.opened_by_name,request.opened_at)
    + who('Взял в работу',request.taken_by_name,request.taken_at) + who('Завершил',request.closed_by_name,request.closed_at)
    + (request.close_reason ? fact('Причина закрытия',escape(request.close_reason)) : '');
  const inTransit = hasRemaining(request.lines,'in_transit');
  const open = active(request);
  const actions = [];
  if (request.recipient_employee_id && canManage && open && !request.object.closed_at) {
    if (!request.taken_at) actions.push(control('take',actionNames.take,true));
    else if (hasRemaining(request.lines,'to_dispatch')) actions.push(control('dispatch',actionNames.dispatch,true));
  }
  if (canRequest && open && !inTransit) actions.push(control('close',actionNames.close));
  const counts = [['quantity','План'],['dispatched','Отправлено'],['delivered','Доставлено'],['in_transit','В пути'],['to_dispatch','К отправке']];
  const shipments = request.shipments.map(s => {
    const lastDelivery = s.movements?.findLast(movement => movement.type === 'supply_delivery');
    const cargo = s.lines.map(line => {
      const quantities = ['отправлено ' + quantity(line.quantity,line.unit)];
      if (Number(line.delivered) > 0) quantities.push('доставлено ' + quantity(line.delivered,line.unit));
      if (Number(line.in_transit) > 0) quantities.push('в пути ' + quantity(line.in_transit,line.unit));
      if (Number(line.returned) > 0) quantities.push('возвращено ' + quantity(line.returned,line.unit));
      const history = handoffHistory(line);
      return '<li>' + positionCopy(line,quantities) + (history ? '<dl class="supply-facts">' + history + '</dl>' : '') + '</li>';
    }).join('');
    const undo = canManage && hasRemaining(s.lines,'in_transit') ? control('return',actionNames.return) : '';
    return `<section class="supply-shipment" data-shipment="${escape(s.id)}"><header class="supply-section-head"><h5>Отправка № ${escape(s.id)}</h5>${supplyStatus(s.status,shipmentStates[s.status])}</header>
      <dl class="supply-facts">${fact('Доставщик',escape(s.courier_name || '—'))}${who('Отправил',s.dispatched_by_name,s.dispatched_at)}${lastDelivery?.delivered_at ? fact('Доставлено',date(lastDelivery.delivered_at,detailDateFormat)) : ''}${lastDelivery ? fact('Последняя отметка доставки',date(lastDelivery.created_at,detailDateFormat)) : ''}</dl>
      <ul class="supply-lines">${cargo}</ul>${undo}${shipmentHistory(s)}</section>`;
  }).join('');
  const remaining = request.lines.filter(line => Number(line.to_dispatch) > 0);
  const needs = !shipments ? request.lines : remaining;
  const needsList = needs.map(line => '<li>' + positionCopy(line,[quantity(shipments ? line.to_dispatch : line.quantity,line.unit)]) + '</li>').join('');
  const kit = Array.isArray(request.recipient_kit) && request.recipient_name
    ? '<section class="supply-detail-section"><h4>Комплект получателя</h4>' + (request.recipient_kit.length
      ? '<ul class="supply-lines">' + request.recipient_kit.map(line => '<li>' + positionCopy(line,[quantity(line.quantity,line.unit),line.in_transit && 'В пути']) + '</li>').join('') + '</ul>'
      : '<p>Пока ничего не выдано.</p>') + '</section>' : '';
  return `<dl class="supply-facts supply-meta">${metadata}</dl>${request.object.closed_at ? '<p>Объект закрыт</p>' : ''}
    ${open && !request.recipient_employee_id && hasRemaining(request.lines,'to_dispatch') ? '<p>Для следующей отправки оформите заявку с получателем.</p>' : ''}
    ${actions.length ? '<div class="form-actions supply-actions">'+actions.join('')+'</div>' : ''}
    ${needsList ? '<section class="supply-detail-section"><h4>' + (shipments && open ? 'Осталось отправить' : shipments ? 'Закрытый остаток' : 'Что требуется') + '</h4><ul class="supply-lines">'+needsList+'</ul></section>' : ''}
    ${kit}
    ${shipments ? '<section class="supply-detail-section"><h4>Отправки</h4>' + shipments + '</section>' : ''}
    <details class="supply-detail-section supply-history"><summary>Подробности заявки</summary><dl class="supply-facts">${lifecycle}</dl>${lineRows(request.lines,counts)}</details>`;
}

function requestList(requests, queue, canCreate, scope, actorId) {
  const heading = queue ? 'Заявки снабжения' : 'План комплектации';
  const visible = scope === 'mine'
    ? requests.filter(row => row.warehouse_assignee_id != null && String(row.warehouse_assignee_id) === String(actorId))
    : requests;
  const list = visible.map(request => {
    const unfinished = active(request) ? request.lines.filter(line => Number(line.to_dispatch) > 0 || Number(line.in_transit) > 0) : [];
    const preview = unfinished.slice(0,3).map(line => escape(line.name)).join(', ') + (unfinished.length > 3 ? ' и ещё ' + (unfinished.length - 3) : '');
    const name = queue ? escape(request.object.name) + ' · № ' + escape(request.id) : 'Заявка № ' + escape(request.id);
    return `<li><button type="button" data-request="${escape(request.id)}"${queue ? ' aria-haspopup="dialog"' : ''}>
      <span class="supply-list-name"><strong>${name}</strong><small>${request.recipient_name ? 'Получатель: ' + escape(request.recipient_name) : 'Получатель не указан'}</small><small>Кладовщик: ${escape(keeperLabel(request.warehouse_assignee_name,request.warehouse_assignee_id))}</small>${preview ? '<small>' + preview + '</small>' : ''}</span>
      ${supplyStatus(request.status,states[request.status])}<span class="supply-list-fact"><small>Срок</small>${date(request.due_at)}</span>
      <span class="supply-list-fact"><small>Открытых позиций</small>${unfinished.length}</span></button></li>`;
  }).join('');
  const filters = scope ? `<div class="supply-scope" role="group" aria-label="Показать заявки">
    <button type="button" data-supply-scope="mine" aria-pressed="${scope === 'mine'}">Мои заявки</button>
    <button type="button" data-supply-scope="all" aria-pressed="${scope === 'all'}">Все заявки</button></div>` : '';
  const empty = scope === 'mine' ? 'Вам пока не назначили заявок.' : 'Заявок пока нет.';
  return `<header class="warehouse-panel-head"><h2 tabindex="-1">${heading}</h2>${canCreate ? control('create',actionNames.create,true) : ''}${queue ? '<button type="button" data-supply-refresh>Обновить</button>' : ''}</header>
    ${filters}${list ? '<ul class="supply-list">' + list + '</ul>' : '<p class="object-warehouse-empty">' + empty + '</p>'}`;
}

function positionField(row, name, maximum, equipment) {
  const disabled = maximum != null && maximum <= 0 ? ' disabled' : '';
  const label = inputLabel(row) + (row.unit ? ' · ' + escape(row.unit) : '');
  const attributes = `name="${escape(name)}" data-draft-label="${label}"${disabled}`;
  const input = equipment ? `<input type="checkbox" ${attributes} value="1">`
    : `<input type="number" inputmode="decimal" min="0.001" step="0.001"${maximum == null ? '' : ' max="' + maximum + '"'} ${attributes}>`;
  const limit = maximum == null ? '' : `Доступно: ${quantity(maximum,row.unit)}`;
  return `<label class="supply-position">${positionCopy(row,[limit || (!equipment && row.unit ? escape(row.unit) : '')])}${input}</label>`;
}

function formFields(action,request,shipment,catalog) {
  const group = (title,rows) => rows.length ? `<fieldset class="supply-position-group"><legend>${title}</legend><div class="supply-positions">${rows.join('')}</div></fieldset>` : '';
  const reason = '<label>Причина<textarea name="reason" required maxlength="500" rows="2"></textarea></label>';
  if (action === 'close') return reason;
  if (action === 'create') {
    return '<label>Срок доставки<input type="datetime-local" name="due_at" required></label>'
      + `<label>Получатель<select name="recipient_employee_id" required>
        <option value="">${catalog.recipients.length ? 'Выберите получателя' : 'Нет сотрудников'}</option>
        ${catalog.recipients.map(person => `<option value="${escape(person.id)}">${escape(keeperLabel(person.name,person.id))}</option>`).join('')}</select></label>`
      + `<label>Кладовщик<select name="warehouse_assignee_id" required>
        <option value="">${catalog.warehouse_assignees?.length ? 'Выберите кладовщика' : 'Нет доступных кладовщиков'}</option>
        ${catalog.warehouse_assignees.map(person => `<option value="${escape(person.id)}">${escape(keeperLabel(person.name,person.id))}</option>`).join('')}</select></label>`
      + group('Материалы',catalog.items.map(r => positionField(r,'item:' + r.id,null,false)))
      + group('Оборудование',catalog.equipment.map(r => positionField(r,'unit:' + r.id,null,true)))
      + (!catalog.items.length && !catalog.equipment.length ? '<p>В каталоге пока нет позиций.</p>' : '');
  }
  const dispatch = action === 'dispatch';
  const source = dispatch ? request.lines : shipment.lines;
  const rows = source.filter(r => Number(dispatch ? r.to_dispatch : r.in_transit) > 0).map(r => {
    const max = dispatch ? Math.min(Number(r.to_dispatch),Number(r.available_on_base)) : Number(r.in_transit);
    return positionField(r,'line:' + r.id,max,Boolean(r.equipment_id));
  });
  const couriers = dispatch ? `<label>Доставщик<select name="courier_user_id" required><option value="">${catalog.couriers.length ? 'Выберите сотрудника' : 'Нет доступных доставщиков'}</option>
    ${catalog.couriers.map(c => `<option value="${escape(c.id)}">${escape(c.name)}</option>`).join('')}</select></label>` : '';
  return group(dispatch ? 'К отправке с базы' : 'Фактически возвращено на базу',rows) + couriers + (dispatch ? '' : reason);
}

function showFormError(form, message) {
  const alert = form.querySelector('[role="alert"]');
  alert.textContent = message;
  alert.scrollIntoView({block:'nearest'});
}

// sessionStorage keeps the exact unacknowledged command across a reload in this tab.

export function createManagerSupplyFlow({api,storage,actorId,objectId}) {
  const path = objectId == null ? warehouse + '/supply-requests' : '/api/manager/objects/' + encodeURIComponent(objectId) + '/supply-requests';
  const scope = 'maximum-pending-supply:' + actorId + ':' + path;
  const pending = () => JSON.parse(storage.getItem(scope));
  const read = () => api(path,undefined,'GET');
  const remember = command => storage.setItem(scope,JSON.stringify(command));
  const withId = command => command.input.command_id ? command : {
    ...command,input:{...command.input,command_id:crypto.randomUUID()},
  };
  function clear(command,initialDenial = false) {
    const current = pending();
    if (current?.input.command_id === command.input.command_id && !(initialDenial && current.replayed)) {
      storage.removeItem(scope);
    }
  }
  async function send(command) {
    const url = command.action === 'create' ? path : command.action === 'return'
      ? warehouse + '/supply-shipments/' + encodeURIComponent(command.shipmentId) + '/return'
      : path + '/' + encodeURIComponent(command.selected) + '/' + encodeURIComponent(command.action);
    try {
      const result = await api(url,command.input,'POST');
      if (result?.ok !== true) return {unknown:true};
      clear(command);
      return {command,result};
    } catch (error) {
      if (!error.status || error.status >= 500 || error.status === 408) return {unknown:true};
      if (error.status === 401 || error.status === 403) {
        // A repeat may already have reached the server before the initial attempt was denied.
        if (!command.replayed) clear(command,true);
        return {accessDenied:error.status};
      }
      clear(command);
      return {command,error};
    }
  }
  function start(input) {
    if (pending()) return {unknown:true};
    const command = withId(input);
    remember(command);
    return send(command);
  }
  async function repeat() {
    const current = pending();
    if (!current) return {read:await read()};
    const command = {...withId(current),replayed:true};
    remember(command);
    return send(command);
  }
  return {pending,read,start,repeat};
}

function mountRequests(root, {api,canManage = false,canRequest = false,objectId,closed = false,actorId,onReviewCount,createOnOpen = false}) {
  const queue = objectId == null;
  let scope = 'mine';
  const flow = createManagerSupplyFlow({api,storage:sessionStorage,actorId,objectId});
  const pendingCommand = () => (canManage || canRequest) && flow.pending();
  root.classList.add('supply-view');
  if (queue) root.classList.add('warehouse-panel');
  root.innerHTML = '<div data-supply-main></div>';
  const main = root.firstElementChild;
  const summary = root.closest('dialog')?.querySelector('[data-object-warehouse-state]');
  let pane = main, popup, dialog, requests = [], selected, shipment, mode = 'list';
  let revision = 0, busy = false, fresh = false, feedback = '', retry;
  const request = () => requests.find(r => r.id === selected);
  const focus = (selector = '[tabindex="-1"]') => pane.querySelector(selector)?.focus({preventScroll:true});
  const info = () => feedback ? `<p class="supply-feedback" role="status">${escape(feedback)}</p>` : '';
  function setMode(next) {
    mode = next;
    if (summary) summary.hidden = next !== 'list';
  }
  function showList(restore = false) {
    setMode('list');
    pane.innerHTML = info() + listMarkup();
    if (restore) {
      const previous = selected && pane.querySelector('[data-request="' + CSS.escape(selected) + '"]');
      (previous || pane.querySelector('[data-supply-action="create"]') || pane.querySelector('h2'))?.focus({preventScroll:true});
    }
  }
  function listMarkup() {
    return requestList(requests,queue,canRequest && !closed,queue && canManage ? scope : null,actorId);
  }
  function actionButton(action,shipmentId) {
    const group = action === 'return' ? pane.querySelector('[data-shipment="' + CSS.escape(String(shipmentId)) + '"]') : pane;
    return group?.querySelector('[data-supply-action="' + CSS.escape(action) + '"]');
  }
  function showDetail(resumeAction,shipmentId) {
    const row = request();
    if (!row) { showList(true); return; }
    setMode('detail');
    pane.innerHTML = info() + (queue ? '' : control('list','К плану комплектации'))
      + `<h3 class="supply-title" tabindex="-1">Заявка № ${escape(row.id)}</h3>`
      + requestDetails(row,{canManage,canRequest});
    const previous = resumeAction && actionButton(resumeAction,shipmentId);
    if (previous) previous.focus({preventScroll:true}); else focus();
  }
  function showError(error, repeat, label = 'Повторить загрузку') {
    retry = repeat;
    pane.innerHTML = info() + `<p role="alert">${escape(error.message)}</p>${control('retry',label)}`;
    focus('button');
  }
  function showUnresolved() {
    const pending = pendingCommand();
    if (!pending) { void load({restore:true}); return; }
    selected = pending.selected;
    showError(new Error('Сервер не подтвердил результат. Повторите ту же команду для проверки.'),
      () => write(), 'Проверить результат');
  }
  function denyAccess(status,{allowRead = false} = {}) {
    ++revision;
    canManage = canRequest = fresh = false;
    feedback = '';
    retry = null;
    requests = [];
    selected = shipment = null;
    if (dialog) popup.close(() => {
      dialog.remove();
      dialog = null;
      pane = main;
    },{replacing:true});
    setMode('list');
    if (status === 403 && allowRead && queue) return load({readOnly:true});
    onReviewCount?.();
    const message = status === 401 ? 'Сеанс завершён. Войдите снова, чтобы открыть заявки.' : 'Доступ к заявкам закрыт.';
    pane.innerHTML = `<p role="alert" tabindex="-1">${message}</p>`;
    focus();
  }
  async function load({afterWrite = false,restore = false,readOnly = false,rejected,loaded} = {}) {
    const attempt = ++revision;
    fresh = false;
    if (pendingCommand()) { createOnOpen = false; showUnresolved(); return; }
    pane.innerHTML = info() + '<p role="status">Загружаем заявки…</p>';
    try {
      const result = loaded ?? await flow.read();
      const catalog = rejected && queue ? await api(warehouse + '/supply-catalog',undefined,'GET') : null;
      if (attempt !== revision || !root.isConnected) return;
      if (catalog && !Array.isArray(catalog.couriers)) {
        canManage = false;
        readOnly = true;
        rejected = null;
      }
      requests = result.requests;
      onReviewCount?.(result.pending_review_count);
      fresh = true;
      if (readOnly) feedback = 'Доступно только чтение заявок. Право управления изменилось.';
      if (rejected) {
        const {command,message} = rejected;
        selected = command.selected;
        if (queue && !dialog && request()) openPopup();
        if (request()) showDetail(); else showList();
        if (actionButton(command.action,command.shipmentId)) {
          if (command.action === 'return') shipment = request().shipments.find(row => row.id === command.shipmentId);
          await showForm(command.action,rejected,catalog);
        } else {
          pane.insertAdjacentHTML('afterbegin','<p role="alert">' + escape(message) + '</p>' + restoreSupplyDraft(command));
        }
        return;
      }
      if (queue && dialog) main.innerHTML = listMarkup();
      if (createOnOpen && !closed && canRequest && !queue) {
        createOnOpen = false;
        await showForm('create',undefined,undefined,true);
      } else if (selected && (dialog || !queue && mode !== 'list')) showDetail();
      else showList(restore);
    } catch (error) {
      if (attempt !== revision || !root.isConnected) return;
      if (error.status === 401 || error.status === 403) { void denyAccess(error.status); return; }
      const detail = afterWrite ? new Error('Не удалось обновить заявки. ' + error.message) : error;
      showError(detail,() => load({afterWrite,readOnly,rejected,restore:true}));
    }
  }
  function openPopup() {
    dialog = document.createElement('dialog');
    dialog.className = 'object-edit-dialog warehouse-dialog supply-dialog';
    dialog.setAttribute('aria-labelledby','supply-dialog-title');
    dialog.innerHTML = warehousePopupHeader(request().object.name,'','supply-dialog-title') + '<div class="object-edit-fields warehouse-detail-body supply-view"></div>';
    pane = dialog.lastElementChild;
    popup = warehousePopup(dialog,{canDismiss:() => !busy,onDismiss:() => popup.close(() => {
      ++revision;
      dialog.remove();
      dialog = null;
      pane = main;
      if (pendingCommand()) { showUnresolved(); return; }
      if (fresh) showList(true);
      else { setMode('list'); void load({restore:true}); }
    })});
    root.append(dialog);
    popup.open();
  }
  async function showForm(action,rejected,catalog,direct = false) {
    const attempt = ++revision;
    setMode('form');
    const row = request();
    if (!catalog && (action === 'create' || action === 'dispatch')) {
      pane.innerHTML = '<p role="status">Загружаем каталог…</p>';
      try { catalog = await api(warehouse + '/supply-catalog',undefined,'GET'); }
      catch (error) {
        if (attempt !== revision || !root.isConnected) return;
        if (error.status === 401 || error.status === 403) void denyAccess(error.status,{allowRead:true});
        else showError(error,() => showForm(action,rejected,undefined,direct));
        return;
      }
      if (attempt !== revision || !root.isConnected) return;
      if (action === 'create' && (!Array.isArray(catalog.warehouse_assignees) || !Array.isArray(catalog.recipients))) {
        feedback = 'Выбор сотрудников недоступен. Для создания заявки требуется обновлённый сервер.';
        await load({restore:true});
        return;
      }
      if (action === 'dispatch' && !Array.isArray(catalog.couriers)) {
        canManage = false;
        await load({readOnly:true});
        return;
      }
    }
    const title = actionNames[action];
    const submit = action === 'create' ? 'Создать заявку' : title;
    const cancel = direct ? '<button type="button" data-popup-dismiss>Отмена</button>' : control('cancel','Отмена');
    pane.innerHTML = `<h3 class="supply-title" tabindex="-1">${title}</h3>
      <form class="supply-form" data-supply-form="${action}">${formFields(action,row,shipment,catalog)}
      <p role="alert"></p><footer class="supply-form-footer"><div class="form-actions">${cancel}<button class="primary" type="submit"${action === 'create' && (!catalog.warehouse_assignees?.length || !catalog.recipients?.length) ? ' disabled' : ''}>${submit}</button></div></footer></form>`;
    if (rejected) {
      const form = pane.querySelector('form');
      form.insertAdjacentHTML('beforebegin',restoreSupplyDraft(rejected.command,form));
      showFormError(form,rejected.message);
    }
    focus('input:not(:disabled),textarea,select');
  }
  async function write(nextCommand) {
    if (busy) return;
    busy = true;
    root.setAttribute('data-supply-saving','');
    const oldControls = [...pane.querySelectorAll('input,select,textarea,button')].filter(c => !c.disabled);
    for (const c of oldControls) c.disabled = true;
    pane.setAttribute('aria-busy','true');
    const form = pane.querySelector('form');
    if (form) form.querySelector('[role="alert"]').textContent = '';
    let update;
    try { update = await (nextCommand ? flow.start(nextCommand) : flow.repeat()); }
    catch (error) {
      if (!root.isConnected) return;
      if (error.status === 401 || error.status === 403) void denyAccess(error.status);
      else showError(error,() => load({restore:true}));
      return;
    } finally {
      busy = false;
      root.removeAttribute('data-supply-saving');
      pane.removeAttribute('aria-busy');
    }
    if (!root.isConnected) return;
    const {command,result,error,unknown,accessDenied,read} = update;
    if (accessDenied) { await denyAccess(accessDenied,{allowRead:true}); return; }
    if (unknown) { showUnresolved(); return; }
    if (read) { await load({loaded:read,restore:true}); return; }
    if (error) {
      if (pendingCommand()) { showUnresolved(); return; }
      if (form && error.status !== 409) {
        for (const c of oldControls) c.disabled = false;
        showFormError(form,error.message);
        form.querySelector('[type="submit"]').focus({preventScroll:true});
      } else if (['create','dispatch','return','close'].includes(command.action)) {
        await load({rejected:{command,message:error.message}});
      } else {
        showError(error,() => load({restore:true}));
      }
      return;
    }
    selected = command.action === 'create' ? result.request.id : command.selected;
    feedback = saved[command.action];
    if (!queue || dialog) setMode('detail');
    await load({afterWrite:true,restore:true});
  }
  function submit(action,input,form) {
    const labels = {};
    if (form) {
      for (const name of Object.keys(supplyDraftFields(action,input))) {
        const field = form.elements.namedItem(name);
        const label = field?.dataset.draftLabel || field?.selectedOptions?.[0]?.textContent;
        if (label) labels[name] = label;
      }
    }
    void write({action,input,labels,selected,shipmentId:action === 'return' ? shipment.id : null});
  }
  root.addEventListener('submit',event => {
    const action = event.target.dataset.supplyForm;
    if (!action) return;
    event.preventDefault();
    if (busy || pendingCommand()) return;
    try { submit(action,supplyInput(action,new FormData(event.target)),event.target); }
    catch (error) { showFormError(event.target,error.message); }
  });
  root.addEventListener('click',event => {
    const button = event.target.closest('button');
    if (!button || !pane.contains(button) || busy || popup?.closing) return;
    const action = button.dataset.supplyAction;
    if (action === 'retry') { void retry(); return; }
    if (!fresh || pendingCommand()) return;
    if (Object.hasOwn(button.dataset,'supplyRefresh')) { void load({restore:true}); return; }
    if (button.dataset.supplyScope && queue && canManage) {
      scope = button.dataset.supplyScope;
      showList();
      focus('[data-supply-scope="' + scope + '"]');
      return;
    }
    if (button.dataset.request) {
      selected = button.dataset.request;
      feedback = '';
      if (queue) openPopup();
      if (canManage && !request().opened_at) {
        pane.innerHTML = '<p role="status">Открываем заявку…</p>';
        submit('open',{});
      } else showDetail();
    } else if (action === 'list' || action === 'cancel' && !selected) showList(true);
    else if (action === 'cancel') showDetail(button.form.dataset.supplyForm,shipment?.id);
    else if (action === 'take') submit('take',{});
    else if (['create','dispatch','return','close'].includes(action)) {
      feedback = '';
      if (action === 'create') selected = null;
      if (action === 'return') shipment = request().shipments.find(s => s.id === button.closest('[data-shipment]').dataset.shipment);
      void showForm(action);
    }
  });
  void load();
}

export function bindObjectSupply(root, options) {
  if (options.canRequest) mountRequests(root,options);
}

export function mountSupplyQueue(root,options) {
  mountRequests(root,options);
}

const myShipmentsPath = '/api/employee/supply-shipments';
const deliveryAccessMessages = {
  401:'Сеанс завершён. Войдите снова, чтобы открыть доставки.',
  403:'Доступ к доставкам закрыт. Обратитесь к руководителю.',
};
const deliveryAction = (action,label,primary = false) =>
  '<button type="button" data-delivery-action="' + action + '"' + (primary ? ' class="primary"' : '') + '>' + label + '</button>';
const linesInTransit = shipment => shipment.lines.filter(line => Number(line.in_transit) > 0 && line.handoffs?.at(-1)?.status !== 'pending');

export function deliveryLines(shipment,fields) {
  const lines = [];
  for (const line of linesInTransit(shipment)) {
    const amount = fields ? fields.get('line:' + line.id) : line.in_transit;
    if (amount == null || amount === '') continue;
    const valid = line.inventory_number != null
      ? Number(amount) === 1
      : /^\d+(?:\.\d{1,3})?$/.test(amount) && Number(amount) > 0 && Number(amount) <= Number(line.in_transit);
    if (!valid) throw new Error('Проверьте количество для позиции «' + line.name + '».');
    lines.push({shipment_line_id:line.id,quantity:amount});
  }
  if (!lines.length) throw new Error('Отметьте доставленную технику или укажите количество материала.');
  return lines;
}

export function createDeliveryFlow({api,storage,actorId,onConfirmed}) {
  const key = 'maximum-pending-delivery:' + actorId;
  const pending = () => JSON.parse(storage.getItem(key));
  function clearPending(command) {
    if (command && pending()?.input.command_id === command.input.command_id) storage.removeItem(key);
  }
  async function read() {
    try {
      const {shipments} = await api(myShipmentsPath,undefined,'GET');
      if (!Array.isArray(shipments)) throw new Error('Сервер вернул некорректный список доставок.');
      return {shipments};
    } catch (readError) {
      const accessDenied = deliveryAccessMessages[readError.status];
      if (accessDenied) return {accessDenied};
      return {readError};
    }
  }
  async function send(command) {
    try {
      const result = await api(myShipmentsPath + '/' + encodeURIComponent(command.shipmentId) + '/deliver',command.input,'POST');
      if (result?.ok !== true) throw new Error('Сервер не подтвердил доставку.');
    } catch (error) {
      if (!error.status || error.status >= 500 || error.status === 408) return {unknown:true};
      const accessDenied = deliveryAccessMessages[error.status];
      // Access is checked before the UUID, even when another attempt may have committed.
      if (accessDenied) return {accessDenied};
      clearPending(command);
      return {rejected:{command,message:error.message,status:error.status}};
    }
    clearPending(command);
    onConfirmed?.(command.objectId);
    return {confirmed:true,shipmentId:command.shipmentId,...await read()};
  }
  async function deliver(shipment,fields,deliveredAt = new Date().toISOString()) {
    if (pending()) return {unknown:true};
    const lines = deliveryLines(shipment,fields);
    const labels = Object.fromEntries(shipment.lines.map(line => [
      'line:' + line.id, line.inventory_number == null ? line.name : line.name + ' · Инв. № ' + line.inventory_number,
    ]));
    const command = {action:'deliver',shipmentId:shipment.id,objectId:shipment.object.id,partial:!!fields,labels,input:{command_id:crypto.randomUUID(),lines,delivered_at:deliveredAt}};
    storage.setItem(key,JSON.stringify(command));
    return send(command);
  }
  function repeat() {
    const command = pending();
    return command ? send(command) : read();
  }
  return {pending,read,deliver,repeat};
}

function deliveryTimeField() {
  return '<label>Когда оставили груз<input type="datetime-local" step="1" name="delivered_at"><small>Оставьте поле пустым, если доставили сейчас.</small></label>';
}

function deliveryForm(shipment) {
  const rows = linesInTransit(shipment).map(line => positionField(line,'line:' + line.id,Number(line.in_transit),line.inventory_number != null));
  return '<form class="supply-form" data-delivery-form><fieldset class="supply-position-group"><legend>Что доставлено</legend>'
    + '<div class="supply-positions">' + rows.join('') + '</div></fieldset>' + deliveryTimeField() + '<p role="alert"></p><div class="form-actions">'
    + '<button class="primary" type="submit">Подтвердить доставку</button>' + deliveryAction('cancel','Отмена') + '</div></form>';
}

export function myShipmentCard(shipment,expanded = false) {
  const id = escape(shipment.id);
  const metadata = fact('Получатель',escape(recipientLabel(shipment))) + fact('Отправлено',date(shipment.dispatched_at)) + fact('Срок доставки',date(shipment.due_at));
  const byId = new Map(shipment.lines.map(line => [line.id,line]));
  const marks = (shipment.delivery_marks ?? []).map(mark => {
    const line = byId.get(mark.shipment_line_id);
    return line ? '<li>' + (mark.delivered_at ? 'Доставлено ' + date(mark.delivered_at,detailDateFormat) + ' · ' : '')
      + 'Отметка внесена ' + date(mark.created_at,detailDateFormat) + ' · ' + inputLabel(line) + ' · ' + quantity(mark.quantity,line.unit) + '</li>' : '';
  }).join('');
  const receipt = marks ? '<section><h5>Факт доставки</h5><ul class="supply-lines">' + marks + '</ul></section>' : '';
  const rows = lineRows(shipment.lines,[['quantity','Отправлено'],['delivered','Доставлено'],['returned','Возвращено'],['in_transit','В пути']]);
  const actions = !linesInTransit(shipment).length ? '' : expanded ? deliveryForm(shipment)
    : deliveryTimeField() + '<div class="form-actions">' + deliveryAction('full','Доставлено',true) + deliveryAction('partial','Доставлено частично') + '</div>';
  return '<article data-delivery-shipment="' + id + '" class="employee-delivery" aria-labelledby="delivery-' + id + '">'
    + '<div class="employee-delivery-head"><h4 id="delivery-' + id + '" tabindex="-1">' + escape(shipment.object.name) + '</h4>'
    + supplyStatus(shipment.status,shipmentStates[shipment.status]) + '</div>'
    + '<p>Рейс № ' + id + (shipment.request_id ? ' · Заявка № ' + escape(shipment.request_id) : '') + '</p>'
    + '<dl class="supply-facts employee-delivery-facts">' + metadata + '</dl>' + actions + rows + receipt + '</article>';
}

export function mountMySupplyShipments(root,{api,actorId,onConfirmed}) {
  const flow = createDeliveryFlow({api,actorId,onConfirmed,storage:sessionStorage});
  root.classList.add('supply-view','employee-deliveries');
  root.innerHTML = '<h3 id="my-deliveries-title" tabindex="-1">Мои доставки</h3><div data-delivery-notice></div><div data-delivery-list></div>';
  root.setAttribute('aria-labelledby','my-deliveries-title');
  const notice = root.querySelector('[data-delivery-notice]');
  const list = root.querySelector('[data-delivery-list]');
  let shipments = [], feedback = '', busy = false;
  let retryShipmentId;
  const card = id => list.querySelector('[data-delivery-shipment="' + CSS.escape(id) + '"]');
  const focus = element => {
    const active = document.activeElement;
    if (active === document.body || root.contains(active)) element?.focus({preventScroll:true});
  };
  const setNotice = (error = '',action = '',label = '') => {
    notice.innerHTML = (feedback ? '<p class="supply-feedback" role="status">' + escape(feedback) + '</p>' : '')
      + (error ? '<p role="alert">' + escape(error) + '</p>' : '') + (action ? deliveryAction(action,label) : '');
  };
  function showUnknown() {
    retryShipmentId = flow.pending()?.shipmentId ?? retryShipmentId;
    root.hidden = false;
    setNotice('Сервер не подтвердил результат. Повторите ту же команду для проверки.','retry-post','Проверить результат');
    focus(notice.querySelector('button'));
  }
  function showList({accessDenied,readError,shipments:rows}, {shipmentId,rejected} = {}) {
    if (accessDenied) {
      shipments = [];
      retryShipmentId = undefined;
      list.replaceChildren();
      root.hidden = false;
      setNotice(accessDenied);
      focus(root.querySelector('h3'));
      return;
    }
    if (readError) {
      if (!feedback && !rejected && readError.status === 404) { root.hidden = true; return; }
      root.hidden = false;
      setNotice('Не удалось загрузить доставки. ' + readError.message,'retry-get','Повторить загрузку');
      const retry = notice.querySelector('button');
      retry.onclick = () => load({shipmentId,rejected});
      if (shipmentId) focus(retry);
      return;
    }
    shipments = rows;
    root.hidden = !shipments.length && !feedback && !rejected;
    const active = shipments.filter(shipment => hasRemaining(shipment.lines,'in_transit'));
    const history = shipments.filter(shipment => !hasRemaining(shipment.lines,'in_transit'));
    const open = list.querySelector('details')?.open;
    list.innerHTML = (active.length ? '<p>Назначенные рейсы · ' + active.length + '</p>' : '<p>Сейчас у вас нет рейсов в пути.</p>')
      + active.map(shipment => myShipmentCard(shipment,rejected?.command.partial && shipment.id === shipmentId)).join('')
      + (history.length ? '<details class="employee-delivery-history"' + (open ? ' open' : '') + '><summary>История доставок · ' + history.length + '</summary>'
        + history.map(shipment => myShipmentCard(shipment)).join('') + '</details>' : '');
    const current = shipmentId && card(shipmentId);
    const form = rejected?.command.partial && current?.querySelector('form');
    setNotice(form ? '' : rejected?.message);
    const previousTime = rejected?.command.input.delivered_at;
    const timeInput = previousTime && current?.querySelector('[name="delivered_at"]');
    if (timeInput) {
      const local = new Date(previousTime);
      timeInput.value = new Date(local.getTime() - local.getTimezoneOffset() * 60000).toISOString().slice(0,19);
    }
    if (rejected?.command.partial) {
      const removed = restoreSupplyDraft(rejected.command,form);
      notice.insertAdjacentHTML('beforeend',removed);
      if (form) form.querySelector('[role="alert"]').textContent = rejected.message;
      focus(form?.querySelector('input') || current?.querySelector('h4') || root.querySelector('h3'));
    } else if (shipmentId) {
      const closedHistory = current?.closest('details:not([open])');
      focus(closedHistory?.querySelector('summary') || current?.querySelector('h4') || root.querySelector('h3'));
    }
  }
  async function load(context) {
    if (busy) return;
    busy = true;
    root.setAttribute('aria-busy','true');
    const outcome = await flow.read();
    root.removeAttribute('aria-busy');
    busy = false;
    if (root.isConnected) showList(outcome,context);
  }
  async function deliver(shipment,form) {
    if (busy) return;
    const timeField = shipment && card(shipment.id)?.querySelector('[name="delivered_at"]');
    if (timeField && !timeField.reportValidity()) return;
    let deliveredAt = new Date().toISOString();
    if (timeField?.value) {
      const inputTime = new Date(timeField.value).getTime();
      const dispatched = Date.parse(shipment.dispatched_at);
      // The picker has second precision. The first selectable second includes dispatch.
      deliveredAt = new Date(Math.floor(inputTime / 1000) === Math.floor(dispatched / 1000)
        ? Math.max(inputTime,dispatched) : inputTime).toISOString();
    }
    const fields = form && new FormData(form);
    busy = true;
    feedback = '';
    const enabled = [...root.querySelectorAll('input:not(:disabled),button:not(:disabled)')];
    enabled.forEach(field => { field.disabled = true; });
    root.setAttribute('aria-busy','true');
    setNotice();
    let outcome;
    try {
      outcome = shipment ? await flow.deliver(shipment,fields,deliveredAt) : await flow.repeat();
    } catch (error) {
      outcome = {rejected:{message:error.message}};
    } finally {
      root.removeAttribute('aria-busy');
      busy = false;
    }
    if (!root.isConnected) return;
    if (outcome.unknown) { showUnknown(); return; }
    if (outcome.rejected) {
      const {command,message,status} = outcome.rejected;
      const draft = form || (command?.partial && card(command.shipmentId)?.querySelector('form'));
      if (command && (status === 409 || !shipment && !draft)) {
        await load({shipmentId:command.shipmentId,rejected:outcome.rejected});
        return;
      }
      root.querySelectorAll('input:disabled,button:disabled').forEach(field => { field.disabled = false; });
      if (draft) {
        draft.querySelector('[role="alert"]').textContent = message;
        focus(draft.querySelector('[type="submit"]'));
      } else {
        setNotice(message);
        focus(shipment && card(shipment.id)?.querySelector('[data-delivery-action="full"]'));
      }
      return;
    }
    if (outcome.confirmed) feedback = 'Отметка доставки сохранена.';
    const shipmentId = outcome.shipmentId ?? (!shipment ? retryShipmentId : undefined);
    retryShipmentId = undefined;
    showList(outcome,{shipmentId});
  }
  root.addEventListener('submit',event => {
    const form = event.target;
    if (!form.hasAttribute('data-delivery-form')) return;
    event.preventDefault();
    const shipment = shipments.find(row => row.id === form.closest('[data-delivery-shipment]').dataset.deliveryShipment);
    void deliver(shipment,form);
  });
  root.addEventListener('click',event => {
    const button = event.target.closest('[data-delivery-action]');
    if (!button || busy) return;
    const action = button.dataset.deliveryAction;
    if (action === 'retry-post') { void deliver(); return; }
    if (action === 'retry-get') return;
    const article = button.closest('[data-delivery-shipment]');
    const shipment = shipments.find(row => row.id === article.dataset.deliveryShipment);
    if (action === 'full') { void deliver(shipment); return; }
    const entered = article.querySelector('[name="delivered_at"]')?.value;
    article.outerHTML = myShipmentCard(shipment,action === 'partial');
    if (entered) card(shipment.id).querySelector('[name="delivered_at"]').value = entered;
    focus(card(shipment.id).querySelector(action === 'partial' ? 'input' : '[data-delivery-action="partial"]'));
  });
  if (flow.pending()) showUnknown();
  else void load();
}
