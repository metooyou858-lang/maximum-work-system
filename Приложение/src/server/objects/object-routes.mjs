import { NOT_HANDLED } from '../http/handler.mjs';
import { json, readJson, sendDocumentFile } from '../http/messages.mjs';
import { canWorkAsEmployee } from '../access/request-access.mjs';
import { canDownloadObjectDocuments, canSubmitObjectDocuments } from '../../../public/manager/shared/access-policy.js';
import { id } from '../logistics/warehouse.mjs';
import { canEditDocumentRequirements } from './objects.mjs';
import { employeeDocumentTasks, listDocumentAssignees, listSubmittedDocuments, readSubmittedDocumentFile } from './object-documents.mjs';

export function createObjectRoutes({ requireEmployee, requirePermission, withCurrentAccess }, objectService, localArrivalPaused) {
  async function withDownloadAccess(req, run) {
    const actor = await requirePermission('view_objects')(req);
    return withCurrentAccess(req, actor, user => canDownloadObjectDocuments(user.permissions), run);
  }

  return async function (req, res, url) {
    if (req.method === 'GET' && url.pathname === '/api/employee/document-tasks') {
      const employee = await requireEmployee(req);
      const objectId = url.searchParams.has('object_id') ? id(url.searchParams.get('object_id'), 'Объект') : null;
      return json(
        res,
        200,
        await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) => employeeDocumentTasks(tx, actor, objectId))
      );
    }

    const documentCompletion = /^\/api\/employee\/document-tasks\/(\d+)\/([^/]+)\/complete$/u.exec(url.pathname);
    if (req.method === 'POST' && documentCompletion) {
      const employee = await requireEmployee(req);
      if (!canSubmitObjectDocuments(employee.permissions))
        return json(res, 403, { error: 'Нет права сдавать документы по объектам.' });
      const objectId = id(documentCompletion[1], 'Объект');
      let requirementId;
      try {
        requirementId = decodeURIComponent(documentCompletion[2]);
      } catch {
        return json(res, 400, { error: 'Проверьте идентификатор документа.' });
      }
      const input = await readJson(req);
      return json(
        res,
        200,
        await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) =>
          objectService.completeEmployeeDocument(tx, actor, objectId, requirementId, input)
        )
      );
    }

    const documentFile = /^\/api\/object-document-files\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.exec(url.pathname);
    if (req.method === 'GET' && documentFile) {
      const file = await withDownloadAccess(req, tx => readSubmittedDocumentFile(tx, documentFile[1]));
      return sendDocumentFile(res, file);
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/submitted-documents') {
      const rows = await withDownloadAccess(req, tx => listSubmittedDocuments(tx, id(url.searchParams.get('object_id'), 'Объект')));
      return json(res, 200, rows);
    }

    if (req.method === 'GET' && url.pathname === '/api/employee/objects') {
      const employee = await requireEmployee(req);
      const items = await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) =>
        objectService.listEmployeeSites(tx, actor)
      );
      return json(res, 200, { items, arrival_paused: localArrivalPaused });
    }

    const contractFileMatch = /^\/api\/manager\/objects\/(\d+)\/contract-files\/(\d+)$/.exec(url.pathname);
    if (req.method === 'GET' && contractFileMatch) {
      const actor = await requirePermission('view_objects')(req);
      const file = await objectService.readContractFile(Number(contractFileMatch[1]), Number(contractFileMatch[2]), actor);
      return sendDocumentFile(res, file);
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/object-document-assignees') {
      const editor = await requirePermission('view_objects')(req);
      return json(res, 200, await withCurrentAccess(req, editor, canEditDocumentRequirements, listDocumentAssignees));
    }

    const objectMatch = /^\/api\/manager\/objects(?:\/(\d+))?(\/(?:release|stage|close|contract-file))?$/.exec(url.pathname);
    if (objectMatch) {
      const actor = await requirePermission('view_objects')(req);
      const id = objectMatch[1] ? Number(objectMatch[1]) : null;
      if (req.method === 'GET' && !objectMatch[2])
        return json(res, 200, id ? await objectService.get(id, actor) : await objectService.list(actor));
      if (req.method === 'POST' && objectMatch[2] && id) {
        const action = { '/release': 'release', '/stage': 'changeStage', '/close': 'close', '/contract-file': 'uploadContract' }[
          objectMatch[2]
        ];
        return json(res, 200, await objectService[action](id, await readJson(req), actor));
      }
      if (req.method === 'POST' && !id) return json(res, 201, await objectService.create(await readJson(req), actor));
      if (req.method === 'PUT' && id && !objectMatch[2])
        return json(res, 200, await objectService.update(id, await readJson(req), actor));
      return json(res, 405, { error: 'Действие не поддерживается.' });
    }
    return NOT_HANDLED;
  };
}
