import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { materialMetadata, materialCaption, materialSignature, materialRange, materialLimits } from '../../src/server/objects/object-materials.mjs';
import { materialSummary, encodeMaterialMetadata, materialUploadError, materialSize } from '../../public/manager/objects/object-materials.js';
import * as materialPresentation from '../../public/manager/objects/object-materials.js';

const metadata = (overrides = {}) => ({ name: 'Фото.png', mime: 'image/png', caption: '', client_upload_id: randomUUID(), ...overrides });
test('материалы: строгая ограниченная UTF8-метаинформация, текст и разрешённые расширения', () => {
  const value = metadata({ caption: '  Пояснение\nк фото  ' });
  const parsed = materialMetadata(encodeMaterialMetadata(value));
  assert.equal(parsed.caption, 'Пояснение\nк фото'); assert.equal(parsed.kind, 'photo'); assert.equal(parsed.max, 10 * 1024 ** 2);
  assert.equal(materialCaption('😀'.repeat(1000)).length, 2000);
  const maximum = metadata({ name: `${'界'.repeat(196)}.png`, caption: '界'.repeat(2000) });
  assert.equal(materialMetadata(encodeMaterialMetadata(maximum)).caption.length, 2000);
  for (const input of [metadata({ unknown: true }), metadata({ caption: null }), metadata({ caption: {} }), metadata({ caption: 'a'.repeat(2001) }), metadata({ name: '../x.png' }), metadata({ name: 'bad\r\nname.png' }), metadata({ name: 'a'.repeat(201) }), metadata({ client_upload_id: 'bad' })]) assert.throws(() => materialMetadata(encodeMaterialMetadata(input)), { status: 400 });
  for (const input of [metadata({ name: 'x.svg', mime: 'image/svg+xml' }), metadata({ mime: 'image/jpeg' }), metadata({ name: 'x.exe', mime: 'application/octet-stream' })]) assert.throws(() => materialMetadata(encodeMaterialMetadata(input)), { status: 415 });
  for (const encoded of ['%%%%', ' ', 'e30', 'A'.repeat(materialLimits.header + 4), Buffer.from([255, 255, 255]).toString('base64')]) assert.throws(() => materialMetadata(encoded), { status: 400 });
});

test('материалы: ожидаемые сигнатуры контейнеров и независимые размеры', () => {
  const examples = [
    ['jpg', 'image/jpeg', Buffer.from([255,216,255,217]), 'photo'],
    ['png', 'image/png', Buffer.from([137,80,78,71,13,10,26,10]), 'photo'],
    ['webp', 'image/webp', Buffer.from('RIFF0000WEBP'), 'photo'],
    ['pdf', 'application/pdf', Buffer.from('%PDF-1.4'), 'document'],
    ['doc', 'application/msword', Buffer.from([208,207,17,224,161,177,26,225]), 'document'],
    ['xls', 'application/vnd.ms-excel', Buffer.from([208,207,17,224,161,177,26,225]), 'document'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', Buffer.from([80,75,3,4]), 'document'],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', Buffer.from([80,75,3,4]), 'document'],
    ['mp4', 'video/mp4', Buffer.from('\0\0\0\x18ftypisom'), 'video'],
    ['mov', 'video/quicktime', Buffer.from('\0\0\0\x18ftypqt  '), 'video'],
    ['webm', 'video/webm', Buffer.concat([Buffer.from([26,69,223,163]),Buffer.from('webm')]), 'video'],
  ];
  for (const [extension,mime,bytes,kind] of examples) {
    const value = materialMetadata(encodeMaterialMetadata(metadata({ name: `x.${extension}`, mime })));
    assert.equal(value.kind, kind); assert.equal(materialSignature(value, bytes), true, extension);
    assert.equal(materialSignature(value, Buffer.from('<script>')), false, extension);
    assert.equal(value.max, materialLimits[kind]);
  }
  assert.match(materialUploadError({name:'large.mp4',size:101*1024**2}), /100/);
  assert.equal(materialUploadError({name:'clip.MOV',size:90*1024**2}), '');
  assert.match(materialUploadError({name:'empty.pdf',size:0}), /пустой/);
  assert.equal(materialSize(0), '0 Б');
});

test('private range: одна ограниченная часть, суффиксы и отказ неверным диапазонам', () => {
  assert.deepEqual(materialRange(undefined, 20), {start:0,end:19,partial:false});
  assert.deepEqual(materialRange('bytes=2-5', 20), {start:2,end:5,partial:true});
  assert.deepEqual(materialRange('bytes=18-99', 20), {start:18,end:19,partial:true});
  assert.deepEqual(materialRange('bytes=-4', 20), {start:16,end:19,partial:true});
  for (const range of ['bytes=-0','bytes=20-','bytes=9-2','bytes=0-2,4-6','bytes=-','junk','bytes=9999999999999999999999-']) assert.equal(materialRange(range,20),null);
});

test('сводка использует вместимость ряда, показывает реальное количество и экранирует подписи', () => {
  const data = {active_count:100,materials:Array.from({length:100},(_,index)=>({id:index+1,name:`<Фото${index}>.png`,mime:'image/png',kind:'photo',size:40,caption:'<img src=x onerror=bad>'}))};
  const wide=materialSummary(data,true,10); const narrow=materialSummary(data,false,3);
  assert.equal((wide.match(/data-open-material=/g)||[]).length,10); assert.equal((narrow.match(/data-open-material=/g)||[]).length,3);
  assert.match(wide,/Материалов: 100/); assert.match(narrow,/Материалов: 100/);
  assert.doesNotMatch(wide,/<Фото|<img src=x/); assert.match(wide,/&lt;img/);
  assert.match(wide,/data-add-materials/); assert.doesNotMatch(narrow,/data-add-materials/);
  assert.match(materialSummary({materials:[],active_count:0},false),/Материалы пока не добавлены/);
});

test('вместимость галереи следует доступной ширине и границам одного ряда', () => {
  for (const [width, narrow, expected] of [[1526,false,10],[1076,false,7],[268,false,2],[267,false,1],[0,false,1],[308,true,3],[220,true,2],[3000,false,12]]) {
    assert.equal(materialPresentation.materialSummaryCapacity?.(width,narrow),expected,`width=${width}, narrow=${narrow}`);
  }
});
