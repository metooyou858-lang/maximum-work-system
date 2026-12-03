const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const textInput = (name,value,attributes) => `<input name="${name}" value="${escape(value)}" ${attributes}>`;
const field = (label,input,wide = false) => `<div class="control${wide ? ' report-control-wide' : ''}"><label>${label}</label>${input}</div>`;
const measure = (name,value,max = 100000) => textInput(name,value,`type="number" inputmode="numeric" min="1" max="${max}" step="1" required`);
const fileHint = kind => kind === 'drawing' ? 'PDF, JPG или PNG до 5 МБ' : 'JPG или PNG до 5 МБ';

function fileField(kind, label, saved) {
  const accept = kind === 'drawing' ? 'image/png,image/jpeg,application/pdf' : 'image/png,image/jpeg';
  return field(label,`<input type="file" name="${kind}" data-report-file="${kind}" accept="${accept}"
    data-file-id="${escape(saved?.id)}" data-file-name="${escape(saved?.name)}" ${saved?.id ? '' : 'required'}>
    <small data-file-status aria-live="polite">${escape(saved?.name || fileHint(kind))}</small>`,true);
}

export function measurementFields(row, work, catalog) {
  const linear = work.shape === 'linear';
  const drilling = work.shape === 'round' || !linear && ['drilling','combined'].includes(row.execution_method);
  const cutting = linear || work.shape !== 'round' && ['cutting','combined'].includes(row.execution_method);
  const enlargement = work.code === 'opening_enlargement';
  const equipment = catalog.equipment || [];
  const options = equipment.map(machine => `<option value="${escape(machine.id)}" data-serial="${escape(machine.serial_number)}"${String(machine.id) === String(row.equipment_id) ? ' selected' : ''}>${escape(machine.name)} · № ${escape(machine.serial_number)} · ${escape(machine.inventory_number)}</option>`).join('');
  const known = equipment.find(machine => String(machine.id) === String(row.equipment_id));
  const serial = String(row.equipment_serial ?? '').trim() ? row.equipment_serial : known?.serial_number;
  return (drilling ? field('Глубина сверления, мм',measure('depth_mm',row.depth_mm)) : '')
    + field('Материал конструкции',textInput('material',row.material,'maxlength="120" pattern=".*\\S.*" required'),true)
    + (options ? field('Машина на объекте',`<select name="equipment_id"><option value="">Ввести серийный номер</option>${options}</select>`,true) : '')
    + `<div class="control report-control-wide" data-serial-control${known ? ' hidden' : ''}><label>Серийный номер машины</label>${textInput('equipment_serial',serial,'maxlength="200" pattern=".*\\S.*" required')}</div>`
    + (enlargement ? field('Ширина до расширения, мм',measure('initial_width_mm',row.initial_width_mm,5000))
      + field('Высота до расширения, мм',measure('initial_height_mm',row.initial_height_mm,5000)) : '')
    + (cutting ? field('Длины резов, мм',textInput('cut_lengths_mm',Array.isArray(row.cut_lengths_mm) ? row.cut_lengths_mm.join(', ') : row.cut_lengths_mm,
      'placeholder="Например, 800, 600, 800" maxlength="9000" required') + '<small data-cut-total aria-live="polite"></small>',true) : '')
    + (cutting || enlargement ? fileField('photo','Фото выполненной работы',row.photo) : '')
    + (enlargement || work.code === 'nonstandard_opening' ? fileField('drawing','Размерный чертёж',row.drawing) : '');
}

function lengths(value) {
  const parts = String(value || '').trim().split(/[,;\s]+/);
  if (parts.length > 1000 || !parts.every(s => /^\d+$/.test(s) && Number(s) >= 1 && Number(s) <= 1000000)) return [];
  return parts.map(Number);
}

export function measurementPayload(item) {
  const values = Object.fromEntries(Object.entries(item).filter(([key,value]) => value !== '' && !['location_details_open','editor_panel','plan_item_id'].includes(key)));
  if (Object.hasOwn(values,'cut_lengths_mm')) values.cut_lengths_mm = lengths(values.cut_lengths_mm);
  return values;
}

export function reportAttachmentPayload(work,file,data_base64) {
  return {object_id:work.object_id,practice:Boolean(work.practice_object_id || work.practice_report_id),name:file.name,mime:file.type,data_base64};
}

