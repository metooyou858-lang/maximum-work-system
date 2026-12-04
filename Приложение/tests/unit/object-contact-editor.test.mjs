import test from 'node:test';
import assert from 'node:assert/strict';
import { objectDetails, objectEditor } from '../../public/manager/objects/object-editor.js';
import { permissionKeys } from '../../public/manager/shared/access-policy.js';

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const first = { id: 'a', name: 'Анна', level: 2, level_name: '<На площадке>', call_note: 'Уточнить сроки' };
const second = { id: 'b', name: 'Антон', level: 2, level_name: '<На площадке>', call_note: '<Открыть ворота>' };
const item = { id: 7, name: 'Объект', contact_name: 'Анна', customer_contacts: [first, second] };
const contactLevels = [{ id: 'office', name: 'Руководители' }, { id: 'site', name: '<На площадке>' }];
const editor = (record, permissions = permissionKeys) => objectEditor(record, escape, { section: 'contacts', permissions, contactLevels });

test('внутренние пометки видны у своего контакта по отдельному праву, в том числе в свёрнутом списке', () => {
  const contacts = [first, second, { id: 'c', name: 'Яна' }];
  const record = { ...item, customer_contacts: contacts, contact_internal_notes: { a: '<Для Анны>', b: 'Для Антона', c: 'Для Яны' } };
  const ordinary = ['view_objects', 'view_object_contacts', 'edit_object_contacts'];
  const reader = ['view_objects', 'view_object_contacts', 'view_object_contact_notes'];
  for (const render of [editor, (item, permissions) => objectDetails(item, escape, { permissions })]) {
    const hidden = render(record, ordinary);
    assert.doesNotMatch(hidden, /Внутренняя пометка|Для Анны|Для Антона|Для Яны/);
    assert.match(hidden, /Уточнить сроки/);
    const visible = render(record, reader);
    assert.match(visible, /&lt;Для Анны&gt;/);
    assert.match(visible, /Для Антона/);
    assert.match(visible, /Для Яны/);
    assert.doesNotMatch(visible, /<Для Анны>|data-contact-internal-note/);
  }
  const card = objectDetails(record, escape, { permissions: reader });
  const rows = [...card.matchAll(/<li>([\s\S]*?)<\/li>/g)].map(match => match[1]);
  for (const [name, note] of [['Анна', '&lt;Для Анны&gt;'], ['Антон', 'Для Антона'], ['Яна', 'Для Яны']]) {
    assert.ok(rows.some(row => row.includes(`<strong>${name}</strong>`) && row.includes(note)));
  }
  assert.doesNotMatch(card, /id="edit-object-contacts"/);
});

test('редактор внутренних пометок меняет пометки основного и дополнительного контакта с правами чтения обычных контактов', () => {
  const permissions = ['view_objects', 'view_object_contacts', 'view_object_contact_notes', 'edit_object_contact_notes'];
  const record = { ...item, contact_internal_notes: { a: 'Первая', b: 'Вторая' } };
  assert.match(objectDetails(record, escape, { permissions }), /id="edit-object-contacts"/);
  const markup = editor(record, permissions);
  assert.match(markup, /<textarea[^>]*data-contact-internal-note="a"[^>]*maxlength="2000"[^>]*>Первая<\/textarea>/);
  assert.match(markup, /<textarea[^>]*data-contact-internal-note="b"[^>]*maxlength="2000"[^>]*>Вторая<\/textarea>/);
  assert.match(markup, /Сохранить изменения/);
  assert.match(markup, /Уточнить сроки/);
  assert.doesNotMatch(markup, /name="contact_name"|data-contact-field=|data-add-object-contact/);
});

test('в редакторе контакта выбирают готовый уровень по его постоянному идентификатору', () => {
  const markup = editor({ ...item, customer_contacts: [first, second].map(c => ({ ...c, level_id: 'site' })) });
  assert.equal((markup.match(/<select[^>]*data-contact-field="level_id"/g) || []).length, 2);
  assert.equal((markup.match(/Когда звонить<\/label>/g) || []).length, 2);
  assert.equal((markup.match(/<option value="site" selected>&lt;На площадке&gt;<\/option>/g) || []).length, 2);
  assert.doesNotMatch(markup, /contact_level_name_|type="number"[^>]*data-contact-field=/);
  assert.match(editor(item), /<option value="legacy" selected>[^<]*&lt;На площадке&gt;/);
  assert.match(editor(item), /data-legacy-level="2" data-legacy-name="&lt;На площадке&gt;"/);
  assert.match(markup, /maxlength="400"[^>]*>Уточнить сроки<\/textarea>/);
  assert.match(markup, /maxlength="400"[^>]*>&lt;Открыть ворота&gt;<\/textarea>/);
  assert.doesNotMatch(editor(item, ['view_objects']), /На площадке|Открыть ворота|Уточнить сроки|contact_level_name/);
});

