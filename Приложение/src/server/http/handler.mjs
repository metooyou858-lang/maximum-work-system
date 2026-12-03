import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicAssetFor } from '../public-assets.mjs';
import { json, rawObjectUpload } from './messages.mjs';

export const NOT_HANDLED = Symbol('NOT_HANDLED');
const publicDirectory = fileURLToPath(new URL('../../../public/manager/', import.meta.url));

function setHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self' https://api-maps.yandex.ru https://yastatic.net https://cdn.jsdelivr.net",
      "style-src 'self' 'unsafe-inline' https://yastatic.net https://cdn.jsdelivr.net",
      "img-src 'self' data: blob: https://*.maps.yandex.ru https://*.yandex.ru https://*.maps.yandex.net",
      "media-src 'self' blob:",
      "connect-src 'self' https://*.maps.yandex.ru https://*.yandex.ru https://*.maps.yandex.net https://yastatic.net https://cdn.jsdelivr.net",
      "worker-src 'self' blob: data:",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
    ].join('; ')
  );
}

function serveAsset(req, res, url) {
  const asset = req.method === 'GET' && publicAssetFor(url.pathname);
  if (asset?.redirect) {
    res.writeHead(308, { Location: asset.redirect + url.search });
    return res.end();
  }
  if (asset) {
    const { file, type } = asset;
    let body;
    try {
      body = readFileSync(join(publicDirectory, file));
    } catch (error) {
      if (error.code === 'ENOENT') return json(res, 404, { error: 'Маршрут не найден.' });
      throw error;
    }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
    return res.end(body);
  }
  return NOT_HANDLED;
}

function guardWrite(req, res, url) {
  if (!['POST', 'PUT', 'PATCH'].includes(req.method)) return NOT_HANDLED;
  if (req.headers.origin) {
    const origin = URL.parse(req.headers.origin);
    if (!origin || origin.host !== req.headers.host) {
      return json(res, 403, { error: 'Запрос с другого сайта запрещён.' });
    }
  }
  const raw =
    req.method === 'POST' &&
    rawObjectUpload.test(url.pathname) &&
    !url.search &&
    req.headers['content-type'] === 'application/octet-stream';
  if (!raw && req.headers['content-type']?.split(';')[0] !== 'application/json') {
    return json(res, 415, { error: 'Ожидается JSON.' });
  }
  return NOT_HANDLED;
}

function sendError(req, res, error) {
  if (req.method === 'POST' && rawObjectUpload.test(req.url) && (req.aborted || res.destroyed)) return;
  if (error.status === 401) return json(res, 401, { error: 'Требуется вход.' });
  if (error.status === 403)
    return json(res, 403, { error: error.message === 'role' ? 'Для этого действия не выдано разрешение.' : error.message });
  if (error.status)
    return json(res, error.status, { error: error.message, ...(error.publicCode ? { code: error.publicCode } : {}) });
  console.error('Unhandled request error', error);
  return json(res, 500, { error: 'Внутренняя ошибка сервера.' });
}

export function createRequestHandler(routes) {
  return async (req, res) => {
    setHeaders(res);
    try {
      const url = new URL(req.url, 'http://localhost');
      if (serveAsset(req, res, url) !== NOT_HANDLED) return;
      if (guardWrite(req, res, url) !== NOT_HANDLED) return;
      if (req.method === 'GET' && req.url === '/api/health') return json(res, 200, { ok: true, mode: 'work' });
      for (const route of routes) {
        if ((await route(req, res, url)) !== NOT_HANDLED) return;
      }
      return json(res, 404, { error: 'Маршрут не найден.' });
    } catch (error) {
      return sendError(req, res, error);
    }
  };
}
