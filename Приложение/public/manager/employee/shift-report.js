import { fullDowntime, visitEventPanel, bindVisitEvents } from './employee-visit-events.js';
import { employee, employeeToday } from './workspace.js';
import {
  report,
  consumptionDraft,
  reportCommandKey,
  hasReportDraft,
  workStorageId,
  draftFromReportForm,
  persistReportDraft,
  reportDraftKey,
  employeeWorkApi,
} from './report-draft.js';
import {
  reportLineFields,
  compactReportLine,
  compactStock,
  employeeReportView,
  bindCompactReport,
  repeatedDrillingParameters,
} from './employee-report.js';
import { consumableFields, submittedConsumables } from '../warehouse/warehouse-view.js';
import { reportStock, refreshReportStock } from './report-stock.js';
import { escapeHtml } from '../shared/html.js';
import { employeeTitles } from './employee-navigation.js';
import {
  employeeReportHref,
  practiceReportButton,
  arrivalButton,
  arrivalPauseNotice,
  shiftDetails,
} from './employee-cabinet.js';
import { reportItemSummary, reportAdditionsView } from '../objects/object-editor.js';
import { auth, api } from '../shared/session.js';
import { employeeRevision } from '../reports/report-revision.js';
import { root } from '../shared/cabinet-dom.js';
import { bindMeasurements, measurementPayload } from '../reports/report-measurements.js';

function employeeEditor(work) {
  const idle = fullDowntime(work);
  if (!idle && !employee.catalog.works.length)
    return '<p role="alert">В справочнике пока нет работ для отчёта.</p>';
  if (!idle && !report.lines.length) report.lines = [{}];
  const lines = (idle && !report.correction ? [] : report.lines)
    .map((row, index) => {
      const name = employee.catalog.works.find((work) => String(work.id) === String(row.catalog_item_id))?.name;
      const fields = reportLineFields(row, index, employee.catalog, !report.correction && report.lines.length > 1);
      return compactReportLine(fields, row, index, index === report.openLine, name);
    })
    .join('');
  const stock = compactStock(
    consumableFields(reportStock.items, consumptionDraft, reportStock.error),
    consumptionDraft,
  );
  const submitLabel = report.editingAddition ? 'Сохранить дополнение' : 'Сдать отчёт';
  if (report.correction)
    return `<form id="report-form" class="employee-report"><h2>Исправить строку</h2><p>${escapeHtml(work.revision.history.at(-1).reason)}</p><div class="report-lines">${lines}</div><button type="submit" class="primary submit-report">Сдать исправление</button><button id="cancel-addition" class="ec-secondary" type="button">Отменить ввод</button><p id="employee-error" role="alert"></p></form>`;
  const summaryLabel = report.editingAddition ? 'Комментарий к дополнению' : 'Итог смены';
  return `<form id="report-form" class="employee-report">
    ${idle ? '<h2 class="employee-review-heading">Отчёт о простое</h2>' : ''}
    <div class="report-lines">${lines}</div>
    <div class="employee-report-review">
      ${idle ? '' : stock}
      <details class="employee-summary-note"${report.summary ? ' open' : ''}>
        <summary>${summaryLabel}</summary><textarea id="employee-report-text" aria-label="${summaryLabel}" name="report_text" maxlength="2000" rows="2">${escapeHtml(report.summary)}</textarea>
      </details>
      <button class="primary submit-report" type="submit">${submitLabel}</button>
      ${idle ? '' : '<button class="add-report-line" id="add-report-line" type="button">Добавить работу</button>'}
      <button type="button" id="cancel-addition" class="ec-secondary">Отменить ввод</button>
    </div><div id="employee-error" role="alert"></div></form>`;
}

