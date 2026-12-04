import { escapeHtml as esc } from '../shared/html.js';
import { showErrorMessage } from '../shared/status-message.js';

const labels = {
  receipt: 'Принять на базу', issue: 'Выдать сотруднику', return: 'Вернуть на базу', reconcile_holder:'Указать получателя',
  adjustment: 'Сверить остаток', report_consumption: 'Расход по отчёту',
  threshold: 'Изменить минимум', move: 'Переместить', cancel_handoff:'Отменить передачу', post: 'Провести списание', dismiss: 'Закрыть с причиной',
};
export const supplyMovements = { supply_dispatch:'Отправка с базы', supply_delivery:'Доставка', supply_return:'Возврат из доставки' };
const movementLabels = { ...supplyMovements, receipt: 'Приход на базу', issue: 'Выдача', return: 'Возврат на базу', adjustment: 'Сверка остатка', reconcile_holder:'Сверка получателя' };
const journalFilters = {
  all: 'Все операции', receipt: 'Приход', issue: 'Выдача', return: 'Возврат',
  report_consumption: 'Расход по отчёту', adjustment: 'Сверка остатка', reconcile_holder:'Сверка получателя', equipment: 'Оборудование', ...supplyMovements,
};
const viewLabels = { stock: 'Остатки', equipment: 'Оборудование', reviews: 'На проверке', journal: 'Журнал', supply:'Заявки снабжения' };
const stockNeeds = [{id:'',name:'Все материалы'},{id:'purchase',name:'Нужна закупка'},{id:'replenishment',name:'К отправке'}];
const stockLedgerBatchSize = 100;
const statuses = { pending: 'На проверке', posted: 'Проведено', dismissed: 'Закрыто без списания' };
const qty = value => Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 3 });
const timestamp = value => value ? new Date(value).toLocaleString('ru-RU') : '—';
const day = value => value ? esc(value.split('-').reverse().join('.')) : '—';
const sameId = (left, right) => String(left) === String(right);

function warehouseIcon(kind) {
  const paths = {
    item:'M12 5v14M5 12h14', receipt:'M12 3v11m-4-4 4 4 4-4M4 14v5h16v-5',
    box:'m3 7 9-4 9 4-9 4-9-4Zm0 0v10l9 4 9-4V7m-9 4v10',
    alert:'M12 8v5m0 3v.1M10 4 2.8 17A2 2 0 0 0 4.5 20h15a2 2 0 0 0 1.7-3L14 4a2.3 2.3 0 0 0-4 0Z',
    clock:'M12 6v6l4 2', close:'m6 6 12 12M18 6 6 18',
    arrow:'M4 12h15l-5-5m5 5-5 5', chevron:'m6 9 6 6 6-6', issue:'M4 12h15l-5-5m5 5-5 5',
    return:'M20 12H5l5-5m-5 5 5 5', report_consumption:'M5 4h14v16H5zM8 9h8m-8 4h8',
    adjustment:'M12 4v7M8.5 7.5h7M7 17h10', equipment:'m3 7 9-4 9 4-9 4-9-4Zm0 0v10l9 4 9-4V7m-9 4v10',
  };
  return `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${kind === 'clock' ? '<circle cx="12" cy="12" r="9"/>' : ''}<path d="${paths[kind === 'reconcile_holder' ? 'adjustment' : kind]}"/></svg>`;
}

function warehousePopupHeader(title, subtitle = '', titleId = 'warehouse-dialog-title') {
  return `<header class="object-edit-header"><div><h2 id="${esc(titleId)}" tabindex="-1">${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div><button type="button" class="object-edit-close" data-popup-dismiss aria-label="Закрыть" data-tip="Закрыть">${warehouseIcon('close')}</button></header>`;
}

function warehousePopup(dialog, { onDismiss, canDismiss = () => true }) {
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const drawer = dialog.classList.contains('warehouse-material-drawer');
  const entering = drawer ? { opacity:1, transform:'translateX(100%)' } : { opacity:0, transform:'translateY(24px) scale(.985)' };
  const settled = { opacity:1, transform:'none' };
  let animation, closing = false, backdropPressed = false;
  const outside = event => {
    if (event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect();
    return event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom;
  };
  const dismiss = () => { if (dialog.open && !closing && canDismiss()) onDismiss(); };
  dialog.addEventListener('pointerdown', event => { backdropPressed = event.button === 0 && outside(event); });
  dialog.addEventListener('pointercancel', () => { backdropPressed = false; });
  dialog.addEventListener('click', event => {
    const fromBackdrop = backdropPressed && outside(event);
    backdropPressed = false;
    if (fromBackdrop || event.target.closest?.('[data-popup-dismiss]')) dismiss();
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });

  function open({ replacing = false } = {}) {
    if (dialog.open || !dialog.isConnected) return;
    backdropPressed = false;
    const gutter = Math.max(0,window.innerWidth - document.body.clientWidth);
    document.documentElement.style.setProperty('--warehouse-scrollbar',`${gutter}px`);
    if (replacing) dialog.classList.add('is-open');
    dialog.showModal();
    if (!replacing) {
      // Resolve the closed backdrop opacity before starting its CSS transition.
      getComputedStyle(dialog,'::backdrop').opacity;
      dialog.classList.add('is-open');
    }
    if (!reducedMotion.matches && !(drawer && replacing)) {
      animation = dialog.animate([entering,settled],{duration:drawer ? 300 : 450,easing:'cubic-bezier(.22,.8,.2,1)'});
    }
  }

  function close(onClosed, { replacing = false } = {}) {
    if (!dialog.open || closing) return;
    closing = true;
    const immediate = replacing || reducedMotion.matches;
    const style = immediate ? null : getComputedStyle(dialog);
    const current = style && {opacity:style.opacity,transform:style.transform};
    animation?.cancel();
    dialog.classList.remove('is-open');
    dialog.classList.add('is-closing');
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      closing = false;
      clearTimeout(fallback);
      animation?.cancel();
      animation = null;
      dialog.close();
      dialog.classList.remove('is-closing');
      onClosed();
    };
    let fallback;
    if (immediate) { finish(); return; }
    animation = dialog.animate([current,entering],{duration:220,easing:'cubic-bezier(.4,0,1,1)',fill:'forwards'});
    // A covered or backgrounded browser may pause visual updates.
    fallback = setTimeout(finish,260);
    animation.finished.then(finish,finish);
  }
  return {open,close,get closing() { return closing; }};
}

