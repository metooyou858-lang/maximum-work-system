const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const mimeByExtension = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
export const materialAccept = '.jpg,.jpeg,.png,.webp,.pdf,.doc,.docx,.xls,.xlsx,.mp4,.webm,.mov';
export const materialSize = size => !size ? '0 Б' : size >= 1024 ** 2 ? `${(size / 1024 ** 2).toLocaleString('ru-RU', { maximumFractionDigits: 1 })} МБ` : `${Math.max(1, Math.ceil(size / 1024))} КБ`;
export const materialMime = name => mimeByExtension[String(name).toLowerCase().split('.').at(-1)] || '';
export function materialUploadError(file) {
  const mime = materialMime(file.name);
  if (!mime) return 'Формат файла не поддерживается.';
  if (!file.size) return 'Выбран пустой файл.';
  if (file.name.length > 200) return 'Название файла длиннее 200 символов.';
  const maximum = mime.startsWith('image/') ? 10 : mime.startsWith('video/') ? 100 : 20;
  return file.size > maximum * 1024 ** 2 ? `Файл превышает допустимый размер: ${maximum} МБ.` : '';
}
export function encodeMaterialMetadata(value) {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''));
}
const icon = name => {
  const paths = {
    photo: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8" cy="9" r="1.5"/><path d="m3 15 5-5 4 4 3-3 6 6"/>',
    video: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3V9Z"/>',
    document: '<path d="M14 3H5v18h14V8l-5-5ZM14 3v6h5M8 13h8M8 17h6"/>',
    close: '<path d="m6 6 12 12M18 6 6 18"/>',
    back: '<path d="M19 12H5m7-7-7 7 7 7"/>',
    next: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
  };
  return `<svg class="material-icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.document}</svg>`;
};
const marker = item => `<span class="material-marker is-${escape(item.kind)}" aria-hidden="true">${icon(item.kind)}</span>`;
export function materialSummaryCapacity(width, narrow = false) {
  const tile = narrow ? 96 : 128; const gap = narrow ? 10 : 12;
  return Math.max(1, Math.min(12, Math.floor((Math.max(0, Number(width) || 0) + gap) / (tile + gap))));
}
export function materialSummary(data, writable, capacity = 8) {
  const shown = data.materials.slice(0, capacity);
  const entries = shown.map(item => {
    const label = item.kind === 'document' ? item.name : String(item.caption || '').trim() || item.name;
    return `<li><button type="button" data-open-material="${item.id}" class="material-summary-entry" data-tip="${escape(label)}" aria-label="Открыть: ${escape(label)}"><span class="material-thumb"${item.kind === 'photo' ? ` data-thumb="${item.id}"` : ''}>${marker(item)}</span><span class="material-summary-copy"><strong>${escape(label)}</strong></span></button></li>`;
  }).join('');
  return `<div class="materials-heading"><div class="object-section-title materials-section-title">${icon('photo')}<h2>Материалы объекта</h2><span class="materials-count" aria-label="Материалов: ${data.active_count}">${data.active_count}</span></div><div class="materials-actions">${writable ? `<button type="button" class="materials-add" data-add-materials aria-label="Добавить материалы">${icon('plus')}<span>Добавить</span></button>` : ''}<button type="button" data-all-materials>Все материалы</button></div></div>${shown.length ? `<ul class="materials-summary">${entries}</ul>` : '<p class="materials-empty">Материалы пока не добавлены</p>'}`;
}

