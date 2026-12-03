import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as warehouse from '../../public/manager/warehouse/warehouse-view.js';
import * as supply from '../../public/manager/warehouse/supply-view.js';
import { supplyInput, requestDetails, supplyDraftFields, restoreSupplyDraft } from '../../public/manager/warehouse/supply-view.js';

test('план смешанной заявки отправляет конкретную технику и выбранные количества материалов', () => {
  const fields = new FormData();
  fields.set('due_at','2026-11-22T15:15');
  fields.set('warehouse_assignee_id','19');
  fields.set('recipient_employee_id','530');
  fields.set('item:17','30.5');
  fields.set('item:18','');
  fields.set('unit:9007199254740993','1');
  assert.deepEqual(supplyInput('create',fields), {
    due_at:new Date('2026-11-22T15:15').toISOString(), warehouse_assignee_id:'19', recipient_employee_id:'530', lines:[{item_id:'17',quantity:'30.5'},{equipment_id:'9007199254740993'}],
  });
});

test('план показывает срок, первую реакцию и отдельно исходное, доставленное и ожидаемое количество', () => {
  const at = '2026-11-20T10:45:00Z';
  const details = requestDetails({id:'1',due_at:at,status:'in_progress',warehouse_assignee_name:'Иванов',warehouse_assignee_id:'9007199254740993',taken_at:at,taken_by_name:'Петров',
    object:{name:'Объект'},lines:[{id:'9',name:'Анкеры',unit:'шт',quantity:'30',dispatched:'30',delivered:'20',in_transit:'10',to_dispatch:'0'}],shipments:[]},{});
  assert.match(details,/Срок[\s\S]+20\.11\.2026/);
  assert.match(details,/Взял в работу[\s\S]+Петров/);
  assert.match(details,/<dt>Кладовщик<\/dt><dd>Иванов · № 9007199254740993<\/dd>/);
  for (const [label,n] of [['План',30],['Отправлено',30],['Доставлено',20],['В пути',10],['К отправке',0]]) {
    assert.match(details,new RegExp('<dt>'+label+'</dt><dd>'+n+' шт</dd>'));
  }
});

test('склад видит получателя и его фактический комплект рядом с потребностью', () => {
  const request = {id:'4',status:'new',object:{name:'Депо'},recipient_name:'Оператор А',
    recipient_kit:[{name:'Диски',quantity:'4.000',unit:'шт'}],
    lines:[{name:'Перчатки',quantity:'20',unit:'пар',in_transit:'0',to_dispatch:'20'}],shipments:[]};
  const details = requestDetails(request,{canManage:true});
  assert.match(details,/Получатель<\/dt><dd>Оператор А/);
  assert.match(details,/Комплект получателя[\s\S]*Диски[\s\S]*4 шт/);
  const shipment = {id:'8',object:request.object,recipient_name:'Оператор А',lines:[{id:'10',name:'Бур',
    unit:'шт',quantity:'1',delivered:'0',returned:'0',in_transit:'1',inventory_number:'01',
    handoffs:[{status:'pending',opened_at:'2026-12-01T00:00:00Z'}]}]};
  const card = supply.myShipmentCard(shipment);
  assert.match(card,/Получатель<\/dt><dd>Оператор А/);
  assert.match(card,/Ожидает приёмки/);
  assert.doesNotMatch(card,/data-delivery-action="full"/);
  assert.throws(() => supply.deliveryLines(shipment),/Отметьте/);
});

test('техника в пути в отдельной группе и без ручного перемещения', () => {
  const html=warehouse.equipmentCards({places:[{id:'1',name:'База',kind:'base'}],
    equipment:[{id:'5',name:'Бур',kind:'transit',place_name:'В пути',warehouse_place_id:null}]},{equipmentQuery:''},true);
  assert.match(html,/>В пути</);
  assert.doesNotMatch(html,/data-operation="move"/);
});

test('журнал называет операции снабжения как для материалов, так и для техники', () => {
  for (const [type,label] of [['supply_dispatch','Отправка с базы'],['supply_delivery','Доставка'],['supply_return','Возврат из доставки']]) {
    const html=warehouse.journalResults({movements:[{id:'1',name:'Анкеры',type}],equipment_movements:[{id:'1',name:'Бур',supply_type:type}]});
    assert.equal(html.split(label).length-1,2);
  }
});

test('отклонённый повтор восстанавливает срок и состав, количество, доставщика и причину', () => {
  const due_at = new Date('2026-11-24T12:15').toISOString();
  assert.deepEqual(supplyDraftFields('create',{due_at,warehouse_assignee_id:'19',lines:[{equipment_id:'789'},{item_id:'34',quantity:'30.5'}]}),
    {due_at:'2026-11-24T12:15',warehouse_assignee_id:'19','unit:789':'1','item:34':'30.5'});
  assert.deepEqual(supplyDraftFields('dispatch',{courier_user_id:'19',lines:[{request_line_id:'82',quantity:'7.5'}]}),
    {courier_user_id:'19','line:82':'7.5'});
  assert.deepEqual(supplyDraftFields('return',{reason:'Возврат',lines:[{shipment_line_id:'15',quantity:'2'}]}),
    {reason:'Возврат','line:15':'2'});
  assert.deepEqual(supplyDraftFields('close',{reason:'Отмена'}),{reason:'Отмена'});
});

