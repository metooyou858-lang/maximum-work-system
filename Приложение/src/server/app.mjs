import http from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { permissionKeys } from '../../public/manager/shared/access-policy.js';
import { createPostgresDatabase } from './database/postgres.mjs';
import { migrateDatabase } from './database/schema.mjs';
import { ensurePracticeWorkPlans } from './database/employee-work-plans-migration.mjs';
import { createPasswordHash, minimumPasswordLength, normalizeLogin } from './access/security.mjs';
import { createRequestAccess } from './access/request-access.mjs';
import { createSessionRoutes } from './access/session-routes.mjs';
import { createMailSettings } from './access/mail-settings.mjs';
import { createSettingsRoutes } from './access/settings-routes.mjs';
import { createEmployeePhotos } from './employees/photos.mjs';
import { createProfileRoutes } from './employees/profile-routes.mjs';
import { createResourceRoutes } from './resources/registry-routes.mjs';
import { createRequestHandler } from './http/handler.mjs';
import { createSupplyRoutes } from './logistics/supply-routes.mjs';
import { createWarehouseRoutes } from './logistics/warehouse-routes.mjs';
import { createObjectService } from './objects/objects.mjs';
import { createMapRoutes } from './objects/map-routes.mjs';
import { createMaterialRoutes } from './objects/material-routes.mjs';
import { createObjectRoutes } from './objects/object-routes.mjs';
import { createPlanningRoutes } from './work/planning-routes.mjs';
import { createPracticeRoutes } from './work/practice-routes.mjs';
import { createReportRoutes } from './work/report-routes.mjs';
import { createVisitRoutes } from './work/visit-routes.mjs';
import { ensurePracticeReports } from './work/practice-reports.mjs';
import { ensurePracticeRevisions } from './work/report-revisions.mjs';

const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));

async function initializeDatabase(db, localArrivalPaused, bootstrapAdmin) {
  await migrateDatabase(db);
  if (localArrivalPaused) {
    await ensurePracticeReports(db);
    await ensurePracticeRevisions(db);
    await ensurePracticeWorkPlans(db);
  }
  if (bootstrapAdmin && (await db.prepare('SELECT 1 FROM users LIMIT 1').get()) === undefined) {
    const login = normalizeLogin(bootstrapAdmin.login);
    if (!login || typeof bootstrapAdmin.password !== 'string' || bootstrapAdmin.password.length < minimumPasswordLength)
      throw new Error(`Для первого руководителя нужны логин и пароль не короче ${minimumPasswordLength} символов.`);
    await db.transaction(async (transaction) => {
      const created = await transaction
        .prepare('INSERT INTO users (login, password_hash, role, status, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id')
        .run(login, createPasswordHash(bootstrapAdmin.password), 'employee', 'active', new Date().toISOString());
      await transaction.prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,unnest(?::TEXT[])').run(
        created.lastInsertRowid,
        permissionKeys.filter((key) => key !== 'submit_object_documents')
      );
    });
  }
}

export async function createWorkApp({
  database = process.env.DATABASE_URL,
  databaseSchema,
  dataDirectory = process.env.DATA_DIR || join(projectRoot, 'data'),
  bootstrapAdmin,
  yandexMapsApiKey = process.env.YANDEX_MAPS_API_KEY,
  yandexGeocoderApiKey = process.env.YANDEX_GEOCODER_API_KEY,
  publicBaseUrl = process.env.PUBLIC_BASE_URL,
  localArrivalPaused = false,
  server = http.createServer(),
} = {}) {
  if (!database) throw new Error('DATABASE_URL не настроен.');
  const db = createPostgresDatabase(database, { searchPath: databaseSchema });
  await initializeDatabase(db, localArrivalPaused, bootstrapAdmin);

  const access = createRequestAccess(db);
  const objectService = createObjectService(db, { dataDirectory, localArrivalPaused });
  const photos = createEmployeePhotos(db, dataDirectory);
  const routes = [
    createSessionRoutes(db, access),
    createMapRoutes(access, yandexMapsApiKey, yandexGeocoderApiKey),
    createProfileRoutes(db, access, photos),
    createPlanningRoutes(db, access, objectService, localArrivalPaused),
    ...(localArrivalPaused ? [createPracticeRoutes(db, access, objectService)] : []),
    createVisitRoutes(db, access, objectService, localArrivalPaused),
    createReportRoutes(db, access, objectService, localArrivalPaused),
    createSettingsRoutes(db, access, createMailSettings(dataDirectory), publicBaseUrl),
    createSupplyRoutes(access),
    createWarehouseRoutes(db, access),
    createMaterialRoutes(db, access, dataDirectory, publicBaseUrl),
    createObjectRoutes(access, objectService, localArrivalPaused),
    createResourceRoutes(db, access, photos),
  ];
  server.on('request', createRequestHandler(routes));
  const close = () =>
    new Promise((resolve) =>
      server.close(async () => {
        await db.close();
        resolve();
      })
    );
  return { server, db, close };
}
