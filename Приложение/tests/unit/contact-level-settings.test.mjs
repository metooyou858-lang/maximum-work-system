import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ContactLevelSettings, mountContactLevelSettings } from '../../public/manager/settings/contact-level-settings.js';
const catalog = { version: 4, levels: [{ id: 'upper', name: 'Руководство' }, { id: 'site', name: 'На объекте' }] };

async function openPanel(levels) {
  const listeners = new Map();
  const element = () => ({
    innerHTML: '', classList: { remove() {} }, replaceChildren() {}, querySelector: () => null,
    addEventListener() {},
  });
  const nodes = new Map();
  const panel = {
    isConnected: true,
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element());
      return nodes.get(selector);
    },
  };
  const content = panel.querySelector('[data-level-content]');
  content.addEventListener = (event, handler) => listeners.set(event, handler);
  await mountContactLevelSettings(panel, async () => ({ version: 4, levels: structuredClone(levels) }), String);
  return { content, listeners };
}

test('вкладка открывается списком и предлагает одно действие для перехода к правкам', async () => {
  const { content } = await openPanel(catalog.levels);
  assert.match(content.innerHTML, /<ol\b[\s\S]*>Руководство<[\s\S]*>На объекте<[\s\S]*<\/ol>/);
  assert.doesNotMatch(content.innerHTML, /<(?:form|input)\b/);
  assert.match(content.innerHTML, /<button\b[^>]*data-edit-levels[^>]*>[\s\S]*?Изменить<\/button>/);
  assert.equal((content.innerHTML.match(/<button\b/g) || []).length, 1);
});

test('в пустом списке можно одним нажатием добавить первый уровень и сразу ввести название', async () => {
  const { content, listeners } = await openPanel([]);
  assert.match(content.innerHTML, /<button\b[^>]*data-edit-levels[^>]*>[\s\S]*?Добавить уровень<\/button>/);
  let focused = false;
  const input = { focus() { focused = true; } };
  content.querySelector = selector => selector === '[data-level-name]' && content.innerHTML.includes('<input ') ? input : null;
  const button = { hasAttribute: name => name === 'data-edit-levels' };
  listeners.get('click')({ target: { closest: () => button } });
  assert.equal((content.innerHTML.match(/<input\b/g) || []).length, 1);
  assert.equal(focused, true);
});

test('отмена правок возвращает последнюю сохранённую версию, порядок и названия без обращения к серверу', async () => {
  const calls = [];
  const editor = new ContactLevelSettings(async (_path, body, method) => {
    calls.push(method);
    return method === 'GET' ? structuredClone(catalog) : { ...structuredClone(body), version: 5 };
  });
  await editor.load();
  editor.rename('site', 'Выездная бригада');
  await editor.save();
  editor.move('site', -1);
  editor.remove('upper');
  editor.rename('site', 'Черновик');
  editor.add();
  editor.cancel();
  assert.deepEqual(editor.draft, {
    version: 5, levels: [{ id: 'upper', name: 'Руководство' }, { id: 'site', name: 'Выездная бригада' }],
  });
  assert.equal(editor.undoRemove(), undefined);
  assert.deepEqual(calls, ['GET', 'PUT']);
});

test('в настройках меняется порядок постоянных идентификаторов, добавляется и удаляется уровень', async () => {
  const writes = [];
  const api = async (path, body, method) => {
    assert.equal(path, '/api/manager/settings/contact-levels');
    if (method === 'GET') return structuredClone(catalog);
    assert.equal(method, 'PUT');
    writes.push(structuredClone(body));
    return { ...structuredClone(body), version: body.version + 1 };
  };
  const editor = new ContactLevelSettings(api);
  await editor.load();
  editor.move('site', -1);
  editor.rename('site', ' Начальники участков ');
  editor.remove('upper');
  const id = editor.add();
  assert.match(id, /^[0-9a-f-]{36}$/i);
  editor.rename(id, 'Прорабы');
  await editor.save();
  const levels = [{ id: 'site', name: 'Начальники участков' }, { id, name: 'Прорабы' }];
  assert.deepEqual(writes, [{ version: 4, levels }]);
  assert.deepEqual(editor.draft, { version: 5, levels });
});

