import { sectionAllowed, can, auth } from '../shared/session.js';
import { resources } from './resources.js';
import { manager } from './manager-state.js';
import { mobileMenuViewport, root, sectionMotion } from '../shared/cabinet-dom.js';
import { escapeHtml } from '../shared/html.js';
import { editorState } from '../objects/editor-state.js';
import { settingsState } from '../settings/settings-controller.js';
import {
  beginSidebarSelection,
  sectionExitDuration,
  sidebarItemBox,
  animateSectionEntry,
} from './section-motion.js';

const sidebarIcons = {
  workday: '<rect x="4" y="6" width="16" height="14" rx="2"/><path d="M8 4v4m8-4v4M4 10h16m-12 4h3"/>',
  resources: '<path d="m3 7 9-4 9 4-9 4-9-4Zm0 5 9 4 9-4M3 17l9 4 9-4"/>',
  objects: '<path d="M4 20h16m-14 0V9l6-4 6 4v11m-8 0v-5h4v5M9 11h.01M15 11h.01"/>',
  employees:
    '<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M18 15a5 5 0 0 1 3 5"/>',
  warehouse: '<path d="m3 10 9-6 9 6v10H3zM7 20v-7h10v7M7 16h10"/>',
  equipment: '<path d="M15 5a5 5 0 0 0-6 6L4 16a2.8 2.8 0 0 0 4 4l5-5a5 5 0 0 0 6-6l-3 3-4-4 3-3Z"/>',
  account: '<circle cx="12" cy="8" r="3"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  settings: '<path d="M5 6h14M5 12h14M5 18h14"/><path d="M9 4v4m6 2v4m-5 2v4"/>',
  logout: '<path d="M10 4H5v16h5m3-12 4 4-4 4m-5-4h12"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
};

