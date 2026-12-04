import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { reportAttachmentPayload } from '../../public/manager/reports/report-measurements.js';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');
const pdf = { name: 'Договор.pdf', mime: 'application/pdf', data_base64: Buffer.from('%PDF-1.4\nСинтетический договор\n%%EOF').toString('base64') };
const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Vladivostok' }).format(new Date());
const readyPlace = { address: 'Учебное место', latitude: 48, longitude: 135, radius: 200, address_verified: true };

async function fixture(run, { localArrivalPaused } = {}) {
  const schema = `object_information_${randomBytes(7).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  const dataDirectory = mkdtempSync(join(tmpdir(), 'maximum-information-test-'));
  let app;
  await admin.query(`CREATE SCHEMA ${schema}`);
  try {
    const password = randomBytes(24).toString('base64url');
    app = await createWorkApp({ database, databaseSchema: schema, dataDirectory, localArrivalPaused, bootstrapAdmin: { login: 'information.owner', password }, yandexMapsApiKey: '', yandexGeocoderApiKey: '' });
    await new Promise(done => app.server.listen(0, '127.0.0.1', done));
    const origin = `http://127.0.0.1:${app.server.address().port}`;
    const request = async (path, body, token, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(origin + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: response.status, data: response.status === 204 ? null : await response.json() };
    };
    const login = async name => { const response = await request('/api/auth/login', { login: name, password }); assert.equal(response.status, 201); return response.data.token; };
    const actor = async (name, permissions) => {
      const now = new Date().toISOString();
      const employee = await app.db.prepare("INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES(?,?,'+79000000000','1990-01-01','50','42','test',?,?,?) RETURNING id").run(name, `${name}@example.test`, now, now, now);
      const user = await app.db.prepare("INSERT INTO users(login,password_hash,role,status,employee_id,created_at) VALUES(?,?,'employee','active',?,?) RETURNING id").run(name, createPasswordHash(password), employee.lastInsertRowid, now);
      for (const permission of permissions) await app.db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES(?,?)').run(user.lastInsertRowid, permission);
      await app.db.prepare("INSERT INTO work_employee_access(employee_id,user_id,state,permissions,created_at,updated_at) VALUES(?,?,'active',?,?,?)").run(employee.lastInsertRowid, user.lastInsertRowid, permissions, now, now);
      return { token: await login(name), employeeId: employee.lastInsertRowid, userId: user.lastInsertRowid };
    };
    const owner = await login('information.owner');
    const path = id => `/api/manager/objects/${id}`;
    const get = async id => (await request(path(id), undefined, owner)).data;
    const create = async (fields = {}) => { const result = await request('/api/manager/objects', { name: 'Учебный объект', ...fields }, owner); assert.equal(result.status, 201, JSON.stringify(result.data)); return result.data; };
    const update = async (id, fields) => { const current = await get(id); const result = await request(path(id), { version: current.version, ...fields }, owner, 'PUT'); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; };
    const upload = async id => { const current = await get(id); const result = await request(`${path(id)}/contract-file`, { version: current.version, ...pdf }, owner); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; };
    const admit = async id => { await upload(id); const concluded = await update(id, { contract_concluded: true }); const result = await request(`${path(id)}/release`, { version: concluded.version }, owner); assert.equal(result.status, 200, JSON.stringify(result.data)); return result.data; };
    const assign = async (objectId, employeeId, day = date) => request('/api/manager/work-day/assignments', { object_id: objectId, employee_id: employeeId, date: day }, owner);
    await run({ app, request, owner, actor, origin, dataDirectory, path, get, create, update, upload, admit, assign });
  } finally {
    if (app) await app.close();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
    assert.ok(resolve(dataDirectory).startsWith(resolve(tmpdir()) + sep)); rmSync(dataDirectory, { recursive: true, force: true });
  }
}

const levelPath = '/api/manager/settings/contact-levels';

test('справочник контактных уровней открывается по правам, сохраняет проверенную версию целиком', async () => fixture(async ({ request, owner, actor }) => {
  const reader = await actor('levels.reader', ['view_object_contacts']);
  const outsider = await actor('levels.outsider', ['view_objects']);
  const editor = await actor('levels.editor', ['manage_settings']);
  assert.equal((await request(levelPath)).status, 401);
  assert.equal((await request(levelPath, undefined, outsider.token)).status, 403);
  const empty = await request(levelPath, undefined, reader.token);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.data, { version: 1, levels: [] });
  const put = (body, token = editor.token) => request(levelPath, body, token, 'PUT');
  const office = { id: randomUUID(), name: 'Согласование' };
  const site = { id: randomUUID(), name: 'Площадка' };
  const input = { version: 1, levels: [office, site] };
  assert.equal((await put(input, reader.token)).status, 403);
  for (const levels of [[office, office], [office, { ...site, name: ' СОГЛАСОВАНИЕ ' }],
    [{ ...site, name: ' ' }], [{ ...site, name: 'Д'.repeat(81) }], [{ ...site, id: 'invalid' }]]) {
    assert.equal((await put({ ...input, levels })).status, 400);
  }
  const competing = await Promise.all([put(input), put({ ...input, levels: [site, office] }, owner)]);
  assert.deepEqual(competing.map(response => response.status).sort(), [200, 409]);
  const saved = competing.find(response => response.status === 200).data;
  assert.equal(saved.version, 2);
  assert.equal(competing.find(response => response.status === 409).data.code, 'contact_levels_version_conflict');
  assert.deepEqual((await request(levelPath, undefined, reader.token)).data, saved);
}));

test('общая иерархия на двух объектах меняет текущую карточку и список, сохраняя основной контакт и снимок', async () => fixture(async ({ request, owner, create, update, get, admit, path }) => {
  const office = { id: randomUUID(), name: 'Офис' };
  const site = { id: randomUUID(), name: 'Площадка' };
  const put = (version, levels) => request(levelPath, { version, levels }, owner, 'PUT');
  assert.equal((await put(1, [office, site])).status, 200);
  const contacts = [
    { id: 'primary', name: 'Основной', level_id: site.id, call_note: 'После 10' },
    { id: 'second', name: 'Второй', level_id: office.id },
    { id: 'third', name: 'Третий', level_id: site.id },
  ];
  const a = await admit((await create({ ...readyPlace, customer_contacts: contacts })).id);
  const b = await create({ customer_contacts: [contacts[0]] });
  const before = a.production_snapshot.customer_contacts;
  assert.equal(before[0].level, 2);
  const renamed = { ...site, name: 'Руководство' };
  assert.equal((await put(2, [renamed, office])).status, 200);
  const summary = obj => obj.customer_contacts.map(row => [row.level_id, row.level, row.level_name]);
  const expected = [[site.id, 1, 'Руководство'], [office.id, 2, 'Офис'], [site.id, 1, 'Руководство']];
  for (const obj of [await get(a.id), ...(await request('/api/manager/objects', undefined, owner)).data.filter(row => row.id === a.id)]) {
    assert.deepEqual(summary(obj), expected);
    assert.deepEqual(obj.production_snapshot.customer_contacts, before);
    assert.equal(obj.contact_name, 'Основной');
    assert.equal(obj.customer_contacts[0].call_note, 'После 10');
  }
  assert.deepEqual(summary(await get(b.id)), [expected[0]]);
  const removed = await put(3, [office]);
  assert.equal(removed.status, 409);
  assert.equal(removed.data.code, 'contact_level_in_use');
  const oldNumeric = b.customer_contacts.map(({ level_id, ...row }) => row);
  assert.equal((await request(path(b.id), { version: b.version, customer_contacts: oldNumeric }, owner, 'PUT')).status, 409);
  assert.deepEqual(summary(await get(b.id)), [expected[0]]);
  const saved = await update(b.id, { customer_contacts: b.customer_contacts.map(row => ({ ...row, name: 'Уточнённый' })) });
  assert.deepEqual(summary(saved), [expected[0]]);
  const moved = await update(a.id, { customer_contacts: contacts.map(row => ({ ...row, level_id: office.id })) });
  assert.deepEqual(summary(moved), [expected[1], expected[1], expected[1]]);
  assert.deepEqual(moved.production_snapshot.customer_contacts, before);
  await update(b.id, { customer_contacts: [{ ...contacts[0], level_id: null }] });
  assert.equal((await put(3, [office])).status, 200);
  const unknown = await request(path(b.id), { version: (await get(b.id)).version, customer_contacts: contacts }, owner, 'PUT');
  assert.equal(unknown.status, 409);
  assert.equal(unknown.data.code, 'contact_level_unavailable');
}));

test('одновременные назначение и удаление контактного уровня сохраняют целостность', async () => fixture(async ({ request, owner, create, get, path }) => {
  const item = { id: randomUUID(), name: 'Площадка' };
  const obj = await create();
  assert.equal((await request(levelPath, { version: 1, levels: [item] }, owner, 'PUT')).status, 200);
  const [assigned, removed] = await Promise.all([
    request(path(obj.id), { version: obj.version, customer_contacts: [{ name: 'Анна', level_id: item.id }] }, owner, 'PUT'),
    request(levelPath, { version: 2, levels: [] }, owner, 'PUT'),
  ]);
  assert.deepEqual([assigned.status, removed.status].sort(), [200, 409]);
  const stored = await get(obj.id);
  const catalog = (await request(levelPath, undefined, owner)).data;
  if (assigned.status === 200) {
    assert.equal(stored.customer_contacts[0].level_name, 'Площадка');
    assert.deepEqual(catalog.levels, [item]);
  } else {
    assert.deepEqual(stored.customer_contacts, []);
    assert.deepEqual(catalog.levels, []);
  }
}));

test('события посещения: простой, оба порядка сдачи и убытия, повторный выезд на А', async () => fixture(async ({request, actor, create, admit, get}) => {
  const worker = await actor('events.worker', ['employee_cabinet']);
  const other = await actor('events.other', ['employee_cabinet']);
  const a = await admit((await create({...readyPlace,name:'А'})).id);
  const b = await admit((await create({...readyPlace,name:'Б'})).id);
  const path = '/api/employee/visits';
  const geo = {latitude:48,longitude:135,accuracy:5};
  const arrive = async site => (await request(path,{object_id:site.id,...geo,command_id:randomUUID()},worker.token)).data;
  const first = await arrive(a);
  const post = (visit,action,body,token=worker.token) => request(path+'/'+visit.id+'/'+action,{command_id:randomUUID(),...body},token);
  assert.equal((await post(first,'report',{items:[]})).status,400);
  assert.equal((await post(first,'problem',{reason:'Нет света',full_day:true},other.token)).status,404);
  assert.equal((await post(first,'problem',{reason:' ',full_day:true})).status,400);
  const problem = {command_id:randomUUID(),reason:'Нет света',full_day:true};
  const saved = await post(first,'problem',problem);
  assert.equal(saved.status,201,JSON.stringify(saved.data));
  assert.equal((await post(first,'problem',problem)).status,200);
  assert.equal((await post(first,'problem',{...problem,reason:'Другая причина'})).status,409);
  assert.equal((await post(first,'finish',{})).status,201);
  assert.equal((await post(first,'depart',{})).status,400);
  const departure = {command_id:randomUUID(),...geo};
  const departed = await post(first,'depart',departure);
  assert.equal(departed.status,201);
  assert.ok(departed.data.finished_at && departed.data.departed_at);
  assert.equal(departed.data.submitted_at,null);
  assert.equal(departed.data.departure_position.within_radius,1);
  assert.equal((await post(first,'depart',departure)).data.departed_at,departed.data.departed_at);
  const zero = {items:[],command_id:randomUUID()};
  const reported = await post(first,'report',zero);
  assert.equal(reported.status,201,JSON.stringify(reported.data));
  assert.deepEqual(reported.data.report_items,[]);
  assert.equal((await post(first,'report',zero)).status,200);
  assert.equal((await post(first,'problem',{reason:'Ещё',full_day:true})).status,409);
  assert.equal((await post(first,'problem',problem)).status,200);
  const results = (await request('/api/employee/profile/year-summary',undefined,worker.token)).data;
  assert.deepEqual([results.shift_count,results.report_count,results.volume_m3,results.estimated_tonnes,results.partial_reports,results.measured_items],[1,1,0,0,0,0]);
  const object = await get(a.id);
  assert.deepEqual(object.work_history.map(row => [row.problems[0].reason,row.work_name]),[['Нет света',null]]);
  const second = await arrive(b);
  assert.equal((await post(second,'problem',{reason:'Ожидаем допуск',full_day:false,start_time:'12:00',end_time:'10:00'})).status,400);
  const interval = {reason:'Ожидаем допуск',full_day:false,start_time:'10:00',end_time:'12:00'};
  const recorded = await post(second,'problem',interval);
  assert.equal(recorded.status,201);
  assert.equal((await post(second,'report',{items:[]})).status,400);
  const catalog = (await request('/api/employee/work-catalog',undefined,worker.token)).data;
  const line = {catalog_item_id:catalog.works.find(work => work.shape==='round').id,purpose_id:catalog.purposes[0].id,
    location_level_type:'roof',diameter_mm:100,thickness_mm:180,material:'Бетон',depth_mm:180,equipment_serial:'TEST-1',position:'floor',quantity:2};
  const partial = await post(second,'report',{items:[line]});
  assert.equal(partial.status,201);
  assert.equal(partial.data.departed_at,null);
  assert.equal(partial.data.problems[0].end_time,'12:00');
  assert.equal((await post(second,'depart',{...geo,latitude:49})).data.departure_position.within_radius,0);
  const again = await arrive(a);
  const journal = (await request(path,undefined,worker.token)).data.history;
  assert.deepEqual(journal.map(item=>item.id),[again.id,second.id,first.id]);
  assert.deepEqual(journal[0].problems,[]);
  assert.ok(journal[1].departed_at);
}));

