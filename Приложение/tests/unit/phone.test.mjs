import test from 'node:test';
import assert from 'node:assert/strict';
import { phoneMask, maskContactPhone, normalizeContactPhone } from '../../public/manager/shared/phone.js';

test('телефон контакта нормализуется без изменения значения и остаётся необязательным', () => {
  for (const value of ['+79000000000', '+7 (900) 000-00-00', '8 (900) 000-00-00', '9000000000']) {
    assert.equal(normalizeContactPhone(value), '+79000000000');
    assert.equal(maskContactPhone(value), '+7 (900) 000-00-00');
  }
  assert.equal(normalizeContactPhone(' '), '');
  assert.equal(maskContactPhone(''), '');
});

test('неполный, посторонний или лишний телефон нельзя молча превратить в другой номер', () => {
  for (const value of ['+7900', '+19000000000', '+790000000001', '90000000000', '+79000000000x', '++79000000000', 79000000000, null]) assert.throws(() => normalizeContactPhone(value));
  for (const value of ['+19000000000', '+790000000001', '90000000000', '+79000000000x']) assert.equal(maskContactPhone(value), value);
  assert.equal(maskContactPhone('+7 (900'), '+7 (900)');
});

test('прежний формат телефона сотрудника сохранён', () => {
  for (const [value, expected] of [['',''],['8','+7'],['9','+7 (9'],['89000000000','+7 (900) 000-00-00'],['+7 (900) 000-00-00','+7 (900) 000-00-00']]) assert.equal(phoneMask(value), expected);
});
