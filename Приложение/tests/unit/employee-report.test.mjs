import assert from 'node:assert/strict';
import test from 'node:test';
import { compactReportLine, compactStock, employeeReportView, reportLineFields, repeatedDrillingParameters } from '../../public/manager/employee/employee-report.js';
import { measurementPayload } from '../../public/manager/reports/report-measurements.js';
import { objectReportList, reportItemSummary, reportAdditionsView } from '../../public/manager/objects/object-editor.js';
import { consumableFields, submittedConsumables } from '../../public/manager/warehouse/warehouse-view.js';

const escapeHtml = value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const render = assignment => employeeReportView({assignment, escapeHtml, reportItemSummary, reportAdditionsView, submittedConsumables});
const work = {
  work_name: 'Бурение <А>', purpose_name: 'Вентиляция', shape: 'round', diameter_mm: 132, thickness_mm: 240,
  position: 'wall', wall_height_group: 'above_2m', work_zone: 'Корпус Б', work_level: 'Подвал',
  quantity: 3, comment_text: 'Вход <слева>',
};

test('старый черновик передаёт выполненную работу и замеры без выбора позиции плана', () => {
  const draft = {catalog_item_id:4,plan_item_id:'25',quantity:3,diameter_mm:132,
    floor_number:'2',comment_text:'У лестницы',editor_panel:'place'};
  assert.deepEqual(measurementPayload(draft), {
    catalog_item_id:4,quantity:3,diameter_mm:132,floor_number:'2',comment_text:'У лестницы',
  });
});

test('форма работы запрашивает только применимые замеры, технику и вложения', () => {
  const works = [
    {id:1, code:'technical_round', shape:'round', name:'Отверстие'},
    {id:2, code:'slab_cut', shape:'linear', name:'Подрезка плиты'},
    {id:3, code:'opening_enlargement', shape:'rectangular', name:'Расширение проёма'},
    {id:4, code:'nonstandard_opening', shape:'rectangular', name:'Нестандартный проём'},
  ];
  const fields = (id, method) => reportLineFields({catalog_item_id:id,execution_method:method},
    0, {works,purposes:[],diameters:[],equipment:[]},false);
  const bore = fields(1);
  for (const key of ['material','depth_mm','equipment_serial']) assert.match(bore,new RegExp('name="'+key+'"'));
  assert.doesNotMatch(bore,/name="cut_lengths_mm"|data-report-file="drawing"/);
  const cut = fields(2);
  assert.match(cut,/name="cut_lengths_mm"/);
  assert.match(cut,/data-report-file="photo"/);
  assert.doesNotMatch(cut,/name="(width_mm|purpose_id|diameter_mm|depth_mm)"/);
  const enlarged = fields(3,'cutting');
  for (const key of ['initial_width_mm','initial_height_mm','width_mm','height_mm']) assert.match(enlarged,new RegExp('name="'+key+'"'));
  assert.match(enlarged,/data-report-file="drawing"/);
  assert.match(fields(4,'cutting'),/data-report-file="drawing"/);
  const duplicateSerial = reportLineFields({catalog_item_id:1,equipment_id:'8',equipment_serial:'AB12'},0,{
    works,purposes:[],diameters:[],equipment:[
      {id:'7',name:'Установка',serial_number:'AB12',inventory_number:'ИНВ-1'},
      {id:'8',name:'Установка',serial_number:'AB12',inventory_number:'ИНВ-2'},
    ]},false);
  assert.match(duplicateSerial,/name="equipment_id"[\s\S]+value="8"[^>]*selected[^>]*>[^<]*ИНВ-2/);
});

test('в черновике с выбранной машиной скрытое поле получает её серийный номер из справочника', () => {
  const row = {catalog_item_id:1,equipment_id:'7'};
  const catalog = {works:[{id:1,shape:'round',name:'Отверстие'}],purposes:[],diameters:[],
    equipment:[{id:7,name:'Установка',serial_number:'DD-204',inventory_number:'И-7'}]};
  assert.match(reportLineFields(row,0,catalog,false), /data-serial-control hidden>[\s\S]*?name="equipment_serial" value="DD-204"/);
  assert.match(reportLineFields({...row,equipment_serial:'СТАРЫЙ'},0,catalog,false), /name="equipment_serial" value="СТАРЫЙ"/);
});

