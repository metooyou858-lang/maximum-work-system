import { showErrorMessage } from '../shared/status-message.js';
import { can, api } from '../shared/session.js';
import { resources } from '../management/resources.js';
import {
  warehousePopupHeader,
  warehousePopup,
  canMoveEquipment,
  equipmentMoveLabel,
  canCancelEquipmentHandoff,
  equipmentLocationFacts,
  warehouseEquipmentHistory,
  openOperation,
} from './warehouse-view.js';
import { storeRoute } from '../management/route.js';
import { escapeHtml } from '../shared/html.js';
import { manager } from '../management/manager-state.js';
import { warehouseState } from './warehouse-state.js';

export const equipmentMovements = (rows, id) => rows?.filter((row) => String(row.equipment_id) === String(id));

export const warehouseEquipmentRequests = new WeakMap();

export function openWarehouseEquipment(
  panel,
  { id = null, trigger, refresh, history, mode = 'view', fromLink = false } = {},
) {
  if (
    !can('manage_equipment') ||
    !panel.isConnected ||
    warehouseEquipmentRequests.has(panel) ||
    panel.querySelector('dialog[open]')
  )
    return;
  const equipment = resources.equipment;
  const endpoint = `/api/manager/equipment${id == null ? '' : `/${encodeURIComponent(id)}`}`;
  const creating = id == null;
  let editingUnit = creating || mode === 'edit';
  let saving = false;
  let unit, places;
  const dialog = document.createElement('dialog');
  dialog.className = 'object-edit-dialog warehouse-dialog warehouse-equipment-detail';
  const titleId = 'warehouse-equipment-detail-title';
  dialog.setAttribute('aria-labelledby', titleId);
  dialog.innerHTML = `${warehousePopupHeader(creating ? equipment.action : equipment.title, '', titleId)}<form class="object-edit-form"><div class="object-edit-fields"></div><footer class="object-edit-footer" hidden><div class="form-actions"></div></footer></form>`;
  const popup = warehousePopup(dialog, { onDismiss: () => close(), canDismiss: () => !saving });
  const heading = dialog.querySelector('h2');
  const form = dialog.querySelector('form');
  const fields = form.querySelector('.object-edit-fields');
  const footer = form.querySelector('footer');
  const actions = footer.querySelector('.form-actions');
  const currentPlace = () => places.find((place) => String(place.id) === String(unit.warehouse_place_id));
  const placeName = () => currentPlace()?.name || unit.place_name;
  const canMove = () => unit.id && can('manage_warehouse') && canMoveEquipment(unit, places);

  function finishClose(savedId) {
    dialog.remove();
    if (!panel.isConnected) return;
    if (fromLink) storeRoute();
    const retry = panel.querySelector('[data-retry]');
    if (retry) {
      retry.focus();
      return;
    }
    const card =
      savedId == null ? null : panel.querySelector(`[data-open-equipment="${CSS.escape(String(savedId))}"]`);
    const original = trigger?.isConnected ? trigger : null;
    const fallback =
      panel.querySelector('[data-create-equipment]') || panel.querySelector('[data-view][aria-pressed="true"]');
    (card || original || fallback)?.focus({ preventScroll: true });
  }

  function close(savedId = unit?.id ?? id) {
    if (!dialog.open || popup.closing) return;
    warehouseEquipmentRequests.get(panel)?.();
    popup.close(() => finishClose(savedId));
  }

  function showLoaded() {
    heading.textContent = creating ? equipment.action : editingUnit ? 'Редактировать оборудование' : unit.name;
    footer.hidden = false;
    let move = canMove()
      ? `<button type="button" data-operation="move" data-id="${escapeHtml(unit.id)}">${escapeHtml(equipmentMoveLabel(unit, places))}</button>`
      : '';
    if (can('manage_warehouse') && canCancelEquipmentHandoff(unit)) {
      move = `<button type="button" data-operation="cancel_handoff" data-id="${escapeHtml(unit.id)}" data-place="${escapeHtml(unit.pending_transfer_id)}">Отменить передачу</button>`;
    }
    if (editingUnit) {
      const openPlaces = places.filter((place) => !place.closed && place.kind !== 'object');
      const controls = equipment.fields
        .map(
          ([key, label]) =>
            `<label>${label}<input name="${key}" type="text" maxlength="200"${key === 'serial_number' ? '' : ' required'} value="${escapeHtml(unit[key])}"></label>`,
        )
        .join('');
      const placeControl = creating
        ? `<label>Место хранения<select name="warehouse_place_id" required${openPlaces.length ? '' : ' disabled'}><option value="">${openPlaces.length ? 'Выберите место' : 'Нет доступных мест хранения'}</option>${openPlaces.map((place) => `<option value="${escapeHtml(place.id)}">${escapeHtml(place.name)}</option>`).join('')}</select></label>`
        : `<p class="warehouse-form-context"><strong>Место хранения</strong><span data-equipment-location>${escapeHtml(placeName() || 'Не указано')}</span></p>`;
      fields.innerHTML = `${controls}${placeControl}<p role="alert"></p>`;
      actions.innerHTML = `${move}<button type="button" data-cancel-equipment>Отмена</button><button class="primary" type="submit"${creating && !openPlaces.length ? ' disabled' : ''}>${creating ? 'Создать карточку' : 'Сохранить изменения'}</button>`;
    } else {
      const values = equipment.fields.filter(([key]) => key !== 'name').map(([key, label]) => [label, unit[key]]);
      const details =
        equipmentLocationFacts(unit, places) +
        values
          .map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value || 'Не указано')}</dd></div>`)
          .join('');
      const trail = warehouseEquipmentHistory(history);
      fields.innerHTML = `<section class="object-panel object-edit-wide"><h3 class="object-section-title">Паспорт оборудования</h3><dl class="warehouse-passport-fields">${details}</dl></section>${trail}`;
      actions.innerHTML = `${move}<button class="primary" type="button" data-edit-equipment>Редактировать</button>`;
    }
  }

  async function loadUnit(source) {
    if (warehouseEquipmentRequests.has(panel)) return;
    const previousBusy = source?.getAttribute('aria-busy');
    const clearRequest = () => {
      warehouseEquipmentRequests.delete(panel);
      if (previousBusy == null) source?.removeAttribute('aria-busy');
      else source.setAttribute('aria-busy', previousBusy);
    };
    warehouseEquipmentRequests.set(panel, clearRequest);
    source?.setAttribute('aria-busy', 'true');
    let result, failure;
    try {
      result = await Promise.all([
        api('/api/manager/equipment/places', undefined, 'GET'),
        creating ? {} : api(endpoint, undefined, 'GET'),
      ]);
    } catch (error) {
      failure = error;
    }
    if (warehouseEquipmentRequests.get(panel) !== clearRequest) return;
    clearRequest();
    if (
      !panel.isConnected ||
      manager.current !== 'warehouse' ||
      warehouseState.view !== 'equipment' ||
      popup.closing
    )
      return;
    if (!dialog.open && panel.querySelector('dialog[open]')) return;
    if (failure) {
      showErrorMessage(fields, failure.message, {
        className: '',
        retryLabel: 'Повторить загрузку',
        retryData: 'retryEquipment',
      });
    } else {
      const [locations, record] = result;
      places = locations.places;
      unit = record;
      showLoaded();
    }
    if (!dialog.open) {
      panel.append(dialog);
      popup.open();
    }
    const focus = failure
      ? fields.querySelector('[data-retry-equipment]')
      : editingUnit
        ? form.elements.name
        : heading;
    focus.focus({ preventScroll: true });
  }

  function moveUnit(button) {
    const scrollTop = fields.scrollTop;
    let latest;
    let needsRefresh = false;
    popup.close(
      () => {
        if (!dialog.isConnected) return;
        openOperation(
          panel,
          button,
          { equipment: [{ ...unit, place_name: placeName() }], places },
          api,
          async (quiet, options) => {
            latest = await refresh(quiet, options);
            needsRefresh = options?.afterOperation && !latest;
            return latest;
          },
          {
            replacing: true,
            keepLayer: () => !needsRefresh,
            onClose: (updated) => {
              if (!dialog.isConnected) return;
              if (needsRefresh) {
                finishClose(unit.id);
                return;
              }
              places = latest?.places || places;
              history = equipmentMovements(latest?.equipment_movements, unit.id) ?? history;
              const located = latest?.equipment.find((row) => String(row.id) === String(unit.id)) || updated;
              if (located) {
                unit = { ...unit, ...located };
                if (editingUnit) {
                  fields.querySelector('[data-equipment-location]').textContent = placeName() || 'Не указано';
                  button.hidden =
                    button.dataset.operation === 'cancel_handoff' ? !canCancelEquipmentHandoff(unit) : !canMove();
                } else showLoaded();
              }
              popup.open({ replacing: true });
              (actions.querySelector('[data-operation="move"]:not([hidden])') || heading).focus({
                preventScroll: true,
              });
              fields.scrollTop = scrollTop;
            },
          },
        );
      },
      { replacing: true },
    );
  }

  dialog.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || saving || popup.closing) return;
    if (button.hasAttribute('data-retry-equipment')) loadUnit(button);
    else if (button.hasAttribute('data-edit-equipment')) {
      editingUnit = true;
      showLoaded();
      form.elements.name.focus({ preventScroll: true });
    } else if (button.hasAttribute('data-cancel-equipment')) {
      if (creating || mode === 'edit') close();
      else {
        editingUnit = false;
        showLoaded();
        actions.querySelector('[data-edit-equipment]').focus({ preventScroll: true });
      }
    } else if (['move', 'cancel_handoff'].includes(button.dataset.operation)) moveUnit(button);
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving || popup.closing || !dialog.open || !editingUnit || !unit || !form.reportValidity()) return;
    const input = Object.fromEntries(new FormData(form));
    const controls = [...dialog.querySelectorAll('input, select, button')].filter((control) => !control.disabled);
    const submit = actions.querySelector('[type="submit"]');
    const errorNotice = fields.querySelector('[role="alert"]');
    const submitLabel = submit.textContent;
    saving = true;
    controls.forEach((control) => {
      control.disabled = true;
    });
    form.setAttribute('aria-busy', 'true');
    submit.textContent = 'Сохраняем…';
    errorNotice.textContent = '';
    let saved;
    try {
      saved = await api(endpoint, input, creating ? 'POST' : 'PUT');
    } catch (error) {
      if (!dialog.isConnected) return;
      errorNotice.textContent = error.message;
      controls.forEach((control) => {
        control.disabled = false;
      });
      form.removeAttribute('aria-busy');
      submit.textContent = submitLabel;
      saving = false;
      submit.focus();
      return;
    }
    if (!dialog.isConnected) return;
    try {
      await refresh(true, { afterOperation: true });
    } finally {
      close(saved.id);
    }
  });
  loadUnit(trigger || panel.querySelector('[data-view="equipment"]'));
}
