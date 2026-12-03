import assert from 'node:assert/strict';
import test from 'node:test';
import { contractUpload, customerContacts, displayedContacts, displayedRequirements, documentRequirements } from '../../src/server/objects/object-information.mjs';
import { createObjectService, objectValues, visibleObject } from '../../src/server/objects/objects.mjs';

test('контакты: совместимость первичного контакта и массива без потери старой заметки', () => {
  const previous = { ...objectValues({ name: 'Объект', contact_name: 'Первый', contact_phone: '+79991234567' }), contact_details: '  Старые сведения\nбез разбора  ' };
  assert.equal(displayedContacts(previous)[0].show_to_workers, false);
  const changed = objectValues({ customer_contacts: [{ name: 'Главный', phone: '89997654321', position: 'Представитель' }, { id: 'extra', name: 'Другой', phone: '', show_to_workers: true }] }, previous);
  assert.equal(changed.contact_name, 'Главный'); assert.equal(changed.contact_phone, '+79997654321');
  assert.equal(changed.customer_contacts[1].show_to_workers, true); assert.equal(changed.contact_details, previous.contact_details);
  const oldClient = objectValues({ contact_name: 'Уточнённый' }, changed);
  assert.equal(oldClient.customer_contacts[0].name, 'Уточнённый'); assert.equal(oldClient.customer_contacts[1].id, 'extra');
  assert.equal(objectValues({ customer_contacts: [] }, oldClient).contact_name, '');
  assert.throws(() => objectValues({ customer_contacts: [], contact_name: 'Противоречие' }, previous), { status: 400 });
  assert.throws(() => customerContacts([{ id: 'same', name: 'А' }, { id: 'same', name: 'Б' }]), { status: 400 });
  assert.throws(() => customerContacts([{ name: 'А', show_to_workers: 'true' }]), { status: 400 });
  assert.throws(() => customerContacts([{ name: 'А', phone: '+7999' }]), { status: 400 });
});

const director = { id: '20cf5e68-6ca5-4c85-8c0e-0d2007f88a64', name: 'Руководство' };
const dispatcher = { id: '4b994c34-df18-4d59-af9b-72ede92b3714', name: 'Диспетчерская' };
const levels = [director, dispatcher];

test('карточка хранит привязку и выдаёт актуальный ранг без изменения основного контакта', () => {
  const object = objectValues({ name: 'Объект', customer_contacts: [
    { id: 'first', name: 'Основной', level_id: dispatcher.id, level: 1, level_name: 'Старое название', call_note: ' После 10:00 ' },
    { id: 'other', name: 'Прораб', level_id: director.id },
  ] }, {}, levels);
  assert.equal(object.contact_name, 'Основной');
  assert.equal(object.customer_contacts[0].call_note, 'После 10:00');
  assert.equal(object.customer_contacts[0].level, undefined);
  assert.equal(object.customer_contacts[0].level_name, undefined);
  assert.deepEqual(displayedContacts(object, levels).map(row => [row.id, row.level_id, row.level, row.level_name]), [
    ['first', dispatcher.id, 2, 'Диспетчерская'], ['other', director.id, 1, 'Руководство'],
  ]);
  assert.equal(objectValues({ contact_name: 'Новый основной' }, object).customer_contacts[0].level_id, dispatcher.id);
});

test('новому контакту можно выбрать только существующий идентификатор, заметка хранится независимо', () => {
  for (const extra of [{ level: 1 }, { level_name: 'Поле' }, { level_id: 3 }, { level_id: '' }]) {
    assert.throws(() => customerContacts([{ name: 'Олег', ...extra }], [], levels), { status: 400 });
  }
  assert.throws(() => customerContacts([{ level_id: director.id }], [], []), { status: 409 });
  for (const value of ['Я'.repeat(401), true]) assert.throws(() => customerContacts([{ call_note: value }]), { status: 400 });
  assert.equal(customerContacts([{ level_id: null, call_note: 'Я'.repeat(400) }])[0].call_note.length, 400);
});

test('прежние неоднозначные назначения сохраняются до явного выбора или очистки', () => {
  const previous = [
    { id: 'a', name: 'Анна', level: 2, level_name: 'Площадка' },
    { id: 'b', name: 'Борис', level: 2, level_name: 'Офис', call_note: 'После 10' },
    { id: 'c', name: 'Вера', level: 1 },
  ];
  const input = previous.map(contact => ({ ...contact, name: contact.name + ' П.' }));
  const saved = customerContacts(input, previous, levels);
  assert.deepEqual(saved.map(row => [row.level, row.level_name]), [[2, 'Площадка'], [2, 'Офис'], [1, undefined]]);
  const reassigned = customerContacts([{ ...input[1], level_id: director.id }, { ...input[2], level_id: null }], saved, levels);
  assert.equal(reassigned[0].level_id, director.id);
  assert.equal(reassigned[0].call_note, 'После 10');
  assert.equal(reassigned[0].level_name, undefined);
  assert.equal(reassigned[1].level, undefined);
  assert.throws(() => customerContacts([{ ...input[0], level: 3 }], previous, levels), { status: 409 });
});

