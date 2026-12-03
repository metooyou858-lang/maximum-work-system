import { randomBytes, createHash } from 'node:crypto';
import { mkdir, open, unlink, stat } from 'node:fs/promises';
import { join } from 'node:path';

export const materialLimits = Object.freeze({ photo: 10 * 1024 ** 2, document: 20 * 1024 ** 2, video: 100 * 1024 ** 2, slots: 100, total: 1024 ** 3, header: 12 * 1024, timeout: 180000 });
const formats = {
  jpg: ['image/jpeg', 'photo'], jpeg: ['image/jpeg', 'photo'], png: ['image/png', 'photo'], webp: ['image/webp', 'photo'],
  pdf: ['application/pdf', 'document'], doc: ['application/msword', 'document'], docx: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'document'],
  xls: ['application/vnd.ms-excel', 'document'], xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'document'],
  mp4: ['video/mp4', 'video'], webm: ['video/webm', 'video'], mov: ['video/quicktime', 'video'],
};
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const strict = (input, keys) => { if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !keys.includes(key))) fail(400, 'Проверьте данные материала.'); };
export function materialCaption(value) {
  if (typeof value !== 'string' || value.length > 2000 || !value.isWellFormed()) fail(400, 'Пояснение должно быть текстом не длиннее 2000 символов.');
  return value.trim();
}
export function materialMetadata(encoded) {
  if (typeof encoded !== 'string' || Buffer.byteLength(encoded) > materialLimits.header || !encoded.length || encoded.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) fail(400, 'Не удалось прочитать сведения о файле.');
  let value;
  try { const bytes = Buffer.from(encoded, 'base64'); if (bytes.toString('base64') !== encoded) throw new Error(); value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { fail(400, 'Не удалось прочитать сведения о файле.'); }
  strict(value, ['name', 'mime', 'caption', 'client_upload_id']);
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200 || !value.name.isWellFormed() || /[\x00-\x1f\x7f\\/]/.test(value.name)) fail(400, 'Проверьте название файла: не более 200 символов.');
  if (typeof value.client_upload_id !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(value.client_upload_id)) fail(400, 'Не удалось определить попытку загрузки. Повторно выберите файл.');
  const name = value.name.trim(); const extension = name.toLowerCase().split('.').at(-1); const format = formats[extension];
  if (!format || value.mime !== format[0]) fail(415, 'Формат файла не поддерживается или не соответствует его названию.');
  return { name, mime: format[0], kind: format[1], extension, max: materialLimits[format[1]], caption: materialCaption(value.caption === undefined ? '' : value.caption), client_upload_id: value.client_upload_id.toLowerCase() };
}
export function materialSignature(metadata, bytes) {
  const starts = values => bytes.subarray(0, values.length).equals(Buffer.from(values));
  switch (metadata.extension) {
    case 'jpg': case 'jpeg': return starts([255, 216, 255]);
    case 'png': return starts([137, 80, 78, 71, 13, 10, 26, 10]);
    case 'webp': return bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
    case 'pdf': return bytes.toString('ascii', 0, 5) === '%PDF-';
    case 'doc': case 'xls': return starts([208, 207, 17, 224, 161, 177, 26, 225]);
    case 'docx': case 'xlsx': return starts([80, 75, 3, 4]);
    case 'webm': return starts([26, 69, 223, 163]) && bytes.includes(Buffer.from('webm'));
    case 'mp4': case 'mov': return bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp' && (metadata.extension !== 'mov' || bytes.toString('ascii', 8, 12) === 'qt  ');
    default: return false;
  }
}
export function materialRange(header, size) {
  if (header === undefined) return { start: 0, end: size - 1, partial: false };
  const match = typeof header === 'string' && /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  let end = match[1] ? match[2] ? Number(match[2]) : size - 1 : size - 1;
  if (![start, end].every(Number.isSafeInteger) || start < 0 || start >= size || end < start || (!match[1] && Number(match[2]) <= 0)) return null;
  end = Math.min(end, size - 1);
  return { start, end, partial: true };
}
const represented = row => ({ id: Number(row.id), object_id: Number(row.object_id), name: row.name, mime: row.mime, kind: row.kind, size: Number(row.size), caption: row.caption, version: row.version, uploaded_at: row.uploaded_at, uploaded_by: Number(row.uploaded_by), archived_at: row.archived_at });

