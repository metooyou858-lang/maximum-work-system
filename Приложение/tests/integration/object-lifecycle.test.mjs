import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { attachConcludedContract } from './object-contract-fixture.mjs';
import { fixture, workDate } from './work-cabinet-fixture.mjs';

const sensitive = { description: 'SECRET-NOTES-617', contact_details: 'SECRET-CONTACT-617', official_name: 'SECRET-OFFICIAL-617', contract_details: 'SECRET-CONTRACT-617', price_details: 'SECRET-PRICE-617' };
const fullObjectPermissions = ['view_objects', 'create_objects', 'edit_objects', 'view_object_notes', 'edit_object_notes', 'view_object_contacts', 'edit_object_contacts', 'view_object_contract', 'edit_object_contract', 'view_object_prices', 'edit_object_prices', 'release_objects', 'view_object_history', 'view_work_reports'];

function assertNoSecrets(value) {
  const serialized = JSON.stringify(value);
  for (const [field, marker] of Object.entries(sensitive)) {
    assert.equal(serialized.includes(`"${field}":`), false, `Недоступное поле ${field} отсутствует во всём ответе`);
    assert.equal(serialized.includes(marker), false, `Нет утечки значения ${field}`);
  }
}

test('путь объекта: первоначальная подготовка, два редактора, stale и атомарный отказ', async () => fixture(async ({ request, actor, owner, create, app }) => {
  const editorA = await actor('editor.a', ['view_objects', 'edit_objects']);
  const editorB = await actor('editor.b', ['view_objects', 'view_object_notes', 'edit_object_notes']);
  const creator = await actor('creator.only', ['view_objects', 'create_objects']);
  assert.equal((await request('/api/manager/objects', { name: 'Создан без права дополнения' }, creator.token)).status, 201);
  assert.equal((await request('/api/manager/objects', { name: 'Запрет скрытого комментария', description: 'Недоступно' }, creator.token)).status, 403);
  const created = await create();
  assert.equal(created.stage, 'request'); assert.equal(created.version, 1); assert.equal(created.latitude, null);
  const path = `/api/manager/objects/${created.id}`;
  assert.equal((await request('/api/manager/objects')).status, 401);
  for (const body of [{}, [], null, { name: '' }, { name: 'x', stage: 'production' }, { name: 'x', production_snapshot: {} }, { name: 'x', latitude: 48 }]) assert.equal((await request('/api/manager/objects', body, owner)).status, 400);
  assert.equal((await request(path, { name: 'Без версии' }, editorA.token, 'PUT')).status, 400);
  assert.equal((await request(path, { version: '1', name: 'Строковая версия' }, editorA.token, 'PUT')).status, 400);
  assert.equal((await request(path, { version: 1, stage: 'production' }, owner, 'PUT')).status, 400);
  assert.equal((await request(path, { version: 1, name: 'База дополнена' }, editorA.token, 'PUT')).status, 200);
  assert.equal((await request(path, { version: 1, description: 'Старая правка' }, editorB.token, 'PUT')).status, 409);
  const fresh = (await request(path, undefined, editorB.token)).data;
  assert.equal(fresh.name, 'База дополнена');
  const enriched = await request(path, { version: fresh.version, description: 'Заметка второго сотрудника' }, editorB.token, 'PUT');
  assert.equal(enriched.status, 200); assert.equal(enriched.data.stage, 'request');
  const denied = await request(path, { version: enriched.data.version, name: 'Нельзя сохранить частично', description: 'Нельзя изменить' }, editorA.token, 'PUT');
  assert.equal(denied.status, 403);
  const after = (await request(path, undefined, owner)).data;
  assert.equal(after.name, 'База дополнена'); assert.equal(after.description, 'Заметка второго сотрудника'); assert.equal(after.version, enriched.data.version);
  const outcomes = await Promise.all([
    request(path, { version: after.version, name: 'Конкурент A' }, editorA.token, 'PUT'),
    request(path, { version: after.version, description: 'Конкурент B' }, editorB.token, 'PUT'),
  ]);
  assert.deepEqual(outcomes.map(x => x.status).sort(), [200, 409]);
  const row = await app.db.prepare('SELECT * FROM work_objects WHERE id=?').get(created.id);
  assert.equal(row.version, after.version + 1);
  assert.equal((await request('/api/manager/objects', { name: 'Попытка', description: 'Недоступно' }, editorA.token)).status, 403);
}));

test('политика чтения: список, карточка, история и snapshot не раскрывают скрытые группы', async () => fixture(async ({ request, actor, owner, create }) => {
  const reader = await actor('restricted.reader', ['view_objects', 'view_object_history']);
  const plain = await actor('plain.reader', ['view_objects']);
  const object = await create(sensitive); const path = `/api/manager/objects/${object.id}`;
  let list = await request('/api/manager/objects', undefined, reader.token);
  assert.equal(list.status, 200); assert.equal(list.data.find(x => x.id === object.id).is_new, true); assertNoSecrets(list.data);
  const detail = await request(path, undefined, reader.token);
  assert.equal(detail.status, 200); assertNoSecrets(detail.data);
  assert.equal((await request('/api/manager/objects', undefined, reader.token)).data.find(x => x.id === object.id).is_new, false);
  const concluded = await attachConcludedContract(request, path, owner);
  assert.equal((await request(`${path}/release`, { version: concluded.version }, owner)).status, 200);
  const released = (await request(path, undefined, reader.token)).data;
  assert.equal(released.stage, 'production'); assert.ok(released.production_snapshot); assertNoSecrets(released);
  const plainDetail = (await request(path, undefined, plain.token)).data;
  assert.equal(Object.hasOwn(plainDetail, 'views'), false); assert.equal(Object.hasOwn(plainDetail, 'history'), false); assert.equal(Object.hasOwn(plainDetail, 'work_history'), false);
  assertNoSecrets(plainDetail);
  assertNoSecrets((await request('/api/manager/objects', undefined, reader.token)).data);
}));

