import { once } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const host = '127.0.0.1';
const port = Number(process.env.MAXIMUM_LOCAL_PORT || 4176);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('MAXIMUM_LOCAL_PORT должен содержать номер порта от 1 до 65535.');
}
const origin = `http://${host}:${port}`;
const cabinet = `${origin}/manager/#objects/list`;

async function reuseRunningCabinet() {
  const signal = AbortSignal.timeout(15000);
  const options = { signal, redirect: 'error' };
  try {
    while (true) {
      const response = await fetch(`${origin}/manager/api/health`, options);
      const profile = response.headers.get('X-Maximum-Local');
      if (response.status === 503 && profile === 'starting') {
        await response.body?.cancel();
        await delay(200, undefined, { signal });
        continue;
      }
      const health = response.ok && await response.json();
      if (health?.ok !== true || health.mode !== 'work') break;
      if (profile !== 'cabinet') {
        // Older local runners serve the same manager page without the profile header.
        const page = await fetch(`${origin}/manager/`, options);
        const expected = readFileSync(new URL('../public/manager/index.html', import.meta.url), 'utf8');
        if (!page.ok || await page.text() !== expected) break;
      }
      console.log(`Кабинет уже запущен. ${cabinet}`);
      return true;
    }
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
  }
  throw new Error(`Проверка кабинета на порту ${port} не прошла. Проверьте ${cabinet}`);
}

async function loadExistingCabinet(server) {
  const profile = new URL('../../.env.local', import.meta.url);
  if (existsSync(profile)) process.loadEnvFile(profile);
  const databaseSchema = process.env.MAXIMUM_LOCAL_SCHEMA;
  if (!/^object_demo_[a-z0-9_]{1,51}$/.test(databaseSchema ?? '')) {
    throw new Error('Укажите имя существующей учебной схемы с префиксом object_demo_ в MAXIMUM_LOCAL_SCHEMA.');
  }
  const dataDirectory = process.env.MAXIMUM_LOCAL_DATA_DIR;
  if (!dataDirectory || !statSync(dataDirectory, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error('Укажите существующий каталог вложений в MAXIMUM_LOCAL_DATA_DIR.');
  }

  const database = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || 'postgresql://maximum_test@127.0.0.1:55439/maximum_test';
  const dbUrl = URL.parse(database);
  if (!dbUrl || !['postgres:', 'postgresql:'].includes(dbUrl.protocol)
      || dbUrl.hostname !== host || dbUrl.port !== '55439' || dbUrl.pathname !== '/maximum_test'
      || dbUrl.username !== 'maximum_test' || dbUrl.password || dbUrl.search || dbUrl.hash) {
    throw new Error('Для кабинета требуется локальная база maximum_test.');
  }
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: database, max: 1, connectionTimeoutMillis: 3000 });
  try {
    const schema = await pool.query('SELECT 1 FROM information_schema.schemata WHERE schema_name=$1', [databaseSchema]);
    if (!schema.rowCount) throw new Error('Учебная схема кабинета отсутствует.');
    const users = await pool.query(`SELECT 1 FROM "${databaseSchema}".users LIMIT 1`);
    if (!users.rowCount) throw new Error('В учебной схеме нет существующих пользователей.');
  } finally {
    await pool.end();
  }

  const { createWorkApp } = await import('../src/server/app.mjs');
  const localArrivalPaused = process.env.MAXIMUM_LOCAL_ARRIVAL_PAUSED !== '0';
  return createWorkApp({ database, databaseSchema, dataDirectory, publicBaseUrl: origin, localArrivalPaused, server });
}

async function startLocal() {
  if (await reuseRunningCabinet()) return;
  const starting = (_req, res) => {
    res.writeHead(503, { 'X-Maximum-Local': 'starting', 'Retry-After': '1', 'Cache-Control': 'no-store' });
    res.end();
  };
  const server = createServer(starting);
  try {
    server.listen({ host, port, exclusive: true });
    await once(server, 'listening');
  } catch (error) {
    if (['EADDRINUSE', 'EACCES'].includes(error.code) && await reuseRunningCabinet()) return;
    throw error;
  }

  const app = await loadExistingCabinet(server);
  server.removeListener('request', starting);
  server.prependListener('request', (req, res) => {
    res.setHeader('X-Maximum-Local', 'cabinet');
    if (req.url.startsWith('/manager/api/')) req.url = req.url.slice('/manager'.length);
  });
  process.once('SIGINT', () => app.close());
  process.once('SIGTERM', () => app.close());
  console.log(`Кабинет запущен. ${cabinet}`);
}

try {
  await startLocal();
} catch (error) {
  // Driver errors can contain connection details. Only report their code.
  console.error(error.code || error.message);
  process.exit(1);
}
