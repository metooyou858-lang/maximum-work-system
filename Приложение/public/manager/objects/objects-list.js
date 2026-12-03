import { canViewField } from '../shared/access-policy.js';
import { objectStageLabel, objectTitleLetters } from './object-editor.js';

const stages = ['request', 'preparation', 'production', 'work_completed'];
const searchFields = ['name', 'address', 'contractor_name', 'description'];
const normalized = value => String(value ?? '').normalize('NFKC').toLocaleLowerCase('ru-RU').replace(/\s+/g, ' ').trim();
const dateNumber = value => Number.isFinite(Date.parse(value)) ? Date.parse(value) : 0;
const collator = new Intl.Collator('ru-RU', { numeric: true, sensitivity: 'base' });
const icon = name => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${{
  object: '<path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-5h6v5M9 9h1m4 0h1m-6 3h1m4 0h1"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18M3 14h18M9 4v16"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
}[name]}</svg>`;

export function selectObjects(items, state = {}, permissions = []) {
  const query = normalized(state.query);
  const fields = searchFields.filter(field => canViewField(permissions, field));
  return items.filter(item => (!state.stage || item.stage === state.stage) && (!query || fields.some(field => normalized(item[field]).includes(query))))
    .sort((a, b) => state.order === 'name' ? collator.compare(a.name, b.name) : dateNumber(b.updated_at || b.created_at) - dateNumber(a.updated_at || a.created_at));
}

// Read the rendered position, including any move that is still in flight.
function recordSnapshot(node, interrupted) {
  return { node, rect: node.getBoundingClientRect(), opacity: interrupted ? Number(getComputedStyle(node).opacity) : 1 };
}

const emptyResult = Symbol('empty result');
const exitDuration = 200;
const moveDuration = 340;

function recordPositions(root, interrupted = false) {
  const records = new Map();
  if (root.classList.contains('objects-empty')) records.set(emptyResult, recordSnapshot(root, interrupted));
  for (const link of root.querySelectorAll('a[data-record]')) {
    const node = link.closest('li, tr');
    records.set(link.dataset.record, recordSnapshot(node, interrupted));
  }
  return records;
}

function inViewport(rect, viewportHeight) {
  return rect.bottom > 0 && rect.top < viewportHeight;
}

export function planObjectResultsMotion(before, after, viewportHeight, isStageChange) {
  const leaving = [], moving = [], entering = [];
  for (const [id, record] of before) {
    if (!after.has(id) && record.opacity > 0 && inViewport(record.rect, viewportHeight)) leaving.push({ id, ...record });
  }
  for (const [id, record] of after) {
    const old = before.get(id);
    const wasVisible = old && old.opacity > 0 && inViewport(old.rect, viewportHeight);
    const nowVisible = inViewport(record.rect, viewportHeight);
    if (!nowVisible && !wasVisible) continue;
    if (!old || (isStageChange && !wasVisible)) {
      entering.push({ id, ...record });
      continue;
    }
    // Limit offscreen travel to the nearest viewport edge in either direction.
    const x = old.rect.left - record.rect.left;
    const fromY = Math.max(-old.rect.height, Math.min(viewportHeight, old.rect.top)) - record.rect.top;
    const toY = Math.max(-record.rect.height, Math.min(viewportHeight, record.rect.top)) - record.rect.top;
    if (Math.abs(x) >= 1 || Math.abs(fromY - toY) >= 1 || old.opacity < 1) {
      moving.push({ id, node: record.node, opacity: old.opacity, x, fromY, toY });
    }
  }
  const moveAt = leaving.length ? exitDuration + 80 : 0;
  const enterAt = isStageChange && moving.length ? moveAt + moveDuration + 40 : moveAt;
  return { leaving, moving, entering, moveAt, enterAt };
}

export function objectResultsUpdater(container, motion) {
  let cancelTransition;
  let exitSnapshot;
  return (html, change) => {
    let previous = container.firstElementChild;
    if (!change || !motion.matches || document.hidden || !previous) {
      cancelTransition?.();
      container.innerHTML = html;
      return;
    }

    let before;
    if (exitSnapshot && Number(getComputedStyle(exitSnapshot.layer).opacity) > 0) {
      // A fast second click starts from the layout the user can actually see.
      previous = exitSnapshot.content;
      before = new Map();
      for (const [id, { node }] of exitSnapshot.records) before.set(id, recordSnapshot(node, true));
    } else {
      before = recordPositions(previous, Boolean(cancelTransition));
    }
    cancelTransition?.();
    container.innerHTML = html;
    const current = container.firstElementChild;
    const after = recordPositions(current);
    const { leaving, moving, entering, moveAt, enterAt } = planObjectResultsMotion(before, after, window.innerHeight, change === 'stage');
    const animations = [];
    let exitLayer;
    if (leaving.length) {
      // Show the old layout through the fade and the pause, including its row heights.
      exitLayer = document.createElement('div');
      exitLayer.className = 'objects-exit-layer';
      exitLayer.inert = true;
      exitLayer.setAttribute('aria-hidden', 'true');
      exitLayer.style.maxHeight = Math.max(0, window.innerHeight - container.getBoundingClientRect().top) + 'px';
      previous.querySelectorAll('a[data-record]').forEach(link => link.removeAttribute('data-record'));
      exitLayer.append(previous);
      container.append(exitLayer);
      const visible = [...before.values()].filter(record => inViewport(record.rect, window.innerHeight));
      for (const { node } of visible) {
        node.style.removeProperty('transform');
        node.style.removeProperty('opacity');
      }
      const positions = visible.map(record => record.node.getBoundingClientRect());
      visible.forEach((record, index) => {
        const x = record.rect.left - positions[index].left;
        const y = record.rect.top - positions[index].top;
        if (x || y) record.node.style.transform = `translate(${x}px, ${y}px)`;
        if (record.opacity < 1) record.node.style.opacity = String(record.opacity);
      });
      leaving.forEach(record => {
        animations.push(record.node.animate([{ opacity: record.opacity }, { opacity: 0 }],
          { duration: exitDuration, easing: 'ease-out', fill: 'forwards' }));
      });
      const swap = { duration: moveAt, easing: 'steps(1, end)', fill: 'both' };
      animations.push(exitLayer.animate([{ opacity: 1 }, { opacity: 0 }], swap));
      if (!after.has(emptyResult)) animations.push(current.animate([{ opacity: 0 }, { opacity: 1 }], swap));
      exitSnapshot = { layer: exitLayer, content: previous, records: before };
    }

    const easing = 'cubic-bezier(.2,.8,.2,1)';
    for (const { node, opacity, x, fromY, toY } of moving) {
      animations.push(node.animate([
        { opacity, transform: `translate(${x}px, ${fromY}px)` },
        { opacity: 1, transform: `translateY(${toY}px)` },
      ],
        { duration: moveDuration, delay: moveAt, easing, fill: 'backwards' }));
    }
    entering.forEach(({ node }, index) => {
      const distance = node.tagName === 'TR' ? 16 : 24;
      animations.push(node.animate([{ opacity: 0, transform: `translateY(${distance}px)` }, { opacity: 1, transform: 'none' }],
        { duration: 360, delay: enterAt + Math.min(index * 55, 220), easing, fill: 'backwards' }));
    });

    if (!animations.length) return;
    current.classList.add('objects-reordering');
    const stop = () => {
      motion.removeEventListener('change', stop);
      animations.forEach(animation => animation.cancel());
      exitLayer?.remove();
      current.classList.remove('objects-reordering');
      exitSnapshot = undefined;
      cancelTransition = undefined;
    };
    cancelTransition = stop;
    motion.addEventListener('change', stop);
    Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (cancelTransition === stop) stop();
    });
  };
}

function objectCount(count) {
  const last = count % 10, hundred = count % 100;
  return `${count} ${last === 1 && hundred !== 11 ? 'объект' : last >= 2 && last <= 4 && (hundred < 12 || hundred > 14) ? 'объекта' : 'объектов'}`;
}

function updatedDate(item, escape) {
  const value = item.updated_at || item.created_at;
  if (!dateNumber(value)) return '<span>Дата не указана</span>';
  const label = new Date(value).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', year: 'numeric' });
  return `<span>${item.updated_at ? 'Обновлён' : 'Создан'} <time datetime="${escape(value)}">${escape(label)}</time></span>`;
}

function stageMarkup(item, escape) {
  return `<span class="objects-stage objects-stage-${stages.includes(item.stage) ? item.stage : 'unknown'}">${escape(objectStageLabel(item.stage))}</span>`;
}

export function objectListResults(items, escape, { permissions = [], state = {} } = {}) {
  const selected = selectObjects(items, state, permissions);
  const allowed = field => canViewField(permissions, field);
  const text = (item, field, empty) => escape(String(item[field] ?? '').trim() || empty);
  const status = `${objectCount(selected.length)}${selected.length !== items.length ? ` из ${items.length}` : ''}`;
  if (!selected.length) return { status, html: `<div class="objects-empty">${icon('object')}<h2>${items.length ? 'Объекты не найдены' : 'Объектов пока нет'}</h2><p>${items.length ? 'Попробуйте другой запрос или выберите другой этап.' : permissions.includes('create_objects') ? 'Добавьте первый объект — начать можно с рабочего названия.' : 'Здесь появятся доступные вам объекты.'}</p>${items.length ? '<button type="button" data-objects-reset>Сбросить поиск и фильтр</button>' : ''}</div>` };
  if (state.view === 'table') return { status, html: `<div class="objects-table-wrap"><table class="objects-table"><caption class="objects-sr">Доступные объекты</caption><thead><tr><th scope="col">Объект</th><th scope="col">Этап</th>${allowed('contractor_name') ? '<th scope="col">Заказчик</th>' : ''}${allowed('address') ? '<th scope="col">Место / адрес</th>' : ''}</tr></thead><tbody>${selected.map(item => `<tr><td data-label="Объект"><a href="#objects/view/${Number(item.id)}" data-record="${Number(item.id)}">${text(item, 'name', 'Без названия')}</a>${item.is_new ? '<span class="objects-new">Новый объект</span>' : ''}</td><td data-label="Этап">${stageMarkup(item, escape)}</td>${allowed('contractor_name') ? `<td data-label="Заказчик">${text(item, 'contractor_name', 'Не указан')}</td>` : ''}${allowed('address') ? `<td data-label="Место / адрес">${text(item, 'address', 'Не указано')}</td>` : ''}</tr>`).join('')}</tbody></table></div>` };
  return { status, html: `<ul class="objects-grid">${selected.map(item => `<li><article class="objects-card"><a class="objects-card-link" href="#objects/view/${Number(item.id)}" data-record="${Number(item.id)}"><div class="objects-card-head"><span class="objects-card-icon">${icon('object')}</span><div><h2>${text(item, 'name', 'Без названия')}</h2><span class="objects-card-subtitle">${item.is_new ? '<span class="objects-new">Новый объект</span>' : 'Объект'}</span></div></div><dl class="objects-card-facts">${allowed('address') ? `<div><dt>Место / адрес</dt><dd>${text(item, 'address', 'Пока не указано')}</dd></div>` : ''}${allowed('contractor_name') ? `<div><dt>Заказчик</dt><dd>${text(item, 'contractor_name', 'Пока не указан')}</dd></div>` : ''}</dl>${allowed('description') && String(item.description ?? '').trim() ? `<p class="objects-card-note">${text(item, 'description', '')}</p>` : ''}<div class="objects-card-stage">${stageMarkup(item, escape)}</div><footer>${updatedDate(item, escape)}<span class="objects-card-open">Открыть${icon('arrow')}</span></footer></a></article></li>`).join('')}</ul>` };
}

export function objectsList(items, escape, { permissions = [], state = {} } = {}) {
  const results = objectListResults(items, escape, { permissions, state });
  return `<section class="page object-list-page"><header class="objects-heading"><div><h1 aria-label="Объекты">${objectTitleLetters('Объекты', escape)}</h1><p>Ваши рабочие объекты и текущие этапы</p></div>${permissions.includes('create_objects') ? `<button class="primary" id="create">${icon('plus')}Добавить объект</button>` : ''}</header><div class="objects-toolbar"><label class="objects-search">${icon('search')}<span class="objects-sr">Поиск объектов</span><input id="objects-search" type="search" placeholder="Найти объект…" value="${escape(state.query || '')}" autocomplete="off"></label><label class="objects-order"><span class="objects-sr">Порядок объектов</span><select id="objects-order"><option value="recent" ${state.order !== 'name' ? 'selected' : ''}>Сначала обновлённые</option><option value="name" ${state.order === 'name' ? 'selected' : ''}>По названию</option></select></label><div class="objects-view" role="group" aria-label="Вид объектов">${[['grid','Карточки'],['table','Таблица']].map(([value,label]) => `<button type="button" data-objects-view="${value}" aria-pressed="${(state.view || 'grid') === value}">${icon(value)}<span>${label}</span></button>`).join('')}</div></div><div class="objects-filter-line"><div class="objects-filters" role="group" aria-label="Этап объекта">${[['','Все объекты'],...stages.map(stage => [stage,objectStageLabel(stage)])].map(([value,label]) => `<button type="button" data-objects-stage="${value}" aria-pressed="${(state.stage || '') === value}">${escape(label)}<span>${value ? items.filter(item => item.stage === value).length : items.length}</span></button>`).join('')}</div></div><p id="objects-result-count" class="objects-result-count" role="status" aria-live="polite">${results.status}</p><div id="objects-results">${results.html}</div></section>`;
}
