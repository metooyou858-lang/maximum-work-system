import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson } from '../http/messages.mjs';
import { canWorkAsEmployee } from '../access/request-access.mjs';
import { id } from '../logistics/warehouse.mjs';
import { appendVisitReport, listVisitWarehouseItems, submitVisitReport } from './work-reports.mjs';
import { assignmentSelect, listVisits, readVisit, recordVisit } from './work-visits.mjs';
import { recordVisitEvent } from './visit-events.mjs';
import { listPracticeReports } from './practice-reports.mjs';

export function createVisitRoutes(db, { requireEmployee, withCurrentAccess }, objectService, localArrivalPaused) {
  async function updateVisit(req, employee, visitId, save) {
    const input = await readJson(req);
    return withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
      const created = await save(tx, actor, visitId, input);
      return { created, row: await readVisit(tx, actor.employee_id, visitId, objectService) };
    });
  }

  return async function (req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/employee/visits') {
      const employee = await requireEmployee(req);
      const day = await listVisits(db, employee.employee_id, objectService);
      if (localArrivalPaused) day.practice_reports = await listPracticeReports(db, employee.employee_id);
      return json(res, 200, { ...day, arrival_paused: localArrivalPaused });
    }

    const legacyArrival = /^\/api\/employee\/work-day\/(\d+)\/arrival$/.exec(url.pathname);
    if (req.method === 'POST' && (legacyArrival || url.pathname === '/api/employee/visits')) {
      const employee = await requireEmployee(req);
      if (localArrivalPaused) return json(res, 409, { error: 'Отметка прибытия временно отключена.', code: 'arrival_paused' });
      const input = await readJson(req);
      const planId = legacyArrival ? id(legacyArrival[1], 'Назначение') : null;
      const result = await withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
        const { created, id } = await recordVisit(tx, actor, input, objectService, planId);
        const row = planId
          ? await tx.prepare(assignmentSelect + ' WHERE a.id=?').get(planId)
          : await readVisit(tx, actor.employee_id, id, objectService);
        return { created, row };
      });
      return json(res, result.created ? 201 : 200, result.row);
    }

    const visitRoute =
      /^\/api\/employee\/visits\/(\d+)(?:\/(report|report-additions|warehouse-items|finish|depart|problem))?$/.exec(url.pathname);
    if (visitRoute) {
      const employee = await requireEmployee(req);
      const visitId = id(visitRoute[1], 'Посещение');
      const action = visitRoute[2];
      if (req.method === 'POST' && ['finish', 'depart', 'problem'].includes(action)) {
        if (action === 'depart' && localArrivalPaused)
          return json(res, 409, { error: 'Геоотметки временно отключены.', code: 'arrival_paused' });
        const result = await updateVisit(req, employee, visitId, (tx, actor, id, input) =>
          recordVisitEvent(tx, actor, id, action, input)
        );
        return json(res, result.created ? 201 : 200, result.row);
      }
      if (req.method === 'GET' && !action) {
        const assignment = await readVisit(db, employee.employee_id, visitId, objectService);
        return json(res, 200, { date: assignment.work_date, assignment, history: [], arrival_paused: localArrivalPaused });
      }
      if (req.method === 'GET' && action === 'warehouse-items') {
        return json(res, 200, { items: await listVisitWarehouseItems(db, employee, visitId) });
      }
      if (req.method === 'POST' && (action === 'report' || action === 'report-additions')) {
        const save = action === 'report' ? submitVisitReport : appendVisitReport;
        const result = await updateVisit(req, employee, visitId, save);
        return json(res, result.created ? 201 : 200, result.row);
      }
    }
    return NOT_HANDLED;
  };
}
