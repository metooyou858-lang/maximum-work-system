import { objectFieldGroups } from '../shared/access-policy.js';
import { can, api } from '../shared/session.js';
import { showErrorMessage } from '../shared/status-message.js';
import { root } from '../shared/cabinet-dom.js';
import { mountContactLevelSettings } from './contact-level-settings.js';
import { escapeHtml } from '../shared/html.js';

export const settingsState = {
  section: 'access',
  accessEmployeeId: null,
  emailFormOpen: false,
};

function updatePermissionDependencies(event) {
  const input = event.target;
  if (input.name !== 'permission') return;
  const form = event.currentTarget;
  const set = (key, value) => {
    const item = form.querySelector(`input[value="${key}"]`);
    if (item) item.checked = value;
  };
  const isObject = (key) =>
    [
      'create_objects',
      'edit_objects',
      'release_objects',
      'manage_object_stages',
      'view_work_reports',
      'view_object_history',
      'manage_supply_requests',
    ].includes(key) ||
    key.startsWith('view_object_') ||
    key.startsWith('edit_object_');
  if (input.checked && isObject(input.value)) set('view_objects', true);
  if (input.value === 'submit_object_documents' && input.checked) set('employee_cabinet', true);
  if (input.value === 'employee_cabinet' && !input.checked) set('submit_object_documents', false);
  for (const group of objectFieldGroups) {
    if (input.value === group.write && input.checked) set(group.read, true);
    if (input.value === group.read && !input.checked) set(group.write, false);
    if (group.requiresRead) {
      if (input.checked && (input.value === group.read || input.value === group.write)) set(group.requiresRead, true);
      if (!input.checked && input.value === group.requiresRead) {
        set(group.read, false);
        set(group.write, false);
      }
    }
  }
  if (input.value === 'view_objects' && !input.checked)
    for (const item of form.querySelectorAll('input[name="permission"]'))
      if (isObject(item.value)) item.checked = false;
}

export async function readSettings(route) {
  if (route && ['access', 'email', 'contact-levels'].includes(route.mode)) settingsState.section = route.mode;
  if (!can(settingsState.section === 'access' ? 'manage_access' : 'manage_settings'))
    settingsState.section = can('manage_access') ? 'access' : 'email';
  return {
    email: can('manage_settings') ? (await api('/api/manager/settings', undefined, 'GET')).email : null,
    access: can('manage_access') ? await api('/api/manager/settings/access', undefined, 'GET') : [],
  };
}

export function createSettings(load, render) {
  async function saveEmailSettings(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('[type="submit"]');
    button.disabled = true;
    const input = Object.fromEntries(new FormData(form));
    input.port = Number(input.port);
    input.secure = input.secure === 'on';
    try {
      await api('/api/manager/settings/email', input, 'PUT');
      settingsState.emailFormOpen = false;
      await load();
    } catch (error) {
      button.disabled = false;
      showErrorMessage(document.querySelector('#email-error'), error.message);
    }
  }

  async function saveAccessSettings(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    const permissions = [...form.querySelectorAll('input[name="permission"]:checked')].map((input) => input.value);
    try {
      await api(`/api/manager/settings/access/${settingsState.accessEmployeeId}`, { permissions }, 'PUT');
      await load();
    } catch (error) {
      button.disabled = false;
      showErrorMessage(document.querySelector('#access-error'), error.message);
    }
  }

  function mountSettings() {
    document.querySelector('#access-form')?.addEventListener('change', updatePermissionDependencies);
    document.querySelector('#email-form')?.addEventListener('submit', saveEmailSettings);
    document.querySelector('#add-email-service')?.addEventListener('click', () => {
      settingsState.emailFormOpen = true;
      render();
    });
    document.querySelector('#cancel-email-service')?.addEventListener('click', () => {
      settingsState.emailFormOpen = false;
      render();
    });
    document.querySelector('#access-form')?.addEventListener('submit', saveAccessSettings);
    document.querySelectorAll('[data-access-employee]').forEach(
      (button) =>
        (button.onclick = () => {
          settingsState.accessEmployeeId = Number(button.dataset.accessEmployee);
          render();
        }),
    );
    const settingsTabs = [...root.querySelectorAll('[data-settings-tab]')];
    function selectSettingsTab(button) {
      if (settingsState.section === button.dataset.settingsTab) return;
      settingsState.section = button.dataset.settingsTab;
      settingsState.emailFormOpen = false;
      render();
      document.getElementById(button.id)?.focus();
    }
    settingsTabs.forEach((button, index) => {
      button.onclick = () => selectSettingsTab(button);
      button.onkeydown = (event) => {
        const count = settingsTabs.length;
        const target = {
          ArrowRight: (index + 1) % count,
          ArrowLeft: (index + count - 1) % count,
          Home: 0,
          End: count - 1,
        }[event.key];
        if (target === undefined) return;
        event.preventDefault();
        selectSettingsTab(settingsTabs[target]);
      };
    });
    const contactLevelPanel = root.querySelector('#settings-contact-levels');
    if (contactLevelPanel && can('manage_settings')) mountContactLevelSettings(contactLevelPanel, api, escapeHtml);
  }
  return mountSettings;
}