function action(key, id = '', place = '', style = '', subject = '', { text, kind } = {}) {
  const label = esc(text || labels[key]);
  const variant = kind ? ` data-kind="${kind}"` : '';
  return `<button type="button" class="${style}" data-operation="${key}" data-id="${esc(id)}" data-place="${esc(place)}"${variant}${subject ? ` aria-label="${label} · ${esc(subject)}"` : ''}>${key === 'receipt' ? warehouseIcon(key) : ''}${label}</button>`;
}
function warehousePage({ initialView = 'stock', canViewMaterials = true } = {}) {
  const views = canViewMaterials ? Object.keys(viewLabels) : ['equipment'];
  const selected = views.includes(initialView) ? initialView : views[0];
  const summary = canViewMaterials ? 'Где находятся материалы и оборудование' : 'Где находится оборудование';
  return `<section class="page warehouse-page" data-warehouse>
    <header class="objects-heading warehouse-heading"><div><h1>Склад</h1><p>${summary}</p></div><div class="warehouse-heading-actions"></div></header>
    <nav class="objects-view warehouse-tabs" aria-label="Вкладки склада">${views.map(key => `<button type="button" data-view="${key}" aria-pressed="${key === selected}">${viewLabels[key]}${key === 'reviews' ? '<span class="warehouse-review-count" data-review-count hidden></span>' : ''}</button>`).join('')}</nav>
    <div role="status" data-feedback></div><div role="alert" data-notice></div><div class="warehouse-content" data-content></div>
  </section>`;
}
function mountWarehouse(panel, api, manage, {
  initialView = 'stock', canViewMaterials = true, canManageEquipment = false, stockFilterOwner,
  onCreateEquipment, onOpenEquipment, onViewChange, onReady, onSupply,
} = {}) {
  const viewButtons = [...panel.querySelectorAll('[data-view]')];
  const state = {
    view: viewButtons.some(button => button.dataset.view === initialView) ? initialView : viewButtons[0].dataset.view,
    status: 'pending', query: '', place: '', need: '', equipmentQuery: '', journalFilter: 'all',
    stockPilot: canViewMaterials && new URLSearchParams(globalThis.location?.search).get('warehousePilot') === '1',
    ledgerLimit: stockLedgerBatchSize,
  };
  const filterKey = state.stockPilot && stockFilterOwner != null ? 'maximum-warehouse-pilot-filters:' + stockFilterOwner : '';
  if (filterKey) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(filterKey));
      if (typeof saved?.query === 'string') state.query = saved.query;
      if (typeof saved?.place === 'string') state.place = saved.place;
      if (stockNeeds.some(option => option.id === saved?.need)) state.need = saved.need;
    } catch { /* Filters still work in memory when tab storage is unavailable. */ }
  }
  function saveStockFilters() {
    if (!filterKey) return;
    try {
      const {query,place,need} = state;
      if (query || place || need) sessionStorage.setItem(filterKey, JSON.stringify({query,place,need}));
      else sessionStorage.removeItem(filterKey);
    } catch { /* Tab storage can be disabled by the browser. */ }
  }
  let data, loadedReviewStatus, revision = 0, pendingReviews = 0;
  let needsRefreshAfterWrite = false;
  const retryButton = '<button type="button" data-retry>Повторить загрузку</button>';
  const content = panel.querySelector('[data-content]');
  const notice = panel.querySelector('[data-notice]');
  const feedback = panel.querySelector('[data-feedback]');
  const headingActions = panel.querySelector('.warehouse-heading-actions');
  const reviewCount = panel.querySelector('[data-review-count]');
  function drawReviewCount() {
    if (!reviewCount) return;
    reviewCount.textContent = String(pendingReviews);
    reviewCount.hidden = pendingReviews === 0;
  }
  const draw = (enterJournal = false, journalChanged = false) => {
    const canReceive = manage && state.view === 'stock';
    const canCreate = canManageEquipment && state.view === 'equipment';
    headingActions.innerHTML = canReceive ? action('receipt','','','primary') : canCreate
      ? `<button type="button" class="primary" data-create-equipment>${warehouseIcon('item')}Добавить оборудование</button>` : '';
    drawReviewCount();
    if (state.view === 'journal' && content.querySelector('[data-journal-results]')) {
      if (journalChanged) updateJournal(state.journalFilter, true);
      return;
    }
    content.innerHTML = state.view === 'reviews' && loadedReviewStatus !== state.status
      ? panelState('Загружаем расходы…','','','status')
      : warehouseContent(data, state, { manage, canManageEquipment, enterJournal });
  };
  async function fetchData(reviewStatus) {
    if (canViewMaterials) return api(`/api/manager/warehouse?review_status=${reviewStatus}`,undefined,'GET');
    const [equipment, { places }] = await Promise.all([
      api('/api/manager/equipment',undefined,'GET'),
      api('/api/manager/equipment/places',undefined,'GET'),
    ]);
    return { places, equipment: equipment.map(row => ({
      ...row, place_name: row.place_name || places.find(place => sameId(place.id, row.warehouse_place_id))?.name,
    })) };
  }
  async function refresh(quiet = false, { afterOperation = false } = {}) {
    if (afterOperation) needsRefreshAfterWrite = true;
    const focusedItem = panel.contains(document.activeElement) ? document.activeElement?.dataset.storageItem : null;
    const current = ++revision;
    const requestedStatus = state.status;
    if (!quiet) {
      headingActions.innerHTML = '';
      content.innerHTML = panelState('Загружаем склад…','','','status');
    }
    try {
      const result = await fetchData(requestedStatus);
      if (current !== revision || !panel.isConnected) return;
      const journalVisible = state.view === 'journal' && content.querySelector('[data-journal-results]');
      const journalChanged = journalVisible && (
        JSON.stringify(data?.movements) !== JSON.stringify(result.movements)
        || JSON.stringify(data?.equipment_movements) !== JSON.stringify(result.equipment_movements)
      );
      needsRefreshAfterWrite = false;
      data = result;
      if (state.stockPilot && state.place && !data.places.some(place => sameId(place.id,state.place))) {
        state.place = '';
        saveStockFilters();
      }
      loadedReviewStatus = requestedStatus;
      pendingReviews = data.pending_review_count ?? (requestedStatus === 'pending' ? data.reviews?.length ?? 0 : pendingReviews);
      notice.textContent = '';
      draw(!quiet && state.view === 'journal' && !journalVisible, journalChanged);
      if (focusedItem) restoreContentFocus('[data-storage-item="' + CSS.escape(focusedItem) + '"]:not([data-stock-shortage])');
      if (onReady) {
        const ready = onReady;
        onReady = null;
        ready(refresh,result);
      }
      return result;
    } catch (error) {
      if (current !== revision || !panel.isConnected) return;
      if (quiet && data && !needsRefreshAfterWrite) notice.textContent = error.message;
      else {
        data = null;
        notice.textContent = '';
        headingActions.innerHTML = '';
        if (reviewCount) reviewCount.hidden = true;
        content.innerHTML = needsRefreshAfterWrite
          ? panelState('Не удалось обновить склад','Операция проведена. Повторите загрузку, чтобы увидеть актуальные данные.',retryButton,'alert')
          : panelState('Не удалось загрузить склад',esc(error.message),retryButton,'alert');
      }
    }
  }
  const restoreContentFocus = selector => {
    if (!panel.isConnected || document.activeElement !== document.body) return;
    (panel.querySelector(selector) || panel.querySelector('[data-view][aria-pressed="true"]'))?.focus();
  };
  const inDetail = (button, close, scrollTop, reopen, keepLayer = true) => {
    close(false,true);
    feedback.textContent = '';
    openOperation(panel,button,data,api,refresh,{
      replacing:true, keepLayer, onClose:() => reopen({button,scrollTop}),
    });
  };
  function openStock(trigger) {
    const id = trigger.dataset.storageItem;
    const shortages = trigger.hasAttribute('data-stock-shortage');
    const selector = `[data-storage-item="${CSS.escape(id)}"]`;
    const restore = () => (panel.querySelector(selector + (shortages ? '[data-stock-shortage]' : ':not([data-stock-shortage])'))
      || panel.querySelector(selector) || panel.querySelector('[data-retry], [data-place-filter]'))?.focus();
    const getDetails = () => {
      const item = data?.items.find(row => sameId(row.id,id));
      const details = item && stockDetails(data,item,shortages ? state.place : '',shortages,manage);
      return details ? {item,details} : null;
    };
    const show = resume => {
      if (!panel.isConnected) return;
      const content = getDetails();
      if (!content) { restore(); return; }
      const history = '<section class="object-panel object-edit-wide"><h3 class="object-section-title">Последние движения материала</h3><div data-material-history></div></section>';
      const dialog = openWarehouseDetail(panel,{
        name:content.item.name, subtitle:shortages ? 'Прежние минимумы объектов' : 'Остатки материала', details:content.details + (shortages ? '' : history), drawer:true, restore, resume,
        onAction:(button,close,scrollTop) => inDetail(button,close,scrollTop,show,() => Boolean(getDetails())),
      });
      if (!shortages) {
        const target = dialog.querySelector('[data-material-history]');
        target.onclick = event => {
          if (event.target.closest('[data-retry-history]')) void loadMaterialHistory(target,id,api);
        };
        void loadMaterialHistory(target,id,api);
      }
    };
    show();
  }
  function openUnitSummary(trigger) {
    const id = trigger.dataset.openEquipment;
    const selector = `[data-open-equipment="${CSS.escape(id)}"]`;
    const restore = () => (panel.querySelector(selector) || panel.querySelector('[data-retry]')
      || panel.querySelector('[data-view="equipment"]'))?.focus();
    const show = resume => {
      if (!panel.isConnected) return;
      const unit = data?.equipment.find(row => sameId(row.id,id));
      if (!unit) { restore(); return; }
      const unitAction = manage ? equipmentAction(unit,data.places) : '';
      const facts = equipmentLocationFacts(unit,data.places) + cardFact('Инвентарный номер',esc(unit.inventory_number)) + cardFact('Серийный номер',esc(unit.serial_number || 'Не указан'));
      const movements = warehouseEquipmentHistory(data.equipment_movements?.filter(row => sameId(row.equipment_id,id)));
      const details = `<section class="object-panel warehouse-place-card"><dl class="warehouse-dialog-facts">${facts}</dl>${unitAction ? `<div class="warehouse-place-actions">${unitAction}</div>` : ''}</section>${movements}`;
      openWarehouseDetail(panel,{
        name:unit.name, subtitle:'Оборудование', details, restore, resume,
        onAction:(button,close,scrollTop) => inDetail(button,close,scrollTop,show),
      });
    };
    show();
  }
  function updateStockLedger() {
    const ledger = stockLedgerData(data,state);
    content.querySelectorAll('button[data-need]').forEach(button => {
      const need = button.dataset.need;
      button.setAttribute('aria-pressed',String(need === (state.need || 'all')));
      button.querySelector('.stock-ledger-count').textContent = ledger.counts[need];
    });
    content.querySelector('[data-ledger-status]').textContent = `Материалов: ${ledger.rows.length}`;
    content.querySelector('[data-stock]').innerHTML = stockLedgerResults(ledger,state,manage);
  }
  panel.onclick = event => {
    let button = event.target.closest('button');
    if (!button && state.view === 'stock') {
      const row = event.target.closest('.stock-ledger-row, .warehouse-card');
      if (row && window.getSelection()?.isCollapsed) button = row.querySelector('button[data-storage-item]');
    }
    if (!button || button.closest('dialog') || panel.querySelector('dialog[open]')) return;
    if (button.hasAttribute('data-open-stock-supply')) {
      const supply = panel.querySelector('[data-view="supply"]');
      supply?.click();
      supply?.focus();
      return;
    }
    if (button.dataset.view && button.dataset.view !== state.view) {
      state.view = button.dataset.view;
      viewButtons.forEach(view => view.setAttribute('aria-pressed', String(view === button)));
      feedback.textContent = '';
      onViewChange?.(state.view);
      content.classList.remove('is-entering');
      if (state.view === 'supply') showSupply();
      else if (data) draw(state.view === 'journal'); else refresh();
      if (state.view !== 'journal' && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        void content.offsetWidth; content.classList.add('is-entering');
        content.onanimationend = () => content.classList.remove('is-entering');
      }
    }
    if (state.stockPilot && button.hasAttribute('data-need')) {
      state.need = button.dataset.need === 'all' ? '' : button.dataset.need;
      state.ledgerLimit = stockLedgerBatchSize;
      saveStockFilters();
      updateStockLedger();
    }
    if (state.stockPilot && button.hasAttribute('data-ledger-more')) {
      const previousLimit = state.ledgerLimit;
      state.ledgerLimit += stockLedgerBatchSize;
      updateStockLedger();
      content.querySelectorAll('.stock-ledger-name')[previousLimit]?.focus();
    }
    if (button.hasAttribute('data-storage-item')) openStock(button);
    if (button.hasAttribute('data-reset-filters')) {
      state.query = ''; state.place = ''; state.need = '';
      state.ledgerLimit = stockLedgerBatchSize;
      saveStockFilters();
      draw(); panel.querySelector('[data-query]')?.focus();
    }
    if (button.hasAttribute('data-reset-equipment')) {
      state.equipmentQuery = ''; draw(); panel.querySelector('[data-equipment-query]')?.focus();
    }
    if (button.hasAttribute('data-reset-journal')) {
      const filter = content.querySelector('[data-journal-filter]');
      filter.value = 'all';
      updateJournal('all');
      filter.focus();
    }
    if (button.hasAttribute('data-retry')) refresh().then(() => restoreContentFocus('[data-retry]'));
    if (button.hasAttribute('data-create-equipment')) onCreateEquipment?.(button,refresh);
    if (button.hasAttribute('data-open-equipment')) {
      const id = button.dataset.openEquipment;
      if (canManageEquipment) onOpenEquipment?.(id,button,refresh,data.equipment_movements?.filter(row => sameId(row.equipment_id,id)));
      else openUnitSummary(button);
    }
    if (manage && data && button.dataset.operation) {
      feedback.textContent = '';
      openOperation(panel,button,data,api,refresh);
    }
  };
  panel.oninput = event => {
    if (event.target.matches('[data-equipment-query]')) {
      state.equipmentQuery = event.target.value;
      panel.querySelector('[data-equipment-results]').innerHTML = equipmentCards(data,state,manage,canManageEquipment);
      return;
    }
    if (!event.target.matches('[data-query],[data-place-filter],[data-stock-need]')) return;
    if (event.target.matches('[data-query]')) state.query = event.target.value;
    else if (event.target.matches('[data-place-filter]')) state.place = event.target.value;
    else state.need = event.target.value;
    if (state.stockPilot) {
      state.ledgerLimit = stockLedgerBatchSize;
      saveStockFilters();
      updateStockLedger();
    } else panel.querySelector('[data-stock]').innerHTML = stockCards(data,state,manage);
  };
  const updateJournal = (filter, preserve = false) => {
    state.journalFilter = filter;
    const results = content.querySelector('[data-journal-results]');
    const open = preserve ? new Set([...results.querySelectorAll('details[open]')].map(entry => entry.dataset.journalKey)) : new Set();
    const activeEntry = preserve && results.contains(document.activeElement) ? document.activeElement.closest('[data-journal-key]') : null;
    const activeKey = activeEntry?.dataset.journalKey;
    const rows = journalRows(data,filter);
    content.querySelector('[data-journal-count]').textContent = `Операций: ${rows.length}`;
    results.innerHTML = journalResults(data,filter,false,rows);
    if (open.size) results.querySelectorAll('[data-journal-key]').forEach(entry => { entry.open = open.has(entry.dataset.journalKey); });
    if (activeEntry) {
      (results.querySelector(`[data-journal-key="${CSS.escape(activeKey)}"] summary`) || content.querySelector('[data-journal-filter]'))?.focus({preventScroll:true});
    }
  };
  content.addEventListener('focusin', event => {
    if (event.target.closest('.warehouse-journal-list')) {
      content.querySelectorAll('[data-journal-enter]').forEach(row => row.removeAttribute('data-journal-enter'));
    }
  });
  content.addEventListener('animationend', event => {
    if (event.target.matches('[data-journal-enter]')) event.target.removeAttribute('data-journal-enter');
  });
  panel.onchange = event => {
    if (event.target.matches('[data-journal-filter]')) {
      updateJournal(event.target.value);
      return;
    }
    if (!event.target.matches('[data-status]')) return;
    state.status = event.target.value;
    refresh().then(() => restoreContentFocus('[data-status], [data-retry]'));
  };
  function showSupply() {
    ++revision;
    data = null;
    headingActions.replaceChildren();
    notice.replaceChildren();
    const supply = document.createElement('div');
    content.replaceChildren(supply);
    onSupply?.(supply,count => {
      if (!panel.isConnected || !supply.isConnected || state.view !== 'supply') return;
      pendingReviews = count ?? 0;
      drawReviewCount();
    });
  }
  if (state.view === 'supply') showSupply(); else refresh();
}