test('недоступные строки и доставщик остаются в сводке, доступное количество восстанавливается', () => {
  const amount = {type:'number',value:'',max:'10'};
  const courier = {type:'select-one',value:'',options:[{value:'11'}]};
  const form = {elements:{namedItem:name => ({'line:1':amount,courier_user_id:courier})[name]}};
  const command = {action:'dispatch',input:{courier_user_id:'9',lines:[
    {request_line_id:'1',quantity:'3'},{request_line_id:'2',quantity:'6'},
  ]},labels:{'line:1':'Проволока, кг','line:2':'Анкеры <М12>, шт',courier_user_id:'Иванов'}};
  const html=restoreSupplyDraft(command,form);
  assert.equal(amount.value,'3');
  assert.equal(courier.value,'');
  assert.match(html,/Анкеры &lt;М12&gt;, шт[\s\S]*6/);
  assert.match(html,/Доставщик[\s\S]*Иванов/);
  assert.doesNotMatch(html,/Проволока|<input|<select/);
  const stopped=restoreSupplyDraft(command);
  assert.match(stopped,/Проволока, кг[\s\S]*3/);
});

const outbound = {
  id:'9007199254740993', request_id:'7', dispatched_at:'2026-11-20T08:00:00Z', due_at:'2026-11-20T11:00:00Z',
  object:{id:'4',name:'Участок <Юг>',closed_at:null}, status:'in_transit',
  lines:[
    {id:'9007199254740994',name:'Анкеры',unit:'шт',inventory_number:null,quantity:'30.000',delivered:'0.000',returned:'0.000',in_transit:'30.000'},
    {id:'9',name:'Установка',unit:'шт',inventory_number:'БУР-1',quantity:'1.000',delivered:'0.000',returned:'0.000',in_transit:'1.000'},
  ],
};
const partial = {
  ...outbound,
  lines:[
    {...outbound.lines[0],delivered:'20.000',in_transit:'10.000'},
    {...outbound.lines[1],delivered:'1.000',in_transit:'0.000'},
  ],
};

test('полное подтверждение отправляет только остающиеся в пути количества', () => {
  assert.equal(typeof supply.deliveryLines,'function','Кабинету нужен сбор остатков отправки');
  assert.deepEqual(supply.deliveryLines(partial),[{shipment_line_id:'9007199254740994',quantity:'10.000'}]);
});

test('частичное подтверждение отправляет выбранную технику и фактическое количество', () => {
  assert.equal(typeof supply.deliveryLines,'function','Кабинету нужен сбор отмеченных строк');
  const form = new FormData();
  form.set('line:9007199254740994','20');
  form.set('line:9','1');
  assert.deepEqual(supply.deliveryLines(outbound,form),[
    {shipment_line_id:'9007199254740994',quantity:'20'}, {shipment_line_id:'9',quantity:'1'},
  ]);
  form.set('line:9007199254740994','31');
  assert.throws(() => supply.deliveryLines(outbound,form), /Анкеры/);
});

function memoryStorage() {
  const storage = new Map();
  return {
    getItem:key => storage.get(key) ?? null,
    setItem:(key,value) => storage.set(key,value),
    removeItem:key => storage.delete(key),
  };
}

test('повтор подтверждённой доставки обновляет остатки её объекта даже при сбое чтения списка', async () => {
  const storage = memoryStorage();
  const changedObjects = [];
  const onConfirmed = objectId => changedObjects.push(objectId);
  const before = supply.createDeliveryFlow({actorId:'2',storage,onConfirmed,api:async () => {
    throw new Error('Ответ на запись потерян');
  }});
  assert.equal((await before.deliver(outbound)).unknown,true);
  assert.deepEqual(changedObjects,[]);
  const reopened = supply.createDeliveryFlow({actorId:'2',storage,onConfirmed,api:async (_path,_input,method) => {
    if (method === 'POST') return {ok:true,shipment:{id:outbound.id}};
    throw new Error('Список временно недоступен');
  }});
  const result = await reopened.repeat();
  assert.equal(result.confirmed,true);
  assert.match(result.readError.message,/временно недоступен/);
  assert.deepEqual(changedObjects,['4']);
  await reopened.read();
  assert.deepEqual(changedObjects,['4']);
});

