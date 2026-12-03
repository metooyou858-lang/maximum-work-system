import { auth } from '../shared/session.js';
import { readReportLine } from './employee-report.js';
import { savedReportDraft } from './employee-cabinet.js';
import { employee } from './workspace.js';

export const report = {
  correction: null,
  lines: [],
  summary: '',
  draftKey: '',
  editingAddition: false,
  openLine: 0,
};

export function workStorageId(work) {
  if (work.practice_object_id) return 'practice-site-' + work.practice_object_id;
  if (work.practice_report_id) return 'practice-report-' + work.practice_report_id;
  return work.assignment_id ?? (work.visit_id != null ? 'visit-' + work.visit_id : work.id);
}

export const reportCommandKey = (work, kind) =>
  'maximum-report-' + kind + ':' + auth.user.id + ':' + workStorageId(work);

export const employeeWorkApi = (work) =>
  work.visit_id != null ? '/api/employee/visits/' + work.visit_id : '/api/employee/work-day/' + work.id;

export const consumptionDraft = new Map();

export function draftFromReportForm() {
  const form = document.querySelector('#report-form');
  if (!form) return report.lines;
  report.summary = form.querySelector('[name="report_text"]')?.value || '';
  return [...form.querySelectorAll('.report-line')].map(readReportLine);
}

export function reportDraftKey(assignment) {
  if (report.correction)
    return (
      'maximum-work-correction:' +
      auth.user.id +
      ':' +
      workStorageId(assignment) +
      ':' +
      report.correction.version +
      ':' +
      report.correction.itemId
    );
  return `maximum-work-draft:${auth.user.id}:${workStorageId(assignment)}:${assignment.status === 'reported' ? 'addition' : 'primary'}`;
}

export function hasReportDraft(work) {
  return Boolean(savedReportDraft(sessionStorage.getItem(reportDraftKey(work))));
}

export function persistReportDraft() {
  if (!report.draftKey) return;
  const draft = { items: report.lines, text: report.summary, stock: [...consumptionDraft], open: report.openLine };
  if (employee.day?.assignment?.practice_object_id) {
    draft.practice_saved_at = new Date().toISOString();
    draft.practice_visit_id = employee.day.assignment.practice_visit_id;
  }
  sessionStorage.setItem(report.draftKey, JSON.stringify(draft));
}

export function employeeJournalOptions() {
  return {
    day: employee.day,
    hasDraft: hasReportDraft,
    draftSites: employee.day.draftSites,
    permissions: auth.user.permissions,
    readPracticeDraft: (id) => sessionStorage.getItem(reportDraftKey({ practice_object_id: id })),
  };
}

export function restoreReportDraft(assignment) {
  report.draftKey = reportDraftKey(assignment);
  let draft;
  try {
    draft = JSON.parse(sessionStorage.getItem(report.draftKey));
  } catch {
    sessionStorage.removeItem(report.draftKey);
  }
  report.lines = Array.isArray(draft?.items) ? draft.items : [];
  report.summary = draft?.text || '';
  report.openLine = draft && (draft.open === null || Number.isInteger(draft.open)) ? draft.open : 0;
  consumptionDraft.clear();
  for (const [id, quantity] of draft?.stock || []) consumptionDraft.set(id, quantity);
}
