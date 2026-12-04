import {
  report,
  consumptionDraft,
  employeeJournalOptions,
  hasReportDraft,
  restoreReportDraft,
} from './report-draft.js';
import { employee, employeeToday } from './workspace.js';
import {
  stopStockCheck,
  refreshReportStock,
  reportStock,
  readEmployeeStock,
  scheduleStockCheck,
} from './report-stock.js';
import { createEmployeeNavigation, employeeTitles } from './employee-navigation.js';
import { createShiftReport } from './shift-report.js';
import { createVisitArrival } from './visit-arrival.js';
import {
  reportsPage,
  arrivalPage,
  historyPage,
  objectsPage,
  objectPage,
  profilePage,
  migrateProfileDraft,
  profileDetailsPage,
  futurePage,
  mountDocumentTasks,
  parseEmployeeRoute,
} from './employee-cabinet.js';
import { root } from '../shared/cabinet-dom.js';
import { loadSupplyView } from '../warehouse/supply-loader.js';
import { workPlanPage, bindWorkPlan } from './employee-work-plan.js';
import { auth, api, apiRoot } from '../shared/session.js';
import { bindEmployeeProfilePhoto } from './employee-profile-photo.js';
import { mountProfileYear } from './employee-profile-results.js';
import {
  profileDraftKey,
  bindEmployeeProfileForm,
  profileSections,
  pendingProfileSaves,
} from './personal-profile.js';
import { mountPersonalStock } from './employee-stock.js';
import { canSubmitObjectDocuments } from '../shared/access-policy.js';
import { correctionSeed } from '../reports/report-revision.js';
import { showErrorMessage } from '../shared/status-message.js';

export function resetEmployeeSession() {
  report.draftKey = '';
  consumptionDraft.clear();
  employee.route = null;
  employee.day = null;
  employee.profile = null;
  employee.deliveryDraft = null;
  report.editingAddition = false;
  ++employee.loadVersion;
  stopStockCheck();
}

