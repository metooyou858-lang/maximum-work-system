import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stockCards, stockDetails, warehouseContent, warehousePage, consumableFields, submittedConsumables, journalResults, equipmentCards, objectWarehouseSummary } from '../../public/manager/warehouse/warehouse-view.js';

test('без права на отчёты видна только разрешённая техника с номерами', () => {
  const equipment = [{name:'Установка <1>',equipment_type:'Буровая',inventory_number:'А-12',serial_number:'С-03'}];
  const html = objectWarehouseSummary({equipment});
  assert.match(html,/Установка &lt;1&gt;[\s\S]+А-12[\s\S]+С-03/);
  assert.match(html,/<h3>Чем работали<\/h3>/);
  assert.doesNotMatch(html,/Израсходовано|data-operation|База/);
  assert.match(objectWarehouseSummary({equipment:[],consumptions:[]}),/Проведённого расхода пока нет[\s\S]*Техника в отчётах пока не указана/);
});

test('выполненные работы группируют указанные машины с различимыми номерами', () => {
  const html = objectWarehouseSummary({equipment:[{name:'Общий перечень'}],work_equipment:[
    {work_name:'Бурение <1>',equipment:[{name:'Установка',inventory_number:'Б-1',serial_number:'С-1'},{name:'Установка',inventory_number:'Б-2'}]},
    {work_name:'Резка',equipment:[{name:'Резчик',id:77}]},
  ]});
  assert.match(html,/<h4>Бурение &lt;1&gt;<\/h4>[\s\S]*?Установка[\s\S]*?Б-1[\s\S]*?С-1[\s\S]*?Установка[\s\S]*?Б-2[\s\S]*?<h4>Резка<\/h4>[\s\S]*?Резчик[\s\S]*?77/);
  assert.doesNotMatch(html,/Израсходовано|Общий перечень|<1>/);
});

test('список сотрудников раскрывает только доступный комплект конкретного человека', async () => {
  const { objectParticipants } = await import('../../public/manager/warehouse/warehouse-view.js');
  assert.equal(typeof objectParticipants,'function');
  const html = objectParticipants({date:'2026-12-04',employees:[
    {employee_id:1,name:'Анна <А>',status:'arrived',items:[{id:11,name:'Смазка',quantity:'2.500',unit:'кг'}],equipment:[{id:12,name:'Дрель',inventory_number:'Д-2',serial_number:'СК-9',in_transit:true}]},
    {employee_id:2,name:'Борис',status:'assigned',equipment:[]},
    {employee_id:3,name:'Вера',status:'departed'},
  ]});
  assert.match(html,/04\.12\.2026/);
  assert.match(html,/<details[^>]*>\s*<summary[^>]*>[\s\S]*?Анна &lt;А&gt;[\s\S]*?Прибыл[\s\S]*?<\/summary>[\s\S]*?Смазка[\s\S]*?2,5 кг[\s\S]*?Дрель[\s\S]*?Д-2[\s\S]*?СК-9[\s\S]*?В пути[\s\S]*?<\/details>/);
  const boris = html.slice(html.indexOf('Борис'),html.indexOf('Вера'));
  assert.match(boris,/Назначен[\s\S]*?Оборудование/);
  assert.doesNotMatch(boris,/Расходники|Смазка/);
  assert.match(html,/Вера[\s\S]*?Убыл/);
  assert.doesNotMatch(html.slice(html.indexOf('Вера')),/Расходники|Оборудование/);
  assert.match(objectParticipants({date:'2026-12-04',employees:[]}),/сотрудников нет/i);
});

