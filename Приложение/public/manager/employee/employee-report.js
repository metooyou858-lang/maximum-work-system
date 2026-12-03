import { employeeReportHref } from './employee-cabinet.js';
import { fullDowntime, problemList } from './employee-visit-events.js';
import { measurementFields, measurementFiles } from '../reports/report-measurements.js';

const positions = new Map([['floor', 'пол'], ['wall', 'стена'], ['ceiling', 'потолок']]);
const escapeText = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const dateTime = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Vladivostok',
});

function workSize(row) {
  if (row.diameter_mm) return `Ø${row.diameter_mm} мм`;
  return row.width_mm && row.height_mm ? `${row.width_mm}×${row.height_mm} мм` : '';
}

function workLevel(row) {
  if (row.location_level_type === 'floor' && row.floor_number !== '' && row.floor_number != null) {
    return `${String(row.floor_number).replace('-', '−')} этаж`;
  }
  if (row.location_level_type === 'none') return '';
  return levels.find(([value]) => value === row.location_level_type)?.[1] || row.work_level;
}

function lineMeasurements(row) {
  return [workSize(row), row.quantity && `${row.quantity} шт.`, positions.get(row.position),
    workLevel(row), row.thickness_mm && `толщина ${row.thickness_mm} мм`].filter(Boolean).join(' · ')
    .replace(/(\d) (мм|шт\.|этаж)/g, '$1\u00a0$2');
}

function lineHeading(name, row, index) {
  return `<summary class="employee-line-heading"><strong data-line-index>Работа ${index + 1}</strong>
    <strong data-line-title>${escapeText(name)}</strong><span data-line-incomplete hidden>Не заполнено</span>
    <span data-line-meta>${escapeText(lineMeasurements(row))}</span></summary>`;
}

export function employeeReportView({assignment, escapeHtml, reportItemSummary, submittedConsumables, reportAdditionsView}) {
  const items = assignment.report_items || [];
  const stock = assignment.consumables || [];
  const additions = assignment.additions || [];
  const submitted = assignment.submitted_at ? new Date(assignment.submitted_at) : null;
  const time = submitted && Number.isFinite(submitted.getTime())
    ? `<time datetime="${escapeHtml(assignment.submitted_at)}">Сдан ${dateTime.format(submitted)}</time>` : '';
  const works = items.map((item, index) => {
    const parameters = [workSize(item), positions.get(item.position), workLevel(item)].filter(Boolean).join(' · ');
    return `<li><details class="employee-saved-line"><summary class="employee-line-heading">
      <strong data-line-title>${escapeText(item.work_name || `Работа ${index + 1}`)}</strong>
      <span data-line-meta>${escapeText(parameters)}</span>
      ${item.quantity ? `<span class="employee-work-quantity">${escapeText(item.quantity)} шт.</span>` : ''}
    </summary><div class="employee-line-description"><p>${escapeHtml(reportItemSummary(item))}</p>${measurementFiles(item.work_details)}
      ${item.comment_text ? `<p class="employee-work-comment">${escapeHtml(item.comment_text)}</p>` : ''}
    </div></details></li>`;
  }).join('');
  const heading = items.length ? `Работы <span>${items.length}</span>` : assignment.report_text ? 'Итог смены' : 'Отчёт';
  return `<section class="employee-report-record">
    <header><h2>${heading}</h2>
      ${assignment.can_operate && !fullDowntime(assignment) ? `<button type="button" class="ec-secondary ec-compact-action" id="start-addition" data-employee-route="${employeeReportHref(assignment)}/edit">Добавить к отчёту</button>` : ''}
    </header>
    ${works ? `<ul class="employee-saved-lines">${works}</ul>` : ''}
    ${problemList(assignment.problems,escapeHtml)}
    ${assignment.report_text ? `<div class="employee-shift-note">${items.length ? '<h3>Итог смены</h3>' : ''}<p>${escapeHtml(assignment.report_text)}</p></div>` : ''}
    ${stock.length ? `<details class="employee-report-group"><summary>Расходники <span>${stock.length}</span></summary>${submittedConsumables(stock)}</details>` : ''}
    ${additions.length ? `<details class="employee-report-group"><summary>Дополнения <span>${additions.length}</span></summary>${reportAdditionsView(additions, escapeHtml)}</details>` : ''}
    ${time ? `<footer>${time}</footer>` : ''}
  </section>`;
}

const levels = [['floor','Этаж'], ['basement','Подвал'], ['technical_floor','Технический этаж'], ['attic','Чердак'], ['roof','Кровля'], ['none','Без отдельного уровня']];
const objectParts = [['house','Дом'], ['building','Корпус'], ['parking','Паркинг'], ['commercial','Коммерческие помещения']];
const methods = [['drilling','Сверление'], ['cutting','Резка'], ['combined','Комбинированный']];
const workPositions = [['floor','Пол'], ['wall','Стена'], ['ceiling','Потолок']];
const escapeAttribute = value => escapeText(value).replaceAll('"', '&quot;');

