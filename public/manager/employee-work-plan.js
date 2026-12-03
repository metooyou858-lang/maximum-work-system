const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const formatDate = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
const dateLabel = iso => iso ? formatDate.format(new Date(iso.slice(0,10)+'T12:00:00Z')) : '';
const quantity = n => Number(n).toLocaleString('ru-RU',{maximumFractionDigits:3});
function nextDates(start,count) {
  if (!start || !Number.isInteger(Number(count)) || count<1 || count>366) return [];
  const first = new Date(start+'T12:00:00Z').valueOf();
  if (!Number.isFinite(first)) return [];
  return Array.from({length:Number(count)},(_,i)=>new Date(first+i*86400000).toISOString().slice(0,10));
}

const dayPlural = new Intl.PluralRules('ru-RU');
const dayWords = {one:'день', few:'дня', many:'дней', other:'дня'};

function dayCount(n) {
  return n + ' ' + dayWords[dayPlural.select(n)];
}

function initialPlanDates(mode, plan, today) {
  if (mode === 'new') return [today];
  return plan.work_dates.filter(date => date > today).sort();
}

function retainedPlanDates(mode, plan, today) {
  if (mode === 'new') return [];
  return plan.work_dates.filter(date => date <= today);
}

function planDayLimit(mode, plan, today) {
  return 366 - retainedPlanDates(mode, plan, today).length;
}

function planSubmissionDates(mode, plan, today, selected) {
  if (mode === 'release') {
    if (!selected.length) return {error:'Выберите хотя бы один выход, который нужно снять.'};
    const removed = new Set(selected);
    if (selected.some(day => day <= today || !plan.work_dates.includes(day))) {
      return {error:'Выберите будущий выход из графика этой работы.'};
    }
    return {dates:plan.work_dates.filter(day => !removed.has(day))};
  }
  if (!Array.isArray(selected) || (!selected.length && mode !== 'edit')) {
    return {error:'Выберите хотя бы один день работы.'};
  }
  const retained = retainedPlanDates(mode, plan, today);
  if (selected.length + retained.length > 366) {
    return {error:'Одна работа может занимать до 366 дней с учётом сохранённых дат.'};
  }
  const dates = new Set(retained);
  for (const date of selected) {
    if (typeof date !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date) || nextDates(date, 1)[0] !== date) {
      return {error:'Проверьте дату каждого выхода.'};
    }
    if (date < today || (date === today && mode !== 'new')) {
      return {error:mode === 'new' ? 'Выберите день начиная с сегодняшнего.' : 'Изменить можно только будущие дни.'};
    }
    if (dates.has(date)) return {error:'Дата ' + dateLabel(date) + ' уже указана. Выберите другой день.'};
    dates.add(date);
  }
  return {dates:[...dates].sort()};
}

function planResult(p) {
  const suffix = ' '+esc(p.unit || 'шт');
  const parts = [];
  if(p.planned_quantity != null) parts.push('План '+quantity(p.planned_quantity)+suffix);
  if (p.shared_progress) {
    if (p.actual_quantity != null) parts.push('По позиции подтверждено '+quantity(p.actual_quantity)+suffix);
    parts.push('Есть общая выработка по виду работ');
    return parts.join(' · ');
  }
  if(p.actual_quantity == null) parts.push('Отчёта по работе пока нет');
  else {
    parts.push('Выполнено '+quantity(p.actual_quantity)+suffix);
    if(p.planned_quantity!=null){
      const delta=Number(p.actual_quantity)-Number(p.planned_quantity);
      parts.push(delta===0 ? 'План выполнен' : (delta<0?'Осталось ':'Сверх плана ')+quantity(Math.abs(delta))+suffix);
    }
  }
  return parts.join(' · ');
}
function sharedProgressSummary(plans, manager = false) {
  const groups = new Map();
  for (const plan of plans) {
    const progress = plan.shared_progress;
    if (!progress) continue;
    const key = [...progress.plan_ids].sort().join(',');
    if (!groups.has(key)) groups.set(key, {plan, progress, locations:new Set()});
    if (plan.location) groups.get(key).locations.add(plan.location);
  }
  if (!groups.size) return '';
  const entries = [...groups.values()].map(({plan,progress,locations}) => {
    const count = progress.plan_ids.length;
    const noun = {one:'позиция',few:'позиции',many:'позиций',other:'позиции'}[dayPlural.select(count)];
    const context = [manager ? plan.employee_name : plan.object_name,...locations].filter(Boolean).join(' · ');
    const unit = esc(progress.unit || plan.unit || 'шт');
    const actual = quantity(progress.actual_quantity);
    const result = progress.planned_quantity == null ? actual : actual+' из '+quantity(progress.planned_quantity);
    return `<li><strong>${esc(plan.work_name)}</strong><p>${esc(context)}</p><p>${count} ${noun} · Выполнено <b>${result}&nbsp;${unit}</b></p></li>`;
  });
  return `<section class="wp-shared"><h3>Общая выработка по отчётам</h3><ul>${entries.join('')}</ul></section>`;
}
const dayOfWeek = new Intl.DateTimeFormat('ru-RU', {weekday:'long', timeZone:'UTC'});
const dayAndMonth = new Intl.DateTimeFormat('ru-RU', {day:'numeric', month:'long', timeZone:'UTC'});

function workdayLabel(day, today) {
  const label = dayAndMonth.format(new Date(day + 'T12:00:00Z'));
  return day.slice(0,4) === today.slice(0,4) ? label : label + ' ' + day.slice(0,4);
}

