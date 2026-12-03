import { auth, api } from '../shared/session.js';
import { employee } from './workspace.js';
import { root } from '../shared/cabinet-dom.js';
import { escapeHtml } from '../shared/html.js';
import { employeeReportHref } from './employee-cabinet.js';

const arrivalCommandKey = () => 'maximum-visit-arrival:' + auth.user.id;

export function createVisitArrival(renderEmployee, loadEmployee, openEmployeeReport) {
  function bindVisitArrival() {
    if (employee.arrivalPaused) return;
    const buttons = root.querySelectorAll('[data-arrive-object]');
    const pending = sessionStorage.getItem(arrivalCommandKey());
    if (pending) {
      const command = JSON.parse(pending);
      const block = document.createElement('section');
      block.className = 'ec-arrival-retry';
      block.innerHTML = `<p role="status">Прибытие на «${escapeHtml(command.name)}» ожидает подтверждения.</p>
      <button type="button" class="ec-primary">Проверить отметку</button><p role="alert"></p>`;
      root.querySelector('.ec-content').prepend(block);
      block.querySelector('button').onclick = (event) => sendVisitArrival(command, event.currentTarget);
      for (const button of buttons) button.disabled = true;
      const planned = root.querySelector('#mark-arrival');
      if (planned) planned.disabled = true;
      return;
    }
    const plan = employee.day?.assignment;
    root
      .querySelector('#mark-arrival')
      ?.addEventListener('click', (event) =>
        markEmployeeArrival(event.currentTarget, plan.object_id, plan.assignment_id ?? plan.id),
      );
    for (const button of buttons) {
      button.addEventListener('click', () => {
        const site = employee.sites.find((item) => String(item.id) === button.dataset.arriveObject);
        if (
          !site ||
          !window.confirm(
            `Отметить прибытие на «${site.name}»${site.location ? ' по адресу ' + site.location : ''}?`,
          )
        )
          return;
        void markEmployeeArrival(button, site.id, null);
      });
    }
  }

  async function markEmployeeArrival(button, objectId, assignmentId) {
    const session = auth.token;
    const error = root.querySelector('#employee-error');
    const arrivalButtons = [...root.querySelectorAll('[data-arrive-object],#mark-arrival')];
    const label = button.innerHTML;
    arrivalButtons.forEach((control) => {
      control.disabled = true;
    });
    button.textContent = 'Получаем геопозицию…';
    try {
      if (!navigator.geolocation) throw new Error('Этот браузер не поддерживает геопозицию.');
      const position = await new Promise((resolve, reject) =>
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 15000,
          maximumAge: 0,
        }),
      );
      if (!button.isConnected || auth.token !== session) return;
      const siteName = assignmentId
        ? employee.day.assignment.object_name
        : employee.sites.find((site) => String(site.id) === String(objectId))?.name;
      const payload = {
        object_id: objectId,
        command_id: crypto.randomUUID(),
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
        accuracy: position.coords.accuracy,
      };
      if (assignmentId) payload.assignment_id = assignmentId;
      const key = arrivalCommandKey();
      const saved = sessionStorage.getItem(key);
      if (saved) {
        renderEmployee();
        return;
      }
      const command = { name: siteName, payload };
      sessionStorage.setItem(key, JSON.stringify(command));
      await sendVisitArrival(command, button);
    } catch (failure) {
      arrivalButtons.forEach((control) => {
        control.disabled = false;
      });
      button.innerHTML = label;
      error.textContent = failure.code
        ? 'Не удалось получить геопозицию. Разрешите доступ к местоположению и повторите.'
        : failure.message;
    }
  }

  async function sendVisitArrival(command, button) {
    const generation = employee.loadVersion;
    const key = arrivalCommandKey();
    button.disabled = true;
    button.textContent = 'Сохраняем отметку…';
    try {
      const visit = await api('/api/employee/visits', command.payload);
      sessionStorage.removeItem(key);
      if (generation !== employee.loadVersion) return;
      const day = employee.day ?? { history: [] };
      employee.day = { ...day, assignment: visit, history: [visit, ...(day.history || [])] };
      await openEmployeeReport(employeeReportHref(visit));
    } catch (failure) {
      if (failure.code === 'arrival_paused') {
        if (generation === employee.loadVersion) await loadEmployee();
        return;
      }
      const rejected =
        failure.status >= 400 && failure.status < 500 && failure.status !== 408 && failure.status !== 429;
      if (rejected) sessionStorage.removeItem(key);
      if (generation !== employee.loadVersion) return;
      renderEmployee();
      let feedback = root.querySelector('.ec-arrival-retry [role="alert"],#employee-error');
      if (!feedback) {
        feedback = document.createElement('p');
        feedback.setAttribute('role', 'alert');
        root.querySelector('.ec-content').prepend(feedback);
      }
      feedback.textContent = failure.message;
    }
  }
  return bindVisitArrival;
}
