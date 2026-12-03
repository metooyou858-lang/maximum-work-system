import { documentChangeLabel } from './object-editor.js';
import { escapeHtml } from '../shared/html.js';

export function objectViewHistory(item, can) {
  if (!can('view_object_history')) return '';
  const labels = {
    create_objects: 'Объект создан',
    update_objects: 'Сведения дополнены',
    upload_object_contract: 'Прикреплён договор',
    release_object: 'Передан на производство',
    start_object_preparation: 'Начата подготовка',
    complete_object_work: 'Физические работы завершены',
    close_object: 'Объект закрыт',
    reopen_object_work: 'Работы возобновлены',
  };
  Object.assign(labels, {
    upload_object_material: 'Добавлен материал',
    update_object_material_caption: 'Изменено пояснение материала',
    archive_object_material: 'Материал перемещён в архив',
    restore_object_material: 'Материал восстановлен',
  });
  const eventLabel = (entry) => {
    if (
      ['object_document_changed', 'object_document_file_uploaded'].includes(entry.event) &&
      can('view_object_contract') &&
      entry.document_change
    ) {
      return documentChangeLabel(entry.document_change);
    }
    const change = can('view_object_contract') && entry.work_without_contract;
    return change &&
      typeof change.before === 'boolean' &&
      typeof change.after === 'boolean' &&
      change.before !== change.after
      ? change.after
        ? 'Разрешена работа без договора'
        : 'Разрешение на работу без договора снято'
      : `${labels[entry.event] || entry.event}${entry.material_name ? `: ${entry.material_name}` : ''}`;
  };
  return `<details class="object-openings"><summary>История и ознакомление</summary><h2>Кто открыл объект</h2>${item.views?.length ? `<ul>${item.views.map((view) => `<li>${escapeHtml(view.name)} · ${escapeHtml(new Date(view.first_opened_at).toLocaleString('ru-RU'))}</li>`).join('')}</ul>` : '<p>Карточку ещё не открывали.</p>'}<h2>Изменения</h2><ul>${(item.history || []).map((entry) => `<li>${escapeHtml(eventLabel(entry))} · ${escapeHtml(entry.actor || '')} · ${escapeHtml(new Date(entry.created_at).toLocaleString('ru-RU'))}</li>`).join('')}</ul></details>`;
}
