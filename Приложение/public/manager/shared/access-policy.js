export const permissionOptions = [
  ['view_objects', 'Просмотр объектов'],
  ['create_objects', 'Создание объектов'],
  ['edit_objects', 'Изменение основных данных объекта'],
  ['view_object_notes', 'Просмотр заметок по объекту'],
  ['edit_object_notes', 'Изменение заметок по объекту'],
  ['view_object_contacts', 'Просмотр контактов объекта'],
  ['edit_object_contacts', 'Изменение контактов объекта'],
  ['view_object_contract', 'Просмотр договорных данных объекта'],
  ['edit_object_contract', 'Изменение договорных данных объекта'],
  ['view_object_prices', 'Просмотр цен объекта'],
  ['edit_object_prices', 'Изменение цен объекта'],
  ['release_objects', 'Фиксация объекта и открытие производства'],
  ['view_work_reports', 'Просмотр отчётов о работах'],
  ['view_object_history', 'Просмотр истории и открытий объекта'],
  ['manage_access', 'Управление персональными правами доступа'],
  ['manage_employees', 'Управление сотрудниками'],
  ['view_warehouse', 'Просмотр склада'],
  ['manage_warehouse', 'Проведение складских операций'],
  ['manage_equipment', 'Управление оборудованием'],
  ['manage_settings', 'Управление настройками и справочниками'],
  ['manage_assignments', 'Назначение сотрудников на работы'],
  ['employee_cabinet', 'Личный кабинет сотрудника'],
  ['manage_object_stages', 'Изменение этапов объекта: подготовка и завершение работ'],
  ['manage_supply_requests', 'Создание заявок снабжения и закрытие остатка'],
  ['download_object_documents', 'Скачивать сданные документы'],
  ['submit_object_documents', 'Сдавать документы по объектам'],
  ['view_object_contact_notes', 'Видеть внутренние пометки к контактам'],
  ['edit_object_contact_notes', 'Добавлять и редактировать внутренние пометки'],
];

export const permissionKeys = permissionOptions.map(([key]) => key);
export const objectFieldGroups = [
  { key: 'base', label: 'Основные данные', read: 'view_objects', write: 'edit_objects', fields: ['name', 'contractor_name', 'address', 'latitude', 'longitude', 'radius', 'address_verified'] },
  { key: 'notes', label: 'Заметки', read: 'view_object_notes', write: 'edit_object_notes', fields: ['description'] },
  { key: 'contacts', label: 'Контакты', read: 'view_object_contacts', write: 'edit_object_contacts', fields: ['contact_name', 'contact_phone', 'contact_details', 'customer_contacts'] },
  { key: 'contact_notes', label: 'Внутренние пометки к контактам', read: 'view_object_contact_notes', write: 'edit_object_contact_notes', requiresRead: 'view_object_contacts', fields: ['contact_internal_notes'] },
  { key: 'contract', label: 'Договорные данные', read: 'view_object_contract', write: 'edit_object_contract', fields: ['official_name', 'contract_number', 'contract_details', 'contract_concluded', 'work_without_contract', 'contract_attachment', 'document_requirements', 'customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account'] },
  { key: 'prices', label: 'Цены', read: 'view_object_prices', write: 'edit_object_prices', fields: ['price_details'] },
];

const has = (permissions, key) => Array.isArray(permissions) && permissions.includes(key);
export function canDownloadObjectDocuments(permissions) {
  return has(permissions, 'view_objects') && has(permissions, 'download_object_documents');
}

export function canSubmitObjectDocuments(permissions) {
  return has(permissions, 'employee_cabinet') && has(permissions, 'submit_object_documents');
}

const objectPermissions = [...new Set([
  ...objectFieldGroups.flatMap(group => [group.read, group.write]),
  'create_objects', 'release_objects', 'view_work_reports', 'view_object_history', 'manage_object_stages', 'manage_supply_requests',
])].filter(key => key !== 'view_objects');

export function canViewField(permissions, field) {
  const group = objectFieldGroups.find(item => item.fields.includes(field));
  return Boolean(group && has(permissions, 'view_objects') && has(permissions, group.read)
    && (!group.requiresRead || has(permissions, group.requiresRead)));
}

export function canEditField(permissions, field) {
  const group = objectFieldGroups.find(item => item.fields.includes(field));
  return Boolean(group && canViewField(permissions, field) && has(permissions, group.write));
}

export function permissionErrors(permissions) {
  if (!Array.isArray(permissions) || permissions.some(key => !permissionKeys.includes(key))) return ['Проверьте выбранные права доступа.'];
  const errors = [];
  if (has(permissions, 'submit_object_documents') && !has(permissions, 'employee_cabinet')) errors.push('Для сдачи документов по объектам требуется право «Личный кабинет сотрудника».');
  if (objectPermissions.some(key => has(permissions, key)) && !has(permissions, 'view_objects')) errors.push('Для работы с объектами требуется право «Просмотр объектов».');
  for (const group of objectFieldGroups) {
    if (group.requiresRead && has(permissions, group.read) && !has(permissions, group.requiresRead)) errors.push('Для просмотра пометок требуется право «Просмотр контактов объекта».');
    if (has(permissions, group.write) && !has(permissions, group.read)) errors.push(`Для изменения раздела «${group.label}» требуется право его просмотра.`);
  }
  return errors;
}