function openWarehouseDetail(panel, { name, subtitle, details, restore, resume, onAction, drawer = false }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'object-edit-dialog warehouse-dialog warehouse-catalog-detail';
  if (drawer) dialog.classList.add('warehouse-material-drawer');
  dialog.setAttribute('aria-labelledby','warehouse-detail-title');
  dialog.innerHTML = `${warehousePopupHeader(name,subtitle,'warehouse-detail-title')}<div class="object-edit-fields warehouse-detail-body">${details}</div>`;
  const body = dialog.querySelector('.warehouse-detail-body');
  const close = (focusCard = true, replacing = false) => popup.close(() => {
    dialog.remove();
    if (focusCard) restore();
  },{replacing});
  const popup = warehousePopup(dialog,{onDismiss:close});
  dialog.onclick = event => {
    const button = event.target.closest('button');
    if (!popup.closing && button?.dataset.operation) onAction(button,close,body.scrollTop);
  };
  panel.append(dialog);
  popup.open({replacing:Boolean(resume)});
  if (resume) {
    const {operation,id,place,destination} = resume.button.dataset;
    const actions = [...body.querySelectorAll('[data-operation]')];
    const target = actions.find(({dataset}) => dataset.operation === operation && dataset.id === id
      && dataset.place === place && dataset.destination === destination)
      || actions.find(({dataset}) => dataset.id === id && dataset.place === (destination || place));
    target?.focus({preventScroll:true});
    body.scrollTop = resume.scrollTop;
  }
  return dialog;
}

export async function loadMaterialHistory(root,id,api) {
  root.innerHTML = '<p role="status">Загружаем движения…</p>';
  try {
    const result = await api(`/api/manager/warehouse/items/${encodeURIComponent(id)}/movements`,undefined,'GET');
    if (root.isConnected) root.innerHTML = journalResults(result);
  } catch (error) {
    if (root.isConnected) {
      showErrorMessage(root, error.message, {
        className: '', retryLabel: 'Повторить загрузку', retryData: 'retryHistory',
      });
    }
  }
}

function consumableFields(rows, draft, error = '') {
  const notice = error ? `<p role="alert">${esc(error)}${rows.length ? '. Показаны последние загруженные остатки.' : ''}</p><button type="button" id="retry-employee-stock">Повторить загрузку</button>` : '';
  return `<section class="warehouse-consumables"><h3>Расходники</h3>${notice}${rows.length ? rows.map(row => `<label class="warehouse-consumable-row"><span>${esc(row.name)} (${esc(row.unit)})</span><small>В вашем комплекте ${qty(row.quantity)} ${esc(row.unit)}</small><input data-consumable="${esc(row.id)}" type="number" inputmode="decimal" min="0.001" step="0.001" value="${esc(draft.get(String(row.id)) || '')}" placeholder="Количество"></label>`).join('') : error ? '' : '<p>В вашем комплекте пока нет расходников.</p>'}</section>`;
}
function submittedConsumables(rows = []) {
  const reportStatuses = {...statuses, practice:'Без списания'};
  return rows.length ? `<section class="warehouse-consumables"><h3>Расходники</h3><ul>${rows.map(row => `<li class="warehouse-consumable-row"><strong>${esc(row.name)}</strong><span class="warehouse-tag" data-tone="${statusTone(row.status)}">${qty(row.requested_quantity)} ${esc(row.unit)} · ${esc(reportStatuses[row.status])}</span>${row.reason ? `<small>${esc(row.reason)}</small>` : ''}</li>`).join('')}</ul></section>` : '';
}

const selectField = (label, name, rows, value = '', placeholder = '', required = true) =>
  `<label>${label}<select name="${name}"${required ? ' required' : ''}>${placeholder ? `<option value="">${placeholder}</option>` : ''}${options(rows,value)}</select></label>`;
const quantityField = (label, name, { min = null, max = null } = {}) =>
  `<label>${label}<input name="${name}" type="number" inputmode="decimal" step="0.001"${min === null ? '' : ` min="${esc(min)}"`}${max === null ? '' : ` max="${esc(max)}"`} required></label>`;
const commentField = (required = false) =>
  `<label>${required ? 'Причина' : 'Комментарий (необязательно)'}<textarea name="comment" maxlength="500"${required ? ' required' : ''}></textarea></label>`;
