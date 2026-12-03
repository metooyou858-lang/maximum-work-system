import { phoneMask } from '../shared/phone.js';
import { apiRoot, auth, api } from '../shared/session.js';
import { resources } from './resources.js';
import { manager } from './manager-state.js';
import { escapeHtml } from '../shared/html.js';
import { showErrorMessage } from '../shared/status-message.js';
import { root } from '../shared/cabinet-dom.js';

let photoUrl = null;

function format(field, value) {
  if (field === 'birth_date' && value) return new Date(`${value}T00:00:00`).toLocaleDateString('ru-RU');
  if (field === 'phone') return phoneMask(value);
  return value;
}

function initials(value) {
  return (
    String(value || '')
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0])
      .join('')
      .toUpperCase() || '—'
  );
}

export function clearPhotoUrl() {
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  photoUrl = null;
}

async function showEmployeePhoto(employee) {
  clearPhotoUrl();
  const image = document.querySelector('#employee-photo');
  const fallback = document.querySelector('#employee-initials');
  if (!image || !employee.photo_file) return;
  try {
    const response = await fetch(`${apiRoot}/api/manager/employees/${employee.id}/photo`, {
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: `Bearer ${auth.token}` },
    });
    if (!response.ok) return;
    const blob = await response.blob();
    if (!image.isConnected) return;
    photoUrl = URL.createObjectURL(blob);
    image.src = photoUrl;
    image.hidden = false;
    fallback.hidden = true;
  } catch {
    /* Карточка остаётся с инициалами, если фотография временно недоступна. */
  }
}

export function personnelList() {
  const resource = resources.employees;
  const emptyText = 'Добавьте карточку сотрудника, затем создайте для него приглашение в карточке.';
  return `<section class="page"><header class="page-head"><div><h1>${resource.title}</h1><p>${manager.items.length ? `Записей: ${manager.items.length}` : 'Записей пока нет'}</p></div><button class="primary" id="create">${resource.action}</button></header>${manager.items.length ? `<div class="table-wrap"><table><thead><tr>${resource.columns.map(([, label]) => `<th>${label}</th>`).join('')}<th aria-label="Открыть карточку"></th></tr></thead><tbody>${manager.items.map((item) => `<tr data-record="${escapeHtml(item.id)}" tabindex="0">${resource.columns.map(([field, label]) => `<td data-label="${escapeHtml(label)}">${escapeHtml(format(field, item[field]))}</td>`).join('')}<td class="open-mark" aria-hidden="true">›</td></tr>`).join('')}</tbody></table></div>` : `<section class="empty-state"><h2>Здесь пока пусто</h2><p>${emptyText}</p></section>`}</section>`;
}

export function employeeEditorForm() {
  const resource = resources.employees;
  const item = manager.editing || {};
  const title = item.id ? `Карточка: ${item.full_name || item.name || item.address}` : resource.action;
  const field = ([name, label, type, options]) => {
    const value = name === 'phone' ? phoneMask(item[name]) : item[name] || '';
    if (type === 'file')
      return `<div class="control"><label for="${name}">${label}</label><input id="${name}" type="file" accept="image/jpeg,image/png,image/webp"><p class="field-note">JPG, PNG или WebP до 5 МБ${item.photo_file ? '. Фотография уже загружена' : ''}.</p></div>`;
    if (type !== 'select') {
      const hint =
        name === 'email'
          ? ' autocomplete="email" placeholder="name@example.ru"'
          : name === 'phone'
            ? ' autocomplete="tel" inputmode="tel" placeholder="+7 (999) 999-99-99" pattern="\\+7 \\(\\d{3}\\) \\d{3}-\\d{2}-\\d{2}"'
            : '';
      return `<div class="control"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}" maxlength="200" required${hint} value="${escapeHtml(value)}"></div>`;
    }
    return `<div class="control"><label for="${name}">${label}</label><select id="${name}" name="${name}" required><option value="" disabled ${value ? '' : 'selected'}>Выберите размер</option>${options.map((option) => `<option value="${option}" ${option === value ? 'selected' : ''}>${option}</option>`).join('')}</select></div>`;
  };
  return `<section class="page form-page"><header class="page-head"><div><button class="back" id="cancel">← К списку</button><h1>${escapeHtml(title)}</h1></div></header><form id="record-form">${resource.fields.map(field).join('')}${manager.current === 'employees' ? `<section class="privacy"><h2>Персональные данные</h2><p>Личный email используется для приглашения сотрудника. Версия политики: «Тестовая политика 1.0».</p><label class="check"><input id="privacy-confirmed" type="checkbox" ${item.privacy_confirmed_at ? 'checked' : ''} required> Подтверждение ознакомления с политикой зафиксировано</label></section>` : ''}<div id="form-error" role="alert"></div><div class="form-actions"><button type="button" id="cancel-bottom">Отменить</button><button class="primary" type="submit">${item.id ? 'Сохранить изменения' : 'Создать карточку'}</button></div></form></section>`;
}