test('после частичной доставки кабинет показывает подтверждённые 20 и оставшиеся 10', async () => {
  assert.equal(typeof supply.createDeliveryFlow,'function','Кабинету нужен цикл подтверждения и чтения');
  const flow = supply.createDeliveryFlow({actorId:'2',storage:memoryStorage(),api:async (path,input,method) => {
    if (method === 'POST') {
      assert.equal(path,'/api/employee/supply-shipments/9007199254740993/deliver');
      assert.match(input.command_id,/^[0-9a-f-]{36}$/);
      assert.deepEqual(input.lines,[{shipment_line_id:'9007199254740994',quantity:'20'}]);
      return {ok:true,shipment:{id:outbound.id}};
    }
    assert.equal(path,'/api/employee/supply-shipments');
    return {shipments:[partial]};
  }});
  const form = new FormData();
  form.set('line:9007199254740994','20');
  const update = await flow.deliver(outbound,form);
  assert.equal(update.confirmed,true);
  assert.deepEqual(update.shipments.map(row => row.lines[0].in_transit),['10.000']);
  assert.equal(typeof supply.myShipmentCard,'function','Кабинету нужна карточка доставки');
  const html = supply.myShipmentCard(update.shipments[0]);
  assert.match(html,/<dt>Доставлено<\/dt><dd>20 шт<\/dd>/);
  assert.match(html,/<dt>В пути<\/dt><dd>10 шт<\/dd>/);
  assert.match(html,/Участок &lt;Юг&gt;/);
  assert.match(html,/Инв. № БУР-1/);
});

test('потеря ответа при записи восстанавливает UUID и состав команды после перезагрузки', async () => {
  assert.equal(typeof supply.createDeliveryFlow,'function','Кабинету нужно восстановление неясного результата');
  const storage = memoryStorage();
  const posts = [];
  const api = async (_path,input,method) => {
    if (method === 'GET') return {shipments:[partial]};
    posts.push(input);
    if (posts.length === 1) throw new Error('Ответ потерян');
    return {ok:true,shipment:{id:outbound.id}};
  };
  const form = new FormData();
  form.set('line:9007199254740994','20');
  form.set('line:9','1');
  const before = supply.createDeliveryFlow({api,actorId:'2',storage});
  assert.equal((await before.deliver(outbound,form)).unknown,true);
  const after = supply.createDeliveryFlow({api,actorId:'2',storage});
  assert.ok(after.pending());
  assert.equal(after.pending().labels['line:9'],'Установка · Инв. № БУР-1');
  assert.equal(supply.createDeliveryFlow({api,actorId:'3',storage}).pending(),null);
  assert.equal((await after.repeat()).confirmed,true);
  assert.deepEqual(posts,[posts[0],posts[0]]);
  assert.equal(after.pending(),null);
});

test('после проведённой записи повтор загрузки выполняет только GET', async () => {
  assert.equal(typeof supply.createDeliveryFlow,'function','Кабинету нужно отличать ошибку чтения от ошибки записи');
  const history = [];
  const settled = {...partial,status:'delivered',lines:[{...partial.lines[0],delivered:'30.000',in_transit:'0.000'},partial.lines[1]]};
  const flow = supply.createDeliveryFlow({actorId:'2',storage:memoryStorage(),api:async (_path,_input,method) => {
    history.push(method);
    if (method === 'POST') return {ok:true,shipment:{id:outbound.id}};
    if (history.length === 2) throw new Error('Чтение недоступно');
    return {shipments:[settled]};
  }});
  const update = await flow.deliver(partial);
  assert.equal(update.confirmed,true);
  assert.match(update.readError.message,/Чтение недоступно/);
  assert.equal(flow.pending(),null);
  assert.equal((await flow.read()).shipments[0].status,'delivered');
  assert.deepEqual(history,['POST','GET','GET']);
});

for (const [status, localMessage] of [[401,/Войдите снова/],[403,/Доступ к доставкам закрыт/]]) {
  test('отказ ' + status + ' не стирает неизвестную доставку до возвращения того же сотрудника', async () => {
    const storage = memoryStorage();
    const posts = [];
    let accessRestored = false;
    const api = async (_path,input,method) => {
      if (method === 'POST') {
        posts.push(input);
        if (posts.length === 1) throw new Error('Ответ потерян');
      }
      if (!accessRestored) throw Object.assign(new Error('Недоступно'),{status});
      return method === 'POST' ? {ok:true,shipment:{id:outbound.id}} : {shipments:[partial]};
    };
    const before = supply.createDeliveryFlow({api,actorId:'2',storage});
    const form = new FormData();
    form.set('line:9007199254740994','20');
    assert.equal((await before.deliver(outbound,form)).unknown,true);
    const command = before.pending();
    assert.match((await before.repeat()).accessDenied ?? '',localMessage);
    assert.deepEqual(before.pending(),command);
    assert.match((await before.read()).accessDenied ?? '',localMessage);
    assert.deepEqual(before.pending(),command);
    assert.equal(supply.createDeliveryFlow({api,actorId:'3',storage}).pending(),null);

    accessRestored = true;
    const reopened = supply.createDeliveryFlow({api,actorId:'2',storage});
    assert.deepEqual(reopened.pending(),command);
    const result = await reopened.repeat();
    assert.equal(result.confirmed,true);
    assert.deepEqual(result.shipments,[partial]);
    assert.deepEqual(posts,[command.input,command.input,command.input]);
    assert.equal(reopened.pending(),null);
  });
}

