import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';
import { listMovementBalances, listWarehouseItems, listWarehouseReviews, recordWarehouseMovement, resolveWarehouseReview } from '../../src/server/logistics/warehouse.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');

test('переход 33 → персональная выдача сохраняет старое место, UUID, проверку и частичную доставку', async () => {
  const schema = 'custody_' + randomBytes(8).toString('hex');
  const pool = new pg.Pool({ connectionString: database, max: 1 });
  const db = createPostgresDatabase(database, { searchPath: schema });
  const key = randomUUID();
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (const m of migrations.filter(m => m.version <= 33)) {
      await db.exec(m.sql);
      await db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(m.version, 'before');
    }
    await db.exec(`
      INSERT INTO work_employees(full_name,email,phone,birth_date,clothing_size,shoe_size,privacy_policy_version,privacy_confirmed_at,created_at,updated_at)
        VALUES('Рабочий','custody@example.test','','1990-01-01','','','1','before','before','before');
      INSERT INTO users(login,password_hash,role,status,created_at) VALUES('custody.worker','unused','employee','active','before');
      INSERT INTO work_objects(name,created_at,updated_at) VALUES('Площадка','before','before');
      INSERT INTO warehouse_items(name,unit,created_at) VALUES('Диск','шт','before');
      INSERT INTO warehouse_balances(item_id,place_id,quantity) SELECT 1,id,CASE kind WHEN 'base' THEN 11 ELSE 12 END FROM warehouse_places;
      INSERT INTO work_day_assignments(work_date,employee_id,object_id,employee_name,object_name,contractor_name,object_latitude,object_longitude,object_radius,created_by,created_at,updated_at)
        VALUES('2026-11-18',1,1,'Рабочий','Площадка','',43,132,100,1,'before','before');
      INSERT INTO work_day_reports(assignment_id,submitted_at) VALUES(1,'before');
      INSERT INTO warehouse_report_consumptions(report_id,item_id,place_id,requested_quantity,available_quantity,status,reason,submitted_by,submitted_at)
        SELECT 1,1,id,2,0,'pending','Сверка',1,'before' FROM warehouse_places WHERE kind='object';
      INSERT INTO supply_requests(object_id,due_at,created_by,created_at) VALUES(1,'2026-12-01',1,'before');
      INSERT INTO supply_request_lines(request_id,item_id,quantity) VALUES(1,1,10);
      INSERT INTO supply_shipments(request_id,courier_user_id,dispatched_by,dispatched_at) VALUES(1,1,1,'before');
      INSERT INTO supply_shipment_lines(shipment_id,request_line_id,quantity,delivered) VALUES(1,1,10,3);
    `);
    const { id: base } = await db.prepare("SELECT id FROM warehouse_places WHERE kind='base'").get();
    const { id: site } = await db.prepare("SELECT id FROM warehouse_places WHERE kind='object'").get();
    const command = { command_id:key,type:'issue',item_id:'1',quantity:9,from_place_id:base,to_place_id:site };
    await db.prepare(`INSERT INTO warehouse_movements(command_id,type,item_id,quantity,to_place_id,comment,actor_id,created_at)
      VALUES(?,'receipt',1,30,?,'',1,'before')`).run(randomUUID(),base);
    const old = await db.prepare(`INSERT INTO warehouse_movements(command_id,type,item_id,quantity,from_place_id,to_place_id,comment,actor_id,created_at)
      VALUES(?,'issue',1,9,?,?,'',1,'before') RETURNING *`).get(key,base,site);
    await db.prepare(`INSERT INTO warehouse_movements(command_id,type,item_id,quantity,from_place_id,comment,actor_id,supply_shipment_line_id,created_at)
      VALUES(?,'supply_dispatch',1,10,?,'',1,1,'before')`).run(randomUUID(),base);
    await db.prepare(`INSERT INTO warehouse_movements(command_id,type,item_id,quantity,to_place_id,comment,actor_id,supply_shipment_line_id,created_at)
      VALUES(?,'supply_delivery',1,3,?,'',1,1,'before')`).run(randomUUID(),site);
    const shipment = () => db.prepare('SELECT * FROM supply_shipment_lines').get();
    const before = await shipment();
    await migrateDatabase(db);
    await migrateDatabase(db);
    assert.deepEqual(await shipment(),before);
    const [legacyItem] = await listWarehouseItems(db);
    assert.deepEqual([legacyItem.in_transit,legacyItem.requested_remaining],['7.000','0.000']);
    await db.exec(`INSERT INTO supply_requests(object_id,due_at,created_by,created_at,recipient_employee_id) VALUES(1,'2026-12-02',1,'after',1);
      INSERT INTO supply_request_lines(request_id,item_id,quantity) VALUES(2,1,15);
      INSERT INTO supply_shipments(request_id,courier_user_id,dispatched_by,dispatched_at) VALUES(2,1,1,'after');
      INSERT INTO supply_shipment_lines(shipment_id,request_line_id,quantity,delivered,returned) VALUES(2,2,10,4,3);`);
    const [openItem] = await listWarehouseItems(db);
    assert.deepEqual([openItem.in_transit,openItem.requested_remaining],['10.000','8.000']);
    const personal = await db.prepare("SELECT id FROM warehouse_places WHERE employee_id=1 AND kind='employee'").get();
    assert.ok(personal);
    const balances = () => db.prepare('SELECT place_id,quantity FROM warehouse_balances ORDER BY place_id').all();
    assert.deepEqual(await balances(),[{place_id:base,quantity:'11.000'},{place_id:site,quantity:'12.000'}]);
    const move = cmd => db.transaction(tx => recordWarehouseMovement(tx,{id:'1'},cmd));
    const retried = await move(command);
    assert.deepEqual(retried,{...old,object_id:null});
    assert.deepEqual(await listMovementBalances(db,retried),[
      { place_id:base,place_name:'База',quantity:'21.000' },
      { place_id:site,place_name:'Площадка',quantity:'9.000' },
    ]);
    await assert.rejects(move({...command, command_id:randomUUID()}),{status:400});
    const reconcile = { ...command, command_id:randomUUID(),type:'reconcile_holder',quantity:4,from_place_id:site,to_place_id:personal.id };
    await assert.rejects(move(reconcile),{status:400});
    const resolved = { ...reconcile,comment:'Проверено с получателем' };
    assert.deepEqual(await move(resolved),await move(resolved));
    await assert.rejects(move({...resolved,command_id:randomUUID(),quantity:9}),{status:409});
    const [review] = await listWarehouseReviews(db);
    assert.deepEqual([review.place_id,review.object_id,review.employee_id],[site,'1',null]);
    await db.transaction(tx => resolveWarehouseReview(tx,{id:'1'},review.id,{action:'post'}));
    assert.deepEqual(await balances(),[{place_id:base,quantity:'11.000'},{place_id:site,quantity:'6.000'},{place_id:personal.id,quantity:'4.000'}]);
  } finally {
    await db.close();
    await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool.end();
  }
});
