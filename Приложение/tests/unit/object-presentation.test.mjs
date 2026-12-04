import test from 'node:test';
import assert from 'node:assert/strict';
import { objectViewHistory } from '../../public/manager/objects/object-history.js';
import { objectDetails, objectEditor, objectContactEditorRow, objectDocumentRequirementEditorRow, documentChangeLabel } from '../../public/manager/objects/object-editor.js';
import { permissionKeys } from '../../public/manager/shared/access-policy.js';
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

test('вход в комплект показывает строки, затем отдельную форму по адресному действию', () => {
  const document = {id:'ks',type:'ks',title:'КС',status:'pending',applicability:'required',responsible_employee_id:'9',responsible:'Ирина'};
  const item = {id:1,version:5,document_requirements:[document,{...document,id:'old',responsible_employee_id:'8',responsible:'Прежнее имя'}]};
  const render = documentAction => objectEditor(item,escape,{permissions:permissionKeys,section:'handover',documentAssignees:[{id:9,full_name:'Ирина'}],documentAction});
  const list = render(null);
  assert.doesNotMatch(list,/data-document-field=|type="submit"/);
  assert.match(list,/Редактировать<\/button>/);
  assert.match(list,/Переназначить<\/button>/);
  assert.match(list,/Требуется переназначение/);
  assert.doesNotMatch(list,/Ответственный: Прежнее имя/);
  const assign = render({mode:'assign',id:'ks'});
  assert.match(assign,/data-document-field="responsible_employee_id"/);
  assert.doesNotMatch(assign,/data-document-field="note"|Прежнее имя/);
  assert.match(assign,/type="submit">Переназначить<\/button>/);
  const edit = render({mode:'edit',id:'ks'});
  assert.match(edit,/data-document-field="note"/);
  assert.doesNotMatch(edit,/data-document-field="responsible_employee_id"|Прежнее имя/);
  assert.match(edit,/type="submit">Сохранить<\/button>/);
});

test('редактор выводит открытые документы первыми и выбирает вид только внутри добавления', () => {
  const rows = [{id:'s',type:'ks',title:'Сданный акт',status:'done',applicability:'required',due_date:'2026-12-09',done_at:'2026-12-01T00:00:00Z',done_by_name:'Мария',responsible:'Мария'},
    {id:'p',type:'other',title:'Открытая схема',status:'pending',applicability:'required'}];
  const render = documentAction => objectEditor({id:1,document_requirements:rows},escape,{permissions:permissionKeys,section:'handover',documentAction});
  const list = render(null);
  assert.doesNotMatch(list,/id="object-document-type"/);
  assert.match(list,/Открытая схема[\s\S]*Сданный акт[\s\S]*Сдан 01\.12\.2026 · Мария/);
  assert.doesNotMatch(list,/09\.12\.2026/);
  assert.match(list,/Срок и примечание<\/button>/);
  assert.equal(list.split('Мария').length - 1,1);
  assert.match(render({mode:'add',id:'new',type:'act'}),/id="object-document-type" data-document-field="type"/);
  assert.deepEqual(rows.map(row=>row.id),['s','p']);
});