test('отказ GET не завершает неизвестную команду даже до первого повтора', async () => {
  const flow = supply.createDeliveryFlow({actorId:'2',storage:memoryStorage(),api:async (_path,_input,method) => {
    if (method === 'POST') throw new Error('Ответ потерян');
    throw Object.assign(new Error('auth'),{status:401});
  }});
  assert.equal((await flow.deliver(outbound)).unknown,true);
  const saved = flow.pending();
  assert.match((await flow.read()).accessDenied ?? '',/Войдите снова/);
  assert.deepEqual(flow.pending(),saved);
});

test('отказ исходного POST сохраняет UUID, пока параллельный повтор может завершиться', async () => {
  const storage = memoryStorage();
  const initial = Promise.withResolvers();
  const replay = Promise.withResolvers();
  const bodies = [];
  const api = async (_path,input) => {
    bodies.push(input);
    return bodies.length === 1 ? initial.promise : replay.promise;
  };
  const before = supply.createDeliveryFlow({api,actorId:'2',storage});
  const first = before.deliver(outbound);
  const reopened = supply.createDeliveryFlow({api,actorId:'2',storage});
  const retry = reopened.repeat();
  initial.reject(Object.assign(new Error('role'),{status:403}));
  assert.match((await first).accessDenied ?? '',/Доступ к доставкам закрыт/);
  replay.reject(new Error('Ответ параллельного повтора потерян'));
  assert.equal((await retry).unknown,true);
  assert.deepEqual(reopened.pending()?.input,bodies[0]);
  assert.deepEqual(bodies,[bodies[0],bodies[0]]);
});

test('потеря сессии при чтении сохраняет подтверждённый результат POST', async () => {
  const history = [];
  const flow = supply.createDeliveryFlow({actorId:'2',storage:memoryStorage(),api:async (_path,_input,method) => {
    history.push(method);
    if (method === 'POST') return {ok:true,shipment:{id:outbound.id}};
    throw Object.assign(new Error('auth'),{status:401});
  }});
  const update = await flow.deliver(partial);
  assert.equal(update.confirmed,true);
  assert.match(update.accessDenied ?? '',/Войдите снова/);
  assert.equal(flow.pending(),null);
  assert.deepEqual(history,['POST','GET']);
});

test('повтор без pending после подтверждения в другом представлении читает текущую доставку', async () => {
  const storage = memoryStorage();
  const history = [];
  const post = Promise.withResolvers();
  const api = async (_path,_input,method) => {
    history.push(method);
    return method === 'POST' ? post.promise : {shipments:[partial]};
  };
  const before = supply.createDeliveryFlow({api,actorId:'2',storage});
  const delivered = before.deliver(outbound);
  const after = supply.createDeliveryFlow({api,actorId:'2',storage});
  assert.ok(after.pending());
  post.resolve({ok:true,shipment:{id:outbound.id}});
  assert.equal((await delivered).confirmed,true);
  const update = await after.repeat();
  assert.deepEqual(update.shipments,[partial]);
  assert.equal(update.confirmed,undefined);
  assert.deepEqual(history,['POST','GET','GET']);
});

test('поздний ответ на предыдущую команду сохраняет новую команду для восстановления', async () => {
  const storage = memoryStorage();
  const first = Promise.withResolvers();
  const next = Promise.withResolvers();
  const posts = [];
  const api = async (_path,input,method) => {
    if (method === 'GET') return {shipments:[partial]};
    posts.push(input);
    if (posts.length === 1) return first.promise;
    if (posts.length === 3) return next.promise;
    return {ok:true,shipment:{id:outbound.id}};
  };
  const earlier = supply.createDeliveryFlow({api,actorId:'2',storage});
  const previousDelivery = earlier.deliver(outbound);
  const reopened = supply.createDeliveryFlow({api,actorId:'2',storage});
  assert.equal((await reopened.repeat()).confirmed,true);
  const nextDelivery = reopened.deliver(partial);
  first.resolve({ok:true,shipment:{id:outbound.id}});
  assert.equal((await previousDelivery).confirmed,true);
  assert.equal(reopened.pending()?.input.command_id,posts[2].command_id);
  next.reject(new Error('Второй ответ потерян'));
  assert.equal((await nextDelivery).unknown,true);
  assert.equal((await reopened.repeat()).confirmed,true);
  assert.deepEqual(posts,[posts[0],posts[0],posts[2],posts[2]]);
  assert.notEqual(posts[0].command_id,posts[2].command_id);
  assert.equal(reopened.pending(),null);
});

