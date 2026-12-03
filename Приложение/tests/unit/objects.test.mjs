import assert from 'node:assert/strict';
import test from 'node:test';
import { objectValues } from '../../src/server/objects/objects.mjs';

test('заявка сохраняется без геоточки и реквизитов', () => {
  const value = objectValues({ name: '  Учебный объект  ', description: 'Заявка: осмотреть проём\nОбъём уточняется' });
  assert.equal(value.name, 'Учебный объект');
  assert.equal(value.latitude, null);
  assert.equal(value.longitude, null);
  assert.equal(value.radius, null);
  assert.equal(value.address_verified, 0);
  assert.equal(value.description, 'Заявка: осмотреть проём\nОбъём уточняется');
});

test('дополнение не стирает отсутствующие в запросе сведения', () => {
  const original = objectValues({ name: 'Рабочий код', description: 'Заметка', official_name: 'Договорное название', address: 'Строительный адрес' });
  const value = objectValues({ contractor_name: 'Учебный заказчик' }, original);
  assert.equal(value.name, original.name);
  assert.equal(value.description, original.description);
  assert.equal(value.official_name, original.official_name);
  assert.equal(value.address, original.address);
  assert.equal(value.contractor_name, 'Учебный заказчик');
});

test('пустые координаты не превращаются в точку 0, 0', () => {
  const value = objectValues({ name: 'Без точки', latitude: '', longitude: '', radius: '' });
  assert.equal(value.latitude, null);
  assert.equal(value.longitude, null);
  assert.throws(() => objectValues({ name: 'Одна координата', latitude: 0 }), { status: 400 });
});

test('название, длины и числовые значения валидируются', () => {
  for (const input of [{ name: ' ' }, { name: 42 }, { name: 'x'.repeat(201) }, { name: 'x', description: 'x'.repeat(5001) }, { name: 'x', official_name: 'x'.repeat(501) }, { name: 'x', latitude: true, longitude: 30 }, { name: 'x', latitude: 91, longitude: 30 }, { name: 'x', radius: 9 }, { name: 'x', radius: 100.5 }]) {
    assert.throws(() => objectValues(input), { status: 400 });
  }
});

test('смена места сбрасывает прежнее подтверждение, редактирование заметки сохраняет его', () => {
  const original = objectValues({ name: 'Объект', address: 'Найденное место', latitude: 48, longitude: 135, radius: 200, address_verified: true });
  assert.equal(objectValues({ description: 'Новая заметка' }, original).address_verified, 1);
  assert.equal(objectValues({ address: 'Другое место' }, original).address_verified, 0);
  assert.equal(objectValues({ latitude: 49 }, original).address_verified, 0);
  assert.equal(objectValues({ address_verified: false }, original).address_verified, 0);
});

test('существующий адресный клиент совместим без изменения рабочего названия', () => {
  assert.equal(objectValues({ address: 'Старый объект' }).name, 'Старый объект');
  assert.equal(objectValues({ address: 'Новое место' }, { name: 'Рабочее название' }).name, 'Рабочее название');
});

test('контакт заказчика необязателен, имя очищается, телефон хранится канонически', () => {
  const empty = objectValues({ name: 'Без контакта' });
  assert.equal(empty.contact_name, '');
  assert.equal(empty.contact_phone, '');
  for (const contact_phone of ['8 (999) 123-45-67', '+7 (999) 123-45-67', '9991234567']) {
    const value = objectValues({ name: 'С контактом', contact_name: '  Учебный контакт  ', contact_phone });
    assert.equal(value.contact_name, 'Учебный контакт');
    assert.equal(value.contact_phone, '+79991234567');
  }
});

test('неполный, иностранный и лишний телефон или нетекстовые контакты отклоняются с400', () => {
  for (const contact_phone of ['+7999', '+19991234567', '+799912345678', '+79991234567x', 'телефон', 79991234567, null, {}, []]) {
    assert.throws(() => objectValues({ name: 'Объект', contact_phone }), { status: 400 });
  }
  for (const contact_name of [42, null, {}, 'я'.repeat(201)]) {
    assert.throws(() => objectValues({ name: 'Объект', contact_name }), { status: 400 });
  }
});

test('изменения контакта сохраняют пропущенные поля и точные legacy-сведения', () => {
  const legacy = '  Прежний контакт\nи телефон без структурного разбора  ';
  const original = { ...objectValues({ name: 'Объект', contact_name: 'Первый контакт', contact_phone: '+79991234567' }), contact_details: legacy };
  const edited = objectValues({ contact_name: 'Другой контакт' }, original);
  assert.equal(edited.contact_phone, original.contact_phone);
  assert.equal(edited.contact_details, legacy);
  const unrelated = objectValues({ description: 'Уточнение' }, edited);
  assert.equal(unrelated.contact_name, edited.contact_name);
  assert.equal(unrelated.contact_phone, edited.contact_phone);
  assert.equal(unrelated.contact_details, legacy);
  const cleared = objectValues({ contact_name: '', contact_phone: '' }, edited);
  assert.equal(cleared.contact_name, '');
  assert.equal(cleared.contact_phone, '');
  assert.equal(cleared.contact_details, legacy);
});
