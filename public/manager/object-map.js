let mapsPromise;
function loadMaps(scriptUrl) {
  if (window.ymaps3) return Promise.resolve();
  if (!mapsPromise) mapsPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = scriptUrl;
    script.onload = resolve;
    script.onerror = () => { mapsPromise = null; script.remove(); reject(new Error('Не удалось загрузить Яндекс Карты.')); };
    document.head.appendChild(script);
  });
  return mapsPromise;
}

export async function initializeObjectMap(api) {
  const root = document.querySelector('#object-map');
  if (!root) return;
  const form = root.closest('form');
  const field = selector => form.querySelector(selector);
  const status = field('#object-map-status');
  const latitude = field('#latitude'); const longitude = field('#longitude');
  const confirmed = field('#address-confirmed'); const radius = field('#radius');
  const address = field('#address'); const suggestions = field('#address-suggestions');
  address.addEventListener('input', () => {
    confirmed.value = '';
    const point = field('#object-point');
    const hasCoordinates = [latitude.value, longitude.value].every(value => value !== '' && Number.isFinite(Number(value)));
    if (point) point.textContent = hasCoordinates ? `${Number(latitude.value).toFixed(6)}, ${Number(longitude.value).toFixed(6)} · место не подтверждено` : 'Не указана';
  });
  status.textContent = 'Подключаем карту…';
  const config = await api('/api/manager/map-config', undefined, 'GET');
  if (!config.enabled) throw new Error('Ключ Яндекс Карт не настроен на сервере.');
  if (!root.isConnected) return;
  await loadMaps(config.scriptUrl);
  await window.ymaps3.ready;
  if (!root.isConnected) return;
  const hasPoint = latitude.value !== '' && longitude.value !== '';
  const map = new window.ymaps3.YMap(root, { location: { center: hasPoint ? [Number(longitude.value), Number(latitude.value)] : [135.0721, 48.4827], zoom: hasPoint ? 16 : 11 } });
  map.addChild(new window.ymaps3.YMapDefaultSchemeLayer({}));
  map.addChild(new window.ymaps3.YMapDefaultFeaturesLayer({ zIndex: 1800 }));
  let marker; let radiusFeature; let timer; let requestId = 0;
  const closeSuggestions = () => { suggestions.replaceChildren(); suggestions.hidden = true; };
  const updateRadius = coordinates => {
    const meters = Number(radius.value);
    if (!Number.isFinite(meters) || meters < 10 || meters > 5000) {
      if (radiusFeature) map.removeChild(radiusFeature);
      radiusFeature = null; return;
    }
    const angular = meters / 6378137; const latitudeRad = coordinates[1] * Math.PI / 180; const longitudeRad = coordinates[0] * Math.PI / 180;
    const points = Array.from({ length: 129 }, (_, index) => {
      const bearing = index * 2 * Math.PI / 128;
      const pointLatitude = Math.asin(Math.sin(latitudeRad) * Math.cos(angular) + Math.cos(latitudeRad) * Math.sin(angular) * Math.cos(bearing));
      const pointLongitude = longitudeRad + Math.atan2(Math.sin(bearing) * Math.sin(angular) * Math.cos(latitudeRad), Math.cos(angular) - Math.sin(latitudeRad) * Math.sin(pointLatitude));
      return [pointLongitude * 180 / Math.PI, pointLatitude * 180 / Math.PI];
    });
    const geometry = { type: 'Polygon', coordinates: [points] };
    if (radiusFeature) radiusFeature.update({ geometry });
    else {
      radiusFeature = new window.ymaps3.YMapFeature({ geometry, style: { simplificationRate: 0, fill: 'rgba(28, 117, 188, 0.14)', stroke: [{ color: '#1c75bc', width: 2 }] } });
      map.addChild(radiusFeature);
    }
  };
  const setPoint = (coordinates, verified = false) => {
    longitude.value = coordinates[0]; latitude.value = coordinates[1]; confirmed.value = verified ? 'true' : '';
    field('#object-point').textContent = `${Number(coordinates[1]).toFixed(6)}, ${Number(coordinates[0]).toFixed(6)}${verified ? ' · место подтверждено' : ' · место не подтверждено'}`;
    if (marker) map.removeChild(marker);
    const pin = document.createElement('div'); pin.className = 'map-pin';
    marker = new window.ymaps3.YMapMarker({ coordinates }, pin); map.addChild(marker); updateRadius(coordinates);
    status.textContent = verified ? 'Место найдено. Сохраните карточку.' : 'Точку можно сохранить. Для геоотметок выберите найденное место.';
  };
  if (hasPoint) setPoint([Number(longitude.value), Number(latitude.value)], confirmed.value === 'true');
  else status.textContent = 'Найдите место по названию или поставьте точку на карте.';
  radius.addEventListener('change', () => { if (latitude.value !== '' && longitude.value !== '') updateRadius([Number(longitude.value), Number(latitude.value)]); });
  const search = async query => {
    const id = ++requestId; status.textContent = 'Ищем места через Яндекс…';
    try {
      const results = await api(`/api/manager/geocode?q=${encodeURIComponent(query)}`, undefined, 'GET');
      if (id !== requestId || !root.isConnected) return;
      closeSuggestions();
      results.slice(0, 5).forEach(result => {
        const option = document.createElement('button'); option.type = 'button'; option.className = 'address-suggestion'; option.setAttribute('role', 'option'); option.textContent = result.address;
        option.onclick = () => {
          ++requestId; clearTimeout(timer); address.value = result.address; closeSuggestions();
          const coordinates = [Number(result.longitude), Number(result.latitude)];
          map.update({ location: { center: coordinates, zoom: 16, duration: 400 } }); setPoint(coordinates, true);
        };
        suggestions.appendChild(option);
      });
      suggestions.hidden = results.length === 0;
      status.textContent = results.length ? 'Выберите место из найденных вариантов.' : 'Место не найдено. Введённое описание можно сохранить.';
    } catch (error) { if (id === requestId && root.isConnected) { closeSuggestions(); status.textContent = `${error.message} Описание места можно сохранить.`; } }
  };
  address.addEventListener('input', () => {
    ++requestId; clearTimeout(timer); closeSuggestions();
    const query = address.value.trim();
    status.textContent = query.length >= 3 ? 'Подбираем места…' : 'Для поиска введите минимум 3 символа.';
    if (query.length >= 3) timer = setTimeout(() => { if (root.isConnected) search(query); }, 450);
  });
  address.addEventListener('focus', () => { if (suggestions.childElementCount) suggestions.hidden = false; });
  address.addEventListener('blur', () => setTimeout(closeSuggestions, 150));
  map.addChild(new window.ymaps3.YMapListener({ layer: 'any', onClick: (_, event) => { if (root.isConnected && event?.coordinates) setPoint(event.coordinates); } }));
}
