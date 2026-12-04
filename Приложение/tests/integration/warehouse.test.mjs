import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { lockPermissionSnapshot } from '../../src/server/access/access.mjs';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { digestToken } from '../../src/server/access/security.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) {
  throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');
}

const now = '2026-11-18T00:00:00.000Z';

async function fixture(run, { legacy = false } = {}) {
  const schema = `warehouse_${randomBytes(8).toString('hex')}`;
  const admin = new pg.Pool({ connectionString: database, max: 1 });
  const db = createPostgresDatabase(database, { searchPath: schema });
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    if (legacy) {
      await db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
      for (const migration of migrations.filter(entry => entry.version <= 18)) {
        await db.transaction(async tx => {
          await tx.exec(migration.sql);
          await tx.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)').run(migration.version, now);
        });
      }
    } else {
      await migrateDatabase(db);
    }
    const actor = await db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES('warehouse.test','unused','employee','active',?) RETURNING id").get(now);
    const object = await db.prepare("INSERT INTO work_objects(name,address,created_at,updated_at) VALUES('Синтетический объект','Учебный адрес',?,?) RETURNING *").get(now, now);
    const equipment = await db.prepare("INSERT INTO work_equipment(name,inventory_number,equipment_type,created_at,updated_at) VALUES('Синтетический станок','INV-01','Станок',?,?) RETURNING *").get(now, now);
    await run({ db, schema, actor, object, equipment });
  } finally {
    try {
      await db.close();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await admin.end();
    }
  }
}

async function stockFixture(run) {
  await fixture(async context => {
    const warehouse = await import('../../src/server/logistics/warehouse.mjs');
    const { db, actor, object } = context;
    const employee = await db.prepare(`INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at)
      VALUES('Сотрудник','warehouse@example.test','+79991112233','1990-01-01','M','42','test',?,?,?) RETURNING id`).get(now, now, now);
    await db.prepare('UPDATE users SET employee_id=? WHERE id=?').run(employee.id, actor.id);
    const places = await warehouse.listWarehousePlaces(db);
    const holder = places.find(place => place.employee_id === employee.id)?.id;
    const base = places.find(place => place.kind === 'base').id;
    const site = places.find(place => place.object_id === object.id).id;
    const item = await warehouse.createWarehouseItem(db, { name: 'Учебный расходник', unit: 'л' });
    const movement = command => db.transaction(tx => warehouse.recordWarehouseMovement(tx, actor, {
      command_id: randomUUID(), item_id: item.id, ...command,
    }));
    const stock = async () => Object.fromEntries((await warehouse.listWarehouseBalances(db))
      .filter(row => row.item_id === item.id).map(row => [row.place_id, row]));
    await run({ ...context, base, site, holder, employee, item, movement, stock, warehouse });
  });
}

test('склад: миграция 19 создаёт базу и места объектов и сохраняет прежние карточки', async () => fixture(async ({ db, object, equipment }) => {
  assert.equal((await db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get()).version, 18);
  await db.exec("ALTER TABLE user_permissions DROP CONSTRAINT user_permissions_permission_check");
  await db.exec("ALTER TABLE user_permissions ADD CONSTRAINT user_permissions_permission_check CHECK(permission IN ('manage_equipment','employee_cabinet'))");
  const grant = key => db.prepare('INSERT INTO user_permissions(user_id,permission) SELECT id,? FROM users').run(key);
  await assert.rejects(grant('view_warehouse'), { code: '23514' });
  await migrateDatabase(db);
  await migrateDatabase(db);
  await grant('view_warehouse');
  await grant('manage_warehouse');
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM schema_migrations WHERE version=19').get()).count, 1);
  assert.deepEqual(await db.prepare('SELECT * FROM work_objects WHERE id=?').get(object.id), { ...object, contact_internal_notes: {} });
  assert.deepEqual(await db.prepare('SELECT id,name,inventory_number,equipment_type,created_at,updated_at FROM work_equipment WHERE id=?').get(equipment.id), equipment);
  assert.deepEqual(await db.prepare('SELECT serial_number,warehouse_place_id FROM work_equipment WHERE id=?').get(equipment.id), {
    serial_number: '', warehouse_place_id: null,
  });
  assert.deepEqual(await db.prepare("SELECT kind,object_id FROM warehouse_places WHERE kind IN ('base','object') ORDER BY id").all(), [
    { kind: 'base', object_id: null }, { kind: 'object', object_id: object.id },
  ]);
  await assert.rejects(db.prepare("INSERT INTO warehouse_places(kind) VALUES('base')").run(), { code: '23505' });
  await assert.rejects(db.prepare("INSERT INTO warehouse_places(kind,object_id) VALUES('object',99999)").run(), { code: '23503' });
  const newer = await db.prepare("INSERT INTO work_objects(name,address,created_at,updated_at) VALUES('После миграции','Новый учебный адрес',?,?) RETURNING id").get(now, now);
  assert.equal((await db.prepare('SELECT kind FROM warehouse_places WHERE object_id=?').get(newer.id)).kind, 'object');
}, { legacy: true }));

