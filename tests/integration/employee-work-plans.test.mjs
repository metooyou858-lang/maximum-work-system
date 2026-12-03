import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture, workDate } from './work-cabinet-fixture.mjs';

const path = '/api/employee/work-plans';
const practicePath = '/api/employee/practice-work-plans';
const command = fields => ({ command_id:randomUUID(), ...fields });
const geo = { latitude:43.1, longitude:131.9, accuracy:10 };

async function setup({ create, request, actor, owner, app }) {
  const makeSite = async name => {
    const site = await create({ name, address:name, latitude:geo.latitude, longitude:geo.longitude, radius:200, address_verified:true, work_without_contract:true });
    assert.equal((await request(`/api/manager/objects/${site.id}/release`, { version:site.version }, owner)).status, 200);
    return site.id;
  };
  const first = await makeSite('Первый учебный адрес');
  const second = await makeSite('Второй учебный адрес');
  const one = await actor('driller.one', ['employee_cabinet']);
  const two = await actor('driller.two', ['employee_cabinet']);
  const catalog = (await request('/api/employee/work-catalog', undefined, one.token)).data;
  const round = catalog.works.find(w => w.shape === 'round');
  const days = await Promise.all([1,3,4].map(n => workDate(app.db,n)));
  const body = command({ object_id:first, work_dates:days, location:'Корпус 3, подвал', catalog_item_id:round.id, equipment:'Установка 12', planned_quantity:10, unit:'шт' });
  const item = { catalog_item_id:round.id, purpose_id:catalog.purposes[0].id, location_level_type:'roof', diameter_mm:100,
    thickness_mm:180, position:'floor', quantity:7, material:'Бетон', depth_mm:180, equipment_serial:'TEST-1' };
  const patch = (id, fields, user=one, route=path) => request(`${route}/${id}`,command(fields),user.token,'PATCH');
  const card = async id => (await request(`/api/manager/objects/${id}`,undefined,owner)).data;
  const plan = async (value=body, user=one, route=path) => {
    const saved = await request(route,value,user.token);
    assert.equal(saved.status,201,JSON.stringify(saved.data)); return saved.data;
  };
  return {days,first,second,one,two,body,item,patch,card,plan};
}

test('самостоятельные планы дают три дня объекту, две строки в дневном плане и повтор команды без новой записи', async () => fixture(async ctx => {
  const {days,first,one,two,body,plan,card,patch} = await setup(ctx);
  const a = await plan();
  await plan({...body,command_id:randomUUID()},two);
  assert.deepEqual(a.work_dates,days);
  const repeat = await ctx.request(path,body,one.token);
  assert.equal(repeat.status,200); assert.equal(repeat.data.id,a.id);
  assert.equal((await ctx.request(path,{...body,location:'Другое место'},one.token)).status,409);
  const object = await card(first);
  assert.deepEqual(object.work_plan.work_dates,days); assert.equal(object.work_plan.day_count,3);
  assert.equal(object.work_plan.last_date,days[2]); assert.equal(object.work_plan.items.length,2);
  assert.equal(object.work_plan.remaining_day_count,3);
  const reader=await ctx.actor('reports.only',['view_objects','view_work_reports']);
  const readOnlyCard=(await ctx.request('/api/manager/objects/'+first,undefined,reader.token)).data;
  assert.ok(Array.isArray(readOnlyCard.work_history));
  assert.equal(Object.hasOwn(readOnlyCard,'work_plan'),false);
  assert.equal(object.work_plan.items[0].actual_quantity,null);
  const day = (await ctx.request('/api/manager/work-day?date='+days[0],undefined,ctx.owner)).data;
  assert.equal(day.work_plans.length,2); assert.equal(day.assignments.length,2);
  const mine = (await ctx.request(path,undefined,one.token)).data;
  assert.equal(mine.items.length,1); assert.equal(mine.schedule.length,3);
  assert.equal((await patch(a.id,{version:1,work_dates:[]},two)).status,404);
  const onlyObjects = await ctx.actor('reader.only',['view_objects']);
  const limited = await ctx.request('/api/manager/objects/'+first,undefined,onlyObjects.token);
  assert.equal(Object.hasOwn(limited.data,'work_plan'),false);
}));