test('техника сгруппирована по месту, ищется по обоим номерам и перемещается только по праву', () => {
  const places = [{id:1,name:'База',kind:'base'},{id:2,name:'Объект А',kind:'object'}];
  const data = {places,equipment:[
    {id:8,name:'Станина',equipment_type:'Оснастка',warehouse_place_id:2,inventory_number:'О-84',serial_number:'SB-99'},
    {id:9,name:'Установка',warehouse_place_id:1,inventory_number:'Б-12'},
    {id:10,name:'Пылесос',warehouse_place_id:null,inventory_number:'П-12'},
  ]};
  const html = equipmentCards(data,{equipmentQuery:''},true);
  assert.match(html,/>На базе<[\s\S]+Установка[\s\S]+>Требуется сверка<[\s\S]+Станина[\s\S]+>Объект А<[\s\S]+Пылесос[\s\S]+>Место не указано</);
  assert.match(html,/data-operation="move" data-id="8"/);
  const bySerial = equipmentCards(data,{equipmentQuery:'sb-99'},false);
  assert.match(bySerial,/Станина/);
  assert.doesNotMatch(bySerial,/Переместить|Установка|Пылесос/);
  assert.match(equipmentCards(data,{equipmentQuery:'о-84'},false),/Станина/);
  assert.match(equipmentCards(data,{equipmentQuery:'без совпадений'},false),/Ничего не найдено/);
  assert.doesNotMatch(equipmentCards({...data,places:places.map(place=>({...place,closed:true}))},{equipmentQuery:''},true),/data-operation="move"/);
  const baseUnits = [11,12,13].map(id=>({id,name:'Техника '+id,warehouse_place_id:1}));
  assert.match(equipmentCards({...data,equipment:[...data.equipment,...baseUnits]},{equipmentQuery:''},true),/warehouse-equipment-group" style="--equipment-count: 4"><header><h3>На базе/);
});

const journalData = {
  movements: [
    {type:'receipt', name:'Диск <230>', quantity:'10.500', unit:'шт.', to_place_name:'База', created_at:'2026-11-17T18:20:00', actor_login:'склад'},
    {type:'return', name:'Смазка', quantity:'2', unit:'кг', from_place_name:'Объект А', to_place_name:'База', created_at:'2026-11-18T08:30:00'},
    {type:'report_consumption', name:'Анкер', quantity:'3', unit:'шт.', from_place_name:'Объект А', created_at:'2026-11-18T09:00:00', work_date:'2026-11-17', comment:'Нет <брака>', actor_login:'мастер'},
    {type:'adjustment', name:'Герметик', quantity:'-0.250', unit:'кг', to_place_name:'База', created_at:'2026-11-18T12:00:00'},
    {type:'issue', name:'Коронка', quantity:'1', unit:'шт.', from_place_name:'База', to_place_name:'Объект Б', created_at:'2026-11-18T11:00:00'},
  ],
  equipment_movements: [
    {name:'Буровая установка', inventory_number:'Б-123', from_place_name:'База', to_place_name:'Объект А', created_at:'2026-11-18T10:00:00'},
    {name:'Пылесос', inventory_number:'П-456', to_place_name:'База', created_at:'2026-11-17T20:00:00'},
  ],
};

test('журнал чередует материалы и оборудование по времени и группирует их по дате', () => {
  const html = journalResults(journalData,'all',true);
  assert.doesNotMatch(html,/<table/);
  assert.equal((html.match(/<h3/g)||[]).length,2);
  assert.equal((html.match(/<details/g)||[]).length,7);
  assert.equal((html.match(/data-journal-enter/g)||[]).length,6);
  assert.match(html,/Герметик[\s\S]+Коронка[\s\S]+Буровая установка[\s\S]+Анкер[\s\S]+Смазка[\s\S]+Пылесос[\s\S]+Диск &lt;230&gt;/);
  assert.match(html,/Инв\. № Б-123/);
  assert.match(html,/Первичная привязка/);
  assert.match(html,/10,5 шт\./);
  assert.match(html,/−0,25 кг/);
  assert.match(html,/Дата смены<\/dt><dd>17\.11\.2026/);
  assert.match(html,/Исполнитель<\/dt><dd>мастер/);
  assert.match(html,/Нет &lt;брака&gt;/);
  assert.match(html,/datetime="2026-11-18T09:00:00">09:00/);
});

test('журнал сохраняет направление и не рисует стрелку без обоих мест', () => {
  assert.match(journalResults(journalData,'issue'),/База[\s\S]+<span class="objects-sr"> → <\/span>[\s\S]+Объект Б/);
  assert.match(journalResults(journalData,'return'),/Объект А[\s\S]+<span class="objects-sr"> → <\/span>[\s\S]+База/);
  assert.match(journalResults(journalData,'receipt'),/Куда: <\/span>База/);
  assert.match(journalResults(journalData,'report_consumption'),/Место расхода: <\/span>Объект А/);
  assert.match(journalResults(journalData,'adjustment'),/Место сверки: <\/span>База[\s\S]+−0,25 кг/);
  assert.doesNotMatch(journalResults(journalData,'receipt'),/ → |Объект А|data-journal-enter/);
});

function visibleJournalEntry(row) {
  const entry = journalResults({movements:[row]}).match(/<summary>([\s\S]*?)<\/summary>/)[1];
  return entry.replace(/<[^>]+>/g,'');
}

test('видимая строка движения показывает остатки обоих участников до и после выдачи и возврата', () => {
  const source = {type:'issue',name:'Анкер',quantity:'10.000',unit:'шт.',from_place_kind:'base',from_place_name:'База',
    to_place_kind:'employee',to_place_name:'QA20 <Бурильщик>',from_balance_after:'95.000',to_balance_after:'12.000'};
  assert.match(visibleJournalEntry(source),/На базе 105 → 95 шт\./);
  assert.match(visibleJournalEntry(source),/QA20 &lt;Бурильщик&gt; 2 → 12 шт\./);
  const back = {...source,type:'return',quantity:'2.000',from_place_kind:'employee',from_place_name:'QA20 <Бурильщик>',
    to_place_kind:'base',to_place_name:'База',from_balance_after:'0.000',to_balance_after:'97.000'};
  assert.match(visibleJournalEntry(back),/QA20 &lt;Бурильщик&gt; 2 → 0 шт\./);
  assert.match(visibleJournalEntry(back),/На базе 95 → 97 шт\./);
  const partial = visibleJournalEntry({...source,from_balance_after:null});
  assert.match(partial,/База/);
  assert.doesNotMatch(partial,/На базе [\d,]+ →/);
  assert.match(partial,/QA20 &lt;Бурильщик&gt; 2 → 12 шт\./);
});

test('изменение остатка у прихода и подписанной сверки сохраняет тысячные и не подменяет отсутствующий снимок нулём', () => {
  const row = {type:'adjustment',name:'Смазка',quantity:'-0.250',unit:'кг',to_place_kind:'base',to_place_name:'База',to_balance_after:'0.001'};
  assert.match(visibleJournalEntry(row),/На базе 0,251 → 0,001 кг/);
  assert.match(visibleJournalEntry({...row,type:'receipt',quantity:'0.001'}),/На базе 0 → 0,001 кг/);
  assert.doesNotMatch(visibleJournalEntry({...row,to_balance_after:null}),/ → /);
});

test('общий журнал показывает сохранённую причину возврата техники в подробностях движения', () => {
  const html = journalResults({equipment_movements:[{
    name:'Станок', inventory_number:'Т-01', supply_type:'supply_return',
    from_place_name:'В пути', to_place_name:'База', reason:'Не прошёл проверку <под нагрузкой>',
  }]});
  assert.match(html, /Причина возврата<\/dt><dd>Не прошёл проверку &lt;под нагрузкой&gt;<\/dd>/);
});

test('журнал различает пустую историю и пустой фильтр и сбрасывает только отбор', () => {
  assert.match(journalResults({},'all'),/Движений пока нет/);
  assert.match(journalResults({...journalData,equipment_movements:[]},'equipment'),/Нет движений этого типа/);
  assert.match(journalResults(journalData,'equipment'),/Буровая установка[\s\S]+Пылесос/);
  assert.doesNotMatch(journalResults(journalData,'equipment'),/Герметик|Диск/);
});

test('подробности различают операции одной минуты по секундам проведения', () => {
  const html = journalResults({movements:[
    {type:'issue', name:'Коронка', created_at:'2026-11-18T11:00:29'},
    {type:'return', name:'Коронка', created_at:'2026-11-18T11:00:15'},
  ]});
  assert.match(html,/11:00:29<\/dd>[\s\S]+11:00:15<\/dd>/);
});

test('фактический расход сверх остатка восстанавливается после перерисовки формы', () => {
  const fields = consumableFields([{id:'1',name:'Анкер',unit:'шт.',quantity:'2.000'}],new Map([['1','4.5']]));
  assert.match(fields, /data-consumable="1"/);
  assert.match(fields, /value="4.5"/);
  assert.doesNotMatch(fields, /\bmax=/);
  assert.match(fields,/В вашем комплекте 2 шт\./);
  assert.doesNotMatch(consumableFields([],new Map()),/На объекте/);
});

test('принятый расход на проверке показывает фактическое количество и безопасный текст причины', () => {
  const html = submittedConsumables([{name:'Анкер',unit:'шт.',requested_quantity:'3.500',status:'pending',reason:'Остаток < расхода'}]);
  assert.match(html, /3,5 шт\. · На проверке/);
  assert.match(html, /Остаток &lt; расхода/);
});


test('оболочка склада не активирует обработчики списка объектов', () => {
  const page = warehousePage();
  assert.match(page, /class="page warehouse-page"/);
  assert.doesNotMatch(page, /class="[^"]*\bobject-list-page\b/);
});

