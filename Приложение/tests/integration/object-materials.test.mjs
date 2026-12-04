import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { request as httpRequest } from 'node:http';
import { Readable, PassThrough } from 'node:stream';
import pg from 'pg';
import { createWorkApp } from '../../src/server/app.mjs';
import { createPasswordHash } from '../../src/server/access/security.mjs';
import { createMaterialService, materialLimits } from '../../src/server/objects/object-materials.mjs';
import { createPostgresDatabase } from '../../src/server/database/postgres.mjs';
import { migrateDatabase, migrations } from '../../src/server/database/schema.mjs';

const database = process.env.TEST_DATABASE_URL;
if (!database || !/(?:^|_)test$/i.test(new URL(database).pathname.slice(1))) throw new Error('Нужна отдельная TEST_DATABASE_URL с суффиксом _test.');
const png = Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0]);
const meta = (overrides = {}) => ({ name: 'Учебное фото.png', mime: 'image/png', caption: 'Первое пояснение', client_upload_id: randomUUID(), ...overrides });
const encoded = value => Buffer.from(JSON.stringify(value),'utf8').toString('base64');
const incoming = (metadata, bytes = png) => { const stream = Readable.from([bytes]); stream.headers = { 'x-material-metadata': encoded(metadata), 'content-length': String(bytes.length) }; return stream; };
const delay = ms => new Promise(done => setTimeout(done,ms));
async function until(condition) { for(let index=0;index<100;index++){ if(await condition())return; await delay(10); } throw new Error('Ожидаемое состояние не наступило.'); }

