const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const types = {pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png'};

export function submissionControl(objectId, requirementId) {
  return `<div class="document-submission" data-document-submission="${escapeHtml(objectId)}" data-requirement-id="${escapeHtml(requirementId)}">
    <label>Подписанный документ <small>PDF, JPEG или PNG до 5 МБ</small>
      <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"></label>
    <button type="button" class="ec-secondary" disabled>Сдать</button>
    <p role="status"></p><p role="alert"></p>
  </div>`;
}

export function signedFileControl(file, { compact = false } = {}) {
  if (!file?.id) return '';
  const name = escapeHtml(file.name);
  return `<div class="signed-document-file"><button type="button" class="ec-secondary" data-signed-file="${escapeHtml(file.id)}"
    data-file-name="${name}" aria-label="Скачать ${name}">${compact ? 'Скачать' : 'Скачать ' + name}</button><p role="alert"></p></div>`;
}

function fileType(file) {
  const extension = file.name.split('.').pop().toLowerCase();
  return file.type || (Object.hasOwn(types,extension) ? types[extension] : '');
}

function fileError(file) {
  if (!file) return 'Выберите подписанный документ.';
  if (!file.size) return 'Файл пуст. Выберите другой документ.';
  if (file.size > 5 * 1024 * 1024) return 'Файл больше 5 МБ. Выберите файл меньшего размера.';
  if (!Object.values(types).includes(fileType(file))) return 'Выберите PDF, JPEG или PNG.';
  return '';
}

function readFile(file) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = reader.onabort = () => reject(new Error('Не удалось прочитать файл. Попробуйте выбрать его снова.'));
    reader.readAsDataURL(file);
  });
}

function bindSubmission(control, {api,onSubmitted}) {
  const input = control.querySelector('input');
  const button = control.querySelector('button');
  const error = control.querySelector('[role="alert"]');
  const status = control.querySelector('[role="status"]');
  input.onchange = () => {
    const file = input.files[0];
    const issue = fileError(file);
    button.disabled = Boolean(issue);
    error.textContent = file ? issue : '';
    status.textContent = file && !issue ? file.name : '';
  };
  button.onclick = async () => {
    if (input.disabled) return;
    const file = input.files[0];
    error.textContent = fileError(file);
    if (error.textContent) return;
    input.disabled = button.disabled = true;
    status.textContent = 'Отправляем ' + file.name + '…';
    const {documentSubmission,requirementId} = control.dataset;
    let saved;
    try {
      const data_base64 = await readFile(file);
      saved = await api('/api/employee/document-tasks/'+encodeURIComponent(documentSubmission)+'/'+encodeURIComponent(requirementId)+'/complete',
        {name:file.name,mime:fileType(file),data_base64},'POST',60000);
    } catch (cause) {
      status.textContent = '';
      error.textContent = cause.message || 'Не удалось сдать документ. Попробуйте ещё раз.';
      input.disabled = button.disabled = false;
      return;
    }
    status.textContent = 'Документ сдан. ' + file.name;
    try { await onSubmitted?.(saved,control); }
    catch { error.textContent = 'Обновите страницу, чтобы увидеть сохранённый файл.'; }
  };
}

function bindDownload(button, {apiRoot,getToken}) {
  button.onclick = async () => {
    if (button.disabled) return;
    const error = button.parentElement.querySelector('[role="alert"]');
    error.textContent = '';
    button.disabled = true;
    try {
      const token = getToken();
      const response = await fetch(apiRoot+'/api/object-document-files/'+encodeURIComponent(button.dataset.signedFile),
        {headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(60000)});
      if (!response.ok) {
        const cause = await response.json().catch(()=>null);
        throw new Error(cause?.error || 'Не удалось скачать файл. Попробуйте ещё раз.');
      }
      const blob = await response.blob();
      if (getToken() !== token || !button.isConnected) return;
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = button.dataset.fileName;
        link.click();
      } finally { setTimeout(()=>URL.revokeObjectURL(url),60000); }
    } catch (cause) {
      error.textContent = cause instanceof TypeError || cause.name === 'TimeoutError'
        ? 'Не удалось скачать файл. Проверьте соединение и повторите попытку.' : cause.message;
    } finally { button.disabled = false; }
  };
}

export function bindDocumentSubmissions(container, options) {
  for (const control of container.querySelectorAll('[data-document-submission]')) bindSubmission(control,options);
  for (const button of container.querySelectorAll('[data-signed-file]')) bindDownload(button,options);
}