test('склад: приход, выдача, возврат, минимум и сверка количества', async () => stockFixture(async ({ db, base, holder, item, movement, stock, warehouse }) => {
  await movement({ type: 'receipt', quantity: 100, to_place_id: base });
  await movement({ type: 'issue', quantity: 30, from_place_id: base, to_place_id: holder });
  await movement({ type: 'return', quantity: 5, from_place_id: holder, to_place_id: base });
  await assert.rejects(warehouse.setWarehouseThreshold(db, item.id, { place_id: holder, minimum: '26' }), {status:400});
  await warehouse.setWarehouseThreshold(db, item.id, { place_id: base, minimum: 76 });
  const balances = await stock();
  assert.equal(balances[base].quantity, '75.000');
  assert.equal(balances[base].shortage, 'purchase');
  assert.equal(balances[holder].quantity, '25.000');
  assert.equal(balances[holder].minimum, '0.000');
  assert.equal(balances[holder].shortage, null);
  await assert.rejects(movement({ type: 'adjustment', quantity: '-0.125', to_place_id: holder }), { status: 400 });
  await assert.rejects(movement({ type: 'return', quantity: '25.001', from_place_id: holder, to_place_id: base }), { status: 409 });
  await assert.rejects(movement({ type: 'receipt', quantity: '0.0001', to_place_id: base }), { status: 400 });
  await assert.rejects(movement({ type: 'receipt', quantity: '1', to_place_id: holder }), { status: 400 });
  const adjustment = await movement({ type: 'adjustment', quantity: '-0.125', to_place_id: holder, comment: '  Сверка  ' });
  assert.equal(adjustment.comment, 'Сверка');
  assert.equal((await stock())[holder].quantity, '24.875');
  const history = await warehouse.listWarehouseMovements(db, { place_id: holder, limit: 2 });
  assert.deepEqual(history.map(row => row.type), ['adjustment', 'return']);
  assert.equal(history[0].quantity, '-0.125');
}));

test('склад: закрытие объекта блокирует выдачу и позволяет вернуть остаток', async () => stockFixture(async ({ db, actor, object, base, holder, item, movement, stock, warehouse }) => {
  await movement({ type: 'receipt', quantity: 10, to_place_id: base });
  const issue = { type: 'issue', quantity: 3, from_place_id: base, to_place_id: holder, object_id: object.id };
  await movement(issue);
  assert.deepEqual((await warehouse.objectWarehouseSummary(db,object.id,true)).balances,[]);
  await db.prepare(`UPDATE work_objects SET stage='work_completed',production_snapshot='{}',production_version=version,
    released_at=?,release_origin='existing_assignment',completed_at=?,completed_by=?,closed_at=?,closed_by=? WHERE id=?`)
    .run(now, now, actor.id, now, actor.id, object.id);

  await assert.rejects(movement(issue), { status: 409 });
  const balances = await stock();
  assert.equal(balances[base].quantity, '7.000');
  assert.equal(balances[holder].quantity, '3.000');
  assert.deepEqual((await warehouse.objectWarehouseSummary(db,object.id,true)).consumptions,[]);
  assert.deepEqual((await warehouse.listWarehouseMovements(db)).map(row => row.type), ['issue', 'receipt']);

  await movement({ type: 'return', quantity: 3, from_place_id: holder, to_place_id: base });
  const afterReturn = await stock();
  assert.equal(afterReturn[base].quantity, '10.000');
  assert.equal(afterReturn[holder].quantity, '0.000');
}));

