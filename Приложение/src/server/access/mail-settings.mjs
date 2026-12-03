import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import nodemailer from 'nodemailer';

export function createMailSettings(dataDirectory) {
  const mailSettingsPath = join(dataDirectory, 'mail-settings.json');
  const mailSettingsKey = /^[0-9a-f]{64}$/i.test(process.env.MAIL_SETTINGS_KEY || '')
    ? Buffer.from(process.env.MAIL_SETTINGS_KEY, 'hex')
    : null;

  function read() {
    if (!mailSettingsKey) return null;
    try {
      const payload = JSON.parse(readFileSync(mailSettingsPath, 'utf8'));
      const decipher = createDecipheriv('aes-256-gcm', mailSettingsKey, Buffer.from(payload.iv, 'hex'));
      decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
      const plaintext = Buffer.concat([decipher.update(Buffer.from(payload.data, 'hex')), decipher.final()]);
      return JSON.parse(plaintext.toString('utf8'));
    } catch {
      return null;
    }
  }

  function write(settings) {
    if (!mailSettingsKey) return false;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', mailSettingsKey, iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(settings), 'utf8'), cipher.final()]);
    mkdirSync(dirname(mailSettingsPath), { recursive: true });
    writeFileSync(
      mailSettingsPath,
      JSON.stringify({
        iv: iv.toString('hex'),
        tag: cipher.getAuthTag().toString('hex'),
        data: data.toString('hex'),
      }),
      { mode: 0o600 }
    );
    return true;
  }

  return { ready: Boolean(mailSettingsKey), read, write };
}

export const mailTransport = (settings) =>
  nodemailer.createTransport({
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    auth: { user: settings.username, pass: settings.password },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

export const mailError = (error) => {
  const response = String(error?.response || '');
  const reason = /WebLoginRequired|log in (?:with|through) your web browser/i.test(response)
    ? 'web_login_required'
    : /InvalidSecondFactor|application-specific password required/i.test(response)
      ? 'invalid_second_factor'
      : 'other';
  console.error('SMTP provider error', { code: error?.code, responseCode: error?.responseCode, command: error?.command, reason });
  const message =
    reason === 'web_login_required'
      ? 'Google временно требует дополнительного подтверждения входа в аккаунт.'
      : reason === 'invalid_second_factor' || error?.responseCode === 535
        ? 'Google не принял пароль приложения.'
        : 'Не удалось подключиться к почтовому сервису. Проверьте сервер, порт и защищённое соединение.';
  const result = new Error(message);
  result.status = 502;
  return result;
};