for (const [mode, route, table] of [
  ['производственный', path, 'employee_work_plans'],
  ['учебный', practicePath, 'local_practice_work_plans'],
]) {
  test(mode + ' план: дополнение открытого плана сохраняет график и прежнюю выработку', async () => fixture(async ctx => {
    const {first,one,two,body,item,days,plan,card,patch} = await setup(ctx);
    const practice = route===practicePath;
    const today = await workDate(ctx.app.db);
    const row = {catalog_item_id:body.catalog_item_id,equipment:body.equipment,location:'Этаж 2',planned_quantity:2};
    const original = await plan({...body,work_dates:[today,...days]},one,route);
    const dates = [today,days[1]];
    assert.equal((await patch(original.id,{version:1,work_dates:dates},one,route)).status,200);
    const report = command({items:[{...item,quantity:7}]});
    let endpoint = '/api/employee/practice-reports';
    if (practice) report.object_id = first;
    else {
      const visit = await ctx.request('/api/employee/visits',command({object_id:first,...geo}),one.token);
      endpoint = '/api/employee/visits/'+visit.data.visit_id+'/report';
    }
    assert.equal((await ctx.request(endpoint,report,one.token)).status,201);
    const state = async () => (await ctx.request(route,undefined,one.token)).data;
    const send = (payload,actor=one,target=original.id) => ctx.request(route+'/'+target,payload,actor.token,'PATCH');
    const extra = command({version:2,items:[row,{...row,location:'Этаж 3'}]});
    const before = await state();
    assert.equal(before.items[0].actual_quantity,7);
    assert.equal((await send(extra,two)).status,404);
    assert.equal((await send({...extra,items:[]})).status,400);
    assert.equal((await send({...extra,work_dates:dates})).status,400);
    assert.equal((await send({...extra,items:[row,{...row,planned_quantity:0}]})).status,400);
    assert.deepEqual(await state(),before);
    const results = await Promise.all([send(extra),send(extra)]);
    assert.deepEqual(results.map(result=>result.status),[200,200]);
    assert.ok(results.every(result=>result.data.id===original.id && result.data.version===3));
    assert.equal((await send({...extra,items:[row,{...row,location:'Этаж 4'}]})).status,409);
    const after = await state();
    assert.equal(after.items.length,3);
    assert.deepEqual(after.schedule,before.schedule);
    const existing = after.items.find(entry=>entry.id===original.id);
    assert.deepEqual([existing.planned_quantity,existing.actual_quantity,existing.remaining_quantity],[10,7,3]);
    assert.deepEqual(existing.original_dates,[today,...days]);
    const appended = after.items.filter(entry=>entry.id!==original.id);
    assert.deepEqual(appended.map(entry=>entry.location).sort(),['Этаж 2','Этаж 3']);
    for (const entry of appended) {
      assert.deepEqual([entry.planned_quantity,entry.actual_quantity,entry.finished],[2,null,false]);
      assert.equal(entry.group_id,original.group_id);
      assert.equal(entry.version,3);
      assert.deepEqual(entry.work_dates,dates);
    }
    const summary = (await card(first))[practice?'practice_work_plan':'work_plan'];
    assert.equal(summary.items.length,3);
    assert.deepEqual(summary.work_dates,dates);
    assert.equal((await send(extra,one,appended[0].id)).status,409);
    // The schedule and composition share the same revision even when addressed via different positions.
    const newDates = [today,days[2]];
    const contenders = await Promise.all([
      send(command({version:3,work_dates:newDates}),one,appended[0].id),
      send(command({version:3,items:[{...row,location:'Этаж 4'}]})),
    ]);
    assert.deepEqual(contenders.map(reply=>reply.status).sort(),[200,409]);
    const final = await state();
    const scheduleWon = contenders[0].status===200;
    assert.equal(final.items.length,scheduleWon ? 3 : 4);
    assert.ok(final.items.every(entry=>entry.version===4));
    for (const entry of final.items) assert.deepEqual(entry.work_dates,scheduleWon ? newDates : dates);
    assert.equal((await send(extra)).status,200);
    assert.deepEqual((await state()).items,final.items);
  },{localArrivalPaused:route===practicePath}));

  test(mode + ' план: дополнение открыто в сегодняшний выход, закрыто после срока и после выполнения', async () => fixture(async ctx => {
    const {one,first,body,item,plan,patch} = await setup(ctx);
    const today = await workDate(ctx.app.db);
    const yesterday = await workDate(ctx.app.db,-1);
    const row = {catalog_item_id:body.catalog_item_id,location:'Узел 2',equipment:body.equipment,planned_quantity:2};
    const extra = {version:1,items:[row]};
    const saved = await plan({...body,work_dates:[today]},one,route);
    const old = await plan({...body,command_id:randomUUID()},one,route);
    await ctx.app.db.prepare(`UPDATE ${table} SET work_dates=ARRAY[?::date] WHERE id=?`).run(yesterday,old.id);
    assert.equal((await patch(old.id,extra,one,route)).status,409);
    assert.equal((await patch(saved.id,extra,one,route)).status,200);
    const mine = (await ctx.request(route,undefined,one.token)).data.items.filter(entry=>entry.group_id===saved.group_id);
    const items = mine.map(entry=>({...item,plan_item_id:entry.id,quantity:entry.planned_quantity}));
    if (route===practicePath) {
      assert.equal((await ctx.request('/api/employee/practice-reports',command({object_id:first,items}),one.token)).status,201);
    } else {
      const visit = await ctx.request('/api/employee/visits',command({object_id:first,...geo}),one.token);
      assert.equal((await ctx.request('/api/employee/visits/'+visit.data.visit_id+'/report',command({items}),one.token)).status,201);
    }
    assert.equal((await patch(saved.id,{...extra,version:2},one,route)).status,409);
  },{localArrivalPaused:route===practicePath}));

  test(mode + ' план: дополнение в середине графика сохраняет вчерашний дневной план мастера', async () => fixture(async ctx => {
    const {one,first,body,plan,patch,days,card} = await setup(ctx);
    const today = await workDate(ctx.app.db);
    const yesterday = await workDate(ctx.app.db,-1);
    const original = await plan({...body,work_dates:[today,days[0]]},one,route);
    const dates = [yesterday,today,days[0]];
    // Restore a plan that started yesterday before opening today's form.
    await ctx.app.db.prepare(`UPDATE ${table} SET work_dates=?::date[],original_dates=?::date[],
      history=jsonb_set(jsonb_set(history,'{0,changed_at}',to_jsonb(?::text)),'{0,work_dates}',to_jsonb(?::date[])) WHERE id=?`)
      .run(dates,dates,yesterday+'T02:00:00Z',dates,original.id);
    const row = {location:'Новый этаж',equipment:body.equipment,catalog_item_id:body.catalog_item_id,planned_quantity:2};
    assert.equal((await patch(original.id,{version:1,items:[row]},one,route)).status,200);
    const daily = async date => (await ctx.request('/api/manager/work-day?date='+date,undefined,ctx.owner)).data[
      route===practicePath ? 'practice_work_plans' : 'work_plans'];
    const historical = await daily(yesterday);
    assert.deepEqual(historical.map(entry=>entry.id),[original.id]);
    assert.equal((await daily(today)).length,2);
    assert.equal((await daily(days[0])).length,2);
    const object = await card(first);
    const ended = await ctx.request('/api/manager/objects/'+first+'/stage',
      {version:object.version,stage:'work_completed',physical_completion_confirmed:true},ctx.owner);
    assert.equal(ended.status,200,JSON.stringify(ended.data));
    assert.equal((await patch(original.id,{version:2,items:[row]},one,route)).status,409);
    const after = (await ctx.request(route,undefined,one.token)).data;
    assert.equal(after.items.length,2);
    assert.ok(after.items.every(entry=>entry.version===2));
  },{localArrivalPaused:route===practicePath}));

  test(mode + ' общий график создаётся и меняется одной командой для своих позиций', async () => fixture(async ctx => {
    const {one,two,first,second,body,item,plan,card,patch,days} = await setup(ctx);
    const {catalog_item_id,location,equipment,planned_quantity} = body;
    const row = {catalog_item_id,location,equipment,planned_quantity};
    const today = await workDate(ctx.app.db);
    const dates = [today, ...days];
    const input = command({object_id:first,work_dates:dates,items:[row,{...row,location:'Этаж 2'}]});
    const own = async () => (await ctx.request(route,undefined,one.token)).data;
    const invalid = await ctx.request(route,{...input,items:[row,{...row,catalog_item_id:'999999'}]},one.token);
    assert.equal(invalid.status,400);
    assert.deepEqual((await own()).items,[]);
    assert.deepEqual((await own()).schedule,[]);
    const results = await Promise.all([1,2].map(()=>ctx.request(route,input,one.token)));
    assert.deepEqual(results.map(result=>result.status).sort(),[200,201]);
    const saved = results[0].data;
    assert.equal(saved.id,results[1].data.id);
    assert.match(saved.group_id,/^[0-9a-f-]{36}$/);
    const rows = (await own()).items;
    assert.equal(rows.length,2);
    assert.ok(rows.every(entry=>entry.group_id===saved.group_id));
    assert.ok(rows.every(entry=>entry.version===1));
    assert.deepEqual(rows.map(entry=>entry.location).sort(),[location,'Этаж 2'].sort());
    assert.equal((await own()).schedule.length,dates.length);
    const summary = (await card(first))[route===path?'work_plan':'practice_work_plan'];
    assert.equal(summary.day_count,dates.length);
    assert.ok(summary.items.every(entry=>entry.group_id===saved.group_id));
    assert.equal((await ctx.request(route,{...input,items:[row]},one.token)).status,409);
    const independent = await plan({...body,work_dates:[days[1]]},one,route);
    assert.notEqual(independent.group_id,saved.group_id);
    const other = rows.find(entry=>entry.id!==saved.id);
    assert.equal((await patch(other.id,{version:1,work_dates:[]},two,route)).status,404);
    assert.equal((await patch(other.id,{version:1,work_dates:days},one,route)).status,409);
    const extra = await workDate(ctx.app.db,8);
    await plan({...body,command_id:randomUUID(),object_id:second,work_dates:[extra]},one,route);
    assert.equal((await patch(other.id,{version:1,work_dates:[today,extra]},one,route)).status,409);
    const update = command({version:1,work_dates:[today,days[0]]});
    const change = () => ctx.request(route+'/'+other.id,update,one.token,'PATCH');
    assert.equal((await change()).status,200);
    assert.equal((await change()).status,200);
    assert.equal((await patch(saved.id,{version:1,work_dates:dates},one,route)).status,409);
    const after = await own();
    for (const entry of after.items.filter(entry=>entry.group_id===saved.group_id)) {
      assert.deepEqual(entry.work_dates,update.work_dates);
      assert.deepEqual(entry.original_dates,dates);
      assert.equal(entry.version,2);
      assert.equal(entry.history.length,2);
    }
    assert.equal(after.items.find(entry=>entry.id===independent.id).version,1);
    assert.deepEqual(after.schedule.map(slot=>slot.work_date),[today,days[0],days[1],extra]);

    const practice = route===practicePath;
    let reportPath = '/api/employee/practice-reports';
    if (!practice) {
      const arrival = await ctx.request('/api/employee/visits',command({object_id:first,...geo}),one.token);
      assert.equal(arrival.status,201);
      reportPath = '/api/employee/visits/'+arrival.data.visit_id+'/report';
    }
    const submitRow = async (url, entry) => {
      const work = {...item,plan_item_id:entry.id,quantity:planned_quantity};
      const result = await ctx.request(url,command(practice ? {object_id:first,items:[work]} : {items:[work]}),one.token);
      assert.equal(result.status,201,JSON.stringify(result.data));
    };
    await submitRow(reportPath,other);
    assert.equal((await own()).items.find(entry=>entry.id===other.id).finished,true);
    assert.equal((await patch(other.id,{version:2,work_dates:[today,days[0],days[2]]},one,route)).status,200);
    await submitRow(practice ? reportPath : reportPath+'-additions',saved);
    assert.ok((await own()).items.filter(entry=>entry.group_id===saved.group_id).every(entry=>entry.finished));
    assert.equal((await patch(other.id,{version:3,work_dates:dates},one,route)).status,409);
    assert.equal((await patch(other.id,{version:3,work_dates:[today]},one,route)).status,200);
    assert.deepEqual((await own()).schedule.map(slot=>slot.work_date),[today,days[1],extra]);
  },{localArrivalPaused:route===practicePath}));

  test(mode + ' план требует положительное количество, повтор старой записи не создаёт нового плана', async () => fixture(async ctx => {
    const {one,body,plan} = await setup(ctx);
    const {planned_quantity,...withoutQuantity} = body;
    for (const input of [withoutQuantity,{...body,planned_quantity:null},{...body,planned_quantity:0},
      {...body,planned_quantity:-2},{...body,planned_quantity:1.25},{...body,planned_quantity:'5'}]) {
      const reply = await ctx.request(route,{...input,command_id:randomUUID()},one.token);
      assert.equal(reply.status,400,'Для нового плана нужно положительное целое количество');
    }
    const empty = (await ctx.request(route,undefined,one.token)).data;
    assert.deepEqual(empty.items,[]);
    assert.deepEqual(empty.schedule,[]);

    const accepted = await plan(body,one,route);
    const legacyInput = {...body,planned_quantity:null};
    const {command_id,...changes} = legacyInput;
    await ctx.app.db.prepare(`UPDATE ${table} SET planned_quantity=NULL WHERE id=?`).run(accepted.id);
    await ctx.app.db.prepare(`UPDATE ${table}_commands SET payload=?::jsonb WHERE command_id=?`)
      .run(JSON.stringify({target:null,changes}),command_id);
    const retry = await ctx.request(route,legacyInput,one.token);
    assert.equal(retry.status,200);
    assert.equal(retry.data.id,accepted.id);
    assert.equal(retry.data.planned_quantity,null);
    assert.equal(retry.data.finished,false);
    assert.equal((await ctx.request(route,undefined,one.token)).data.items.length,1);
  }, {localArrivalPaused:route===practicePath}));

  test(mode + ' план позволяет снять выходы старой позиции без объёма, но не назначать новые', async () => fixture(async ctx => {
    const {one,days,body,plan,patch} = await setup(ctx);
    const old = await plan(body,one,route);
    await ctx.app.db.prepare(`UPDATE ${table} SET planned_quantity=NULL WHERE id=?`).run(old.id);
    const extra = await workDate(ctx.app.db,5);
    assert.equal((await patch(old.id,{version:1,work_dates:[...days,extra]},one,route)).status,409);
    const item = {catalog_item_id:body.catalog_item_id,location:'Узел 2',equipment:body.equipment,planned_quantity:2};
    assert.equal((await patch(old.id,{version:1,items:[item]},one,route)).status,409);
    const state = (await ctx.request(route,undefined,one.token)).data;
    assert.deepEqual(state.items[0].work_dates,days);
    assert.ok(state.schedule.every(slot=>slot.work_date!==extra));
    const release = await patch(old.id,{version:1,work_dates:[days[0]]},one,route);
    assert.equal(release.status,200);
    assert.deepEqual(release.data.work_dates,[days[0]]);
  }, {localArrivalPaused:route===practicePath}));

  test(mode + ' план запрещает ручное завершение, включая повтор команды из старой версии', async () => fixture(async ctx => {
    const {one,body,days,plan} = await setup(ctx);
    const position = await plan(body,one,route);
    const direct = command({version:1,finish:true});
    const send = payload => ctx.request(route+'/'+position.id,payload,one.token,'PATCH');
    assert.equal((await send(direct)).status,400);
    const before = (await ctx.request(route,undefined,one.token)).data;
    assert.equal(before.items[0].finished,false);
    assert.equal(before.items[0].version,1);
    assert.deepEqual(before.items[0].work_dates,days);
    assert.deepEqual(before.schedule.map(row=>row.work_date),days);

    // Simulate the persisted flag and idempotency record left by the old command.
    await ctx.app.db.prepare(`UPDATE ${table} SET finished=true,work_dates='{}',version=2 WHERE id=?`).run(position.id);
    const legacy = command({version:1,finish:true});
    const payload = JSON.stringify({target:String(position.id),changes:{version:1,finish:true}});
    await ctx.app.db.prepare(`INSERT INTO ${table}_commands(command_id,plan_id,employee_id,payload) VALUES(?,?,?,?::jsonb)`)
      .run(legacy.command_id,position.id,one.employeeId,payload);
    assert.equal((await send(legacy)).status,400);
    const old = (await ctx.request(route,undefined,one.token)).data.items[0];
    assert.equal(old.actual_quantity,null);
    assert.equal(old.finished,false);
    assert.deepEqual(old.work_dates,[]);
    assert.deepEqual(old.original_dates,days);
    const updated = await send(command({version:old.version,work_dates:[days[0]]}));
    assert.equal(updated.status,200);
    assert.equal(updated.data.finished,false);
  }, {localArrivalPaused:route===practicePath}));
}