function fieldControl(label, input, classes = '', hidden = false) {
  return `<div class="control ${classes}"${hidden ? ' hidden' : ''}><label>${label}</label>${input}</div>`;
}

function selectField(name, value, choices, placeholder = '', attributes = 'required') {
  const options = choices.map(([id, label]) =>
    `<option value="${escapeAttribute(id)}"${String(id) === String(value) ? ' selected' : ''}>${escapeText(label)}</option>`);
  if (placeholder) options.unshift(`<option value="">${escapeText(placeholder)}</option>`);
  return `<select name="${name}" ${attributes}>${options.join('')}</select>`;
}

function numberField(name, value, attributes, decimal = false) {
  return `<input name="${name}" type="number" inputmode="${decimal ? 'decimal' : 'numeric'}" ${attributes} value="${escapeAttribute(value)}">`;
}

export function reportLineFields(row, index, catalog, canRemove) {
  const work = catalog.works.find(item => String(item.id) === String(row.catalog_item_id))
    || (!row.catalog_item_id && catalog.works.length === 1 ? catalog.works[0] : null);
  const choices = catalog.works.map(item => [item.id,item.name]);
  const placeholder = 'Выберите работу';
  const workField = fieldControl('Вид работы', `<div class="employee-work-picker"><span aria-hidden="true">${escapeText(work?.name || placeholder)}</span>
    ${selectField('catalog_item_id', work?.id, choices, work ? '' : placeholder, `data-work-select="${index}" required`)}</div>`, 'report-control-wide');
  const repeat = canRemove && index > 0 && (!work || catalog.works.length === 1)
    ? `<button class="ec-secondary report-control-wide" type="button" data-repeat-parameters="${index}" hidden>Такие же параметры, как в работе ${index}</button>` : '';
  const fields = body => `<section class="report-line" data-report-line="${index}"><div class="report-line-grid">
    ${workField}${repeat}${body}
    ${canRemove ? `<button class="remove-report-line report-control-wide" type="button" data-remove-report-line="${index}">Удалить работу</button>` : ''}
  </div></section>`;
  if (!work) return fields('');
  const round = (work.shape || 'round') === 'round';
  const linear = work.shape === 'linear';
  const enlargement = work.code === 'opening_enlargement';
  const diameters = (catalog.diameters || []).map(mm => [mm, `${mm} мм`]);
  const sizeLimits = 'min="1" max="5000" required';
  const quantityLimits = 'min="1" max="10000" required';
  const geometry = round
    ? fieldControl('Диаметр', selectField('diameter_mm', row.diameter_mm, diameters, 'Выберите'))
    : linear ? '' : fieldControl(enlargement ? 'Ширина после расширения, мм' : 'Ширина проёма, мм', numberField('width_mm', row.width_mm, sizeLimits))
      + fieldControl(enlargement ? 'Высота после расширения, мм' : 'Высота проёма, мм', numberField('height_mm', row.height_mm, sizeLimits))
      + fieldControl('Способ выполнения', selectField('execution_method', row.execution_method, methods, 'Выберите способ', `data-method-select="${index}" required`), 'report-control-wide');
  const drilledOpening = !round && !linear && ['drilling','combined'].includes(row.execution_method);
  const components = drilledOpening
    ? fieldControl('Диаметр отверстий', selectField('component_diameter_mm', row.component_diameter_mm, diameters, 'Выберите'))
      + fieldControl('Составляющих отверстий, шт.', numberField('component_hole_quantity', row.component_hole_quantity, quantityLimits))
    : '';
  const floor = row.location_level_type === 'floor';
  const numberedPart = ['house','building'].includes(row.location_part_type);
  const elevated = ['wall','ceiling'].includes(row.position);
  const detailsOpen = Boolean(row.location_details_open || row.location_part_type);
  return fields(`
      ${linear ? '' : fieldControl('Назначение отверстия', selectField('purpose_id', row.purpose_id, catalog.purposes.map(item => [item.id,item.name]), 'Выберите назначение'), 'report-control-wide')}
      ${geometry}${components}
      ${fieldControl('Толщина, мм', numberField('thickness_mm', row.thickness_mm, sizeLimits))}
      ${linear ? `<input type="hidden" name="quantity" data-cut-quantity value="${escapeAttribute(row.quantity)}">` :
        fieldControl(round ? 'Количество, шт.' : 'Готовых проёмов, шт.', numberField('quantity', row.quantity, quantityLimits))}
      ${measurementFields(row,work,catalog)}
      ${fieldControl('Уровень', selectField('location_level_type', row.location_level_type, levels, 'Выберите', `data-level-select="${index}" required`), 'employee-level-control')}
      ${fieldControl('Номер этажа', numberField('floor_number', row.floor_number, `step="1"${floor ? ' required' : ''}`), 'floor-number-control', !floor)}
      ${fieldControl('Положение', selectField('position', row.position, workPositions, 'Выберите', `data-position-select="${index}" required`))}
      ${fieldControl('Высота работы, м', numberField('work_height_m', row.work_height_m, `min="0.1" max="50" step="0.1"${elevated ? ' required' : ''}`, true), 'work-height-control', !elevated)}
      <div class="employee-place-detail report-control-wide">
        <button class="location-details-toggle" type="button" data-location-toggle="${index}" aria-expanded="${detailsOpen}">${detailsOpen ? 'Убрать уточнение места' : 'Уточнить корпус, секцию или зону'}</button>
        <div class="location-details"${detailsOpen ? '' : ' hidden'}>
          ${fieldControl('Часть объекта', selectField('location_part_type', row.location_part_type, objectParts, 'Выберите часть объекта', `data-part-select="${index}"${detailsOpen ? ' required' : ''}`))}
          ${fieldControl('Номер дома или корпуса', numberField('part_number', row.part_number, `min="1" max="10000" step="1"${numberedPart ? ' required' : ''}`), 'part-number-control', !numberedPart)}
          ${fieldControl('Секция <span>необязательно</span>', numberField('section_number', row.section_number, 'min="1" max="10000" step="1"'), 'section-number-control', !numberedPart)}
        </div>
      </div>
      <details class="employee-line-note report-control-wide"${row.comment_text ? ' open' : ''}>
        <summary>Комментарий к работе</summary><textarea name="comment_text" aria-label="Комментарий к работе" maxlength="500" rows="2">${escapeText(row.comment_text)}</textarea>
      </details>
  `);
}