export function mountObjectMaterials(panel, { objectId, getToken, api, canEdit, onSummaryReady }) {
  const path = `/api/manager/objects/${objectId}/materials`;
  let alive = true; let data = { materials: [], active_count: 0 }; let archived = [];
  let dialog; let trigger; let triggerSelector; let previewRequest; let previewUrl; let previewBlob; let previewId; let previewGeneration = 0;
  let downloadRequest; let uploadRequest; let pendingNavigation; let collectionScroll = 0; let thumbnailObserver;
  let background = null; let dialogRevision = 0;
  let closing = false; let dialogAnimations = [];
  let summaryCapacity = 0; let summaryReady = false;
  const thumbnails = new Map(); const thumbnailRequests = new Map();
  const mediaQuery = matchMedia('(max-width: 600px)');
  const summaryObserver = new ResizeObserver(updateSummaryCapacity);
  const state = { mode: 'collection', archive: false, selected: null, queue: [], uploading: false, stop: false, error: '', notice: '', caption: '', base: null, conflict: null, confirm: null, busy: false };
  const filePath = item => `/manager${path}/${item.id}/file`;
  const dirty = () => state.mode === 'caption' ? state.caption !== (state.base?.caption || '') : state.mode === 'upload' && state.queue.some(row => row.status !== 'done');
  const beforeUnload = event => { if (dialog?.open && (dirty() || state.uploading)) { event.preventDefault(); event.returnValue = ''; } };
  window.addEventListener('beforeunload', beforeUnload);
  const frames = (frame, ease) => Array.from({ length: 33 }, (_, index) => ({ ...frame(ease(index / 32)), offset: index / 32 }));
  function clearAnimations() { dialogAnimations.forEach(animation => animation.cancel()); dialogAnimations = []; }
  function animateOpen(source) {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const mobile = matchMedia('(max-width: 760px)').matches;
    const bounds = dialog.getBoundingClientRect(); const origin = source?.getBoundingClientRect();
    const x = !mobile && origin ? origin.x + origin.width / 2 - bounds.x - bounds.width / 2 : 0;
    const y = mobile ? 80 : origin ? origin.y + origin.height / 2 - bounds.y - bounds.height / 2 : 18;
    const scale = mobile ? 1 : origin ? .6 : .97;
    dialogAnimations.push(dialog.animate(frames(progress => ({ opacity: Math.min(1, Math.max(0, progress)), transform: `translate3d(${x * (1 - progress)}px, ${y * (1 - progress)}px, 0) scale(${scale + (1 - scale) * progress})` }), time => { const remaining = time - 1; return 1 + remaining * remaining * (2.5 * remaining + 1.5); }), { duration: 450, easing: 'linear', fill: 'both' }));
    dialog.querySelectorAll('.materials-dialog-body > *').forEach((field, index) => {
      dialogAnimations.push(field.animate(frames(progress => ({ opacity: progress, transform: `translateY(${10 * (1 - progress)}px)` }), time => 1 - (1 - time) ** 4), { duration: 550, delay: 120 + Math.min(index, 5) * 30, easing: 'linear', fill: 'both' }));
    });
  }
  function lockBackground() {
    if (background) return;
    background = { overflow: document.body.style.overflow, paddingRight: document.body.style.paddingRight, x: window.scrollX, y: window.scrollY };
    const scrollbar = window.innerWidth - document.documentElement.clientWidth;
    if (scrollbar > 0) document.body.style.paddingRight = `${parseFloat(getComputedStyle(document.body).paddingRight) + scrollbar}px`;
    document.body.style.overflow = 'hidden';
  }
  function restoreBackground() {
    if (!background) return;
    const saved = background; background = null;
    document.body.style.overflow = saved.overflow; document.body.style.paddingRight = saved.paddingRight;
    window.scrollTo(saved.x, saved.y);
  }
  function binary(item, progress, assign) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); assign?.(xhr); xhr.open('GET', filePath(item)); xhr.responseType = 'blob'; xhr.timeout = 180000;
      xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`);
      xhr.onprogress = event => progress?.(event.lengthComputable ? Math.round(event.loaded / event.total * 100) : null);
      xhr.onload = async () => {
        if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response);
        let message = 'Не удалось загрузить файл.'; try { message = JSON.parse(await xhr.response.text()).error || message; } catch { /* Keep a bounded user-facing fallback. */ }
        reject(Object.assign(new Error(message), { status: xhr.status }));
      };
      xhr.onerror = () => reject(new Error('Не удалось загрузить файл. Проверьте соединение и повторите.'));
      xhr.ontimeout = () => reject(new Error('Загрузка файла заняла более трёх минут. Повторите или скачайте его позже.'));
      xhr.onabort = () => reject(Object.assign(new Error('Загрузка остановлена.'), { aborted: true }));
      xhr.send();
    });
  }
  function releasePreview() {
    previewGeneration++; previewRequest?.abort(); previewRequest = null;
    const video = dialog?.querySelector('video'); if (video) { video.pause(); video.removeAttribute('src'); video.load(); }
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = null; previewBlob = null; previewId = null;
  }
  function paintSummary() {
    if (!alive) return;
    const firstPaint = !summaryReady;
    const style = getComputedStyle(panel);
    summaryCapacity = materialSummaryCapacity(panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), mediaQuery.matches);
    summaryReady = true;
    panel.innerHTML = materialSummary(data, canEdit(), summaryCapacity);
    const visibleIds = new Set([...panel.querySelectorAll('[data-thumb]')].map(node => node.dataset.thumb));
    for (const [id, url] of thumbnails) if (!visibleIds.has(id)) { URL.revokeObjectURL(url); thumbnails.delete(id); }
    for (const [id, request] of thumbnailRequests) if (!visibleIds.has(id)) { request.abort(); thumbnailRequests.delete(id); }
    thumbnailObserver?.disconnect();
    thumbnailObserver = new IntersectionObserver(entries => entries.filter(entry => entry.isIntersecting).forEach(entry => { thumbnailObserver.unobserve(entry.target); thumbnail(entry.target); }));
    panel.querySelectorAll('[data-thumb]').forEach(node => { if (thumbnails.has(node.dataset.thumb)) setThumbnail(node, thumbnails.get(node.dataset.thumb)); else thumbnailObserver.observe(node); });
    if (firstPaint) onSummaryReady?.(panel);
  }
  function updateSummaryCapacity() {
    if (!alive) return;
    const style = getComputedStyle(panel);
    const capacity = materialSummaryCapacity(panel.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), mediaQuery.matches);
    if (capacity === summaryCapacity) return;
    summaryCapacity = capacity;
    if (!summaryReady) return;
    const focused = panel.contains(document.activeElement) ? document.activeElement : null;
    const selector = focused?.dataset.openMaterial ? `[data-open-material="${focused.dataset.openMaterial}"]` : focused?.matches('[data-add-materials]') ? '[data-add-materials]' : '[data-all-materials]';
    paintSummary();
    if (focused) (panel.querySelector(selector) || panel.querySelector('[data-all-materials]'))?.focus({ preventScroll: true });
  }
  function setThumbnail(node, url) { const image = document.createElement('img'); image.src = url; image.alt = ''; image.loading = 'lazy'; image.onerror = () => { if (node.isConnected) node.textContent = 'Фото'; }; node.replaceChildren(image); }
  async function thumbnail(node) {
    const id = node.dataset.thumb; const item = data.materials.find(row => String(row.id) === id);
    if (!item || thumbnailRequests.has(id)) return;
    let owner;
    try {
      const blob = await binary(item, null, request => { owner = request; thumbnailRequests.set(id, request); });
      if (!alive || thumbnailRequests.get(id) !== owner) return;
      const current = panel.querySelector(`[data-thumb="${id}"]`);
      if (!current) return;
      const url = URL.createObjectURL(blob); thumbnails.set(id, url); setThumbnail(current, url);
    } catch { /* A summary marker remains useful if a thumbnail is unavailable. */ }
    finally { if (thumbnailRequests.get(id) === owner) thumbnailRequests.delete(id); }
  }
  async function refresh(includeArchive = false) {
    const active = await api(path, undefined, 'GET');
    if (!alive) return;
    data = active; if (includeArchive && canEdit()) archived = (await api(`${path}?archived=1`, undefined, 'GET')).materials;
    paintSummary();
  }
  function refreshCollection(includeArchive) {
    const revision = ++dialogRevision;
    // The cache may refresh after navigation, but that request no longer owns the dialog.
    refresh(includeArchive).then(() => {
      if (revision === dialogRevision) renderDialog();
    }).catch(error => {
      if (revision !== dialogRevision || !alive || !dialog?.open) return;
      state.error = error.message; renderDialog();
    });
  }
  const rows = () => state.archive ? archived : data.materials;
  function collection() {
    return `<div class="materials-toolbar"><div class="materials-tabs" aria-label="Список материалов"><button type="button" data-list="active" aria-pressed="${!state.archive}">Материалы <span>${data.active_count}</span></button>${canEdit() ? `<button type="button" data-list="archive" aria-pressed="${state.archive}">Архив <span>${data.archived_count || 0}</span></button>` : ''}</div>${canEdit() ? `<button type="button" class="primary materials-add" data-mode-upload>${icon('plus')}<span>Добавить</span></button>` : ''}</div>${rows().length ? `<ul class="materials-collection">${rows().map(item => `<li data-material-row="${item.id}">${marker(item)}<div class="material-collection-copy"><button type="button" class="material-name-button" data-open-material="${item.id}">${escape(item.name)}</button>${item.caption ? `<p class="material-full-caption">${escape(item.caption)}</p>` : ''}<div class="materials-row-actions"><button type="button" data-download="${item.id}">Скачать</button>${canEdit() ? `<button type="button" data-caption="${item.id}">Изменить пояснение</button><button type="button" data-${state.archive ? 'restore' : 'archive'}="${item.id}">${state.archive ? 'Восстановить' : 'В архив'}</button>` : ''}</div></div></li>`).join('')}</ul>` : `<p class="materials-empty">${state.archive ? 'В архиве пока нет материалов' : 'Материалы пока не добавлены'}</p>`}`;
  }
  function uploadView() {
    return `<p class="materials-limits">Фото JPEG, PNG, WebP — до 10 МБ. PDF, Word, Excel — до 20 МБ. Видео MP4, WebM, MOV — до 100 МБ. До 100 файлов и 1 ГиБ на объект, включая архив.</p><p class="material-meta materials-storage">Использовано ${data.used_slots || 0} из 100 мест · ${materialSize(data.used_bytes || 0)} из 1 ГиБ, включая архив.</p><label class="materials-file-label">Выберите файлы<input type="file" id="material-files" multiple accept="${materialAccept}"${state.uploading ? ' disabled' : ''}></label><ul class="material-upload-queue">${state.queue.map(row => `<li data-upload-row="${row.key}"><strong>${escape(row.file.name)}</strong><span class="material-meta">${materialSize(row.file.size)}</span><label for="caption-${row.key}">Пояснение к файлу <span class="optional">необязательно</span></label><textarea id="caption-${row.key}" data-queue-caption="${row.key}" maxlength="2000" rows="2"${state.uploading || row.original || row.status === 'done' ? ' disabled' : ''}>${escape(row.caption)}</textarea><div class="material-upload-state"><progress max="100" value="${row.progress}" aria-label="Загрузка: ${escape(row.file.name)}"></progress><span data-upload-status="${row.key}" role="status">${queueStatus(row)}</span></div>${row.error ? `<p class="error" role="alert">${escape(row.error)}</p>` : ''}<div class="materials-row-actions">${row.status === 'uploading' ? `<button type="button" data-cancel-upload="${row.key}">Остановить файл</button>` : row.status !== 'done' && !state.uploading ? `<button type="button" data-retry-upload="${row.key}">${row.status === 'queued' ? 'Загрузить этот файл' : 'Повторить загрузку'}</button><button type="button" data-remove-upload="${row.key}">Убрать из списка</button>` : ''}</div></li>`).join('')}</ul><div class="materials-footer-actions">${state.uploading ? '<button type="button" data-stop-queue>Остановить очередь</button>' : `<button type="button" class="primary" data-upload-all${!state.queue.some(row => row.status !== 'done') ? ' disabled' : ''}>${state.queue.some(row => ['error', 'cancelled'].includes(row.status)) ? 'Повторить несохранённые' : 'Загрузить файлы'}</button>`}<span role="status">Сохранено ${state.queue.filter(row => row.status === 'done').length} из ${state.queue.length}</span></div>`;
  }
  function queueStatus(row) { return row.status === 'uploading' ? `${row.progress}%` : row.status === 'done' && row.archived ? 'Сохранён в архиве' : ({ queued: 'Ожидает загрузки', done: 'Сохранён', error: 'Не подтверждено сохранение', cancelled: 'Запрос остановлен' }[row.status] || ''); }
  function detail() {
    const item = state.selected; const index = rows().findIndex(row => row.id === item.id);
    return `<div class="material-detail-header"><h3>${escape(item.name)}</h3></div>${item.kind !== 'document' ? '<div class="material-preview" id="material-preview"><p role="status">Загружаем файл…</p><progress max="100" value="0" aria-label="Загрузка просмотра"></progress><button type="button" data-cancel-preview>Остановить просмотр</button></div>' : '<p class="material-document-note">Документ можно скачать и открыть в подходящей программе.</p>'}${item.caption ? `<p class="material-full-caption">${escape(item.caption)}</p>` : ''}<div class="materials-footer-actions"><button type="button" data-previous${index <= 0 ? ' disabled' : ''} aria-label="Предыдущий материал">${icon('back')}<span>Назад</span></button><button type="button" data-next${index >= rows().length - 1 ? ' disabled' : ''} aria-label="Следующий материал"><span>Далее</span>${icon('next')}</button><button type="button" data-download="${item.id}">Скачать файл</button>${canEdit() ? `<button type="button" data-caption="${item.id}">Изменить пояснение</button>` : ''}</div>`;
  }
  function captionView() {
    return `<h3>${escape(state.base.name)}</h3><form id="material-caption-form"><label for="material-caption">Пояснение к файлу <span class="optional">необязательно</span></label><textarea id="material-caption" maxlength="2000" rows="5"${state.busy ? ' disabled' : ''}>${escape(state.caption)}</textarea>${state.conflict !== null ? `<div class="material-saved-caption"><p>Сейчас сохранено:</p><p class="material-full-caption">${escape(state.conflict || 'Без пояснения')}</p><p>Ваш текст остаётся в поле. Проверьте его перед сохранением.</p></div>` : ''}<div class="materials-footer-actions"><button class="primary" type="submit"${state.busy ? ' disabled' : ''}>${state.conflict !== null ? 'Сохранить моё пояснение' : 'Сохранить пояснение'}</button>${state.error && state.conflict === null ? '<button type="button" data-refresh-caption>Загрузить текущие сведения</button>' : ''}</div></form>`;
  }
  function renderDialog(focus = true) {
    if (!dialog?.open || !alive || closing) return;
    const titles = { collection: 'Материалы объекта', upload: 'Добавить материалы', detail: 'Просмотр материала', caption: 'Изменить пояснение' };
    dialog.classList.toggle('materials-media-dialog', state.mode === 'detail' && state.selected?.kind !== 'document');
    dialog.innerHTML = `<header class="object-edit-header materials-dialog-heading"><div><h2 id="materials-dialog-title" tabindex="-1">${titles[state.mode]}</h2>${state.mode !== 'collection' ? `<button type="button" class="materials-back" data-back>${icon('back')}<span>К материалам объекта</span></button>` : ''}</div><button type="button" class="object-edit-close" data-close data-tip="Закрыть материалы" aria-label="Закрыть материалы">${icon('close')}</button></header><div class="materials-dialog-body">${state.error ? `<p class="error" role="alert">${escape(state.error)}</p>` : ''}${state.notice ? `<p class="materials-notice" role="status">${escape(state.notice)}</p>` : ''}${state.mode === 'collection' ? collection() : state.mode === 'upload' ? uploadView() : state.mode === 'detail' ? detail() : captionView()}${state.confirm ? `<div class="materials-confirm" role="alert"><p>Переместить в архив «${escape(state.confirm.name)}»? Файл сохранится, и его можно будет восстановить.</p><button type="button" data-confirm-archive>В архив</button><button type="button" data-cancel-archive>Оставить</button></div>` : ''}${pendingNavigation ? '<div class="materials-confirm" role="alert"><p>Есть несохранённые материалы или пояснения. Остановить запросы и выйти? Уже сохранённые файлы останутся в объекте.</p><button type="button" data-continue>Продолжить</button><button type="button" data-discard>Не сохранять и выйти</button></div>' : ''}<p id="material-download-status" role="status"></p></div>`;
    if (state.mode === 'collection') dialog.querySelector('.materials-dialog-body').scrollTop = collectionScroll;
    if (focus) (dialog.querySelector(pendingNavigation ? '[data-continue]' : state.confirm ? '[data-cancel-archive]' : '#materials-dialog-title') || dialog.querySelector('#materials-dialog-title')).focus();
  }
  function navigate(mode) { dialogRevision++; releasePreview(); state.mode = mode; state.error = ''; state.notice = ''; state.confirm = null; state.conflict = null; renderDialog(); }
  function showBusyNotice() {
    const body = dialog?.querySelector('.materials-dialog-body'); if (!body) return;
    let notice = body.querySelector('[data-material-busy]');
    if (!notice) { notice = document.createElement('p'); notice.className = 'materials-notice'; notice.dataset.materialBusy = ''; notice.setAttribute('role', 'status'); body.prepend(notice); }
    notice.textContent = 'Дождитесь завершения сохранения.'; notice.scrollIntoView({ block: 'nearest' });
  }
  function guarded(action) { if (closing) return; if (state.busy) showBusyNotice(); else if (dirty() || state.uploading) { pendingNavigation = action; renderDialog(); } else action(); }
  async function close() {
    if (!dialog?.open || closing) return;
    closing = true;
    dialogRevision++;
    const target = dialog;
    const style = getComputedStyle(target); const transform = new DOMMatrixReadOnly(style.transform);
    const opacity = Number(style.opacity); const scale = Math.hypot(transform.a, transform.b);
    dialogAnimations.forEach(animation => animation.pause());
    target.classList.add('is-closing'); target.classList.remove('is-open');
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const mobile = matchMedia('(max-width: 760px)').matches; const endY = mobile ? 60 : 12; const endScale = mobile ? 1 : .98;
      const animation = target.animate(frames(progress => ({ opacity: opacity * (1 - progress), transform: `translate3d(${transform.e * (1 - progress)}px, ${transform.f + (endY - transform.f) * progress}px, 0) scale(${scale + (endScale - scale) * progress})` }), time => time ** 3), { duration: 220, easing: 'linear', fill: 'both' });
      dialogAnimations.push(animation); await animation.finished.catch(() => {});
    }
    if (!alive || dialog !== target) return;
    clearAnimations();
    releasePreview(); downloadRequest?.abort(); target.close(); target.remove(); dialog = null; closing = false;
    restoreBackground();
    const destination = trigger?.isConnected ? trigger : panel.querySelector(triggerSelector || '[data-all-materials]'); destination?.focus({ preventScroll: true });
    refresh().then(() => { if (alive && !dialog?.open && [destination, document.body].includes(document.activeElement)) (panel.querySelector(triggerSelector || '[data-all-materials]') || panel.querySelector('[data-all-materials]'))?.focus({ preventScroll: true }); }).catch(() => {});
  }
  function open(mode, source) {
    if (closing || !alive) return;
    dialogRevision++;
    trigger = source; triggerSelector = source?.dataset.openMaterial ? `[data-open-material="${source.dataset.openMaterial}"]` : source?.matches('[data-add-materials]') ? '[data-add-materials]' : '[data-all-materials]';
    if (!dialog) {
      lockBackground();
      dialog = document.createElement('dialog'); dialog.className = 'object-edit-dialog object-section-dialog materials-dialog'; dialog.setAttribute('aria-labelledby', 'materials-dialog-title'); document.body.appendChild(dialog);
      dialog.addEventListener('cancel', event => { event.preventDefault(); guarded(close); });
      dialog.addEventListener('click', click);
      dialog.addEventListener('input', event => { if (event.target.matches('[data-queue-caption]')) { const row = state.queue.find(row => row.key === event.target.dataset.queueCaption); if (row) row.caption = event.target.value; } if (event.target.id === 'material-caption') state.caption = event.target.value; });
      dialog.addEventListener('change', event => { if (event.target.id === 'material-files') { if (state.queue.length + event.target.files.length > 100) state.error = 'В одной очереди можно выбрать не более 100 файлов.'; else { state.error = ''; for (const file of event.target.files) state.queue.push({ key: crypto.randomUUID(), file, caption: '', status: 'queued', progress: 0, error: '', original: null }); } renderDialog(); dialog.querySelector('[data-queue-caption]:not(:disabled)')?.focus(); } });
      dialog.addEventListener('submit', event => { if (event.target.id === 'material-caption-form') { event.preventDefault(); saveCaption(); } });
      dialog.addEventListener('keydown', event => {
        if (closing) { event.preventDefault(); return; }
        if (event.key === 'Escape' && state.busy) { event.preventDefault(); guarded(close); return; }
        if (event.key === 'Tab') {
          const controls = [...dialog.querySelectorAll('button,input,textarea,select,a[href],video[controls],[tabindex]')].filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden');
          const first = controls[0]; const last = controls.at(-1); const focused = document.activeElement;
          if (!first || !controls.includes(focused) || (event.shiftKey ? focused === first : focused === last)) {
            event.preventDefault(); (event.shiftKey ? last : first)?.focus();
          }
          return;
        }
        if (state.mode === 'detail' && !event.target.closest('input,textarea,select,video') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); move(event.key === 'ArrowLeft' ? -1 : 1); }
      });
    }
    state.mode = mode; state.error = ''; state.notice = ''; pendingNavigation = null; renderDialog();
    if (!dialog.open) {
      dialog.showModal(); renderDialog(); dialog.classList.add('is-open'); animateOpen(source);
    }
  }
  async function select(id) {
    const item = rows().find(row => String(row.id) === String(id)); if (!item) return;
    if (state.mode === 'collection') collectionScroll = dialog?.querySelector('.materials-dialog-body')?.scrollTop || 0;
    state.selected = item; navigate('detail');
    if (item.kind === 'document') return;
    const generation = previewGeneration;
    try {
      const blob = await binary(item, percent => { const progress = dialog?.querySelector('#material-preview progress'); if (progress) { if (percent === null) progress.removeAttribute('value'); else progress.value = percent; } }, request => { previewRequest = request; });
      if (!alive || generation !== previewGeneration || !dialog?.open) return;
      previewBlob = blob; previewId = item.id; previewUrl = URL.createObjectURL(blob);
      const container = dialog.querySelector('#material-preview'); container.replaceChildren();
      const media = document.createElement(item.kind === 'video' ? 'video' : 'img'); media.src = previewUrl;
      if (item.kind === 'video') { media.controls = true; media.preload = 'metadata'; media.autoplay = false; }
      else media.alt = item.name;
      media.addEventListener('error', () => { const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = item.kind === 'video' ? 'Видео не воспроизводится в этом браузере. Скачайте файл для просмотра.' : 'Фото не удалось показать. Скачайте файл для просмотра.'; media.hidden = true; container.appendChild(message); });
      container.appendChild(media);
    } catch (error) { if (generation === previewGeneration && dialog?.open) { const target = dialog.querySelector('#material-preview'); if (target) target.textContent = error.aborted ? 'Просмотр остановлен. Файл можно скачать.' : error.message; } }
  }
  function move(delta) { const index = rows().findIndex(row => row.id === state.selected?.id); if (rows()[index + delta]) select(rows()[index + delta].id); }
  async function download(item) {
    const status = dialog?.querySelector('#material-download-status'); downloadRequest?.abort();
    try {
      const blob = previewId === item.id && previewBlob ? previewBlob : await binary(item, percent => { if (status?.isConnected) status.textContent = `Загружаем для скачивания${percent === null ? '…' : `: ${percent}%`}`; }, request => { downloadRequest = request; });
      if (!alive || !dialog?.open) return;
      const url = URL.createObjectURL(blob); const link = document.createElement('a'); link.href = url; link.download = item.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (status?.isConnected) status.textContent = 'Файл передан браузеру для сохранения.';
    } catch (error) { if (status?.isConnected) status.textContent = error.message; }
  }
  function uploadOne(row) {
    return new Promise((resolve, reject) => {
      const mime = materialMime(row.file.name); if (!mime) return reject(new Error('Формат файла не поддерживается.'));
      const validation = materialUploadError(row.file); if (validation) return reject(new Error(validation));
      const candidate = row.original || { name: row.file.name, mime, caption: row.caption, client_upload_id: row.key };
      const metadata = encodeMaterialMetadata(candidate); if (metadata.length > 12 * 1024) return reject(new Error('Сведения о файле слишком длинные. Уменьшите пояснение.'));
      row.original ||= candidate;
      const xhr = new XMLHttpRequest(); uploadRequest = xhr; xhr.open('POST', `/manager${path}`); xhr.timeout = 180000; xhr.responseType = 'json'; xhr.setRequestHeader('Authorization', `Bearer ${getToken()}`); xhr.setRequestHeader('Content-Type', 'application/octet-stream'); xhr.setRequestHeader('X-Material-Metadata', metadata);
      xhr.upload.onprogress = event => { row.progress = event.lengthComputable ? Math.min(99, Math.round(event.loaded / event.total * 100)) : 0; const container = dialog?.querySelector(`[data-upload-row="${row.key}"]`); const progress = container?.querySelector('progress'); if (progress) progress.value = row.progress; const status = container?.querySelector('[data-upload-status]'); if (status) status.textContent = `${row.progress}%`; };
      xhr.onload = () => xhr.status >= 200 && xhr.status < 300 && xhr.response?.id && xhr.response?.version ? resolve(xhr.response) : reject(Object.assign(new Error(xhr.response?.error || 'Сервер не подтвердил сохранение файла. Повторите загрузку для проверки результата.'), { status: xhr.status }));
      xhr.onerror = () => reject(new Error('Соединение прервалось. Проверьте список или повторите загрузку.'));
      xhr.ontimeout = () => reject(new Error('Сохранение не подтверждено за три минуты. Повторите загрузку для проверки результата.'));
      xhr.onabort = () => reject(Object.assign(new Error('Запрос остановлен. Файл мог уже сохраниться; повторная попытка проверит результат.'), { aborted: true }));
      xhr.send(row.file);
    });
  }
  async function upload(queue) {
    if (state.uploading) return;
    state.uploading = true; state.stop = false;
    try {
      for (const row of queue) {
        if (state.stop || !alive || !dialog?.open) break;
        row.status = 'uploading'; row.error = ''; row.progress = 0; renderDialog(false);
        dialog.querySelector(`[data-cancel-upload="${row.key}"]`)?.focus();
        try { const saved = await uploadOne(row); row.status = 'done'; row.archived = Boolean(saved.archived_at); row.progress = 100; await refresh().catch(() => { state.notice = 'Файл сохранён. Не удалось обновить список; откройте «Все материалы» для повторной проверки.'; }); }
        catch (error) { row.status = error.aborted ? 'cancelled' : 'error'; row.error = error.message; }
        finally { uploadRequest = null; }
      }
    } finally { state.uploading = false; if (alive && dialog?.open) renderDialog(); }
  }
  async function saveCaption() {
    if (state.busy) return; state.busy = true; state.error = ''; renderDialog();
    try {
      const saved = await api(`${path}/${state.base.id}`, { version: state.base.version, caption: state.caption }, 'PUT');
      data.materials = data.materials.map(item => item.id === saved.id ? saved : item); archived = archived.map(item => item.id === saved.id ? saved : item); paintSummary();
      let refreshed = true; await refresh(state.archive).catch(() => { refreshed = false; }); state.caption = ''; state.base = null; navigate('collection');
      if (!refreshed) state.notice = 'Пояснение сохранено. Не удалось обновить весь список; откройте его повторно.';
    }
    catch (error) { state.error = error.message; }
    finally { state.busy = false; dialog?.querySelector('[data-material-busy]')?.remove(); if (dialog?.open) renderDialog(); }
  }
  async function refreshCaption() {
    const revision = ++dialogRevision; const materialId = state.base.id;
    try {
      await refresh(true); if (revision !== dialogRevision || !alive || !dialog?.open) return;
      const latest = [...data.materials, ...archived].find(row => row.id === materialId);
      if (!latest) throw new Error('Материал больше недоступен. Ваше пояснение остаётся в форме.');
      state.base = latest; state.conflict = latest.caption; state.error = ''; renderDialog();
    } catch (error) { if (revision === dialogRevision && alive && dialog?.open) { state.error = error.message; renderDialog(); } }
  }
  async function archive(item, restore = false) {
    if (state.busy) return; state.busy = true;
    const revision = ++dialogRevision;
    try {
      const saved = await api(`${path}/${item.id}/${restore ? 'restore' : 'archive'}`, { version: item.version });
      data.materials = data.materials.filter(row => row.id !== saved.id); archived = archived.filter(row => row.id !== saved.id);
      if (saved.archived_at) archived.unshift(saved); else data.materials.unshift(saved);
      data.active_count = data.materials.length; paintSummary();
      let refreshed = true; await refresh(true).catch(() => { refreshed = false; });
      if (revision !== dialogRevision) return;
      state.confirm = null; state.notice = `${restore ? 'Материал восстановлен.' : 'Материал перемещён в архив. Файл сохранён.'}${!refreshed ? ' Обновите список для повторной проверки.' : ''}`; state.error = '';
    }
    catch (error) { if (revision === dialogRevision) state.error = error.message; await refresh(true).catch(() => {}); if (revision === dialogRevision) state.confirm = null; }
    finally {
      state.busy = false;
      dialog?.querySelector('[data-material-busy]')?.remove();
      if (revision === dialogRevision) renderDialog();
      // A newer editor may have opened while this mutation held the busy lock.
      else if (alive && dialog?.open) dialog.querySelectorAll('#material-caption-form :disabled').forEach(control => { control.disabled = false; });
    }
  }
  function click(event) {
    const button = event.target.closest('button'); if (!button || button.disabled || closing) return;
    const find = id => [...data.materials, ...archived].find(item => String(item.id) === String(id));
    if (button.matches('[data-close]')) guarded(close);
    else if (button.matches('[data-back]')) guarded(() => { const selected = state.selected?.id; state.queue = []; state.caption = ''; navigate('collection'); if (selected) dialog.querySelector(`[data-open-material="${selected}"]`)?.focus({ preventScroll: true }); });
    else if (button.matches('[data-continue]')) { pendingNavigation = null; renderDialog(); }
    else if (button.matches('[data-discard]')) { const action = pendingNavigation; pendingNavigation = null; state.stop = true; uploadRequest?.abort(); state.queue = []; state.caption = ''; action?.(); }
    else if (button.dataset.openMaterial) select(button.dataset.openMaterial);
    else if (button.dataset.download) download(find(button.dataset.download));
    else if (button.dataset.list) { state.archive = button.dataset.list === 'archive'; state.error = ''; refreshCollection(state.archive); }
    else if (button.matches('[data-mode-upload]')) navigate('upload');
    else if (button.dataset.caption) { state.base = { ...find(button.dataset.caption) }; state.caption = state.base.caption; navigate('caption'); }
    else if (button.dataset.archive) { state.confirm = find(button.dataset.archive); renderDialog(); }
    else if (button.dataset.restore) archive(find(button.dataset.restore), true);
    else if (button.matches('[data-confirm-archive]')) archive(state.confirm);
    else if (button.matches('[data-cancel-archive]')) { state.confirm = null; renderDialog(); }
    else if (button.matches('[data-previous]')) move(-1);
    else if (button.matches('[data-next]')) move(1);
    else if (button.matches('[data-cancel-preview]')) previewRequest?.abort();
    else if (button.matches('[data-refresh-caption]')) refreshCaption();
    else if (button.matches('[data-upload-all]')) upload(state.queue.filter(row => row.status !== 'done'));
    else if (button.dataset.retryUpload) upload(state.queue.filter(row => row.key === button.dataset.retryUpload));
    else if (button.dataset.cancelUpload) uploadRequest?.abort();
    else if (button.matches('[data-stop-queue]')) { state.stop = true; uploadRequest?.abort(); }
    else if (button.dataset.removeUpload) { state.queue = state.queue.filter(row => row.key !== button.dataset.removeUpload); renderDialog(); }
  }
  const panelClick = event => {
    const button = event.target.closest('button'); if (!button) return;
    if (button.matches('[data-add-materials]')) open('upload', button);
    else if (button.matches('[data-all-materials]')) { open('collection', button); refreshCollection(canEdit()); }
    else if (button.dataset.openMaterial) { state.archive = false; open('collection', button); select(button.dataset.openMaterial); }
    else if (button.matches('[data-retry-materials]')) load();
  };
  async function load() {
    try { await refresh(); }
    catch (error) { if (alive) panel.innerHTML = `<div class="object-section-title">${icon('photo')}<h2>Материалы объекта</h2></div><p class="error" role="alert">${escape(error.message)}</p><button type="button" data-retry-materials>Повторить</button>`; }
  }
  panel.addEventListener('click', panelClick); mediaQuery.addEventListener('change', updateSummaryCapacity); summaryObserver.observe(panel); load();
  return { destroy() {
    const wasOpen = Boolean(dialog?.open);
    alive = false; state.stop = true; clearAnimations(); uploadRequest?.abort(); releasePreview(); downloadRequest?.abort(); thumbnailObserver?.disconnect(); thumbnailRequests.forEach(request => request.abort()); thumbnails.forEach(url => URL.revokeObjectURL(url)); dialog?.close(); dialog?.remove(); dialog = null;
    restoreBackground();
    if (wasOpen) (trigger?.isConnected ? trigger : panel.querySelector(triggerSelector || '[data-all-materials]'))?.focus({ preventScroll: true });
    summaryObserver.disconnect(); panel.removeEventListener('click', panelClick); mediaQuery.removeEventListener('change', updateSummaryCapacity); window.removeEventListener('beforeunload', beforeUnload);
  } };
}
