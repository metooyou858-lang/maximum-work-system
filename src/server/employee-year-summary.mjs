import { todaySql } from './work-reports.mjs';

const densityTonnesPerM3 = 2.5;
const localYear = new Intl.DateTimeFormat('en', {year:'numeric',timeZone:'Asia/Vladivostok'});

export async function readEmployeeYearSummary(db, employeeId, params) {
  const currentYear = Number(localYear.format(new Date()));
  const rawYear = params.get('year') ?? String(currentYear);
  const year = Number(rawYear);
  if (params.size > 1 || [...params.keys()].some(key => key !== 'year') ||
      !/^\d{4}$/.test(rawYear) || year < 1 || year > currentYear) {
    throw Object.assign(new Error('Укажите календарный год не позже текущего.'), {status:400});
  }
  const rows = await db.prepare(`
    WITH settings AS (
      SELECT ?::bigint AS employee_id, make_date(?,1,1) AS first_day, make_date(?,12,31) AS last_day, ${todaySql} AS today
    ), visits AS (
      SELECT v.id,v.work_date,v.object_id,(v.problems @> '[{"full_day":true}]'::jsonb) AS full_downtime FROM work_day_arrivals v,settings s
      WHERE v.employee_id=s.employee_id AND v.work_date<=s.today
    ), reports AS (
      SELECT r.id,v.work_date,v.full_downtime FROM visits v JOIN work_day_reports r ON r.visit_id=v.id
      UNION ALL
      SELECT r.id,r.work_date,false FROM work_day_reports r JOIN work_day_assignments a ON a.id=r.assignment_id,settings s
      WHERE r.visit_id IS NULL AND a.employee_id=s.employee_id AND r.work_date<=s.today
    ), year_reports AS (
      SELECT r.* FROM reports r,settings s WHERE r.work_date BETWEEN s.first_day AND s.last_day
    ), report_parts AS (
      SELECT r.id AS report_id,r.work_date,r.full_downtime,NULL::bigint AS addition_id FROM year_reports r
      UNION ALL
      SELECT r.id,r.work_date,false,a.id FROM year_reports r JOIN work_report_additions a ON a.report_id=r.id
    ), events AS (
      SELECT extract(month FROM v.work_date)::int AS month,v.work_date AS attended,v.object_id,
        NULL::bigint AS report_id,false AS full_downtime,NULL::float8 AS volume_m3
      FROM visits v,settings s WHERE v.work_date BETWEEN s.first_day AND s.last_day
      UNION ALL
      SELECT extract(month FROM p.work_date)::int,NULL,NULL,p.report_id,p.full_downtime,
        CASE WHEN i.thickness_mm>0 AND i.quantity>0 THEN
          CASE WHEN i.shape='round' AND i.diameter_mm>0 THEN pi()*i.diameter_mm*i.diameter_mm/4
                 * COALESCE((i.work_details->>'depth_mm')::int,i.thickness_mm)
               WHEN i.shape='rectangular' AND catalog.code<>'nonstandard_opening' AND i.width_mm>0 AND i.height_mm>0 THEN
                 (i.width_mm::float8*i.height_mm-COALESCE((i.work_details->>'initial_width_mm')::int
                 * (i.work_details->>'initial_height_mm')::int,0))*i.thickness_mm
          END * i.quantity / 1e9 END
      FROM report_parts p LEFT JOIN work_report_items i ON i.report_id=p.report_id AND i.addition_id IS NOT DISTINCT FROM p.addition_id
      LEFT JOIN work_catalog_items catalog ON catalog.id=i.catalog_item_id
    ), totals AS (
      SELECT month,count(DISTINCT attended)::int AS shift_count,count(DISTINCT object_id)::int AS object_count,
        count(DISTINCT report_id)::int AS report_count,count(volume_m3)::int AS measured_items,
        count(DISTINCT report_id) FILTER (WHERE volume_m3 IS NULL AND NOT full_downtime)::int AS partial_reports,
        sum(volume_m3) AS volume_m3
      FROM events GROUP BY GROUPING SETS ((month),())
    )
    SELECT totals.*,ARRAY(
      SELECT extract(year FROM today)::int AS y FROM settings
      UNION SELECT extract(year FROM work_date)::int FROM visits
      UNION SELECT extract(year FROM work_date)::int FROM reports ORDER BY y DESC
    ) AS available_years FROM totals ORDER BY month NULLS FIRST`).all(employeeId,year,year);
  const summarize = row => {
    // Explicit downtime establishes zero only when no unmeasured work also needs accounting.
    const volume = row.volume_m3 ?? (row.partial_reports ? null : 0);
    return {
      shift_count:row.shift_count, object_count:row.object_count, report_count:row.report_count,
      measured_items:row.measured_items, partial_reports:row.partial_reports, volume_m3:volume,
      estimated_tonnes:volume === null ? null : volume*densityTonnesPerM3,
    };
  };
  const [annual,...monthly] = rows;
  return {
    year, available_years:annual.available_years, density_t_m3:densityTonnesPerM3, ...summarize(annual),
    months:monthly.map(row => ({month:row.month,...summarize(row)})),
  };
}
