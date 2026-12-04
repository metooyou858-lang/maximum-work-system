import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createCanvas } from '@napi-rs/canvas';
import { digestToken } from '../../src/server/access/security.mjs';
import { fixture } from './work-cabinet-fixture.mjs';

const submissionPermissions = ['employee_cabinet', 'submit_object_documents'];
const tasksPath = '/api/employee/document-tasks';
const assigneesPath = '/api/manager/object-document-assignees';
const submittedPath = '/api/manager/submitted-documents';
const downloadPermission = 'download_object_documents';
const objectPath = id => '/api/manager/objects/' + id;
const filePath = id => '/api/object-document-files/' + id;
const readyPlace = { address: 'Учебное место', latitude: 43.1, longitude: 131.9, radius: 200, address_verified: true };
const requirement = (id, fields = {}) => ({ id, type: 'other', title: `Документ ${id}`, applicability: 'required', status: 'pending', ...fields });
const pdf = { name: 'Подписанный акт.pdf', mime: 'application/pdf', data_base64: Buffer.from('%PDF-1.4\n% test signed document\n%%EOF\n').toString('base64') };

async function expectStatus(response, status) {
  const result = await response;
  assert.equal(result.status, status, result.data?.error);
  return result.data;
}

function cabinet({ request, owner }) {
  return {
    get: id => expectStatus(request(objectPath(id), undefined, owner), 200),
    save: (object, document_requirements, token = owner) => request(objectPath(object.id), { version: object.version, document_requirements }, token, 'PUT'),
    release: object => expectStatus(request(objectPath(object.id) + '/release', { version: object.version }, owner), 200),
    stage: (object, stage) => expectStatus(request(objectPath(object.id) + '/stage', {
      version: object.version, stage, ...(stage === 'work_completed' ? { physical_completion_confirmed: true } : {}),
    }, owner), 200),
    close: object => request(objectPath(object.id) + '/close', { version: object.version, confirm_obligations: true }, owner),
    tasks: (token, objectId) => expectStatus(request(objectId ? `${tasksPath}?object_id=${objectId}` : tasksPath, undefined, token), 200),
    complete: (object, id, token, file = pdf) => request(`${tasksPath}/${object.id}/${id}/complete`, file, token),
  };
}

