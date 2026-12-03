import { test } from 'node:test';
import assert from 'node:assert/strict';
import { myShipmentCard } from '../../public/manager/warehouse/supply-view.js';

test('личный рейс показывает объект, номера рейса и заявки и время обеих фактических отметок', () => {
  const shipment = {
    id:'18',request_id:'9',object:{name:'Южный'},status:'in_transit',
    dispatched_at:'2026-11-23T03:00:00Z',due_at:'2026-11-24T05:00:00Z',
    lines:[{id:'32',name:'Муфты',unit:'шт',quantity:'8',delivered:'5',returned:'0',in_transit:'3'}],
    delivery_marks:[
      {shipment_line_id:'32',quantity:'2',created_at:'2026-11-23T04:01:10Z',delivered_at:'2026-11-23T03:35:03Z'},
      {shipment_line_id:'32',quantity:'3',created_at:'2026-11-23T04:12:20Z'},
    ],
  };
  const html = myShipmentCard(shipment);
  assert.match(html,/Рейс № 18/);
  assert.match(html,/Заявка № 9/);
  assert.match(html,/Южный/);
  for (const partial of [false,true]) {
    assert.match(myShipmentCard(shipment,partial),/name="delivered_at"/);
  }
  const facts = html.slice(html.indexOf('Факт доставки'));
  assert.match(facts,/datetime="2026-11-23T04:01:10Z"[^]*Муфты[^]*2 шт/);
  assert.match(facts,/datetime="2026-11-23T04:12:20Z"[^]*Муфты[^]*3 шт/);
  assert.match(facts,/Доставлено[^]*datetime="2026-11-23T03:35:03Z"[^]*Отметка внесена/);
  assert.equal((facts.match(/Отметка внесена/g) || []).length,2);
  assert.equal((facts.match(/Доставлено/g) || []).length,1);
  assert.match(html,/Доставлено частично/);
  assert.doesNotMatch(myShipmentCard({...shipment,delivery_marks:[]}),/Факт доставки/);
});
