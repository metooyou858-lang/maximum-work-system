import { permissionOptions, objectFieldGroups } from '../shared/access-policy.js';
import { escapeHtml } from '../shared/html.js';

const accessOptions = permissionOptions;

export function systemSettings(items, settings, can) {
  const email = items.email || {};
  const employees = items.access || [];
  const selected =
    employees.find((employee) => String(employee.id) === String(settings.accessEmployeeId)) || employees[0];
  if (selected) settings.accessEmployeeId = selected.id;
  const accessPanel = `<div class="access-settings"><section class="access-list"><h2>Учётные записи и права</h2><p>Сотрудник появляется здесь после создания карточки.</p>${employees.map((employee) => `<button data-access-employee="${escapeHtml(employee.id)}" class="access-person ${employee.id === selected?.id ? 'active' : ''}"><strong>${escapeHtml(employee.full_name)}</strong><span>${escapeHtml(employee.position || 'Должность не указана')}</span></button>`).join('')}</section>${selected ? `<form id="access-form" class="privacy"><h2>${escapeHtml(selected.full_name)}</h2><p>${escapeHtml(selected.position || 'Должность не указана')}</p><p class="field-note">Права назначаются сотруднику, независимо от должности. Изменение сведений требует права их просмотра.</p>${permissionGrid(selected.permissions || [])}<div id="access-error" role="alert"></div><div class="form-actions"><button class="primary" type="submit">Сохранить права</button></div></form>` : `<section class="empty-state"><h2>Сотрудников пока нет</h2><p>После создания карточки сотрудник появится здесь.</p></section>`}</div>`;
  const providerName = String(email.host || '').includes('gmail.com') ? 'Gmail' : email.host || 'Почтовый сервис';
  const currentEmailService = email.configured
    ? `<article class="mail-service"><header><div><p>Подключённый сервис</p><h2>${escapeHtml(providerName)}</h2></div><span class="mail-service-state">Работает</span></header><dl><div><dt>Адрес отправителя</dt><dd>${escapeHtml(email.sender)}</dd></div><div><dt>Подключение</dt><dd>${escapeHtml(email.host)}:${escapeHtml(email.port)}</dd></div></dl></article>`
    : `<section class="mail-empty"><h2>Почтовый сервис не подключён</h2><p>Добавьте сервис, чтобы отправлять сотрудникам приглашения.</p></section>`;
  const emailForm = settings.emailFormOpen
    ? `<form id="email-form" class="mail-service-form"><header><h2>Добавить почтовый сервис</h2><p>Новый сервис станет рабочим только после успешной проверки. Текущее подключение до этого продолжит работать.</p></header><div class="control"><label for="smtp-host">SMTP-сервер</label><input id="smtp-host" name="host" required placeholder="smtp.example.ru"></div><div class="control"><label for="smtp-port">Порт</label><input id="smtp-port" name="port" type="number" min="1" max="65535" required value="465"></div><div class="control"><label for="smtp-username">Логин</label><input id="smtp-username" name="username" required autocomplete="username"></div><div class="control"><label for="smtp-password">Пароль приложения</label><input id="smtp-password" name="password" type="password" required autocomplete="new-password"></div><div class="control"><label for="mail-sender">Адрес отправителя</label><input id="mail-sender" name="sender" type="email" required autocomplete="email" placeholder="noreply@example.ru"></div><label class="check"><input name="secure" type="checkbox" checked> Использовать защищённое соединение TLS</label><div id="email-error" role="alert"></div><div class="form-actions"><button id="cancel-email-service" type="button">Отменить</button><button class="primary" type="submit">Проверить и подключить</button></div></form>`
    : '<button id="add-email-service" class="primary mail-add-button" type="button">Добавить сервис</button>';
  const emailPanel =
    !email.configured && !email.storage_ready
      ? `<div class="error">Защищённое хранилище почтовых настроек не подготовлено на сервере.</div>`
      : `<section class="mail-settings" aria-labelledby="mail-settings-title"><div class="mail-settings-heading"><h2 id="mail-settings-title">Почтовый сервис</h2><p>Используется для отправки приглашений сотрудникам.</p></div>${currentEmailService}${emailForm}</section>`;
  const tabs = [
    ['access', 'Учётные записи и права', 'manage_access', accessPanel],
    ['email', 'Почтовый сервис', 'manage_settings', emailPanel],
    ['contact-levels', 'Иерархия контактов', 'manage_settings', ''],
  ].filter(([, , permission]) => can(permission));
  const active = tabs.find(([key]) => key === settings.section) || tabs[0];
  const buttons = tabs
    .map(([key, title]) => {
      const selected = active[0] === key;
      return `<button id="show-${key}" data-settings-tab="${key}" type="button" role="tab" aria-selected="${selected}" aria-controls="settings-${key}" tabindex="${selected ? 0 : -1}" class="${selected ? 'active' : ''}">${title}</button>`;
    })
    .join('');
  return `<section class="page settings-page"><header class="page-head"><div><button class="back" id="back-list">← К рабочим разделам</button><h1>Настройки</h1></div></header><nav class="settings-tabs" aria-label="Разделы настроек" role="tablist">${buttons}</nav><section id="settings-${active[0]}" class="settings-panel" role="tabpanel" aria-labelledby="show-${active[0]}">${active[3]}</section></section>`;
}

function permissionGrid(granted) {
  const sections = [
    ['Объект', ['view_objects', 'create_objects', 'edit_objects', 'release_objects', 'manage_object_stages']],
    ...objectFieldGroups
      .filter((group) => group.key !== 'base')
      .map((group) => [group.label, [group.read, group.write]]),
    [
      'Работа и история',
      [
        'manage_assignments',
        'view_work_reports',
        'view_object_history',
        'employee_cabinet',
      ],
    ],
    ['Документы по объектам', ['download_object_documents', 'submit_object_documents']],
    ['Склад', ['view_warehouse', 'manage_warehouse', 'manage_supply_requests']],
    ['Управление', ['manage_employees', 'manage_equipment', 'manage_access', 'manage_settings']],
  ];
  return sections
    .map(
      ([title, keys]) =>
        `<fieldset class="access-permission-group"><legend>${title}</legend><div class="access-grid">${keys.map((key) => `<label class="check"><input type="checkbox" name="permission" value="${key}" ${granted.includes(key) ? 'checked' : ''}> ${escapeHtml(accessOptions.find((option) => option[0] === key)[1])}</label>`).join('')}</div></fieldset>`,
    )
    .join('');
}
