import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { digestToken } from '../../src/server/access/security.mjs';
import * as warehouse from '../../src/server/logistics/warehouse.mjs';
import { setEmployeePermissions } from '../../src/server/access/access.mjs';
import { resolveHandoff } from '../../src/server/logistics/equipment-custody.mjs';
import * as supply from '../../src/server/logistics/supply.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) {
  throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');
}
const now = '2026-11-20T01:00:00.000Z';

async function fixture(run, legacy = false) {
  const schema = 'supply_' + randomBytes(8).toString('hex');
  const admin = new pg.Pool({ connectionString: database });
  const db = createPostgresDatabase(database, { searchPath: schema });
  await admin.query('CREATE SCHEMA ' + schema);
  try {
    if (legacy) {
      await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
      for (const migration of migrations.filter(row => row.version <= 19)) {
        await db.exec(migration.sql);
        await db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(migration.version, now);
      }
    } else {
      await migrateDatabase(db);
    }
    const user = login => db.prepare(`INSERT INTO users(login,password_hash,role,status,created_at)
      VALUES(?,'unused','employee','active',?) RETURNING id`).get(login, now);
    const manager = await user('supply.manager');
    async function staff(login, name, permission) {
      const account = await user(login);
      const employee = await db.prepare(`INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,
        privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES(?,?,
        '','2000-01-01','','','1',?,?,?) RETURNING id`).get(name, login + '@example.test', now, now, now);
      await db.prepare('UPDATE users SET employee_id=? WHERE id=?').run(employee.id, account.id);
      await db.prepare("INSERT INTO work_employee_access(employee_id,user_id,state,created_at,updated_at) VALUES(?,?,'active',?,?)")
        .run(employee.id, account.id, now, now);
      await db.prepare('INSERT INTO user_permissions VALUES(?,?)').run(account.id,permission);
      return { ...account, employee_id: employee.id };
    }
    const courier = await staff('supply.courier','Доставщик','employee_cabinet');
    const recipient = await staff('supply.recipient','Получатель','employee_cabinet');
    const keeper = await staff('supply.keeper','Ответственный склада','manage_warehouse');
    const { id: object } = await db.prepare("INSERT INTO work_objects(name,address,created_at,updated_at) VALUES('Объект','Адрес',?,?) RETURNING id").get(now, now);
    const { id: equipment } = await db.prepare(`INSERT INTO work_equipment(name,inventory_number,equipment_type,created_at,updated_at)
      VALUES('Станок','T-01','Станок',?,?) RETURNING id`).get(now, now);
    const places = await db.prepare('SELECT id,kind,object_id FROM warehouse_places').all();
    const base = places.find(row => row.kind === 'base').id;
    const site = places.find(row => row.object_id === object).id;
    const { id: item } = await warehouse.createWarehouseItem(db, { name: 'Анкеры', unit: 'шт' });
    if (legacy) {
      // Seed the historical ledger with columns that already existed at v19.
      await db.prepare("INSERT INTO warehouse_movements(command_id,type,item_id,quantity,to_place_id,comment,actor_id,created_at) VALUES(?,'receipt',?,100,?,'',?,?)")
        .run(randomUUID(), item, base, manager.id, now);
      await db.prepare('UPDATE warehouse_balances SET quantity=100 WHERE item_id=? AND place_id=?').run(item, base);
      await db.prepare(`UPDATE work_equipment SET warehouse_place_id=?,warehouse_initial_place_id=?,
        warehouse_location_set_by=?,warehouse_location_set_at=? WHERE id=?`).run(base, base, manager.id, now, equipment);
      await db.prepare('INSERT INTO warehouse_equipment_movements(equipment_id,to_place_id,actor_id,created_at) VALUES(?,?,?,?)')
        .run(equipment, base, manager.id, now);
    } else {
      await db.transaction(tx => warehouse.recordWarehouseMovement(tx, manager, {
        command_id: randomUUID(), type: 'receipt', item_id: item, quantity: 100, to_place_id: base,
      }));
      await db.transaction(tx => warehouse.assignWarehouseEquipmentPlace(tx, manager, equipment, base));
    }
    const call = (name, actor, ...args) => db.transaction(tx => supply[name](tx, actor, ...args));
    const create = (lines, extra = {}) => call('createSupplyRequest', manager, object, { command_id: randomUUID(), due_at: now, warehouse_assignee_id:keeper.id, recipient_employee_id:recipient.employee_id, lines, ...extra });
    const dispatch = (request, lines, extra = {}) => call('dispatchSupply', manager, request.id, {
      command_id: randomUUID(), courier_user_id: courier.id, lines, ...extra,
    });
    const dispatchLine = (line, quantity) => ({ request_line_id: line.id, quantity });
    const settle = (method, shipment, lines, extra = {}) => call(method, method === 'deliverSupply' ? courier : manager,
      shipment.id, { command_id: randomUUID(), lines, ...extra });
    const stock = async () => {
      const balances = await warehouse.listWarehouseBalances(db, {});
      const transit = await db.prepare('SELECT COALESCE(SUM(in_transit),0) AS value FROM supply_line_totals WHERE item_id=?').get(item);
      return [Number(balances.find(row => row.place_id === base)?.quantity ?? 0), Number(transit.value),
        Number(balances.find(row => row.employee_id === recipient.employee_id)?.quantity ?? 0)];
    };
    await run({ schema, db, manager, courier, keeper, recipient, object, equipment, item, base, site, call, create, dispatch, dispatchLine, settle, stock });
  } finally {
    await db.close();
    try { await admin.query('DROP SCHEMA ' + schema + ' CASCADE'); } finally { await admin.end(); }
  }
}

async function accept(ctx,shipmentLineId) {
  const handoff = await ctx.db.prepare("SELECT id FROM equipment_handoffs WHERE shipment_line_id=? AND status='pending'").get(shipmentLineId);
  return ctx.db.transaction(tx => resolveHandoff(tx,ctx.recipient,handoff.id,{decision:'accepted'}));
}

test('личная доставка двум сотрудникам одного объекта с одним доставщиком', async () => fixture(async ctx => {
  const { db, manager, courier, keeper, create, item, call, dispatch, dispatchLine, settle } = ctx;
  await assert.rejects(create([{item_id:item,quantity:10}], {recipient_employee_id:null}), {status:400});
  await assert.rejects(create([{item_id:item,quantity:10}], {recipient_employee_id:'999999999'}), {status:409});
  const requests = await Promise.all([keeper, courier].map(person => create([{item_id:item,quantity:10}], {
    recipient_employee_id:person.employee_id,
  })));
  const shipments = [];
  for (const request of requests) {
    await call('takeSupplyRequest',manager,request.id);
    shipments.push(await dispatch(request,[dispatchLine(request.lines[0],10)]));
  }
  const [first,second] = shipments;
  const partial = {command_id:randomUUID(),lines:[{shipment_line_id:first.lines[0].id,quantity:4}]};
  await assert.rejects(call('deliverSupply',manager,first.id,partial),{status:403});
  const [completed,replay] = await Promise.all([1,2].map(() => call('deliverSupply',courier,first.id,partial)));
  assert.deepEqual(completed,replay);
  await settle('returnSupply',first,[{shipment_line_id:first.lines[0].id,quantity:6}],{reason:'Отмена остатка'});
  await settle('deliverSupply',second,[{shipment_line_id:second.lines[0].id,quantity:10}]);
  const rows = await supply.listSupplyRequests(db,{warehouse:true});
  assert.deepEqual(rows.map(row => [row.recipient_name,row.lines[0].quantity,row.recipient_kit[0].quantity]),[
    ['Доставщик','10.000','10.000'],['Ответственный склада','10.000','4.000'],
  ]);
  assert.equal(rows[1].lines[0].returned,'6.000');
  assert.equal(rows[1].recipient_kit[0].item_id,item);
  assert.equal((await db.prepare("SELECT count(*)::int AS n FROM warehouse_movements WHERE type='supply_delivery' AND object_id=?").get(ctx.object)).n,2);
  assert.equal(Object.hasOwn((await supply.listSupplyRequests(db,{objectId:ctx.object}))[0],'recipient_kit'),false);
}));