test('в отчётах работника и объекта полный простой объясняет нулевую выработку, частичный показывает интервал', () => {
  const base = {report_id:18,work_date:'2026-11-25',employee_name:'А',can_operate:true};
  const full = {...base,problems:[{reason:'Нет <света>',full_day:true}]};
  for (const html of [render(full),objectReportList([full],escapeHtml)]) {
    assert.match(html,/Нет &lt;света&gt;/);
    assert.match(html,/Нулевая выработка/);
    assert.doesNotMatch(html,/id="start-addition"/);
  }
  const partial = {...base,...work,problems:[{reason:'Отключение',start_time:'09:10',end_time:'10:20',full_day:false}]};
  for (const html of [render({...partial,report_items:[work]}),objectReportList([partial],escapeHtml)]) {
    assert.match(html,/09:10–10:20/);
    assert.match(html,/Отключение/);
    assert.doesNotMatch(html,/Нулевая выработка/);
  }
});

test('сданная работа кратко показывает размер, количество и положение, сохраняет прежние замеры и комментарий под раскрытием', () => {
  const html = render({id: 18, can_operate: true, report_items: [work], submitted_at: '2026-11-25T10:00:00Z'});
  const [summary, full] = html.split('</summary>');
  assert.match(summary, /<details[^>]*>\s*<summary[\s\S]*Бурение &lt;А&gt;[\s\S]*Ø132 мм · стена/);
  assert.match(summary, /class="employee-work-quantity">3 шт\.</);
  assert.doesNotMatch(summary, /240 мм|Вход &lt;слева&gt;/);
  assert.match(full, /Корпус Б · Подвал[\s\S]*240 мм[\s\S]*выше 2 м[\s\S]*Вентиляция[\s\S]*Вход &lt;слева&gt;/);
  assert.match(html, /<button\b[^>]*data-employee-route="#employee\/shifts\/18\/edit"[^>]*>Добавить к отчёту<\/button>/);
  assert.match(html, /id="start-addition"/);
  assert.ok(html.indexOf('id="start-addition"') < html.indexOf('class="employee-saved-lines"'),
    'Доступ к дополнению не зависит от числа выполненных работ');
});

test('шапка с числом позиций и дополнением ведёт прямо к работам, время сдачи остаётся после них', () => {
  const html = render({id: 18, can_operate: true, report_items: [work, {
    work_name: 'Проём', width_mm: 300, height_mm: 450, quantity: 2, position: 'floor',
  }], submitted_at: '2026-11-25T10:00:00Z'});
  const header = html.match(/<header[^>]*>([\s\S]*?)<\/header>/)?.[1];
  assert.match(header, /<h2[^>]*>Работы\s*<span[^>]*>2<\/span><\/h2>/);
  assert.match(header, /id="start-addition"/);
  assert.ok(html.indexOf('300×450 мм · пол') < html.indexOf('Сдан '));
  assert.match(html, /class="employee-work-quantity">2 шт\.</);
});

test('расход и дополнение открываются отдельно, старый текстовый отчёт читается без строк и права добавления', () => {
  const stock = {name: 'Анкер <М>', requested_quantity: '2', unit: 'шт.', status: 'posted'};
  const html = render({id: 7, report_text: 'Итог <А>', consumables: [stock], additions: [{
    author_name: 'Мастер', submitted_at: '2026-11-25T10:00:00Z', report_items: [work], report_text: 'Завершено', consumables: [],
  }]});
  assert.match(html, /Итог &lt;А&gt;/);
  assert.match(html, /<summary[^>]*>[\s\S]*?Расходники[\s\S]*?<\/summary>[\s\S]*?Анкер &lt;М&gt;/);
  assert.match(html, /2 шт\. · Проведено/);
  assert.match(html, /<summary[^>]*>[\s\S]*?Дополнения[\s\S]*?<\/summary>[\s\S]*?Мастер[\s\S]*?Завершено/);
  assert.doesNotMatch(html, /start-addition|undefined|Invalid Date/);
  assert.match(render({id: 7, report_text: 'Старый итог'}), /Старый итог/);
});

test('закрытая строка оставляет исходные элементы и условное поле формы в DOM, сводка экранирует название и пропускает пустые замеры', () => {
  const html = '<section class="report-line"><select name="diameter_mm" required></select><input name="work_height_m" required><textarea name="comment_text"></textarea></section>';
  const closed = compactReportLine(html, {width_mm: 200, height_mm: 300, quantity: 2, position: 'ceiling'}, 1, false, '<Проём>');
  assert.match(closed, /<details\b(?![^>]*\bopen\b)[^>]*>/);
  assert.match(closed, /<summary[^>]*>[\s\S]*?&lt;Проём&gt;[\s\S]*?200×300\u00a0мм · 2\u00a0шт\. · потолок[\s\S]*?<\/summary>/);
  assert.ok(closed.includes(html));
  const open = compactReportLine(html, {width_mm: 200, height_mm: '', position: 'floor'}, 0, true, 'Проём');
  assert.match(open, /<details\b[^>]*\bopen\b[^>]*>/);
  assert.doesNotMatch(open, /undefined|null|200×|Ø0|0 шт\./);
});