test('склад: конкурирующие выдачи не расходуют один и тот же остаток', async () => stockFixture(async ({ db, base, holder, movement, stock, warehouse }) => {
  await movement({ type: 'receipt', quantity: 100, to_place_id: base });
  const outgoing = { type: 'issue', quantity: 80, from_place_id: base, to_place_id: holder };
  const results = await Promise.allSettled([movement(outgoing), movement(outgoing)]);
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(result => result.status === 'rejected').reason.status, 409);
  assert.equal((await stock())[base].quantity, '20.000');
  assert.equal((await stock())[holder].quantity, '80.000');
  assert.deepEqual((await warehouse.listWarehouseMovements(db)).map(row => row.type), ['issue', 'receipt']);
}));

test('склад: повтор UUID возвращает прежнее движение и проверяет нормализованную команду', async () => stockFixture(async ({ db, base, movement, stock, warehouse }) => {
  const command = { command_id: randomUUID(), type: 'receipt', quantity: '007.100', to_place_id: base, comment: ' Приёмка ' };
  const retry = { ...command, command_id: command.command_id.toUpperCase(), quantity: 7.1, to_place_id: Number(base), comment: 'Приёмка' };
  const [first, second] = await Promise.all([movement(command), movement(retry)]);
  assert.deepEqual(first, second);
  await assert.rejects(movement({ ...command, quantity: 7.2 }), { status: 409 });
  assert.equal((await stock())[base].quantity, '7.100');
  assert.equal((await warehouse.listWarehouseMovements(db)).length, 1);
}));

test('журнал и история материала показывают остатки сразу после движения, сохраняя пропущенный снимок', async () => stockFixture(async ({
  db, base, holder, item, movement, warehouse,
}) => {
  await movement({type:'receipt',quantity:107,to_place_id:base});
  const first = await movement({type:'issue',quantity:2,from_place_id:base,to_place_id:holder});
  await movement({type:'issue',quantity:10,from_place_id:base,to_place_id:holder});
  await movement({type:'return',quantity:1,from_place_id:holder,to_place_id:base});

  const snapshots = rows => rows.map(({type,from_balance_after,to_balance_after}) => [type,from_balance_after,to_balance_after]);
  assert.deepEqual(snapshots(await warehouse.listWarehouseMovements(db)), [
    ['return','11.000','96.000'], ['issue','95.000','12.000'], ['issue','105.000','2.000'], ['receipt',null,'107.000'],
  ]);
  await db.prepare('DELETE FROM warehouse_movement_balances WHERE movement_id=? AND place_id=?').run(first.id,holder);
  const history = await warehouse.listWarehouseMovements(db, {item_id:item.id,place_id:holder,limit:3});
  assert.deepEqual(snapshots(history), [
    ['return','11.000','96.000'], ['issue','95.000','12.000'], ['issue','105.000',null],
  ]);
}));

test('повтор персональной выдачи возвращает остатки на момент выдачи и проверяет объект назначения', async () => stockFixture(async ({
  db, base, holder, employee, object, movement, warehouse,
}) => {
  await movement({type:'receipt',quantity:50,to_place_id:base});
  const command = {command_id:randomUUID(),type:'issue',quantity:50,from_place_id:base,to_place_id:holder,object_id:object.id};
  const issued = await movement(command);
  const result = await warehouse.listMovementBalances(db, issued);
  await movement({type:'return',quantity:8,from_place_id:holder,to_place_id:base});
  await db.prepare('UPDATE work_employees SET full_name=? WHERE id=?').run('Новое имя',employee.id);
  assert.deepEqual(await warehouse.listMovementBalances(db, await movement(command)),result);
  await assert.rejects(movement({...command,object_id:null}),{status:409});
}));

test('склад: первое назначение места техники сохраняет исполнителя и исходное место после перемещения', async () => stockFixture(async ({ db, actor, equipment, base, site, holder, warehouse }) => {
  await db.prepare('UPDATE work_equipment SET serial_number=? WHERE id=?').run('SERIAL-01', equipment.id);
  const assign = placeId => db.transaction(tx => warehouse.assignWarehouseEquipmentPlace(tx, actor, equipment.id, placeId));
  const first = await assign(base);
  await assert.rejects(assign(site), { status: 400 });
  const moved = await assign(holder);
  assert.equal(first.warehouse_place_id, base);
  assert.equal(moved.warehouse_place_id, holder);
  assert.equal(moved.warehouse_initial_place_id, base);
  assert.equal(moved.warehouse_location_set_by, actor.id);
  assert.equal(moved.warehouse_location_set_at, first.warehouse_location_set_at);
  assert.equal(moved.serial_number, 'SERIAL-01');
  assert.equal(moved.inventory_number, 'INV-01');
  assert.equal((await warehouse.listWarehouseEquipment(db))[0].place_name, 'Сотрудник');
  await assign(holder);
  const history = await warehouse.listWarehouseEquipmentMovements(db, { equipment_id: equipment.id });
  assert.deepEqual(history.map(({ from_place_id, to_place_id, actor_id }) => ({ from_place_id, to_place_id, actor_id })), [
    { from_place_id: base, to_place_id: holder, actor_id: actor.id },
    { from_place_id: null, to_place_id: base, actor_id: actor.id },
  ]);
}));

