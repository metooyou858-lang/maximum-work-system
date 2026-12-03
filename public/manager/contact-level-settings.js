const endpoint = '/api/manager/settings/contact-levels';

export const getContactLevels = api => api(endpoint, undefined, 'GET');

export class ContactLevelSettings {
  constructor(api) {
    this.api = api;
    this.draft = null;
    this.removed = [];
  }

  async load() {
    this.saved = await getContactLevels(this.api);
    this.cancel();
  }

  cancel() {
    this.draft = structuredClone(this.saved);
    this.removed = [];
  }

  add() {
    const id = crypto.randomUUID();
    this.draft.levels.push({ id, name: '' });
    return id;
  }

  rename(id, name) {
    this.draft.levels.find(level => level.id === id).name = name;
  }

  move(id, offset) {
    const levels = this.draft.levels;
    const index = levels.findIndex(level => level.id === id);
    const next = index + offset;
    if (index < 0 || next < 0 || next >= levels.length) return;
    [levels[index], levels[next]] = [levels[next], levels[index]];
  }

  remove(id) {
    const levels = this.draft.levels;
    const index = levels.findIndex(level => level.id === id);
    if (index < 0) return;
    const [level] = levels.splice(index, 1);
    this.removed.push({ index, level });
  }

  undoRemove() {
    const previous = this.removed.pop();
    if (!previous) return;
    this.draft.levels.splice(previous.index, 0, previous.level);
    return previous.level.id;
  }

  async save() {
    const names = new Set();
    const levels = this.draft.levels.map(({ id, name }) => {
      name = name.trim();
      const key = name.toLocaleLowerCase('ru');
      if (!name || names.has(key)) {
        const message = name ? 'Укажите разные названия уровней.' : 'Укажите название уровня.';
        throw Object.assign(new Error(message), { levelId: id });
      }
      names.add(key);
      return { id, name };
    });
    this.saved = await this.api(endpoint, { version: this.draft.version, levels }, 'PUT');
    this.cancel();
  }
}

