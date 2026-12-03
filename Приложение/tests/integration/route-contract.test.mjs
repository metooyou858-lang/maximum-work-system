import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture } from './work-cabinet-fixture.mjs';

test('маршруты сохраняют правила для query, методов и вложенных ресурсов', () =>
  fixture(async ({ request, owner, create }) => {
    const object = await create();
    const objects = '/api/manager/objects';
    const cases = [
      ['GET', '/api/auth/session', 200],
      ['GET', '/api/auth/session?extra=1', 404],
      ['GET', '/api/manager/map-config?extra=1', 404],
      ['GET', objects + '?extra=1', 200],
      ['DELETE', objects + '/' + object.id, 405],
      ['DELETE', objects + '/' + object.id + '/materials', 405],
      ['DELETE', '/api/manager/equipment/1', 404],
      ['GET', objects + '/' + object.id + '/materials?extra=1', 400],
      ['GET', objects + '/' + object.id + '/supply-requests', 200],
      ['GET', objects + '/' + object.id + '/practice-reports', 404],
    ];
    for (const [method, path, status] of cases) {
      const response = await request(path, undefined, owner, method);
      assert.equal(response.status, status, method + ' ' + path);
    }
  })
);
