import { NOT_HANDLED } from '../http/handler.mjs';
import { json } from '../http/messages.mjs';

function geocodedAddress({ GeoObject }) {
  const position = GeoObject.Point?.pos?.trim().split(/\s+/).map(Number);
  if (position?.length !== 2 || !position.every(Number.isFinite)) return null;
  return {
    address: GeoObject.metaDataProperty?.GeocoderMetaData?.text || GeoObject.name,
    longitude: position[0],
    latitude: position[1],
  };
}

export function createMapRoutes({ requirePermission }, yandexMapsApiKey, yandexGeocoderApiKey) {
  return async function (req, res, url) {
    if (req.method === 'GET' && req.url === '/api/manager/map-config') {
      await requirePermission('view_objects')(req);
      const key = typeof yandexMapsApiKey === 'string' ? yandexMapsApiKey.trim() : '';
      return json(res, 200, {
        provider: 'yandex',
        enabled: Boolean(key),
        scriptUrl: key ? `https://api-maps.yandex.ru/v3/?apikey=${encodeURIComponent(key)}&lang=ru_RU` : null,
      });
    }

    if (req.method === 'GET' && url.pathname === '/api/manager/geocode') {
      await requirePermission('view_objects')(req);
      const query = url.searchParams.get('q')?.trim();
      if (!query || query.length > 200) return json(res, 400, { error: 'Введите адрес для поиска.' });
      const key = typeof yandexGeocoderApiKey === 'string' ? yandexGeocoderApiKey.trim() : '';
      if (!key) return json(res, 503, { error: 'Поиск адресов не настроен на сервере.' });
      const response = await fetch(
        `https://geocode-maps.yandex.ru/1.x/?apikey=${encodeURIComponent(key)}&geocode=${encodeURIComponent(query)}&format=json&lang=ru_RU`
      );
      if (!response.ok) return json(res, 502, { error: 'Яндекс не подтвердил адрес. Попробуйте уточнить запрос.' });
      const payload = await response.json();
      const members = payload.response?.GeoObjectCollection?.featureMember || [];
      return json(res, 200, members.slice(0, 5).map(geocodedAddress).filter(Boolean));
    }
    return NOT_HANDLED;
  };
}
