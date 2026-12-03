import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixture } from './work-cabinet-fixture.mjs';

test('выданная машина остаётся за сотрудником до приёмки коллегой', async () => fixture(async ({ app, request, actor, owner }) => {
  const sender = await actor('custody.sender', ['employee_cabinet']);
  const receiver = await actor('custody.receiver', ['employee_cabinet']);
  const outsider = await actor('custody.outsider', ['employee_cabinet']);
  const desk = (await request('/api/manager/warehouse', undefined, owner)).data;
  const base = desk.places.find(row => row.kind === 'base');
  const unit = await request('/api/manager/equipment', {name:'Учебная бурилка', inventory_number:'EQ-01', equipment_type:'Бурилка', warehouse_place_id:base.id}, owner);
  assert.equal(unit.status, 201);
  const employeePlace = desk.places.find(row => row.employee_id === sender.employeeId);
  assert.ok(employeePlace, 'у сотрудника есть собственный остаток');
  const transfer = body => request('/api/manager/warehouse/equipment/movements', {equipment_id:unit.data.id,...body},owner);
  assert.equal((await transfer({place_id:employeePlace.id})).status,200);
  const kit = async member => (await request('/api/employee/stock',undefined,member.token)).data;
  assert.equal((await kit(sender)).equipment[0].id, unit.data.id);
  const revision = async member => (await kit(member)).equipment[0].custody_revision;
  const issued = await revision(sender);
  assert.match(issued, /^\d+:\d+$/);
  await app.db.prepare('UPDATE work_equipment SET name=?, updated_at=? WHERE id=?').run('Учебная машина', new Date().toISOString(), unit.data.id);
  assert.equal(await revision(sender), issued);
  const offer = () => request('/api/employee/equipment/'+unit.data.id+'/transfer',{recipient_employee_id:receiver.employeeId},sender.token);
  assert.equal((await offer()).status,200);
  let handoff = (await kit(receiver)).incoming[0];
  assert.equal((await kit(sender)).equipment.length,1);
  const decide=(actor,body)=>request('/api/employee/equipment-transfers/'+handoff.id,body,actor.token);
  assert.equal((await decide(outsider,{decision:'accepted'})).status,403);
  assert.equal((await decide(receiver,{decision:'refused',note:'Требуется очистка'})).status,200);
  assert.equal((await kit(sender)).equipment.length,1);
  const refused = await revision(sender);
  assert.equal(refused.split(':')[0], issued.split(':')[0]);
  assert.notEqual(refused.split(':')[1], issued.split(':')[1]);
  assert.equal((await offer()).status,200);
  handoff=(await kit(receiver)).incoming[0];
  const accepted=await Promise.all([decide(receiver,{decision:'accepted',note:'Принял'}),decide(receiver,{decision:'accepted',note:'Принял'})]);
  assert.deepEqual(accepted.map(r=>r.status),[200,200]);
  assert.equal((await kit(receiver)).equipment[0].id,unit.data.id);
  assert.deepEqual((await kit(sender)).equipment,[]);
  assert.equal((await app.db.prepare("SELECT count(*)::int AS n FROM equipment_handoffs WHERE status='accepted'").get()).n,1);
  const back = await request('/api/employee/equipment/'+unit.data.id+'/transfer',{recipient_employee_id:sender.employeeId},receiver.token);
  assert.equal(back.status,200);
  assert.equal((await request('/api/employee/equipment-transfers/'+back.data.id,{decision:'accepted'},sender.token)).status,200);
  assert.notEqual(await revision(sender), refused);
}));

async function issuedEquipment({request,actor,owner}) {
  const sender=await actor('fact.sender',['employee_cabinet']);
  const receiver=await actor('fact.receiver',['employee_cabinet']);
  const observer=await actor('fact.store',['employee_cabinet','view_warehouse','manage_warehouse']);
  const desk=async ()=>(await request('/api/manager/warehouse',undefined,owner)).data;
  const {places}=await desk();
  const place=employee=>places.find(row=>row.employee_id===employee.employeeId);
  const make=async inventory_number=>{
    const row=await request('/api/manager/equipment',{name:'Дрель',inventory_number,equipment_type:'Дрель',warehouse_place_id:place(sender).id},owner);
    assert.equal(row.status,201);
    return row.data.id;
  };
  const unit=await make('Ф-01');
  const kit=async member=>(await request('/api/employee/stock',undefined,member.token)).data;
  const transfer=(member,body,key=unit)=>request('/api/employee/equipment/'+key+'/transfer',body,member.token);
  const resolve=(member,handoff,decision,details={})=>request('/api/employee/equipment-transfers/'+handoff,{decision,...details},member.token);
  return {sender,receiver,observer,desk,places,make,unit,kit,transfer,resolve};
}