test('занятая дата отклоняет весь прогноз; конкурирующие планы на разные объекты не вытесняют друг друга', async () => fixture(async ctx => {
  const {days,first,second,one,body,card} = await setup(ctx);
  const assign = (date,object_id) => ctx.request('/api/manager/work-day/assignments',{date,object_id,employee_id:one.employeeId},ctx.owner);
  assert.equal((await assign(days[1],second)).status,201);
  const rejected = await ctx.request(path,body,one.token);
  assert.equal(rejected.status,409); assert.ok(rejected.data.error.includes(days[1]));
  assert.equal((await card(first)).work_plan.items.length,0);
  const results = await Promise.all([first,second].map(object_id => ctx.request(path,{...body,object_id,work_dates:[days[0]],command_id:randomUUID()},one.token)));
  assert.deepEqual(results.map(x=>x.status).sort(),[201,409]);
  const active = (await ctx.request(path,undefined,one.token)).data;
  assert.equal(active.schedule.length,2); assert.equal(active.items.length,1);
}));

test('снятие будущих дат сохраняет открытый план, первоначальный прогноз, ручное назначение и общую дату другой позиции', async () => fixture(async ctx => {
  const {days,first,one,body,plan,patch,card} = await setup(ctx);
  await ctx.request('/api/manager/work-day/assignments',{date:days[0],object_id:first,employee_id:one.employeeId},ctx.owner);
  const a = await plan();
  const b = await plan({...body,work_dates:[days[1]],command_id:randomUUID()});
  const result = await patch(a.id,{version:1,work_dates:[]});
  assert.equal(result.data.finished,false);
  assert.equal(result.status,200); assert.deepEqual(result.data.work_dates,[]);
  assert.deepEqual(result.data.original_dates,days); assert.equal(result.data.history.length,2);
  assert.equal((await patch(a.id,{version:1,work_dates:days})).status,409);
  const left = (await ctx.request(path,undefined,one.token)).data.schedule;
  assert.deepEqual(left.map(x=>x.work_date),days.slice(0,2));
  assert.equal((await card(first)).completion_checks.reports_pending,2);
  assert.equal((await patch(b.id,{version:1,work_dates:[]})).status,200);
  assert.equal((await card(first)).completion_checks.reports_pending,1);
  const today = await workDate(ctx.app.db);
  const c = await plan({...body,command_id:randomUUID(),work_dates:[today,days[1]]});
  assert.equal((await patch(c.id,{version:1,work_dates:[days[1]]})).status,409);
  assert.equal((await patch(c.id,{version:1,work_dates:[today]})).status,200);
}));