test('сотрудник сдаёт назначенный документ только с файлом', async () => fixture(async context => {
  const { actor, create } = context;
  const { get, save, release, stage, complete } = cabinet(context);
  const worker = await actor('documents.file-required', submissionPermissions);
  const document = requirement('act', { responsible_employee_id: worker.employeeId });
  const physical = await stage(await release(await create({ ...readyPlace, work_without_contract: true, document_requirements: [document] })), 'work_completed');

  await expectStatus(complete(physical, document.id, worker.token, {}), 400);
  await expectStatus(save(physical, [{ ...document, status: 'done' }]), 409);
  const unchanged = await get(physical.id);
  assert.equal(unchanged.version, physical.version);
  assert.equal(unchanged.document_requirements[0].status, 'pending');
  await expectStatus(complete(physical, document.id, worker.token), 200);
  const [saved] = (await get(physical.id)).document_requirements;
  assert.equal(saved.status, 'done');
  assert.match(saved.signed_file.id, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(saved.signed_file, { id: saved.signed_file.id, name: pdf.name, mime: pdf.mime, size: Buffer.from(pdf.data_base64, 'base64').length });
}));

test('сдача проверяет формат, содержимое и предел в 5 МиБ', async () => fixture(async context => {
  const { actor, create } = context;
  const { get, release, stage, complete } = cabinet(context);
  const worker = await actor('documents.file-formats', submissionPermissions);
  const documents = ['act', 'picture', 'scan'].map(id => requirement(id, { responsible_employee_id: worker.employeeId }));
  const physical = await stage(await release(await create({ ...readyPlace, work_without_contract: true, document_requirements: documents })), 'work_completed');
  const maxBytes = 5 * 1024 * 1024;
  const pdfBytes = Buffer.alloc(maxBytes + 1, 32);
  const pdfBody = Buffer.from(pdf.data_base64, 'base64');
  pdfBody.copy(pdfBytes);
  for (const [file, failure] of [
    [{ ...pdf, mime: 'text/plain' }, 'неподдерживаемый формат'],
    [{ ...pdf, mime: 'image/jpeg' }, 'содержимое другого формата'],
    [{ ...pdf, data_base64: 'not!base64' }, 'некорректная кодировка'],
    [{ ...pdf, data_base64: pdfBytes.toString('base64') }, 'превышение лимита на один байт'],
  ]) {
    assert.equal((await complete(physical, 'act', worker.token, file)).status, 400, failure);
  }
  const unchanged = await get(physical.id);
  assert.equal(unchanged.version, physical.version);
  assert.ok(unchanged.document_requirements.every(row => row.status === 'pending' && row.signed_file == null));

  await expectStatus(complete(physical, 'act', worker.token, { ...pdf, data_base64: pdfBytes.subarray(0, maxBytes).toString('base64') }), 200);
  const image = createCanvas(2, 2);
  for (const [id, name, mime] of [['picture', 'Акт.png', 'image/png'], ['scan', 'Скан.jpeg', 'image/jpeg']]) {
    await expectStatus(complete(physical, id, worker.token, { name, mime, data_base64: image.toBuffer(mime).toString('base64') }), 200);
  }
  const [act, png, jpeg] = (await get(physical.id)).document_requirements;
  assert.equal(act.signed_file.size, maxBytes);
  assert.deepEqual([png.signed_file.mime, jpeg.signed_file.mime], ['image/png', 'image/jpeg']);
}));

test('руководитель назначает первого ответственного для архивной строки', async () => fixture(async context => {
  const { app, actor, create } = context;
  const { get, save, release, stage, tasks } = cabinet(context);
  const worker = await actor('documents.archive-assignee', submissionPermissions);
  const replacement = await actor('documents.archive-replacement', submissionPermissions);
  const object = await stage(await release(await create({ ...readyPlace, work_without_contract: true })), 'work_completed');
  const doneAt = '2025-08-01T00:00:00.000Z';
  const archived = requirement('archived', { status: 'done', responsible: 'Прежний ответственный', done_at: doneAt });
  await app.db.prepare('UPDATE work_objects SET document_requirements=? WHERE id=?').run(JSON.stringify([archived]), object.id);

  assert.deepEqual(await tasks(worker.token, object.id), []);
  const assigned = await expectStatus(save(await get(object.id), [{ ...archived, responsible_employee_id: worker.employeeId }]), 200);
  assert.equal(assigned.document_requirements[0].done_at, doneAt);
  assert.equal(assigned.document_requirements[0].responsible_employee_id, worker.employeeId);
  assert.deepEqual((await tasks(worker.token, object.id)).map(row => [row.id, row.can_submit]), [['archived', true]]);
  await expectStatus(save(assigned, [{ ...archived, responsible_employee_id: replacement.employeeId }]), 409);
}));

test('уточнение применимости архивных документов сохраняет прежнюю сдачу', async () => fixture(async context => {
  const { app, actor, create } = context;
  const { get, save, release, stage, close, tasks, complete } = cabinet(context);
  const worker = await actor('documents.archive-applicability', submissionPermissions);
  const object = await stage(await release(await create({ ...readyPlace, work_without_contract: true })), 'work_completed');
  const doneAt = '2025-08-01T00:00:00.000Z';
  const archived = { applicability: 'unknown', status: 'done', done_at: doneAt, responsible_employee_id: worker.employeeId };
  const act = requirement('act', archived);
  const extra = requirement('extra', archived);
  await app.db.prepare('UPDATE work_objects SET document_requirements=? WHERE id=?').run(JSON.stringify([act, extra]), object.id);

  await expectStatus(close(object), 409);
  assert.deepEqual(await tasks(worker.token, object.id), []);
  const required = await expectStatus(save(object, [{ ...act, applicability: 'required' }, extra]), 200);
  assert.equal(required.document_requirements[0].done_at, doneAt);
  assert.deepEqual((await tasks(worker.token, object.id)).map(row => [row.id, row.can_submit]), [['act', true]]);
  await expectStatus(save(required, [{ ...act, applicability: 'not_required' }, extra]), 409);
  assert.equal((await expectStatus(complete(required, 'act', worker.token), 200)).done_at, doneAt);

  const submitted = await get(object.id);
  const waived = await expectStatus(save(submitted, [submitted.document_requirements[0], { ...extra, applicability: 'not_required' }]), 200);
  assert.deepEqual(waived.document_requirements[0].signed_file, submitted.document_requirements[0].signed_file);
  assert.equal(waived.document_requirements[1].done_at, doneAt);
  assert.equal(waived.completion_checks.can_close, true);
  const decisions = waived.history.map(row => row.document_change).filter(change => change?.before?.applicability === 'unknown');
  assert.deepEqual(decisions.map(change => [change.id, change.after.applicability, change.after.done_at]),
    [['act', 'required', doneAt], ['extra', 'not_required', doneAt]]);
  assert.ok((await expectStatus(close(waived), 200)).closed_at);
}));

test('ответственный прикрепляет файл к прежней отметке без изменения истории сдачи', async t => {
  const uploadedAt = '2026-12-05T14:00:00.000Z';
  t.mock.timers.enable({ apis: ['Date'], now: new Date(uploadedAt) });
  await fixture(async context => {
    const { app, actor, create, request } = context;
    const { get, release, stage, close, tasks, complete } = cabinet(context);
    const worker = await actor('documents.archive-worker', submissionPermissions);
    const historicAuthor = await actor('documents.archive-author', submissionPermissions);
    const historyOnly = await actor('documents.archive-history', ['view_objects', 'view_object_history']);
    const object = await release(await create({ ...readyPlace, work_without_contract: true }));
    const oldCompletion = {
      done_at: '2025-08-01T00:00:00.000Z', done_by: historicAuthor.userId,
      done_by_name: 'Синтетический documents.archive-author', done_due_date: '2025-07-31',
    };
    const dated = requirement('dated', { status: 'done', responsible_employee_id: worker.employeeId, due_date: '2025-08-01', ...oldCompletion });
    const undated = requirement('undated', { status: 'done', responsible_employee_id: worker.employeeId });
    const afterClose = requirement('closed', { status: 'done', responsible_employee_id: worker.employeeId });
    await app.db.prepare('UPDATE work_objects SET document_requirements=? WHERE id=?')
      .run(JSON.stringify([dated, undated, afterClose]), object.id);

    const early = await tasks(worker.token, object.id);
    assert.equal(early.length, 3);
    assert.ok(early.every(row => row.can_submit === false));
    await expectStatus(complete(object, 'dated', worker.token), 409);
    const physical = await stage(object, 'work_completed');
    assert.deepEqual(await tasks(worker.token), []);
    const scoped = await tasks(worker.token, object.id);
    assert.equal(scoped.length, 3);
    assert.ok(scoped.every(row => row.status === 'done' && row.can_submit && row.signed_file === null));
    await expectStatus(complete(physical, 'dated', historicAuthor.token), 404);

    const datedUpload = await expectStatus(complete(physical, 'dated', worker.token), 200);
    assert.equal(datedUpload.done_at, oldCompletion.done_at);
    const undatedUpload = await expectStatus(complete(physical, 'undated', worker.token), 200);
    assert.equal(undatedUpload.done_at, null);
    const saved = await get(object.id);
    const [savedDated, savedUndated] = saved.document_requirements;
    for (const [key, value] of Object.entries(oldCompletion)) {
      assert.equal(savedDated[key], value, key);
      assert.equal(Object.hasOwn(savedUndated, key), false, key);
    }
    assert.deepEqual(datedUpload.signed_file, { name: savedDated.signed_file.name });
    assert.deepEqual(undatedUpload.signed_file, { name: savedUndated.signed_file.name });
    assert.deepEqual(new Map((await tasks(worker.token, object.id)).map(row => [row.id, row.can_submit])),
      new Map([['dated', false], ['undated', false], ['closed', true]]));
    assert.equal(saved.version, physical.version + 2);
    assert.deepEqual(await expectStatus(complete(saved, 'dated', worker.token), 200), datedUpload);
    await expectStatus(complete(saved, 'dated', worker.token, { ...pdf, name: 'Замена.pdf' }), 409);
    assert.equal((await get(object.id)).version, saved.version);
    const attachments = saved.history.filter(row => row.event === 'object_document_file_uploaded');
    assert.deepEqual(attachments.map(row => [row.actor, row.created_at, row.document_change.id, row.document_change.after.signed_file.id]), [
      ['Синтетический documents.archive-worker', uploadedAt, 'dated', savedDated.signed_file.id],
      ['Синтетический documents.archive-worker', uploadedAt, 'undated', savedUndated.signed_file.id],
    ]);
    const restricted = await expectStatus(request(objectPath(object.id), undefined, historyOnly.token), 200);
    assert.equal(restricted.history.some(row => row.event === 'object_document_file_uploaded'), false);

    const closed = await expectStatus(close(saved), 200);
    const closedRows = await tasks(worker.token, object.id);
    assert.equal(closedRows.find(row => row.id === 'closed')?.can_submit, false);
    await expectStatus(complete(closed, 'closed', worker.token), 409);
  });
});

test('сдача назначенных по кадровому ID документов открывается после завершения работ', async () => fixture(async context => {
  const { app, request, actor, create, owner } = context;
  const { release, stage, tasks, complete } = cabinet(context);
  const first = await actor('documents.first', submissionPermissions);
  const second = await actor('documents.second', submissionPermissions);
  await app.db.prepare('UPDATE work_employees SET full_name=?,position=? WHERE id=?').run('Тестовый тёзка', 'Инженер', first.employeeId);
  await app.db.prepare('UPDATE work_employees SET full_name=?,position=? WHERE id=?').run('Тестовый тёзка', 'Мастер', second.employeeId);
  await expectStatus(request(tasksPath), 401);
  await expectStatus(request(tasksPath, undefined, owner), 403);
  await expectStatus(request(assigneesPath, undefined, first.token), 403);
  const catalog = await expectStatus(request(assigneesPath, undefined, owner), 200);
  assert.deepEqual(catalog.find(row => row.id === first.employeeId),
    { id: first.employeeId, full_name: 'Тестовый тёзка', position: 'Инженер', cabinet_available: true });
  assert.deepEqual(catalog.find(row => row.id === second.employeeId),
    { id: second.employeeId, full_name: 'Тестовый тёзка', position: 'Мастер', cabinet_available: true });

  const firstDocument = requirement('act', { responsible_employee_id: first.employeeId, due_date: '2026-12-05' });
  const secondDocument = requirement('ks', { responsible_employee_id: second.employeeId, due_date: '2026-11-29' });
  const object = await create({ ...readyPlace, work_without_contract: true, contract_details: 'Синтетические договорные сведения',
    document_requirements: [firstDocument, secondDocument, requirement('optional', { applicability: 'not_required', responsible_employee_id: first.employeeId })] });
  assert.deepEqual(object.document_requirements.slice(0, 2).map(row => [row.responsible_employee_id, row.due_date]),
    [[first.employeeId, '2026-12-05'], [second.employeeId, '2026-11-29']]);

  assert.ok(object.document_requirements.every(row => !Object.hasOwn(row, 'period')));
  const production = await release(object);
  assert.ok(production.production_snapshot.document_requirements.every(row => !Object.hasOwn(row, 'period')));
  assert.deepEqual(await tasks(first.token), []);
  assert.deepEqual(await tasks(second.token), []);
  assert.deepEqual((await tasks(first.token, object.id)).map(row => [row.id, row.can_submit, row.signed_file]), [['act', false, null]]);
  await expectStatus(complete(production, 'act', first.token), 409);
  const physical = await stage(production, 'work_completed');
  const pendingSummary = row => [row.object_id, row.object_name, row.id, row.title, row.due_date];
  assert.deepEqual((await tasks(first.token)).map(pendingSummary),
    [[object.id, object.name, 'act', firstDocument.title, '2026-12-05']]);
  assert.deepEqual((await tasks(second.token)).map(pendingSummary),
    [[object.id, object.name, 'ks', secondDocument.title, '2026-11-29']]);
  assert.deepEqual((await tasks(first.token, object.id)).map(row => [row.id, row.can_submit, row.signed_file]), [['act', true, null]]);
  const unrelated = await actor('documents.unrelated', submissionPermissions);
  assert.deepEqual(await tasks(unrelated.token, object.id), []);
  assert.deepEqual((await expectStatus(request('/api/employee/objects', undefined, first.token), 200)).items,
    [{ id: object.id, name: object.name, document_only: true }]);
  assert.deepEqual((await expectStatus(request('/api/employee/objects', undefined, unrelated.token), 200)).items, []);
  const visits = await expectStatus(request('/api/employee/visits', undefined, first.token), 200);
  assert.deepEqual(visits.history, []);
  await expectStatus(request('/api/employee/visits', { object_id: object.id, latitude: readyPlace.latitude, longitude: readyPlace.longitude, accuracy: 5, command_id: randomUUID() }, first.token), 409);
  await expectStatus(request(`/api/employee/report-equipment?object_id=${object.id}`, undefined, first.token), 404);
  await expectStatus(complete(physical, 'ks', first.token), 404);
  await expectStatus(complete(physical, 'optional', first.token), 404);
  await expectStatus(request(objectPath(object.id), undefined, first.token), 403);
}));

test('назначение и переназначение требуют всех прав редактора комплекта, сдача отдельно требует личного назначения', async () => fixture(async context => {
  const { actor, create, owner, request } = context;
  const { get, save, release, stage, complete } = cabinet(context);
  const worker = await actor('document-rights.worker', submissionPermissions);
  const replacement = await actor('document-rights.replacement', submissionPermissions);
  const editorRights = ['view_objects', 'view_object_contract', 'edit_object_contract', 'manage_object_stages'];
  const editor = await actor('document-rights.editor', editorRights);
  const document = requirement('act');
  const physical = await stage(await release(await create({
    ...readyPlace, work_without_contract: true, document_requirements: [document],
  })), 'work_completed');
  const assigned = [{ ...document, responsible_employee_id: worker.employeeId }];
  const transferred = [{ ...document, responsible_employee_id: replacement.employeeId }];

  for (const missing of editorRights) {
    const partial = await actor('document-rights.without-' + missing,
      [...editorRights.filter(permission => permission !== missing), 'manage_assignments', ...submissionPermissions]);
    await expectStatus(request(assigneesPath, undefined, partial.token), 403);
    await expectStatus(save(physical, assigned, partial.token), 403);
  }
  assert.equal((await get(physical.id)).version, physical.version);
  await expectStatus(request(assigneesPath, undefined, editor.token), 200);
  const first = await expectStatus(save(physical, assigned, editor.token), 200);
  await expectStatus(save(first, transferred, worker.token), 403);
  await expectStatus(complete(first, document.id, editor.token), 403);
  const next = await expectStatus(save(first, transferred, editor.token), 200);
  await expectStatus(complete(next, document.id, worker.token), 404);

  await expectStatus(request(`/api/manager/settings/access/${editor.employeeId}`,
    { permissions: editorRights.filter(permission => permission !== 'manage_object_stages') }, owner, 'PUT'), 200);
  await expectStatus(save(next, assigned, editor.token), 403);
  assert.equal((await get(physical.id)).version, next.version);
  await expectStatus(complete(next, document.id, replacement.token), 200);
}));

test('назначение из прежней версии получает конфликт, после обновления карточки сохраняются соседний срок и сдача', async () => fixture(async context => {
  const { actor, create } = context;
  const { get, save, release, stage, complete } = cabinet(context);
  const worker = await actor('document-version.worker', submissionPermissions);
  const documents = [requirement('first'), requirement('second', { responsible_employee_id: worker.employeeId })];
  const physical = await stage(await release(await create({
    ...readyPlace, work_without_contract: true, document_requirements: documents,
  })), 'work_completed');
  const assignFirst = rows => rows.map(row => row.id === 'first' ? { ...row, responsible_employee_id: worker.employeeId } : row);

  const due = '2026-12-19';
  const rescheduled = await expectStatus(save(physical, physical.document_requirements.map(row =>
    row.id === 'second' ? { ...row, due_date: due } : row)), 200);
  await expectStatus(save(physical, assignFirst(physical.document_requirements)), 409);
  await expectStatus(complete(rescheduled, 'second', worker.token), 200);
  const fresh = await get(physical.id);
  assert.equal(fresh.document_requirements[0].responsible_employee_id, undefined);
  const signed = fresh.document_requirements[1];
  assert.equal(signed.status, 'done');
  assert.equal(signed.done_due_date, due);
  assert.ok(signed.signed_file.id);
  const saved = await expectStatus(save(fresh, assignFirst(fresh.document_requirements)), 200);
  assert.equal(saved.document_requirements[0].responsible_employee_id, worker.employeeId);
  assert.deepEqual(saved.document_requirements[1], signed);
  assert.equal(saved.version, physical.version + 3);
}));

test('активным сотрудникам для назначения нужны оба права, а приостановленная учётная запись исключается', async () => fixture(async context => {
  const { app, request, owner, actor, create } = context;
  const { get, save } = cabinet(context);
  const cabinetOnly = await actor('documents.cabinet-only', ['employee_cabinet']);
  const catalog = () => expectStatus(request(assigneesPath, undefined, owner), 200);
  assert.deepEqual(await catalog(), []);
  await app.db.prepare('UPDATE work_employee_access SET permissions=? WHERE employee_id=?').run(submissionPermissions, cabinetOnly.employeeId);
  const submissionOnly = await actor('documents.submission-only', ['submit_object_documents']);
  const suspended = await actor('documents.suspended', submissionPermissions);
  await app.db.prepare("UPDATE users SET status='suspended' WHERE id=?").run(suspended.userId);
  const suspendedCabinet = await actor('documents.suspended-cabinet', submissionPermissions);
  await app.db.prepare("UPDATE work_employee_access SET state='suspended' WHERE employee_id=?").run(suspendedCabinet.employeeId);

  const worker = await actor('documents.eligible', submissionPermissions);
  assert.deepEqual((await catalog()).map(row => row.id), [worker.employeeId]);
  const assigned = requirement('act', { responsible_employee_id: worker.employeeId });
  const object = await create({ document_requirements: [assigned] });
  for (const ineligible of [cabinetOnly, submissionOnly, suspended, suspendedCabinet]) {
    const invalid = { ...assigned, responsible_employee_id: ineligible.employeeId };
    await expectStatus(request('/api/manager/objects', { name: 'Проверка назначения', document_requirements: [invalid] }, owner), 400);
    await expectStatus(save(object, [invalid]), 400);
  }
  const unchanged = await get(object.id);
  assert.deepEqual(unchanged.document_requirements, object.document_requirements);
  assert.equal(unchanged.version, object.version);
}));

test('отозванное назначение сохраняется при правке соседней строки, для нового обязательства нужен доступный ответственный', async () => fixture(async context => {
  const { request, owner, actor, create } = context;
  const { get, save } = cabinet(context);
  const worker = await actor('documents.previous-assignee', submissionPermissions);
  const replacement = await actor('documents.next-assignee', submissionPermissions);
  const documents = [
    ...['required', 'unknown', 'not_required'].map(applicability =>
      requirement(applicability, { applicability, responsible_employee_id: worker.employeeId })),
    requirement('other', { responsible_employee_id: replacement.employeeId }),
  ];
  const object = await create({ document_requirements: documents });
  await expectStatus(request(`/api/manager/settings/access/${worker.employeeId}`, { permissions: ['employee_cabinet'] }, owner, 'PUT'), 200);
  const before = await get(object.id);
  const saved = await expectStatus(save(before, documents.map(row => row.id === 'other' ? { ...row, due_date: '2026-12-05' } : row)), 200);
  assert.deepEqual(saved.document_requirements.slice(0, 3), before.document_requirements.slice(0, 3));
  assert.equal(saved.document_requirements[3].due_date, '2026-12-05');

  for (const id of ['unknown', 'not_required']) {
    const changed = saved.document_requirements.map(row => row.id === id ? { ...row, applicability: 'required' } : row);
    await expectStatus(save(saved, changed), 400);
  }
  assert.equal((await get(object.id)).version, saved.version);
  const valid = saved.document_requirements.map(row => row.id === 'unknown'
    ? { ...row, applicability: 'required', responsible_employee_id: replacement.employeeId } : row);
  const reassigned = await expectStatus(save(saved, valid), 200);
  assert.equal(reassigned.document_requirements.find(row => row.id === 'unknown').responsible_employee_id, replacement.employeeId);
}));

test('отзыв права сдачи скрывает поручения и объекты, доступные только по документам', async () => fixture(async context => {
  const { app, request, owner, actor, create } = context;
  const { get, release, stage, tasks, complete } = cabinet(context);
  const worker = await actor('documents.revoked', submissionPermissions);
  const document = id => requirement(id, { responsible_employee_id: worker.employeeId });
  const physical = async ids => stage(await release(await create({
    ...readyPlace, work_without_contract: true, document_requirements: ids.map(document),
  })), 'work_completed');
  const mixed = await physical(['ready', 'pending']);
  const pendingOnly = await physical(['waiting', 'legacy']);
  await app.db.prepare("UPDATE work_objects SET document_requirements=jsonb_set(document_requirements,'{1,status}',to_jsonb(?::text)) WHERE id=?")
    .run('done', pendingOnly.id);
  assert.ok((await tasks(worker.token, pendingOnly.id)).find(row => row.id === 'legacy')?.can_submit);
  await expectStatus(complete(mixed, 'ready', worker.token), 200);
  const before = await get(mixed.id);
  const { signed_file } = before.document_requirements.find(row => row.id === 'ready');
  assert.deepEqual((await tasks(worker.token)).map(row => row.id).sort(), ['pending', 'waiting']);

  await expectStatus(request(`/api/manager/settings/access/${worker.employeeId}`, { permissions: ['employee_cabinet'] }, owner, 'PUT'), 200);
  assert.deepEqual(await tasks(worker.token), []);
  assert.deepEqual(await tasks(worker.token, pendingOnly.id), []);
  assert.deepEqual(await expectStatus(request(assigneesPath, undefined, owner), 200), []);
  assert.deepEqual(await tasks(worker.token, mixed.id), []);
  const sites = await expectStatus(request('/api/employee/objects', undefined, worker.token), 200);
  assert.deepEqual(sites.items, []);
  await expectStatus(request(filePath(signed_file.id), undefined, worker.token), 403);
  await expectStatus(complete(mixed, 'pending', worker.token), 403);
  await expectStatus(complete(pendingOnly, 'legacy', worker.token), 403);
  const after = await get(mixed.id);
  assert.equal(after.version, before.version);
  assert.equal(after.document_requirements.find(row => row.id === 'pending').status, 'pending');
  assert.deepEqual(after.document_requirements.find(row => row.id === 'ready').signed_file, signed_file);
  assert.deepEqual(after.history, before.history);
  await expectStatus(request(`/api/manager/settings/access/${worker.employeeId}`, { permissions: submissionPermissions }, owner, 'PUT'), 200);
  assert.deepEqual((await tasks(worker.token)).map(row => row.id).sort(), ['pending', 'waiting']);
}));

test('карточка выдаёт сданные обязательные файлы одного объекта при наличии обоих прав', async () => fixture(async context => {
  const { app, request, requestRaw, actor, owner, create } = context;
  const { get, release, stage, close, tasks, complete } = cabinet(context);
  await expectStatus(request(submittedPath), 401);
  const worker = await actor('registry.worker', submissionPermissions);
  const contractReader = await actor('registry.contract', ['view_objects', 'view_object_contract']);
  const downloader = await actor('registry.reader', ['view_objects', downloadPermission]);
  const downloadOnly = await actor('registry.download-only', [downloadPermission]);
  const viewOnly = await actor('registry.view-only', ['view_objects']);
  const assigned = requirement('act', { responsible_employee_id: worker.employeeId });
  const physical = async (name, documents) => stage(await release(await create({
    ...readyPlace, name, work_without_contract: true, contract_details: 'Сведения о договоре', document_requirements: documents,
  })), 'work_completed');
  const finished = await physical('А — закрытый объект', [assigned]);
  await expectStatus(complete(finished, 'act', worker.token), 200);
  const closed = await expectStatus(close(await get(finished.id)), 200);
  const open = await physical('Б — открытый объект', [assigned, requirement('pending'),
    requirement('waived', { applicability: 'not_required' }), requirement('historic')]);
  await expectStatus(complete(open, 'act', worker.token), 200);
  const saved = await get(open.id);
  await app.db.prepare("UPDATE work_objects SET document_requirements=jsonb_set(document_requirements,'{3,status}',to_jsonb(?::text)) WHERE id=?")
    .run('done', open.id);
  const inconsistentIds = [];
  for (const requirementId of ['pending', 'waived', 'orphan']) {
    const fileId = randomUUID();
    await app.db.prepare('INSERT INTO object_document_files(id,object_id,requirement_id,name,mime,bytes) VALUES(?,?,?,?,?,?)')
      .run(fileId, open.id, requirementId, pdf.name, pdf.mime, Buffer.from(pdf.data_base64, 'base64'));
    inconsistentIds.push(fileId);
  }
  // A historic waived position may retain its old completion mark.
  await app.db.prepare("UPDATE work_objects SET document_requirements=jsonb_set(document_requirements,'{2,status}',to_jsonb(?::text)) WHERE id=?")
    .run('done', open.id);
  const entry = object => ({ object_id: object.id, object_name: object.name, title: assigned.title,
    signed_file: object.document_requirements.find(row => row.id === 'act').signed_file });
  const closedFile = entry(closed);
  const openFile = entry(saved);
  const scoped = (id, token) => request(`${submittedPath}?object_id=${id}`, undefined, token);
  const path = filePath(closedFile.signed_file.id);
  await expectStatus(request(submittedPath, undefined, downloader.token), 400);
  for (const token of [worker.token, contractReader.token, viewOnly.token, downloadOnly.token]) {
    await expectStatus(scoped(closed.id, token), 403);
    assert.equal((await requestRaw(path, token)).status, 403);
  }
  for (const token of [downloader.token,
    (await actor('registry.stock', ['view_objects', 'manage_warehouse', downloadPermission])).token,
    (await actor('registry.organizer', ['view_objects', 'manage_supply_requests', downloadPermission])).token]) {
    assert.deepEqual(await expectStatus(scoped(closed.id, token), 200), [closedFile]);
    const download = await requestRaw(path, token);
    assert.equal(download.status, 200);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(pdf.data_base64, 'base64'));
  }
  assert.deepEqual(await expectStatus(scoped(open.id, downloader.token), 200), [openFile]);
  assert.deepEqual(await expectStatus(scoped('9223372036854775807', downloader.token), 200), []);
  await expectStatus(scoped('bad', downloader.token), 400);
  for (const fileId of inconsistentIds) await expectStatus(request(filePath(fileId), undefined, downloader.token), 404);
  await expectStatus(request(objectPath(open.id), undefined, downloadOnly.token), 403);
  const card = await expectStatus(request(objectPath(open.id), undefined, downloader.token), 200);
  assert.equal(Object.hasOwn(card, 'contract_details'), false);
  await expectStatus(complete(open, 'pending', downloader.token), 403);
  const accessPath = id => `/api/manager/settings/access/${id}`;
  await expectStatus(request(accessPath(worker.employeeId), { permissions: [...submissionPermissions, 'view_objects', downloadPermission] }, owner, 'PUT'), 200);
  assert.deepEqual((await tasks(worker.token, closed.id))[0].signed_file, closedFile.signed_file);
  await expectStatus(request(accessPath(worker.employeeId), { permissions: [...submissionPermissions, 'view_objects'] }, owner, 'PUT'), 200);
  assert.deepEqual((await tasks(worker.token, closed.id))[0].signed_file, { name: pdf.name });
  await expectStatus(scoped(closed.id, worker.token), 403);
  await expectStatus(request(path, undefined, worker.token), 403);
  // Model an existing session whose remaining legacy grant lacks its base permission.
  await app.db.prepare('DELETE FROM user_permissions WHERE user_id=? AND permission=?').run(downloader.userId, 'view_objects');
  await expectStatus(scoped(closed.id, downloader.token), 403);
  await expectStatus(request(path, undefined, downloader.token), 403);
}));

