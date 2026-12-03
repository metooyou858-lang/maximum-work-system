import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindDocumentSubmissions } from '../../public/manager/shared/document-submission.js';

test('сдача требует валидный файл, сохраняет его для повтора и не повторяет успешный POST', async t => {
  const input = {files:[]};
  const send = {};
  const error = {};
  const status = {};
  const fields = {'input':input,'button':send,'[role="alert"]':error,'[role="status"]':status};
  const control = {dataset:{documentSubmission:'87',requirementId:'uuid'},querySelector:key=>fields[key]};
  const container = {querySelectorAll:key=>key === '[data-document-submission]' ? [control] : []};
  const attempts = [];
  let completed;
  const file = new File(['%PDF-'], 'акт.pdf', {type:'application/pdf'});
  const original = globalThis.FileReader;
  globalThis.FileReader = class {
    async readAsDataURL(file) {
      this.result = 'data:'+file.type+';base64,'+Buffer.from(await file.arrayBuffer()).toString('base64');
      this.onload();
    }
  };
  t.after(()=>{ if (original) globalThis.FileReader=original; else delete globalThis.FileReader; });
  bindDocumentSubmissions(container,{
    api:async (...args)=>{
      attempts.push(args);
      if (attempts.length === 1) throw new Error('Нет соединения');
      return {signed_file:{id:'saved'}};
    },
    onSubmitted:result=>{completed=result; throw new Error('Сбой обновления');},
  });
  await send.onclick();
  assert.equal(attempts.length,0);
  for (const invalid of [new File([], 'пустой.pdf',{type:'application/pdf'}),{name:'много.png',type:'image/png',size:5242881},new File(['x'],'текст.txt',{type:'text/plain'})]) {
    input.files=[invalid];
    input.onchange();
    assert.equal(send.disabled,true);
    assert.ok(error.textContent);
    await send.onclick();
    assert.equal(attempts.length,0);
  }
  input.files=[file];
  input.onchange();
  assert.equal(send.disabled,false);
  await send.onclick();
  assert.equal(error.textContent,'Нет соединения');
  assert.equal(send.disabled,false);
  await send.onclick();
  assert.deepEqual(attempts[1].slice(0,3),['/api/employee/document-tasks/87/uuid/complete',{name:'акт.pdf',mime:'application/pdf',data_base64:'JVBERi0='},'POST']);
  assert.deepEqual(completed,{signed_file:{id:'saved'}});
  assert.match(status.textContent,/Документ сдан/);
  assert.equal(send.disabled,true);
  await send.onclick();
  assert.equal(attempts.length,2);
});

test('скачивание запрашивает файл с текущим Bearer, а при отказе показывает ошибку', async t => {
  const error = {};
  const button = {dataset:{signedFile:'file-id',fileName:'акт.pdf'},parentElement:{querySelector:()=>error}};
  const container = {querySelectorAll:key=>key === '[data-signed-file]' ? [button] : []};
  const requests = [];
  t.mock.method(globalThis,'fetch',async (url, options)=>{
    requests.push([url,options.headers.Authorization]);
    return new Response(JSON.stringify({error:'Доступ закрыт'}),{status:403});
  });
  bindDocumentSubmissions(container,{apiRoot:'/manager',getToken:()=>'session-test'});
  await button.onclick();
  assert.deepEqual(requests,[['/manager/api/object-document-files/file-id','Bearer session-test']]);
  assert.equal(error.textContent,'Доступ закрыт');
  assert.equal(button.disabled,false);
});
