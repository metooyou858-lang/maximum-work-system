import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicAssetFor } from '../../src/server/public-assets.mjs';

test('каждый модуль кабинета доступен с правильным типом по обоим публичным префиксам', () => {
  const directory = fileURLToPath(new URL('../../public/manager/', import.meta.url));
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue;
    const file = relative(directory, join(entry.parentPath, entry.name)).split(sep).join('/');
    for (const prefix of ['/', '/manager/']) {
      const url = prefix + file;
      assert.deepEqual(publicAssetFor(url), { file, type: 'text/javascript; charset=utf-8' }, url);
    }
  }
});