test('явно выданное право сдачи разрешает назначение до первой активации и последующую передачу', async () => fixture(async context => {
  const { app, request, actor, create, owner } = context;
  const { get, save, release, stage, tasks, complete } = cabinet(context);
  const replacement = await actor('documents.replacement', submissionPermissions);
  const employee = await expectStatus(request('/api/manager/employees', {
    full_name: 'Сотрудник до активации', position: 'Техник', email: 'documents.pending@example.test',
    phone: '+79000000001', birth_date: '1990-01-01', clothing_size: '50', shoe_size: '42', privacy_confirmed_at: 'test',
  }, owner), 201);
  const assignee = async () => (await expectStatus(request(assigneesPath, undefined, owner), 200)).find(row => row.id === employee.id);
  assert.equal(await assignee(), undefined);

  const object = await create({ ...readyPlace, work_without_contract: true, document_requirements: [requirement('act')] });
  const completed = await stage(await release(object), 'work_completed');
  assert.deepEqual(await tasks(replacement.token), []);
  const document = requirement('act', { responsible_employee_id: employee.id, due_date: '2026-12-13' });
  await expectStatus(save(completed, [document]), 400);
  assert.equal((await get(object.id)).version, completed.version);
  await expectStatus(request(`/api/manager/settings/access/${employee.id}`, { permissions: submissionPermissions }, owner, 'PUT'), 200);
  assert.equal((await assignee()).cabinet_available, false);
  const assigned = await expectStatus(save(completed, [document]), 200);
  assert.equal(assigned.document_requirements[0].responsible_employee_id, employee.id);
  assert.equal(assigned.document_requirements[0].cabinet_available, false);
  assert.deepEqual(await tasks(replacement.token), []);

  const invitation = randomBytes(32).toString('base64url');
  await app.db.prepare('UPDATE work_employee_access SET activation_token_hash=?,activation_expires_at=? WHERE employee_id=?')
    .run(digestToken(invitation, 'maximum-activation-v1'), Date.now() + 60000, employee.id);
  const credentials = { login: 'documents.pending', password: randomBytes(24).toString('base64url') };
  await expectStatus(request('/api/auth/activate', { ...credentials, token: invitation }), 201);
  const { token } = await expectStatus(request('/api/auth/login', credentials), 201);
  assert.equal((await assignee()).cabinet_available, true);
  assert.deepEqual((await tasks(token)).map(row => [row.id, row.due_date]), [['act', '2026-12-13']]);

  const moved = await expectStatus(save(assigned, [requirement('act', { responsible_employee_id: replacement.employeeId, due_date: '2026-12-13' })]), 200);
  assert.deepEqual(await tasks(token), []);
  assert.deepEqual((await tasks(replacement.token)).map(row => [row.id, row.due_date]), [['act', '2026-12-13']]);
  await expectStatus(complete(moved, 'act', token), 404);
  const changes = (await get(object.id)).history.filter(row => row.document_change?.id === 'act');
  assert.deepEqual(changes.filter(row => row.document_change.before?.responsible_employee_id === employee.id)
    .map(row => [row.document_change.after.responsible_employee_id, row.document_change.after.due_date]),
  [[replacement.employeeId, '2026-12-13']]);
}));

