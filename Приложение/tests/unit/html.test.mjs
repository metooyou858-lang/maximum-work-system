import assert from 'node:assert/strict';
import test from 'node:test';
import { escapeHtml } from '../../public/manager/shared/html.js';
import { compactReportLine } from '../../public/manager/employee/employee-report.js';
import { measurementFields } from '../../public/manager/reports/report-measurements.js';

test('HTML сохраняет значения полей и экранирует пять специальных символов', () => {
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(0), '0');
  assert.equal(escapeHtml(false), 'false');
  assert.equal(escapeHtml(`А & Б <В> "Г" 'Д'`), 'А &amp; Б &lt;В&gt; &quot;Г&quot; &#39;Д&#39;');
});

test('отчёт сохраняет готовую разметку и экранирует значения в тексте и атрибутах', () => {
  const serial = `А&Б "В" 'Г'`;
  const encoded = 'А&amp;Б &quot;В&quot; &#39;Г&#39;';
  const fields = measurementFields({}, {shape:'round'}, {
    equipment:[{id:1, name:serial, serial_number:serial, inventory_number:'001'}],
  });
  const report = compactReportLine(fields, {}, 0, true, serial);
  assert.ok(report.includes('<strong data-line-title>' + encoded + '</strong>'));
  assert.ok(report.includes('data-serial="' + encoded + '"'));
  assert.ok(report.includes(fields));
});