export function sidebarIcon(name) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${sidebarIcons[name]}</svg>`;
}

export function nav() {
  const resourceKeys = ['objects', 'employees', 'warehouse'].filter(sectionAllowed);
  const item = (key, title = resources[key].title, id = '') =>
    `<button type="button" class="nav-item" data-section="${key}"${id ? ` id="${id}"` : ''}${key === manager.current ? ' aria-current="page"' : ''}>${sidebarIcon(key)}<span>${title}</span></button>`;
  const group = resourceKeys.length
    ? `<details class="sidebar-group"${resourceKeys.includes(manager.current) ? ' open' : ''}>
    <summary class="nav-item">${sidebarIcon('resources')}<span>Объекты и ресурсы</span><span class="sidebar-chevron">${sidebarIcon('chevron')}</span></summary>
    <div class="sidebar-subnav">${resourceKeys.map((key) => item(key)).join('')}</div>
  </details>`
    : '';
  return `<aside class="sidebar" id="cabinet-sidebar" aria-labelledby="sidebar-title"${mobileMenuViewport.matches ? ' inert' : ''}>
    <div class="sidebar-head"><span id="sidebar-title">Учёт работ</span><button type="button" class="menu-icon close-menu" id="close-menu" aria-label="Закрыть меню">${sidebarIcon('close')}</button></div>
    <nav aria-label="Основные разделы">${sectionAllowed('workday') ? item('workday') : ''}${group}${can('employee_cabinet') && auth.user.employee_id ? `<button class="nav-item" id="personal-day">${sidebarIcon('workday')}<span>Мой рабочий день</span></button>` : ''}</nav>
    <div class="sidebar-foot">
      <p class="sidebar-account"><span>${sidebarIcon('account')}</span><span>${escapeHtml(auth.user.login)}</span></p>
      ${sectionAllowed('settings') ? item('settings', 'Настройки', 'open-settings') : ''}
      <button type="button" class="nav-item" id="logout">${sidebarIcon('logout')}<span>Выйти</span></button>
    </div>
  </aside>`;
}

function setMobileMenu(open) {
  const sidebar = root.querySelector('#cabinet-sidebar');
  if (!sidebar) return;
  const trigger = root.querySelector('#open-menu');
  const content = root.querySelector('.content');
  const wasOpen = sidebar.classList.contains('open');
  const mobile = mobileMenuViewport.matches;
  const visible = mobile && open;
  const previousFocus = document.activeElement;
  sidebar.classList.toggle('open', visible);
  root.querySelector('#scrim').classList.toggle('visible', visible);
  trigger.setAttribute('aria-expanded', String(visible));
  sidebar.inert = mobile && !visible;
  content.inert = visible;

  if (visible) {
    sidebar.setAttribute('role', 'dialog');
    sidebar.setAttribute('aria-modal', 'true');
    sidebar.querySelector('#close-menu').focus();
  } else {
    sidebar.removeAttribute('role');
    sidebar.removeAttribute('aria-modal');
    if (mobile && (wasOpen || sidebar.contains(previousFocus))) trigger.focus();
    if (!mobile && wasOpen && (!sidebar.contains(previousFocus) || previousFocus.id === 'close-menu')) {
      const activeItem = sidebar.querySelector('[aria-current="page"]');
      const collapsedGroup = activeItem?.closest('details:not([open])');
      (collapsedGroup?.querySelector('summary') || activeItem || sidebar.querySelector('.nav-item'))?.focus();
    }
  }
}

function handleSidebarKey(event) {
  const sidebar = event.currentTarget;
  if (!sidebar.classList.contains('open')) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    setMobileMenu(false);
  }
  if (event.key === 'Tab') {
    const controls = Array.from(sidebar.querySelectorAll('button, summary')).filter(
      (control) => control.matches('summary') || !control.closest('details:not([open])'),
    );
    const first = controls[0];
    const last = controls.at(-1);
    if (
      (event.shiftKey && document.activeElement === first) ||
      (!event.shiftKey && document.activeElement === last)
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }
}

export function watchMobileMenu() {
  mobileMenuViewport.addEventListener('change', () => setMobileMenu(false));
}

export function createSidebar(load, render, endSession) {
  async function navigateSection(button, sidebar, shell) {
    const section = button.dataset.section;
    if (shell.inert || !sectionAllowed(section)) return;
    const previous = {
      current: manager.current,
      items: manager.items,
      editing: manager.editing,
      viewing: manager.viewing,
      objectEditBase: editorState.base,
      settingsSection: settingsState.section,
    };
    const sectionChanged = section !== manager.current;
    const sidebarScroll = sidebar.scrollTop;
    const groupWasOpen = sidebar.querySelector('.sidebar-group')?.open;
    const page = shell.querySelector('.content > .page');
    let selection;
    setMobileMenu(false);
    shell.inert = true;
    shell.setAttribute('aria-busy', 'true');
    manager.current = section;
    if (section === 'settings') settingsState.section = can('manage_access') ? 'access' : 'email';
    manager.editing = null;
    manager.viewing = null;

    let loaded = false;
    try {
      await load(false, async () => {
        if (!sectionChanged || manager.current !== section || !sectionMotion.matches || document.hidden || !page)
          return;
        selection = beginSidebarSelection(sidebar, button);
        const exit = page.animate(
          [
            { opacity: 1, transform: 'none' },
            { opacity: 0, transform: 'translateY(-8px)' },
          ],
          { duration: sectionExitDuration, easing: 'cubic-bezier(.4,0,1,1)', fill: 'forwards' },
        );
        const finishExit = () => exit.finish();
        sectionMotion.addEventListener('change', finishExit, { once: true });
        document.addEventListener('visibilitychange', finishExit, { once: true });
        await exit.finished.catch(() => {});
        sectionMotion.removeEventListener('change', finishExit);
        document.removeEventListener('visibilitychange', finishExit);
      });
      loaded = true;
    } catch (error) {
      if (sectionAllowed(previous.current)) {
        ({
          current: manager.current,
          items: manager.items,
          editing: manager.editing,
          viewing: manager.viewing,
          objectEditBase: editorState.base,
          settingsSection: settingsState.section,
        } = previous);
      } else {
        manager.items = [];
        editorState.base = null;
      }
      render(error.message);
    } finally {
      shell.inert = false;
      shell.removeAttribute('aria-busy');
    }

    const nextSidebar = root.querySelector('#cabinet-sidebar');
    if (!nextSidebar || nextSidebar === sidebar) return;
    const group = nextSidebar.querySelector('.sidebar-group');
    if (group && groupWasOpen) group.open = true;
    nextSidebar.scrollTop = sidebarScroll;
    const active = nextSidebar.querySelector('[aria-current="page"]');
    if (mobileMenuViewport.matches) root.querySelector('#open-menu')?.focus({ preventScroll: true });
    else active?.focus({ preventScroll: true });

    if (
      !loaded ||
      !sectionChanged ||
      active?.dataset.section !== section ||
      !sectionMotion.matches ||
      document.hidden
    ) {
      selection?.animation.cancel();
      return;
    }
    if (selection?.animation.playState === 'running' && !mobileMenuViewport.matches) {
      const target = sidebarItemBox(nextSidebar, active);
      const sameTrack = ['x', 'y', 'width', 'height'].every((key) => Math.abs(target[key] - selection.to[key]) < 2);
      if (sameTrack) nextSidebar.prepend(selection.marker);
      else selection.animation.cancel();
    }
    const nextPage = root.querySelector('.content > .page');
    if (nextPage && !nextPage.classList.contains('object-list-page')) animateSectionEntry(nextPage);
  }

  function bindSidebar() {
    root.querySelector('#personal-day')?.addEventListener('click', () => {
      location.hash = '#employee/reports';
    });
    const sidebar = root.querySelector('#cabinet-sidebar');
    const shell = sidebar.closest('.shell');
    sidebar.querySelectorAll('[data-section]').forEach((button) => {
      button.onclick = () => navigateSection(button, sidebar, shell);
    });
    sidebar.addEventListener('keydown', handleSidebarKey);
    root.querySelector('#open-menu').onclick = () => setMobileMenu(true);
    sidebar.querySelector('#close-menu').onclick = () => setMobileMenu(false);
    root.querySelector('#scrim').onclick = () => setMobileMenu(false);
    root.querySelector('#logout').onclick = endSession;
  }
  return bindSidebar;
}
