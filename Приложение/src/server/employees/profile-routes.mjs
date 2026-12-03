import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson, sendPhoto } from '../http/messages.mjs';
import { canUseEmployeeCabinet, canWorkAsEmployee } from '../access/request-access.mjs';
import { photoFor } from './photos.mjs';
import { readEmployeeProfile, updateEmployeeProfile } from './employee-profile.mjs';
import { readEmployeeYearSummary } from '../work/employee-year-summary.mjs';

export function createProfileRoutes(db, { requireEmployee, requirePermission, withCurrentAccess }, photos) {
  return async function (req, res, url) {
    if (req.method === 'GET' && req.url === '/api/employee/profile') {
      const employee = await requireEmployee(req);
      const profile = await readEmployeeProfile(db, employee.id);
      return profile ? json(res, 200, profile) : json(res, 404, { error: 'Карточка сотрудника не найдена.' });
    }

    if (req.method === 'PATCH' && req.url === '/api/employee/profile') {
      const employee = await requireEmployee(req);
      const input = await readJson(req);
      const profile = await withCurrentAccess(req, employee, canUseEmployeeCabinet, (tx, actor) =>
        updateEmployeeProfile(tx, actor.id, input)
      );
      return json(res, 200, profile);
    }

    if (req.url === '/api/employee/profile/photo' && req.method === 'GET') {
      const employee = await requireEmployee(req);
      const photo = await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) =>
        photos.readPhoto(tx, actor.employee_id)
      );
      if (!photo) {
        res.writeHead(204);
        return res.end();
      }
      return sendPhoto(res, photo);
    }

    if (req.url === '/api/employee/profile/photo' && req.method === 'PUT') {
      const employee = await requireEmployee(req);
      const input = await readJson(req);
      if (!input || typeof input !== 'object' || Object.keys(input).some((key) => !['type', 'base64'].includes(key))) {
        return json(res, 400, { error: 'Выберите файл фотографии.' });
      }
      const photo = photoFor(input);
      await photos.withPhotoChange(photo, (replace) =>
        withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
          const now = new Date().toISOString();
          await replace(tx, actor.employee_id, now);
          await tx
            .prepare(
              "INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,'update_own_profile',?,'employee',?,?)"
            )
            .run(actor.id, now, actor.employee_id, JSON.stringify({ fields: ['photo'] }));
        })
      );
      return json(res, 200, { saved: true });
    }

    if (req.method === 'GET' && url.pathname === '/api/employee/profile/year-summary') {
      const employee = await requireEmployee(req);
      return json(res, 200, await readEmployeeYearSummary(db, employee.employee_id, url.searchParams));
    }

    const photoMatch = /^\/api\/manager\/employees\/(\d+)\/photo$/.exec(url.pathname);
    if (photoMatch && req.method === 'GET') {
      await requirePermission('manage_employees')(req);
      const photo = await db.transaction((tx) => photos.readPhoto(tx, Number(photoMatch[1])));
      if (!photo) return json(res, 404, { error: 'Фотография не загружена.' });
      return sendPhoto(res, photo);
    }
    return NOT_HANDLED;
  };
}
