const number = new Intl.NumberFormat('ru-RU', {maximumFractionDigits:2});
const smallNumber = new Intl.NumberFormat('ru-RU', {maximumFractionDigits:3});
const monthName = new Intl.DateTimeFormat('ru-RU', {month:'long', timeZone:'UTC'});

function amount(value) {
  if (!Number.isFinite(value)) return '—';
  if (value > 0 && value < 0.001) return '&lt; 0,001';
  if (value > 0 && value < 0.01) return smallNumber.format(value);
  return number.format(value);
}

function totals(summary) {
  const values = [
    ['Смены', summary.shift_count, ''],
    ['Объём выемки', summary.volume_m3, 'м³'],
    ['Расч. масса', summary.estimated_tonnes, 'т'],
  ];
  return `<dl class="ec-score">${values.map(([name,value,unit]) =>
    `<div><dt>${name}</dt><dd>${amount(value)}${unit && Number.isFinite(value) ? ` <small>${unit}</small>` : ''}</dd></div>`
  ).join('')}</dl>`;
}

function coverage(summary) {
  if (!summary.partial_reports) return '';
  const n = summary.partial_reports;
  const noun = n % 10 === 1 && n % 100 !== 11 ? 'отчёте' : 'отчётах';
  return `<p class="ec-score-note">В ${number.format(n)} ${noun} есть работы без расчётного объёма. ${summary.measured_items
    ? 'Итоги включают работы с известным объёмом.' : 'Объём и массу определить пока нельзя.'}</p>`;
}

export function yearSummaryView(summary, detailed = false) {
  const stats = totals(summary) + coverage(summary);
  if (!detailed) return stats;
  const latestYear = Math.max(summary.year,...summary.available_years);
  const years = [...new Set([summary.year,latestYear-1,...summary.available_years])].filter(year => year > 0).sort((a,b) => b-a);
  const months = summary.months.map(row => `<tr>
    <th scope="row">${monthName.format(Date.UTC(2000,row.month-1,1))}</th>
    <td>${number.format(row.shift_count)}</td><td>${amount(row.volume_m3)}</td><td>${amount(row.estimated_tonnes)}</td></tr>`).join('');
  return `<label class="ec-year-choice">Год<select data-select-year>${years.map(year =>
    `<option value="${year}"${summary.year===year ? ' selected' : ''}>${year}</option>`).join('')}</select></label>
    ${stats}<dl class="ec-year-counts"><div><dt>Посещено объектов</dt><dd>${number.format(summary.object_count)}</dd></div>
    <div><dt>Сдано отчётов</dt><dd>${number.format(summary.report_count)}</dd></div></dl>
    ${months ? `<table class="ec-months"><caption>По месяцам</caption><thead><tr><th scope="col">Месяц</th><th scope="col">Смены</th><th scope="col">Объём, м³</th><th scope="col">Масса, т</th></tr></thead><tbody>${months}</tbody></table>`
    : '<p class="ec-score-note">За этот год пока нет отмеченных посещений и сданных рабочих отчётов.</p>'}
    <details class="ec-score-method"><summary>Как считаются итоги</summary>
      <p>Один день с отметкой прибытия — одна смена. День определяется по времени Владивостока. Несколько выездов в этот день дают одну смену.</p>
      <p>Объём выемки считается по размерам и количеству отверстий и проёмов. Для круглого отверстия используется глубина сверления, в старых записях — толщина конструкции. Для прямоугольного проёма берутся ширина, высота и толщина, при расширении учитывается только удалённая часть. Для отдельных резов и нестандартной формы объём не определён.</p>
      <p>Расчётная масса приведена к железобетону плотностью ${number.format(summary.density_t_m3)} т/м³. Фактический материал указан в строках новых отчётов.</p>
      <p>Учебные отчёты исключены. При совместной работе весь объём относится к тому, кто сдал отчёт. Состав звена пока не фиксируется.</p>
    </details>`;
}

export async function mountProfileYear(node, {read, year, detailed}) {
  try {
    const summary = await read('/api/employee/profile/year-summary' + (year ? '?year=' + encodeURIComponent(year) : ''),undefined,'GET');
    if (!node.isConnected) return;
    node.innerHTML = yearSummaryView(summary,detailed);
    const heading = node.parentElement.querySelector('[data-year-heading]');
    if (heading) heading.textContent = 'Итоги за ' + summary.year + ' год';
    node.querySelector('[data-select-year]')?.addEventListener('change', event => {
      location.hash = '#employee/profile/results/' + event.target.value.padStart(4,'0');
    });
  } catch {
    if (!node.isConnected) return;
    node.innerHTML = '<p role="alert">Не удалось загрузить итоги.</p><button type="button" class="ec-secondary">Повторить</button>';
    node.querySelector('button').onclick = () => {
      node.innerHTML = '<p role="status">Загрузка показателей…</p>';
      void mountProfileYear(node,{read,year,detailed});
    };
  }
}
