import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fixture} from './work-cabinet-fixture.mjs';

test('автор исправляет возвращённую строку 20 → 2 один раз, причина и исходный факт сохраняются', async()=>fixture(async({app,request,actor,owner,create})=>{
  const one=await actor('revision.author',['employee_cabinet']);
  const two=await actor('revision.other',['employee_cabinet']);
  const site=await create({name:'Объект корректировок',address:'Тестовый адрес',address_verified:true,latitude:43.1,longitude:131.9,radius:200,work_without_contract:true});
  assert.equal((await request('/api/manager/objects/'+site.id+'/release',{version:site.version},owner)).status,200);
  const arrival=await request('/api/employee/visits',{command_id:randomUUID(),object_id:site.id,latitude:43.1,longitude:131.9,accuracy:5},one.token);
  const visitId=arrival.data.assignment?.visit_id || arrival.data.visit_id || arrival.data.id;
  assert.ok(visitId,JSON.stringify(arrival.data));
  const catalog=(await request('/api/employee/work-catalog',undefined,one.token)).data;
  const item={catalog_item_id:catalog.works.find(w=>w.shape==='round').id,purpose_id:catalog.purposes[0].id,location_level_type:'roof',diameter_mm:100,thickness_mm:180,position:'floor',quantity:20,material:'Бетон',depth_mm:180,equipment_serial:'TEST-1'};
  const saved=await request('/api/employee/visits/'+visitId+'/report',{command_id:randomUUID(),items:[item]},one.token);
  assert.equal(saved.status,201,JSON.stringify(saved.data));
  const {id}=await app.db.prepare('SELECT id FROM work_day_reports WHERE visit_id=?').get(visitId);
  const {id:line}=await app.db.prepare('SELECT id FROM work_report_items WHERE report_id=?').get(id);
  const ret='/api/manager/reports/'+id+'/return', fix='/api/employee/reports/'+id+'/correct';
  const payload={command_id:randomUUID(),version:0,reason:'Проверьте количество по схеме'};
  assert.equal((await request(ret,payload,two.token)).status,403);
  assert.equal((await request(ret,payload,owner)).status,200);
  const change={command_id:randomUUID(),version:1,item_id:line,item:{...item,quantity:2,equipment_serial:'ИСПР-2'}};
  assert.equal((await request(fix,change,two.token)).status,404);
  assert.equal((await request(fix,{...change,item:{...item,quantity:0}},one.token)).status,400);
  assert.equal((await request(fix,change,one.token)).status,200);
  assert.equal((await request(fix,change,one.token)).status,200);
  assert.equal((await request(fix,{...change,command_id:randomUUID()},one.token)).status,409);
  const record=(await request('/api/employee/visits/'+visitId,undefined,one.token)).data.assignment;
  assert.equal(record.report_items[0].quantity,2);
  assert.equal(record.revision.history.length,2);
  assert.equal(record.revision.history.at(-1).before_item.quantity,20);
  assert.equal(record.revision.history.at(-1).after_item.quantity,2);
  const card=(await request('/api/manager/objects/'+site.id,undefined,owner)).data;
  assert.equal(card.work_history[0].quantity,2);
  const summary=(await request('/api/manager/objects/'+site.id+'/warehouse',undefined,owner)).data;
  assert.deepEqual(summary.work_equipment,[{
    work_name:record.report_items[0].work_name,
    equipment:[{id:null,name:'Машина по отчёту',inventory_number:null,serial_number:'ИСПР-2'}],
  }]);
}));
