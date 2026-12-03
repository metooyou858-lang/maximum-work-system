import { employeeReportOrigin, parseEmployeeRoute, employeeFrame } from './employee-cabinet.js';
import { employee } from './workspace.js';
import { auth, hasManagerAccess, firstSection, can } from '../shared/session.js';
import { root } from '../shared/cabinet-dom.js';
import { stopStockCheck } from './report-stock.js';

export const employeeTitles = {
  workPlan: 'План работ',
  reports: 'Отчёты',
  history: 'Вся история',
  arrival: 'Я на объекте',
  visit: 'Посещение',
  visitEdit: 'Отчёт',
  practiceEdit: 'Отчёт',
  practiceReport: 'Сданный отчёт',
  objects: 'Объекты',
  object: 'Объект',
  chat: 'Чат',
  knowledge: 'База знаний',
  profile: 'Профиль',
  personal: 'Личные данные',
  results: 'Итоги работы',
  documents: 'Документы и допуски',
  equipment: 'Техника и спецодежда',
  report: 'Смена',
  edit: 'Отчёт за смену',
};

export function createEmployeeNavigation(loadEmployee, logoutToLogin, load) {
  function openEmployeeReport(hash, replace = false) {
    const origin = employeeReportOrigin(
      parseEmployeeRoute(hash),
      employee.route,
      employee.day,
      history.state?.employeeReport,
      auth.user.employee_id,
    );
    const state = origin ? { employeeReport: origin } : null;
    if (origin?.href === '#employee/reports/history' && history.state?.profileHistory) state.profileHistory = true;
    if (replace) history.replaceState(state, '', hash);
    else history.pushState(state, '', hash);
    return loadEmployee();
  }

  function bindEmployeeNavigation() {
    root.addEventListener('click', (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const control = event.target.closest?.('.employee-app :is(a[href],button[data-employee-route])');
      if (!control || control.target || !employee.route) return;
      const buttonRoute = control.dataset.employeeRoute;
      const hash = buttonRoute || control.hash;
      const target = parseEmployeeRoute(hash)?.section;
      if (
        target === 'history' &&
        ['profile', 'report', 'visit', 'practiceEdit', 'practiceReport'].includes(employee.route.section)
      ) {
        event.preventDefault();
        const state =
          employee.route.section === 'profile'
            ? { profileHistory: true }
            : { employeeHistoryFocus: location.hash, profileHistory: Boolean(history.state?.profileHistory) };
        history.pushState(state, '', hash);
        void loadEmployee();
        return;
      }
      if (!['report', 'edit', 'visit', 'visitEdit', 'practiceEdit', 'practiceReport'].includes(target)) {
        if (buttonRoute && target) location.hash = hash;
        return;
      }
      if (employee.route.section === 'history') {
        history.replaceState({ ...history.state, employeeHistoryFocus: hash }, '');
      }
      event.preventDefault();
      void openEmployeeReport(hash);
    });
  }

  function employeeShell(content, title = employeeTitles[employee.route.section]) {
    const { section, id } = employee.route;
    const origin = employeeReportOrigin(
      employee.route,
      null,
      employee.day,
      history.state?.employeeReport,
      auth.user.employee_id,
    );
    let reportParent = ['reports', 'Отчёты'];
    if (origin?.href === '#employee/reports/history') reportParent = ['reports/history', 'К истории'];
    if (origin?.href === '#employee/reports/arrival') reportParent = ['reports/arrival', 'К выбору объекта'];
    if (origin?.href.startsWith('#employee/objects/'))
      reportParent = [origin.href.slice('#employee/'.length), 'К объекту'];
    const editLabel =
      employee.day?.assignment?.status === 'reported'
        ? 'К отчёту'
        : section === 'visitEdit'
          ? 'К посещению'
          : 'К смене';
    const parents = {
      objects: ['reports', 'К отчётам'],
      object: ['objects', 'Объекты'],
      arrival: ['reports', 'Отчёты'],
      history: ['reports', 'Отчёты'],
      practiceEdit: reportParent,
      practiceReport: reportParent,
      visit: reportParent,
      visitEdit: ['reports/visits/' + id, editLabel],
      report: reportParent,
      edit: ['shifts/' + id, editLabel],
      documents: ['profile', 'Профиль'],
    };
    const fromProfile =
      ['personal', 'equipment', 'results'].includes(section) ||
      (section === 'history' && history.state?.profileHistory);
    const parent =
      section === 'workPlan' ? ['reports', 'К журналу'] : fromProfile ? ['profile', 'К профилю'] : parents[section];
    const deliveries = root.querySelector('[data-my-supply-shipments]');
    if (deliveries) {
      const unsubmitted =
        deliveries.querySelector('[data-delivery-form]') ||
        [...deliveries.querySelectorAll('[name="delivered_at"]')].some((field) => field.value);
      employee.deliveryDraft = unsubmitted && deliveries.getAttribute('aria-busy') !== 'true' ? deliveries : null;
    }
    document.title = `${title} · MAXIMUM`;
    root.innerHTML = employeeFrame({
      route: employee.route,
      title,
      content,
      dayDate: employee.day?.date,
      backHref: parent && '#employee/' + parent[0],
      backLabel: parent?.[1],
      managerAccess: hasManagerAccess(),
    });
    root.querySelector('#logout')?.addEventListener('click', logoutToLogin);
    root.querySelector('#manager-cabinet')?.addEventListener('click', () => {
      location.hash = '#' + firstSection() + '/list';
    });
  }

  function watchCabinetRoute() {
    window.addEventListener('hashchange', () => {
      if (
        !auth.user ||
        auth.user.password_change_required ||
        !auth.token ||
        !can('employee_cabinet') ||
        !auth.user.employee_id
      )
        return;
      if (location.hash.startsWith('#employee') || !hasManagerAccess()) {
        void loadEmployee();
        return;
      }
      if (!employee.route) return;
      ++employee.loadVersion;
      employee.route = null;
      stopStockCheck();
      const generation = employee.loadVersion;
      void load(true).catch((error) => {
        if (generation !== employee.loadVersion) return;
        history.replaceState(null, '', '#employee/profile');
        void loadEmployee().then(() => {
          const message = root.querySelector('[data-profile-message]');
          if (message) message.textContent = error.message;
        });
      });
    });
  }
  return { openEmployeeReport, bindEmployeeNavigation, employeeShell, watchCabinetRoute };
}
