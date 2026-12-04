import assert from 'node:assert/strict';
import test from 'node:test';
import * as accessPolicy from '../../public/manager/shared/access-policy.js';
import { systemSettings } from '../../public/manager/settings/settings-page.js';
import { validatePermissions } from '../../src/server/access/access.mjs';

const { permissionOptions, permissionKeys, objectFieldGroups, canViewField, canEditField, permissionErrors } = accessPolicy;

test('персональные права: известный набор, канонизация и запрет старых ключей', () => {
  assert.equal(permissionKeys.length, 28);
  assert.equal(new Set(permissionKeys).size, permissionKeys.length);
  assert.ok(permissionOptions.every(([key, label]) => key && /[А-Яа-я]/u.test(label)));
  assert.deepEqual(validatePermissions(['manage_access', 'employee_cabinet', 'manage_access']), ['manage_access', 'employee_cabinet']);
  assert.deepEqual(validatePermissions([]), []);
  assert.deepEqual(validatePermissions([...permissionKeys].reverse()), permissionKeys);
  for (const input of [null, {}, 'manage_access', ['manage_objects'], ['administrator'], [1]]) {
    assert.throws(() => validatePermissions(input), error => error.status === 400);
  }
});

test('разрешения объекта требуют базового просмотра и просмотра изменяемого раздела', () => {
  assert.deepEqual(permissionErrors(permissionKeys), []);
  for (const key of permissionKeys.slice(1, 14)) assert.ok(permissionErrors([key]).length, key);
  assert.ok(permissionErrors(['manage_object_stages']).length);
  assert.ok(permissionErrors(['manage_supply_requests']).length);
  assert.deepEqual(permissionErrors(['view_objects', 'manage_supply_requests']), []);
  for (const group of objectFieldGroups.slice(1)) {
    assert.ok(permissionErrors(['view_objects', group.write]).length, group.key);
    assert.deepEqual(permissionErrors(['view_objects', ...(group.requiresRead ? [group.requiresRead] : []), group.read, group.write]), []);
  }
  assert.deepEqual(permissionErrors(['manage_assignments', 'manage_access']), []);
});

test('сдача документов требует личного кабинета и доступна без просмотра объектов и договора', () => {
  assert.deepEqual(validatePermissions(['submit_object_documents','employee_cabinet']), ['employee_cabinet','submit_object_documents']);
  assert.throws(() => validatePermissions(['submit_object_documents']), /Личный кабинет сотрудника/);
  assert.equal(canViewField(['employee_cabinet','submit_object_documents'], 'document_requirements'), false);
});

test('скачивание в карточке требует просмотра объекта и отдельного права на файл', () => {
  assert.deepEqual(validatePermissions(['download_object_documents']), ['download_object_documents']);
  assert.equal(accessPolicy.canDownloadObjectDocuments(['view_objects','download_object_documents']), true);
  for (const permissions of [[], ['download_object_documents'], ['view_objects', 'view_object_contract'], ['employee_cabinet', 'submit_object_documents'], ['manage_warehouse']]) {
    assert.equal(accessPolicy.canDownloadObjectDocuments(permissions), false);
  }
});

test('форма доступа показывает два отдельных флажка в группе документов', () => {
  const items = { access: [{ id: 1, full_name: 'Сотрудник', permissions: ['download_object_documents'] }] };
  const html = systemSettings(items, { section: 'access' }, key => key === 'manage_access');
  const section = html.match(/<fieldset[^>]*><legend>Документы по объектам<\/legend>[\s\S]*?<\/fieldset>/)?.[0];
  assert.ok(section);
  assert.match(section, /value="download_object_documents" checked> Скачивать сданные документы/);
  assert.match(section, /value="submit_object_documents"\s*> Сдавать документы по объектам/);
  assert.equal(html.match(/value="submit_object_documents"/g)?.length, 1);
  assert.equal(html.match(/value="download_object_documents"/g)?.length, 1);
});

test('поля разделов закрыты без персонального просмотра и изменения', () => {
  const reader = ['view_objects'];
  for (const group of objectFieldGroups) for (const field of group.fields) {
    assert.equal(canViewField([], field), false);
    assert.equal(canEditField(reader, field), false);
    assert.equal(canViewField(reader, field), group.key === 'base');
    const base = ['view_objects', ...(group.requiresRead ? [group.requiresRead] : [])];
    assert.equal(canViewField([...base, group.read], field), true);
    assert.equal(canEditField([...base, group.read, group.write], field), true);
    assert.equal(canEditField([group.write], field), false);
  }
  for (const field of ['production_snapshot', 'permissions', 'unknown', '__proto__']) {
    assert.equal(canViewField(permissionKeys, field), false);
    assert.equal(canEditField(permissionKeys, field), false);
  }
});

test('чтение и изменение внутренней пометки выдаются отдельно от изменения контакта', () => {
  const field = 'contact_internal_notes';
  const contacts = ['view_objects', 'view_object_contacts'];
  const read = [...contacts, 'view_object_contact_notes'];
  const write = [...read, 'edit_object_contact_notes'];
  assert.ok(permissionErrors(['view_objects', 'view_object_contact_notes']).length);
  assert.equal(canViewField(['view_objects', 'view_object_contact_notes'], field), false);
  assert.equal(canViewField([...contacts, 'edit_object_contacts'], field), false);
  assert.equal(canViewField(read, field), true);
  assert.equal(canEditField(read, field), false);
  assert.equal(canEditField(write, field), true);
  assert.equal(canEditField(write, 'customer_contacts'), false);
});

test('разрешение без договора использует только прежние договорные права', () => {
  assert.equal(canViewField(['view_warehouse', 'manage_warehouse'], 'work_without_contract'), false);
  assert.equal(canViewField(['view_objects', 'release_objects', 'view_object_history'], 'work_without_contract'), false);
  assert.equal(canEditField(['view_objects', 'edit_objects', 'release_objects'], 'work_without_contract'), false);
  assert.equal(canViewField(['view_objects', 'view_object_contract'], 'work_without_contract'), true);
  assert.equal(canEditField(['view_objects', 'view_object_contract'], 'work_without_contract'), false);
  assert.equal(canEditField(['view_objects', 'view_object_contract', 'edit_object_contract'], 'work_without_contract'), true);
});