test('события учебного посещения: простой и убытие без GPS изолированы от производственных итогов', async () => fixture(async ({request,actor,create,admit,get}) => {
  const worker = await actor('events.practice',['employee_cabinet']);
  const site = await admit((await create(readyPlace)).id);
  const draft = '/api/employee/practice-sites/'+site.id;
  const send = (path,body) => request(path,{command_id:randomUUID(),...body},worker.token);
  const problem = await send(draft+'/problem',{reason:'Нет электричества',full_day:true});
  assert.equal(problem.status,201,JSON.stringify(problem.data));
  assert.equal((await send(draft+'/finish',{})).status,201);
  assert.equal((await request(draft,undefined,worker.token)).data.assignment.problems[0].reason,'Нет электричества');
  const saved = await send('/api/employee/practice-reports',{object_id:site.id,items:[]});
  assert.equal(saved.status,201,JSON.stringify(saved.data));
  assert.deepEqual(saved.data.report_items,[]);
  const submitted = '/api/employee/practice-reports/'+saved.data.practice_report_id;
  const cachedVisit = problem.data.practice_visit_id;
  const departure = {command_id:randomUUID(),practice_visit_id:cachedVisit};
  assert.equal((await send(draft+'/depart',departure)).status,201);
  assert.equal((await send(submitted+'/depart',departure)).status,200);
  assert.equal((await send(draft+'/problem',{practice_visit_id:cachedVisit,reason:'После сдачи',full_day:true})).status,409);
  assert.equal((await request(draft,undefined,worker.token)).data.assignment.practice_visit_id,undefined);
  const read = (await request(submitted,undefined,worker.token)).data.assignment;
  assert.ok(read.finished_at && read.departed_at && read.submitted_at);
  assert.equal(read.departure_position,null);
  assert.equal((await request('/api/employee/profile/year-summary',undefined,worker.token)).data.report_count,0);
  assert.deepEqual((await get(site.id)).work_history,[]);
}, {localArrivalPaused:true}));

test('годовой профиль: дни посещений, готовые проёмы, дополнения и архивные отчёты учитываются один раз', async () => fixture(async ({app, request, actor, owner, create}) => {
  const worker = await actor('stats.worker', ['employee_cabinet']);
  const other = await actor('stats.other', ['employee_cabinet']);
  const a = await create(readyPlace);
  const b = await create(readyPlace);
  const base = '/api/employee/profile/year-summary';
  const fetchYear = (year, token = worker.token) => request(base + '?year=' + year, undefined, token);
  assert.equal((await request(base)).status,401);
  assert.equal((await request(base, undefined, owner)).status,403);
  const currentYear = Number(date.slice(0,4));
  assert.deepEqual((await request(base, undefined, worker.token)).data.available_years,[currentYear]);
  for (const value of ['','0','2004.0','-1',String(currentYear+1),'2004&year=2005','2004&employee_id=7']) {
    assert.equal((await fetchYear(value)).status,400);
  }
  const insert = async (sql,...args) => (await app.db.prepare(sql + ' RETURNING id').get(...args)).id;
  const plan = (person, site, day) => insert(`INSERT INTO work_day_assignments
    (employee_id,object_id,work_date,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at)
    VALUES(?,?,?,'Тест','Тест','','48','135',100,?,'now','now')`,person.employeeId,site.id,day,person.userId);
  const visit = (assignment, instant) => insert(`INSERT INTO work_day_arrivals
    (assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,48,135,5,0,1,?)`,assignment,instant);
  const report = (assignment, day) => insert("INSERT INTO work_day_reports(assignment_id,work_date,submitted_at) VALUES(?,?,'now')",assignment,day);
  // A migrated planned stop and a direct arrival on the same local day.
  const first = await plan(worker,a,'2003-12-29');
  await visit(first,'2003-12-31T16:00:00Z');
  await app.db.prepare(`INSERT INTO work_day_arrivals
    (employee_id,object_id,work_date,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,
      latitude,longitude,accuracy,distance_meters,within_radius,arrived_at)
    VALUES(?,?,'2004-01-01','Тест','Тест','',48,135,100,48,135,5,0,1,'2004-01-01T04:00:00Z')`)
    .run(worker.employeeId,b.id);
  const march = await plan(worker,a,'2004-03-03');
  await visit(march,'2004-03-03T02:00:00Z');
  const main = await report(first,'2003-12-29');
  const addition = await insert(`INSERT INTO work_report_additions(report_id,command_id,payload,author_id,author_name,report_text,submitted_at)
    VALUES(?,?,'{}',?,'Тест','','now')`,main,randomUUID(),worker.userId);
  await app.db.prepare(`INSERT INTO work_report_items(report_id,addition_id,catalog_item_id,purpose_id,work_name,purpose_name,shape,
    diameter_mm,width_mm,height_mm,thickness_mm,execution_method,component_diameter_mm,component_hole_quantity,position,quantity,created_at) VALUES
    (?,NULL,1,1,'Круг','Тест','round',1000,NULL,NULL,1000,NULL,NULL,NULL,'floor',2,'now'),
    (?,?,2,1,'Проём','Тест','rectangular',NULL,500,1000,200,'combined',100,50,'floor',3,'now')`).run(main,main,addition);
  const archived = await plan(worker,b,'2004-02-08');
  await report(archived,'2004-02-08'); // Text-only report with no registered arrival.
  const theirs = await plan(other,b,'2001-02-08');
  await visit(theirs,'2001-02-08T12:00:00Z');
  await report(theirs,'2001-02-08');
  await app.db.prepare(`INSERT INTO local_practice_reports(employee_id,object_id,object_name,command_id,payload,report_text,report_items,consumables,submitted_at)
    VALUES(?,?,'Учебный',?,'{}','','[]','[]','2002-06-04T09:00:00Z')`).run(worker.employeeId,a.id,randomUUID());
  const result = await fetchYear(2004);
  assert.equal(result.status,200);
  const stats = result.data;
  assert.deepEqual(stats.available_years,[currentYear,2004]);
  assert.equal(stats.year,2004);
  assert.deepEqual([stats.shift_count,stats.object_count,stats.report_count,stats.measured_items,stats.partial_reports],[2,2,2,2,1]);
  const expected = Math.PI / 2 + 0.3;
  assert.ok(Math.abs(stats.volume_m3 - expected) < 1e-8);
  assert.equal(stats.density_t_m3,2.5);
  assert.ok(Math.abs(stats.estimated_tonnes - expected * 2.5) < 1e-8);
  assert.deepEqual(stats.months.map(m => [m.month,m.shift_count,m.object_count,m.report_count]),[[1,1,2,1],[2,0,0,1],[3,1,1,0]]);
  assert.equal(stats.months[1].volume_m3,null);
  assert.equal(stats.months[1].estimated_tonnes,null);
  assert.equal(stats.months[2].volume_m3,0);
  const empty = (await fetchYear(2002)).data;
  assert.deepEqual([empty.shift_count,empty.report_count,empty.volume_m3,empty.estimated_tonnes,empty.months],[0,0,0,0,[]]);
  assert.deepEqual((await fetchYear(2004,other.token)).data.available_years,[currentYear,2001]);
  const outageDay = await plan(other,b,'2001-02-09');
  const outageVisit = await visit(outageDay,'2001-02-09T02:00:00Z');
  await app.db.prepare(`UPDATE work_day_arrivals SET problems='[{"reason":"Нет света","full_day":true}]'::jsonb WHERE id=?`).run(outageVisit);
  await report(outageDay,'2001-02-09');
  const mixed = (await fetchYear(2001,other.token)).data;
  assert.deepEqual([mixed.report_count,mixed.partial_reports,mixed.volume_m3,mixed.estimated_tonnes],[2,1,null,null]);
}, {localArrivalPaused:true}));