test('двадцать объектов группируются в одну карточку материала с точной суммой', () => {
  const items = [{id:1,name:'Крепёж',unit:'кг'}, {id:2,name:'Крепёж',unit:'шт.'}];
  const places = Array.from({length:21},(_,i) => ({id:i+1,kind:i ? 'object' : 'base',object_id:i || null,name:i ? 'Объект '+i : 'База'}));
  const balances = places.map((p,i) => ({place_id:p.id,place_name:p.name,kind:p.kind,item_id:1,name:'Крепёж',unit:'кг',quantity:i ? '0.105' : '2.000',minimum:'1.000',shortage:i ? 'replenishment' : null}));
  balances.push({...balances[0],item_id:2,unit:'шт.',quantity:'0.000',shortage:'purchase'});
  const data = {items,places,balances};
  const state = {query:'',place:''};
  const summary = stockCards(data,state,true);
  assert.match(summary,/Материалов: 2/);
  assert.equal((summary.match(/class="objects-card warehouse-card"/g)||[]).length,2);
  assert.match(summary,/2,1 кг/);
  assert.match(summary,/20 объектов/);
  assert.doesNotMatch(summary,/Объект 20/);
  assert.doesNotMatch(summary,/<table|aria-expanded/);
  assert.doesNotMatch(stockCards(data,state,false),/data-operation/);
  const filtered = stockCards(data,{...state,place:'21'},true);
  assert.match(filtered,/Объект 20/);
  assert.match(filtered,/class="objects-card warehouse-card"/);
  const pilot = warehouseContent(data,{...state,view:'stock',stockPilot:true,need:''},{manage:true});
  assert.match(pilot,/<table\b/);
  assert.doesNotMatch(pilot,/data-stock-shortage/);
  assert.doesNotMatch(pilot,/data-destination=/);
  assert.match(pilot,/data-need="purchase"[^>]*>Нужна закупка\s*<span[^>]*>1</);
});