test('ошибка версии, используемый уровень и неудачная перезагрузка оставляют черновик', async () => {
  let failure;
  const editor = new ContactLevelSettings(async () => {
    if (failure) throw failure;
    return structuredClone(catalog);
  });
  await editor.load();
  editor.remove('upper');
  editor.rename('site', 'Мой вариант');
  const expected = { version: 4, levels: [{ id: 'site', name: 'Мой вариант' }] };
  for (const code of ['contact_levels_version_conflict', 'contact_level_in_use']) {
    failure = Object.assign(new Error('Конфликт'), { status: 409, code });
    await assert.rejects(editor.save(), { code });
    assert.deepEqual(editor.draft, expected);
  }
  failure = new Error('Сеть недоступна');
  await assert.rejects(editor.load(), /Сеть недоступна/);
  assert.deepEqual(editor.draft, expected);
});

test('удалённый уровень можно вернуть с прежним идентификатором и сохранить остальные правки', async () => {
  const editor = new ContactLevelSettings(async () => structuredClone(catalog));
  await editor.load();
  editor.rename('site', 'Начальники участков');
  editor.remove('upper');
  assert.equal(typeof editor.undoRemove, 'function');
  editor.undoRemove();
  assert.deepEqual(editor.draft.levels, [{ id: 'upper', name: 'Руководство' }, { id: 'site', name: 'Начальники участков' }]);
});

test('пустые названия и дубликаты останавливают сохранение, пустой справочник допустим', async () => {
  const writes = [];
  const editor = new ContactLevelSettings(async (_path, body, method) => {
    if (method === 'GET') return structuredClone(catalog);
    writes.push(body);
    return { ...body, version: 5 };
  });
  await editor.load();
  editor.rename('upper', ' ');
  await assert.rejects(editor.save(), /название/i);
  editor.rename('upper', ' НА ОБЪЕКТЕ ');
  await assert.rejects(editor.save(), /разные названия|повторяется/i);
  assert.equal(writes.length, 0);
  editor.remove('upper');
  editor.remove('site');
  await editor.save();
  assert.deepEqual(writes, [{ version: 4, levels: [] }]);
});

test('вкладка иерархии существует для управления настройками, обычное управление доступом её не открывает', () => {
  const app = readFileSync(new URL('../../public/manager/app.js', import.meta.url), 'utf8');
  const fn = app.slice(app.indexOf('function systemSettings()'), app.indexOf('async function load(restoreRoute'));
  const render = (settingsSection, permissions) => runInNewContext(fn + '; systemSettings()', {
    settingsSection, can: key => permissions.includes(key), items: {}, emailFormOpen: false, escapeHtml: String,
  });
  const hierarchy = render('contact-levels', ['manage_settings']);
  assert.match(hierarchy, /aria-selected="true"[^>]+aria-controls="settings-contact-levels"[^>]*>Иерархия контактов<\/button>/);
  assert.match(hierarchy, /id="settings-contact-levels"[^>]+role="tabpanel"/);
  assert.doesNotMatch(hierarchy, /id="show-access"/);
  assert.doesNotMatch(render('access', ['manage_access']), /Иерархия контактов|settings-contact-levels/);
});

test('при повторном открытии контактов доступны свежие уровни, создание заявки работает без справочника', async () => {
  const app = readFileSync(new URL('../../public/manager/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('function levelsForObjectEditor(');
  assert.ok(start >= 0, 'редактор запрашивает уровни для нужной секции объекта');
  const source = app.slice(start, app.indexOf('async function showObjectEditor(', start));
  let snapshot = catalog;
  let reads = 0;
  const get = runInNewContext(source + '; levelsForObjectEditor', {
    can: () => true,
    api: async () => {},
    getContactLevels: async () => { reads++; return snapshot; },
  });
  assert.deepEqual(await get('contacts', { id: 1 }), catalog.levels);
  snapshot = { version: 5, levels: [...catalog.levels].reverse() };
  assert.deepEqual(await get('contacts', { id: 1 }), snapshot.levels);
  assert.equal((await get('contacts', {})).length, 0);
  assert.equal((await get('information', { id: 1 })).length, 0);
  assert.equal(reads, 2);
});
