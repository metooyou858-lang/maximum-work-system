import { root } from '../shared/cabinet-dom.js';
import { warehousePopupHeader, warehousePopup } from '../warehouse/warehouse-view.js';
import { loadObjectReportList } from './object-editor.js';
import { api, can } from '../shared/session.js';
import { escapeHtml } from '../shared/html.js';
import { bindReturns } from '../reports/report-revision.js';
import { showErrorMessage } from '../shared/status-message.js';

export function openObjectReports(object, trigger) {
  if (root.querySelector('dialog[open]')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'object-edit-dialog warehouse-dialog object-reports-dialog';
  dialog.setAttribute('aria-labelledby', 'object-reports-title');
  dialog.innerHTML =
    warehousePopupHeader('Отчёты сотрудников', object.official_name || object.name, 'object-reports-title') +
    '<div class="object-edit-fields warehouse-detail-body"></div>';
  const body = dialog.querySelector('.warehouse-detail-body');
  const popup = warehousePopup(dialog, {
    onDismiss: () =>
      popup.close(() => {
        dialog.remove();
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      }),
  });
  async function load() {
    dialog.querySelector('h2').focus({ preventScroll: true });
    body.innerHTML = '<p class="object-warehouse-empty" role="status">Загружаем отчёты…</p>';
    try {
      const html = await loadObjectReportList(object.id, api, escapeHtml, can('manage_assignments'));
      if (dialog.isConnected && !popup.closing) {
        body.innerHTML = html;
        bindReturns(body, { api, reload: load });
      }
    } catch (error) {
      if (!dialog.isConnected || popup.closing) return;
      showErrorMessage(body, error.message, {
        className: 'object-warehouse-empty',
        retryLabel: (!error.status || error.status >= 500) && 'Повторить загрузку',
        onRetry: load,
      });
    }
  }
  root.append(dialog);
  popup.open();
  void load();
}
