import assert from 'node:assert/strict';
import test from 'node:test';
import { permissionOptions, permissionKeys, objectFieldGroups, canViewField, canEditField, permissionErrors } from '../../public/manager/shared/access-policy.js';
import { validatePermissions } from '../../src/server/access/access.mjs';

test('персональные права: известный набор, канонизация и запрет старых ключей', () => {
  assert.equal(permissionKeys.length, 25);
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
    assert.deepEqual(permissionErrors(['view_objects', group.read, group.write]), []);
  }
  assert.deepEqual(permissionErrors(['manage_assignments', 'manage_access']), []);
});

test('сдача документов требует личного кабинета и доступна без просмотра объектов и договора', () => {
  assert.deepEqual(validatePermissions(['submit_object_documents','employee_cabinet']), ['employee_cabinet','submit_object_documents']);
  assert.throws(() => validatePermissions(['submit_object_documents']), /Личный кабинет сотрудника/);
  assert.equal(canViewField(['employee_cabinet','submit_object_documents'], 'document_requirements'), false);
});

test('поля разделов закрыты без персонального просмотра и изменения', () => {
  const reader = ['view_objects'];
  for (const group of objectFieldGroups) for (const field of group.fields) {
    assert.equal(canViewField([], field), false);
    assert.equal(canEditField(reader, field), false);
    assert.equal(canViewField(reader, field), group.key === 'base');
    assert.equal(canViewField(['view_objects', group.read], field), true);
    assert.equal(canEditField(['view_objects', group.read, group.write], field), true);
    assert.equal(canEditField([group.write], field), false);
  }
  for (const field of ['production_snapshot', 'permissions', 'unknown', '__proto__']) {
    assert.equal(canViewField(permissionKeys, field), false);
    assert.equal(canEditField(permissionKeys, field), false);
  }
});

test('разрешение без договора использует только прежние договорные права', () => {
  assert.equal(canViewField(['view_warehouse', 'manage_warehouse'], 'work_without_contract'), false);
  assert.equal(canViewField(['view_objects', 'release_objects', 'view_object_history'], 'work_without_contract'), false);
  assert.equal(canEditField(['view_objects', 'edit_objects', 'release_objects'], 'work_without_contract'), false);
  assert.equal(canViewField(['view_objects', 'view_object_contract'], 'work_without_contract'), true);
  assert.equal(canEditField(['view_objects', 'view_object_contract'], 'work_without_contract'), false);
  assert.equal(canEditField(['view_objects', 'view_object_contract', 'edit_object_contract'], 'work_without_contract'), true);
});
