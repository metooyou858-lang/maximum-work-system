export const auth = {
  token: sessionStorage.getItem('maximum-work-token'),
  user: null,
};

export const canViewMaterials = () => can('view_warehouse') || can('manage_warehouse');

export const can = (permission) => auth.user?.permissions?.includes(permission);

export const hasManagerAccess = () =>
  [
    'manage_employees',
    'view_objects',
    'manage_equipment',
    'manage_assignments',
    'manage_settings',
    'manage_access',
    'view_warehouse',
    'manage_warehouse',
  ].some(can);

export const sectionAllowed = (key) =>
  ({
    workday: can('manage_assignments'),
    warehouse: canViewMaterials() || can('manage_equipment'),
    objects: can('view_objects'),
    employees: can('manage_employees'),
    equipment: can('manage_equipment'),
    settings: can('manage_settings') || can('manage_access'),
  })[key];

export const firstSection = () => ['workday', 'objects', 'employees', 'warehouse', 'settings'].find(sectionAllowed);

export const apiRoot = '/manager';

export async function api(path, input, method = 'POST', timeout = 10000) {
  let response;
  try {
    response = await fetch(`${apiRoot}${path}`, {
      method,
      signal: AbortSignal.timeout(timeout),
      headers: {
        'Content-Type': 'application/json',
        ...(auth.token ? { Authorization: `Bearer ${auth.token}` } : {}),
      },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
  } catch {
    throw new Error(
      `Не удалось связаться с сервером за ${timeout / 1000} секунд. Проверьте соединение и повторите попытку.`,
    );
  }
  if (response.status === 204) return null;
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error('Сервер вернул некорректный ответ. Перезапустите приложение и повторите попытку.');
  }
  if (!response.ok) {
    const error = new Error(result.error || 'Не удалось выполнить действие.');
    error.status = response.status;
    error.code = result.code;
    throw error;
  }
  return result;
}
