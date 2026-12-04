import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, workDate } from './work-cabinet-fixture.mjs';

const rosterRights = ['view_objects', 'manage_assignments'];
const path = object => `/api/manager/objects/${object.id}/participants`;

async function visit(db, employee, object, date, hour, departed = null) {
  await db.prepare(`INSERT INTO work_day_arrivals(employee_id,object_id,work_date,employee_name,object_name,contractor_name,
    object_latitude,object_longitude,object_radius,latitude,longitude,accuracy,distance_meters,within_radius,arrived_at,departed_at)
    VALUES(?,?,?,'Сотрудник',?,'',43,132,100,43,132,5,0,1,?,?)`)
    .run(employee.employeeId, object.id, date, object.name, date + 'T' + hour + ':00:00+10:00', departed);
}

test('состав объекта на рабочую дату учитывает назначения, самостоятельные и ночные посещения и убытие', async () =>
  fixture(async ({app, actor, owner, request, create}) => {
    const db = app.db;
    const today = await workDate(db), yesterday = await workDate(db, -1);
    const site = await create(), other = await create({name:'Вторая площадка'});
    const manager = await actor('dispatcher', rosterRights);
    const workers = {};
    for (const name of ['planned', 'cancelled', 'repeat', 'night', 'left', 'moved', 'past']) workers[name] = await actor(name, []);
    const assign = employee => db.prepare(`INSERT INTO work_day_assignments(work_date,employee_id,object_id,employee_name,object_name,
      contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at)
      VALUES(?,?,?,'Сотрудник',?,'',43,132,100,?,now(),now()) RETURNING id`).get(today,employee.employeeId,site.id,site.name,manager.userId);
    await assign(workers.planned);
    const cancelled = await assign(workers.cancelled);
    await db.prepare("UPDATE work_day_assignments SET cancelled_at=now(),cancelled_reason='Отмена',cancelled_by=? WHERE id=?")
      .run(manager.userId,cancelled.id);
    await assign(workers.repeat);
    await visit(db, workers.repeat, site, today, '03');
    await visit(db, workers.repeat, site, today, '01', today + 'T02:00:00+10:00');
    await visit(db, workers.night, site, yesterday, '23');
    await visit(db, workers.left, site, yesterday, '23', today + 'T00:10:00+10:00');
    await visit(db, workers.moved, site, today, '01');
    await visit(db, workers.moved, other, today, '02');
    await visit(db, workers.past, site, yesterday, '10', yesterday + 'T11:00:00+10:00');

    const response = await request(path(site), undefined, manager.token);
    assert.equal(response.status, 200);
    assert.equal(response.data.date, today);
    const statuses = { planned:'assigned', repeat:'arrived', night:'arrived', left:'departed', moved:'departed' };
    assert.deepEqual(response.data.employees.sort((a,b) => a.name.localeCompare(b.name)), Object.entries(statuses)
      .map(([name,status]) => ({employee_id:workers[name].employeeId, name:'Синтетический ' + name, status}))
      .sort((a,b) => a.name.localeCompare(b.name)));
    for (const permission of rosterRights) {
      const limited = await actor('only.' + permission, [permission,'manage_warehouse']);
      assert.equal((await request(path(site), undefined, limited.token)).status, 403);
    }
    assert.equal((await request(path(site))).status, 401);
    assert.equal((await request(path({id:999999}), undefined, owner)).status, 404);
  }));

test('комплект доступен по правам и показывает фактического держателя оборудования до приёмки', async () =>
  fixture(async ({app, actor, request, create}) => {
    const db = app.db, site = await create();
    const carrier = await actor('carrier', [...rosterRights,'manage_equipment']);
    const receiver = await actor('receiver', [...rosterRights,'view_warehouse']);
    const outsider = await actor('outsider', [...rosterRights,'manage_warehouse']);
    const today = await workDate(db);
    for (const employee of [carrier, receiver]) await visit(db, employee, site, today, '00');
    const place = async employee => (await db.prepare('SELECT id FROM warehouse_places WHERE employee_id=?').get(employee.employeeId)).id;
    const carrierPlace = await place(carrier), outsidePlace = await place(outsider);
    const base = (await db.prepare("SELECT id FROM warehouse_places WHERE kind='base'").get()).id;
    const item = await db.prepare("INSERT INTO warehouse_items(name,unit,created_at) VALUES('Клей','л',now()) RETURNING id").get();
    for (const [holder,qty] of [[carrierPlace,1.5],[await place(receiver),0],[outsidePlace,200]]) {
      await db.prepare('INSERT INTO warehouse_balances(item_id,place_id,quantity) VALUES(?,?,?)').run(item.id,holder,qty);
    }
    const addUnit = async (name,holder,transport = null) => db.prepare(`INSERT INTO work_equipment(name,inventory_number,serial_number,
      equipment_type,created_at,updated_at,warehouse_place_id,warehouse_initial_place_id,warehouse_location_set_by,warehouse_location_set_at,transport_to_place_id)
      VALUES(?,?,?,'Машина',now(),now(),?,?,?,now(),?) RETURNING id,name,inventory_number,serial_number`)
      .get(name,'INV-' + name,'SN-' + name,holder,base,carrier.userId,transport);
    const offered = await addUnit('А',carrierPlace), inTransit = await addUnit('Б',carrierPlace,base);
    const shipmentUnit = await addUnit('В',base);
    await addUnit('Чужая',outsidePlace);
    await db.prepare('INSERT INTO equipment_handoffs(equipment_id,from_employee_id,to_employee_id,opened_by) VALUES(?,?,?,?)')
      .run(offered.id,carrier.employeeId,receiver.employeeId,carrier.userId);
    const order = await db.prepare(`INSERT INTO supply_requests(object_id,recipient_employee_id,due_at,created_by,created_at)
      VALUES(?,?,now(),?,now()) RETURNING id`).get(site.id,receiver.employeeId,carrier.userId);
    const line = await db.prepare('INSERT INTO supply_request_lines(request_id,equipment_id,quantity) VALUES(?,?,1) RETURNING id').get(order.id,shipmentUnit.id);
    const shipment = await db.prepare(`INSERT INTO supply_shipments(request_id,courier_user_id,courier_employee_id,dispatched_by,dispatched_at)
      VALUES(?,?,?,?,now()) RETURNING id`).get(order.id,carrier.userId,carrier.employeeId,carrier.userId);
    const shipped = await db.prepare('INSERT INTO supply_shipment_lines(shipment_id,request_line_id,quantity) VALUES(?,?,1) RETURNING id').get(shipment.id,line.id);
    await db.prepare('UPDATE work_equipment SET warehouse_place_id=NULL,supply_shipment_line_id=? WHERE id=?').run(shipped.id,shipmentUnit.id);

    for (const viewer of [receiver, outsider, carrier]) {
      const response = await request(path(site), undefined, viewer.token);
      assert.equal(response.status, 200);
      assert.equal(response.data.employees.length, 2);
      const [driver, recipient] = [carrier, receiver].map(e => response.data.employees.find(row => row.employee_id === e.employeeId));
      assert.deepEqual(driver.equipment, [{...offered,in_transit:false},{...inTransit,in_transit:true},{...shipmentUnit,in_transit:true}]);
      assert.deepEqual(recipient.equipment, []);
      if (viewer === carrier) {
        assert.ok(!Object.hasOwn(driver,'items') && !Object.hasOwn(recipient,'items'));
      } else {
        assert.deepEqual(driver.items, [{id:item.id,name:'Клей',unit:'л',quantity:'1.500'}]);
        assert.deepEqual(recipient.items, []);
      }
    }
  }));
