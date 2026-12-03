import { NOT_HANDLED } from '../http/handler.mjs';
import { httpError, json, readJson, text } from '../http/messages.mjs';
import { randomBytes } from 'node:crypto';
import { activationTokenHash, audit, hasPermission } from './request-access.mjs';
import { mailError, mailTransport } from './mail-settings.mjs';
import { setEmployeePermissions } from './access.mjs';
import { readContactLevels, saveContactLevels } from '../objects/contact-levels.mjs';

function publicMailSettings({ host, port, secure, username, sender }) {
  return { configured: true, host, port, secure, username, sender, password_configured: true };
}

function invitationMessage(mail, employee, activationUrl) {
  return {
    from: mail.sender,
    to: employee.email,
    subject: 'Приглашение в рабочий кабинет MAXIMUM',
    text: [
      employee.full_name + ', для вас создана учётная запись в рабочем кабинете MAXIMUM.',
      'Активируйте её по ссылке в течение 7 дней:\n' + activationUrl.href,
      'Если вы не ожидали это письмо, просто проигнорируйте его.',
    ].join('\n\n'),
  };
}

async function sendInvitation(db, employeeId, manager, mailSettings, publicBaseUrl) {
  const access = await db
    .prepare(
      'SELECT a.state, a.activation_token_hash, a.activation_expires_at, e.full_name, e.email FROM work_employee_access a JOIN work_employees e ON e.id=a.employee_id WHERE a.employee_id=?'
    )
    .get(employeeId);
  if (!access) throw httpError(404, 'Карточка сотрудника не найдена.');
  if (access.state === 'active') throw httpError(409, 'Учётная запись сотрудника уже активирована.');
  const mail = mailSettings.read();
  if (!mail) throw httpError(503, 'Сначала настройте почтовый сервис в разделе «Настройки».');
  let baseUrl;
  try {
    baseUrl = new URL(publicBaseUrl);
  } catch {
    throw httpError(503, 'Публичный адрес приложения не настроен на сервере.');
  }
  if (baseUrl.protocol !== 'https:') throw httpError(503, 'Публичный адрес приложения должен использовать HTTPS.');
  const token = randomBytes(32).toString('base64url');
  const now = new Date().toISOString();
  const expiresAt = Date.now() + 7 * 86400000;
  await db
    .prepare(
      "UPDATE work_employee_access SET state='pending_activation', activation_token_hash=?, activation_expires_at=?, updated_at=? WHERE employee_id=?"
    )
    .run(activationTokenHash(token), expiresAt, now, employeeId);
  const activationUrl = new URL('/manager/', baseUrl);
  activationUrl.hash = `activate=${token}`;
  try {
    await mailTransport(mail).sendMail(invitationMessage(mail, access, activationUrl));
  } catch (error) {
    await db
      .prepare(
        'UPDATE work_employee_access SET activation_token_hash=?, activation_expires_at=?, updated_at=? WHERE employee_id=?'
      )
      .run(access.activation_token_hash, access.activation_expires_at, now, employeeId);
    await audit(db, manager.id, 'employee_invitation_delivery_failed');
    throw mailError(error);
  }
  await audit(db, manager.id, 'create_employee_invitation');
  return expiresAt;
}

export function createSettingsRoutes(db, { requirePermission, withCurrentAccess }, mailSettings, publicBaseUrl) {
  return async function (req, res, url) {
    if (req.url === '/api/manager/settings/contact-levels') {
      if (req.method === 'GET') {
        const canRead = (user) => hasPermission(user, 'manage_settings') || hasPermission(user, 'view_object_contacts');
        const actor = await requirePermission('view_object_contacts', canRead)(req);
        return json(res, 200, await withCurrentAccess(req, actor, canRead, readContactLevels));
      }
      if (req.method === 'PUT') {
        const actor = await requirePermission('manage_settings')(req);
        const input = await readJson(req);
        const saved = await withCurrentAccess(
          req,
          actor,
          (user) => hasPermission(user, 'manage_settings'),
          (tx, current) => saveContactLevels(tx, current, input)
        );
        return json(res, 200, saved);
      }
    }

    if (req.method === 'GET' && req.url === '/api/manager/settings') {
      await requirePermission('manage_settings')(req);
      const email = mailSettings.read();
      return json(res, 200, {
        email: email ? publicMailSettings(email) : { configured: false, storage_ready: mailSettings.ready },
      });
    }

    if (req.method === 'PUT' && req.url === '/api/manager/settings/email') {
      const administrator = await requirePermission('manage_settings')(req);
      const input = await readJson(req);
      if (!mailSettings.ready) return json(res, 503, { error: 'Защищённое хранилище почтовых настроек ещё не подготовлено.' });
      const host = text(input.host, 'SMTP-сервер');
      const username = text(input.username, 'Логин SMTP');
      const sender = text(input.sender, 'Адрес отправителя');
      const port = Number(input.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof input.password !== 'string' || !input.password)
        return json(res, 400, { error: 'Проверьте порт и пароль SMTP.' });
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender)) return json(res, 400, { error: 'Проверьте адрес отправителя.' });
      const settings = { host, port, username, sender, password: input.password, secure: input.secure === true };
      try {
        await mailTransport(settings).verify();
      } catch (error) {
        throw mailError(error);
      }
      mailSettings.write(settings);
      await audit(db, administrator.id, 'configure_email');
      return json(res, 200, publicMailSettings(settings));
    }

    if (req.method === 'GET' && req.url === '/api/manager/settings/access') {
      await requirePermission('manage_access')(req);
      return json(
        res,
        200,
        await db
          .prepare(
            'SELECT e.id, e.full_name, e.position, a.permissions FROM work_employees e JOIN work_employee_access a ON a.employee_id=e.id ORDER BY e.full_name, e.id'
          )
          .all()
      );
    }
    if (req.method === 'PUT' && /^\/api\/manager\/settings\/access\/\d+$/.test(req.url)) {
      const administrator = await requirePermission('manage_access')(req);
      const employeeId = Number(req.url.split('/').pop());
      const input = await readJson(req);
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some((key) => key !== 'permissions'))
        return json(res, 400, { error: 'Проверьте выбранные права доступа.' });
      await setEmployeePermissions(db, administrator.id, employeeId, input.permissions);
      return json(res, 200, { ok: true });
    }

    const invitationMatch = /^\/api\/manager\/employees\/(\d+)\/invitation$/.exec(url.pathname);
    if (invitationMatch && req.method === 'POST') {
      const manager = await requirePermission('manage_employees')(req);
      const employeeId = Number(invitationMatch[1]);
      const expiresAt = await sendInvitation(db, employeeId, manager, mailSettings, publicBaseUrl);
      return json(res, 201, { sent: true, expires_at: new Date(expiresAt).toISOString() });
    }
    return NOT_HANDLED;
  };
}
