import { normalizeContactPhone } from '../shared/phone.js';
import { canEditField } from '../shared/access-policy.js';
export const objectEditSectionFields = Object.freeze({
  information: Object.freeze(['official_name', 'name', 'contractor_name', 'description']),
  contacts: Object.freeze(['contact_name', 'contact_phone', 'customer_contacts', 'contact_details', 'contact_internal_notes']),
  contract: Object.freeze(['contract_number', 'contract_attachment', 'contract_concluded', 'work_without_contract', 'contract_details']),
  location: Object.freeze(['address', 'latitude', 'longitude', 'radius', 'address_verified']),
  payment: Object.freeze(['customer_inn', 'customer_kpp', 'customer_bank_name', 'customer_bank_bik', 'customer_bank_account', 'customer_correspondent_account', 'price_details']),
  handover: Object.freeze(['document_requirements']),
});
export const closedObjectDraftFields = Object.freeze(['contract_number', 'contract_concluded', 'work_without_contract', 'contract_attachment', 'document_requirements']);

export function canEditObjectDraftField(permissions, field, item = {}) {
  if (!canEditField(permissions, field)) return false;
  if (field === 'document_requirements' && !permissions.includes('manage_object_stages')) return false;
  return !item.closed_at || !closedObjectDraftFields.includes(field);
}

const text = value => String(value ?? '').trim();
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const phone = value => { try { return normalizeContactPhone(text(value)); } catch { return text(value); } };

export function contactLevelNames(contacts) {
  const names = new Map();
  for (const contact of contacts) {
    if (contact.level_id) continue;
    const level = Number(contact.level);
    if (Number.isInteger(level) && level >= 1 && level <= 99 && !names.get(level)) names.set(level, text(contact.level_name));
  }
  return names;
}

function contactMetadata({ level_id, level, level_name, call_note }) {
  const fields = {};
  if (level_id) fields.level_id = text(level_id);
  else if (Number(level)) {
    fields.level = Number(level);
    if (text(level_name)) fields.level_name = text(level_name);
  }
  if (text(call_note)) fields.call_note = text(call_note);
  return fields;
}

export function sameObjectValue(field, left, right) {
  if (field === 'contact_internal_notes') return JSON.stringify(canonical(left || {})) === JSON.stringify(canonical(right || {}));
  if (field === 'contact_phone') return phone(left) === phone(right);
  if (['latitude', 'longitude', 'radius', 'version'].includes(field)) return (left === '' || left == null ? null : Number(left)) === (right === '' || right == null ? null : Number(right));
  if (['address_verified', 'contract_concluded', 'work_without_contract'].includes(field)) return Boolean(Number(left)) === Boolean(Number(right));
  if (field === 'document_requirements' && (left == null || right == null)) return left == null && right == null;
  if (['customer_contacts', 'document_requirements'].includes(field)) {
    const normalized = value => {
      let rows = value || [];
      if (field === 'customer_contacts') {
        const names = contactLevelNames(rows);
        rows = rows.map(({ level_id, level, level_name, call_note, ...rest }) => ({
          ...rest, ...contactMetadata({ level_id, level, level_name: text(level_name) || names.get(Number(level)), call_note }),
        }));
      } else {
        rows = rows.map(row => ({
          ...Object.fromEntries(['id','type','title','applicability','status','note','due_date'].map(key => [key, text(row[key])])),
          responsible_employee_id: text(row.responsible_employee_id),
          responsible: row.responsible_employee_id ? '' : text(row.responsible),
        }));
      }
      return canonical(rows.map(row => Object.fromEntries(Object.entries(row).map(([key, item]) => [key, key === 'phone' ? phone(item) : typeof item === 'string' ? item.trim() : item]))));
    };
    return JSON.stringify(normalized(left)) === JSON.stringify(normalized(right));
  }
  return text(left) === text(right);
}

