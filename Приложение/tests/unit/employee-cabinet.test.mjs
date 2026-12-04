import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yearSummaryView } from '../../public/manager/employee/employee-profile-results.js';

import {
  parseEmployeeRoute, employeeFrame, reportsPage, historyPage, arrivalPage, objectsPage, objectPage, shiftDetails, profilePage, profileDetailsPage, futurePage, documentTasksContent, mountDocumentTasks,
} from '../../public/manager/employee/employee-cabinet.js';

test('поручения по документам доступны из рабочего журнала без сменного назначения', () => {
  const html = reportsPage({permissions:['employee_cabinet','submit_object_documents']});
  assert.match(html, /<section [^>]*data-document-tasks/);
  assert.match(html, /<h2[^>]*>Поручения по документам<\/h2>/);
  assert.match(html, /role="status"[^>]*>Загрузка поручений…/);
  assert.doesNotMatch(historyPage(), /data-document-tasks/);
  assert.doesNotMatch(reportsPage({permissions:['employee_cabinet']}), /data-document-tasks/);
  assert.doesNotMatch(reportsPage(), /data-document-tasks/);
});

test('в каждом поручении видны объект, документ, срок и собственное действие', () => {
  const view = documentTasksContent([
    {object_id:'9007199254740993',id:'abc-123',object_name:'Склад <Юг>',title:'Акт & схема',period:'ноябрь',due_date:'2026-12-04',status:'pending',can_submit:true},
    {object_id:'72',id:'def-345',object_name:'Школа',title:'Журнал',period:'',due_date:'2026-12-08',status:'pending',can_submit:true},
  ]);
  assert.match(view, /Акт &amp; схема/);
  assert.match(view, /Склад &lt;Юг&gt;/);
  assert.doesNotMatch(view, /Период|ноябрь/);
  assert.match(view, /<time datetime="2026-12-04">4 декабря 2026 г\.<\/time>/);
  assert.match(view, /<time datetime="2026-12-08">8 декабря 2026 г\.<\/time>/);
  assert.match(view, /href="#employee\/objects\/9007199254740993"[^>]*>Склад &lt;Юг&gt;/);
  assert.match(view, /data-document-submission="9007199254740993" data-requirement-id="abc-123"/);
  assert.match(view, /data-document-submission="72" data-requirement-id="def-345"/);
  assert.equal((view.match(/type="file"/g) || []).length, 2);
  assert.equal((view.match(/disabled>Сдать<\/button>/g) || []).length, 2);
});

test('личная карточка объекта показывает файл сданного документа и состояние ожидающих требований', () => {
  const row = {object_id:'19',object_name:'Школа',id:'aa',title:'Акт',can_submit:false};
  const html = documentTasksContent([
    {...row,status:'done',signed_file:{id:'signed-id',name:'Акт <1>.pdf'}},
    {...row,id:'bb',status:'pending',signed_file:null},
    {...row,id:'cc',status:'done',signed_file:null},
  ],false,true,{permissions:['view_objects','download_object_documents']});
  assert.match(html,/data-signed-file="signed-id"/);
  assert.match(html,/Акт &lt;1&gt;\.pdf/);
  assert.match(html,/Сдан/);
  assert.match(html,/Файл не прикреплён/);
  assert.match(html,/Ожидает сдачи/);
  assert.doesNotMatch(html,/type="file"|href="#employee\/objects\/19"/);
  const legacy = documentTasksContent([{...row,status:'done',can_submit:true,signed_file:null}],false,true);
  assert.match(legacy,/Сдан[^]*Файл не прикреплён[^]*type="file"/);
});

test('исполнитель без скачивания видит имя сданного файла даже при ответе сервера без идентификатора', () => {
  const task = {object_id:'19',id:'act',title:'Акт',status:'done',can_submit:false};
  for (const file of [{name:'Сданная схема.pdf'},{name:'Сданная схема.pdf',id:'file'}]) {
    const html = documentTasksContent([{...task,signed_file:file}],false,true,{permissions:['employee_cabinet','submit_object_documents']});
    assert.match(html,/Сданная схема\.pdf/);
    assert.doesNotMatch(html,/data-signed-file|Файл не прикреплён|data-document-submission/);
  }
});

test('после сдачи из очереди подтверждение предлагает скачать файл только при праве скачивания', async t => {
  const original = globalThis.FileReader;
  globalThis.FileReader = class { readAsDataURL() { this.result = 'data:application/pdf;base64,JVBERg=='; this.onload(); } };
  t.after(()=>{ if (original) globalThis.FileReader = original; else delete globalThis.FileReader; });
  for (const download of [true,false]) {
    const task = {object_id:71,id:'doc',title:'Исполнительная схема',status:'pending',can_submit:true};
    const file = new File(['%PDF'],'Схема <1>.pdf',{type:'application/pdf'});
    const controls = {'input':{files:[file]},'button':{},'[role="status"]':{},'[role="alert"]':{}};
    const row = {remove() {}};
    const form = {dataset:{documentSubmission:'71',requirementId:'doc'},closest:()=>row,querySelector:key=>controls[key]};
    const content = {querySelectorAll:key=>key==='[data-document-submission]' ? [form] : [],querySelector:()=>null};
    const message = {innerHTML:'',querySelectorAll:()=>[]};
    const panel = {isConnected:true,dataset:{documentTasks:''},ownerDocument:{activeElement:1,body:2},
      querySelector:key=>key==='[data-document-tasks-content]' ? content : message};
    const permissions = ['view_objects','employee_cabinet','submit_object_documents',...(download ? ['download_object_documents'] : [])];
    await mountDocumentTasks(panel,{permissions,api:async (url,body,method)=> method==='GET' ? [task] : {signed_file:{id:'file',name:file.name}}});
    await controls.button.onclick();
    assert.match(message.innerHTML,/Исполнительная схема/);
    if (download) assert.match(message.innerHTML,/data-signed-file="file"/);
    else assert.doesNotMatch(message.innerHTML,/data-signed-file/);
    assert.match(content.innerHTML,/Поручений по документам нет/);
  }
});

