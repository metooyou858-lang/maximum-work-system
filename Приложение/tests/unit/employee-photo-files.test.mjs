import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createEmployeePhotos } from '../../src/server/employees/photos.mjs';

function uploadFixture(t) {
  const temp = fs.mkdtempDisposableSync(join(tmpdir(), 'maximum-photo-'));
  t.after(() => temp.remove());
  const directory = join(temp.path, 'employee-photos');
  const photos = createEmployeePhotos(undefined, temp.path);
  const photo = { extension: 'jpg', mime: 'image/jpeg', bytes: Buffer.from([0xff, 0xd8, 0xff]) };
  const tx = { prepare: () => ({ get: async () => ({ photo_file: null }) }) };
  const upload = () => photos.withPhotoChange(photo, replace => replace(tx, 1, '2026-01-01'));
  return { directory, upload };
}

function mockBuiltin(t, module, name, implementation) {
  const method = t.mock.method(module, name, implementation);
  syncBuiltinESMExports();
  t.after(() => {
    method.mock.restore();
    syncBuiltinESMExports();
  });
}

test('ошибка во время записи фотографии удаляет частичный файл', async t => {
  const { directory, upload } = uploadFixture(t);
  const write = fs.writeFileSync;
  mockBuiltin(t, fs, 'writeFileSync', (target, bytes, options) => {
    write(target, bytes.subarray(0, 1), options);
    throw Object.assign(new Error('Недостаточно места'), { code: 'ENOSPC' });
  });

  await assert.rejects(upload, { code: 'ENOSPC' });
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('ошибка закрытия новой фотографии удаляет незавершённый файл', async t => {
  const { directory, upload } = uploadFixture(t);
  const close = fs.closeSync;
  mockBuiltin(t, fs, 'closeSync', fd => {
    close(fd);
    throw Object.assign(new Error('Ошибка закрытия'), { code: 'EIO' });
  });

  await assert.rejects(upload, { code: 'EIO' });
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('совпадение имени фотографии сохраняет существующий файл', async t => {
  const { directory, upload } = uploadFixture(t);
  const random = Buffer.alloc(18);
  const existing = join(directory, random.toString('hex') + '.jpg');
  fs.mkdirSync(directory);
  fs.writeFileSync(existing, 'исходная фотография');
  mockBuiltin(t, crypto, 'randomBytes', () => random);

  await assert.rejects(upload, { code: 'EEXIST' });
  assert.equal(fs.readFileSync(existing, 'utf8'), 'исходная фотография');
});