test('похожие строки до сдачи различаются по этажу и толщине конструкции, в истории виден этаж', () => {
  const item = {...work, location_level_type:'floor', floor_number:0};
  const draft = compactReportLine('', item, 0, false, item.work_name);
  assert.match(draft, /0\u00a0этаж · толщина 240\u00a0мм/);
  assert.match(draft, /Ø132\u00a0мм · 3\u00a0шт\./);
  assert.match(render({report_items:[item]}).split('</summary>')[0], /Ø132 мм · стена · 0 этаж/);
});

test('в открытой строке параметры и место доступны подряд, старый черновик восстанавливает размеры, этаж и комментарий', () => {
  const catalog = {works:[{id:8, name:'Проём', shape:'rectangular'}], purposes:[{id:1, name:'Вентиляция'}], diameters:[132]};
  const row = {catalog_item_id:8, purpose_id:1, editor_panel:'place', execution_method:'drilling',
    component_diameter_mm:132, component_hole_quantity:4, location_level_type:'floor', floor_number:0,
    position:'wall', work_height_m:2.4, comment_text:'Работа у входа'};
  const html = reportLineFields(row, 1, catalog, true);
  assert.doesNotMatch(html, /data-work-panel="[^"]+"[^>]*hidden|Указать место|В список работ/);
  assert.match(html, /name="component_diameter_mm"[\s\S]*name="component_hole_quantity"[\s\S]*name="location_level_type"/);
  assert.match(html, /name="floor_number"[^>]*value="0"/);
  assert.match(html, /name="work_height_m"[^>]*required/);
  assert.match(html, /<details class="employee-line-note[^"]*" open>[\s\S]*Работа у входа/);
});

test('новая строка требует выбора вида работы и положения, а единственный вид уже выбран', () => {
  const works = [{id:1,name:'Отверстие',shape:'round'},{id:2,name:'Подрезка',shape:'linear'}];
  const catalog = {works, purposes:[], diameters:[]};
  const renderLine = (row, options=catalog) => reportLineFields(row,0,options,false);
  assert.match(renderLine({}), /name="catalog_item_id"[^>]*required><option value=""[^>]*>/);
  assert.doesNotMatch(renderLine({}), /name="diameter_mm"|name="cut_lengths_mm"/);
  assert.match(renderLine({}, {...catalog,works:works.slice(0,1)}), /name="diameter_mm"/);
  assert.match(renderLine({catalog_item_id:2}), /name="position"[^>]*required><option value=""/);
  assert.doesNotMatch(renderLine({catalog_item_id:2}), /value="floor" selected/);
});

test('повтор отверстия берёт параметры и машину, количество, положение, место и вложения остаются для новой работы', () => {
  const row = {catalog_item_id:2, purpose_id:5, diameter_mm:'100', thickness_mm:'180', depth_mm:'180',
    material:'Бетон',equipment_id:'7',equipment_serial:'DD-204',quantity:3,position:'wall',work_height_m:'2',
    location_level_type:'floor',floor_number:'4',id:'19',plan_item_id:2,photo:{id:'9'},comment_text:'Отдельный ввод'};
  assert.deepEqual(repeatedDrillingParameters(row),{catalog_item_id:2, purpose_id:5, diameter_mm:'100',
    thickness_mm:'180',depth_mm:'180',material:'Бетон',equipment_id:'7',equipment_serial:'DD-204'});
});

test('остатки сохраняют выбранное количество и кнопку повтора, при обновлении остаются раскрыты по требованию', () => {
  const rows = [{id: 2, name: 'Анкер', quantity: 0, unit: 'шт.'}, {id: 3, name: 'Диск', quantity: 4, unit: 'шт.'}];
  const draft = new Map([['2','1.5']]);
  const fields = consumableFields(rows, draft, 'Нет связи');
  const compact = compactStock(fields, draft);
  assert.match(compact, /^<section class="warehouse-consumables"/);
  assert.match(compact, /data-stock-toggle[^>]*aria-expanded="false"/);
  assert.match(compact, /id="retry-employee-stock"/);
  assert.match(compact, /data-consumable="2"[^>]*value="1\.5"/);
  assert.match(compact, /data-consumable="3"/);
  assert.match(compactStock(fields, draft, true), /data-stock-toggle[^>]*aria-expanded="true"/);
  assert.equal(compactStock(consumableFields([], draft), draft), consumableFields([], draft));
});

test('дополнение к самостоятельному посещению ведёт к этому посещению при совпадении номеров назначения и визита', () => {
  const html = render({id:18, visit_id:18, assignment_id:null, can_operate:true});
  assert.match(html, /data-employee-route="#employee\/reports\/visits\/18\/edit"/);
});
