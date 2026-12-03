import assert from 'node:assert/strict';
import test from 'node:test';
import * as view from '../../public/manager/employee/employee-work-plan.js';

const today = '2026-11-26';
test('один день нового плана выбирается одним видимым полем даты', () => {
  const html = view.planPanel('new',null,{date:today},[{id:'1',name:'Север'}],[{id:'2',name:'Проём'}]);
  assert.match(html,/<details data-plan-separate hidden>/);
  assert.match(html,/class="wp-calendar-preview"[^>]* hidden>/);
});
function calendar(dates) {
  const plan = {id:'1', planned_quantity:5, work_dates:dates};
  return view.planPanel('edit',plan,{date:today},[],[]);
}

test('шесть последовательных выходов показывают одно поле начала, период и попавшие в него дни недели', () => {
  const html = calendar(['2026-11-27','2026-11-28','2026-11-29','2026-11-30','2026-12-01','2026-12-02']);
  const [main, separate] = html.split('<details data-plan-separate');
  assert.equal((main.match(/type="date"/g) || []).length,1);
  assert.match(main,/Первый выход/);
  assert.match(main,/Сколько дней/);
  assert.match(main,/пт, сб, вс, пн, вт, ср/);
  assert.match(separate,/Выбрать отдельные даты/);
  assert.match(separate,/button[^>]+data-plan-clear[^>]*>Снять будущие выходы</);
  assert.doesNotMatch(html,/Укажите 0/);
  assert.equal((separate.match(/name="work_date"/g) || []).length,6);
});

test('график с перерывом показывает только назначенные выходы, сводка доступна до раскрытия отдельных дат', () => {
  const html = calendar(['2026-11-27','2026-11-30']);
  const [main, separate] = html.split('<details data-plan-separate');
  assert.match(main,/data-plan-period[^>]*>[^<]*27 ноября[^<]*30 ноября/);
  assert.match(main,/data-plan-start-row hidden/);
  assert.ok(separate);
  assert.doesNotMatch(separate,/name="work_date" value="2026-11-2[89]"/);
});

test('увеличение числа выходов сохраняет вручную выбранные дни, добавляя после самого позднего', () => {
  assert.deepEqual(view.resizePlanDates(['2026-12-02','2026-11-27'],4,'2026-11-27'),
    ['2026-12-02','2026-11-27','2026-12-03','2026-12-04']);
  assert.deepEqual(view.resizePlanDates(['9999-12-31'],2,'2026-11-27'),['9999-12-31','']);
  assert.deepEqual(view.resizePlanDates([],2,'2026-11-27'),['2026-11-27','2026-11-28']);
});

test('пустой будущий график можно открыть и сохранить без обязательной даты начала', () => {
  const html = calendar([today]);
  assert.match(html,/data-plan-start-row hidden/);
  assert.match(html,/<input type="date" name="plan_start"[^>]* disabled>/);
  assert.match(html,/data-plan-period>Будущие выходы не выбраны</);
});

test('после полуночи неизменённый старый черновик повторяет точный плоский POST и его идентификатор', () => {
  const item = {catalog_item_id:'3',location:'Этаж',equipment:'Установка',planned_quantity:2};
  const sent = {object_id:'1',...item,work_dates:['2026-11-28','2026-11-26']};
  const current = {object_id:'1',items:[item],work_dates:['2026-11-26','2026-11-28']};
  const old = {command:'original',lastPayload:JSON.stringify(sent)};
  assert.ok(view.planSubmissionDates('new',null,'2026-11-27',current.work_dates).error);
  assert.deepEqual(view.pendingPlanRetry(current,old,2,null),{body:sent,command:'original'});
});

test('повтор недоступен после правки, отказа сервера или расхождения полей, количества и даты начала', () => {
  const sent = {object_id:'1',items:[{catalog_item_id:'3',location:'Этаж',equipment:'Установка',planned_quantity:2}],work_dates:['2026-11-26']};
  const draft = {command:'key',lastPayload:JSON.stringify(sent)};
  for (const [current,saved,count,start] of [
    [sent,{...draft,retryAllowed:false},1,null],
    [sent,{...draft,lastPayload:'broken'},1,null],
    [{...sent,object_id:'2'},draft,1,null],
    [{...sent,items:[{...sent.items[0],planned_quantity:3}]},draft,1,null],
    [sent,draft,0,null],[sent,draft,1,''],[sent,draft,1,'2026-11-27'],
  ]) assert.equal(view.pendingPlanRetry(current,saved,count,start),null);
});
