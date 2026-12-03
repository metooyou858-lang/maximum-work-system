import test from 'node:test';
import assert from 'node:assert/strict';
import {parseEmployeeRoute, reportsPage} from '../../public/manager/employee/employee-cabinet.js';
import * as view from '../../public/manager/employee/employee-work-plan.js';

const today = '2026-11-27';
const plan = {id:'25', version:1, object_id:'4', object_name:'Корпус А', work_name:'Бурение', finished:false,
  planned_quantity:10, location:'Этаж 3', equipment:'Установка 12', unit:'шт',
  work_dates:['2026-11-26',today,'2026-11-29','2026-12-02']};
const data = {date:today, items:[plan], schedule:[{work_date:today,object_id:'4',object_name:'Корпус А'}]};
const sites = [{id:'4',name:'Корпус А'}];
const works = [{id:'6',name:'Бурение',unit:'шт'}];

test('план доступен из журнала до первого назначения и посещения', () => {
  assert.deepEqual(parseEmployeeRoute('#employee/reports/plan'), {section:'workPlan',id:''});
  const journal = reportsPage({day:{date:'2026-11-27'}});
  assert.match(journal, /<button\b[^>]*type="button"[^>]*data-employee-route="#employee\/reports\/plan"[^>]*>Открыть план работ<\/button>/);
});

test('из обзора отдельно открываются новая работа, расписание и действия по выбранной позиции', () => {
  const page = view.workPlanPage(data,sites,works);
  for (const mode of ['new','edit','schedule']) {
    assert.match(page,new RegExp('<button\\b[^>]*data-plan-open="' + mode + '"'));
  }
  assert.doesNotMatch(page,/data-plan-open="(?:append|finish)"|Добавить дни|Завершить работу/);
  assert.match(page,/data-plan-id="25"/);
  assert.doesNotMatch(page,/<form\b/);
});

test('пустой план предлагает запланировать конкретную работу', () => {
  const page = view.workPlanPage({...data,items:[],schedule:[]},sites,works);
  assert.match(page, /data-plan-open="new"[^>]*>Составить план</);
  assert.equal((page.match(/data-plan-open=/g) || []).length,1);
});

test('непрерывный график на стыке месяцев читается одним диапазоном, источник выполнения виден', () => {
  const row = {...plan,work_dates:view.nextDates('2026-11-28',6)};
  const page = view.workPlanPage({...data,items:[row]},sites,works);
  assert.match(page.replace(/<[^>]+>/g,''),/28 ноября – 3 декабря · 6 дней/);
  assert.match(page,/Отчёта по работе пока нет/);
});

test('у работы без исходного объёма можно только снять будущие выходы', () => {
  const legacy = {...plan,planned_quantity:null};
  const page = view.workPlanPage({...data,items:[legacy]},sites,works);
  assert.doesNotMatch(page,/data-plan-open="(?:append|edit)"/);
  assert.match(page,/data-plan-open="release"/);
  assert.match(page,/Объём заранее не указан/);
});

test('общий график показывает объект и объёмы только входящих в этот план работ', () => {
  const position = {...plan,group_id:'a',actual_quantity:7,remaining_quantity:3};
  const second = {...plan,id:'26',group_id:'a',work_name:'Проём',planned_quantity:2};
  const unrelated = {...plan,id:'27',group_id:'b',work_name:'Резка стены'};
  const edit = view.planPanel('edit',position,{...data,items:[position,second,unrelated]},sites,works);
  const context = edit.split('<form')[0];
  for (const value of ['Бурение','Корпус А','Этаж 3','10','Осталось','3','Проём','2']) {
    assert.ok(context.includes(value),value);
  }
  assert.doesNotMatch(context,/Резка стены|Даты выходов|Деморежим/);
  assert.doesNotMatch(view.planPanel('edit',{...position,actual_quantity:null,remaining_quantity:null},data,sites,works),/Осталось/);
});

test('новый план позволяет добавить ещё одну работу с общими объектом и днями', () => {
  const form = view.planPanel('new',null,{...data,practice:true},sites,works);
  assert.match(form,/data-plan-add-item/);
  assert.match(form,/data-plan-item\b/);
  assert.match(form,/Сохранить план/);
  assert.equal((form.match(/name="object_id"/g)||[]).length,1);
  assert.equal((form.match(/name="count"/g)||[]).length,1);
  assert.doesNotMatch(form,/Место работы<|Работа и оборудование|Деморежим/);
});