test('прежний минимум объекта остаётся справочным и не создаёт новую потребность', () => {
  const item = {id:7,name:'Диск',unit:'шт.'};
  const places = [
    {id:1,kind:'base',name:'База'},
    {id:2,object_id:22,kind:'object',name:'Объект'},
    {id:3,object_id:33,kind:'object',name:'Закрытый объект',closed:true},
  ];
  const balances = places.map(place => ({
    item_id:item.id,name:item.name,unit:item.unit,place_id:place.id,place_name:place.name,
    quantity:place.kind === 'base' ? '20.000' : '4.000',minimum:'6.000',
    shortage:place.kind === 'object' ? 'replenishment' : null,
  }));
  const data = {items:[item],places:[...places,{id:4,kind:'employee',employee_id:44,name:'Механик'}],balances};
  const summary = stockCards(data,{query:'',place:''},true);
  assert.doesNotMatch(summary,/data-stock-shortage/);
  assert.match(stockCards(data,{query:'',place:'2'},true),/data-stock-shortage/);
  assert.match(summary,/data-operation="issue" data-id="7" data-place="1"/);
  assert.match(stockCards(data,{query:'',place:'2'},true),/data-operation="reconcile_holder" data-id="7" data-place="2"/);
  assert.doesNotMatch(stockCards(data,{query:'',place:'2'},false),/data-operation/);
  assert.match(stockCards(data,{query:'',place:'',need:'purchase'},true),/Ничего не найдено/);
  assert.match(stockCards(data,{query:'',place:'',need:'replenishment'},true),/Ничего не найдено/);
  assert.doesNotMatch(stockCards(data,{query:'',place:'3',need:'replenishment'},true),/>Диск</);

  const site = stockDetails(data,item,'2',false,true);
  assert.match(site,/<dt>До минимума<\/dt><dd><span[^>]*>2 шт\./);
  assert.doesNotMatch(site,/data-operation="issue"|data-operation="threshold"/);
  assert.doesNotMatch(stockDetails(data,item,'2',false,false),/data-operation/);

  const closed = stockDetails(data,item,'3',false,true);
  assert.doesNotMatch(closed,/Нужен довоз|data-operation="issue"/);
  assert.match(closed,/data-operation="reconcile_holder"/);
  const shortages = stockDetails(data,item,'',true,true);
  assert.doesNotMatch(shortages,/>База<|Закрытый объект/);
  assert.doesNotMatch(shortages,/data-operation="return"|data-operation="threshold"/);
  assert.doesNotMatch(shortages,/data-operation="issue"/);

  const render = (target = data, need = '', place = '', manage = true) => warehouseContent(
    target,{view:'stock',stockPilot:true,query:'',place,need},{manage},
  );
  const ledger = render();
  assert.doesNotMatch(ledger,/data-destination|data-quantity/);
  assert.doesNotMatch(render(data,'','',false),/data-operation|Выдать 2/);
  assert.doesNotMatch(render({...data,balances:[{...balances[0],quantity:'1.000'},...balances.slice(1)]}),/Выдать 2/);
  assert.match(render(data,'replenishment','3'),/Ничего не найдено/);
  assert.match(render(data,'replenishment','3'),/data-need="replenishment"[^>]*>К отправке\s*<span[^>]*>0</);
  assert.match(render(data,'','2'),/data-operation="reconcile_holder" data-id="7" data-place="2"/);
  assert.match(render(data,'','2'),/data-stock-shortage/);
  const ordered = render({...data,items:[{...item,id:5,name:'Анкер'},item,{...item,id:9,name:'Смазка'}]});
  assert.match(ordered,/<tbody>[\s\S]*>Анкер<[\s\S]*>Диск<[\s\S]*>Смазка</);
});
const custodyPlaces = [
  {id:1,name:'База',kind:'base'}, {id:12,object_id:82,name:'Буровая',kind:'object'},
  {id:3,employee_id:33,name:'Иван С.',kind:'employee'}, {id:4,employee_id:44,name:'Вера К.',kind:'employee'},
  {id:5,name:'Сервис',kind:'service'},
];
const custodyItem = {id:7,name:'Диски',unit:'шт.',in_transit:'9.000'};
const custodyData = {
  places:custodyPlaces, items:[custodyItem],equipment:[],
  balances:custodyPlaces.slice(0,4).map((p,i)=>({
    item_id:7,place_id:p.id,place_name:p.name,kind:p.kind,name:'Диски',unit:'шт.',
    quantity:['20.000','13.000','6.000','1.000'][i],minimum:i ? '0.000':'28.000',shortage:i ? null:'purchase',
  })),
};
test('первый экран связывает выданный остаток с людьми и выносит выданные материалы перед остальным каталогом', () => {
  const data = {...custodyData,items:[{id:2,name:'Алмаз',unit:'шт.'},custodyItem]};
  const state = {view:'stock',query:'',place:'',need:''};
  const cards = warehouseContent(data,{...state,stockPilot:false},{manage:true});
  assert.match(cards,/Выдано сотрудникам[\s\S]*?>Диски<[\s\S]*?Остальные материалы[\s\S]*?>Алмаз</);
  for (const stockPilot of [false,true]) {
    const markup = warehouseContent(data,{...state,stockPilot},{manage:true});
    assert.match(markup,/Иван С\. · 6 шт\./);
    assert.match(markup,/Вера К\. · 1 шт\./);
  }
});
test('фильтр мест включает места с остатком, а выбор при выдаче остаётся доступным для всех сотрудников', () => {
  const emptyPlace = {id:'59',kind:'object',name:'Пустая площадка'};
  const newEmployee = {id:'60',kind:'employee',employee_id:99,name:'Новый сотрудник'};
  const data = {...custodyData,places:[...custodyPlaces,emptyPlace,newEmployee]};
  for (const stockPilot of [false,true]) {
    const html = warehouseContent(data,{view:'stock',query:'',place:'',need:'',stockPilot},{manage:true});
    const options = html.match(/<select data-place-filter>([\s\S]*?)<\/select>/)[1];
    assert.doesNotMatch(options,/Пустая площадка|Новый сотрудник/);
    assert.match(options,/Буровая/);
    assert.match(options,/Вера К\./);
    assert.match(html,/data-operation="issue"/);
  }
});
test('очередь заявок показывает оставшееся к отправке отдельно от груза в пути в обеих ведомостях',() => {
  const data = {...custodyData,items:[{...custodyItem,requested_remaining:'3.500'}]};
  for (const stockPilot of [true,false]) {
    const html = warehouseContent(data,{view:'stock',place:'',query:'',need:'replenishment',stockPilot},{manage:true});
    assert.match(html,/К отправке по заявкам · 3,5 шт\./);
    assert.match(html,/data-open-stock-supply/);
    assert.match(html,/В пути[\s\S]+?9\s*(?:<[^>]+>)*\s*шт\./);
  }
});