test('фактические 7 и 12 считаются по личной позиции, работа по месту и учебная сдача учтены раздельно', async () => fixture(async ctx => {
  const {first,second,one,two,body,item,plan,card,patch,days} = await setup(ctx);
  const a = await plan();
  const unknown = await plan({...body,command_id:randomUUID()});
  await ctx.app.db.prepare('UPDATE employee_work_plans SET planned_quantity=NULL WHERE id=?').run(unknown.id);
  const linked = {...item,plan_item_id:a.id};
  const arrive = async (site,user=one) => {
    const v=await ctx.request('/api/employee/visits',command({object_id:site,...geo}),user.token);
    assert.equal(v.status,201,JSON.stringify(v.data)); return '/api/employee/visits/'+v.data.visit_id;
  };
  const submit = (visit,items,user=one) => ctx.request(visit+'/report',command({items}),user.token);
  const another = await arrive(first,two);
  assert.equal((await submit(another,[linked],two)).status,400);
  const v = await arrive(first);
  assert.equal((await submit(v,[{...item,unit:'м'}])).status,400);
  assert.equal((await submit(v,[{...linked,unit:'м'}])).status,400);
  const rect = (await ctx.request('/api/employee/work-catalog',undefined,one.token)).data.works.find(w=>w.code==='technical_rectangular');
  const extra = {...item,catalog_item_id:rect.id,width_mm:100,height_mm:100,execution_method:'drilling',
    component_diameter_mm:100,component_hole_quantity:3};
  const rejected = await submit(v,[{...extra,plan_item_id:a.id}]);
  assert.equal(rejected.status,400); assert.match(rejected.data.error,/позицию плана/);
  const saved = await submit(v,[linked,{...extra,quantity:2},{...item,quantity:1,plan_item_id:unknown.id}]);
  assert.equal(saved.status,201,JSON.stringify(saved.data));
  assert.equal(String(saved.data.report_items[0].plan_item_id),String(a.id));
  const parts = async () => (await card(first)).work_plan;
  let forecast = await parts(); let pos = forecast.items.find(x=>x.id===a.id);
  assert.deepEqual([pos.actual_quantity,pos.remaining_quantity,pos.excess_quantity,pos.finished],[7,3,0,false]);
  assert.equal(forecast.items.find(x=>x.id===unknown.id).finished,false);
  assert.equal(forecast.items.find(x=>x.id===unknown.id).remaining_quantity,null);
  assert.equal(forecast.extra_work[0].quantity,2);
  const elsewhere = await arrive(second);
  assert.equal((await submit(elsewhere,[linked])).status,400);
  const returned = await arrive(first);
  assert.equal((await submit(returned,[{...linked,quantity:5}])).status,201);
  pos = (await parts()).items.find(x=>x.id===a.id);
  assert.deepEqual([pos.actual_quantity,pos.remaining_quantity,pos.excess_quantity,pos.finished],[12,0,2,true]);
  const addition = await ctx.request(returned+'/report-additions',command({items:[{...linked,quantity:3}]}),one.token);
  assert.equal(addition.status,201);
  assert.equal((await parts()).items.find(x=>x.id===a.id).actual_quantity,15);
  assert.deepEqual((await ctx.request(path,undefined,one.token)).data.schedule.map(row=>row.work_date),days);
  const planner = await ctx.actor('planner.without.reports',['manage_assignments','view_objects']);
  const planOnly = (await ctx.request('/api/manager/objects/'+first,undefined,planner.token)).data.work_plan;
  assert.equal(planOnly.remaining_day_count,days.length);
  assert.equal((await parts()).remaining_day_count,days.length);
  assert.ok(planOnly.items.every(row=>!Object.hasOwn(row,'actual_quantity') && !Object.hasOwn(row,'finished')));
  const extraDate = await workDate(ctx.app.db,8);
  assert.equal((await patch(a.id,{version:1,work_dates:[...days,extraDate]})).status,409);
  const reduced = await patch(a.id,{version:1,work_dates:days.slice(0,1)});
  assert.equal(reduced.status,200);
  assert.equal(reduced.data.finished,true);
  assert.deepEqual(reduced.data.work_dates,days.slice(0,1));
}));

