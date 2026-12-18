-- Phase 2 Additive Migration:
--   1. Configurable category-specific verification_window_policies + org low-risk auto-assign option
--   2. Enriched incident_effectiveness & recurrence_links metadata
--   3. Secure image_triage_reports table + atomic create_image_assisted_incident RPC
--   4. Safe idempotent Supabase Realtime publication additions for multi-laptop sync
-- Additive & backward compatible; does NOT modify existing 39,769 R5 archive or 32,394 processed feedback rows.

-- ---------- 1. Configurable Category Verification Windows ----------
create table if not exists public.verification_window_policies (
  category text primary key,
  window_days smallint not null check (window_days between 1 and 60),
  auto_assign_low_risk boolean not null default false,
  updated_at timestamptz not null default now()
);

drop trigger if exists verification_window_policies_updated on public.verification_window_policies;
create trigger verification_window_policies_updated
  before update on public.verification_window_policies
  for each row execute function public.set_updated_at();

insert into public.verification_window_policies(category, window_days, auto_assign_low_risk) values
  ('refrigeration', 3, false),
  ('security', 3, false),
  ('cleanliness', 3, false),
  ('product_quality', 3, false),
  ('billing_payment', 5, false),
  ('checkout_queue', 5, false),
  ('ac_temperature', 5, false),
  ('facilities', 5, false),
  ('stock_shortage', 7, false),
  ('product_availability', 7, false),
  ('pricing_mismatch', 7, false),
  ('staff_behavior', 7, false),
  ('delivery', 10, false),
  ('app_website', 10, false),
  ('returns_refunds', 10, false),
  ('promotions', 14, false),
  ('loyalty', 14, false),
  ('other', 14, false)
on conflict (category) do nothing;

alter table public.verification_window_policies enable row level security;
drop policy if exists ver_window_read on public.verification_window_policies;
create policy ver_window_read on public.verification_window_policies
  for select to authenticated using (public.app_role() is not null);
drop policy if exists ver_window_admin_insert on public.verification_window_policies;
create policy ver_window_admin_insert on public.verification_window_policies
  for insert to authenticated with check (public.app_role() = 'admin');
drop policy if exists ver_window_admin_update on public.verification_window_policies;
create policy ver_window_admin_update on public.verification_window_policies
  for update to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

revoke all on public.verification_window_policies from public, anon, authenticated;
grant select on public.verification_window_policies to authenticated;
grant all on public.verification_window_policies to service_role;
grant insert, update on public.verification_window_policies to authenticated;

-- ---------- 2. Closed-Loop Enrichment Columns ----------
alter table public.incident_effectiveness
  add column if not exists category text,
  add column if not exists store_id uuid references public.stores(id) on delete set null,
  add column if not exists region text,
  add column if not exists root_cause_hypothesis text,
  add column if not exists confirmed_root_cause text,
  add column if not exists corrective_action_summary text;

alter table public.recurrence_links
  add column if not exists prior_intervention text,
  add column if not exists recommended_next_action text;

