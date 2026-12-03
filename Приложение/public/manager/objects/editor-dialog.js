import { objectInput, editorState, assigneesForObjectEditor } from './editor-state.js';
import { sameObjectValue, canEditObjectDraftField, allowedDocumentAction } from './object-form.js';
import { manager } from '../management/manager-state.js';
import { createObjectSave } from './editor-save.js';
import { storeRoute } from '../management/route.js';
import { root } from '../shared/cabinet-dom.js';
import { levelsForObjectEditor } from './editor-levels.js';
import { can, api, auth, apiRoot } from '../shared/session.js';
import { showErrorMessage } from '../shared/status-message.js';
import { objectEditor } from './object-editor.js';
import { escapeHtml } from '../shared/html.js';
import { bindContactPhoneInput } from '../shared/phone.js';
import { bindObjectCollections } from './editor-collections.js';
import { bindPaymentImport } from './object-payment-import.js';
import { initializeObjectMap } from './object-map.js';

function objectEditorDirty() {
  const form = document.querySelector('[data-object-editor]');
  const mode = form?.dataset.documentAction;
  if (mode === 'remove') return false;
  if (mode === 'add') {
    const row = objectInput(form).document_requirements?.find((item) => item.id === form.dataset.requirementId);
    return !sameObjectValue('document_requirements', [row], [editorState.dialog.documentAction.initial]);
  }
  return Boolean(
    form &&
    (editorState.pendingContractFile ||
      Object.entries(objectInput(form)).some(
        ([field, value]) => field !== 'version' && !sameObjectValue(field, value, editorState.base?.[field]),
      )),
  );
}

function guardObjectEditorUnload(event) {
  if (editorState.saving || objectEditorDirty()) {
    event.preventDefault();
    event.returnValue = '';
  }
}

function objectDialogFrames(frame, ease) {
  return Array.from({ length: 33 }, (_, index) => ({ ...frame(ease(index / 32)), offset: index / 32 }));
}

function clearObjectDialogAnimations() {
  editorState.animations.forEach((animation) => animation.cancel());
  editorState.animations = [];
}

function animateObjectDialogOpen(dialog, origin) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const mobile = matchMedia('(max-width: 760px)').matches;
  const bounds = dialog.getBoundingClientRect();
  const x = !mobile && origin ? origin.x + origin.width / 2 - bounds.x - bounds.width / 2 : 0;
  const y = mobile ? 80 : origin ? origin.y + origin.height / 2 - bounds.y - bounds.height / 2 : 18;
  const scale = mobile ? 1 : origin ? 0.6 : 0.97;
  const backOut = (time) => {
    const remaining = time - 1;
    return 1 + remaining * remaining * (2.5 * remaining + 1.5);
  };
  editorState.animations.push(
    dialog.animate(
      objectDialogFrames(
        (progress) => ({
          opacity: Math.min(1, Math.max(0, progress)),
          transform: `translate3d(${x * (1 - progress)}px, ${y * (1 - progress)}px, 0) scale(${scale + (1 - scale) * progress})`,
        }),
        backOut,
      ),
      { duration: 450, easing: 'linear', fill: 'both' },
    ),
  );
  const fields = [
    ...dialog.querySelectorAll(
      '.object-edit-fields .control, .object-edit-fields .object-checkbox, .object-document-picker > button, [data-payment-import]',
    ),
  ].filter((field) => !field.closest('[hidden]'));
  const stagger = Math.min(30, 480 / Math.max(1, fields.length - 1));
  fields.forEach((field, index) => {
    editorState.animations.push(
      field.animate(
        objectDialogFrames(
          (progress) => ({ opacity: progress, transform: `translateY(${10 * (1 - progress)}px)` }),
          (time) => 1 - (1 - time) ** 4,
        ),
        { duration: 550, delay: 120 + index * stagger, easing: 'linear', fill: 'both' },
      ),
    );
  });
}

function confirmObjectDiscard(onDiscard, question) {
  const confirmation = document.querySelector('#object-discard-confirmation');
  confirmation.hidden = false;
  confirmation.setAttribute('role', 'alert');
  confirmation.querySelector('p').textContent = question;
  document.querySelector('#discard-object-edit').onclick = onDiscard;
  document.querySelector('#continue-object-edit').focus();
}

