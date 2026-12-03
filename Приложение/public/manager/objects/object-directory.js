import { objectResultsUpdater, objectListResults } from './objects-list.js';
import { sectionMotion, root } from '../shared/cabinet-dom.js';
import { manager } from '../management/manager-state.js';
import { escapeHtml } from '../shared/html.js';
import { auth } from '../shared/session.js';
import { animateSectionEntry } from '../management/section-motion.js';

export const objectListState = { query: '', stage: '', order: 'recent', view: 'grid' };

export function bindObjectsList(bindRecordLinks) {
  const results = document.querySelector('#objects-results');
  if (!results) return;
  const replaceResults = objectResultsUpdater(results, sectionMotion);
  const update = (change) => {
    const result = objectListResults(manager.items, escapeHtml, {
      permissions: auth.user.permissions,
      state: objectListState,
    });
    replaceResults(result.html, change);
    document.querySelector('#objects-result-count').textContent = result.status;
    document
      .querySelectorAll('[data-objects-stage]')
      .forEach((button) =>
        button.setAttribute('aria-pressed', String(button.dataset.objectsStage === objectListState.stage)),
      );
    document
      .querySelectorAll('[data-objects-view]')
      .forEach((button) =>
        button.setAttribute('aria-pressed', String(button.dataset.objectsView === objectListState.view)),
      );
    bindRecordLinks();
  };
  results.addEventListener('click', (event) => {
    if (!event.target.closest('[data-objects-reset]')) return;
    objectListState.query = '';
    objectListState.stage = '';
    const search = document.querySelector('#objects-search');
    search.value = '';
    update('stage');
    document.querySelector('.objects-filters').scrollLeft = 0;
    search.focus();
  });
  document.querySelector('#objects-search').addEventListener('input', (event) => {
    objectListState.query = event.currentTarget.value;
    update();
  });
  document.querySelector('#objects-order').addEventListener('change', (event) => {
    objectListState.order = event.currentTarget.value;
    update('sort');
  });
  document.querySelectorAll('[data-objects-stage]').forEach(
    (button) =>
      (button.onclick = () => {
        if (objectListState.stage === button.dataset.objectsStage) return;
        objectListState.stage = button.dataset.objectsStage;
        update('stage');
      }),
  );
  document.querySelectorAll('[data-objects-view]').forEach(
    (button) =>
      (button.onclick = () => {
        objectListState.view = button.dataset.objectsView;
        update();
      }),
  );
}

export function enterObjectList(screenChanged) {
  const objectsListPage = root.querySelector('.object-list-page');
  if (objectsListPage && screenChanged && !manager.editing)
    queueMicrotask(() => {
      // Returning to a record restores scroll and focus synchronously after render.
      if (
        objectsListPage.isConnected &&
        !objectsListPage.contains(document.activeElement) &&
        sectionMotion.matches &&
        !document.hidden
      ) {
        animateSectionEntry(objectsListPage);
      }
    });
}
