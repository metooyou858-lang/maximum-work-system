import test from 'node:test';
import assert from 'node:assert/strict';
import { objectsList, objectListResults, planObjectResultsMotion, selectObjects } from '../../public/manager/objects/objects-list.js';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
const permissions = ['view_objects', 'view_object_notes', 'create_objects'];

test('заголовок списка сохраняет единое доступное имя при раскрытии по буквам', () => {
  const html = objectsList([], escape);
  const title = html.match(/<h1 aria-label="Объекты">(.+?)<\/h1>/u)?.[1] || '';
  assert.match(title, /aria-hidden="true"/);
  assert.equal([...title.matchAll(/<span class="object-title-letter">(.*?)<\/span>/gu)].map(match => match[1]).join(''), 'Объекты');
});

test('поиск и этап пересекаются, сортировка не меняет исходную коллекцию', () => {
  const items = [{ id: 1, name: 'Объект 10', stage: 'production', address: 'Улица Мира', updated_at: '2026-11-10' }, { id: 2, name: 'Объект 2', stage: 'request', contractor_name: 'Учебный заказчик', updated_at: '2026-11-12' }];
  assert.deepEqual(selectObjects(items, { query: ' МИРА ', stage: 'production' }, permissions).map(item => item.id), [1]);
  assert.deepEqual(selectObjects(items, { query: 'Мира', stage: 'request' }, permissions), []);
  assert.deepEqual(selectObjects(items, { order: 'name' }, permissions).map(item => item.id), [2,1]);
  assert.deepEqual(selectObjects(items, {}, permissions).map(item => item.id), [2,1]);
  assert.deepEqual(items.map(item => item.id), [1,2]);
});

test('скрытая заметка не попадает в выдачу и не используется поиском', () => {
  const items = [{ id: 1, name: 'Объект', stage: 'preparation', description: 'Скрытые сведения' }];
  assert.equal(selectObjects(items, { query: 'скрытые' }, ['view_objects']).length, 0);
  assert.equal(selectObjects(items, { query: 'скрытые' }, permissions).length, 1);
  const html = objectsList(items, escape, { permissions: ['view_objects'] });
  assert.doesNotMatch(html, /Скрытые сведения|id="create"/);
  assert.match(html, /href="#objects\/view\/1"/);
});

test('оба вида экранируют данные и не выдают неизвестную стадию за производственную', () => {
  const items = [{ id: 4, name: '<img src=x onerror=bad>', stage: '<bad>', address: 'Дом <script>', contractor_name: '& заказчик', description: '<iframe>', updated_at: 'not-date' }];
  for (const view of ['grid', 'table']) {
    const {html} = objectListResults(items, escape, { permissions, state: { view } });
    assert.doesNotMatch(html, /<img|<script|<iframe|Invalid Date|undefined/);
    assert.match(html, /&lt;img/);
    assert.match(html, /Этап не определён/);
    assert.match(html, /&amp; заказчик/);
  }
});

test('пустая коллекция и нулевой результат дают разные доступные способы продолжить', () => {
  const empty = objectsList([], escape, { permissions: ['view_objects'] });
  assert.match(empty, /Объектов пока нет/);
  assert.doesNotMatch(empty, /id="create"|data-objects-reset/);
  const {html, status} = objectListResults([{id:1,name:'Объект',stage:'request'}], escape, { permissions, state:{query:'Нет совпадений'} });
  assert.match(html, /Объекты не найдены/);
  assert.match(html, /data-objects-reset/);
  assert.equal(status, '0 объектов из 1');
});

function positions(...rows) {
  return new Map(rows.map(([id, top]) => [id, {
    rect: { left: 0, top, bottom: top + 40, height: 40 },
    opacity: 1,
    node: null,
  }]));
}

const motionIds = records => records.map(record => record.id);

test('при возврате ко всем этапам новые объекты появляются после перемещения оставшегося', () => {
  const before = positions(['kept', 40]);
  const after = positions(['added', 40], ['kept', 80]);
  const plan = planObjectResultsMotion(before, after, 400, true);

  assert.deepEqual(motionIds(plan.leaving), []);
  assert.deepEqual(motionIds(plan.moving), ['kept']);
  assert.deepEqual(motionIds(plan.entering), ['added']);
  assert.equal(plan.moveAt, 0);
  assert.ok(plan.enterAt >= plan.moveAt + 340);
});

test('при смене этапов без общих объектов появление ждёт затухания и паузы', () => {
  const before = positions(['old', 40]);
  const after = positions(['new', 40]);
  const plan = planObjectResultsMotion(before, after, 400, true);

  assert.deepEqual(motionIds(plan.leaving), ['old']);
  assert.deepEqual(motionIds(plan.moving), []);
  assert.deepEqual(motionIds(plan.entering), ['new']);
  assert.equal(plan.enterAt, 200 + 80);
});

test('при выборе этапа видимый объект ждёт ухода соседей, а объект из-за края окна появляется последним', () => {
  const before = positions(['removed', 40], ['kept', 80], ['below', 440]);
  const after = positions(['kept', 40], ['below', 80]);
  const plan = planObjectResultsMotion(before, after, 400, true);

  assert.deepEqual(motionIds(plan.leaving), ['removed']);
  assert.deepEqual(motionIds(plan.moving), ['kept']);
  assert.deepEqual(motionIds(plan.entering), ['below']);
  assert.equal(plan.moveAt, 200 + 80);
  assert.ok(plan.enterAt >= plan.moveAt + 340);
});

test('при сортировке объекты одновременно перемещаются через край окна', () => {
  const before = positions(['upper', 40], ['lower', 440]);
  const after = positions(['lower', 40], ['upper', 440]);
  const plan = planObjectResultsMotion(before, after, 400, false);

  assert.deepEqual(motionIds(plan.leaving), []);
  assert.deepEqual(new Set(motionIds(plan.moving)), new Set(['upper', 'lower']));
  assert.deepEqual(motionIds(plan.entering), []);
  assert.equal(plan.moveAt, 0);
});

test('при переходе из пустого списка первый объект появляется сразу', () => {
  const plan = planObjectResultsMotion(positions(), positions(['first', 40]), 400, true);

  assert.deepEqual(motionIds(plan.leaving), []);
  assert.deepEqual(motionIds(plan.moving), []);
  assert.deepEqual(motionIds(plan.entering), ['first']);
  assert.equal(plan.enterAt, 0);
});

test('общий объект на прежнем месте не задерживает появление соседа', () => {
  const before = positions(['kept', 40]);
  const after = positions(['kept', 40], ['added', 80]);
  const plan = planObjectResultsMotion(before, after, 400, true);

  assert.deepEqual(motionIds(plan.leaving), []);
  assert.deepEqual(motionIds(plan.moving), []);
  assert.deepEqual(motionIds(plan.entering), ['added']);
  assert.equal(plan.enterAt, 0);
});