test('производство: явная фиксация, повтор, дополнение live-карточки сохраняет snapshot', async () => fixture(async ({ request, actor, owner, create, app }) => {
  const editor = await actor('full.editor', fullObjectPermissions.filter(x => x !== 'release_objects'));
  const object = await create(sensitive); const path = `/api/manager/objects/${object.id}`;
  assert.equal((await request(`${path}/release`, { version: 1 }, editor.token)).status, 403);
  const changed = await request(path, { version: 1, contractor_name: 'Подрядчик до фиксации' }, owner, 'PUT'); assert.equal(changed.status, 200);
  const concluded = await attachConcludedContract(request, path, owner);
  assert.equal((await request(`${path}/release`, { version: 1 }, owner)).status, 409);
  const released = await request(`${path}/release`, { version: concluded.version }, owner); assert.equal(released.status, 200);
  const before = await app.db.prepare('SELECT * FROM work_objects WHERE id=?').get(object.id);
  assert.equal(before.stage, 'production'); assert.equal(before.production_snapshot.description, sensitive.description); assert.equal(before.production_snapshot.contractor_name, 'Подрядчик до фиксации');
  assert.equal(before.production_version, concluded.version); assert.equal(before.version, concluded.version + 1);
  assert.equal(before.release_origin, 'explicit'); assert.ok(before.released_at); assert.ok(before.released_by);
  assert.equal((await request(`${path}/release`, { version: concluded.version }, owner)).status, 200, 'Повтор запроса после потери ответа идемпотентен');
  const latest = (await request(path, undefined, editor.token)).data;
  const edited = await request(path, { version: latest.version, description: 'Дополнено после производства', price_details: 'Новая live-цена' }, editor.token, 'PUT'); assert.equal(edited.status, 200);
  const after = await app.db.prepare('SELECT * FROM work_objects WHERE id=?').get(object.id);
  assert.equal(after.description, 'Дополнено после производства'); assert.equal(after.stage, 'production');
  assert.deepEqual(after.production_snapshot, before.production_snapshot); assert.equal(after.production_version, before.production_version); assert.equal(after.released_at, before.released_at);
  assert.equal((await request(`${path}/release`, { version: after.version }, owner)).status, 200);
  assert.deepEqual((await app.db.prepare('SELECT production_snapshot FROM work_objects WHERE id=?').get(object.id)).production_snapshot, before.production_snapshot);
  assert.equal((await app.db.prepare("SELECT COUNT(*)::INTEGER AS count FROM audit_log WHERE target_type='object' AND target_id=? AND event='release_object'").get(object.id)).count, 1, 'Повторная фиксация не создаёт новое производственное событие');
}));

test('права: самостоятельная выдача, активный отзыв, синхронизация и обход через сотрудника', async () => fixture(async ({ request, actor, owner, create, app }) => {
  const administrator = await actor('access.only', ['manage_access']);
  const editor = await actor('revoked.editor', ['view_objects', 'edit_objects']);
  const hr = await actor('hr.only', ['manage_employees']);
  const object = await create(); const path = `/api/manager/objects/${object.id}`;
  assert.equal((await request('/api/manager/settings/access', undefined, administrator.token)).status, 200);
  assert.equal((await request('/api/manager/settings/access', undefined, hr.token)).status, 403);
  const accessPath = `/api/manager/settings/access/${editor.employeeId}`;
  assert.equal((await request(accessPath, { permissions: ['view_objects'] }, administrator.token, 'PUT')).status, 200);
  assert.equal((await request(path, { version: 1, name: 'Запрещено старой сессии' }, editor.token, 'PUT')).status, 403);
  assert.equal((await request(path, undefined, editor.token)).status, 200);
  assert.deepEqual((await app.db.prepare('SELECT permission FROM user_permissions WHERE user_id=? ORDER BY permission').all(editor.userId)).map(x => x.permission), ['view_objects']);
  assert.deepEqual((await app.db.prepare('SELECT permissions FROM work_employee_access WHERE employee_id=?').get(editor.employeeId)).permissions, ['view_objects']);
  assert.equal((await request(accessPath, { permissions: ['edit_objects'] }, administrator.token, 'PUT')).status, 400, 'Противоречивый набор отклонён целиком');
  assert.equal((await request(accessPath, { permissions: ['view_objects', 'edit_objects', 'manage_access'] }, administrator.token, 'PUT')).status, 200, 'Управляющий вправе выдать полномочия, отсутствующие у него самого');
  assert.equal((await request(path, { version: 1, name: 'После новой выдачи' }, editor.token, 'PUT')).status, 200);
  assert.equal((await request('/api/manager/settings/access', undefined, editor.token)).status, 200);
  const employee = await app.db.prepare('SELECT * FROM work_employees WHERE id=?').get(editor.employeeId);
  const employeeInput = Object.fromEntries(['full_name', 'position', 'email', 'phone', 'birth_date', 'clothing_size', 'shoe_size', 'privacy_confirmed_at'].map(key => [key, employee[key]]));
  employeeInput.position = 'Исполнитель';
  assert.equal((await request(`/api/manager/employees/${editor.employeeId}`, { ...employeeInput, permissions: ['view_objects'] }, hr.token, 'PUT')).status, 403);
  assert.ok((await app.db.prepare('SELECT permissions FROM work_employee_access WHERE employee_id=?').get(editor.employeeId)).permissions.includes('manage_access'));
  assert.equal((await request(accessPath, { permissions: [] }, owner, 'PUT')).status, 200);
  assert.equal((await request(path, undefined, editor.token)).status, 403);
}));