test('сотруднику с назначением передаются только должность, имя и телефон открытого контакта', async () => {
  const row = { customer_contacts: customerContacts([
    { position: 'Прораб', name: 'Открытый', phone: '+79991234567', level_id: director.id, call_note: 'Согласование', show_to_workers: true },
    { name: 'Внутренний', level_id: dispatcher.id },
  ], [], levels) };
  const service = createObjectService({ prepare: () => ({ get: async () => row }) });
  assert.deepEqual(await service.sharedContacts(1), [{ position: 'Прораб', name: 'Открытый', phone: '+79991234567' }]);
});

test('комплект сдачи: неопределённый, подтверждённый пустой и несколько однотипных документов', () => {
  const first = { id: 'act-first', type: 'act', applicability: 'required', status: 'pending', title: 'Акт физических объёмов', responsible: '', note: '' };
  const second = { ...first, id: 'act-second', status: 'done', note: 'Подписан' };
  assert.equal(displayedRequirements({ document_requirements: null }), null);
  assert.equal(documentRequirements(null), null);
  assert.deepEqual(documentRequirements([]), []);
  assert.deepEqual(documentRequirements([first]), [first]);
  assert.deepEqual(documentRequirements([first, second], [second]), [first, second]);
  assert.throws(() => documentRequirements([first, second]), { status: 409 });
  for (const replacement of [null, [], [{ ...second, status: 'pending' }], [{ ...second, title: 'Другой акт' }]]) {
    assert.throws(() => documentRequirements(replacement, [second]), { status: 409 });
  }
  assert.throws(() => documentRequirements([first, { ...first, note: 'Дубликат' }]), { status: 400 });
  assert.throws(() => documentRequirements([{ ...first, type: 'other', title: '  ' }]), { status: 400 });
  const { title, ...custom } = { ...first, type: 'other' };
  assert.throws(() => documentRequirements([custom]), { status: 400 });
  assert.throws(() => documentRequirements([{ ...custom, title: null }]), { status: 400 });
  assert.equal(documentRequirements([{ ...custom, title: 'Протокол испытаний' }])[0].title, 'Протокол испытаний');
  assert.throws(() => documentRequirements([{ ...first, type: 'invented' }]), { status: 400 });
});

test('сохранение комплекта игнорирует переданный прежним клиентом период', () => {
  const doc = { id: 'act', type: 'act', applicability: 'required', status: 'pending' };
  const previous = { name: 'Объект', document_requirements: [{ ...doc, period: 'Октябрь' }] };
  for (const input of [doc, { ...doc, period: 'Ноябрь' }]) {
    const saved = objectValues({ document_requirements: [input] }, previous);
    assert.deepEqual(saved.document_requirements, [{ ...doc, title: 'Акт физических объёмов', note: '', responsible: '' }]);
  }
});

test('срок и кадровый номер относятся к конкретному документу, дата должна существовать', () => {
  const doc = { id: 'first', type: 'act', applicability: 'required', status: 'pending' };
  const rows = documentRequirements([
    { ...doc, responsible_employee_id: 8, due_date: '2028-02-29' },
    { ...doc, id: 'second', responsible_employee_id: 9, due_date: '2027-03-01' },
  ]);
  assert.deepEqual(rows.map(row => [row.responsible_employee_id, row.due_date]), [['8', '2028-02-29'], ['9', '2027-03-01']]);
  for (const due_date of ['2027-02-29', '2026-12-32', '01.12.2026', 20261201]) {
    assert.throws(() => documentRequirements([{ ...doc, due_date }]), { status: 400 });
  }
  for (const responsible_employee_id of [0, -1, 1.5, '08', '9223372036854775808']) {
    assert.throws(() => documentRequirements([{ ...doc, responsible_employee_id }]), { status: 400 });
  }
});

test('свободное имя допустимо только для ранее сохранённой строки', () => {
  const legacy = { id: 'old', type: 'act', applicability: 'required', status: 'pending', responsible: 'Прежнее имя' };
  assert.equal(documentRequirements([{ ...legacy, due_date: '2026-12-05' }], [legacy])[0].responsible, 'Прежнее имя');
  assert.throws(() => documentRequirements([legacy]), { status: 400 });
  assert.throws(() => documentRequirements([{ ...legacy, responsible: 'Другое имя' }], [legacy]), { status: 400 });
});

