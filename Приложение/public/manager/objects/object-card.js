import { can, auth, api, apiRoot } from '../shared/session.js';
import { escapeHtml } from '../shared/html.js';
import { objectDetails } from './object-editor.js';
import { objectViewHistory } from './object-history.js';
import { manager } from '../management/manager-state.js';
import { editorState } from './editor-state.js';
import { root } from '../shared/cabinet-dom.js';
import { animateObjectEntry } from './card-motion.js';
import { mountObjectMaterials } from './object-materials.js';
import { bindContractDownloads } from './editor-collections.js';
import { openObjectReports } from './object-reports.js';
import { bindDocumentSubmissions, signedFileControl } from '../shared/document-submission.js';
import { showErrorMessage } from '../shared/status-message.js';
import { mountDocumentTasks } from '../employee/employee-cabinet.js';
import { bindObjectWarehouse } from '../warehouse/warehouse-view.js';
import { loadSupplyView } from '../warehouse/supply-loader.js';
import { objectEditSectionFields } from './object-form.js';

let materialsController = null;

function submittedFileList(rows) {
  return `<ul class="object-document-list">${rows.map(({ title, signed_file }) => `
    <li class="object-document-with-file">
      <div><strong class="handover-name">${escapeHtml(title)}</strong>
        <span class="handover-file-name">${escapeHtml(signed_file.name)}</span></div>
      ${signedFileControl(signed_file, { compact: true })}
    </li>`).join('')}</ul>`;
}

function objectProductionActions(item) {
  const checks = item.completion_checks || {};
  const disabled = (key) => (checks[key] === false ? ' disabled' : '');
  const actions = {
    request: can('manage_object_stages')
      ? '<button class="primary" data-object-stage="preparation" type="button">Начать подготовку</button>'
      : '',
    preparation: can('release_objects')
      ? `<button class="primary" id="release-object" type="button"${disabled('can_release')}>Передать в производство</button>`
      : '',
    production: can('manage_object_stages')
      ? `<button class="primary" data-object-stage="work_completed" type="button"${disabled('can_complete_work')}>Завершить физические работы</button>`
      : '',
    work_completed: `${!item.closed_at && can('manage_object_stages') && can('release_objects') && can('view_work_reports') && can('edit_object_contract') ? `<button class="primary" id="close-object" type="button"${disabled('can_close')}>Закрыть объект</button>` : ''}${can('manage_object_stages') && can('release_objects') ? `<button data-object-stage="production" type="button"${disabled('can_reopen')}>Возобновить работы</button>` : ''}`,
  };
  return `<section class="object-production"><div id="object-action-error" role="alert"></div>${actions[item.stage] || ''}</section>`;
}

function objectStageDetails(item) {
  const checks = item.completion_checks || {};
  const contract = Object.hasOwn(checks, 'contract_ready')
    ? checks.contract_ready
      ? 'Договор прикреплён, заключение подтверждено.'
      : item.work_without_contract === true
        ? 'Работа без договора разрешена.'
        : 'Для допуска прикрепите договор и подтвердите его заключение либо разрешите работу без договора.'
    : 'Допуск проверяется сотрудником с правами на договор.';
  const remaining = [];
  if (checks.documents_unknown)
    remaining.push(
      item.document_requirements === null
        ? 'Определите комплект документов для сдачи.'
        : `Не уточнены требования к документам: ${Number(checks.documents_unknown)}.`,
    );
  if (checks.documents_pending) remaining.push(`Требуется сдать документов: ${Number(checks.documents_pending)}.`);
  if (checks.reports_pending) remaining.push(`Не сданы отчёты сотрудников: ${Number(checks.reports_pending)}.`);
  const finish = item.closed_at
    ? `Объект закрыт ${new Date(item.closed_at).toLocaleString('ru-RU')}.`
    : item.stage === 'work_completed'
      ? remaining.join(' ') ||
        (checks.can_close
          ? 'Отчёты и требуемые документы сданы. Можно подтвердить закрытие остальных обязательств.'
          : 'Полное закрытие выполняется сотрудником с соответствующими правами.')
      : 'Завершение физических работ и закрытие объекта учитываются отдельно.';
  return {
    request: `<p>Создан ${escapeHtml(new Date(item.created_at).toLocaleDateString('ru-RU'))}.</p>`,
    preparation: `<p>${escapeHtml(contract)}</p>`,
    production: `<p>${item.released_at ? `Передан ${escapeHtml(new Date(item.released_at).toLocaleString('ru-RU'))}.` : 'Начало работ доступно после допуска.'}</p>`,
    work_completed: `<p>${item.completed_at ? `Физические работы завершены ${escapeHtml(new Date(item.completed_at).toLocaleDateString('ru-RU'))}. ` : ''}${escapeHtml(finish)}</p>`,
  };
}

export function objectCard(item) {
  return `<section class="page detail-page object-page">${objectDetails(item, escapeHtml, { permissions: auth.user.permissions, employeeId: auth.user.employee_id, productionActions: objectProductionActions(item), stageDetails: objectStageDetails(item), viewHistory: objectViewHistory(item, can) })}</section>`;
}

export function unmountObjectMaterials() {
  materialsController?.destroy();
  materialsController = null;
}

