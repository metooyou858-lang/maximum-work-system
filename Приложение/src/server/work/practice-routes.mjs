import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson } from '../http/messages.mjs';
import { canWorkAsEmployee } from '../access/request-access.mjs';
import * as warehouse from '../logistics/warehouse.mjs';
import { revisionProjection } from './report-revisions.mjs';
import { todaySql } from './work-reports.mjs';
import { readPracticeDraft, readPracticeReport, recordPracticeEvent, submitPracticeReport } from './practice-reports.mjs';

async function practiceSiteForm(tx, employeeId, objectId, objectService) {
  const site = await objectService.employeeSite(tx, objectId, { lock: true });
  if (!site) return null;
  const { date } = await tx.prepare(`SELECT ${todaySql}::text AS date`).get();
  const assignment = {
    practice_object_id: site.id,
    object_id: site.id,
    object_name: site.name,
    work_date: date,
    status: 'practice',
    can_submit_report: true,
    can_operate: false,
    ...(await readPracticeDraft(tx, employeeId, objectId)),
  };
  return {
    date: assignment.work_date,
    assignment,
    history: [],
    arrival_paused: true,
    warehouse_items: await warehouse.listWarehouseItemsForEmployee(tx, employeeId),
  };
}

export function createPracticeRoutes(db, { requireEmployee, requirePermission, withCurrentAccess }, objectService) {
  return async function (req, res, url) {
    const practiceReview = /^\/api\/manager\/objects\/(\d+)\/practice-reports$/.exec(url.pathname);
    if (req.method === 'GET' && practiceReview) {
      const actor = await requirePermission('view_work_reports')(req);
      const items = await withCurrentAccess(
        req,
        actor,
        (active) => active.permissions.includes('view_objects') && active.permissions.includes('view_work_reports'),
        (tx) =>
          tx
            .prepare(
              `SELECT p.id AS report_id,true AS practice,e.full_name AS employee_name,
          COALESCE(v.work_date,(p.submitted_at AT TIME ZONE 'Asia/Vladivostok')::date)::text AS work_date,
            p.report_text,p.report_items,v.problems,v.finished_at,v.departed_at,${revisionProjection(true)} AS revision
          FROM local_practice_reports p LEFT JOIN local_practice_visits v ON v.report_id=p.id JOIN work_employees e ON e.id=p.employee_id WHERE p.object_id=? ORDER BY p.id DESC`
            )
            .all(practiceReview[1])
      );
      return json(res, 200, { items });
    }

    const practiceEvent = /^\/api\/employee\/(practice-sites|practice-reports)\/(\d+)\/(finish|depart|problem)$/.exec(
      url.pathname
    );
    if (req.method === 'POST' && practiceEvent) {
      const employee = await requireEmployee(req);
      const input = await readJson(req);
      const [, target, key, action] = practiceEvent;
      const eventId = warehouse.id(key, 'Учебное посещение');
      const saved = await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) =>
        recordPracticeEvent(
          tx,
          actor,
          target === 'practice-sites' ? eventId : null,
          target === 'practice-reports' ? eventId : null,
          action,
          input,
          objectService
        )
      );
      return json(res, saved.created ? 201 : 200, saved.row);
    }

    const practiceSite = /^\/api\/employee\/practice-sites\/(\d+)$/.exec(url.pathname);
    if (req.method === 'GET' && practiceSite) {
      const employee = await requireEmployee(req);
      const objectId = warehouse.id(practiceSite[1], 'Объект');
      const form = await withCurrentAccess(req, employee, canWorkAsEmployee, (tx) =>
        practiceSiteForm(tx, employee.employee_id, objectId, objectService)
      );
      return form ? json(res, 200, form) : json(res, 404, { error: 'Площадка для учебного отчёта недоступна.' });
    }

    const practiceReport = /^\/api\/employee\/practice-reports\/(\d+)$/.exec(url.pathname);
    if (req.method === 'GET' && practiceReport) {
      const employee = await requireEmployee(req);
      const assignment = await readPracticeReport(db, employee.employee_id, warehouse.id(practiceReport[1], 'Учебный отчёт'));
      return json(res, 200, { date: assignment.work_date, assignment, history: [], arrival_paused: true });
    }

    if (req.method === 'POST' && url.pathname === '/api/employee/practice-reports') {
      const employee = await requireEmployee(req);
      const input = await readJson(req);
      const { created, row } = await withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
        const saved = await submitPracticeReport(tx, actor, input, objectService);
        return { created: saved.created, row: await readPracticeReport(tx, actor.employee_id, saved.id) };
      });
      return json(res, created ? 201 : 200, row);
    }
    return NOT_HANDLED;
  };
}