test('производственный путь: assignment gate, геопроверка и собственный отчёт после фиксации', async () => fixture(async ({ request, actor, owner, create, app }) => {
  const worker = await actor('production.worker', ['employee_cabinet']);
  const other = await actor('production.other', ['employee_cabinet']);
  const object = await create({ address: 'Синтетическая площадка', latitude: 48.4, longitude: 135.1, radius: 200, address_verified: true });
  const path = `/api/manager/objects/${object.id}`; const date = await workDate(app.db);
  const assignmentBody = { date, employee_id: worker.employeeId, object_id: object.id };
  assert.equal((await request('/api/manager/work-day/assignments', assignmentBody, owner)).status, 409, 'Геоточка сама по себе не допускает производство');
  const withoutGeo = await create({ name: 'Производство без геоточки' });
  const withoutGeoConcluded = await attachConcludedContract(request, `/api/manager/objects/${withoutGeo.id}`, owner);
  assert.equal((await request(`/api/manager/objects/${withoutGeo.id}/release`, { version: withoutGeoConcluded.version }, owner)).status, 200);
  assert.equal((await request('/api/manager/work-day/assignments', { ...assignmentBody, object_id: withoutGeo.id }, owner)).status, 409, 'После фиксации сохранена геопроверка назначения');
  const catalog = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const work = catalog.works.find(x => x.shape === 'round');
  const reportBody = { report_text: 'Синтетический производственный отчёт', items: [{ material:'Бетон', depth_mm:180, equipment_serial:'TEST-1', catalog_item_id: work.id, purpose_id: catalog.purposes[0].id, location_level_type: 'roof', location_part_type: 'house', part_number: 1, section_number: 1, diameter_mm: 100, thickness_mm: 180, position: 'ceiling', work_height_m: 3.2, quantity: 2, comment_text: '' }] };
  // Моделируем обход интерфейса/старое назначение: сервер отчёта обязан сам проверить стадию объекта.
  const legacy = await app.db.prepare("INSERT INTO work_day_assignments(work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at) VALUES(?,?,?,'Рабочий','Старое назначение','',48.4,135.1,150,(SELECT id FROM users WHERE login='lifecycle.owner'),'now','now') RETURNING id").run(date, worker.employeeId, object.id);
  await app.db.prepare("INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,48.4,135.1,10,0,1,'now')").run(legacy.lastInsertRowid);
  assert.equal((await request(`/api/employee/work-day/${legacy.lastInsertRowid}/report`, reportBody, worker.token)).status, 409, 'Direct API не обходит допуск');
  assert.equal((await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM work_day_reports').get()).count, 0);
  await app.db.prepare('DELETE FROM work_day_arrivals WHERE assignment_id=?').run(legacy.lastInsertRowid);
  await app.db.prepare('DELETE FROM work_day_assignments WHERE id=?').run(legacy.lastInsertRowid);
  const concluded = await attachConcludedContract(request, path, owner);
  assert.equal((await request(`${path}/release`, { version: concluded.version }, owner)).status, 200);
  await app.db.prepare("UPDATE work_employee_access SET state='pending_activation' WHERE employee_id=?").run(worker.employeeId);
  assert.equal((await request('/api/manager/work-day/assignments', assignmentBody, owner)).status, 409, 'Сохранена проверка активации сотрудника');
  await app.db.prepare("UPDATE work_employee_access SET state='active' WHERE employee_id=?").run(worker.employeeId);
  const assignment = await request('/api/manager/work-day/assignments', assignmentBody, owner); assert.equal(assignment.status, 201);
  assert.equal((await request(`/api/employee/work-day?date=${date}`, undefined, worker.token)).data.assignment.object_name, object.name);
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/arrival`, { latitude: 48.4, longitude: 135.1, accuracy: 10 }, other.token)).status, 404);
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/report`, reportBody, other.token)).status, 409);
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/report`, reportBody, worker.token)).status, 409, 'До прибытия отчёт запрещён');
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/arrival`, { latitude: 48.4, longitude: 135.1, accuracy: 10 }, worker.token)).status, 201);
  const beforeComplete = (await request(path, undefined, owner)).data;
  const completed = await request(`${path}/stage`, { version: beforeComplete.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(completed.status, 200); assert.equal(completed.data.stage, 'work_completed');
  assert.equal((await request(`/api/employee/work-day?date=${date}`, undefined, worker.token)).data.assignment.id, assignment.data.id, 'Завершение не скрывает существующее назначение');
  assert.equal((await request('/api/manager/work-day/assignments', { ...assignmentBody, date: await workDate(app.db, 1) }, owner)).status, 409, 'Завершённый объект не получает новые назначения');
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/report`, reportBody, worker.token)).status, 201);
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/report`, reportBody, worker.token)).status, 409);
  assert.equal((await request(path, undefined, owner)).data.work_history.length, 1);
}));

