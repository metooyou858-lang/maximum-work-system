import { canEditObjectDraftField, objectInput as readObjectInput } from './object-form.js';
import { auth, api } from '../shared/session.js';
import { manager } from '../management/manager-state.js';

export const editorState = {
  base: null,
  dialog: null,
  saving: false,
  closing: false,
  animations: [],
  pendingContractFile: null,
  paymentImport: null,
};

export function assigneesForObjectEditor(section, record) {
  return section === 'handover' && canEditObjectDraftField(auth.user.permissions, 'document_requirements', record)
    ? api('/api/manager/object-document-assignees', undefined, 'GET')
    : [];
}

export function objectInput(form) {
  return readObjectInput(form, editorState.base || manager.editing || {});
}
