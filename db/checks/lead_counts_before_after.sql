-- READ-ONLY. Shows which Leads-tab, goal and memory numbers move when every screen starts using the
-- reporting rules (ADR 0010). Changes nothing. Works before or after 20261228000100_trust_fixes.sql.
-- "before" = the old Leads-tab rule; "after" = the rule the Weekly/Monthly reports already use.
with lead as (
  select c.name as client, c.business_timezone as tz, l.status::text as status, coalesce(l.job_value, 0) as value,
         l.received_at, s.counted, coalesce(p.spam_counts, false) as spam_counts,
         coalesce(p.close_rate_basis, 'leads') as basis, coalesce(p.appointment_rule, 'stage_or_field') as rule,
         p.reporting_starts_on as starts_on,
         case when p.month_boundary = 'utc' then 'UTC' else c.business_timezone end as count_tz,
         l.appointment_at is not null as appt_old, (l.appointment_at is not null or l.appointment_set_at is not null) as appt_new,
         l.status in ('booked', 'quoted', 'won') as reached
  from public.leads l join public.clients c on c.id = l.client_id
  join public.lead_sources s on s.id = l.lead_source_id
  left join public.client_playbook p on p.client_id = l.client_id
), flagged as (
  select *, (spam_counts or status <> 'spam') as in_before,
         (spam_counts or status <> 'spam') and counted
           and (starts_on is null or (received_at at time zone count_tz)::date >= starts_on) as in_after,
         reached or appt_old as a_before, appt_new or (rule <> 'field_only' and reached) as a_after
  from lead
), period as (
  select f.*, w.ord, w.label, w.b, w.a from flagged f cross join lateral (values
    (1, 'Last 30 days', received_at >= now() - interval '30 days', received_at >= now() - interval '30 days'),
    (2, 'Last 90 days', received_at >= now() - interval '90 days', received_at >= now() - interval '90 days'),
    (3, 'This month (goals)', date_trunc('month', received_at at time zone tz) = date_trunc('month', now() at time zone tz),
        date_trunc('month', received_at at time zone count_tz) = date_trunc('month', now() at time zone count_tz)),
    (4, 'This year (goals)', date_trunc('year', received_at at time zone tz) = date_trunc('year', now() at time zone tz),
        date_trunc('year', received_at at time zone count_tz) = date_trunc('year', now() at time zone count_tz))
  ) w(ord, label, b, a)
), totals as (
  select client, ord, label, min(basis) as basis,
         count(*) filter (where b and in_before) as l0, count(*) filter (where a and in_after) as l1,
         count(*) filter (where b and in_before and a_before) as a0, count(*) filter (where a and in_after and a_after) as a1,
         count(*) filter (where b and in_before and status = 'won') as w0, count(*) filter (where a and in_after and status = 'won') as w1,
         coalesce(sum(value) filter (where b and in_before and status = 'won'), 0) as r0,
         coalesce(sum(value) filter (where a and in_after and status = 'won'), 0) as r1
  from period group by client, ord, label
)
select client, label as period, m.metric, m.before, m.after, m.after - m.before as change
from totals t cross join lateral (values
  (1, 'Leads', l0::numeric, l1::numeric), (2, 'Appointments', a0, a1), (3, 'Jobs won', w0, w1), (4, 'Won revenue ($)', round(r0), round(r1)),
  (5, 'Close rate (%)', round(100.0 * w0 / nullif(case when basis = 'appointments' then a0 else l0 end, 0), 1),
      round(100.0 * w1 / nullif(case when basis = 'appointments' then a1 else l1 end, 0), 1))
) m(ord, metric, before, after)
order by client, t.ord, m.ord;