test('посещение фактического объекта связывает личный отчёт, расход, историю и закрытие', async () => fixture(async ({ request, actor, owner, create, app }) => {
  const worker = await actor('visit.worker', ['employee_cabinet']);
  const other = await actor('visit.other', ['employee_cabinet']);
  const openSite = async name => {
    const object = await create({ name, address: name, latitude: 48.4, longitude: 135.1, radius: 200, address_verified: true,
      work_without_contract: true, document_requirements: [] });
    const path = '/api/manager/objects/' + object.id;
    assert.equal((await request(path + '/release', { version: object.version }, owner)).status, 200);
    return { id: object.id, path };
  };
  const planned = await openSite('Объект А');
  const actual = await openSite('Объект Б');
  const date = await workDate(app.db);
  const assignment = await request('/api/manager/work-day/assignments', { date, object_id: planned.id, employee_id: worker.employeeId }, owner);
  assert.equal(assignment.status, 201);
  const arrive = () => request('/api/employee/visits', { command_id: randomUUID(), object_id: actual.id, latitude: 48.4, longitude: 135.1, accuracy: 10 }, worker.token);
  const first = await arrive();
  assert.equal(first.status, 201, 'Отдельный выезд на фактическую площадку');
  const visit = '/api/employee/visits/' + first.data.visit_id;
  const catalog = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const equipment = await request('/api/manager/equipment', {
    name:'Учебная машина',equipment_type:'Установка',inventory_number:'V-1',serial_number:'TEST-1',
  },owner);
  assert.equal(equipment.status,201);
  const items = [{ material:'Бетон', depth_mm:180, equipment_serial:'TEST-1', catalog_item_id: catalog.works.find(w => w.shape === 'round').id, purpose_id: catalog.purposes[0].id,
    location_level_type: 'roof', diameter_mm: 100, thickness_mm: 180, position: 'floor', quantity: 2 }];
  const stock = '/api/manager/warehouse';
  const item = (await request(stock + '/items', { name: 'Диск', unit: 'шт' }, owner)).data.id;
  const warehouse = async () => (await request(stock, undefined, owner)).data;
  const places = (await warehouse()).places;
  const base = places.find(p => p.kind === 'base').id;
  const holder = places.find(p => p.employee_id === worker.employeeId).id;
  const movement = body => request(stock + '/movements', { ...body, command_id: randomUUID(), item_id: item }, owner);
  assert.equal((await movement({ type: 'receipt', quantity: 10, to_place_id: base })).status, 201);
  assert.equal((await movement({ type: 'issue', quantity: 4, from_place_id: base, to_place_id: holder, object_id: planned.id })).status, 201);
  const options = token => request(visit + '/warehouse-items', undefined, token);
  assert.equal((await options(other.token)).status, 404);
  assert.deepEqual((await options(worker.token)).data.items.map(i => i.id), [item]);
  const report = { command_id: randomUUID(), report_text: 'Первый выезд', items, consumables: [{ item_id: item, quantity: 3 }] };
  const submit = (body, token = worker.token) => request(visit + '/report', body, token);
  assert.equal((await submit(report, other.token)).status, 404);
  assert.equal((await request('/api/employee/work-day/' + assignment.data.id + '/report', report, worker.token)).status, 409);
  const unstocked = (await request(stock + '/items', { name: 'Запасной диск', unit: 'шт' }, owner)).data.id;
  assert.equal((await submit({ ...report, consumables: [...report.consumables, { item_id: unstocked, quantity: 1 }] })).status, 400);
  assert.equal((await options(worker.token)).data.items[0].quantity, '4.000', 'Ошибка в последней строке откатывает расход и отчёт');
  assert.deepEqual((await Promise.all([submit(report), submit(report)])).map(r => r.status).sort(), [200, 201]);
  assert.equal((await submit({ ...report, command_id: randomUUID() })).status, 409);
  assert.equal((await submit({ ...report, report_text: 'Подмена' })).status, 409);
  const addition = { ...report, command_id: randomUUID(), report_text: 'Дополнение', items:[{ ...items[0], equipment_serial:'ВНЕ-РЕЕСТРА' }], consumables: [{ item_id: item, quantity: 2 }] };
  const append = (body, token = worker.token) => request(visit + '/report-additions', body, token);
  assert.equal((await append(addition, other.token)).status, 404);
  assert.deepEqual((await Promise.all([append(addition), append(addition)])).map(r => r.status).sort(), [200, 201]);
  const summary = (await request(actual.path + '/warehouse',undefined,owner)).data;
  assert.deepEqual(summary.consumptions,[{item_id:item,name:'Диск',unit:'шт',quantity:'3.000'}]);
  assert.deepEqual(summary.equipment.map(unit => unit.serial_number).sort(),['TEST-1','ВНЕ-РЕЕСТРА']);
  assert.equal(summary.equipment.find(unit => unit.id === equipment.data.id).inventory_number,'V-1');
  assert.deepEqual(summary.work_equipment.map(group => [group.work_name,group.equipment.map(unit => unit.serial_number).sort()]),[
    [catalog.works.find(work => work.id === items[0].catalog_item_id).name,['TEST-1','ВНЕ-РЕЕСТРА']],
  ]);
  assert.deepEqual((await request(planned.path + '/warehouse',undefined,owner)).data.work_equipment,[]);
  assert.deepEqual((await request(planned.path + '/warehouse',undefined,owner)).data.equipment,[]);
  const state = await warehouse();
  assert.deepEqual(state.movements.filter(m => m.type === 'report_consumption').map(m => [m.work_date, m.from_place_id, m.quantity]), [[date, holder, '3.000']]);
  assert.deepEqual(state.reviews.map(r => [r.work_date, r.object_id, r.requested_quantity]), [[date, actual.id, '2.000']]);
  await app.db.prepare("UPDATE work_employees SET full_name='Новое имя' WHERE id=?").run(worker.employeeId);
  const history = (await request(actual.path, undefined, owner)).data.work_history;
  assert.equal(history.length, 1);
  assert.deepEqual([history[0].work_date, history[0].employee_name, history[0].quantity, history[0].additions.length], [date, 'Синтетический visit.worker', 2, 1]);
  const plan = (await request(planned.path, undefined, owner)).data;
  assert.deepEqual([plan.work_history, plan.completion_checks.reports_pending], [[], 1]);

  const second = await arrive();
  assert.equal(second.status, 201);
  assert.notEqual(second.data.visit_id, first.data.visit_id);
  const object = (await request(actual.path, undefined, owner)).data;
  const finished = await request(actual.path + '/stage', { version: object.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(finished.data.completion_checks.reports_pending, 1);
  const close = () => request(actual.path + '/close', { version: finished.data.version, confirm_obligations: true }, owner);
  assert.equal((await close()).status, 409);
  const secondPath = '/api/employee/visits/' + second.data.visit_id;
  assert.equal((await request(secondPath + '/warehouse-items', undefined, worker.token)).status, 200);
  assert.equal((await request(secondPath + '/report', report, worker.token)).status, 409, 'Одна команда не оплачивает два посещения');
  assert.equal((await request(secondPath + '/report', { command_id: randomUUID(), items }, worker.token)).status, 201);
  assert.equal((await append({ ...addition, command_id: randomUUID() })).status, 409);
  const closed = await close();
  assert.equal(closed.status, 200);
  assert.equal(closed.data.work_history.length, 2);
  assert.equal((await submit(report)).status, 200, 'Ответ на уже принятую команду восстанавливается после закрытия');
}));

test('архив сохраняет дату отчёта и не разрешает новые работы по записи без личного прибытия', async () => fixture(async ({ request, actor, owner, create, app }) => {
  const worker = await actor('archive.worker', ['employee_cabinet']);
  const object = await create({ address: 'Архивная площадка', latitude: 48.4, longitude: 135.1, radius: 200, address_verified: true, work_without_contract: true });
  const path = '/api/manager/objects/' + object.id;
  assert.equal((await request(path + '/release', { version: object.version }, owner)).status, 200);
  const plan = async date => (await request('/api/manager/work-day/assignments', { date, object_id: object.id, employee_id: worker.employeeId }, owner)).data;
  const legacy = await plan(await workDate(app.db, -3));
  const reportDate = await workDate(app.db, -2);
  const visitDate = await workDate(app.db, -1);
  const dated = await plan(reportDate);
  const report = id => app.db.prepare("INSERT INTO work_day_reports(assignment_id,report_text,submitted_at) VALUES(?,'Архивный отчёт',?) RETURNING id").get(id, new Date().toISOString());
  const noVisit = await report(legacy.id);
  await app.db.prepare(`INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at)
    VALUES(?,48.4,135.1,10,0,1,?)`).run(dated.id, reportDate + 'T01:00:00Z');
  const withVisit = await report(dated.id);
  await app.db.prepare('UPDATE work_day_arrivals SET work_date=?,arrived_at=? WHERE assignment_id=?').run(visitDate, visitDate + 'T01:00:00Z', dated.id);
  const catalog = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const items = [{ material:'Бетон', depth_mm:180, equipment_serial:'TEST-1', catalog_item_id: catalog.works.find(w => w.shape === 'round').id, purpose_id: catalog.purposes[0].id, location_level_type: 'roof', diameter_mm: 100, thickness_mm: 180, position: 'floor', quantity: 1 }];
  const old = { command_id: randomUUID(), report_text: 'Архивное дополнение', items };
  await app.db.prepare(`INSERT INTO work_report_additions(report_id,command_id,payload,author_id,author_name,report_text,submitted_at)
    VALUES(?,?,?::jsonb,?,'Автор',?,?)`).run(noVisit.id, old.command_id, JSON.stringify({ report: old.report_text, items, consumables: [] }), worker.userId, old.report_text, new Date().toISOString());
  const append = body => request('/api/employee/work-day/' + legacy.id + '/report-additions', body, worker.token);
  assert.equal((await append(old)).status, 200);
  assert.equal((await append({ ...old, command_id: randomUUID() })).status, 409);
  const history = (await request(path, undefined, owner)).data.work_history;
  assert.deepEqual(history.map(row => [row.report_id, row.work_date, row.additions.length]), [
    [withVisit.id, reportDate, 0], [noVisit.id, await workDate(app.db, -3), 1],
  ]);
}));

test('четыре этапа: отдельные права, stale, повтор, фиксация и возобновление без замены snapshot', async () => fixture(async ({request,actor,owner,create,app}) => {
  const releaseOnly = await actor('release.only', ['view_objects','release_objects']);
  const stagesOnly = await actor('stages.only', ['view_objects','manage_object_stages']);
  const object = await create({description:'Первая версия'}); const path=`/api/manager/objects/${object.id}`;
  assert.equal(object.stage,'request');
  const change=(body,token=owner)=>request(`${path}/stage`,body,token);
  assert.equal((await change({version:1,stage:'preparation'},releaseOnly.token)).status,403);
  for(const body of [null,[],{stage:'preparation'},{version:'1',stage:'preparation'},{version:1,stage:'closed'},{version:1,stage:'preparation',extra:true}]) assert.equal((await change(body)).status,400);
  assert.equal((await change({version:1,stage:'work_completed',physical_completion_confirmed:true})).status,409);
  const prep=(await change({version:1,stage:'preparation'},stagesOnly.token)).data;
  assert.equal(prep.stage,'preparation'); assert.equal(prep.version,2); assert.equal(prep.production_snapshot,undefined);
  assert.equal((await change({version:1,stage:'preparation'},stagesOnly.token)).data.version,2,'Idempotent повтор не повышает версию');
  assert.equal((await request(`${path}/release`,{version:2},stagesOnly.token)).status,403);
  const concluded=await attachConcludedContract(request,path,owner);
  const production=(await request(`${path}/release`,{version:concluded.version},releaseOnly.token)).data;
  const fixedSnapshot=(await request(path,undefined,owner)).data.production_snapshot;
  assert.equal(production.stage,'production');
  assert.equal((await change({version:production.version-1,stage:'work_completed',physical_completion_confirmed:true})).status,409);
  const edited=(await request(path,{version:production.version,description:'Дополнение'},owner,'PUT')).data;
  assert.equal((await change({version:edited.version,stage:'work_completed',physical_completion_confirmed:true},releaseOnly.token)).status,403);
  const completed=(await change({version:edited.version,stage:'work_completed',physical_completion_confirmed:true},stagesOnly.token)).data;
  assert.equal(completed.stage,'work_completed'); assert.ok(completed.completed_at);
  assert.deepEqual(completed.production_snapshot,production.production_snapshot);
  assert.equal((await request(`${path}/release`,{version:production.version},releaseOnly.token)).data.stage,'work_completed','Legacy release не возобновляет завершённый объект');
  assert.equal((await change({version:completed.version,stage:'production'},stagesOnly.token)).status,403);
  const reopened=(await change({version:completed.version,stage:'production'})).data;
  assert.equal(reopened.stage,'production'); assert.equal(reopened.completed_at,null);
  assert.deepEqual(reopened.production_snapshot,fixedSnapshot);
  await app.db.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='manage_object_stages'").run(stagesOnly.userId);
  assert.equal((await change({version:reopened.version,stage:'work_completed',physical_completion_confirmed:true},stagesOnly.token)).status,403,'Активный отзыв действует в старом сеансе');
  const events=await app.db.prepare("SELECT event FROM audit_log WHERE target_type='object' AND target_id=? ORDER BY id").all(object.id);
  for(const event of ['start_object_preparation','release_object','complete_object_work','reopen_object_work']) assert.equal(events.filter(row=>row.event===event).length,1,event);
}));

test('завершение между чтением стадии и записью блокирует новые назначения и прибытия', async () => fixture(async ({request,actor,owner,create,app}) => {
  const worker=await actor('race.worker',['employee_cabinet']);
  const object=await create({address:'Учебная площадка',latitude:48.4,longitude:135.1,radius:200,address_verified:true});
  const path=`/api/manager/objects/${object.id}`;
  const concluded=await attachConcludedContract(request,path,owner);
  assert.equal((await request(`${path}/release`,{version:concluded.version},owner)).status,200);
  const body={date:await workDate(app.db),employee_id:worker.employeeId,object_id:object.id};
  const tomorrow=await workDate(app.db,1);
  const assignment=(await request('/api/manager/work-day/assignments',body,owner)).data;
  for(const operation of ['assignment','arrival']) {
    let entered,resume,timer,once=true;
    const paused=new Promise(resolve=>entered=resolve), gate=new Promise(resolve=>resume=resolve);
    const transaction=app.db.transaction;
    app.db.transaction=callback=>transaction(tx=>callback({...tx,prepare(sql){
      const statement=tx.prepare(sql);
      if(sql==='SELECT stage FROM work_objects WHERE id=? FOR SHARE' || (sql.includes('FROM work_objects o') && sql.endsWith('FOR SHARE OF o'))) return {...statement,async get(...params){
        if(once){once=false;entered();await gate;}
        return statement.get(...params);
      }};
      return statement;
    }}));
    let pending;
    try {
      pending=operation==='assignment'
        ? request('/api/manager/work-day/assignments',{...body,date:tomorrow},owner)
        : request(`/api/employee/work-day/${assignment.id}/arrival`,{latitude:48.4,longitude:135.1,accuracy:10},worker.token);
      await Promise.race([paused,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Не достигнута transactional stage check')),5000);})]);
      clearTimeout(timer);
      const fresh=(await request(path,undefined,owner)).data;
      const completed=await request(`${path}/stage`,{version:fresh.version,stage:'work_completed',physical_completion_confirmed:true},owner);
      assert.equal(completed.status,200);
      resume();
      assert.equal((await pending).status,409,operation);
      if(operation==='assignment') assert.equal(await app.db.prepare("SELECT id FROM work_day_assignments WHERE object_id=? AND work_date=?").get(object.id,tomorrow),undefined);
      else assert.equal(await app.db.prepare('SELECT id FROM work_day_arrivals WHERE assignment_id=?').get(assignment.id),undefined);
      assert.equal((await request(`${path}/stage`,{version:completed.data.version,stage:'production'},owner)).status,200);
    } finally {clearTimeout(timer);resume();app.db.transaction=transaction;if(pending)await pending;}
  }
}));

test('складской HTTP проводит приёмку с повтором команды и откатом новой позиции', async () => fixture(async ({ app, request, actor, create }) => {
  const root = '/api/manager/warehouse';
  const viewer = await actor('receipt.viewer', ['view_warehouse']);
  const manager = await actor('receipt.manager', ['manage_warehouse']);
  const object = await create();
  const state = async () => (await request(root, undefined, viewer.token)).data;
  const { places } = await state();
  const base = places.find(place => place.kind === 'base');
  const holder = places.find(place => place.employee_id === viewer.employeeId);
  const command = { command_id: randomUUID(), new_item: { name: ' Лента ', unit: ' м ' }, quantity: '5.125', comment: ' Приёмка ' };
  const receive = body => request(root + '/receipts', body, manager.token);
  assert.equal((await request(root + '/receipts', command)).status, 401);
  assert.equal((await request(root + '/receipts', command, viewer.token)).status, 403);
  const results = await Promise.all([receive(command), receive({
    ...command, command_id: command.command_id.toUpperCase(), new_item: { name: 'Лента', unit: 'м' }, quantity: 5.125, comment: 'Приёмка',
  })]);
  assert.deepEqual(results.map(result => result.status), [201, 201]);
  assert.deepEqual(results[0].data, results[1].data);
  const { item, movement, balances } = results[0].data;
  assert.deepEqual([item.name, item.unit, movement.command_id, movement.item_id, movement.type, movement.comment],
    ['Лента', 'м', command.command_id, item.id, 'receipt', 'Приёмка']);
  assert.deepEqual(balances, [{ place_id: base.id, place_name: base.name, quantity: '5.125' }]);
  assert.equal((await receive({ ...command, quantity: 6 })).status, 409);
  assert.equal((await receive({ ...command, new_item: { name: 'Другая лента', unit: 'м' } })).status, 409);
  const { new_item, ...rest } = command;
  assert.equal((await receive({ ...rest, item_id: item.id })).data.movement.id, movement.id);
  assert.equal((await receive({ ...command, item_id: item.id })).status, 400);
  assert.equal((await state()).items.length, 1);
  assert.equal((await state()).movements.length, 1);
  const existing = await receive({ command_id: randomUUID(), item_id: item.id, quantity: 2 });
  assert.equal(existing.status, 201);
  assert.equal(existing.data.item.id, item.id);
  assert.equal(existing.data.balances[0].quantity, '7.125');
  assert.equal((await receive({ ...command, command_id: existing.data.movement.command_id, comment: '', quantity: 2 })).data.movement.id, existing.data.movement.id);
  assert.equal((await receive({ ...command, command_id: randomUUID() })).status, 409);

  const outgoing = await request(root + '/movements', {
    command_id: randomUUID(), type: 'issue', item_id: item.id, from_place_id: base.id, to_place_id: holder.id, object_id: object.id, quantity: 2,
  }, manager.token);
  assert.equal(outgoing.status, 201);
  assert.equal(outgoing.data.type, 'issue');
  assert.deepEqual(outgoing.data.balances, [
    { place_id: base.id, place_name: base.name, quantity: '5.125' },
    { place_id: holder.id, place_name: holder.name, quantity: '2.000' },
  ]);

  await app.db.exec("ALTER TABLE warehouse_movements ADD CONSTRAINT test_reject_receipt CHECK(comment <> 'Откат')");
  const rollback = { command_id: randomUUID(), new_item: { name: 'Клей', unit: 'л' }, quantity: 1, comment: 'Откат' };
  assert.equal((await receive(rollback)).status, 500);
  const afterFailure = await state();
  assert.deepEqual(afterFailure.items.map(row => row.id), [item.id]);
  assert.equal(afterFailure.balances.length, 2);
  assert.equal(afterFailure.movements.length, 3);
  assert.equal((await receive({ ...rollback, comment: '' })).status, 201);
}));

test('складской HTTP разделяет проведение, чтение и изменение карточки оборудования', async () => fixture(async ({ request, actor, create, owner }) => {
  const root = '/api/manager/warehouse';
  const editor = await actor('warehouse.editor', ['manage_equipment']);
  const viewer = await actor('warehouse.viewer', []);
  const manager = await actor('warehouse.manager', []);
  await create(sensitive);
  assert.equal((await request(root, undefined, editor.token)).status, 403);
  for (const [user, right] of [[viewer, 'view_warehouse'], [manager, 'manage_warehouse']]) {
    assert.equal((await request(`/api/manager/settings/access/${user.employeeId}`, { permissions: [right] }, owner, 'PUT')).status, 200);
    const response = await request(root, undefined, user.token);
    assert.equal(response.status, 200);
    assertNoSecrets(response.data);
  }
  const placesPath = '/api/manager/equipment/places';
  assert.equal((await request(placesPath, undefined, viewer.token)).status, 403);
  const { places } = (await request(placesPath, undefined, editor.token)).data;
  for (const place of places) {
    assert.equal(place.closed, false);
    assert.equal('closed_at' in place, false);
  }
  const base = places.find(p => p.kind === 'base').id;
  const holder = places.find(p => p.employee_id === manager.employeeId);
  const equipment = { inventory_number: 'T-1', name: 'Учебный бур', equipment_type: 'Бур' };
  const equipmentPath = '/api/manager/equipment';
  const created = await request(equipmentPath, { ...equipment, serial_number: 'SN-01', warehouse_place_id: base }, editor.token);
  assert.equal(created.status, 201);
  const card = equipmentPath + '/' + created.data.id;
  const movePath = root + '/equipment/movements';
  const move = { equipment_id: created.data.id, place_id: holder.id };
  assert.equal((await request(movePath, move, editor.token)).status, 403);
  assert.equal((await request(movePath, move, manager.token)).data.warehouse_place_id, holder.id);
  assert.equal((await request(card, { ...equipment, warehouse_place_id: base }, editor.token, 'PUT')).status, 400);
  const updated = await request(card, equipment, editor.token, 'PUT');
  assert.equal(updated.data.serial_number, 'SN-01');
  assert.equal(updated.data.warehouse_place_id, holder.id);
  assert.equal((await request(card, { ...equipment, serial_number: 'SN-02' }, editor.token, 'PUT')).data.serial_number, 'SN-02');
  const warehouse = (await request(root, undefined, viewer.token)).data;
  assert.equal(warehouse.equipment[0].place_name, holder.name);
  assert.equal(warehouse.equipment[0].serial_number, 'SN-02');
  assert.deepEqual(warehouse.equipment_movements.map(m => [m.from_place_id, m.to_place_id]), [[base,holder.id],[null,base]]);
  for (const [suffix, method] of [['/items', 'POST'], ['/items/1/thresholds', 'PUT'], ['/movements', 'POST'], ['/reviews/1', 'POST'], ['/equipment/movements','POST']]) {
    assert.equal((await request(root + suffix, {}, viewer.token, method)).status, 403);
  }
}));

test('расход отчёта: собственный объект, откат, однократное списание и сверка', async () => fixture(async ({ app, request, actor, create, owner }) => {
  const worker = await actor('consumption.worker', ['employee_cabinet']);
  const planner = await actor('consumption.planner', ['employee_cabinet','manage_assignments']);
  const object = await create({ address: 'Площадка', latitude: 48.4, longitude: 135.1, radius: 200, address_verified: true });
  const path = `/api/manager/objects/${object.id}`;
  const contract = await attachConcludedContract(request, path, owner);
  assert.equal((await request(path + '/release', { version: contract.version }, owner)).status, 200);
  const date = await workDate(app.db);
  const assignment = (await request('/api/manager/work-day/assignments', { date, employee_id: worker.employeeId, object_id: object.id }, owner)).data;
  const day = `/api/employee/work-day/${assignment.id}`;
  const choices = token => request(day + '/warehouse-items', undefined, token);
  const invalidId = await request('/api/employee/work-day/9223372036854775808/warehouse-items', undefined, worker.token);
  assert.equal(invalidId.status, 400);
  assert.equal((await choices(worker.token)).status, 409);
  assert.equal((await request(day + '/arrival', { latitude: 48.4, longitude: 135.1, accuracy: 10 }, worker.token)).status, 201);
  assert.equal((await choices(planner.token)).status, 409);
  const root = '/api/manager/warehouse';
  const warehouse = async () => (await request(root, undefined, owner)).data;
  const { places } = await warehouse();
  const base = places.find(p => p.kind === 'base').id;
  const site = places.find(p => p.object_id === object.id).id;
  const holder = places.find(p => p.employee_id === worker.employeeId).id;
  const createItem = async name => {
    const response = await request(root + '/items', { name, unit: 'шт' }, owner);
    assert.equal(response.status, 201);
    return response.data.id;
  };
  const full = await createItem('Есть');
  const empty = await createItem('Ноль');
  const elsewhere = await createItem('Другой');
  const movement = async body => {
    const response = await request(root + '/movements', { command_id: randomUUID(), ...body }, owner);
    assert.equal(response.status, 201);
  };
  await movement({ type: 'receipt', item_id: full, quantity: 100, to_place_id: base });
  await movement({ type: 'issue', item_id: full, quantity: 30, from_place_id: base, to_place_id: holder, object_id: object.id });
  await movement({ type:'receipt',item_id:empty,quantity:1,to_place_id:base });
  await movement({ type:'issue',item_id:empty,quantity:1,from_place_id:base,to_place_id:holder });
  await movement({ type:'return',item_id:empty,quantity:1,from_place_id:holder,to_place_id:base });
  const { items } = (await choices(worker.token)).data;
  assert.deepEqual(items.map(row => [row.id,row.quantity]), [[full,'30.000'],[empty,'0.000']]);
  const catalog = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const works = [{ material:'Бетон', depth_mm:180, equipment_serial:'TEST-1', catalog_item_id: catalog.works.find(w => w.shape === 'round').id, purpose_id: catalog.purposes[0].id, location_level_type: 'roof', diameter_mm: 100, thickness_mm: 180, position: 'floor', quantity: 2 }];
  const submit = consumables => request(day + '/report', { items: works, consumables }, worker.token);
  const used = { item_id: full, quantity: 25 };
  assert.equal((await submit([used,{ item_id: elsewhere, quantity: 1 }])).status, 400);
  const send = () => submit([used, { item_id: empty, quantity: 3 }]);
  const results = await Promise.all([send(),send()]);
  assert.deepEqual(results.map(r => r.status).sort(), [201,409]);
  assert.equal((await choices(worker.token)).status, 200);
  const own = (await request('/api/employee/work-day?date=' + date, undefined, worker.token)).data.assignment;
  assert.deepEqual(own.consumables, results.find(r => r.status === 201).data.consumables);
  assert.deepEqual(own.consumables.map(c => [c.item_id,c.status,c.available_quantity]), [[full,'posted','30.000'],[empty,'pending','0.000']]);
  const schedule = (await request('/api/manager/work-day?date=' + date, undefined, planner.token)).data;
  assert.equal('consumables' in schedule.assignments[0], false);
  const state = await warehouse();
  const consumed = state.movements.filter(m => m.type === 'report_consumption');
  assert.equal(consumed.length, 1);
  assert.equal(consumed[0].work_date, date);
  assert.equal(state.balances.find(b => b.item_id === full && b.place_id === holder).quantity, '5.000');
  assert.equal(state.balances.find(b => b.item_id === empty && b.place_id === holder).quantity, '0.000');
  assert.equal(state.reviews.length, 1);
  const postedReviews = (await request(root + '?review_status=posted', undefined, owner)).data;
  assert.equal(postedReviews.reviews[0].status, 'posted');
  assert.equal(postedReviews.pending_review_count, 1);
  const review = state.reviews[0];
  assert.equal(review.work_date, date);
  assert.ok(review.reason);
  assert.equal(review.requested_quantity, '3.000');
  const reviewPath = root + '/reviews/' + review.id;
  assert.equal((await request(reviewPath, { action:'post' }, owner)).status, 409);
  assert.equal((await request(reviewPath, { action:'dismiss', comment:'Ошибка записи' }, owner)).data.status, 'dismissed');
  assert.equal((await request(reviewPath, { action:'dismiss', comment:'Повтор' }, owner)).status, 409);
  const afterReview = await warehouse();
  assert.equal(afterReview.reviews.length, 0);
  assert.equal(afterReview.pending_review_count, 0);
  const history = (await request(root + '?review_status=dismissed', undefined, owner)).data.reviews;
  assert.deepEqual(history.map(r => [r.id,r.available_quantity,r.resolution_comment,r.resolved_by_login]), [[review.id,'0.000','Ошибка записи','lifecycle.owner']]);
  const addition = { command_id: randomUUID(), report_text: 'Вторая работа', items: [{ ...works[0], quantity: 4 }],
    consumables: [{ item_id: full, quantity: 2 }] };
  const append = (body, token = worker.token) => request(day + '/report-additions', body, token);
  assert.equal((await append(addition, planner.token)).status, 404);
  assert.equal((await append({ ...addition, command_id: 'invalid' })).status, 400);
  assert.equal((await append({ ...addition, consumables: [...addition.consumables, { item_id: elsewhere, quantity: 1 }] })).status, 400);
  const repeated = await Promise.all([append(addition), append(addition)]);
  assert.deepEqual(repeated.map(r => r.status).sort(), [200, 201]);
  const saved = repeated.find(r => r.status === 201).data;
  assert.equal(saved.additions.length, 1);
  const [first] = saved.additions;
  assert.equal(first.author_name, 'Синтетический consumption.worker');
  assert.ok(Number.isFinite(Date.parse(first.submitted_at)));
  assert.equal(first.report_text, 'Вторая работа');
  assert.deepEqual(first.report_items.map(row => row.quantity), [4]);
  assert.deepEqual(first.consumables.map(row => [row.requested_quantity,row.status]), [['2.000','posted']]);
  assert.deepEqual(saved.report_items, own.report_items);
  assert.equal(saved.submitted_at, own.submitted_at);
  assert.deepEqual(saved.consumables.map(row => row.requested_quantity), ['25.000','3.000']);
  assert.equal((await append({ ...addition, report_text: 'Другой итог' })).status, 409);
  assert.equal((await append({ ...addition, items: works })).status, 409);
  assert.equal((await append({ ...addition, consumables: [] })).status, 409);
  const another = await append({ ...addition, command_id: randomUUID(), consumables: [{ item_id: full, quantity: 6 }] });
  assert.equal(another.status, 201);
  const additions = another.data.additions;
  assert.deepEqual(additions.map(row => row.consumables[0].status), ['posted','pending']);
  const objectReports = (await request(path, undefined, owner)).data.work_history;
  assert.equal(objectReports.length, 1);
  assert.deepEqual(objectReports[0].additions, additions);
  assert.deepEqual((await request('/api/employee/work-day?date=' + date, undefined, worker.token)).data.assignment.additions, additions);
  assert.equal('additions' in (await request('/api/manager/work-day?date=' + date, undefined, planner.token)).data.assignments[0], false);
  await app.db.prepare('UPDATE work_day_assignments SET work_date=CURRENT_DATE+INTERVAL \'2 days\' WHERE id=?').run(assignment.id);
  assert.equal((await append({ ...addition, command_id: randomUUID() })).status, 409);
  assert.equal((await choices(worker.token)).status, 409);
  await app.db.prepare('UPDATE work_day_assignments SET work_date=? WHERE id=?').run(date, assignment.id);
  await app.db.prepare("UPDATE work_objects SET stage='work_completed',completed_by=?,completed_at='test',closed_by=?,closed_at='test' WHERE id=?")
    .run(planner.userId, planner.userId, object.id);
  assert.equal((await append({ ...addition, command_id: randomUUID() })).status, 409);
  assert.equal((await choices(worker.token)).status, 409);
  assert.equal((await append(addition)).status, 200);
  const closed = (await warehouse()).places.find(place => place.id === site);
  assert.equal('closed_at' in closed, false);
  assert.equal(closed.closed, true);
  await movement({ type:'return', item_id:full, quantity:3, from_place_id:holder, to_place_id:base });
  assert.equal((await warehouse()).balances.find(b => b.item_id === full && b.place_id === holder).quantity, '0.000');
}));

test('снятие будущих назначений освобождает календарь объекта и сохраняет план без подтверждённой выработки', async () => fixture(async ({request,actor,owner,create,app}) => {
  const worker = await actor('plan.close',['employee_cabinet']);
  const site = await create({name:'Закрытие после уточнения плана',address:'Адрес закрытия',latitude:43.1,longitude:131.9,radius:200,
    address_verified:true,work_without_contract:true,document_requirements:[]});
  const sitePath = '/api/manager/objects/'+site.id;
  const release = await request(sitePath+'/release',{version:site.version},owner);
  const catalog = (await request('/api/employee/work-catalog',undefined,worker.token)).data;
  const dates = [await workDate(app.db,1),await workDate(app.db,3)];
  const planned = await request('/api/employee/work-plans',{object_id:site.id,catalog_item_id:catalog.works[0].id,work_dates:dates,
    location:'Подвал',equipment:'Буровая установка',planned_quantity:10,command_id:randomUUID()},worker.token);
  assert.equal(planned.status,201);
  const end = await request(sitePath+'/stage',{stage:'work_completed',physical_completion_confirmed:true,version:release.data.version},owner);
  assert.equal(end.data.completion_checks.reports_pending,2);
  const close = () => request(sitePath+'/close',{confirm_obligations:true,version:end.data.version},owner);
  assert.equal((await close()).status,409);
  const rescheduled = await request('/api/employee/work-plans/'+planned.data.id,{command_id:randomUUID(),version:1,work_dates:[]},worker.token,'PATCH');
  assert.equal(rescheduled.status,200);
  assert.equal(rescheduled.data.finished,false);
  assert.equal(rescheduled.data.actual_quantity,null);
  const closed = await close();
  assert.equal(closed.status,200); assert.ok(closed.data.closed_at);
  assert.deepEqual(closed.data.work_plan.items[0].original_dates,dates);
  assert.equal(closed.data.work_history.length,0);
}));
