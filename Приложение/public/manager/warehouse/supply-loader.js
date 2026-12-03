import { auth, api } from '../shared/session.js';
import { showErrorMessage } from '../shared/status-message.js';

export async function loadSupplyView(target, method, options) {
  if (!target.hidden) target.textContent = 'Загружаем заявки…';
  const manager = method === 'mountSupplyQueue' || method === 'bindObjectSupply';
  const sessionToken = auth.token;
  try {
    const [supply, actor] = await Promise.all([
      import('./supply-view.js'),
      manager ? api('/api/auth/session', undefined, 'GET').then((session) => session.user) : auth.user,
    ]);
    if (!target.isConnected || sessionToken !== auth.token) return;
    const has = (permission) => actor.permissions?.includes(permission);
    if (method === 'bindObjectSupply' && !(has('view_objects') && has('manage_supply_requests'))) {
      target.replaceChildren();
      return;
    }
    const access =
      method === 'mountSupplyQueue'
        ? { canManage: has('manage_warehouse') }
        : method === 'bindObjectSupply'
          ? { canRequest: true }
          : {};
    supply[method](target, { ...options, ...access, api, actorId: actor.id });
  } catch (error) {
    if (!target.isConnected || target.hidden || sessionToken !== auth.token) return;
    if (manager && (error.status === 401 || error.status === 403)) {
      options.onReviewCount?.();
      const message =
        error.status === 401 ? 'Сеанс завершён. Войдите снова, чтобы открыть заявки.' : 'Доступ к заявкам закрыт.';
      showErrorMessage(target, message, { className: '' });
      return;
    }
    showErrorMessage(target, 'Не удалось загрузить интерфейс снабжения.', {
      className: '',
      retryLabel: 'Повторить загрузку',
      onRetry: () => loadSupplyView(target, method, options),
    });
  }
}
