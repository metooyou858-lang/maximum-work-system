import assert from 'node:assert/strict';
import test from 'node:test';
import { mountPersonalStock } from '../../public/manager/employee/employee-stock.js';

function stockFixture(t) {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
  Object.defineProperty(globalThis, 'sessionStorage', {configurable:true, value:storage});
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'sessionStorage', original);
    else delete globalThis.sessionStorage;
  });
  const employee = crypto.randomUUID();
  const posts = [];
  const stock = { employee_id:employee, items:[], equipment:[{id:'4', name:'Перфоратор', custody_revision:'18:3'}], recipients:[{id:'7', name:'Получатель'}], history:[], incoming:[] };
  async function mount(onPost, onRead = () => stock, mountPanel = mountPersonalStock) {
    const message = {};
    const content = {};
    const listeners = {};
    const panel = { isConnected:true,
      querySelector: selector => selector === '[data-stock-message]' ? message : content,
      addEventListener: (type, handler) => { listeners[type] = handler; },
    };
    await mountPanel(panel, async (path, input, method) => {
      if (method === 'GET') return onRead();
      assert.equal(path, '/api/employee/equipment/4/transfer');
      posts.push(input.command_id);
      return onPost?.(input);
    });
    const form = { reportValidity:() => true, hasAttribute:name => name === 'data-transfer',
      dataset:{transfer:'4', custodyRevision:content.innerHTML.match(/data-custody-revision="([^"]+)"/)?.[1]}, elements:{recipient:{value:'7'}} };
    return { message, content, submit:() => listeners.submit({target:form, preventDefault() {}}) };
  }
  return {mount, posts, storage, values, stock};
}

function storageError() { throw new Error('Storage unavailable'); }

for (const method of ['getItem', 'setItem']) {
  test('передача без надёжного номера останавливается при сбое ' + method, async t => {
    const f = stockFixture(t);
    const failure = t.mock.method(f.storage, method, storageError);
    const panel = await f.mount();
    await panel.submit();
    assert.deepEqual(f.posts, []);
    assert.match(panel.message.textContent, /передач.*не отправлен/i);
    failure.mock.restore();
    await panel.submit();
    assert.equal(f.posts.length, 1);
  });
}

test('повтор после потери ответа и открытия экрана использует сохранённый до POST номер', async t => {
  const f = stockFixture(t);
  let storedAtSend;
  const first = await f.mount(() => {
    storedAtSend = [...f.values.values()];
    throw new Error('Потеря связи');
  });
  await first.submit();
  assert.deepEqual(storedAtSend, ['18:3/' + f.posts[0]]);
  assert.match(first.message.textContent, /подтверждение.*не получено/i);
  // Загрузка модуля заново проверяет восстановление только из хранилища вкладки.
  const reloaded = await import('../../public/manager/employee/employee-stock.js?reload');
  const next = await f.mount(undefined, () => f.stock, reloaded.mountPersonalStock);
  await next.submit();
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[0], f.posts[1]);
  assert.equal(f.values.size, 0);
  await next.submit();
  assert.notEqual(f.posts[2], f.posts[0]);
});

test('известный незавершённый номер доступен после открытия экрана при сбое чтения', async t => {
  const f = stockFixture(t);
  const first = await f.mount(() => { throw new Error('Потеря связи'); });
  await first.submit();
  t.mock.method(f.storage, 'getItem', storageError);
  const next = await f.mount();
  await next.submit();
  assert.equal(f.posts.length, 2);
  assert.equal(f.posts[0], f.posts[1]);
});

test('повреждённая запись о предыдущей передаче блокирует отправку', async t => {
  const f = stockFixture(t);
  t.mock.method(f.storage, 'getItem', () => 'неполный номер');
  const panel = await f.mount();
  await panel.submit();
  assert.deepEqual(f.posts, []);
  assert.match(panel.message.textContent, /передач.*не отправлен/i);
});