test('дополнение сохранённого плана открывает только поля новых работ и показывает унаследованные выходы', () => {
  const html = view.planPanel('add-work',plan,data,sites,works);
  assert.match(html,/data-plan-form="add-work"/);
  assert.match(html,/Корпус А/);
  assert.match(html,/Выходы по плану/);
  assert.match(html,/name="planned_quantity"/);
  assert.match(html,/Добавить в план/);
  assert.doesNotMatch(html,/name="(?:object_id|plan_start|count|work_date)"/);
});

test('неподтверждённое добавление ещё одной работы повторяет прежнюю версию и ключ', () => {
  const body = {version:3,items:[{catalog_item_id:'6',location:'Этаж 3',equipment:'Установка',planned_quantity:2}]};
  const saved = {command:'old',lastPayload:JSON.stringify(body),retryAllowed:true};
  assert.deepEqual(view.pendingAddedWork(body.items,saved),{body,command:'old'});
  assert.equal(view.pendingAddedWork([{...body.items[0],planned_quantity:4}],saved),null);
  assert.equal(view.pendingAddedWork(body.items,{...saved,retryAllowed:false}),null);
});

test('прежний однотипный черновик после потери ответа повторяет именно исходную команду', () => {
  const item = {catalog_item_id:'6',location:'Этаж 3',equipment:'Установка',planned_quantity:10};
  const old = {object_id:'4',...item,work_dates:[today]};
  const payload = {object_id:'4',items:[item],work_dates:[today]};
  const saved = {command:'same',lastPayload:JSON.stringify(old)};
  assert.deepEqual(view.preparePlanCommand(payload,saved),{body:old,command:'same'});
  assert.notEqual(view.preparePlanCommand({...payload,items:[item,item]},saved).command,'same');
});

test('у мастера обе работы одного плана перечислены при единственном общем графике', () => {
  const first = {...plan,group_id:'group',original_dates:plan.work_dates};
  const second = {...first,id:'26',work_name:'Проём',planned_quantity:2};
  const html = view.planRows([first,second],{manager:true});
  assert.equal((html.match(/Даты выходов/g)||[]).length,1);
  assert.equal((html.match(/Корпус А/g)||[]).length,1);
  for (const value of ['Бурение','Проём','10','2']) assert.ok(html.includes(value), value);
});

test('мастер видит новые и снятые выходы у самой работы с её объёмом и объектом', () => {
  const row = {...plan,employee_name:'Иван',original_dates:['2026-11-28','2026-11-30'],work_dates:['2026-11-28','2026-12-02']};
  const html = view.planRows([row],{manager:true});
  for (const value of ['Бурение','Корпус А','Этаж 3','Иван','10','Установка 12']) assert.ok(html.includes(value),value);
  assert.match(html,/Добавлены выходы[^<]*<[^>]+>[^<]*2 декабря/);
  assert.match(html,/Сняты выходы[^<]*<[^>]+>[^<]*30 ноября/);
  assert.doesNotMatch(html,/Факт|Выполнено|Осталось/);
  assert.doesNotMatch(view.planRows([{...row,original_dates:row.work_dates}],{manager:true}),/Добавлены выходы|Сняты выходы/);
});

test('новая работа и изменение будущих дней открывают разные наборы полей и границы дат', () => {
  const create = view.planPanel('new',null,data,sites,works);
  for (const field of ['object_id','catalog_item_id','location','equipment','planned_quantity']) {
    assert.match(create,new RegExp('name="' + field + '"'));
  }
  assert.match(create,/<input\b(?=[^>]*name="work_date")(?=[^>]*value="2026-11-27")(?=[^>]*min="2026-11-27")[^>]*>/);
  assert.match(create,/<input\b(?=[^>]*name="planned_quantity")(?=[^>]*\brequired\b)(?=[^>]*min="1")(?=[^>]*max="2147483647")(?=[^>]*step="1")[^>]*>/);
  assert.doesNotMatch(create,/необязательно/);
  const edit = view.planPanel('edit',plan,data,sites,works);
  assert.doesNotMatch(edit,/name="(?:object_id|catalog_item_id)"/);
  assert.match(edit,/<input\b(?=[^>]*name="count")(?=[^>]*min="0")[^>]*>/);
  const available = [...edit.matchAll(/<input\b[^>]*name="work_date"[^>]*>/g)].map(match => match[0]);
  assert.equal(available.length,2);
  assert.ok(available.every(field => field.includes('min="2026-11-28"')));
  assert.match(available[0],/value="2026-11-29"/);
  assert.match(available[1],/value="2026-12-02"/);
});