async function createReport(db, actor, object, { arrived = true } = {}) {
  const employee = await db.prepare('SELECT employee_id AS id FROM users WHERE id=?').get(actor.id);
  const assignment = await db.prepare(`INSERT INTO work_day_assignments(work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at)
    VALUES('2026-11-18',?,?,'Сотрудник','Синтетический объект','',43,132,100,?,?,?) RETURNING id`).get(employee.id, object.id, actor.id, now, now);
  if (arrived) await db.prepare(`INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at)
    VALUES(?,43,132,10,0,1,?)`).run(assignment.id, now);
  return db.prepare('INSERT INTO work_day_reports(assignment_id,submitted_at) VALUES(?,?) RETURNING id').get(assignment.id, now);
}

test('сводка связывает виды работ с машинами из отчёта и сохраняет старые строки без техники', async () => stockFixture(async ({
  db, actor, object, equipment, warehouse,
}) => {
  const report = await createReport(db, actor, object);
  const catalog = await db.prepare("SELECT id FROM work_catalog_items WHERE code='technical_round'").get();
  const addLine = (name, details) => db.prepare(`INSERT INTO work_report_items
    (report_id,catalog_item_id,work_name,purpose_name,shape,diameter_mm,thickness_mm,position,quantity,work_details,created_at)
    VALUES(?,?,?,'','round',75,180,'floor',1,?::jsonb,?)`).run(report.id,catalog.id,name,JSON.stringify(details),now);
  const registered = {equipment_id:equipment.id,equipment_name:'Установка на момент работ',equipment_serial:'СЕР-100'};
  await addLine('Сверление', registered);
  await addLine('Сверление', registered);
  await addLine('Расширение', {equipment_serial:'РУЧ-7'});
  await addLine('Расширение', registered);
  await addLine('Старая работа', {});

  const summary = await warehouse.objectWarehouseSummary(db,object.id,true,{includeWorkEquipment:true});
  const machine = {id:equipment.id,name:'Установка на момент работ',inventory_number:equipment.inventory_number,serial_number:'СЕР-100'};
  const manual = {id:null,name:'Машина по отчёту',inventory_number:null,serial_number:'РУЧ-7'};
  assert.deepEqual(summary.work_equipment, [
    {work_name:'Расширение',equipment:[manual,machine]},
    {work_name:'Сверление',equipment:[machine]},
    {work_name:'Старая работа',equipment:[]},
  ]);
  assert.deepEqual(summary.equipment, [
    {...manual,equipment_type:null}, {...machine,equipment_type:equipment.equipment_type},
  ]);
}));

test('из 50 выданных на первую площадку 8 списываются на фактическом объекте, у коллеги остаток сохраняется', async () => stockFixture(async ({
  db, base, holder, employee, object, actor, item, movement, warehouse,
}) => {
  const destination = await db.prepare("INSERT INTO work_objects(name,created_at,updated_at) VALUES('Назначение',?,?) RETURNING id").get(now,now);
  const coworker = await db.prepare(`INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at)
    VALUES('Другой сотрудник','warehouse.other@example.test','','1990-01-01','','','test',?,?,?) RETURNING id`).get(now,now,now);
  const colleaguePlace = (await warehouse.listWarehousePlaces(db)).find(p => p.employee_id===coworker.id);
  await movement({type:'receipt',quantity:60,to_place_id:base});
  await movement({type:'issue',quantity:50,from_place_id:base,to_place_id:holder,object_id:destination.id});
  await movement({type:'issue',quantity:10,from_place_id:base,to_place_id:colleaguePlace.id,object_id:destination.id});
  const report = await createReport(db,actor,object);
  const record = () => db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx,actor,report.id,[{item_id:item.id,quantity:8}]));
  assert.deepEqual(await record(),await record());
  const [mine] = await warehouse.listWarehouseItemsForEmployee(db,employee.id);
  const [other] = await warehouse.listWarehouseItemsForEmployee(db,coworker.id);
  assert.deepEqual([mine.quantity,other.quantity],['42.000','10.000']);
  const summary = await warehouse.objectWarehouseSummary(db,object.id,true);
  assert.deepEqual(summary.consumptions,[{item_id:item.id,name:item.name,unit:item.unit,quantity:'8.000'}]);
  assert.deepEqual((await warehouse.objectWarehouseSummary(db,destination.id,true)).consumptions,[]);
  const [entry] = await warehouse.listWarehouseReviews(db,{status:'posted'});
  assert.deepEqual([entry.object_id,entry.employee_id,entry.employee_name],[object.id,employee.id,'Сотрудник']);
}));