test('ответственный курьер держит технику после отказа до повторной приёмки или возврата', async () => fixture(async ctx => {
  const { db, create, dispatch, dispatchLine, equipment, item, call, manager, courier, recipient, settle } = ctx;
  const request = await create([{equipment_id:equipment}]);
  const carrierRequest = await create([{item_id:item,quantity:1}],{recipient_employee_id:courier.employee_id});
  await call('takeSupplyRequest',manager,request.id);
  const shipment = await dispatch(request,[dispatchLine(request.lines[0],1)]);
  const line = shipment.lines[0];
  const lines = [{shipment_line_id:line.id,quantity:1}];
  const mark = {command_id:randomUUID()};
  const first = await settle('deliverSupply',shipment,lines,mark);
  const key = first.lines[0].pending_transfer_id;
  const resolve = (id,person,decision) => db.transaction(tx => resolveHandoff(tx,person,id,{decision}));
  await assert.rejects(resolve(key,courier,'accepted'),{status:403});
  await resolve(key,recipient,'refused');
  assert.deepEqual(await settle('deliverSupply',shipment,lines,mark),first);
  const rows = await supply.listSupplyRequests(db,{warehouse:true});
  assert.deepEqual(rows.find(row => row.id === carrierRequest.id).recipient_kit.map(r => r.inventory_number),['T-01']);
  assert.deepEqual(rows.find(row => row.id === request.id).recipient_kit,[]);
  assert.equal(rows.find(row => row.id === request.id).shipments[0].lines[0].handoffs[0].status,'refused');
  const second = await settle('deliverSupply',shipment,lines);
  assert.notEqual(second.lines[0].pending_transfer_id,key);
  await settle('returnSupply',shipment,lines,{reason:'Вернули после отказа'});
  await assert.rejects(resolve(second.lines[0].pending_transfer_id,recipient,'accepted'),{status:409});
  const [unit] = await warehouse.listWarehouseEquipment(db);
  assert.equal(unit.place_name,'База');
  assert.equal(unit.holder_employee_id,null);
  assert.deepEqual((await supply.listEmployeeSupplyShipments(db,courier.id))[0].lines[0].handoffs.map(r=>r.status),['refused','cancelled']);
}));

test('приёмка и возврат одной техники из двух вкладок оставляют одну завершённую операцию', async () => fixture(async ctx => {
  const request = await ctx.create([{equipment_id:ctx.equipment}]);
  await ctx.call('takeSupplyRequest',ctx.manager,request.id);
  const shipment = await ctx.dispatch(request,[ctx.dispatchLine(request.lines[0],1)]);
  const lines = [{shipment_line_id:shipment.lines[0].id,quantity:1}];
  const offered = await ctx.settle('deliverSupply',shipment,lines);
  const handoffId = offered.lines[0].pending_transfer_id;
  const outcomes = await Promise.allSettled([
    ctx.db.transaction(tx => resolveHandoff(tx,ctx.recipient,handoffId,{decision:'accepted'})),
    ctx.settle('returnSupply',shipment,lines,{reason:'Возвращено складом'}),
  ]);
  assert.deepEqual(outcomes.map(outcome => outcome.status).sort(),['fulfilled','rejected']);
  assert.equal(outcomes.find(outcome => outcome.status==='rejected').reason.status,409);
  const [unit] = await warehouse.listWarehouseEquipment(ctx.db);
  const accepted = outcomes[0].status === 'fulfilled';
  assert.equal(unit.place_name,accepted ? 'Получатель' : 'База');
  const [stored] = await supply.listSupplyRequests(ctx.db,{warehouse:true});
  assert.equal(stored.lines[0].in_transit,'0.000');
  assert.equal(stored.lines[0].delivered,accepted ? '1.000' : '0.000');
  assert.equal(stored.lines[0].returned,accepted ? '0.000' : '1.000');
  assert.equal(stored.shipments[0].lines[0].handoffs[0].status,accepted ? 'accepted' : 'cancelled');
}));

test('новая привязка учётной записи перевозчика сохраняет отправку за исходной кадровой карточкой', async () => fixture(async ctx => {
  const request = await ctx.create([{item_id:ctx.item,quantity:1}]);
  await ctx.call('takeSupplyRequest',ctx.manager,request.id);
  const shipment = await ctx.dispatch(request,[ctx.dispatchLine(request.lines[0],1)]);
  await ctx.db.prepare('UPDATE users SET employee_id=NULL WHERE id=?').run(ctx.courier.id);
  assert.deepEqual(await supply.listEmployeeSupplyShipments(ctx.db,ctx.courier.id),[]);
  await assert.rejects(supply.requireSupplyShipmentOwner(ctx.db,shipment.id,ctx.courier.id),{status:404});
}));

// Observe the actual PostgreSQL wait without relying on either connection's start-up time.
async function attemptDispatch(db, manager, request, courier) {
  const started = Promise.withResolvers();
  const result = db.transaction(async tx => {
    const { pid } = await tx.prepare('SELECT pg_backend_pid() AS pid').get();
    started.resolve(pid);
    return supply.dispatchSupply(tx, manager, request.id, {
      command_id: randomUUID(), courier_user_id: courier.id,
      lines: [{ request_line_id: request.lines[0].id, quantity: 1 }],
    });
  }).then(value => ({ value }), error => ({ error }));
  return { pid: await started.promise, result };
}

async function waitForBlockOrCompletion(db, holder, attempt) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = await Promise.race([attempt.result, db.prepare('SELECT ?=ANY(pg_blocking_pids(?)) AS blocked').get(holder, attempt.pid)]);
    if (state.blocked || !Object.hasOwn(state, 'blocked')) return;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail('Конкурирующая отправка не завершилась и не дождалась удерживаемой блокировки.');
}

test('снабжение: отправка дожидается начатого изменения доступа и проверяет отозванное право доставщика', async () => fixture(async ctx => {
  const { db, manager, courier, create, item, call, stock } = ctx;
  const req = await create([{ item_id: item, quantity: 1 }]);
  await call('takeSupplyRequest', manager, req.id);
  await db.prepare("INSERT INTO user_permissions VALUES(?,'manage_access')").run(manager.id);
  const { employee_id } = await db.prepare('SELECT employee_id FROM users WHERE id=?').get(courier.id);
  let attempt;
  await db.transaction(async tx => {
    const { pid } = await tx.prepare('SELECT pg_backend_pid() AS pid,pg_advisory_xact_lock(742513901)').get();
    attempt = await attemptDispatch(db, manager, req, courier);
    await waitForBlockOrCompletion(db, pid, attempt);
    // Run the existing permission writer on this already-open transaction.
    await setEmployeePermissions({ transaction: action => action(tx) }, manager.id, employee_id, []);
  });
  const outcome = await attempt.result;
  assert.equal(outcome.error?.status, 409);
  assert.deepEqual(await stock(), [100, 0, 0]);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM supply_shipments').get()).count, 0);
}));