export function rebaseContactNotes(original, draft, latest, contacts) {
  const contactIds = new Set(contacts.map(contact => contact.id));
  const previousNotes = new Map(Object.entries(original || {}));
  const editedNotes = new Map(Object.entries(draft || {}));
  const notes = new Map(Object.entries(latest || {}).filter(([id]) => contactIds.has(id)));
  const conflicts = new Map();
  let removedContact = false;
  for (const id of new Set([...previousNotes.keys(), ...editedNotes.keys()])) {
    const previous = previousNotes.get(id) || '';
    const edited = editedNotes.get(id) || '';
    const saved = notes.get(id) || '';
    if (edited === previous || edited === saved) continue;
    if (!contactIds.has(id)) {
      removedContact = true;
      continue;
    }
    if (previous !== saved) conflicts.set(id, saved);
    if (edited) notes.set(id, edited);
    else notes.delete(id);
  }
  return { notes: Object.fromEntries(notes), conflicts: Object.fromEntries(conflicts), removedContact };
}



export function allowedDocumentAction(action, rows) {
  if (!action) return false;
  if (action.mode === 'add') return !rows?.some(row => row.id === action.id);
  if (action.mode === 'empty') return !rows?.length;
  const row = rows?.find(item => item.id === action.id);
  if (!row) return false;
  if (action.mode === 'assign') return row.status !== 'done' || (!row.signed_file && !row.responsible_employee_id);
  return action.mode === 'edit' || (action.mode === 'remove' && row.status !== 'done');
}

function editableDocumentKeys(mode, row) {
  if (mode === 'assign') return ['responsible_employee_id', 'responsible'];
  const keys = ['due_date', 'note'];
  if (row.status !== 'done' && row.type === 'other') keys.push('title');
  if (row.applicability === 'unknown' || (row.status !== 'done' && row.applicability !== 'required')) keys.push('applicability');
  return keys;
}

export function rebaseDocumentAction(action, original, draft, latest) {
  const available = allowedDocumentAction(action,latest);
  if (!available) return { rows: latest, available, conflict: false };
  const local = draft?.find(row => row.id === action.id);
  if (action.mode === 'add') return { rows: [...(latest ?? []),local], available, conflict: false };
  if (action.mode === 'empty') return { rows: draft, available, conflict: false };
  const before = original.find(row => row.id === action.id);
  const saved = latest.find(row => row.id === action.id);
  if (action.mode === 'remove') return {rows:latest,available,conflict:!sameObjectValue('document_requirements',[before],[saved])};
  let conflict = false;
  const merged = {...saved};
  for (const key of editableDocumentKeys(action.mode,saved)) {
    if (text(before[key]) === text(local[key]) || text(saved[key]) === text(local[key])) continue;
    if (text(before[key]) !== text(saved[key])) conflict = true;
    merged[key] = local[key];
  }
  return {rows:latest.map(row => row.id === action.id ? merged : row),available,conflict};
}

function documentOperationInput(form, rows) {
  const {documentAction: mode, requirementId: id} = form.dataset;
  if (mode === 'empty') return form.querySelector('#object-no-documents').checked ? [] : null;
  if (mode === 'remove') {
    const remaining = rows.filter(row => row.id !== id);
    return remaining.length ? remaining : null;
  }
  const base = rows?.find(row => row.id === id);
  const result = base ? {...base} : {id, status:'pending', applicability:'required', responsible:'', note:''};
  const field = key => form.querySelector(`[data-document-field="${key}"]`);
  for (const key of ['type','title','applicability','note','due_date']) {
    const control = field(key);
    if (control) result[key] = text(control.value) || (key === 'due_date' ? null : '');
  }
  const person = field('responsible_employee_id');
  if (person && person.value !== 'legacy' && (text(base?.responsible_employee_id) !== person.value || (!person.value && base?.responsible))) {
    result.responsible_employee_id = person.value || null;
    result.responsible = '';
  }
  return base ? rows.map(row => row.id === id ? result : row) : [...(rows ?? []),result];
}

