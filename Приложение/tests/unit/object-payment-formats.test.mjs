import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import sharp from 'sharp';
import { recognizePaymentFile } from '../../src/server/objects/object-payment-import.mjs';

function pdf(pages) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>'];
  const stream = (bytes, fields = '') => Buffer.concat([
    Buffer.from('<< /Length ' + bytes.length + ' ' + fields + ' >>\nstream\n'), bytes, Buffer.from('\nendstream'),
  ]);
  const kids = [];
  for (const { commands, photo } of pages) {
    let resources = '/Font << /F1 3 0 R >>';
    let content = commands ?? '';
    if (photo) {
      objects.push(stream(photo, '/Type /XObject /Subtype /Image /Width 1400 /Height 780 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode'));
      resources += ' /XObject << /Image ' + objects.length + ' 0 R >>';
      content = 'q 560 0 0 312 0 430 cm /Image Do Q';
    }
    objects.push(stream(Buffer.from(content)));
    objects.push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 560 800] /Resources << ' + resources + ' >> /Contents ' + objects.length + ' 0 R >>');
    kids.push(objects.length + ' 0 R');
  }
  objects[1] = '<< /Type /Pages /Count ' + kids.length + ' /Kids [' + kids.join(' ') + '] >>';
  const buffers = [Buffer.from('%PDF-1.4\n')];
  const xref = ['0000000000 65535 f \n'];
  let offset = buffers[0].length;
  objects.forEach((item, index) => {
    xref.push(String(offset).padStart(10, '0') + ' 00000 n \n');
    const object = Buffer.concat([Buffer.from(String(index + 1) + ' 0 obj\n'), Buffer.from(item), Buffer.from('\nendobj\n')]);
    buffers.push(object);
    offset += object.length;
  });
  buffers.push(Buffer.from('xref\n0 ' + xref.length + '\n' + xref.join('') + 'trailer\n<< /Size ' + xref.length + ' /Root 1 0 R >>\nstartxref\n' + offset + '\n%%EOF\n'));
  return Buffer.concat(buffers);
}

function photo() {
  GlobalFonts.registerFromPath(fileURLToPath(new URL('../../public/manager/fonts/Manrope.ttf', import.meta.url)), 'ImportFixture');
  const canvas = createCanvas(1400, 780);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, 1400, 780);
  context.fillStyle = '#121212';
  context.font = '48px ImportFixture';
  const rows = [
    'КАРТОЧКА ПРЕДПРИЯТИЯ',
    'ИНН: 001234567890',
    'КПП: 000123456',
    'Наименование банка: Учебный банк',
    'БИК: 000987654',
    'Расчётный счёт: 00000000000000000123',
    'Корреспондентский счёт: 00000000000000000456',
  ];
  rows.forEach((row, index) => context.fillText(row, 42, 92 + 94 * index));
  return canvas.toBuffer('image/jpeg');
}

test('текстовый PDF читается напрямую, не прибегая к OCR', async () => {
  const file = pdf([{ commands: 'BT /F1 15 Tf 40 740 Td (INN: 001234567890) Tj 0 -25 Td (BIK: 000987654) Tj ET' }]);
  const result = await recognizePaymentFile(file);
  assert.equal(result.usedOcr, false);
  assert.deepEqual(result.values, { customer_inn: '001234567890', customer_bank_bik: '000987654' });
});

test('скан PDF и слегка повёрнутое фото распознаются с ведущими нулями', async () => {
  const jpeg = photo();
  const rotated = await sharp(jpeg).rotate(2.2, { background: '#fff' }).jpeg().toBuffer();
  for (const file of [pdf([{ photo: jpeg }]), rotated]) {
    const result = await recognizePaymentFile(file);
    assert.equal(result.usedOcr, true);
    assert.deepEqual(result.values, {
      customer_inn: '001234567890', customer_kpp: '000123456', customer_bank_name: 'Учебный банк', customer_bank_bik: '000987654',
      customer_bank_account: '00000000000000000123', customer_correspondent_account: '00000000000000000456',
    });
  }
});

test('распознавание отказывает при превышении числа страниц и размера изображения', async () => {
  await assert.rejects(recognizePaymentFile(pdf(Array.from({ length: 9 }, () => ({})))), { status: 413 });
  const tooLarge = await sharp({ create: { width: 4001, height: 4000, channels: 3, background: '#fff' } }).png().toBuffer();
  await assert.rejects(recognizePaymentFile(tooLarge), { status: 413 });
});
