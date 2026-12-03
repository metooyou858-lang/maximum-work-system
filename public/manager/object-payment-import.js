export const paymentFieldLabels = Object.freeze({
  customer_inn: 'ИНН',
  customer_kpp: 'КПП',
  customer_bank_name: 'Банк',
  customer_bank_bik: 'БИК',
  customer_bank_account: 'Расчётный счёт',
  customer_correspondent_account: 'Корреспондентский счёт',
});
export const paymentFields = Object.keys(paymentFieldLabels);

export function paymentDraftChanges(result, current, edited = new Set()) {
  const fill = {};
  const replace = {};
  if (result.multipleOrganizations) return { fill, replace };
  for (const key of paymentFields) {
    const value = result.values?.[key];
    if (typeof value !== 'string' || !value || result.ambiguous?.includes(key)) continue;
    const oldValue = current[key]?.trim();
    if (!oldValue && !edited.has(key)) fill[key] = value;
    else if (oldValue !== value) replace[key] = value;
  }
  return { fill, replace };
}

export const paymentImportMarkup = () => '<div class="object-payment-import object-edit-wide" data-payment-import>'
  + '<div class="payment-import-toolbar"><label class="payment-import-picker" data-payment-import-pick>'
  + '<span>Загрузить из файла</span><input type="file" id="payment-import-file" accept=".pdf,.doc,.docx,.jpg,.jpeg,.png,.webp" aria-describedby="payment-import-help"></label>'
  + '<span id="payment-import-help" class="field-note">или перетащите файл в любую часть окна</span>'
  + '<button type="button" data-payment-import-cancel hidden>Отменить распознавание</button></div>'
  + '<p class="field-note" data-payment-import-status role="status" hidden></p></div>';

