import { manager } from './manager-state.js';
import { escapeHtml } from '../shared/html.js';
import { reportItemSummary } from '../objects/object-editor.js';
import { measurementFiles } from '../reports/report-measurements.js';
import { problemList } from '../employee/employee-visit-events.js';
import { planRows } from '../employee/employee-work-plan.js';
import { employeeToday } from '../employee/workspace.js';
import { auth, api, apiRoot } from '../shared/session.js';
import {
  documentTasksPanel as managerOwnDocumentsPanel,
  mountDocumentTasks,
} from '../employee/employee-cabinet.js';
import { showErrorMessage } from '../shared/status-message.js';
import { root } from '../shared/cabinet-dom.js';

export const workDay = {
  date: new Date().toLocaleDateString('en-CA'),
};

const assignmentStatuses = new Map([
  ['cancelled', 'Назначение снято'],
  ['reported', 'Отчёт сдан'],
  ['arrived', 'Прибыл'],
]);

function assignmentStatus(assignment) {
  const label = assignmentStatuses.get(assignment.status) || 'Назначен';
  const status = `<span class="status-text" data-status="${escapeHtml(assignment.status)}">${label}</span>`;
  let action = '';
  if (assignment.status === 'assigned') {
    action = `<button type="button" data-cancel-assignment="${escapeHtml(assignment.id)}">Снять назначение</button>`;
  } else if (assignment.status === 'cancelled') {
    action = `<small>${escapeHtml(assignment.cancelled_reason || '')}</small>`;
  }
  if (!assignment.arrived_at) return status + action;
  const time = new Date(assignment.arrived_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const location = assignment.within_radius === 1 ? 'в радиусе' : `вне радиуса, ${assignment.distance_meters} м`;
  return `${status}${action}<small>${escapeHtml(time)} · ${escapeHtml(location)}</small>`;
}

function assignmentReport(assignment) {
  const lines = (assignment.report_items || []).map(item => {
    const comment = item.comment_text ? `<small>${escapeHtml(item.comment_text)}</small>` : '';
    return `<li>${escapeHtml(reportItemSummary(item))}${measurementFiles(item.work_details)}${comment}</li>`;
  });
  const work = lines.length ? `<ul class="compact-work-list">${lines.join('')}</ul>` : assignment.problems?.length ? '' : '—';
  const summary = assignment.report_text
    ? `<p class="report-shift-summary"><strong>Итог смены:</strong> ${escapeHtml(assignment.report_text)}</p>`
    : '';
  return work + problemList(assignment.problems, escapeHtml) + summary;
}

function assignmentRow(assignment) {
  return `<tr>
    <td data-label="Сотрудник"><strong>${escapeHtml(assignment.employee_name)}</strong></td>
    <td data-label="Объект"><div>${escapeHtml(assignment.object_name)}<small>${escapeHtml(assignment.contractor_name)}</small></div></td>
    <td data-label="Статус"><div>${assignmentStatus(assignment)}</div></td>
    <td data-label="Отчёт"><div>${assignmentReport(assignment)}</div></td>
  </tr>`;
}

export function workDayView() {
  const { assignments = [], employees = [], objects = [] } = manager.items;
  const rows = assignments.map(assignmentRow).join('');
  const form =
    employees.length && objects.length
      ? `<form id="assignment-form" class="assignment-form"><div class="control"><label for="assignment-employee">Сотрудник</label><select id="assignment-employee" name="employee_id" required><option value="">Выберите сотрудника</option>${employees.map((employee) => `<option value="${escapeHtml(employee.id)}">${escapeHtml(employee.full_name)}</option>`).join('')}</select></div><div class="control"><label for="assignment-object">Объект</label><select id="assignment-object" name="object_id" required><option value="">Выберите объект</option>${objects.map((object) => `<option value="${escapeHtml(object.id)}">${escapeHtml(object.name)}</option>`).join('')}</select></div><input type="hidden" name="date" value="${escapeHtml(workDay.date)}"><button class="primary" type="submit">Назначить</button><div id="assignment-error" role="alert"></div></form>`
      : `<div class="empty-state"><p>Для назначения нужны активированный сотрудник и объект.</p></div>`;
  const dayPlan = (rows, label) =>
    rows?.length
      ? '<section class="workday-list"><h2>' + label + '</h2>' + planRows(rows, { manager: true }) + '</section>'
      : '';
  const myDocuments =
    workDay.date === employeeToday() && auth.user.employee_id
      ? managerOwnDocumentsPanel(auth.user.permissions)
      : '';
  return `<section class="page workday-page"><header class="objects-heading workday-head"><h1>Рабочий день</h1><div class="date-navigator" role="group" aria-label="Дата рабочего дня"><button id="previous-day" type="button" aria-label="Предыдущий день">←</button><label for="workday-date">Дата</label><input id="workday-date" type="date" value="${escapeHtml(workDay.date)}"><button id="next-day" type="button" aria-label="Следующий день">→</button><button id="today" type="button">Сегодня</button></div></header><section class="assignment-panel"><h2>Назначить сотрудника</h2>${form}</section><section class="workday-list"><div class="section-heading"><h2>Сотрудники</h2><span>${assignments.length}</span></div>${assignments.length ? `<div class="table-wrap"><table><thead><tr><th>Сотрудник</th><th>Объект</th><th>Статус</th><th>Отчёт</th></tr></thead><tbody>${rows}</tbody></table></div>` : `<div class="empty-state"><h2>Назначений нет</h2><p>Выберите сотрудника и объект выше.</p></div>`}</section>${myDocuments}${dayPlan(manager.items.work_plans, 'Работы по плану')}${dayPlan(manager.items.practice_work_plans, 'Учебные работы по плану')}</section>`;
}

export function createWorkDay(load) {
  async function changeWorkDay(date) {
    workDay.date = date;
    await load();
  }

  async function shiftWorkDay(days) {
    const date = new Date(`${workDay.date}T12:00:00`);
    date.setDate(date.getDate() + days);
    await changeWorkDay(date.toLocaleDateString('en-CA'));
  }

  async function saveAssignment(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    const input = Object.fromEntries(new FormData(form));
    input.employee_id = Number(input.employee_id);
    input.object_id = Number(input.object_id);
    try {
      await api('/api/manager/work-day/assignments', input);
      await load();
    } catch (error) {
      button.disabled = false;
      showErrorMessage(document.querySelector('#assignment-error'), error.message);
    }
  }

  async function cancelAssignment(event) {
    const reason = prompt('Почему снимается назначение? История назначения сохранится.');
    if (!reason?.trim()) return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await api(`/api/manager/work-day/assignments/${button.dataset.cancelAssignment}/cancel`, {
        reason: reason.trim(),
      });
      await load();
    } catch (error) {
      button.disabled = false;
      const target = document.querySelector('#assignment-error');
      if (target) target.textContent = error.message;
    }
  }

  function mountWorkDay() {
    const personalDocuments = root.querySelector('[data-document-tasks]');
    if (personalDocuments) void mountDocumentTasks(personalDocuments, {
      api, apiRoot, getToken: () => auth.token, permissions: auth.user.permissions,
    });
    document
      .querySelectorAll('[data-cancel-assignment]')
      .forEach((button) => button.addEventListener('click', cancelAssignment));
    document.querySelector('#assignment-form')?.addEventListener('submit', saveAssignment);
    document
      .querySelector('#workday-date')
      ?.addEventListener('change', (event) => changeWorkDay(event.currentTarget.value));
    document.querySelector('#previous-day')?.addEventListener('click', () => shiftWorkDay(-1));
    document.querySelector('#next-day')?.addEventListener('click', () => shiftWorkDay(1));
    document
      .querySelector('#today')
      ?.addEventListener('click', () => changeWorkDay(new Date().toLocaleDateString('en-CA')));
  }
  return mountWorkDay;
}
