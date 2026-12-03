import { resetEmployeeSession } from '../employee/employee-screen.js';
import { unmountObjectMaterials } from '../objects/object-card.js';
import { root } from '../shared/cabinet-dom.js';
import { escapeHtml } from '../shared/html.js';
import { api, auth, can, hasManagerAccess } from '../shared/session.js';
import { profileDraftKey, profileSections } from '../employee/personal-profile.js';
import { showErrorMessage } from '../shared/status-message.js';
import { routeKey } from './route.js';

export function createAuthentication(loadEmployee, load) {
  function loginView(message = '') {
    document.title = 'Вход · MAXIMUM';
    resetEmployeeSession();
    unmountObjectMaterials();
    if (/^#activate=/.test(location.hash)) return activationView(message);
    root.innerHTML = `<main class="login cabinet-signin"><section aria-labelledby="signin-title">
    <header><p class="signin-brand">MAXIMUM <span>Учёт работ</span></p><h1 id="signin-title">Вход в кабинет</h1></header>
    ${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}
    <form id="login-form">
      <div class="control"><label for="login">Логин</label><input id="login" name="login" autocomplete="username" maxlength="64" required></div>
      <div class="control"><label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="current-password" aria-describedby="password-hint"><small id="password-hint" class="field-note">При временном входе без пароля оставьте поле пустым.</small></div>
      <button class="primary" type="submit">Войти</button>
    </form>
  </section></main>`;
    document.querySelector('#login-form').onsubmit = submitLogin;
  }

  function noAccessView() {
    root.innerHTML = `<main class="login"><section><h1>Доступ ещё не выдан</h1><p>Учётная запись активна. Сотрудник с правом управления доступом может открыть нужные разделы.</p><button class="primary" id="refresh-access">Проверить доступ</button><button id="logout">Выйти</button></section></main>`;
    document.querySelector('#refresh-access').onclick = restore;
    document.querySelector('#logout').onclick = logoutToLogin;
  }

  function passwordSetupView(message = '') {
    root.innerHTML = `<main class="login"><section><p class="eyebrow">MAXIMUM · первый вход</p><h1>Создайте пароль</h1><p>Для безопасности задайте постоянный пароль. Без этого открыть кабинет нельзя.</p><div id="password-setup-error">${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}</div><form id="password-setup-form"><div class="control"><label for="new-password">Новый пароль</label><input id="new-password" name="password" type="password" autocomplete="new-password" minlength="14" aria-describedby="new-password-hint" required><small id="new-password-hint" class="field-note">Не менее 14 символов.</small></div><div class="control"><label for="password-confirmation">Повторите пароль</label><input id="password-confirmation" name="password_confirmation" type="password" autocomplete="new-password" minlength="14" required></div><button class="primary" type="submit">Сохранить пароль и войти</button><button class="login-secondary" id="password-setup-logout" type="button">Вернуться ко входу</button></form></section></main>`;
    document.querySelector('#password-setup-form').onsubmit = submitPasswordSetup;
    document.querySelector('#password-setup-logout').onclick = logoutToLogin;
  }

  function activationView(message = '') {
    root.innerHTML = `<main class="login"><section><p class="eyebrow">MAXIMUM · приглашение</p><h1>Активируйте учётную запись</h1><p>Придумайте логин и пароль для входа в рабочий кабинет.</p>${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}<form id="activation-form"><div class="control"><label for="login">Логин</label><input id="login" name="login" autocomplete="username" maxlength="64" required></div><div class="control"><label for="password">Пароль</label><input id="password" name="password" type="password" autocomplete="new-password" minlength="14" required></div><button class="primary" type="submit">Активировать учётную запись</button></form></section></main>`;
    document.querySelector('#activation-form').onsubmit = submitActivation;
  }

  async function submitLogin(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const result = await api('/api/auth/login', Object.fromEntries(new FormData(form)));
      auth.token = result.token;
      auth.user = result.user;
      sessionStorage.setItem('maximum-work-token', auth.token);
      if (auth.user.password_change_required) passwordSetupView();
      else await openOwnCabinet();
    } catch (error) {
      auth.token = null;
      auth.user = null;
      sessionStorage.removeItem('maximum-work-token');
      loginView(error.message);
    }
  }

  function openOwnCabinet() {
    const personal = can('employee_cabinet') && auth.user.employee_id;
    if (personal && (location.hash.startsWith('#employee/') || !hasManagerAccess())) return loadEmployee();
    if (hasManagerAccess()) return load(true);
    noAccessView();
  }

  async function logoutToLogin() {
    if (auth.user) {
      sessionStorage.removeItem(profileDraftKey());
      for (const section of profileSections) sessionStorage.removeItem(profileDraftKey(section));
    }
    return endSession();
  }

  async function submitPasswordSetup(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('[type="submit"]');
    const error = document.querySelector('#password-setup-error');
    button.disabled = true;
    error.innerHTML = '';
    let passwordChanged = false;
    try {
      const result = await api('/api/auth/password', Object.fromEntries(new FormData(form)), 'PUT');
      passwordChanged = true;
      auth.token = result.token;
      auth.user = result.user;
      sessionStorage.setItem('maximum-work-token', auth.token);
      await openOwnCabinet();
    } catch (caught) {
      if (passwordChanged) {
        auth.token = null;
        auth.user = null;
        sessionStorage.removeItem('maximum-work-token');
        return loginView('Пароль сохранён. Войдите с новым паролем.');
      }
      button.disabled = false;
      showErrorMessage(error, caught.message);
    }
  }

  async function submitActivation(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button');
    button.disabled = true;
    const input = Object.fromEntries(new FormData(form));
    try {
      await api('/api/auth/activate', {
        ...input,
        token: decodeURIComponent(location.hash.slice('#activate='.length)),
      });
      history.replaceState(null, '', location.pathname);
      const result = await api('/api/auth/login', input);
      auth.token = result.token;
      auth.user = result.user;
      sessionStorage.setItem('maximum-work-token', auth.token);
      await openOwnCabinet();
    } catch (error) {
      button.disabled = false;
      activationView(error.message);
    }
  }

  async function restore() {
    if (!auth.token) return loginView();
    try {
      const session = await api('/api/auth/session', undefined, 'GET');
      auth.user = session.user;
      if (auth.user.password_change_required) passwordSetupView();
      else await openOwnCabinet();
    } catch {
      auth.token = null;
      sessionStorage.removeItem('maximum-work-token');
      loginView('Сеанс завершён. Войдите снова.');
    }
  }

  async function endSession() {
    try {
      await api('/api/auth/logout', {}, 'POST');
    } finally {
      auth.token = null;
      auth.user = null;
      sessionStorage.removeItem('maximum-work-token');
      sessionStorage.removeItem(routeKey);
      history.replaceState(null, '', location.pathname);
      loginView();
    }
  }
  return { loginView, noAccessView, logoutToLogin, endSession, restore };
}