test('сбой удаления после подтверждения отражён в статусе и новая передача получает другой номер', async t => {
  const f = stockFixture(t);
  t.mock.method(f.storage, 'removeItem', storageError);
  const first = await f.mount();
  await first.submit();
  assert.match(first.message.textContent, /сохранена/i);
  assert.match(first.message.textContent, /браузер|хранилищ/i);
  const reloaded = await import('../../public/manager/employee/employee-stock.js?cleanup');
  const next = await f.mount(undefined, () => f.stock, reloaded.mountPersonalStock);
  await next.submit();
  assert.equal(f.posts.length, 2);
  assert.notEqual(f.posts[1], f.posts[0]);
});

test('сбой обновления комплекта после подтверждения оставляет действие сохранённым', async t => {
  const f = stockFixture(t);
  let reads = 0;
  const panel = await f.mount(undefined, () => {
    if (++reads > 1) throw new Error('Потеря связи');
    return f.stock;
  });
  await panel.submit();
  assert.match(panel.message.textContent, /операция сохранена/i);
  assert.match(panel.content.innerHTML, /data-stock-reload/);
  assert.equal(f.posts.length, 1);
  assert.equal(f.values.size, 0);
});

test('после подтверждения и полного отказа записи новая передача ждёт восстановления хранилища', async t => {
  const f = stockFixture(t);
  t.mock.method(f.storage, 'removeItem', storageError);
  let writeFailure;
  const first = await f.mount(() => { writeFailure = t.mock.method(f.storage, 'setItem', storageError); });
  await first.submit();
  assert.match(first.message.textContent, /сохранена/i);
  const next = await f.mount();
  await next.submit();
  assert.equal(f.posts.length, 1);
  assert.match(next.message.textContent, /передач.*не отправлен/i);
  writeFailure.mock.restore();
  await next.submit();
  assert.equal(f.posts.length, 2);
  assert.notEqual(f.posts[1], f.posts[0]);
});

for (const [event, revision] of [['возврата', '25:3'], ['отказа коллеги', '18:4']]) {
  test('после ' + event + ' и перезагрузки старая квитанция не подменяет новую передачу', async t => {
    const f = stockFixture(t);
    const receipts = new Set();
    const confirm = ({command_id}) => receipts.add(command_id);
    const removeFailure = t.mock.method(f.storage, 'removeItem', storageError);
    let writeFailure;
    const first = await f.mount(input => {
      confirm(input);
      writeFailure = t.mock.method(f.storage, 'setItem', storageError);
    });
    await first.submit();
    assert.equal(receipts.size, 1);
    assert.equal(f.values.size, 1);
    f.stock.equipment[0].custody_revision = revision;
    const reloaded = await import('../../public/manager/employee/employee-stock.js?fresh=' + revision);
    const next = await f.mount(confirm, () => f.stock, reloaded.mountPersonalStock);
    await next.submit();
    assert.equal(f.posts.length, 1);
    assert.match(next.message.textContent, /передач.*не отправлен/i);
    removeFailure.mock.restore();
    writeFailure.mock.restore();
    await next.submit();
    assert.equal(receipts.size, 2);
    assert.notEqual(f.posts[1], f.posts[0]);
  });
}

test('старый номер без версии восстанавливается только отдельно, новая передача получает свой номер', async t => {
  const f = stockFixture(t);
  const previous = crypto.randomUUID();
  const key = 'equipment-transfer:' + f.stock.employee_id + ':4:{"recipient_employee_id":"7"}';
  f.values.set(key, previous);
  const panel = await f.mount();
  await panel.submit();
  assert.deepEqual(f.posts, []);
  assert.match(panel.message.textContent, /прежн.*передач/i);
  await panel.submit();
  assert.deepEqual(f.posts, [previous]);
  assert.match(panel.message.textContent, /новую передачу/i);
  await panel.submit();
  assert.equal(f.posts.length, 2);
  assert.notEqual(f.posts[1], previous);
});