export function createObjectCard(render, showObjectEditor) {
  async function changeObjectStage(event) {
    const button = event.currentTarget;
    const stage = button.dataset.objectStage;
    if (
      stage === 'work_completed' &&
      !confirm(
        'Подтвердите, что физические работы на объекте закончены. Несданные отчёты и документы останутся обязательствами до полного закрытия.',
      )
    )
      return;
    button.disabled = true;
    try {
      const saved = await api(`/api/manager/objects/${manager.viewing.id}/${stage ? 'stage' : 'release'}`, {
        version: Number(manager.viewing.version),
        ...(stage ? { stage } : {}),
        ...(stage === 'work_completed' ? { physical_completion_confirmed: true } : {}),
      });
      manager.viewing = saved;
      manager.items = manager.items.map((item) => (item.id === saved.id ? saved : item));
      render();
    } catch (error) {
      button.disabled = false;
      document.querySelector('#object-action-error').textContent = error.message;
    }
  }

  async function closeCompletedObject(event) {
    if (
      !confirm(
        'Отчёты и требуемые документы сданы. Подтвердите, что остальные обязательства по объекту, включая расчёты, также закрыты. Это отметка ответственного сотрудника; финансовый расчёт автоматически не выполняется.',
      )
    )
      return;
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const saved = await api(`/api/manager/objects/${manager.viewing.id}/close`, {
        version: Number(manager.viewing.version),
        confirm_obligations: true,
      });
      manager.viewing = saved;
      manager.items = manager.items.map((item) => (item.id === saved.id ? saved : item));
      render();
    } catch (error) {
      button.disabled = false;
      document.querySelector('#object-action-error').textContent = error.message;
    }
  }

  async function refreshSubmittedDocuments(panel, objectId) {
    try {
      const updated = await api(`/api/manager/objects/${objectId}`, undefined, 'GET');
      if (!panel.isConnected || manager.viewing?.id !== objectId) return;
      manager.viewing = updated;
      manager.items = manager.items.map((item) => (item.id === objectId ? updated : item));
      if (editorState.dialog) {
        editorState.dialog.refreshCard = true;
        return;
      }
      render();
    } catch {
      if (!panel.isConnected) return;
      let retry = panel.querySelector('[data-refresh-submission]');
      if (!retry) {
        panel.insertAdjacentHTML(
          'beforeend',
          '<p role="status">Файл сохранён. Не удалось обновить карточку.</p><button type="button" data-refresh-submission>Обновить карточку</button>',
        );
        retry = panel.querySelector('[data-refresh-submission]');
      }
      retry.onclick = () => refreshSubmittedDocuments(panel, objectId);
    }
  }

  function mountObjectCard() {
    const materialPanel = root.querySelector('[data-object-materials]');
    const onSummaryReady = animateObjectEntry();
    if (materialPanel && manager.current === 'objects' && manager.viewing)
      materialsController = mountObjectMaterials(materialPanel, {
        objectId: manager.viewing.id,
        getToken: () => auth.token,
        api,
        canEdit: () => can('edit_objects'),
        onSummaryReady,
      });
    if (manager.current === 'objects' && manager.viewing) {
      bindContractDownloads(root);
      const reports = root.querySelector('[data-object-reports]');
      reports?.addEventListener('click', () => openObjectReports(manager.viewing, reports));
      const objectId = manager.viewing.id,
        closed = Boolean(manager.viewing.closed_at);
      const documentOptions = { api, apiRoot, getToken: () => auth.token, permissions: auth.user.permissions };
      const submittedFiles = root.querySelector('[data-object-submitted-files]');
      let filesRequest = 0;
      async function loadSubmittedFiles(retry) {
        const request = ++filesRequest;
        if (retry) retry.currentTarget.disabled = true;
        try {
          const rows = await api(`/api/manager/submitted-documents?object_id=${encodeURIComponent(objectId)}`, undefined, 'GET');
          if (!submittedFiles.isConnected || request !== filesRequest) return;
          submittedFiles.innerHTML = rows.length ? submittedFileList(rows) : '<p class="object-placeholder">Сданных файлов пока нет.</p>';
          bindDocumentSubmissions(submittedFiles, documentOptions);
        } catch (error) {
          if (!submittedFiles.isConnected || request !== filesRequest) return;
          showErrorMessage(submittedFiles, error.message, {
            retryLabel: error.status === 403 ? undefined : 'Повторить загрузку',
            onRetry: loadSubmittedFiles,
          });
        }
      }
      if (submittedFiles) void loadSubmittedFiles();
      void mountDocumentTasks(root.querySelector('[data-document-tasks]'), {
        ...documentOptions, separateSubmittedFiles: Boolean(submittedFiles),
        onSubmitted: submittedFiles ? loadSubmittedFiles : undefined,
      });
      const handover = root.querySelector('.object-completion-documents');
      if (handover)
        bindDocumentSubmissions(handover, {
          ...documentOptions,
          onSubmitted: () => refreshSubmittedDocuments(handover, objectId),
        });
      const canRequest = can('view_objects') && can('manage_supply_requests');
      bindObjectWarehouse(root, {
        objectId,
        objectName: manager.viewing.official_name || manager.viewing.name,
        api,
        onSupply: canRequest
          ? (target, createOnOpen) => loadSupplyView(target, 'bindObjectSupply', { objectId, closed, createOnOpen })
          : null,
      });
    }
    document.querySelector('#edit-handover-documents')?.addEventListener('click', () => {
      editorState.base = { ...manager.viewing };
      manager.editing = { ...manager.viewing };
      showObjectEditor('handover');
    });
    document.querySelectorAll('[data-object-edit-section]').forEach((button) =>
      button.addEventListener('click', () => {
        const section = button.dataset.objectEditSection;
        if (!Object.hasOwn(objectEditSectionFields, section)) return;
        editorState.base = { ...manager.viewing };
        manager.editing = { ...manager.viewing };
        showObjectEditor(section);
      }),
    );
    document.querySelector('#release-object')?.addEventListener('click', changeObjectStage);
    document
      .querySelectorAll('[data-object-stage]')
      .forEach((button) => button.addEventListener('click', changeObjectStage));
    document.querySelector('#close-object')?.addEventListener('click', closeCompletedObject);
  }
  return mountObjectCard;
}