function receiptFields(data) {
  const hasItems = data.items.length > 0;
  const radios = hasItems ? '<fieldset class="warehouse-receipt-mode object-edit-wide"><legend>Какой материал поступил</legend><label><input type="radio" name="material_mode" value="existing" checked> Выбрать из списка</label><label><input type="radio" name="material_mode" value="new"> Новый материал</label></fieldset>' : '';
  const existing = hasItems ? `<fieldset class="warehouse-receipt-fields object-edit-wide" data-receipt-mode="existing">${selectField('Материал','item_id',data.items.map(row => ({ ...row, name: `${row.name} · ${row.unit}` })), '', 'Выберите материал')}</fieldset>` : '';
  const newItem = `<fieldset class="warehouse-receipt-fields warehouse-receipt-new object-edit-wide" data-receipt-mode="new"${hasItems ? ' hidden disabled' : ''}><label>Название материала<input name="name" maxlength="200" required></label><label>Единица измерения<input name="unit" maxlength="40" placeholder="Например, шт." required></label></fieldset>`;
  return '<p class="warehouse-form-context"><strong>Куда</strong> База</p>' + radios + existing + newItem + quantityField('Количество','quantity',{min:0.001}) + commentField();
}
function objectContextField(places, destination) {
  const sites = places.filter(row => row.kind === 'object' && !row.closed);
  return selectField('Объект назначения (необязательно)','object_id',sites.map(row => ({id:row.object_id,name:row.name})),
    sites.find(row => sameId(row.id,destination))?.object_id || '', 'Без привязки к объекту',false);
}
function recipients(places) {
  return places.filter(row => row.kind === 'employee' && !row.closed);
}
function materialTransfer(key) {
  return ['issue','return','reconcile_holder'].includes(key);
}
const equipmentGroups = {base:'На базе',employee:'У сотрудников',transit:'В пути',service:'В сервисе',unknown:'Требуется сверка'};
function equipmentKind(unit,places) {
  const kind = unit.kind || places.find(place => sameId(place.id,unit.warehouse_place_id))?.kind;
  return kind in equipmentGroups ? kind : 'unknown';
}
function equipmentDestinations(unit,places) {
  return places.filter(place => ['base','employee','service'].includes(place.kind) && !place.closed && !sameId(place.id,unit.warehouse_place_id));
}
export function canMoveEquipment(unit,places) {
  if (unit.pending_transfer_id || unit.supply_shipment_line_id) return false;
  if (equipmentKind(unit,places) === 'transit') return Boolean(unit.transport_to_place_id);
  return equipmentDestinations(unit,places).length > 0;
}
export function equipmentMoveLabel(unit,places) {
  if (unit.transport_to_place_id) return 'Подтвердить прибытие';
  return equipmentKind(unit,places) === 'unknown' ? 'Сверить место' : 'Переместить';
}
export function canCancelEquipmentHandoff(unit) {
  return Boolean(unit.pending_transfer_id && !unit.supply_shipment_line_id);
}
function equipmentAction(unit,places) {
  if (canCancelEquipmentHandoff(unit)) return action('cancel_handoff',unit.id,unit.pending_transfer_id,'warehouse-transfer',unit.name);
  return canMoveEquipment(unit,places) ? action('move',unit.id,'','warehouse-transfer',unit.name,{text:equipmentMoveLabel(unit,places)}) : '';
}
export function equipmentLocationFacts(unit,places,{grouped = false} = {}) {
  const kind = equipmentKind(unit,places);
  const place = places.find(place => sameId(place.id,unit.warehouse_place_id));
  const destination = places.find(place => sameId(place.id,unit.transport_to_place_id));
  const facts = grouped ? [] : [cardFact('Место',equipmentGroups[kind])];
  if (kind === 'employee') facts.push(cardFact('Держатель',esc(unit.holder_name || place?.name || unit.place_name)));
  if (kind === 'unknown') facts.push(cardFact('Прежнее место',esc(place?.name || unit.place_name || 'Место не указано')),cardFact('Держатель','Получатель не указан'));
  if (kind === 'transit') {
    if (unit.holder_name) facts.push(cardFact('Перевозит',esc(unit.holder_name)));
    if (destination) facts.push(cardFact('Куда',esc(destination.name)));
  }
  if (unit.pending_transfer_id) facts.push(cardFact('Передача',esc(unit.pending_recipient_name ? 'Ожидает приёмки · ' + unit.pending_recipient_name : 'Ожидает приёмки')));
  return facts.join('');
}
function equipmentMoveFields(unit,places) {
  const kind = equipmentKind(unit,places);
  const current = unit.place_name || places.find(place => sameId(place.id,unit.warehouse_place_id))?.name || 'место не указано';
  const context = `<p class="warehouse-form-context"><strong>${esc(unit.name)}</strong><span>Сейчас — <span data-move-place>${esc(current)}</span></span></p>`;
  if (unit.transport_to_place_id) {
    const target = places.find(place => sameId(place.id,unit.transport_to_place_id));
    return context + `<p>Прибытие · ${esc(target?.name || 'Место назначения')}</p><input type="hidden" name="place_id" value="${esc(unit.transport_to_place_id)}">`;
  }
  const destinations = equipmentDestinations(unit,places);
  const to = selectField('Новое место','place_id',destinations,'','Выберите место');
  const employeeContext = `<fieldset class="warehouse-receipt-fields object-edit-wide" data-equipment-context hidden disabled>${objectContextField(places)}</fieldset>`;
  const holder = kind === 'employee' && places.find(place => sameId(place.id,unit.warehouse_place_id));
  const couriers = holder ? [holder] : recipients(places);
  const courier = selectField('Кто повезёт','courier_employee_id',couriers.map(row => ({id:row.employee_id,name:row.name})),holder?.employee_id || '','Выберите сотрудника');
  const transport = `<fieldset class="warehouse-receipt-fields object-edit-wide" data-equipment-transport hidden disabled><label><input type="checkbox" name="transport"> Отправить в путь</label><fieldset class="warehouse-receipt-fields" data-equipment-courier hidden disabled>${courier}</fieldset></fieldset>`;
  return context + to + employeeContext + transport + (kind === 'unknown' ? commentField(true) : '');
}
export function equipmentMoveInput(unit,fields) {
  return {...fields,equipment_id:unit.id,expected_place_id:unit.warehouse_place_id ?? null,...(fields.transport ? {transport:true} : {})};
}
export function issuePreview(data,itemId,sourceId,recipientId,value) {
  if (value.length > 40 || !/^\d+(?:\.\d{1,3})?$/.test(value)) return '';
  const recipient = recipients(data.places).find(row => sameId(row.id,recipientId));
  const balanceAt = placeId => data.balances.find(row => sameId(row.item_id,itemId) && sameId(row.place_id,placeId));
  const source = balanceAt(sourceId);
  if (!source || !recipient) return '';
  const issued = Math.round(Number(value) * 1000);
  const available = Math.round(Number(source.quantity) * 1000);
  const held = Math.round(Number(balanceAt(recipientId)?.quantity ?? 0) * 1000);
  if (issued <= 0 || issued > available || held + issued > 99_999_999_999_999) return '';
  const change = (before,after) => `${qty(before / 1000)} → ${qty(after / 1000)} ${esc(source.unit)}`;
  return '<h3 class="object-section-title">После выдачи</h3><dl class="warehouse-dialog-facts">'
    + cardFact('На базе',change(available,available - issued)) + cardFact(recipient.name,change(held,held + issued)) + '</dl>';
}
export function operationFields(key, data, id, place, destination) {
  if (key === 'receipt') return receiptFields(data);
  if (key === 'post' || key === 'dismiss') {
    const row = data.reviews.find(row => sameId(row.id, id));
    return `<p class="warehouse-form-context"><strong>${esc(row.name)}</strong>${esc(row.place_name)} · ${qty(row.requested_quantity)} ${esc(row.unit)}</p>` + commentField(key === 'dismiss');
  }
  const open = data.places.filter(row => !row.closed);
  if (key === 'move') {
    const row = data.equipment.find(row => sameId(row.id, id));
    return equipmentMoveFields(row,data.places);
  }
  if (key === 'cancel_handoff') {
    const unit = data.equipment.find(row => sameId(row.id,id));
    const holder = unit.holder_name || data.places.find(row => sameId(row.id,unit.warehouse_place_id))?.name;
    const target = unit.pending_recipient_name || 'Не указан';
    return `<p class="warehouse-form-context"><strong>${esc(unit.name)}</strong>После отмены техника останется у текущего держателя.</p><dl class="warehouse-dialog-facts object-edit-wide">${cardFact('Текущий держатель',esc(holder || 'Не указан'))}${cardFact('Ожидаемый получатель',esc(target))}</dl>`;
  }
  if (materialTransfer(key)) {
    const row = data.balances.find(row => sameId(row.item_id, id) && sameId(row.place_id, place));
    const location = key === 'return' ? '<p class="warehouse-form-context"><strong>Куда</strong> База</p>'
      : selectField('Сотрудник-получатель','to_place_id',recipients(open),'','Выберите сотрудника')
        + (key === 'issue' ? objectContextField(open,destination) : '');
    return `<p class="warehouse-form-context"><strong>${esc(row.name)}</strong><span>Откуда — ${esc(row.place_name)} · доступно <span data-transfer-stock>${qty(row.quantity)} ${esc(row.unit)}</span></span></p>`
      + location + quantityField(`Количество, ${esc(row.unit)}`,'quantity',{min:0.001,max:row.quantity}) + commentField(key === 'reconcile_holder')
      + (key === 'issue' ? '<div class="object-edit-wide" data-issue-preview role="status" hidden></div>' : '');
  }
  const item = selectField('Материал','item_id',data.items,id,'Выберите материал');
  if (key === 'threshold') {
    const base = open.find(row => row.kind === 'base');
    return item + `<input type="hidden" name="place_id" value="${esc(base.id)}"><p class="warehouse-form-context">Место хранения · База</p>`
      + quantityField('Минимальный остаток','minimum',{min:0});
  }
  return item + selectField('Где сверили остаток','to_place_id',open.filter(row => ['base','employee'].includes(row.kind)),place,'Выберите место')
    + '<p class="warehouse-form-context">Укажите разницу. Например, 5 добавит пять единиц, −5 убавит пять.</p>'
    + quantityField('Изменение остатка','quantity') + commentField(true);
}
function movementFeedback(key, result, data, input) {
  const movement = result.movement || result;
  const item = result.item || data.items.find(row => sameId(row.id, input.item_id));
  const balances = (result.balances || []).map(row => `${row.place_name} — ${qty(row.quantity)} ${item.unit}`);
  const change = { receipt:'Принято на базу', issue:'Выдано сотруднику', return:'Возвращено на базу', reconcile_holder:'Отнесено к комплекту сотрудника' }[key];
  const summary = `${change} ${qty(movement.quantity)} ${item.unit} · ${item.name}.`;
  return balances.length ? `${summary} Сейчас ${balances.join(', ')}.` : summary;
}
const submitLabels = {
  receipt: 'Принять на базу', issue: 'Выдать', return: 'Вернуть', reconcile_holder:'Подтвердить получателя', adjustment: 'Сохранить сверку',
  threshold: 'Сохранить минимум', move: 'Переместить', cancel_handoff:'Отменить передачу', post: 'Провести списание', dismiss: 'Закрыть с причиной',
};
const savedLabels = {
  threshold:'Минимум обновлён.', adjustment:'Остаток скорректирован.',
  cancel_handoff:'Передача отменена.',
  post:'Расход списан.', dismiss:'Расхождение закрыто без списания.',
};
function openOperation(panel, trigger, data, api, refresh, { replacing = false, keepLayer = false, onClose } = {}) {
  const {operation:key,id,place,destination} = trigger.dataset;
  const dialog = document.createElement('dialog');
  dialog.className = 'object-edit-dialog warehouse-dialog warehouse-operation-dialog';
  if (trigger.closest('.warehouse-material-drawer')) dialog.classList.add('warehouse-material-drawer');
  dialog.setAttribute('aria-labelledby','warehouse-dialog-title');
  let moveUnit = key === 'move' && data.equipment.find(row => sameId(row.id,id));
  const title = moveUnit ? equipmentMoveLabel(moveUnit,data.places) : labels[key];
  const submitLabel = moveUnit ? (moveUnit.transport_to_place_id ? title : 'Подтвердить') : submitLabels[key];
  dialog.innerHTML = `${warehousePopupHeader(title)}<form class="object-edit-form"><div class="object-edit-fields">${operationFields(key,data,id,place,destination)}<p role="alert"></p></div><footer class="object-edit-footer"><div class="form-actions"><button type="button" data-popup-dismiss>${key === 'cancel_handoff' ? 'Назад' : 'Отмена'}</button><button class="primary" type="submit">${submitLabel}</button></div></footer></form>`;
  const form = dialog.querySelector('form');
  const errorNotice = form.querySelector('[role="alert"]');
  let result;
  const restoreFocus = () => {
    if (!dialog.isConnected) return;
    dialog.remove();
    if (onClose) { onClose(result); return; }
    const target = trigger.isConnected ? trigger : [...panel.querySelectorAll('[data-operation]')].find(button =>
      button.dataset.operation === key && button.dataset.id === id && button.dataset.place === place
      && button.dataset.destination === destination)
      || (['move','cancel_handoff'].includes(key) && panel.querySelector('[data-open-equipment="' + CSS.escape(id) + '"]'))
      || (id && panel.querySelector('[data-storage-item="' + CSS.escape(id) + '"]:not([data-stock-shortage])'))
      || panel.querySelector('[data-retry], [data-reset-filters], [data-equipment-query], [data-stock-need], .stock-ledger-filter[aria-pressed="true"]')
      || panel.querySelector('[data-view][aria-pressed="true"]');
    const disclosure = target?.closest('details');
    if (disclosure) disclosure.open = true;
    target?.focus({preventScroll:trigger.isConnected && target === trigger});
  };
  let previous, commandId, saving = false;
  const closeDialog = () => popup.close(restoreFocus,{replacing:typeof keepLayer === 'function' ? keepLayer() : keepLayer});
  const popup = warehousePopup(dialog,{onDismiss:closeDialog,canDismiss:() => !saving});
  function updateIssuePreview() {
    const preview = form.querySelector('[data-issue-preview]');
    const html = issuePreview(data,id,place,form.elements.to_place_id.value,form.elements.quantity.value);
    preview.hidden = !html;
    preview.innerHTML = html;
  }
  if (key === 'issue') {
    form.elements.quantity.oninput = updateIssuePreview;
    form.elements.to_place_id.onchange = updateIssuePreview;
  }
  if (moveUnit && !moveUnit.transport_to_place_id) {
    const show = (selector,visible) => {
      const group = form.querySelector(selector);
      group.hidden = group.disabled = !visible;
    };
    form.onchange = () => {
      const kind = data.places.find(row => sameId(row.id,form.elements.place_id.value))?.kind;
      const canTravel = ['base','service'].includes(kind) && equipmentKind(moveUnit,data.places) !== 'unknown';
      show('[data-equipment-context]',kind === 'employee');
      show('[data-equipment-transport]',canTravel);
      show('[data-equipment-courier]',canTravel && form.elements.transport.checked);
    };
  }
  if (key === 'receipt') {
    form.onchange = event => {
      if (event.target.name !== 'material_mode') return;
      form.querySelectorAll('[data-receipt-mode]').forEach(group => {
        group.hidden = group.disabled = group.dataset.receiptMode !== event.target.value;
      });
    };
  }
  if (key === 'threshold') {
    const showMinimum = () => {
      const balance = data.balances.find(row => sameId(row.item_id, form.elements.item_id.value) && sameId(row.place_id, form.elements.place_id.value));
      form.elements.minimum.value = balance?.minimum ?? 0;
    };
    form.elements.item_id.onchange = form.elements.place_id.onchange = showMinimum;
    showMinimum();
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (saving || popup.closing || !form.reportValidity()) return;
    let input = Object.fromEntries(new FormData(form));
    let endpoint, method = 'POST';
    if (key === 'receipt') {
      endpoint = 'receipts';
      if (!input.item_id) {
        input.new_item = { name:input.name, unit:input.unit };
        delete input.name; delete input.unit;
      }
      delete input.material_mode;
    } else if (key === 'threshold') {
      endpoint = `items/${input.item_id}/thresholds`; delete input.item_id; method = 'PUT';
    } else if (key === 'move') {
      endpoint = 'equipment/movements'; input = equipmentMoveInput(moveUnit,input);
    } else if (key === 'cancel_handoff') {
      endpoint = `equipment-handoffs/${encodeURIComponent(place)}/cancel`;
    } else if (key === 'post' || key === 'dismiss') {
      endpoint = `reviews/${id}`; input.action = key;
    } else {
      endpoint = 'movements'; input.type = key;
      if (materialTransfer(key)) {
        input.item_id = id; input.from_place_id = place;
        if (key === 'return') input.to_place_id = data.places.find(row => row.kind === 'base').id;
      }
    }
    if (input.object_id === '') delete input.object_id;
    if (endpoint === 'receipts' || endpoint === 'movements' || endpoint === 'equipment/movements') {
      const fingerprint = JSON.stringify(input);
      if (fingerprint !== previous) { commandId = crypto.randomUUID(); previous = fingerprint; }
      input.command_id = commandId;
    }
    const submit = form.querySelector('[type="submit"]');
    const activeControls = [dialog.querySelector('.object-edit-close'),...form.elements].filter(control => !control.matches(':disabled') && control.tagName !== 'FIELDSET');
    submit.textContent = 'Сохраняем…';
    form.setAttribute('aria-busy','true');
    errorNotice.textContent = '';
    saving = true;
    for (const control of activeControls) control.disabled = true;
    try {
      result = await api(`/api/manager/warehouse/${endpoint}`,input,method);
      await refresh(true,{afterOperation:true});
      closeDialog();
      const feedback = panel.querySelector('[data-feedback]');
      if (feedback) feedback.textContent = key === 'move'
        ? result.pending_transfer_id ? 'Передача ожидает приёмки сотрудником.' : input.transport ? 'Перевозка началась.' : 'Место оборудования обновлено.'
        : savedLabels[key] || movementFeedback(key,result,data,input);
    } catch (error) {
      errorNotice.textContent = error.message;
      if (error.status === 409) {
        const updated = await refresh(true);
        if (updated && materialTransfer(key)) {
          const current = updated.balances.find(row => sameId(row.item_id,id) && sameId(row.place_id,place));
          const source = data.items.find(row => sameId(row.id,id));
          form.elements.quantity.max = current?.quantity ?? 0;
          form.querySelector('[data-transfer-stock]').textContent = `${qty(current?.quantity ?? 0)} ${source.unit}`;
          if (key !== 'return') {
            const target = form.elements.to_place_id;
            const selected = target.value;
            target.innerHTML = '<option value="">Выберите сотрудника</option>' + options(recipients(updated.places),selected);
          }
          if (key === 'issue') {
            data = updated;
            updateIssuePreview();
          }
        }
        if (updated && key === 'move') {
          const unit = updated.equipment.find(row => sameId(row.id,id));
          const target = form.elements.place_id;
          const selected = target.value;
          if (!unit || !canMoveEquipment(unit,updated.places) || !sameId(unit.warehouse_place_id,moveUnit.warehouse_place_id)
            || !sameId(unit.transport_to_place_id,moveUnit.transport_to_place_id)) {
            errorNotice.textContent += ' Закройте форму и сверьте новое состояние техники.';
            form.querySelector('[type="submit"]').dataset.stale = 'true';
          } else if (!unit.transport_to_place_id) {
            moveUnit = unit;
            target.innerHTML = '<option value="">Выберите место</option>' + options(equipmentDestinations(unit,updated.places),selected);
            form.onchange();
          }
          form.querySelector('[data-move-place]').textContent = unit?.place_name || 'место не указано';
        }
        if (updated && key === 'cancel_handoff') {
          const unit = updated.equipment.find(row => sameId(row.id,id));
          if (!sameId(unit?.pending_transfer_id,place)) submit.dataset.stale = 'true';
        }
      }
    } finally {
      submit.textContent = submitLabel;
      form.removeAttribute('aria-busy');
      saving = false;
      for (const control of activeControls) control.disabled = false;
      if (submit.dataset.stale) submit.disabled = true;
    }
  };
  panel.append(dialog);
  popup.open({replacing});
  form.querySelector('select:not(:disabled),input:not([type="radio"]):not(:disabled),textarea:not(:disabled)')?.focus({preventScroll:true});
}

