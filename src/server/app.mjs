import http from 'node:http';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, createReadStream } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { createPostgresDatabase } from './database/postgres.mjs';
import { migrateDatabase } from './database/schema.mjs';
import { createPasswordHash, digestToken, minimumPasswordLength, normalizeLogin, verifyPassword } from './security.mjs';
import { canReturnReport, ensurePracticeRevisions, reviseReport, revisionProjection } from './report-revisions.mjs';
import * as warehouse from './warehouse.mjs';
import * as custody from './equipment-custody.mjs';
import { additionAvailableSql, appendReport, appendVisitReport, listVisitWarehouseItems, reportAssignmentSql, submitReport, submitVisitReport, todaySql } from './work-reports.mjs';
import { ensurePracticeReports, listPracticeReports, readPracticeDraft, readPracticeReport, recordPracticeEvent, submitPracticeReport } from './practice-reports.mjs';
import { recordVisitEvent } from './visit-events.mjs';
import { ensurePracticeWorkPlans } from './database/employee-work-plans-migration.mjs';
import { dayWorkPlans, listEmployeeWorkPlans, lockEmployeeSchedule, removeAssignmentPlanDate, saveEmployeePlan } from './employee-work-plans.mjs';
import { assignmentHasWork, assignmentSelect, assignmentStatus, listVisits, readVisit, recordVisit } from './work-visits.mjs';
import { readEmployeeYearSummary } from './employee-year-summary.mjs';
import { readReportFile, siteReportEquipment, uploadReportFile } from './report-measurements.mjs';
import * as supply from './supply.mjs';
import { canEditDocumentRequirements, canReadDocumentRequirements, createObjectService } from './objects.mjs';
import { employeeDocumentTasks, listDocumentAssignees } from './object-documents.mjs';
import { readContactLevels, saveContactLevels } from './contact-levels.mjs';
import { readEmployeeProfile, updateEmployeeProfile } from './employee-profile.mjs';
import { canEditField, canSubmitObjectDocuments, permissionKeys } from '../../public/manager/access-policy.js';
import { createMaterialService, materialRange } from './object-materials.mjs';
import { createPaymentImport } from './object-payment-import.mjs';
import { lockPermissionSnapshot, setEmployeePermissions, validatePermissions } from './access.mjs';

const projectRoot = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const publicDirectory = join(projectRoot, 'public', 'manager');
const sessionDays = 7;
const privacyPolicyVersion = 'Тестовая политика 1.0';
const rawObjectUpload = /^\/api\/manager\/objects\/\d+\/(?:materials|payment-import)(?:\?.*)?$/u;