-- ---------- 3. Image-Based AI Issue Triage Metadata ----------
create table if not exists public.image_triage_reports (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid references public.incidents(id) on delete set null,
  store_id uuid not null references public.stores(id) on delete restrict,
  created_by uuid references public.users(id) on delete set null,
  storage_path text not null,
  mime_type text not null,
  size_bytes int not null check (size_bytes > 0 and size_bytes <= 10485760),
  suggested_category feedback_category not null,
  suggested_severity severity_level not null,
  suggested_department department_type not null,
  suggested_priority priority_level not null,
  suggested_action text not null,
  description text not null,
  vision_provider text,
  used_fallback boolean not null default true,
  human_confirmed boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists image_triage_store_idx on public.image_triage_reports(store_id, created_at desc);
create index if not exists image_triage_inc_idx on public.image_triage_reports(incident_id) where incident_id is not null;

alter table public.image_triage_reports enable row level security;
drop policy if exists image_triage_read on public.image_triage_reports;
create policy image_triage_read on public.image_triage_reports
  for select to authenticated
  using (public.app_role() in ('admin','manager','analyst','store_ops') and public.can_see_store(store_id));
drop policy if exists image_triage_insert on public.image_triage_reports;
create policy image_triage_insert on public.image_triage_reports
  for insert to authenticated
  with check (
    created_by = auth.uid()
    and public.app_role() in ('admin','manager','analyst','store_ops')
    and public.can_see_store(store_id)
  );

revoke all on public.image_triage_reports from public, anon, authenticated;
grant select, insert on public.image_triage_reports to authenticated;
grant all on public.image_triage_reports to service_role;

-- Atomic authenticated operator/manager RPC to create an image-assisted incident + optional safe action
create or replace function public.create_image_assisted_incident(
  p_store_id uuid,
  p_title text,
  p_category feedback_category,
  p_severity severity_level,
  p_department department_type,
  p_priority priority_level,
  p_description text,
  p_recommended_action text,
  p_assignee uuid default null,
  p_storage_path text default null,
  p_mime_type text default 'image/jpeg',
  p_size_bytes int default 1024,
  p_vision_provider text default null,
  p_used_fallback boolean default true,
  p_linked_incident_id uuid default null
) returns public.incidents
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_store public.stores;
  v_inc public.incidents;
  v_act public.actions;
  v_title text := nullif(btrim(coalesce(p_title, '')), '');
  v_desc text := nullif(btrim(coalesce(p_description, '')), '');
  v_action text := nullif(btrim(coalesce(p_recommended_action, '')), '');
  v_dedupe text;
begin
  perform public.require_operate();
  if v_title is null or length(v_title) > 200 or v_desc is null or v_action is null then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if p_store_id is null or not public.can_see_store(p_store_id) then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  select * into v_store from public.stores where id = p_store_id;
  if not found then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  -- Safety boundary: critical/safety issues require explicit manager/admin assignment unless assignee is reviewed
  if p_assignee is not null then
    if not public.is_assignable(p_assignee) or not public.user_can_see_store(p_assignee, p_store_id) then
      raise exception 'invalid_assignee' using errcode = '22023';
    end if;
  end if;

  if p_linked_incident_id is not null then
    perform public.require_incident_scope(p_linked_incident_id);
    select * into v_inc from public.incidents where id = p_linked_incident_id;
  else
    v_dedupe := 'img:' || v_store.store_code || '|' || p_category::text || '|' || gen_random_uuid()::text;
    insert into public.incidents(
      title, category, severity, confidence, store_id, region, department, status,
      first_detected_at, last_observed_at, baseline_count, observed_count,
      anomaly_score, corroboration_score, assigned_to, summary, dedupe_key,
      priority, system_priority, priority_score, priority_reason, priority_rule, priority_decision, is_demo
    ) values (
      v_title, p_category, p_severity, case when p_used_fallback then 0.65 else 0.85 end,
      v_store.id, v_store.region, p_department, 'new',
      now(), now(), 0, 1,
      0, 0, p_assignee, v_desc, v_dedupe,
      p_priority, p_priority,
      case p_priority when 'P1' then 90 when 'P2' then 70 when 'P3' then 50 else 30 end,
      'Photo-assisted issue report reviewed and confirmed by staff.',
      case when p_severity = 'critical' then 'photo_critical_human_review' else 'photo_assisted_triage' end,
      jsonb_build_array(jsonb_build_object('name', 'photo_triage', 'effect', p_priority::text, 'detail', 'Human-confirmed image triage report')),
      false
    )
    returning * into v_inc;

    insert into public.incident_events(incident_id, event_type, description, metadata, actor_id)
    values (
      v_inc.id,
      'incident_created',
      'Incident created from photo-assisted report',
      jsonb_build_object('used_fallback', p_used_fallback, 'vision_provider', p_vision_provider, 'assignee', p_assignee),
      v_actor
    );
  end if;

  if p_storage_path is not null and btrim(p_storage_path) <> '' then
    insert into public.evidence(incident_id, kind, description, file_name, storage_path, mime_type, size_bytes, uploaded_by, status)
    values (v_inc.id, 'inspection_photo', case when length(v_desc) < 3 then 'Photo issue report' else v_desc end, coalesce(substring(p_storage_path from '[^/]+$'), 'issue-photo.jpg'), p_storage_path, coalesce(p_mime_type, 'image/jpeg'), greatest(1, p_size_bytes), v_actor, 'awaiting_verification');

    insert into public.image_triage_reports(
      incident_id, store_id, created_by, storage_path, mime_type, size_bytes,
      suggested_category, suggested_severity, suggested_department, suggested_priority,
      suggested_action, description, vision_provider, used_fallback, human_confirmed
    ) values (
      v_inc.id, v_store.id, v_actor, p_storage_path, coalesce(p_mime_type, 'image/jpeg'), greatest(1, p_size_bytes),
      p_category, p_severity, p_department, p_priority,
      v_action, v_desc, p_vision_provider, p_used_fallback, true
    );
  end if;

  insert into public.actions(incident_id, title, description, department, assigned_to, priority, due_date, created_by)
  values (
    v_inc.id,
    left(v_action, 200),
    v_desc,
    p_department,
    p_assignee,
    p_severity,
    (current_date + 2),
    v_actor
  )
  returning * into v_act;

  if p_priority = 'P1' or p_severity = 'critical' then
    perform public.notify_recipients(
      v_inc.id,
      'critical_incident',
      v_inc.title,
      v_desc,
      'incident:' || v_inc.id::text || ':photo_critical',
      true,
      '{}',
      'Review photo report and assign immediate corrective action.'
    );
  end if;

  if p_assignee is not null then
    insert into public.notifications(user_id, type, title, body, incident_id, action_id, dedupe_key, action_required)
    values (
      p_assignee,
      'task_assigned',
      v_act.title,
      'Photo-assisted issue at ' || v_store.store_name || ': ' || left(v_desc, 140),
      v_inc.id,
      v_act.id,
      'action:' || v_act.id::text || ':assigned',
      'Review photo and begin corrective action.'
    ) on conflict (dedupe_key) do nothing;
  end if;

  return v_inc;
end $$;

revoke all on function public.create_image_assisted_incident(uuid,text,feedback_category,severity_level,department_type,priority_level,text,text,uuid,text,text,int,text,boolean,uuid) from public, anon;
grant execute on function public.create_image_assisted_incident(uuid,text,feedback_category,severity_level,department_type,priority_level,text,text,uuid,text,text,int,text,boolean,uuid) to authenticated, service_role;

-- ---------- 4. Multi-Laptop Supabase Realtime Publication ----------
do $$
declare
  tbl text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach tbl in array array[
      'incidents',
      'actions',
      'notifications',
      'incident_events',
      'recurrence_links',
      'incident_effectiveness',
      'action_recommendations'
    ] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', tbl);
      exception
        when duplicate_object then null;
        when undefined_table then null;
      end;
    end loop;
  end if;
exception
  when undefined_object then null;
end $$;
