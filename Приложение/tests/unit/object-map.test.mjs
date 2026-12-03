import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeObjectMap } from '../../public/manager/objects/object-map.js';

test('изменение места снимает видимое подтверждение точки даже при отключённой карте', async () => {
  const address = Object.assign(new EventTarget(), { value: 'Прежнее описание места', disabled: false });
  const latitude = { value: '48.5' };
  const longitude = { value: '135.1' };
  const confirmed = { value: 'true' };
  const point = { textContent: '48.500000, 135.100000 · место подтверждено' };
  const fields = new Map([
    ['#address', address], ['#latitude', latitude], ['#longitude', longitude],
    ['#address-confirmed', confirmed], ['#radius', { value: '300' }],
    ['#object-point', point], ['#object-map-status', { textContent: '' }],
    ['#address-suggestions', {}],
  ]);
  const root = { closest: () => ({ querySelector: selector => fields.get(selector) }) };
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: selector => selector === '#object-map' ? root : null } });
  try {
    await assert.rejects(initializeObjectMap(async path => {
      assert.equal(path, '/api/manager/map-config');
      return { enabled: false };
    }), /Ключ Яндекс Карт не настроен/);

    address.value = 'Новое описание места';
    address.dispatchEvent(new Event('input'));

    assert.equal(confirmed.value, '');
    assert.equal(point.textContent, '48.500000, 135.100000 · место не подтверждено');
    assert.equal(latitude.value, '48.5');
    assert.equal(longitude.value, '135.1');
    assert.equal(address.value, 'Новое описание места');
    assert.equal(address.disabled, false);
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
  }
});