export async function createWorkApp({ database = process.env.DATABASE_URL, databaseSchema, dataDirectory = process.env.DATA_DIR || join(projectRoot, 'data'), bootstrapAdmin, yandexMapsApiKey = process.env.YANDEX_MAPS_API_KEY, yandexGeocoderApiKey = process.env.YANDEX_GEOCODER_API_KEY, publicBaseUrl = process.env.PUBLIC_BASE_URL, localArrivalPaused = false, server = http.createServer() } = {}) {
  if (!database) throw new Error('DATABASE_URL не настроен.');
  const db = createPostgresDatabase(database, { searchPath: databaseSchema });
  await migrateDatabase(db);
  if (localArrivalPaused) {
    await ensurePracticeReports(db);
    await ensurePracticeRevisions(db);
    await ensurePracticeWorkPlans(db);
  }
  if (bootstrapAdmin && await db.prepare('SELECT 1 FROM users LIMIT 1').get() === undefined) {
    const login = normalizeLogin(bootstrapAdmin.login);
    if (!login || typeof bootstrapAdmin.password !== 'string' || bootstrapAdmin.password.length < minimumPasswordLength) throw new Error(`Для первого руководителя нужны логин и пароль не короче ${minimumPasswordLength} символов.`);
    await db.transaction(async transaction => {
      const created = await transaction.prepare('INSERT INTO users (login, password_hash, role, status, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id').run(login, createPasswordHash(bootstrapAdmin.password), 'employee', 'active', new Date().toISOString());
      await transaction.prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,unnest(?::TEXT[])')
        .run(created.lastInsertRowid, permissionKeys.filter(key => key !== 'submit_object_documents'));
    });
  }
  const json = (res, status, value) => {
    const req = res.req;
    if (status >= 400 && req?.method === 'POST' && rawObjectUpload.test(req.url) && !req.complete) {
      req.pause(); res.setHeader('Connection', 'close');
      const socket = req.socket; const force = setTimeout(() => req.destroy(), 250); force.unref();
      socket.once('close', () => clearTimeout(force));
      res.once('finish', () => { const afterResponse = setTimeout(() => req.destroy(), 25); afterResponse.unref(); });
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value));
  };
  const objectService = createObjectService(db, { dataDirectory, localArrivalPaused });
  const sendDocumentFile = (res, file) => {
    const name = encodeURIComponent(file.name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
    res.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': file.bytes.length, 'Content-Disposition': `attachment; filename*=UTF-8''${name}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
    return res.end(file.bytes);
  };
  const materialService = createMaterialService(db, { dataDirectory });
  const importPayment = createPaymentImport();
  const tokenHash = token => digestToken(token, 'maximum-session-v1');
  const requestTokenHash = req => tokenHash((req.headers.authorization || '').replace(/^Bearer /, ''));
  const activationTokenHash = token => digestToken(token, 'maximum-activation-v1');
  const currentUser = async req => {
    const row = await db.prepare("SELECT u.id, u.login, u.role, u.employee_id, u.password_change_required, s.session_kind, COALESCE(array_agg(p.permission) FILTER (WHERE p.permission IS NOT NULL), '{}') AS permissions FROM work_sessions s JOIN users u ON u.id=s.user_id LEFT JOIN user_permissions p ON p.user_id=u.id WHERE s.token_hash=? AND s.expires_at>? AND u.status=? GROUP BY u.id, s.session_kind").get(requestTokenHash(req), Date.now(), 'active');
    return row || null;
  };
  const audit = (userId, event) => db.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(userId, event, new Date().toISOString());
  const readJson = async req => { const chunks = []; let size = 0; for await (const chunk of req) { size += chunk.length; if (size > 7 * 1024 * 1024) { const error = new Error('Запрос слишком большой. Размер файла — не более 5 МБ.'); error.status = 413; throw error; } chunks.push(chunk); } try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { const error = new Error('Не удалось прочитать запрос.'); error.status = 400; throw error; } };
  const hasPermission = (user, permission) => user.permissions.includes(permission)
    || (permission === 'view_warehouse' && user.permissions.includes('manage_warehouse'));
  const requirePermission = (permission, alternative) => async req => {
    const user = await currentUser(req);
    if (!user) { const error = new Error('auth'); error.status = 401; throw error; }
    if (user.password_change_required || user.session_kind !== 'full') { const error = new Error('Сначала задайте новый пароль.'); error.status = 403; throw error; }
    if (!hasPermission(user, permission) && !alternative?.(user)) { const error = new Error('role'); error.status = 403; throw error; }
    return user;
  };
  const requireManager = requirePermission('manage_employees');
  const requireEmployee = async req => {
    const user = await currentUser(req);
    if (!user) { const error = new Error('auth'); error.status = 401; throw error; }
    if (user.password_change_required || user.session_kind !== 'full') { const error = new Error('Сначала задайте новый пароль.'); error.status = 403; throw error; }
    if (!user.employee_id || !user.permissions.includes('employee_cabinet')) { const error = new Error('role'); error.status = 403; throw error; }
    return user;
  };
  const canOrganizeSupply = user => hasPermission(user, 'view_objects') && hasPermission(user, 'manage_supply_requests');
  const canReadSupplyWarehouse = user => hasPermission(user, 'view_warehouse');
  const canManageWarehouse = user => hasPermission(user, 'manage_warehouse');
  const canReadSupplyCatalog = user => canReadSupplyWarehouse(user) || canOrganizeSupply(user);
  const canUseEmployeeCabinet = user => hasPermission(user, 'employee_cabinet');
  const canWorkAsEmployee = user => user.employee_id && canUseEmployeeCabinet(user);
  const requireSupplyOrganizer = async req => {
    const user = await requirePermission('manage_supply_requests')(req);
    if (!canOrganizeSupply(user)) { const error = new Error('role'); error.status = 403; throw error; }
    return user;
  };
  const withCurrentAccess = (req, actor, permits, run) => db.transaction(async tx => {
    await lockPermissionSnapshot(tx);
    const active = await tx.prepare(`SELECT u.id,u.employee_id FROM users u JOIN work_sessions s ON s.user_id=u.id
      WHERE u.id=? AND u.status='active' AND NOT u.password_change_required
        AND s.token_hash=? AND s.expires_at>? AND s.session_kind='full' FOR SHARE OF u`)
      .get(actor.id, requestTokenHash(req), Date.now());
    if (!active) { const error = new Error('role'); error.status = 403; throw error; }
    const rights = await tx.prepare('SELECT permission FROM user_permissions WHERE user_id=?').all(active.id);
    const current = { ...active, permissions: rights.map(row => row.permission) };
    if (!permits(current)) { const error = new Error('role'); error.status = 403; throw error; }
    return run(tx, current);
  });
  const withWarehouseWrite = async (req, run) => {
    const actor = await requirePermission('manage_warehouse')(req);
    const input = await readJson(req);
    return withCurrentAccess(req, actor, canManageWarehouse, (tx, active) => run(tx, active, input));
  };
  const workDate = value => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) { const error = new Error('Проверьте дату рабочего дня.'); error.status = 400; throw error; }
    return value;
  };
  const mailSettingsPath = join(dataDirectory, 'mail-settings.json');
  const mailSettingsKey = /^[0-9a-f]{64}$/i.test(process.env.MAIL_SETTINGS_KEY || '') ? Buffer.from(process.env.MAIL_SETTINGS_KEY, 'hex') : null;
  const readMailSettings = () => { if (!mailSettingsKey) return null; try { const payload = JSON.parse(readFileSync(mailSettingsPath, 'utf8')); const decipher = createDecipheriv('aes-256-gcm', mailSettingsKey, Buffer.from(payload.iv, 'hex')); decipher.setAuthTag(Buffer.from(payload.tag, 'hex')); return JSON.parse(Buffer.concat([decipher.update(Buffer.from(payload.data, 'hex')), decipher.final()]).toString('utf8')); } catch { return null; } };
  const writeMailSettings = settings => { if (!mailSettingsKey) return false; const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', mailSettingsKey, iv); const data = Buffer.concat([cipher.update(JSON.stringify(settings), 'utf8'), cipher.final()]); mkdirSync(dirname(mailSettingsPath), { recursive: true }); writeFileSync(mailSettingsPath, JSON.stringify({ iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), data: data.toString('hex') }), { mode: 0o600 }); return true; };
  const mailTransport = settings => nodemailer.createTransport({ host: settings.host, port: settings.port, secure: settings.secure, auth: { user: settings.username, pass: settings.password }, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 15000 });
  const mailError = error => {
    const response = String(error?.response || '');
    const reason = /WebLoginRequired|log in (?:with|through) your web browser/i.test(response) ? 'web_login_required' : /InvalidSecondFactor|application-specific password required/i.test(response) ? 'invalid_second_factor' : 'other';
    console.error('SMTP provider error', { code: error?.code, responseCode: error?.responseCode, command: error?.command, reason });
    const message = reason === 'web_login_required'
      ? 'Google временно требует дополнительного подтверждения входа в аккаунт.'
      : reason === 'invalid_second_factor' || error?.responseCode === 535
        ? 'Google не принял пароль приложения.'
        : 'Не удалось подключиться к почтовому сервису. Проверьте сервер, порт и защищённое соединение.';
    const result = new Error(message);
    result.status = 502;
    return result;
  };
  const text = (value, label) => {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 200) { const error = new Error(`Проверьте поле «${label}».`); error.status = 400; throw error; }
    return value.trim();
  };
  const resources = {
    employees: { table: 'work_employees', permission: 'manage_employees', fields: ['full_name', 'position', 'email', 'phone', 'birth_date', 'clothing_size', 'shoe_size', 'privacy_policy_version', 'privacy_confirmed_at'], labels: { full_name: 'ФИО', position: 'Должность', email: 'Личный email', phone: 'Телефон', birth_date: 'Дата рождения', clothing_size: 'Размер одежды', shoe_size: 'Размер обуви', privacy_confirmed_at: 'Подтверждение политики' } },
    equipment: { table: 'work_equipment', permission: 'manage_equipment', fields: ['name', 'inventory_number', 'equipment_type'], labels: { name: 'Название', inventory_number: 'Инвентарный номер', equipment_type: 'Тип оборудования' } },
  };
  const resourceFor = pathname => {
    const match = /^\/api\/manager\/(employees|equipment)(?:\/(\d+))?$/.exec(pathname);
    return match ? { key: match[1], id: match[2] ? Number(match[2]) : null, ...resources[match[1]] } : null;
  };
  const employeeResourceSelect = `SELECT e.id, ${resources.employees.fields.map(field => 'e.' + field).join(', ')},
    e.photo_file, e.photo_mime, e.created_at, e.updated_at, a.state AS access_state, a.permissions
    FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id`;
  const equipmentResourceSelect = 'SELECT ' + custody.equipmentFields + custody.equipmentJoins;
  const readResourceRecord = async (resource, id) => {
    const record = resource.key === 'employees'
      ? await db.prepare(employeeResourceSelect + ' WHERE e.id=?').get(id)
      : await db.prepare(equipmentResourceSelect + ' WHERE e.id=?').get(id);
    return record;
  };
  const photoFor = input => {
    if (input === undefined) return null;
    if (!input || typeof input !== 'object' || typeof input.type !== 'string' || typeof input.base64 !== 'string') { const error = new Error('Не удалось прочитать фотографию.'); error.status = 400; throw error; }
    const allowed = { 'image/jpeg': { extension: 'jpg', signature: bytes => bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff }, 'image/png': { extension: 'png', signature: bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }, 'image/webp': { extension: 'webp', signature: bytes => bytes.subarray(0, 4).equals(Buffer.from('RIFF')) && bytes.subarray(8, 12).equals(Buffer.from('WEBP')) } };
    const format = Object.hasOwn(allowed,input.type) && allowed[input.type]; const bytes = Buffer.from(input.base64, 'base64');
    if (!format || !bytes.length || bytes.length > 5 * 1024 * 1024 || !format.signature(bytes)) { const error = new Error('Загрузите JPG, PNG или WebP размером до 5 МБ.'); error.status = 400; throw error; }
    return { bytes, mime: input.type, extension: format.extension };
  };
  const photoDirectory = join(dataDirectory, 'employee-photos');
  const createPhotoFile = photo => {
    const name = `${randomBytes(18).toString('hex')}.${photo.extension}`;
    mkdirSync(photoDirectory, {recursive:true});
    writeFileSync(join(photoDirectory,name), photo.bytes, {mode:0o600,flag:'wx'});
    return name;
  };
  const readPhoto = async (tx, employeeId) => {
    const photo = await tx.prepare('SELECT photo_file, photo_mime FROM work_employees WHERE id=? FOR SHARE').get(employeeId);
    return photo?.photo_file && photo.photo_mime
      ? { mime:photo.photo_mime, bytes:readFileSync(join(photoDirectory,photo.photo_file)) } : null;
  };
  const sendPhoto = (res, photo) => {
    res.writeHead(200, { 'Content-Type':photo.mime, 'Cache-Control':'private, no-store' });
    res.end(photo.bytes);
  };
  const discardOldPhoto = async (employeeId, name) => {
    if (!name) return;
    // A commit can succeed even when its acknowledgement is lost.
    // Lock the row before unlinking so uploads and downloads see the same file.
    await db.transaction(async tx => {
      await tx.prepare('SELECT id FROM work_employees WHERE id=? FOR SHARE').get(employeeId);
      const used = await tx.prepare('SELECT 1 FROM work_employees WHERE photo_file=? LIMIT 1').get(name);
      if (!used) rmSync(join(photoDirectory,name), {force:true});
    });
  };
  const valueFor = async (resource, req) => {
    const input = await readJson(req);
    const photo = resource.key === 'employees' ? photoFor(input?.photo_data) : null;
    const writable = resource.key === 'employees' ? resource.fields.filter(field => field !== 'privacy_policy_version') : [...resource.fields, 'serial_number', ...(!resource.id ? ['warehouse_place_id'] : [])];
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !writable.includes(key) && !(resource.key === 'employees' && ['photo_data', 'permissions'].includes(key)))) { const error = new Error('В карточке есть неподдерживаемые поля.'); error.status = 400; throw error; }
    const value = Object.fromEntries(resource.fields.map(field => [field, field === 'privacy_policy_version' ? privacyPolicyVersion : text(input[field], resource.labels[field]) ]));
    if (resource.key === 'equipment' && input.serial_number !== undefined) {
      value.serial_number = input.serial_number === '' ? '' : text(input.serial_number, 'Серийный номер');
    }
    if (resource.key === 'employees' && !/^\d{4}-\d{2}-\d{2}$/.test(value.birth_date)) { const error = new Error('Укажите дату рождения.'); error.status = 400; throw error; }
    if (resource.key === 'employees' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) { const error = new Error('Укажите личный email в обычном формате.'); error.status = 400; throw error; }
    if (resource.key === 'employees' && !/^[0-9+()\-\s]{7,30}$/.test(value.phone)) { const error = new Error('Укажите телефон в обычном формате.'); error.status = 400; throw error; }
    let grantedPermissions = ['employee_cabinet'];
    if (resource.key === 'employees' && input.permissions !== undefined) {
      await requirePermission('manage_access')(req);
      if (resource.id) { const error = new Error('Изменяйте права в разделе «Учётные записи и права».'); error.status = 400; throw error; }
      grantedPermissions = validatePermissions(input.permissions);
    }
    return { value, photo, grantedPermissions, initialPlace: input.warehouse_place_id };
  };
  const assets = {
    '/report-measurements.js':['report-measurements.js','text/javascript; charset=utf-8'],
    '/manager/report-measurements.js':['report-measurements.js','text/javascript; charset=utf-8'],
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/manager/': ['index.html', 'text/html; charset=utf-8'],
    '/manager/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    ...Object.fromEntries(['employee-cabinet.js', 'document-submission.js', 'employee-visit-events.js', 'employee-report.js', 'employee-work-plan.js', 'report-revision.js', 'employee-profile-photo.js', 'employee-profile-results.js', 'employee-stock.js', 'employee-cabinet.css', 'employee-report.css'].flatMap(file => {
      const asset = [file, file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'];
      return [[`/${file}`, asset], [`/manager/${file}`, asset]];
    })),
    '/manager/object-editor.js': ['object-editor.js', 'text/javascript; charset=utf-8'],
    '/object-editor.js': ['object-editor.js', 'text/javascript; charset=utf-8'],
    '/manager/contact-level-settings.js': ['contact-level-settings.js', 'text/javascript; charset=utf-8'],
    '/contact-level-settings.js': ['contact-level-settings.js', 'text/javascript; charset=utf-8'],
    '/manager/object-form.js': ['object-form.js', 'text/javascript; charset=utf-8'],
    '/object-form.js': ['object-form.js', 'text/javascript; charset=utf-8'],
    '/manager/object-payment-import.js': ['object-payment-import.js', 'text/javascript; charset=utf-8'],
    '/object-payment-import.js': ['object-payment-import.js', 'text/javascript; charset=utf-8'],
    '/manager/objects-list.js': ['objects-list.js', 'text/javascript; charset=utf-8'],
    '/objects-list.js': ['objects-list.js', 'text/javascript; charset=utf-8'],
    '/manager/phone.js': ['phone.js', 'text/javascript; charset=utf-8'],
    '/phone.js': ['phone.js', 'text/javascript; charset=utf-8'],
    '/manager/object-map.js': ['object-map.js', 'text/javascript; charset=utf-8'],
    '/object-map.js': ['object-map.js', 'text/javascript; charset=utf-8'],
    '/manager/warehouse-view.js': ['warehouse-view.js', 'text/javascript; charset=utf-8'],
    '/warehouse-view.js': ['warehouse-view.js', 'text/javascript; charset=utf-8'],
    '/manager/supply-view.js': ['supply-view.js', 'text/javascript; charset=utf-8'],
    '/supply-view.js': ['supply-view.js', 'text/javascript; charset=utf-8'],
    '/manager/access-policy.js': ['access-policy.js', 'text/javascript; charset=utf-8'],
    '/access-policy.js': ['access-policy.js', 'text/javascript; charset=utf-8'],
    '/manager/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/manager/object-materials.js': ['object-materials.js', 'text/javascript; charset=utf-8'],
    '/object-materials.js': ['object-materials.js', 'text/javascript; charset=utf-8'],
    '/manager/object-materials.css': ['object-materials.css', 'text/css; charset=utf-8'],
    '/object-materials.css': ['object-materials.css', 'text/css; charset=utf-8'],
    '/manager/fonts/Manrope.ttf': ['fonts/Manrope.ttf', 'font/ttf'],
    '/fonts/Manrope.ttf': ['fonts/Manrope.ttf', 'font/ttf'],
    ...Object.fromEntries(['Medium', 'SemiBold', 'Bold'].flatMap(weight => {
      const file = `fonts/Manrope-${weight}.woff2`;
      const asset = [file, 'font/woff2'];
      return [[`/${file}`, asset], [`/manager/${file}`, asset]];
    })),
  };
  server.on('request', async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' https://api-maps.yandex.ru https://yastatic.net https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://yastatic.net https://cdn.jsdelivr.net; img-src 'self' data: blob: https://*.maps.yandex.ru https://*.yandex.ru https://*.maps.yandex.net; media-src 'self' blob:; connect-src 'self' https://*.maps.yandex.ru https://*.yandex.ru https://*.maps.yandex.net https://yastatic.net https://cdn.jsdelivr.net; worker-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(req.url, 'http://localhost');
      if (req.method === 'GET' && assets[url.pathname]) {
        const [file, type] = assets[url.pathname];
        let body;
        try { body = readFileSync(join(publicDirectory, file)); }
        catch (error) {
          if (error.code === 'ENOENT') return json(res, 404, { error: 'Маршрут не найден.' });
          throw error;
        }
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-cache' });
        return res.end(body);
      }
      if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
        if (req.headers.origin) {
          let sameOrigin = false; try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch { /* Invalid origins have no authority. */ }
          if (!sameOrigin) return json(res, 403, { error: 'Запрос с другого сайта запрещён.' });
        }
        const raw = req.method === 'POST' && rawObjectUpload.test(url.pathname) && !url.search && req.headers['content-type'] === 'application/octet-stream';
        if (!raw && req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 415, { error: 'Ожидается JSON.' });
      }
      if (req.method === 'GET' && req.url === '/api/health') return json(res, 200, { ok: true, mode: 'work' });
      if (req.method === 'GET' && req.url === '/api/auth/session') { const user = await currentUser(req); return user ? json(res, 200, { user }) : json(res, 401, { error: 'Требуется вход.' }); }
      if (req.method === 'GET' && req.url === '/api/manager/map-config') {
        await requirePermission('view_objects')(req);
        const key = typeof yandexMapsApiKey === 'string' ? yandexMapsApiKey.trim() : '';
        return json(res, 200, { provider: 'yandex', enabled: Boolean(key), scriptUrl: key ? `https://api-maps.yandex.ru/v3/?apikey=${encodeURIComponent(key)}&lang=ru_RU` : null });
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/geocode') {
        await requirePermission('view_objects')(req);
        const query = url.searchParams.get('q')?.trim();
        if (!query || query.length > 200) return json(res, 400, { error: 'Введите адрес для поиска.' });
        const key = typeof yandexGeocoderApiKey === 'string' ? yandexGeocoderApiKey.trim() : '';
        if (!key) return json(res, 503, { error: 'Поиск адресов не настроен на сервере.' });
        const response = await fetch(`https://geocode-maps.yandex.ru/1.x/?apikey=${encodeURIComponent(key)}&geocode=${encodeURIComponent(query)}&format=json&lang=ru_RU`);
        if (!response.ok) return json(res, 502, { error: 'Яндекс не подтвердил адрес. Попробуйте уточнить запрос.' });
        const payload = await response.json();
        const members = payload.response?.GeoObjectCollection?.featureMember || [];
        const results = members.slice(0, 5).map(({ GeoObject }) => { const position = GeoObject.Point?.pos?.trim().split(/\s+/).map(Number); return position?.length === 2 && position.every(Number.isFinite) ? { address: GeoObject.metaDataProperty?.GeocoderMetaData?.text || GeoObject.name, longitude: position[0], latitude: position[1] } : null; }).filter(Boolean);
        return json(res, 200, results);
      }
      if (req.method === 'POST' && req.url === '/api/auth/login') {
        const input = await readJson(req); const login = normalizeLogin(input.login);
        if (!login || typeof input.password !== 'string') return json(res, 400, { error: 'Проверьте логин и пароль.' });
        const user = await db.prepare('SELECT * FROM users WHERE login=?').get(login);
        const passwordSetup = Boolean(user?.password_change_required && user.password_hash === null && input.password === '');
        if (!user || user.status !== 'active' || (!passwordSetup && !verifyPassword(input.password, user.password_hash))) return json(res, 401, { error: 'Неверный логин или пароль.' });
        const token = randomBytes(32).toString('base64url');
        await db.prepare('DELETE FROM work_sessions WHERE expires_at<=?').run(Date.now());
        await db.prepare('INSERT INTO work_sessions (token_hash, user_id, expires_at, created_at, session_kind) VALUES (?, ?, ?, ?, ?)').run(tokenHash(token), user.id, Date.now() + (passwordSetup ? 15 * 60000 : sessionDays * 86400000), new Date().toISOString(), passwordSetup ? 'password_setup' : 'full');
        await audit(user.id, passwordSetup ? 'password_setup_login' : 'login');
        const sessionUser = await currentUser({ headers: { authorization: `Bearer ${token}` } });
        return json(res, 201, { token, user: sessionUser });
      }
      if (req.method === 'PUT' && req.url === '/api/auth/password') {
        const user = await currentUser(req);
        if (!user) return json(res, 401, { error: 'Требуется вход.' });
        if (!user.password_change_required || user.session_kind !== 'password_setup') return json(res, 409, { error: 'Новый пароль уже установлен.' });
        const input = await readJson(req);
        if (typeof input.password !== 'string' || input.password.length < minimumPasswordLength) return json(res, 400, { error: `Пароль должен содержать не менее ${minimumPasswordLength} символов.` });
        if (input.password !== input.password_confirmation) return json(res, 400, { error: 'Пароли не совпадают.' });
        const now = new Date().toISOString();
        const nextToken = randomBytes(32).toString('base64url');
        await db.transaction(async transaction => {
          const changed = await transaction.prepare('UPDATE users SET password_hash=?, password_change_required=FALSE WHERE id=? AND password_change_required=TRUE').run(createPasswordHash(input.password), user.id);
          if (changed.changes !== 1) { const error = new Error('Новый пароль уже установлен.'); error.status = 409; throw error; }
          await transaction.prepare('DELETE FROM work_sessions WHERE user_id=?').run(user.id);
          await transaction.prepare("INSERT INTO work_sessions (token_hash, user_id, expires_at, created_at, session_kind) VALUES (?, ?, ?, ?, 'full')").run(tokenHash(nextToken), user.id, Date.now() + sessionDays * 86400000, now);
          await transaction.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(user.id, 'password_setup_completed', now);
        });
        return json(res, 200, { token: nextToken, user: await currentUser({ headers: { authorization: `Bearer ${nextToken}` } }) });
      }
      if (req.method === 'POST' && req.url === '/api/auth/activate') {
        const input = await readJson(req); const login = normalizeLogin(input.login);
        if (typeof input.token !== 'string' || !login || typeof input.password !== 'string' || input.password.length < minimumPasswordLength) return json(res, 400, { error: `Проверьте ссылку приглашения, логин и пароль не короче ${minimumPasswordLength} символов.` });
        const now = new Date().toISOString();
        try {
          const userId = await db.transaction(async transaction => {
            // Activation and ACL updates serialize on the same employee-access row.
            const access = await transaction.prepare("SELECT employee_id,permissions FROM work_employee_access WHERE activation_token_hash=? AND activation_expires_at>? AND state='pending_activation' FOR UPDATE").get(activationTokenHash(input.token), Date.now());
            if (!access) { const error = new Error('Ссылка приглашения недействительна или истекла. Обратитесь к руководителю за новой.'); error.status = 400; throw error; }
            const grantedPermissions = validatePermissions(access.permissions);
            const created = await transaction.prepare('INSERT INTO users (login, password_hash, role, status, employee_id, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').run(login, createPasswordHash(input.password), 'employee', 'active', access.employee_id, now);
            await transaction.prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,unnest(?::TEXT[])').run(created.lastInsertRowid, grantedPermissions);
            await transaction.prepare("UPDATE work_employee_access SET user_id=?, state='active', activation_token_hash=NULL, activation_expires_at=NULL, updated_at=? WHERE employee_id=?").run(created.lastInsertRowid, now, access.employee_id);
            await transaction.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(created.lastInsertRowid, 'activate_employee', now);
            return created.lastInsertRowid;
          });
          return json(res, 201, { user: { id: userId, login, role: 'employee' } });
        } catch (error) {
          if (error.code === '23505') return json(res, 409, { error: 'Такой логин уже занят.' });
          throw error;
        }
      }
      if (req.method === 'POST' && req.url === '/api/auth/logout') { const user = await currentUser(req); if (user) { await db.prepare('DELETE FROM work_sessions WHERE token_hash=?').run(tokenHash((req.headers.authorization || '').replace(/^Bearer /, ''))); await audit(user.id, 'logout'); } return json(res, 204, {}); }
      if (req.method === 'GET' && url.pathname === '/api/employee/supply-shipments') {
        const actor = await requireEmployee(req);
        const shipments = await withCurrentAccess(req, actor, canUseEmployeeCabinet, async (tx, active) => {
          await supply.requireSupplyCabinet(tx, active.id, { lock: true });
          return supply.listEmployeeSupplyShipments(tx, active.id);
        });
        return json(res, 200, { shipments });
      }
      const supplyDelivery = /^\/api\/employee\/supply-shipments\/(\d+)\/deliver$/.exec(url.pathname);
      if (req.method === 'POST' && supplyDelivery) {
        const actor = await requireEmployee(req);
        const input = await readJson(req);
        const shipment = await withCurrentAccess(req, actor, canUseEmployeeCabinet, async (tx, active) => {
          await supply.requireSupplyCabinet(tx, active.id, { lock: true });
          await supply.requireSupplyShipmentOwner(tx, supplyDelivery[1], active.id);
          return supply.deliverSupply(tx, active, supplyDelivery[1], input);
        });
        return json(res, 200, { ok: true, shipment });
      }
      const handoffPhoto = /^\/api\/warehouse\/equipment-handoffs\/(\d+)\/photo$/.exec(url.pathname);
      if (req.method === 'GET' && handoffPhoto) {
        const actor = await requireEmployee(req);
        return json(res,200,await custody.handoffPhoto(db,actor,handoffPhoto[1]));
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/stock') {
        const actor = await requireEmployee(req);
        const kit = await db.transaction(async tx => {
          await tx.exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
          return custody.personalKit(tx,actor.employee_id);
        });
        return json(res,200,kit);
      }
      const transfer = /^\/api\/employee\/equipment\/(\d+)\/transfer$/.exec(url.pathname);
      const decision = /^\/api\/employee\/equipment-transfers\/(\d+)$/.exec(url.pathname);
      if (req.method === 'POST' && (transfer || decision)) {
        const actor = await requireEmployee(req);
        const input = await readJson(req);
        const result = await withCurrentAccess(req,actor,canWorkAsEmployee,(tx,user) => transfer
          ? custody.requestEmployeeTransfer(tx,user,transfer[1],input)
          : custody.resolveHandoff(tx,user,decision[1],input));
        return json(res,200,result);
      }
      if (req.method === 'GET' && req.url === '/api/employee/profile') {
        const employee = await requireEmployee(req);
        const profile = await readEmployeeProfile(db, employee.id);
        return profile ? json(res, 200, profile) : json(res, 404, { error: 'Карточка сотрудника не найдена.' });
      }
      if (req.method === 'PATCH' && req.url === '/api/employee/profile') {
        const employee = await requireEmployee(req);
        const input = await readJson(req);
        const profile = await withCurrentAccess(req, employee, canUseEmployeeCabinet, (tx, actor) => updateEmployeeProfile(tx, actor.id, input));
        return json(res, 200, profile);
      }
      if (req.url === '/api/employee/profile/photo' && req.method === 'GET') {
        const employee = await requireEmployee(req);
        const photo = await withCurrentAccess(req,employee,canWorkAsEmployee,(tx,actor) => readPhoto(tx,actor.employee_id));
        if (!photo) { res.writeHead(204); return res.end(); }
        return sendPhoto(res, photo);
      }
      if (req.url === '/api/employee/profile/photo' && req.method === 'PUT') {
        const employee = await requireEmployee(req);
        const input = await readJson(req);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['type','base64'].includes(key))) {
          return json(res, 400, {error:'Выберите файл фотографии.'});
        }
        const photo = photoFor(input);
        let name;
        let employeeId = employee.employee_id;
        let previous;
        try {
          previous = await withCurrentAccess(req,employee,canWorkAsEmployee,async (tx,actor) => {
            employeeId = actor.employee_id;
            const row = await tx.prepare('SELECT photo_file FROM work_employees WHERE id=? FOR UPDATE').get(employeeId);
            name = createPhotoFile(photo);
            const now = new Date().toISOString();
            await tx.prepare('UPDATE work_employees SET photo_file=?,photo_mime=?,updated_at=? WHERE id=?').run(name,photo.mime,now,employeeId);
            await tx.prepare("INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,'update_own_profile',?,'employee',?,?)")
              .run(actor.id,now,employeeId,JSON.stringify({fields:['photo']}));
            return row.photo_file;
          });
        } catch (error) {
          await discardOldPhoto(employeeId,name);
          throw error;
        }
        await discardOldPhoto(employeeId,previous);
        return json(res,200,{saved:true});
      }
      const employeePlan = /^\/api\/employee\/(practice-)?work-plans(?:\/(\d+))?$/.exec(url.pathname);
      if (employeePlan && (!employeePlan[1] || localArrivalPaused)) {
        const employee = await requireEmployee(req);
        const practice = Boolean(employeePlan[1]);
        const target = employeePlan[2] ? warehouse.id(employeePlan[2], 'Позиция плана') : null;
        if (!target && req.method === 'GET') return json(res,200,await listEmployeeWorkPlans(db,employee.employee_id,practice));
        if ((!target && req.method === 'POST') || (target && req.method === 'PATCH')) {
          const input = await readJson(req);
          const saved = await withCurrentAccess(req,employee,canWorkAsEmployee,
            (tx,actor) => saveEmployeePlan(tx,actor,objectService,input,target,practice));
          return json(res,saved.created ? 201 : 200,saved.plan);
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/document-tasks') {
        const employee = await requireEmployee(req);
        const objectId = url.searchParams.has('object_id') ? warehouse.id(url.searchParams.get('object_id'), 'Объект') : null;
        return json(res, 200, await withCurrentAccess(req, employee, canWorkAsEmployee,
          (tx, actor) => employeeDocumentTasks(tx, actor, objectId)));
      }
      const documentCompletion = /^\/api\/employee\/document-tasks\/(\d+)\/([^/]+)\/complete$/u.exec(url.pathname);
      if (req.method === 'POST' && documentCompletion) {
        const employee = await requireEmployee(req);
        if (!canSubmitObjectDocuments(employee.permissions)) return json(res, 403, { error: 'Нет права сдавать документы по объектам.' });
        const objectId = warehouse.id(documentCompletion[1], 'Объект');
        let requirementId;
        try { requirementId = decodeURIComponent(documentCompletion[2]); }
        catch { return json(res, 400, { error: 'Проверьте идентификатор документа.' }); }
        const input = await readJson(req);
        return json(res, 200, await withCurrentAccess(req, employee, canWorkAsEmployee,
          (tx, actor) => objectService.completeEmployeeDocument(tx, actor, objectId, requirementId, input)));
      }
      const documentFile = /^\/api\/object-document-files\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.exec(url.pathname);
      if (req.method === 'GET' && documentFile) {
        const actor = await requirePermission('view_objects', canWorkAsEmployee)(req);
        const file = await withCurrentAccess(req, actor, user => canReadDocumentRequirements(user) || canWorkAsEmployee(user),
          (tx, user) => objectService.readEmployeeDocumentFile(tx, user, documentFile[1]));
        return sendDocumentFile(res, file);
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/objects') {
        const employee = await requireEmployee(req);
        const items = await withCurrentAccess(req, employee, canWorkAsEmployee,
          (tx, actor) => objectService.listEmployeeSites(tx, actor));
        return json(res, 200, { items, arrival_paused: localArrivalPaused });
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/profile/year-summary') {
        const employee = await requireEmployee(req);
        return json(res, 200, await readEmployeeYearSummary(db, employee.employee_id, url.searchParams));
      }
      const revisionRoute = /^\/api\/(manager|employee)\/(practice-reports|reports)\/(\d+)\/(return|correct)$/.exec(url.pathname);
      if (req.method === 'POST' && revisionRoute) {
        const [, area, type, reportId, action] = revisionRoute;
        const practice = type === 'practice-reports';
        const returning = action === 'return';
        if ((practice && !localArrivalPaused) || (area === 'manager') !== returning) return json(res,404,{error:'Действие недоступно.'});
        const actor = returning ? await requirePermission('view_work_reports')(req) : await requireEmployee(req);
        const input = await readJson(req);
        const result = await withCurrentAccess(req,actor,returning ? canReturnReport : canWorkAsEmployee,
          (tx,active)=>reviseReport(tx,active,reportId,input,{practice,returning}));
        return json(res,200,result);
      }
      const practiceReview = /^\/api\/manager\/objects\/(\d+)\/practice-reports$/.exec(url.pathname);
      if (req.method === 'GET' && practiceReview && localArrivalPaused) {
        const actor = await requirePermission('view_work_reports')(req);
        const items = await withCurrentAccess(req,actor,active=>active.permissions.includes('view_objects') && active.permissions.includes('view_work_reports'),tx=>
          tx.prepare(`SELECT p.id AS report_id,true AS practice,e.full_name AS employee_name,
            COALESCE(v.work_date,(p.submitted_at AT TIME ZONE 'Asia/Vladivostok')::date)::text AS work_date,p.report_text,p.report_items,v.problems,v.finished_at,v.departed_at,${revisionProjection(true)} AS revision
            FROM local_practice_reports p LEFT JOIN local_practice_visits v ON v.report_id=p.id JOIN work_employees e ON e.id=p.employee_id WHERE p.object_id=? ORDER BY p.id DESC`).all(practiceReview[1]));
        return json(res,200,{items});
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/visits') {
        const employee = await requireEmployee(req);
        const day = await listVisits(db, employee.employee_id, objectService);
        if (localArrivalPaused) day.practice_reports = await listPracticeReports(db, employee.employee_id);
        return json(res, 200, { ...day, arrival_paused: localArrivalPaused });
      }
      if (localArrivalPaused) {
        const practiceEvent = /^\/api\/employee\/(practice-sites|practice-reports)\/(\d+)\/(finish|depart|problem)$/.exec(url.pathname);
        if (req.method === 'POST' && practiceEvent) {
          const employee = await requireEmployee(req);
          const input = await readJson(req);
          const [,target,key,action] = practiceEvent;
          const eventId = warehouse.id(key,'Учебное посещение');
          const saved = await withCurrentAccess(req,employee,canWorkAsEmployee,(tx,actor) =>
            recordPracticeEvent(tx,actor,target === 'practice-sites' ? eventId : null,target === 'practice-reports' ? eventId : null,action,input,objectService));
          return json(res,saved.created ? 201 : 200,saved.row);
        }
        const practiceSite = /^\/api\/employee\/practice-sites\/(\d+)$/.exec(url.pathname);
        if (req.method === 'GET' && practiceSite) {
          const employee = await requireEmployee(req);
          const objectId = warehouse.id(practiceSite[1], 'Объект');
          const form = await withCurrentAccess(req, employee, canWorkAsEmployee, async tx => {
            const site = await objectService.employeeSite(tx, objectId, { lock: true });
            if (!site) return null;
            const { date } = await tx.prepare(`SELECT ${todaySql}::text AS date`).get();
            const assignment = { practice_object_id:site.id, object_id:site.id, object_name:site.name, work_date:date,
              status:'practice', can_submit_report:true, can_operate:false, ...await readPracticeDraft(tx,employee.employee_id,objectId) };
            return { date:assignment.work_date, assignment, history:[], arrival_paused:true, warehouse_items:await warehouse.listWarehouseItemsForEmployee(tx, employee.employee_id) };
          });
          return form ? json(res, 200, form) : json(res, 404, {error:'Площадка для учебного отчёта недоступна.'});
        }
        const practiceReport = /^\/api\/employee\/practice-reports\/(\d+)$/.exec(url.pathname);
        if (req.method === 'GET' && practiceReport) {
          const employee = await requireEmployee(req);
          const assignment = await readPracticeReport(db, employee.employee_id, warehouse.id(practiceReport[1], 'Учебный отчёт'));
          return json(res, 200, {date:assignment.work_date, assignment, history:[], arrival_paused:true});
        }
        if (req.method === 'POST' && url.pathname === '/api/employee/practice-reports') {
          const employee = await requireEmployee(req);
          const input = await readJson(req);
          const {created, row} = await withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
            const saved = await submitPracticeReport(tx, actor, input, objectService);
            return {created:saved.created, row:await readPracticeReport(tx, actor.employee_id, saved.id)};
          });
          return json(res, created ? 201 : 200, row);
        }
      }
      const legacyArrival = /^\/api\/employee\/work-day\/(\d+)\/arrival$/.exec(url.pathname);
      if (req.method === 'POST' && (legacyArrival || url.pathname === '/api/employee/visits')) {
        const employee = await requireEmployee(req);
        if (localArrivalPaused) return json(res, 409, { error: 'Отметка прибытия временно отключена.', code: 'arrival_paused' });
        const input = await readJson(req);
        const planId = legacyArrival ? warehouse.id(legacyArrival[1], 'Назначение') : null;
        const result = await withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
          const { created, id } = await recordVisit(tx, actor, input, objectService, planId);
          const row = planId ? await tx.prepare(assignmentSelect + ' WHERE a.id=?').get(planId)
            : await readVisit(tx, actor.employee_id, id, objectService);
          return { created, row };
        });
        return json(res, result.created ? 201 : 200, result.row);
      }
      const visitRoute = /^\/api\/employee\/visits\/(\d+)(?:\/(report|report-additions|warehouse-items|finish|depart|problem))?$/.exec(url.pathname);
      if (visitRoute) {
        const employee = await requireEmployee(req);
        const visitId = warehouse.id(visitRoute[1], 'Посещение');
        const action = visitRoute[2];
        if (req.method === 'POST' && ['finish','depart','problem'].includes(action)) {
          if (action === 'depart' && localArrivalPaused) return json(res,409,{error:'Геоотметки временно отключены.',code:'arrival_paused'});
          const input = await readJson(req);
          const result = await withCurrentAccess(req,employee,canWorkAsEmployee,async (tx,actor) => {
            const created = await recordVisitEvent(tx,actor,visitId,action,input);
            return {created,row:await readVisit(tx,actor.employee_id,visitId,objectService)};
          });
          return json(res,result.created ? 201 : 200,result.row);
        }
        if (req.method === 'GET' && !action) {
          const assignment = await readVisit(db, employee.employee_id, visitId, objectService);
          return json(res, 200, { date: assignment.work_date, assignment, history: [],arrival_paused:localArrivalPaused });
        }
        if (req.method === 'GET' && action === 'warehouse-items') {
          return json(res, 200, { items: await listVisitWarehouseItems(db, employee, visitId) });
        }
        if (req.method === 'POST' && (action === 'report' || action === 'report-additions')) {
          const input = await readJson(req);
          const save = action === 'report' ? submitVisitReport : appendVisitReport;
          const result = await withCurrentAccess(req, employee, canWorkAsEmployee, async (tx, actor) => {
            const created = await save(tx, actor, visitId, input);
            return { created, row: await readVisit(tx, actor.employee_id, visitId, objectService) };
          });
          return json(res, result.created ? 201 : 200, result.row);
        }
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/work-day') {
        const employee = await requireEmployee(req); const date = workDate(url.searchParams.get('date'));
        const history = await db.prepare(`SELECT a.id,a.work_date::text AS work_date,a.object_id,a.object_name,${assignmentStatus},
          (o.stage='production' AND o.closed_at IS NULL AND a.cancelled_at IS NULL) AS can_operate
          FROM work_day_assignments a JOIN work_objects o ON o.id=a.object_id
          LEFT JOIN work_day_arrivals r ON r.assignment_id=a.id LEFT JOIN work_day_reports p ON p.assignment_id=a.id
          WHERE a.employee_id=? AND a.work_date <= (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date
          ORDER BY a.work_date DESC,a.id DESC`).all(employee.employee_id);
        const selected = url.searchParams.get('assignment_id');
        let assignment;
        if (selected !== null) {
          if (!history.some(shift => String(shift.id) === selected)) return json(res,404,{error:'Смена не найдена.'});
          assignment = await db.prepare(`${assignmentSelect} WHERE a.id=? AND a.employee_id=?`).get(selected,employee.employee_id);
          if (!assignment) return json(res,404,{error:'Смена не найдена.'});
        } else {
          assignment = await db.prepare(`${assignmentSelect} WHERE a.work_date=? AND a.employee_id=? AND a.cancelled_at IS NULL AND EXISTS(SELECT 1 FROM work_objects o WHERE o.id=a.object_id AND o.stage IN ('production','work_completed'))`).get(date, employee.employee_id);
        }
        const shift = history.find(row => String(row.id) === String(assignment?.id));
        if (assignment) {
          assignment.can_operate = Boolean(shift?.can_operate && (assignment.status !== 'reported' || assignment.visit_id));
          assignment.can_submit_report = assignment.status === 'arrived' && Boolean(
            await db.prepare(reportAssignmentSql).get(assignment.id, employee.employee_id));
          assignment.shared_customer_contacts = assignment.cancelled_at || (selected && !shift.can_operate)
            ? [] : await objectService.sharedContacts(assignment.object_id);
        }
        return json(res, 200, { date:selected ? shift.work_date : date, assignment:assignment || null, history, arrival_paused:localArrivalPaused });
      }
      if (req.method === 'GET' && url.pathname === '/api/employee/work-catalog') {
        await requireEmployee(req);
        const [works, purposes, diameters] = await Promise.all([
          db.prepare('SELECT id, code, name, shape FROM work_catalog_items WHERE active=1 ORDER BY id').all(),
          db.prepare('SELECT id, name FROM work_purposes WHERE active=1 ORDER BY id').all(),
          db.prepare('SELECT diameter_mm FROM work_diameters WHERE active=1 ORDER BY diameter_mm').all(),
        ]);
        return json(res, 200, { works, purposes, diameters: diameters.map(item => Number(item.diameter_mm)) });
      }
      const warehouseItemsMatch = /^\/api\/employee\/work-day\/(\d+)\/warehouse-items$/.exec(url.pathname);
      if (req.method === 'GET' && url.pathname === '/api/employee/report-equipment') {
        const actor = await requireEmployee(req);
        const objectId = warehouse.id(url.searchParams.get('object_id'),'Объект');
        if (!await objectService.employeeSite(db,objectId) && !await db.prepare('SELECT 1 FROM work_day_arrivals WHERE employee_id=? AND object_id=? LIMIT 1').get(actor.employee_id,objectId)) {
          return json(res,404,{error:'Площадка недоступна.'});
        }
        return json(res,200,{items:await siteReportEquipment(db)});
      }
      if (req.method === 'POST' && url.pathname === '/api/employee/report-files') {
        const actor = await requireEmployee(req);
        const input = await readJson(req);
        return json(res,201,await withCurrentAccess(req,actor,canWorkAsEmployee,
          (tx,user) => uploadReportFile(tx,user,input,localArrivalPaused,objectService)));
      }
      const reportFile = /^\/api\/report-files\/([\da-f-]+)$/i.exec(url.pathname);
      if (req.method === 'GET' && reportFile) {
        const actor = await requirePermission('view_work_reports',canWorkAsEmployee)(req);
        return json(res,200,await readReportFile(db,actor,reportFile[1],localArrivalPaused));
      }
      if (req.method === 'GET' && warehouseItemsMatch) {
        const employee = await requireEmployee(req);
        const assignment = await db.prepare(`SELECT a.object_id FROM work_day_assignments a JOIN work_objects o ON o.id=a.object_id
          JOIN work_day_arrivals r ON r.assignment_id=a.id AND r.employee_id=a.employee_id
          LEFT JOIN work_day_reports p ON p.assignment_id=a.id
          WHERE a.id=? AND a.employee_id=? AND a.cancelled_at IS NULL AND o.stage IN ('production','work_completed')
            AND o.closed_at IS NULL AND r.work_date<=(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date
            AND (p.id IS NULL OR (p.visit_id=r.id AND ${additionAvailableSql}))`)
          .get(warehouse.id(warehouseItemsMatch[1], 'Назначение'), employee.employee_id);
        if (!assignment) return json(res, 409, { error: 'Расходники недоступны для этого назначения.' });
        return json(res, 200, { items: await warehouse.listWarehouseItemsForEmployee(db, employee.employee_id) });
      }
      const employeeReportMatch = /^\/api\/employee\/work-day\/(\d+)\/(report|report-additions)$/.exec(url.pathname);
      if (req.method === 'POST' && employeeReportMatch) {
        const employee = await requireEmployee(req);
        const assignmentId = warehouse.id(employeeReportMatch[1], 'Назначение');
        const input = await readJson(req);
        if (employeeReportMatch[2] === 'report-additions') {
          const result = await withCurrentAccess(req, employee, canUseEmployeeCabinet, async (tx, actor) => {
            const created = await appendReport(tx, actor, assignmentId, input);
            const assignment = await tx.prepare(`${assignmentSelect} WHERE a.id=?`).get(assignmentId);
            return { created, assignment };
          });
          return json(res, result.created ? 201 : 200, result.assignment);
        }
        await withCurrentAccess(req, employee, canWorkAsEmployee, (tx, actor) => submitReport(tx, actor, assignmentId, input));
        return json(res, 201, await db.prepare(`${assignmentSelect} WHERE a.id=?`).get(assignmentId));
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/work-day') {
        const planner = await requirePermission('manage_assignments')(req); const canReadReports = planner.permissions.includes('view_work_reports'); const date = workDate(url.searchParams.get('date'));
        const [assignments, employees, objects, work_plans, practicePlans] = await Promise.all([
          db.prepare(`${assignmentSelect} WHERE a.work_date=? ORDER BY a.employee_name, a.id`).all(date),
          db.prepare("SELECT e.id, e.full_name FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id WHERE a.state='active' ORDER BY e.full_name, e.id").all(),
          db.prepare("SELECT id, name, address, contractor_name FROM work_objects WHERE stage='production' ORDER BY name, id").all(),
          dayWorkPlans(db,date,{facts:canReadReports}),
          localArrivalPaused ? dayWorkPlans(db,date,{practice:true,facts:canReadReports}) : null,
        ]);
        return json(res, 200, { date, work_plans, ...(practicePlans ? {practice_work_plans:practicePlans} : {}), assignments: canReadReports ? assignments : assignments.map(({report_id,revision,problems,departure_position,report_items,report_text,consumables,additions,...assignment}) => assignment), employees, objects });
      }
      if (req.method === 'POST' && url.pathname === '/api/manager/work-day/assignments') {
        const manager = await requirePermission('manage_assignments')(req); const input = await readJson(req); const date = workDate(input.date);
        const employeeId = Number(input.employee_id); const objectId = Number(input.object_id);
        if (!Number.isInteger(employeeId) || !Number.isInteger(objectId)) return json(res, 400, { error: 'Выберите сотрудника и объект.' });
        const [employee, object, existing] = await Promise.all([
          db.prepare("SELECT e.id, e.full_name FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id WHERE e.id=? AND a.state='active'").get(employeeId),
          db.prepare('SELECT id, name, address, contractor_name, latitude, longitude, radius, address_verified, stage FROM work_objects WHERE id=?').get(objectId),
          db.prepare('SELECT a.id,a.updated_at,r.id AS arrival_id FROM work_day_assignments a LEFT JOIN work_day_arrivals r ON r.assignment_id=a.id WHERE a.work_date=? AND a.employee_id=? AND a.cancelled_at IS NULL').get(date, employeeId),
        ]);
        if (!employee) return json(res, 409, { error: 'Сначала активируйте учётную запись сотрудника.' });
        if (!object) return json(res, 404, { error: 'Объект не найден.' });
        if (object.stage !== 'production') return json(res, 409, { error: 'Сначала зафиксируйте объект и передайте его на производство.' });
        const objectLatitude = Number(object.latitude); const objectLongitude = Number(object.longitude); const objectRadius = Number(object.radius);
        if (Number(object.address_verified) !== 1 || object.latitude === null || object.longitude === null || !Number.isFinite(objectLatitude) || !Number.isFinite(objectLongitude) || !Number.isInteger(objectRadius) || objectRadius < 10 || objectRadius > 5000) return json(res, 409, { error: 'Перед назначением дополните объект: выберите место на карте и укажите радиус.' });
        if (existing?.arrival_id) return json(res, 409, { error: 'Нельзя изменить назначение после отметки прибытия.' });
        const now = new Date().toISOString(); let assignmentId;
        await db.transaction(async transaction => {
          await lockEmployeeSchedule(transaction,employeeId);
          const slot = await transaction.prepare('SELECT id,updated_at FROM work_day_assignments WHERE employee_id=? AND work_date=? AND cancelled_at IS NULL').get(employeeId,date);
          if (existing?.id !== slot?.id || existing?.updated_at !== slot?.updated_at) throw Object.assign(new Error('Назначение на ' + date + ' изменилось. Обновите рабочий день.'),{status:409});
          const current = await transaction.prepare('SELECT stage FROM work_objects WHERE id=? FOR SHARE').get(objectId);
          if (current?.stage !== 'production') { const error = new Error('Объект больше не находится на производстве. Обновите рабочий день.'); error.status = 409; throw error; }
          await objectService.assertWorkAdmission(transaction, objectId, manager);
          if (existing) {
            const live = await transaction.prepare('SELECT object_id,cancelled_at FROM work_day_assignments WHERE id=? FOR UPDATE').get(existing.id);
            if (!live || live.cancelled_at || await assignmentHasWork(transaction, existing.id)) { const error = new Error('Назначение изменилось, прибытие уже отмечено или отчёт сдан. Обновите рабочий день.'); error.status = 409; throw error; }
            if (live.object_id !== object.id) await removeAssignmentPlanDate(transaction,existing.id,manager.id);
            await transaction.prepare('UPDATE work_day_assignments SET from_employee_plan=false,object_id=?, employee_name=?, object_name=?, contractor_name=?, object_latitude=?, object_longitude=?, object_radius=?, updated_at=? WHERE id=? AND cancelled_at IS NULL').run(object.id, employee.full_name, object.name, object.contractor_name, objectLatitude, objectLongitude, objectRadius, now, existing.id);
            assignmentId = existing.id;
          } else {
            const result = await transaction.prepare('INSERT INTO work_day_assignments (work_date, employee_id, object_id, employee_name, object_name, contractor_name, object_latitude, object_longitude, object_radius, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id').run(date, employee.id, object.id, employee.full_name, object.name, object.contractor_name, objectLatitude, objectLongitude, objectRadius, manager.id, now, now);
            assignmentId = result.lastInsertRowid;
          }
          await transaction.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(manager.id, existing ? 'update_work_assignment' : 'create_work_assignment', now);
        });
        return json(res, existing ? 200 : 201, await db.prepare(`${assignmentSelect} WHERE a.id=?`).get(assignmentId));
      }
      const cancelAssignmentMatch = /^\/api\/manager\/work-day\/assignments\/(\d+)\/cancel$/.exec(url.pathname);
      if (req.method === 'POST' && cancelAssignmentMatch) {
        const actor = await requirePermission('manage_assignments')(req); const input = await readJson(req);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'reason') || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 500) return json(res, 400, { error: 'Укажите причину отмены до 500 символов.' });
        const id = Number(cancelAssignmentMatch[1]);
        await db.transaction(async tx => {
          const first = await tx.prepare('SELECT object_id,employee_id FROM work_day_assignments WHERE id=?').get(id);
          if (first) await lockEmployeeSchedule(tx,first.employee_id);
          if (!first) { const error = new Error('Назначение не найдено.'); error.status = 404; throw error; }
          await tx.prepare('SELECT id FROM work_objects WHERE id=? FOR SHARE').get(first.object_id);
          const row = await tx.prepare('SELECT object_id,cancelled_at FROM work_day_assignments WHERE id=? FOR UPDATE').get(id);
          if (row.object_id !== first.object_id || await assignmentHasWork(tx, id)) { const error = new Error('Отмена доступна только до прибытия и сдачи отчёта. Обновите рабочий день.'); error.status = 409; throw error; }
          if (row.cancelled_at) return;
          const now = new Date().toISOString();
          await removeAssignmentPlanDate(tx,id,actor.id);
          await tx.prepare('UPDATE work_day_assignments SET cancelled_at=?,cancelled_by=?,cancelled_reason=?,updated_at=? WHERE id=?').run(now, actor.id, input.reason.trim(), now, id);
          await tx.prepare("INSERT INTO audit_log(user_id,event,created_at,target_type,target_id,details) VALUES(?,'cancel_work_assignment',?,'work_assignment',?,?)").run(actor.id, now, id, JSON.stringify({ reason: input.reason.trim() }));
        });
        return json(res, 200, await db.prepare(`${assignmentSelect} WHERE a.id=?`).get(id));
      }
      if (req.url === '/api/manager/settings/contact-levels') {
        if (req.method === 'GET') {
          const canRead = user => hasPermission(user, 'manage_settings') || hasPermission(user, 'view_object_contacts');
          const actor = await requirePermission('view_object_contacts', canRead)(req);
          return json(res, 200, await withCurrentAccess(req, actor, canRead, readContactLevels));
        }
        if (req.method === 'PUT') {
          const actor = await requirePermission('manage_settings')(req);
          const input = await readJson(req);
          const saved = await withCurrentAccess(req, actor, user => hasPermission(user, 'manage_settings'),
            (tx, current) => saveContactLevels(tx, current, input));
          return json(res, 200, saved);
        }
      }
      if (req.method === 'GET' && req.url === '/api/manager/settings') {
        await requirePermission('manage_settings')(req); const email = readMailSettings();
        return json(res, 200, { email: email ? { configured: true, host: email.host, port: email.port, secure: email.secure, username: email.username, sender: email.sender, password_configured: true } : { configured: false, storage_ready: Boolean(mailSettingsKey) } });
      }
      if (req.method === 'PUT' && req.url === '/api/manager/settings/email') {
        const administrator = await requirePermission('manage_settings')(req); const input = await readJson(req);
        if (!mailSettingsKey) return json(res, 503, { error: 'Защищённое хранилище почтовых настроек ещё не подготовлено.' });
        const host = text(input.host, 'SMTP-сервер'); const username = text(input.username, 'Логин SMTP'); const sender = text(input.sender, 'Адрес отправителя'); const port = Number(input.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof input.password !== 'string' || !input.password) return json(res, 400, { error: 'Проверьте порт и пароль SMTP.' });
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) return json(res, 400, { error: 'Проверьте адрес отправителя.' });
        const settings = { host, port, username, sender, password: input.password, secure: input.secure === true };
        try { await mailTransport(settings).verify(); } catch (error) { throw mailError(error); }
        writeMailSettings(settings); await audit(administrator.id, 'configure_email');
        return json(res, 200, { configured: true, host, port, secure: settings.secure, username, sender, password_configured: true });
      }
      if (req.method === 'GET' && req.url === '/api/manager/settings/access') {
        await requirePermission('manage_access')(req);
        return json(res, 200, await db.prepare('SELECT e.id, e.full_name, e.position, a.permissions FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id ORDER BY e.full_name, e.id').all());
      }
      if (req.method === 'PUT' && /^\/api\/manager\/settings\/access\/\d+$/.test(req.url)) {
        const administrator = await requirePermission('manage_access')(req); const employeeId = Number(req.url.split('/').pop()); const input = await readJson(req);
        if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => key !== 'permissions')) return json(res, 400, { error: 'Проверьте выбранные права доступа.' });
        await setEmployeePermissions(db, administrator.id, employeeId, input.permissions);
        return json(res, 200, { ok: true });
      }
      const invitationMatch = /^\/api\/manager\/employees\/(\d+)\/invitation$/.exec(url.pathname);
      if (invitationMatch && req.method === 'POST') {
        const manager = await requirePermission('manage_employees')(req); const employeeId = Number(invitationMatch[1]);
        const access = await db.prepare('SELECT a.state, a.activation_token_hash, a.activation_expires_at, e.full_name, e.email FROM work_employee_access a JOIN work_employees e ON e.id=a.employee_id WHERE a.employee_id=?').get(employeeId);
        if (!access) return json(res, 404, { error: 'Карточка сотрудника не найдена.' });
        if (access.state === 'active') return json(res, 409, { error: 'Учётная запись сотрудника уже активирована.' });
        const mail = readMailSettings();
        if (!mail) return json(res, 503, { error: 'Сначала настройте почтовый сервис в разделе «Настройки».' });
        let baseUrl;
        try { baseUrl = new URL(publicBaseUrl); } catch { return json(res, 503, { error: 'Публичный адрес приложения не настроен на сервере.' }); }
        if (baseUrl.protocol !== 'https:') return json(res, 503, { error: 'Публичный адрес приложения должен использовать HTTPS.' });
        const token = randomBytes(32).toString('base64url'); const now = new Date().toISOString();
        const expiresAt = Date.now() + 7 * 86400000;
        await db.prepare("UPDATE work_employee_access SET state='pending_activation', activation_token_hash=?, activation_expires_at=?, updated_at=? WHERE employee_id=?").run(activationTokenHash(token), expiresAt, now, employeeId);
        const activationUrl = new URL('/manager/', baseUrl); activationUrl.hash = `activate=${token}`;
        try {
          await mailTransport(mail).sendMail({ from: mail.sender, to: access.email, subject: 'Приглашение в рабочий кабинет MAXIMUM', text: `${access.full_name}, для вас создана учётная запись в рабочем кабинете MAXIMUM.\n\nАктивируйте её по ссылке в течение 7 дней:\n${activationUrl.href}\n\nЕсли вы не ожидали это письмо, просто проигнорируйте его.` });
        } catch (error) {
          await db.prepare("UPDATE work_employee_access SET activation_token_hash=?, activation_expires_at=?, updated_at=? WHERE employee_id=?").run(access.activation_token_hash, access.activation_expires_at, now, employeeId);
          await audit(manager.id, 'employee_invitation_delivery_failed');
          throw mailError(error);
        }
        await audit(manager.id, 'create_employee_invitation');
        return json(res, 201, { sent: true, expires_at: new Date(expiresAt).toISOString() });
      }
      const objectSupply = /^\/api\/manager\/objects\/(\d+)\/supply-requests(?:\/(\d+)\/close)?$/.exec(url.pathname);
      if (req.method === 'GET' && objectSupply && !objectSupply[2]) {
        const actor = await requireSupplyOrganizer(req);
        const requests = await withCurrentAccess(req, actor, canOrganizeSupply,
          tx => supply.listSupplyRequests(tx, { objectId: objectSupply[1] }));
        return json(res, 200, { requests });
      }
      if (req.method === 'POST' && objectSupply) {
        const actor = await requireSupplyOrganizer(req);
        const input = await readJson(req);
        const [, objectId, requestId] = objectSupply;
        const request = await withCurrentAccess(req, actor, canOrganizeSupply, (tx, active) => requestId
          ? supply.closeSupplyRequest(tx, active, objectId, requestId, input)
          : supply.createSupplyRequest(tx, active, objectId, input));
        return json(res, requestId ? 200 : 201, { ok: true, request });
      }
      const paymentMatch = /^\/api\/manager\/objects\/(\d+)\/payment-import$/u.exec(url.pathname);
      if (req.method === 'POST' && paymentMatch) {
        if (url.search || req.headers['content-type'] !== 'application/octet-stream') return json(res, 415, { error: 'Выберите файл для распознавания.' });
        const configuredOrigin = URL.parse(publicBaseUrl ?? '');
        const protocol = req.socket.encrypted || (configuredOrigin?.protocol === 'https:' && configuredOrigin.host === req.headers.host) ? 'https://' : 'http://';
        if (req.headers.origin && req.headers.origin !== protocol + req.headers.host) return json(res, 403, { error: 'Запрос с другого сайта запрещён.' });
        const checkAccess = async () => {
          const actor = await requirePermission('view_objects')(req);
          if (!canEditField(actor.permissions, 'customer_inn')) { const error = new Error('Нет права изменять реквизиты оплаты.'); error.status = 403; throw error; }
        };
        await checkAccess();
        const objectId = Number(paymentMatch[1]);
        if (!Number.isSafeInteger(objectId) || !await db.prepare('SELECT id FROM work_objects WHERE id=?').get(objectId)) return json(res, 404, { error: 'Объект не найден.' });
        const controller = new AbortController();
        const abort = () => controller.abort();
        res.once('close', abort);
        try {
          if (req.aborted || res.destroyed) return;
          const result = await importPayment(req, controller.signal);
          await checkAccess();
          if (!res.destroyed) return json(res, 200, result);
          return;
        } finally {
          res.off('close', abort);
        }
      }
      const materialMatch = /^\/api\/manager\/objects\/(\d+)\/materials(?:\/(\d+)(?:\/(file|archive|restore))?)?$/.exec(url.pathname);
      if (materialMatch) {
        const user = await requirePermission('view_objects')(req);
        const objectId = Number(materialMatch[1]); const materialId = materialMatch[2] ? Number(materialMatch[2]) : null; const action = materialMatch[3];
        if (req.method === 'GET' && !materialId) {
          if ([...url.searchParams.keys()].some(key => key !== 'archived') || (url.search && url.search !== '?archived=1')) return json(res, 400, { error: 'Проверьте список материалов.' });
          return json(res, 200, await materialService.list(objectId, user, url.searchParams.get('archived') === '1'));
        }
        if (req.method === 'POST' && !materialId) {
          if (url.search || req.headers['content-type'] !== 'application/octet-stream') return json(res, 415, { error: 'Ожидается файл application/octet-stream.' });
          const result = await materialService.upload(objectId, req, user); return json(res, result.reused ? 200 : 201, result.material);
        }
        if (req.method === 'GET' && materialId && action === 'file') {
          const file = await materialService.file(objectId, materialId, user); const range = materialRange(req.headers.range, file.size);
          if (!range) { res.writeHead(416, { 'Content-Range': `bytes */${file.size}` }); return res.end(); }
          const name = encodeURIComponent(file.name).replace(/['()*]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
          res.writeHead(range.partial ? 206 : 200, { 'Content-Type': file.mime, 'Content-Disposition': `attachment; filename*=UTF-8''${name}`, 'Content-Length': range.end - range.start + 1, 'Accept-Ranges': 'bytes', ...(range.partial ? { 'Content-Range': `bytes ${range.start}-${range.end}/${file.size}` } : {}) });
          const stream = createReadStream(file.path, { start: range.start, end: range.end });
          stream.once('error', () => res.destroy()); res.once('close', () => stream.destroy()); stream.pipe(res); return;
        }
        if (materialId && ((req.method === 'PUT' && !action) || (req.method === 'POST' && ['archive', 'restore'].includes(action)))) return json(res, 200, await materialService.change(objectId, materialId, await readJson(req), user, action || 'caption'));
        return json(res, 405, { error: 'Действие не поддерживается.' });
      }
      const contractFileMatch = /^\/api\/manager\/objects\/(\d+)\/contract-files\/(\d+)$/.exec(url.pathname);
      if (req.method === 'GET' && contractFileMatch) {
        const actor = await requirePermission('view_objects')(req);
        const file = await objectService.readContractFile(Number(contractFileMatch[1]), Number(contractFileMatch[2]), actor);
        return sendDocumentFile(res, file);
      }
      const objectWarehouseMatch = /^\/api\/manager\/objects\/(\d+)\/warehouse$/.exec(url.pathname);
      if (req.method === 'GET' && objectWarehouseMatch) {
        const actor = await requirePermission('view_objects')(req);
        const canViewStock = actor.permissions.includes('view_warehouse') || actor.permissions.includes('manage_warehouse');
        if (!canViewStock && !actor.permissions.includes('manage_equipment')) return json(res, 403, { error: 'Нет доступа к складским данным объекта.' });
        return json(res, 200, await warehouse.objectWarehouseSummary(db, objectWarehouseMatch[1], canViewStock));
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/object-document-assignees') {
        const editor = await requirePermission('view_objects')(req);
        return json(res, 200, await withCurrentAccess(req, editor, canEditDocumentRequirements, listDocumentAssignees));
      }
      const objectMatch = /^\/api\/manager\/objects(?:\/(\d+))?(\/(?:release|stage|close|contract-file))?$/.exec(url.pathname);
      if (objectMatch) {
        const actor = await requirePermission('view_objects')(req);
        const id = objectMatch[1] ? Number(objectMatch[1]) : null;
        if (req.method === 'GET' && !objectMatch[2]) return json(res, 200, id ? await objectService.get(id, actor) : await objectService.list(actor));
        if (req.method === 'POST' && objectMatch[2] && id) {
          const action = { '/release': 'release', '/stage': 'changeStage', '/close': 'close', '/contract-file': 'uploadContract' }[objectMatch[2]];
          return json(res, 200, await objectService[action](id, await readJson(req), actor));
        }
        if (req.method === 'POST' && !id) return json(res, 201, await objectService.create(await readJson(req), actor));
        if (req.method === 'PUT' && id && !objectMatch[2]) return json(res, 200, await objectService.update(id, await readJson(req), actor));
        return json(res, 405, { error: 'Действие не поддерживается.' });
      }
      const resource = resourceFor(url.pathname);
      const photoMatch = /^\/api\/manager\/employees\/(\d+)\/photo$/.exec(url.pathname);
      if (photoMatch && req.method === 'GET') {
        await requirePermission('manage_employees')(req);
        const photo = await db.transaction(tx => readPhoto(tx,Number(photoMatch[1])));
        if (!photo) return json(res, 404, { error: 'Фотография не загружена.' });
        return sendPhoto(res,photo);
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/equipment/places') {
        await requirePermission('manage_equipment')(req);
        return json(res, 200, { places: await warehouse.listWarehousePlaces(db) });
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/warehouse/supply-catalog') {
        const actor = await requirePermission('view_warehouse', canOrganizeSupply)(req);
        const catalog = await withCurrentAccess(req, actor, canReadSupplyCatalog, (tx, active) => supply.listSupplyCatalog(tx, {
          warehouse: canReadSupplyWarehouse(active), dispatch: canManageWarehouse(active), organize: canOrganizeSupply(active),
        }));
        return json(res, 200, catalog);
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/warehouse/supply-requests') {
        const actor = await requirePermission('view_warehouse')(req);
        const result = await withCurrentAccess(req, actor, canReadSupplyWarehouse, async tx => ({
          requests: await supply.listSupplyRequests(tx, { warehouse: true }),
          pending_review_count: await warehouse.countPendingWarehouseReviews(tx),
        }));
        return json(res, 200, result);
      }
      const warehouseSupply = /^\/api\/manager\/warehouse\/supply-requests\/(\d+)\/(open|take|dispatch)$/.exec(url.pathname);
      if (req.method === 'POST' && warehouseSupply) {
        const actor = await requirePermission('manage_warehouse')(req);
        const input = await readJson(req);
        const [, requestId, action] = warehouseSupply;
        if (action === 'dispatch') {
          const shipment = await withCurrentAccess(req, actor, canManageWarehouse,
            (tx, active) => supply.dispatchSupply(tx, active, requestId, input));
          return json(res, 201, { ok: true, shipment });
        }
        const recordAction = action === 'open' ? supply.markSupplyOpened : supply.takeSupplyRequest;
        const request = await withCurrentAccess(req, actor, canManageWarehouse,
          (tx, active) => recordAction(tx, active, requestId));
        return json(res, 200, { ok: true, request });
      }
      const supplyReturn = /^\/api\/manager\/warehouse\/supply-shipments\/(\d+)\/return$/.exec(url.pathname);
      if (req.method === 'POST' && supplyReturn) {
        const actor = await requirePermission('manage_warehouse')(req);
        const input = await readJson(req);
        const shipment = await withCurrentAccess(req, actor, canManageWarehouse,
          (tx, active) => supply.returnSupply(tx, active, supplyReturn[1], input));
        return json(res, 200, { ok: true, shipment });
      }
      if (req.method === 'GET' && url.pathname === '/api/manager/warehouse') {
        await requirePermission('view_warehouse')(req);
        const [places, items, balances, movements, reviews, equipment, equipment_movements, pending_review_count] = await Promise.all([
          warehouse.listWarehousePlaces(db), warehouse.listWarehouseItems(db), warehouse.listWarehouseBalances(db),
          warehouse.listWarehouseMovements(db), warehouse.listWarehouseReviews(db, { status: url.searchParams.get('review_status') ?? 'pending' }),
          warehouse.listWarehouseEquipment(db), warehouse.listWarehouseEquipmentMovements(db),
          warehouse.countPendingWarehouseReviews(db),
        ]);
        return json(res, 200, { places, items, balances, movements, reviews, equipment, equipment_movements, pending_review_count });
      }
      const itemHistory = /^\/api\/manager\/warehouse\/items\/(\d+)\/movements$/.exec(url.pathname);
      if (req.method === 'GET' && itemHistory) {
        await requirePermission('view_warehouse')(req);
        return json(res,200,{movements:await warehouse.listWarehouseMovements(db,{item_id:itemHistory[1],limit:100})});
      }
      if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/items') {
        const item = await withWarehouseWrite(req, (tx, _actor, input) => warehouse.createWarehouseItem(tx, input));
        return json(res, 201, item);
      }
      if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/receipts') {
        return json(res, 201, await withWarehouseWrite(req, warehouse.receiveWarehouseItem));
      }
      const thresholdMatch = /^\/api\/manager\/warehouse\/items\/(\d+)\/thresholds$/.exec(url.pathname);
      if (req.method === 'PUT' && thresholdMatch) {
        const balance = await withWarehouseWrite(req, (tx, _actor, input) =>
          warehouse.setWarehouseThresholdInTransaction(tx, thresholdMatch[1], input));
        return json(res, 200, balance);
      }
      if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/movements') {
        const result = await withWarehouseWrite(req, async (tx, actor, input) => {
          const movement = await warehouse.recordWarehouseMovement(tx, actor, input);
          return { ...movement, balances: await warehouse.listMovementBalances(tx, movement) };
        });
        return json(res, 201, result);
      }
      const cancelHandoff = /^\/api\/manager\/warehouse\/equipment-handoffs\/(\d+)\/cancel$/.exec(url.pathname);
      if (req.method === 'POST' && cancelHandoff) {
        const result = await withWarehouseWrite(req,(tx,actor) => custody.cancelWarehouseHandoff(tx,actor,cancelHandoff[1]));
        return json(res,200,result);
      }
      if (req.method === 'POST' && url.pathname === '/api/manager/warehouse/equipment/movements') {
        const equipment = await withWarehouseWrite(req, (tx, actor, input) =>
          warehouse.assignWarehouseEquipmentPlace(tx, actor, input?.equipment_id, input?.place_id, input));
        return json(res, 200, equipment);
      }
      const reviewMatch = /^\/api\/manager\/warehouse\/reviews\/(\d+)$/.exec(url.pathname);
      if (req.method === 'POST' && reviewMatch) {
        const review = await withWarehouseWrite(req, (tx, actor, input) =>
          warehouse.resolveWarehouseReview(tx, actor, reviewMatch[1], input));
        return json(res, 200, review);
      }
      if (resource && req.method === 'GET') {
        await requirePermission(resource.permission)(req);
        if (resource.id) {
          const record = await readResourceRecord(resource, resource.id);
          return record ? json(res, 200, record) : json(res, 404, { error: 'Карточка не найдена.' });
        }
        return json(res, 200, resource.key === 'employees'
          ? await db.prepare(employeeResourceSelect + ' ORDER BY e.updated_at DESC, e.id DESC').all()
          : await db.prepare(equipmentResourceSelect + ' ORDER BY e.updated_at DESC,e.id DESC').all());
      }
      if (resource && req.method === 'POST' && !resource.id) {
        const user = await requirePermission(resource.permission)(req); const { value, photo, grantedPermissions, initialPlace } = await valueFor(resource, req); const now = new Date().toISOString();
        const photoFile = photo ? `${randomBytes(18).toString('hex')}.${photo.extension}` : null;
        const photoPath = photoFile ? join(dataDirectory, 'employee-photos', photoFile) : null;
        try {
          if (photo) {
            mkdirSync(dirname(photoPath), { recursive: true });
            writeFileSync(photoPath, photo.bytes, { mode: 0o600 });
          }
          const recordId = await db.transaction(async transaction => {
            const fields = Object.keys(value);
            const result = await transaction.prepare(`INSERT INTO ${resource.table} (${fields.join(', ')}, created_at, updated_at) VALUES (${fields.map(() => '?').join(', ')}, ?, ?) RETURNING id`).run(...fields.map(field => value[field]), now, now);
            if (resource.key === 'equipment' && initialPlace != null) await warehouse.assignWarehouseEquipmentPlace(transaction, user, result.lastInsertRowid, initialPlace);
            if (resource.key === 'employees') await transaction.prepare("INSERT INTO work_employee_access (employee_id, state, permissions, created_at, updated_at) VALUES (?, 'pending_activation', ?, ?, ?)").run(result.lastInsertRowid, grantedPermissions, now, now);
            if (photo) await transaction.prepare('UPDATE work_employees SET photo_file=?, photo_mime=?, updated_at=? WHERE id=?').run(photoFile, photo.mime, now, result.lastInsertRowid);
            await transaction.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(user.id, `create_${resource.key}`, now);
            return result.lastInsertRowid;
          });
          return json(res, 201, await readResourceRecord(resource, recordId));
        } catch (error) {
          if (photoPath) rmSync(photoPath, { force: true });
          if (error.code === '23505') return json(res, 409, { error: resource.key === 'equipment' ? 'Такой инвентарный номер уже есть.' : 'Такая запись уже существует.' });
          throw error;
        }
      }
      if (resource && req.method === 'PUT' && resource.id) {
        const user = await requirePermission(resource.permission)(req); const { value, photo, grantedPermissions } = await valueFor(resource, req); const now = new Date().toISOString();
        let previousPhoto;
        let photoFile;
        try {
          const changed = await db.transaction(async transaction => {
            const fields = Object.keys(value);
            const result = await transaction.prepare(`UPDATE ${resource.table} SET ${fields.map(field => `${field}=?`).join(', ')}, updated_at=? WHERE id=?`).run(...fields.map(field => value[field]), now, resource.id);
            if (!result.changes) return false;
            if (photo) {
              previousPhoto = (await transaction.prepare('SELECT photo_file FROM work_employees WHERE id=?').get(resource.id)).photo_file;
              photoFile = createPhotoFile(photo);
              await transaction.prepare('UPDATE work_employees SET photo_file=?, photo_mime=?, updated_at=? WHERE id=?').run(photoFile, photo.mime, now, resource.id);
            }
            await transaction.prepare('INSERT INTO audit_log (user_id, event, created_at) VALUES (?, ?, ?)').run(user.id, `update_${resource.key}`, now);
            return true;
          });
          if (!changed) return json(res, 404, { error: 'Карточка не найдена.' });
          await discardOldPhoto(resource.id,previousPhoto);
          return json(res, 200, await readResourceRecord(resource, resource.id));
        } catch (error) {
          await discardOldPhoto(resource.id,photoFile);
          if (error.code === '23505') return json(res, 409, { error: 'Такой инвентарный номер уже есть.' });
          throw error;
        }
      }
      return json(res, 404, { error: 'Маршрут не найден.' });
    } catch (error) {
      if (req.method === 'POST' && rawObjectUpload.test(req.url) && (req.aborted || res.destroyed)) return;
      if (error.status === 401) return json(res, 401, { error: 'Требуется вход.' });
      if (error.status === 403) return json(res, 403, { error: error.message === 'role' ? 'Для этого действия не выдано разрешение.' : error.message });
      if (error.status) return json(res, error.status, { error: error.message, ...(error.publicCode ? { code: error.publicCode } : {}) });
      console.error('Unhandled request error', error);
      return json(res, 500, { error: 'Внутренняя ошибка сервера.' });
    }
  });
  return { server, db, close: () => new Promise(resolve => server.close(async () => { await db.close(); resolve(); })) };
}
