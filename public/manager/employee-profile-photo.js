const endpoint = '/api/employee/profile/photo';
const uploads = new Map();
const transferTimeout = 90000;

function dataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Не удалось прочитать фотографию.'));
    reader.readAsDataURL(blob);
  });
}

async function imageUrl(blob) {
  const url = await dataUrl(blob);
  const preview = new Image();
  preview.src = url;
  try { await preview.decode(); } catch { throw new Error('Не удалось открыть изображение. Выберите другую фотографию.'); }
  return url;
}

export function bindEmployeeProfilePhoto(container, {api, apiRoot, token}) {
  const box = container.matches('[data-profile-photo]') ? container : container.querySelector('[data-profile-photo]');
  if (!box || box.dataset.photoBound) return;
  box.dataset.photoBound = 'true';
  const image = box.querySelector('[data-photo-image]');
  const initials = box.querySelector('[data-photo-initials]');
  const action = box.querySelector('[data-photo-action]');
  const input = box.querySelector('[data-photo-input]');
  const message = box.querySelector('[data-photo-message]');
  let revision = 0;

  function showPhoto(url) {
    image.src = url;
    image.hidden = false;
    initials.hidden = true;
    action.textContent = 'Заменить фотографию';
  }

  async function loadPhoto() {
    const current = revision;
    const pending = uploads.get(token);
    if (pending) {
      input.disabled = true;
      try { await pending; } catch { /* Read the last successfully stored photo. */ }
      input.disabled = false;
    }
    if (!box.isConnected) return;
    try {
      const response = await fetch(apiRoot + endpoint, {
        headers:{Authorization:`Bearer ${token}`}, signal:AbortSignal.timeout(transferTimeout),
      });
      if (response.status === 204) return;
      if (!response.ok) throw new Error();
      const url = await imageUrl(await response.blob());
      if (box.isConnected && revision === current) showPhoto(url);
    } catch {
      if (box.isConnected && revision === current) message.textContent = 'Не удалось загрузить фотографию профиля.';
    }
  }

  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    if (!file) return;
    input.value = '';
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || !file.size || file.size > 5 * 1024 * 1024) {
      message.textContent = 'Выберите JPG, PNG или WebP размером до 5 МБ.';
      return;
    }
    input.disabled = true;
    message.textContent = 'Сохраняем фотографию…';
    let upload;
    try {
      const url = await imageUrl(file);
      if (!box.isConnected) return;
      upload = api(endpoint,{type:file.type,base64:url.slice(url.indexOf(',') + 1)},'PUT',transferTimeout);
      uploads.set(token,upload);
      await upload;
      if (!box.isConnected) return;
      revision += 1;
      showPhoto(url);
      message.textContent = 'Фотография сохранена.';
    } catch (error) {
      if (box.isConnected) message.textContent = error.message;
    } finally {
      if (upload && uploads.get(token) === upload) uploads.delete(token);
      input.disabled = false;
    }
  });
  void loadPhoto();
}