test('учебный отчёт: выбранная площадка открывает форму без посещения, сдача сохраняет только личную учебную запись', async () => fixture(async ({app, request, actor, owner, create, admit, update}) => {
  const worker = await actor('practice.worker', ['employee_cabinet']);
  const other = await actor('practice.other', ['employee_cabinet']);
  const site = await admit((await create(readyPlace)).id);
  const unavailable = await create(readyPlace);
  const open = id => '/api/employee/practice-sites/' + id;
  const endpoint = '/api/employee/practice-reports';
  const item = await app.db.prepare("INSERT INTO warehouse_items(name,unit,created_at) VALUES('Учебный анкер','шт.','now') RETURNING id").get();
  await app.db.prepare('INSERT INTO warehouse_balances(item_id, place_id, quantity) SELECT ?,id,8 FROM warehouse_places WHERE employee_id=?').run(item.id, worker.employeeId);
  assert.equal((await request(open(site.id))).status, 401);
  assert.equal((await request(open(site.id), undefined, owner)).status, 403);
  assert.equal((await request(open(unavailable.id), undefined, worker.token)).status, 404);
  const form = await request(open(site.id), undefined, worker.token);
  assert.equal(form.status, 200);
  assert.equal(form.data.assignment.practice_object_id, site.id);
  assert.equal(form.data.assignment.object_name, site.name);
  assert.equal(form.data.assignment.status, 'practice');
  assert.equal(form.data.assignment.can_submit_report, true);
  assert.equal(form.data.assignment.work_date, date);
  assert.deepEqual(form.data.warehouse_items.map(row => row.id), [item.id]);
  const {works, purposes, diameters} = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const work = works.find(row => row.shape === 'round');
  const measurements = {material:'Бетон',depth_mm:170,equipment_serial:'УЧ-1'};
  const photo = await request('/api/employee/report-files',{object_id:site.id,practice:true,name:'Рез.png',mime:'image/png',
    data_base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBVkAAAAASUVORK5CYII='},worker.token);
  assert.equal(photo.status,201);
  const line = {...measurements,catalog_item_id:work.id,purpose_id:purposes[0].id,location_level_type:'roof',
    diameter_mm:diameters[0],thickness_mm:180,position:'floor',quantity:2,comment_text:'Первая позиция'};
  const rectangular = {...measurements,photo:photo.data,cut_lengths_mm:[240,330],catalog_item_id:works.find(row => row.shape === 'rectangular').id,purpose_id:purposes[0].id,
    location_level_type:'floor',floor_number:-2,location_part_type:'building',part_number:5,section_number:1,
    width_mm:240,height_mm:330,thickness_mm:100,position:'wall',work_height_m:2.7,
    execution_method:'combined',component_diameter_mm:diameters[0],component_hole_quantity:3,quantity:1};
  const command = {object_id:site.id,command_id:randomUUID(),report_text:'Выполнены обе позиции',
    items:[line,rectangular],consumables:[{item_id:item.id,quantity:2}]};
  const save = (body = command, token = worker.token) => request(endpoint, body, token);
  assert.equal((await save({...command,items:[{...rectangular,photo:null}]})).status,400);
  assert.equal((await save({...command,items:[{...line,depth_mm:null}]})).status,400);
  assert.equal((await request(endpoint, command)).status, 401);
  assert.equal((await save(command, owner)).status, 403);
  assert.equal((await save({...command,items:[]})).status, 400);
  const elsewhere = await app.db.prepare("INSERT INTO warehouse_items(name,unit,created_at) VALUES('Другой расходник','шт.','now') RETURNING id").get();
  const unavailableStock = await save({...command,consumables:[{item_id:elsewhere.id,quantity:1}]});
  assert.equal(unavailableStock.status, 400);
  const submitted = await Promise.all([save(), save()]);
  assert.deepEqual(submitted.map(r => r.status).sort(), [200,201]);
  const report = submitted[0].data;
  const reportId = report.practice_report_id;
  assert.ok(reportId);
  const production = await request('/api/manager/objects/'+site.id+'/warehouse',undefined,owner);
  assert.equal(production.status,200);
  assert.deepEqual(production.data.work_equipment,[]);
  assert.equal(report.status, 'reported');
  assert.equal(report.report_text, command.report_text);
  assert.equal(report.object_id, site.id);
  assert.equal(report.report_items[0].work_name, work.name);
  assert.equal(report.report_items[0].diameter_mm, line.diameter_mm);
  assert.equal(report.report_items[0].quantity, 2);
  const second = report.report_items[1];
  assert.deepEqual([second.work_details.total_cut_length_mm,second.work_details.photo.id,second.work_details.equipment_serial],[570,photo.data.id,'УЧ-1']);
  assert.equal((await request('/api/report-files/'+photo.data.id,undefined,other.token)).status,404);
  assert.equal((await request('/api/report-files/'+photo.data.id,undefined,owner)).status,200);
  assert.deepEqual([second.shape,second.width_mm,second.height_mm,second.work_height_mm,second.floor_number,
    second.part_number,second.section_number,second.component_diameter_mm,second.component_hole_quantity],
    ['rectangular',240,330,2700,-2,5,1,diameters[0],3]);
  assert.equal(report.consumables[0].name, 'Учебный анкер');
  assert.equal(Number(report.consumables[0].requested_quantity), 2);
  assert.equal(report.consumables[0].status, 'practice');
  const getReport = token => request(endpoint + '/' + reportId, undefined, token);
  assert.equal((await getReport(other.token)).status, 404);
  assert.deepEqual((await getReport(worker.token)).data.assignment, report);
  const visits = async token => (await request('/api/employee/visits', undefined, token)).data;
  assert.deepEqual((await visits(other.token)).practice_reports, []);
  const own = await visits(worker.token);
  assert.deepEqual(own.practice_reports.map(row => row.practice_report_id), [reportId]);
  assert.deepEqual(own.history, []);
  assert.equal(own.assignment, null);
  assert.equal((await save({...command, report_text:'Другая работа'})).status, 409);
  assert.equal((await save(command, other.token)).status, 409);
  const editedFile = reportAttachmentPayload(report,{name:'Уточнённое фото.png',type:'image/png'},
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBVkAAAAASUVORK5CYII=');
  const replacement = await request('/api/employee/report-files',editedFile,worker.token);
  assert.equal(replacement.status,201);
  const returned = await request('/api/manager/practice-reports/'+reportId+'/return',{command_id:randomUUID(),version:0,reason:'Уточнить фото реза'},owner);
  assert.equal(returned.status,200);
  const fixed = await request(endpoint+'/'+reportId+'/correct',{command_id:randomUUID(),version:1,item_id:2,
    item:{...rectangular,photo:replacement.data}},worker.token);
  assert.equal(fixed.status,200,JSON.stringify(fixed.data));
  assert.equal((await getReport(worker.token)).data.assignment.report_items[1].work_details.photo.id,replacement.data.id);
  await update(site.id, { contract_concluded: false });
  assert.equal((await save({...command, command_id:randomUUID()})).status, 409);
  assert.equal((await save()).data.practice_report_id, reportId);
  assert.equal((await getReport(worker.token)).status, 200);
  const counts = await app.db.prepare(`SELECT (SELECT count(*)::int FROM work_day_assignments) AS assignments,
    (SELECT count(*)::int FROM work_day_arrivals) AS visits, (SELECT count(*)::int FROM work_day_reports) AS reports,
    (SELECT count(*)::int FROM warehouse_movements) AS movements,
    (SELECT count(*)::int FROM warehouse_report_consumptions) AS consumptions,
    (SELECT quantity FROM warehouse_balances WHERE item_id=?) AS balance`).get(item.id);
  assert.deepEqual(counts, {assignments:0, visits:0, reports:0, movements:0, consumptions:0, balance:'8.000'});
}, {localArrivalPaused:true}));

test('учебный отчёт: в обычном режиме учебные маршруты и хранилище отсутствуют', async () => fixture(async ({app,request,actor}) => {
  const worker = await actor('normal.worker', ['employee_cabinet']);
  for (const [route,body] of [['practice-sites/1'],['practice-reports/1'],['practice-reports',{}]]) {
    assert.equal((await request('/api/employee/' + route, body, worker.token)).status, 404);
  }
  assert.ok(!Object.hasOwn((await request('/api/employee/visits', undefined, worker.token)).data, 'practice_reports'));
  assert.equal((await app.db.prepare("SELECT to_regclass('local_practice_reports') AS id").get()).id, null);
}));

test('локальная пауза: оба маршрута отклоняют отметку, ранее сданный отчёт читается', async () => fixture(async ({app, request, actor, owner, create, admit, assign}) => {
  const worker = await actor('paused.worker', ['employee_cabinet']);
  const site = await admit((await create(readyPlace)).id);
  const plan = (await assign(site.id, worker.employeeId)).data;
  const yesterday = (await app.db.prepare("SELECT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date - 1)::text AS date").get()).date;
  const past = (await assign(site.id, worker.employeeId, yesterday)).data;
  await app.db.prepare('INSERT INTO work_day_reports(assignment_id,report_text,submitted_at) VALUES(?,?,?)').run(past.id, 'Работы приняты', new Date().toISOString());
  const geo = { latitude:48, longitude:135, accuracy:5 };
  const visitsPath = '/api/employee/visits';
  for (const [path, body] of [
    [visitsPath, { ...geo, object_id:site.id, command_id:randomUUID() }],
    [`/api/employee/work-day/${plan.id}/arrival`, geo],
  ]) {
    assert.equal((await request(path, body)).status, 401);
    assert.equal((await request(path, body, owner)).status, 403);
    const blocked = await request(path, body, worker.token);
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.code, 'arrival_paused');
    assert.equal(blocked.data.error, 'Отметка прибытия временно отключена.');
  }
  const day = (await request(visitsPath, undefined, worker.token)).data;
  assert.equal(day.arrival_paused, true);
  assert.equal(day.assignment.status, 'assigned');
  assert.equal(day.history.find(row => row.assignment_id === past.id).status, 'reported');
  const report = await request(`/api/employee/work-day?date=${yesterday}&assignment_id=${past.id}`, undefined, worker.token);
  assert.equal(report.data.arrival_paused, true);
  assert.equal(report.data.assignment.report_text, 'Работы приняты');
  const objects = (await request('/api/employee/objects', undefined, worker.token)).data;
  assert.equal(objects.arrival_paused, true);
  assert.equal(objects.items[0].id, site.id);
  assert.equal((await app.db.prepare('SELECT count(*)::int AS count FROM work_day_arrivals').get()).count, 0);
  assert.equal((await app.db.prepare("SELECT count(*)::int AS count FROM audit_log WHERE event='mark_arrival'").get()).count, 0);
}, { localArrivalPaused:true }));

test('посещения: план А, самостоятельный Б и повторный А сохраняют отдельные геоотметки', async () => fixture(async ({ app, request, actor, path, owner, create, admit, assign }) => {
  const worker = await actor('visit.worker', ['employee_cabinet', 'view_objects']);
  const other = await actor('visit.other', ['employee_cabinet']);
  const first = await admit((await create({ ...readyPlace, name: 'Площадка А', customer_contacts: [
    { name: 'Плановый контакт', show_to_workers: true }, { name: 'Личный контакт', show_to_workers: false },
  ] })).id);
  const second = await admit((await create({ ...readyPlace, name: 'Площадка Б', customer_contacts: [
    { name: 'Прораб', phone: '+79000000001', show_to_workers: true }, { name: 'Скрытое имя', show_to_workers: false },
  ] })).id);
  const today = (await app.db.prepare("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date::text AS date").get()).date;
  const plan = (await assign(first.id, worker.employeeId, today)).data;
  const legacy = (await assign(second.id, worker.employeeId, '2026-10-01')).data;
  await app.db.prepare("INSERT INTO work_day_reports(assignment_id,report_text,submitted_at) VALUES(?,'Старый отчёт','before')").run(legacy.id);
  const endpoint = '/api/employee/visits';
  const view = async () => (await request(endpoint, undefined, worker.token)).data;
  const enter = body => request(endpoint, body, worker.token);
  const command = object => ({ object_id: object.id, command_id: randomUUID(), latitude: 48, longitude: 135, accuracy: 5 });
  const initial = await view();
  assert.equal(initial.arrival_paused, false);
  assert.equal((await request('/api/employee/objects', undefined, worker.token)).data.arrival_paused, false);
  assert.equal(initial.assignment?.id, plan.id);
  assert.equal(initial.date, today);
  const planned = await enter({ ...command(first), assignment_id: plan.id });
  assert.equal(planned.status, 201, JSON.stringify(planned.data));
  assert.equal(planned.data.assignment_id, plan.id);
  assert.equal((await enter({ ...command(first), assignment_id: plan.id })).status, 409);
  assert.deepEqual(planned.data.shared_customer_contacts, [{ name: 'Плановый контакт', position: '', phone: '' }]);
  const retry = command(second);
  const [arrival, replay] = await Promise.all([enter(retry), enter(retry)]);
  assert.deepEqual([arrival.status, replay.status].sort(), [200, 201]);
  assert.equal(arrival.data.id, replay.data.id);
  assert.equal(arrival.data.within_radius, 1);
  assert.equal(arrival.data.assignment_id, null);
  assert.equal((await enter({ ...retry, accuracy: 15 })).status, 409);
  const again = await enter(command(first));
  assert.equal(again.status, 201);
  assert.equal(again.data.assignment_id, null);
  const list = await view();
  assert.deepEqual(list.history.map(row => [row.id, row.visit_id, row.assignment_id, row.object_id, row.status]), [
    [again.data.id, again.data.id, null, first.id, 'arrived'],
    [arrival.data.id, arrival.data.id, null, second.id, 'arrived'],
    [planned.data.id, planned.data.id, plan.id, first.id, 'arrived'],
    [legacy.id, null, legacy.id, second.id, 'reported'],
  ]);
  assert.equal(list.assignment.id, plan.id);
  assert.equal(list.assignment.visit_id, planned.data.id);
  const detail = (await request(endpoint + '/' + arrival.data.id, undefined, worker.token)).data;
  assert.equal(detail.assignment.id, detail.assignment.visit_id);
  assert.equal(detail.assignment.work_date, today);
  assert.equal(detail.assignment.can_submit_report, true);
  assert.deepEqual(detail.assignment.shared_customer_contacts, []);
  assert.deepEqual(detail.history, []);
  assert.equal((await request(endpoint + '/' + arrival.data.id, undefined, other.token)).status, 404);
  assert.equal((await request(endpoint, undefined, other.token)).data.history.length, 0);
  const completed = await request(path(second.id) + '/stage', { version: second.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(completed.status, 200);
  assert.equal((await enter(command(second))).status, 409);
  assert.equal((await enter(retry)).data.id, arrival.data.id);
  const late = (await request(endpoint + '/' + arrival.data.id, undefined, worker.token)).data.assignment;
  assert.equal(late.can_operate, false);
  assert.equal(late.can_submit_report, true);
  assert.deepEqual(late.shared_customer_contacts, []);
}));

test('посещения: самостоятельный выход без плана проверяет право, допуск, назначение и реальные координаты', async () => fixture(async ({ app, request, actor, owner, create, admit, assign, update }) => {
  const worker = await actor('visit.lone', ['employee_cabinet']);
  const other = await actor('visit.planned', ['employee_cabinet']);
  const site = await admit((await create(readyPlace)).id);
  const today = (await app.db.prepare("SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date::text AS date").get()).date;
  const foreign = (await assign(site.id, other.employeeId, today)).data;
  const past = (await assign(site.id, worker.employeeId, '2026-10-01')).data;
  const future = (await assign(site.id, worker.employeeId, '2099-01-01')).data;
  const endpoint = '/api/employee/visits';
  const command = { object_id: site.id, command_id: randomUUID(), latitude: 49, longitude: 134, accuracy: 10 };
  const enter = changes => request(endpoint, { ...command, ...changes }, worker.token);
  assert.equal((await request(endpoint, command)).status, 401);
  assert.equal((await request(endpoint, command, owner)).status, 403);
  assert.equal((await enter({ assignment_id: foreign.id })).status, 404);
  assert.equal((await enter({ assignment_id: past.id })).status, 409);
  for (const plan of [past, future]) {
    const geo = { latitude: 48, longitude: 135, accuracy: 10 };
    assert.equal((await request('/api/employee/work-day/' + plan.id + '/arrival', geo, worker.token)).status, 409);
  }
  for (const fields of [{ latitude: null }, { longitude: '' }, { accuracy: false }, { accuracy: -1 }, { command_id: 'нет' }, { employee_id: other.employeeId }]) {
    assert.equal((await enter(fields)).status, 400);
  }
  const checked = await enter({});
  assert.equal(checked.status, 201);
  assert.equal(checked.data.within_radius, 0);
  assert.equal(checked.data.assignment_id, null);
  assert.equal(checked.data.work_date, today);
  assert.equal((await request(endpoint, undefined, worker.token)).data.assignment, null);
  await update(site.id, { contract_concluded: false });
  assert.equal((await enter({ command_id: randomUUID() })).status, 409);
}));

test('посещения: старая и новая ссылки возвращают подтверждённую команду после перехода рабочей даты', async () => fixture(async ({ app, request, actor, create, admit, assign }) => {
  const worker = await actor('visit.midnight', ['employee_cabinet']);
  const site = await admit((await create(readyPlace)).id);
  const plan = (await assign(site.id, worker.employeeId)).data;
  const geo = { latitude: 48, longitude: 135, accuracy: 5, command_id: randomUUID() };
  const oldPath = '/api/employee/work-day/' + plan.id + '/arrival';
  const marked = await request(oldPath, geo, worker.token);
  assert.equal(marked.status, 201);
  // Recreate a committed request from the prior working date, as on an overnight retry.
  await app.db.prepare("UPDATE work_day_assignments SET work_date='2026-10-02' WHERE id=?").run(plan.id);
  await app.db.prepare("UPDATE work_day_arrivals SET work_date='2026-10-02',arrived_at='2026-10-02T02:00:00.000Z' WHERE id=?").run(marked.data.visit_id);
  const replay = await request('/api/employee/visits', { object_id: site.id, assignment_id: plan.id, ...geo }, worker.token);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.visit_id, marked.data.visit_id);
  assert.equal(replay.data.work_date, '2026-10-02');
  assert.equal((await request(oldPath, geo, worker.token)).status, 200);
  assert.equal((await request(oldPath, { ...geo, command_id: randomUUID() }, worker.token)).status, 409);
}));

test('посещения: параллельная отметка сохраняет первоначальное назначение при переносе или отмене', async () => fixture(async ({ app, request, actor, owner, create, admit, assign }) => {
  const first = await admit((await create(readyPlace)).id);
  const second = await admit((await create(readyPlace)).id);
  for (const action of ['move', 'cancel']) {
    const worker = await actor('race.' + action, ['employee_cabinet']);
    const plan = (await assign(first.id, worker.employeeId)).data;
    let scheduling;
    await app.db.transaction(async tx => {
      const { pid } = await tx.prepare('SELECT pg_backend_pid() AS pid FROM work_day_assignments WHERE id=? FOR UPDATE').get(plan.id);
      await tx.prepare("INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,48,135,5,0,1,'now')").run(plan.id);
      scheduling = action === 'move' ? assign(second.id, worker.employeeId) :
        request('/api/manager/work-day/assignments/' + plan.id + '/cancel', { reason: 'Изменение графика' }, owner);
      const deadline = Date.now() + 10000;
      while (!await app.db.prepare('SELECT 1 FROM pg_stat_activity WHERE ? = ANY(pg_blocking_pids(pid))').get(pid)) {
        assert.ok(Date.now() < deadline, 'Запрос планировщика должен дождаться записи отметки');
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    });
    assert.equal((await scheduling).status, 409, action);
    assert.deepEqual(await app.db.prepare('SELECT object_id,cancelled_at FROM work_day_assignments WHERE id=?').get(plan.id), {
      object_id: first.id, cancelled_at: null,
    });
  }
}));

test('посещения: вчерашняя отметка не подтверждает сегодняшний план, старый отчёт без отметки доступен для чтения', async () => fixture(async ({ app, request, actor, create, admit, assign }) => {
  const worker = await actor('visit.legacy', ['employee_cabinet']);
  const site = await admit((await create({ ...readyPlace, customer_contacts: [{ name: 'Плановый контакт', show_to_workers: true }] })).id);
  const plan = (await assign(site.id, worker.employeeId)).data;
  const { yesterday } = await app.db.prepare("SELECT ((CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Vladivostok')::date-1)::text AS yesterday").get();
  const arrival = await app.db.prepare("INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,48,135,5,0,1,?) RETURNING id").get(plan.id, yesterday + 'T03:00:00.000Z');
  await app.db.prepare('UPDATE work_day_arrivals SET work_date=? WHERE id=?').run(yesterday, arrival.id);
  await app.db.prepare("INSERT INTO work_day_reports(assignment_id,work_date,report_text,submitted_at) VALUES(?,?, 'Исторический отчёт', 'before')").run(plan.id, date);
  const legacy = (await assign(site.id, worker.employeeId, '2026-10-01')).data;
  await app.db.prepare("INSERT INTO work_day_reports(assignment_id,report_text,submitted_at) VALUES(?,'Без геоданных','before')").run(legacy.id);
  const list = (await request('/api/employee/visits', undefined, worker.token)).data;
  assert.equal(list.assignment.status, 'assigned');
  assert.equal(list.assignment.visit_id, null);
  assert.equal(list.assignment.arrived_at, null);
  assert.equal(list.assignment.can_arrive, false);
  assert.equal(list.assignment.visit_on_another_date, true);
  assert.deepEqual(list.history.map(row => [row.visit_id,row.work_date,row.report_work_date,row.status]), [
    [arrival.id,yesterday,date,'reported'], [null,'2026-10-01','2026-10-01','reported'],
  ]);
  const detail = (await request('/api/employee/visits/' + arrival.id, undefined, worker.token)).data.assignment;
  assert.deepEqual([detail.work_date, detail.report_work_date], [yesterday, date]);
  const old = (await request('/api/employee/work-day?date=' + date + '&assignment_id=' + legacy.id, undefined, worker.token)).data.assignment;
  assert.equal(old.can_operate, false);
  assert.equal(old.shared_customer_contacts[0].name, 'Плановый контакт');
  assert.equal((await request('/api/employee/work-day/' + legacy.id + '/warehouse-items', undefined, worker.token)).status, 409);
}));

test('кабинет: каталог показывает лишь доступные полевые площадки с текущим допуском', async () => fixture(async ({ app, request, actor, path, owner, create, admit, update, dataDirectory }) => {
  const worker = await actor('catalog.worker', ['employee_cabinet']);
  const catalog = () => request('/api/employee/objects', undefined, worker.token);
  const byPermission = await create({ ...readyPlace, name: 'Ангар', work_without_contract: true, price_details: 'Внутренняя стоимость' });
  assert.equal((await request(`${path(byPermission.id)}/release`, { version: byPermission.version }, owner)).status, 200);
  const byContract = await admit((await create({ ...readyPlace, name: 'Башня', customer_contacts: [{ name: 'Внутренний контакт', phone: '+79000000011' }] })).id);
  await create({ ...readyPlace, name: 'Заявка', work_without_contract: true });
  const unverified = await create({ name: 'Без места', work_without_contract: true });
  assert.equal((await request(`${path(unverified.id)}/release`, { version: unverified.version }, owner)).status, 200);
  const item = object => ({ id: object.id, name: object.name, location: readyPlace.address });
  assert.deepEqual(await catalog(), { status: 200, data: { items: [item(byPermission), item(byContract)], arrival_paused: false } });
  assert.equal((await request('/api/employee/objects')).status, 401);
  assert.equal((await request('/api/employee/objects', undefined, owner)).status, 403);
  await update(byPermission.id, { work_without_contract: false });
  assert.deepEqual((await catalog()).data.items, [item(byContract)]);
  const stored = await app.db.prepare('SELECT stored_name FROM object_contract_files WHERE object_id=?').get(byContract.id);
  const contractPath = resolve(dataDirectory, 'object-contracts', stored.stored_name);
  assert.equal(contractPath, join(resolve(dataDirectory), 'object-contracts', stored.stored_name));
  assert.match(stored.stored_name, /^[a-f0-9]{36}\.pdf$/);
  rmSync(contractPath);
  assert.deepEqual((await catalog()).data.items, []);
}));

test('кабинет: история связывает площадку и статус только с собственными сменами', async () => fixture(async ({ app, request, actor, owner, path, create, admit, assign }) => {
  const worker = await actor('history.worker', ['employee_cabinet']);
  const other = await actor('history.other', ['employee_cabinet']);
  const site = await admit((await create(readyPlace)).id);
  const first = (await assign(site.id, worker.employeeId, '2026-11-12')).data;
  const arrived = (await assign(site.id, worker.employeeId, '2026-11-11')).data;
  const cancelled = (await assign(site.id, worker.employeeId)).data;
  const foreign = (await assign(site.id, other.employeeId)).data;
  assert.equal((await request(`/api/manager/work-day/assignments/${cancelled.id}/cancel`, { reason: 'Изменение плана' }, owner)).status, 200);
  const replacement = (await assign(site.id, worker.employeeId)).data;
  await app.db.prepare("INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,48,135,5,0,1,'2026-11-11T02:00:00.000Z')").run(arrived.id);
  const selected = async id => (await request(`/api/employee/work-day?date=${date}&assignment_id=${id}`, undefined, worker.token)).data.assignment;
  assert.equal((await selected(arrived.id)).can_submit_report, true);
  await app.db.prepare('INSERT INTO work_day_reports(assignment_id,report_text,submitted_at) VALUES(?,?,?)').run(first.id, 'Ранее сданный отчёт', new Date().toISOString());
  assert.equal((await request(`${path(site.id)}/stage`, { version: site.version, stage: 'work_completed', physical_completion_confirmed: true }, owner)).status, 200);
  const endpoint = `/api/employee/work-day?date=${date}`;
  const { history } = (await request(endpoint, undefined, worker.token)).data;
  assert.deepEqual(history.map(row => [row.id, row.object_id, row.work_date, row.status]), [
    [replacement.id, site.id, date, 'assigned'], [cancelled.id, site.id, date, 'cancelled'],
    [first.id, site.id, '2026-11-12', 'reported'], [arrived.id, site.id, '2026-11-11', 'arrived'],
  ]);
  assert.deepEqual((await request('/api/employee/objects', undefined, worker.token)).data.items, []);
  const awaitingReport = await selected(arrived.id);
  assert.equal(awaitingReport.can_operate, false);
  assert.equal(awaitingReport.can_submit_report, true);
  for (const id of [replacement.id, cancelled.id, first.id]) assert.equal((await selected(id)).can_submit_report, false);
  assert.equal((await request(`${endpoint}&assignment_id=${first.id}`, undefined, worker.token)).data.assignment.report_text, 'Ранее сданный отчёт');
  assert.equal((await request(`${endpoint}&assignment_id=${foreign.id}`, undefined, worker.token)).status, 404);
}));

test('кабинет: профиль обновляет разрешённые поля своего сотрудника без потери параллельных исправлений', async () => fixture(async ({ app, request, actor }) => {
  const worker = await actor('profile.worker', ['employee_cabinet', 'view_objects']);
  const other = await actor('profile.other', ['employee_cabinet', 'manage_employees']);
  const endpoint = '/api/employee/profile';
  const previous = await request(endpoint, undefined, worker.token);
  assert.deepEqual(previous.data, {
    full_name: 'profile.worker', position: '', phone: '+79000000000', email: 'profile.worker@example.test',
    birth_date: '1990-01-01', clothing_size: '50', shoe_size: '42', callsign: '',
  });
  const otherBefore = (await request(endpoint, undefined, other.token)).data;
  const patch = body => request(endpoint, body, worker.token, 'PATCH');
  const changed = await patch({ phone: '8 (900) 000-00-01', clothing_size: '62',
    full_name: '  Де Голь Анна-Мария Ивановна  ', birth_date: '2000-02-29', callsign: '  Север  ' });
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data, { ...previous.data, phone: '+79000000001', clothing_size: '62',
    full_name: 'Де Голь Анна-Мария Ивановна', birth_date: '2000-02-29', callsign: 'Север' });
  const saved = await Promise.all([patch({ email: 'new@example.test' }), patch({ shoe_size: '35' })]);
  assert.deepEqual(saved.map(response => response.status), [200, 200]);
  assert.deepEqual((await request(endpoint, undefined, worker.token)).data, { ...changed.data, email: 'new@example.test', shoe_size: '35' });
  assert.deepEqual((await request(endpoint, undefined, other.token)).data, otherBefore);
  const directory = '/api/manager/employees';
  const single = await request(directory + '/' + worker.employeeId, undefined, other.token);
  const list = await request(directory, undefined, other.token);
  assert.equal(single.status, 200);
  assert.equal(list.status, 200);
  for (const employee of [single.data, list.data.find(row => String(row.id) === String(worker.employeeId))]) {
    assert.equal(employee.full_name, changed.data.full_name);
    assert.ok(!Object.hasOwn(employee,'callsign'));
  }
  const audits = await app.db.prepare("SELECT details FROM audit_log WHERE user_id=? AND target_type='employee' AND target_id=? AND event='update_own_profile' ORDER BY id").all(worker.userId, worker.employeeId);
  assert.equal(audits.length, 3);
  assert.deepEqual(audits[0].details, { fields: ['phone', 'clothing_size', 'full_name', 'birth_date', 'callsign'] });
  assert.equal((await patch({callsign:'  '})).data.callsign, '');
}));

test('кабинет: профиль отклоняет недопустимые значения, чужие поля и запросы без доступа', async () => fixture(async ({ request, actor, origin, owner }) => {
  const worker = await actor('restricted.profile', ['employee_cabinet']);
  const other = await actor('other.profile', ['employee_cabinet']);
  const endpoint = '/api/employee/profile';
  const initial = (await request(endpoint, undefined, worker.token)).data;
  const patch = body => request(endpoint, body, worker.token, 'PATCH');
  for (const body of [null, [], {}, { phone: '' }, { phone: '-------' }, { email: 'a@b' }, { email: 'a\u0000@a.test' },
    { clothing_size: '41' }, { shoe_size: 42 }, { shoe_size: '48' }, { phone: '+79000000011', employee_id: other.employeeId },
    { full_name: ' ' }, { full_name:'а'.repeat(201) }, { position: 'Другая должность' }, { permissions: [] },
    { birth_date: '' }, { birth_date: '31.12.2000' }, { birth_date: '1900-02-29' },
    { birth_date: '0000-01-01' }, { birth_date: '9999-12-31' }, { callsign:'а'.repeat(41) },
    { callsign:'А\nБ' }, { callsign:null }]) {
    assert.equal((await patch(body)).status, 400);
  }
  assert.equal((await patch({ email: 'other.profile@example.test', shoe_size: '46' })).status, 409);
  assert.equal((await request(endpoint, { shoe_size: '46' }, undefined, 'PATCH')).status, 401);
  assert.equal((await request(endpoint, { shoe_size: '46' }, owner, 'PATCH')).status, 403);
  for (const [headers, status] of [[{ 'Content-Type': 'text/plain' }, 415], [{ 'Content-Type': 'application/json', Origin: 'https://other.example.test' }, 403]]) {
    const response = await fetch(origin + endpoint, { method: 'PATCH', headers: { ...headers, Authorization: `Bearer ${worker.token}` }, body: JSON.stringify({ shoe_size: '46' }) });
    assert.equal(response.status, status);
  }
  assert.deepEqual((await request(endpoint, undefined, worker.token)).data, initial);
}));

test('фото профиля: сотрудник загружает и меняет только свою кадровую фотографию', async () => fixture(async ({ app, request, owner, actor, origin, dataDirectory }) => {
  const worker = await actor('profile.photo', ['employee_cabinet']);
  const other = await actor('profile.other-photo', ['employee_cabinet']);
  const endpoint = '/api/employee/profile/photo';
  const binary = (path, token) => fetch(origin + path, {headers:token ? {Authorization:`Bearer ${token}`} : {}});
  const read = token => binary(endpoint, token);
  const png = {type:'image/png',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='};
  const put = (photo, token = worker.token) => request(endpoint, photo, token, 'PUT');
  assert.equal((await read(worker.token)).status, 204);
  assert.equal((await read()).status, 401);
  assert.equal((await put(png,owner)).status,403);
  assert.equal((await put({...png,employee_id:other.employeeId})).status,400);
  assert.equal((await put(png)).status,200);
  let response = await read(worker.token);
  assert.equal(response.status,200);
  assert.equal(response.headers.get('content-type'),'image/png');
  assert.match(response.headers.get('cache-control'),/no-store/);
  const expected = Buffer.from(png.base64,'base64');
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected);
  const managerPath = '/api/manager/employees/' + worker.employeeId + '/photo';
  assert.deepEqual(Buffer.from(await (await binary(managerPath,owner)).arrayBuffer()),expected);
  assert.equal((await binary(managerPath,other.token)).status,403);
  assert.equal((await read(other.token)).status,204);
  assert.equal((await put({...png,type:'image/jpeg'})).status,400);
  assert.deepEqual(Buffer.from(await (await read(worker.token)).arrayBuffer()),expected);
  const managerFields = {full_name:'Проверка фото',email:'photo@example.test',position:'Исполнитель',phone:'+79990000000',birth_date:'1990-01-01',clothing_size:'50',shoe_size:'42',privacy_confirmed_at:new Date().toISOString(),photo_data:png};
  const parallel = await Promise.all([put(png), request('/api/manager/employees/' + worker.employeeId, managerFields, owner, 'PUT'), put(png)]);
  assert.deepEqual(parallel.map(r=>r.status),[200,200,200]);
  const saved = await app.db.prepare('SELECT photo_file FROM work_employees WHERE id=?').get(worker.employeeId);
  assert.deepEqual(readdirSync(join(dataDirectory,'employee-photos')),[saved.photo_file]);
  response = await read(worker.token);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected);
  await app.db.prepare('UPDATE work_employees SET photo_file=?,photo_mime=? WHERE id=?').run(saved.photo_file,'image/png',other.employeeId);
  assert.equal((await put(png)).status,200);
  response = await read(other.token);
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),expected);
}));