test('строка закупки показывает нехватку до минимума базы независимо от старого минимума объекта',() => {
  const balances = custodyData.balances.map(row => row.kind === 'base' ? {...row,quantity:'67.000',minimum:'80.000'}
    : row.kind === 'object' ? {...row,minimum:'95.000'} : row);
  const data = {...custodyData,balances,items:[{...custodyItem,requested_remaining:'4.000'}]};
  for (const stockPilot of [true,false]) {
    const render = place => warehouseContent(data,{view:'stock',query:'',need:'',stockPilot,place},{manage:true});
    assert.match(render(''),/Нужна закупка[\s\S]*?До минимума 13 шт\./);
    assert.doesNotMatch(render(''),/До минимума 82 шт\./);
    assert.doesNotMatch(render(''),/Ниже прежнего минимума/);
    assert.match(render('3'),/К отправке по всем заявкам · 4 шт\./);
    assert.doesNotMatch(render('12'),/До минимума 13 шт\./);
  }
});

test('минимум редактируют на базе; карточка без балансов показывает ноль на базе',async () => {
  const {operationFields} = await import('../../public/manager/warehouse/warehouse-view.js');
  const form = operationFields('threshold',custodyData,7);
  assert.doesNotMatch(form,/Иван С\.|Вера К\.|Буровая|Сервис/);
  assert.match(form,/name="place_id" value="1"/);
  const detail = stockDetails({...custodyData,balances:[]},custodyItem,'',false,true);
  assert.match(detail,/На базе[\s\S]*?0 шт\./);
});