test('снабжение: отправка, дожидавшаяся взятия заявки, датируется после взятия', async () => fixture(async ctx => {
  const { db, manager, courier, create, item } = ctx;
  const req = await create([{ item_id: item, quantity: 1 }]);
  let attempt;
  const taken = await db.transaction(async tx => {
    const { pid } = await tx.prepare('SELECT pg_backend_pid() AS pid FROM supply_requests WHERE id=? FOR NO KEY UPDATE').get(req.id);
    attempt = await attemptDispatch(db, manager, req, courier);
    await waitForBlockOrCompletion(db, pid, attempt);
    // The history clock stores milliseconds. Advance past the observed wait before taking.
    await new Promise(resolve => setTimeout(resolve, 2));
    return supply.takeSupplyRequest(tx, manager, req.id);
  });
  const { value: shipment, error } = await attempt.result;
  assert.ifError(error);
  assert.ok(shipment.dispatched_at >= taken.taken_at, `Отправка ${shipment.dispatched_at} предшествует взятию ${taken.taken_at}`);
  const movement = (await warehouse.listWarehouseMovements(db))[0];
  assert.equal(movement.created_at, shipment.dispatched_at);
}));

test('снабжение: обновление с 19 сохраняет складскую историю и остатки', async () => fixture(async ({ db }) => {
  const history = db.prepare('SELECT id,command_id,type,item_id,quantity,actor_id FROM warehouse_movements ORDER BY id');
  const previous = await history.all();
  const equipment = db.prepare('SELECT id,equipment_id,from_place_id,to_place_id,actor_id FROM warehouse_equipment_movements ORDER BY id');
  const placements = await equipment.all();
  await migrateDatabase(db);
  await migrateDatabase(db);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM schema_migrations WHERE version=20').get()).count, 1);
  assert.deepEqual(await history.all(), previous);
  assert.deepEqual(await equipment.all(), placements);
  assert.equal((await warehouse.listWarehouseBalances(db))[0].quantity, '100.000');
  assert.equal((await warehouse.listWarehouseEquipment(db))[0].place_name, 'База');
}, true));

test('снабжение: прежняя заявка и повтор прежней команды сохраняются при миграции без назначения', async () => fixture(async ctx => {
  const { db, manager, object, item, keeper, call } = ctx;
  await db.exec(migrations.find(m => m.version === 20).sql);
  await db.prepare('INSERT INTO schema_migrations VALUES(20,?)').run(now);
  const original = await db.prepare('INSERT INTO supply_requests(object_id,created_by,due_at,created_at) VALUES(?,?,?,?) RETURNING *')
    .get(object,manager.id,now,now);
  const line = await db.prepare('INSERT INTO supply_request_lines(request_id,item_id,quantity) VALUES(?,?,1) RETURNING *').get(original.id,item);
  const shipment = await db.prepare('INSERT INTO supply_shipments(request_id,courier_user_id,dispatched_by,dispatched_at) VALUES(?,?,?,?) RETURNING *')
    .get(original.id,ctx.courier.id,manager.id,now);
  const sent = await db.prepare('INSERT INTO supply_shipment_lines(shipment_id,request_line_id,quantity) VALUES(?,?,1) RETURNING id').get(shipment.id,line.id);
  shipment.lines=[sent];
  const result = {...original,lines:[line]};
  const input = {command_id:randomUUID(),due_at:now,lines:[{item_id:item,quantity:1}]};
  const payload = {object:String(object),due:now,lines:[{item_id:String(item),quantity:'1.000'}]};
  await db.prepare("INSERT INTO supply_commands VALUES(?,'create',?,?::jsonb,?::jsonb,?)")
    .run(input.command_id,manager.id,JSON.stringify(payload),JSON.stringify(result),now);
  await migrateDatabase(db);
  assert.deepEqual(await call('createSupplyRequest',manager,object,input),result);
  await assert.rejects(call('createSupplyRequest',manager,object,{...input,warehouse_assignee_id:keeper.id}),{status:409});
  const [row] = await supply.listSupplyRequests(db,{warehouse:true});
  assert.equal(row.id,original.id);
  assert.equal(row.warehouse_assignee_id,null);
  assert.equal(row.warehouse_assignee_name,null);
  assert.equal(row.recipient_employee_id,null);
  assert.equal(row.recipient_name,null);
  await call('takeSupplyRequest',manager,original.id);
  await assert.rejects(ctx.dispatch(original,[ctx.dispatchLine(line,1)]), /получател/i);
  await ctx.settle('deliverSupply',shipment,[{shipment_line_id:shipment.lines[0].id,quantity:0.5}]);
  await ctx.settle('returnSupply',shipment,[{shipment_line_id:shipment.lines[0].id,quantity:0.5}],{reason:'Возврат остатка'});
  assert.equal((await warehouse.listWarehouseItemsForObject(db,object))[0].quantity,'0.500');
  assert.deepEqual(await warehouse.listWarehouseItemsForEmployee(db,ctx.recipient.employee_id),[]);
}, true));

test('снабжение: смешанный план сохраняет автора и срок, первое открытие и взятие', async () => fixture(async ctx => {
  const { create, call, item, equipment, manager, courier } = ctx;
  const lines = [{ item_id: item, quantity: '30' }, { equipment_id: equipment }];
  const command_id = randomUUID();
  const first = await create(lines, { command_id });
  const retry = await create([{ item_id: item, quantity: '30.000' }, lines[1]], { command_id: command_id.toUpperCase() });
  assert.deepEqual(first, retry);
  assert.equal(first.created_by, manager.id);
  assert.equal(first.due_at, now);
  assert.deepEqual(first.lines.map(row => row.quantity).sort(), ['1.000', '30.000']);
  await assert.rejects(create([lines[1]], { command_id }), { status: 409 });
  const opened = await call('markSupplyOpened', manager, first.id);
  const twice = await call('markSupplyOpened', courier, first.id);
  assert.equal(twice.opened_by, manager.id);
  assert.ok(opened.opened_at);
  assert.equal(twice.opened_at, opened.opened_at);
  const taken = await call('takeSupplyRequest', courier, first.id);
  const again = await call('takeSupplyRequest', manager, first.id);
  assert.equal(again.taken_by, courier.id);
  assert.ok(taken.taken_at);
  assert.equal(again.taken_at, taken.taken_at);
  await assert.rejects(create([{ item_id: item, quantity: '1.0001' }]), { status: 400 });
  await assert.rejects(create([{ equipment_id: equipment, quantity: '0.5' }]), { status: 400 });
  await assert.rejects(create([lines[0], lines[0]]), { status: 400 });
  await assert.rejects(create(lines, { command_id: 'invalid' }), { status: 400 });
}));

