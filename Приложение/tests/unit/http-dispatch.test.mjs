import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { createRequestHandler, NOT_HANDLED } from '../../src/server/http/handler.mjs';

test('HTTP dispatcher continues only after an explicit route miss', async t => {
  const calls = [];
  const server = createServer(createRequestHandler([
    () => { calls.push('miss'); return NOT_HANDLED; },
    async (req, res) => {
      calls.push('handled');
      if (req.url !== '/stream') return NOT_HANDLED;
      // A handler can return before the response stream has finished.
      setImmediate(() => res.end('stream contents'));
    },
    () => { calls.push('last'); return NOT_HANDLED; },
  ]));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const stream = await fetch(base + '/stream');
  assert.equal(await stream.text(), 'stream contents');
  assert.deepEqual(calls.splice(0), ['miss', 'handled']);

  const missing = await fetch(base + '/missing');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Маршрут не найден.' });
  assert.deepEqual(calls, ['miss', 'handled', 'last']);
});