test('выполненная по отчётам позиция остаётся в журнале, сотрудник может снять будущие выходы', () => {
  const confirmed = {...plan,planned_quantity:10,actual_quantity:12,remaining_quantity:0,finished:true};
  const page = view.workPlanPage({...data,items:[confirmed]},sites,works);
  const archive = page.match(/<details\b([^>]*)>\s*<summary\b[^>]*>([\s\S]*?)<\/summary>([\s\S]*?)<\/details>/);
  assert.ok(archive,'Выполненные работы собраны в архиве');
  assert.doesNotMatch(archive[1],/\bopen\b/);
  assert.match(archive[2],/Выполнено по отчётам/);
  assert.match(archive[2],/Можно снять будущие выходы/i);
  assert.match(archive[3],/Корпус А[\s\S]*Бурение[\s\S]*data-plan-open="release"[^>]*data-plan-id="25"/);
  assert.doesNotMatch(page,/Пока нет запланированных работ/);
  assert.doesNotMatch(page,/data-plan-open="(?:append|edit|finish)"/);
  assert.match(page,/data-plan-open="release"/);
  assert.doesNotMatch(view.workPlanPage({...data,items:[{...confirmed,work_dates:[today]}]},sites,works),/data-plan-open="release"/);
});

test('при обновлении кабинета старый ручной флаг не переопределяет отчётный остаток', () => {
  const asPage = fields => view.workPlanPage({...data,items:[{...plan,planned_quantity:10,...fields}]},sites,works);
  assert.doesNotMatch(asPage({finished:true,actual_quantity:null,remaining_quantity:null}),/Выполнено по отчётам/);
  assert.doesNotMatch(asPage({finished:true,actual_quantity:7,remaining_quantity:3}),/Выполнено по отчётам|Ниже плана/);
  assert.match(asPage({finished:false,actual_quantity:12,remaining_quantity:0}),/Выполнено по отчётам/);
});

test('с выполненной работы можно снять лишь выбранные будущие выходы', () => {
  const confirmed = {...plan,finished:true};
  const page = view.planPanel('release',confirmed,data,sites,works);
  const choices = [...page.matchAll(/<input\b[^>]*name="release_date"[^>]*value="([^"]+)"[^>]*>/g)].map(match => match[1]);
  assert.deepEqual(choices,['2026-11-29','2026-12-02']);
  assert.doesNotMatch(page,/name="work_date"|name="count"| checked/);
  assert.deepEqual(view.planSubmissionDates('release',confirmed,today,['2026-12-02']),{dates:['2026-11-26',today,'2026-11-29']});
  for (const selected of [[],[today],['2026-12-03']]) {
    assert.ok(view.planSubmissionDates('release',confirmed,today,selected).error);
  }
});

test('если отчёты дают один итог на несколько позиций, в планах сотрудника и объекта он показан один раз', () => {
  const shared = {plan_ids:['25','26'],planned_quantity:15,actual_quantity:7,unallocated_quantity:5,unit:'шт'};
  const first = {...plan,planned_quantity:10,actual_quantity:2,employee_name:'Бурильщик',location:'Первый этаж',shared_progress:shared};
  const second = {...first,id:'26',planned_quantity:5,actual_quantity:null,location:'Второй этаж'};
  const summary = {...data,items:[first,second]};
  for (const html of [view.workPlanPage(summary,sites,works),view.managerPlan(summary)]) {
    assert.equal((html.match(/7 из 15/g)||[]).length,1,'Объём из отчёта показан в одном общем итоге');
    assert.match(html,/2 позиции/);
    assert.match(html,/Первый этаж/);
    assert.match(html,/Второй этаж/);
    assert.match(html,/по позиции/i);
    assert.doesNotMatch(html,/Отчёта по работе пока нет|План выполнен|Осталось 8/);
  }
});