test('склад принимает точный повтор старого расхода без явки и запрещает любое новое списание', async () => stockFixture(async ({
  db, actor, object, item, warehouse, site,
}) => {
  const report = await createReport(db, actor, object, { arrived: false });
  const submit = () => db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx, actor, report.id, [{ item_id: item.id, quantity: 1 }]));
  await assert.rejects(submit, { status: 409 });
  const existing = await db.prepare(`INSERT INTO warehouse_report_consumptions(report_id,item_id,place_id,requested_quantity,available_quantity,
    status,reason,submitted_by,submitted_at) VALUES(?,?,?,1,0,'pending','Историческая запись',?,?) RETURNING *`).get(report.id, item.id, site, actor.id, now);
  assert.deepEqual(await submit(), [existing]);
  assert.equal((await warehouse.listWarehouseReviews(db))[0].work_date, '2026-11-18');
}));

test('один материал списывается в основном отчёте и в каждом дополнении, включая проведение расхождения', async () => stockFixture(async ({ db, actor, object, item, movement, stock, warehouse, base, holder }) => {
  const report = await createReport(db, actor, object);
  await movement({ type: 'receipt', quantity: 6, to_place_id: base });
  await movement({ type: 'issue', quantity: 3, from_place_id: base, to_place_id: holder });
  const submit = (quantity, additionId) => db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx, actor, report.id, [{ item_id: item.id, quantity }], additionId));
  const [original] = await submit(1);
  const addition = () => db.prepare(`INSERT INTO work_report_additions(report_id,command_id,payload,author_id,author_name,report_text,submitted_at)
    VALUES(?,?,'{}',?,'Сотрудник','','2026-11-18T03:00:00.000Z') RETURNING id`).get(report.id, randomUUID(), actor.id);
  const first = await addition();
  const second = await addition();
  const [posted] = await submit(1, first.id);
  const [pending] = await submit(3, second.id);
  assert.deepEqual([original.status, posted.status, pending.status], ['posted','posted','pending']);
  assert.equal(posted.submitted_at, '2026-11-18T03:00:00.000Z');
  assert.deepEqual(await submit(1, first.id), [posted]);
  await movement({ type: 'issue', quantity: 3, from_place_id: base, to_place_id: holder });
  await db.transaction(tx => warehouse.resolveWarehouseReview(tx, actor, pending.id, { action: 'post' }));
  assert.deepEqual(await db.prepare('SELECT addition_id,quantity FROM warehouse_movements WHERE report_id=? ORDER BY id').all(report.id), [
    { addition_id: null, quantity: '1.000' }, { addition_id: first.id, quantity: '1.000' }, { addition_id: second.id, quantity: '3.000' },
  ]);
  assert.equal((await stock())[holder].quantity, '1.000');
}));

