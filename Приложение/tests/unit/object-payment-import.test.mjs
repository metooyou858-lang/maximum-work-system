import assert from 'node:assert/strict';
import test from 'node:test';
import { detectPaymentFormat, extractPaymentCandidates, paymentImportLimits } from '../../src/server/objects/object-payment-import.mjs';

export const expectedPayment = {
  customer_inn: '001234567890',
  customer_kpp: '000123456',
  customer_bank_name: 'Учебный банк',
  customer_bank_bik: '000987654',
  customer_bank_account: '00000000000000000123',
  customer_correspondent_account: '00000000000000000456',
};

test('карточка предприятия: подписи, две колонки, переносы и ведущие нули', () => {
  const text = [
    'КАРТОЧКА ПРЕДПРИЯТИЯ',
    'ИНН / КПП: 001234567890 / 000123456',
    'Наименование банка',
    'Учебный банк',
    'БИК\t000987654',
    'р/с: 00000 00000 00000 00123  к/с: 00000000000000000456',
  ].join('\n');
  assert.deepEqual(extractPaymentCandidates(text), { values: expectedPayment, ambiguous: [], multipleOrganizations: false });
});

test('повтор одного значения безопасен, разные значения требуют сверки', () => {
  const result = extractPaymentCandidates([
    'ИНН 001234567890', 'ИНН: 001234567890', 'Телефон 1234567890',
    'Расчётный счёт 00000000000000000123 / 00000000000000000124',
    'Корреспондентский счет: 00000000000000000456',
  ].join('\n'));
  assert.deepEqual(result.values, { customer_inn: '001234567890', customer_correspondent_account: '00000000000000000456' });
  assert.deepEqual(result.ambiguous, ['customer_bank_account']);
  assert.equal(result.multipleOrganizations, false);
});

test('несколько организаций и перепутанные подписи не создают смешанные реквизиты', () => {
  const result = extractPaymentCandidates('Заказчик\nИНН: 0123456789\nПодрядчик\nИНН: 0123456788\nКПП: 000123456');
  assert.deepEqual(result, { values: {}, ambiguous: ['customer_inn'], multipleOrganizations: true });
  const split = extractPaymentCandidates('Банк получателя: Учебный банк\nБанк плательщика: Другой банк\nИНН: 001234567890');
  assert.deepEqual(split.values, {});
  assert.equal(split.multipleOrganizations, true);
  assert.deepEqual(extractPaymentCandidates('БИК\nНомер договора 012345678\nТелефон 001234567890').values, {});
  assert.deepEqual(extractPaymentCandidates('КПП: 00012З456\nИНН: 0012345678909').values, {});
});

test('отдельные заголовки сторон и составные строки из двух колонок останавливают подстановку', () => {
  for (const text of [
    'Заказчик\nИНН: 0123456789\nИсполнитель\nр/с: 00000000000000000123',
    'Заказчик\tИсполнитель\nИНН: 0123456789\tр/с: 00000000000000000123',
    'Заказчик ООО «Один»\nИНН: 0123456789\nПодрядчик ООО «Другой»\nБИК: 000987654',
    'ИНН / КПП: 0123456789 / 000123456     0123456788 / 000123455',
  ]) {
    const result = extractPaymentCandidates(text);
    assert.deepEqual(result.values, {}, text);
    assert.equal(result.multipleOrganizations, true, text);
  }
});

test('формат определяется по файлу и ограничен по размеру', () => {
  assert.equal(detectPaymentFormat(Buffer.from('%PDF-1.7\n')), 'pdf');
  assert.equal(detectPaymentFormat(Buffer.from('d0cf11e0a1b11ae1', 'hex')), 'doc');
  assert.equal(detectPaymentFormat(Buffer.from('504b0304', 'hex')), 'docx');
  assert.equal(detectPaymentFormat(Buffer.from('89504e470d0a1a0a', 'hex')), 'png');
  assert.equal(detectPaymentFormat(Buffer.from('ffd8ff', 'hex')), 'jpeg');
  assert.equal(detectPaymentFormat(Buffer.from('RIFF\x04\x00\x00\x00WEBP')), 'webp');
  assert.throws(() => detectPaymentFormat(Buffer.alloc(0)), { status: 400 });
  assert.throws(() => detectPaymentFormat(Buffer.from('<html>Файл.docx</html>')), { status: 415 });
  assert.throws(() => detectPaymentFormat(Buffer.alloc(paymentImportLimits.bytes + 1)), { status: 413 });
});