test('старая команда завершения не открывает форму сотрудника', () => {
  assert.equal(view.planPanel('finish',plan,data,sites,works),'');
});

test('прежний черновик продления сохраняет и прежние даты, и выбранные дополнительно дни', () => {
  const old = {dates:['2026-12-07','2026-12-10'],fields:{count:'2'},command:'same'};
  const restored = view.restoreAppendDraft(old,plan,today);
  assert.deepEqual(restored.dates,['2026-11-29','2026-12-02','2026-12-07','2026-12-10']);
  assert.equal(Number(restored.fields.count),4);
  assert.equal(restored.command,'same');
});

test('закончившиеся даты можно продлить у открытой позиции', () => {
  const elapsed = {...plan, work_dates:['2026-11-26',today]};
  assert.match(view.workPlanPage({...data,items:[elapsed]},[],[]),/data-plan-open="edit"/);
  assert.deepEqual(view.planSubmissionDates('edit',elapsed,today,['2026-11-28','2026-12-02']),{dates:['2026-11-26',today,'2026-11-28','2026-12-02']});
});

test('выход для новой работы доступен сегодня; добавление начинается после последней даты позиции', () => {
  assert.deepEqual(view.initialPlanDates('new',null,today),[today]);
  assert.deepEqual(view.initialPlanDates('edit',plan,today),['2026-11-29','2026-12-02']);
  assert.deepEqual(view.planSubmissionDates('new',null,today,[today]),{dates:[today]});
  assert.ok(view.planSubmissionDates('new',null,today,['2026-11-26']).error);
});

test('добавление дня в промежутке сохраняет каждую исходную дату', () => {
  assert.deepEqual(view.planSubmissionDates('edit',plan,today,['2026-11-28','2026-11-29','2026-12-02']),{
    dates:['2026-11-26',today,'2026-11-28','2026-11-29','2026-12-02']
  });
  for (const rejected of [[today],['2026-11-28','2026-11-28'],['2026-11-31']]) {
    assert.ok(view.planSubmissionDates('edit',plan,today,rejected).error, JSON.stringify(rejected));
  }
});

test('повтор сохранения прежнего черновика передаёт выбранные даты в том же порядке', () => {
  const old = {version:1,work_dates:['2026-12-02','2026-11-29']};
  const saved = {command:'previous',lastPayload:JSON.stringify(old)};
  const payload = {version:1,work_dates:['2026-11-29','2026-12-02']};
  assert.deepEqual(view.preparePlanCommand(payload,saved),{body:old,command:'previous'});
  assert.notEqual(view.preparePlanCommand({...payload,version:2},saved).command,'previous');
});

test('изменение заменяет будущие дни и позволяет убрать все, сохраняя начавшиеся дни', () => {
  assert.deepEqual(view.planSubmissionDates('edit',plan,today,['2026-12-02','2026-11-30']),{
    dates:['2026-11-26',today,'2026-11-30','2026-12-02']
  });
  assert.deepEqual(view.planSubmissionDates('edit',plan,today,[]),{dates:['2026-11-26',today]});
  assert.deepEqual(view.planSubmissionDates('edit',{work_dates:['2026-12-02']},today,[]),{dates:[]});
  assert.ok(view.planSubmissionDates('edit',plan,today,[today]).error);
  assert.ok(view.planSubmissionDates('edit',plan,today,['2026-11-30','2026-11-30']).error);
  assert.ok(view.planSubmissionDates('new',null,today,[]).error);
});

test('общий лимит в 366 рабочих дней учитывает сохранённые даты', () => {
  assert.equal(view.planDayLimit('new',null,today),366);
  assert.equal(view.planDayLimit('edit',plan,today),364);
  const fullYear=view.nextDates('2027-01-01',366);
  assert.equal(view.planSubmissionDates('new',null,today,fullYear).dates.length,366);
  assert.ok(view.planSubmissionDates('new',null,today,[today,...fullYear]).error);
  assert.ok(view.planSubmissionDates('edit',plan,today,fullYear).error);
});

