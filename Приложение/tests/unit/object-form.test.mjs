import test from 'node:test';
import assert from 'node:assert/strict';
import { objectInput, sameObjectValue, canEditObjectDraftField, rebaseContactNotes, rebaseDocumentAction } from '../../public/manager/objects/object-form.js';
import { objectValues } from '../../src/server/objects/objects.mjs';

test('при обновлении версии черновик пометки оставляет соседние правки и показывает только совпавший конфликт', () => {
  const before = { a: 'Первая', b: 'Вторая', c: 'Третья' };
  const draft = { a: 'Моя', b: 'Вторая' };
  const latest = { a: 'Коллега', b: 'Обновлено', c: 'Третья', d: 'Новая' };
  const contacts = ['a', 'b', 'c', 'd'].map(id => ({ id }));
  assert.deepEqual(rebaseContactNotes(before, draft, latest, contacts), {
    notes: { a: 'Моя', b: 'Обновлено', d: 'Новая' },
    conflicts: { a: 'Коллега' },
    removedContact: false,
  });
});

test('при удалении контакта коллегой форма отмечает недоступную правку и сохраняет черновик другого контакта', () => {
  assert.deepEqual(rebaseContactNotes({ a: 'Прежняя' }, { a: 'Моя правка', b: 'Новая' }, {}, [{ id: 'b' }]), {
    notes: { b: 'Новая' }, conflicts: {}, removedContact: true,
  });
});

test('форма пометок сохраняет правки по id и очищает пустой текст, не отправляя контакты', t => {
  t.mock.method(globalThis, 'FormData', function () { return new Map([['version', '4']]); });
  const form = {
    dataset: { objectSection: 'contacts' },
    querySelector: () => null,
    querySelectorAll: selector => selector === '[data-contact-internal-note]' ? [
      { dataset: { contactInternalNote: 'b' }, value: ' Исправлено ' },
      { dataset: { contactInternalNote: 'a' }, value: '  ' },
    ] : [],
  };
  const base = { id: 7, contact_internal_notes: { a: 'Было', b: 'Второй', c: 'Третий' } };
  assert.deepEqual(objectInput(form, base), { version: 4, contact_internal_notes: { b: 'Исправлено', c: 'Третий' } });
  assert.equal(sameObjectValue('contact_internal_notes', { a: 'Было' }, { a: 'Стало' }), false);
  assert.ok(sameObjectValue('contact_internal_notes', { a: '1', b: '2' }, { b: '2', a: '1' }));
  assert.deepEqual(objectInput({ ...form, querySelectorAll: () => [] }, base), { version: 4 });
});

test('перенос адресной правки сохраняет свежие соседние строки и выявляет конфликт конкретного поля', () => {
  const act = {id:'A', status:'pending',note:'Было',due_date:'2026-12-05'};
  const ks = {id:'K', status:'pending',note:''};
  const draft = [{...act,note:'Моя правка'},ks];
  const latest = [{...ks,note:'Изменил коллега'},{...act,due_date:'2026-12-09'}];
  const action = {mode:'edit',id:'A'};
  const moved = rebaseDocumentAction(action,[act,ks],draft,latest);
  assert.deepEqual(moved.rows,[latest[0],{...latest[1],note:'Моя правка'}]);
  assert.equal(moved.conflict,false);
  assert.equal(rebaseDocumentAction(action,[act,ks],draft,[ks,{...act,note:'Их правка'}]).conflict,true);
  assert.equal(rebaseDocumentAction(action,[act,ks],draft,[ks]).available,false);
  assert.equal(rebaseDocumentAction({mode:'remove',id:'A'},[act,ks],[ks],[{...act,status:'done'},ks]).available,false);
  assert.equal(rebaseDocumentAction({mode:'empty'},null,[],[ks]).available,false);
});

