-- Performance Optimization Pass: Additive covering indexes & RLS-enforcing (SECURITY INVOKER) dashboard aggregation RPCs.
-- Zero destructive DDL; zero bypass of Supabase RLS policies.

-- ---------- 1. Additive covering / composite indexes ----------
create index if not exists feedback_time_store_idx
  on public.feedback("timestamp" desc, store_id)
  where store_id is not null;

create index if not exists incidents_region_obs_idx
  on public.incidents(region, last_observed_at desc, first_detected_at);

create index if not exists incidents_status_obs_idx
  on public.incidents(status, last_observed_at desc);

create index if not exists actions_open_incident_due_idx
  on public.actions(incident_id, due_date)
  where status <> 'resolved';

create index if not exists notifications_emerg_created_idx
  on public.notifications(created_at desc)
  where emergency = true;

-- ---------- 2. RLS-enforcing Feedback Time-Series & Region Aggregate RPC ----------
create or replace function public.get_dashboard_feedback_aggregates(
  p_prev_from timestamptz,
  p_from timestamptz,
  p_to timestamptz,
  p_region text default null,
  p_store_code text default null
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with scoped as (
    select f."timestamp" as ts, s.region
    from public.feedback f
    join public.stores s on s.id = f.store_id
    where f."timestamp" >= p_prev_from
      and f."timestamp" <= p_to
      and (nullif(btrim(coalesce(p_region, '')), '') is null or s.region = p_region)
      and (nullif(btrim(coalesce(p_store_code, '')), '') is null or s.store_code = p_store_code)
  ),
  bounds as (
    select
      coalesce(count(*) filter (where ts >= p_from and ts <= p_to), 0)::int as in_window_count,
      coalesce(count(*) filter (where ts >= p_prev_from and ts < p_from), 0)::int as previous_count,
      min(ts) as min_ts
    from scoped
  ),
  by_day as (
    select
      to_char(ts at time zone 'UTC', 'YYYY-MM-DD') as day,
      count(*)::int as count
    from scoped
    where ts >= p_from and ts <= p_to
    group by 1
    order by 1
  ),
  by_region as (
    select
      region,
      count(*)::int as count
    from scoped
    where ts >= p_from and ts <= p_to
    group by 1
    order by 1
  )
  select jsonb_build_object(
    'in_window_count', (select in_window_count from bounds),
    'previous_count', (select previous_count from bounds),
    'min_ts', (select min_ts from bounds),
    'by_day', coalesce((select jsonb_agg(jsonb_build_object('day', day, 'count', count)) from by_day), '[]'::jsonb),
    'by_region', coalesce((select jsonb_agg(jsonb_build_object('region', region, 'count', count)) from by_region), '[]'::jsonb)
  );
$$;

revoke all on function public.get_dashboard_feedback_aggregates(timestamptz, timestamptz, timestamptz, text, text) from public, anon;
grant execute on function public.get_dashboard_feedback_aggregates(timestamptz, timestamptz, timestamptz, text, text) to authenticated, service_role;

-- ---------- 3. RLS-enforcing Full Dashboard Summary RPC (feedback + incidents + stores) ----------
create or replace function public.get_dashboard_summary(
  p_prev_from timestamptz,
  p_from timestamptz,
  p_to timestamptz,
  p_region text default null,
  p_store_code text default null
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with fb_agg as (
    select public.get_dashboard_feedback_aggregates(p_prev_from, p_from, p_to, p_region, p_store_code) as data
  ),
  scoped_stores as (
    select id, store_code, store_name, region
    from public.stores s
    where (nullif(btrim(coalesce(p_region, '')), '') is null or s.region = p_region)
      and (nullif(btrim(coalesce(p_store_code, '')), '') is null or s.store_code = p_store_code)
  ),
  scoped_incidents as (
    select
      i.id,
      i.status::text as status,
      i.severity::text as severity,
      i.department::text as department,
      i.store_id,
      i.region,
      i.is_signal
    from public.incidents i
    join public.stores s on s.id = i.store_id
    where i.first_detected_at <= p_to
      and i.last_observed_at >= p_from
      and (nullif(btrim(coalesce(p_region, '')), '') is null or i.region = p_region)
      and (nullif(btrim(coalesce(p_store_code, '')), '') is null or s.store_code = p_store_code)
  ),
  active_incidents as (
    select *
    from scoped_incidents
    where status in ('new', 'acknowledged', 'investigating', 'escalated')
  ),
  sev_counts as (
    select severity as name, count(*)::int as value
    from scoped_incidents
    group by 1
  ),
  dept_counts as (
    select department as name, count(*)::int as value
    from active_incidents
    group by 1
    order by 2 desc, 1
  ),
  store_health as (
    select
      count(distinct st.id)::int as total,
      count(distinct case when ai.severity = 'critical' then st.id end)::int as critical,
      count(distinct case when ai.id is not null and ai.severity <> 'critical' then st.id end)::int as attention
    from scoped_stores st
    left join active_incidents ai on ai.store_id = st.id
  )
  select jsonb_build_object(
    'feedback', (select data from fb_agg),
    'incidents', jsonb_build_object(
      'active', (select count(*)::int from active_incidents),
      'resolved', (select count(*)::int from scoped_incidents where status = 'resolved'),
      'by_severity', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'value', value)) from sev_counts), '[]'::jsonb),
      'by_department', coalesce((select jsonb_agg(jsonb_build_object('name', name, 'value', value)) from dept_counts), '[]'::jsonb)
    ),
    'store_health', (
      select jsonb_build_object(
        'total', total,
        'critical', critical,
        'attention', attention,
        'healthy', greatest(0, total - critical - attention)
      )
      from store_health
    )
  );
$$;

revoke all on function public.get_dashboard_summary(timestamptz, timestamptz, timestamptz, text, text) from public, anon;
grant execute on function public.get_dashboard_summary(timestamptz, timestamptz, timestamptz, text, text) to authenticated, service_role;
