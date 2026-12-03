const groupKey = row => [row.employee_id, row.object_id, row.catalog_item_id, row.unit].join(':');

function makeGroup(members, actual=0, unallocated=0) {
  const target = members.every(member => member.plan.planned_quantity !== null)
    ? members.reduce((sum, member) => sum + member.plan.planned_quantity, 0) : null;
  const group = {members,target,actual,unallocated,reachedAt:null};
  for (const member of members) member.group = group;
  return group;
}

function candidatesAt(matching, work, time) {
  const eligible = matching.filter(row => row.createdAt <= time && row.plan.created_work_date <= work.work_date);

  // When a new forecast opens after the previous target was met, it starts a new count.
  const latestStart = eligible.reduce((latest,row) => Math.max(latest,row.createdAt), -Infinity);
  const active = eligible.filter(row => row.group.reachedAt === null || row.group.reachedAt >= latestStart);
  const unfinished = active.filter(row => row.group.reachedAt === null &&
    (row.plan.planned_quantity === null || (row.actual ?? 0) < row.plan.planned_quantity));
  return unfinished.length ? unfinished : active;
}

function recordActual(candidates, quantity, time) {
  const groups = [...new Set(candidates.map(row => row.group))];
  let group = groups[0];
  if (groups.length > 1) {
    group = makeGroup(groups.flatMap(previous => previous.members),
      groups.reduce((sum,previous) => sum + previous.actual, 0),
      groups.reduce((sum,previous) => sum + previous.unallocated, 0));
  }
  if (candidates.length === 1) {
    const [row] = candidates;
    row.actual = (row.actual ?? 0) + quantity;
  } else {
    group.unallocated += quantity;
  }
  group.actual += quantity;
  if (group.reachedAt === null && group.target !== null && group.actual >= group.target) {
    // Work confirmed for one location cannot cover a shortfall at another.
    const uncovered = group.members.reduce((sum, row) =>
      sum + Math.max(0, row.plan.planned_quantity - (row.actual ?? 0)), 0);
    if (group.unallocated >= uncovered) group.reachedAt = time;
  }
}

// Rebuild from current submitted lines so a correction replaces the original quantity.
export function calculatePlanFacts(plans, reportedWork) {
  const rows = plans.map(plan => {
    const row = {plan,createdAt:Date.parse(plan.history[0]?.changed_at),actual:null};
    makeGroup([row]);
    return row;
  });
  const byKind = Map.groupBy(rows,row => groupKey(row.plan));
  const extra = new Map();

  for (const work of reportedWork) {
    const matching = byKind.get(groupKey(work)) ?? [];
    const time = Date.parse(work.submitted_at);
    const historicalLink = work.plan_item_id && matching.find(row => row.plan.id === work.plan_item_id);
    const candidates = historicalLink ? [historicalLink] : candidatesAt(matching,work,time);
    if (candidates.length) {
      recordActual(candidates,work.quantity,time);
    } else {
      const name = JSON.stringify([work.work_name, work.unit]);
      const part = extra.get(name) ?? {work_name:work.work_name,unit:work.unit,quantity:0};
      part.quantity += work.quantity;
      extra.set(name, part);
    }
  }

  for (const group of new Set(rows.map(row => row.group))) {
    if (group.unallocated === 0) continue;
    const summary = {plan_ids:group.members.map(row => row.plan.id),unit:group.members[0].plan.unit,
      planned_quantity:group.target,actual_quantity:group.actual,unallocated_quantity:group.unallocated};
    for (const row of group.members) row.plan.shared_progress = summary;
  }

  for (const {plan,actual} of rows) {
    plan.actual_quantity = actual ?? (plan.full_day_stop ? 0 : null);
    const comparable = plan.actual_quantity !== null && plan.planned_quantity !== null;
    plan.remaining_quantity = comparable ? Math.max(0, plan.planned_quantity - plan.actual_quantity) : null;
    plan.excess_quantity = comparable ? Math.max(0, plan.actual_quantity - plan.planned_quantity) : null;
    plan.finished = plan.remaining_quantity === 0;
    delete plan.full_day_stop;
    delete plan.created_work_date;
  }
  return [...extra.values()].sort((a,b) => a.work_name.localeCompare(b.work_name,'ru'));
}