export function preserveObjectForm() {
  editorState.paymentImport?.stop();
  editorState.paymentImport = null;
  const objectForm = document.querySelector('[data-object-editor]');
  if (
    manager.current === 'objects' &&
    manager.editing &&
    objectForm?.dataset.recordId === String(manager.editing.id || '')
  ) {
    const draft = objectInput(objectForm);
    manager.editing = { ...manager.editing, ...draft };
  }
}

export function createObjectEditor(load, render) {
  const saveObject = createObjectSave({ render, closeObjectEditor, changeDocumentAction, displayObjectEditor });
  async function closeObjectEditor(discard = false, saved = null) {
    if (editorState.saving || editorState.closing) return;
    if (!discard && objectEditorDirty()) {
      confirmObjectDiscard(() => closeObjectEditor(true), 'Изменения не сохранены. Закрыть окно без сохранения?');
      return;
    }
    const state = editorState.dialog;
    const dialog = document.querySelector('#object-edit-dialog');
    editorState.paymentImport?.stop();
    editorState.paymentImport = null;
    editorState.closing = true;
    if (dialog) {
      const style = getComputedStyle(dialog);
      const transform = new DOMMatrixReadOnly(style.transform);
      const opacity = Number(style.opacity);
      const scale = Math.hypot(transform.a, transform.b);
      editorState.animations.forEach((animation) => animation.pause());
      dialog.classList.add('is-closing');
      dialog.classList.remove('is-open');
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        const mobile = matchMedia('(max-width: 760px)').matches;
        const endY = mobile ? 60 : 12;
        const endScale = mobile ? 1 : 0.98;
        const closing = dialog.animate(
          objectDialogFrames(
            (progress) => ({
              opacity: opacity * (1 - progress),
              transform: `translate3d(${transform.e * (1 - progress)}px, ${transform.f + (endY - transform.f) * progress}px, 0) scale(${scale + (endScale - scale) * progress})`,
            }),
            (time) => time ** 3,
          ),
          { duration: 220, easing: 'linear', fill: 'both' },
        );
        editorState.animations.push(closing);
        await closing.finished.catch(() => {});
      }
    }
    clearObjectDialogAnimations();
    dialog?.close();
    dialog?.remove();
    window.removeEventListener('beforeunload', guardObjectEditorUnload);
    if (state) {
      document.body.style.overflow = state.overflow;
      document.body.style.paddingRight = state.paddingRight;
    }
    editorState.dialog = null;
    editorState.closing = false;
    manager.editing = null;
    editorState.base = null;
    editorState.pendingContractFile = null;
    if (saved) manager.viewing = saved;
    if (saved || state?.refreshCard) {
      render();
      for (const [selector, open] of state?.disclosures || []) {
        const disclosure = document.querySelector(selector);
        if (disclosure) disclosure.open = open;
      }
    } else storeRoute();
    if (state && !(saved && state.creating)) window.scrollTo(state.scrollX, state.scrollY);
    const focus = state?.focus?.isConnected
      ? state.focus
      : document.querySelector(state?.creating && !saved ? '#create' : state?.triggerSelector || '#edit');
    if (focus) focus.focus({ preventScroll: true });
    else if (state?.section && !state.creating) {
      const heading =
        document.querySelector(
          state.section === 'handover' ? '#object-handover-title' : `#object-section-${state.section} h3`,
        ) || document.querySelector('.object-page h1');
      heading?.setAttribute('tabindex', '-1');
      heading?.focus({ preventScroll: true });
    } else if (saved && state?.creating) {
      const title = document.querySelector('.object-page h1');
      title?.setAttribute('tabindex', '-1');
      title?.focus({ preventScroll: true });
    }
  }

  async function showObjectEditor(section = editorState.dialog?.section || 'information') {
    if (!manager.editing || editorState.closing) return;
    root.querySelector('[data-contact-catalog-status]')?.remove();
    const record = manager.editing;
    const isHandover = section === 'handover';
    const trigger = isHandover
      ? root.querySelector('#edit-handover-documents')
      : section === 'contacts'
        ? root.querySelector('#edit-object-contacts')
        : null;
    const notice = document.createElement('div');
    if (trigger) {
      notice.dataset.contactCatalogStatus = '';
      notice.className = 'field-note';
      notice.setAttribute('role', 'status');
      notice.textContent = isHandover ? 'Загружаем список сотрудников…' : 'Загружаем уровни контактов…';
      trigger.parentElement.after(notice);
    }
    try {
      const [levels, assignees] = await Promise.all([
        levelsForObjectEditor(section, record, can, api),
        assigneesForObjectEditor(section, record),
      ]);
      if (manager.current !== 'objects' || record !== manager.editing || (trigger && !notice.isConnected)) return;
      notice.remove();
      displayObjectEditor(section, levels, assignees);
    } catch (error) {
      if (!notice.isConnected || record !== manager.editing) return;
      if (isHandover && error.status === 403 && !editorState.dialog) {
        try {
          await load(true);
          return;
        } catch (refreshError) {
          error = refreshError;
        }
      }
      notice.className = 'error';
      notice.setAttribute('role', 'alert');
      const errorText =
        'Не удалось загрузить ' + (isHandover ? 'список сотрудников' : 'уровни контактов') + '. ' + error.message;
      showErrorMessage(notice, errorText, {
        className: '',
        retryLabel: 'Повторить загрузку',
        onRetry: () => showObjectEditor(section),
      });
    }
  }

  function displayObjectEditor(section, contactLevels, documentAssignees) {
    if (editorState.closing) return;
    if (!editorState.dialog) {
      editorState.pendingContractFile = null;
      const creating = !manager.editing.id;
      const triggerSelector = creating
        ? '#create'
        : section === 'handover'
          ? '#edit-handover-documents'
          : `#edit-object-${section}`;
      const trigger = document.querySelector(triggerSelector);
      editorState.dialog = {
        creating,
        section,
        triggerSelector,
        focus: trigger,
        origin: document.activeElement === trigger ? trigger.getBoundingClientRect().toJSON() : null,
        scrollX: window.scrollX,
        scrollY: window.scrollY,
        overflow: document.body.style.overflow,
        paddingRight: document.body.style.paddingRight,
        disclosures: ['.object-openings'].map((selector) => [
          selector,
          Boolean(document.querySelector(selector)?.open),
        ]),
      };
      const scrollbar = window.innerWidth - document.documentElement.clientWidth;
      if (scrollbar > 0)
        document.body.style.paddingRight = `${parseFloat(getComputedStyle(document.body).paddingRight) + scrollbar}px`;
      document.body.style.overflow = 'hidden';
      window.addEventListener('beforeunload', guardObjectEditorUnload);
    }
    const replacing = Boolean(document.querySelector('#object-edit-dialog'));
    editorState.paymentImport?.stop();
    editorState.paymentImport = null;
    clearObjectDialogAnimations();
    document.querySelector('#object-edit-dialog')?.remove();
    editorState.dialog.documentAssignees = documentAssignees;
    root.insertAdjacentHTML(
      'beforeend',
      objectEditor(manager.editing, escapeHtml, {
        permissions: auth.user.permissions,
        section: editorState.dialog.section,
        contactLevels,
        documentAssignees,
        documentAction: editorState.dialog.documentAction,
      }),
    );
    const dialog = document.querySelector('#object-edit-dialog');
    document.querySelector('#close-object-editor').onclick = () => closeObjectEditor();
    document.querySelector('#cancel-bottom').onclick = () =>
      editorState.dialog.documentAction ? changeDocumentAction(null) : closeObjectEditor();
    document.querySelector('#continue-object-edit').onclick = () => {
      document.querySelector('#object-discard-confirmation').hidden = true;
      document.querySelector('#close-object-editor').focus();
    };
    document.querySelector('#discard-object-edit').onclick = () => closeObjectEditor(true);
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeObjectEditor();
    });
    dialog.addEventListener('keydown', (event) => {
      if (editorState.closing) event.preventDefault();
    });
    let backdropPressed = false;
    dialog.addEventListener('pointerdown', (event) => {
      backdropPressed = event.target === dialog;
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog && backdropPressed) closeObjectEditor();
      backdropPressed = false;
    });
    bindObjectEditor(contactLevels);
    if (replacing) dialog.classList.add('is-open');
    dialog.showModal();
    if (!replacing) {
      getComputedStyle(dialog, '::backdrop').opacity;
      dialog.classList.add('is-open');
      animateObjectDialogOpen(dialog, editorState.dialog.origin);
    }
    const initial =
      (section === 'handover' && !editorState.dialog.documentAction
        ? dialog.querySelector('[data-document-action="edit"]')
        : null) ||
      dialog.querySelector(
        'input:not([type="hidden"]):not([hidden]):not(#payment-import-file), select, textarea',
      ) ||
      dialog.querySelector('.object-edit-close');
    initial?.focus({ preventScroll: true });
    storeRoute();
  }

  function bindObjectEditor(contactLevels) {
    const form = document.querySelector('[data-object-editor]');
    if (!form) return;
    form.addEventListener('submit', saveObject);
    form.querySelectorAll('#contact_phone, [data-contact-field="phone"]').forEach(bindContactPhoneInput);
    bindObjectCollections(form, contactLevels, changeDocumentAction);
    const typeChoice = form.querySelector('#object-document-type');
    if (typeChoice) {
      const title = form.querySelector('[data-document-field="title"]');
      let customTitle = typeChoice.value === 'other' ? title.value : '';
      typeChoice.onchange = () => {
        if (!title.disabled) customTitle = title.value;
        title.disabled = typeChoice.value !== 'other';
        title.closest('[data-document-title]').hidden = title.disabled;
        title.value = title.disabled ? typeChoice.selectedOptions[0].textContent : customTitle;
        if (!title.disabled) title.focus();
      };
    }
    if (form.dataset.documentAction === 'assign') {
      const select = form.querySelector('[data-document-field="responsible_employee_id"]');
      const submit = form.querySelector('[type="submit"]');
      const assignLabel = submit.textContent;
      const update = () => {
        submit.disabled = Boolean(select.selectedOptions[0]?.disabled) || !objectEditorDirty();
        submit.textContent = select.value === '' && !submit.disabled ? 'Снять назначение' : assignLabel;
      };
      select.onchange = update;
      update();
    }
    if (form.dataset.objectSection === 'payment') {
      editorState.paymentImport = bindPaymentImport(form, {
        endpoint: `${apiRoot}/api/manager/objects/${encodeURIComponent(form.dataset.recordId)}/payment-import`,
        getToken: () => auth.token,
      });
    }
    if (!form.querySelector('#object-map')) return;
    const locationPanel = form.querySelector('#object-location');
    initializeObjectMap(api).catch(() => {
      if (!locationPanel.isConnected) return;
      const status = locationPanel.querySelector('#object-map-status');
      if (status) status.textContent = 'Карта недоступна. Адрес можно указать вручную.';
      locationPanel.querySelector('#object-map').hidden = true;
    });
  }

  function changeDocumentAction(action, { discard = false, message = '' } = {}) {
    if (editorState.saving || editorState.closing) return;
    if (!discard && objectEditorDirty()) {
      confirmObjectDiscard(
        () => changeDocumentAction(action, { discard: true }),
        'Изменения документа не сохранены. Продолжить без сохранения?',
      );
      return;
    }
    const previous = editorState.dialog.documentAction;
    if (
      action &&
      (!canEditObjectDraftField(auth.user.permissions, 'document_requirements', editorState.base) ||
        !allowedDocumentAction(action, editorState.base.document_requirements))
    )
      return;
    manager.editing = { ...editorState.base };
    editorState.dialog.documentAction = action;
    displayObjectEditor('handover', [], editorState.dialog.documentAssignees);
    const form = document.querySelector('[data-object-editor]');
    if (action?.mode === 'add')
      action.initial = objectInput(form).document_requirements.find((row) => row.id === action.id);
    if (!action && previous?.id) {
      const row = [...form.querySelectorAll('[data-requirement-id]')].find(
        (item) => item.dataset.requirementId === previous.id,
      );
      (
        row?.querySelector(`[data-document-action="${previous.mode}"]`) ||
        row?.querySelector('button') ||
        form.querySelector('[data-add-document-requirement]')
      )?.focus({ preventScroll: true });
    }
    if (message) {
      const status = form.querySelector('[data-document-operation-status]') || form.querySelector('#form-error');
      status.textContent = message;
    }
  }
  return showObjectEditor;
}