export function createMaterialService(db, { dataDirectory, limits = materialLimits } = {}) {
  const directory = dataDirectory && join(dataDirectory, 'object-materials');
  const uploadingUsers = new Set(); let activeUploads = 0;
  const actor = async (tx, user, write = false) => {
    if (!await tx.prepare("SELECT id FROM users WHERE id=? AND status='active' FOR SHARE").get(user.id)) fail(403, 'Доступ к материалам больше не разрешён.');
    const permissions = (await tx.prepare('SELECT permission FROM user_permissions WHERE user_id=?').all(user.id)).map(row => row.permission);
    if (!permissions.includes('view_objects') || (write && !permissions.includes('edit_objects'))) fail(403, 'Нет права на это действие с материалами объекта.');
    return { ...user, permissions };
  };
  const object = async (tx, id, lock = false) => { if (!await tx.prepare(`SELECT id FROM work_objects WHERE id=?${lock ? ' FOR UPDATE' : ''}`).get(id)) fail(404, 'Объект не найден.'); };
  const audit = (tx, user, event, objectId, material) => tx.prepare("INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,?,?,'object',?,?)").run(user.id, event, new Date().toISOString(), objectId, JSON.stringify({ material_id: Number(material.id), material_name: material.name }));
  const ownedCleanup = async path => {
    await unlink(path.path).catch(() => {});
  };
  return {
    async list(objectId, user, archived = false) {
      const live = await actor(db, user, archived); await object(db, objectId);
      const rows = await db.prepare(`SELECT * FROM object_materials WHERE object_id=? AND archived_at IS ${archived ? 'NOT ' : ''}NULL ORDER BY uploaded_at DESC,id DESC`).all(objectId);
      const usage = await db.prepare('SELECT COUNT(*)::INTEGER AS slots,COALESCE(SUM(size),0)::BIGINT AS bytes,COUNT(*) FILTER(WHERE archived_at IS NULL)::INTEGER AS active FROM object_materials WHERE object_id=?').get(objectId);
      return { materials: rows.map(represented), active_count: usage.active, ...(live.permissions.includes('edit_objects') ? { archived_count: usage.slots - usage.active, used_slots: usage.slots, used_bytes: Number(usage.bytes), max_slots: limits.slots, max_bytes: limits.total } : {}) };
    },
    async upload(objectId, req, user) {
      await actor(db, user, true); await object(db, objectId);
      const metadata = materialMetadata(req.headers['x-material-metadata']);
      const maximum = Math.min(metadata.max, limits[metadata.kind]);
      const length = req.headers['content-length'];
      if (length !== undefined && (!/^\d+$/.test(length) || !Number.isSafeInteger(Number(length)))) fail(400, 'Проверьте размер файла.');
      if (length !== undefined && Number(length) > maximum) fail(413, 'Файл превышает допустимый размер.');
      if (activeUploads >= 2 || uploadingUsers.has(String(user.id))) fail(429, 'Другая загрузка ещё выполняется. Повторите после её завершения.');
      if (!directory) fail(500, 'Хранилище материалов недоступно.');
      activeUploads++; uploadingUsers.add(String(user.id));
      let handle; let owned; let timer; let committed = false; let reused = false; let insertionStarted = false;
      try {
        await mkdir(directory, { recursive: true });
        const name = `${randomBytes(18).toString('hex')}.${metadata.extension}`; const path = join(directory, name);
        handle = await open(path, 'wx', 0o600); owned = { path, name };
        let size = 0; let head = Buffer.alloc(0); const hash = createHash('sha256');
        timer = setTimeout(() => req.destroy(), limits.timeout); timer.unref?.();
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
          size += chunk.length; if (size > maximum) fail(413, 'Файл превышает допустимый размер.');
          if (head.length < 65536) head = Buffer.concat([head, chunk.subarray(0, 65536 - head.length)]);
          hash.update(chunk);
          let offset = 0; while (offset < chunk.length) { const written = (await handle.write(chunk, offset, chunk.length - offset)).bytesWritten; if (!written) fail(500, 'Не удалось сохранить файл материала.'); offset += written; }
        }
        clearTimeout(timer); await handle.close(); handle = null;
        if (!size) fail(400, 'Выбран пустой файл.');
        if (length !== undefined && Number(length) !== size) fail(400, 'Файл передан не полностью.');
        if (!materialSignature(metadata, head)) fail(415, 'Содержимое файла не соответствует выбранному формату.');
        const fingerprint = createHash('sha256').update(JSON.stringify([metadata.name, metadata.mime, metadata.caption, hash.digest('hex')])).digest('hex');
        const result = await db.transaction(async tx => {
          const live = await actor(tx, user, true); await object(tx, objectId, true);
          const previous = await tx.prepare('SELECT * FROM object_materials WHERE object_id=? AND uploaded_by=? AND client_upload_id=?').get(objectId, user.id, metadata.client_upload_id);
          if (previous) { if (previous.fingerprint !== fingerprint) fail(409, 'Эта попытка загрузки уже сохранена с другим содержимым.'); reused = true; return represented(previous); }
          const usage = await tx.prepare('SELECT COUNT(*)::INTEGER AS slots,COALESCE(SUM(size),0)::BIGINT AS bytes FROM object_materials WHERE object_id=?').get(objectId);
          if (usage.slots >= limits.slots || Number(usage.bytes) + size > limits.total) fail(409, 'Достигнут предел материалов объекта, включая архив: 100 файлов и 1 ГиБ.');
          const now = new Date().toISOString();
          insertionStarted = true;
          const row = await tx.prepare('INSERT INTO object_materials(object_id,name,mime,kind,size,stored_name,caption,fingerprint,client_upload_id,uploaded_by,uploaded_at,updated_by,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING *').get(objectId, metadata.name, metadata.mime, metadata.kind, size, name, metadata.caption, fingerprint, metadata.client_upload_id, user.id, now, user.id, now);
          await audit(tx, live, 'upload_object_material', objectId, row); return represented(row);
        });
        committed = true; if (reused) await ownedCleanup(owned);
        return { material: result, reused };
      } catch (error) {
        req.pause?.();
        if (handle) await handle.close().catch(() => {});
        // Once INSERT may have reached PostgreSQL, a missing row on another connection
        // cannot prove rollback: a delayed COMMIT may still publish it. Keep that file.
        if (owned && !committed && !insertionStarted) await ownedCleanup(owned);
        throw error;
      } finally { clearTimeout(timer); activeUploads--; uploadingUsers.delete(String(user.id)); }
    },
    async change(objectId, materialId, input, user, action = 'caption') {
      strict(input, action === 'caption' ? ['version', 'caption'] : ['version']);
      if (!Number.isInteger(input.version) || input.version < 1) fail(400, 'Обновите материал перед изменением.');
      const caption = action === 'caption' ? materialCaption(input.caption) : null;
      return db.transaction(async tx => {
        const live = await actor(tx, user, true);
        const row = await tx.prepare('SELECT * FROM object_materials WHERE id=? AND object_id=? FOR UPDATE').get(materialId, objectId);
        if (!row) fail(404, 'Материал не найден.');
        if (row.version !== input.version) fail(409, 'Материал изменился. Ваше пояснение сохранено в форме; загрузите текущие сведения.');
        if ((action === 'caption' && row.caption === caption) || (action === 'archive' && row.archived_at) || (action === 'restore' && !row.archived_at)) return represented(row);
        const now = new Date().toISOString();
        const changed = action === 'caption'
          ? await tx.prepare('UPDATE object_materials SET caption=?,version=version+1,updated_by=?,updated_at=? WHERE id=? RETURNING *').get(caption, user.id, now, materialId)
          : await tx.prepare('UPDATE object_materials SET archived_at=?,archived_by=?,version=version+1,updated_by=?,updated_at=? WHERE id=? RETURNING *').get(action === 'archive' ? now : null, action === 'archive' ? user.id : null, user.id, now, materialId);
        await audit(tx, live, { caption: 'update_object_material_caption', archive: 'archive_object_material', restore: 'restore_object_material' }[action], objectId, changed);
        return represented(changed);
      });
    },
    async file(objectId, materialId, user) {
      const live = await actor(db, user);
      const row = await db.prepare('SELECT * FROM object_materials WHERE id=? AND object_id=?').get(materialId, objectId);
      if (!row || (row.archived_at && !live.permissions.includes('edit_objects'))) fail(404, 'Материал не найден.');
      if (!directory || !/^[a-f0-9]{36}\.(jpg|jpeg|png|webp|pdf|doc|docx|xls|xlsx|mp4|webm|mov)$/.test(row.stored_name)) fail(404, 'Файл материала не найден.');
      const path = join(directory, row.stored_name);
      const info = await stat(path).catch(() => null);
      if (!info?.isFile() || info.size !== Number(row.size)) fail(404, 'Файл материала не найден.');
      return { path, name: row.name, mime: row.mime, size: Number(row.size) };
    },
  };
}