test('сотрудник без смены открывает объект по документам без доступа к полевым действиям', () => {
  const site = {id:71,name:'Север',document_only:true};
  assert.match(reportsPage(), /href="#employee\/objects"/);
  const list = objectsPage([site]);
  assert.match(list,/href="#employee\/objects\/71"/);
  assert.match(list,/документам/);
  const page = objectPage(site,[],undefined,true,[],['employee_cabinet','submit_object_documents']);
  assert.match(page,/data-document-tasks="71"/);
  assert.doesNotMatch(page,/data-arrive-object|practice-sites|Место не указано/);
  const workingSite = objectPage({id:72},[],undefined,false,[],['employee_cabinet']);
  assert.doesNotMatch(workingSite, /data-document-tasks|Сданные документы|Мои документы по объекту|data-document-submission=/);
  assert.match(workingSite, /data-arrive-object="72"/);
  assert.doesNotMatch(arrivalPage([site]), /Север|data-arrive-object/);
  assert.doesNotMatch(arrivalPage([site],true), /Север|practice-sites/);
  const reports = reportsPage({day:{arrival_paused:true}, draftSites:[site],readPracticeDraft:()=>'{"text":"Работы"}'});
  assert.doesNotMatch(reports,/practice-sites\/71/);
});

test('личная панель допущенного исполнителя показывает его сданный файл без формы повторной сдачи', async () => {
  const row = {object_id:'72',id:'one',title:'Подписанный акт',status:'done',signed_file:{id:'signed-file',name:'Акт.pdf'}};
  const content = {innerHTML:'',querySelectorAll:()=>[]};
  const panel = {hidden:true,isConnected:true,dataset:{documentTasks:'72'},
    querySelector:selector=>selector === '[data-document-tasks-content]' ? content : null};
  const render = rows => mountDocumentTasks(panel, {api:async ()=>rows,permissions:['view_objects','employee_cabinet','submit_object_documents','download_object_documents']});
  await render([]);
  assert.equal(panel.hidden, true);
  await render([row]);
  assert.equal(panel.hidden, false);
  assert.match(content.innerHTML, /data-signed-file="signed-file"/);
  assert.doesNotMatch(content.innerHTML, /type="file"|>Сдать</);
});

test('сбой загрузки поручений предлагает повтор, а пустой список — только сообщение', () => {
  const failed = documentTasksContent(null, true);
  assert.match(failed, /role="alert"/);
  assert.match(failed, /<button[^>]*data-document-tasks-retry[^>]*>/);
  const empty = documentTasksContent([]);
  assert.match(empty, /Поручений по документам нет/);
  assert.doesNotMatch(empty, /<button/);
});

test('допущенный исполнитель может повторить загрузку поручений и увидеть пустой результат', async () => {
  const retry = {};
  const content = {innerHTML:'', querySelector:()=>retry, querySelectorAll:()=>[]};
  const panel = {hidden:true,isConnected:true,dataset:{documentTasks:'72'},
    querySelector:selector=>selector === '[data-document-tasks-content]' ? content : {focus(){}}};
  let calls = 0;
  await mountDocumentTasks(panel, {api:async () => { if (!calls++) throw new Error('offline'); return []; }});
  assert.equal(panel.hidden,false);
  assert.match(content.innerHTML,/data-document-tasks-retry/);
  await retry.onclick();
  assert.match(content.innerHTML,/Поручений по документам нет/);
});

test('журнал возвращает к учебным черновикам этой вкладки до первого события и учитывает уже сданные отчёты', () => {
  const sites = [1,2,3,4,5,6,7].map(id => ({id,name:'Площадка '+id,historical:id===4}));
  const saved = (id,day) => ({practice_report_id:80+id,object_id:id,object_name:'Площадка '+id,status:'reported',
    work_date:day,submitted_at:day+'T10:00:00Z'});
  const day = {date:'2026-11-27',arrival_paused:true,history:[],practice_reports:[
    saved(2,'2026-11-27'),saved(3,'2026-11-25'),saved(5,'2026-11-27'),
    {practice_object_id:6,object_id:6,object_name:'Площадка 6',work_date:'2026-11-26',status:'practice'},
  ]};
  const legacy = JSON.stringify({items:[{quantity:'3'}],open:0});
  const newer = JSON.stringify({items:[{quantity:'7'}],practice_saved_at:'2026-11-26T11:00:00Z'});
  const blank = JSON.stringify({items:[{catalog_item_id:'',location_details_open:false},{}],text:'',stock:[]});
  const options = {day,draftSites:sites,readPracticeDraft:id => id===7 ? blank : [1,2].includes(id) ? legacy : newer};
  for (const page of [reportsPage,historyPage]) {
    const html = page(options);
    for (const id of [1,3,6]) assert.equal(html.split('practice-sites/'+id+'/edit').length-1,1,'черновик на площадке '+id);
    for (const id of [2,4,5,7]) assert.ok(!html.includes('practice-sites/'+id+'/edit'),'пустая, закрытая или уже сданная работа '+id);
    assert.match(html,/Продолжить черновик/);
    assert.doesNotMatch(page({...options,day:{...day,arrival_paused:false}}),/practice-sites/);
  }
});

test('годовые итоги различают малые объёмы, отсутствие замеров и пустой год', () => {
  const summary = {year:2026,available_years:[2026],shift_count:1,object_count:2,report_count:1,
    measured_items:1,partial_reports:0,volume_m3:0.008,estimated_tonnes:0.02,density_t_m3:2.5,months:[]};
  const card = yearSummaryView(summary);
  assert.match(card,/Объём выемки<\/dt><dd>0,008 <small>м³/);
  assert.match(card,/0,02 <small>т/);
  assert.doesNotMatch(card,/data-select-year/);
  assert.match(yearSummaryView({...summary,volume_m3:0.00012}),/&lt; 0,001/);
  const archive = yearSummaryView({...summary,volume_m3:null,estimated_tonnes:null,measured_items:0,partial_reports:1,
    months:[{month:3,shift_count:1,volume_m3:null,estimated_tonnes:null}]},true);
  assert.match(archive,/В 1 отчёте есть работы без расчётного объёма/);
  assert.match(archive,/март<\/th>\s*<td>1<\/td><td>—<\/td><td>—/);
  assert.match(archive,/2,5 т\/м³/);
  assert.match(archive,/value="2025"/);
  const empty = yearSummaryView({...summary,report_count:0,volume_m3:0,estimated_tonnes:0},true);
  assert.match(empty,/0 <small>м³/);
  assert.match(empty,/За этот год пока нет/);
});

