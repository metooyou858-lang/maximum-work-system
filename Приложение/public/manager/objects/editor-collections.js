import { editorState } from './editor-state.js';
import { contactInternalNote, objectContactEditorRow } from './object-editor.js';
import { escapeHtml } from '../shared/html.js';
import { bindContactPhoneInput } from '../shared/phone.js';
import { manager } from '../management/manager-state.js';
import { apiRoot, auth } from '../shared/session.js';

export function bindObjectCollections(form, contactLevels, changeDocumentAction) {
  form.addEventListener('click', (event) => {
    if (editorState.saving) return;
    const button = event.target.closest('button');
    if (!button) return;
    if (button.matches('[data-add-object-contact]')) {
      const id = crypto.randomUUID();
      const list = form.querySelector('#object-extra-contacts');
      list.insertAdjacentHTML(
        'beforeend',
        objectContactEditorRow(
          { id, position: '', name: '', phone: '', show_to_workers: false },
          id,
          escapeHtml,
          contactLevels,
          contactInternalNote(id, manager.editing, auth.user.permissions, escapeHtml, true),
        ),
      );
      const row = list.lastElementChild;
      bindContactPhoneInput(row.querySelector('[data-contact-field="phone"]'));
      row.querySelector('input')?.focus();
    } else if (button.matches('[data-remove-object-contact]')) {
      const row = button.closest('[data-object-contact-row]');
      const next = row.nextElementSibling || row.previousElementSibling;
      row.remove();
      (next?.querySelector('input') || form.querySelector('[data-add-object-contact]'))?.focus();
    } else if (button.matches('[data-add-document-requirement]')) {
      changeDocumentAction({ mode: 'add', id: crypto.randomUUID(), type: 'act' });
    } else if (button.matches('[data-remove-document-requirement]')) {
      changeDocumentAction({ mode: 'remove', id: form.dataset.requirementId });
    } else if (button.matches('[data-document-action]')) {
      changeDocumentAction({
        mode: button.dataset.documentAction,
        id: button.closest('[data-requirement-id]')?.dataset.requirementId,
      });
    }
  });
  const file = form.querySelector('#contract_file');
  if (file && editorState.pendingContractFile) {
    const status = form.querySelector('#contract-upload-status');
    if (status)
      status.textContent = `Выбран файл: ${editorState.pendingContractFile.name}. Он сохранён в вашем черновике.`;
    const concluded = form.querySelector('#contract_concluded');
    if (concluded) concluded.disabled = false;
  }
  file?.addEventListener('change', () => {
    const chosen = file.files[0];
    editorState.pendingContractFile = chosen || null;
    const error =
      chosen &&
      (!['application/pdf', 'image/jpeg', 'image/png'].includes(chosen.type) || chosen.size > 5 * 1024 * 1024)
        ? 'Выберите PDF, JPG или PNG размером до 5 МБ.'
        : '';
    file.setCustomValidity(error);
    const status = form.querySelector('#contract-upload-status');
    if (status)
      status.textContent =
        error || (chosen ? `Выбран файл: ${chosen.name}. Он будет прикреплён при сохранении.` : '');
    const concluded = form.querySelector('#contract_concluded');
    if (concluded) {
      concluded.checked = chosen ? false : Boolean(manager.editing.contract_concluded);
      concluded.disabled = Boolean(error) || (!chosen && !manager.editing.contract_attachment);
    }
  });
  bindContractDownloads(form);
}

export function bindContractDownloads(scope) {
  scope.querySelectorAll('[data-contract-download]').forEach((button) =>
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const object = manager.editing || manager.viewing;
        const response = await fetch(
          `${apiRoot}/api/manager/objects/${object.id}/contract-files/${button.dataset.fileId}`,
          { headers: { Authorization: `Bearer ${auth.token}` }, signal: AbortSignal.timeout(10000) },
        );
        if (!response.ok) {
          const result = await response.json().catch(() => ({}));
          throw new Error(result.error || 'Не удалось скачать договор.');
        }
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = object.contract_attachment?.name || 'Договор';
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (error) {
        const target = scope.querySelector('#form-error') || document.querySelector('#object-action-error');
        if (target) target.textContent = error.message;
      } finally {
        if (button.isConnected && !editorState.saving) button.disabled = false;
      }
    }),
  );
}
