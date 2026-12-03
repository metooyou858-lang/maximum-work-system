const esc = value=>String(value??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const when = new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Vladivostok'});
function revisionHistory(revision) {
  const rows = revision?.history || [];
  if(!rows.length) return '';
  const items=rows.map(r=>`<li><strong>${r.action==='returned'?'Возвращён на исправление':'Исправление сдано'}</strong><p>${esc(r.author_name)} · ${esc(when.format(new Date(r.recorded_at)))}</p>${r.reason?`<p>${esc(r.reason)}</p>`:''}${r.before_item?`<p>${esc(r.before_item.work_name)} · ${esc(r.before_item.quantity)} → ${esc(r.after_item.quantity)} шт.</p>`:''}</li>`).join('');
  return `<details class="wp-compose"><summary>История исправлений · ${rows.length}</summary><ul>${items}</ul></details>`;
}
function employeeRevision(assignment,href) {
  const rev=assignment.revision;
  if(!rev) return '';
  const all=[...(assignment.report_items||[]),...(assignment.additions||[]).flatMap(a=>a.report_items||[])];
  const actions=all.map((r,i)=>`<a class="ec-secondary" href="${esc(href)}?correct=${esc(r.id||i+1)}">Исправить · ${esc(r.work_name)} · ${esc(r.quantity)} шт.</a>`).join('');
  return (rev.action==='returned'?`<section class="wp-entry"><h3>Отчёт возвращён</h3><p>${esc(rev.history.at(-1).reason)}</p>${actions}</section>`:'')+revisionHistory(rev);
}
function returnControl(row) {
  if(row.revision?.action==='returned')return '<p>Ожидает исправления сотрудником</p>';
  return `<details class="wp-compose"><summary>Вернуть на исправление</summary><form data-return-report="${esc(row.report_id)}" data-version="${esc(row.revision?.version||0)}" data-practice="${row.practice?'true':'false'}"><label>Причина возврата<textarea name="reason" required maxlength="500" rows="2"></textarea></label><button>Вернуть сотруднику</button><p role="status"></p></form></details>`;
}
function bindReturns(body,{api,reload}) {
  for(const f of body.querySelectorAll('[data-return-report]')){
    let reason='',command='';
    f.onsubmit=async e=>{
      e.preventDefault();
      const value=f.elements.reason.value.trim();
      if(!value){f.querySelector('[role=status]').textContent='Укажите причину возврата.';return;}
      if(value!==reason){reason=value;command=crypto.randomUUID();}
      const button=f.querySelector('button');button.disabled=true;
      try {await api('/api/manager/'+(f.dataset.practice==='true'?'practice-reports/':'reports/')+f.dataset.returnReport+'/return',{command_id:command,version:Number(f.dataset.version),reason});if(body.isConnected)await reload();}
      catch(err){f.querySelector('[role=status]').textContent=err.message;button.disabled=false;}
    };
  }
}
function correctionSeed(row) {
  return {...row,...row.work_details,work_height_m:row.work_height_mm==null?'':Number(row.work_height_mm)/1000,location_details_open:Boolean(row.location_part_type)};
}
export {revisionHistory,returnControl,bindReturns,employeeRevision,correctionSeed};
