import { manager } from './manager-state.js';
import { api, firstSection } from '../shared/session.js';
import { editorState } from '../objects/editor-state.js';
import { root } from '../shared/cabinet-dom.js';

let objectListReturn = null;

export function createRecordNavigation(load, render, showObjectEditor) {
  function bindRecordLinks() {
    document.querySelectorAll('[data-record]').forEach((row) => {
      const open = async (event) => {
        if (row.tagName === 'A') {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
        }
        const section = manager.current;
        const rowIsCurrent = () => row.isConnected && !row.closest('[inert]') && manager.current === section;
        if (!rowIsCurrent() || row.getAttribute('aria-busy') === 'true') return;
        row.setAttribute('aria-busy', 'true');
        try {
          const record = await api(`/api/manager/${section}/${row.dataset.record}`, undefined, 'GET');
          if (!rowIsCurrent()) return;
          manager.viewing = record;
          manager.editing = null;
          if (manager.current === 'objects') {
            objectListReturn = { id: manager.viewing.id, scroll: window.scrollY };
            manager.items = manager.items.map((item) =>
              Number(item.id) === Number(manager.viewing.id) ? { ...item, is_new: false } : item,
            );
          }
          render();
        } catch (error) {
          if (!rowIsCurrent()) return;
          render(error.message);
          document.querySelector(`[data-record="${CSS.escape(row.dataset.record)}"]`)?.focus();
        }
      };
      row.onclick = open;
      if (row.tagName !== 'A')
        row.onkeydown = (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            open(event);
          }
        };
    });
  }

  function returnToList() {
    manager.editing = null;
    manager.viewing = null;
    render();
  }

  function bindRecordNavigation() {
    document.querySelector('#create')?.addEventListener('click', () => {
      manager.viewing = null;
      manager.editing = {};
      editorState.base = null;
      if (manager.current === 'objects') showObjectEditor();
      else render();
    });
    bindRecordLinks();
    document.querySelector('#back-list')?.addEventListener('click', async () => {
      if (manager.current === 'settings') {
        manager.current = firstSection();
        await load();
        return;
      }
      const previous =
        manager.current === 'objects' && String(manager.viewing?.id) === String(objectListReturn?.id)
          ? objectListReturn
          : null;
      returnToList();
      if (!previous) return;
      const link = root.querySelector(`[data-record="${CSS.escape(String(previous.id))}"]`);
      if (!link) return;
      window.scrollTo({ top: previous.scroll, left: 0, behavior: 'instant' });
      const bounds = link.getBoundingClientRect();
      link.focus({ preventScroll: bounds.bottom > 0 && bounds.top < window.innerHeight });
    });
    document.querySelector('#edit')?.addEventListener('click', () => {
      manager.editing = { ...manager.viewing };
      manager.viewing = null;
      render();
    });
    document.querySelector('#cancel')?.addEventListener('click', returnToList);
    document.querySelector('#cancel-bottom')?.addEventListener('click', returnToList);
  }
  return { bindRecordLinks, bindRecordNavigation };
}