test('разбирает только канонические адреса кабинета, включая крупные идентификаторы без округления', () => {
  for (const section of ['reports', 'chat', 'knowledge', 'profile', 'objects', 'today', 'shifts']) {
    assert.deepEqual(parseEmployeeRoute('#employee/' + section), { section, id: '' });
  }
  const id = '9007199254740993';
  assert.deepEqual(parseEmployeeRoute('#employee/reports/arrival'), { section: 'arrival', id: '' });
  assert.deepEqual(parseEmployeeRoute('#employee/reports/history'), { section: 'history', id: '' });
  assert.deepEqual(parseEmployeeRoute('#employee/reports/visits/' + id), { section: 'visit', id });
  assert.deepEqual(parseEmployeeRoute('#employee/reports/visits/' + id + '/edit'), { section: 'visitEdit', id });
  assert.deepEqual(parseEmployeeRoute('#employee/reports/practice-sites/' + id + '/edit'), { section: 'practiceEdit', id });
  assert.deepEqual(parseEmployeeRoute('#employee/reports/practice/' + id), { section: 'practiceReport', id });
  assert.deepEqual(parseEmployeeRoute('#employee/objects/' + id), { section: 'object', id });
  assert.deepEqual(parseEmployeeRoute('#employee/shifts/' + id), { section: 'report', id });
  assert.deepEqual(parseEmployeeRoute('#employee/shifts/' + id + '/edit'), { section: 'edit', id });
  assert.deepEqual(parseEmployeeRoute('#employee/profile/results/2025'), {section:'results',id:'2025'});
  assert.equal(parseEmployeeRoute('#employee/profile/results/abc'), null);
  for (const section of ['documents', 'equipment', 'personal', 'contacts', 'results']) {
    assert.deepEqual(parseEmployeeRoute('#employee/profile/' + section), { section, id: '' });
  }
  for (const hash of [null, '', '#employee', '#objects', '#employee/objects/', '#employee/objects/-1',
    '#employee/objects/0', '#employee/shifts/05', '#employee/shifts/3/?x', '#employee/shifts/3/edit/more',
    '#employee/shifts/%2F', '#employee/today/2', '#employee/profile/unknown', '#employee/today?x=1',
    '#employee/chat/1', '#employee/knowledge/unknown',
    '#employee/reports/practice-sites/4', '#employee/reports/practice/4/edit', '#employee/reports/practice-sites/0/edit',
    '#employee/reports/practice/05', '#employee/reports/practice/4/more', '#employee/reports/practice-sites/4/edit/more',
    '#employee/reports/arrival/edit', '#employee/reports/visits', '#employee/reports/visits/0',
    '#employee/reports/visits/01', '#employee/reports/visits/3/edit/extra', '#employee/reports/visits/3/']) {
    assert.equal(parseEmployeeRoute(hash), null);
  }
});

test('навигация сотрудника ведёт в отчёты, чат, базу знаний и профиль в указанном порядке', () => {
  const html = employeeFrame({ route: { section: 'reports' }, title: 'Отчёты', content: '' });
  const nav = html.match(/<nav\b[^]*?<\/nav>/)?.[0] || '';
  const links = [...nav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^]*?)<\/a>/g)];
  assert.deepEqual(links.map(([, href, label]) => [href, label.replace(/<[^>]+>/g, '').trim()]), [
    ['#employee/reports', 'Отчёты'],
    ['#employee/chat', 'Чат'],
    ['#employee/knowledge', 'База знаний'],
    ['#employee/profile', 'Профиль'],
  ]);
});

test('навигация выделяет раздел на главных, вложенных и сохранённых экранах', () => {
  for (const [section, active] of [['reports', 'reports'], ['history', 'reports'], ['arrival', 'reports'], ['visit', 'reports'],
    ['visitEdit', 'reports'], ['practiceEdit', 'reports'], ['practiceReport', 'reports'], ['objects', 'reports'], ['object', 'reports'],
    ['report', 'reports'], ['edit', 'reports'], ['chat', 'chat'], ['knowledge', 'knowledge'], ['profile', 'profile'],
    ['documents', 'profile'], ['equipment', 'profile'], ['personal', 'profile'], ['contacts', 'profile'], ['results', 'profile']]) {
    const html = employeeFrame({ route: { section }, title: '<Смена>', content: '<p>Содержимое</p>', managerAccess: true });
    const nav = html.match(/<nav\b[^]*?<\/nav>/)?.[0] || '';
    const current = (nav.match(/<a\b[^>]+>/g) || []).filter(link => link.includes('aria-current='));
    assert.equal(current.length, 1, section);
    assert.ok(current[0].includes('href="#employee/' + active + '"'), section);
    assert.equal((html.match(/<h1\b/g) || []).length, 1);
    assert.match(html, /&lt;Смена&gt;/);
    assert.match(html, /<p>Содержимое<\/p>/);
    if (section !== 'profile') assert.doesNotMatch(html, /id="(?:manager-cabinet|logout)"/);
  }
  const profile = managerAccess => employeeFrame({ route: { section: 'profile' }, title: 'Профиль', content: '', managerAccess });
  assert.match(profile(true), /id="manager-cabinet"/);
  assert.match(profile(true), /id="logout"/);
  assert.match(profile(false), /id="logout"/);
  assert.doesNotMatch(profile(false), /id="manager-cabinet"/);
});