test('обе ведомости разделяют личные комплекты, старые записи и груз в пути', () => {
  for (const stockPilot of [true,false]) {
    const render = place => warehouseContent(custodyData,{view:'stock',query:'',need:'',stockPilot,place},{manage:true});
    const html = render('');
    assert.match(html,/У сотрудников/);
    assert.match(html,/7\s*(?:<[^>]+>)*\s*шт\./);
    assert.match(html,/Получатель не указан/);
    assert.match(html,/В пути/);
    assert.match(html,/Выдать сотруднику/);
    assert.match(render('3'),/data-operation="return" data-id="7" data-place="3"/);
    assert.doesNotMatch(render('3'),/>Минимум</);
    assert.match(render('12'),/>Прежний минимум</);
    assert.match(render('12'),/data-operation="reconcile_holder" data-id="7" data-place="12"/);
    assert.doesNotMatch(render('12'),/data-operation="return"/);
  }
  const html = stockDetails(custodyData,custodyItem,'',false,true);
  assert.match(html,/До минимума[\s\S]*?8 шт\./);
  assert.match(html,/В пути[\s\S]*?9 шт\./);
  assert.match(html,/Иван С\.[\s\S]*?6 шт\./);
  assert.match(html,/Вера К\.[\s\S]*?1 шт\./);
  assert.match(html,/Получатель не указан/);
});

test('форма отделяет сотрудника-получателя от назначения и требует причину сверки', async () => {
  const {operationFields} = await import('../../public/manager/warehouse/warehouse-view.js');
  const issue = operationFields('issue',custodyData,7,1,12);
  const recipient = issue.match(/<select name="to_place_id"[^>]*>[\s\S]*?<\/select>/)[0];
  assert.match(recipient,/required[\s\S]+Иван С\.[\s\S]+Вера К\./);
  assert.doesNotMatch(recipient,/База|Буровая|Сервис/);
  assert.match(issue,/<select name="object_id"><option value="">[^<]+<\/option><option value="82" selected>Буровая/);
  assert.match(operationFields('reconcile_holder',custodyData,7,12),/to_place_id[\s\S]+Иван С\.[\s\S]+max="13.000"[\s\S]+<textarea name="comment"[^>]*required/);
  assert.doesNotMatch(operationFields('return',custodyData,7,3),/name="object_id"|name="to_place_id"/);
});

test('расходы по объекту показывают проведённые количества без прежних остатков и техники', () => {
  const html = objectWarehouseSummary({equipment:[],legacy_equipment:[{name:'Старая машина'}],
    balances:[custodyData.balances[1]],consumptions:[{item_id:77,name:'Смазка',unit:'кг',quantity:'3.500'}]});
  assert.match(html,/<h3>Израсходовано<\/h3>[\s\S]*?Смазка[\s\S]*?3,5 кг/);
  assert.doesNotMatch(html,/Диски|Старая машина|Получатель не указан/);
});

test('оборудование показывает текущего держателя, дорогу и сверку, учитывает незавершённую передачу', () => {
  const equipment = [
    {id:1,name:'Один',warehouse_place_id:1}, {id:2,name:'Два',warehouse_place_id:3,pending_transfer_id:66},
    {id:3,name:'Три',warehouse_place_id:null,kind:'transit',transport_to_place_id:5,holder_name:'Вера К.'},
    {id:4,name:'Четыре',warehouse_place_id:5}, {id:5,name:'Пять',warehouse_place_id:12},
  ];
  const html = equipmentCards({...custodyData,equipment},{equipmentQuery:''},true);
  for (const label of ['На базе','У сотрудников','В пути','В сервисе','Требуется сверка','Иван С.','Вера К.','Ожидает приёмки']) assert.ok(html.includes(label),label);
  assert.doesNotMatch(html,/data-operation="move" data-id="2"/);
  assert.match(html,/data-operation="move" data-id="3"/);
});