test('количество рабочих дней получает правильное склонение', () => {
  assert.deepEqual([1,2,5,11,12,21,24].map(n => view.dayCount(n)),['1 день','2 дня','5 дней','11 дней','12 дней','21 день','24 дня']);
});

test('даты будущих выходов и отклонения от плана видны отдельно', async () => {
  const {nextDates, planResult, workPlanPage} = await import('../../public/manager/employee/employee-work-plan.js');
  assert.deepEqual(nextDates('2026-12-31', 2), ['2026-12-31','2027-01-01']);
  assert.match(planResult({planned_quantity:10,actual_quantity:7,unit:'шт'}), /Осталось 3/);
  assert.match(planResult({planned_quantity:10,actual_quantity:12,unit:'шт'}), /Сверх плана 2/);
  assert.doesNotMatch(planResult({planned_quantity:null,actual_quantity:7,unit:'шт'}), /Осталось|%/);
  assert.doesNotMatch(workPlanPage({items:[],schedule:[],date:'2026-11-27',practice:true},[],[]), /Деморежим/);
});

test('работы сгруппированы по объектам, объекты и работы идут по ближайшему выходу', () => {
  const later = {...plan,id:'26',object_id:'5',object_name:'Корпус Б',work_name:'Резка',work_dates:['2026-12-01']};
  const unscheduled = {...plan,id:'27',object_id:'6',object_name:'Склад',work_name:'Монтаж',work_dates:[]};
  const sameSite = {...plan,id:'28',work_name:'Разметка',work_dates:['2026-12-04']};
  const page = view.workPlanPage({...data,items:[unscheduled,later,sameSite,plan]},sites,works);
  assert.equal((page.match(/Корпус А/g) || []).length,1);
  assert.match(page,/Корпус А[\s\S]*Бурение[\s\S]*Разметка[\s\S]*Корпус Б[\s\S]*Резка[\s\S]*Склад[\s\S]*Монтаж[\s\S]*Выходы не назначены/);
});

test('объём, место, инструмент и конкретные выходы читаются сразу в строке работы', () => {
  const page = view.workPlanPage({...data,items:[{...plan,actual_quantity:7,remaining_quantity:3}]},sites,works);
  const row = page.match(/<article\b[^>]*>([\s\S]*?)<\/article>/)[1];
  assert.doesNotMatch(row,/<details\b|Объём работы|Корпус А/);
  assert.match(row,/Бурение[\s\S]*План[\s\S]*Осталось[\s\S]*<dt>Место<\/dt><dd>Этаж 3[\s\S]*<dt>Оборудование<\/dt><dd>Установка 12/);
  assert.match(row,/26–27, 29 ноября, 2 декабря/);
  assert.match(row,/4 дня/);
  assert.equal((row.match(/<button\b/g)||[]).length,2);
  assert.match(row,/data-plan-open="edit"[^>]*data-plan-id="25"[^>]*>Изменить график/);
});

test('частично выполненный общий план показывает все работы и один график, отдельный старый план сохраняет свой', () => {
  const group = {...plan,group_id:'3f93c6bd-c611-4482-8f73-9e4107afa566',work_dates:[today,'2026-11-29']};
  const complete = {...group,id:'28',work_name:'Резка',planned_quantity:4,actual_quantity:4,remaining_quantity:0};
  const active = {...group,id:'29',work_name:'Монтаж',planned_quantity:6,actual_quantity:2,remaining_quantity:4};
  const legacy = {...plan,id:'30',work_name:'Разметка',work_dates:['2026-12-04']};
  const page = view.workPlanPage({...data,items:[complete,active,legacy]},sites,works);
  assert.doesNotMatch(page,/Выполнено по отчётам/);
  const records = [...page.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/g)].map(m => m[1]);
  assert.equal(records.length,2);
  assert.match(records[0],/Резка[\s\S]*План выполнен[\s\S]*Монтаж[\s\S]*Осталось/);
  assert.equal((records[0].match(/27, 29 ноября/g)||[]).length,1);
  assert.equal((records[0].match(/data-plan-open="edit"/g)||[]).length,1);
  assert.equal((records[0].match(/data-plan-open="add-work"/g)||[]).length,1);
  assert.match(records[0],/data-plan-open="edit"[^>]*data-plan-id="28"/);
  assert.match(records[1],/Разметка[\s\S]*4 декабря[\s\S]*data-plan-id="30"/);
});