export function objectInput(form, base = {}) {
  const data = new FormData(form);
  const allowed = [...new Set(Object.values(objectEditSectionFields).flat()), 'version', 'address_confirmed'];
  const input = Object.fromEntries(allowed.filter(key => data.has(key)).map(key => [key, data.get(key)]));
  for (const key of ['latitude', 'longitude', 'radius', 'version']) if (Object.hasOwn(input, key)) input[key] = input[key] === '' ? null : Number(input[key]);
  if (Object.hasOwn(input, 'address_confirmed')) { input.address_verified = input.address_confirmed === 'true'; delete input.address_confirmed; }
  const concluded = form.querySelector('#contract_concluded');
  if (concluded && !concluded.disabled) input.contract_concluded = concluded.checked;
  const withoutContract = form.querySelector('#work_without_contract');
  if (withoutContract && !withoutContract.disabled) input.work_without_contract = withoutContract.checked;
  const primaryPosition = form.querySelector('#primary-contact-position');
  if (primaryPosition && !primaryPosition.disabled) {
    const metadata = (id, select, note) => {
      const previous = base.customer_contacts?.find(contact => contact.id === id);
      if (select?.value === 'legacy' && select.dataset?.legacyLevel) {
        return contactMetadata({ level: select.dataset.legacyLevel, level_name: select.dataset.legacyName, call_note: note });
      }
      if (!select || select.disabled || select.value === 'legacy') return contactMetadata({ ...previous, call_note: note });
      const fields = contactMetadata({ level_id: select.value, call_note: note });
      if (!select.value && (previous?.level_id || previous?.level)) fields.level_id = null;
      return fields;
    };
    const primaryId = primaryPosition.dataset?.contactId || base.customer_contacts?.[0]?.id || 'primary';
    const primary = {
      id: primaryId, position: text(primaryPosition.value),
      name: text(input.contact_name), phone: text(input.contact_phone), show_to_workers: Boolean(form.querySelector('#primary-contact-show')?.checked),
      ...metadata(primaryId, form.querySelector('#primary-contact-level'), form.querySelector('#primary-contact-call-note')?.value),
    };
    const extras = [...form.querySelectorAll('[data-object-contact-row]')].map(row => {
      const get = field => row.querySelector(`[data-contact-field="${field}"]`);
      return { id: row.dataset.contactId, position: text(get('position')?.value), name: text(get('name')?.value), phone: text(get('phone')?.value), show_to_workers: Boolean(get('show_to_workers')?.checked), ...metadata(row.dataset.contactId, get('level_id'), get('call_note')?.value) };
    });
    input.customer_contacts = [primary, ...extras].filter(row => row.name || row.phone || row.position || row.show_to_workers);
    input.contact_name = input.customer_contacts[0]?.name || '';
    input.contact_phone = input.customer_contacts[0]?.phone || '';
  }
  if (form.dataset?.documentAction && allowedDocumentAction({mode:form.dataset.documentAction,id:form.dataset.requirementId},base.document_requirements)) {
    input.document_requirements = documentOperationInput(form, base.document_requirements);
  }
  const section = form.dataset?.objectSection;
  if (section === 'contacts') {
    const controls = [...form.querySelectorAll('[data-contact-internal-note]')];
    if (controls.length) {
      const notes = new Map(Object.entries(base.contact_internal_notes || {}));
      const currentIds = input.customer_contacts && new Set(input.customer_contacts.map(contact => contact.id));
      if (currentIds) {
        for (const id of notes.keys()) if (!currentIds.has(id)) notes.delete(id);
      }
      for (const control of controls) {
        const id = control.dataset.contactInternalNote;
        const value = text(control.value);
        if (!value) notes.delete(id);
        else if (!currentIds || currentIds.has(id) || value !== base.contact_internal_notes?.[id]) notes.set(id, value);
      }
      input.contact_internal_notes = Object.fromEntries(notes);
    }
  }
  if (base.id && section) {
    const fields = objectEditSectionFields[section] || [];
    return Object.fromEntries(Object.entries(input).filter(([key]) => key === 'version' || fields.includes(key)));
  }
  return input;
}