test('кладовщик может отменить очную передачу конкретной единицы до приёмки',async () => {
  const {operationFields} = await import('../../public/manager/warehouse/warehouse-view.js');
  const handoff = {id:20,name:'Машина',warehouse_place_id:3,kind:'employee',pending_transfer_id:801,holder_name:'Иван С.',pending_recipient_name:'Вера К.'};
  const data = {...custodyData,equipment:[handoff,{...handoff,id:21,pending_transfer_id:802,supply_shipment_line_id:71}]};
  const html = equipmentCards(data,{equipmentQuery:''},true);
  assert.match(html,/data-operation="cancel_handoff" data-id="20" data-place="801"[^>]*>Отменить передачу/);
  assert.doesNotMatch(html,/data-operation="cancel_handoff" data-id="21"/);
  assert.doesNotMatch(equipmentCards(data,{equipmentQuery:''},false),/data-operation="cancel_handoff"/);
  const content = operationFields('cancel_handoff',data,20,801);
  assert.match(content,/Машина[\s\S]+Иван С\.[\s\S]+Вера К\./);
  assert.doesNotMatch(content,/<select|<textarea/);
});

test('в паспорте единицы явно указано её текущее место, включая базу, сервис и дорогу',async () => {
  const {equipmentLocationFacts} = await import('../../public/manager/warehouse/warehouse-view.js');
  for (const [unit,label] of [[{warehouse_place_id:1},'На базе'],[{warehouse_place_id:5},'В сервисе'],
    [{kind:'transit',warehouse_place_id:3,transport_to_place_id:5},'В пути']]) {
    assert.match(equipmentLocationFacts(unit,custodyPlaces),new RegExp('<dt>Место</dt><dd>'+label+'</dd>'));
  }
});

test('команда движения передаёт именно место, которое видел кладовщик, в том числе неизвестное',async () => {
  const {equipmentMoveInput} = await import('../../public/manager/warehouse/warehouse-view.js');
  assert.deepEqual(equipmentMoveInput({id:13,warehouse_place_id:3},{place_id:'5',transport:'on',courier_employee_id:'33'}),{
    equipment_id:13,expected_place_id:3,place_id:'5',transport:true,courier_employee_id:'33',
  });
  assert.deepEqual(equipmentMoveInput({id:13,warehouse_place_id:null},{place_id:'3',comment:'акт'}),{
    equipment_id:13,expected_place_id:null,place_id:'3',comment:'акт',
  });
});
test('перемещение предлагает базу, сотрудника и сервис, для поездки есть перевозчик, для прежней машины причина', async () => {
  const {operationFields} = await import('../../public/manager/warehouse/warehouse-view.js');
  const equipment = [{id:8,name:'Бур',warehouse_place_id:12,place_name:'Буровая'},
    {id:9,name:'Пила',kind:'transit',transport_to_place_id:5,holder_name:'Вера К.'}];
  const data = {...custodyData,equipment};
  const fields = operationFields('move',data,8);
  const destination = fields.match(/<select name="place_id"[^>]*>[\s\S]*?<\/select>/)[0];
  assert.doesNotMatch(destination,/Буровая/);
  assert.match(destination,/База[\s\S]+Иван С\.[\s\S]+Сервис/);
  assert.match(fields,/name="transport"/);
  assert.match(fields,/name="courier_employee_id"[\s\S]*?value="44"/);
  assert.match(fields,/<textarea name="comment"[^>]*required/);
  const arrived = operationFields('move',data,9);
  assert.match(arrived,/name="place_id" value="5"/);
  assert.doesNotMatch(arrived,/select name="place_id"|name="transport"/);
});

test('история в карточке запрашивает движения выбранного материала независимо от общего журнала', async () => {
  const {loadMaterialHistory} = await import('../../public/manager/warehouse/warehouse-view.js');
  const root = {isConnected:true};
  const calls = [];
  await loadMaterialHistory(root,'7',async (...args) => {
    calls.push(args);
    return {movements:[{item_id:7,id:90,name:'Диски',type:'issue',from_place_name:'База',to_place_name:'Иван С.',object_name:'Буровая'}]};
  });
  assert.deepEqual(calls,[['/api/manager/warehouse/items/7/movements',undefined,'GET']]);
  assert.match(root.innerHTML,/База[\s\S]+Иван С\.[\s\S]+Буровая/);
  const nodes = [];
  root.ownerDocument = {
    createElement: tag => ({ tag, dataset: {}, setAttribute(name, value) { this[name] = value; } }),
  };
  root.replaceChildren = node => nodes.splice(0, nodes.length, node);
  root.append = node => nodes.push(node);
  await loadMaterialHistory(root, '7', async () => { throw Error('Нет связи с «Участок <2>»'); });
  assert.equal(nodes[0].role, 'alert');
  assert.equal(nodes[0].textContent, 'Нет связи с «Участок <2>»');
  assert.equal(nodes[1].tag, 'button');
  assert.equal(nodes[1].dataset.retryHistory, '');
  assert.match(nodes[1].textContent, /Повторить/);
});