test('перевозчик отмечает выезд и прибытие за себя, повтор не меняет место повторно',()=>fixture(async ctx=>{
  const {sender,observer,desk,places,make,unit,kit,transfer}=await issuedEquipment(ctx);
  const start={action:'depart',destination:'service',courier_employee_id:observer.employeeId,command_id:randomUUID()};
  const finish={action:'arrive',destination:'service',command_id:randomUUID()};
  const issued=(await kit(sender)).equipment[0].custody_revision.split(':');
  assert.equal((await transfer(observer,start)).status,403);
  const departure=await transfer(sender,start);
  assert.equal(departure.status,200);
  const transit=(await kit(sender)).equipment[0];
  const inTransit=transit.custody_revision.split(':');
  assert.notEqual(inTransit[0], issued[0]);
  assert.equal(inTransit[1], issued[1]);
  assert.equal(transit.holder_employee_id,sender.employeeId);
  assert.equal(transit.transport_destination_kind,'service');
  assert.equal((await transfer(sender,{...finish,destination:'base'})).status,409);
  assert.equal((await transfer(observer,finish)).status,403);
  const arrival=await transfer(sender,finish);
  assert.equal(arrival.status,200);
  assert.deepEqual((await transfer(sender,start)).data,departure.data);
  assert.deepEqual((await transfer(sender,finish)).data,arrival.data);
  assert.equal((await transfer(sender,start,await make('Ф-02'))).status,409);
  const state=(await desk()).equipment.find(row=>row.id===unit);
  assert.equal(state.kind,'service');
  assert.equal(state.holder_employee_id,null);
  assert.equal((await ctx.request('/api/manager/warehouse/equipment/movements',{equipment_id:unit,place_id:places.find(p=>p.kind==='base').id,transport:true,courier_employee_id:sender.employeeId},ctx.owner)).status,200);
  assert.equal((await kit(sender)).equipment.find(row=>row.id===unit).transport_destination_kind,'base');
  assert.equal((await transfer(sender,{action:'arrive',destination:'base',command_id:randomUUID()})).status,200);
  assert.equal((await desk()).equipment.find(row=>row.id===unit).kind,'base');
}));

test('прямая передача сохраняет решение, приватность фотографии и замечания, историю и ключ повтора',()=>fixture(async ctx=>{
  const {sender,receiver,observer,desk,unit,kit,transfer,resolve}=await issuedEquipment(ctx);
  const input={recipient_employee_id:receiver.employeeId,command_id:randomUUID()};
  const offer=await transfer(sender,input);
  const handoff=offer.data.id;
  const photo={name:'состояние.png',mime:'image/png',data_base64:'iVBORw0KGgo='};
  const details={note:'Замечание получателя',photo};
  const result=await resolve(receiver,handoff,'accepted',details);
  assert.equal(result.status,200);
  assert.deepEqual((await resolve(receiver,handoff,'accepted',details)).data,result.data);
  assert.deepEqual((await transfer(sender,input)).data,offer.data);
  assert.equal((await transfer(sender,{...input,recipient_employee_id:observer.employeeId})).status,409);
  const path='/api/warehouse/equipment-handoffs/'+handoff+'/photo';
  for (const member of [sender,receiver]) {
    assert.deepEqual((await ctx.request(path,undefined,member.token)).data,photo);
    const record=(await kit(member)).history[0];
    assert.equal(record.note,details.note);
    assert.ok(record.opened_at && record.resolved_at && record.has_photo);
  }
  assert.equal((await ctx.request(path,undefined,observer.token)).status,404);
  const journal=(await desk()).equipment_movements.filter(row=>row.equipment_id===unit);
  assert.ok(journal.some(row=>row.handoff_status==='accepted'));
  assert.ok(!JSON.stringify(journal).includes(details.note));
  // Старые записи дублировали личное замечание в причине складского движения.
  await ctx.app.db.prepare('UPDATE warehouse_equipment_movements SET reason=? WHERE equipment_id=? AND from_place_id IS NOT NULL').run(details.note,unit);
  assert.ok(!JSON.stringify((await desk()).equipment_movements).includes(details.note));
}));

test('прямую передачу может отменить держатель или склад при выключенном кабинете получателя',()=>fixture(async ctx=>{
  const {sender,receiver,observer,desk,unit,kit,transfer,resolve}=await issuedEquipment(ctx);
  const open=async ()=>(await transfer(sender,{recipient_employee_id:receiver.employeeId,command_id:randomUUID()})).data.id;
  const first=await open();
  assert.equal((await resolve(receiver,first,'cancelled')).status,403);
  assert.equal((await resolve(observer,first,'cancelled')).status,403);
  const decisions=await Promise.all([resolve(sender,first,'cancelled'),resolve(receiver,first,'refused')]);
  assert.deepEqual(decisions.map(r=>r.status).sort(),[200,409]);
  assert.equal((await kit(sender)).equipment[0].id,unit);
  const second=await open();
  await ctx.app.db.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='employee_cabinet'").run(receiver.userId);
  const url='/api/manager/warehouse/equipment-handoffs/'+second+'/cancel';
  assert.equal((await ctx.request(url,{},sender.token)).status,403);
  assert.equal((await ctx.request(url,{},observer.token)).status,200);
  assert.equal((await kit(sender)).history[0].status,'cancelled');
  assert.equal((await desk()).equipment.find(row=>row.id===unit).pending_transfer_id,null);
}));

test('склад учитывает исходное место из открытой карточки и возвращает первый ответ на повтор',()=>fixture(async ctx=>{
  const {sender,places,unit,desk}=await issuedEquipment(ctx);
  const initial=places.find(p=>p.employee_id===sender.employeeId).id;
  const base=places.find(p=>p.kind==='base').id;
  const service=places.find(p=>p.kind==='service').id;
  const move=body=>ctx.request('/api/manager/warehouse/equipment/movements',{equipment_id:unit,...body},ctx.owner);
  const first={expected_place_id:initial,place_id:base,command_id:randomUUID()};
  assert.equal((await move(first)).status,200);
  assert.equal((await move({expected_place_id:base,place_id:service,command_id:randomUUID()})).status,200);
  assert.equal((await move(first)).data.warehouse_place_id,base);
  for (const expected_place_id of [initial,null]) {
    assert.equal((await move({expected_place_id,place_id:base,command_id:randomUUID()})).status,409);
  }
  assert.equal((await desk()).equipment.find(row=>row.id===unit).kind,'service');
}));
