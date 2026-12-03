import { escapeHtml as escape } from '../shared/html.js';
const amount = new Intl.NumberFormat('ru-RU',{maximumFractionDigits:3});
const list = rows => '<ul class="ec-stock-list">' + rows.map(row => '<li>'+row+'</li>').join('') + '</ul>';
const title = row => '<strong>'+escape(row.name)+'</strong> <small>'+escape(row.inventory_number)+'</small>';
const action = (label, value='') => '<button type="submit" class="ec-secondary" value="'+value+'">'+label+'</button>';
const reload = '<button type="button" class="ec-secondary" data-stock-reload>Обновить комплект</button>';
const clock = new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Vladivostok',dateStyle:'short',timeStyle:'short'});
function time(value) {
  return '<time datetime="'+escape(value)+'">'+escape(clock.format(new Date(value)))+'</time>';
}

export function personalStockView(data) {
  const incoming = data.incoming.map(row => title(row) + '<p>Передаёт '+escape(row.from_name)+' · '+time(row.opened_at)+'</p>' +
    '<form data-handoff="'+escape(row.id)+'"><label>Замечание <span>(необязательно)</span><textarea name="note" maxlength="1000"></textarea></label>'+
    '<label>Фотография <span>(необязательно)</span><input type="file" name="photo" accept="image/jpeg,image/png"></label>'+
    '<div class="ec-stock-actions">'+action('Принять','accepted')+action('Отказаться','refused')+'</div></form>');
  const options = data.recipients.map(row=>'<option value="'+escape(row.id)+'">'+escape(row.name)+'</option>').join('');
  const units = data.equipment.map(row => {
    let control = '';
    const transferForm='<form data-transfer="'+escape(row.id)+'" data-custody-revision="'+escape(row.custody_revision)+'"';
    if (row.pending_transfer_id) {
      control = '<p>Ожидает приёмки · '+escape(row.pending_recipient_name)+'</p>';
      if (!row.supply_shipment_line_id) control+='<form data-handoff="'+escape(row.pending_transfer_id)+'">'+action('Отменить передачу','cancelled')+'</form>';
    } else if (row.transport_destination_kind) {
      const toService=row.transport_destination_kind==='service';
      control='<p>В пути '+(toService?'в сервис':'на базу')+'</p>'+transferForm+' data-arrive="'+escape(row.transport_destination_kind)+'">'+
        action(toService?'Сдал в сервис':'Сдал на базу')+'</form>';
    } else if (row.supply_shipment_line_id) control='<p>В пути по заявке снабжения</p>';
    else control='<details><summary>Передать или перевезти</summary>'+transferForm+'><label>Действие<select name="recipient" required><option value="">Выберите действие</option>'+
      (options?'<optgroup label="Передать сотруднику">'+options+'</optgroup>':'')+
      '<optgroup label="Начать перевозку"><option value="to-service">Везу в сервис</option><option value="to-base">Везу на базу</option></optgroup>'+
      '<option value="base">Уже сдал на базу</option></select></label>'+action('Подтвердить')+'</form></details>';
    return title(row)+control;
  });
  const items = data.items.filter(row=>Number(row.quantity)>0).map(row=>'<strong>'+escape(row.name)+'</strong> <span>'+amount.format(Number(row.quantity))+' '+escape(row.unit)+'</span>');
  const history=data.history.map(row=> title(row)+'<p>'+escape(row.from_name)+' → '+escape(row.to_name)+' · '+
    ({accepted:'Принято',refused:'Отказ от приёма',cancelled:row.shipment_line_id?'Возврат по доставке':'Передача отменена'}[row.status] || '')+'</p>'+
    '<small>Передача '+time(row.opened_at)+' · Решение '+time(row.resolved_at)+'</small>'+
    (row.note ? '<p>'+escape(row.note)+'</p>' : '')+(row.has_photo ? '<button type="button" class="ec-secondary" data-handoff-photo="'+escape(row.id)+'">Посмотреть фото</button>':''));
  return reload+(incoming.length ? '<h3>Ожидают моей приёмки</h3>'+list(incoming) : '') +
    '<h3>Расходники</h3>'+(items.length ? list(items) : '<p>Выданных расходников пока нет.</p>')+
    '<h3>Оборудование</h3>'+(units.length ? list(units) : '<p>За вами пока не числится оборудование.</p>')+
    (history.length ? '<details><summary>История передач</summary>'+list(history)+'</details>':'');
}

async function readPhoto(file) {
  if (!file?.size) return undefined;
  if (!['image/jpeg','image/png'].includes(file.type) || file.size > 5*1024*1024) throw new Error('Выберите JPG или PNG размером до 5 МБ.');
  const value = await new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(new Error('Не удалось прочитать фото.'));
    reader.readAsDataURL(file);
  });
  return {name:file.name,mime:file.type,data_base64:value.split(',')[1]};
}