test('конкурирующие файлы и повтор загрузки фиксируют сдачу и историю один раз', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-05T13:59:59.000Z') });
  await fixture(async context => {
    const { request, requestRaw, actor, create, restart } = context;
    const { get, save, release, stage, tasks, complete } = cabinet(context);
    const worker = await actor('documents.worker', submissionPermissions);
    const editor = await actor('documents.editor', ['view_objects', 'view_object_contract', 'edit_object_contract', 'manage_object_stages']);
    const reader = await actor('documents.reader', ['view_objects', 'view_object_contract', 'view_object_history']);
    const historyOnly = await actor('documents.history', ['view_objects', 'view_object_history']);
    const document = requirement('act', { responsible_employee_id: worker.employeeId, due_date: '2026-12-05' });
    const object = await create({ ...readyPlace, work_without_contract: true, document_requirements: [document] });
    const physical = await stage(await release(object), 'work_completed');
    await expectStatus(request(assigneesPath, undefined, editor.token), 200);
    await expectStatus(request(assigneesPath, undefined, reader.token), 403);
    await expectStatus(save(physical, [{ ...document, status: 'done' }], reader.token), 403);
    const alternative = { ...pdf, name: 'Вторая версия.pdf', data_base64: Buffer.from('%PDF-1.4\n% alternative test document\n%%EOF\n').toString('base64') };
    const [firstResponse, secondResponse, managerResponse] = await Promise.all([
      complete(physical, document.id, worker.token),
      complete(physical, document.id, worker.token, alternative),
      save(physical, [{ ...document, status: 'done' }], editor.token),
    ]);
    assert.deepEqual([firstResponse.status, secondResponse.status].sort(), [200, 409]);
    assert.equal(managerResponse.status, 409);
    const winner = firstResponse.status === 200 ? pdf : alternative;
    const submitted = await get(object.id);
    assert.equal(submitted.version, physical.version + 1);
    const [record] = submitted.document_requirements;
    assert.equal(record.status, 'done');
    assert.equal(record.done_at, '2026-12-05T13:59:59.000Z');
    assert.equal(record.done_due_date, '2026-12-05');
    assert.equal(record.done_by, worker.userId);
    assert.equal(record.done_by_name, 'Синтетический documents.worker');
    assert.equal(record.signed_file.name, winner.name);
    assert.deepEqual(await tasks(worker.token), []);
    t.mock.timers.tick(1000);
    await expectStatus(complete(physical, document.id, worker.token, winner), 200);
    await restart();
    const repeated = await get(object.id);
    assert.equal(repeated.version, submitted.version);
    assert.deepEqual(repeated.document_requirements[0], record);
    const submissions = repeated.history.filter(row => row.document_change?.before?.status === 'pending' && row.document_change.after?.status === 'done');
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].event, 'object_document_changed');
    assert.equal(submissions[0].actor, record.done_by_name);
    assert.equal(submissions[0].document_change.id, document.id);
    assert.equal(submissions[0].document_change.after.done_at, record.done_at);
    assert.equal(submissions[0].document_change.after.done_due_date, record.done_due_date);
    assert.deepEqual(submissions[0].document_change.after.signed_file, record.signed_file);
    const [ownTask] = await tasks(worker.token, object.id);
    assert.equal(ownTask.id, document.id);
    assert.equal(ownTask.can_submit, false);
    assert.deepEqual(ownTask.signed_file, { name: record.signed_file.name });
    assert.deepEqual(await context.app.db.prepare('SELECT id FROM object_document_files WHERE object_id=?').all(object.id),
      [{ id: record.signed_file.id }]);

    const otherEmployee = await actor('documents.other', ['employee_cabinet']);
    const path = filePath(record.signed_file.id);
    for (const [token, expectedStatus] of [[undefined, 401], [otherEmployee.token, 403], [historyOnly.token, 403],
      [worker.token, 403], [reader.token, 403]]) {
      const download = await requestRaw(path, token);
      assert.equal(download.status, expectedStatus);
      await download.body.cancel();
    }
    const downloader = await actor('documents.file-reader', ['view_objects', downloadPermission]);
    const download = await requestRaw(path, downloader.token);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/pdf');
    assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
    assert.match(download.headers.get('content-disposition'), /^attachment;/);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), Buffer.from(winner.data_base64, 'base64'));
    const restricted = await expectStatus(request(objectPath(object.id), undefined, historyOnly.token), 200);
    assert.ok(Array.isArray(restricted.history));
    assert.equal(Object.hasOwn(restricted, 'document_requirements'), false);
    assert.equal(restricted.history.some(row => row.event === 'object_document_changed'), false);
  });
});

