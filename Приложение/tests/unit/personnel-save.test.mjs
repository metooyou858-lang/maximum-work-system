import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { manager } from '../../public/manager/management/manager-state.js';

const saved = { id: 37, full_name: 'Тестовый Сотрудник' };
let activeForm;
let createPersonnel;
let createManagerCabinet;

function node() {
  const handlers = new Map();
  return {
    ownerDocument: dom,
    isConnected: true,
    dataset: {},
    children: [],
    setAttribute() {},
    addEventListener(type, fn) { handlers.set(type, fn); },
    dispatch(type) { return handlers.get(type)?.({ preventDefault() {}, currentTarget: this }); },
    replaceChildren(...children) { this.children = children; },
    append(child) { this.children.push(child); },
    querySelector(selector) { return selector === 'button' ? this.children.find(child => child.type === 'button') : null; },
  };
}
const cabinet = { querySelector: selector => selector === '#record-form' ? activeForm : null };
const dom = { createElement: node, querySelector: selector => selector === '#cabinet' ? cabinet : null };

before(async () => {
  const previous = new Map(['document','sessionStorage','matchMedia'].map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  globalThis.document = dom;
  globalThis.sessionStorage = { getItem: () => null };
  globalThis.matchMedia = () => ({matches: false});
  try {
    ({ createPersonnel } = await import('../../public/manager/management/personnel.js'));
    ({ createManagerCabinet } = await import('../../public/manager/management/manager-cabinet.js'));
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});

function editor(t, { id, readList, write }) {
  const original = globalThis.document;
  globalThis.document = dom;
  t.after(() => {
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  const calls = [];
  const reads = [];
  const submit = node();
  const error = node();
  let confirmation;
  let renders = 0;
  manager.current = 'employees';
  manager.editing = id ? { id } : {};
  manager.viewing = null;
  manager.items = id ? [{ id, full_name: 'До правки' }] : [];
  const form = Object.assign(node(), {
    fields: new Map([['full_name', saved.full_name]]),
    reportValidity: () => true,
    querySelector: selector => ({ '[type="submit"]': submit, '#form-error': error })[selector] ?? null,
    replaceWith(section) { this.isConnected = false; confirmation = section; },
  });
  activeForm = form;
  t.mock.method(globalThis, 'FormData', class { constructor(form) { return form.fields; } });
  t.mock.method(globalThis, 'fetch', async (url, {method,body}) => {
    calls.push({ url, method, data: JSON.parse(body) });
    return write ? await write(calls.length) : Response.json(saved);
  });
  createPersonnel(async origin => {
    reads.push(origin);
    await readList?.(reads.length);
  }, () => { renders++; })();
  return { form, calls, reads, submit, error, get confirmation() { return confirmation; }, get renders() { return renders; } };
}

test('успешное создание и ошибка чтения предлагают повторять только загрузку списка', async t => {
  const edit = editor(t, { readList(attempt) { if (attempt <= 2) throw Error('Связь прервана'); } });
  await edit.form.dispatch('submit');
  assert.equal(edit.form.isConnected, false);
  assert.match(edit.confirmation.children[0].textContent, /Сотрудник сохранён\. Не удалось обновить список/);
  const retry = edit.confirmation.querySelector('button');
  assert.equal(retry.type, 'button');
  assert.equal(retry.textContent, 'Обновить список');
  await edit.form.dispatch('submit');
  await retry.dispatch('click');
  await edit.confirmation.querySelector('button').dispatch('click');
  assert.equal(edit.reads.length, 3);
  assert.ok(edit.reads.every(origin => origin === edit.confirmation));
  assert.deepEqual(edit.calls.map(row => row.method), ['POST']);
});

test('двойная отправка во время создания приводит к одной записи', async t => {
  const pending = Promise.withResolvers();
  const edit = editor(t, { write: () => pending.promise });
  const one = edit.form.dispatch('submit');
  const two = edit.form.dispatch('submit');
  assert.equal(edit.calls.length, 1);
  pending.resolve(Response.json(saved));
  await Promise.all([one,two]);
  assert.equal(edit.reads.length, 1);
});

test('отклонённый POST оставляет форму для исправления и повторной записи', async t => {
  const edit = editor(t, { write: n => n === 1 ? Response.json({error:'Неверные данные'}, {status:400}) : Response.json(saved) });
  await edit.form.dispatch('submit');
  assert.equal(edit.form.isConnected, true);
  assert.equal(edit.submit.disabled, false);
  assert.equal(edit.error.children[0].textContent, 'Неверные данные');
  edit.form.fields.set('full_name','Исправлено');
  await edit.form.dispatch('submit');
  assert.equal(edit.calls[1].data.full_name, 'Исправлено');
  assert.equal(edit.reads.length, 1);
});

test('редактирование сохраняет PUT и открывает обновлённую карточку', async t => {
  const edit = editor(t, { id: saved.id });
  await edit.form.dispatch('submit');
  assert.equal(edit.calls.length, 1);
  assert.equal(edit.calls[0].url, '/manager/api/manager/employees/37');
  assert.equal(edit.calls[0].method, 'PUT');
  assert.deepEqual(manager.viewing, saved);
  assert.deepEqual(manager.items, [saved]);
  assert.equal(edit.renders, 1);
  assert.equal(edit.reads.length, 0);
});

test('уход во время записи сохраняет выбранный экран при позднем ответе', async t => {
  const pending = Promise.withResolvers();
  const edit = editor(t, { write: () => pending.promise });
  const one = edit.form.dispatch('submit');
  edit.form.isConnected = false;
  manager.editing = {id:99};
  pending.resolve(Response.json(saved));
  await one;
  assert.deepEqual(manager.editing, {id:99});
  assert.equal(edit.reads.length, 0);
  assert.equal(edit.renders, 0);
});

test('навигация во время записи защищает новый экран до замены DOM', async t => {
  const pending = Promise.withResolvers();
  const edit = editor(t, { write: () => pending.promise });
  const saving = edit.form.dispatch('submit');
  manager.current = 'objects';
  manager.editing = null;
  pending.resolve(Response.json(saved));
  await saving;
  assert.equal(edit.reads.length, 0);
  assert.deepEqual(manager.items, []);
  assert.equal(edit.confirmation, undefined);
});

test('поздний ответ списка сотрудников не перерисовывает экран после ухода', async t => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const owner = { isConnected:true };
  manager.current = 'employees';
  manager.editing = {id:99};
  manager.items = [];
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/auth/session')) return Response.json({user:{permissions:['manage_employees']}});
    assert.equal(url, '/manager/api/manager/employees');
    started.resolve();
    return pending.promise;
  });
  const { load } = createManagerCabinet();
  const reading = load(false, undefined, owner);
  await started.promise;
  owner.isConnected = false;
  pending.resolve(Response.json([saved]));
  await reading;
  assert.deepEqual(manager.items, []);
  assert.deepEqual(manager.editing, {id:99});
});