test('договора: допустимые реальные сигнатуры, лимит5МиБ и строгий base64', () => {
  const pdf = { version: 1, name: 'Договор.pdf', mime: 'application/pdf', data_base64: Buffer.from('%PDF-1.4\n%%EOF').toString('base64') };
  assert.equal(contractUpload(pdf).extension, 'pdf');
  assert.equal(contractUpload({ ...pdf, mime: 'image/png', data_base64: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64') }).extension, 'png');
  assert.equal(contractUpload({ ...pdf, mime: 'image/jpeg', data_base64: Buffer.from([255, 216, 255, 217]).toString('base64') }).extension, 'jpg');
  for (const input of [{ ...pdf, mime: 'text/html' }, { ...pdf, data_base64: '%%%%' }, { ...pdf, data_base64: Buffer.from('<script>').toString('base64') }, { ...pdf, name: 'bad\r\nname.pdf' }, { ...pdf, data_base64: Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64') }]) assert.throws(() => contractUpload(input), { status: 400 });
  const limit = Buffer.alloc(5 * 1024 * 1024); limit.write('%PDF-');
  assert.equal(contractUpload({ ...pdf, data_base64: limit.toString('base64') }).bytes.length, limit.length);
});

test('новые радиусы выбираются из набора; существующее другое значение не меняется само', () => {
  assert.throws(() => objectValues({ name: 'Новый', radius: 150 }), { status: 400 });
  assert.equal(objectValues({ radius: 150 }, { name: 'Прежний', radius: 150 }).radius, 150);
  assert.equal(objectValues({ description: 'Уточнение' }, { name: 'Прежний', radius: 150 }).radius, 150);
  assert.equal(objectValues({ radius: 300 }, { name: 'Прежний', radius: 150 }).radius, 300);
});

test('новые контактные и договорные данные не раскрываются без соответствующих прав', () => {
  const row = { id: 1, contract_number: 'HIDDEN', contract_concluded: true, customer_contacts: [{ name: 'HIDDEN' }], document_requirements: displayedRequirements({}), contract_attachment: { id: 1, name: 'HIDDEN.pdf' }, production_snapshot: { contract_number: 'HIDDEN', customer_contacts: [{ name: 'HIDDEN' }], contract_attachment: { name: 'HIDDEN.pdf' } } };
  const visible = visibleObject(row, ['view_objects']);
  assert.equal(JSON.stringify(visible).includes('HIDDEN'), false);
  for (const key of ['contract_number', 'contract_concluded', 'customer_contacts', 'document_requirements', 'contract_attachment']) assert.equal(Object.hasOwn(visible, key), false);
});

test('реквизиты заказчика: необязательный текст, ведущие нули, частичное обновление и очистка', () => {
  const fields = ['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account'];
  const empty = objectValues({ name: 'Учебный объект' });
  for (const field of fields) assert.equal(empty[field], '');
  const original = objectValues({ name: 'Учебный объект', ...Object.fromEntries(fields.map(field => [field, '  000123  '])) });
  for (const field of fields) assert.equal(original[field], '000123');
  const partial = objectValues({ customer_bank_name: '  Учебный банк  ' }, original);
  assert.equal(partial.customer_bank_name, 'Учебный банк');
  for (const field of fields.filter(field => field !== 'customer_bank_name')) assert.equal(partial[field], original[field]);
  assert.equal(objectValues({ customer_inn: '' }, partial).customer_inn, '');
  assert.equal(objectValues({ description: 'Уточнение' }, partial).customer_bank_account, '000123');
  for (const field of fields) {
    for (const value of [null, 123, true, [], {}]) assert.throws(() => objectValues({ [field]: value }, original), { status: 400 });
    const limit = field === 'customer_bank_name' ? 200 : 32;
    assert.equal(objectValues({ [field]: '0'.repeat(limit) }, original)[field].length, limit);
    assert.throws(() => objectValues({ [field]: '0'.repeat(limit + 1) }, original), { status: 400 });
  }
});

test('реквизиты заказчика скрыты вместе со снимком без договорного просмотра', () => {
  const fields = ['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account'];
  const payment = Object.fromEntries(fields.map(field => [field, 'SYNTHETIC-HIDDEN']));
  const row = { id: 1, ...payment, production_snapshot: { ...payment } };
  const limited = visibleObject(row, ['view_objects', 'view_object_prices']);
  assert.equal(JSON.stringify(limited).includes('SYNTHETIC-HIDDEN'), false);
  for (const field of fields) { assert.equal(Object.hasOwn(limited, field), false); assert.equal(Object.hasOwn(limited.production_snapshot, field), false); }
  const permitted = visibleObject(row, ['view_objects', 'view_object_contract']);
  for (const field of fields) { assert.equal(permitted[field], payment[field]); assert.equal(permitted.production_snapshot[field], payment[field]); }
});
test('применимость ранее сданного документа можно уточнить один раз, сохранив сдачу', () => {
  const old = {id:'old',type:'act',title:'Акт',status:'done',applicability:'unknown',done_at:'2026-11-05T02:00:00Z'};
  for (const applicability of ['required','not_required']) {
    const [resolved] = documentRequirements([{...old,applicability}],[old]);
    assert.equal(resolved.done_at,old.done_at);
    assert.equal(resolved.applicability,applicability);
    assert.throws(()=>documentRequirements([{...resolved,applicability:'unknown'}],[resolved]));
  }
});
