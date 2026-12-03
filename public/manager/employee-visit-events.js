const stamp = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Vladivostok'});
export const fullDowntime = work => work?.problems?.some(problem => problem.full_day) === true;

export function problemList(problems,escapeHtml,editable=false) {
  if (!problems?.length) return '';
  return '<div class="ec-visit-problems">'+problems.map(problem => {
    const period = problem.full_day ? 'Всё посещение · Нулевая выработка' : problem.start_time+'–'+problem.end_time;
    const edit = editable ? ` <button type="button" data-edit-problem="${escapeHtml(problem.id)}">Изменить</button>` : '';
    return `<p><strong>${escapeHtml(period)}</strong><br>${escapeHtml(problem.reason)}${edit}</p>`;
  }).join('')+'</div>';
}

export function visitEventPanel(work,{escapeHtml,paused,pending}) {
  const practice = Boolean(work.practice_object_id || work.practice_report_id);
  if (!(work.visit_id || work.practice_object_id || work.practice_visit_id)) return '';
  const editable = Boolean(work.can_submit_report);
  const mark = (action,label,when,disabled=false) => when ? `<span>${label} · <time datetime="${escapeHtml(when)}">${stamp.format(new Date(when))}</time></span>` :
    `<button type="button" class="ec-secondary" data-visit-event="${action}" ${disabled ? 'disabled' : ''}>${label}</button>`;
  const problem = editable ? `<details class="ec-visit-problem"><summary class="ec-secondary">Указать проблему</summary>
    <form data-visit-problem>
      <label>Причина простоя<textarea name="reason" rows="2" maxlength="500" required></textarea></label>
      <label>Длительность<select name="duration"><option value="partial">Часть посещения</option><option value="full">Всё посещение</option></select></label>
      <div data-problem-interval><label>Начало<input type="time" name="start_time" required></label><label>Окончание<input type="time" name="end_time" required></label></div>
      <button type="submit" class="ec-secondary">Сохранить проблему</button>
    </form></details>` : '';
  return `<section class="ec-visit-events" aria-label="Отметки посещения">
    ${editable ? problemList(work.problems,escapeHtml,true) : ''}
    <div class="ec-visit-marks">${mark('finish','Закончил работу',work.finished_at)}${mark('depart','Убыл с объекта',work.departed_at,!practice && paused)}</div>
    ${problem}<div data-event-pending ${pending ? '' : 'hidden'}><p role="status">Сохранение отметки ещё не подтверждено.</p><button type="button" data-event-retry>Повторить сохранение</button></div>
    <p data-event-error role="alert"></p></section>`;
}

function locationForDeparture() {
  return new Promise((resolve,reject) => {
    if (!navigator.geolocation) return reject(new Error('Браузер не поддерживает геопозицию.'));
    navigator.geolocation.getCurrentPosition(position => {
      const {latitude,longitude,accuracy} = position.coords;
      resolve({latitude,longitude,accuracy});
    },() => reject(new Error('Не удалось получить геопозицию. Разрешите доступ к местоположению и повторите.')),
    {enableHighAccuracy:true,timeout:15000,maximumAge:0});
  });
}

export function bindVisitEvents(root,work,{storageKey,api,onSaved}) {
  const panel = root.querySelector('.ec-visit-events');
  if (!panel) return;
  const form = panel.querySelector('[data-visit-problem]');
  const feedback = panel.querySelector('[data-event-error]');
  const practice = work.practice_object_id || work.practice_report_id;
  const path = work.practice_report_id ? 'practice-reports/'+work.practice_report_id :
    work.practice_object_id ? 'practice-sites/'+work.practice_object_id : 'visits/'+work.visit_id;
  const controls = [...panel.querySelectorAll('button, textarea, input, select')].filter(control => !control.disabled);
  const submit = root.querySelector('.submit-report');
  const retry = panel.querySelector('[data-event-retry]');
  let busy = false;
  function syncPending() {
    const pending = Boolean(sessionStorage.getItem(storageKey));
    panel.querySelector('[data-event-pending]').hidden = !pending;
    controls.forEach(control => { control.disabled = busy || (pending && control !== retry); });
    if (form && !pending && !busy) syncInterval();
    if (submit) submit.disabled = busy || pending;
  }
  async function save(action,data={}) {
    if (busy) return;
    busy = true;
    syncPending();
    feedback.textContent = '';
    try {
      let command = JSON.parse(sessionStorage.getItem(storageKey));
      if (!command) {
        const geo = action === 'depart' && !practice ? await locationForDeparture() : {};
        if (!panel.isConnected) return;
        const target = work.practice_visit_id ? {practice_visit_id:work.practice_visit_id} : {};
        command = {action,body:{...data,...geo,...target,command_id:crypto.randomUUID()}};
        sessionStorage.setItem(storageKey,JSON.stringify(command));
      }
      const result = await api('/api/employee/'+path+'/'+command.action,command.body);
      sessionStorage.removeItem(storageKey);
      if (panel.isConnected) onSaved(result);
    } catch (error) {
      if (error.status >= 400 && error.status < 500 && ![408,429].includes(error.status)) sessionStorage.removeItem(storageKey);
      if (panel.isConnected) feedback.textContent = error.message;
    } finally {
      busy = false;
      if (panel.isConnected) syncPending();
    }
  }
  panel.querySelectorAll('[data-visit-event]').forEach(button => {
    button.onclick = () => save(button.dataset.visitEvent);
  });
  retry.addEventListener('click',() => save());
  const duration = form?.elements.duration;
  const interval = form?.querySelector('[data-problem-interval]');
  function syncInterval() {
    interval.hidden = duration.value === 'full';
    interval.querySelectorAll('input').forEach(input => { input.disabled = interval.hidden; });
  }
  syncPending();
  if (!form) return;
  duration.onchange = syncInterval;
  panel.querySelectorAll('[data-edit-problem]').forEach(button => {
    button.onclick = () => {
      const problem = work.problems.find(row => row.id === button.dataset.editProblem);
      form.dataset.problemId = problem.id;
      form.elements.reason.value = problem.reason;
      duration.value = problem.full_day ? 'full' : 'partial';
      form.elements.start_time.value = problem.start_time || '';
      form.elements.end_time.value = problem.end_time || '';
      syncInterval();
      form.closest('details').open = true;
      form.elements.reason.focus();
    };
  });
  form.onsubmit = event => {
    event.preventDefault();
    const data = {reason:form.elements.reason.value,full_day:duration.value === 'full'};
    if (form.dataset.problemId) data.problem_id = form.dataset.problemId;
    if (!data.full_day) Object.assign(data,{start_time:form.elements.start_time.value,end_time:form.elements.end_time.value});
    void save('problem',data);
  };
}