export function bindMeasurements(form, work, api) {
  const redrawControls = form.querySelectorAll('#add-report-line,[data-work-select],[data-method-select],[data-remove-report-line],[data-repeat-parameters]');
  function setUploading(input, busy) {
    input.setAttribute('aria-busy',String(busy));
    const pending = Boolean(form.querySelector('[data-report-file][aria-busy="true"]'));
    for (const control of redrawControls) control.disabled = pending;
  }
  for (const select of form.querySelectorAll('[name="equipment_id"]')) {
    const control = select.closest('.report-line').querySelector('[data-serial-control]');
    const serial = control.querySelector('input');
    select.addEventListener('change',() => {
      serial.value = select.selectedOptions[0].dataset.serial || '';
      control.hidden = Boolean(select.value);
      if (!select.value) serial.focus();
    });
  }
  for (const input of form.querySelectorAll('[name="cut_lengths_mm"]')) {
    const total = input.parentElement.querySelector('[data-cut-total]');
    const quantity = input.closest('.report-line').querySelector('[data-cut-quantity]');
    const refresh = () => {
      const mm = lengths(input.value);
      input.setCustomValidity(input.value && !mm.length ? 'Введите длину каждого реза в миллиметрах через запятую.' : '');
      total.textContent = mm.length ? `Резов ${mm.length} · всего ${mm.reduce((sum,n) => sum + n,0).toLocaleString('ru-RU')} мм` : '';
      if (quantity) quantity.value = mm.length || '';
    };
    input.addEventListener('input',refresh);
    refresh();
  }
  for (const input of form.querySelectorAll('[data-report-file]')) {
    input.addEventListener('change',async () => {
      const file = input.files[0];
      const status = input.parentElement.querySelector('[data-file-status]');
      const setError = msg => { input.setCustomValidity(msg); status.textContent = msg; };
      if (!file) {
        setUploading(input,false);
        input.setCustomValidity('');
        status.textContent = input.dataset.fileName || fileHint(input.name);
        return;
      }
      input.dataset.fileId = '';
      input.dataset.fileName = '';
      input.required = true;
      if (file.size > 5 * 1024 * 1024) {
        setUploading(input,false);
        return setError('Размер файла превышает 5 МБ.');
      }
      setUploading(input,true);
      setError('Загружаем файл…');
      try {
        const encoded = await new Promise((resolve,reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(new Error('Не удалось прочитать файл.'));
          reader.readAsDataURL(file);
        });
        const record = await api('/api/employee/report-files',reportAttachmentPayload(work,file,encoded),'POST',60000);
        if (!input.isConnected || input.files[0] !== file) return;
        input.dataset.fileId = record.id;
        input.dataset.fileName = record.name;
        input.required = false;
        input.setCustomValidity('');
        status.textContent = record.name;
        input.dispatchEvent(new Event('input',{bubbles:true}));
      } catch (error) {
        if (input.isConnected && input.files[0] === file) {
          setError(error.message);
          input.dispatchEvent(new Event('input',{bubbles:true}));
        }
      } finally {
        if (input.files[0] === file) setUploading(input,false);
      }
    });
  }
}

export function measurementSummary(details = {}) {
  return [details.material,details.equipment_serial && `машина ${details.equipment_name ? details.equipment_name+' ' : ''}№ ${details.equipment_serial}`,
    details.depth_mm && `глубина сверления ${details.depth_mm} мм`,
    details.initial_width_mm && `до расширения ${details.initial_width_mm}×${details.initial_height_mm} мм`,
    details.cut_lengths_mm?.length && `резов ${details.cut_lengths_mm.length}: ${details.cut_lengths_mm.join(', ')} мм, всего ${details.total_cut_length_mm} мм`]
    .filter(Boolean).join(' · ');
}

export function measurementFiles(details = {}) {
  return ['photo','drawing'].filter(kind => details[kind]?.id).map(kind =>
    `<p><button type="button" class="location-details-toggle" data-download-report-file="${escape(details[kind].id)}">${kind === 'drawing' ? 'Размерный чертёж' : 'Фото работы'} · ${escape(details[kind].name)}</button></p>`).join('');
}

export function bindReportDownloads(root, api) {
  root.addEventListener('click',async event => {
    const button = event.target.closest('[data-download-report-file]');
    if (!button || button.disabled) return;
    button.disabled = true;
    try {
      const file = await api('/api/report-files/'+encodeURIComponent(button.dataset.downloadReportFile),undefined,'GET',60000);
      const blob = new Blob([Uint8Array.from(atob(file.data_base64),ch => ch.charCodeAt(0))],{type:file.mime});
      const link = document.createElement('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url),1000);
    } catch (error) {
      let notice = button.parentElement.querySelector('[role="alert"]');
      if (!notice) { notice = document.createElement('span'); notice.setAttribute('role','alert'); button.after(notice); }
      notice.textContent = error.message;
    } finally { button.disabled = false; }
  });
}
