import { test } from 'node:test';
import assert from 'node:assert/strict';
import { employeeReportHref, employeeReportOrigin, parseEmployeeRoute } from '../../public/manager/employee/employee-cabinet.js';

test('отчёт использует идентификатор посещения и возвращается к назначению для прежних записей', () => {
  assert.equal(employeeReportHref({practice_report_id:9,id:9}), '#employee/reports/practice/9');
  assert.equal(employeeReportHref({practice_object_id:9}), '#employee/reports/practice-sites/9/edit');
  assert.equal(employeeReportHref({visit_id:'9007199254740993', assignment_id:24, id:12}), '#employee/reports/visits/9007199254740993');
  assert.equal(employeeReportHref({visit_id:null, assignment_id:24, id:12}), '#employee/shifts/24');
  assert.equal(employeeReportHref({id:12}), '#employee/shifts/12');
  for (const row of [null, {}, {id:'x'}, {id:12, visit_id:'7/edit'}]) assert.equal(employeeReportHref(row), '');
});

test('учебный отчёт возвращается к своей площадке, в историю или к выбору с проверкой сохранённого источника', () => {
  const route = parseEmployeeRoute;
  const edit = route('#employee/reports/practice-sites/8/edit');
  const report = route('#employee/reports/practice/16');
  const fromSite = route('#employee/objects/8');
  const submitted = {practice_report_id:16,object_id:8};
  const href = (to, from, day, stored, employee = 3) => employeeReportOrigin(to,from,day,stored,employee)?.href;
  const stored = employeeReportOrigin(edit,fromSite,null,null,3);
  assert.equal(stored?.href,'#employee/objects/8');
  assert.equal(href(edit,null,null,stored),'#employee/objects/8');
  assert.equal(href(edit,route('#employee/reports/arrival')),'#employee/reports/arrival');
  assert.equal(href(edit,route('#employee/objects/7')),undefined);
  assert.equal(href(report,fromSite,{practice_reports:[submitted]}),'#employee/objects/8');
  assert.equal(href(report,edit,{assignment:submitted},stored),'#employee/objects/8');
  assert.equal(href(report,edit,{assignment:{...submitted,object_id:7}},stored),undefined);
  const fromHistory = employeeReportOrigin(report,route('#employee/reports/history'),null,null,3);
  const draftFromHistory = employeeReportOrigin(edit,route('#employee/reports/history'),null,null,3);
  assert.deepEqual(employeeReportOrigin(report,edit,{assignment:submitted},draftFromHistory,3),fromHistory);
  assert.equal(href(report,null,{assignment:submitted},fromHistory),'#employee/reports/history');
  assert.equal(href(report,null,null,fromHistory,4),undefined);
  assert.equal(href(route('#employee/reports/visits/16'),null,null,fromHistory),undefined);
});

test('старые и новые отчёты возвращаются в полную историю после открытия, редактирования и обновления', () => {
  const journal = parseEmployeeRoute('#employee/reports/history');
  for (const [href,key] of [['#employee/reports/visits/9','visitId'],['#employee/shifts/9','shiftId']]) {
    const report = parseEmployeeRoute(href);
    const edit = parseEmployeeRoute(href + '/edit');
    const saved = {employeeId:51,[key]:'9',href:'#employee/reports/history'};
    assert.deepEqual(employeeReportOrigin(report,journal,null,null,51), saved);
    assert.deepEqual(employeeReportOrigin(report,null,null,saved,51), saved);
    assert.deepEqual(employeeReportOrigin(edit,report,null,saved,51), saved);
    assert.equal(employeeReportOrigin(report,null,null,saved,52), null);
  }
});

test('возвращает старый отчёт к списку отчётов или в карточку его объекта', () => {
  const day = {assignment:{id:9}, history:[{id:9, object_id:4}, {id:10, object_id:7}]};
  const report = parseEmployeeRoute('#employee/shifts/9');
  const origin = (from, to = report) => employeeReportOrigin(to, parseEmployeeRoute(from), day, null, 51);
  assert.deepEqual(origin('#employee/reports'), {employeeId:51, shiftId:'9', href:'#employee/reports'});
  assert.deepEqual(origin('#employee/objects/4'), {employeeId:51, shiftId:'9', href:'#employee/objects/4'});
  assert.equal(origin('#employee/objects/7'), null);
  assert.equal(origin('#employee/profile'), null);
  assert.equal(origin('#employee/today', parseEmployeeRoute('#employee/profile')), null);
});

test('после выбора площадки и при обновлении сохраняет источник конкретного посещения', () => {
  const visit = parseEmployeeRoute('#employee/reports/visits/9');
  const edit = parseEmployeeRoute('#employee/reports/visits/9/edit');
  const day = {history:[
    {id:9, visit_id:null, object_id:1},
    {id:12, visit_id:9, assignment_id:24, object_id:2},
  ]};
  const saved = {employeeId:51, visitId:'9', href:'#employee/objects/2'};
  for (const source of ['#employee/reports', '#employee/reports/arrival']) {
    assert.deepEqual(employeeReportOrigin(visit, parseEmployeeRoute(source), day, null, 51),
      {employeeId:51, visitId:'9', href:'#employee/reports'});
  }
  assert.deepEqual(employeeReportOrigin(visit, parseEmployeeRoute(saved.href), day, null, 51), saved);
  assert.equal(employeeReportOrigin(visit, parseEmployeeRoute('#employee/objects/1'), day, null, 51), null);
  assert.deepEqual(employeeReportOrigin(visit, null, day, saved, 51), saved);
  assert.deepEqual(employeeReportOrigin(edit, visit, day, saved, 51), saved);
  assert.equal(employeeReportOrigin(edit, visit, day, saved, 52), null);
  assert.equal(employeeReportOrigin(visit, null, day, {...saved,href:'#employee/objects/1'}, 51), null);
  assert.equal(employeeReportOrigin(parseEmployeeRoute('#employee/shifts/9'), null, day, saved, 51), null);
  assert.equal(employeeReportOrigin(visit, parseEmployeeRoute('#employee/shifts/9'), day, saved, 51), null);
});

test('обновление страницы и редактор сохраняют источник только своей записи', () => {
  const report = parseEmployeeRoute('#employee/shifts/9');
  const edit = parseEmployeeRoute('#employee/shifts/9/edit');
  const saved = {employeeId:51, shiftId:'9', href:'#employee/objects/4'};
  assert.deepEqual(employeeReportOrigin(report, null, null, saved, 51), saved);
  assert.deepEqual(employeeReportOrigin(edit, report, null, saved, 51), saved);
  assert.deepEqual(employeeReportOrigin(report, edit, null, saved, 51), saved);
  assert.equal(employeeReportOrigin(report, null, null, null, 51), null);
  assert.equal(employeeReportOrigin(report, null, null, saved, 52), null);
  const transferred = {assignment:{id:9, object_id:7}};
  assert.equal(employeeReportOrigin(report, null, transferred, saved, 51), null);
  assert.equal(employeeReportOrigin(parseEmployeeRoute('#employee/shifts/8'), edit, null, saved, 51), null);
  assert.equal(employeeReportOrigin(report, parseEmployeeRoute('#employee/profile'), null, saved, 51), null);
  assert.equal(employeeReportOrigin(report, null, null, {...saved, href:'#employee/profile'}, 51), null);
});