export function createEmployeeCabinet(loginView, logoutToLogin, loadManager) {
  const { employeeShell, openEmployeeReport, bindEmployeeNavigation, watchCabinetRoute } = createEmployeeNavigation(
    loadEmployee,
    logoutToLogin,
    loadManager,
  );
  const showEmployeeShift = createShiftReport(employeeShell, openEmployeeReport, renderEmployee);
  const bindVisitArrival = createVisitArrival(renderEmployee, loadEmployee, openEmployeeReport);
  function renderEmployee() {
    const section = employee.route.section;
    const work = employee.day?.assignment;
    if (section === 'reports') {
      employeeShell(reportsPage(employeeJournalOptions()) + '<section data-my-supply-shipments hidden></section>');
      const deliveries = root.querySelector('[data-my-supply-shipments]');
      if (employee.deliveryDraft) deliveries.replaceWith(employee.deliveryDraft);
      else void loadSupplyView(deliveries, 'mountMySupplyShipments', { onConfirmed: refreshReportStock });
    } else if (section === 'workPlan') {
      const sites = employee.sites.filter((site) => !site.document_only);
      employeeShell(workPlanPage(employee.plans, sites, employee.catalog.works));
      bindWorkPlan(root, {
        userId: auth.user.id,
        data: employee.plans,
        apiPath: '/api/employee/' + (employee.plans.practice ? 'practice-work-plans' : 'work-plans'),
        api,
        reload: loadEmployee,
        sites,
        works: employee.catalog.works,
      });
    } else if (section === 'arrival') {
      employeeShell(
        arrivalPage(employee.sites, employee.arrivalPaused, hasReportDraft),
        employee.arrivalPaused ? 'Выбор объекта' : employeeTitles.arrival,
      );
    } else if (section === 'history') {
      employeeShell(historyPage(employeeJournalOptions()));
    } else if (section === 'objects') {
      employeeShell(objectsPage(employee.sites, employee.day.history));
    } else if (section === 'object') {
      const active = employee.sites.find((item) => String(item.id) === employee.route.id);
      const shift =
        employee.day.history.find((item) => String(item.object_id) === employee.route.id) ||
        employee.day.practice_reports?.find((item) => String(item.object_id) === employee.route.id);
      const site = active || (shift && { id: shift.object_id, name: shift.object_name, historical: true });
      employeeShell(
        objectPage(
          site,
          employee.day.history,
          hasReportDraft,
          employee.arrivalPaused,
          employee.day.practice_reports,
          auth.user.permissions,
        ),
        site?.name || 'Объект',
      );
    } else if (section === 'profile') {
      employeeShell(profilePage(employee.profile));
      bindEmployeeProfilePhoto(root, { api, apiRoot, token: auth.token });
      void mountProfileYear(root.querySelector('[data-profile-year]'), { read: api, detailed: false });
    } else if (section === 'personal' || section === 'equipment') {
      migrateProfileDraft(sessionStorage, profileDraftKey());
      employeeShell(profileDetailsPage(employee.profile, section));
      if (section === 'equipment') void mountPersonalStock(root.querySelector('[data-personal-stock]'), api);
      root.querySelectorAll('[data-employee-profile-form]').forEach(bindEmployeeProfileForm);
    } else if (section === 'results') {
      employeeShell('<section data-profile-year><p role="status">Загрузка показателей…</p></section>');
      void mountProfileYear(root.querySelector('[data-profile-year]'), {
        read: api,
        year: employee.route.id,
        detailed: true,
      });
    } else if (['chat', 'knowledge', 'documents'].includes(section)) {
      employeeShell(futurePage(section));
    } else {
      showEmployeeShift(work);
    }
    if (['reports', 'arrival', 'object'].includes(section)) bindVisitArrival();
    if (section === 'reports' || section === 'object') {
      void mountDocumentTasks(root.querySelector('[data-document-tasks]'), {
        api,
        apiRoot,
        getToken: () => auth.token,
        permissions: auth.user.permissions,
      });
    }
  }

  async function loadEmployee() {
    const [routeHash, query] = location.hash.split('?');
    let route = parseEmployeeRoute(routeHash);
    const requestedLine = new URLSearchParams(query).get('correct');
    const correctionId =
      ['visit', 'report', 'practiceReport'].includes(route?.section) && /^[1-9]\d*$/.test(requestedLine || '')
        ? requestedLine
        : null;
    report.correction = null;
    if (route?.section === 'contacts') {
      history.replaceState(history.state, '', '#employee/profile/personal');
      route = { section: 'personal', id: '' };
    }
    if (!route || ['today', 'shifts'].includes(route.section)) {
      history.replaceState(null, '', '#employee/reports');
      route = { section: 'reports', id: '' };
    }
    const generation = ++employee.loadVersion;
    const session = auth.token;
    const active = () => auth.token === session && employee.loadVersion === generation;
    const moved = employee.route?.section !== route.section || employee.route?.id !== route.id;
    employee.route = route;
    report.draftKey = '';
    report.editingAddition = false;
    stopStockCheck();
    employeeShell('<p role="status">Загрузка…</p>');
    if (moved) window.scrollTo(0, 0);
    const read = (path) => api('/api/employee/' + path, undefined, 'GET');
    try {
      const { section, id } = route;
      const needsProfile = ['profile', 'personal', 'equipment'].includes(section);
      if (needsProfile) {
        const writes = profileSections
          .map((name) => pendingProfileSaves.get(profileDraftKey(name)))
          .filter(Boolean);
        if (writes.length) {
          await Promise.allSettled(writes);
          if (!active()) return;
        }
      }
      const legacy = section === 'report' || section === 'edit';
      const isVisit = section === 'visit' || section === 'visitEdit';
      const isEditor =
        Boolean(correctionId) || section === 'edit' || section === 'visitEdit' || section === 'practiceEdit';
      const needsVisits = ['reports', 'history', 'objects', 'object'].includes(section);
      const [day, sites, profile, catalog, currentSession] = await Promise.all([
        legacy
          ? read('work-day?' + new URLSearchParams({ date: employeeToday(), assignment_id: id }))
          : section === 'practiceEdit'
            ? read('practice-sites/' + id)
            : section === 'practiceReport'
              ? read('practice-reports/' + id)
              : isVisit
                ? read('visits/' + id)
                : needsVisits
                  ? read('visits')
                  : null,
        ['arrival', 'objects', 'object', 'workPlan'].includes(section) ? read('objects') : null,
        needsProfile ? read('profile') : null,
        isEditor || section === 'workPlan' ? read('work-catalog') : null,
        ['reports', 'objects', 'object'].includes(section) ? api('/api/auth/session', undefined, 'GET') : null,
      ]);
      if (!active()) return;
      if (currentSession) auth.user = currentSession.user;
      if (
        day?.arrival_paused &&
        ['reports', 'history'].includes(section) &&
        Object.keys(sessionStorage).some((key) =>
          key.startsWith('maximum-work-draft:' + auth.user.id + ':practice-site-'),
        )
      ) {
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
        employee.plans = plans;
      }
      employee.day = day;
      employee.arrivalPaused = Boolean(day?.arrival_paused || sites?.arrival_paused);
      if (sites)
        employee.sites = canSubmitObjectDocuments(auth.user.permissions)
          ? sites.items
          : sites.items.filter((site) => !site.document_only);
      if (profile) employee.profile = profile;
      if (catalog) employee.catalog = catalog;
      if (correctionId && day?.assignment) {
        const a = day.assignment;
        const rows = [...(a.report_items || []), ...(a.additions || []).flatMap((g) => g.report_items || [])];
        const line = rows.find((r, i) => String(r.id || i + 1) === correctionId);
        if (!line || a.revision?.action !== 'returned') {
          history.replaceState(null, '', routeHash);
          return loadEmployee();
        }
        report.correction = {
          itemId: correctionId,
          line,
          version: a.revision.version,
          path:
            '/api/employee/' +
            (a.practice_report_id ? 'practice-reports/' : 'reports/') +
            (a.practice_report_id || a.report_id) +
            '/correct',
        };
      }
      if (isEditor && day.assignment) {
        const equipment = await read(
          'report-equipment?' + new URLSearchParams({ object_id: day.assignment.object_id }),
        );
        if (!active()) return;
        employee.catalog.equipment = equipment.items;
        report.editingAddition = day.assignment.status === 'reported';
        restoreReportDraft(day.assignment);
        if (report.correction && !report.lines.length) report.lines = [correctionSeed(report.correction.line)];
        reportStock.items = day.warehouse_items ?? [];
        reportStock.error = '';
        if (
          !report.correction &&
          section !== 'practiceEdit' &&
          (day.assignment.can_submit_report || (report.editingAddition && day.assignment.can_operate))
        )
          await readEmployeeStock(day.assignment);
      }
      if (!active()) return;
      renderEmployee();
      if (moved) {
        const returnHref = section === 'history' && history.state?.employeeHistoryFocus;
        const row =
          typeof returnHref === 'string' &&
          [...root.querySelectorAll('.ec-journal-row')].find(
            (link) => link.hash.replace(/\/edit$/, '') === returnHref.replace(/\/edit$/, ''),
          );
        if (row) {
          row.focus({ preventScroll: true });
          row.scrollIntoView({ block: 'center' });
        } else root.querySelector('h1')?.focus({ preventScroll: true });
      }
      scheduleStockCheck();
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) {
        auth.token = null;
        auth.user = null;
        sessionStorage.removeItem('maximum-work-token');
        loginView('Сеанс завершён. Войдите снова.');
        return;
      }
      employeeShell('');
      const content = root.querySelector('.ec-content');
      showErrorMessage(content, error.message, {
        className: '',
        retryLabel: 'Повторить загрузку',
        onRetry: loadEmployee,
      });
      content.querySelector('button').id = 'retry-employee-view';
    }
  }
  return { loadEmployee, bindEmployeeNavigation, watchCabinetRoute };
}