function workdayName(value) {
  const day = new Date(value + 'T12:00:00Z');
  if (Number.isNaN(day.getTime())) return 'Выберите дату';
  const name = dayOfWeek.format(day);
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function dateFields(dates, min) {
  return dates.map((date,i) => `<label><span data-plan-weekday>${workdayName(date)}</span>
    <span class="ec-sr-only">Дата выхода ${i+1}</span>
    <input type="date" name="work_date" value="${esc(date)}" min="${esc(min)}" max="9999-12-31" required></label>`).join('');
}

function resizePlanDates(previous, count, min) {
  const dates = previous.slice(0, count);
  let last = [...dates].sort().at(-1);
  while (dates.length < count) {
    const day = !last ? min : last >= '9999-12-31' ? '' : nextDates(last, 2)[1];
    dates.push(day);
    if (day) last = day;
  }
  return dates;
}

const shortWeekday = new Intl.DateTimeFormat('ru-RU', {weekday:'short', timeZone:'UTC'});
function planDatePreview(dates, min) {
  if (!dates.length) return {period:'Будущие выходы не выбраны', weekdays:'', continuous:false};
  if (dates.some(day => !day || day < min || nextDates(day, 1)[0] !== day) || new Set(dates).size !== dates.length) {
    return {period:'Проверьте выбранные даты', weekdays:'', continuous:false, invalid:true};
  }
  const days = [...dates].sort();
  const ranges = dateRanges(days);
  const period = ranges.slice(0, 3).join(', ') + (ranges.length > 3 ? ' …' : '');
  const weekdays = days.length <= 7
    ? days.map(day => shortWeekday.format(new Date(day + 'T12:00:00Z'))).join(', ')
    : ranges.length === 1 ? 'Все дни подряд, включая выходные' : '';
  return {period, weekdays, continuous:ranges.length === 1};
}
function planRows(rows,options={}) {
  return sharedProgressSummary(rows,options.manager) + planRecords(rows).map(record=>{
    const first = record[0];
    const dates = first.work_dates || [];
    const original = first.original_dates || dates;
    const dateRow = (label, days) => days.length ? `<p>${label} <strong>${esc(dateRanges(days).join(', '))}</strong></p>` : '';
    const context = [options.manager && first.employee_name,first.object_name].filter(Boolean).join(' · ');
    const entries = record.map(p => {
      const amount = Object.hasOwn(p,'actual_quantity') ? planResult(p) :
        p.planned_quantity != null ? 'План '+quantity(p.planned_quantity)+' '+esc(p.unit) : 'Объём заранее не указан';
      return `<li><strong>${esc(p.work_name)}</strong><p>${amount}</p>
        ${p.location ? `<p>Место · ${esc(p.location)}</p>` : ''}${p.equipment ? `<p>Оборудование · ${esc(p.equipment)}</p>` : ''}</li>`;
    }).join('');
    return `<article class="wp-entry"><h3 class="wp-object">${esc(context)}</h3><ul class="wp-manager-items">${entries}</ul>
      ${dateRow('Даты выходов',dates) || '<p>Выходы не назначены</p>'}
      ${dateRow('Добавлены выходы',dates.filter(day => !original.includes(day)))}
      ${dateRow('Сняты выходы',original.filter(day => !dates.includes(day)))}</article>`;
  }).join('');
}
function planRecords(plans) {
  const records = new Map();
  for (const plan of plans) {
    // Older plans have a separate schedule for every position, even on the same site.
    const key = plan.group_id ? 'group:' + plan.group_id : 'item:' + plan.id;
    if (!records.has(key)) records.set(key, []);
    records.get(key).push(plan);
  }
  return [...records.values()].map(record => record.sort((a,b) => String(a.id).localeCompare(String(b.id),'en',{numeric:true})));
}
function workPlanPage(data, sites, works) {
  const plans = data.items || [];
  const active = [];
  const finished = [];
  for (const record of planRecords(plans)) {
    (record.every(plan => plan.remaining_quantity === 0) ? finished : active).push(record);
  }
  const canRelease = finished.some(([plan]) => plan.work_dates?.some(day => day > data.date));
  const add = sites.length && works.length
    ? planOpenButton('new', 'Составить план', null, 'ec-primary wp-add')
    : '<p class="wp-note">'+(sites.length ? 'Пока нет доступных видов работ.' : 'Пока нет доступных площадок.')+'</p>';
  return `<section class="wp-page">
    <div data-plan-overview>
      <div class="wp-toolbar">${add}</div>
      <p role="status" data-plan-notice></p>
      ${plans.length ? planGroups(active, data.date) : '<p class="wp-empty">Пока нет запланированных работ.</p>'}
      ${sharedProgressSummary(plans)}
      ${finished.length ? `<details class="wp-archive"><summary>Выполнено по отчётам <span>(${finished.flat().length})</span>
        ${canRelease ? '<small>Можно снять будущие выходы</small>' : ''}</summary>
        ${planGroups(finished, data.date, true)}</details>` : ''}
      ${data.schedule?.length ? planOpenButton('schedule', 'Моё расписание', null, 'ec-secondary wp-schedule-button') : ''}
    </div>
    <div data-plan-panel hidden></div>
  </section>`;
}

function planOpenButton(mode, label, id, style = 'ec-secondary') {
  const target = id == null ? '' : ` data-plan-id="${esc(id)}"`;
  return `<button type="button" class="${style}" data-plan-open="${mode}"${target}>${label}</button>`;
}

const journalDay = new Intl.DateTimeFormat('ru-RU', {day:'numeric', month:'long', year:'numeric', timeZone:'UTC'});
function nextExit(plan, today) {
  return (plan.work_dates || []).filter(day => day >= today).sort()[0];
}

function dateRanges(dates = []) {
  const ranges = [];
  for (const day of [...new Set(dates)].sort()) {
    const last = ranges.at(-1);
    if (last && nextDates(last[1], 2)[1] === day) last[1] = day;
    else ranges.push([day, day]);
  }
  return ranges.map(([start, end]) => {
    const first = new Date(start + 'T12:00:00Z');
    return start === end ? journalDay.format(first) : journalDay.formatRange(first, new Date(end + 'T12:00:00Z'));
  });
}

function planGroups(records, today, archived = false) {
  const sites = new Map();
  const from = archived ? nextDates(today, 2)[1] : today;
  const ordered = records.map(record => ({record, next:nextExit(record[0], from) || '9999-99-99'}));
  ordered.sort((a, b) => a.next.localeCompare(b.next));
  for (const {record} of ordered) {
    const plan = record[0];
    const key = plan.object_id ?? plan.object_name;
    if (!sites.has(key)) sites.set(key, []);
    sites.get(key).push(record);
  }
  return [...sites.values()].map(entries => `<section class="wp-register">
    <h2 class="wp-site-title">${esc(entries[0][0].object_name)}</h2>
    ${entries.map(record => employeePlanEntry(record, today)).join('')}</section>`).join('');
}

function employeeQuantities(plan) {
  const unit = esc(plan.unit || 'шт');
  const {planned_quantity:planned, actual_quantity:actual} = plan;
  const row = (label, value, result = false) => `<div${result ? ' class="wp-amount-result"' : ''}><dt>${label}</dt><dd>${quantity(value)}&nbsp;${unit}</dd></div>`;
  const rows = [];
  const notes = [];
  let completed = false;
  if (planned != null) rows.push(row('План', planned));
  else notes.push('Объём заранее не указан');

  if (!plan.shared_progress && planned != null && actual != null) {
    const delta = Number(actual) - Number(planned);
    if (delta > 0) rows.push(row('Сверх плана', delta, true));
    else if (delta < 0) rows.push(row('Осталось', -delta, true));
    else completed = true;
  }
  if (actual != null) rows.push(row(plan.shared_progress ? 'По позиции подтверждено' : 'Выполнено', actual));
  if (plan.shared_progress) notes.push('Есть общая выработка по виду работ');
  else if (actual == null) notes.push('Отчёта по работе пока нет');

  return `<div class="wp-volumes">${rows.length ? '<dl class="wp-amounts">' + rows.join('') + '</dl>' : ''}
    ${completed ? '<p class="wp-amount-result">План выполнен</p>' : ''}
    ${notes.map(note => '<p class="wp-amount-note">' + note + '</p>').join('')}</div>`;
}

function compactPlanDates(dates, today) {
  const ordered = [...new Set(dates)].sort();
  const first = ordered[0], last = ordered.at(-1);
  if (first?.slice(0,7) !== last?.slice(0,7) && nextDates(first,ordered.length).at(-1) === last) {
    return workdayLabel(first,today)+' – '+workdayLabel(last,today);
  }
  const months = new Map();
  for (const date of ordered) {
    const month = date.slice(0, 7);
    if (!months.has(month)) months.set(month, []);
    const ranges = months.get(month);
    const number = Number(date.slice(-2));
    const last = ranges.at(-1);
    if (last && last[1] + 1 === number) last[1] = number;
    else ranges.push([number, number]);
  }
  return [...months].map(([month, ranges]) => {
    const label = workdayLabel(month + '-01', today).replace(/^1\s/u, '');
    const numbers = ranges.map(([start, end]) => start === end ? start : start + '–' + end);
    return numbers.join(', ') + ' ' + label;
  }).join(', ');
}

function scheduleMode(record, today) {
  if (record.some(plan => plan.remaining_quantity !== 0 && plan.planned_quantity != null)) return 'edit';
  return record[0].work_dates?.some(day => day > today) ? 'release' : '';
}

function canAddWork(record, today) {
  return record[0].work_dates?.some(day => day >= today)
    && record.some(plan => plan.remaining_quantity !== 0)
    && record.some(plan => plan.planned_quantity != null);
}

export function resolvePlanAction(plans, today, action, id) {
  if (action === 'new' || action === 'schedule') return id ? null : {mode:action, id:''};
  if (!['edit','append','release','add-work'].includes(action)) return null;
  const record = planRecords(plans).find(group => group.some(plan => String(plan.id) === id));
  if (!record) return null;
  if (action === 'add-work') return canAddWork(record, today) ? {mode:action, id:String(record[0].id)} : null;
  const mode = scheduleMode(record, today);
  return mode ? {mode, id:String(record[0].id)} : null;
}

function employeePlanEntry(record, today) {
  const first = record[0];
  const dates = [...new Set(first.work_dates || [])].sort();
  const original = [...new Set(first.original_dates || [])].sort();
  const mode = scheduleMode(record, today);
  const action = mode ? planOpenButton(mode, mode === 'edit' ? 'Изменить график' : 'Снять выходы', first.id) : '';
  const add = canAddWork(record, today) ? planOpenButton('add-work', 'Добавить работу', first.id) : '';
  const tasks = record.map(plan => {
    return `<div class="wp-task"><h3>${esc(plan.work_name)}</h3>${employeeQuantities(plan)}
      ${plan.location || plan.equipment ? `<dl class="wp-task-place">
        ${plan.location ? '<div><dt>Место</dt><dd>' + esc(plan.location) + '</dd></div>' : ''}
        ${plan.equipment ? '<div><dt>Оборудование</dt><dd>' + esc(plan.equipment) + '</dd></div>' : ''}
      </dl>` : ''}</div>`;
  }).join('');
  const schedule = dates.length ? `${esc(compactPlanDates(dates, today))} <span class="wp-day-total">· ${dayCount(dates.length)}</span>` : 'Выходы не назначены';
  return `<article class="wp-record">${tasks}<div class="wp-record-footer"><div>
    <p class="wp-exits">${schedule}</p>
    ${original.length && original.join() !== dates.join() ? '<p class="wp-before">Первоначально · ' + esc(compactPlanDates(original, today)) + '</p>' : ''}
    </div>${action || add ? '<div class="wp-record-buttons">' + action + add + '</div>' : ''}</div></article>`;
}

function planPanel(mode, plan, data, sites, works) {
  const titles = {new:'Новый план объекта', 'add-work':'Добавить работу', edit:'Изменить график', release:'Снять выходы', schedule:'Моё расписание'};
  if (!Object.hasOwn(titles,mode)) return '';
  const header = `<header class="wp-panel-head"><button type="button" class="ec-back wp-return" data-plan-back>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5 M11 5.5 4.5 12l6.5 6.5"/></svg><span>К плану работ</span></button>
    <div class="wp-panel-title"><h2 tabindex="-1">${titles[mode]}</h2></div></header>`;
  if (mode === 'schedule') {
    const days = (data.schedule || []).map(day => `<li><time datetime="${esc(day.work_date)}">${esc(workdayLabel(day.work_date,data.date))}
      <small>${workdayName(day.work_date)}</small></time><span>${esc(day.object_name)}</span></li>`);
    return header + (days.length ? `<ul class="wp-schedule">${days.join('')}</ul>` : '<p>Пока нет предстоящих выходов.</p>');
  }
  if (mode === 'new' && (!sites.length || !works.length)) {
    return header + `<p class="wp-note">${sites.length ? 'Пока нет доступных видов работ.' : 'Пока нет доступных площадок.'}</p>`;
  }
  const formStart = `<form class="wp-editor" data-plan-form="${mode}">`;
  const retryButton = ['new','add-work'].includes(mode) ? '<button class="ec-primary wp-submit" type="button" data-plan-retry hidden>Повторить отправку плана</button>' : '';
  const submit = text => `<p class="wp-feedback" role="status"></p>${retryButton}<button class="ec-primary wp-submit" type="submit">${text}</button></form>`;
  if (mode === 'add-work') {
    if (!works.length) return header + '<p class="wp-note">Пока нет доступных видов работ.</p>';
    const days = plan.work_dates.filter(day => day >= data.date);
    return header + `<div class="wp-schedule-context"><h3>${esc(plan.object_name)}</h3><p>Выходы по плану · ${esc(compactPlanDates(days,data.date))}</p></div>` +
      formStart + workItemsFields(works) + submit('Добавить в план');
  }
  const context = plan ? scheduleContext(plan,data.items || []) : '';
  if (mode === 'release') {
    const future = (plan.work_dates || []).filter(day => day > data.date).sort();
    const choices = future.map(day => `<label><input type="checkbox" name="release_date" value="${esc(day)}"><span>${esc(workdayLabel(day,data.date))} · ${workdayName(day)}</span></label>`);
    return header + context + formStart + `<div class="wp-date-group" role="group" aria-labelledby="wp-release-heading">
      <h3 class="wp-group-title" id="wp-release-heading">Какие выходы снять?</h3>
      <div class="wp-group-body wp-dates wp-release-dates">${choices.join('')}</div></div>` + submit('Снять выбранные выходы');
  }
  const maximum = planDayLimit(mode, plan, data.date);
  const dates = initialPlanDates(mode, plan, data.date);
  const minDate = mode === 'new' ? data.date : nextDates(data.date, 2)[1];
  const minCount = mode === 'edit' ? 0 : 1;
  const clear = mode === 'edit' ? '<button type="button" class="wp-clear-dates" data-plan-clear>Снять будущие выходы</button>' : '';
  const legend = mode === 'edit' ? 'Будущие выходы' : 'График выходов';
  const preview = planDatePreview(dates, minDate);
  const singleNewDay = mode === 'new' && dates.length === 1;
  const stepButton = (step, disabled) => `<button type="button" data-plan-step="${step}" aria-label="${step > 0 ? 'Добавить один день' : 'Убрать один день'}"${disabled ? ' disabled' : ''}>
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M3 9h12${step > 0 ? 'M9 3v12' : ''}"/></svg></button>`;
  const controls = `<div class="wp-date-group" role="group" aria-labelledby="wp-dates-heading">
    <h3 id="wp-dates-heading" class="wp-group-title">${legend}</h3><div class="wp-group-body">
    <div class="wp-calendar-controls"><label class="wp-start-row" data-plan-start-row${preview.continuous ? '' : ' hidden'}>Первый выход
      <input type="date" name="plan_start" min="${esc(minDate)}" max="9999-12-31" value="${esc(dates[0])}"${preview.continuous ? ' required' : ' disabled'}></label>
    <div class="wp-count-row"><label for="wp-day-count">Сколько дней</label>
      <div class="wp-stepper">${stepButton(-1, dates.length <= minCount)}
        <input id="wp-day-count" type="number" inputmode="numeric" name="count" step="1" min="${minCount}" max="${maximum}" value="${dates.length}" required>
        ${stepButton(1, dates.length >= maximum)}
      </div>
    </div></div>
    <div class="wp-calendar-preview" aria-live="polite" aria-atomic="true"${singleNewDay ? ' hidden' : ''}>
      <strong data-plan-period>${esc(preview.period)}</strong><small data-plan-weekdays>${esc(preview.weekdays)}</small>
    </div>
    <details data-plan-separate${dates.length && !singleNewDay ? '' : ' hidden'}><summary>Выбрать отдельные даты</summary>
      <div class="wp-dates">${dateFields(dates, minDate)}</div>${clear}</details>
  </div></div>`;
  const submitText = mode === 'edit' ? 'Сохранить график' : 'Сохранить план';
  return header + context + formStart + (mode === 'new' ? newWorkFields(sites, works) : '') + controls + submit(submitText);
}

function scheduleContext(plan, items) {
  const members = plan.group_id ? items.filter(row => row.group_id === plan.group_id) : [];
  const rows = members.length ? planRecords(members)[0] : [plan];
  return `<section class="wp-schedule-context"><h3>${esc(plan.object_name)}</h3><ul>${rows.map(row => {
    const unit = ' ' + esc(row.unit || 'шт');
    const target = row.planned_quantity == null ? 'Объём заранее не указан' : quantity(row.planned_quantity) + unit;
    const balance = !row.shared_progress && row.remaining_quantity != null ? ' · Осталось ' + quantity(row.remaining_quantity) + unit : '';
    return `<li><span><strong>${esc(row.work_name)}</strong>${row.location ? ' · Место '+esc(row.location) : ''}</span><span>${target}${balance}</span></li>`;
  }).join('')}</ul></section>`;
}

function planOptions(rows, selected = '') {
  return rows.map(row => `<option value="${esc(row.id)}"${String(row.id) === String(selected) ? ' selected' : ''}>${esc(row.name)}</option>`).join('');
}

function workItemFields(works, item = {}, open = true) {
  return `<details class="wp-work-item" data-plan-item${open ? ' open' : ''}>
    <summary><strong data-item-title>Работа</strong><span data-item-volume></span></summary>
    <div class="wp-item-fields">
      <label class="wp-kind">Вид работы<select name="catalog_item_id" required><option value="">Выберите работу</option>${planOptions(works,item.catalog_item_id)}</select></label>
      <label>Объём, шт<input name="planned_quantity" type="number" inputmode="numeric" min="1" max="2147483647" step="1" value="${esc(item.planned_quantity)}" required></label>
      <label>Место на объекте<input name="location" value="${esc(item.location)}" placeholder="Например, этаж 3" maxlength="200" required></label>
      <label>Оборудование<input name="equipment" value="${esc(item.equipment)}" maxlength="200" required></label>
      <button type="button" class="wp-remove-item" data-plan-remove-item hidden>Убрать работу</button>
    </div></details>`;
}

function newWorkFields(sites, works) {
  return `<label class="wp-object-field">Объект<select name="object_id" required><option value="">Выберите объект</option>${planOptions(sites)}</select></label>` + workItemsFields(works);
}
function workItemsFields(works) {
  return `<section class="wp-items"><div data-plan-items>${workItemFields(works)}</div>
    <button type="button" class="ec-secondary wp-add-item" data-plan-add-item><span aria-hidden="true">＋</span> Добавить ещё работу</button></section>`;
}

function readPlanItems(form) {
  return [...form.querySelectorAll('[data-plan-item]')].map(row => {
    const field = name => row.querySelector('[name="'+name+'"]').value.trim();
    return {catalog_item_id:field('catalog_item_id'),location:field('location'),equipment:field('equipment'),planned_quantity:field('planned_quantity')};
  });
}

function bindPlanItems(form, works, saved, saveDraft) {
  const list = form.querySelector('[data-plan-items]');
  if (!list) return;
  const rows = () => [...list.querySelectorAll('[data-plan-item]')];
  const draft = saved.items?.length ? saved.items : saved.fields ? [saved.fields] : [];
  if (draft.length) {
    list.innerHTML = draft.map((item,i) => workItemFields(works,item,i === (saved.openItem ?? draft.length-1))).join('');
  }
  function update() {
    const all = rows();
    for (const [index,row] of all.entries()) {
      const select = row.querySelector('select');
      const title = select.value ? select.selectedOptions[0].textContent : all.length > 1 ? 'Работа '+(index+1) : 'Планируемая работа';
      row.querySelector('[data-item-title]').textContent = title;
      const amount = row.querySelector('[name=planned_quantity]').valueAsNumber;
      row.querySelector('[data-item-volume]').textContent = amount > 0 ? quantity(amount)+' шт' : '';
      row.querySelector('[data-plan-remove-item]').hidden = all.length === 1;
    }
  }
  function focusRow(row) {
    row.open = true;
    row.querySelector('select').focus();
  }
  form.querySelector('[data-plan-add-item]').onclick = () => {
    for (const row of rows()) {
      const invalid = row.querySelector(':invalid');
      if (invalid) { row.open = true; invalid.reportValidity(); return; }
    }
    for (const row of rows()) row.open = false;
    list.insertAdjacentHTML('beforeend',workItemFields(works));
    update();
    focusRow(list.lastElementChild);
    saveDraft();
  };
  list.addEventListener('click',event => {
    const remove = event.target.closest('[data-plan-remove-item]');
    if (!remove || rows().length === 1) return;
    const row = remove.closest('[data-plan-item]');
    const next = row.previousElementSibling || row.nextElementSibling;
    row.remove();
    update();
    focusRow(next);
    saveDraft();
  });
  list.addEventListener('input',update);
  list.addEventListener('change',update);
  list.addEventListener('invalid',event => { event.target.closest('[data-plan-item]').open = true; },true);
  update();
}
function managerPlan(summary,practice=false) {
  if(!summary?.items?.length && !summary?.extra_work?.length) return '';
  const dates=summary.remaining_day_count?`Осталось ${dayCount(summary.remaining_day_count)} · до ${dateLabel(summary.last_remaining_date)}`:'Предстоящих выходов нет';
  const extra=(summary.extra_work||[]).map(x=>`<li>${esc(x.work_name)} · ${quantity(x.quantity)} ${esc(x.unit)}</li>`).join('');
  return `<details class="wp-compose wp-manager"><summary>${practice?'Учебный план работ':'План работ'} <small>${esc(dates)}</small></summary>${planRows(summary.items||[],{manager:true})}${extra?`<h3>Работа вне плана</h3><ul>${extra}</ul>`:''}</details>`;
}
const planRoute = '#employee/reports/plan';
let planNotice = null;

function matchingPlanCommand(payload, saved) {
  if (!saved.command || !saved.lastPayload) return null;
  let previous;
  try { previous = JSON.parse(saved.lastPayload); } catch { return null; }
  if (!Array.isArray(previous?.work_dates)) return null;
  // The server compares a replay to the exact original array, including its ordering.
  let normalized = {...previous,work_dates:[...previous.work_dates].sort()};
  if (payload.items && normalized.catalog_item_id) {
    const {object_id,work_dates,...item} = normalized;
    normalized = {object_id,items:[item],work_dates};
  }
  return JSON.stringify(normalized) === JSON.stringify(payload) ? {body:previous, command:saved.command} : null;
}

function preparePlanCommand(payload, saved) {
  return matchingPlanCommand(payload,saved) ?? {body:payload,command:crypto.randomUUID()};
}

function pendingPlanRetry(payload, saved, count, start) {
  if (saved.retryAllowed === false || count !== payload.work_dates.length ||
      (start !== null && start !== payload.work_dates[0])) return null;
  return matchingPlanCommand(payload,saved);
}

function pendingAddedWork(items,saved) {
  if (!saved.command || !saved.lastPayload || saved.retryAllowed === false) return null;
  let body;
  try { body = JSON.parse(saved.lastPayload); } catch { return null; }
  if (!Number.isInteger(body?.version) || !Array.isArray(body.items) ||
      JSON.stringify(body.items) !== JSON.stringify(items)) return null;
  return {body,command:saved.command};
}

function bindWorkPlan(root, {data, apiPath, api, reload, works, sites, userId}) {
  const page = root.querySelector('.wp-page');
  const overview = page.querySelector('[data-plan-overview]');
  const panel = page.querySelector('[data-plan-panel]');
  const controls = [...overview.querySelectorAll('button[data-plan-open]')];

  function findTrigger(action, itemId) {
    const target = resolvePlanAction(data.items || [], data.date, action, itemId);
    return target && controls.find(button => button.dataset.planOpen === target.mode
      && (button.dataset.planId || '') === target.id && !button.disabled);
  }

  function returnFocus() {
    const previous = history.state?.planReturn;
    const trigger = previous && findTrigger(previous.mode, previous.id);
    if (trigger) {
      const disclosure = trigger.closest('details');
      if (disclosure) disclosure.open = true;
      trigger.focus();
    } else if (previous) {
      (controls.find(button => !button.disabled) || root.querySelector('h1'))?.focus();
    }
  }

  function back(mode, id) {
    if (history.state?.fromPlan) history.back();
    else {
      history.replaceState({planReturn:{mode, id}}, '', planRoute);
      void reload();
    }
  }

  function show(action, itemId, push) {
    const control = findTrigger(action, itemId);
    if (!control) return false;
    const mode = control.dataset.planOpen;
    const id = control.dataset.planId || '';
    const plan = (data.items || []).find(item => String(item.id) === id);
    const query = new URLSearchParams({action:mode});
    if (id) query.set('item', id);
    const href = planRoute + '?' + query;
    if (push) {
      history.replaceState({...history.state, planReturn:{mode, id}}, '');
      history.pushState({fromPlan:true}, '', href);
    } else if (action !== mode || itemId !== id) {
      history.replaceState(history.state, '', href);
    }
    overview.hidden = true;
    panel.innerHTML = planPanel(mode, plan, data, sites, works);
    panel.hidden = false;
    const returnToPlan = () => back(mode, id);
    panel.querySelector('[data-plan-back]').onclick = returnToPlan;
    panel.querySelector('h2')?.focus({preventScroll:true});
    window.scrollTo(0, 0);
    const form = panel.querySelector('[data-plan-form]');
    if (form) bindPlanForm(form, {mode, plan, data, apiPath, api, userId, works, onSaved:returnToPlan});
    return true;
  }

  for (const button of controls) {
    button.onclick = () => show(button.dataset.planOpen, button.dataset.planId || '', true);
  }
  const query = new URLSearchParams(location.hash.split('?')[1]);
  if (query.has('action')) {
    if (show(query.get('action'), query.get('item') || '', false)) return;
    history.replaceState(null, '', planRoute);
  }
  if (planNotice?.userId === userId && planNotice.practice === Boolean(data.practice)) {
    const status = page.querySelector('[data-plan-notice]');
    if (status) status.textContent = planNotice.text;
    planNotice = null;
  }
  returnFocus();
}

function restoreAppendDraft(saved, plan, today) {
  const future = initialPlanDates('edit',plan,today);
  const dates = [...future,...saved.dates];
  return {...saved,fields:{...saved.fields,count:String(dates.length)},dates};
}

function bindPlanCalendar(form, min, saved) {
  const start = form.elements.plan_start;
  const count = form.elements.count;
  const startRow = start.closest('[data-plan-start-row]');
  const details = form.querySelector('[data-plan-separate]');
  const list = details.querySelector('.wp-dates');
  const period = form.querySelector('[data-plan-period]');
  const weekdays = form.querySelector('[data-plan-weekdays]');
  const buttons = [...form.querySelectorAll('[data-plan-step]')];
  const clear = form.querySelector('[data-plan-clear]');
  if (clear) clear.onclick = () => {
    count.value = '0';
    count.dispatchEvent(new Event('input', {bubbles:true}));
    count.focus();
  };
  const selected = () => [...list.querySelectorAll('input')].map(input => input.value);
  let remembered = selected();

  function showCount() {
    for (const button of buttons) {
      const step = Number(button.dataset.planStep);
      button.disabled = step < 0 ? count.valueAsNumber <= Number(count.min) : count.valueAsNumber >= Number(count.max);
      if (count.min === count.max) button.disabled = true;
    }
  }

  function refresh(dates) {
    const preview = planDatePreview(dates, min);
    period.textContent = preview.period;
    weekdays.textContent = preview.weekdays;
    const singleNewDay = form.dataset.planForm === 'new' && dates.length === 1 && !preview.invalid;
    period.parentElement.hidden = singleNewDay;
    details.hidden = !dates.length || singleNewDay;
    if (details.hidden) details.open = false;
    startRow.hidden = details.open || !preview.continuous;
    start.disabled = startRow.hidden;
    start.required = !startRow.hidden;
    start.value = [...dates].sort()[0] || '';
    showCount();
  }

  function resize() {
    showCount();
    if (!count.value || !count.validity.valid) return;
    const current = selected();
    // Typing 12 briefly selects 1. Keep manually chosen days when the count grows again.
    remembered.splice(0, current.length, ...current);
    const dates = resizePlanDates(remembered, count.valueAsNumber, min);
    if (current.length !== dates.length) list.innerHTML = dateFields(dates, min);
    if (planDatePreview(dates, min).invalid) details.open = true;
    refresh(dates);
  }

  function moveStart() {
    if (!start.validity.valid || !start.value) {
      period.textContent = 'Укажите первый выход';
      weekdays.textContent = '';
      return;
    }
    if (!count.validity.valid) return;
    remembered = resizePlanDates([start.value], count.valueAsNumber, min);
    list.innerHTML = dateFields(remembered, min);
    if (planDatePreview(remembered, min).invalid) {
      details.open = true;
      list.querySelector('input[value=""]')?.focus();
    }
    refresh(remembered);
  }

  if (planDatePreview(remembered, min).invalid) details.open = true;
  refresh(remembered);
  if (!start.disabled && saved.fields?.plan_start === '') {
    start.value = '';
    moveStart();
  }
  details.addEventListener('toggle', () => refresh(selected()));
  for (const event of ['input', 'change']) {
    count.addEventListener(event, resize);
    start.addEventListener(event, moveStart);
    list.addEventListener(event, ({target}) => {
      if (target.name !== 'work_date') return;
      target.closest('label').querySelector('[data-plan-weekday]').textContent = workdayName(target.value);
      refresh(selected());
    });
  }
  for (const button of buttons) {
    button.onclick = () => {
      const step = Number(button.dataset.planStep);
      const current = Number.isFinite(count.valueAsNumber) ? Math.trunc(count.valueAsNumber) : Number(count.min) - step;
      count.value = Math.max(Number(count.min), Math.min(Number(count.max), current + step));
      count.dispatchEvent(new Event('input', {bubbles:true}));
      if (button.disabled) count.focus({preventScroll:true});
    };
  }
  list.addEventListener('invalid', () => { details.open = true; }, true);
}

function bindPlanForm(form, {mode, plan, data, apiPath, api, userId, works, onSaved}) {
  const editing = mode !== 'new';
  const adding = mode === 'add-work';
  const releasing = mode === 'release';
  const min = editing ? nextDates(data.date, 2)[1] : data.date;
  const calendar = form.querySelector('.wp-dates');
  const count = form.elements.count;
  const submit = form.querySelector('button[type=submit]');
  const retry = form.querySelector('[data-plan-retry]');
  const status = form.querySelector('[role=status]');
  // Keep the previous creation and rescheduling draft keys across the redesign.
  const draftId = !editing ? 'new' : mode === 'edit' ? plan.id : mode + '-' + plan.id;
  const key = ['maximum-plan', userId, data.practice ? 'practice' : 'production', draftId, adding ? '' : plan?.version || ''].join(':');
  let saved = {};
  try { saved = JSON.parse(sessionStorage.getItem(key)) || {}; } catch { sessionStorage.removeItem(key); }
  if (mode === 'edit' && !Array.isArray(saved.dates)) {
    const oldKey = ['maximum-plan',userId,data.practice ? 'practice' : 'production','append-'+plan.id,plan.version].join(':');
    try {
      const previous = JSON.parse(sessionStorage.getItem(oldKey));
      if (Array.isArray(previous?.dates)) saved = restoreAppendDraft(previous,plan,data.date);
    } catch { /* An unreadable old draft leaves the current schedule intact. */ }
  }

  const readDates = () => [...form.querySelectorAll(releasing ? 'input[name=release_date]:checked' : 'input[name=work_date]')].map(input => input.value);
  function saveDraft() {
    saved.fields = Object.fromEntries([...new FormData(form)].filter(([name]) => ['object_id','count','plan_start'].includes(name)));
    if (!editing || adding) {
      saved.items = readPlanItems(form);
      saved.openItem = [...form.querySelectorAll('[data-plan-item]')].findIndex(row => row.open);
    }
    saved.dates = readDates();
    sessionStorage.setItem(key, JSON.stringify(saved));
  }
  if (releasing && Array.isArray(saved.dates)) {
    for (const input of form.querySelectorAll('input[name=release_date]')) input.checked = saved.dates.includes(input.value);
  } else if (calendar && saved.fields && Array.isArray(saved.dates)) {
    for (const [name, value] of Object.entries(saved.fields)) {
      const field = form.elements.namedItem(name);
      if (field && name !== 'work_date') field.value = value;
    }
    calendar.innerHTML = dateFields(saved.dates, min);
  }
  function enteredItems() {
    return readPlanItems(form).map(item => ({...item,planned_quantity:Number(item.planned_quantity)}));
  }
  function newPayload(dates) {
    return {object_id:form.elements.object_id.value,items:enteredItems(),work_dates:dates};
  }
  function retryCommand() {
    if (!retry || !saved.command) return null;
    if (adding) return pendingAddedWork(enteredItems(),saved);
    const start = form.elements.plan_start;
    return pendingPlanRetry(newPayload(readDates().sort()),saved,count.valueAsNumber,start.disabled ? null : start.value);
  }
  function showRetry(available) {
    if (!retry) return;
    retry.hidden = !available;
    submit.hidden = available;
  }
  function edited() {
    if (retry && saved.command) saved.retryAllowed = false;
    showRetry(false);
    status.textContent = '';
    saveDraft();
  }

  if (count) bindPlanCalendar(form, min, saved);
  for (const event of ['input', 'change']) form.addEventListener(event,edited);
  if (!editing || adding) bindPlanItems(form,works,saved,edited);
  if (retryCommand()) {
    showRetry(true);
    status.textContent = 'Сервер ещё не подтвердил сохранение этого плана.';
  }

  async function send({body,command}) {
    if (submit.disabled || !form.isConnected) return;
    saved.lastPayload = JSON.stringify(body);
    saved.command = command;
    if (retry) saved.retryAllowed = true;
    saveDraft();
    const snapshot = sessionStorage.getItem(key);
    const route = location.hash;
    const backButton = form.closest('[data-plan-panel]').querySelector('[data-plan-back]');
    submit.disabled = true;
    backButton.disabled = true;
    form.inert = true;
    status.textContent = 'Сохраняем…';
    try {
      await api(apiPath + (editing ? '/' + plan.id : ''), {...body, command_id:command}, editing ? 'PATCH' : 'POST');
      if (sessionStorage.getItem(key) === snapshot) sessionStorage.removeItem(key);
      if (!form.isConnected || location.hash !== route) return;
      const messages = {new:'План объекта сохранён.', 'add-work':'План дополнен.', edit:'График сохранён.', release:'Выбранные выходы сняты.'};
      planNotice = {userId, practice:Boolean(data.practice), text:messages[mode]};
      onSaved();
    } catch (error) {
      if (retry && error.status >= 400 && error.status < 500) {
        saved.retryAllowed = false;
        if (sessionStorage.getItem(key) === snapshot) sessionStorage.setItem(key,JSON.stringify(saved));
      }
      if (!form.isConnected || location.hash !== route) return;
      form.inert = false;
      backButton.disabled = false;
      submit.disabled = false;
      status.textContent = error.message;
      const available = Boolean(retryCommand());
      showRetry(available);
      (available ? retry : submit).focus({preventScroll:true});
    }
  }
  if (retry) retry.onclick = () => {
    const previous = retryCommand();
    if (previous) return send(previous);
    edited();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (submit.hidden || submit.disabled || !form.reportValidity()) return;
    if (adding) return send({body:{version:plan.version,items:enteredItems()},command:crypto.randomUUID()});
    const result = planSubmissionDates(mode,plan,data.date,readDates());
    if (result.error) { status.textContent = result.error; return; }
    const payload = editing ? {version:plan.version,work_dates:result.dates} : newPayload(result.dates);
    return send(preparePlanCommand(payload,saved));
  };
}
export {nextDates, dayCount, initialPlanDates, planDayLimit, planSubmissionDates, preparePlanCommand, pendingPlanRetry, pendingAddedWork, restoreAppendDraft, resizePlanDates, planResult, workPlanPage, planPanel, managerPlan, bindWorkPlan, planRows};