test('учебные даты, сдача и план менеджера изолированы от производственного календаря', async () => fixture(async ctx => {
  const {first,one,body,item,plan,card,days} = await setup(ctx);
  const prod = await plan();
  await plan(body,one,practicePath);
  const practice = () => ctx.request(practicePath,undefined,one.token);
  assert.deepEqual((await practice()).data.schedule.map(x=>x.work_date),days);
  const result = await ctx.request('/api/employee/practice-reports',command({object_id:first,items:[{...item,quantity:10}]}),one.token);
  assert.equal(result.status,201,JSON.stringify(result.data));
  const object = await card(first);
  assert.equal(object.practice_work_plan.items[0].actual_quantity,10);
  assert.equal(object.practice_work_plan.items[0].finished,true);
  assert.deepEqual(object.practice_work_plan.extra_work,[]);
  assert.equal(object.practice_work_plan.remaining_day_count,days.length);
  assert.deepEqual((await practice()).data.schedule.map(row=>row.work_date),days);
  assert.equal(object.work_plan.items[0].finished,false);
  assert.equal(object.work_plan.items[0].id,prod.id); assert.equal(object.work_plan.items[0].actual_quantity,null);
  assert.equal((await ctx.request(path,undefined,one.token)).data.schedule.length,3);
  const reportId = result.data.practice_report_id;
  const returned = await ctx.request('/api/manager/practice-reports/'+reportId+'/return',command({version:0,reason:'Уточните количество'}),ctx.owner);
  assert.equal(returned.status,200);
  const corrected = await ctx.request('/api/employee/practice-reports/'+reportId+'/correct',
    command({version:returned.data.version,item_id:1,item:{...item,quantity:4}}),one.token);
  assert.equal(corrected.status,200,JSON.stringify(corrected.data));
  const amended = (await practice()).data.items[0];
  assert.deepEqual([amended.actual_quantity,amended.finished],[4,false]);
}, {localArrivalPaused:true}));