test('назначение показывает действие по состоянию и только явно открытые сотруднику контакты', () => {
  const frame = employeeFrame({route:{section:'reports'}, title:'Отчёты', content:'', dayDate:'2026-11-25'});
  assert.match(frame, /<header[^>]*>[^]*?Отчёты<\/h1>[^]*?datetime="2026-11-25"[^]*?<\/header>/);
  const day = { date: '2026-11-25' };
  const base = { id: 9, object_id: 3, object_name: 'Объект <Юг>', can_operate: true,
    shared_customer_contacts: [{ name: '<Мастер>', phone: '+79991234567' }], contact_name: 'Внутренний контакт' };
  const showDay = assignment => reportsPage({day:{ ...day, assignment, history:[] }});
  const html = status => showDay({ ...base, status });
  assert.match(html('assigned'), /id="mark-arrival"/);
  assert.match(html('assigned'), /id="employee-error"/);
  assert.match(html('assigned'), /href="tel:\+79991234567"/);
  assert.match(html('assigned'), /&lt;Мастер&gt;/);
  assert.match(html('assigned'), /&lt;Юг&gt;/);
  assert.doesNotMatch(html('assigned'), /Внутренний контакт/);
  assert.match(html('arrived'), /href="#employee\/shifts\/9\/edit"/);
  const mayFinish = showDay({ ...base, status:'arrived', can_operate:false, can_submit_report:true });
  assert.match(mayFinish, /href="#employee\/shifts\/9\/edit"/);
  assert.doesNotMatch(mayFinish, /tel:|id="mark-arrival"/);
  assert.match(html('reported'), /href="#employee\/shifts\/9"/);
  assert.doesNotMatch(html('reported'), /report-form/);
  for (const state of [{ status: 'arrived', can_operate: false }, { status: 'cancelled', can_operate: true }]) {
    const historic = showDay({ ...base, ...state });
    assert.doesNotMatch(historic, /id="mark-arrival"|\/edit"|tel:/);
  }
  for (const page of [showDay(null), html('assigned'), html('arrived'), html('reported')]) {
    assert.match(page, /href="#employee\/reports\/arrival"[^>]*>Я на объекте/);
  }
  assert.doesNotMatch(showDay(null), /<h2>[^<]*нет назначения/i);
});

test('повторные посещения сохраняют время и собственное действие, даже если идентификатор плана совпадает с посещением', () => {
  const plan = {id:40, assignment_id:40, object_id:4, object_name:'Назначенный объект', status:'assigned', can_operate:true};
  const base = {id:40, assignment_id:null, object_id:5, object_name:'Фактический объект', work_date:'2026-11-25'};
  const history = [
    { ...base, visit_id:40, status:'arrived', can_submit_report:true, arrived_at:'2026-11-25T03:15:00Z' },
    { ...base, id:41, visit_id:41, status:'reported', arrived_at:'2026-11-25T00:10:00Z' },
    { ...base, id:42, visit_id:42, status:'arrived', can_submit_report:false },
    { ...plan, work_date:'2026-11-25' },
  ];
  const day = {date:'2026-11-25', assignment:plan, history};
  const hasDraft = row => row.visit_id === 40;
  const page = reportsPage({day, hasDraft});
  assert.match(page, /Назначенный объект[^]*?id="mark-arrival"/);
  assert.equal((page.match(/Назначенный объект/g) || []).length, 1);
  assert.match(page, /13:15/);
  for (const content of [page, objectPage({id:5,name:'Фактический объект'},history,hasDraft)]) {
    const links = content.match(/<a\b[^]*?<\/a>/g) || [];
    const draft = links.filter(link => link.includes('href="#employee/reports/visits/40/edit"'));
    assert.equal(draft.length, 1);
    assert.match(draft[0], /Продолжить черновик/);
    assert.match(content, /13:15/);
    assert.ok(links.some(link => link.includes('href="#employee/reports/visits/41"') && link.includes('10:10') && link.includes('Отчёт сдан')));
    assert.match(content, /href="#employee\/reports\/visits\/42"/);
    assert.doesNotMatch(content, /visits\/42\/edit|shifts\/40/);
  }
  const plannedVisit = { ...history[0], id:40, assignment_id:40, object_name:plan.object_name, object_id:4 };
  const withDraft = reportsPage({day:{...day, assignment:plannedVisit, history:[plannedVisit]}, hasDraft});
  assert.equal((withDraft.match(/href="#employee\/reports\/visits\/40\/edit"/g) || []).length, 1);
});

test('сегодняшняя отметка на фактической площадке главнее плана и остаётся единственной даже после возвращения на ту же площадку', () => {
  const date = '2026-11-25';
  const plan = {id:90, object_id:4, object_name:'Плановая А', status:'assigned', can_arrive:true, work_date:date};
  const first = {id:30, visit_id:30, object_id:5, object_name:'Выезд Б', status:'reported', work_date:date,
    can_operate:true, arrived_at:'2026-11-24T23:00:00Z'};
  const second = { ...first, id:31, visit_id:31, object_id:6, object_name:'Выезд В', arrived_at:'2026-11-25T00:15:00Z' };
  const last = { ...first, id:32, visit_id:32, status:'arrived', can_submit_report:true, arrived_at:'2026-11-25T01:30:00Z' };
  for (const assignment of [plan, null]) {
    const page = reportsPage({day:{date, assignment, history:[second,first,last]}, hasDraft:row => row.visit_id === 32});
    assert.match(page, /<h2>Выезд Б<\/h2>[^]*?11:30[^]*?href="#employee\/reports\/visits\/32\/edit"[^>]*>Продолжить черновик/);
    assert.match(page, /href="#employee\/reports\/arrival"[^>]*>Отметить ещё одно прибытие/);
    assert.equal((page.match(/visits\/32\/edit/g) || []).length, 1);
    assert.match(page, /href="#employee\/reports\/visits\/30"/);
    assert.match(page, /href="#employee\/reports\/visits\/31"/);
    assert.doesNotMatch(page, /На сегодня нет назначения|Посещений пока нет/);
    if (assignment) assert.match(page, /Плановая А[^]*?id="mark-arrival"/);
    else assert.doesNotMatch(page, /id="mark-arrival"/);
  }
  const lastReported = { ...last, status:'reported' };
  const page = reportsPage({day:{date, history:[lastReported]}, hasDraft:() => true});
  assert.match(page, /href="#employee\/reports\/visits\/32\/edit"[^>]*>Продолжить дополнение/);
  assert.doesNotMatch(page, /Посещений пока нет/);
  assert.match(reportsPage({day:{date, history:[lastReported]}}), /href="#employee\/reports\/visits\/32"[^>]*>Открыть отчёт/);
  const withContacts = reportsPage({day:{date, assignment:{ ...plan, can_operate:true,
    shared_customer_contacts:[{name:'Начальник участка А'}] }, history:[last]}});
  assert.match(withContacts, /<h2>Контакты[^<]*Плановая А<\/h2>[^]*?Начальник участка А/);
  assert.match(objectPage({id:5},[lastReported],() => true), /href="#employee\/reports\/visits\/32\/edit"[^]*?Продолжить дополнение/);
  const blocked = objectPage({id:5},[{ ...lastReported, can_operate:false }],() => true);
  assert.doesNotMatch(blocked, /visits\/32\/edit|Продолжить дополнение/);
});

test('можно выбрать фактическую площадку по названию и адресу или отметить прибытие из её карточки', () => {
  const site = {id:18, name:'Объект <А>', location:'Улица <Северная>, 9'};
  const archived = {id:9, historical:true, name:'Старая площадка'};
  const content = arrivalPage([site,archived]);
  assert.match(content, /<button\b[^>]*data-arrive-object="18"[^>]*>[^]*?Объект &lt;А&gt;[^]*?Улица &lt;Северная&gt;, 9[^]*?<\/button>/);
  assert.match(content, /id="employee-error"/);
  assert.doesNotMatch(content, /Старая площадка|data-arrive-object="9"/);
  assert.match(arrivalPage([]), /[Нн]ет доступных объектов/);
  assert.match(objectPage(site), /<button\b[^>]*data-arrive-object="18"[^>]*>Отметить прибытие/);
  assert.match(objectPage(site), /id="employee-error"/);
  assert.doesNotMatch(objectPage(archived), /data-arrive-object|Отметить прибытие/);
});

test('при паузе назначенное прибытие остается на месте, а посещения по-прежнему открывают отчёты', () => {
  const date = '2026-11-26';
  const plan = {id:4,object_id:8,object_name:'Север',work_date:date,status:'assigned',can_arrive:true};
  const visit = {id:7,visit_id:7,object_id:9,object_name:'Юг',work_date:date,status:'arrived',can_submit_report:true};
  for (const history of [[], [visit]]) {
    const page = reportsPage({day:{date,assignment:plan,history,arrival_paused:true}});
    const button = page.match(/<button\b[^>]*id="mark-arrival"[^>]*>/)?.[0];
    assert.match(button, /\bdisabled\b/);
    const reason = button.match(/aria-describedby="([^"]+)"/)?.[1];
    assert.ok(reason && page.includes('id="' + reason + '"'));
    assert.equal(page.match(/без GPS и учёта явки/g)?.length, 1);
    assert.match(page, /href="#employee\/reports\/arrival"/);
    assert.match(page, /href="#employee\/reports\/practice-sites\/8\/edit"[^>]*>Заполнить отчёт/);
    if (history.length) assert.match(page, /href="#employee\/reports\/visits\/7\/edit"/);
  }
  const unassigned = reportsPage({day:{date,history:[],arrival_paused:true}});
  const withDraft = reportsPage({day:{date,assignment:plan,arrival_paused:true},hasDraft:row=>row.practice_object_id===8});
  assert.match(withDraft, /practice-sites\/8\/edit"[^>]*>Продолжить черновик/);
  assert.match(unassigned, /href="#employee\/reports\/arrival"[^>]*>Выбрать объект для отчёта/);
  assert.match(unassigned, /деморежим[^<]*без GPS и учёта явки/i);
  assert.doesNotMatch(unassigned, /Я на объекте|Начать рабочий день/);
  assert.doesNotMatch(reportsPage({day:{date,assignment:plan}}), /disabled|учёта явки|practice-sites/);
});

test('на паузе выбор площадки сразу открывает учебный отчёт, а в карточке остаются история и кнопка отметки', () => {
  const site = {id:8,name:'Север'};
  const archived = {id:12,name:'Архивная',historical:true};
  const picker = arrivalPage([site,archived],true);
  assert.match(arrivalPage([site,archived],true,row => row.practice_object_id === 8), /Север[^]*?Продолжить черновик/);
  assert.doesNotMatch(picker, /Продолжить черновик/);
  assert.match(picker, /href="#employee\/reports\/practice-sites\/8\/edit"/);
  assert.match(picker, /Деморежим/);
  assert.doesNotMatch(picker, /data-arrive-object|Архивная/);
  const visit = {id:4,visit_id:4,object_id:8,work_date:'2026-11-25',status:'reported'};
  const detail = objectPage(site,[visit],undefined,true);
  const button = detail.match(/<button\b[^>]*data-arrive-object="8"[^>]*>/)?.[0];
  assert.match(button, /\bdisabled\b/);
  const reason = button.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(reason && detail.includes('id="' + reason + '"'));
  assert.equal(detail.match(/без GPS и учёта явки/g)?.length, 1);
  assert.match(detail, /href="#employee\/reports\/visits\/4"/);
  assert.match(detail, /href="#employee\/reports\/practice-sites\/8\/edit"[^>]*>Заполнить отчёт/);
  assert.doesNotMatch(objectPage(archived,[],undefined,true), /data-arrive-object|учёта явки|practice-sites/);
  assert.match(arrivalPage([],true), /Нет доступных объектов/);
});

test('учебные отчёты видны по датам в общей истории, каждый отмечен как учебный', () => {
  const practice_reports = Array.from({length:4}, (_, i) => ({
    practice_report_id:4-i, object_id:i===1 ? 10 : 4, object_name:i===1 ? 'Юг' : '<Север>', status:'reported',
    submitted_at:'2026-11-26T0'+(4-i)+':30:00Z', work_date:'2026-11-26'
  }));
  const day = {date:'2026-11-26', arrival_paused:true, history:[], practice_reports};
  const urls = html => [...html.matchAll(/href="#employee\/reports\/practice\/(\d+)"/g)].map(m=>m[1]);
  const preview = reportsPage({day});
  assert.deepEqual(urls(preview),['4','3','2']);
  assert.doesNotMatch(preview, /<h2>Учебные отчёты|Предыдущих посещений пока нет/);
  assert.equal((preview.match(/class="ec-journal-note">Демо</g) || []).length,3);
  const journal = historyPage({day});
  assert.deepEqual(urls(journal),['4','3','2','1']);
  assert.match(journal,/&lt;Север&gt;/);
  assert.match(journal,/Сдан в 14:30/);
  assert.doesNotMatch(journal,/Прибытие|Архивный отчёт|В истории пока нет/);
  const site = objectPage({id:4}, [], undefined, true, practice_reports);
  assert.deepEqual(urls(site),['4','2','1']);
  assert.doesNotMatch(site,/Юг/);
});

test('журнал показывает, что требуется сдать, а учебную и рабочую записи одного дня сохраняет отдельно', () => {
  const date='2026-11-27';
  const day={date,arrival_paused:true, history:[
    {visit_id:5,status:'reported',object_name:'Рабочий выезд',work_date:'2026-11-25',arrived_at:'2026-11-25T02:00:00Z'},
  ],practice_reports:[
    {practice_report_id:5,status:'reported',object_name:'Тестовая сдача',work_date:'2026-11-25',submitted_at:'2026-11-25T05:00:00Z'},
    {practice_object_id:2,status:'practice',object_name:'Начатая работа',work_date:date},
    {practice_object_id:3,status:'practice',object_name:'Вчерашняя работа',work_date:'2026-11-26'},
  ]};
  const page=reportsPage({day,hasDraft:row=>row.practice_object_id===2});
  assert.match(page, /<h2>Начатая работа<\/h2>[^]*?class="ec-primary" href="#employee\/reports\/practice-sites\/2\/edit">Продолжить черновик/);
  assert.equal((page.match(/practice-sites\/2\/edit/g)||[]).length,1);
  assert.match(page, /Нужно сдать[^]*?practice-sites\/3\/edit[^]*?Заполнить отчёт/);
  assert.equal((page.match(/datetime="2026-11-25"/g)||[]).length,1);
  assert.ok(page.indexOf('Тестовая сдача') < page.indexOf('Рабочий выезд'));
  assert.match(page, /href="#employee\/reports\/visits\/5"/);
  assert.match(page, /href="#employee\/reports\/practice\/5"/);
  assert.doesNotMatch(reportsPage({day:{}}),/Вся история|Предыдущих посещений пока нет/);
  assert.doesNotMatch(historyPage({day:{...day,arrival_paused:false}}),/Тестовая сдача|Начатая работа/);
});

test('список объектов и история содержат только доступные поля и собственные ссылки', () => {
  const site = { id: 12, name: 'Объект <Север>', location: '<Место>', price: '888888', contact_name: 'Внутренний контакт' };
  const history = [
    { id: 1, object_id: '12', work_date: '2026-05-04', status: 'reported', object_name: site.name },
    { id: 2, object_id: '13', work_date: '2026-05-06', status: 'cancelled', object_name: 'Другая площадка' },
  ];
  const objects = objectsPage([site]);
  assert.match(objects, /href="#employee\/objects\/12"/);
  assert.match(objects, /&lt;Север&gt;/);
  assert.match(objects, /&lt;Место&gt;/);
  assert.doesNotMatch(objects, /888888|Внутренний контакт/);
  const reports = reportsPage({day:{history}});
  assert.doesNotMatch(reports, /href="#employee\/shifts\/2"/);
  const journal = historyPage({day:{history}});
  assert.match(journal, /href="#employee\/shifts\/2"/);
  assert.match(journal, /Назначение отменено/);
  assert.match(journal, /отчёт без отметки/i);
  const detail = objectPage(site, history);
  assert.match(detail, /href="#employee\/shifts\/1"/);
  assert.doesNotMatch(detail, /Другая площадка|shifts\/2"/);
  assert.match(objectsPage([]), /[Оо]бъект/);
  assert.match(objectPage(null, []), /недоступен/i);
});

test('сведения о смене раскрывают фактическое прибытие и только доступные контакты', () => {
  const assignment = { arrived_at: '2026-11-25T00:17:00Z', within_radius: 1, distance_meters: 0,
    can_operate: true, status: 'reported', shared_customer_contacts: [{ name: '<Мастер>', phone: '+79991234567' }],
    contact_name: 'Служебный контакт' };
  const html = shiftDetails(assignment);
  assert.match(html, /<details\b[^>]*><summary>Сведения о смене/);
  assert.match(html, /10:17/);
  assert.match(html, /В радиусе объекта/);
  assert.match(html, /\b0 м/);
  assert.match(html, /&lt;Мастер&gt;/);
  assert.match(html, /href="tel:\+79991234567"/);
  assert.doesNotMatch(html, /Служебный контакт|Место не указано/);
  for (const fields of [{ can_operate: false }, { status: 'cancelled' }, { cancelled_at: assignment.arrived_at }]) {
    const historical = shiftDetails({ ...assignment, ...fields, within_radius: 0, distance_meters: 165 });
    assert.match(historical, /Вне радиуса[^<]*165 м/);
    assert.doesNotMatch(historical, /Мастер|tel:/);
  }
  assert.match(shiftDetails({ ...assignment, arrived_at: null, within_radius: null, distance_meters: null }), /Контакты на объекте/);
  for (const empty of [null, {}, { arrived_at: 'неизвестно' }, { can_operate: true, shared_customer_contacts: [{}] }]) {
    assert.equal(shiftDetails(empty), '');
  }
});

test('объекты из личной истории остаются доступны по одному разу после исключения из активного каталога', () => {
  const active = { id: 12, name: 'Текущая площадка', location: 'Север' };
  const history = [
    { id: 4, object_id: '12', object_name: 'Устаревшее название' },
    { id: 3, object_id: 8, object_name: 'Архив <Юг>', address: 'Служебный адрес' },
    { id: 2, object_id: '8', object_name: 'Старое название' },
  ];
  const list = objectsPage([active], history);
  assert.match(list, /Объекты из моих смен/);
  assert.match(list, /Архив &lt;Юг&gt;/);
  assert.equal((list.match(/href="#employee\/objects\/8"/g) || []).length, 1);
  assert.equal((list.match(/href="#employee\/objects\/12"/g) || []).length, 1);
  assert.doesNotMatch(list, /Служебный адрес|Устаревшее название|Старое название/);
  assert.match(objectsPage([], history), /href="#employee\/objects\/8"/);
  assert.doesNotMatch(objectsPage([active], [history[0]]), /Объекты из моих смен/);
});

test('карточка площадки из истории показывает собственные смены и отсутствие допуска для новых работ', () => {
  const site = { id: '8', name: 'Архив', historical: true, location: 'Служебный адрес' };
  const history = [{ id: 3, object_id: 8 }, { id: 2, object_id: '7' }];
  const page = objectPage(site, history);
  assert.match(page, /для новых работ/i);
  assert.match(page, /href="#employee\/shifts\/3"/);
  assert.doesNotMatch(page, /Служебный адрес|Место не указано|href="#employee\/shifts\/2"/);
});

const workerProfile = { full_name: 'Мария <Иванова>', position: 'Бурильщик', callsign: '<Барс>',
  email: 'field@example.invalid', phone: '+79991234567', clothing_size: '48', shoe_size: '38' };

test('карточка даёт прямой доступ к личным данным, технике и спецодежде, документам и истории', () => {
  const card = profilePage(workerProfile);
  assert.match(card, /data-profile-photo/);
  assert.match(card, /data-profile-year/);
  assert.match(card, /Мария &lt;Иванова&gt;/);
  assert.match(card, /&lt;Барс&gt;/);
  assert.doesNotMatch(card, /data-employee-profile-form|field@example|Контакты и размеры|href="#employee\/profile\/contacts"/);
  const visibleLinks = [...card.replace(/<details\b[^]*?<\/details>/g,'').matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^]*?)<\/a>/g)];
  const label = href => visibleLinks.find(link => link[1] === href)?.[2].replace(/<[^>]+>/g,'') || '';
  assert.match(label('#employee/profile/personal'), /Личные данные/);
  assert.match(label('#employee/profile/equipment'), /Техника и спецодежда/);
  assert.match(label('#employee/profile/equipment'), /Выданные расходники и оборудование/);
  assert.match(label('#employee/profile/documents'), /документы и допуски/i);
  assert.match(card, /<button\b[^>]*data-employee-route="#employee\/profile\/results"[^>]*>Все итоги<\/button>/);
  assert.match(label('#employee/reports/history'), /Мои выезды и отчёты/);
});

