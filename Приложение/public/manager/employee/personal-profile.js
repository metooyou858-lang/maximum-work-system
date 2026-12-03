import { auth, api } from '../shared/session.js';
import { employeeToday, employee } from './workspace.js';
import { normalizeContactPhone } from '../shared/phone.js';
import { profileDetailsPage } from './employee-cabinet.js';

export const profileSections = ['identity', 'contacts', 'sizes'];

export function profileDraftKey(section) {
  const key = 'maximum-work-profile-draft:' + auth.user.id;
  return section ? key + ':' + section : key;
}

export const pendingProfileSaves = new Map();

function profileChanges(form, initialValues) {
  return Object.fromEntries([...new FormData(form)].filter(([key, value]) => initialValues.get(key) !== value));
}

function clearProfileFieldError(field) {
  field.closest('label')?.querySelector('.ec-profile-field-error')?.remove();
  field.removeAttribute('aria-invalid');
  field.removeAttribute('aria-describedby');
}

function showProfileFieldError(field, text, focus = true) {
  clearProfileFieldError(field);
  const feedback = document.createElement('small');
  feedback.className = 'ec-profile-field-error';
  feedback.id = 'profile-' + field.name + '-error';
  feedback.textContent = text;
  field.after(feedback);
  field.setAttribute('aria-invalid', 'true');
  field.setAttribute('aria-describedby', feedback.id);
  if (focus) field.focus();
}

function profileFieldError(field) {
  const value = field.value.trim();
  if (field.name === 'full_name' && (!value || value.length > 200)) return 'Укажите ФИО длиной до 200 символов.';
  if (
    field.name === 'birth_date' &&
    (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      value < '0001-01-01' ||
      value > employeeToday() ||
      field.validity.badInput)
  ) {
    return 'Укажите дату рождения не позже сегодняшнего дня.';
  }
  if (field.name === 'callsign' && value.length > 40) return 'Введите позывной длиной до 40 символов.';
  if (field.name === 'phone') {
    try {
      if (normalizeContactPhone(value)) return '';
    } catch {
      /* Show a field-specific hint below. */
    }
    return 'Введите полный номер, например +7 (999) 123-45-67.';
  }
  if (field.name === 'email' && (!field.validity.valid || !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/u.test(value))) {
    return 'Введите адрес целиком, например name@example.ru.';
  }
  return field.tagName === 'SELECT' && !value ? 'Выберите размер из списка.' : '';
}

export function bindEmployeeProfileForm(form) {
  const editor = form.closest('details');
  const message = form.closest('.ec-profile-group').querySelector('[data-profile-message]');
  const birthday = form.elements.namedItem('birth_date');
  if (birthday) {
    birthday.min = '0001-01-01';
    birthday.max = employeeToday();
  }
  // A legacy value in an untouched field must not block a partial update.
  form.noValidate = true;
  const initialValues = new FormData(form);
  const key = profileDraftKey(form.dataset.employeeProfileForm);
  const stored = sessionStorage.getItem(key);
  if (stored) {
    try {
      const changes = JSON.parse(stored);
      for (const [field, value] of Object.entries(changes)) {
        if (form.elements.namedItem(field)) form.elements.namedItem(field).value = value;
      }
      const hasChanges = Object.keys(profileChanges(form, initialValues)).length > 0;
      editor.open = hasChanges;
      editor.toggleAttribute('data-has-draft', hasChanges);
      if (!hasChanges) sessionStorage.removeItem(key);
    } catch {
      sessionStorage.removeItem(key);
    }
  }
  const remember = (event) => {
    if (event.target.hasAttribute('aria-invalid')) clearProfileFieldError(event.target);
    message.textContent = '';
    const changes = profileChanges(form, initialValues);
    const hasChanges = Object.keys(changes).length > 0;
    editor.toggleAttribute('data-has-draft', hasChanges);
    if (hasChanges) sessionStorage.setItem(key, JSON.stringify(changes));
    else sessionStorage.removeItem(key);
  };
  form.addEventListener('input', remember);
  form.addEventListener('change', remember);
  form.querySelector('[data-profile-cancel]')?.addEventListener('click', () => {
    form.reset();
    for (const field of form.querySelectorAll('[aria-invalid]')) clearProfileFieldError(field);
    sessionStorage.removeItem(key);
    editor.removeAttribute('data-has-draft');
    message.textContent = '';
    editor.open = false;
    editor.querySelector('summary').focus({ preventScroll: true });
  });
  form.addEventListener('submit', (event) => saveEmployeeProfile(event, initialValues));
}

async function saveEmployeeProfile(event, initialValues) {
  event.preventDefault();
  const form = event.currentTarget;
  if (form.inert) return;
  const group = form.closest('.ec-profile-group');
  const message = group.querySelector('[data-profile-message]');
  const changes = profileChanges(form, initialValues);
  const section = form.dataset.employeeProfileForm;
  const key = profileDraftKey(section);
  if (!Object.keys(changes).length) {
    message.textContent = 'Изменений нет.';
    return;
  }
  message.textContent = '';
  for (const name of Object.keys(changes)) {
    const field = form.elements.namedItem(name);
    const invalid = profileFieldError(field);
    if (invalid) {
      showProfileFieldError(field, invalid);
      return;
    }
  }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  form.inert = true;
  message.textContent = 'Сохраняем изменения…';
  const request = api('/api/employee/profile', changes, 'PATCH');
  pendingProfileSaves.set(key, request);
  const shouldFocus = () => document.activeElement === document.body || group.contains(document.activeElement);
  try {
    const profile = await request;
    if (sessionStorage.getItem(key) === JSON.stringify(changes)) sessionStorage.removeItem(key);
    if (!form.isConnected) return;
    // Two PATCH responses may arrive out of order. Refresh only the section that saved.
    for (const name of Object.keys(changes)) employee.profile[name] = profile[name];
    const template = document.createElement('template');
    template.innerHTML = profileDetailsPage(employee.profile, section === 'sizes' ? 'equipment' : 'personal');
    const saved = template.content.querySelector(`[data-employee-profile-form="${section}"]`);
    const savedGroup = saved.closest('.ec-profile-group');
    const focus = shouldFocus();
    group.replaceWith(savedGroup);
    bindEmployeeProfileForm(saved);
    savedGroup.querySelector('[data-profile-message]').textContent = 'Изменения сохранены.';
    if (focus) saved.closest('details').querySelector('summary').focus({ preventScroll: true });
  } catch (error) {
    if (!form.isConnected) return;
    button.disabled = false;
    form.inert = false;
    form.closest('details').open = true;
    if (error.status === 409 && Object.hasOwn(changes, 'email')) {
      message.textContent = '';
      showProfileFieldError(form.elements.namedItem('email'), error.message, shouldFocus());
    } else {
      message.textContent = error.message;
      if (shouldFocus()) button.focus({ preventScroll: true });
    }
  } finally {
    if (pendingProfileSaves.get(key) === request) pendingProfileSaves.delete(key);
  }
}