async function fixture(run) {
  const schema = `object_materials_${randomBytes(7).toString('hex')}`; const admin = new pg.Pool({connectionString:database,max:1});
  const dataDirectory = mkdtempSync(join(tmpdir(),'maximum-materials-test-')); let app;
  await admin.query(`CREATE SCHEMA ${schema}`);
  try {
    const password = randomBytes(24).toString('base64url');
    app = await createWorkApp({database,databaseSchema:schema,dataDirectory,bootstrapAdmin:{login:'materials.owner',password},yandexMapsApiKey:'',yandexGeocoderApiKey:''});
    await new Promise(done=>app.server.listen(0,'127.0.0.1',done)); const origin=`http://127.0.0.1:${app.server.address().port}`;
    const json = async (path,body,token,method=body===undefined?'GET':'POST',headers={}) => { const response=await fetch(origin+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{ }),...headers},...(body===undefined?{}:{body:JSON.stringify(body)})});return {status:response.status,data:await response.json()}; };
    const login = async name => { const result=await json('/api/auth/login',{login:name,password});assert.equal(result.status,201);return result.data.token; };
    const owner=await login('materials.owner'); const ownerId=(await app.db.prepare("SELECT id FROM users WHERE login='materials.owner'").get()).id;
    const actor=async(name,permissions)=>{const now=new Date().toISOString();const user=await app.db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES(?,?,'employee','active',?) RETURNING id").run(name,createPasswordHash(password),now);for(const permission of permissions)await app.db.prepare('INSERT INTO user_permissions(user_id,permission) VALUES(?,?)').run(user.lastInsertRowid,permission);return {id:user.lastInsertRowid,token:await login(name)};};
    const create=async(fields={})=>{const result=await json('/api/manager/objects',{name:'Учебный объект',...fields},owner);assert.equal(result.status,201);return result.data;};
    const path=id=>`/api/manager/objects/${id}/materials`;
    const upload=async(id,metadata=meta(),bytes=png,token=owner,headers={})=>{const response=await fetch(origin+path(id),{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Material-Metadata':encoded(metadata),...(token?{Authorization:`Bearer ${token}`}:{ }),...headers},body:bytes});return {status:response.status,data:await response.json()};};
    const files=()=>existsSync(join(dataDirectory,'object-materials'))?readdirSync(join(dataDirectory,'object-materials')):[];
    await run({app,origin,dataDirectory,owner,ownerId,actor,create,path,json,upload,files});
  } finally { if(app)await app.close();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();assert.ok(resolve(dataDirectory).startsWith(resolve(tmpdir())+sep));rmSync(dataDirectory,{recursive:true,force:true}); }
}

test('материалы: смешанные файлы сохраняются отдельно, idempotent retry, private download и range',async()=>fixture(async({app,origin,owner,ownerId,actor,create,path,json,upload,files,dataDirectory})=>{
  const object=await create({work_without_contract:true,customer_inn:'00123'}); const other=await create(); const reader=await actor('materials.reader',['view_objects']);
  const before=await app.db.prepare('SELECT * FROM work_objects WHERE id=?').get(object.id);
  const metadata=meta({caption:'<Пояснение>\nВторая строка'}); const photo=await upload(object.id,metadata);assert.equal(photo.status,201);assert.equal(photo.data.caption,metadata.caption);
  const pdf=await upload(object.id,meta({name:'Справка.pdf',mime:'application/pdf'}),Buffer.from('%PDF-1.4\n%%EOF'));assert.equal(pdf.status,201);
  const video=await upload(object.id,meta({name:'Ролик.mp4',mime:'video/mp4'}),Buffer.from('\0\0\0\x18ftypisom'));assert.equal(video.status,201);
  const retry=await upload(object.id,metadata);assert.equal(retry.status,200);assert.equal(retry.data.id,photo.data.id);assert.equal(files().length,3);
  assert.equal((await upload(object.id,{...metadata,caption:'Другая подпись'})).status,409);assert.equal(files().length,3);
  const separate=await upload(other.id,metadata);assert.equal(separate.status,201);assert.notEqual(separate.data.id,photo.data.id);
  const writer=await actor('materials.writer',['view_objects','edit_objects']); const own=await upload(object.id,metadata,png,writer.token);assert.equal(own.status,201);assert.notEqual(own.data.id,photo.data.id);
  const list=await json(path(object.id),undefined,reader.token);assert.equal(list.status,200);assert.equal(list.data.active_count,4);assert.equal(list.data.materials[0].id,own.data.id);
  for(const field of ['stored_name','fingerprint','client_upload_id'])assert.equal(JSON.stringify(list.data).includes(field),false);
  const url=origin+`${path(object.id)}/${photo.data.id}/file`;
  assert.equal((await fetch(url)).status,401);assert.equal((await fetch(origin+`${path(other.id)}/${photo.data.id}/file`,{headers:{Authorization:`Bearer ${owner}`}})).status,404);
  const file=await fetch(url,{headers:{Authorization:`Bearer ${reader.token}`,Range:'bytes=2-5'}});assert.equal(file.status,206);assert.equal(file.headers.get('content-range'),`bytes 2-5/${png.length}`);assert.equal(file.headers.get('cache-control'),'no-store');assert.equal(file.headers.get('x-content-type-options'),'nosniff');assert.match(file.headers.get('content-disposition'),/^attachment;/);assert.deepEqual(Buffer.from(await file.arrayBuffer()),png.subarray(2,6));
  assert.equal((await fetch(url,{headers:{Authorization:`Bearer ${owner}`,Range:'bytes=99999-'}})).status,416);
  const stored=await app.db.prepare('SELECT stored_name FROM object_materials WHERE id=?').get(photo.data.id);assert.deepEqual(readFileSync(join(dataDirectory,'object-materials',stored.stored_name)),png);
  assert.equal((await fetch(origin+`/manager/object-materials/${stored.stored_name}`)).status,404);
  assert.deepEqual(await app.db.prepare('SELECT * FROM work_objects WHERE id=?').get(object.id),before);
  const events=await app.db.prepare("SELECT details FROM audit_log WHERE target_id=? AND event='upload_object_material'").all(object.id);assert.equal(events.length,4);assert.ok(events.every(row=>row.details.material_id&&!JSON.stringify(row).includes('data_base64')));
  assert.equal((await app.db.prepare('SELECT uploaded_by FROM object_materials WHERE id=?').get(photo.data.id)).uploaded_by,ownerId);
}));

test('материалы: caption409, архив и восстановление сохраняют файл, current ACL и историю',async()=>fixture(async({app,origin,owner,actor,create,path,json,upload,files})=>{
  const reader=await actor('archive.reader',['view_objects']);const editor=await actor('archive.editor',['view_objects','edit_objects']);
  const object=await create();const uploaded=await upload(object.id);const item=uploaded.data;
  assert.equal((await upload(object.id,meta(),png,reader.token)).status,403);
  assert.equal((await json(`${path(object.id)}/${item.id}`,{version:1,caption:'Запрещено'},reader.token,'PUT')).status,403);
  const changed=await json(`${path(object.id)}/${item.id}`,{version:1,caption:'  Уточнённое пояснение  '},editor.token,'PUT');assert.equal(changed.status,200);assert.equal(changed.data.caption,'Уточнённое пояснение');
  assert.equal((await json(`${path(object.id)}/${item.id}`,{version:1,caption:'Старый черновик'},editor.token,'PUT')).status,409);
  const archived=await json(`${path(object.id)}/${item.id}/archive`,{version:changed.data.version},editor.token);assert.equal(archived.status,200);assert.ok(archived.data.archived_at);assert.equal(files().length,1);
  assert.equal((await json(path(object.id),undefined,reader.token)).data.active_count,0);assert.equal((await json(`${path(object.id)}?archived=1`,undefined,reader.token)).status,403);
  assert.equal((await fetch(origin+`${path(object.id)}/${item.id}/file`,{headers:{Authorization:`Bearer ${reader.token}`}})).status,404);
  assert.equal((await fetch(origin+`${path(object.id)}/${item.id}/file`,{headers:{Authorization:`Bearer ${editor.token}`}})).status,200);
  const retry=await upload(object.id,{...meta(),client_upload_id:(await app.db.prepare('SELECT client_upload_id FROM object_materials WHERE id=?').get(item.id)).client_upload_id});assert.equal(retry.status,200);assert.ok(retry.data.archived_at);assert.equal(retry.data.caption,'Уточнённое пояснение');
  await app.db.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='edit_objects'").run(editor.id);
  assert.equal((await json(`${path(object.id)}/${item.id}/restore`,{version:archived.data.version},editor.token)).status,403);
  const restored=await json(`${path(object.id)}/${item.id}/restore`,{version:archived.data.version},owner);assert.equal(restored.status,200);assert.equal(restored.data.archived_at,null);assert.equal(files().length,1);
  assert.equal((await json(path(object.id),undefined,reader.token)).data.materials[0].caption,'Уточнённое пояснение');
  const history=(await json(`/api/manager/objects/${object.id}`,undefined,owner)).data.history.filter(row=>row.material_id);
  assert.deepEqual(history.map(row=>row.event),['upload_object_material','update_object_material_caption','archive_object_material','restore_object_material']);assert.ok(history.every(row=>row.actor&&row.created_at&&row.material_name));
}));

test('материалы: Origin/JSON/CSP границы, типы, сигнатуры и очистка отклонённого файла',async()=>fixture(async({origin,owner,create,path,json,upload,files})=>{
  const object=await create();const valid=meta();const initial=files().length;
  assert.equal((await upload(object.id,valid,Buffer.from('<script>'))).status,415);assert.equal(files().length,initial);
  assert.equal((await upload(object.id,valid,Buffer.alloc(0))).status,400);assert.equal(files().length,initial);
  assert.equal((await upload(object.id,{...valid,extra:true})).status,400);
  assert.equal((await upload(object.id,{...valid,name:'attack.svg',mime:'image/svg+xml'})).status,415);
  assert.equal((await upload(object.id,valid,png,owner,{Origin:'http://foreign.example'})).status,403);
  assert.equal((await json(path(object.id),{name:'json is not an upload'},owner)).status,415);
  assert.equal((await fetch(origin+'/api/manager/objects',{method:'POST',headers:{Authorization:`Bearer ${owner}`,'Content-Type':'application/octet-stream'},body:png})).status,415);
  const page=await fetch(origin+'/manager/');const csp=page.headers.get('content-security-policy');assert.match(csp,/default-src 'self';/);assert.match(csp,/img-src[^;]*blob:/);assert.match(csp,/media-src 'self' blob:/);assert.doesNotMatch(csp,/default-src[^;]*blob:/);
  for(const asset of ['/manager/object-materials.js','/manager/object-materials.css'])assert.equal((await fetch(origin+asset)).status,200);
}));

test('материалы: quota включает архив, rollback до INSERT очищает только собственный файл',async()=>fixture(async({app,ownerId,create,dataDirectory,files})=>{
  const object=await create();const service=createMaterialService(app.db,{dataDirectory,limits:{...materialLimits,slots:1,total:50}});const user={id:ownerId};
  const first=await service.upload(object.id,incoming(meta()),user);assert.equal(files().length,1);
  await service.change(object.id,first.material.id,{version:1},user,'archive');
  await assert.rejects(service.upload(object.id,incoming(meta()),user),{status:409});assert.equal(files().length,1);
  const bytesService=createMaterialService(app.db,{dataDirectory,limits:{...materialLimits,slots:100,total:png.length*2-1}});
  await assert.rejects(bytesService.upload(object.id,incoming(meta()),user),{status:409});assert.equal(files().length,1);
  const beforeInsert=createMaterialService({...app.db,transaction:async()=>{throw new Error('Confirmed rejection before callback');}},{dataDirectory});
  await assert.rejects(beforeInsert.upload(object.id,incoming(meta()),user));assert.equal(files().length,1);
}));

test('MAT-CODE-R01: неопределённый задержанный COMMIT сохраняет файл, повтор согласует один материал',async()=>fixture(async({app,ownerId,create,dataDirectory,files,upload})=>{
  const object=await create();const metadata=meta();let releaseCommit;let enteredResolve;let realCommit;
  const gate=new Promise(resolve=>{releaseCommit=resolve;});const entered=new Promise(resolve=>{enteredResolve=resolve;});
  const uncertain={...app.db,transaction:async callback=>{realCommit=app.db.transaction(async tx=>{const result=await callback(tx);enteredResolve();await gate;return result;});await entered;throw new Error('Commit acknowledgement unavailable');}};
  const service=createMaterialService(uncertain,{dataDirectory});
  try {
    await assert.rejects(service.upload(object.id,incoming(metadata),{id:ownerId}));
    assert.equal((await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM object_materials WHERE object_id=?').get(object.id)).count,0,'Незавершённый commit ещё не виден другому соединению');
    assert.equal(files().length,1,'Потенциально сохраняемый файл остаётся до исхода COMMIT');
  } finally { releaseCommit();if(realCommit)await realCommit; }
  const retry=await upload(object.id,metadata);assert.equal(retry.status,200);assert.equal(files().length,1);
  assert.equal((await app.db.prepare('SELECT COUNT(*)::INTEGER AS count FROM object_materials WHERE object_id=?').get(object.id)).count,1);
  assert.equal((await app.db.prepare("SELECT COUNT(*)::INTEGER AS count FROM audit_log WHERE target_id=? AND event='upload_object_material'").get(object.id)).count,1);
}));

test('материалы: отмена/timeout освобождают файлы и слоты; 2global/1user ограничивают потоки',async()=>fixture(async({app,origin,owner,ownerId,actor,create,path,upload,files,dataDirectory})=>{
  const object=await create();const second=await actor('parallel.second',['view_objects','edit_objects']);const third=await actor('parallel.third',['view_objects','edit_objects']);
  const pending=(token)=>{const req=httpRequest(origin+path(object.id),{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/octet-stream','X-Material-Metadata':encoded(meta())}});req.on('error',()=>{});req.write(png);return req;};
  const one=pending(owner);let two;
  try { await until(()=>files().length===1);assert.equal((await upload(object.id,meta(),png,owner)).status,429);two=pending(second.token);await until(()=>files().length===2);assert.equal((await upload(object.id,meta(),png,third.token)).status,429); }
  finally {one.destroy();two?.destroy();}
  await until(()=>files().length===0);
  assert.equal((await upload(object.id,meta(),png,owner)).status,201);
  const stream=new PassThrough();stream.headers={'x-material-metadata':encoded(meta())};stream.write(png);
  const timed=createMaterialService(app.db,{dataDirectory,limits:{...materialLimits,timeout:40}});
  await assert.rejects(timed.upload(object.id,stream,{id:ownerId}));assert.equal(stream.destroyed,true);assert.equal(files().length,1);
  const revocable=await actor('parallel.revocable',['view_objects','edit_objects']);const pendingStream=new PassThrough();pendingStream.headers={'x-material-metadata':encoded(meta())};
  const active=createMaterialService(app.db,{dataDirectory});const pendingUpload=active.upload(object.id,pendingStream,{id:revocable.id});pendingStream.write(png);
  await until(()=>files().length===2);await app.db.prepare("DELETE FROM user_permissions WHERE user_id=? AND permission='edit_objects'").run(revocable.id);pendingStream.end();
  await assert.rejects(pendingUpload,{status:403});assert.equal(files().length,1,'Отозванные во время потока права повторно проверяются до INSERT');
}));

test('MAT-CODE-R02: chunked oversize возвращает 413 и ограниченно закрывает незаконченное тело',async()=>fixture(async({app,origin,owner,create,path,files})=>{
  const object=await create();let observed;const observe=req=>{if(req.url===path(object.id))observed=req;};app.server.prependListener('request',observe);
  const rejected=async(metadata,bytes)=>new Promise((resolveResult,reject)=>{
    let gotResponse=false;const req=httpRequest(origin+path(object.id),{method:'POST',headers:{Authorization:`Bearer ${owner}`,'Content-Type':'application/octet-stream','X-Material-Metadata':metadata,'Transfer-Encoding':'chunked'}});
    req.on('error',error=>{if(!gotResponse)reject(error);});
    req.on('response',res=>{gotResponse=true;const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>{req.write(Buffer.alloc(4096),()=>{});setTimeout(()=>resolveResult({status:res.statusCode,connection:res.headers.connection,body:JSON.parse(Buffer.concat(chunks)),closed:req.destroyed||req.socket?.destroyed}),320);});});
    req.write(bytes);
  });
  const result=await rejected(encoded(meta()),Buffer.concat([png,Buffer.alloc(10*1024**2)]));
  assert.equal(result.status,413);assert.equal(result.connection,'close');assert.equal(result.closed,true);assert.ok(observed.destroyed);assert.match(result.body.error,/размер/);
  await until(()=>files().length===0);
  const badHeader=await rejected('A'.repeat(13000),png);assert.equal(badHeader.status,400);assert.equal(badHeader.connection,'close');assert.equal(badHeader.closed,true);assert.ok(observed.destroyed);
  const pending=httpRequest(origin+path(object.id),{method:'POST',headers:{Authorization:`Bearer ${owner}`,'Content-Type':'application/octet-stream','X-Material-Metadata':encoded(meta()),'Transfer-Encoding':'chunked'}});pending.on('error',()=>{});pending.write(png);
  try {await until(()=>files().length===1);const busy=await rejected(encoded(meta()),png);assert.equal(busy.status,429);assert.equal(busy.connection,'close');assert.equal(busy.closed,true);assert.ok(observed.destroyed);}finally{pending.destroy();}
  app.server.removeListener('request',observe);await until(()=>files().length===0);
}));

test('миграция17→18 не меняет прежних пользователей, объект, разрешение и production snapshot',async()=>{
  const schema=`material_migration_${randomBytes(7).toString('hex')}`;const admin=new pg.Pool({connectionString:database,max:1});await admin.query(`CREATE SCHEMA ${schema}`);const db=createPostgresDatabase(database,{searchPath:schema});
  try {await db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)');for(const migration of migrations.filter(row=>row.version<=17)){await db.exec(migration.sql);await db.prepare('INSERT INTO schema_migrations VALUES(?,?)').run(migration.version,'before');}
    await db.prepare("INSERT INTO users(login,password_hash,role,status,created_at) VALUES('legacy','unused','employee','active','before')").run();
    await db.prepare("INSERT INTO work_objects(name,work_without_contract,customer_inn,stage,production_snapshot,production_version,release_origin,released_at,created_at,updated_at) VALUES('Прежний',TRUE,'00123','production',?,1,'existing_assignment','before','before','before')").run(JSON.stringify({name:'Прежний',work_without_contract:true,customer_inn:'00123'}));
    const object=await db.prepare('SELECT *,production_snapshot::TEXT AS bytes FROM work_objects').get();const users=await db.prepare('SELECT * FROM users').all();await migrateDatabase(db);
    assert.deepEqual(await db.prepare('SELECT *,production_snapshot::TEXT AS bytes FROM work_objects').get(), { ...object, contact_internal_notes: {} });
    assert.deepEqual(await db.prepare('SELECT * FROM users').all(),users);assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM object_materials').get()).count,0);await migrateDatabase(db);assert.equal((await db.prepare('SELECT COUNT(*)::INTEGER AS count FROM schema_migrations WHERE version=18').get()).count,1);
  }finally{await db.close();await admin.query(`DROP SCHEMA ${schema} CASCADE`);await admin.end();}
});
