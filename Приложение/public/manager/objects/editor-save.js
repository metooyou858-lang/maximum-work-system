import { editorState, objectInput, assigneesForObjectEditor } from './editor-state.js';
import { manager } from '../management/manager-state.js';
import { sameObjectValue, canEditObjectDraftField, rebaseContactNotes, rebaseDocumentAction } from './object-form.js';
import { api, auth, can } from '../shared/session.js';
import { showErrorMessage } from '../shared/status-message.js';
import { levelsForObjectEditor } from './editor-levels.js';

export function createObjectSave({ render, closeObjectEditor, changeDocumentAction, displayObjectEditor }) {
  async function saveObject(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (editorState.saving || editorState.closing || !form.reportValidity()) return;
    editorState.paymentImport?.stop();
    const modalEdit = Boolean(document.querySelector('#object-edit-dialog'));
    const input = objectInput(form);
    const contractFile = editorState.pendingContractFile;
    if (manager.editing.id) {
      for (const field of Object.keys(input))
        if (field !== 'version' && sameObjectValue(field, input[field], editorState.base?.[field]))
          delete input[field];
      if (!contractFile && Object.keys(input).every((field) => field === 'version')) {
        if (modalEdit && form.dataset.documentAction) changeDocumentAction(null, { discard: true });
        else if (modalEdit) closeObjectEditor(true);
        else {
          manager.viewing = editorState.base;
          manager.editing = null;
          render();
        }
        return;
      }
    }

    const button = form.querySelector('[type="submit"]');
    const buttonText = button.textContent;
    const enabledControls = modalEdit
      ? [
          ...document.querySelector('#object-edit-dialog').querySelectorAll('input, textarea, select, button'),
        ].filter((control) => !control.disabled)
      : [button];
    enabledControls.forEach((control) => {
      control.disabled = true;
    });
    if (modalEdit) {
      editorState.saving = true;
      form.setAttribute('aria-busy', 'true');
      button.textContent = 'Сохраняем…';
    }
    let contractUploaded = false;
    try {
      let uploadedObject = null;
      if (contractFile) {
        if (
          !['application/pdf', 'image/jpeg', 'image/png'].includes(contractFile.type) ||
          contractFile.size > 5 * 1024 * 1024
        )
          throw new Error('Выберите PDF, JPG или PNG размером до 5 МБ.');
        const data_base64 = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1]);
          reader.onerror = () => reject(new Error('Не удалось прочитать файл договора.'));
          reader.readAsDataURL(contractFile);
        });
        uploadedObject = await api(`/api/manager/objects/${manager.editing.id}/contract-file`, {
          version: Number(input.version),
          name: contractFile.name,
          mime: contractFile.type,
          data_base64,
        });
        contractUploaded = true;
        input.version = Number(uploadedObject.version);
        editorState.base = { ...uploadedObject };
        manager.editing = {
          ...manager.editing,
          version: uploadedObject.version,
          contract_attachment: uploadedObject.contract_attachment,
          contract_concluded: uploadedObject.contract_concluded,
        };
        manager.viewing = uploadedObject;
        editorState.dialog.refreshCard = true;
        form.querySelector('[name="version"]').value = uploadedObject.version;
        form.querySelector('#contract_file').value = '';
        editorState.pendingContractFile = null;
        const uploadStatus = form.querySelector('#contract-upload-status');
        if (uploadStatus)
          uploadStatus.textContent = `Файл «${uploadedObject.contract_attachment.name}» прикреплён. Сохраняем остальные изменения.`;
      }

      const isEdit = Boolean(manager.editing.id);
      const saved =
        uploadedObject &&
        Object.keys(input).every(
          (field) => field === 'version' || sameObjectValue(field, input[field], uploadedObject[field]),
        )
          ? uploadedObject
          : await api(
              `/api/manager/objects${isEdit ? `/${manager.editing.id}` : ''}`,
              input,
              isEdit ? 'PUT' : 'POST',
            );

      manager.items = isEdit
        ? manager.items.map((item) => (item.id === saved.id ? saved : item))
        : [saved, ...manager.items];
      if (modalEdit && form.dataset.documentAction) {
        editorState.saving = false;
        editorState.base = { ...saved };
        manager.viewing = saved;
        editorState.dialog.refreshCard = true;
        const messages = {
          edit: 'Изменения документа сохранены.',
          assign: 'Назначение сохранено.',
          add: 'Документ добавлен в комплект.',
          remove: 'Документ убран из комплекта.',
          empty: 'Решение сохранено.',
        };
        changeDocumentAction(null, { discard: true, message: messages[form.dataset.documentAction] });
      } else if (modalEdit) {
        editorState.saving = false;
        closeObjectEditor(true, saved);
      } else {
        manager.editing = null;
        manager.viewing = saved;
        render();
      }
    } catch (error) {
      editorState.saving = false;
      enabledControls.forEach((control) => {
        control.disabled = false;
      });
      form.removeAttribute('aria-busy');
      button.textContent = buttonText;
      if (contractUploaded) {
        const status = form.querySelector('#contract-upload-status');
        if (status)
          status.textContent =
            'Файл договора уже прикреплён. Остальные изменения пока не сохранены; исправьте ошибку и повторите сохранение.';
      }
      const target = document.querySelector('#form-error');
      const canRefresh = manager.editing?.id && [403, 409].includes(error.status);
      showErrorMessage(target, error.message, {
        retryLabel:
          canRefresh && (error.status === 403 ? 'Проверить права и обновить объект' : 'Загрузить свежую версию'),
        onRetry: refreshObjectConflict,
      });
      if (canRefresh) target.querySelector('button').id = 'refresh-object-conflict';
      if (modalEdit) target.focus();
    }
  }

  async function refreshObjectConflict() {
    const form = document.querySelector('#record-form');
    const original = editorState.base || {};
    try {
      auth.user = (await api('/api/auth/session', undefined, 'GET')).user;
      if (!form.isConnected || editorState.closing) return;
      const section = editorState.dialog.section;
      const [latest, levels, assignees] = await Promise.all([
        api(`/api/manager/objects/${manager.editing.id}`, undefined, 'GET'),
        levelsForObjectEditor(section, manager.editing, can, api),
        assigneesForObjectEditor(section, manager.editing),
      ]);
      if (!form.isConnected || editorState.closing) return;
      const draft = objectInput(form);
      const preserved = {};
      const conflicts = {};
      const documentAction = editorState.dialog.documentAction;
      if (documentAction) {
        const allowed = canEditObjectDraftField(auth.user.permissions, 'document_requirements', latest);
        const updated =
          allowed &&
          rebaseDocumentAction(
            documentAction,
            original.document_requirements,
            draft.document_requirements,
            latest.document_requirements,
          );
        editorState.base = { ...latest };
        manager.viewing = latest;
        editorState.dialog.refreshCard = true;
        if (!updated?.available) {
          editorState.dialog.documentAssignees = assignees;
          changeDocumentAction(null, {
            discard: true,
            message: 'Объект обновлён. Выбранное действие больше недоступно.',
          });
          return;
        }
        manager.editing = { ...latest, document_requirements: updated.rows };
        if (updated.conflict) manager.editing._conflicts = { document_requirements: latest.document_requirements };
        displayObjectEditor(section, levels, assignees);
        const status = document.querySelector('#form-error');
        status.textContent = updated.conflict
          ? 'Сверьте свою правку с сохранённым значением и подтвердите выбор.'
          : 'Загружена свежая версия. Проверьте документ перед сохранением.';
        status.focus();
        return;
      }
      const unavailableFile =
        editorState.pendingContractFile &&
        !canEditObjectDraftField(auth.user.permissions, 'contract_attachment', latest);
      if (unavailableFile) editorState.pendingContractFile = null;
      let unavailableDraft = false;
      let removedContact = false;
      for (const field of Object.keys(draft))
        if (field !== 'version' && !sameObjectValue(field, draft[field], original[field])) {
          if (!canEditObjectDraftField(auth.user.permissions, field, latest)) {
            unavailableDraft = true;
            continue;
          }
          if (field === 'contact_internal_notes') continue;
          preserved[field] = draft[field];
          if (
            !sameObjectValue(field, latest[field], original[field]) &&
            !sameObjectValue(field, draft[field], latest[field])
          )
            conflicts[field] = latest[field];
        }
      if (Object.hasOwn(draft, 'contact_internal_notes') && canEditObjectDraftField(auth.user.permissions, 'contact_internal_notes', latest)) {
        const update = rebaseContactNotes(
          original.contact_internal_notes,
          draft.contact_internal_notes,
          latest.contact_internal_notes,
          preserved.customer_contacts || latest.customer_contacts || [],
        );
        preserved.contact_internal_notes = update.notes;
        if (Object.keys(update.conflicts).length) conflicts.contact_internal_notes = update.conflicts;
        removedContact = update.removedContact;
      }
      editorState.base = { ...latest };
      manager.editing = { ...latest, ...preserved, _conflicts: conflicts };
      manager.viewing = latest;
      editorState.dialog.refreshCard = true;
      displayObjectEditor(section, levels, assignees);
      document.querySelector('.field-conflict')?.scrollIntoView({ block: 'center' });
      if (unavailableFile || unavailableDraft)
        document.querySelector('#form-error').textContent =
          `${unavailableFile ? 'Выбранный файл не загружен. ' : ''}${latest.closed_at ? 'Объект закрыт; изменения условий договора и документов не перенесены в форму.' : 'Правки полей, для которых больше нет прав, не перенесены в форму.'} Другие разрешённые правки сохранены. Показаны актуальные сохранённые сведения.`;
      if (removedContact) document.querySelector('#form-error').append(' Контакт с изменённой пометкой удалён. Правки остальных контактов перенесены в форму.');
    } catch (error) {
      if (!form.isConnected) return;
      const target = form.querySelector('#form-error');
      showErrorMessage(target, error.message, {
        retryLabel: 'Повторить обновление',
        onRetry: refreshObjectConflict,
      });
    }
  }
  return saveObject;
}
