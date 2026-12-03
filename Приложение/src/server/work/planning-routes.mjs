import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson } from '../http/messages.mjs';
import { canWorkAsEmployee } from '../access/request-access.mjs';
import { id } from '../logistics/warehouse.mjs';
import { cancelAssignment, saveAssignment, workDate } from './assignments.mjs';
import { dayWorkPlans, listEmployeeWorkPlans, saveEmployeePlan } from './employee-work-plans.mjs';
import { assignmentSelect, assignmentStatus } from './work-visits.mjs';
import { reportAssignmentSql } from './work-reports.mjs';

function withoutReport({
  report_id,
  revision,
  problems,
  departure_position,
  report_items,
  report_text,
  consumables,
  additions,
  ...assignment
}) {
  return assignment;
}

export function createPlanningRoutes(
  db,
  { requireEmployee, requirePermission, withCurrentAccess },
  objectService,
  localArrivalPaused
) {
  return async function (req, res, url) {
    const employeePlan = /^\/api\/employee\/(practice-)?work-plans(?:\/(\d+))?$/.exec(url.pathname);
    if (employeePlan && (!employeePlan[1] || localArrivalPaused)) {
      const employee = await requireEmployee(req);
      const practice = Boolean(employeePlan[1]);
      const target = employeePlan[2] ? id(employeePlan[2], 'Позиция плана') : null;
      if (!target && req.method === 'GET') return json(res, 200, await listEmployeeWorkPlans(db, employee.employee_id, practice));
      if ((!target && req.method === 'POST') || (target && req.method === 'PATCH')) {
        const input = await readJson(req);
        const saved = await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) =>
          saveEmployeePlan(tx, actor, objectService, input, target, practice)
        );
        return json(res, saved.created ? 201 : 200, saved.plan);
      }
    }

    if (req.method === 'GET' && url.pathname === '/api/employee/work-day') {
      const employee = await requireEmployee(req);
      const date = workDate(url.searchParams.get('date'));
      const history = await db
        .prepare(
          `SELECT a.id,a.work_date::text AS work_date,a.object_id,a.object_name,${assignmentStatus},
        (o.stage='production' AND o.closed_at IS NULL AND a.cancelled_at IS NULL) AS can_operate
        FROM work_day_assignments a JOIN work_objects o ON o.id=a.object_id
        LEFT JOIN work_day_arrivals r ON r.assignment_id=a.id LEFT JOIN work_day_reports p ON p.assignment_id=a.id
        WHERE a.employee_id=? AND a.work_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date
        ORDER BY a.work_date DESC,a.id DESC`
        )
        .all(employee.employee_id);
      const selected = url.searchParams.get('assignment_id');
      let assignment;
      if (selected !== null) {
        if (!history.some((shift) => String(shift.id) === selected)) return json(res, 404, { error: 'Смена не найдена.' });
        assignment = await db.prepare(`${assignmentSelect} WHERE a.id=? AND a.employee_id=?`).get(selected, employee.employee_id);
        if (!assignment) return json(res, 404, { error: 'Смена не найдена.' });
      } else {
        assignment = await db
          .prepare(
            `${assignmentSelect} WHERE a.work_date=? AND a.employee_id=? AND a.cancelled_at IS NULL
             AND EXISTS(SELECT 1 FROM work_objects o WHERE o.id=a.object_id AND o.stage IN ('production','work_completed'))`
          )
          .get(date, employee.employee_id);
      }
      const shift = history.find((row) => String(row.id) === String(assignment?.id));
      if (assignment) {
        assignment.can_operate = Boolean(shift?.can_operate && (assignment.status !== 'reported' || assignment.visit_id));
        assignment.can_submit_report =
          assignment.status === 'arrived' &&
          Boolean(await db.prepare(reportAssignmentSql).get(assignment.id, employee.employee_id));
        assignment.shared_customer_contacts =
          assignment.cancelled_at || (selected && !shift.can_operate)
            ? []
            : await objectService.sharedContacts(assignment.object_id);
      }
      return json(res, 200, {
        date: selected ? shift.work_date : date,
        assignment: assignment || null,
        history,
        arrival_paused: localArrivalPaused,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/work-day') {
      const planner = await requirePermission('manage_assignments')(req);
      const canReadReports = planner.permissions.includes('view_work_reports');
      const date = workDate(url.searchParams.get('date'));
      const [assignments, employees, objects, work_plans, practicePlans] = await Promise.all([
        db.prepare(`${assignmentSelect} WHERE a.work_date=? ORDER BY a.employee_name, a.id`).all(date),
        db
          .prepare(
            "SELECT e.id, e.full_name FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id WHERE a.state='active' ORDER BY e.full_name, e.id"
          )
          .all(),
        db
          .prepare("SELECT id, name, address, contractor_name FROM work_objects WHERE stage='production' ORDER BY name, id")
          .all(),
        dayWorkPlans(db, date, { facts: canReadReports }),
        localArrivalPaused ? dayWorkPlans(db, date, { practice: true, facts: canReadReports }) : null,
      ]);
      return json(res, 200, {
        date,
        work_plans,
        ...(practicePlans ? { practice_work_plans: practicePlans } : {}),
        assignments: canReadReports ? assignments : assignments.map(withoutReport),
        employees,
        objects,
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/manager/work-day/assignments') {
      const manager = await requirePermission('manage_assignments')(req);
      const result = await saveAssignment(db, objectService, manager, await readJson(req));
      return json(res, result.created ? 201 : 200, result.assignment);
    }

    const cancelAssignmentMatch = /^\/api\/manager\/work-day\/assignments\/(\d+)\/cancel$/.exec(url.pathname);
    if (req.method === 'POST' && cancelAssignmentMatch) {
      const manager = await requirePermission('manage_assignments')(req);
      const assignment = await cancelAssignment(db, manager, Number(cancelAssignmentMatch[1]), await readJson(req));
      return json(res, 200, assignment);
    }
    return NOT_HANDLED;
  };
}