export function employeeDetails() {
  const item = manager.viewing;
  const personalField = (name, label, wide = false) =>
    `<div class="employee-field ${wide ? 'wide' : ''}"><dt>${label}</dt><dd>${escapeHtml(format(name, item[name]) || 'Не указано')}</dd></div>`;
  const sizeField = (name, label) =>
    `<div class="employee-size"><dt>${label}</dt><dd>${escapeHtml(item[name] || '—')}</dd></div>`;
  const access =
    item.access_state === 'active' ? 'Учётная запись активирована' : 'Учётная запись ещё не активирована';
  const invitationAction =
    item.access_state === 'active'
      ? ''
      : '<button id="send-invitation" type="button">Отправить приглашение</button>';
  const invitationBlock = `<div class="employee-invitation"><div><h2>Доступ сотрудника</h2><p>${access}</p></div>${invitationAction}<div id="invitation-result" role="status"></div></div>`;
  return `<section class="page employee-detail-page"><article class="employee-card"><header class="employee-card-head"><div class="employee-photo"><span id="employee-initials">${escapeHtml(initials(item.full_name))}</span><img id="employee-photo" alt="Фотография сотрудника" hidden></div><div class="employee-card-identity"><p class="employee-card-kicker">Карточка сотрудника</p><h1>${escapeHtml(item.full_name)}</h1></div></header><div class="employee-card-body"><section class="employee-section"><div class="employee-section-heading"><h2>Личные данные</h2><p>4 поля</p></div><dl class="employee-field-grid">${personalField('full_name', 'ФИО', true)}${personalField('email', 'Личный email')}${personalField('phone', 'Телефон')}${personalField('birth_date', 'Дата рождения')}</dl></section><section class="employee-section"><div class="employee-section-heading"><h2>Размеры</h2><p>для экипировки</p></div><dl class="employee-size-grid">${sizeField('clothing_size', 'Размер одежды')}${sizeField('shoe_size', 'Размер обуви')}</dl></section>${invitationBlock}<div class="employee-card-actions"><button class="primary" id="edit">Редактировать данные</button></div></div></article></section>`;
}

async function sendInvitation(event) {
  const button = event.currentTarget;
  const result = document.querySelector('#invitation-result');
  button.disabled = true;
  result.textContent = '';
  try {
    await api(`/api/manager/employees/${manager.viewing.id}/invitation`, {}, 'POST');
    button.disabled = false;
    button.textContent = 'Отправить повторно';
    result.textContent = 'Приглашение отправлено на личный email сотрудника.';
  } catch (error) {
    button.disabled = false;
    showErrorMessage(result, error.message);
  }
}

export function createPersonnel(reloadList, render) {
  function mountPersonnel() {
    root.querySelector('#record-form')?.addEventListener('submit', saveEmployee);
    document.querySelector('#send-invitation')?.addEventListener('click', sendInvitation);
    document.querySelector('#phone')?.addEventListener('input', (event) => {
      event.currentTarget.value = phoneMask(event.currentTarget.value);
    });
    if (manager.viewing?.photo_file) void showEmployeePhoto(manager.viewing);
  }

  async function openSavedList(form, saved) {
    manager.items = [saved, ...manager.items];
    manager.editing = null;
    const confirmation = form.ownerDocument.createElement('section');
    confirmation.setAttribute('aria-live', 'polite');
    form.replaceWith(confirmation);

    let loading = false;
    async function refresh() {
      if (loading || !confirmation.isConnected) return;
      loading = true;
      confirmation.textContent = 'Сотрудник сохранён. Обновляем список…';
      try {
        await reloadList(confirmation);
      } catch {
        if (confirmation.isConnected) {
          showErrorMessage(confirmation, 'Сотрудник сохранён. Не удалось обновить список.', {
            retryLabel: 'Обновить список',
            retryData: 'retryEmployeeList',
            onRetry: refresh,
          });
        }
      } finally {
        loading = false;
      }
    }
    await refresh();
  }

  async function saveEmployee(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('[type="submit"]');
    const draft = manager.editing;
    const stillEditing = () => form.isConnected && manager.current === 'employees' && manager.editing === draft;
    if (!draft || !stillEditing() || button.disabled || !form.reportValidity()) return;
    button.disabled = true;
    const input = Object.fromEntries(new FormData(form));
    input.privacy_confirmed_at = new Date().toISOString();
    const id = draft.id;
    let saved;
    try {
      const photo = form.querySelector('#photo')?.files[0];
      if (photo) {
        if (!['image/jpeg', 'image/png', 'image/webp'].includes(photo.type) || photo.size > 5 * 1024 * 1024)
          throw new Error('Загрузите JPG, PNG или WebP размером до 5 МБ.');
        const base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = reject;
          reader.readAsDataURL(photo);
        });
        input.photo_data = { type: photo.type, base64 };
      }

      if (!stillEditing()) return;
      saved = await api('/api/manager/employees' + (id ? '/' + id : ''), input, id ? 'PUT' : 'POST');
    } catch (error) {
      if (!stillEditing()) return;
      button.disabled = false;
      showErrorMessage(form.querySelector('#form-error'), error.message);
      return;
    }
    if (!stillEditing()) return;
    if (!id) {
      await openSavedList(form, saved);
      return;
    }
    manager.items = manager.items.map(item => item.id === saved.id ? saved : item);
    manager.editing = null;
    manager.viewing = saved;
    render();
  }
  return mountPersonnel;
}