const itemName = value => `<span class="warehouse-item-name">${esc(value)}</span>`;
const quantity = (value,unit='') => `<span class="warehouse-quantity">${qty(value)}${unit ? ` ${esc(unit)}` : ''}</span>`;
const rowActions = value => `<div class="warehouse-row-actions">${value}</div>`;
const tag = (value,tone) => `<span class="warehouse-tag" data-tone="${tone}">${esc(value)}</span>`;

function objectSectionList(rows, render, empty) {
  return rows.length
    ? `<ul class="object-warehouse-list">${rows.map(render).join('')}</ul>`
    : `<p class="object-warehouse-empty">${empty}</p>`;
}

function materialRow(item) {
  return `<li><strong>${esc(item.name)}</strong><span>${quantity(item.quantity, item.unit)}</span></li>`;
}

function equipmentRow(unit) {
  const numbers = [
    ['Инвентарный номер', unit.inventory_number],
    ['Серийный номер', unit.serial_number],
  ].filter(([, value]) => value);
  if (!numbers.length && unit.id != null) numbers.push(['Номер в системе', unit.id]);
  const identifiers = numbers.map(([label, value]) => `<div><dt>${label}</dt><dd>${esc(value)}</dd></div>`).join('');
  return `<li><div><strong>${esc(unit.name)}</strong>${unit.equipment_type ? `<small>${esc(unit.equipment_type)}</small>` : ''}</div>
    <div>${identifiers ? `<dl>${identifiers}</dl>` : ''}${unit.in_transit ? '<small>В пути</small>' : ''}</div></li>`;
}

function objectWarehouseSummary({ equipment = [], consumptions, work_equipment }) {
  const spent = Array.isArray(consumptions)
    ? `<section class="object-warehouse-section"><h3>Израсходовано</h3>${objectSectionList(consumptions, materialRow, 'Проведённого расхода пока нет.')}</section>` : '';
  const empty = 'Техника в отчётах пока не указана.';
  let machines;
  if (Array.isArray(work_equipment)) {
    machines = work_equipment.map(work => `<section class="object-work-equipment"><h4>${esc(work.work_name)}</h4>
      ${objectSectionList(work.equipment, equipmentRow, 'Техника не указана.')}</section>`).join('') || `<p class="object-warehouse-empty">${empty}</p>`;
  } else {
    machines = objectSectionList(equipment, equipmentRow, empty);
  }
  return spent + `<section class="object-warehouse-section"><h3>Чем работали</h3>${machines}</section>`;
}

const participantStates = { assigned: 'Назначен', arrived: 'Прибыл', departed: 'Убыл' };

function objectParticipants({ date, employees }) {
  const when = `<p class="object-participant-date">На <time datetime="${esc(date)}">${day(date)}</time></p>`;
  if (!employees.length) return when + '<p class="object-warehouse-empty">На эту дату сотрудников нет.</p>';
  const people = employees.map(person => {
    const heading = `<strong>${esc(person.name)}</strong> <span class="object-participant-status">${esc(participantStates[person.status])}</span>`;
    const items = Array.isArray(person.items)
      ? `<h3>Расходники</h3>${objectSectionList(person.items, materialRow, 'За сотрудником нет расходников.')}` : '';
    const equipment = Array.isArray(person.equipment)
      ? `<h3>Оборудование</h3>${objectSectionList(person.equipment, equipmentRow, 'За сотрудником нет оборудования.')}` : '';
    return `<li>${items || equipment
      ? `<details><summary>${heading}</summary><div class="object-participant-kit">${items}${equipment}</div></details>`
      : `<div class="object-participant-heading">${heading}</div>`}</li>`;
  });
  return when + `<ul class="object-participants-list">${people.join('')}</ul>`;
}