test('при обновлении конфликта параллельная сдача сохраняет файл и черновик другой позиции', () => {
  const initial = {id:'act',status:'pending',note:'',due_date:'2026-12-10',responsible_employee_id:'1'};
  const signed = {...initial,status:'done',signed_file:{id:'pdf'},note:'Замечание руководителя'};
  const edited = {id:'other',status:'pending',due_date:'2026-12-18'};
  const original = [initial,{...edited,due_date:'2026-12-01'}];
  const latest = [signed,original[1]];
  assert.deepEqual(rebaseDocumentAction({mode:'edit',id:'other'},original,[initial,edited],latest).rows,[signed,edited]);
  assert.equal(rebaseDocumentAction({mode:'assign',id:'act'},original,[{...initial,responsible_employee_id:'2'},edited],latest).available,false);
  assert.deepEqual(rebaseDocumentAction({mode:'edit',id:'act'},original,[{...initial,note:'Моя правка'},edited],latest).rows,[{...signed,note:'Моя правка'},latest[1]]);
});

test('контактная маска не создаёт ложный несохранённый черновик, но видимость контакта создаёт', () => {
  const stored = [{ id: 'primary', name: 'Анна', position: 'На объекте', phone: '+79991234567', show_to_workers: false }];
  const form = [{ show_to_workers: false, phone: '+7 (999) 123-45-67', position: 'На объекте', name: 'Анна', id: 'primary' }];
  assert.equal(sameObjectValue('customer_contacts', stored, form), true);
  assert.equal(sameObjectValue('customer_contacts', stored, [{ ...form[0], show_to_workers: true }]), false);
});

test('перестановка или изменение требований не теряется при сравнении объектов', () => {
  const rows = [{ id: 'act', applicability: 'required', status: 'pending' }, { id: 'ks', applicability: 'not_required', status: 'pending' }];
  assert.equal(sameObjectValue('document_requirements', rows, rows.map(row => ({ ...row }))), true);
  assert.equal(sameObjectValue('document_requirements', rows, [{ ...rows[0], status: 'done' }, rows[1]]), false);
  assert.equal(sameObjectValue('document_requirements', rows, [...rows].reverse()), false);
  assert.equal(sameObjectValue('document_requirements', null, []), false);
  assert.equal(sameObjectValue('document_requirements', [], null), false);
});

test('черновик документа отправляет кадровый ID и дату и игнорирует служебные сведения при сравнении', t => {
  t.mock.method(globalThis, 'FormData', function () { return new Map(); });
  const fields = {type:'act', title:'Акт', applicability:'required', status:'pending', period:'', note:'', responsible_employee_id:'42', due_date:'2026-12-04'};
  const controls = Object.fromEntries(Object.entries(fields).map(([key,value]) => [`[data-document-field="${key}"]`,{value}]));
  const form = {dataset:{documentAction:'add',requirementId:'act'},querySelector:selector => controls[selector]};
  const result = objectInput(form).document_requirements;
  assert.equal(result[0].responsible_employee_id, '42');
  assert.equal(result[0].due_date, '2026-12-04');
  assert.equal(Object.hasOwn(result[0], 'period'), false);
  assert.equal(sameObjectValue('document_requirements', result, [{...result[0], period:'Ноябрь'}]), true);
  assert.equal(sameObjectValue('document_requirements', result, [{...result[0],responsible:'Мария',cabinet_available:true,done_at:null}]), true);
  assert.equal(sameObjectValue('document_requirements', result, [{...result[0],due_date:'2026-12-05'}]), false);
});