for (const [mode,route,summaryKey] of [
  ['рабочий',path,'work_plan'],
  ['учебный',practicePath,'practice_work_plan'],
]) {
  test(mode + ' отчёт учитывается один раз только для своего сотрудника, объекта и существовавшего плана', async () => fixture(async ctx => {
    const {first,second,one,two,body,item,plan,card} = await setup(ctx);
    const practice = route === practicePath;
    const submit = async (worker,site,quantity) => {
      const items = [{...item,quantity}];
      let endpoint = '/api/employee/practice-reports';
      if (!practice) {
        const visit = await ctx.request('/api/employee/visits',command({object_id:site,...geo}),worker.token);
        assert.equal(visit.status,201,JSON.stringify(visit.data));
        endpoint = '/api/employee/visits/'+visit.data.visit_id+'/report';
      }
      const payload = command(practice ? {object_id:site,items} : {items});
      const result = await ctx.request(endpoint,payload,worker.token);
      assert.equal(result.status,201,JSON.stringify(result.data));
      assert.equal((await ctx.request(endpoint,payload,worker.token)).status,200);
    };
    await submit(one,first,3);
    const firstPlan = await plan(body,one,route);
    const secondPlan = await plan({...body,command_id:randomUUID(),location:'Второй корпус'},one,route);
    await submit(one,second,9);
    await submit(two,first,5);
    const before = (await card(first))[summaryKey];
    assert.ok(before.items.every(row=>row.actual_quantity === null));
    assert.deepEqual(before.extra_work.map(row=>row.quantity),[8]);
    await submit(one,first,14);
    const after = (await card(first))[summaryKey];
    assert.deepEqual(after.items.map(row=>row.id).sort(),[firstPlan.id,secondPlan.id].sort());
    for (const row of after.items) {
      assert.equal(row.actual_quantity,null);
      assert.equal(row.finished,false);
      assert.ok(row.shared_progress,'Нужен общий факт по нескольким подходящим позициям');
      assert.deepEqual(row.shared_progress.plan_ids.map(String).sort(),[firstPlan.id,secondPlan.id].map(String).sort());
      assert.equal(row.shared_progress.actual_quantity,14);
      assert.equal(row.shared_progress.planned_quantity,20);
      assert.equal(row.shared_progress.unallocated_quantity,14);
    }
    assert.deepEqual(after.extra_work.map(row=>row.quantity),[8]);
    const elsewhere = (await card(second))[summaryKey];
    assert.deepEqual(elsewhere.items,[]);
    assert.deepEqual(elsewhere.extra_work.map(row=>row.quantity),[9]);
  }, {localArrivalPaused:route === practicePath}));
}