const paths = {
  edit: 'm14.5 5.5 4 4 M4 20l4.5-1 12-12a2.8 2.8 0 0 0-4-4l-12 12z',
  up: 'M12 19V5m-6 6 6-6 6 6',
  down: 'M12 5v14m-6-6 6 6 6-6',
  remove: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 10v7m4-7v7',
  add: 'M12 5v14M5 12h14',
};
const icon = key => `<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;

function heading(action = '') {
  return `<header class="contact-level-heading"><h2 id="contact-level-title">Иерархия контактов</h2>${action}
    <p>Верхние уровни показываются первыми на всех объектах.</p></header>`;
}

export function mountContactLevelSettings(panel, api, escapeHtml) {
  const editor = new ContactLevelSettings(api);
  panel.innerHTML = `<section class="contact-level-settings" aria-labelledby="contact-level-title">
    <div data-level-content>${heading()}</div>
    <p class="field-note" role="status" data-level-status></p>
    <div role="alert" data-level-error></div>
    <button type="button" data-reload-levels hidden></button>
  </section>`;
  const content = panel.querySelector('[data-level-content]');
  const status = panel.querySelector('[data-level-status]');
  const errorBox = panel.querySelector('[data-level-error]');
  const reload = panel.querySelector('[data-reload-levels]');
  let busy = false;
  let versionConflict = false;

  function levelList(rows) {
    return rows
      ? `<ol class="contact-level-list" role="list">${rows}</ol>`
      : '<p class="contact-level-empty">Уровней пока нет.</p>';
  }

  function numberMark(number) {
    return `<span class="contact-level-number" aria-hidden="true">${number}.</span>`;
  }

  function renderView() {
    const rows = editor.draft.levels.map(({ id, name }, index) =>
      `<li data-level-id="${escapeHtml(id)}">${numberMark(index + 1)}<span class="contact-level-name">${escapeHtml(name)}</span></li>`
    ).join('');
    const action = rows ? icon('edit') + 'Изменить' : icon('add') + 'Добавить уровень';
    const edit = `<button type="button" data-edit-levels>${action}</button>`;
    content.innerHTML = heading(edit) + levelList(rows);
  }

  function renderForm() {
    const { levels } = editor.draft;
    const rows = levels.map(({ id, name }, index) => {
      const number = index + 1;
      return `<li data-level-id="${escapeHtml(id)}">
        ${numberMark(number)}
        <input id="level-${escapeHtml(id)}" data-level-name aria-label="Название уровня ${number}" placeholder="Название уровня" maxlength="80" required value="${escapeHtml(name)}">
        <div class="contact-level-actions">
          <button type="button" data-action="up" title="Переместить вверх" aria-label="Переместить уровень ${number} вверх"${index === 0 ? ' disabled' : ''}>${icon('up')}</button>
          <button type="button" data-action="down" title="Переместить вниз" aria-label="Переместить уровень ${number} вниз"${number === levels.length ? ' disabled' : ''}>${icon('down')}</button>
          <button type="button" data-action="remove" title="Удалить уровень" aria-label="Удалить уровень ${number}">${icon('remove')}</button>
        </div>
      </li>`;
    }).join('');
    content.innerHTML = `${heading()}<form data-level-form><fieldset aria-labelledby="contact-level-title">
      ${levelList(rows)}
      <div class="contact-level-list-tools"><button type="button" data-add-level${levels.length >= 99 ? ' disabled' : ''}>${icon('add')}Добавить уровень</button>
      ${editor.removed.length ? `<button type="button" data-undo-remove${levels.length >= 99 ? ' disabled' : ''}>Отменить удаление</button>` : ''}
      </div><div class="contact-level-footer"><button type="button" data-cancel-levels>Отменить</button>
      <button type="submit" class="primary">Сохранить список</button></div>
    </fieldset></form>`;
  }

  function levelInput(id) {
    return panel.querySelector(`#level-${CSS.escape(id)}`);
  }

  function clearError() {
    errorBox.replaceChildren();
    errorBox.classList.remove('error');
  }

  async function sync(operation, focusEdit = false) {
    if (busy) return;
    busy = true;
    const loading = operation === 'load';
    const fieldset = content.querySelector('fieldset');
    if (fieldset) fieldset.disabled = true;
    reload.disabled = true;
    status.textContent = loading ? 'Загружаем уровни…' : 'Сохраняем список…';
    clearError();
    try {
      if (loading) await editor.load();
      else await editor.save();
      if (!panel.isConnected) return;
      versionConflict = false;
      reload.hidden = true;
      renderView();
      status.textContent = loading ? '' : 'Список сохранён.';
      if (focusEdit) content.querySelector('[data-edit-levels]').focus();
    } catch (error) {
      if (!panel.isConnected) return;
      if (error.code === 'contact_levels_version_conflict') versionConflict = true;
      status.textContent = '';
      errorBox.textContent = error.message;
      errorBox.classList.add('error');
      reload.hidden = Boolean(editor.draft) && !versionConflict;
      reload.textContent = editor.draft ? 'Отменить правки и загрузить сохранённый список' : 'Повторить загрузку';
      if (fieldset) fieldset.disabled = false;
      if (error.levelId) levelInput(error.levelId)?.focus();
    } finally {
      busy = false;
      reload.disabled = false;
    }
  }

  content.addEventListener('input', event => {
    if (!event.target.matches('[data-level-name]')) return;
    editor.rename(event.target.closest('[data-level-id]').dataset.levelId, event.target.value);
    status.textContent = '';
  });
  content.addEventListener('click', event => {
    const button = event.target.closest('button[type="button"]');
    if (!button || busy) return;
    status.textContent = '';
    if (button.hasAttribute('data-edit-levels')) {
      if (editor.draft.levels.length === 0) editor.add();
      renderForm();
      content.querySelector('[data-level-name]').focus();
      return;
    }
    if (button.hasAttribute('data-cancel-levels')) {
      if (versionConflict) return sync('load', true);
      editor.cancel();
      clearError();
      renderView();
      content.querySelector('[data-edit-levels]').focus();
      return;
    }
    if (button.hasAttribute('data-add-level')) {
      const id = editor.add();
      renderForm();
      levelInput(id).focus();
      return;
    }
    if (button.hasAttribute('data-undo-remove')) {
      const id = editor.undoRemove();
      renderForm();
      levelInput(id)?.focus();
      return;
    }
    const row = button.closest('[data-level-id]');
    const id = row.dataset.levelId;
    if (button.dataset.action === 'remove') {
      const adjacent = row.nextElementSibling || row.previousElementSibling;
      editor.remove(id);
      renderForm();
      (adjacent ? levelInput(adjacent.dataset.levelId) : content.querySelector('[data-add-level]')).focus();
      return;
    }
    editor.move(id, button.dataset.action === 'up' ? -1 : 1);
    renderForm();
    const input = levelInput(id);
    const movedButton = input.closest('li').querySelector(`[data-action="${button.dataset.action}"]`);
    (movedButton.disabled ? input : movedButton).focus();
  });
  content.addEventListener('submit', event => {
    event.preventDefault();
    sync('save', true);
  });
  reload.addEventListener('click', () => sync('load', true));
  return sync('load');
}