test('снабжение: частичная доставка, возврат и довоз проводят только фактическое количество', async () => fixture(async ctx => {
  const { db, call, manager, courier, object, item, equipment, base, create, dispatch, dispatchLine, settle, stock } = ctx;
  const req = await create([{ item_id: item, quantity: 30 }, { equipment_id: equipment }]);
  await call('takeSupplyRequest', manager, req.id);
  const requested = req.lines.find(row => row.item_id);
  const first = await dispatch(req, req.lines.map(row => dispatchLine(row, row.quantity)));
  const material = first.lines.find(row => row.request_line_id === requested.id).id;
  const unit = first.lines.find(row => row.request_line_id !== requested.id).id;
  assert.deepEqual(await stock(), [70, 30, 0]);
  assert.deepEqual(await warehouse.listWarehouseItemsForObject(db, object), []);
  assert.deepEqual((await warehouse.objectWarehouseSummary(db, object, true)).equipment, []);
  assert.equal((await warehouse.listWarehouseEquipment(db))[0].place_name, 'В пути');
  assert.equal((await warehouse.listWarehouseEquipment(db))[0].warehouse_place_id, null);
  await assert.rejects(db.transaction(tx => warehouse.assignWarehouseEquipmentPlace(tx, manager, equipment, base)), { status: 409 });
  const deliver = { command_id: randomUUID(), lines: [{ shipment_line_id: material, quantity: 20 }, { shipment_line_id: unit, quantity: 1 }] };
  await assert.rejects(call('deliverSupply', manager, first.id, deliver), { status: 403 });
  const delivered = await call('deliverSupply', courier, first.id, deliver);
  assert.deepEqual(await call('deliverSupply', courier, first.id, deliver), delivered);
  await assert.rejects(call('deliverSupply', courier, first.id, { ...deliver, lines: [{ shipment_line_id: material, quantity: 1 }] }), { status: 409 });
  assert.deepEqual(await stock(), [70, 10, 20]);
  const totals = () => db.prepare('SELECT quantity,dispatched,delivered,returned,in_transit,to_dispatch FROM supply_line_totals WHERE id=?').get(requested.id);
  assert.deepEqual(await totals(), {
    quantity: '30.000', dispatched: '30.000', delivered: '20.000', returned: '0.000', in_transit: '10.000', to_dispatch: '0.000',
  });
  assert.deepEqual(await warehouse.listWarehouseItemsForObject(db, object),[]);
  assert.deepEqual((await warehouse.objectWarehouseSummary(db, object, true)).equipment,[]);
  const awaiting = (await supply.listEmployeeSupplyShipments(db,courier.id))[0].lines.find(line => line.id === unit);
  assert.equal(awaiting.handoffs.at(-1).status,'pending');
  assert.equal(awaiting.delivered,'0.000');
  await assert.rejects(call('deliverSupply', courier, first.id, {command_id:randomUUID(),lines:[{shipment_line_id:unit,quantity:1}]}),{status:409});
  await accept(ctx,unit);
  const remainder = [{ shipment_line_id: material, quantity: 10 }];
  await assert.rejects(settle('returnSupply', first, remainder), { status: 400 });
  await settle('returnSupply', first, remainder, { reason: 'Вернули на базу' });
  assert.deepEqual(await stock(), [80, 0, 20]);
  assert.deepEqual(await totals(), {
    quantity: '30.000', dispatched: '30.000', delivered: '20.000', returned: '10.000', in_transit: '0.000', to_dispatch: '10.000',
  });
  const second = await dispatch(req, [dispatchLine(requested, 10)]);
  await settle('deliverSupply', second, [{ shipment_line_id: second.lines[0].id, quantity: 10 }]);
  assert.deepEqual(await stock(), [70, 0, 30]);
  assert.equal((await db.prepare('SELECT status FROM supply_requests WHERE id=?').get(req.id)).status, 'completed');
  assert.deepEqual((await warehouse.listWarehouseMovements(db)).map(row => row.type), [
    'supply_delivery', 'supply_dispatch', 'supply_return', 'supply_delivery', 'supply_dispatch', 'receipt',
  ]);
  assert.deepEqual((await warehouse.listWarehouseEquipmentMovements(db)).map(row => [row.from_place_name, row.to_place_name]), [
    ['В пути', 'Получатель'], ['База', 'В пути'], [null, 'База'],
  ]);
}));

