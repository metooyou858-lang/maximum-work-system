import { resources } from './resources.js';
import { manager } from './manager-state.js';
import { warehouseState } from '../warehouse/warehouse-state.js';
import { editorState } from '../objects/editor-state.js';
import { settingsState } from '../settings/settings-controller.js';

export const routeKey = 'maximum-work-route';

export function savedRoute() {
  const settings = /^#settings\/(access|email|contact-levels)$/.exec(location.hash);
  if (settings) return { current: 'settings', mode: settings[1] };
  const warehouse = /^#warehouse\/(list|equipment|journal|reviews|supply)$/.exec(location.hash);
  if (warehouse) return { current: 'warehouse', mode: warehouse[1] };
  const hash = /^#(workday|objects|employees|equipment|warehouse)\/(list|view|edit|create)(?:\/(\d+))?$/.exec(
    location.hash,
  );
  if (hash)
    return {
      current: hash[1],
      mode: hash[2],
      id: hash[3] ? (hash[1] === 'equipment' ? hash[3] : Number(hash[3])) : null,
    };
  try {
    const route = JSON.parse(sessionStorage.getItem(routeKey));
    return route && resources[route.current] ? route : null;
  } catch {
    return null;
  }
}

export function storeRoute() {
  const record = manager.viewing || manager.editing;
  const mode =
    manager.current === 'warehouse'
      ? warehouseState.view === 'stock'
        ? 'list'
        : warehouseState.view
      : manager.viewing
        ? 'view'
        : manager.editing?.id
          ? 'edit'
          : manager.editing && !(manager.current === 'objects' && editorState.dialog?.creating)
            ? 'create'
            : 'list';
  const route = {
    current: manager.current,
    mode: manager.current === 'settings' ? settingsState.section : mode,
    id: record?.id || null,
  };
  sessionStorage.setItem(routeKey, JSON.stringify(route));
  const hash = `#${route.current}/${route.mode}${route.id ? `/${route.id}` : ''}`;
  if (location.hash !== hash) history.replaceState(null, '', hash);
}
