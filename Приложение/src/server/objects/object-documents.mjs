import { canDownloadObjectDocuments, canSubmitObjectDocuments } from '../../../public/manager/shared/access-policy.js';

const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
const completionFields = ['done_at', 'done_by', 'done_by_name', 'done_due_date'];

const assigneeQuery = `SELECT e.id,e.full_name,e.position,
  COALESCE(eligible.cabinet_available,false) AS cabinet_available,
  eligible.employee_id IS NOT NULL AS document_assignee_eligible
  FROM work_employees e LEFT JOIN (
    SELECT a.employee_id, a.state='active' AS cabinet_available
    FROM work_employee_access a
    LEFT JOIN users u ON u.id=a.user_id AND u.employee_id=a.employee_id
    WHERE (a.state='pending_activation' AND a.user_id IS NULL
      AND a.permissions @> ARRAY['employee_cabinet','submit_object_documents']::text[])
    OR (a.state='active' AND u.status='active' AND NOT u.password_change_required
      AND EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id=u.id AND p.permission='employee_cabinet')
      AND EXISTS (SELECT 1 FROM user_permissions p WHERE p.user_id=u.id AND p.permission='submit_object_documents'))
  ) eligible ON eligible.employee_id=e.id`;

export function listDocumentAssignees(tx) {
  return tx.prepare(`SELECT id,full_name,position,cabinet_available FROM (${assigneeQuery}) staff
    WHERE document_assignee_eligible ORDER BY full_name,id`).all();
}

export async function displayDocumentAssignees(tx, rows, files) {
  const ids = rows.map(row => row.responsible_employee_id).filter(Boolean);
  const employees = ids.length ? await tx.prepare(assigneeQuery + ' WHERE e.id=ANY(?::bigint[])').all(ids) : [];
  const byId = new Map(employees.map(employee => [employee.id, employee]));
  const byRequirement = new Map(files.map(({ requirement_id, ...metadata }) => [requirement_id, metadata]));
  return rows.map(row => {
    const signed_file = byRequirement.get(row.id) ?? null;
    if (!row.responsible_employee_id) return { ...row, signed_file };
    const employee = byId.get(row.responsible_employee_id);
    return { ...row, signed_file, responsible: employee?.full_name ?? row.responsible,
      cabinet_available: employee?.cabinet_available ?? false, document_assignee_eligible: employee?.document_assignee_eligible ?? false };
  });
}

export async function resolveDocumentAssignees(tx, rows, previous) {
  const assignments = [];
  for (const row of rows ?? []) {
    if (!row.responsible_employee_id) continue;
    const prior = previous?.find(item => item.id === row.id);
    const newlyRequired = prior?.applicability !== 'required' && row.applicability === 'required';
    if (prior?.responsible_employee_id === row.responsible_employee_id && !newlyRequired) row.responsible = prior.responsible;
    else assignments.push(row);
  }
  if (!assignments.length) return;
  const ids = assignments.map(row => row.responsible_employee_id);
  await tx.prepare('SELECT employee_id FROM work_employee_access WHERE employee_id=ANY(?::bigint[]) ORDER BY employee_id FOR SHARE').all(ids);
  const eligible = await tx.prepare(assigneeQuery + ' WHERE eligible.employee_id IS NOT NULL AND e.id=ANY(?::bigint[]) FOR SHARE OF e').all(ids);
  const names = new Map(eligible.map(employee => [employee.id, employee.full_name]));
  for (const row of assignments) {
    if (!names.has(row.responsible_employee_id)) fail(400, 'Выберите сотрудника с правом сдавать документы по объектам.');
    row.responsible = names.get(row.responsible_employee_id);
  }
}

const documentFacts = row => row ? Object.fromEntries(
  ['responsible_employee_id', 'responsible', 'due_date', 'applicability', 'status', ...completionFields, ...(row.signed_file ? ['signed_file'] : [])].map(key => [key, row[key] ?? null])
) : null;

export function documentChanges(previous, next) {
  const old = new Map((previous ?? []).map(row => [row.id, row]));
  const current = new Map((next ?? []).map(row => [row.id, row]));
  const changes = [];
  for (const id of new Set([...old.keys(), ...current.keys()])) {
    const before = documentFacts(old.get(id));
    const after = documentFacts(current.get(id));
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ id, title: (current.get(id) ?? old.get(id)).title, before, after });
  }
  return changes;
}

export async function canSubmitAssignedDocuments(tx, actor) {
  if (!actor.employee_id || !canSubmitObjectDocuments(actor.permissions)) return false;
  return Boolean(await tx.prepare("SELECT 1 FROM work_employee_access WHERE user_id=? AND employee_id=? AND state='active' FOR SHARE")
    .get(actor.id, actor.employee_id));
}

const signedFileMetadata = "jsonb_build_object('id',f.id,'name',f.name,'mime',f.mime,'size',f.size)";
const submittedFiles = `FROM object_document_files f JOIN work_objects o ON o.id=f.object_id
  JOIN LATERAL jsonb_array_elements(o.document_requirements) AS d ON d->>'id'=f.requirement_id
  WHERE d->>'applicability'='required' AND d->>'status'='done'`;

export function listSubmittedDocuments(tx, objectId) {
  return tx.prepare(`SELECT o.id AS object_id,o.name AS object_name,d->>'title' AS title,${signedFileMetadata} AS signed_file
    ${submittedFiles} AND o.id=?
    ORDER BY d->>'title',f.requirement_id`).all(objectId);
}

export async function readSubmittedDocumentFile(tx, fileId) {
  const file = await tx.prepare(`SELECT f.name,f.mime,f.bytes ${submittedFiles} AND f.id=?`).get(fileId);
  if (!file) fail(404, 'Файл документа не найден.');
  return file;
}

export async function employeeDocumentTasks(tx, actor, objectId = null) {
  if (!await canSubmitAssignedDocuments(tx, actor)) return [];
  const scope = objectId === null ? "o.stage='work_completed' AND o.closed_at IS NULL AND d->>'status'='pending'" : 'o.id=?';
  return tx.prepare(`SELECT o.id AS object_id,o.name AS object_name,d->>'id' AS id,d->>'title' AS title,
      d->>'due_date' AS due_date,d->>'status' AS status,
      (o.stage='work_completed' AND o.closed_at IS NULL AND f.id IS NULL) AS can_submit,
      CASE WHEN f.id IS NOT NULL AND d->>'status'='done' THEN
        ${canDownloadObjectDocuments(actor.permissions) ? signedFileMetadata : "jsonb_build_object('name',f.name)"} END AS signed_file
    FROM work_objects o CROSS JOIN LATERAL jsonb_array_elements(o.document_requirements) AS d
    LEFT JOIN object_document_files f ON f.object_id=o.id AND f.requirement_id=d->>'id'
    WHERE d->>'applicability'='required' AND d->>'responsible_employee_id'=?::text
      AND ${scope}
    ORDER BY due_date NULLS LAST,o.name,o.id,d->>'id'`).all(actor.employee_id, ...(objectId === null ? [] : [objectId]));
}
