import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson } from '../http/messages.mjs';
import { canUseEmployeeCabinet, canWorkAsEmployee } from '../access/request-access.mjs';
import * as warehouse from '../logistics/warehouse.mjs';
import { canReturnReport, reviseReport } from './report-revisions.mjs';
import { additionAvailableSql, appendReport, submitReport } from './work-reports.mjs';
import { assignmentSelect } from './work-visits.mjs';
import { readReportFile, siteReportEquipment, uploadReportFile } from './report-measurements.mjs';

export function createReportRoutes(
  db,
  { requireEmployee, requirePermission, withCurrentAccess },
  objectService,
  localArrivalPaused
) {
  return async function (req, res, url) {
    const revisionRoute = /^\/api\/(manager|employee)\/(practice-reports|reports)\/(\d+)\/(return|correct)$/.exec(url.pathname);
    if (req.method === 'POST' && revisionRoute) {
      const [, area, type, reportId, action] = revisionRoute;
      const practice = type === 'practice-reports';
      const returning = action === 'return';
      if ((practice && !localArrivalPaused) || (area === 'manager') !== returning)
        return json(res, 404, { error: 'Действие недоступно.' });
      const actor = returning ? await requirePermission('view_work_reports')(req) : await requireEmployee(req);
      const input = await readJson(req);
      const result = await withCurrentAccess(req, actor, returning ? canReturnReport : canWorkAsEmployee, (tx, active) =>
        reviseReport(tx, active, reportId, input, { practice, returning })
      );
      return json(res, 200, result);
    }

    if (req.method === 'GET' && url.pathname === '/api/employee/work-catalog') {
      await requireEmployee(req);
      const [works, purposes, diameters] = await Promise.all([
        db.prepare('SELECT id, code, name, shape FROM work_catalog_items WHERE active=1 ORDER BY id').all(),
        db.prepare('SELECT id, name FROM work_purposes WHERE active=1 ORDER BY id').all(),
        db.prepare('SELECT diameter_mm FROM work_diameters WHERE active=1 ORDER BY diameter_mm').all(),
      ]);
      return json(res, 200, { works, purposes, diameters: diameters.map((item) => Number(item.diameter_mm)) });
    }

    if (req.method === 'GET' && url.pathname === '/api/employee/report-equipment') {
      const actor = await requireEmployee(req);
      const objectId = warehouse.id(url.searchParams.get('object_id'), 'Объект');
      if (
        !(await objectService.employeeSite(db, objectId)) &&
        !(await db
          .prepare('SELECT 1 FROM work_day_arrivals WHERE employee_id=? AND object_id=? LIMIT 1')
          .get(actor.employee_id, objectId))
      ) {
        return json(res, 404, { error: 'Площадка недоступна.' });
      }
      return json(res, 200, { items: await siteReportEquipment(db) });
    }

    if (req.method === 'POST' && url.pathname === '/api/employee/report-files') {
      const actor = await requireEmployee(req);
      const input = await readJson(req);
      return json(
        res,
        201,
        await withCurrentAccess(req, actor, canWorkAsEmployee, (tx, user) =>
          uploadReportFile(tx, user, input, localArrivalPaused, objectService)
        )
      );
    }

    const reportFile = /^\/api\/report-files\/([\da-f-]+)$/i.exec(url.pathname);
    if (req.method === 'GET' && reportFile) {
      const actor = await requirePermission('view_work_reports', canWorkAsEmployee)(req);
      return json(res, 200, await readReportFile(db, actor, reportFile[1], localArrivalPaused));
    }

    const warehouseItemsMatch = /^\/api\/employee\/work-day\/(\d+)\/warehouse-items$/.exec(url.pathname);
    if (req.method === 'GET' && warehouseItemsMatch) {
      const employee = await requireEmployee(req);
      const assignment = await db
        .prepare(
          `SELECT a.object_id FROM work_day_assignments a JOIN work_objects o ON o.id=a.object_id
        JOIN work_day_arrivals r ON r.assignment_id=a.id AND r.employee_id=a.employee_id
        LEFT JOIN work_day_reports p ON p.assignment_id=a.id
        WHERE a.id=? AND a.employee_id=? AND a.cancelled_at IS NULL AND o.stage IN ('production','work_completed')
          AND o.closed_at IS NULL AND r.work_date<=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date
          AND (p.id IS NULL OR (p.visit_id=r.id AND ${additionAvailableSql}))`
        )
        .get(warehouse.id(warehouseItemsMatch[1], 'Назначение'), employee.employee_id);
      if (!assignment) return json(res, 409, { error: 'Расходники недоступны для этого назначения.' });
      return json(res, 200, { items: await warehouse.listWarehouseItemsForEmployee(db, employee.employee_id) });
    }

    const employeeReportMatch = /^\/api\/employee\/work-day\/(\d+)\/(report|report-additions)$/.exec(url.pathname);
    if (req.method === 'POST' && employeeReportMatch) {
      const employee = await requireEmployee(req);
      const assignmentId = warehouse.id(employeeReportMatch[1], 'Назначение');
      const input = await readJson(req);
      if (employeeReportMatch[2] === 'report-additions') {
        const result = await withCurrentAccess(req, employee, canUseEmployeeCabinet, async (tx, actor) => {
          const created = await appendReport(tx, actor, assignmentId, input);
          const assignment = await tx.prepare(`${assignmentSelect} WHERE a.id=?`).get(assignmentId);
          return { created, assignment };
        });
        return json(res, result.created ? 201 : 200, result.assignment);
      }
      await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) => submitReport(tx, actor, assignmentId, input));
      return json(res, 201, await db.prepare(`${assignmentSelect} WHERE a.id=?`).get(assignmentId));
    }
    return NOT_HANDLED;
  };
}
