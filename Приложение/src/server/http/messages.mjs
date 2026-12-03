import { createReadStream } from 'node:fs';

export const rawObjectUpload = /^\/api\/manager\/objects\/\d+\/(?:materials|payment-import)(?:\?.*)?$/u;

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 7 * 1024 * 1024) throw httpError(413, 'Запрос слишком большой. Размер файла — не более 5 МБ.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw httpError(400, 'Не удалось прочитать запрос.');
  }
}

function closeIncompleteUpload(req, res) {
  req.pause();
  res.setHeader('Connection', 'close');
  const force = setTimeout(() => req.destroy(), 250);
  force.unref();
  req.socket.once('close', () => clearTimeout(force));
  res.once('finish', () => {
    const afterResponse = setTimeout(() => req.destroy(), 25);
    afterResponse.unref();
  });
}

export function json(res, status, value) {
  const req = res.req;
  if (status >= 400 && req?.method === 'POST' && rawObjectUpload.test(req.url) && !req.complete) {
    closeIncompleteUpload(req, res);
  }
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function attachment(name) {
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase());
  return "attachment; filename*=UTF-8''" + encoded;
}

export function sendDocumentFile(res, file) {
  res.writeHead(200, {
    'Content-Type': file.mime,
    'Content-Length': file.bytes.length,
    'Content-Disposition': attachment(file.name),
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  res.end(file.bytes);
}

export function sendPhoto(res, photo) {
  res.writeHead(200, { 'Content-Type': photo.mime, 'Cache-Control': 'private, no-store' });
  res.end(photo.bytes);
}

export function sendMaterial(res, file, range) {
  if (!range) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + file.size });
    return res.end();
  }
  res.writeHead(range.partial ? 206 : 200, {
    'Content-Type': file.mime,
    'Content-Disposition': attachment(file.name),
    'Content-Length': range.end - range.start + 1,
    'Accept-Ranges': 'bytes',
    ...(range.partial ? { 'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + file.size } : {}),
  });
  const stream = createReadStream(file.path, { start: range.start, end: range.end });
  stream.once('error', () => res.destroy());
  res.once('close', () => stream.destroy());
  stream.pipe(res);
}

export function text(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) {
    throw httpError(400, 'Проверьте поле «' + label + '».');
  }
  return value.trim();
}