export function compactReportLine(html, row, index, open, workName) {
  return `<details class="employee-edit-line" name="employee-edit-work" data-edit-line="${Number(index)}"${open ? ' open' : ''}>
    ${lineHeading(workName || `Работа ${index + 1}`, row, index)}${html}</details>`;
}

export function readReportLine(line) {
  const row = {};
  for (const field of line.querySelectorAll('input[name],select[name],textarea[name]')) {
    if (field.type === 'file') {
      if (field.dataset.fileId) row[field.name] = {id:field.dataset.fileId,name:field.dataset.fileName};
    } else {
      row[field.name] = ['catalog_item_id','purpose_id'].includes(field.name) && field.value
        ? Number(field.value) : field.value;
    }
  }
  const details = line.querySelector('.location-details');
  if (details) row.location_details_open = !details.hidden;
  return row;
}

export function repeatedDrillingParameters(row) {
  const names = ['catalog_item_id','purpose_id','diameter_mm','thickness_mm','depth_mm','material','equipment_id','equipment_serial'];
  return Object.fromEntries(names.filter(name => Object.hasOwn(row,name)).map(name => [name,row[name]]));
}

function stockToggleLabel(expanded, hasSelection) {
  if (expanded) return 'Свернуть список';
  return hasSelection ? 'Выбрать ещё' : 'Выбрать расходники';
}

export function compactStock(html, draft, expanded = false) {
  if (!html.includes('data-consumable="')) return html;
  const hasSelection = [...draft.values()].some(value => value !== '');
  const toggle = `<button type="button" class="ec-secondary ec-compact-action" data-stock-toggle aria-expanded="${expanded}">${stockToggleLabel(expanded, hasSelection)}</button>`;
  return html.replace('</h3>', `</h3>${toggle}`);
}

function updateLineSummary(details) {
  const value = name => details.querySelector(`[name="${name}"]`)?.value;
  const row = {
    diameter_mm: value('diameter_mm'), width_mm: value('width_mm'), height_mm: value('height_mm'),
    quantity: value('quantity'), position: value('position'), thickness_mm: value('thickness_mm'),
    location_level_type: value('location_level_type'), floor_number: value('floor_number'),
  };
  const work = details.querySelector('[name="catalog_item_id"]')?.selectedOptions[0];
  if (work) details.querySelector('[data-line-title]').textContent = work.textContent;
  details.querySelector('[data-line-meta]').textContent = lineMeasurements(row);
}

const invalidControl = 'input:invalid,select:invalid,textarea:invalid';

function reflectIncomplete(line) {
  line.querySelector('[data-line-incomplete]').hidden = !line.querySelector(invalidControl);
}