// null означает, что сервер подтвердил передачу, но браузер сохранил старый номер.
const transferCommands = new Map();
// До появления версии владения в хранилище лежал только UUID.
const storedTransferPattern = /^(?:(?<revision>\d+:\d+)\/)?(?<command>[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

function prepareTransfer(key, revision, confirmedLegacyCommand) {
  if (!/^\d+:\d+$/.test(revision)) {
    throw new Error('Передача не отправлена. Обновите комплект, чтобы проверить текущее состояние техники.');
  }
  let stored = transferCommands.get(key);
  if (stored === undefined) {
    try {
      stored = sessionStorage.getItem(key);
    } catch {
      throw new Error('Передача не отправлена. Разрешите сайту читать данные вкладки и повторите действие.');
    }
  }
  const previous = storedTransferPattern.exec(stored)?.groups;
  if (stored && !previous) {
    throw new Error('Передача не отправлена. Номер предыдущей операции повреждён. Сверьте комплект и историю передач.');
  }
  const legacy = previous && !previous.revision;
  if (legacy && previous.command !== confirmedLegacyCommand) return {legacyCommand:previous.command};
  const retry = legacy || previous?.revision === revision;
  const command = retry ? previous.command : crypto.randomUUID();
  const record = revision + '/' + command;
  if (stored !== record) {
    try {
      sessionStorage.setItem(key, record);
    } catch {
      throw new Error('Передача не отправлена. Не удалось сохранить номер операции в браузере. Проверьте настройки хранения данных и повторите действие.');
    }
  }
  transferCommands.set(key, record);
  return {command, record, retry};
}

function finishTransfer(key, record) {
  // При повторном открытии экрана ответ на один запрос может прийти дважды.
  if (transferCommands.get(key) !== record) return '';
  try {
    sessionStorage.removeItem(key);
  } catch {
    try {
      // Пустая запись позволяет начать новую передачу после перезагрузки.
      sessionStorage.setItem(key, '');
    } catch {
      transferCommands.set(key, null);
      return 'Браузер не смог очистить номер операции. Для новой передачи разрешите сайту сохранять данные.';
    }
    transferCommands.delete(key);
    return 'Браузер не смог удалить запись. Номер завершённой операции сброшен.';
  }
  transferCommands.delete(key);
  return '';
}

export async function mountPersonalStock(panel, api) {
  let busy=false;
  let employeeId;
  const content=panel.querySelector('[data-stock-content]');
  const message=panel.querySelector('[data-stock-message]');
  const refresh=async () => {
    const data=await api('/api/employee/stock',undefined,'GET');
    employeeId=data.employee_id;
    if (panel.isConnected) content.innerHTML=personalStockView(data);
  };
  panel.addEventListener('submit',async event=>{
    const form=event.target;
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    busy=true;
    form.inert=true;
    message.textContent='';
    let saved=false;
    let submittingTransfer=false;
    let savedMessage='Сохранено.';
    try {
      if (form.hasAttribute('data-transfer')) {
        const recipient=form.elements.recipient?.value;
        let input;
        if (form.dataset.arrive) input={action:'arrive',destination:form.dataset.arrive};
        else if (recipient.startsWith('to-')) input={action:'depart',destination:recipient.slice(3)};
        else input=recipient==='base' ? {destination:'base'} : {recipient_employee_id:recipient};
        const key='equipment-transfer:'+employeeId+':'+form.dataset.transfer+':'+JSON.stringify(input);
        const {command, record, retry, legacyCommand}=prepareTransfer(key,form.dataset.custodyRevision,form.dataset.legacyCommand);
        if (legacyCommand) {
          form.dataset.legacyCommand=legacyCommand;
          message.textContent='В этой вкладке остался номер прежней передачи. Проверьте историю. Чтобы повторить прежнюю попытку с тем же номером, подтвердите действие ещё раз.';
          return;
        }
        submittingTransfer=true;
        await api('/api/employee/equipment/'+form.dataset.transfer+'/transfer',{...input,command_id:command});
        saved=true;
        savedMessage=retry ? 'Сервер подтвердил прежнюю передачу. Если нужно оформить новую передачу, выберите и подтвердите её в обновлённом комплекте.' : 'Операция сохранена.';
        const storageNotice=finishTransfer(key,record);
        if (storageNotice) savedMessage+=' '+storageNotice;
      } else {
        const photo=await readPhoto(form.elements.photo?.files[0]);
        await api('/api/employee/equipment-transfers/'+form.dataset.handoff,{decision:event.submitter.value,note:form.elements.note?.value,photo});
        saved=true;
      }
      await refresh();
      message.textContent=savedMessage;
    } catch (e) {
      if (saved) {
        message.textContent=savedMessage+' Обновите сведения. '+e.message;
        content.innerHTML=reload;
      } else if (submittingTransfer && !e.status) {
        message.textContent='Подтверждение передачи не получено. Повторите то же действие. '+e.message;
      } else {
        message.textContent=e.message;
      }
    } finally {busy=false;form.inert=false;}
  });
  panel.addEventListener('click',async event=>{
    const button=event.target.closest('[data-handoff-photo],[data-stock-reload]');
    if (!button || busy) return;
    busy=true;
    button.disabled=true;
    try {
      if (button.hasAttribute('data-stock-reload')) {await refresh();message.textContent='';return;}
      const photo=await api('/api/warehouse/equipment-handoffs/'+button.dataset.handoffPhoto+'/photo',undefined,'GET');
      const img=document.createElement('img');
      img.src='data:'+photo.mime+';base64,'+photo.data_base64;
      img.alt=photo.name;
      img.style.maxWidth='100%';
      button.replaceWith(img);
    } catch (e) {message.textContent=e.message;} finally {busy=false;button.disabled=false;}
  });
  try { await refresh(); }
  catch(e) {message.textContent=e.message;content.innerHTML=reload;}
}