test('договор: запрет допуска без заключённого файла, закрытое хранение, ACL и неизменная история', async () => fixture(async ({ app, request, owner, actor, origin, path, get, create, update, upload, admit, dataDirectory }) => {
  const limited = await actor('limited', ['view_objects', 'release_objects', 'manage_object_stages']);
  const reader = await actor('contract.reader', ['view_objects', 'view_object_contract']);
  const contractEditor = await actor('contract.editor', ['view_objects', 'view_object_contract', 'edit_object_contract']);
  const object = await create({ contract_number: 'SECRET-NUMBER' });
  assert.equal((await request(`${path(object.id)}/release`, { version: object.version }, owner)).status, 409);
  const hidden = await request(`${path(object.id)}/release`, { version: object.version }, limited.token);
  assert.equal(hidden.status, 409); assert.equal(JSON.stringify(hidden).includes('SECRET-NUMBER'), false);
  assert.equal((await request(path(object.id), { version: object.version, contract_concluded: true }, owner, 'PUT')).status, 409);
  assert.equal((await request(`${path(object.id)}/contract-file`, { version: object.version, ...pdf }, limited.token)).status, 403);
  assert.equal((await request(`${path(object.id)}/contract-file`, { version: object.version, ...pdf, mime: 'text/html' }, owner)).status, 400);
  const attached = await upload(object.id);
  assert.equal(attached.contract_concluded, false); assert.deepEqual(Object.keys(attached.contract_attachment).sort(), ['id', 'mime', 'name', 'size']);
  const fileUrl = `${origin}${path(object.id)}/contract-files/${attached.contract_attachment.id}`;
  assert.equal((await fetch(fileUrl)).status, 401);
  assert.equal((await fetch(fileUrl, { headers: { Authorization: `Bearer ${limited.token}` } })).status, 403);
  const file = await fetch(fileUrl, { headers: { Authorization: `Bearer ${reader.token}` } });
  assert.equal(file.status, 200); assert.equal(file.headers.get('x-content-type-options'), 'nosniff'); assert.equal(file.headers.get('cache-control'), 'no-store'); assert.match(file.headers.get('content-disposition'), /^attachment;/);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), Buffer.from(pdf.data_base64, 'base64'));
  const another = await create();
  assert.equal((await fetch(`${origin}${path(another.id)}/contract-files/${attached.contract_attachment.id}`, { headers: { Authorization: `Bearer ${owner}` } })).status, 404);
  await assert.rejects(app.db.prepare('UPDATE work_objects SET contract_attachment_id=? WHERE id=?').run(attached.contract_attachment.id, another.id), { code: '23503' });
  assert.equal((await request(path(another.id), { version: another.version, contract_attachment_id: attached.contract_attachment.id }, owner, 'PUT')).status, 400);
  const stored = await app.db.prepare('SELECT stored_name FROM object_contract_files WHERE id=?').get(attached.contract_attachment.id);
  assert.equal((await fetch(`${origin}/manager/object-contracts/${stored.stored_name}`)).status, 404);
  assert.deepEqual(readFileSync(join(dataDirectory, 'object-contracts', stored.stored_name)), Buffer.from(pdf.data_base64, 'base64'));
  const concluded = await update(object.id, { contract_concluded: true });
  const released = await request(`${path(object.id)}/release`, { version: concluded.version }, owner); assert.equal(released.status, 200);
  const collection = (await request('/api/manager/objects', undefined, owner)).data.find(row => row.id === object.id);
  assert.equal(Object.hasOwn(collection, 'contract_attachment'), false); assert.equal(Object.hasOwn(collection.production_snapshot, 'contract_attachment'), false);
  const snapshot = (await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value;
  const replaced = await upload(object.id); assert.equal(replaced.contract_concluded, false);
  assert.equal((await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value, snapshot);
  assert.equal((await fetch(fileUrl, { headers: { Authorization: `Bearer ${owner}` } })).status, 200);
  const filtered = (await request(path(object.id), undefined, limited.token)).data;
  for (const key of ['contract_number', 'contract_concluded', 'contract_attachment', 'document_requirements']) assert.equal(Object.hasOwn(filtered, key), false);
  for (const key of ['contract_ready', 'documents_unknown', 'documents_pending', 'reports_pending']) assert.equal(Object.hasOwn(filtered.completion_checks, key), false);
  assert.equal(JSON.stringify(filtered).includes('SECRET-NUMBER'), false);
  assert.equal((await request(path(object.id), { version: replaced.version, document_requirements: replaced.document_requirements }, reader.token, 'PUT')).status, 403);
  assert.equal((await request(path(object.id), { version: replaced.version, document_requirements: replaced.document_requirements }, contractEditor.token, 'PUT')).status, 403);
  assert.equal((await request(`${path(object.id)}/contract-file`, { version: object.version, ...pdf }, owner)).status, 409);
  assert.equal((await get(object.id)).contract_attachment.id, replaced.contract_attachment.id);
  const physicallyComplete = await request(`${path(object.id)}/stage`, { version: replaced.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(physicallyComplete.status, 200);
  assert.equal((await request(`${path(object.id)}/stage`, { version: physicallyComplete.data.version, stage: 'production' }, owner)).status, 409, 'Возобновление также требует действующего заключённого договора');
  const validAgain = await update(object.id, { contract_concluded: true });
  assert.equal((await request(`${path(object.id)}/stage`, { version: validAgain.version, stage: 'production' }, owner)).status, 200);
  assert.equal((await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value, snapshot);
  for (const asset of ['/manager/object-form.js', '/object-form.js']) {
    const module = await fetch(origin + asset); assert.equal(module.status, 200); assert.equal(module.headers.get('content-type'), 'text/javascript; charset=utf-8');
  }
}));

test('контакты: только явное раскрытие через собственное назначение, отзыв видимости и текущие договорные guards', async () => fixture(async ({ app, request, owner, actor, path, get, create, update, admit, assign }) => {
  const worker = await actor('worker.one', ['employee_cabinet']); const other = await actor('worker.two', ['employee_cabinet']);
  const object = await create({ ...readyPlace, customer_contacts: [{ name: 'Разрешённый', phone: '+79991234567', position: 'Представитель', show_to_workers: true }, { name: 'SECRET-CONTACT', phone: '+79990000000', show_to_workers: false }], contact_details: '  LEGACY-TEXT  ' });
  const otherObject = await create({ ...readyPlace, customer_contacts: [{ name: 'Чужой контакт', show_to_workers: true }] });
  await admit(object.id); await admit(otherObject.id);
  const assignment = await assign(object.id, worker.employeeId); assert.equal(assignment.status, 201);
  const otherAssignment = await assign(otherObject.id, other.employeeId); assert.equal(otherAssignment.status, 201);
  const ownDay = (await request(`/api/employee/work-day?date=${date}`, undefined, worker.token)).data;
  assert.deepEqual(ownDay.assignment.shared_customer_contacts, [{ position: 'Представитель', name: 'Разрешённый', phone: '+79991234567' }]);
  assert.equal(JSON.stringify(ownDay).includes('SECRET-CONTACT'), false); assert.equal(JSON.stringify(ownDay).includes('Чужой контакт'), false);
  assert.equal((await request(path(object.id), undefined, worker.token)).status, 403);
  assert.equal((await request(`/api/employee/work-day/${otherAssignment.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, worker.token)).status, 404);
  const current = await get(object.id);
  await update(object.id, { customer_contacts: current.customer_contacts.map(row => ({ ...row, show_to_workers: false })) });
  assert.deepEqual((await request(`/api/employee/work-day?date=${date}`, undefined, worker.token)).data.assignment.shared_customer_contacts, []);
  const scalar = await update(object.id, { contact_name: 'Уточнённый основной' }); assert.equal(scalar.customer_contacts[0].name, 'Уточнённый основной'); assert.equal(scalar.customer_contacts[1].name, 'SECRET-CONTACT'); assert.equal(scalar.contact_details, 'LEGACY-TEXT');
  await update(object.id, { contract_concluded: false });
  assert.equal((await assign(object.id, worker.employeeId, '2026-11-14')).status, 409);
  assert.equal((await request(`/api/employee/work-day/${assignment.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, worker.token)).status, 409);
  await update(object.id, { contract_concluded: true });
  const arrived = await request(`/api/employee/work-day/${assignment.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, worker.token); assert.equal(arrived.status, 201);
  await app.db.prepare('UPDATE work_objects SET radius=150 WHERE id=?').run(object.id);
  assert.equal((await update(object.id, { description: 'Не менять старый радиус' })).radius, 150);
  assert.equal((await request('/api/manager/objects', { name: 'Новый неверный радиус', radius: 150 }, owner)).status, 400);
}));

test('физическое завершение отдельно: документы, несданные отчёты, отмена неначатого назначения и полное закрытие', async () => fixture(async ({ app, request, owner, actor, path, get, create, update, upload, admit, assign }) => {
  const worker = await actor('closing.worker', ['employee_cabinet', 'submit_object_documents']); const unused = await actor('unused.worker', ['employee_cabinet']);
  const stageOnly = await actor('stage.only', ['view_objects', 'manage_object_stages', 'release_objects']);
  const object = await create(readyPlace);
  assert.equal(object.document_requirements, null);
  assert.equal((await update(object.id, { description: 'Уточнение заявки' })).document_requirements, null);
  const ready = await admit(object.id);
  assert.equal(ready.production_snapshot.document_requirements, null);
  const first = await assign(object.id, worker.employeeId); const second = await assign(object.id, unused.employeeId);
  assert.equal(first.status, 201); assert.equal(second.status, 201);
  assert.equal((await request(`/api/employee/work-day/${first.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, worker.token)).status, 201);
  assert.equal((await request(`${path(object.id)}/stage`, { version: ready.version, stage: 'work_completed' }, owner)).status, 400);
  const physical = await request(`${path(object.id)}/stage`, { version: ready.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(physical.status, 200); assert.equal(physical.data.closed_at, null); assert.equal(physical.data.completion_checks.reports_pending, 2); assert.equal(physical.data.completion_checks.documents_unknown, 1);
  assert.equal((await request(`${path(object.id)}/close`, { version: physical.data.version, confirm_obligations: true }, owner)).status, 409);
  assert.equal((await request(path(object.id), { version: physical.data.version, document_requirements: physical.data.document_requirements }, stageOnly.token, 'PUT')).status, 403);
  const catalog = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const report = { report_text: 'Физическая работа завершена', items: [{ material:'Бетон', depth_mm:180, equipment_serial:'TEST-1', catalog_item_id: catalog.works.find(row => row.shape === 'round').id, purpose_id: catalog.purposes[0].id, diameter_mm: catalog.diameters[0], thickness_mm: 200, quantity: 1, position: 'floor', location_level_type: 'floor', floor_number: 1 }] };
  assert.equal((await request(`/api/employee/work-day/${first.data.id}/report`, report, worker.token)).status, 201);
  assert.equal((await request(`/api/manager/work-day/assignments/${first.data.id}/cancel`, { reason: 'Нельзя после начала' }, owner)).status, 409);
  assert.equal((await request(`/api/manager/work-day/assignments/${second.data.id}/cancel`, {}, owner)).status, 400);
  const cancelled = await request(`/api/manager/work-day/assignments/${second.data.id}/cancel`, { reason: 'Работы не начинались; назначение не понадобилось' }, owner);
  assert.equal(cancelled.status, 200); assert.equal(cancelled.data.status, 'cancelled'); assert.equal(cancelled.data.object_name, second.data.object_name);
  assert.equal((await request(`/api/employee/work-day?date=${date}`, undefined, unused.token)).data.assignment, null);
  assert.equal((await request(`/api/employee/work-day/${second.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, unused.token)).status, 404);
  const undetermined = await get(object.id);
  assert.equal(undetermined.completion_checks.reports_pending, 0);
  assert.equal(undetermined.completion_checks.can_close, false);
  assert.equal((await request(`${path(object.id)}/close`, { version: undetermined.version, confirm_obligations: true }, owner)).status, 409);
  const waived = await update(object.id, { document_requirements: [] });
  assert.equal(waived.completion_checks.can_close, true);
  assert.deepEqual((await get(object.id)).document_requirements, []);
  assert.equal((await request(path(object.id), { version: undetermined.version, document_requirements: null }, owner, 'PUT')).status, 409);
  const act = { id: 'act', type: 'act', title: 'Акт физических объёмов', applicability: 'required', status: 'pending', responsible_employee_id: worker.employeeId };
  await app.db.prepare('UPDATE work_objects SET document_requirements=? WHERE id=?').run(JSON.stringify([
    { ...act, id: 'legacy-act', status: 'done' },
    { id: 'ks', type: 'ks', applicability: 'unknown', status: 'pending', note: 'Уточнить у заказчика' },
    { id: 'executive', type: 'executive', applicability: 'not_required', status: 'pending' },
  ]), object.id);
  const legacy = await get(object.id);
  const legacyTasks = await request(`/api/employee/document-tasks?object_id=${object.id}`, undefined, worker.token);
  assert.equal(legacyTasks.status, 200);
  assert.deepEqual(legacyTasks.data.map(row => [row.id, row.status, row.can_submit, row.signed_file]), [['legacy-act', 'done', true, null]]);
  const legacyAfterEdit = await update(object.id, { name: 'Уточнённое имя объекта' });
  assert.deepEqual(legacyAfterEdit.document_requirements, legacy.document_requirements);
  assert.equal(legacyAfterEdit.completion_checks.can_close, false);
  const required = await update(object.id, { document_requirements: [legacy.document_requirements[0], act] });
  assert.equal(required.completion_checks.documents_pending, 1);
  assert.equal(required.completion_checks.documents_unknown, 0);
  assert.equal(required.completion_checks.can_close, false);
  const uploaded = await request(`/api/employee/document-tasks/${object.id}/${act.id}/complete`, { ...pdf, name: 'Подписанный акт.pdf' }, worker.token);
  assert.equal(uploaded.status, 200);
  const beforeClose = await get(object.id);
  assert.equal(beforeClose.completion_checks.can_close, true);
  assert.equal(beforeClose.production_snapshot.document_requirements, null);
  assert.equal((await request(`${path(object.id)}/close`, { version: beforeClose.version, confirm_obligations: true }, stageOnly.token)).status, 403);
  assert.equal((await request(`${path(object.id)}/close`, { version: beforeClose.version, confirm_obligations: false }, owner)).status, 400);
  const closeResults = await Promise.all([request(`${path(object.id)}/close`, { version: beforeClose.version, confirm_obligations: true }, owner), request(`${path(object.id)}/close`, { version: beforeClose.version, confirm_obligations: true }, owner)]);
  assert.deepEqual(closeResults.map(result => result.status).sort(), [200, 409]);
  const closed = await get(object.id); assert.ok(closed.closed_at); assert.equal(closed.stage, 'work_completed');
  assert.equal((await request(path(object.id), { version: closed.version, document_requirements: closed.document_requirements.map(row => ({ ...row, applicability: 'unknown' })) }, owner, 'PUT')).status, 409);
  assert.equal((await request(`${path(object.id)}/contract-file`, { version: closed.version, ...pdf }, owner)).status, 409);
  const snapshot = (await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value;
  const originalReport = await app.db.prepare('SELECT p.*,to_jsonb(i) AS item FROM work_day_reports p JOIN work_report_items i ON i.report_id=p.id WHERE p.assignment_id=?').get(first.data.id);
  const reopened = await request(`${path(object.id)}/stage`, { version: closed.version, stage: 'production' }, owner);
  assert.equal(reopened.status, 200); assert.equal(reopened.data.closed_at, null); assert.equal(reopened.data.completed_at, null);
  const newAssignment = await assign(object.id, unused.employeeId); assert.equal(newAssignment.status, 201); assert.notEqual(newAssignment.data.id, second.data.id);
  assert.equal((await app.db.prepare('SELECT cancelled_reason FROM work_day_assignments WHERE id=?').get(second.data.id)).cancelled_reason, cancelled.data.cancelled_reason);
  assert.deepEqual(await app.db.prepare('SELECT p.*,to_jsonb(i) AS item FROM work_day_reports p JOIN work_report_items i ON i.report_id=p.id WHERE p.assignment_id=?').get(first.data.id), originalReport);
  assert.equal((await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value, snapshot);
  const history = (await request(`/api/manager/work-day?date=${date}`, undefined, owner)).data.assignments;
  assert.ok(history.some(row => row.id === second.data.id && row.status === 'cancelled')); assert.ok(history.some(row => row.id === newAssignment.data.id && row.status === 'assigned'));
}));

test('миграция посещений связывает только существующую геоотметку и сохраняет отчёт, дополнение и списание', async () => {
  const schema = 'visit_migration_' + randomBytes(7).toString('hex');
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(row => row.version <= 24)) {
      await db.exec(migration.sql);
      await db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(?,'before')").run(migration.version);
    }
    const worker = await db.prepare("INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES('Рабочий','w@example.test','+79000000001','1980-01-01','50','42','','','','') RETURNING id").get();
    const actor = await db.prepare("INSERT INTO users(login,password_hash,role,status,employee_id,created_at) VALUES('worker','unused','employee','active',?,'before') RETURNING id").get(worker.id);
    const site = await db.prepare("INSERT INTO work_objects(name,created_at,updated_at) VALUES('Переименован','before','before') RETURNING id").get();
    const assign = day => db.prepare("INSERT INTO work_day_assignments(work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at) VALUES(?,?,?,'Рабочий','Снимок','',48,135,150,?,'before','before') RETURNING id").get(day, worker.id, site.id, actor.id);
    await assign('2026-01-01');
    const planned = await assign('2026-01-02');
    const noArrival = await assign('2026-01-03');
    const arrival = await db.prepare("INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,48,135,5,0,1,'2026-01-09T16:15:00.000Z') RETURNING *").get(planned.id);
    const report = assignment => db.prepare("INSERT INTO work_day_reports(assignment_id,report_text,submitted_at) VALUES(?,'Отчёт','before') RETURNING *").get(assignment.id);
    const documented = await report(planned);
    const historical = await report(noArrival);
    const addition = await db.prepare("INSERT INTO work_report_additions(report_id,command_id,payload,author_id,author_name,report_text,submitted_at) VALUES(?,?,'{}',?,'Рабочий','Дополнение','before') RETURNING *").get(documented.id, randomUUID(), actor.id);
    const item = await db.prepare("INSERT INTO warehouse_items(name,unit,created_at) VALUES('Круг','шт','before') RETURNING id").get();
    const movement = await db.prepare("INSERT INTO warehouse_movements(command_id,type,item_id,quantity,from_place_id,comment,actor_id,report_id,addition_id,created_at) VALUES(?,'report_consumption',?,1,(SELECT id FROM warehouse_places WHERE object_id=?),'',?,?,?,'before') RETURNING *").get(randomUUID(), item.id, site.id, actor.id, documented.id, addition.id);
    await migrateDatabase(db);
    await migrateDatabase(db);
    assert.deepEqual(await db.prepare('SELECT full_name,birth_date,callsign FROM work_employees WHERE id=?').get(worker.id),
      { full_name: 'Рабочий', birth_date: '1980-01-01', callsign: '' });
    const rows = await db.prepare('SELECT * FROM work_day_arrivals').all();
    assert.equal(rows.length, 1);
    assert.equal(rows[0].employee_id, worker.id);
    assert.equal(rows[0].object_id, site.id);
    assert.equal(rows[0].object_name, 'Снимок');
    assert.equal((await db.prepare('SELECT work_date::text AS day FROM work_day_arrivals WHERE id=?').get(arrival.id)).day, '2026-01-10');
    assert.deepEqual((await db.prepare('SELECT work_date::text AS day FROM work_day_reports ORDER BY id').all()).map(row => row.day),
      ['2026-01-02','2026-01-03']);
    for (const field of Object.keys(arrival)) assert.deepEqual(rows[0][field], arrival[field]);
    const reports = await db.prepare('SELECT * FROM work_day_reports ORDER BY id').all();
    assert.deepEqual(reports.map(row => [row.id, row.visit_id, row.assignment_id]), [
      [documented.id, arrival.id, planned.id], [historical.id, null, noArrival.id],
    ]);
    assert.deepEqual(await db.prepare('SELECT * FROM work_report_additions').get(), addition);
    assert.deepEqual(await db.prepare('SELECT * FROM warehouse_movements').get(), { ...movement, object_id: null });
  } finally {
    await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end();
  }
});

test('миграция14→15 не переписывает прежний объект, радиус, контакты или production snapshot', async () => {
  const schema = `object_information_migration_${randomBytes(7).toString('hex')}`; const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`); const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(row => row.version <= 14)) { await db.exec(migration.sql); await db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)').run(migration.version, 'before'); }
    const snapshot = { name: 'Прежний', contact_details: '  Legacy\nне разбирать  ', radius: 150 };
    const row = await db.prepare("INSERT INTO work_objects(name,contact_details,radius,stage,production_snapshot,production_version,release_origin,released_at,created_at,updated_at) VALUES(?,?,150,'production',?,1,'existing_assignment','before','before','before') RETURNING id").run('Прежний', snapshot.contact_details, JSON.stringify(snapshot));
    const before = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid);
    await migrateDatabase(db); const after = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid);
    for (const key of Object.keys(before)) assert.deepEqual(after[key], before[key], key);
    assert.equal(after.contract_concluded, false); assert.equal(after.contract_attachment_id, null); assert.equal(after.customer_contacts, null); assert.equal(after.document_requirements, null); assert.equal(after.closed_at, null);
    await migrateDatabase(db); assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations WHERE version=15').get()).count, 1);
  } finally { await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});

test('реквизиты заказчика: сохранение, ACL, частичная правка, очистка и неизменность основания допуска', async () => fixture(async ({ app, request, owner, actor, path, get, create, admit }) => {
  const fields = ['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account'];
  const payment = { customer_inn: '0001234567', customer_kpp: '000123456', customer_bank_name: 'Учебный банк', customer_bank_bik: '000123456', customer_bank_account: '00000000000000000123', customer_correspondent_account: '00000000000000000456' };
  const limited = await actor('payment.limited', ['view_objects', 'create_objects', 'edit_objects', 'view_object_prices']);
  const reader = await actor('payment.reader', ['view_objects', 'view_object_contract']);
  const editor = await actor('payment.editor', ['view_objects', 'view_object_contract', 'edit_object_contract']);
  const object = await create({ contract_details: 'Прежние договорные сведения', price_details: 'Прежняя запись открытой цены' });
  for (const field of fields) assert.equal(object[field], '');
  assert.equal((await request('/api/manager/objects', { name: 'Подмена при создании', customer_inn: payment.customer_inn }, limited.token)).status, 403);
  const saved = await request(path(object.id), { version: object.version, ...Object.fromEntries(Object.entries(payment).map(([field, value]) => [field, `  ${value}  `])) }, editor.token, 'PUT');
  assert.equal(saved.status, 200);
  for (const field of fields) assert.equal(saved.data[field], payment[field]);
  const stored = await app.db.prepare(`SELECT ${fields.join(',')} FROM work_objects WHERE id=?`).get(object.id);
  assert.deepEqual(stored, payment);
  const reloaded = await get(object.id);
  for (const field of fields) assert.equal(reloaded[field], payment[field]);
  assert.equal((await request(path(object.id), { version: reloaded.version, customer_inn: '' }, reader.token, 'PUT')).status, 403);
  assert.equal((await request(path(object.id), { version: reloaded.version, customer_inn: '' }, limited.token, 'PUT')).status, 403);
  const released = await admit(object.id);
  const snapshot = (await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value;
  const hidden = (await request(path(object.id), undefined, limited.token)).data;
  const hiddenCollection = (await request('/api/manager/objects', undefined, limited.token)).data.find(row => row.id === object.id);
  for (const filtered of [hidden, hiddenCollection]) for (const field of fields) {
    assert.equal(Object.hasOwn(filtered, field), false);
    assert.equal(Object.hasOwn(filtered.production_snapshot, field), false);
  }
  const visible = (await request(path(object.id), undefined, reader.token)).data;
  for (const field of fields) assert.equal(visible[field], payment[field]);
  const partial = await request(path(object.id), { version: released.version, customer_bank_name: 'Другой учебный банк' }, editor.token, 'PUT');
  assert.equal(partial.status, 200);
  for (const field of fields.filter(field => field !== 'customer_bank_name')) assert.equal(partial.data[field], payment[field]);
  assert.equal((await request(path(object.id), { version: released.version, customer_bank_name: 'Устаревшая правка' }, editor.token, 'PUT')).status, 409);
  const cleared = await request(path(object.id), { version: partial.data.version, customer_inn: '' }, editor.token, 'PUT');
  assert.equal(cleared.status, 200); assert.equal(cleared.data.customer_inn, '');
  assert.equal((await get(object.id)).customer_inn, '');
  for (const input of [{ customer_kpp: null }, { customer_bank_account: 123 }, { customer_bank_bik: true }, { customer_bank_name: {} }, { customer_correspondent_account: [] }, { customer_inn: '0'.repeat(33) }, { customer_bank_name: 'Б'.repeat(201) }]) {
    assert.equal((await request(path(object.id), { version: cleared.data.version, ...input }, editor.token, 'PUT')).status, 400);
  }
  const final = await get(object.id);
  assert.equal(final.version, cleared.data.version);
  assert.equal(final.contract_details, object.contract_details); assert.equal(final.price_details, object.price_details);
  assert.equal(final.contract_concluded, true); assert.equal(final.stage, 'production');
  assert.equal(final.contract_attachment.id, released.contract_attachment.id);
  assert.equal((await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value, snapshot);
}));

test('миграция15→16 добавляет пустые реквизиты, сохраняя прежний объект и снимок побайтно', async () => {
  const schema = `object_payment_migration_${randomBytes(7).toString('hex')}`; const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`); const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(row => row.version <= 15)) { await db.exec(migration.sql); await db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)').run(migration.version, 'before'); }
    const snapshot = { name: 'Прежний объект', contractor_name: 'Прежний заказчик', price_details: '  Свободная старая цена\nбез разбора  ', contact_details: 'Прежний контакт', radius: 150 };
    const row = await db.prepare("INSERT INTO work_objects(name,contractor_name,price_details,contact_details,radius,stage,production_snapshot,production_version,release_origin,released_at,created_at,updated_at) VALUES(?,?,?,?,150,'production',?,1,'existing_assignment','before','before','before') RETURNING id").run(snapshot.name, snapshot.contractor_name, snapshot.price_details, snapshot.contact_details, JSON.stringify(snapshot));
    const before = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid);
    await migrateDatabase(db);
    const after = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(row.lastInsertRowid);
    for (const key of Object.keys(before)) assert.deepEqual(after[key], before[key], key);
    for (const field of ['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account']) assert.equal(after[field], '');
    await migrateDatabase(db);
    assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations WHERE version=16').get()).count, 1);
  } finally { await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});

test('без договора: отдельное разрешение допускает все четыре действия; отзыв сохраняет факт и досдачу отчёта', async () => fixture(async ({ app, request, owner, actor, path, get, create, update, upload, assign }) => {
  const editor = await actor('permission.editor', ['view_objects', 'view_object_contract', 'edit_object_contract', 'view_object_history']);
  const releaser = await actor('permission.releaser', ['view_objects', 'release_objects', 'manage_object_stages', 'view_object_history']);
  const worker = await actor('permission.worker', ['employee_cabinet']); const waiting = await actor('permission.waiting', ['employee_cabinet']);
  const object = await create({ ...readyPlace, customer_inn: '0012345' });
  assert.equal(object.work_without_contract, false); assert.equal(object.completion_checks.contract_ready, false);
  assert.equal(object.completion_checks.work_admission_ready, false);
  assert.equal((await request(`${path(object.id)}/release`, { version: object.version }, owner)).status, 409);
  const grant = await request(path(object.id), { version: object.version, work_without_contract: true }, editor.token, 'PUT');
  assert.equal(grant.status, 200); assert.equal(grant.data.stage, 'request'); assert.equal(grant.data.contract_concluded, false); assert.equal(grant.data.contract_attachment, null);
  assert.equal(grant.data.completion_checks.contract_ready, false); assert.equal(grant.data.completion_checks.work_admission_ready, true);
  assert.equal((await request(`${path(object.id)}/release`, { version: grant.data.version }, editor.token)).status, 403);
  assert.equal((await request(path(object.id), { version: object.version, work_without_contract: false }, editor.token, 'PUT')).status, 409);
  assert.equal((await get(object.id)).work_without_contract, true);
  const grantedHistory = (await get(object.id)).history.find(entry => entry.work_without_contract?.after === true);
  assert.deepEqual(grantedHistory.work_without_contract, { before: false, after: true }); assert.equal(grantedHistory.actor, 'permission.editor'); assert.ok(Number.isFinite(Date.parse(grantedHistory.created_at)));
  const partial = await update(object.id, { description: 'Не менять разрешение старым PUT' });
  assert.equal(partial.work_without_contract, true); assert.equal(partial.customer_inn, object.customer_inn);
  const released = await request(`${path(object.id)}/release`, { version: partial.version }, releaser.token);
  assert.equal(released.status, 200); assert.equal(released.data.stage, 'production');
  const snapshot = (await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value;
  assert.equal(JSON.parse(snapshot).work_without_contract, true);
  const filtered = (await request(path(object.id), undefined, releaser.token)).data;
  assert.equal(JSON.stringify(filtered).includes('work_without_contract'), false);
  assert.equal(Object.hasOwn(filtered.completion_checks, 'work_admission_ready'), false);
  const first = await assign(object.id, worker.employeeId); const second = await assign(object.id, waiting.employeeId);
  assert.equal(first.status, 201); assert.equal(second.status, 201);
  assert.equal((await request(`/api/employee/work-day/${first.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, worker.token)).status, 201);
  const arrival = await app.db.prepare('SELECT * FROM work_day_arrivals WHERE assignment_id=?').get(first.data.id);
  const current = await get(object.id);
  const revoke = await request(path(object.id), { version: current.version, work_without_contract: false }, editor.token, 'PUT');
  assert.equal(revoke.status, 200); assert.equal(revoke.data.stage, 'production'); assert.equal(revoke.data.completion_checks.work_admission_ready, false);
  assert.deepEqual(await app.db.prepare('SELECT * FROM work_day_arrivals WHERE assignment_id=?').get(first.data.id), arrival);
  assert.equal((await assign(object.id, waiting.employeeId, '2026-11-14')).status, 409);
  assert.equal((await request(`/api/employee/work-day/${second.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, waiting.token)).status, 409);
  const catalog = (await request('/api/employee/work-catalog', undefined, worker.token)).data;
  const report = { report_text: 'Ранее начатая работа', items: [{ material:'Бетон', depth_mm:180, equipment_serial:'TEST-1', catalog_item_id: catalog.works.find(row => row.shape === 'round').id, purpose_id: catalog.purposes[0].id, diameter_mm: catalog.diameters[0], thickness_mm: 200, quantity: 1, position: 'floor', location_level_type: 'floor', floor_number: 1 }] };
  assert.equal((await request(`/api/employee/work-day/${first.data.id}/report`, report, worker.token)).status, 201);
  const savedReport = await app.db.prepare('SELECT * FROM work_day_reports WHERE assignment_id=?').get(first.data.id);
  const complete = await request(`${path(object.id)}/stage`, { version: revoke.data.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(complete.status, 200); assert.equal(complete.data.completion_checks.can_reopen, false);
  assert.equal((await request(`${path(object.id)}/stage`, { version: complete.data.version, stage: 'production' }, owner)).status, 409);
  const restored = await update(object.id, { work_without_contract: true }); assert.equal(restored.completion_checks.can_reopen, true);
  const reopened = await request(`${path(object.id)}/stage`, { version: restored.version, stage: 'production' }, owner);
  assert.equal(reopened.status, 200); assert.equal(reopened.data.contract_concluded, false);
  const attached = await upload(object.id); assert.equal(attached.work_without_contract, true); assert.equal(attached.contract_concluded, false);
  const concluded = await update(object.id, { contract_concluded: true }); assert.equal(concluded.work_without_contract, true); assert.equal(concluded.completion_checks.contract_ready, true);
  const conventional = await update(object.id, { work_without_contract: false }); assert.equal(conventional.completion_checks.work_admission_ready, true);
  assert.equal((await request(`/api/employee/work-day/${second.data.id}/arrival`, { latitude: 48, longitude: 135, accuracy: 5 }, waiting.token)).status, 201);
  assert.equal((await assign(object.id, worker.employeeId, '2026-11-14')).status, 201);
  assert.deepEqual(await app.db.prepare('SELECT * FROM work_day_reports WHERE assignment_id=?').get(first.data.id), savedReport);
  assert.equal((await app.db.prepare('SELECT production_snapshot::TEXT AS value FROM work_objects WHERE id=?').get(object.id)).value, snapshot);
  const history = (await get(object.id)).history.filter(entry => entry.work_without_contract);
  assert.deepEqual(history.map(entry => entry.work_without_contract), [{ before: false, after: true }, { before: true, after: false }, { before: false, after: true }, { before: true, after: false }]);
  assert.ok(history.every(entry => entry.actor && Number.isFinite(Date.parse(entry.created_at))));
}));

test('без договора: ACL, строгий boolean, закрытый объект и сохранение отдельных гео/стадийных условий', async () => fixture(async ({ app, request, owner, actor, path, get, create, update, assign }) => {
  const limited = await actor('permission.limited', ['view_objects', 'create_objects', 'edit_objects', 'view_object_history']);
  const reader = await actor('permission.reader', ['view_objects', 'view_object_contract']);
  const worker = await actor('permission.geo.worker', ['employee_cabinet']);
  const object = await create();
  for (const token of [limited.token, reader.token]) assert.equal((await request(path(object.id), { version: object.version, work_without_contract: true }, token, 'PUT')).status, 403);
  assert.equal((await request('/api/manager/objects', { name: 'Несанкционированное разрешение', work_without_contract: true }, limited.token)).status, 403);
  for (const value of [null, 0, 1, 'true', 'false', [], {}]) assert.equal((await request(path(object.id), { version: object.version, work_without_contract: value }, owner, 'PUT')).status, 400);
  assert.equal((await get(object.id)).version, object.version);
  const granted = await update(object.id, { work_without_contract: true });
  assert.equal((await assign(object.id, worker.employeeId)).status, 409, 'Одно разрешение не переводит заявку в производство');
  const released = await request(`${path(object.id)}/release`, { version: granted.version }, owner);
  assert.equal(released.status, 200);
  assert.equal((await assign(object.id, worker.employeeId)).status, 409, 'Разрешение не заменяет геоточку и радиус');
  const visible = (await request(path(object.id), undefined, reader.token)).data; assert.equal(visible.work_without_contract, true);
  const hidden = (await request(path(object.id), undefined, limited.token)).data;
  const collection = (await request('/api/manager/objects', undefined, limited.token)).data;
  assert.equal(JSON.stringify(hidden).includes('work_without_contract'), false); assert.equal(JSON.stringify(collection).includes('work_without_contract'), false);
  const done = await request(`${path(object.id)}/stage`, { version: released.data.version, stage: 'work_completed', physical_completion_confirmed: true }, owner);
  assert.equal(done.status, 200);
  const documents = await update(object.id, { document_requirements: [] });
  const closed = await request(`${path(object.id)}/close`, { version: documents.version, confirm_obligations: true }, owner);
  assert.equal(closed.status, 200);
  assert.equal((await request(path(object.id), { version: closed.data.version, document_requirements: null }, owner, 'PUT')).status, 409);
  assert.equal((await request(path(object.id), { version: closed.data.version, work_without_contract: false }, owner, 'PUT')).status, 409);
  assert.equal((await get(object.id)).work_without_contract, true);
  assert.equal((await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM work_day_assignments WHERE object_id=?').get(object.id)).count, 0);
  const explicitlyCreated = await create({ work_without_contract: true });
  assert.equal(explicitlyCreated.stage, 'request');
  assert.deepEqual(explicitlyCreated.history.find(entry => entry.work_without_contract).work_without_contract, { before: false, after: true });
}));

test('миграция16→17 сохраняет прежние строки, пользователей, события и снимок; новые и старые строки по умолчанию без разрешения', async () => {
  const schema = `object_without_contract_migration_${randomBytes(7).toString('hex')}`; const admin = new pg.Pool({ connectionString: database, max: 1 });
  await admin.query(`CREATE SCHEMA ${schema}`); const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)');
    for (const migration of migrations.filter(row => row.version <= 16)) { await db.exec(migration.sql); await db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(?,?)').run(migration.version, 'before'); }
    const user = await db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES('legacy.owner','unused','employee','active','before') RETURNING id").run();
    await db.prepare("INSERT INTO user_permissions(user_id,permission) VALUES(?,'view_objects')").run(user.lastInsertRowid);
    await db.prepare("INSERT INTO audit_log(user_id,event,created_at) VALUES(?,'legacy_event','before')").run(user.lastInsertRowid);
    const snapshot = { name: 'Прежний объект', contract_details: '  Старое основание\nне менять  ', customer_inn: '00123' };
    const object = await db.prepare("INSERT INTO work_objects(name,contract_details,customer_inn,stage,production_snapshot,production_version,release_origin,released_at,created_at,updated_at) VALUES(?,?,?,'production',?,1,'existing_assignment','before','before','before') RETURNING id").run(snapshot.name, snapshot.contract_details, snapshot.customer_inn, JSON.stringify(snapshot));
    const before = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(object.lastInsertRowid);
    const usersBefore = await db.prepare('SELECT * FROM users').all(); const permissionsBefore = await db.prepare('SELECT * FROM user_permissions').all(); const historyBefore = await db.prepare('SELECT * FROM audit_log').all();
    await migrateDatabase(db);
    const after = await db.prepare('SELECT *,production_snapshot::TEXT AS snapshot_bytes FROM work_objects WHERE id=?').get(object.lastInsertRowid);
    for (const key of Object.keys(before)) assert.deepEqual(after[key], before[key], key);
    assert.equal(after.work_without_contract, false);
    assert.deepEqual(await db.prepare('SELECT * FROM users').all(), usersBefore); assert.deepEqual(await db.prepare('SELECT * FROM user_permissions').all(), permissionsBefore); assert.deepEqual(await db.prepare('SELECT * FROM audit_log').all(), historyBefore);
    const added = await db.prepare("INSERT INTO work_objects(name,created_at,updated_at) VALUES('Новый объект','after','after') RETURNING work_without_contract").get();
    assert.equal(added.work_without_contract, false);
    await migrateDatabase(db); assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations WHERE version=17').get()).count, 1);
  } finally { await db.close(); await admin.query(`DROP SCHEMA ${schema} CASCADE`); await admin.end(); }
});


test('комплект сохраняет независимые сроки и старую отметку о сдаче при удалении периода', async () => fixture(async ({ app, request, owner, actor, path, get, create, update }) => {
  const employee = await actor('document.information', ['employee_cabinet', 'submit_object_documents']);
  const object = await create();
  const legacy = { id: 'legacy', type: 'act', title: 'Старый акт', applicability: 'required', status: 'done', note: 'Архивная отметка', responsible: 'Историческое имя' };
  const legacyWithDate = { ...legacy, id: 'legacy-dated', done_at: '2025-12-11T01:23:45.000Z' };
  await app.db.prepare('UPDATE work_objects SET document_requirements=? WHERE id=?').run(JSON.stringify([legacy, legacyWithDate]), object.id);

  const [storedLegacy, storedLegacyWithDate] = (await get(object.id)).document_requirements;
  assert.equal(storedLegacy.responsible, 'Историческое имя');
  assert.equal(storedLegacy.status, 'done');
  assert.equal(storedLegacy.title, 'Старый акт');
  assert.equal(storedLegacy.note, 'Архивная отметка');
  for (const key of ['responsible_employee_id', 'due_date', 'done_at', 'done_by', 'done_due_date']) {
    assert.equal(storedLegacy[key] ?? null, null, key);
  }
  assert.equal(storedLegacyWithDate.done_at, '2025-12-11T01:23:45.000Z');
  assert.equal(storedLegacyWithDate.done_by ?? null, null);

  const first = { id: 'ks', type: 'ks', applicability: 'required', status: 'pending', responsible_employee_id: employee.employeeId, due_date: '2026-12-05' };
  const second = { id: 'executive', type: 'executive', applicability: 'required', status: 'pending', responsible_employee_id: employee.employeeId, due_date: '2026-12-12' };
  const saved = await update(object.id, { document_requirements: [storedLegacy, storedLegacyWithDate, first, { ...second, period: 'IV квартал' }] });
  const current = await get(object.id);
  assert.deepEqual(current.document_requirements.slice(0, 2), [storedLegacy, storedLegacyWithDate]);
  assert.ok(saved.document_requirements.every(row => !Object.hasOwn(row, 'period')));
  assert.ok(current.document_requirements.every(row => !Object.hasOwn(row, 'period')));
  const persisted = await app.db.prepare('SELECT document_requirements FROM work_objects WHERE id=?').get(object.id);
  assert.ok(persisted.document_requirements.every(row => !Object.hasOwn(row, 'period')));
  assert.deepEqual(current.document_requirements.slice(2).map(row => [row.responsible_employee_id, row.due_date]), [
    [employee.employeeId, '2026-12-05'],
    [employee.employeeId, '2026-12-12'],
  ]);

  for (const invalid of [
    { ...second, due_date: '2026-02-29' },
    { ...second, responsible_employee_id: '999999' },
  ]) {
    const rejected = await request(path(object.id), { version: saved.version, document_requirements: [storedLegacy, storedLegacyWithDate, first, invalid] }, owner, 'PUT');
    assert.equal(rejected.status, 400);
  }
  const unchanged = await get(object.id);
  assert.equal(unchanged.version, saved.version);
  assert.deepEqual(unchanged.document_requirements, current.document_requirements);
}));