test('склад сохраняет дату и название площадки выезда в журнале и очереди после переименования', async () => stockFixture(async ({
  db, actor, object, item, movement, warehouse, base, holder,
}) => {
  const legacy = await createReport(db, actor, object);
  const visit = await db.prepare(`INSERT INTO work_day_arrivals
    (employee_id,object_id,work_date,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,
      latitude,longitude,accuracy,distance_meters,within_radius,arrived_at)
    SELECT a.employee_id,a.object_id,a.work_date+1,a.employee_name,'Площадка при выезде',a.contractor_name,
      a.object_latitude,a.object_longitude,a.object_radius,43,132,10,0,1,?
    FROM work_day_reports p JOIN work_day_assignments a ON a.id=p.assignment_id WHERE p.id=? RETURNING id`).get(now, legacy.id);
  const report = await db.prepare('INSERT INTO work_day_reports(visit_id,submitted_at) VALUES(?,?) RETURNING id').get(visit.id, now);
  // Старый отчёт сохранил плановую дату, хотя саму отметку сотрудник сделал позже.
  await db.prepare(`UPDATE work_day_arrivals SET work_date='2026-11-20',arrived_at='2026-11-20T02:00:00Z'
    WHERE id=(SELECT visit_id FROM work_day_reports WHERE id=?)`).run(legacy.id);
  await movement({ type: 'receipt', quantity: 2, to_place_id: base });
  await movement({ type: 'issue', quantity: 2, from_place_id: base, to_place_id: holder });
  const use = (reportId, quantity) => db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx, actor, reportId, [{ item_id: item.id, quantity }]));
  await use(legacy.id, 1);
  await use(report.id, 1);
  await db.prepare("UPDATE work_objects SET name='Новое имя' WHERE id=?").run(object.id);
  const journal = (await warehouse.listWarehouseMovements(db)).filter(row => row.report_id);
  assert.deepEqual(journal.map(row => [row.report_id, row.work_date, row.object_name]), [
    [report.id, '2026-11-19', 'Площадка при выезде'], [legacy.id, '2026-11-18', 'Синтетический объект'],
  ]);
  const posted = await warehouse.listWarehouseReviews(db, { status: 'posted' });
  assert.deepEqual(posted.map(row => [row.report_id, row.work_date, row.object_name, row.object_id]), [
    [report.id, '2026-11-19', 'Площадка при выезде', object.id], [legacy.id, '2026-11-18', 'Синтетический объект', object.id],
  ]);
}));

test('склад: ручные операции читают и удерживают права до записи в своей транзакции', async () => stockFixture(async ({
  db, schema, actor, object, equipment, base, holder, item, warehouse,
}) => {
  const report = await createReport(db, actor, object);
  await db.prepare('INSERT INTO warehouse_balances(item_id,place_id) VALUES(?,?)').run(item.id,holder);
  const [review] = await db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx, actor, report.id, [{ item_id: item.id, quantity: 1 }]));
  await db.prepare("INSERT INTO user_permissions(user_id,permission) VALUES(?,'manage_warehouse')").run(actor.id);
  const token = randomUUID();
  await db.prepare("INSERT INTO work_sessions(token_hash,user_id,expires_at,created_at,session_kind) VALUES(?,?,?,?,'full')")
    .run(digestToken(token, 'maximum-session-v1'), actor.id, Date.now() + 60_000, now);

  await db.transaction(async tx => {
    await lockPermissionSnapshot(tx);
    await tx.exec(`CREATE TABLE test_permission_lock AS SELECT classid,objid,objsubid FROM pg_locks
      WHERE pid=pg_backend_pid() AND locktype='advisory' AND mode='ShareLock' AND granted`);
  });
  await db.exec(`CREATE TABLE test_warehouse_write (protected boolean NOT NULL);
    CREATE FUNCTION observe_warehouse_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO test_warehouse_write SELECT
        EXISTS(SELECT 1 FROM pg_locks JOIN test_permission_lock USING(classid,objid,objsubid)
          WHERE pid=pg_backend_pid() AND locktype='advisory' AND mode='ShareLock' AND granted)
        AND EXISTS(SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND relation='user_permissions'::regclass
          AND mode='AccessShareLock' AND granted);
      RETURN NULL;
    END $$`);
  for (const table of ['warehouse_items', 'warehouse_balances', 'warehouse_movements', 'work_equipment', 'warehouse_report_consumptions']) {
    await db.exec(`CREATE TRIGGER test_write AFTER INSERT OR UPDATE ON ${table} FOR EACH ROW EXECUTE FUNCTION observe_warehouse_write()`);
  }

  const app = await createWorkApp({ database, databaseSchema: schema });
  try {
    await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
    const root = `http://127.0.0.1:${app.server.address().port}/api/manager/warehouse/`;
    for (const [path, body, status, method = 'POST'] of [
      ['items', { name: 'Другой расходник', unit: 'шт' }, 201],
      ['receipts', { command_id: randomUUID(), item_id: item.id, quantity: 2 }, 201],
      [`items/${item.id}/thresholds`, { place_id: base, minimum: 1 }, 200, 'PUT'],
      ['movements', { command_id: randomUUID(), type: 'issue', item_id: item.id, from_place_id: base, to_place_id: holder, quantity: 1 }, 201],
      ['equipment/movements', { equipment_id: equipment.id, place_id: base, comment: 'Обнаружена на базе при сверке' }, 200],
      [`reviews/${review.id}`, { action: 'dismiss', comment: 'Учебная сверка' }, 200],
    ]) {
      await db.exec('TRUNCATE test_warehouse_write');
      const response = await fetch(root + path, {
        method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      assert.equal(response.status, status, path);
      const observed = await db.prepare('SELECT bool_and(protected) AS protected FROM test_warehouse_write').get();
      assert.equal(observed.protected, true, path);
    }
  } finally {
    await app.close();
  }
}));

