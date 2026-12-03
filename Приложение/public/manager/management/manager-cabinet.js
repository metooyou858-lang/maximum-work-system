import { manager } from './manager-state.js';
import { objectCard, createObjectCard, unmountObjectMaterials } from '../objects/object-card.js';
import { employeeDetails, employeeEditorForm, personnelList, createPersonnel, clearPhotoUrl } from './personnel.js';
import { warehousePage } from '../warehouse/warehouse-view.js';
import { warehouseState } from '../warehouse/warehouse-state.js';
import {
  canViewMaterials,
  can,
  auth,
  api,
  hasManagerAccess,
  sectionAllowed,
  firstSection,
} from '../shared/session.js';
import { systemSettings } from '../settings/settings-page.js';
import { settingsState, createSettings, readSettings } from '../settings/settings-controller.js';
import { workDayView, createWorkDay, workDay } from './workday.js';
import { objectsList } from '../objects/objects-list.js';
import { escapeHtml } from '../shared/html.js';
import { objectListState, enterObjectList, bindObjectsList } from '../objects/object-directory.js';
import { createObjectEditor, preserveObjectForm } from '../objects/editor-dialog.js';
import { createRecordNavigation } from './record-navigation.js';
import { createSidebar, nav, sidebarIcon } from './sidebar.js';
import { employee } from '../employee/workspace.js';
import { savedRoute, storeRoute } from './route.js';
import { editorState } from '../objects/editor-state.js';
import { linkedEquipmentRoute, mountWarehouseScreen } from '../warehouse/warehouse-screen.js';
import { root } from '../shared/cabinet-dom.js';
import { resources } from './resources.js';
import { resetObjectEntry } from '../objects/card-motion.js';

function sectionContent() {
  if (manager.viewing) return manager.current === 'objects' ? objectCard(manager.viewing) : employeeDetails();
  if (manager.editing && manager.current !== 'objects') return employeeEditorForm();
  if (manager.current === 'warehouse')
    return warehousePage({ initialView: warehouseState.view, canViewMaterials: canViewMaterials() });
  if (manager.current === 'settings') return systemSettings(manager.items, settingsState, can);
  if (manager.current === 'workday') return workDayView();
  if (manager.current === 'objects')
    return objectsList(manager.items, escapeHtml, { permissions: auth.user.permissions, state: objectListState });
  return personnelList();
}

export function createManagerCabinet(loadEmployee, noAccessView, endSession) {
  const showObjectEditor = createObjectEditor(load, render);
  const mountObjectCard = createObjectCard(render, showObjectEditor);
  const { bindRecordLinks, bindRecordNavigation } = createRecordNavigation(load, render, showObjectEditor);
  const bindSidebar = createSidebar(load, render, endSession);
  const mountWorkDay = createWorkDay(load);
  const mountPersonnel = createPersonnel(origin => load(false, undefined, origin), render);
  const mountSettings = createSettings(load, render);
  let renderedManagerScreen = '';
  let latestLoad = 0;

  async function load(restoreRoute = false, beforeRender, origin) {
    const request = ++latestLoad;
    const generation = employee.loadVersion;
    const sessionToken = auth.token;
    const stillHere = () => (!origin || origin.isConnected) && request === latestLoad &&
      sessionToken === auth.token && generation === employee.loadVersion;
    const session = await api('/api/auth/session', undefined, 'GET');
    if (!stillHere()) return;
    auth.user = session.user;
    if (!hasManagerAccess()) {
      if (can('employee_cabinet') && auth.user.employee_id) return loadEmployee();
      return noAccessView();
    }
    const saved = restoreRoute ? savedRoute() : null;
    const legacyEquipmentRoute = saved?.current === 'equipment' ? saved : null;
    const requested = legacyEquipmentRoute ? { current: 'warehouse', mode: 'equipment' } : saved;
    const route = requested && sectionAllowed(requested.current) ? requested : null;
    if (route) manager.current = route.current;
    if (!sectionAllowed(manager.current)) manager.current = firstSection();
    if (manager.current === 'warehouse') {
      if (!canViewMaterials()) warehouseState.view = 'equipment';
      else if (route)
        warehouseState.view = ['equipment', 'journal', 'reviews', 'supply'].includes(route.mode)
          ? route.mode
          : 'stock';
    }
    let nextItems;
    if (manager.current === 'settings') {
      nextItems = await readSettings(route);
    } else if (manager.current === 'warehouse') nextItems = [];
    else if (manager.current === 'workday')
      nextItems = await api(`/api/manager/work-day?date=${workDay.date}`, undefined, 'GET');
    else nextItems = await api(`/api/manager/${manager.current}`, undefined, 'GET');
    if (!stillHere()) return;
    manager.items = nextItems;
    manager.editing = null;
    manager.viewing = null;
    editorState.base = null;
    if (manager.current !== 'settings' && manager.current !== 'warehouse') {
      const record = route?.id ? manager.items.find((item) => String(item.id) === String(route.id)) : null;
      if ((route?.mode === 'view' || route?.mode === 'edit') && record) {
        const full = await api(`/api/manager/${manager.current}/${record.id}`, undefined, 'GET');
        if (!stillHere()) return;
        if (route.mode === 'edit' && manager.current !== 'objects') {
          manager.editing = { ...full };
          editorState.base = { ...full };
        } else manager.viewing = full;
      }
      if (route?.mode === 'create' && (manager.current !== 'objects' || can('create_objects')))
        manager.editing = {};
    }
    if (beforeRender) await beforeRender();
    if (stillHere()) render('', legacyEquipmentRoute);
  }

  function render(message = '', legacyEquipmentRoute = null) {
    employee.route = null;
    document.title = 'Кабинет управления · MAXIMUM';
    unmountObjectMaterials();
    preserveObjectForm();
    clearPhotoUrl();
    const linkedEquipment = linkedEquipmentRoute(legacyEquipmentRoute);
    const screen = JSON.stringify([
      manager.current,
      manager.viewing ? 'view' : manager.editing && manager.current !== 'objects' ? 'edit' : 'list',
      manager.viewing?.id ?? (manager.current !== 'objects' ? manager.editing?.id : null) ?? null,
      manager.current === 'settings' ? settingsState.section : null,
    ]);
    const screenChanged = screen !== renderedManagerScreen || !root.querySelector('.shell');
    renderedManagerScreen = screen;
    if (!linkedEquipment) storeRoute();
    root.innerHTML = `<div class="shell">${nav()}<div class="scrim" id="scrim" aria-hidden="true"></div><main class="content"><header class="mobile-head"><button type="button" class="menu-icon" id="open-menu" aria-label="Открыть меню" aria-controls="cabinet-sidebar" aria-expanded="false">${sidebarIcon('menu')}</button><span>${resources[manager.current].title}</span></header>${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ''}${sectionContent()}</main></div>`;
    if (screenChanged) window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    bindSidebar();
    bindRecordNavigation();
    if (manager.current === 'objects') {
      enterObjectList(screenChanged);
      bindObjectsList(bindRecordLinks);
      mountObjectCard();
      if (manager.editing) void showObjectEditor();
    }
    if (manager.current !== 'objects') resetObjectEntry();
    if (manager.current === 'employees') mountPersonnel();
    if (manager.current === 'warehouse') mountWarehouseScreen(legacyEquipmentRoute, linkedEquipment);
    if (manager.current === 'settings') mountSettings();
    if (manager.current === 'workday') mountWorkDay();
  }
  return { load, render };
}
