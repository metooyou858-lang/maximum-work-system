import { auth, api } from '../shared/session.js';
import { employeeWorkApi, report, consumptionDraft } from './report-draft.js';
import { employee } from './workspace.js';
import { root } from '../shared/cabinet-dom.js';
import { compactStock } from './employee-report.js';
import { consumableFields } from '../warehouse/warehouse-view.js';

export const reportStock = {
  items: [],
  error: '',
};

let employeeStockRequest = 0;

let stockTimer;

let checkingStock = false;

export async function readEmployeeStock(assignment) {
  const sessionToken = auth.token;
  const request = ++employeeStockRequest;
  let items;
  let errorMessage = '';
  try {
    items = (await api(employeeWorkApi(assignment) + '/warehouse-items', undefined, 'GET')).items;
  } catch (error) {
    errorMessage = error.message;
  }
  if (auth.token !== sessionToken || employee.day?.assignment !== assignment || request !== employeeStockRequest)
    return false;
  if (items) reportStock.items = items;
  reportStock.error = errorMessage;
  return true;
}

export async function refreshReportStock() {
  if (report.correction) return;
  const assignment = employee.day?.assignment;
  if (!assignment || (assignment.status !== 'arrived' && !report.editingAddition)) return;
  const before = JSON.stringify([reportStock.items, reportStock.error]);
  if (!root.querySelector('#report-form') || !(await readEmployeeStock(assignment))) return;
  if (before === JSON.stringify([reportStock.items, reportStock.error])) return;
  const form = root.querySelector('#report-form');
  const section = form?.querySelector('.warehouse-consumables');
  if (!section) return;
  const active = document.activeElement;
  const restoreFocus = section.contains(active);
  const expanded = section.querySelector('[data-stock-toggle]')?.getAttribute('aria-expanded') === 'true';
  section.outerHTML = compactStock(
    consumableFields(reportStock.items, consumptionDraft, reportStock.error),
    consumptionDraft,
    expanded,
  );
  if (restoreFocus) {
    const itemId = active.dataset.consumable;
    const selector = itemId
      ? `[data-consumable="${CSS.escape(itemId)}"]`
      : active.hasAttribute('data-stock-toggle')
        ? '[data-stock-toggle]'
        : '#retry-employee-stock';
    const target = form.querySelector(selector) || form.querySelector('.warehouse-consumables h3');
    if (!target) return;
    if (itemId && !target.getClientRects().length) {
      const toggle = target.closest('.warehouse-consumables')?.querySelector('[data-stock-toggle]');
      if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
    }
    if (target.tagName === 'H3') target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}

export function scheduleStockCheck() {
  clearTimeout(stockTimer);
  if (
    !report.correction &&
    !document.hidden &&
    !employee.day?.assignment?.practice_object_id &&
    root.querySelector('#report-form')
  )
    stockTimer = setTimeout(checkOpenStock, 5000);
}

async function checkOpenStock() {
  if (document.hidden || checkingStock || !root.querySelector('#report-form')) return;
  checkingStock = true;
  try {
    await refreshReportStock();
  } finally {
    checkingStock = false;
    scheduleStockCheck();
  }
}

export function watchReportStock() {
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(stockTimer);
    else void checkOpenStock();
  });
  window.addEventListener('focus', () => void checkOpenStock());
}

export function stopStockCheck() {
  clearTimeout(stockTimer);
}