test('история оборудования показывает автора и причину установленного места',async () => {
  const {warehouseEquipmentHistory} = await import('../../public/manager/warehouse/warehouse-view.js');
  const movement = {id:1,equipment_id:2,created_at:'2026-12-01T08:00:00Z',from_place_name:'Склад',to_place_name:'Петров',
    actor_login:'кладовщик',reason:'Сверено по акту <7>'};
  for (const html of [warehouseEquipmentHistory([movement]),journalResults({equipment_movements:[movement]})]) {
    assert.match(html,/Склад[\s\S]*?Петров/);
    assert.match(html,/кладовщик/);
    assert.match(html,/Сверено по акту &lt;7&gt;/);
  }
});

test('сверка получателя имеет свой вид операции в журнале и корректную пиктограмму',() => {
  const html = journalResults({movements:[{type:'reconcile_holder',from_place_name:'Объект',to_place_name:'Рабочий',comment:'Сверено по ведомости'}]});
  assert.match(html,/Сверка получателя/);
  assert.doesNotMatch(html,/<path d="undefined"/);
});

test('для поездки машины у сотрудника доступен фактический держатель',async () => {
  const {operationFields} = await import('../../public/manager/warehouse/warehouse-view.js');
  const data = {...custodyData,equipment:[{id:8,name:'Бур',warehouse_place_id:3,kind:'employee'}]};
  const form = operationFields('move',data,8);
  const courier = form.match(/<select name="courier_employee_id"[^>]*>[\s\S]*?<\/select>/)[0];
  assert.match(courier,/<option value="33" selected>Иван С\./);
  assert.doesNotMatch(courier,/Вера К\./);
});

test('складская проверка расхода показывает фактический объект, сотрудника и место прежней записи', () => {
  const data = {reviews:[{id:1,name:'Диски',place_name:'Иван С.',employee_name:'Иван С.',object_name:'Карьер',status:'pending'},
    {id:2,name:'Масло',place_name:'Депо',employee_name:null,object_name:'Депо',status:'pending'}]};
  const html = warehouseContent(data,{view:'reviews',status:'pending'},{manage:true});
  assert.match(html,/Диски[\s\S]*?Иван С\.[\s\S]*?Карьер/);
  assert.match(html,/Масло[\s\S]*?Получатель не указан[\s\S]*?Депо/);
});

test('предпросмотр выдачи показывает остатки базы и выбранного человека до подтверждения', async () => {
  const {issuePreview,operationFields} = await import('../../public/manager/warehouse/warehouse-view.js');
  const data = {
    places:[{id:1,kind:'base',name:'База'},{id:2,kind:'employee',name:'Бурильщик'},{id:3,kind:'employee',name:'Мастер'}],
    balances:[{item_id:7,place_id:1,name:'Анкер',quantity:'90.000',unit:'шт.'},{item_id:7,place_id:2,quantity:'12.000'},
      {item_id:8,place_id:1,name:'Смазка',quantity:'3.250',unit:'кг'},{item_id:8,place_id:2,quantity:'0.250'}],
  };
  assert.match(operationFields('issue',data,7,1),/data-issue-preview[^>]*hidden/);
  assert.doesNotMatch(operationFields('return',data,7,2),/data-issue-preview/);
  assert.match(issuePreview(data,7,1,2,'1'),/На базе[\s\S]*?90 → 89 шт\.[\s\S]*?Бурильщик[\s\S]*?12 → 13 шт\./);
  assert.match(issuePreview(data,7,1,3,'2'),/На базе[\s\S]*?90 → 88 шт\.[\s\S]*?Мастер[\s\S]*?0 → 2 шт\./);
  assert.match(issuePreview(data,8,1,2,'0.005'),/3,25 → 3,245 кг[\s\S]*?0,25 → 0,255 кг/);
  for (const invalid of ['','0','-1','90.001','1.0001','1e1','0'.repeat(40) + '1']) assert.equal(issuePreview(data,7,1,2,invalid),'');
  assert.equal(issuePreview(data,7,1,'','1'),'');
});