for (const section of ['chat', 'knowledge', 'documents']) {
  test(`раздел ${section} показывает «В разработке» без неработающих действий`, () => {
    const page = futurePage(section);
    assert.match(page, /В разработке/);
    assert.doesNotMatch(page, /<(?:a|button|form|input|select|textarea)\b|\brole=["'](?:button|link|textbox)["']|\bcontenteditable\b/i);
  });
}

test('личные данные позволяют отдельно изменять ФИО и контакты и не содержат размеров', () => {
  const profile = profileDetailsPage(workerProfile,'personal');
  assert.match(profile, /Мария &lt;Иванова&gt;/);
  assert.match(profile, /Бурильщик/);
  assert.match(profile, /data-employee-profile-form="identity"/);
  assert.match(profile, /data-employee-profile-form="contacts"/);
  assert.match(profile, /type="date"[^>]*name="birth_date"|name="birth_date"[^>]*type="date"/);
  assert.match(profile, /name="callsign"/);
  assert.match(profile, /<dd>&lt;Барс&gt;<\/dd>/);
  assert.match(profile, /name="full_name"[^>]*value="Мария &lt;Иванова&gt;"/);
  assert.match(profile, /<button type="button" data-profile-cancel[^>]*>Отменить<\/button>/);
  assert.match(profileDetailsPage({},'personal'), /Дата рождения/);
  const legacy = profileDetailsPage({birth_date:'2024-02-31'},'personal');
  assert.doesNotMatch(legacy, /<time datetime="2024-02-31">/);
  assert.match(legacy, /Проверьте дату/);
  assert.match(profile, /data-profile-message/);
  assert.doesNotMatch(profile, /<(?:input|select)\b[^>]*\brequired\b/);
  assert.doesNotMatch(profile, /Размер одежды|Размер обуви|clothing_size|shoe_size/);
  for (const [group,names] of [['identity',['birth_date','callsign','full_name']],['contacts',['email','phone']]]) {
    const form = profile.match(new RegExp('<form\\b[^>]*data-employee-profile-form="'+group+'"[^>]*>([^]*?)</form>'))[1];
    assert.deepEqual([...form.matchAll(/\bname="([^"]+)"/g)].map(match => match[1]).sort(), names);
  }
  assert.match(profile, /name="email"[^>]*value="field@example.invalid"/);
  assert.match(profile, /name="phone"[^>]*value="\+79991234567"/);
});

test('техника и спецодежда показывает сохранённые размеры и даёт изменить их до первой выдачи', () => {
  const equipment = profileDetailsPage(workerProfile,'equipment');
  assert.match(equipment, /Мои размеры/);
  assert.match(equipment, /data-employee-profile-form="sizes"/);
  assert.match(equipment, /<dt>Размер одежды<\/dt><dd>48<\/dd>/);
  assert.match(equipment, /<dt>Размер обуви<\/dt><dd>38<\/dd>/);
  assert.deepEqual([...equipment.matchAll(/\bname="([^"]+)"/g)].map(match => match[1]).sort(), ['clothing_size','shoe_size']);
  assert.doesNotMatch(equipment, /field@example|data-employee-profile-form="(?:identity|contacts)"/);
  const firstVisit = profileDetailsPage({},'equipment');
  assert.match(firstVisit, /data-employee-profile-form="sizes"/);
  assert.match(firstVisit, /data-personal-stock/);
  assert.doesNotMatch(firstVisit, /в разработке/i);
});

test('старый черновик профиля переносит контакты и размеры по отдельности и сохраняет последующие правки', async () => {
  const {migrateProfileDraft} = await import('../../public/manager/employee/employee-cabinet.js');
  const key = 'maximum-work-profile-draft:14';
  const contacts = {email:'field@example.invalid',phone:''};
  const sizes = {shoe_size:'42',clothing_size:'48'};
  const identity = JSON.stringify({callsign:'Сокол'});
  const entries = new Map([[key,JSON.stringify({...contacts,...sizes})],[key+':identity',identity]]);
  const storage = {
    getItem: name => entries.get(name) ?? null,
    setItem: (name,value) => entries.set(name,value),
    removeItem: name => entries.delete(name),
  };
  migrateProfileDraft(storage,key);
  assert.deepEqual(JSON.parse(storage.getItem(key+':contacts')), contacts);
  assert.deepEqual(JSON.parse(storage.getItem(key+':sizes')), sizes);
  assert.equal(storage.getItem(key), null);
  storage.setItem(key+':sizes',JSON.stringify({shoe_size:'43'}));
  migrateProfileDraft(storage,key);
  assert.deepEqual(JSON.parse(storage.getItem(key+':sizes')), {shoe_size:'43'});
  assert.equal(storage.getItem(key+':identity'), identity);
});

test('история отделяет сохранённую дату старого отчёта от даты фактической геоотметки', () => {
  const row = {id:'8',visit_id:'8',assignment_id:'22',object_name:'Площадка',object_id:'5',status:'reported',
    work_date:'2026-11-23',report_work_date:'2026-11-25',arrived_at:'2026-11-23T01:10:00Z'};
  const html = reportsPage({day:{date:'2026-11-26',history:[row]}});
  assert.match(html, /datetime="2026-11-25"/);
  assert.match(html, /datetime="2026-11-23"[^]*?11:10/);
  assert.match(html, /Отчёт за[^]*?datetime="2026-11-25"/);
  assert.match(shiftDetails(row), /datetime="2026-11-23"/);
});

test('главная сохраняет все ожидающие отчёты и три последних посещения, полный журнал группирует все записи по фактическим дням', () => {
  const past = Array.from({length:7}, (_, i) => ({id:i+1,visit_id:i+1,object_id:1,
    object_name:'Площадка ' + (i+1),status:i<5?'reported':'arrived',can_submit_report:i>=5,
    arrived_at:'2026-11-20T0' + i + ':00:00Z',work_date:'2026-11-20'}));
  const secondDay = {...past[0],id:8,visit_id:8,work_date:'2026-11-21',arrived_at:'2026-11-21T02:00:00Z',
    report_work_date:'2026-10-02'};
  const missed = {id:9,assignment_id:9,work_date:'2026-11-22',object_name:'Плановая смена',status:'assigned'};
  const day = {date:'2026-11-26',history:[...past,secondDay,missed]};
  const preview = reportsPage({day});
  assert.match(preview, /<button\b[^>]*data-employee-route="#employee\/reports\/history"[^>]*>Вся история<\/button>/);
  const visits = html => [...html.matchAll(/href="#employee\/reports\/visits\/(\d+)(?:\/edit)?"/g)].map(match => Number(match[1]));
  assert.deepEqual(visits(preview),[7,6,8,5,4]);
  assert.doesNotMatch(preview, /Плановая смена/);
  assert.doesNotMatch(preview, /class="ec-status" data-status="reported"/);
  const journal = historyPage({day});
  assert.deepEqual(visits(journal), [8,7,6,5,4,3,2,1]);
  assert.match(journal, /Плановая смена[^]*?Прибытие не отмечено/);
  assert.equal((journal.match(/datetime="2026-11-20"/g) || []).length,1);
  assert.ok(journal.indexOf('datetime="2026-11-21"') < journal.indexOf('datetime="2026-11-20"'));
  assert.match(journal,/Отчёт за[^]*?datetime="2026-10-02"/);
});

test('назначение с прибытием в другой день остаётся в журнале один раз за день факта', () => {
  const visit = {id:18,visit_id:18,assignment_id:3,object_name:'Север',work_date:'2026-11-23',
    arrived_at:'2026-11-23T04:00:00Z',status:'reported'};
  const assignment = {id:3,assignment_id:3,status:'assigned',object_name:'Север',can_arrive:false,visit_on_another_date:true};
  const day = {date:'2026-11-26',assignment,history:[visit]};
  const summary = reportsPage({day});
  assert.doesNotMatch(summary, /Есть назначение|id="mark-arrival"/);
  assert.match(summary, /Я на объекте/);
  assert.match(summary,/visits\/18"/);
  const journal = historyPage({day});
  assert.match(journal,/visits\/18"/);
  assert.doesNotMatch(journal,/shifts\/3"/);
});

test('последовательные отметки с одинаковым временем выбирают последнее посещение, включая большие идентификаторы', () => {
  const first = {visit_id:'9007199254740992',id:'9007199254740992',assignment_id:5,
    object_name:'Первая площадка',object_id:1,work_date:'2026-11-26',status:'reported',arrived_at:'2026-11-26T02:00:00Z'};
  const last = {...first,id:'9007199254740993',visit_id:'9007199254740993',assignment_id:null,object_id:2,object_name:'Вторая площадка'};
  const day = {date:first.work_date,assignment:first,history:[first,last]};
  assert.match(reportsPage({day}), /<h2>Вторая площадка<\/h2>/);
  const journal = historyPage({day});
  assert.ok(journal.indexOf('Вторая площадка') < journal.indexOf('Первая площадка'));
});

test('сегодняшнее назначение с недоступной отметкой показывает площадку и самостоятельный выбор', () => {
  const assignment = {id:5, object_id:21, object_name:'Плановая площадка', work_date:'2026-11-26',
    status:'assigned', can_arrive:false, can_operate:true, visit_on_another_date:false};
  const page = reportsPage({day:{date:assignment.work_date,assignment,history:[assignment]}});
  assert.match(page, /<h2>Плановая площадка<\/h2>[^]*?Прибытие по назначению недоступно/);
  assert.match(page, /class="ec-primary" href="#employee\/reports\/arrival">Я на объекте/);
  assert.doesNotMatch(page, /id="mark-arrival"/);
});

test('фактическое посещение по-прежнему главное, а недоступный план на другом объекте остаётся видимым', () => {
  const visit = {id:7,visit_id:7,object_id:72,object_name:'Фактическая площадка',work_date:'2026-11-26',
    arrived_at:'2026-11-26T01:00:00Z',status:'arrived',can_submit_report:true};
  const assignment = {id:5,object_id:21,object_name:'Плановая площадка',work_date:visit.work_date,status:'assigned',
    can_arrive:false,visit_on_another_date:false};
  const page = reportsPage({day:{date:visit.work_date,assignment,history:[visit,assignment]}});
  assert.match(page, /<h2>Фактическая площадка<\/h2>[^]*?visits\/7\/edit"[^>]*>Заполнить отчёт/);
  assert.match(page, /Назначение на сегодня[^]*?Плановая площадка[^]*?Прибытие по назначению недоступно/);
  assert.doesNotMatch(page, /id="mark-arrival"/);
});