export function bindPaymentImport(form, { endpoint, getToken }) {
  const dialog = form.closest('dialog');
  const panel = form.querySelector('[data-payment-import]');
  if (!dialog || !panel) return null;
  dialog.insertAdjacentHTML('beforeend', `<div class="payment-import-drop-preview" aria-hidden="true">
    <span class="payment-import-drop-icon"><svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
      <path d="M14 3H6v18h12V7l-4-4ZM14 3v5h4M12 11v6m-2-2 2 2 2-2"/>
    </svg></span>
    <strong>Отпустите файл</strong>
    <span class="payment-import-drop-formats">PDF, Word или фото</span>
  </div>`);
  const fileInput = panel.querySelector('#payment-import-file');
  const cancel = panel.querySelector('[data-payment-import-cancel]');
  const message = panel.querySelector('[data-payment-import-status]');
  let active;
  let replace = {};
  const input = key => form.elements.namedItem(key);
  const canApply = () => form.isConnected && dialog.open && form.getAttribute('aria-busy') !== 'true' && !dialog.classList.contains('is-closing');
  const show = (text, error = false) => {
    message.textContent = text;
    message.hidden = !text;
    message.classList.toggle('payment-import-error', error);
  };
  const setBusy = busy => {
    cancel.hidden = !busy;
  };
  const stop = () => {
    dialog.classList.remove('is-payment-dragging');
    if (!active) return;
    const request = active;
    active = null;
    request.controller.abort();
    setBusy(false);
    show('');
  };
  const label = (name, text) => {
    const node = document.createElement(name);
    node.textContent = text;
    return node;
  };
  const paintSuggestions = () => {
    form.querySelectorAll('.payment-import-suggestion').forEach(node => node.remove());
    for (const [key, proposed] of Object.entries(replace)) {
      const field = input(key);
      if (!field || field.value.trim() === proposed) continue;
      const item = document.createElement('div');
      item.className = 'payment-import-suggestion';
      const summary = document.createElement('div');
      const current = label('p', 'Сейчас · ' + (field.value.trim() || 'Пусто'));
      const value = label('p', 'Из файла · ' + proposed);
      summary.append(current, value);
      const apply = label('button', field.value.trim() ? 'Заменить' : 'Подставить');
      apply.type = 'button';
      apply.dataset.paymentImportReplace = key;
      apply.setAttribute('aria-label', 'Применить для поля «' + paymentFieldLabels[key] + '» значение из файла');
      item.append(summary, apply);
      field.after(item);
    }
  };
  const applyResult = (result, edited) => {
    const current = Object.fromEntries(paymentFields.map(key => [key, input(key)?.value ?? '']));
    const draft = paymentDraftChanges(result, current, edited);
    for (const [key, value] of Object.entries(draft.fill)) {
      const field = input(key);
      if (field && !field.disabled) field.value = value;
    }
    replace = draft.replace;
    paintSuggestions();
    if (result.multipleOrganizations) {
      show('В файле есть реквизиты нескольких организаций. Выберите отдельную карточку заказчика или заполните поля вручную.');
      return;
    }
    const count = paymentFields.filter(key => result.values?.[key]).length;
    const unclear = paymentFields.filter(key => result.ambiguous?.includes(key)).map(key => paymentFieldLabels[key]);
    if (!count && !unclear.length) {
      show('Реквизиты не удалось распознать. Попробуйте другой файл или заполните поля вручную.');
      return;
    }
    const found = count ? 'Найдено ' + count + ' из ' + paymentFields.length + '. ' : '';
    const warning = unclear.length ? 'Несколько вариантов — ' + unclear.join(', ') + '. ' : '';
    show(found + warning + (result.usedOcr ? 'Сверьте значения со сканом или фото.' : 'Сверьте значения с документом перед сохранением.'));
  };
  cancel.addEventListener('click', () => {
    stop();
    show('Распознавание отменено.');
    fileInput.focus();
  });
  form.addEventListener('input', event => {
    const key = event.target.name;
    if (active && Object.hasOwn(paymentFieldLabels, key)) active.edited.add(key);
    if (Object.hasOwn(replace, key)) paintSuggestions();
  });
  form.addEventListener('click', event => {
    const key = event.target.closest('[data-payment-import-replace]')?.dataset.paymentImportReplace;
    if (!canApply() || !Object.hasOwn(replace, key)) return;
    const field = input(key);
    if (!field || field.disabled) return;
    field.value = replace[key];
    delete replace[key];
    paintSuggestions();
    field.focus();
  });
  const importFile = async file => {
    if (!file || !canApply()) return;
    stop();
    replace = {};
    paintSuggestions();
    if (!file.size || file.size > 10 * 1024 ** 2) {
      show(!file.size ? 'Выберите непустой файл.' : 'Файл должен быть не больше 10 МиБ.', true);
      return;
    }
    const request = { controller: new AbortController(), edited: new Set() };
    active = request;
    setBusy(true);
    show('Распознаём реквизиты…');
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer ' + getToken() },
        body: file,
        signal: AbortSignal.any([request.controller.signal, AbortSignal.timeout(80_000)]),
      });
      const result = await response.json();
      if (active !== request || !canApply()) return;
      if (!response.ok) {
        show(result.error || 'Не удалось распознать реквизиты. Повторите попытку.', true);
        return;
      }
      applyResult(result, request.edited);
    } catch {
      if (active === request && canApply()) show('Не удалось распознать реквизиты. Повторите попытку или заполните поля вручную.', true);
    } finally {
      if (active === request) {
        active = null;
        setBusy(false);
      }
    }
  };
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    void importFile(file);
  });
  const fileDrag = event => event.dataTransfer?.types.includes('Files');
  const isOverDialog = event => {
    const { left, right, top, bottom } = dialog.getBoundingClientRect();
    return event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom;
  };
  const enterDrag = event => {
    if (!fileDrag(event)) return;
    event.preventDefault();
    const canDrop = canApply() && isOverDialog(event);
    event.dataTransfer.dropEffect = canDrop ? 'copy' : 'none';
    dialog.classList.toggle('is-payment-dragging', canDrop);
  };
  dialog.addEventListener('dragenter', enterDrag);
  dialog.addEventListener('dragover', enterDrag);
  dialog.addEventListener('dragleave', event => {
    if (!(event.relatedTarget instanceof Node && dialog.contains(event.relatedTarget))) {
      dialog.classList.remove('is-payment-dragging');
    }
  });
  dialog.addEventListener('drop', event => {
    const files = event.dataTransfer?.files;
    if (!fileDrag(event) && !files?.length) return;
    event.preventDefault();
    dialog.classList.remove('is-payment-dragging');
    if (!canApply() || !isOverDialog(event)) return;
    if (files?.length > 1) {
      show('Перетащите один файл с реквизитами.', true);
      return;
    }
    void importFile(files?.[0]);
  });
  return { stop };
}