function bindObjectWarehouse(root, { objectId, objectName, onSupply, api }) {
  const participants = root.querySelector('[data-object-participants]');
  const expenses = root.querySelector('[data-object-warehouse]');
  const requests = root.querySelector('[data-list-object-supply]');
  const create = root.querySelector('[data-create-object-supply]');
  participants?.addEventListener('click', () => open(participants, 'Сотрудники', 'participants', objectParticipants));
  expenses?.addEventListener('click', () => open(expenses, 'Расходы по объекту', 'warehouse', objectWarehouseSummary));
  if (onSupply) {
    requests?.addEventListener('click', () => open(requests, 'Заявки на доставку'));
    create?.addEventListener('click', () => open(create, 'Заявки на доставку'));
  }

  function open(trigger, title, endpoint, render) {
    if (root.querySelector('dialog[open]')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'object-edit-dialog warehouse-dialog object-warehouse-dialog';
    dialog.setAttribute('aria-labelledby', 'object-warehouse-title');
    dialog.innerHTML = warehousePopupHeader(title, objectName, 'object-warehouse-title')
      + `<div class="object-edit-fields warehouse-detail-body"><div ${endpoint ? 'data-object-warehouse-state' : 'data-object-supply'}></div></div>`;
    const body = dialog.querySelector('.warehouse-detail-body > div');
    const heading = dialog.querySelector('h2');
    const popup = warehousePopup(dialog, {
      canDismiss: () => !dialog.querySelector('[data-supply-saving]'),
      onDismiss: () => popup.close(() => {
        dialog.remove();
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      }),
    });
    async function load() {
      heading.focus({ preventScroll: true });
      body.innerHTML = '<p class="object-warehouse-empty" role="status">Загружаем данные…</p>';
      try {
        const data = await api(`/api/manager/objects/${encodeURIComponent(objectId)}/${endpoint}`, undefined, 'GET');
        if (dialog.isConnected && !popup.closing) body.innerHTML = render(data);
      } catch (error) {
        if (!dialog.isConnected || popup.closing) return;
        showErrorMessage(body, error.message, {
          className: 'object-warehouse-empty',
          retryLabel: (!error.status || error.status >= 500) && 'Повторить загрузку',
          onRetry: load,
        });
      }
    }
    root.append(dialog);
    popup.open();
    if (endpoint) void load();
    else {
      heading.focus({ preventScroll: true });
      onSupply(body, trigger === create);
    }
  }
}
const statusTone = status => ({ pending:'warning', posted:'success', dismissed:'neutral' })[status] || 'neutral';
function stateBox(title, help = '', controls = '', role = '', level = 'h3') {
  const kind = role === 'alert' ? 'alert' : role === 'status' ? 'clock' : 'box';
  return `<div class="warehouse-state"${role ? ` role="${role}"` : ''}><span class="warehouse-state-icon">${warehouseIcon(kind)}</span><${level}>${title}</${level}>${help ? `<p>${help}</p>` : ''}${controls}</div>`;
}
function panelState(title,help='',controls='',role='') {
  return `<section class="warehouse-panel">${stateBox(title,help,controls,role,'h2')}</section>`;
}
function section(title, body, controls = '') {
  return `<section class="warehouse-panel"><header class="warehouse-panel-head"><h2>${title}</h2>${controls}</header>${body}</section>`;
}
function table(columns, rows, empty, caption, help = '', controls = '') {
  if (!rows.length) return stateBox(empty,help,controls);
  return `<div class="warehouse-table-wrap"><table class="warehouse-table"><caption class="objects-sr">${caption}</caption><thead><tr>${columns.map(column => `<th scope="col">${column}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map((cell,index) => `<td data-label="${columns[index]}">${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function options(rows, selected = '') {
  return rows.map(row => `<option value="${esc(row.id)}"${sameId(row.id,selected) ? ' selected' : ''}>${esc(row.name)}${row.closed ? ' (закрыт)' : ''}</option>`).join('');
}
const objectPlural = new Intl.PluralRules('ru');
function objectCount(count) {
  const noun = {one:'объект',few:'объекта',many:'объектов'}[objectPlural.select(count)] || 'объектов';
  return count + ' ' + noun;
}
function summedQuantity(rows) {
  // PostgreSQL stores quantities with three decimal places. Sum integer thousandths before formatting.
  let total = 0n;
  for (const row of rows) {
    const [whole, fraction = ''] = String(row.quantity).split('.');
    total += BigInt(whole + fraction.padEnd(3,'0'));
  }
  const fraction = (total % 1000n).toString().padStart(3,'0').replace(/0+$/,'');
  return (total / 1000n).toLocaleString('ru-RU') + (fraction ? ',' + fraction : '');
}
function totalQuantity(rows, unit) {
  return `<span class="warehouse-quantity">${summedQuantity(rows)} ${esc(unit)}</span>`;
}
function stockHolders(rows, places) {
  return rows.filter(row => Number(row.quantity) > 0 && places.get(String(row.place_id))?.kind === 'employee');
}
function holderBreakdown(rows, unit) {
  const people = [...rows].sort((a,b) => Number(b.quantity) - Number(a.quantity));
  const names = people.slice(0,2).map(row => `<small class="stock-ledger-meta">${esc(row.place_name)} · ${qty(row.quantity)} ${esc(unit)}</small>`);
  if (people.length > 2) names.push(`<small class="stock-ledger-meta">Ещё сотрудников: ${people.length - 2}</small>`);
  return names.join('');
}
function belowLegacyMinimum(row, places) {
  const place = places.get(String(row.place_id));
  return place?.kind === 'object' && !place.closed && Number(row.quantity) < Number(row.minimum);
}
function quantityToMinimum(row) {
  return Math.max(0,Math.round(Number(row.minimum) * 1000) - Math.round(Number(row.quantity) * 1000)) / 1000;
}
function needsPurchase(row,places) {
  return places.get(String(row.place_id))?.kind === 'base' && quantityToMinimum(row) > 0;
}
function purchaseGap(base) {
  return 'До минимума ' + qty(quantityToMinimum(base)) + ' ' + esc(base.unit);
}
function placeCards(rows, places, manage, canIssue, shortages) {
  if (!rows.length) return '<p class="field-note">Остатков по местам пока нет.</p>';
  return rows.map(row => {
    const place = places.get(String(row.place_id));
    const low = belowLegacyMinimum(row,places);
    const status = low && !shortages ? tag('Ниже прежнего минимума','neutral')
      : needsPurchase(row,places) ? tag('Нужна закупка','warning') : place?.closed ? tag('Объект закрыт','neutral') : '';
    const facts = cardFact('В наличии',quantity(row.quantity,row.unit))
      + (place?.kind === 'base' ? cardFact('Минимум',quantity(row.minimum,row.unit)) : '')
      + (place?.kind === 'object' && Number(row.minimum) > 0 ? cardFact('Прежний минимум',quantity(row.minimum,row.unit)) : '')
      + (low || needsPurchase(row,places) ? cardFact('До минимума',quantity(quantityToMinimum(row),row.unit)) : '');
    let actions = '';
    if (manage) {
      const send = Number(row.quantity) > 0 && place?.kind === 'base' && canIssue ? action('issue',row.item_id,row.place_id) : '';
      const back = Number(row.quantity) > 0 && place?.kind === 'employee' ? action('return',row.item_id,row.place_id) : '';
      const reconcile = Number(row.quantity) > 0 && place?.kind === 'object' && canIssue ? action('reconcile_holder',row.item_id,row.place_id) : '';
      const minimum = place?.kind === 'base' ? action('threshold',row.item_id,row.place_id) : '';
      actions = send + back + reconcile + minimum;
    }
    const name = place?.kind === 'base' ? 'На базе' : place?.kind === 'object' ? row.place_name + ' · Получатель не указан' : row.place_name;
    return `<section class="object-panel warehouse-place-card"><header class="warehouse-place-head"><h3 class="object-section-title">${esc(name)}</h3>${status}</header><dl class="warehouse-dialog-facts">${facts}</dl>${actions ? `<div class="warehouse-place-actions">${actions}</div>` : ''}</section>`;
  }).join('');
}
function stockDetails(data, item, place, shortages, manage) {
  const places = new Map(data.places.map(row => [String(row.id),row]));
  const balances = data.balances.filter(row => sameId(row.item_id,item.id));
  const basePlace = data.places.find(row => row.kind === 'base');
  if (basePlace && !balances.some(row => sameId(row.place_id,basePlace.id))) {
    balances.unshift({item_id:item.id,place_id:basePlace.id,place_name:basePlace.name,unit:item.unit,quantity:0,minimum:0});
  }
  const selected = balances.filter(row => (!place || sameId(row.place_id,place)) && (!shortages || belowLegacyMinimum(row,places)));
  if (shortages && !selected.length) return '';
  const transit = !shortages && item.in_transit != null
    ? `<section class="object-panel warehouse-place-card"><dl class="warehouse-dialog-facts">${cardFact('В пути',quantity(item.in_transit,item.unit))}</dl></section>` : '';
  return placeCards(selected,places,manage,recipients(data.places).length > 0,shortages) + transit;
}
const cardFact = (label, value) => `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
function warehouseCard({name, attributes, facts, description = '', actions = ''}) {
  return `<li><article class="objects-card warehouse-card"><div class="objects-card-head"><span class="objects-card-icon">${warehouseIcon('box')}</span><div><h3><button type="button" class="warehouse-card-open" aria-haspopup="dialog" ${attributes}>${esc(name)}</button></h3>${description ? `<span class="objects-card-subtitle">${esc(description)}</span>` : ''}</div></div><dl class="objects-card-facts">${facts}</dl>${actions ? `<footer class="warehouse-card-actions">${actions}</footer>` : ''}</article></li>`;
}
function materialCard(item, balances, places, place, manage, canIssue) {
  const base = balances.find(row => places.get(String(row.place_id))?.kind === 'base');
  const objects = balances.filter(row => places.get(String(row.place_id))?.kind === 'object' && Number(row.quantity) > 0);
  const employees = stockHolders(balances,places);
  const local = place && balances.find(row => sameId(row.place_id,place));
  const localKind = local && places.get(String(local.place_id))?.kind;
  const visible = local ? [local] : balances;
  const low = local && belowLegacyMinimum(local,places);
  const id = esc(item.id);
  const label = 'Ниже прежнего минимума';
  const shortage = low ? `<button type="button" class="warehouse-shortage-toggle" data-storage-item="${id}" data-stock-shortage aria-haspopup="dialog" aria-label="${label} · ${esc(item.name)}">${label}</button>` : '';
  const purchase = visible.some(row => needsPurchase(row,places))
    ? tag('Нужна закупка','warning') + `<small>${purchaseGap(base)}</small>` : '';
  const facts = local
    ? cardFact(local.place_name,quantity(local.quantity,item.unit))
      + cardFact(stockReferenceLabel(localKind),quantity(localKind === 'employee' ? base?.quantity ?? 0 : local.minimum,item.unit))
      + (localKind === 'object' ? cardFact('Получатель','Не указан') : '')
    : cardFact('На базе',quantity(base?.quantity ?? 0,item.unit)) + cardFact('У сотрудников',totalQuantity(employees,item.unit) + holderBreakdown(employees,item.unit))
      + (Number(item.in_transit) > 0 ? cardFact('В пути',quantity(item.in_transit,item.unit)) : '')
      + (objects.length ? cardFact('Получатель не указан',totalQuantity(objects,item.unit) + ` <small>${objectCount(objects.length)}</small>`) : '');
  const source = local || base;
  const key = source && transferFrom(places.get(String(source.place_id))?.kind,canIssue);
  const transfer = manage && Number(source?.quantity) > 0 && key
    ? action(key,item.id,source.place_id,'warehouse-transfer',item.name) : '';
  return warehouseCard({name:item.name,attributes:`data-storage-item="${id}"`,facts,actions:transfer + purchase + supplyNeedAction(item,localKind) + shortage});
}
function supplyNeedAction(item,placeKind) {
  if (!(Number(item.requested_remaining) > 0)) return '';
  const scope = ['employee','object'].includes(placeKind) ? 'по всем заявкам' : 'по заявкам';
  return `<button type="button" class="stock-ledger-action" data-open-stock-supply aria-label="Заявки снабжения · ${esc(item.name)}">К отправке ${scope} · ${qty(item.requested_remaining)} ${esc(item.unit)}</button>`;
}
function transferFrom(kind, canIssue) {
  if (kind === 'employee') return 'return';
  return canIssue ? {base:'issue',object:'reconcile_holder'}[kind] : '';
}
function stockReferenceLabel(kind) {
  return {employee:'На базе',base:'Минимум',object:'Прежний минимум'}[kind] || 'У сотрудников';
}
function materialGroups(data, query) {
  const groups = new Map(data.items.filter(item => item.name.toLocaleLowerCase('ru').includes(query))
    .map(item => [String(item.id),{item,rows:[]}]));
  for (const row of data.balances) {
    groups.get(String(row.item_id))?.rows.push(row);
  }
  return groups.values();
}
function stockCards(data, state, manage) {
  const query = state.query.trim().toLocaleLowerCase('ru');
  const places = new Map(data.places.map(place => [String(place.id),place]));
  const visible = [...materialGroups(data,query)].filter(({item,rows}) => {
    const matching = state.place ? rows.filter(row => sameId(row.place_id,state.place)) : rows;
    if (state.need === 'purchase') return matching.some(row => needsPurchase(row,places));
    if (state.need === 'replenishment') return (!state.place || matching.length > 0) && Number(item.requested_remaining) > 0;
    return !state.place || matching.length > 0;
  });
  const count = data.items.length ? `<p class="warehouse-result-count" role="status">Материалов: ${visible.length}</p>` : '';
  const canIssue = recipients(data.places).length > 0;
  if (visible.length) {
    const grid = entries => `<ul class="objects-grid warehouse-grid">${entries.map(({item,rows}) => materialCard(item,rows,places,state.place,manage,canIssue)).join('')}</ul>`;
    if (!state.place && !state.need && !query) {
      const issued = [], other = [];
      for (const entry of visible) (stockHolders(entry.rows,places).length ? issued : other).push(entry);
      if (issued.length && other.length) return count
        + `<section><h2 class="object-section-title">Выдано сотрудникам</h2>${grid(issued)}</section>`
        + `<section><h2 class="object-section-title">Остальные материалы</h2>${grid(other)}</section>`;
    }
    return count + grid(visible);
  }
  const filtered = Boolean(query || state.place || state.need);
  const help = filtered ? 'Попробуйте другое название или измените фильтры.'
    : manage ? 'Нажмите «Принять на базу», чтобы внести первое поступление.' : 'Здесь появятся материалы после поступления на базу.';
  return count + stateBox(filtered ? 'Ничего не найдено' : 'Материалов пока нет',help,filtered ? '<button type="button" data-reset-filters>Сбросить фильтры</button>' : '');
}
function stockLedgerData(data, state) {
  const query = state.query.trim().toLocaleLowerCase('ru');
  const places = new Map(data.places.map(place => [String(place.id),place]));
  const counts = {all:0,purchase:0,replenishment:0};
  const urgent = [], regular = [];
  for (const {item,rows} of materialGroups(data,query)) {
    const local = state.place && rows.find(row => sameId(row.place_id,state.place));
    if (state.place && !local) continue;
    const visible = local ? [local] : rows;
    const purchase = visible.some(row => needsPurchase(row,places));
    const legacyShortage = local && belowLegacyMinimum(local,places);
    const requested = Number(item.requested_remaining) > 0;
    counts.all++;
    if (purchase) counts.purchase++;
    if (requested) counts.replenishment++;
    if ((state.need === 'purchase' && !purchase) || (state.need === 'replenishment' && !requested)) continue;
    (purchase || requested ? urgent : regular).push({item,rows,local,purchase,legacyShortage});
  }
  return {
    rows:urgent.concat(regular), counts, places, hasItems:data.items.length > 0,
    canIssue:recipients(data.places).length > 0,
  };
}
function stockLedgerRow({item,rows,local,purchase,legacyShortage}, ledger, manage) {
  const kindOf = row => ledger.places.get(String(row.place_id))?.kind;
  const base = rows.find(row => kindOf(row) === 'base');
  const objects = rows.filter(row => kindOf(row) === 'object' && Number(row.quantity) > 0);
  const employees = stockHolders(rows,ledger.places);
  const source = local || base;
  const subject = item.name;
  const id = esc(item.id);
  const actions = [];
  if (purchase) actions.push(`<span class="stock-ledger-signal" data-kind="purchase">Нужна закупка</span><small class="stock-ledger-meta">${purchaseGap(base)}</small>`);
  if (Number(item.requested_remaining) > 0) actions.push(supplyNeedAction(item,local && kindOf(local)));
  if (legacyShortage) {
    const label = 'Ниже прежнего минимума';
    actions.push(`<button type="button" class="stock-ledger-action" data-storage-item="${id}" data-stock-shortage aria-haspopup="dialog" aria-label="${esc(label)} · ${esc(subject)}">${esc(label)}</button>`);
  }
  if (manage && Number(source?.quantity) > 0) {
    const transfer = transferFrom(kindOf(source),ledger.canIssue);
    if (transfer) actions.push(action(transfer,item.id,source.place_id,'stock-ledger-action',subject,{kind:'transfer'}));
  }
  const measure = value => `<span class="stock-ledger-quantity">${value} <small class="stock-ledger-unit">${esc(item.unit)}</small></span>`;
  const baseTitle = local ? 'В наличии' : 'На базе';
  const siteTitle = stockReferenceLabel(local && kindOf(local));
  const balance = local ? local.quantity : base?.quantity ?? 0;
  const sites = local ? measure(qty(kindOf(local) === 'employee' ? base?.quantity ?? 0 : local.minimum)) + (kindOf(local) === 'object' ? '<small class="stock-ledger-meta">Получатель не указан</small>' : '')
    : measure(summedQuantity(employees)) + holderBreakdown(employees,item.unit)
      + (Number(item.in_transit) > 0 ? `<small class="stock-ledger-meta">В пути · ${qty(item.in_transit)} ${esc(item.unit)}</small>` : '')
      + (objects.length ? `<small class="stock-ledger-meta">Получатель не указан · ${summedQuantity(objects)} ${esc(item.unit)}</small>` : '');
  return `<tr class="stock-ledger-row" data-need="${purchase ? 'purchase' : Number(item.requested_remaining) > 0 ? 'replenishment' : 'none'}">
    <th scope="row" class="stock-ledger-material"><button type="button" class="stock-ledger-name" data-storage-item="${id}" aria-haspopup="dialog">${esc(item.name)}</button></th>
    <td class="stock-ledger-base" data-label="${baseTitle}">${measure(qty(balance))}</td>
    <td class="stock-ledger-objects" data-label="${siteTitle}">${sites}</td>
    <td class="stock-ledger-actions" data-label="Потребность и действия"><div class="stock-ledger-action-list">${actions.join('') || '—'}</div></td>
  </tr>`;
}
function stockLedgerResults(ledger,state,manage) {
  if (!ledger.hasItems) {
    const help = manage ? 'Нажмите «Принять на базу», чтобы внести первое поступление.' : 'Здесь появятся материалы после поступления на базу.';
    return `<div class="stock-ledger-empty"><h3>Материалов пока нет</h3><p>${help}</p></div>`;
  }
  if (!ledger.rows.length) {
    return '<div class="stock-ledger-empty"><h3>Ничего не найдено</h3><p>Попробуйте другое название или измените фильтры.</p><button type="button" data-reset-filters>Сбросить фильтры</button></div>';
  }
  const limit = state.ledgerLimit ?? stockLedgerBatchSize;
  const rows = ledger.rows.slice(0,limit).map(row => stockLedgerRow(row,ledger,manage));
  const next = ledger.rows.length > limit ? `<button type="button" class="stock-ledger-next" data-ledger-more>Показать ещё ${Math.min(stockLedgerBatchSize,ledger.rows.length - limit)}</button>` : '';
  const selectedPlace = ledger.places.get(String(state.place));
  const placeName = selectedPlace?.name;
  return `<div class="stock-ledger-scroll"><table class="stock-ledger-table"><caption class="objects-sr">Остатки материалов${placeName ? ' · ' + esc(placeName) : ''}</caption>
    <thead><tr><th scope="col">Материал</th><th scope="col">${state.place ? 'В наличии' : 'На базе'}</th>
      <th scope="col">${stockReferenceLabel(selectedPlace?.kind)}</th><th scope="col">Потребность и действия</th></tr></thead>
    <tbody>${rows.join('')}</tbody></table></div>${next}`;
}
function stockLedgerPanel(data,state,manage,search,place) {
  const ledger = stockLedgerData(data,state);
  const filters = stockNeeds.map(({id,name}) => {
    const value = id || 'all';
    const icon = {all:'box',purchase:'receipt',replenishment:'issue'}[value];
    return `<button type="button" class="stock-ledger-filter" data-need="${value}" aria-pressed="${(state.need || '') === id}">${id ? name : 'Все'} <span class="stock-ledger-count">${ledger.counts[value]}</span>${warehouseIcon(icon)}</button>`;
  }).join('');
  const more = manage && ledger.hasItems ? `<details class="stock-ledger-more"><summary>Ещё</summary><div>${action('adjustment')}${action('threshold')}</div></details>` : '';
  return `<section class="warehouse-stock-pilot"><header class="stock-ledger-head"><h2>Остатки материалов</h2>${more}</header>
    <div class="stock-ledger-filters" role="group" aria-label="Потребность">${filters}</div>
    <div class="stock-ledger-toolbar">${search}${place}</div>
    <p class="objects-sr" role="status" data-ledger-status>Материалов: ${ledger.rows.length}</p>
    <div data-stock>${stockLedgerResults(ledger,state,manage)}</div></section>`;
}
function equipmentCards(data,state,manage,canManageEquipment = false) {
  const query = state.equipmentQuery.trim().toLocaleLowerCase('ru');
  const units = data.equipment.filter(unit => [unit.name,unit.equipment_type,unit.inventory_number,unit.serial_number]
    .some(value => String(value ?? '').toLocaleLowerCase('ru').includes(query)));
  if (!units.length) return stateBox(query ? 'Ничего не найдено' : 'Оборудования пока нет',
    query ? 'Попробуйте другое название или номер.' : canManageEquipment ? 'Добавьте единицу и укажите её текущее место.' : 'Здесь появится оборудование, внесённое в реестр.',
    query ? '<button type="button" data-reset-equipment>Сбросить поиск</button>' : '');
  const groups = new Map(Object.keys(equipmentGroups).map(kind => [kind,[]]));
  for (const unit of units) {
    const kind = equipmentKind(unit,data.places);
    const facts = equipmentLocationFacts(unit,data.places,{grouped:true}) + cardFact('Инвентарный номер',esc(unit.inventory_number || 'Не указан'))
      + (unit.serial_number ? cardFact('Серийный номер',esc(unit.serial_number)) : '');
    groups.get(kind).push(warehouseCard({
      name:unit.name, attributes:`data-open-equipment="${esc(unit.id)}"`,description:unit.equipment_type,facts,
      actions:manage ? equipmentAction(unit,data.places) : '',
    }));
  }
  const sections = [...groups].filter(([,cards]) => cards.length).map(([kind,cards]) =>
    `<section class="warehouse-equipment-group" style="--equipment-count: ${cards.length}"><header><h3>${equipmentGroups[kind]}</h3><span>${cards.length} ед.</span></header><ul class="objects-grid warehouse-equipment-units">${cards.join('')}</ul></section>`);
  return `<p class="warehouse-result-count" role="status">Единиц техники: ${units.length}</p><div class="warehouse-equipment-groups">${sections.join('')}</div>`;
}
function warehouseEquipmentHistory(movements) {
  if (!movements?.length) return '';
  const rows = movements.slice(0,5).map(row => {
    const date = new Date(row.created_at).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short'});
    const context = [row.actor_login,row.destination_object_name,row.reason].filter(Boolean);
    return `<li><time datetime="${esc(row.created_at)}">${esc(date)}</time><strong>${row.from_place_name ? `${esc(row.from_place_name)} → ` : ''}${esc(row.to_place_name)}</strong>${context.length ? `<small>${context.map(esc).join(' · ')}</small>` : ''}</li>`;
  });
  return `<section class="object-panel object-edit-wide"><h3 class="object-section-title">Последние перемещения</h3><ul class="warehouse-passport-history">${rows.join('')}</ul></section>`;
}
function journalBalanceLine(place, kind, after, delta, unit, role) {
  if (!place) return '';
  if (after == null) return `<span>${role}: ${esc(place)}</span>`;
  // The database stores quantities to three decimal places within the safe integer range in thousandths.
  const before = (Math.round(Number(after) * 1000) - Math.round(delta * 1000)) / 1000;
  const label = kind === 'base' ? 'На базе' : esc(place);
  return `<span><span class="objects-sr">${role}, остаток до и после: </span>${label} ${qty(before)} → ${qty(after)} ${esc(unit)}</span>`;
}

function journalRoute(row) {
  const {type,quantity,unit,from_place_name:from,to_place_name:to} = row;
  const sourceRole = type === 'report_consumption' ? 'Место расхода' : 'Откуда';
  const destinationRole = type === 'adjustment' ? 'Место сверки' : 'Куда';
  if (quantity != null && (row.from_balance_after != null || row.to_balance_after != null)) {
    const source = journalBalanceLine(from,row.from_place_kind,row.from_balance_after,-Number(quantity),unit,sourceRole);
    const destination = journalBalanceLine(to,row.to_place_kind,row.to_balance_after,Number(quantity),unit,destinationRole);
    return `<span class="warehouse-journal-balances">${source}${destination}</span>`;
  }
  if (from && to) return `<span><span class="objects-sr">Откуда: </span>${esc(from)}</span><span class="objects-sr"> → </span>${warehouseIcon('arrow')}<span><span class="objects-sr">Куда: </span>${esc(to)}</span>`;
  const role = to ? destinationRole : sourceRole;
  return from || to ? `<span><span class="warehouse-journal-place-role">${role}: </span>${esc(from || to)}</span>` : '<span>Место не указано</span>';
}

const journalDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',year:'numeric'});
const journalTime = new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit'});
const journalDateTime = new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'medium'});

function journalEntry(row, date, enterIndex) {
  const {type} = row;
  const equipment = type === 'equipment';
  const kind = equipment ? supplyMovements[row.supply_type] || (row.from_place_name ? 'Перемещение техники' : 'Первичная привязка')
    : movementLabels[type] || (type === 'report_consumption' ? labels[type] : 'Складская операция');
  const amount = Number(row.quantity);
  const sign = (type === 'receipt' || type === 'adjustment') && amount > 0 ? '+'
    : (type === 'report_consumption' || type === 'adjustment' && amount < 0) && amount !== 0 ? '−' : '';
  const measure = equipment ? row.inventory_number ? `Инв. № ${esc(row.inventory_number)}` : ''
    : row.quantity != null && Number.isFinite(amount) ? `${sign}${qty(sign ? Math.abs(amount) : amount)}${row.unit ? ` ${esc(row.unit)}` : ''}` : '';
  const logged = date ? `<time datetime="${esc(row.created_at)}">${journalTime.format(date)}</time>` : '<span>—</span>';
  const equipmentReturn = equipment && row.supply_type === 'supply_return';
  const comment = equipment ? row.reason : row.comment;
  const fact = (label,value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;
  const facts = fact('Проведено',date ? esc(journalDateTime.format(date)) : 'Дата не указана')
    + fact('Исполнитель',esc(row.actor_login || 'Не указан'))
    + (row.object_name ? fact(type === 'report_consumption' ? 'Объект работы' : 'Объект назначения',esc(row.object_name)) : '')
    + ((row.to_place_kind === 'object' && ['issue','supply_delivery'].includes(type)) || (row.from_place_kind === 'object' && type === 'report_consumption') ? fact('Получатель','Не указан') : '')
    + (row.work_date ? fact('Дата смены',day(row.work_date)) : '')
    + (comment ? `<div class="warehouse-journal-comment"><dt>${equipmentReturn ? 'Причина возврата' : 'Комментарий'}</dt><dd>${esc(comment)}</dd></div>` : '');
  const entry = enterIndex == null ? '' : ` data-journal-enter="${enterIndex}"`;
  const key = row.id == null ? '' : ` data-journal-key="${esc(type)}:${esc(row.id)}"`;
  return `<li${entry}><details class="warehouse-journal-entry"${key}><summary><span class="warehouse-journal-stamp"><span class="warehouse-journal-icon" data-kind="${esc(type)}">${warehouseIcon(supplyMovements[type] ? 'box' : journalFilters[type] && type !== 'all' ? type : 'box')}</span>${logged}</span><span class="warehouse-journal-main"><span class="warehouse-journal-name">${esc(row.name || 'Без названия')}</span><span class="warehouse-journal-route">${journalRoute(row)}</span></span><span class="warehouse-journal-meta">${measure ? `<span class="warehouse-journal-amount">${measure}</span>` : ''}<span class="warehouse-journal-kind">${esc(kind)}</span></span><span class="warehouse-journal-chevron">${warehouseIcon('chevron')}</span></summary><dl class="warehouse-journal-facts">${facts}</dl></details></li>`;
}

function journalRows(data, filter) {
  const rows = [...(data.movements || []), ...(data.equipment_movements || []).map(row => ({...row,type:'equipment'}))];
  return filter === 'all' ? rows : rows.filter(row => row.type === filter || row.supply_type === filter);
}

function journalResults(data, filter = 'all', enter = false, rows = journalRows(data,filter)) {
  const visible = rows
    .map(row => {
      const value = row.created_at ? new Date(row.created_at) : null;
      return {row, date:value && Number.isFinite(value.getTime()) ? value : null};
    }).sort((left,right) => (right.date?.getTime() ?? -Infinity) - (left.date?.getTime() ?? -Infinity));
  if (!visible.length) return (data.movements?.length || data.equipment_movements?.length)
    ? stateBox('Нет движений этого типа','Выберите другой вид операции или вернитесь ко всему журналу.','<button type="button" data-reset-journal>Показать все операции</button>')
    : stateBox('Движений пока нет','Здесь появятся проведённые операции с материалами и оборудованием.');
  const groups = new Map();
  const dateKey = date => date ? `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}` : '';
  const today = new Date();
  const yesterday = new Date(today.getFullYear(),today.getMonth(),today.getDate()-1);
  visible.forEach(({row,date},index) => {
    const key = dateKey(date);
    if (!groups.has(key)) {
      const relative = key === dateKey(today) ? 'Сегодня, ' : key === dateKey(yesterday) ? 'Вчера, ' : '';
      groups.set(key,{title:date ? `<time datetime="${key}">${relative}${journalDate.format(date)}</time>` : 'Дата не указана',entries:[]});
    }
    groups.get(key).entries.push(journalEntry(row,date,enter && index < 6 ? index : null));
  });
  return [...groups.values()].map(({title,entries}) => `<div class="warehouse-journal-day"><h3>${title}</h3><ul class="warehouse-journal-list">${entries.join('')}</ul></div>`).join('');
}

export function warehouseContent(data, state, { manage, canManageEquipment, enterJournal }) {
  const searchControl = (attribute,label,placeholder,value, extraClass = '') => `<label class="objects-search${extraClass}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg><span class="objects-sr">${label}</span><input ${attribute} type="search" placeholder="${placeholder}" value="${esc(value)}"></label>`;
  if (state.view === 'stock') {
    const search = searchControl('data-query','Поиск материала','Найти материал…',state.query,state.stockPilot ? ' stock-ledger-search' : '');
    const occupied = new Set(data.balances.filter(b => Number(b.quantity) > 0 || Number(b.minimum) > 0).map(b => String(b.place_id)));
    const places = data.places.filter(p => p.kind !== 'service' && (p.kind === 'base' || occupied.has(String(p.id)) || sameId(p.id,state.place)));
    const place = `<label class="objects-order${state.stockPilot ? ' stock-ledger-place' : ''}"><span class="objects-sr">Место хранения</span><select data-place-filter><option value="">Все места</option>${options(places,state.place)}</select></label>`;
    if (state.stockPilot) return stockLedgerPanel(data,state,manage,search,place);
    const need = `<label class="objects-order warehouse-need-filter"><span class="objects-sr">Потребность</span><select data-stock-need>${options(stockNeeds,state.need)}</select></label>`;
    const actions = manage ? `<details class="warehouse-more"><summary>Ещё</summary><div>${action('adjustment')}${action('threshold')}</div></details>` : '';
    const toolbar = data.items.length ? `<div class="warehouse-toolbar warehouse-material-filters">${search}${place}${need}${actions}</div>` : '';
    return section('Остатки материалов',toolbar + `<div data-stock>${stockCards(data,state,manage)}</div>`);
  }
  if (state.view === 'equipment') {
    const toolbar = data.equipment.length ? `<div class="warehouse-toolbar">${searchControl('data-equipment-query','Поиск оборудования','Название или номер…',state.equipmentQuery)}</div>` : '';
    return section('Оборудование',toolbar + `<div data-equipment-results>${equipmentCards(data,state,manage,canManageEquipment)}</div>`);
  }
  if (state.view === 'journal') {
    const filter = `<label class="objects-order warehouse-status warehouse-journal-filter"><span>Вид операции</span><select data-journal-filter>${options(Object.entries(journalFilters).map(([id,name]) => ({id,name})),state.journalFilter)}</select></label>`;
    const rows = journalRows(data,state.journalFilter);
    return section('Движения на складе',`<p class="warehouse-result-count" role="status" data-journal-count>Операций: ${rows.length}</p><div data-journal-results>${journalResults(data,state.journalFilter,enterJournal,rows)}</div>`,filter);
  }
  const headers = ['Материал, сотрудник и объект','Дата смены','Указано в отчёте','Было в наличии','Причина','Кто и когда'];
  const reviewActions = manage && state.status === 'pending';
  if (reviewActions) headers.push('Действия');
  const reviews = data.reviews.map(row => {
    const context = `<small>${esc(row.employee_name || 'Получатель не указан')}</small><small>${esc(row.object_name || row.place_name)}</small>`;
    const cells = [itemName(row.name) + context,day(row.work_date),quantity(row.requested_quantity,row.unit),quantity(row.available_quantity,row.unit),tag(statuses[row.status] || '—',statusTone(row.status)) + `<small>${esc(row.reason)}</small><small>${esc(row.resolution_comment)}</small>`,`${esc(row.submitted_by_login)}<small>${timestamp(row.submitted_at)}</small>${row.resolved_at ? `<small>${esc(row.resolved_by_login)} · ${timestamp(row.resolved_at)}</small>` : ''}`];
    if (reviewActions) cells.push(row.status === 'pending' ? rowActions(action('post',row.id) + action('dismiss',row.id)) : '?');
    return cells;
  });
  const filter = `<label class="objects-order warehouse-status"><span class="objects-sr">Состояние проверки</span><select data-status>${options(Object.entries(statuses).map(([id,name]) => ({id,name})),state.status)}</select></label>`;
  const empty = state.status === 'pending' ? 'Расходов на проверке нет' : 'Таких записей пока нет';
  const help = state.status === 'pending' ? 'Здесь появится строка отчёта, если заявленный расход превысил учётный остаток.' : '';
  return section('Проверка расхода',table(headers,reviews,empty,'Проверка расхода',help),filter);
}

export { stockCards, stockDetails, equipmentCards, warehousePage, mountWarehouse, consumableFields, submittedConsumables, openOperation, warehousePopup, warehousePopupHeader, warehouseEquipmentHistory, journalResults, objectWarehouseSummary, objectParticipants, bindObjectWarehouse };