test('карточка показывает отдельные движения отправки в порядке сервера с фактическими количествами', () => {
  const at = '2026-11-20T10:45:21Z';
  const movements = [
    {shipment_line_id:'31',type:'supply_dispatch',quantity:'30.000',created_at:'2026-11-20T10:45:24Z',actor_name:'Склад <1>',reason:null},
    {shipment_line_id:'31',type:'supply_delivery',quantity:'14.500',created_at:'2026-11-20T10:45:25Z',actor_name:'Сидоров',reason:null},
    {shipment_line_id:'32',type:'supply_delivery',quantity:'1.000',created_at:'2026-11-20T10:45:25Z',actor_name:'Сидоров',reason:null},
    {shipment_line_id:'31',type:'supply_delivery',quantity:'5.500',created_at:'2026-11-20T10:45:26Z',actor_name:'Сидоров',reason:null},
    {shipment_line_id:'31',type:'supply_return',quantity:'10.000',created_at:'2026-11-20T10:45:27Z',actor_name:'Склад <2>',reason:'Излишек <10>'},
  ];
  const details = requestDetails({due_at:at,status:'in_progress',opened_at:'2026-11-20T10:45:22Z',opened_by_name:'Иванов',
    taken_at:'2026-11-20T10:45:23Z',taken_by_name:'Петров',object:{name:'Объект'},lines:[],shipments:[{
      id:'7',status:'settled',dispatched_at:movements[0].created_at,dispatched_by_name:'Склад <1>',movements,
      lines:[{id:'31',name:'Анкер <М12>',unit:'кг',quantity:'30',delivered:'20',returned:'10',in_transit:'0'},
        {id:'32',equipment_id:'9',name:'Установка',unit:'шт',inventory_number:'БУР-1',quantity:'1',delivered:'1',returned:'0',in_transit:'0'}],
    }]},{});
  assert.match(details,/Ознакомился<\/dt><dd>Иванов · <time[^>]+>[^<]+:22<\/time>/);
  assert.match(details,/Взял в работу<\/dt><dd>Петров · <time[^>]+>[^<]+:23<\/time>/);
  assert.match(details,/Отправил<\/dt><dd>Склад &lt;1&gt; · <time[^>]+>[^<]+:24<\/time>/);
  const eventList = details.slice(details.indexOf('История движений'));
  assert.equal((eventList.match(/Доставка/g) || []).length,3);
  assert.match(eventList,/Отправка с базы[\s\S]*Анкер &lt;М12&gt;[\s\S]*30 кг[\s\S]*Склад &lt;1&gt;[\s\S]*:24<\/time>/);
  assert.match(eventList,/Доставка[\s\S]*14,5 кг[\s\S]*Сидоров[\s\S]*:25<\/time>[\s\S]*Установка · Инв\. № БУР-1[\s\S]*1 шт[\s\S]*5,5 кг[\s\S]*:26<\/time>/);
  assert.match(eventList,/Возврат из доставки[\s\S]*10 кг[\s\S]*Склад &lt;2&gt;[\s\S]*:27<\/time>[\s\S]*Излишек &lt;10&gt;/);
});

const managerDispatch = quantity => ({action:'dispatch',selected:'7',input:{courier_user_id:'13',lines:[{request_line_id:'31',quantity}]}});
const managerAccepted = {ok:true,shipment:{id:'4'}};
const managerQueue = '/api/manager/warehouse/supply-requests';
test('склад видит состав, доставщика и фактическое время перед свёрнутой детализацией', () => {
  const at = '2026-11-23T06:05:40Z';
  const line = {id:'11',name:'Анкер',unit:'шт',quantity:'6',dispatched:'6',delivered:'3',in_transit:'3',to_dispatch:'0',returned:'0'};
  const shipment = {id:'27',status:'in_transit',courier_name:'Первый',lines:[line],movements:[
    {type:'supply_delivery',shipment_line_id:'11',quantity:'3',created_at:at,actor_name:'Первый'}]};
  const request = {status:'in_progress',object:{name:'Север'},lines:[line],shipments:[shipment]};
  const html = requestDetails(request,{canManage:true});
  const compact = html.replace(/<details\b[\s\S]*?<\/details>/g,'');
  assert.match(compact,/Север/);
  assert.match(compact,/Первый/);
  assert.match(compact,/Анкер/);
  assert.match(compact,/Последняя отметка доставки<\/dt><dd><time datetime="2026-11-23T06:05:40Z"/);
  assert.match(html,/<details[^>]*><summary>История движений/);
  assert.match(html,/<details[^>]*><summary>Подробности заявки/);
  assert.doesNotMatch(compact,/Ознакомился|На базе|История движений/);
  const pending = requestDetails({...request,shipments:[{...shipment,movements:[]}]},{});
  assert.doesNotMatch(pending,/Последняя отметка доставки/);
  const returnedLine = {...line, in_transit:'0', returned:'3'};
  const returned = requestDetails({...request,shipments:[{...shipment,lines:[returnedLine]}]},{});
  const cargo = returned.replace(/<details\b[\s\S]*?<\/details>/g,'');
  for (const amount of ['отправлено 6 шт', 'доставлено 3 шт', 'возвращено 3 шт']) assert.ok(cargo.includes(amount));
});

const createManagerFlow = options => {
  assert.equal(typeof supply.createManagerSupplyFlow,'function','Повтор должен использовать сохранённую команду менеджера');
  return supply.createManagerSupplyFlow(options);
};

