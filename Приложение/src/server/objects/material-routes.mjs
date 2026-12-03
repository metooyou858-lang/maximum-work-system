import { NOT_HANDLED } from '../http/handler.mjs';
import { httpError, json, readJson, sendMaterial } from '../http/messages.mjs';
import { canEditField } from '../../../public/manager/shared/access-policy.js';
import { createPaymentImport } from './object-payment-import.mjs';
import { createMaterialService, materialRange } from './object-materials.mjs';

export function createMaterialRoutes(db, { requirePermission }, dataDirectory, publicBaseUrl) {
  const materialService = createMaterialService(db, { dataDirectory });
  const importPayment = createPaymentImport();

  return async function (req, res, url) {
    const paymentMatch = /^\/api\/manager\/objects\/(\d+)\/payment-import$/u.exec(url.pathname);
    if (req.method === 'POST' && paymentMatch) {
      if (url.search || req.headers['content-type'] !== 'application/octet-stream')
        return json(res, 415, { error: 'Выберите файл для распознавания.' });
      const configuredOrigin = URL.parse(publicBaseUrl ?? '');
      const protocol =
        req.socket.encrypted || (configuredOrigin?.protocol === 'https:' && configuredOrigin.host === req.headers.host)
          ? 'https://'
          : 'http://';
      if (req.headers.origin && req.headers.origin !== protocol + req.headers.host)
        return json(res, 403, { error: 'Запрос с другого сайта запрещён.' });
      const checkAccess = async () => {
        const actor = await requirePermission('view_objects')(req);
        if (!canEditField(actor.permissions, 'customer_inn')) throw httpError(403, 'Нет права изменять реквизиты оплаты.');
      };
      await checkAccess();
      const objectId = Number(paymentMatch[1]);
      if (!Number.isSafeInteger(objectId) || !(await db.prepare('SELECT id FROM work_objects WHERE id=?').get(objectId)))
        return json(res, 404, { error: 'Объект не найден.' });
      const controller = new AbortController();
      const abort = () => controller.abort();
      res.once('close', abort);
      try {
        if (req.aborted || res.destroyed) return;
        const result = await importPayment(req, controller.signal);
        await checkAccess();
        if (!res.destroyed) return json(res, 200, result);
        return;
      } finally {
        res.off('close', abort);
      }
    }

    const materialMatch = /^\/api\/manager\/objects\/(\d+)\/materials(?:\/(\d+)(?:\/(file|archive|restore))?)?$/.exec(
      url.pathname
    );
    if (materialMatch) {
      const user = await requirePermission('view_objects')(req);
      const objectId = Number(materialMatch[1]);
      const materialId = materialMatch[2] ? Number(materialMatch[2]) : null;
      const action = materialMatch[3];
      if (req.method === 'GET' && !materialId) {
        if ([...url.searchParams.keys()].some((key) => key !== 'archived') || (url.search && url.search !== '?archived=1'))
          return json(res, 400, { error: 'Проверьте список материалов.' });
        return json(res, 200, await materialService.list(objectId, user, url.searchParams.get('archived') === '1'));
      }
      if (req.method === 'POST' && !materialId) {
        if (url.search || req.headers['content-type'] !== 'application/octet-stream')
          return json(res, 415, { error: 'Ожидается файл application/octet-stream.' });
        const result = await materialService.upload(objectId, req, user);
        return json(res, result.reused ? 200 : 201, result.material);
      }
      if (req.method === 'GET' && materialId && action === 'file') {
        const file = await materialService.file(objectId, materialId, user);
        return sendMaterial(res, file, materialRange(req.headers.range, file.size));
      }
      if (materialId && ((req.method === 'PUT' && !action) || (req.method === 'POST' && ['archive', 'restore'].includes(action))))
        return json(res, 200, await materialService.change(objectId, materialId, await readJson(req), user, action || 'caption'));
      return json(res, 405, { error: 'Действие не поддерживается.' });
    }
    return NOT_HANDLED;
  };
}