export function createShiftReport(employeeShell, openEmployeeReport, renderEmployee) {
  function showEmployeeShift(assignment) {
    const reported = assignment.status === 'reported';
    const editing = ['edit', 'visitEdit', 'practiceEdit'].includes(employee.route.section);
    const practice = assignment.practice_object_id || assignment.practice_report_id;
    const title = practice
      ? employeeTitles[employee.route.section]
      : editing
        ? reported
          ? 'Дополнение к отчёту'
          : 'Отчёт за смену'
        : reported
          ? 'Сданный отчёт'
          : assignment.visit_id
            ? 'Посещение'
            : 'Смена';
    const reportDate = String(assignment.report_work_date || assignment.visit_work_date || employee.day.date).slice(
      0,
      10,
    );
    const year = editing && reportDate.slice(0, 4) === employeeToday().slice(0, 4) ? undefined : 'numeric';
    const date = new Date(reportDate + 'T12:00:00Z').toLocaleDateString('ru-RU', {
      day: 'numeric',
      month: 'long',
      year,
      timeZone: 'UTC',
    });
    const time =
      assignment.arrived_at &&
      new Date(assignment.arrived_at).toLocaleTimeString('ru-RU', {
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Vladivostok',
      });
    const stamp = time && !reported ? ' · Прибытие в ' + time : '';
    const context = `<div class="ec-shift-context"><strong>${escapeHtml(assignment.object_name)}</strong><span>${escapeHtml(date + stamp + (practice ? ' · Демо' : ''))}</span></div>`;
    const href = employeeReportHref(assignment);
    const canSubmit = ['arrived', 'practice'].includes(assignment.status) && assignment.can_submit_report;
    const pending = reported && sessionStorage.getItem(reportCommandKey(assignment, 'addition'));
    const primaryPending = sessionStorage.getItem(reportCommandKey(assignment, 'primary'));
    const retry =
      '<p role="status">Отправка дополнения ещё не подтверждена.</p><button type="button" id="retry-addition">Проверить сохранение</button>';
    let content;
    if (report.correction) {
      content = employeeEditor(assignment);
    } else if (primaryPending) {
      content =
        '<p role="status">Отправка отчёта ещё не подтверждена.</p><button type="button" id="retry-primary">Проверить сохранение</button><p id="employee-error" role="alert"></p>';
    } else if (reported && !editing) {
      const view = pending ? { ...assignment, can_operate: false } : assignment;
      content =
        employeeReportView({
          assignment: view,
          escapeHtml,
          reportItemSummary,
          submittedConsumables,
          reportAdditionsView,
        }) +
        (pending ? retry : '') +
        '<p id="addition-notice" role="alert"></p>';
    } else if (pending) {
      content = retry + '<p id="addition-notice" role="alert"></p>';
    } else if (editing && (canSubmit || (reported && assignment.can_operate && !fullDowntime(assignment)))) {
      content = employeeEditor(assignment);
    } else if (!editing && canSubmit) {
      content = `<a class="ec-primary" href="${escapeHtml(href)}/edit">${hasReportDraft(assignment) ? 'Продолжить черновик' : 'Заполнить отчёт'}</a>`;
    } else if (
      !editing &&
      assignment.status === 'assigned' &&
      assignment.can_operate &&
      employee.day.date === employeeToday()
    ) {
      content = employee.arrivalPaused
        ? practiceReportButton(assignment.object_id, hasReportDraft) +
          arrivalButton(null, true) +
          arrivalPauseNotice
        : '<a class="ec-primary" href="#employee/reports">Отметить прибытие</a>';
    } else {
      const message =
        assignment.status === 'cancelled'
          ? 'Назначение отменено.'
          : assignment.status === 'assigned'
            ? 'Прибытие по этой смене не отмечено.'
            : 'Смена доступна для просмотра.';
      content = `<p>${message}</p>`;
    }
    const storageKey = 'maximum-visit-event:' + auth.user.id + ':' + workStorageId(assignment);
    if (reported && !report.correction && !editing) content = employeeRevision(assignment, href) + content;
    const events = report.correction
      ? ''
      : visitEventPanel(assignment, {
          escapeHtml,
          paused: employee.arrivalPaused,
          pending: sessionStorage.getItem(storageKey),
        });
    const details = editing || report.correction ? '' : shiftDetails(assignment);
    const body = reported && !editing ? events + content : content + events;
    employeeShell(context + body + details, report.correction ? 'Исправление отчёта' : title);
    bindVisitEvents(root, assignment, {
      api,
      storageKey,
      onSaved: (row) => {
        if (assignment.practice_object_id && row.practice_report_id) {
          employee.day.assignment = row;
          void openEmployeeReport(employeeReportHref(row), true);
          return;
        }
        Object.assign(assignment, row);
        renderEmployee();
      },
    });
    root
      .querySelector('#retry-addition')
      ?.addEventListener('click', () => sendEmployeeReport(assignment, 'addition'));
    root
      .querySelector('#retry-primary')
      ?.addEventListener('click', () => sendEmployeeReport(assignment, 'primary'));
    if (root.querySelector('#report-form')) bindEmployeeEditor(assignment);
  }

  function bindEmployeeEditor(assignment) {
    const form = root.querySelector('#report-form');
    function capture() {
      const rows = draftFromReportForm();
      if (!fullDowntime(assignment)) report.lines = rows;
      persistReportDraft();
    }
    bindMeasurements(form, assignment, api);
    bindCompactReport(form, {
      onLineOpen: (index) => {
        report.openLine = index;
        if (sessionStorage.getItem(report.draftKey)) persistReportDraft();
      },
    });
    form.addEventListener('input', (event) => {
      if (event.target.hasAttribute('data-consumable'))
        consumptionDraft.set(event.target.dataset.consumable, event.target.value);
      capture();
    });
    form.addEventListener('change', capture);
    form.addEventListener('submit', (event) => submitEmployeeReport(event, assignment));
    form.addEventListener('click', (event) => {
      if (event.target.id === 'retry-employee-stock') void refreshReportStock();
    });
    form.querySelector('#cancel-addition').addEventListener('click', () => {
      sessionStorage.removeItem(report.draftKey);
      if (report.correction) {
        location.hash = employeeReportHref(assignment);
        return;
      }
      if (assignment.practice_object_id) {
        location.hash = root.querySelector('.ec-back').hash;
        return;
      }
      void openEmployeeReport(employeeReportHref(assignment));
    });
    const redraw = (selector) => {
      persistReportDraft();
      renderEmployee();
      root.querySelector(selector)?.focus({ preventScroll: true });
    };
    form.querySelector('#add-report-line')?.addEventListener('click', () => {
      report.lines = draftFromReportForm();
      report.openLine = report.lines.length;
      report.lines.push({});
      redraw(`[data-work-select="${report.openLine}"]`);
      root.querySelector(`[data-report-line="${report.openLine}"]`)?.scrollIntoView({ block: 'start' });
    });
    form.querySelectorAll('[data-remove-report-line]').forEach(
      (button) =>
        (button.onclick = () => {
          const index = Number(button.dataset.removeReportLine);
          report.lines = draftFromReportForm().filter((_, i) => i !== index);
          report.openLine = Math.min(index, report.lines.length - 1);
          redraw(`[data-edit-line="${report.openLine}"] > summary`);
          root
            .querySelector(`[data-edit-line="${report.openLine}"] > summary`)
            ?.scrollIntoView({ block: 'nearest' });
        }),
    );
    form.querySelectorAll('[data-repeat-parameters]').forEach(
      (button) =>
        (button.onclick = () => {
          if (button.hidden) return;
          const index = Number(button.dataset.repeatParameters);
          report.lines = draftFromReportForm();
          report.lines[index] = repeatedDrillingParameters(report.lines[index - 1]);
          report.openLine = index;
          const quantity = `[data-edit-line="${index}"] [name="quantity"]`;
          redraw(quantity);
          root.querySelector(quantity)?.scrollIntoView({ block: 'center' });
        }),
    );
    form.querySelectorAll('[data-work-select]').forEach(
      (select) =>
        (select.onchange = () => {
          report.lines = draftFromReportForm();
          const index = Number(select.dataset.workSelect);
          Object.assign(report.lines[index], {
            catalog_item_id: Number(select.value),
            diameter_mm: '',
            width_mm: '',
            height_mm: '',
            execution_method: '',
            component_diameter_mm: '',
            component_hole_quantity: '',
          });
          redraw(`[data-work-select="${index}"]`);
        }),
    );
    form.querySelectorAll('[data-method-select]').forEach(
      (select) =>
        (select.onchange = () => {
          report.lines = draftFromReportForm();
          const index = Number(select.dataset.methodSelect);
          if (select.value === 'cutting')
            Object.assign(report.lines[index], { component_diameter_mm: '', component_hole_quantity: '' });
          redraw(`[data-method-select="${index}"]`);
        }),
    );
    form.querySelectorAll('[data-location-toggle]').forEach(
      (button) =>
        (button.onclick = () => {
          const line = button.closest('.report-line');
          const details = line.querySelector('.location-details');
          const select = details.querySelector('[name="location_part_type"]');
          const opening = details.hidden;
          details.hidden = !opening;
          button.setAttribute('aria-expanded', String(opening));
          button.textContent = opening ? 'Убрать уточнение места' : 'Уточнить корпус, секцию или зону';
          select.required = opening;
          if (!opening) {
            select.value = '';
            details.querySelectorAll('input').forEach((input) => {
              input.value = '';
              input.required = false;
            });
            details.querySelectorAll('.part-number-control, .section-number-control').forEach((control) => {
              control.hidden = true;
            });
          }
        }),
    );
    form.querySelectorAll('[data-level-select]').forEach(
      (select) =>
        (select.onchange = () => {
          const line = select.closest('.report-line');
          const control = line.querySelector('.floor-number-control');
          const input = control.querySelector('input');
          const floor = select.value === 'floor';
          control.hidden = !floor;
          input.required = floor;
          if (!floor) input.value = '';
        }),
    );
    form.querySelectorAll('[data-part-select]').forEach(
      (select) =>
        (select.onchange = () => {
          const line = select.closest('.report-line');
          const numberControl = line.querySelector('.part-number-control');
          const sectionControl = line.querySelector('.section-number-control');
          const numberInput = numberControl.querySelector('input');
          const sectionInput = sectionControl.querySelector('input');
          const numbered = select.value === 'house' || select.value === 'building';
          numberControl.hidden = !numbered;
          sectionControl.hidden = !numbered;
          numberInput.required = numbered;
          if (!numbered) {
            numberInput.value = '';
            sectionInput.value = '';
          }
        }),
    );
    form.querySelectorAll('[data-position-select]').forEach(
      (select) =>
        (select.onchange = () => {
          const line = select.closest('.report-line');
          const control = line.querySelector('.work-height-control');
          const input = control.querySelector('input');
          const elevated = select.value === 'wall' || select.value === 'ceiling';
          control.hidden = !elevated;
          input.required = elevated;
          if (!elevated) input.value = '';
        }),
    );
    form.addEventListener('click', (event) => {
      if (event.target.closest('[data-location-toggle]')) capture();
    });
  }

  async function submitEmployeeReport(event, work) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('.submit-report');
    if (button.disabled || !form.reportValidity()) return;
    const items = draftFromReportForm().map(measurementPayload);
    const body = {
      command_id: crypto.randomUUID(),
      report_text: report.summary,
      items,
      consumables: fullDowntime(work)
        ? []
        : [...consumptionDraft]
            .filter(([, quantity]) => quantity !== '')
            .map(([item_id, quantity]) => ({ item_id, quantity })),
    };
    if (report.correction) {
      const correction = report.correction;
      const actionKey = reportDraftKey(work) + ':command';
      const payload = { item: items[0], item_id: correction.itemId, version: correction.version };
      const serialized = JSON.stringify(payload);
      const prior = JSON.parse(sessionStorage.getItem(actionKey) || 'null');
      const command = prior?.body === serialized ? prior.command : crypto.randomUUID();
      sessionStorage.setItem(actionKey, JSON.stringify({ body: serialized, command }));
      button.disabled = true;
      const savedKey = report.draftKey;
      try {
        await api(correction.path, { ...payload, command_id: command });
        sessionStorage.removeItem(actionKey);
        sessionStorage.removeItem(savedKey);
        if (form.isConnected) location.hash = employeeReportHref(work);
      } catch (error) {
        if (form.isConnected) {
          form.querySelector('#employee-error').textContent = error.message;
          button.disabled = false;
        }
      }
      return;
    }
    if (work.practice_object_id) body.object_id = work.practice_object_id;
    if (work.practice_visit_id) body.practice_visit_id = work.practice_visit_id;
    const kind = report.editingAddition ? 'addition' : 'primary';
    const key = reportCommandKey(work, kind);
    if (!sessionStorage.getItem(key)) sessionStorage.setItem(key, JSON.stringify(body));
    button.disabled = true;
    form.inert = true;
    return sendEmployeeReport(work, kind);
  }

  async function sendEmployeeReport(work, kind) {
    const key = reportCommandKey(work, kind);
    const body = JSON.parse(sessionStorage.getItem(key));
    if (!body) return;
    const retry = root.querySelector('#retry-addition,#retry-primary');
    if (retry) retry.disabled = true;
    const generation = employee.loadVersion;
    const storedDraft = reportDraftKey({ ...work, status: kind === 'addition' ? 'reported' : 'arrived' });
    const apiPath = work.practice_object_id
      ? '/api/employee/practice-reports'
      : employeeWorkApi(work) + (kind === 'addition' ? '/report-additions' : '/report');
    try {
      const result = await api(apiPath, body);
      sessionStorage.removeItem(key);
      sessionStorage.removeItem(storedDraft);
      if (generation !== employee.loadVersion) return;
      if (work.practice_object_id) employee.day = { ...employee.day, assignment: result };
      await openEmployeeReport(employeeReportHref(work.practice_object_id ? result : work), true);
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429)
        sessionStorage.removeItem(key);
      if (generation !== employee.loadVersion) return;
      renderEmployee();
      const notice = root.querySelector('#addition-notice, #employee-error');
      if (notice) notice.textContent = error.message;
    }
  }
  return showEmployeeShift;
}