test('после потери ответа менеджер отправляет прежний UUID, а пустой повтор читает очередь', async () => {
  const storage = memoryStorage();
  const history = [];
  const api = async (path,input,method) => {
    history.push([path,input,method]);
    if (history.length === 1) throw new Error('Ответ потерян');
    return method === 'POST' ? managerAccepted : {requests:[],pending_review_count:3};
  };
  const original = createManagerFlow({api,actorId:'2',storage});
  assert.equal((await original.start(managerDispatch('10'))).unknown,true);
  const recovered = createManagerFlow({api,actorId:'2',storage});
  const {input} = recovered.pending();
  assert.match(input.command_id,/^[0-9a-f-]{36}$/);
  assert.deepEqual((await recovered.repeat()).result,managerAccepted);
  assert.equal(recovered.pending(),null);
  assert.deepEqual((await recovered.repeat()).read,{requests:[],pending_review_count:3});
  assert.deepEqual(history,[[managerQueue+'/7/dispatch',input,'POST'],[managerQueue+'/7/dispatch',input,'POST'],[managerQueue,undefined,'GET']]);
});

test('позднее подтверждение команды менеджера очищает только совпадающий UUID', async () => {
  const storage = memoryStorage();
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  const posts = [];
  const api = (_path,input) => {
    posts.push(input);
    if (posts.length === 1) return old.promise;
    if (posts.length === 3) return next.promise;
    return Promise.resolve(managerAccepted);
  };
  const original = createManagerFlow({api,actorId:'2',storage});
  const previous = original.start(managerDispatch('10'));
  const recovered = createManagerFlow({api,actorId:'2',storage});
  await recovered.repeat();
  const current = recovered.start(managerDispatch('5'));
  old.resolve(managerAccepted);
  await previous;
  assert.equal(recovered.pending()?.input.command_id,posts[2].command_id);
  assert.notEqual(posts[0].command_id,posts[2].command_id);
  next.reject(new Error('Второй ответ потерян'));
  assert.equal((await current).unknown,true);
  await recovered.repeat();
  assert.deepEqual(posts,[posts[0],posts[0],posts[2],posts[2]]);
});

for (const status of [401,403]) {
  test('отказ '+status+' сохраняет неизвестную команду менеджера до возвращения прав того же сотрудника', async () => {
    const storage = memoryStorage();
    const posts = [];
    const api = async (_path,input) => {
      posts.push(input);
      if (posts.length === 1) throw new Error('Ответ потерян');
      if (posts.length === 2) throw Object.assign(new Error('Доступ закрыт'),{status});
      return managerAccepted;
    };
    const original = createManagerFlow({api,actorId:'2',storage});
    assert.equal((await original.start(managerDispatch('10'))).unknown,true);
    const {input} = original.pending();
    assert.equal((await original.repeat()).accessDenied,status);
    assert.deepEqual(original.pending()?.input,input);
    assert.equal(createManagerFlow({api,actorId:'3',storage}).pending(),null);
    const recovered = createManagerFlow({api,actorId:'2',storage});
    assert.deepEqual((await recovered.repeat()).result,managerAccepted);
    assert.deepEqual(posts,[input,input,input]);
    assert.equal(recovered.pending(),null);
  });

  test('новая команда менеджера с отказом '+status+' освобождает очередь', async () => {
    const flow = createManagerFlow({actorId:'2',storage:memoryStorage(),api:async (_path,_input,method) => {
      if (method === 'POST') throw Object.assign(new Error('Доступ закрыт'),{status});
      return {requests:[]};
    }});
    assert.equal((await flow.start(managerDispatch('10'))).accessDenied,status);
    assert.equal(flow.pending(),null);
    assert.deepEqual((await flow.repeat()).read,{requests:[]});
  });
}

test('отказ исходной команды менеджера сохраняет UUID параллельного повтора', async () => {
  const storage = memoryStorage();
  const originalPost = Promise.withResolvers();
  const repeatedPost = Promise.withResolvers();
  const posts = [];
  const api = (_path,input) => {
    posts.push(input);
    return posts.length === 1 ? originalPost.promise : repeatedPost.promise;
  };
  const original = createManagerFlow({api,actorId:'2',storage});
  const first = original.start(managerDispatch('10'));
  const recovered = createManagerFlow({api,actorId:'2',storage});
  const repeat = recovered.repeat();
  originalPost.reject(Object.assign(new Error('Доступ закрыт'),{status:403}));
  assert.equal((await first).accessDenied,403);
  repeatedPost.reject(new Error('Ответ повтора потерян'));
  assert.equal((await repeat).unknown,true);
  assert.deepEqual(recovered.pending()?.input,posts[0]);
  assert.deepEqual(posts,[posts[0],posts[0]]);
});

function supplyRoot() {
  const pane = {
    innerHTML:'', querySelector:() => null, setAttribute() {}, removeAttribute() {},
    querySelectorAll:() => [], contains:() => true,
  };
  return {
    pane, firstElementChild:pane, classList:{add() {}}, closest:() => null, isConnected:true,
    addEventListener(name,handler) { this[name] = handler; },
    setAttribute() {}, removeAttribute() {},
  };
}