function updateRepeatOption(line) {
  const button = line.querySelector('[data-repeat-parameters]');
  if (!button) return;
  const previous = line.previousElementSibling;
  const blank = [...line.querySelectorAll('[name]:not([name="catalog_item_id"])')].every(field => !field.value);
  button.hidden = !blank || !previous?.querySelector('[name="diameter_mm"]') || Boolean(previous.querySelector(invalidControl));
}

function showFieldError(field) {
  const control = field.closest('.control');
  if (!control) return;
  const issue = field.validity;
  let message;
  if (issue.badInput) message = 'Введите число.';
  else if (issue.valueMissing && field.dataset.reportFile) message = field.dataset.reportFile === 'drawing' ? 'Приложите размерный чертёж.' : 'Приложите фото выполненной работы.';
  else if (issue.valueMissing || (issue.patternMismatch && !field.value.trim())) message = field.tagName === 'SELECT' ? 'Выберите значение.' : 'Заполните это поле.';
  else if (issue.rangeUnderflow) message = `Минимальное значение — ${field.min}.`;
  else if (issue.rangeOverflow) message = `Максимальное значение — ${field.max}.`;
  else if (issue.stepMismatch) message = field.step === '0.1' ? 'Укажите значение с точностью до десятых.' : 'Введите целое число.';
  else message = field.validationMessage;
  let error = control.querySelector('.employee-field-error');
  if (!error) {
    error = document.createElement('small');
    error.className = 'employee-field-error';
    error.id = field.id + '-error';
    control.append(error);
  }
  error.textContent = message;
  field.setAttribute('aria-invalid','true');
  field.setAttribute('aria-describedby',error.id);
}

export function bindCompactReport(form, {onLineOpen} = {}) {
  if (!form) return;
  for (const line of form.querySelectorAll('[data-edit-line]')) {
    reflectIncomplete(line);
    updateRepeatOption(line);
  }
  for (const control of form.querySelectorAll('.control')) {
    const label = control.querySelector('label');
    const field = control.querySelector('input,select,textarea');
    if (label && field && !label.htmlFor) {
      const index = control.closest('[data-edit-line]')?.dataset.editLine || 'summary';
      field.id ||= `employee-work-${index}-${field.name}`;
      label.htmlFor = field.id;
    }
  }
  form.addEventListener('toggle', ({target}) => {
    if (!form.isConnected || !target.matches('[data-edit-line]')) return;
    reflectIncomplete(target);
    if (target.open) {
      updateRepeatOption(target);
      // Older browsers ignore the details group name.
      for (const other of form.querySelectorAll('[data-edit-line][open]')) {
        if (other !== target) other.open = false;
      }
    }
    const current = form.querySelector('[data-edit-line][open]');
    onLineOpen?.(current ? Number(current.dataset.editLine) : null);
  }, true);

  form.addEventListener('input', ({target}) => {
    const line = target.closest('[data-edit-line]');
    if (line) {
      updateLineSummary(line);
      reflectIncomplete(line);
      updateRepeatOption(line);
      if (target.hasAttribute('aria-invalid')) {
        if (target.validity.valid) {
          target.closest('.control')?.querySelector('.employee-field-error')?.remove();
          target.removeAttribute('aria-describedby');
          target.removeAttribute('aria-invalid');
        } else showFieldError(target);
      }
    }
    if (target.hasAttribute('data-consumable')) {
      const section = target.closest('.warehouse-consumables');
      const toggle = section.querySelector('[data-stock-toggle]');
      if (toggle?.getAttribute('aria-expanded') === 'false') {
        toggle.textContent = stockToggleLabel(false, hasStockSelection(section));
      }
    }
  });
  form.addEventListener('click', ({target}) => {
    const line = target.closest('[data-edit-line]');
    if (line && target.closest('[data-location-toggle]')) reflectIncomplete(line);
    const toggle = target.closest('[data-stock-toggle]');
    if (!toggle) return;
    const expanded = toggle.getAttribute('aria-expanded') !== 'true';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.textContent = stockToggleLabel(expanded, hasStockSelection(toggle.closest('.warehouse-consumables')));
  });

  form.addEventListener('change', ({target}) => {
    const line = target.closest('[data-edit-line]');
    if (line) reflectIncomplete(line);
  });

  // Several closed rows may be invalid. Reveal and focus the first one in form order.
  let validating = false;
  form.addEventListener('invalid', event => {
    const field = event.target;
    const line = field.closest('[data-edit-line]');
    if (!line) return;
    event.preventDefault();
    showFieldError(field);
    if (validating) return;
    validating = true;
    setTimeout(() => { validating = false; }, 0);
    line.open = true;
    field.focus();
    field.scrollIntoView({block:'center'});
  }, true);
}

function hasStockSelection(section) {
  return [...section.querySelectorAll('[data-consumable]')].some(input => input.value !== '');
}
