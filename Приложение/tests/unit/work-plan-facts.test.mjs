import assert from 'node:assert/strict';
import test from 'node:test';
import { calculatePlanFacts } from '../../src/server/work/work-plan-facts.mjs';

const common = {employee_id:'1', object_id:'1', catalog_item_id:'1', work_name:'Бурение', unit:'шт'};
const at = day => `2026-06-${String(day).padStart(2,'0')}`;
const plan = (id, day) => ({...common, id, planned_quantity:5, created_work_date:at(day),
  history:[{changed_at:at(day)+'T00:00:00Z'}]});
const work = (quantity, day) => ({...common, quantity, work_date:at(day), submitted_at:at(day)+'T01:00:00Z'});

test('достигнутый общий объём остаётся в прежних позициях при последующих планах того же вида', () => {
  const [a,b,c,d,e] = [plan('1',1),plan('2',1),plan('3',3),plan('4',5),plan('5',5)];
  const extras = calculatePlanFacts([a,b,c,d,e],
    [work(10,2),work(5,3),work(2,4),work(3,5),work(5,6)]);
  assert.deepEqual(extras,[]);
  assert.deepEqual([a.actual_quantity,b.actual_quantity,c.actual_quantity,d.actual_quantity,e.actual_quantity],
    [null,null,7,null,null]);
  assert.deepEqual(a.shared_progress.plan_ids,['1','2']);
  assert.equal(b.shared_progress.actual_quantity,10);
  assert.equal(c.excess_quantity,2);
  assert.deepEqual(d.shared_progress.plan_ids,['4','5']);
  assert.equal(e.shared_progress.actual_quantity,8);
});

test('пересекающиеся незакрытые позиции дают один общий итог без потери уже однозначного факта', () => {
  const [a,b,c] = [plan('1',1),plan('2',2),plan('3',3)];
  calculatePlanFacts([a,b,c],[work(2,1),work(4,2),work(3,3)]);
  assert.equal(a.actual_quantity,2);
  assert.equal(c.shared_progress.planned_quantity,15);
  assert.equal(b.shared_progress.actual_quantity,9);
  assert.equal(b.shared_progress.unallocated_quantity,7);
});

test('старая позиция без объёма и новая с объёмом учитывают неоднозначный факт вместе', () => {
  const previous = {...plan('1',1),planned_quantity:null};
  const current = plan('2',2);
  calculatePlanFacts([previous,current],[work(5,3)]);
  assert.equal(current.finished,false);
  assert.equal(current.actual_quantity,null);
  assert.deepEqual(current.shared_progress.plan_ids,['1','2']);
  assert.deepEqual(previous.shared_progress,current.shared_progress);
  assert.equal(current.shared_progress.actual_quantity,5);
  assert.equal(current.shared_progress.planned_quantity,null);
});

test('известное перевыполнение одной позиции не освобождает остаток работ на другом этаже', () => {
  const [a,b,c] = [plan('1',1),plan('2',1),plan('3',4)];
  calculatePlanFacts([a,b,c],[work(1,2),{...work(20,3),plan_item_id:a.id},work(5,5)]);
  assert.equal(a.finished,true);
  assert.equal(b.finished,false);
  assert.equal(c.finished,false);
  assert.equal(c.actual_quantity,null);
  assert.equal(c.shared_progress.actual_quantity,26);
});
