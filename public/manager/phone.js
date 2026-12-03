// Keep the established employee-phone display while sharing the formatting rule.
export function phoneMask(value) {
  let digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('8')) digits = `7${digits.slice(1)}`;
  if (digits && !digits.startsWith('7')) digits = `7${digits}`;
  digits = digits.slice(0, 11);
  if (!digits) return '';
  if (digits.length === 1) return '+7';
  let result = `+7 (${digits.slice(1, 4)}`;
  if (digits.length >= 4) result += ')';
  if (digits.length > 4) result += ` ${digits.slice(4, 7)}`;
  if (digits.length > 7) result += `-${digits.slice(7, 9)}`;
  if (digits.length > 9) result += `-${digits.slice(9, 11)}`;
  return result;
}

export function normalizeContactPhone(value) {
  if (typeof value !== 'string') throw new Error('Проверьте телефон ответственного.');
  const text = value.trim();
  if (!text) return '';
  if (!/^\+?[\d()\s-]+$/.test(text)) throw new Error('Укажите телефон полностью: +7 (999) 999-99-99.');
  let digits = text.replace(/\D/g, '');
  if (!text.startsWith('+') && digits.length === 10) digits = `7${digits}`;
  else if (!text.startsWith('+') && digits.length === 11 && digits.startsWith('8')) digits = `7${digits.slice(1)}`;
  if (!/^7\d{10}$/.test(digits)) throw new Error('Укажите телефон полностью: +7 (999) 999-99-99.');
  return `+${digits}`;
}

export function maskContactPhone(value) {
  const text = String(value ?? '').trim();
  const digits = text.replace(/\D/g, '');
  // Preserve unsupported input so validation can explain it, rather than changing its number.
  if (/[^\d+()\s-]/.test(text) || (text.startsWith('+') && !digits.startsWith('7')) || digits.length > 11 || (digits.length === 11 && !/^[78]/.test(digits))) return text;
  return phoneMask(!text.startsWith('+') && digits.length === 10 ? `7${digits}` : text);
}

export function bindContactPhoneInput(phone) {
  if (!phone || phone.dataset.phoneBound) return;
  phone.dataset.phoneBound = 'true';
  phone.addEventListener('beforeinput', event => {
    if (phone.selectionStart !== phone.selectionEnd || !['deleteContentBackward', 'deleteContentForward'].includes(event.inputType)) return;
    const direction = event.inputType === 'deleteContentBackward' ? -1 : 1;
    let position = phone.selectionStart + (direction < 0 ? -1 : 0);
    if (position < 0 || position >= phone.value.length || /\d/.test(phone.value[position])) return;
    while (position >= 0 && position < phone.value.length && !/\d/.test(phone.value[position])) position += direction;
    if (position < 0 || position >= phone.value.length) return;
    event.preventDefault();
    phone.setRangeText('', position, position + 1, 'start');
    phone.dispatchEvent(new Event('input', { bubbles: true }));
  });
  phone.addEventListener('input', () => {
    const original = phone.value; const caret = phone.selectionStart;
    const digitsBefore = original.slice(0, caret).replace(/\D/g, '').length;
    const masked = maskContactPhone(original);
    if (masked === original) return;
    phone.value = masked;
    let next = masked.length;
    if (caret !== original.length) { let count = 0; next = 0; while (next < masked.length && count < digitsBefore) { if (/\d/.test(masked[next])) count++; next++; } }
    phone.setSelectionRange(next, next);
  });
}
