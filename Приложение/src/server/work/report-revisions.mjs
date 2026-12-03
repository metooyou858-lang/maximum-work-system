import {movementCommandId} from '../logistics/warehouse.mjs';
import {validateWorkItems} from './work-reports.mjs';
const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
const allowed = (actor) => ['view_work_reports','view_objects','manage_assignments'].every(key=>actor.permissions.includes(key));
const tables = practice => practice ? 'local_practice_report_revisions' : 'work_report_revisions';
function revisionTable(table,reportTable) {
  return `CREATE TABLE IF NOT EXISTS ${table} (
    id BIGSERIAL PRIMARY KEY, report_id BIGINT NOT NULL REFERENCES ${reportTable}(id) ON DELETE CASCADE,
    version INTEGER NOT NULL, action TEXT NOT NULL CHECK(action IN ('returned','corrected')),
    actor_id BIGINT NOT NULL REFERENCES users(id), author_name TEXT NOT NULL,
    command_id UUID NOT NULL UNIQUE, payload JSONB NOT NULL,
    reason TEXT NOT NULL DEFAULT '', before_item JSONB, after_item JSONB,
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT now(), UNIQUE(report_id,version))`;
}
const revisionsMigration={version:31,sql:revisionTable(tables(false),'work_day_reports')};
async function ensurePracticeRevisions(db) {await db.exec(revisionTable(tables(true),'local_practice_reports'));}
function revisionProjection(practice=false) {
  return `(SELECT jsonb_build_object('version',max(r.version),'action',(array_agg(r.action ORDER BY r.version DESC))[1],
    'history',jsonb_agg(jsonb_build_object('version',r.version,'action',r.action,'reason',r.reason,'author_name',r.author_name,
    'recorded_at',r.recorded_at,'before_item',r.before_item,'after_item',r.after_item) ORDER BY r.version))
    FROM ${tables(practice)} r WHERE r.report_id=p.id HAVING count(*)>0)`;
}
async function reviseReport(tx,actor,id,input,{practice,returning}) {
  if (!input || typeof input!=='object' || Array.isArray(input)) fail(400,'Проверьте данные корректировки.');
  const key=movementCommandId(input), table=tables(practice);
  const ownerFilter = returning ? '' : practice ? ' AND p.employee_id=?' : ' AND COALESCE(v.employee_id,a.employee_id)=?';
  const sql=practice ? `SELECT p.id,p.report_items,p.employee_id,p.object_id,o.stage,o.closed_at FROM local_practice_reports p JOIN work_objects o ON o.id=p.object_id`
    : `SELECT p.id,COALESCE(v.employee_id,a.employee_id) AS employee_id,o.id AS object_id,o.stage,o.closed_at FROM work_day_reports p
       LEFT JOIN work_day_arrivals v ON v.id=p.visit_id LEFT JOIN work_day_assignments a ON a.id=p.assignment_id
       JOIN work_objects o ON o.id=COALESCE(v.object_id,a.object_id)`;
  const report=await tx.prepare(sql+' WHERE p.id=?'+ownerFilter+' FOR UPDATE OF p FOR SHARE OF o').get(id,...(returning?[]:[actor.employee_id]));
  if(!report) fail(404,'Отчёт не найден.');
  const payload=JSON.stringify(input);
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get('revision:'+key);
  const previous=await tx.prepare(`SELECT version,(report_id=? AND actor_id=? AND payload=?::jsonb AND action=?) AS same FROM ${table} WHERE command_id=?`).get(id,actor.id,payload,returning?'returned':'corrected',key);
  if(previous){if(!previous.same)fail(409,'Команда уже использована.');return {version:previous.version};}
  if(report.closed_at||report.stage!=='production') fail(409,'Корректировка доступна на открытом объекте в производстве.');
  const latest=await tx.prepare(`SELECT version,action FROM ${table} WHERE report_id=? ORDER BY version DESC LIMIT 1`).get(id);
  const version=latest?.version||0;
  if(input.version!==version)fail(409,'Отчёт изменился. Обновите его перед исправлением.');
  if((latest?.action==='returned')===returning)fail(409,returning?'Отчёт уже возвращён автору.':'Для исправления нужен возврат отчёта.');
  const reason=String(input.reason||'').trim();
  let before=null,after=null;
  if(returning){
    if(!reason||reason.length>500)fail(400,'Укажите причину возврата длиной до 500 символов.');
    const hasItems=practice ? report.report_items.length>0 :
      Boolean(await tx.prepare('SELECT 1 FROM work_report_items WHERE report_id=? LIMIT 1').get(id));
    if(!hasItems) fail(409,'В этом отчёте нет строки выполненной работы для исправления.');
  }else{
    const lineId=Number(input.item_id);
    if(!Number.isSafeInteger(lineId)||lineId<1)fail(400,'Выберите строку для исправления.');
    before=practice ? report.report_items[lineId-1] : await tx.prepare('SELECT * FROM work_report_items WHERE report_id=? AND id=? FOR UPDATE').get(id,lineId);
    if(!before)fail(404,'Строка отчёта не найдена.');
    if(input.item?.plan_item_id!=null && String(input.item.plan_item_id)!==String(before.plan_item_id))fail(400,'Связь с планом меняется только при добавлении работы.');
    const [item]=await validateWorkItems(tx,[input.item],{employeeId:report.employee_id,objectId:report.object_id,practice,previousDetails:before.work_details});
    const link=String(item.catalog_item_id)===String(before.catalog_item_id) ? before.plan_item_id || null : null;
    if(practice){
      after={...item,plan_item_id:link};
      const items=[...report.report_items];items[lineId-1]=after;
      await tx.prepare('UPDATE local_practice_reports SET report_items=?::jsonb WHERE id=?').run(JSON.stringify(items),id);
    }else{
      const fields=['catalog_item_id','purpose_id','work_name','purpose_name','shape','diameter_mm','width_mm','height_mm','thickness_mm','position','wall_height_group','work_zone','work_level','work_height_mm','location_level_type','floor_number','location_part_type','part_number','section_number','execution_method','component_diameter_mm','component_hole_quantity','quantity','comment_text'];
      const values=fields.map(k=>item[k]??null);
      after=await tx.prepare('UPDATE work_report_items SET '+fields.map(k=>k+'=?').join(',')+',work_details=?::jsonb,plan_item_id=? WHERE report_id=? AND id=? RETURNING *')
        .get(...values,JSON.stringify(item.work_details||{}),link,id,lineId);
    }
  }
  const name=await tx.prepare('SELECT COALESCE(e.full_name,u.login) AS name FROM users u LEFT JOIN work_employees e ON e.id=u.employee_id WHERE u.id=?').get(actor.id);
  await tx.prepare(`INSERT INTO ${table}(report_id,version,action,actor_id,author_name,command_id,payload,reason,before_item,after_item) VALUES(?,?,?,?,?,?,?::jsonb,?,?::jsonb,?::jsonb)`)
    .run(id,version+1,returning?'returned':'corrected',actor.id,name.name,key,payload,reason,JSON.stringify(before),JSON.stringify(after));
  return {version:version+1};
}
export {allowed as canReturnReport, ensurePracticeRevisions, revisionsMigration, reviseReport, revisionProjection};
