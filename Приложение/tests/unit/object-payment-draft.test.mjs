import assert from 'node:assert/strict';
import test from 'node:test';
import { paymentDraftChanges } from '../../public/manager/objects/object-payment-import.js';

test('импорт заполняет пустые поля и предлагает замену текущего ввода отдельно', () => {
  const values = { customer_inn: '001234567890', customer_bank_bik: '000987654', customer_kpp: '000123456', customer_bank_name: 'Учебный банк', ignored: 'Не сохранять' };
  const draft = { customer_inn: '000000000001', customer_bank_bik: '', customer_kpp: '000123456', customer_bank_name: 'Ручной ввод' };
  assert.deepEqual(paymentDraftChanges({ values, ambiguous: [] }, draft), {
    fill: { customer_bank_bik: '000987654' },
    replace: { customer_inn: '001234567890', customer_bank_name: 'Учебный банк' },
  });
});

test('несколько организаций и неоднозначные реквизиты не попадают в черновик', () => {
  const values = { customer_inn: '001234567890', customer_bank_bik: '000987654' };
  assert.deepEqual(paymentDraftChanges({ values, multipleOrganizations: true }, {}), { fill: {}, replace: {} });
  assert.deepEqual(paymentDraftChanges({ values, ambiguous: ['customer_bank_bik'] }, {}), {
    fill: { customer_inn: '001234567890' }, replace: {},
  });
});

test('поле, очищенное при распознавании, требует явного применения', () => {
  const values = { customer_inn: '001234567890', customer_bank_bik: '000987654' };
  assert.deepEqual(paymentDraftChanges({ values }, { customer_inn: '', customer_bank_bik: '' }, new Set(['customer_inn'])), {
    fill: { customer_bank_bik: '000987654' }, replace: { customer_inn: '001234567890' },
  });
});