test('перестановка справочника не попадает в историю как изменение назначения человека', () => {
  const saved = { ...first, level_id: 'site' };
  const changed = { ...saved, level: 1, level_name: 'Новое название', call_note: 'С 9 утра' };
  const old = { id: 'legacy', name: 'Антон', level: 2 };
  const markup = objectDetails({ ...item, stage: 'production', customer_contacts: [changed, old], production_snapshot: { ...item, customer_contacts: [saved, old] } }, escape, { permissions: permissionKeys });
  const history = markup.slice(markup.indexOf('id="object-transfer-history"'));
  assert.match(history, /Основной контакт · Когда звонить/);
  assert.doesNotMatch(history, /Основной контакт · Уровень|Основной контакт · Название уровня/);
  assert.doesNotMatch(history, /Дополнительный контакт 1 · Название уровня/);
});

test('конфликт контактов показывает сохранённый уровень, его название и пояснение для сравнения с черновиком', () => {
  const saved = { ...first, level: 3, level_name: 'Руководство', call_note: '<Срочные вопросы>' };
  const markup = editor({ ...item, _conflicts: { customer_contacts: [saved] } });
  const conflict = markup.match(/id="customer_contacts-conflict">(.*?)<\/p>/s)[1];
  for (const value of ['Уровень 3', 'Руководство', '&lt;Срочные вопросы&gt;']) assert.ok(conflict.includes(value), value);
  assert.doesNotMatch(conflict, /<Срочные вопросы>|Уточнить сроки/);
});

test('при конфликте с заменой основного контакта черновик сохраняет имя и телефон того, кому назначается уровень', () => {
  const draft = { ...first, phone: '+79000000001' };
  const latest = { ...second, phone: '+79000000002' };
  const markup = editor({ ...item, contact_name: latest.name, contact_phone: latest.phone, customer_contacts: [draft], _conflicts: { customer_contacts: [latest] } });
  assert.match(markup, /name="contact_name"[^>]*value="Анна"/);
  assert.match(markup, /name="contact_phone"[^>]*value="\+7 \(900\) 000-00-01"/);
  assert.match(markup, /id="primary-contact-position"[^>]*data-contact-id="a"/);
  assert.match(markup, /id="customer_contacts-conflict">[^<]*<span>Антон[^<]+000-00-02/);
});

test('история передачи сравнивает каждое поле иерархии и пояснение, включая старый снимок', () => {
  const updated = { ...first, level: 1, level_name: 'Руководство', call_note: '<Новый порядок>' };
  const history = snapshot => {
    const markup = objectDetails({ ...item, stage: 'production', customer_contacts: [updated], production_snapshot: snapshot }, escape, { permissions: permissionKeys });
    return markup.slice(markup.indexOf('id="object-transfer-history"'));
  };
  const changes = history({ ...item, customer_contacts: [first] });
  for (const value of ['Основной контакт · Уровень', 'Название уровня', 'Когда звонить', '&lt;На площадке&gt;', 'Руководство', '&lt;Новый порядок&gt;', 'Уточнить сроки']) assert.ok(changes.includes(value), value);
  const legacy = history({ name: item.name, contact_name: item.contact_name });
  assert.equal((legacy.match(/Не фиксировалось в этой версии/g) || []).length, 3);
});

test('история передачи учитывает общее название уровня при изменении заметки второго контакта', () => {
  const { level_name, ...secondAtTransfer } = second;
  const snapshot = { ...item, customer_contacts: [first, secondAtTransfer] };
  const updated = { ...second, call_note: 'Предупредить до обеда' };
  const markup = objectDetails({ ...item, stage: 'production', customer_contacts: [first, updated], production_snapshot: snapshot }, escape, { permissions: permissionKeys });
  const history = markup.slice(markup.indexOf('id="object-transfer-history"'));
  assert.match(history, /Дополнительный контакт 1 · Когда звонить/);
  assert.doesNotMatch(history, /Дополнительный контакт 1 · Название уровня/);
});