test('возобновление скрывает открытое поручение, а перенос срока сохраняет сведения о сдаче', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-05T14:00:00.000Z') });
  await fixture(async context => {
    const { actor, create } = context;
    const { get, save, release, stage, close, tasks, complete } = cabinet(context);
    const worker = await actor('documents.lifecycle', submissionPermissions);
    const documentA = requirement('act', { responsible_employee_id: worker.employeeId, due_date: '2026-12-05' });
    const documentB = requirement('ks', { responsible_employee_id: worker.employeeId, due_date: '2026-12-13' });
    const object = await create({ ...readyPlace, work_without_contract: true, document_requirements: [documentA, documentB] });
    const physical = await stage(await release(object), 'work_completed');
    await expectStatus(close(physical), 409);
    await expectStatus(complete(physical, 'act', worker.token), 200);
    const submitted = await get(object.id);
    const [record] = submitted.document_requirements;
    assert.equal(record.done_at, '2026-12-05T14:00:00.000Z');
    assert.equal(record.done_due_date, '2026-12-05');
    assert.equal(record.done_by, worker.userId);
    assert.deepEqual((await tasks(worker.token)).map(row => [row.id, row.due_date]), [['ks', '2026-12-13']]);

    const reopened = await stage(submitted, 'production');
    assert.deepEqual(await tasks(worker.token), []);
    await expectStatus(complete(reopened, 'ks', worker.token), 409);
    const finishedAgain = await stage(reopened, 'work_completed');
    assert.equal((await stage(reopened, 'work_completed')).version, finishedAgain.version);
    assert.deepEqual(finishedAgain.document_requirements, submitted.document_requirements);
    assert.deepEqual((await tasks(worker.token)).map(row => [row.id, row.due_date]), [['ks', '2026-12-13']]);
    const changed = await expectStatus(save(finishedAgain, [{ ...record, due_date: '2027-01-10' }, documentB]), 200);
    const [changedRecord] = changed.document_requirements;
    assert.equal(changedRecord.due_date, '2027-01-10');
    assert.deepEqual([changedRecord.done_at, changedRecord.done_by, changedRecord.done_due_date],
      ['2026-12-05T14:00:00.000Z', worker.userId, '2026-12-05']);
    assert.ok(changed.history.some(row => row.document_change?.before?.due_date === '2026-12-05' &&
      row.document_change.after?.due_date === '2027-01-10' && row.document_change.after?.done_due_date === '2026-12-05'));

    assert.deepEqual(changedRecord.signed_file, record.signed_file);
    await expectStatus(save(changed, [{ ...changedRecord, status: 'pending' }, documentB]), 409);
    await expectStatus(save(changed, [documentB]), 409);
    await expectStatus(save(changed, [{ ...changedRecord, title: 'Другой акт' }, documentB]), 409);
    await expectStatus(save(changed, [{ ...changedRecord, responsible_employee_id: null }, documentB]), 409);
    assert.deepEqual((await get(object.id)).document_requirements[0], changedRecord);
    await expectStatus(close(changed), 409);

    await expectStatus(complete(changed, 'ks', worker.token), 200);
    const closed = await expectStatus(close(await get(object.id)), 200);
    assert.ok(closed.closed_at);
    assert.deepEqual(await tasks(worker.token), []);
    assert.deepEqual(new Map((await tasks(worker.token, object.id)).map(row => [row.id, [row.can_submit, row.signed_file]])),
      new Map(closed.document_requirements.map(row => [row.id, [false, { name: row.signed_file.name }]])));
    await expectStatus(complete(closed, 'ks', worker.token), 409);
    assert.equal((await get(object.id)).version, closed.version);
  });
});