test('сданная до плана работа остаётся вне плана, а новые строки дополнения в тот же день учитываются', async () => fixture(async ctx => {
  const {one,first,item,plan,card} = await setup(ctx);
  const arrival = await ctx.request('/api/employee/visits',command({object_id:first,...geo}),one.token);
  assert.equal(arrival.status,201);
  const visit = '/api/employee/visits/'+arrival.data.visit_id;
  const initial = await ctx.request(visit+'/report',command({items:[{...item,quantity:3}]}),one.token);
  assert.equal(initial.status,201);
  await plan();
  const addition = command({items:[{...item,quantity:4}]});
  assert.equal((await ctx.request(visit+'/report-additions',addition,one.token)).status,201);
  assert.equal((await ctx.request(visit+'/report-additions',addition,one.token)).status,200);
  const forecast = (await card(first)).work_plan;
  assert.deepEqual(forecast.extra_work.map(row=>row.quantity),[3]);
  assert.equal(forecast.items[0].actual_quantity,4);
  assert.equal(forecast.items[0].remaining_quantity,6);
}));

test('полный простой обнуляет факт по датам этого сотрудника только после сдачи отчёта', async () => fixture(async ctx => {
  const {first,one,two,body,plan,card} = await setup(ctx);
  const today = await workDate(ctx.app.db);
  const a = await plan({...body,work_dates:[today]});
  const other = await plan({...body,command_id:randomUUID(),work_dates:[today]},two);
  const future = await plan({...body,command_id:randomUUID()});
  const arrival = await ctx.request('/api/employee/visits',command({object_id:first,...geo}),one.token);
  const visit = '/api/employee/visits/'+arrival.data.visit_id;
  const problem = await ctx.request(visit+'/problem',command({reason:'Нет электропитания',full_day:true}),one.token);
  assert.equal(problem.status,201);
  const own = async () => (await card(first)).work_plan.items.find(x=>x.id===a.id);
  assert.equal((await own()).actual_quantity,null);
  assert.equal((await ctx.request(visit+'/report',command({items:[]}),one.token)).status,201);
  const idle = await own();
  assert.deepEqual([idle.actual_quantity,idle.remaining_quantity,idle.finished],[0,10,false]);
  for (const row of (await card(first)).work_plan.items.filter(x=>[other.id,future.id].includes(x.id))) assert.equal(row.actual_quantity,null);
}));

