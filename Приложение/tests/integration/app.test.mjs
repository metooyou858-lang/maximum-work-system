import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';
import { migrations } from '../../src/server/database/schema.mjs';
import { attachConcludedContract } from './object-contract-fixture.mjs';

const { Pool } = pg;
const testDatabase = process.env.TEST_DATABASE_URL;
if (!testDatabase) throw new Error('TEST_DATABASE_URL обязательна для интеграционных тестов.');

test('рабочий контур: вход, права и основные реестры', async () => {
  const databaseName = new URL(testDatabase).pathname.slice(1);
  assert.match(databaseName, /(?:^|_)test$/i, 'Интеграционные тесты разрешены только в базе с суффиксом _test.');

  const schema = `maximum_test_${randomBytes(8).toString('hex')}`;
  const admin = new Pool({ connectionString: testDatabase, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const dataDirectory = mkdtempSync(join(tmpdir(), 'maximum-integration-'));
  const app = await createWorkApp({
    database: testDatabase,
    databaseSchema: schema,
    dataDirectory,
    yandexMapsApiKey: 'test-map-key',
    bootstrapAdmin: { login: 'manager.maximum', password: 'correct-horse-battery-2026' },
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  const request = async (path, body, token, method = body === undefined ? 'GET' : 'POST') => {
    const response = await fetch(origin + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, data: response.status === 204 ? null : await response.json() };
  };

  try {
    const canonicalModules = ['shared/html.js', 'shared/status-message.js'];
    const publicAssets = {
      'text/javascript; charset=utf-8': [
        'app.js', ...canonicalModules, 'objects/objects-list.js', 'employee/employee-cabinet.js', 'employee/employee-report.js',
        'reports/report-revision.js', 'warehouse/supply-view.js', 'settings/contact-level-settings.js', 'shared/phone.js',
      ],
      'text/css; charset=utf-8': ['styles.css', 'objects/object-materials.css', 'employee/employee-cabinet.css', 'employee/employee-report.css'],
      'font/ttf': ['fonts/Manrope.ttf'],
      'font/woff2': ['fonts/Manrope-Medium.woff2', 'fonts/Manrope-SemiBold.woff2', 'fonts/Manrope-Bold.woff2'],
    };
    for (const [type, files] of Object.entries(publicAssets)) {
      for (const file of files) {
        const bytes = readFileSync(new URL(`../../public/manager/${file}`, import.meta.url));
        for (const prefix of ['/', '/manager/']) {
          const asset = await fetch(origin + prefix + file, { redirect: 'manual' });
          assert.equal(asset.status, 200, prefix + file);
          assert.equal(asset.headers.get('content-type'), type);
          assert.deepEqual(Buffer.from(await asset.arrayBuffer()), bytes);
          if (file.includes('/') && !file.startsWith('fonts/') && !canonicalModules.includes(file)) {
            const oldPath = prefix + file.split('/').at(-1) + '?v=1';
            const legacy = await fetch(origin + oldPath, { redirect: 'manual' });
            assert.equal(legacy.status, 308, oldPath);
            assert.equal(legacy.headers.get('location'), file + '?v=1', oldPath);
            assert.equal(new URL(legacy.headers.get('location'), legacy.url).pathname, prefix + file);
          }
        }
      }
    }
    for (const prefix of ['/', '/manager/']) {
      for (const file of ['fonts/missing.ttf', 'fonts/Manrope-OFL.txt', 'objects/unknown.js', 'index.html', ...canonicalModules.map(path => path.split('/').at(-1))]) {
        assert.equal((await fetch(origin + prefix + file)).status, 404, prefix + file);
      }
    }
    await app.db.exec('ALTER TABLE work_objects ALTER COLUMN address_verified TYPE BIGINT, ALTER COLUMN radius TYPE BIGINT, ALTER COLUMN latitude TYPE REAL, ALTER COLUMN longitude TYPE REAL');
    assert.equal((await request('/api/auth/session')).status, 401);
    assert.equal((await request('/api/auth/login', { login: 'manager.maximum', password: 'wrong-password' })).status, 401);
    const login = await request('/api/auth/login', { login: 'manager.maximum', password: 'correct-horse-battery-2026' });
    assert.equal(login.status, 201);
    assert.ok(login.data.user.permissions.includes('manage_settings'));

    const resetUser = await app.db.prepare('INSERT INTO users (login, password_hash, role, status, created_at, password_change_required) VALUES (?, NULL, ?, ?, ?, TRUE) RETURNING id').run('first.login', 'employee', 'active', new Date().toISOString());
    await app.db.prepare("INSERT INTO user_permissions (user_id, permission) VALUES (?, 'view_objects')").run(resetUser.lastInsertRowid);
    assert.equal((await request('/api/auth/login', { login: 'first.login', password: 'not-empty' })).status, 401);
    const firstLogin = await request('/api/auth/login', { login: 'first.login', password: '' });
    assert.equal(firstLogin.status, 201);
    assert.equal(firstLogin.data.user.password_change_required, true);
    assert.equal(firstLogin.data.user.session_kind, 'password_setup');
    assert.equal((await request('/api/manager/objects', undefined, firstLogin.data.token)).status, 403);
    assert.equal((await request('/api/auth/password', { password: 'short', password_confirmation: 'short' }, firstLogin.data.token, 'PUT')).status, 400);
    assert.equal((await request('/api/auth/password', { password: 'new-password-2026', password_confirmation: 'different-password-2026' }, firstLogin.data.token, 'PUT')).status, 400);
    const passwordChanged = await request('/api/auth/password', { password: 'new-password-2026', password_confirmation: 'new-password-2026' }, firstLogin.data.token, 'PUT');
    assert.equal(passwordChanged.status, 200);
    assert.equal(passwordChanged.data.user.password_change_required, false);
    assert.equal(passwordChanged.data.user.session_kind, 'full');
    assert.equal((await request('/api/manager/objects', undefined, firstLogin.data.token)).status, 401);
    assert.equal((await request('/api/manager/objects', undefined, passwordChanged.data.token)).status, 200);
    assert.equal((await request('/api/auth/login', { login: 'first.login', password: '' })).status, 401);
    assert.equal((await request('/api/auth/login', { login: 'first.login', password: 'new-password-2026' })).status, 201);

    const object = await request('/api/manager/objects', { contractor_name: 'Тестовый подрядчик', address: 'Хабаровск, тестовый объект', latitude: 48.4827, longitude: 135.0721, radius: 200, address_verified: true }, login.data.token);
    assert.equal(object.status, 201);
    const concluded = await attachConcludedContract(request, `/api/manager/objects/${object.data.id}`, login.data.token);
    assert.equal((await request(`/api/manager/objects/${object.data.id}/release`, {version:concluded.version}, login.data.token)).status, 200);

    const employee = await request('/api/manager/employees', { full_name: 'Тестов Тест Тестович', position: 'Исполнитель', email: 'testov@example.test', phone: '+7 900 123-45-67', birth_date: '1990-04-21', clothing_size: '52', shoe_size: '43', privacy_confirmed_at: '2026-10-07T00:00:00.000Z' }, login.data.token);
    assert.equal(employee.status, 201);
    assert.equal(employee.data.privacy_policy_version, 'Тестовая политика 1.0');

    const date = (await app.db.prepare("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date::text AS day").get()).day;
    const pendingDay = await request('/api/manager/work-day?date=' + date, undefined, login.data.token);
    assert.equal(pendingDay.status, 200);
    assert.equal(pendingDay.data.employees.some(item => item.id === employee.data.id), false);
    const pendingAssignment = await request('/api/manager/work-day/assignments', { date, employee_id: employee.data.id, object_id: object.data.id }, login.data.token);
    assert.equal(pendingAssignment.status, 409);
    assert.equal(pendingAssignment.data.error, 'Сначала активируйте учётную запись сотрудника.');

    const equipment = await request('/api/manager/equipment', { name: 'Учебная установка', inventory_number: 'TEST-001', equipment_type: 'Буровая установка' }, login.data.token);
    assert.equal(equipment.status, 201);
    assert.equal((await request('/api/manager/equipment', undefined, login.data.token)).data.length, 1);

    const objectStockPath = `/api/manager/objects/${object.data.id}/warehouse`;
    assert.equal((await request(objectStockPath)).status, 401);
    assert.equal((await request(objectStockPath, undefined, passwordChanged.data.token)).status, 403);
    assert.deepEqual(await request(objectStockPath, undefined, login.data.token), {status:200,data:{equipment:[],legacy_equipment:[],balances:[],consumptions:[],work_equipment:[]}});
    const nextObject = await request('/api/manager/objects', { name:'Соседний складской объект' }, login.data.token);
    assert.equal(nextObject.status,201);
    const {data:placesData} = await request('/api/manager/equipment/places',undefined,login.data.token);
    const base = placesData.places.find(place=>place.kind==='base').id;
    const site = placesData.places.find(place=>place.object_id===object.data.id).id;
    const holder = placesData.places.find(place=>place.employee_id===employee.data.id).id;
    const operationsPath = '/api/manager/warehouse';
    const apply = (type,quantity,from_place_id,to_place_id,item_id) => request(`${operationsPath}/movements`,{type,quantity,from_place_id,to_place_id,item_id,command_id:randomUUID()},login.data.token);
    const receipt = await request(`${operationsPath}/receipts`,{new_item:{name:'Учебный диск для объекта',unit:'шт.'},quantity:10,command_id:randomUUID()},login.data.token);
    assert.equal(receipt.status,201);
    const itemId = receipt.data.item.id;
    assert.equal((await apply('issue',4,base,site,itemId)).status,400);
    assert.equal((await apply('issue',4,base,holder,itemId)).status,201);
    assert.equal((await request(`${operationsPath}/items/${itemId}/thresholds`,{place_id:base,minimum:5},login.data.token,'PUT')).status,200);
    const moveUnit = place_id => request(`${operationsPath}/equipment/movements`,{place_id,comment:'Учебная сверка',equipment_id:equipment.data.id},login.data.token);
    assert.equal((await moveUnit(site)).status,400);
    assert.equal((await moveUnit(holder)).status,200);
    const stock = await request(objectStockPath,undefined,login.data.token);
    assert.equal(stock.status,200);
    assert.deepEqual(stock.data.equipment,[]);
    assert.deepEqual(stock.data.balances,[]);
    assert.equal((await request('/api/manager/objects/99999/warehouse',undefined,login.data.token)).status,404);
    const updateAccess = (sql,...params) => app.db.prepare(sql).run(...params);
    await updateAccess("INSERT INTO user_permissions(user_id,permission) VALUES (?,'view_work_reports')",resetUser.lastInsertRowid);
    assert.deepEqual(await request(objectStockPath,undefined,passwordChanged.data.token), {status:200,data:{equipment:[],work_equipment:[]}});
    await updateAccess("DELETE FROM user_permissions WHERE user_id=? AND permission='view_work_reports'",resetUser.lastInsertRowid);
    await updateAccess("INSERT INTO user_permissions(user_id,permission) VALUES (?,'manage_equipment')",resetUser.lastInsertRowid);
    assert.deepEqual((await request(objectStockPath,undefined,passwordChanged.data.token)).data,{ equipment:stock.data.equipment,legacy_equipment:stock.data.legacy_equipment });
    await updateAccess("DELETE FROM user_permissions WHERE user_id=? AND permission='view_objects'",resetUser.lastInsertRowid);
    await updateAccess("INSERT INTO user_permissions(user_id,permission) VALUES (?,'view_warehouse')",resetUser.lastInsertRowid);
    assert.equal((await request(objectStockPath,undefined,passwordChanged.data.token)).status,403);
    await updateAccess("INSERT INTO user_permissions(user_id,permission) VALUES (?,'view_objects')",resetUser.lastInsertRowid);
    assert.deepEqual((await request(objectStockPath,undefined,passwordChanged.data.token)).data,{
      equipment:stock.data.equipment,legacy_equipment:stock.data.legacy_equipment,balances:stock.data.balances,consumptions:stock.data.consumptions,
    });
    assert.equal((await moveUnit(base)).status,200);
    assert.deepEqual((await request(objectStockPath,undefined,login.data.token)).data.equipment,[]);
    const neighborStock = await request(`/api/manager/objects/${nextObject.data.id}/warehouse`,undefined,login.data.token);
    assert.deepEqual(neighborStock.data.equipment,stock.data.equipment);
    assert.deepEqual(neighborStock.data.balances,[]);

    const employeeUser = await app.db.prepare('INSERT INTO users (login, password_hash, role, status, employee_id, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id').run('test.employee', createPasswordHash('employee-password-2026'), 'employee', 'active', employee.data.id, new Date().toISOString());
    await app.db.prepare("INSERT INTO user_permissions (user_id, permission) VALUES (?, 'employee_cabinet')").run(employeeUser.lastInsertRowid);
    await app.db.prepare("UPDATE work_employee_access SET user_id=?, state='active' WHERE employee_id=?").run(employeeUser.lastInsertRowid, employee.data.id);

    const activeDay = await request('/api/manager/work-day?date=' + date, undefined, login.data.token);
    assert.equal(activeDay.data.employees.some(item => item.id === employee.data.id), true);

    const assignment = await request('/api/manager/work-day/assignments', { date, employee_id: employee.data.id, object_id: object.data.id }, login.data.token);
    assert.equal(assignment.status, 201);
    assert.equal(assignment.data.status, 'assigned');

    const employeeLogin = await request('/api/auth/login', { login: 'test.employee', password: 'employee-password-2026' });
    assert.equal(employeeLogin.status, 201);
    assert.equal((await request(`/api/manager/work-day?date=${date}`, undefined, employeeLogin.data.token)).status, 403);
    const employeeDay = await request(`/api/employee/work-day?date=${date}`, undefined, employeeLogin.data.token);
    assert.equal(employeeDay.data.assignment.object_name, 'Хабаровск, тестовый объект');
    assert.ok(employeeDay.data.history.some(shift => shift.id === assignment.data.id));
    assert.equal(employeeDay.data.assignment.can_operate, true);
    const arrival = await request(`/api/employee/work-day/${assignment.data.id}/arrival`, { latitude: 48.4827, longitude: 135.0721, accuracy: 12 }, employeeLogin.data.token);
    assert.equal(arrival.status, 201);
    assert.equal(arrival.data.within_radius, 1);
    const catalog = await request('/api/employee/work-catalog', undefined, employeeLogin.data.token);
    assert.equal(catalog.status, 200);
    for (const code of ['technical_round','technical_rectangular','slab_cut','opening_enlargement','nonstandard_opening']) {
      assert.ok(catalog.data.works.some(row => row.code === code),code);
    }
    assert.deepEqual(catalog.data.purposes.map(item => item.name), ['Электротехнические', 'Для систем кондиционирования', 'Сантехнические', 'Вентиляционные', 'Для систем пожарной безопасности']);
    assert.deepEqual(catalog.data.diameters, [42, 50, 52, 62, 70, 75, 76, 80, 82, 90, 100, 102, 132, 150, 152, 180, 200, 225, 300, 350]);
    const roundWork = catalog.data.works.find(item => item.shape === 'round');
    const rectangularWork = catalog.data.works.find(item => item.shape === 'rectangular');
    const purpose = catalog.data.purposes.find(item => item.name === 'Вентиляционные');
    const submitPath = `/api/employee/work-day/${assignment.data.id}/report`;
    const countedWork = { catalog_item_id: roundWork.id, purpose_id: purpose.id, location_level_type: 'roof', diameter_mm: 100, thickness_mm: 180, position: 'floor' };
    const measurements = {material:'Кирпич',depth_mm:75,equipment_serial:'БУР-7'};
    const photoBody = {object_id:object.data.id,practice:false,name:'Резы.png',mime:'image/png',
      data_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBVkAAAAASUVORK5CYII='};
    const upload = await request('/api/employee/report-files',photoBody,employeeLogin.data.token);
    assert.equal(upload.status,201);
    const photo = upload.data;
    const drawing = (await request('/api/employee/report-files',{...photoBody,name:'Размеры.png'},employeeLogin.data.token)).data;
    assert.equal((await request('/api/report-files/'+photo.id,undefined,login.data.token)).status,404);
    assert.equal((await moveUnit(holder)).status,200);
    await app.db.prepare('UPDATE work_equipment SET serial_number=? WHERE id=?').run(measurements.equipment_serial,equipment.data.id);
    assert.equal((await request('/api/employee/report-equipment?object_id='+object.data.id,undefined,employeeLogin.data.token)).data.items[0].id,equipment.data.id);
    for (const field of Object.keys(measurements)) {
      const incomplete = {...countedWork,...measurements,quantity:2};
      delete incomplete[field];
      assert.equal((await request(submitPath,{items:[incomplete]},employeeLogin.data.token)).status,400,field);
    }
    const invalidReports = [
      { report_text: 'Работа завершена' },
      { report_text: 'Выполнено 15 отверстий', items: [] },
      ...[undefined, 0, true, [2]].map(quantity => ({ items: [{ ...countedWork, quantity, comment_text: 'Работа завершена' }] })),
    ];
    for (const body of invalidReports) {
      const rejected = await request(submitPath, body, employeeLogin.data.token);
      assert.equal(rejected.status, 400, JSON.stringify(body));
    }
    const afterRejection = await request(`/api/employee/work-day?date=${date}`, undefined, employeeLogin.data.token);
    assert.equal(afterRejection.data.assignment.status, 'arrived');
    const report = await request(submitPath, {
      report_text: 'Синтетический производственный отчёт.',
      items: [
        { ...measurements, catalog_item_id: roundWork.id, purpose_id: purpose.id, location_level_type: 'roof', location_part_type: 'house', part_number: 4, section_number: 1, diameter_mm: 100, thickness_mm: 180, position: 'ceiling', work_height_m: 3.2, quantity: '15', comment_text: 'Проверочный комментарий к работе.' },
        { ...measurements, photo, cut_lengths_mm:[200,300], catalog_item_id: rectangularWork.id, purpose_id: purpose.id, location_level_type: 'floor', floor_number: -2, location_part_type: 'building', part_number: 2, section_number: 2, width_mm: 200, height_mm: 300, thickness_mm: 200, position: 'wall', work_height_m: 2.7, execution_method: 'combined', component_diameter_mm: 180, component_hole_quantity: 4, quantity: 3, comment_text: '' },
      ],
    }, employeeLogin.data.token);
    assert.equal(report.status, 201);
    assert.equal(report.data.status, 'reported');
    assert.equal(report.data.report_items.length, 2);
    assert.equal(report.data.report_items[0].position, 'ceiling');
    assert.deepEqual(report.data.report_items[0].work_details,{...measurements,equipment_id:equipment.data.id,equipment_name:equipment.data.name});
    assert.equal(report.data.report_items[1].work_details.total_cut_length_mm,500);
    const download = await request('/api/report-files/'+photo.id,undefined,login.data.token);
    assert.equal(download.data.data_base64,photoBody.data_base64);
    assert.equal((await request('/api/report-files/'+photo.id,undefined,passwordChanged.data.token)).status,403);
    assert.equal(report.data.report_items[0].location_level_type, 'roof');
    assert.equal(report.data.report_items[0].work_height_mm, 3200);
    assert.equal(report.data.report_items[0].comment_text, 'Проверочный комментарий к работе.');
    assert.equal(report.data.report_items[1].location_level_type, 'floor');
    assert.equal(report.data.report_items[1].floor_number, -2);
    assert.equal(report.data.report_items[1].location_part_type, 'building');
    assert.equal(report.data.report_items[1].part_number, 2);
    assert.equal(report.data.report_items[1].section_number, 2);
    assert.equal(report.data.report_items[1].work_height_mm, 2700);
    assert.equal(report.data.report_items[1].wall_height_group, 'above_2m');
    assert.equal(report.data.report_items[1].component_diameter_mm, 180);
    assert.equal(report.data.report_items[1].component_hole_quantity, 4);
    const managerDay = await request(`/api/manager/work-day?date=${date}`, undefined, login.data.token);
    assert.equal(managerDay.data.assignments[0].report_text, 'Синтетический производственный отчёт.');
    assert.equal(managerDay.data.assignments[0].report_items[0].quantity, 15);
    const objectCard = await request(`/api/manager/objects/${object.data.id}`, undefined, login.data.token);
    assert.equal(objectCard.data.work_history.length, 2);
    assert.equal(objectCard.data.work_history[0].work_date, date);
    assert.equal(objectCard.data.work_history[0].report_id, objectCard.data.work_history[1].report_id);
    assert.equal(objectCard.data.work_history[0].comment_text, 'Проверочный комментарий к работе.');
    const restrictedCard = await request(`/api/manager/objects/${object.data.id}`, undefined, passwordChanged.data.token);
    assert.equal(restrictedCard.status, 200);
    assert.equal(Object.hasOwn(restrictedCard.data, 'work_history'), false);
    const otherObject = await request('/api/manager/objects', { address: 'Хабаровск, второй тестовый объект', contractor_name: 'Другой подрядчик' }, login.data.token);
    assert.equal(otherObject.status, 201);
    const otherCard = await request(`/api/manager/objects/${otherObject.data.id}`, undefined, login.data.token);
    assert.equal(otherCard.status, 200);
    assert.deepEqual(otherCard.data.work_history, []);
    assert.equal(objectCard.data.work_history[1].execution_method, 'combined');
    assert.equal(objectCard.data.work_history[1].report_text, 'Синтетический производственный отчёт.');

    const additions = submitPath.replace('/report','/report-additions');
    const catalogId = code => catalog.data.works.find(row => row.code === code).id;
    const cut = {...measurements,photo,quantity:3,cut_lengths_mm:[120,180,250],position:'floor',location_level_type:'roof',
      thickness_mm:180,catalog_item_id:catalogId('slab_cut')};
    const enlarged = {...cut,quantity:1,catalog_item_id:catalogId('opening_enlargement'),purpose_id:purpose.id,
      initial_width_mm:400,initial_height_mm:800,width_mm:500,height_mm:1000,execution_method:'cutting',drawing};
    const unusual = {...enlarged,catalog_item_id:catalogId('nonstandard_opening')};
    for (const item of [{...cut,photo:null},{...cut,cut_lengths_mm:[120,-1,250]},{...cut,quantity:2},
      {...enlarged,drawing:null},{...enlarged,width_mm:300},{...enlarged,initial_height_mm:null},{...unusual,drawing:null}]) {
      assert.equal((await request(additions,{command_id:randomUUID(),items:[item]},employeeLogin.data.token)).status,400);
    }
    const result = await request(additions,{command_id:randomUUID(),items:[cut,enlarged,unusual]},employeeLogin.data.token);
    assert.equal(result.status,201,JSON.stringify(result.data));
    const [linear,expanded,nonstandard] = result.data.additions[0].report_items;
    assert.deepEqual([linear.width_mm,linear.purpose_name,linear.work_details.total_cut_length_mm,linear.work_details.depth_mm],[null,'',550,undefined]);
    assert.deepEqual([expanded.width_mm,expanded.work_details.initial_width_mm,expanded.work_details.drawing.id],[500,400,drawing.id]);
    assert.equal(nonstandard.work_details.initial_width_mm,undefined);
    const year = (await request('/api/employee/profile/year-summary',undefined,employeeLogin.data.token)).data;
    assert.equal(year.measured_items,3);
    assert.equal(year.partial_reports,1);
    const expectedVolume = Math.PI*50*50*75*15/1e9 + 200*300*200*3/1e9 + (500*1000-400*800)*180/1e9;
    assert.ok(Math.abs(year.volume_m3-expectedVolume) < 1e-8);

    assert.equal((await moveUnit(base)).status,200);
    const recordId = objectCard.data.work_history[0].report_id;
    const returned = await request('/api/manager/reports/'+recordId+'/return',{reason:'Уточнить число отверстий',version:0,command_id:randomUUID()},login.data.token);
    assert.equal(returned.status,200);
    const corrected = await request('/api/employee/reports/'+recordId+'/correct',{command_id:randomUUID(),version:1,item_id:report.data.report_items[0].id,
      item:{...countedWork,...measurements,quantity:12}},employeeLogin.data.token);
    assert.equal(corrected.status,200);
    const revised = (await request('/api/manager/objects/'+object.data.id,undefined,login.data.token)).data.work_history[0];
    assert.equal(revised.work_details.equipment_id,equipment.data.id);

    assert.equal((await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations').get()).count, migrations.length);
    assert.equal((await request('/api/auth/logout', {}, login.data.token)).status, 204);
    assert.equal((await request('/api/auth/session', undefined, login.data.token)).status, 401);
  } finally {
    await app.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    rmSync(dataDirectory, { recursive: true, force: true });
  }
});