test('снабжение: одна единица может выйти только в одной конкурентной смешанной отправке', async () => fixture(async ctx => {
  const { create, item, equipment, dispatch, dispatchLine, stock, call, manager, db, base } = ctx;
  const requests = await Promise.all([1, 2].map(() => create([{ item_id: item, quantity: 5 }, { equipment_id: equipment }])));
  for (const req of requests) await call('takeSupplyRequest', manager, req.id);
  const results = await Promise.allSettled(requests.map(req => dispatch(req, req.lines.map(line => dispatchLine(line, line.quantity)))));
  assert.deepEqual(results.map(row => row.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(row => row.status === 'rejected').reason.status, 409);
  assert.deepEqual(await stock(), [95, 5, 0]);
  assert.equal((await db.prepare('SELECT COUNT(*)::int AS count FROM supply_shipments').get()).count, 1);
  await assert.rejects(db.transaction(tx => warehouse.assignWarehouseEquipmentPlace(tx, manager, equipment, base)), { status: 409 });
}));

test('снабжение: после закрытия объекта разрешается урегулировать транзит и закрыть остаток с причиной', async () => fixture(async ctx => {
  const { db, create, item, equipment, dispatch, dispatchLine, call, settle, manager, courier, object, stock } = ctx;
  const req = await create([{ item_id: item, quantity: 30 }, { equipment_id: equipment }]);
  await call('takeSupplyRequest', manager, req.id);
  const line = req.lines.find(row => row.item_id);
  const send = req.lines.map(row => dispatchLine(row, row.item_id ? 15 : 1));
  const command_id = randomUUID();
  const [shipment, replay] = await Promise.all([dispatch(req, send, { command_id }), dispatch(req, send, { command_id })]);
  assert.deepEqual(shipment, replay);
  const close = { command_id: randomUUID(), reason: 'Потребность снята' };
  await assert.rejects(call('closeSupplyRequest', manager, object, req.id, close), { status: 409 });
  await db.prepare(`UPDATE work_objects SET stage='work_completed',production_snapshot='{}',production_version=version,
    released_at=?,release_origin='existing_assignment',completed_at=?,completed_by=?,closed_at=?,closed_by=? WHERE id=?`)
    .run(now, now, manager.id, now, manager.id, object);
  await assert.rejects(dispatch(req, [dispatchLine(line, 1)]), { status: 409 });
  await assert.rejects(create([{ item_id: item, quantity: 1 }]), { status: 409 });
  assert.deepEqual(shipment, await dispatch(req, send, { command_id }));
  const unit = shipment.lines.find(row => row.request_line_id !== line.id);
  await settle('returnSupply', shipment, [{ shipment_line_id: unit.id, quantity: 1 }], { reason: 'Физический возврат' });
  assert.equal((await warehouse.listWarehouseEquipment(db))[0].place_name, 'База');
  const material = shipment.lines.find(row => row.request_line_id === line.id);
  await settle('deliverSupply', shipment, [{ shipment_line_id: material.id, quantity: 5 }]);
  const settlement = [{ shipment_line_id: material.id, quantity: 10 }];
  const results = await Promise.allSettled([settle('deliverSupply', shipment, settlement), settle('returnSupply', shipment, settlement, { reason: 'Возврат' })]);
  assert.deepEqual(results.map(row => row.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(results.find(row => row.status === 'rejected').reason.status, 409);
  assert.deepEqual(await stock(), results[0].status === 'fulfilled' ? [85, 0, 15] : [95, 0, 5]);
  await assert.rejects(call('closeSupplyRequest', manager, object, req.id, { command_id: randomUUID() }), { status: 400 });
  const closed = await call('closeSupplyRequest', manager, object, req.id, close);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.close_reason, close.reason);
  assert.equal(closed.closed_by, manager.id);
  assert.deepEqual(closed, await call('closeSupplyRequest', manager, object, req.id, close));
  await assert.rejects(call('closeSupplyRequest', courier, object, req.id, close), { status: 409 });
}));

async function httpFixture(run) {
  await fixture(async ctx => {
    const app = await createWorkApp({ database, databaseSchema: ctx.schema });
    try {
      await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
      const origin = 'http://127.0.0.1:' + app.server.address().port;
      const session = async (user, permissions) => {
        if (permissions) {
          await ctx.db.prepare('INSERT INTO user_permissions(user_id,permission) SELECT ?,unnest(?::text[])').run(user.id, permissions);
        }
        const token = randomUUID();
        await ctx.db.prepare("INSERT INTO work_sessions(token_hash,user_id,expires_at,created_at,session_kind) VALUES(?,?,?,?,'full')")
          .run(digestToken(token, 'maximum-session-v1'), user.id, Date.now() + 60_000, now);
        return async (path, body, method = body === undefined ? 'GET' : 'POST') => {
          const response = await fetch(origin + '/api' + path, {
            method,
            headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
          });
          return { status: response.status, data: await response.json() };
        };
      };
      const employee = async (login, name, permissions, state = 'active') => {
        const e = await ctx.db.prepare(`INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,
          privacy_policy_version,privacy_confirmed_at,created_at,updated_at) VALUES(?,?,'private-phone','2000-01-01','','','1',?,?,?)
          RETURNING id`).get(name, login + '@example.test', now, now, now);
        const u = await ctx.db.prepare(`INSERT INTO users(login,password_hash,role,status,employee_id,created_at)
          VALUES(?,'unused','employee','active',?,?) RETURNING id`).get(login, e.id, now);
        await ctx.db.prepare('INSERT INTO work_employee_access(employee_id,user_id,state,created_at,updated_at) VALUES(?,?,?,?,?)')
          .run(e.id, u.id, state, now, now);
        return { ...u, employeeId: e.id, request: await session(u, permissions) };
      };
      await ctx.db.prepare("UPDATE work_objects SET contact_name='private-contact',contact_phone='+79991234567',price_details='private-price',official_name='private-contract' WHERE id=?")
        .run(ctx.object);
      await ctx.db.prepare("UPDATE work_equipment SET serial_number='SER-01' WHERE id=?").run(ctx.equipment);
      await run({ ...ctx, session, employee,
        objectPath: '/manager/objects/' + ctx.object + '/supply-requests',
        warehousePath: '/manager/warehouse/supply-requests',
        catalogPath: '/manager/warehouse/supply-catalog',
        employeePath: '/employee/supply-shipments',
      });
    } finally {
      await app.close();
    }
  });
}

test('снабжение HTTP: миграция 20 разрешает новое право без автоматической выдачи', async () => fixture(async ({ db, manager }) => {
  const grant = () => db.prepare("INSERT INTO user_permissions VALUES(?,'manage_supply_requests')").run(manager.id);
  await assert.rejects(grant(), { code: '23514' });
  await migrateDatabase(db);
  assert.deepEqual(await db.prepare('SELECT permission FROM user_permissions WHERE user_id=?').all(manager.id), []);
  await grant();
}, true));

test('снабжение HTTP: организатор получает ограниченный каталог и работает в контуре объекта', async () => httpFixture(async ctx => {
  const organizer = await ctx.employee('organizer', 'Организатор', ['view_objects', 'manage_supply_requests']);
  const onlyObjects = await ctx.employee('objects', 'Наблюдатель объекта', ['view_objects']);
  const invalidRights = await ctx.employee('invalid-rights', 'Неполные права', ['manage_supply_requests']);
  const admin = await ctx.session(ctx.manager, ['manage_access']);
  const path = '/manager/settings/access/' + organizer.employeeId;
  assert.equal((await admin(path, { permissions: ['manage_supply_requests'] }, 'PUT')).status, 400);
  assert.equal((await admin(path, { permissions: ['view_objects', 'manage_supply_requests'] }, 'PUT')).status, 200);
  const catalog = await organizer.request(ctx.catalogPath);
  const {recipients,...assets} = catalog.data;
  assert.deepEqual(recipients.map(row => row.name).sort(),['Получатель','Доставщик','Наблюдатель объекта','Неполные права','Организатор','Ответственный склада'].sort());
  assert.ok(recipients.every(row => Object.keys(row).sort().join(',') === 'id,name'));
  assert.deepEqual({status:catalog.status,data:assets}, { status: 200, data: {
    warehouse_assignees: [{ id: ctx.keeper.id, name: 'Ответственный склада' }],
    items: [{ id: ctx.item, name: 'Анкеры', unit: 'шт' }],
    equipment: [{ id: ctx.equipment, name: 'Станок', inventory_number: 'T-01', serial_number: 'SER-01', equipment_type: 'Станок' }],
  } });
  assert.equal((await organizer.request(ctx.warehousePath)).status, 403);
  assert.equal((await invalidRights.request(ctx.catalogPath)).status, 403);
  assert.equal((await invalidRights.request(ctx.objectPath)).status, 403);
  assert.equal((await onlyObjects.request(ctx.objectPath)).status, 403);
  assert.equal((await organizer.request('/manager/objects/999999999/supply-requests')).status, 404);
  const order = { command_id: randomUUID(), due_at: now, warehouse_assignee_id:ctx.keeper.id, recipient_employee_id:ctx.recipient.employee_id, lines: [{ item_id: ctx.item, quantity: 30 }, { equipment_id: ctx.equipment }] };
  assert.equal((await organizer.request(ctx.objectPath,{...order,warehouse_assignee_id:undefined})).status,400);
  assert.equal((await organizer.request(ctx.objectPath,{...order,warehouse_assignee_id:ctx.courier.id})).status,409);
  const created = await organizer.request(ctx.objectPath, order);
  assert.equal(created.status, 201);
  assert.deepEqual(await organizer.request(ctx.objectPath, order), created);
  const { data: { requests: [request] } } = await organizer.request(ctx.objectPath);
  assert.equal(request.id, created.data.request.id);
  assert.deepEqual(request.object, { id: ctx.object, name: 'Объект', closed_at: null });
  assert.equal(request.created_by_name, 'Организатор');
  assert.equal(String(request.warehouse_assignee_id), String(ctx.keeper.id));
  assert.equal(request.warehouse_assignee_name, 'Ответственный склада');
  assert.equal((await organizer.request(ctx.objectPath,{...order,warehouse_assignee_id:ctx.courier.id})).status,409);
  await ctx.db.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='manage_warehouse'").run(ctx.keeper.id);
  assert.deepEqual((await organizer.request(ctx.catalogPath)).data.warehouse_assignees,[]);
  assert.deepEqual(await organizer.request(ctx.objectPath, order), created);
  assert.equal((await organizer.request(ctx.objectPath,{...order,command_id:randomUUID()})).status,409);
  assert.deepEqual(request.shipments, []);
  const material = request.lines.find(line => line.item_id);
  assert.deepEqual([material.name, material.quantity, material.to_dispatch, material.in_transit], ['Анкеры', '30.000', '30.000', '0.000']);
  assert.equal(Object.hasOwn(material, 'available_on_base'), false);
  assert.equal((await onlyObjects.request(ctx.objectPath, order)).status, 403);
  const close = ctx.objectPath + '/' + request.id + '/close';
  assert.equal((await organizer.request(close, { command_id: randomUUID() })).status, 400);
  const closed = await organizer.request(close, { command_id: randomUUID(), reason: 'Потребность снята' });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.request.close_reason, 'Потребность снята');
  assert.equal(closed.data.request.status, 'closed');
}));

test('снабжение HTTP: склад читает суммы и отправки, проведение требует права управления', async () => httpFixture(async ctx => {
  const organizer = await ctx.employee('organizer', 'Организатор', ['view_objects', 'manage_supply_requests']);
  const reader = await ctx.employee('reader', 'Наблюдатель склада', ['view_warehouse']);
  const operator = await ctx.employee('operator', 'Кладовщик', ['manage_warehouse', 'manage_equipment']);
  const suspended = await ctx.employee('suspended', 'Приостановленный доступ', ['employee_cabinet'], 'suspended');
  await ctx.employee('inactive-cabinet', 'Без доступа к кабинету', []);
  const order = await organizer.request(ctx.objectPath, { command_id: randomUUID(), due_at: now, warehouse_assignee_id:ctx.keeper.id, recipient_employee_id:ctx.recipient.employee_id, lines: [{ item_id: ctx.item, quantity: 30 }, { equipment_id: ctx.equipment }] });
  assert.equal(order.status, 201);
  const { id, lines } = order.data.request;
  const route = ctx.warehousePath + '/' + id;
  const readerCatalog = (await reader.request(ctx.catalogPath)).data;
  assert.equal(readerCatalog.items[0].available_on_base, '100.000');
  assert.equal(Object.hasOwn(readerCatalog, 'couriers'), false);
  assert.equal(Object.hasOwn(readerCatalog, 'warehouse_assignees'), false);
  assert.deepEqual((await operator.request(ctx.catalogPath)).data.couriers, [{ id: ctx.courier.id, name: 'Доставщик' },{id:ctx.recipient.id,name:'Получатель'}]);
  for (const action of ['open', 'take', 'dispatch']) assert.equal((await reader.request(route + '/' + action, {})).status, 403);
  assert.equal((await organizer.request(route + '/open', {})).status, 403);
  const open = await operator.request(route + '/open', {});
  assert.equal(open.status, 200);
  assert.equal(open.data.request.opened_by, operator.id);
  assert.equal((await operator.request(route + '/take', {})).status, 200);
  const input = { command_id: randomUUID(), courier_user_id: ctx.courier.id, lines: lines.map(line => ({
    request_line_id: line.id, quantity: line.item_id ? 20 : 1,
  })) };
  assert.equal((await operator.request(route + '/dispatch', { ...input, courier_user_id: suspended.id })).status, 409);
  const { status, data: { shipment } } = await operator.request(route + '/dispatch', input);
  assert.equal(status, 201);
  const { data: { requests: [request] } } = await reader.request(ctx.warehousePath);
  assert.deepEqual([request.created_by_name, request.opened_by_name, request.taken_by_name], ['Организатор', 'Кладовщик', 'Кладовщик']);
  assert.equal(request.warehouse_assignee_name,'Ответственный склада');
  assert.equal(request.object.name, 'Объект');
  assert.equal(request.status, 'in_progress');
  assert.deepEqual(request.lines.map(line => [line.name, line.available_on_base, line.serial_number]).sort(), [
    ['Анкеры', '80.000', null], ['Станок', '0.000', 'SER-01'],
  ]);
  const sent = request.shipments[0];
  assert.deepEqual([sent.id, sent.courier_name, sent.dispatched_by_name, sent.status],
    [shipment.id, 'Доставщик', 'Кладовщик', 'in_transit']);
  assert.deepEqual(sent.lines.map(line => [line.name, line.in_transit, line.serial_number]), [
    ['Анкеры', '20.000', null], ['Станок', '1.000', 'SER-01'],
  ]);
  const objectRequest = (await organizer.request(ctx.objectPath)).data.requests[0];
  assert.equal(objectRequest.shipments[0].id, sent.id);
  assert.equal(Object.hasOwn(objectRequest.lines[0], 'available_on_base'), false);
  for (const value of [request, objectRequest, readerCatalog]) {
    assert.doesNotMatch(JSON.stringify(value), /private-contact|private-price|private-contract|79991234567|@example.test/u);
  }
  const returnPath = '/manager/warehouse/supply-shipments/' + shipment.id + '/return';
  assert.equal((await reader.request(returnPath, {})).status, 403);
  for (const path of ['/manager/equipment', '/manager/equipment/' + ctx.equipment]) {
    const { status, data } = await operator.request(path);
    const equipment = Array.isArray(data) ? data[0] : data;
    assert.equal(status, 200);
    assert.deepEqual([equipment.kind, equipment.place_name], ['transit', 'В пути']);
  }
  assert.deepEqual(await ctx.stock(), [80, 20, 0]);
}));

test('снабжение HTTP: обе роли видят проведённые движения каждой строки отправки', async () => httpFixture(async ctx => {
  const organizer = await ctx.employee('organizer', 'Организатор', ['view_objects', 'manage_supply_requests']);
  const operator = await ctx.employee('operator', 'Кладовщик', ['manage_warehouse']);
  const courier = await ctx.session(ctx.courier);
  const created = await organizer.request(ctx.objectPath, {
    command_id: randomUUID(), due_at: now, warehouse_assignee_id:ctx.keeper.id, recipient_employee_id:ctx.recipient.employee_id, lines: [{ item_id: ctx.item, quantity: 10 }, { equipment_id: ctx.equipment }],
  });
  assert.equal(created.status, 201);
  const order = created.data.request;
  const requestPath = ctx.warehousePath + '/' + order.id;
  assert.equal((await operator.request(requestPath + '/take', {})).status, 200);
  const dispatched = await operator.request(requestPath + '/dispatch', {
    command_id: randomUUID(), courier_user_id: ctx.courier.id,
    lines: order.lines.map(line => ({ request_line_id: line.id, quantity: line.quantity })),
  });
  assert.equal(dispatched.status, 201);
  const { shipment } = dispatched.data;
  const materialRequest = order.lines.find(line => line.item_id);
  const material = shipment.lines.find(line => line.request_line_id === materialRequest.id);
  const equipment = shipment.lines.find(line => line.id !== material.id);
  const deliveryPath = ctx.employeePath + '/' + shipment.id + '/deliver';
  const first = await courier(deliveryPath, {
    command_id: randomUUID(), lines: [{ shipment_line_id: material.id, quantity: 2 }],
  });
  assert.equal(first.status, 200);
  const secondCommand = { command_id: randomUUID(), delivered_at:shipment.dispatched_at, lines: [{ shipment_line_id: material.id, quantity: 3 }] };
  const second = await courier(deliveryPath, secondCommand);
  assert.equal(second.status, 200);
  assert.deepEqual(await courier(deliveryPath, secondCommand), second);
  const returned = await operator.request('/manager/warehouse/supply-shipments/' + shipment.id + '/return', {
    command_id: randomUUID(), reason: 'Не подошли по размеру',
    lines: [{ shipment_line_id: material.id, quantity: 5 }, { shipment_line_id: equipment.id, quantity: 1 }],
  });
  assert.equal(returned.status, 200);

  const objectResponse = await organizer.request(ctx.objectPath);
  const warehouseResponse = await operator.request(ctx.warehousePath);
  for (const response of [objectResponse, warehouseResponse]) {
    assert.equal(response.status, 200);
    const [stored] = response.data.requests[0].shipments;
    assert.equal(stored.id, shipment.id);
    assert.ok(Array.isArray(stored.movements), 'В отправке должна быть история движений.');
    const { movements } = stored;
    assert.equal(movements.length, 6);
    const ordered = [...movements].sort((a, b) => a.created_at.localeCompare(b.created_at)
      || Number(a.shipment_line_id) - Number(b.shipment_line_id));
    assert.deepEqual(movements, ordered);
    assert.ok(movements.every(event => new Date(event.created_at).toISOString() === event.created_at));
    assert.deepEqual(movements.filter(event => event.type === 'supply_dispatch').map(event => event.created_at),
      [shipment.dispatched_at, shipment.dispatched_at]);
    const returnTimes = movements.filter(event => event.type === 'supply_return').map(event => event.created_at);
    assert.equal(returnTimes[0], returnTimes[1]);
    const eventsFor = line => movements.filter(event => event.shipment_line_id === line.id).map(({ created_at, ...event }) => event);
    assert.deepEqual(eventsFor(material), [
      { shipment_line_id: material.id, type: 'supply_dispatch', quantity: '10.000',
        actor_id: operator.id, actor_name: 'Кладовщик', reason: null },
      { shipment_line_id: material.id, type: 'supply_delivery', quantity: '2.000',
        actor_id: ctx.courier.id, actor_name: 'Доставщик', reason: null },
      { shipment_line_id: material.id, type: 'supply_delivery', quantity: '3.000',
        actor_id: ctx.courier.id, actor_name: 'Доставщик', reason: null, delivered_at:shipment.dispatched_at },
      { shipment_line_id: material.id, type: 'supply_return', quantity: '5.000',
        actor_id: operator.id, actor_name: 'Кладовщик', reason: 'Не подошли по размеру' },
    ]);
    assert.deepEqual(eventsFor(equipment), [
      { shipment_line_id: equipment.id, type: 'supply_dispatch', quantity: '1.000',
        actor_id: operator.id, actor_name: 'Кладовщик', reason: null },
      { shipment_line_id: equipment.id, type: 'supply_return', quantity: '1.000',
        actor_id: operator.id, actor_name: 'Кладовщик', reason: 'Не подошли по размеру' },
    ]);
  }
  assert.deepEqual(objectResponse.data.requests[0].shipments[0].movements,
    warehouseResponse.data.requests[0].shipments[0].movements);
}));

test('снабжение HTTP: складская очередь считает только необработанные расхождения', async () => httpFixture(async ctx => {
  const reader = await ctx.employee('reader', 'Наблюдатель склада', ['view_warehouse']);
  const { db, object, manager, item } = ctx;
  const personal = await db.prepare('SELECT id FROM warehouse_places WHERE employee_id=?').get(reader.employeeId);
  const assignment = await db.prepare(`INSERT INTO work_day_assignments
    (work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at)
    VALUES('2026-11-20',?,?,'Наблюдатель склада','Объект','',43,132,100,?,?,?) RETURNING id`)
    .get(reader.employeeId, object, manager.id, now, now);
  await db.prepare('INSERT INTO work_day_arrivals(assignment_id,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at) VALUES(?,43,132,5,0,1,?)').run(assignment.id,now);
  const report = await db.prepare('INSERT INTO work_day_reports(assignment_id,submitted_at) VALUES(?,?) RETURNING id').get(assignment.id, now);
  const { id: secondItem } = await warehouse.createWarehouseItem(db, { name: 'Шайбы', unit: 'шт' });
  for (const itemId of [item, secondItem]) {
    await db.prepare('INSERT INTO warehouse_balances(item_id,place_id,quantity) VALUES(?,?,0)').run(itemId,personal.id);
  }
  const consumptions = await db.transaction(tx => warehouse.recordWarehouseReportConsumptions(tx, reader, report.id, [
    { item_id: item, quantity: 1 }, { item_id: secondItem, quantity: 1 },
  ]));
  assert.deepEqual(consumptions.map(row => row.status), ['pending', 'pending']);
  await db.transaction(tx => warehouse.resolveWarehouseReview(tx, manager, consumptions[0].id, {
    action: 'dismiss', comment: 'Исправлен отчёт',
  }));

  const response = await reader.request(ctx.warehousePath);
  assert.equal(response.status, 200);
  assert.equal(response.data.pending_review_count, 1);
}));

test('личные отметки рейса содержат количество и фактическое время доставки по позиции', async () => fixture(async ctx => {
  const req = await ctx.create([{ item_id:ctx.item,quantity:6 }, {equipment_id:ctx.equipment}]);
  await ctx.call('takeSupplyRequest',ctx.keeper,req.id);
  const shipment = await ctx.dispatch(req,req.lines.map(line => ctx.dispatchLine(line,line.quantity)));
  const [material,machine] = shipment.lines;
  const mine = async () => (await supply.listEmployeeSupplyShipments(ctx.db,ctx.courier.id))[0];
  assert.deepEqual((await mine()).delivery_marks, []);
  const lines = [{shipment_line_id:material.id,quantity:2}];
  for (const invalid of ['2020-01-01T00:00:00.000Z','2999-01-01T00:00:00.000Z','2026-02-31T10:00:00Z','bad']) {
    await assert.rejects(ctx.settle('deliverSupply',shipment,lines,{delivered_at:invalid}),{status:400});
  }
  const command = {command_id:randomUUID(),delivered_at:shipment.dispatched_at};
  const first = await ctx.settle('deliverSupply',shipment,lines,command);
  assert.deepEqual(await ctx.settle('deliverSupply',shipment,lines,command),first);
  await assert.rejects(ctx.settle('deliverSupply',shipment,lines,{...command,delivered_at:new Date(Date.parse(command.delivered_at)+1).toISOString()}),{status:409});
  await ctx.settle('deliverSupply',shipment,[{shipment_line_id:material.id,quantity:4}]);
  const machineDelivery = new Date().toISOString();
  await ctx.settle('deliverSupply',shipment,[{shipment_line_id:machine.id,quantity:1}],{delivered_at:machineDelivery});
  const handoff = (await mine()).lines.find(line => line.id === machine.id).handoffs.at(-1);
  assert.equal(handoff.status,'pending');
  assert.equal(handoff.delivered_at,machineDelivery);
  const marks = (await mine()).delivery_marks;
  assert.deepEqual(marks.map(mark => [mark.shipment_line_id,Number(mark.quantity)]),[[material.id,2],[material.id,4],[machine.id,1]]);
  assert.equal(marks[2].delivered_at,machineDelivery);
  for (const mark of marks) {
    assert.deepEqual(Object.keys(mark).sort(),['created_at','delivered_at','quantity','shipment_line_id']);
    assert.ok(Date.parse(mark.created_at) >= Date.parse(shipment.dispatched_at));
  }
  assert.deepEqual(await supply.listEmployeeSupplyShipments(ctx.db,ctx.keeper.id),[]);
  assert.equal(marks[0].delivered_at,shipment.dispatched_at);
  assert.equal(marks[1].delivered_at,null);
}));

test('снабжение HTTP: кабинет видит собственную поставку без смены и скрывает чужую', async () => httpFixture(async ctx => {
  const other = await ctx.employee('other', 'Другой доставщик', ['employee_cabinet']);
  const courier = await ctx.session(ctx.courier);
  const request = await ctx.create([{ item_id: ctx.item, quantity: 10 }, { equipment_id: ctx.equipment }]);
  await ctx.call('takeSupplyRequest', ctx.manager, request.id);
  const shipment = await ctx.dispatch(request, request.lines.map(line => ctx.dispatchLine(line, line.quantity)));
  assert.deepEqual(await other.request(ctx.employeePath), { status: 200, data: { shipments: [] } });
  const delivery = await courier(ctx.employeePath);
  assert.equal(delivery.status, 200);
  const [own] = delivery.data.shipments;
  assert.deepEqual(Object.keys(own).sort(), ['delivery_marks', 'dispatched_at', 'due_at', 'id', 'lines', 'object', 'recipient_employee_id', 'recipient_name', 'request_id', 'status']);
  assert.deepEqual(own.object, { id: ctx.object, name: 'Объект', closed_at: null });
  assert.deepEqual([own.id, own.due_at, own.status], [shipment.id, now, 'in_transit']);
  assert.deepEqual(Object.keys(own.lines[0]).sort(), ['delivered', 'id', 'in_transit', 'inventory_number', 'name', 'quantity', 'returned', 'unit']);
  assert.equal(own.lines.find(line => line.inventory_number).inventory_number, 'T-01');
  assert.equal((await courier(ctx.catalogPath)).status, 403);
  assert.equal((await courier(ctx.warehousePath)).status, 403);
  const path = ctx.employeePath + '/' + shipment.id + '/deliver';
  const missing = ctx.employeePath + '/999999999/deliver';
  const input = {
    command_id: randomUUID(), courier_user_id: ctx.courier.id,
    lines: [{ shipment_line_id: shipment.lines[0].id, quantity: 4 }],
  };
  assert.deepEqual(await other.request(path, input), await other.request(missing, input));
  assert.equal((await other.request(path, input)).status, 404);
  assert.equal((await other.request(path, {})).status, 404);
  assert.deepEqual(await ctx.stock(), [90, 10, 0]);
  const result = await courier(path, input);
  assert.equal(result.status, 200);
  assert.equal(result.data.shipment.id, shipment.id);
  assert.equal(result.data.shipment.lines[0].delivered, '4.000');
  assert.deepEqual(await courier(path, input), result);
  assert.deepEqual(await ctx.stock(), [90, 6, 4]);
  const remaining = shipment.lines.map(line => ({ shipment_line_id: line.id, quantity: line.id === shipment.lines[0].id ? 6 : 1 }));
  assert.equal((await courier(path, { command_id: randomUUID(), lines: remaining })).status, 200);
  const awaiting = (await courier(ctx.employeePath)).data.shipments[0].lines.find(line => line.inventory_number);
  assert.equal(awaiting.handoffs.at(-1).status,'pending');
  await accept(ctx,awaiting.id);
  const history = (await courier(ctx.employeePath)).data.shipments[0];
  assert.equal(history.status, 'delivered');
  assert.deepEqual(history.lines.map(line => line.in_transit), ['0.000', '0.000']);
  assert.deepEqual(await other.request(path, input), await other.request(missing, input));
}));

test('снабжение HTTP: закрытый объект принимает отправленное, а склад возвращает после отзыва доступа', async () => httpFixture(async ctx => {
  const organizer = await ctx.employee('organizer', 'Организатор', ['view_objects', 'manage_supply_requests']);
  const operator = await ctx.session(ctx.manager, ['manage_warehouse', 'manage_access']);
  const courier = await ctx.session(ctx.courier);
  const req = await ctx.create([{ item_id: ctx.item, quantity: 10 }]);
  await ctx.call('takeSupplyRequest', ctx.manager, req.id);
  const shipment = await ctx.dispatch(req, [ctx.dispatchLine(req.lines[0], 8)]);
  const close = ctx.objectPath + '/' + req.id + '/close';
  assert.equal((await organizer.request(close, { command_id: randomUUID(), reason: 'Потребность снята' })).status, 409);
  await ctx.db.prepare(`UPDATE work_objects SET stage='work_completed',production_snapshot='{}',production_version=version,
    released_at=?,release_origin='existing_assignment',completed_at=?,completed_by=?,closed_at=?,closed_by=? WHERE id=?`)
    .run(now, now, ctx.manager.id, now, ctx.manager.id, ctx.object);
  assert.equal((await organizer.request(ctx.objectPath, { command_id: randomUUID(), due_at: now, warehouse_assignee_id:ctx.keeper.id, recipient_employee_id:ctx.recipient.employee_id, lines: [{ item_id: ctx.item, quantity: 1 }] })).status, 409);
  assert.equal((await operator(ctx.warehousePath + '/' + req.id + '/dispatch', {
    command_id: randomUUID(), courier_user_id: ctx.courier.id, lines: [ctx.dispatchLine(req.lines[0], 1)],
  })).status, 409);
  assert.equal((await courier(ctx.employeePath)).data.shipments[0].object.closed_at, now);
  const deliver = ctx.employeePath + '/' + shipment.id + '/deliver';
  const lines = quantity => [{ shipment_line_id: shipment.lines[0].id, quantity }];
  const delivery = { command_id: randomUUID(), lines: lines(5) };
  assert.equal((await courier(deliver, delivery)).status, 200);
  const { employee_id } = await ctx.db.prepare('SELECT employee_id FROM users WHERE id=?').get(ctx.courier.id);
  assert.equal((await operator('/manager/settings/access/' + employee_id, { permissions: [] }, 'PUT')).status, 200);
  assert.equal((await courier(deliver, delivery)).status, 403);
  assert.equal((await courier(deliver, { command_id: randomUUID(), lines: lines(3) })).status, 403);
  assert.equal((await courier(ctx.employeePath)).status, 403);
  const back = '/manager/warehouse/supply-shipments/' + shipment.id + '/return';
  assert.equal((await operator(back, { command_id: randomUUID(), lines: lines(3) })).status, 400);
  const returned = await operator(back, { command_id: randomUUID(), lines: lines(3), reason: 'Физический возврат' });
  assert.equal(returned.status, 200);
  assert.equal(returned.data.shipment.lines[0].returned, '3.000');
  const closed = await organizer.request(close, { command_id: randomUUID(), reason: 'Потребность снята' });
  assert.equal(closed.status, 200);
  assert.equal(closed.data.request.close_reason, 'Потребность снята');
  assert.deepEqual(await ctx.stock(), [95, 0, 5]);
}));

async function requestDuringWarehouseRevocation(db, operator, sendRequest) {
  const locked = Promise.withResolvers();
  const revoke = Promise.withResolvers();
  const change = db.transaction(async tx => {
    await tx.exec('SELECT pg_advisory_xact_lock(742513901)');
    const { pid } = await tx.prepare('SELECT pg_backend_pid() AS pid').get();
    await tx.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='manage_warehouse'").run(operator.id);
    locked.resolve(pid);
    await revoke.promise;
  });
  const holder = await locked.promise;
  const pending = sendRequest();
  try {
    const deadline = Date.now() + 5000;
    let outcome;
    do {
      outcome = await Promise.race([pending, db.prepare(`SELECT EXISTS(SELECT 1 FROM pg_locks l
        WHERE l.locktype='advisory' AND NOT l.granted AND ?=ANY(pg_blocking_pids(l.pid))) AS blocked`).get(holder)]);
      if (outcome.blocked || !Object.hasOwn(outcome, 'blocked')) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    } while (Date.now() < deadline);
    assert.deepEqual(outcome, { blocked: true });
  } finally {
    revoke.resolve();
    await change;
    await pending;
  }
  return pending;
}

test('снабжение HTTP: запись дожидается отзыва действующих прав и повторно их проверяет', async () => httpFixture(async ctx => {
  const operator = await ctx.employee('operator', 'Кладовщик', ['manage_warehouse']);
  const order = await ctx.create([{ item_id: ctx.item, quantity: 1 }]);
  const result = await requestDuringWarehouseRevocation(ctx.db, operator,
    () => operator.request(ctx.warehousePath + '/' + order.id + '/take', {}));
  assert.equal(result.status, 403);
  assert.equal((await ctx.db.prepare('SELECT taken_by FROM supply_requests WHERE id=?').get(order.id)).taken_by, null);
}));

test('снабжение HTTP: каталог дожидается отзыва управления складом и выдаёт доступную проекцию', async () => httpFixture(async ctx => {
  const operator = await ctx.employee('operator', 'Кладовщик', ['view_warehouse', 'manage_warehouse']);
  const { data: before } = await operator.request(ctx.catalogPath);
  assert.deepEqual(before.couriers, [{ id: ctx.courier.id, name: 'Доставщик' },{id:ctx.recipient.id,name:'Получатель'}]);
  const { status, data } = await requestDuringWarehouseRevocation(ctx.db, operator,
    () => operator.request(ctx.catalogPath));
  assert.equal(status, 200);
  assert.equal(data.items[0].available_on_base, '100.000');
  assert.equal(Object.hasOwn(data, 'couriers'), false);
}));