test('явное переназначение бригадиром корректирует даты, исходный прогноз и работа на другом объекте сохраняются', async () => fixture(async ctx => {
  const {first,second,one,body,days,plan,card,patch} = await setup(ctx);
  const a = await plan({...body,work_dates:[days[0]]});
  const manual = await ctx.request('/api/manager/work-day/assignments',{date:days[0],employee_id:one.employeeId,object_id:second},ctx.owner);
  assert.equal(manual.status,200);
  const modified = (await card(first)).work_plan.items[0];
  assert.deepEqual(modified.work_dates,[]); assert.deepEqual(modified.original_dates,[days[0]]); assert.equal(modified.version,2);
  assert.equal((await patch(a.id,{version:1,work_dates:[]})).status,409);
  assert.equal((await patch(a.id,{version:2,work_dates:[]})).status,200);
  assert.equal((await card(first)).work_plan.items[0].finished,false);
  assert.equal((await card(second)).completion_checks.reports_pending,1);
}));

test('назначение бригадира, открытое до записи плана, не затирает занятый сотрудником день', async () => fixture(async ctx => {
  const {first,second,one,body,days,card} = await setup(ctx);
  const db=ctx.app.db;
  const waitForBlock = async blocker => {
    const deadline=Date.now()+7000;
    while (Date.now()<deadline) {
      const waiting=await db.prepare('SELECT pid FROM pg_stat_activity WHERE ?::integer=ANY(pg_blocking_pids(pid)) LIMIT 1').get(blocker);
      if (waiting) return waiting.pid;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.fail('Ожидалась конкурирующая запись календаря');
  };
  let employeeWrite, managerWrite;
  try {
    await db.transaction(async tx=>{
      const blocker=await tx.prepare('SELECT pg_backend_pid() AS pid FROM work_objects WHERE id=? FOR UPDATE').get(first);
      employeeWrite=ctx.request(path,{...body,work_dates:[days[0]]},one.token);
      const employeeBackend=await waitForBlock(blocker.pid);
      managerWrite=ctx.request('/api/manager/work-day/assignments',{employee_id:one.employeeId,object_id:second,date:days[0]},ctx.owner);
      await waitForBlock(employeeBackend);
    });
  } finally {
    await Promise.allSettled([employeeWrite,managerWrite]);
  }
  assert.equal((await employeeWrite).status,201); assert.equal((await managerWrite).status,409);
  const schedule=(await ctx.request(path,undefined,one.token)).data.schedule;
  assert.equal(schedule.length,1); assert.equal(schedule[0].object_id,first);
  assert.equal((await card(second)).completion_checks.reports_pending,0);
}));

test('самостоятельный отчёт и исправление 20 на 2 пересчитывают план один раз и сохраняют историю отчёта', async () => fixture(async ctx => {
  const {one,first,plan,item,card} = await setup(ctx);
  await plan();
  const visited = await ctx.request('/api/employee/visits',command({object_id:first,...geo}),one.token);
  const visit = '/api/employee/visits/'+visited.data.visit_id;
  const work = {...item,quantity:20};
  const report = await ctx.request(visit+'/report',command({items:[work]}),one.token);
  assert.equal(report.status,201);
  let object = await card(first);
  const reportId = object.work_history[0].report_id;
  assert.equal(object.work_plan.items[0].actual_quantity,20);
  assert.equal(object.work_plan.items[0].finished,true);
  assert.deepEqual(object.work_plan.extra_work,[]);
  const returned = await ctx.request('/api/manager/reports/'+reportId+'/return',command({version:0,reason:'В журнале указано два отверстия.'}),ctx.owner);
  assert.equal(returned.status,200);
  const fix = command({version:returned.data.version,item_id:report.data.report_items[0].id,item:{...work,quantity:2}});
  const correction = '/api/employee/reports/'+reportId+'/correct';
  assert.equal((await ctx.request(correction,fix,one.token)).status,200);
  assert.equal((await ctx.request(correction,fix,one.token)).status,200);
  object = await card(first);
  assert.deepEqual([object.work_plan.items[0].actual_quantity,object.work_plan.items[0].remaining_quantity,object.work_history[0].quantity],[2,8,2]);
  assert.equal(object.work_plan.items[0].finished,false);
  assert.deepEqual(object.work_plan.extra_work,[]);
  assert.equal(object.work_history[0].revision.history.at(-1).before_item.quantity,20);
}));