test('кладовщик видит свои заявки при входе и может открыть все, включая прежние без назначения', async t => {
  const root = supplyRoot();
  const previousStorage = globalThis.sessionStorage;
  t.after(() => { globalThis.sessionStorage = previousStorage; });
  globalThis.sessionStorage = memoryStorage();
  const requests = ['2','3',null].map((assignee,i) => ({
    id:String(i+1),status:'new',lines:[],warehouse_assignee_id:assignee,
    object:{name:'Объект '+(i+1)},warehouse_assignee_name:assignee ? 'Кладовщик '+assignee : null,
  }));
  supply.mountSupplyQueue(root,{actorId:2,canManage:true,api:async () => ({requests})});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.pane.innerHTML,/Мои заявки/);
  assert.match(root.pane.innerHTML,/Объект 1/);
  assert.doesNotMatch(root.pane.innerHTML,/Объект [23]/);
  root.click({target:{closest:() => ({dataset:{supplyScope:'all'}})}});
  assert.match(root.pane.innerHTML,/Объект 2/);
  assert.match(root.pane.innerHTML,/Кладовщик 3/);
  assert.match(root.pane.innerHTML,/Объект 3/);
});

test('обновление пустой личной очереди показывает новое назначение без перехода в общий список', async t => {
  const root = supplyRoot();
  const prev = globalThis.sessionStorage;
  t.after(() => { globalThis.sessionStorage = prev; });
  globalThis.sessionStorage = memoryStorage();
  const rows = [{id:'1',status:'new',warehouse_assignee_id:'3',lines:[],object:{name:'Чужой объект'}}];
  supply.mountSupplyQueue(root,{actorId:'2',canManage:true,api:async () => ({requests:rows.slice()})});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.pane.innerHTML,/Вам пока не назначили/);
  rows.push({...rows[0],id:'2',warehouse_assignee_id:'2',object:{name:'Новый объект'}});
  root.click({target:{closest:() => ({dataset:{supplyRefresh:''}})}});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.pane.innerHTML,/Новый объект/);
  assert.doesNotMatch(root.pane.innerHTML,/Чужой объект/);
});

test('форма различает полных тёзок, пустой каталог и утрату права создать заявку', async t => {
  const prev = globalThis.sessionStorage;
  t.after(() => { globalThis.sessionStorage = prev; });
  globalThis.sessionStorage = memoryStorage();
  const root = supplyRoot();
  const catalog = {items:[],equipment:[],recipients:[{id:'20',name:'Кузнецов'}],warehouse_assignees:[{id:'12',name:'Иванов'},{id:'15',name:'Иванов'}]};
  let permitted = true;
  const api = async path => {
    if (path.endsWith('/supply-catalog')) return catalog;
    if (!permitted) throw Object.assign(new Error('Доступ закрыт'),{status:403});
    return {requests:[]};
  };
  const open = async () => {
    root.click({target:{closest:() => ({dataset:{supplyAction:'create'}})}});
    await new Promise(resolve => setImmediate(resolve));
  };
  supply.bindObjectSupply(root,{objectId:'9',actorId:'2',canRequest:true,api});
  await new Promise(resolve => setImmediate(resolve));
  await open();
  assert.match(root.pane.innerHTML,/name="recipient_employee_id" required/);
  assert.match(root.pane.innerHTML,/value="20">Кузнецов · № 20</);
  assert.match(root.pane.innerHTML,/value="12">Иванов · № 12</);
  assert.match(root.pane.innerHTML,/value="15">Иванов · № 15</);
  root.click({target:{closest:() => ({dataset:{supplyAction:'cancel'}})}});
  catalog.warehouse_assignees = [];
  await open();
  assert.match(root.pane.innerHTML,/Нет доступных кладовщиков/);
  assert.match(root.pane.innerHTML,/type="submit" disabled/);
  root.click({target:{closest:() => ({dataset:{supplyAction:'cancel'}})}});
  delete catalog.warehouse_assignees;
  permitted = false;
  await open();
  assert.match(root.pane.innerHTML,/Доступ к заявкам закрыт/);
  assert.doesNotMatch(root.pane.innerHTML,/Создать заявку|Нет доступных кладовщиков/);
});

test('исключённый кладовщик в черновике назван, замена выбирается вручную', () => {
  const select = {type:'select-one',value:'',options:[{value:'15'}]};
  const form = {elements:{namedItem:name => name === 'warehouse_assignee_id' ? select : null}};
  const command = {action:'create',input:{due_at: '2026-11-23T12:00:00Z',warehouse_assignee_id:'12',lines:[]},
    labels:{warehouse_assignee_id:'Иванов · № 12'}};
  assert.match(restoreSupplyDraft(command,form),/Кладовщик<\/dt><dd>Иванов · № 12/);
  assert.equal(select.value,'');
});

