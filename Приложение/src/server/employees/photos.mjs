import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { httpError } from '../http/messages.mjs';

const formats = {
  'image/jpeg': { extension: 'jpg', signature: (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  'image/png': {
    extension: 'png',
    signature: (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  'image/webp': {
    extension: 'webp',
    signature: (bytes) => bytes.subarray(0, 4).equals(Buffer.from('RIFF')) && bytes.subarray(8, 12).equals(Buffer.from('WEBP')),
  },
};

export function photoFor(input) {
  if (input === undefined) return null;
  if (!input || typeof input !== 'object' || typeof input.type !== 'string' || typeof input.base64 !== 'string') {
    throw httpError(400, 'Не удалось прочитать фотографию.');
  }
  const format = Object.hasOwn(formats, input.type) && formats[input.type];
  const bytes = Buffer.from(input.base64, 'base64');
  if (!format || !bytes.length || bytes.length > 5 * 1024 * 1024 || !format.signature(bytes)) {
    throw httpError(400, 'Загрузите JPG, PNG или WebP размером до 5 МБ.');
  }
  return { bytes, mime: input.type, extension: format.extension };
}

export function createEmployeePhotos(db, dataDirectory) {
  const photoDirectory = join(dataDirectory, 'employee-photos');
  const createPhotoFile = (photo) => {
    const name = `${randomBytes(18).toString('hex')}.${photo.extension}`;
    mkdirSync(photoDirectory, { recursive: true });
    const path = join(photoDirectory, name);
    const fd = openSync(path, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, photo.bytes);
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
    return name;
  };
  const readPhoto = async (tx, employeeId) => {
    const photo = await tx.prepare('SELECT photo_file, photo_mime FROM work_employees WHERE id=? FOR SHARE').get(employeeId);
    return photo?.photo_file && photo.photo_mime
      ? { mime: photo.photo_mime, bytes: readFileSync(join(photoDirectory, photo.photo_file)) }
      : null;
  };

  const discardOldPhoto = async (employeeId, name) => {
    if (!name) return;
    // A commit can succeed even when its acknowledgement is lost.
    // Lock the row before unlinking so uploads and downloads see the same file.
    await db.transaction(async (tx) => {
      await tx.prepare('SELECT id FROM work_employees WHERE id=? FOR SHARE').get(employeeId);
      const used = await tx.prepare('SELECT 1 FROM work_employees WHERE photo_file=? LIMIT 1').get(name);
      if (!used) rmSync(join(photoDirectory, name), { force: true });
    });
  };

  // Both the permission check and the photo reference update belong to the caller's transaction.
  async function withPhotoChange(photo, runTransaction) {
    let employeeId, previousFile, newFile;
    async function replace(tx, id, now) {
      if (!photo) return;
      employeeId = id;
      const row = await tx.prepare('SELECT photo_file FROM work_employees WHERE id=? FOR UPDATE').get(id);
      previousFile = row.photo_file;
      newFile = createPhotoFile(photo);
      await tx
        .prepare('UPDATE work_employees SET photo_file=?,photo_mime=?,updated_at=? WHERE id=?')
        .run(newFile, photo.mime, now, id);
    }
    let result;
    try {
      result = await runTransaction(replace);
    } catch (error) {
      await discardOldPhoto(employeeId, newFile);
      throw error;
    }
    await discardOldPhoto(employeeId, previousFile);
    return result;
  }

  return { readPhoto, withPhotoChange };
}