test('полностью выполненный общий план снимает будущие выходы одним действием', () => {
  const complete = {...plan,group_id:'группа',actual_quantity:10,remaining_quantity:0};
  const page = view.workPlanPage({...data,items:[complete,{...complete,id:'26',work_name:'Резка'}]},sites,works);
  assert.match(page,/Выполнено по отчётам[\s\S]*Можно снять будущие выходы[\s\S]*Бурение[\s\S]*Резка/);
  assert.equal((page.match(/data-plan-open="release"/g)||[]).length,1);
  assert.doesNotMatch(page,/data-plan-open="edit"/);
});

test('действующий план принимает новую работу по канонической ссылке на свой график', () => {
  const first = {...plan,id:'25',group_id:'A',remaining_quantity:0,work_dates:[today]};
  const open = {...first,id:'26',remaining_quantity:3};
  const page = view.workPlanPage({...data,items:[open,first]},sites,works);
  assert.equal((page.match(/data-plan-open="add-work"/g)||[]).length,1);
  assert.match(page,/<button\b[^>]*data-plan-open="add-work"[^>]*data-plan-id="25"[^>]*>Добавить работу<\/button>/);
  for (const id of ['25','26']) {
    assert.deepEqual(view.resolvePlanAction([open,first],today,'add-work',id),{mode:'add-work',id:'25'});
  }
});

test('добавление в завершённый план, в план без объёма или без текущих и будущих дат недоступно и по ссылке', () => {
  for (const fields of [{remaining_quantity:0},{planned_quantity:null},{work_dates:[]},{work_dates:['2026-11-26']}]) {
    const row = {...plan,...fields};
    const page = view.workPlanPage({...data,items:[row]},sites,works);
    assert.doesNotMatch(page,/data-plan-open="add-work"/);
    assert.equal(view.resolvePlanAction([row],today,'add-work',row.id),null);
  }
});

test('прежняя ссылка на участника плана находит текущий режим и постоянный ID графика при изменении факта', () => {
  const first = {...plan,id:'9007199254740992',group_id:'A',actual_quantity:10,remaining_quantity:0};
  const other = {...first,id:'9007199254740993',remaining_quantity:4};
  const legacy = {...plan,id:'25',group_id:null,remaining_quantity:3};
  const action = (rows, mode, id) => view.resolvePlanAction(rows, today, mode, id);
  const rows = [other,legacy,first];
  for (const mode of ['append','edit','release']) {
    assert.deepEqual(action(rows,mode,other.id),{mode:'edit',id:first.id});
    assert.deepEqual(action([first,{...other,remaining_quantity:0},legacy],mode,other.id),{mode:'release',id:first.id});
  }
  assert.deepEqual(action(rows,'edit',legacy.id),{mode:'edit',id:legacy.id});
  assert.equal(action([{...first,work_dates:[today]}],'edit',first.id),null);
  assert.equal(action(rows,'release','404'),null);
});

test('в записи видны подписанные план, факт и отклонение; неизвестный факт остаётся неизвестным', () => {
  const entry = (fields) => view.workPlanPage({...data,items:[{...plan,...fields}]},sites,works);
  const completed = entry({planned_quantity:10,actual_quantity:12,unit:'шт'});
  for (const [name,n] of [['План',10],['Выполнено',12],['Сверх плана',2]]) {
    assert.match(completed,new RegExp('<dt>'+name+'<\\/dt>\\s*<dd[^>]*>\\s*'+n+'\\b'));
  }
  const unknown = entry({planned_quantity:10,actual_quantity:null,unit:'шт'});
  assert.match(completed,/<div class="wp-amount-result"><dt>Сверх плана<\/dt>/);
  assert.match(entry({planned_quantity:10,actual_quantity:0}),/<div class="wp-amount-result"><dt>Осталось<\/dt><dd>10/);
  assert.match(entry({planned_quantity:10,actual_quantity:10}),/<p class="wp-amount-result">План выполнен<\/p>/);
  assert.doesNotMatch(unknown,/class="wp-amount-result"/);
  assert.doesNotMatch(unknown,/<dt>(Сверх плана|Осталось)<\/dt>|<dd[^>]*>0\b/);
});