test('для каждого документа выбирают сотрудника по ID и конкретную дату', () => {
  const employees = [{id: 12, full_name: 'Анна', position: 'Прораб', cabinet_available: true}, {id: 19, full_name: 'Анна', position: 'Мастер', cabinet_available: false}];
  const item = { id: 8, document_requirements: [{ id: 'act', type: 'act', status: 'pending', applicability: 'required', due_date: '2026-12-04', responsible_employee_id: 19 }] };
  const open = mode => objectEditor(item, escape, { permissions: permissionKeys, section: 'handover', documentAssignees: employees, documentAction:{mode,id:'act'} });
  const editor = open('assign');
  assert.match(editor, /<select[^>]*data-document-field="responsible_employee_id"/);
  assert.match(editor, /value="19" selected[^>]*>[^<]*Анна[^<]*Мастер/);
  assert.match(editor, /value="19" selected[^>]*>[^<]*Ожидает активации кабинета/);
  assert.match(open('edit'), /<input[^>]*type="date"[^>]*data-document-field="due_date"[^>]*value="2026-12-04"/);
  assert.doesNotMatch(editor, /<input[^>]*data-document-field="responsible"/);
  assert.doesNotMatch(editor, /data-document-field="period"|>Период</);
  const historic = objectDocumentRequirementEditorRow({type:'act', responsible:'Прежний ответственный'}, 'act', escape, employees, 'assign');
  assert.match(historic, /data-previous-name="Прежний ответственный"[^>]*hidden/);
  assert.doesNotMatch(historic, />Прежний ответственный<\/option>/);
  const revoked = objectDocumentRequirementEditorRow({type:'act', responsible_employee_id:42, responsible:'Прежнее имя'}, 'act', escape, employees, 'assign');
  assert.match(revoked, /<option value="42" selected disabled hidden>Выберите ответственного<\/option>/);
  assert.doesNotMatch(revoked, /<option[^>]*>[^<]*Прежнее имя/);
  assert.match(revoked, /<\/select>[\s\S]*Прежнее имя/);
  assert.match(revoked, /<option value="">/);
  assert.match(revoked, /<option value="12">/);
  const oldItem = { id: 8, document_requirements: [{type:'act', applicability:'required', status:'pending', responsible:'Прежнее имя'}] };
  const legacyPanel = objectDetails(oldItem, escape, { permissions: permissionKeys }).match(/<section class="object-completion-documents[\s\S]*?<\/section>/)[0];
  assert.match(legacyPanel, /Не назначен/);
  assert.doesNotMatch(legacyPanel, /Прежнее имя/);
});

test('несданное требование без допустимого исполнителя показывает свободное назначение, сданное сохраняет имя', () => {
  const row = {id:'act',type:'act',applicability:'required',status:'pending',responsible_employee_id:42,responsible:'Прежнее имя',document_assignee_eligible:false};
  const view = requirement => objectDetails({id:8,stage:'work_completed',document_requirements:[requirement]},escape,
    {permissions:permissionKeys,employeeId:42});
  assert.match(view(row), /Не назначен/);
  assert.doesNotMatch(view(row), /Прежнее имя|Ранее назначен/);
  assert.doesNotMatch(view(row), /Ожидает сдачи ответственным|data-document-submission=/);
  const done = view({...row,status:'done'});
  assert.match(done, /Прежнее имя/);
  assert.doesNotMatch(done, /Требуется переназначение|data-document-submission=/);
});

test('в комплекте сначала видны открытые документы, затем файлы с раскрываемыми сведениями о сдаче', () => {
  const files = [
    {id:'finished',title:'Подписанный акт',type:'other',applicability:'required',status:'done',signed_file:{id:'sample',name:'Файл подписанного акта.pdf'}},
    {id:'open',title:'Исполнительная схема',type:'other',applicability:'required',status:'pending',due_date:'2026-12-06'},
  ];
  const html = objectDetails({id:40,stage:'production',document_requirements:files},escape,
    {permissions:['view_objects','view_object_contract']}).match(/<section class="object-completion-documents[\s\S]*?<\/section>/)[0];
  assert.ok(html.indexOf('Исполнительная схема') < html.indexOf('Подписанный акт'));
  assert.match(html, /<h3[^>]*>Ожидают сдачи<\/h3>/);
  assert.match(html, /<h3[^>]*>Сдано<\/h3>/);
  assert.match(html, /<details[^>]*>[\s\S]*?<summary[^>]*>[\s\S]*?Подписанный акт/);
  assert.doesNotMatch(html, /edit-handover-documents|data-document-submission/);
});

test('после сдачи видны фактическая дата и просрочка против срока на момент сдачи', () => {
  const requirement = {id:'act',type:'act',applicability:'required',status:'done',responsible:'Мария',due_date:'2026-12-11',done_due_date:'2026-12-04',done_at:'2026-12-05T15:30:00Z'};
  const html = objectDetails({id:8, document_requirements:[requirement]}, escape, {permissions:permissionKeys});
  assert.match(html, /04\.12\.2026/);
  assert.match(html, /06\.12\.2026/);
  assert.match(html, /Просроч[^<]*2 дн/);
});

test('назначение в комплекте и сдача подписанного файла доступны разным участникам', () => {
  const row = {id:'act',type:'act',applicability:'required',status:'pending',responsible_employee_id:'19'};
  const item = {id:39,stage:'work_completed',document_requirements:[row]};
  const card = (object, person) => objectDetails(object,escape,{permissions:permissionKeys,employeeId:person});
  const editor = objectEditor(item,escape,{permissions:permissionKeys,section:'handover'});
  assert.doesNotMatch(editor, /data-document-field="status"|<option[^>]*value="done"/);
  assert.match(card(item,19), /Сдать документ|>Сдать</);
  assert.doesNotMatch(card(item,20), /Сдать документ|>Сдать</);
  assert.doesNotMatch(card({...item,stage:'production'},19), /Сдать документ|>Сдать</);
  const signed = {...item, document_requirements:[{...row,status:'done',signed_file:{id:'8cc0bdb4-13b6-4ead-b961-6efa9cf7edc2',name:'Подписанный акт.pdf'}}]};
  assert.match(card(signed,20), /Подписанный акт\.pdf/);
  const reader = {permissions:['employee_cabinet','view_objects','view_object_contract'],employeeId:19};
  assert.doesNotMatch(objectDetails(item,escape,reader), /data-document-submission=/);
  const receipt = objectDetails(signed,escape,reader);
  assert.match(receipt, /Подписанный акт\.pdf/);
  assert.doesNotMatch(receipt, /data-signed-file=|Файл не прикреплён/);
  const downloadOnly = { permissions: ['view_objects','view_object_contract','download_object_documents'] };
  assert.match(objectDetails({...signed,closed_at:'2026-12-01'},escape,downloadOnly), /data-signed-file="8cc0bdb4-13b6-4ead-b961-6efa9cf7edc2"/);
  assert.doesNotMatch(objectEditor(signed,escape,{permissions:permissionKeys,section:'handover'}), /data-remove-document-requirement|data-document-field="responsible_employee_id"/);
});

test('карточка без договорных данных открывает только сданные файлы при самостоятельном праве скачивания', () => {
  const object = {id:91,name:'Школа',contract_number:'Скрытый договор',document_requirements:[{title:'Скрытое поручение',applicability:'required',status:'pending'}]};
  const html = objectDetails(object,escape,{permissions:['view_objects','download_object_documents']});
  assert.match(html,/Документы для сдачи объекта/);
  assert.doesNotMatch(html,/Скрытый договор|Скрытое поручение|data-document-submission|data-document-tasks=/);
  assert.doesNotMatch(objectDetails(object,escape,{permissions:['view_objects']}),/Документы для сдачи объекта/);
});

test('история отличает тёзок и сохраняет исходный срок после переноса и сдачи', () => {
  const before = {responsible:'Анна',responsible_employee_id:'12',due_date:'2026-12-01',status:'pending'};
  const after = {...before,responsible_employee_id:'19',due_date:'2026-12-04',status:'done',done_due_date:'2026-12-04',done_at:'2026-12-05T15:30:00Z'};
  const label = documentChangeLabel({title:'Акт',before,after});
  assert.match(label, /Анна · № 12 → Анна · № 19/);
  assert.match(label, /01\.12\.2026 → 04\.12\.2026/);
  assert.match(label, /Сдан 06\.12\.2026/);
  assert.match(label, /Просрочка 2 дн/);
});

test('в комплекте видны имя файла и короткая кнопка, просмотр документа не выглядит личным поручением', () => {
  const pending = {id:'scheme',type:'other',title:'Схема',applicability:'required',status:'pending',responsible_employee_id:19};
  const signed = {...pending,id:'act',title:'Акт',status:'done',signed_file:{id:'f-1',name:'Акт <объёмы>.pdf'}};
  const item = {id:40,stage:'production',document_requirements:[signed,pending]};
  const panel = objectDetails(item,escape,{permissions:permissionKeys,employeeId:19}).match(/<section class="object-completion-documents[\s\S]*?<\/section>/)[0];
  assert.match(panel, /<span class="handover-file-name">Акт &lt;объёмы&gt;\.pdf<\/span>/);
  assert.match(panel, /aria-label="Скачать Акт &lt;объёмы&gt;\.pdf"[^>]*>Скачать<\/button>/);
  assert.doesNotMatch(panel, /Нужно сдать|Сдача откроется/);
  assert.doesNotMatch(panel, /data-document-submission=/);
});

test('в истории старого сданного документа видно, какой файл добавили позже', () => {
  const before = {status:'done', due_date:'2026-12-04'};
  const after = {...before, signed_file:{id:'f-1',name:'Подписанный акт.pdf'}};
  assert.match(documentChangeLabel({title:'Акт',before,after}), /Акт · Прикреплён файл: Подписанный акт\.pdf/);
});

test('карточка группирует людей по уровню, не меняя основной контакт, и открывает номер для звонка', () => {
  const contacts = [
    { name: 'Иван', phone: '+79000000000', position: 'Прораб', level: 3, level_name: 'Площадка', call_note: 'Допуск <корпус 1>' },
    { name: 'Анна', level: 1, level_name: 'Руководство' },
    { name: 'Олег', level: 3 },
    { name: 'Прежний контакт' }
  ];
  const card = () => objectDetails({ id: 1, name: 'Объект', stage: 'application', customer_contacts: contacts }, escape, { permissions: permissionKeys });
  const html = card();
  assert.equal(html.split('Уровень 3').length - 1, 1);
  assert.ok(html.indexOf('Руководство') < html.indexOf('Площадка'));
  assert.match(html, /Уровень 3[\s\S]*Площадка[\s\S]*Иван[\s\S]*Олег[\s\S]*Без уровня[\s\S]*Прежний контакт/);
  assert.match(html, /href="tel:\+79000000000"/);
  assert.match(html, /Допуск &lt;корпус 1&gt;/);
  contacts[0].level = 1;
  contacts[0].level_name = 'Руководство';
  const moved = card();
  assert.ok(moved.indexOf('Иван') < moved.indexOf('Уровень 3'));
  assert.equal(contacts[0].name, 'Иван');
});

test('два первых контакта видны с телефонами, остальные раскрываются по запросу', () => {
  const render = contacts => objectDetails({ id: 1, name: 'Корпус', stage: 'request', customer_contacts: contacts }, escape, { permissions: permissionKeys });
  const anna = { name: 'Анна', phone: '+79000000001', level: 1, level_name: 'Координация', call_note: 'До начала смены' };
  const boris = { name: 'Борис', level: 1, position: 'Инженер', phone: '+79000000002' };
  const vera = { name: 'Вера', level: 2, level_name: 'Площадка' };
  const html = render([vera, anna, boris]);
  const disclosure = html.match(/<details class="object-contact-others">([\s\S]*?)<\/details>/);
  assert.ok(disclosure, 'список остальных контактов свёрнут при открытии карточки');
  const visible = html.slice(0, disclosure.index);
  assert.match(visible, /Анна[\s\S]*?href="tel:\+79000000001"/);
  assert.match(visible, /Борис[\s\S]*Инженер[\s\S]*href="tel:\+79000000002"/);
  assert.doesNotMatch(visible, /Вера|Площадка/);
  assert.match(disclosure[1], /<summary>[\s\S]*Ещё 1 контакт<[\s\S]*<\/summary>[\s\S]*Площадка[\s\S]*Вера/);
  assert.doesNotMatch(disclosure[1], /Анна|Борис|Координация/);
  assert.doesNotMatch(render([anna]), /object-contact-others/);
  assert.doesNotMatch(render([anna, vera]), /object-contact-others/);
  assert.match(render([anna, vera]), /Координация[\s\S]*Анна[\s\S]*Площадка[\s\S]*Вера/);
});

test('если уровень продолжается после раскрытия, его заголовок связан с оставшимися строками', () => {
  const customer_contacts = ['А', 'Б', 'В', 'Г'].map(name => ({ name, level_id: 'group', level: 1, level_name: 'Координаторы' }));
  const html = objectDetails({ id: 1, customer_contacts }, escape, { permissions: permissionKeys });
  const heading = html.match(/<h4 id="([^"]+)">Координаторы<\/h4>/);
  assert.ok(heading);
  assert.equal(html.split('Координаторы').length - 1, 1);
  const disclosure = html.match(/<details class="object-contact-others">([\s\S]*?)<\/details>/)[1];
  assert.match(disclosure, /Ещё 2 контакта</);
  assert.ok(disclosure.includes(`aria-labelledby="${heading[1]}"`));
  assert.match(disclosure, /<strong>В<\/strong>[\s\S]*<strong>Г<\/strong>/);
});

test('номер можно прочитать отдельно от ссылки звонка, старый неполный номер остаётся в исходном виде', () => {
  const customer_contacts = [{ name: 'Анна', phone: '+79000000001' }, { name: 'Архив', phone: '12-34' }];
  const html = objectDetails({ id: 1, customer_contacts }, escape, { permissions: permissionKeys });
  assert.match(html, /<span data-contact-number>\+7 \(900\) 000-00-01<\/span>\s*<a [^>]*href="tel:\+79000000001"/);
  const call = html.match(/<a [^>]*href="tel:\+79000000001"[^>]*>[\s\S]*?<\/a>/)[0];
  assert.match(call, /aria-label="Позвонить[^"]*\+7 \(900\) 000-00-01"/);
  assert.match(call, /<svg[^>]+aria-hidden="true"/);
  assert.equal(call.replace(/<[^>]+>/g, '').trim(), '');
  assert.match(html, /class="object-contact-phone-legacy">12-34<\/span>/);
});

test('общий уровень подписан выбранным в настройках названием', () => {
  const html = objectDetails({ id: 7, stage: 'request', name: 'Корпус', customer_contacts: [{ name: 'Анна', level_id: 'office', level: 1, level_name: 'Согласования' }] }, escape, { permissions: permissionKeys });
  assert.match(html, /<h4>Согласования<\/h4>/);
});

test('прежний номер не объединяет контакт с новым общим уровнем на той же позиции', () => {
  const contacts = [{ name: 'Анна', level: 1, level_name: 'Старое назначение' }, { name: 'Сергей', level_id: 'site', level: 1, level_name: 'Координаторы' }];
  const html = objectDetails({ id: 7, stage: 'request', name: 'Корпус', customer_contacts: contacts }, escape, { permissions: permissionKeys });
  assert.match(html, /<h4>Координаторы<\/h4>[\s\S]*Сергей[\s\S]*Старое назначение[\s\S]*Анна/);
  assert.doesNotMatch(html, /object-contact-others/);
});

test('совпадающие сведения при передаче не создают вторую карточку', () => {
  const saved = { name: 'Объект', contractor_name: 'Единый учебный заказчик', description: 'Учебная задача', latitude: 48.5, longitude: 135.1, radius: 120 };
  const html = objectDetails({ id: 1, stage: 'production', ...saved, radius: '120', released_at: '2026-11-10T12:00:00Z', production_snapshot: saved }, escape, { permissions: permissionKeys });
  assert.match(html, /Сведения, сохранённые при передаче и доступные вам, совпадают с текущими/);
  assert.equal(html.split('Единый учебный заказчик').length - 1, 1);
  assert.doesNotMatch(html, /object-snapshot|has-snapshot|Версия для производства|class="object-transfer-change"|не менялись/);
  assert.ok(html.indexOf('id="object-transfer-history"') > html.indexOf('class="object-information'));
});

test('история передачи показывает только отличия и экранирует прежние значения', () => {
  const saved = { name: 'Объект', contractor_name: '<img src=x onerror=bad>', contract_details: 'Без изменений' };
  const html = objectDetails({ id: 1, stage: 'production', ...saved, contractor_name: 'Текущий заказчик', description: 'Добавленная заметка', production_snapshot: saved }, escape, { permissions: permissionKeys });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.equal((history.match(/class="object-transfer-change"/g) || []).length, 2);
  assert.match(history, /При передаче<\/dt><dd>Не указано/);
  assert.match(history, /Сейчас<\/dt><dd>Добавленная заметка/);
  assert.match(history, /&lt;img src=x onerror=bad&gt;/);
  assert.doesNotMatch(history, /<img|Без изменений|Геоточка|Радиус/);
});

test('скрытые изменения не раскрываются даже сообщением о различиях', () => {
  const html = objectDetails({ id: 1, name: 'Объект', stage: 'production', price_details: 'Новая скрытая цена', contract_details: 'Новый скрытый договор', production_snapshot: { name: 'Объект', price_details: 'Старая скрытая цена', contract_details: 'Старый скрытый договор' } }, escape, { permissions: ['view_objects'] });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.match(history, /Сведения, сохранённые при передаче и доступные вам, совпадают/);
  assert.doesNotMatch(history, /скрыт|Стоимость|Условия договора|class="object-transfer-change"/);
});

test('отсутствующая версия или дата не подменяются придуманной историей', () => {
  for (const snapshot of [null, [], 'legacy']) {
    const html = objectDetails({ id: 1, name: 'Объект', stage: 'production', production_snapshot: snapshot }, escape, { permissions: permissionKeys });
    assert.doesNotMatch(html, /id="object-transfer-history"/);
  }
  const html = objectDetails({ id: 1, name: 'Объект', stage: 'production', released_at: 'invalid', production_snapshot: { name: 'Объект' } }, escape, { permissions: permissionKeys });
  assert.match(html, /id="object-transfer-history"/);
  assert.doesNotMatch(html, /<time|Invalid Date|undefined/);
});

test('редактирование объекта показывает поля плоской формой без скрывающихся групп', () => {
  const html = objectEditor({ id: 1, name: 'Объект', version: 3 }, escape, { permissions: permissionKeys });
  assert.match(html, /<dialog[^>]+aria-labelledby="object-edit-title"/);
  assert.equal((html.match(/<form /g) || []).length, 1);
  assert.doesNotMatch(html, /<details|<summary|Короткое обозначение|Хранится отдельно от рабочего названия/);
  const fields = [...html.matchAll(/<(?:input|textarea) id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(fields, ['official_name', 'name', 'contractor_name', 'description']);
  assert.match(html, /data-object-section="information"/);
  assert.doesNotMatch(html, /name="(?:contract_number|contact_name|contact_phone|address|contract_file)"|object-map/);
  assert.doesNotMatch(html, /(?:input|textarea) id="(?:contact_details|contract_details|price_details)"/);
  const creation = objectEditor({}, escape, { permissions: permissionKeys });
  assert.match(creation, /<dialog class="object-edit-dialog object-form-page object-create-dialog"/);
  assert.match(creation, /name="name"/);
  assert.match(creation, /name="description"/);
  assert.match(creation, /name="contact_name"/);
  assert.match(creation, /name="contact_phone" type="tel"/);
  assert.doesNotMatch(creation, /<details|name="address"|name="contractor_name"|name="contact_details"|name="price_details"|object-map/);
});

test('короткое создание даёт только название без права изменять заметку', () => {
  const html = objectEditor({ description: 'Нельзя раскрывать', contractor_name: 'Лишние данные' }, escape, { permissions: ['view_objects','create_objects'] });
  assert.match(html, /name="name"[^>]* required/);
  assert.match(html, /Создать объект/);
  assert.doesNotMatch(html, /name="description"|Нельзя раскрывать|Лишние данные|name="version"|<details|object-map/);
  const readOnlyNotes = objectEditor({}, escape, { permissions: ['view_objects','create_objects','view_object_notes'] });
  assert.doesNotMatch(readOnlyNotes, /name="description"|Заметка по заявке/);
});

test('контактные поля короткой формы и полного редактирования защищены отдельными правами', () => {
  const record = { name:'Объект', contact_name:'<img src=x>', contact_phone:'+79000000000', contact_details:'Исходный текст' };
  const create = objectEditor(record, escape, { permissions: permissionKeys });
  assert.match(create, /value="&lt;img src=x&gt;"/);
  assert.match(create, /value="\+7 \(900\) 000-00-00"/);
  assert.doesNotMatch(create, /name="contact_details"/);
  const denied = objectEditor(record, escape, { permissions:['view_objects','create_objects'] });
  assert.doesNotMatch(denied, /contact_name|contact_phone|Исходный текст|&lt;img/);
  const readOnly = objectEditor({...record,id:1}, escape, { permissions:['view_objects','view_object_contacts'], section:'contacts' });
  assert.doesNotMatch(readOnly, /name="contact_name"|name="contact_phone"/);
  assert.match(readOnly, /\+7 \(900\) 000-00-00/);
  assert.match(readOnly, /Исходный текст/);
});

test('старый снимок различает неизвестный контакт и известное пустое значение', () => {
  const original = {name:'Объект'};
  const before = JSON.stringify(original);
  const html = objectDetails({id:1,name:'Объект',stage:'production',contact_name:'Новый контакт',contact_phone:'+79000000000',production_snapshot:original},escape,{permissions:permissionKeys});
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.equal((history.match(/Не фиксировалось в этой версии/g)||[]).length,2);
  assert.match(history,/\+7 \(900\) 000-00-00/);
  assert.equal(JSON.stringify(original),before);
  const knownEmpty = objectDetails({id:1,name:'Объект',stage:'production',contact_name:'Контакт',production_snapshot:{name:'Объект',contact_name:''}},escape,{permissions:permissionKeys});
  assert.doesNotMatch(knownEmpty,/Не фиксировалось в этой версии/);
  const denied = objectDetails({id:1,name:'Объект',stage:'production',contact_name:'Скрытый контакт',contact_phone:'+79000000000',production_snapshot:original},escape,{permissions:['view_objects']});
  assert.doesNotMatch(denied,/Скрытый контакт|Телефон ответственного|Не фиксировалось/);
});

test('модальная форма сохраняет права полей и экранирует значения', () => {
  const html = objectEditor({ id: 1, name: 'Объект', description: '<script>bad</script>', contract_details: 'Скрытый договор', price_details: 'Скрытая стоимость', version: 3 }, escape, { permissions: ['view_objects', 'view_object_notes', 'edit_object_notes'] });
  assert.match(html, /<textarea id="description"/);
  assert.doesNotMatch(html, /<script>|Скрытый|id="contract_details"|id="price_details"|name="name"/);
  assert.match(html, /&lt;script&gt;/);
});

test('четыре входа сохраняются, отчёты не ссылаются на нижнюю ленту', () => {
  const html = objectDetails({id:1,name:'Объект',stage:'preparation',version:6,work_history:[{report_id:12},{report_id:12},{report_id:15}],views:[{},{}]}, escape, {permissions:permissionKeys});
  assert.equal((html.match(/class="object-metric tone-/g)||[]).length,4);
  for (const label of ['Отчёты','Отчёт руководителя','Сотрудники','Расходы по объекту']) assert.ok(html.includes(label));
  for (const retired of ['Отчётов с позициями','Позиций работ','Открыли объект','Версия карточки','object-context']) assert.equal(html.includes(retired),false,retired);
  assert.doesNotMatch(html,/open-object-reports|aria-controls="object-reports"|object-metric-arrow/);
  assert.equal((html.match(/Пока недоступно/g)||[]).length,1);
  assert.match(html, /<button[^>]+data-object-reports[^>]+aria-haspopup="dialog"[^>]*>[\s\S]+?Отчёты сотрудников/);
  assert.match(html,/<button[^>]+data-object-warehouse[^>]+aria-haspopup="dialog"[^>]*>[\s\S]+?Расходы по объекту/);
  assert.equal((html.match(/aria-current="step"/g)||[]).length,1);
});

test('в окне отчётов одна запись на сменный отчёт, все количества и комментарии при своих работах', async () => {
  const { objectReportList } = await import('../../public/manager/objects/object-editor.js');
  assert.equal(typeof objectReportList, 'function');
  const common = { employee_name:'Иванов <А>', shape:'round', diameter_mm:100, thickness_mm:180, position:'floor', purpose_name:'Вентиляция' };
  const latest = { ...common, report_id:27, work_date:'2026-11-23', report_text:'Общий <итог>' };
  const previous = { ...common, report_id:24, work_date:'2026-11-22', report_text:'' };
  const html = objectReportList([
    { ...latest, work_name:'Круглая работа', quantity:3, comment_text:'К строке <один>' },
    { ...latest, work_name:'Другая работа', quantity:2, position:'ceiling', work_height_mm:3200, comment_text:'' },
    { ...previous, work_name:'Ранняя работа', quantity:1, comment_text:'' },
  ], escape);
  assert.equal((html.match(/Иванов &lt;А&gt;/g) || []).length, 2);
  assert.equal((html.match(/Итог смены/g) || []).length, 1);
  assert.match(html, /2026-11-23[\s\S]*Круглая работа[\s\S]*3 шт\.[\s\S]*К строке &lt;один&gt;[\s\S]*Другая работа[\s\S]*2 шт\.[\s\S]*Общий &lt;итог&gt;[\s\S]*2026-11-22[\s\S]*Ранняя работа/);
  assert.doesNotMatch(html, /<А>|<итог>|<один>/);
  assert.match(html, /Другая работа[^<]*потолок · высота 3,2 м/);
  assert.match(objectReportList([], escape), /На объекте пока нет сданных отчётов с работами/);
  const withAddition = objectReportList([{...latest, work_name:'Исходная', quantity:1, additions:[{
    author_name:'Автор <1>', submitted_at:'2026-11-23T01:02:00Z', report_text:'Добавлено позже',
    report_items:[{...common,work_name:'Новая работа',quantity:2}],consumables:[],
  }]}],escape);
  assert.match(withAddition,/Дополнение[\s\S]*Автор &lt;1&gt;[\s\S]*Новая работа[\s\S]*Добавлено позже/);
});

test('каждое открытие перечитывает отчёты объекта и учитывает текущий доступ', async () => {
  const { loadObjectReportList } = await import('../../public/manager/objects/object-editor.js');
  assert.equal(typeof loadObjectReportList, 'function');
  const work = { report_id:9, work_date:'2026-11-23', employee_name:'Сотрудник', work_name:'Проходка', quantity:1, shape:'round', diameter_mm:100, thickness_mm:220, position:'ceiling', work_height_mm:3200, purpose_name:'Вентиляция' };
  const responses = [{work_history:[]}, {work_history:[work]}, {}];
  const api = async (path, body, method) => {
    assert.deepEqual([path, body, method], ['/api/manager/objects/34', undefined, 'GET']);
    return responses.shift();
  };
  assert.match(await loadObjectReportList(34, api, escape), /пока нет сданных отчётов/);
  const actual = await loadObjectReportList(34, api, escape);
  assert.match(actual, /Проходка/);
  assert.match(actual, /потолок · высота 3,2 м/);
  const denied = await loadObjectReportList(34, api, escape);
  assert.match(denied, /Нет доступа/);
  assert.doesNotMatch(denied, /Проходка|пока нет сданных отчётов/);
  assert.equal(responses.length, 0);
});

test('каждый раздел объекта открывается только со своим правом и просмотром объекта', () => {
  const item = {id:1,name:'Объект',stage:'request'};
  const render = (...permissions) => objectDetails(item,escape,{permissions});
  for (const right of ['manage_equipment','view_warehouse','manage_warehouse','view_work_reports']) {
    assert.match(render('view_objects',right),/<button[^>]*data-object-warehouse/);
    assert.doesNotMatch(render(right),/data-object-warehouse/);
    assert.doesNotMatch(render('view_objects',right),/data-object-participants/);
  }
  assert.match(render('view_objects','manage_assignments'),/<button[^>]*data-object-participants[^>]*aria-haspopup="dialog"/);
  assert.doesNotMatch(render('manage_assignments'),/data-object-participants/);
  assert.doesNotMatch(render('view_objects','manage_supply_requests'),/data-object-warehouse|data-object-participants/);
});

test('организатор видит создание заявки в шапке открытого объекта', () => {
  const render = (permissions,closed_at = null) => objectDetails({id:1,name:'Объект',stage:'production',closed_at},escape,{permissions});
  const rights = ['view_objects','manage_supply_requests'];
  assert.match(render(rights),/data-create-object-supply[^>]*>Создать заявку на доставку<\/button>[\s\S]*?<\/header>/);
  for (const closed of [null,'2026-11-23']) {
    assert.match(render(rights,closed),/<button[^>]*data-list-object-supply[^>]*>Заявки на доставку<\/button>/);
    assert.doesNotMatch(render(['view_objects'],closed),/data-list-object-supply/);
  }
  for (const html of [render(['manage_supply_requests']),render(['view_objects','manage_warehouse']),render(rights,'2026-11-23')]) {
    assert.doesNotMatch(html,/data-create-object-supply/);
  }
});

test('карточка не раскрывает поля, счётчики и исторические сведения без прав', () => {
  const html = objectDetails({id:1,name:'Объект',stage:'production',version:1,contract_details:'Скрытый договор',price_details:'Скрытая стоимость',work_history:[{report_id:1}],views:[{}],production_snapshot:{price_details:'Скрытая версия'}},escape,{permissions:['view_objects']});
  for (const forbidden of ['Скрытый','data-object-reports','Позиций работ','Открыли объект','Условия договора','Стоимость и расценки']) assert.equal(html.includes(forbidden),false,forbidden);
  assert.match(html,/Нет доступа/);
  assert.match(html,/Информация об объекте/);
  assert.match(html,/Производство<\/h3><span>Текущий этап/);
});

test('плитка отчётов открывается и при пустом списке; пользовательские значения экранируются', () => {
  const html = objectDetails({id:1,name:'<script>bad</script>',stage:'preparation',work_history:[],description:'<img src=x onerror=bad>'},escape,{permissions:permissionKeys});
  assert.match(html,/Отчёты сотрудников[^<]*<\/strong>[^]*?Открыть<\/span><\/button>/);
  const noObject = objectDetails({ id:1 }, escape, { permissions:['view_work_reports'] });
  assert.doesNotMatch(noObject, /data-object-reports/);
  assert.doesNotMatch(html,/<strong>\d+<\/strong>/);
  assert.equal(html.includes('<script>'),false);
  assert.equal(html.includes('<img src='),false);
});

test('четыре вехи отражают сохранённый статус без прежних предварительных перечней', () => {
  for(const stage of ['request','preparation','production','work_completed']) {
    const html=objectDetails({id:1,name:'Объект',stage,version:1},escape,{permissions:permissionKeys});
    assert.equal((html.match(/class="object-phase-marker"/g)||[]).length,4);
    assert.equal((html.match(/aria-current="step"/g)||[]).length,1);
    assert.doesNotMatch(html,/Перечень предварительный|К передаче:|К подготовке:|К завершению:/);
    assert.doesNotMatch(html,/class="object-geodata"/);
    assert.match(html,/id="back-list"[^>]*aria-label="К списку объектов"/);
  }
});

test('свободная заметка не выдается за заранее известный состав работ',()=>{
  const html=objectDetails({id:1,name:'Объект',stage:'production',version:2,description:'Уточнить по осмотру'},escape,{permissions:permissionKeys});
  const timeline=html.match(/<ol class="object-phase-list"[^>]*>(.*?)<\/ol>/s)[1];
  assert.doesNotMatch(timeline,/состав и объём работ|выполненные объёмы/);
  assert.match(html,/Заметка по заявке/);
  assert.doesNotMatch(html,/Задача и уточнения|Состав и объём работ уточняются/);
  assert.match(html,/Уточнить по осмотру/);
});

test('договорное название главное, остальные сведения разнесены по смысловым группам', () => {
  const item = { id: 2, stage: 'preparation', official_name: 'Договорное название', name: 'Рабочий код', contract_number: 'Д-17', contractor_name: 'Заказчик', contact_name: 'Контакт', contact_phone: '+79000000000' };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  assert.match(html, /<h1 aria-label="Договорное название"/);
  const facts = html.slice(html.indexOf('class="object-info-values"'));
  const labels = [...facts.matchAll(/<dt>(.*?)<\/dt>/g)].map(match => match[1]);
  assert.deepEqual(labels.slice(0, 3), ['Название по договору', 'Рабочее название', 'Заказчик']);
  assert.match(facts, /id="object-section-contract"/);
  assert.match(facts, /id="object-section-contacts"/);
  assert.match(facts, /Д-17/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.match(denied, /<h1 aria-label="Рабочий код"/);
  assert.doesNotMatch(denied, /Договорное название|Д-17|Контакт<|\+7 \(900\)/);
});

test('прежние сведения сохранены читаемо без подмены договора или прайса', () => {
  const item = { id: 1, name: 'Объект', contact_details: 'Прежний контакт', contract_details: 'Прежняя договорная запись', price_details: 'Прежняя цена' };
  const html = ['contacts', 'contract', 'payment'].map(section => objectEditor(item, escape, { permissions: permissionKeys, section })).join('');
  const information = objectEditor(item, escape, { permissions: permissionKeys });
  assert.doesNotMatch(information, /Прежний контакт|Прежняя договорная запись|Прежняя цена/);
  for (const label of ['Прежние сведения о контактах', 'Прежние сведения о договоре', 'Прежняя запись о стоимости']) assert.ok(html.includes(label), label);
  for (const value of ['Прежний контакт', 'Прежняя договорная запись', 'Прежняя цена']) assert.ok(html.includes(value), value);
  assert.doesNotMatch(html, /name="(?:contact_details|contract_details|price_details)"|Условия договора|Стоимость и расценки/);
  const empty = objectDetails({ id: 1, name: 'Объект', stage: 'request' }, escape, { permissions: permissionKeys });
  assert.doesNotMatch(empty, /Прежние сведения|Прежняя запись/);
});

test('место представлено одним реквизитом, радиус выбирается у карты без потери прежнего значения', () => {
  const item = { id: 1, name: 'Объект', stage: 'preparation', address: 'Описание места', latitude: 48.5, longitude: 135.1, radius: 120 };
  const details = objectDetails(item, escape, { permissions: permissionKeys });
  assert.equal((details.match(/>Место работ<\/h3>/g) || []).length, 1);
  assert.doesNotMatch(details, /<dt>Место работ/);
  assert.match(details, /Точка на карте: 48\.500000, 135\.100000/);
  assert.doesNotMatch(details, /<dt>Геоточка|Радиус геоотметки/);
  assert.match(details, /Зона отметки прибытия: 120 м/);
  const editor = objectEditor(item, escape, { permissions: permissionKeys, section: 'location' });
  assert.match(editor, /<select id="radius" name="radius"/);
  for (const value of [200, 300, 400, 500]) assert.ok(editor.includes(`<option value="${value}">${value} м</option>`));
  assert.match(editor, /<option value="120" selected>120 м — сохранённое значение/);
  assert.doesNotMatch(editor, /<input id="radius"/);
  const empty = objectEditor({ id: 1, name: 'Объект' }, escape, { permissions: permissionKeys, section: 'location' });
  assert.match(empty, /<option value="" selected>Не задана/);
});

test('добавляемые контакты экранированы и не раскрываются без прежнего права контактов', () => {
  const contacts = [{ id: 'one', name: 'Основной контакт', position: 'Руководитель', phone: '+79000000000', show_to_workers: true }, { id: 'two', name: '<img src=x>', position: 'Бухгалтер', phone: '+79000000001', show_to_workers: false }];
  const item = { id: 1, name: 'Объект', contact_name: contacts[0].name, contact_phone: contacts[0].phone, customer_contacts: contacts };
  const editor = objectEditor(item, escape, { permissions: permissionKeys, section: 'contacts' });
  assert.match(editor, /id="primary-contact-show"[^>]+ checked/);
  assert.match(editor, /data-object-contact-row data-contact-id="two"/);
  assert.match(editor, /data-contact-field="name"[^>]+value="&lt;img src=x&gt;"/);
  assert.match(editor, /data-contact-field="show_to_workers">/);
  assert.match(editor, /data-add-object-contact aria-label="Добавить контакт заказчика"/);
  const details = objectDetails(item, escape, { permissions: permissionKeys });
  assert.match(details, /Бухгалтер/);
  assert.doesNotMatch(details, /[Дд]оступен назначенному рабочему|[Дд]ля сотрудников с доступом к контактам/);
  const readOnly = objectEditor(item, escape, { permissions: ['view_objects', 'view_object_contacts'], section: 'contacts' });
  assert.doesNotMatch(readOnly, /[Дд]оступен назначенному рабочему|[Дд]ля сотрудников с доступом к контактам|primary-contact-show|data-contact-field="show_to_workers"/);
  assert.match(readOnly, /Бухгалтер/);
  const denied = objectEditor(item, escape, { permissions: ['view_objects', 'edit_objects'], section: 'contacts' });
  assert.doesNotMatch(denied, /Бухгалтер|Основной контакт|customer_contact|primary-contact-show|data-add-object-contact/);
  const row = objectContactEditorRow({ id: '" onclick="bad', name: '<script>', phone: '+79000000000' }, 'new-1', escape);
  assert.doesNotMatch(row, /<script>|data-contact-id="" onclick=/);
  assert.match(row, /data-contact-id="&quot; onclick=&quot;bad"/);
});

test('загрузка договора и его заключение представлены разными состояниями с защищённым скачиванием', () => {
  const empty = objectEditor({ id: 1, name: 'Объект' }, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(empty, /id="contract_file" name="contract_file" type="file" accept="application\/pdf,image\/jpeg,image\/png"/);
  assert.match(empty, /id="contract_concluded"[^>]+ disabled/);
  assert.match(empty, /id="contract-upload-status"[^>]+role="status"/);
  const loaded = objectEditor({ id: 1, name: 'Объект', contract_attachment: { id: 'file-1', name: '<Договор>.pdf', mime: 'application/pdf', size: 2048 }, contract_concluded: false }, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(loaded, /data-contract-download data-file-id="file-1"/);
  assert.match(loaded, /&lt;Договор&gt;\.pdf/);
  assert.match(loaded, /id="contract_concluded" name="contract_concluded" type="checkbox">/);
  assert.doesNotMatch(loaded, /href=.*contract-file/);
  const denied = objectEditor({ id: 1, name: 'Объект', contract_attachment: { name: 'Скрытый.pdf' } }, escape, { permissions: ['view_objects', 'edit_objects'], section: 'contract' });
  assert.doesNotMatch(denied, /Скрытый|contract_file|contract_concluded|data-contract-download/);
});

test('комплект показывает выбранные позиции и выделяет оставшиеся решения из прежнего списка', () => {
  const requirements = [{ id: 'a', type: 'act', applicability: 'unknown', status: 'pending' }, { id: 'b', type: 'ks', applicability: 'not_required', status: 'pending' }, { id: 'c', type: 'executive', applicability: 'required', status: 'pending', responsible: '<Начальник>' }];
  const details = objectDetails({ id: 1, name: 'Объект', stage: 'production', document_requirements: requirements }, escape, { permissions: permissionKeys });
  assert.match(details, /Не уточнено: 1/);
  assert.doesNotMatch(details, /<strong>КС<\/strong>/);
  assert.match(details, /Ожидают сдачи/);
  assert.match(details, /Не назначен/);
  assert.doesNotMatch(details, /<Начальник>|&lt;Начальник&gt;/);
  const editor = objectEditor({ id: 1, name: 'Объект', document_requirements: requirements }, escape, { permissions: permissionKeys, section: 'handover' });
  assert.equal((editor.match(/data-document-requirement-row/g) || []).length, 3);
  const position = objectEditor({id:1,document_requirements:requirements}, escape, {permissions:permissionKeys,section:'handover',documentAction:{mode:'edit',id:'a'}});
  assert.match(position, /data-document-field="applicability"/);
  const noStageRight = objectEditor({ id: 1, name: 'Объект', document_requirements: requirements }, escape, { permissions: permissionKeys.filter(key => key !== 'manage_object_stages'), section: 'handover' });
  assert.doesNotMatch(noStageRight, /data-document-field=|data-add-document-requirement/);
  assert.match(noStageRight, /Ожидают сдачи/);
  const row = objectDocumentRequirementEditorRow({ id: 'custom', type: 'other', title: '<Название>', applicability: 'unknown' }, 'new-1', escape);
  assert.match(row, /value="&lt;Название&gt;"/);
  assert.match(row, /<option value="unknown" selected>Не определено/);
  const base = objectDocumentRequirementEditorRow({ id: 'act', type: 'act', title: 'Акт физических объёмов', applicability: 'unknown' }, 'base-act', escape);
  assert.match(base, /data-remove-document-requirement/);
  assert.doesNotMatch(base, /<select[^>]+data-document-field="type"/);
  assert.match(base, /type="hidden" data-document-field="type" value="act"/);
});

test('новый объект показывает пустой комплект до явного решения по документам', () => {
  const item = { id: 1, name: 'Объект', document_requirements: null };
  const render = requirements => objectDetails({ ...item, document_requirements: requirements }, escape, { permissions: permissionKeys });
  assert.match(render(null), /Собрать комплект/);
  assert.match(render(null), /Комплект не определён/);
  assert.doesNotMatch(render(null), /Акт физических объёмов|Исполнительная документация/);
  assert.match(render([]), /Документы не требуются/);
  const editor = objectEditor(item, escape, { permissions: permissionKeys, section: 'handover' });
  assert.match(editor, /data-add-document-requirement/);
  assert.match(editor, /data-document-action="empty"/);
  assert.match(objectEditor(item,escape,{permissions:permissionKeys,section:'handover',documentAction:{mode:'empty'}}), /id="object-no-documents"/);
  assert.doesNotMatch(editor, /data-document-requirement-row/);
  const snapshot = { name: 'Объект', document_requirements: null };
  const updated = objectDetails({ ...item, production_snapshot: snapshot, document_requirements: [] }, escape, { permissions: permissionKeys });
  assert.match(updated, /id="object-transfer-history"[^]*Комплект не определён[^]*Документы не требуются/);
});

test('старый пустой шаблон в снимке не считается изменением комплекта', () => {
  const oldDefaults = [
    ['act', 'Акт физических объёмов'],
    ['ks', 'КС'],
    ['executive', 'Исполнительная документация'],
  ].map(([type, title]) => ({ id: type, type, title, applicability: 'unknown', status: 'pending', period: '', responsible: '', note: '' }));
  const render = (requirements, current) => {
    const snapshot = { name: 'Объект', document_requirements: requirements };
    const item = { id: 1, name: 'Объект', document_requirements: current, production_snapshot: snapshot };
    return objectDetails(item, escape, { permissions: permissionKeys }).split('id="object-transfer-history"')[1];
  };
  assert.doesNotMatch(render(oldDefaults, null), /object-transfer-change"/);
  assert.match(render(oldDefaults, []), /Комплект не определён[^]*Документы не требуются/);
  const annotated = oldDefaults.map((row, index) => index === 0 ? { ...row, note: 'Уточнить у заказчика' } : row);
  assert.match(render(annotated, null), /Уточнить у заказчика[^]*Комплект не определён/);
});

test('новые структурные сведения в истории читаемы, отсутствующие старые значения не выдуманы', () => {
  const saved = { name: 'Объект' };
  const snapshotBytes = JSON.stringify(saved);
  const item = { id: 1, name: 'Объект', stage: 'production', production_snapshot: saved, contract_number: 'Д-19', contract_concluded: true, customer_contacts: [{ id: 'primary', name: 'Контакт', phone: '+79000000000', position: 'Руководитель', show_to_workers: true }], document_requirements: [{ id: 'act', type: 'act', title: 'Акт', applicability: 'required', status: 'pending' }] };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.match(history, /Номер договора/);
  assert.match(history, /Не фиксировалось в этой версии/);
  assert.match(history, /Доступен назначенному рабочему/);
  assert.match(history, /Акт · Требуется · Не выполнено/);
  assert.doesNotMatch(history, /\[object Object\]/);
  assert.equal(JSON.stringify(saved), snapshotBytes);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /Д-19|Руководитель|Доступен назначенному|Акт · Требуется/);
});

test('полное закрытие различимо от физических работ и реальные блокеры приходят от контроллера', () => {
  const html = objectDetails({ id: 1, name: 'Объект', stage: 'work_completed', closed_at: '2026-11-13T01:00:00Z' }, escape, { permissions: permissionKeys, stageDetails: { work_completed: '<p>Все обязательства проверены сервером.</p>' } });
  assert.match(html, /Объект закрыт<\/span>/);
  assert.match(html, /Все обязательства проверены сервером/);
  assert.doesNotMatch(html, /Фиксация завершения физических работ/);
});

test('закрытый объект сохраняет правки текущих сведений, но договор и сдаваемые документы доступны только для чтения', () => {
  const item = { id: 1, name: 'Объект', official_name: 'Название по договору', contract_number: 'Д-20', contract_concluded: true, contract_attachment: { id: 'file-closed', name: 'Договор.pdf', mime: 'application/pdf', size: 2048 }, closed_at: '2026-11-13T01:00:00Z', document_requirements: [{ id: 'act', type: 'act', title: 'Акт', applicability: 'required', status: 'done' }] };
  const html = objectEditor(item, escape, { permissions: permissionKeys, section: 'contract' });
  assert.doesNotMatch(html, /(?:input|select) id="(?:contract_number|contract_concluded|contract_file)"|data-document-field=|data-add-document-requirement|data-remove-document-requirement/);
  assert.match(html, /Д-20/);
  assert.match(html, /Объект закрыт:[^<]+до возобновления объекта/);
  assert.match(html, /data-contract-download data-file-id="file-closed"/);
  const information = objectEditor(item, escape, { permissions: permissionKeys });
  for (const field of ['official_name', 'name', 'description']) assert.ok(information.includes(`name="${field}"`), field);
  const contacts = objectEditor(item, escape, { permissions: permissionKeys, section: 'contacts' });
  for (const field of ['contact_name', 'contact_phone']) assert.ok(contacts.includes(`name="${field}"`), field);
  const reopened = objectEditor({ ...item, closed_at: null }, escape, { permissions: permissionKeys, section: 'contract' });
  for (const field of ['contract_number', 'contract_concluded', 'contract_file']) assert.ok(reopened.includes(`name="${field}"`), field);
  assert.doesNotMatch(reopened, /data-document-field=/);
  const handover = objectEditor({ ...item, closed_at: null }, escape, { permissions: permissionKeys, section: 'handover' });
  assert.match(handover, /data-submitted-document/);
  assert.match(objectEditor({...item,closed_at:null},escape,{permissions:permissionKeys,section:'handover',documentAction:{mode:'edit',id:'act'}}), /data-document-field="note"/);
  assert.doesNotMatch(handover, /data-document-field="status"/);
  const closedHandover = objectEditor(item, escape, { permissions: permissionKeys, section: 'handover' });
  assert.doesNotMatch(closedHandover, /data-document-field=|data-add-document-requirement|type="submit"/);
  assert.match(closedHandover, /до возобновления объекта/);
});

test('требования к сдаче открываются из своего блока и не попадают в общий редактор', () => {
  const item = { id: 1, name: 'Объект', version: 3, contract_number: 'Д-20', document_requirements: [{ id: 'act', type: 'act', title: 'Акт', applicability: 'required', status: 'pending' }] };
  const details = objectDetails(item, escape, { permissions: permissionKeys });
  assert.match(details, /<\/ol>\s*<\/section>\s*<section class="object-completion-documents object-panel"[^>]*>[^]*id="edit-handover-documents"[^]*<\/section>/);
  const general = objectEditor(item, escape, { permissions: permissionKeys });
  assert.doesNotMatch(general, /object-document-requirements|data-document-field=|data-add-document-requirement/);
  const handover = objectEditor(item, escape, { permissions: permissionKeys, section: 'handover' });
  assert.match(handover, /<h2 id="object-edit-title">Документы для сдачи объекта<\/h2>/);
  assert.match(handover, /name="version" value="3"/);
  assert.match(handover, /data-document-action="edit"/);
  assert.match(objectEditor(item,escape,{permissions:permissionKeys,section:'handover',documentAction:{mode:'edit',id:'act'}}), /data-document-field="applicability"/);
  for (const field of ['name', 'official_name', 'contract_number', 'contractor_name', 'contact_name', 'contact_phone', 'address', 'description', 'contract_file']) assert.ok(!handover.includes(`name="${field}"`), field);
});

test('действие требований к сдаче соблюдает персональные права и закрытие объекта', () => {
  const item = { id: 1, name: 'Объект', document_requirements: [] };
  for (const excluded of ['manage_object_stages', 'edit_object_contract', 'view_object_contract']) {
    const html = objectDetails(item, escape, { permissions: permissionKeys.filter(key => key !== excluded && (excluded !== 'view_object_contract' || key !== 'edit_object_contract')) });
    assert.doesNotMatch(html, /id="edit-handover-documents"/);
  }
  assert.doesNotMatch(objectDetails({ ...item, closed_at: '2026-11-13T01:00:00Z' }, escape, { permissions: permissionKeys }), /id="edit-handover-documents"/);
  const denied = objectEditor(item, escape, { permissions: ['view_objects'], section: 'handover' });
  assert.doesNotMatch(denied, /data-document-field=|type="submit"|name="name"/);
  assert.match(denied, /Нет доступа к требованиям/);
});

test('прежний период не отображается ни в карточке, ни при конфликте комплекта', () => {
  const saved = [{ id: 'act', type: 'act', title: 'Акт', applicability: 'required', status: 'pending', note: '<Изменено другим>', responsible: 'Мастер', period: 'Ноябрь' }];
  const html = objectEditor({ id: 1, name: 'Объект', _conflicts: { document_requirements: saved } }, escape, { permissions: permissionKeys, section: 'handover' });
  assert.match(html, /Сейчас сохранено:[^]*Ответственный: Мастер · Примечание: &lt;Изменено другим&gt;/);
  const details = objectDetails({ id: 1, document_requirements: saved }, escape, { permissions: permissionKeys });
  assert.doesNotMatch(html + details, /Период|Ноябрь/);
});

test('структурный снимок сравнивает изменение основного телефона ровно один раз без дублирующих скаляров', () => {
  const primary = { id: 'primary', name: 'Контакт', position: 'Мастер', phone: '+79000000000', show_to_workers: false };
  const snapshot = { name: 'Объект', contact_name: primary.name, contact_phone: primary.phone, customer_contacts: [primary] };
  const snapshotBytes = JSON.stringify(snapshot);
  const item = { id: 1, name: 'Объект', stage: 'production', contact_name: primary.name, contact_phone: '+79000000001', customer_contacts: [{ ...primary, phone: '+79000000001' }], production_snapshot: snapshot };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.equal((history.match(/class="object-transfer-change"/g) || []).length, 1);
  assert.equal(history.split('+7 (900) 000-00-01').length - 1, 1);
  assert.match(history, /Основной контакт · Телефон/);
  assert.doesNotMatch(history, /Мастер|Должность|Видимость/);
  assert.equal(JSON.stringify(snapshot), snapshotBytes);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /000-00-01|Основной контакт · Телефон|class="object-transfer-change"/);
});

test('изменения должности, аудитории и дополнительных контактов сохраняются без повторения неизменных телефонов', () => {
  const primary = { id: 'primary', name: 'Контакт', position: 'Мастер', phone: '+79000000000', show_to_workers: false };
  const extra = { id: 'extra', name: 'Бухгалтер', position: '', phone: '+79000000002', show_to_workers: false };
  const added = { id: 'added', name: '<Новый контакт>', position: 'Сметчик', phone: '+79000000003', show_to_workers: false };
  const snapshot = { name: 'Объект', contact_name: primary.name, contact_phone: primary.phone, customer_contacts: [primary, extra] };
  const item = { id: 1, name: 'Объект', stage: 'production', contact_name: primary.name, contact_phone: primary.phone, customer_contacts: [{ ...primary, position: 'Прораб', show_to_workers: true }, extra, added], production_snapshot: snapshot };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.equal((history.match(/class="object-transfer-change"/g) || []).length, 3);
  assert.match(history, /Основной контакт · Должность/);
  assert.match(history, /Основной контакт · Видимость/);
  assert.match(history, /Прораб|Доступен назначенному рабочему/);
  assert.match(history, /Не было в сохранённом списке/);
  assert.match(history, /&lt;Новый контакт&gt;/);
  assert.doesNotMatch(history, /000-00-00|000-00-02|<Новый контакт>/);
  const removed = objectDetails({ ...item, customer_contacts: [primary] }, escape, { permissions: permissionKeys });
  const removedHistory = removed.slice(removed.indexOf('id="object-transfer-history"'));
  assert.match(removedHistory, /Бухгалтер/);
  assert.match(removedHistory, /Удалён из текущего списка/);
});

test('история старого снимка сохраняет известный телефон и честно отмечает только новые атрибуты контактов', () => {
  const snapshot = { name: 'Объект', contact_name: 'Контакт', contact_phone: '+79000000000' };
  const item = { id: 1, name: 'Объект', stage: 'production', contact_name: 'Контакт', contact_phone: '+79000000001', customer_contacts: [{ id: 'primary', name: 'Контакт', phone: '+79000000001', position: '', show_to_workers: false }], production_snapshot: snapshot };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.equal((history.match(/class="object-transfer-change"/g) || []).length, 1);
  assert.equal(history.split('+7 (900) 000-00-01').length - 1, 1);
  assert.doesNotMatch(history, /Не фиксировалось в этой версии/);
  const extended = objectDetails({ ...item, customer_contacts: [{ ...item.customer_contacts[0], position: 'Прораб', show_to_workers: true }] }, escape, { permissions: permissionKeys });
  const extendedHistory = extended.slice(extended.indexOf('id="object-transfer-history"'));
  assert.equal((extendedHistory.match(/Не фиксировалось в этой версии/g) || []).length, 2);
  assert.equal(extendedHistory.split('+7 (900) 000-00-01').length - 1, 1);
  assert.match(extendedHistory, /Прораб/);
  assert.match(extendedHistory, /Доступен назначенному рабочему/);
});

test('контекстный редактор не раскрывает чужие поля и конфликты других разделов', () => {
  const item = { id: 1, name: 'Объект', description: 'Текущая заметка', contact_name: 'Контакт', contract_number: 'Д-1', address: 'Место', customer_inn: '0012345', _conflicts: { contract_number: 'Д-2', address: 'Новое место' } };
  const information = objectEditor(item, escape, { permissions: permissionKeys });
  assert.doesNotMatch(information, /Д-1|Д-2|Новое место|name="(?:address|contact_name|customer_inn)"|object-conflicts/);
  const contract = objectEditor(item, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(contract, /data-object-section="contract"/);
  assert.match(contract, /Сейчас сохранено: <span>Д-2/);
  assert.doesNotMatch(contract, /Новое место|Текущая заметка|name="(?:name|address|contact_name|customer_inn)"/);
  for (const section of ['contacts', 'location', 'payment']) {
    const html = objectEditor(item, escape, { permissions: permissionKeys, section });
    assert.match(html, new RegExp(`data-object-section="${section}"`));
    assert.doesNotMatch(html, /name="(?:name|description|contract_number)"|Д-2/);
  }
});

test('реквизиты оплаты сохраняют строки, экранируются и используют только существующее право договора', () => {
  const fields = ['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account'];
  const item = { id: 1, name: 'Объект', customer_inn: '0012345', customer_bank_name: '<Банк>', customer_bank_account: '000123456789', price_details: 'Прежняя стоимость' };
  const html = objectEditor(item, escape, { permissions: permissionKeys, section: 'payment' });
  const inputs = [...html.matchAll(/<input id="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(inputs, fields);
  assert.match(html, /id="customer_inn" name="customer_inn" inputmode="numeric" maxlength="32" value="0012345"/);
  assert.match(html, /id="customer_bank_name" name="customer_bank_name" maxlength="200" value="&lt;Банк&gt;"/);
  assert.match(html, /value="000123456789"/);
  assert.doesNotMatch(html, /customer_legal_name|<Банк>|pattern=|name="price_details"/);
  const readOnly = objectEditor(item, escape, { permissions: ['view_objects', 'view_object_contract'], section: 'payment' });
  assert.match(readOnly, /0012345/);
  assert.doesNotMatch(readOnly, /name="customer_|type="submit"|Прежняя стоимость/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /object-section-payment|0012345|000123456789|Банк|Прежняя стоимость/);
});

test('контекстные действия находятся в своих группах и соблюдают права и закрытие', () => {
  const item = { id: 1, name: 'Объект', contact_details: 'Старый контакт', contract_details: 'Старый договор', price_details: 'Старая стоимость' };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  assert.doesNotMatch(html, /Дополнить объект|id="edit"/);
  for (const section of ['information', 'contacts', 'contract', 'location', 'payment']) {
    assert.match(html, new RegExp(`id="object-section-${section}"[^]*?id="edit-object-${section}"[^>]*data-object-edit-section="${section}"`));
  }
  for (const value of ['Старый контакт', 'Старый договор', 'Старая стоимость']) assert.equal(html.split(value).length - 1, 1);
  const notesOnly = objectDetails(item, escape, { permissions: ['view_objects', 'view_object_notes', 'edit_object_notes'] });
  assert.match(notesOnly, /id="edit-object-information"/);
  assert.doesNotMatch(notesOnly, /id="edit-object-(?:contacts|contract|location|payment)"|Старый контакт|Старый договор|Старая стоимость/);
  const closed = objectDetails({ ...item, closed_at: '2026-11-13T01:00:00Z' }, escape, { permissions: permissionKeys });
  assert.doesNotMatch(closed, /id="edit-object-contract"/);
  assert.match(closed, /id="edit-object-payment"/);
  const pricesOnly = objectDetails(item, escape, { permissions: ['view_objects', 'view_object_prices', 'edit_object_prices'] });
  assert.match(pricesOnly, /Старая стоимость/);
  assert.doesNotMatch(pricesOnly, /id="edit-object-payment"/);
});

test('история реквизитов отличает новые значения от неизвестного старого снимка и соблюдает доступ', () => {
  const item = { id: 1, name: 'Объект', stage: 'production', customer_inn: '0012345', production_snapshot: { name: 'Объект' } };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const history = html.slice(html.indexOf('id="object-transfer-history"'));
  assert.match(history, /<h3>ИНН<\/h3>/);
  assert.match(history, /При передаче<\/dt><dd>Не фиксировалось в этой версии/);
  assert.match(history, /Сейчас<\/dt><dd>0012345/);
  const knownEmpty = objectDetails({ ...item, production_snapshot: { name: 'Объект', customer_inn: '' } }, escape, { permissions: permissionKeys });
  assert.match(knownEmpty, /При передаче<\/dt><dd>Не указано/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /0012345|<h3>ИНН|Не фиксировалось/);
});

test('все канонические контакты показаны одинаковыми строками без выделения первого', () => {
  const item = { id: 1, name: 'Объект', contact_name: 'Устаревшее имя', contact_phone: '+79000000009', customer_contacts: [
    { id: 'one', name: 'Первый по порядку', position: 'Прораб', phone: '+79000000001' },
    { id: 'two', name: '<Второй>', position: 'Руководитель', phone: '+79000000002' },
  ], contact_details: 'Прежняя текстовая запись' };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const contacts = html.slice(html.indexOf('id="object-section-contacts"'), html.indexOf('id="object-section-contract"'));
  assert.equal((contacts.match(/<li>/g) || []).length, 2);
  for (const value of ['Первый по порядку', 'Прораб', '&lt;Второй&gt;', 'Руководитель', '+7 (900) 000-00-01', '+7 (900) 000-00-02', 'Прежняя текстовая запись']) assert.ok(contacts.includes(value), value);
  assert.doesNotMatch(contacts, /Устаревшее имя|000-00-09|Основной контакт|Должность контакта|<dt>Контакт от заказчика|<dt>Телефон контакта|<Второй>/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /Первый по порядку|Прораб|Второй|Руководитель|Прежняя текстовая запись|000-00-01|000-00-02/);
});

test('скалярный контакт используется только без массива, пустой канонический список не восстанавливается', () => {
  const item = { id: 1, name: 'Объект', contact_name: 'Прежний контакт', contact_phone: '+79000000001' };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const contacts = html.slice(html.indexOf('id="object-section-contacts"'), html.indexOf('id="object-section-contract"'));
  assert.equal((contacts.match(/<li>/g) || []).length, 1);
  assert.match(contacts, /Прежний контакт/);
  assert.match(contacts, /\+7 \(900\) 000-00-01/);
  const empty = objectDetails({ ...item, customer_contacts: [] }, escape, { permissions: permissionKeys });
  assert.match(empty, /Контакты не указаны/);
  assert.doesNotMatch(empty, /Прежний контакт|000-00-01/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /Прежний контакт|000-00-01/);
});

test('в карточке договор скачивается по имени файла, редактор сохраняет прежнее действие', () => {
  const item = { id: 1, name: 'Объект', contract_number: 'Д-33', contract_concluded: true, contract_attachment: { id: 'file-id', name: '<Договор>.pdf', size: 2048, mime: 'application/pdf' } };
  const html = objectDetails(item, escape, { permissions: permissionKeys });
  const contract = html.slice(html.indexOf('id="object-section-contract"'), html.indexOf('id="object-section-payment"'));
  assert.match(contract, /class="object-contract-summary"[^]*№ Д-33[^]*Заключение подтверждено/);
  assert.match(contract, /class="object-contract-download object-contract-file-link" data-contract-download data-file-id="file-id"[^>]*>&lt;Договор&gt;\.pdf<\/button>/);
  assert.doesNotMatch(contract, /<Договор>|>Скачать<\/button>/);
  const modal = objectEditor(item, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(modal, /data-contract-download data-file-id="file-id">Скачать<\/button>/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(denied, /file-id|Д-33|Договор&gt;\.pdf|data-contract-download/);
});

test('пустые реквизиты занимают одно сообщение, частичные сохраняют все поля и прежнюю запись отдельно', () => {
  const item = { id: 1, name: 'Объект', price_details: 'Прежняя стоимость' };
  const bankSection = html => html.slice(html.indexOf('id="object-section-payment"'), html.indexOf('id="object-section-location"'));
  const empty = bankSection(objectDetails(item, escape, { permissions: permissionKeys }));
  assert.match(empty, /Реквизиты не заполнены/);
  assert.doesNotMatch(empty, /Не указано|<dt>ИНН|object-payment-values/);
  assert.match(empty, /Прежняя запись о стоимости/);
  assert.match(empty, /Прежняя стоимость/);
  const partial = bankSection(objectDetails({ ...item, customer_inn: '0012345' }, escape, { permissions: permissionKeys }));
  for (const label of ['ИНН', 'КПП', 'Банк', 'БИК', 'Расчётный счёт', 'Корреспондентский счёт']) assert.ok(partial.includes(`<dt>${label}</dt>`), label);
  assert.equal((partial.match(/Не указано/g) || []).length, 5);
  assert.match(partial, /0012345/);
  assert.doesNotMatch(partial, /Реквизиты не заполнены/);
  const full = bankSection(objectDetails({ ...item, customer_inn: '001', customer_kpp: '002', customer_bank_name: '<Банк>', customer_bank_bik: '003', customer_bank_account: '004', customer_correspondent_account: '005' }, escape, { permissions: permissionKeys }));
  for (const value of ['001', '002', '&lt;Банк&gt;', '003', '004', '005']) assert.ok(full.includes(value), value);
  assert.doesNotMatch(full, /Не указано|<Банк>/);
});

test('место завершает информацию, контекстные действия имеют имя и подсказку', () => {
  const html = objectDetails({ id: 1, name: 'Объект', address: 'Адрес', latitude: 48.5, longitude: 135.1, radius: 200 }, escape, { permissions: permissionKeys });
  const sections = [...html.matchAll(/data-object-info-section="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(sections, ['information', 'contacts', 'contract', 'payment', 'location']);
  for (const section of sections) {
    const action = html.match(new RegExp(`<button id="edit-object-${section}"[^]*?</button>`))[0];
    assert.match(action, /aria-label="Изменить: [^"]+" data-tip="Изменить: [^"]+"/);
    assert.match(action, /<svg[^>]*aria-hidden="true"/);
  }
  const location = html.slice(html.indexOf('id="object-section-location"'));
  assert.match(location, />Адрес<\/p>/);
  assert.match(location, /48\.500000, 135\.100000/);
  assert.match(location, /Зона отметки прибытия: 200 м/);
  assert.doesNotMatch(location, /<dt>Место работ/);
});

test('разрешение работы без договора явно видно, независимо от файла, и соблюдает закрытие и ACL', () => {
  const item = { id: 1, name: 'Учебный объект', version: 2, work_without_contract: true, contract_concluded: false, customer_inn: '001' };
  const editor = objectEditor(item, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(editor, /id="work_without_contract" name="work_without_contract" type="checkbox" checked>/);
  assert.match(editor, /Разрешить работу без договора/);
  assert.match(editor, /id="contract_concluded"[^>]+ disabled/);
  const detail = objectDetails(item, escape, { permissions: permissionKeys });
  assert.match(detail, /Работа без договора разрешена/); assert.match(detail, /Заключение не подтверждено/);
  const denied = objectDetails(item, escape, { permissions: ['view_objects', 'view_object_history', 'release_objects'] });
  assert.doesNotMatch(denied, /[Рр]абота без договора|work_without_contract/);
  const reader = objectEditor(item, escape, { permissions: ['view_objects', 'view_object_contract'], section: 'contract' });
  assert.match(reader, /Работа без договора разрешена/); assert.doesNotMatch(reader, /name="work_without_contract"|type="submit"/);
  const closed = objectEditor({ ...item, closed_at: '2026-11-17T00:00:00Z' }, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(closed, /Работа без договора разрешена/); assert.doesNotMatch(closed, /name="work_without_contract"|type="submit"/);
  const conflict = objectEditor({ ...item, _conflicts: { work_without_contract: false } }, escape, { permissions: permissionKeys, section: 'contract' });
  assert.match(conflict, /Сейчас сохранено: <span>Работа без договора не разрешена/);
  const ordinary = objectDetails({ ...item, work_without_contract: false }, escape, { permissions: permissionKeys });
  assert.equal(detail.match(/<section class="object-metrics"[^]*?<\/section>/)[0], ordinary.match(/<section class="object-metrics"[^]*?<\/section>/)[0]);
  const payment = html => html.slice(html.indexOf('id="object-section-payment"'), html.indexOf('id="object-section-location"'));
  assert.equal(payment(detail), payment(ordinary));
});

test('снимок разрешения отличает прежнее решение от неизвестного старого снимка', () => {
  const item = { id: 1, name: 'Учебный объект', stage: 'production', work_without_contract: false, production_snapshot: { name: 'Учебный объект', work_without_contract: true } };
  const history = objectDetails(item, escape, { permissions: permissionKeys }).split('id="object-transfer-history"')[1];
  assert.match(history, /Работа без договора/); assert.match(history, /При передаче<\/dt><dd>Разрешена/); assert.match(history, /Сейчас<\/dt><dd>Не разрешена/);
  const legacy = objectDetails({ ...item, work_without_contract: true, production_snapshot: { name: item.name } }, escape, { permissions: permissionKeys });
  assert.match(legacy, /Не фиксировалось в этой версии/);
  const unchangedLegacy = objectDetails({ ...item, production_snapshot: { name: item.name } }, escape, { permissions: permissionKeys });
  assert.doesNotMatch(unchangedLegacy.split('id="object-transfer-history"')[1], /Работа без договора|Не фиксировалось/);
});

test('существующая история показывает выдачу и снятие с автором, не раскрывая решение без договорного доступа', () => {
  const context = permissions => item => objectViewHistory(item, key => permissions.includes(key));
  const item = { history: [
    { event: 'update_objects', actor: '<Участник>', created_at: '2026-11-17T00:00:00Z', work_without_contract: { before: false, after: true } },
    { event: 'update_objects', actor: 'Другой участник', created_at: '2026-11-17T01:00:00Z', work_without_contract: { before: true, after: false } },
    { event: 'object_document_changed', actor: 'Автор', created_at: '2026-11-18T00:00:00Z',
      document_change: { title: '<Акт>', before: {status:'pending'}, after:null } },
  ] };
  const html = context(['view_object_history', 'view_object_contract'])(item);
  assert.match(html, /Разрешена работа без договора/); assert.match(html, /Разрешение на работу без договора снято/);
  assert.match(html, /&lt;Участник&gt;/); assert.doesNotMatch(html, /<Участник>/);
  assert.match(html, /2026/);
  assert.match(html, /Документ убран из комплекта · &lt;Акт&gt;/);
  const denied = context(['view_object_history'])(item);
  assert.doesNotMatch(denied, /без договора|Акт/); assert.match(denied, /Сведения дополнены/);
  assert.equal(context([])(item), '');
});

test('материалы отдельным блоком после обзора, сохраняя четыре плитки и место последним в информации', () => {
  const item = { id: 16, name: 'Учебный объект', work_without_contract: true, customer_inn: '00123', address: 'Учебное место' };
  const html = objectDetails(item, escape, { permissions: permissionKeys, workHistory: '<section id="object-reports">Отчёты</section>' });
  assert.equal((html.match(/class="object-metric /g) || []).length, 4);
  assert.deepEqual([...html.matchAll(/data-object-info-section="([^"]+)"/g)].map(match => match[1]), ['information', 'contacts', 'contract', 'payment', 'location']);
  const materials = html.indexOf('data-object-materials');
  assert.ok(materials > html.indexOf('id="object-section-location"'));
  assert.doesNotMatch(html, /id="object-reports"/);
  assert.match(html, /00123/); assert.match(html, /Работа без договора разрешена/);
  assert.equal((html.match(/data-object-materials/g) || []).length, 1);
});