test('склад: расход отчёта проводит обеспеченные позиции и сохраняет очередь по остальным', async () => stockFixture(async ({ db, actor, base, holder, employee, object, item, movement, stock, warehouse }) => {
  const report = await createReport(db, actor, object);
  const shortage = await warehouse.createWarehouseItem(db, { name: 'Дополнительный материал', unit: 'кг' });
  const untracked = await warehouse.createWarehouseItem(db, { name: 'Другой материал', unit: 'кг' });
  await movement({ type: 'receipt', quantity: 10, to_place_id: base });
  await movement({ type: 'issue', quantity: 6, from_place_id: base, to_place_id: holder });
  await db.prepare('INSERT INTO warehouse_balances(item_id,place_id) VALUES(?,?)').run(shortage.id,holder);
  const submit = consumables => db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx, actor, report.id, consumables));
  const consume = [{ item_id: item.id, quantity: 4 }, { item_id: shortage.id, quantity: 2 }];
  await assert.rejects(submit([...consume, { item_id: untracked.id, quantity: 1 }]), { status: 400 });
  const recorded = await submit(consume);
  assert.deepEqual(recorded.map(row => row.status), ['posted', 'pending']);
  assert.deepEqual(await submit([...consume].reverse()), recorded);
  assert.equal(recorded[1].requested_quantity, '2.000');
  assert.equal(recorded[1].available_quantity, '0.000');
  assert.match(recorded[1].reason, /остат/i);
  assert.equal((await stock())[holder].quantity, '2.000');
  const resolve = (id, resolution) => db.transaction(tx => warehouse.resolveWarehouseReview(tx, actor, id, resolution));
  await assert.rejects(resolve(recorded[1].id, { action: 'post' }), { status: 409 });
  await movement({ type: 'adjustment', item_id: shortage.id, quantity: '2', to_place_id: holder, comment: 'Сверка' });
  const outcomes = await Promise.allSettled([resolve(recorded[1].id, { action: 'post' }), resolve(recorded[1].id, { action: 'post' })]);
  assert.deepEqual(outcomes.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(outcomes.find(result => result.status === 'rejected').reason.status, 409);
  const last = outcomes.find(result => result.status === 'fulfilled').value;
  assert.equal(last.status, 'posted');
  assert.equal(last.available_quantity, '0.000');
  assert.equal(last.resolved_by, actor.id);
  assert.equal((await warehouse.listWarehouseReviews(db)).length, 0);
  assert.equal((await warehouse.listWarehouseMovements(db)).filter(row => row.report_id === report.id).length, 2);
  assert.equal((await warehouse.listWarehouseItemsForEmployee(db, employee.id)).find(row => row.id === shortage.id).quantity, '0.000');
  assert.deepEqual((await warehouse.listWarehouseItemsForEmployee(db, employee.id)).map(row => row.id).sort(), [item.id, shortage.id]);
}));

test('склад: превышение остатка в месте назначения откатывает выдачу целиком', async () => stockFixture(async ({ base, holder, movement, stock, warehouse, db }) => {
  await movement({ type: 'receipt', quantity: '2', to_place_id: base });
  await movement({ type: 'adjustment', quantity: '99999999999.998', to_place_id: holder, comment: 'Сверка' });
  await assert.rejects(movement({ type: 'issue', quantity: '0.002', from_place_id: base, to_place_id: holder }), { status: 409 });
  assert.equal((await stock())[base].quantity, '2.000');
  assert.equal((await stock())[holder].quantity, '99999999999.998');
  assert.deepEqual((await warehouse.listWarehouseMovements(db)).map(row => row.type), ['adjustment', 'receipt']);
}));