test('прямая кнопка открывает форму на действующем объекте и даёт выйти прямо из неё', async t => {
  const previous = globalThis.sessionStorage;
  t.after(() => { globalThis.sessionStorage = previous; });
  globalThis.sessionStorage = memoryStorage();
  const root = supplyRoot();
  const api = async path => path.endsWith('/supply-catalog') ? {items:[],equipment:[],recipients:[],warehouse_assignees:[]} : {requests:[]};
  supply.bindObjectSupply(root,{objectId:'9',actorId:'2',canRequest:true,createOnOpen:true,api});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.pane.innerHTML,/data-supply-form="create"/);
  assert.match(root.pane.innerHTML,/data-popup-dismiss>Отмена<\/button>/);
  const closed = supplyRoot();
  supply.bindObjectSupply(closed,{objectId:'10',actorId:'2',canRequest:true,createOnOpen:true,closed:true,api});
  await new Promise(resolve => setImmediate(resolve));
  assert.doesNotMatch(closed.pane.innerHTML,/data-supply-form="create"/);
});

test('прямой вход в складские заявки заполняет счётчик проверки одним GET очереди', async t => {
  const count = {hidden:true,textContent:''};
  const requests = [];
  const root = supplyRoot();
  const views = ['reviews','supply'].map(view => ({dataset:{view}}));
  const nodes = {'[data-content]':{replaceChildren() {}, addEventListener() {}},'[data-notice]':{replaceChildren() {}},
    '[data-feedback]':{},'.warehouse-heading-actions':{replaceChildren() {}},'[data-review-count]':count};
  const panel = {isConnected:true,querySelector:selector => nodes[selector],querySelectorAll:() => views};
  const previousDocument = globalThis.document;
  const previousStorage = globalThis.sessionStorage;
  t.after(() => { globalThis.document = previousDocument; globalThis.sessionStorage = previousStorage; });
  globalThis.document = {createElement:() => root};
  globalThis.sessionStorage = memoryStorage();
  for (const response of [{requests:[],pending_review_count:3},{requests:[],pending_review_count:0},{requests:[]}]) {
    count.hidden = true;
    const api = async (path,input,method) => {
      requests.push([path,input,method]);
      return response;
    };
    warehouse.mountWarehouse(panel,api,true,{initialView:'supply',onSupply:(target,onReviewCount) =>
      supply.mountSupplyQueue(target,{api,canManage:true,actorId:'2',onReviewCount}),
    });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(count.hidden,response.pending_review_count !== 3);
    if (!count.hidden) assert.equal(count.textContent,'3');
  }
  assert.deepEqual(requests,Array.from({length:3},() => [managerQueue,undefined,'GET']));
});

test('после отказа в повторе склад оставляет чтение без действий и черновика', async t => {
  const root = supplyRoot();
  const storage = memoryStorage();
  const history = [];
  const previousStorage = globalThis.sessionStorage;
  t.after(() => { globalThis.sessionStorage = previousStorage; });
  globalThis.sessionStorage = storage;
  const input = {command_id:'saved-uuid',reason:'Черновик с причиной',lines:[]};
  storage.setItem('maximum-pending-supply:2:'+managerQueue,JSON.stringify({action:'return',shipmentId:'1',selected:'7',input}));
  const api = async (path,body,method) => {
    history.push([path,body,method]);
    if (method === 'POST') throw Object.assign(new Error('Серверный текст о черновике'),{status:403});
    return {requests:[{id:'7',status:'new',object:{name:'Складской объект'},lines:[]}]};
  };
  supply.mountSupplyQueue(root,{api,canManage:true,actorId:'2'});
  assert.match(root.pane.innerHTML,/Проверить результат/);
  root.click({target:{closest:() => ({dataset:{supplyAction:'retry'}})}});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.pane.innerHTML,/Доступно только чтение/);
  assert.match(root.pane.innerHTML,/Складской объект/);
  assert.doesNotMatch(root.pane.innerHTML,/Черновик с причиной|Серверный текст|Проверить результат|data-supply-action/);
  assert.equal(JSON.parse(storage.getItem('maximum-pending-supply:2:'+managerQueue)).input.command_id,'saved-uuid');
  assert.deepEqual(history,[['/api/manager/warehouse/supply-shipments/1/return',input,'POST'],[managerQueue,undefined,'GET']]);
});

test('повторный вход без права записи не раскрывает неизвестную команду', async t => {
  const storage = memoryStorage();
  const root = supplyRoot();
  const previousStorage = globalThis.sessionStorage;
  t.after(() => { globalThis.sessionStorage = previousStorage; });
  globalThis.sessionStorage = storage;
  const key = 'maximum-pending-supply:2:'+managerQueue;
  const command = {action:'return',shipmentId:'1',selected:'7',input:{command_id:'saved-uuid',reason:'Черновик с причиной'}};
  storage.setItem(key,JSON.stringify(command));
  const history = [];
  supply.mountSupplyQueue(root,{actorId:'2',api:async (path,input,method) => {
    history.push([path,input,method]);
    return {requests:[]};
  }});
  await new Promise(resolve => setImmediate(resolve));
  assert.match(root.pane.innerHTML,/Заявок пока нет/);
  assert.doesNotMatch(root.pane.innerHTML,/Черновик с причиной|Проверить результат|data-supply-action/);
  assert.deepEqual(JSON.parse(storage.getItem(key)),command);
  assert.deepEqual(history,[[managerQueue,undefined,'GET']]);
});