test('иерархия в черновике сохраняет ссылку на выбранный уровень и индивидуальное пояснение', t => {
  t.mock.method(globalThis, 'FormData', function (form) { return new Map(form.values); });
  const extra = { name: 'Сергей', position: '', phone: '', level_id: 'site', call_note: ' По пропускам ' };
  const row = { dataset: { contactId: 'sergey' }, querySelector: selector => ({ value: extra[selector.match(/"([^"]+)"/)[1]] }) };
  const primaryLevel = { value: 'site' };
  const form = {
    values: [['contact_name', 'Анна'], ['contact_phone', '']],
    querySelector: selector => ({ '#primary-contact-position': { value: '' }, '#primary-contact-level': primaryLevel, '#primary-contact-call-note': { value: ' До начала работ ' } })[selector],
    querySelectorAll: () => [row],
  };
  const base = { customer_contacts: [{ id: 'anna', level: 1, level_name: 'Дирекция' }, { id: 'sergey', level: 2, level_name: 'Площадка' }] };
  assert.deepEqual(objectInput(form, base).customer_contacts, [
    { id: 'anna', name: 'Анна', position: '', phone: '', show_to_workers: false, level_id: 'site', call_note: 'До начала работ' },
    { id: 'sergey', name: 'Сергей', position: '', phone: '', show_to_workers: false, level_id: 'site', call_note: 'По пропускам' },
  ]);
  primaryLevel.value = 'legacy';
  assert.equal(objectInput(form, base).customer_contacts[0].level_name, 'Дирекция');
  primaryLevel.dataset = { legacyLevel: '1', legacyName: 'Прежняя дирекция' };
  const rebased = { customer_contacts: [{ id: 'anna', level_id: 'changed', level: 3, level_name: 'Новое назначение' }] };
  assert.equal(objectInput(form, rebased).customer_contacts[0].level_name, 'Прежняя дирекция');
  assert.equal(objectInput(form, rebased).customer_contacts[0].level_id, undefined);
  primaryLevel.value = '';
  assert.deepEqual(objectInput(form, base).customer_contacts[0], { id: 'anna', name: 'Анна', position: '', phone: '', show_to_workers: false, level_id: null, call_note: 'До начала работ' });
});

test('обновление порядка или имени в справочнике не меняет черновик', () => {
  const assigned = { id: 'anna', level_id: 'site', level_name: 'Площадка', level: 2 };
  assert.ok(sameObjectValue('customer_contacts', [assigned], [{ id: 'anna', level_id: 'site' }]));
  assert.ok(sameObjectValue('customer_contacts', [assigned], [{ ...assigned, level_name: 'Участок', level: 1 }]));
  assert.equal(sameObjectValue('customer_contacts', [assigned], [{ ...assigned, level_id: 'office' }]), false);
  const legacy = { id: 'old', level: 2 };
  assert.ok(sameObjectValue('customer_contacts', [assigned, legacy], [{ id: 'anna', level_id: 'site' }, legacy]));
});

test('сравнение черновика распознаёт изменение и очистку метаданных без расхождений на старых контактах', () => {
  const contact = { id: 'primary', name: 'Анна' };
  assert.equal(sameObjectValue('customer_contacts', [contact], [{ ...contact, level: 0, level_name: '', call_note: null }]), true);
  const saved = [{ ...contact, level: 1, level_name: 'Дирекция', call_note: 'По договору' }];
  for (const change of [{ level: 2 }, { level_name: 'На площадке' }, { call_note: '' }]) {
    assert.equal(sameObjectValue('customer_contacts', saved, [{ ...saved[0], ...change }]), false);
  }
});

test('одно сохранённое имя на весь уровень не делает открытый редактор изменённым', () => {
  const rows = [{ id: 'one', level: 3 }, { id: 'two', level: 3, level_name: 'Генподрядчик' }];
  const draft = [{ ...rows[0], level_name: 'Генподрядчик' }, rows[1]];
  assert.equal(sameObjectValue('customer_contacts', rows, draft), true);
  assert.equal(sameObjectValue('customer_contacts', rows, draft.map(row => ({ ...row, level_name: '' }))), false);
});

test('форма комплекта различает пустой черновик и подтверждение отсутствия документов', () => {
  const original = globalThis.FormData;
  globalThis.FormData = class { constructor(form) { return new Map(form.values); } };
  try {
    const position = { type: 'act', title: 'Акт физических объёмов', applicability: 'required', status: 'pending', responsible: '', note: '' };
    const form = (mode,checked) => ({
      dataset: {objectSection:'handover',documentAction:mode,requirementId:'november'},
      values: [['version','2'],['name','Посторонняя правка']],
      querySelector: selector => selector === '#object-no-documents' ? {checked} :
        Object.entries(position).map(([key,value]) => [`[data-document-field="${key}"]`,{value}]).find(([key]) => key === selector)?.[1],
    });
    const base = {id:4};
    assert.deepEqual(objectInput(form('',false),base),{version:2});
    assert.deepEqual(objectInput(form('empty',false),base),{version:2,document_requirements:null});
    assert.deepEqual(objectInput(form('empty',true),base),{version:2,document_requirements:[]});
    assert.deepEqual(objectInput(form('add',false),base),{version:2,document_requirements:[{id:'november',...position}]});
  } finally { globalThis.FormData = original; }
});

test('сохранённые числовые флаги и пустая коллекция сравниваются без ложного изменения', () => {
  assert.equal(sameObjectValue('contract_concluded', false, 0), true);
  assert.equal(sameObjectValue('address_verified', true, 1), true);
  assert.equal(sameObjectValue('address_verified', false, 1), false);
  assert.equal(sameObjectValue('customer_contacts', [], null), true);
});

test('первый добавленный контакт сохраняется, если необязательный основной контакт был пуст', () => {
  const original = globalThis.FormData;
  globalThis.FormData = class { constructor(form) { return new Map(form.values); } };
  try {
    const contact = { position: 'На площадке', name: 'Контакт заказчика', phone: '+7 (999) 123-45-67', show_to_workers: false };
    const row = { dataset: { contactId: 'new-contact' }, querySelector: selector => { const key = selector.match(/"([^"]+)"/)[1]; return key === 'show_to_workers' ? { checked: false } : { value: contact[key] }; } };
    const form = { values: [['name', 'Объект'], ['contact_name', ''], ['contact_phone', '']], querySelector: selector => selector === '#primary-contact-position' ? { value: '', disabled: false } : null, querySelectorAll: () => [row] };
    const input = objectInput(form);
    const saved = objectValues(input);
    assert.equal(input.customer_contacts.length, 1);
    assert.equal(input.contact_name, contact.name);
    assert.equal(saved.contact_phone, '+79991234567');
    assert.equal(saved.customer_contacts[0].name, contact.name);
  } finally { globalThis.FormData = original; }
});

test('метаданные пустой строки не создают контакт и не вытесняют первого указанного человека', t => {
  t.mock.method(globalThis, 'FormData', function () { return new Map(); });
  const extra = (id, fields) => ({ dataset: { contactId: id }, querySelector: selector => ({ value: fields[selector.match(/"([^"]+)"/)[1]] }) });
  const form = {
    querySelector: selector => ({ '#primary-contact-position': { value: '' }, '#primary-contact-level': { value: 'site' } })[selector],
    querySelectorAll: () => [extra('anna', { name: 'Анна', level_id: 'site' }), extra('empty', { call_note: 'После обеда' })],
  };
  const input = objectInput(form);
  assert.equal(input.contact_name, 'Анна');
  assert.deepEqual(input.customer_contacts, [{ id: 'anna', name: 'Анна', position: '', phone: '', show_to_workers: false, level_id: 'site' }]);
});

test('обновление закрытого объекта не переносит запрещённый черновик, сохраняя разрешённые исправления', () => {
  const permissions = ['view_objects', 'edit_objects', 'view_object_contract', 'edit_object_contract', 'manage_object_stages', 'view_object_notes', 'edit_object_notes'];
  const closed = { closed_at: '2026-11-13T02:00:00.000Z' };
  for (const field of ['contract_number', 'contract_concluded', 'work_without_contract', 'contract_attachment', 'document_requirements']) assert.equal(canEditObjectDraftField(permissions, field, closed), false);
  assert.equal(canEditObjectDraftField(permissions, 'official_name', closed), true);
  assert.equal(canEditObjectDraftField(permissions, 'description', closed), true);
  assert.equal(canEditObjectDraftField(permissions, 'contract_number', {}), true);
  assert.equal(canEditObjectDraftField(permissions.filter(value => value !== 'manage_object_stages'), 'document_requirements', {}), false);
});

test('контекстный редактор отправляет только свой раздел, сохраняя строки реквизитов и ведущие нули', () => {
  const original = globalThis.FormData;
  globalThis.FormData = class { constructor(form) { return new Map(form.values); } };
  try {
    const base = { id: 16, version: 8 };
    const values = [['version', '8'], ['name', 'Чужая правка названия'], ['address', 'Чужая правка адреса'], ['contract_number', 'Чужой договор'], ['customer_inn', '001234567890'], ['customer_bank_account', '00000000000000000001']];
    const form = section => ({ dataset: { objectSection: section }, values, querySelector: () => null, querySelectorAll: () => [] });
    assert.deepEqual(objectInput(form('payment'), base), { version: 8, customer_inn: '001234567890', customer_bank_account: '00000000000000000001' });
    assert.deepEqual(objectInput(form('information'), base), { version: 8, name: 'Чужая правка названия' });
    assert.deepEqual(objectInput(form('contract'), base), { version: 8, contract_number: 'Чужой договор' });
    assert.deepEqual(objectInput(form('location'), base), { version: 8, address: 'Чужая правка адреса' });
    assert.deepEqual(objectInput(form('unrecognized'), base), { version: 8 });
  } finally { globalThis.FormData = original; }
});

test('короткое создание сохраняет контакт и заметку при контекстном атрибуте формы', () => {
  const original = globalThis.FormData;
  globalThis.FormData = class { constructor(form) { return new Map(form.values); } };
  try {
    const form = { dataset: { objectSection: 'information' }, values: [['name', 'Новая заявка'], ['contact_name', 'Контакт'], ['contact_phone', '+79991234567'], ['description', 'Заметка']], querySelector: () => null, querySelectorAll: () => [] };
    assert.deepEqual(objectInput(form), { name: 'Новая заявка', contact_name: 'Контакт', contact_phone: '+79991234567', description: 'Заметка' });
  } finally { globalThis.FormData = original; }
});

test('разрешение без договора: явный boolean, совместимость старого PUT и независимость от заключения', () => {
  const original = objectValues({ name: 'Учебный объект' });
  assert.equal(original.work_without_contract, false);
  const permitted = objectValues({ work_without_contract: true }, original);
  assert.equal(permitted.work_without_contract, true); assert.equal(permitted.contract_concluded, false);
  assert.equal(objectValues({ description: 'Другая правка' }, permitted).work_without_contract, true);
  assert.equal(objectValues({ work_without_contract: false }, permitted).work_without_contract, false);
  assert.equal(objectValues({ contract_concluded: true }, permitted).work_without_contract, true);
  for (const value of [null, 0, 1, 'true', 'false', {}, []]) assert.throws(() => objectValues({ work_without_contract: value }, original), { status: 400 });
  assert.equal(sameObjectValue('work_without_contract', undefined, false), true);
  assert.equal(sameObjectValue('work_without_contract', true, false), false);
});

test('разрешение без договора отправляется только из договорного контекста, снятие не теряется', () => {
  const original = globalThis.FormData;
  globalThis.FormData = class { constructor(form) { return new Map(form.values); } };
  try {
    const base = { id: 1, version: 3, work_without_contract: true };
    const form = (section, checked, disabled = false) => ({ dataset: { objectSection: section }, values: [['version', '3']], querySelector: selector => selector === '#work_without_contract' ? { checked, disabled } : null, querySelectorAll: () => [] });
    assert.deepEqual(objectInput(form('contract', true), base), { version: 3, work_without_contract: true });
    assert.deepEqual(objectInput(form('contract', false), base), { version: 3, work_without_contract: false });
    assert.deepEqual(objectInput(form('contract', false, true), base), { version: 3 });
    assert.deepEqual(objectInput(form('information', true), base), { version: 3 });
  } finally { globalThis.FormData = original; }
});
