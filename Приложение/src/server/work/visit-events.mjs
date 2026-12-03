import { movementCommandId } from '../logistics/warehouse.mjs';
import { coordinate, distanceMeters } from './work-visits.mjs';
import { visitSubmitAvailableSql } from './work-reports.mjs';

const fail = (status,message) => { throw Object.assign(new Error(message),{status}); };
const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function eventPayload(action,input,practice) {
  const fields = action === 'problem' ? ['reason','full_day','start_time','end_time','problem_id'] :
    action === 'depart' && !practice ? ['latitude','longitude','accuracy'] : [];
  if (Object.keys(input).some(key => key !== 'command_id' && !fields.includes(key))) fail(400,'Проверьте поля отметки.');
  if (action === 'depart' && !practice) return {latitude:coordinate(input.latitude,-90,90),
    longitude:coordinate(input.longitude,-180,180),accuracy:coordinate(input.accuracy,0,10000)};
  if (action !== 'problem') return {};
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 500 || reason.includes('\0')) fail(400,'Укажите причину простоя длиной до 500 символов.');
  if (typeof input.full_day !== 'boolean') fail(400,'Укажите интервал или всё посещение.');
  const {full_day,start_time,end_time} = input;
  if (full_day && (start_time || end_time)) fail(400,'Для полного простоя достаточно причины.');
  if (!full_day && (!clockTime.test(start_time) || !clockTime.test(end_time) || end_time <= start_time)) {
    fail(400,'Укажите начало и окончание перерыва в пределах рабочего дня.');
  }
  const problem_id = input.problem_id == null ? null : movementCommandId({command_id:input.problem_id});
  return {reason,full_day,problem_id,...(full_day ? {} : {start_time,end_time})};
}

// Caller holds the visit row lock. Re-read report existence after obtaining that lock.
export async function saveVisitEvent(tx,visit,action,input,{practice=false,reported=false,canRecord=true}={}) {
  const key = movementCommandId(input);
  const payload = eventPayload(action,input,practice);
  const table = practice ? 'local_practice_visits' : 'work_day_arrivals';
  const commands = practice ? 'local_practice_visit_commands' : 'work_visit_commands';
  await tx.prepare('SELECT pg_advisory_xact_lock(hashtextextended(?,0))').get(commands+':'+key);
  const previous = await tx.prepare(`SELECT visit_id=? AND action=? AND payload=?::jsonb AS identical FROM ${commands} WHERE command_id=?`)
    .get(visit.id,action,JSON.stringify(payload),key);
  if (previous) {
    if (!previous.identical) fail(409,'Этот ключ уже использован для другой отметки.');
    return false;
  }
  if (action === 'problem') {
    if (reported || !canRecord) fail(409,'Проблему можно изменить до сдачи отчёта по открытому посещению.');
    const {problem_id,...details} = payload;
    const problems = visit.problems.slice();
    const index = problem_id ? problems.findIndex(item => item.id === problem_id) : problems.length;
    if (index < 0) fail(404,'Запись проблемы не найдена.');
    problems[index] = {id:problem_id || key,...details};
    await tx.prepare(`UPDATE ${table} SET problems=?::jsonb WHERE id=?`).run(JSON.stringify(problems),visit.id);
  } else if (action === 'depart') {
    if (visit.departed_at) fail(409,'Убытие уже отмечено.');
    let position = null;
    if (!practice) {
      const distance_meters = distanceMeters(payload.latitude,payload.longitude,visit.object_latitude,visit.object_longitude);
      position = {...payload,distance_meters,within_radius:Number(distance_meters <= visit.object_radius)};
    }
    await tx.prepare(`UPDATE ${table} SET departed_at=statement_timestamp(),departure_position=?::jsonb WHERE id=?`)
      .run(position && JSON.stringify(position),visit.id);
  } else {
    if (visit.finished_at) fail(409,'Окончание работ уже отмечено.');
    await tx.prepare(`UPDATE ${table} SET finished_at=statement_timestamp() WHERE id=?`).run(visit.id);
  }
  await tx.prepare(`INSERT INTO ${commands}(visit_id,command_id,action,payload) VALUES(?,?,?,?::jsonb)`)
    .run(visit.id,key,action,JSON.stringify(payload));
  return true;
}

export async function recordVisitEvent(tx,actor,visitId,action,input) {
  const visit = await tx.prepare(`SELECT v.*,(${visitSubmitAvailableSql}) AS can_record
    FROM work_day_arrivals v JOIN work_objects o ON o.id=v.object_id LEFT JOIN work_day_assignments a ON a.id=v.assignment_id
    WHERE v.id=? AND v.employee_id=? FOR SHARE OF o FOR UPDATE OF v`).get(visitId,actor.employee_id);
  if (!visit) fail(404,'Посещение не найдено.');
  const report = await tx.prepare('SELECT id FROM work_day_reports WHERE visit_id=?').get(visit.id);
  return saveVisitEvent(tx,visit,action,input,{reported:Boolean(report),canRecord:visit.can_record});
}
