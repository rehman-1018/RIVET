-- Stage 10 (Phase 3B-2A Proposal — Prepared Only, NOT Applied to Supabase):
-- Closed-Loop Retail Intelligence foundation:
--   1. incident_effectiveness (observational pre/post resolution metrics; never claims sole causality)
--   2. recurrence_links (candidate match to prior resolved incident; requires explicit manager confirmation)
--   3. cross_store_clusters & cross_store_cluster_members (privacy-safe multi-branch pattern linkage)
--   4. action_recommendations (evidence-backed vs. rule_playbook provenance; requires human approval)
--   5. Supporting partial/composite indexes & audited SECURITY DEFINER RPCs
-- Additive & idempotent; compatible with all Stage 1-9 migrations and local PGlite validation.

-- ---------- 1. Extend audit & notification vocabularies (preserving all Stage 1-9 values) ----------
alter table public.incident_events drop constraint if exists incident_events_event_type_check;
alter table public.incident_events add constraint incident_events_event_type_check check (event_type in (
  'feedback_received','incident_created','signal_detected','alert_generated','severity_changed','status_changed',
  'owner_assigned','action_started','note_added','signal_feedback','resolved',
  'priority_changed','task_acknowledged','work_started','help_requested','evidence_submitted','evidence_approved',
  'evidence_rejected','more_evidence_requested','verification_requested','exception_recorded','reopened','alert_acknowledged',
  'recurrence_confirmed','recurrence_dismissed','recommendation_approved','recommendation_rejected'
));

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved',
  'priority_escalated','evidence_submitted','verification_required','incident_reopened','help_requested','evidence_rejected',
  'account_registration','account_approved','account_rejected','role_changed',
  'workload_assigned','workload_failed','ai_recommendation','due_date_changed','manager_comment',
  'recurrence_detected','action_recommended'
));

-- ---------- 2. Resolution Effectiveness Intelligence ----------
create table if not exists public.incident_effectiveness (
  incident_id uuid primary key references public.incidents(id) on delete cascade,
  window_days smallint not null default 7 check (window_days between 3 and 30),
  status text not null check (status in ('observed_improvement','no_significant_change','possible_relapse','insufficient_data')),
  confidence text not null check (confidence in ('strong','moderate','limited','none')),
  summary text not null,
  pre_start_at timestamptz,
  resolved_at timestamptz,
  post_end_at timestamptz,
  observed_pre_days numeric(6,2) not null default 0 check (observed_pre_days >= 0),
  observed_post_days numeric(6,2) not null default 0 check (observed_post_days >= 0),
  before_count int not null default 0 check (before_count >= 0),
  after_count int not null default 0 check (after_count >= 0),
  before_daily_rate numeric(8,2),
  after_daily_rate numeric(8,2),
  relative_change_pct numeric(8,2),
  store_post_activity_count int not null default 0 check (store_post_activity_count >= 0),
  linked_action_count int not null default 0 check (linked_action_count >= 0),
  manager_verified boolean not null default false,
  used_exception boolean not null default false,
  supporting_feedback_ids uuid[] not null default '{}'::uuid[],
  limitations jsonb not null default '[]'::jsonb,
  causal_claim_made boolean not null default false check (causal_claim_made = false),
  is_demo boolean not null default false,
  evaluated_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists inc_eff_status_eval_idx on public.incident_effectiveness(status, evaluated_at desc);
drop trigger if exists inc_eff_updated on public.incident_effectiveness;
create trigger inc_eff_updated before update on public.incident_effectiveness for each row execute function public.set_updated_at();

-- ---------- 3. Recurrence Detection Links ----------
create table if not exists public.recurrence_links (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  prior_incident_id uuid not null references public.incidents(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  category feedback_category not null,
  prior_department department_type,
  prior_resolved_at timestamptz not null,
  days_since_resolution numeric(8,2) not null check (days_since_resolution >= 0),
  score numeric(4,3) not null check (score between 0 and 1),
  confidence text not null check (confidence in ('strong','moderate','limited')),
  text_similarity numeric(4,3) not null default 0 check (text_similarity between 0 and 1),
  shared_terms text[] not null default '{}'::text[],
  match_reasons jsonb not null default '[]'::jsonb,
  explanation text not null,
  review_status text not null default 'pending' check (review_status in ('pending','confirmed','dismissed')),
  reopened_prior boolean not null default false,
  reviewed_by uuid references public.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (incident_id <> prior_incident_id),
  unique (incident_id, prior_incident_id)
);
create index if not exists rec_links_inc_status_idx on public.recurrence_links(incident_id, review_status, score desc);
create index if not exists rec_links_prior_idx on public.recurrence_links(prior_incident_id);
drop trigger if exists rec_links_updated on public.recurrence_links;
create trigger rec_links_updated before update on public.recurrence_links for each row execute function public.set_updated_at();

-- ---------- 4. Cross-Store Root Cause Clusters (Privacy-Separated Header + Scoped Members) ----------
create table if not exists public.cross_store_clusters (
  id uuid primary key default gen_random_uuid(),
  cluster_key text not null unique,
  category feedback_category not null,
  department department_type not null,
  store_count int not null check (store_count >= 2),
  window_start_at timestamptz not null,
  window_end_at timestamptz not null,
  avg_text_similarity numeric(4,3) not null default 0 check (avg_text_similarity between 0 and 1),
  shared_terms text[] not null default '{}'::text[],
  available_metadata_matches jsonb not null default '[]'::jsonb,
  channels_observed text[] not null default '{}'::text[],
  confidence text not null check (confidence in ('strong','moderate','limited')),
  possible_shared_causes jsonb not null default '[]'::jsonb,
  limitations jsonb not null default '[]'::jsonb,
  status text not null default 'active' check (status in ('active','resolved','dismissed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (window_end_at >= window_start_at)
);
create index if not exists cross_store_cat_status_idx on public.cross_store_clusters(category, status, window_end_at desc);
drop trigger if exists cross_store_clusters_updated on public.cross_store_clusters;
create trigger cross_store_clusters_updated before update on public.cross_store_clusters for each row execute function public.set_updated_at();

create table if not exists public.cross_store_cluster_members (
  cluster_id uuid not null references public.cross_store_clusters(id) on delete cascade,
  incident_id uuid not null references public.incidents(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (cluster_id, incident_id)
);
create index if not exists cross_store_members_inc_idx on public.cross_store_cluster_members(incident_id);

-- ---------- 5. Evidence-Based Corrective Action Recommendations ----------
create table if not exists public.action_recommendations (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  recommendation_key text not null,
  source_type text not null check (source_type in ('evidence_backed','rule_playbook')),
  title text not null check (length(btrim(title)) between 1 and 200),
  description text not null check (length(btrim(description)) between 1 and 4000),
  department department_type not null,
  priority severity_level not null default 'medium',
  why_suggested text not null,
  support_count int not null default 0 check (support_count >= 0),
  verified_count int not null default 0 check (verified_count >= 0),
  non_recurrence_count int not null default 0 check (non_recurrence_count >= 0),
  effective_count int not null default 0 check (effective_count >= 0),
  median_resolution_hours numeric(8,2) check (median_resolution_hours is null or median_resolution_hours >= 0),
  evidence_incident_ids uuid[] not null default '{}'::uuid[],
  score numeric(8,2) not null default 0,
  limitations jsonb not null default '[]'::jsonb,
  status text not null default 'pending' check (status in ('pending','approved','rejected','superseded')),
  decided_by uuid references public.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  created_action_id uuid references public.actions(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (verified_count <= support_count and non_recurrence_count <= support_count and effective_count <= support_count),
  check (source_type = 'rule_playbook' or support_count >= 1)
);
create unique index if not exists action_recs_pending_uniq
  on public.action_recommendations(incident_id, recommendation_key)
  where status = 'pending';
create index if not exists action_recs_inc_status_idx on public.action_recommendations(incident_id, status, score desc);
drop trigger if exists action_recs_updated on public.action_recommendations;
create trigger action_recs_updated before update on public.action_recommendations for each row execute function public.set_updated_at();

-- ---------- 6. Supporting Performance Indexes on Existing Tables ----------
-- Accelerates Effectiveness pre/post windows, Recurrence lookups, and Operational Risk Watch category scans
create index if not exists feedback_store_cat_time_idx
  on public.feedback(store_id, category, "timestamp" desc)
  where duplicate_of is null;
create index if not exists incidents_store_cat_resolved_idx
  on public.incidents(store_id, category, resolved_at desc)
  where status = 'resolved';
create index if not exists incidents_cat_status_obs_idx
  on public.incidents(category, status, last_observed_at desc);

-- ---------- 7. Row Level Security & Least-Privilege Grants ----------
alter table public.incident_effectiveness enable row level security;
alter table public.recurrence_links enable row level security;
alter table public.cross_store_clusters enable row level security;
alter table public.cross_store_cluster_members enable row level security;
alter table public.action_recommendations enable row level security;

drop policy if exists inc_eff_read on public.incident_effectiveness;
create policy inc_eff_read on public.incident_effectiveness for select to authenticated
  using (public.can_see_incident(incident_id));

drop policy if exists rec_links_read on public.recurrence_links;
create policy rec_links_read on public.recurrence_links for select to authenticated
  using (public.can_see_incident(incident_id) and public.can_see_incident(prior_incident_id));

drop policy if exists cross_store_members_read on public.cross_store_cluster_members;
create policy cross_store_members_read on public.cross_store_cluster_members for select to authenticated
  using (public.can_see_incident(incident_id));

drop policy if exists cross_store_clusters_read on public.cross_store_clusters;
create policy cross_store_clusters_read on public.cross_store_clusters for select to authenticated
  using (
    public.app_role() is not null
    and (
      public.app_role() = 'admin'
      or (public.app_store() is null and public.app_scope_region() is null and public.app_role() <> 'store_ops')
      or exists (
        select 1 from public.cross_store_cluster_members m
        where m.cluster_id = id and public.can_see_incident(m.incident_id)
      )
    )
  );

drop policy if exists action_recs_read on public.action_recommendations;
create policy action_recs_read on public.action_recommendations for select to authenticated
  using (public.can_see_incident(incident_id));

-- Authenticated users can never insert/update/delete closed-loop intelligence directly.
revoke insert, update, delete on
  public.incident_effectiveness,
  public.recurrence_links,
  public.cross_store_clusters,
  public.cross_store_cluster_members,
  public.action_recommendations
  from public, anon, authenticated;

grant select on
  public.incident_effectiveness,
  public.recurrence_links,
  public.cross_store_clusters,
  public.cross_store_cluster_members,
  public.action_recommendations
  to authenticated;

grant all on
  public.incident_effectiveness,
  public.recurrence_links,
  public.cross_store_clusters,
  public.cross_store_cluster_members,
  public.action_recommendations
  to service_role;

-- ---------- 8. Audited SECURITY DEFINER RPCs ----------

-- Manager confirmation / dismissal of recurrence candidate; reopening prior incident delegates to audited reopen_incident().
create or replace function public.review_recurrence_link(
  p_link_id uuid,
  p_decision text,
  p_reopen_prior boolean default false,
  p_reason text default null
) returns public.recurrence_links
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_link public.recurrence_links;
  v_note text := nullif(btrim(coalesce(p_reason, '')), '');
  v_reopened boolean := false;
begin
  perform public.require_manager();
  if p_decision not in ('confirmed','dismissed') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if p_decision = 'dismissed' and p_reopen_prior then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if p_reopen_prior and (v_note is null or length(v_note) < 5 or length(v_note) > 1000) then
    raise exception 'reason_required' using errcode = '22023';
  end if;

  select * into v_link from public.recurrence_links where id = p_link_id for update;
  if not found then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  perform public.require_incident_scope(v_link.incident_id);
  perform public.require_incident_scope(v_link.prior_incident_id);

  if v_link.review_status <> 'pending' then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  if p_decision = 'confirmed' and p_reopen_prior then
    perform public.reopen_incident(v_link.prior_incident_id, v_note);
    v_reopened := true;
  end if;

  update public.recurrence_links set
    review_status = p_decision,
    reopened_prior = v_reopened,
    reviewed_by = v_actor,
    reviewed_at = now(),
    review_note = v_note
  where id = p_link_id
  returning * into v_link;

  insert into public.incident_events(incident_id, event_type, description, metadata, actor_id)
  values (
    v_link.incident_id,
    case when p_decision = 'confirmed' then 'recurrence_confirmed' else 'recurrence_dismissed' end,
    case when p_decision = 'confirmed' then 'Recurrence confirmed by manager' else 'Recurrence candidate dismissed' end,
    jsonb_build_object(
      'link_id', v_link.id,
      'prior_incident_id', v_link.prior_incident_id,
      'reopened_prior', v_reopened,
      'reason', v_note
    ),
    v_actor
  );

  return v_link;
end $$;

-- Atomic manager decision on corrective action recommendation: approval creates real `actions` row + audit event.
create or replace function public.decide_action_recommendation(
  p_recommendation_id uuid,
  p_decision text,
  p_assignee uuid default null,
  p_priority severity_level default null,
  p_due_date date default null,
  p_note text default null
) returns public.action_recommendations
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_rec public.action_recommendations;
  v_inc public.incidents;
  v_act public.actions;
  v_prio severity_level;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform public.require_manager();
  if p_decision not in ('approved','rejected') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  select * into v_rec from public.action_recommendations where id = p_recommendation_id for update;
  if not found then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  perform public.require_incident_scope(v_rec.incident_id);
  if v_rec.status <> 'pending' then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  select * into v_inc from public.incidents where id = v_rec.incident_id;
  if not found then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  if p_decision = 'approved' then
    if p_assignee is not null then
      if not public.is_assignable(p_assignee) or not public.user_can_see_store(p_assignee, v_inc.store_id) then
        raise exception 'invalid_assignee' using errcode = '22023';
      end if;
    end if;

    v_prio := coalesce(p_priority, v_rec.priority);

    insert into public.actions(incident_id, title, description, department, assigned_to, priority, due_date, created_by)
    values (v_rec.incident_id, v_rec.title, v_rec.description, v_rec.department, p_assignee, v_prio, p_due_date, v_actor)
    returning * into v_act;

    update public.action_recommendations set
      status = 'approved',
      decided_by = v_actor,
      decided_at = now(),
      decision_note = v_note,
      created_action_id = v_act.id
    where id = v_rec.id
    returning * into v_rec;

    insert into public.incident_events(incident_id, event_type, description, metadata, actor_id)
    values (
      v_rec.incident_id,
      'recommendation_approved',
      'Recommended action approved: ' || v_act.title,
      jsonb_build_object(
        'recommendation_id', v_rec.id,
        'action_id', v_act.id,
        'source_type', v_rec.source_type,
        'support_count', v_rec.support_count,
        'assignee', p_assignee,
        'note', v_note
      ),
      v_actor
    );

    if p_assignee is not null then
      insert into public.notifications(user_id, type, title, body, incident_id, action_id, dedupe_key, action_required)
      values (
        p_assignee,
        'task_assigned',
        v_act.title,
        'Approved recommendation for incident: ' || v_inc.title,
        v_rec.incident_id,
        v_act.id,
        'action:' || v_act.id::text || ':assigned',
        'Acknowledge and start work.'
      ) on conflict (dedupe_key) do nothing;
    end if;
  else
    update public.action_recommendations set
      status = 'rejected',
      decided_by = v_actor,
      decided_at = now(),
      decision_note = v_note
    where id = v_rec.id
    returning * into v_rec;

    insert into public.incident_events(incident_id, event_type, description, metadata, actor_id)
    values (
      v_rec.incident_id,
      'recommendation_rejected',
      'Recommended action dismissed: ' || v_rec.title,
      jsonb_build_object('recommendation_id', v_rec.id, 'source_type', v_rec.source_type, 'note', v_note),
      v_actor
    );
  end if;

  return v_rec;
end $$;

-- Scope-safe cross-store advisory reader: exposes aggregate peer count ONLY for out-of-scope stores.
create or replace function public.get_cross_store_advisories()
returns table(
  cluster_id uuid,
  category feedback_category,
  department department_type,
  total_store_count int,
  visible_store_count int,
  out_of_scope_peer_count int,
  visible_incident_ids uuid[],
  visible_store_codes text[],
  window_start_at timestamptz,
  window_end_at timestamptz,
  confidence text,
  shared_terms text[],
  possible_shared_causes jsonb,
  limitations jsonb
)
language sql stable security definer set search_path = public as $$
  with caller as (
    select
      public.app_role() as role_val,
      public.app_store() as store_val,
      public.app_scope_region() as region_val
  ),
  scoped_members as (
    select
      m.cluster_id,
      m.incident_id,
      s.store_code,
      m.store_id
    from public.cross_store_cluster_members m
    join public.stores s on s.id = m.store_id
    where public.can_see_incident(m.incident_id)
  ),
  agg as (
    select
      sm.cluster_id,
      count(distinct sm.store_id)::int as vis_stores,
      array_agg(distinct sm.incident_id) as vis_incidents,
      array_agg(distinct sm.store_code order by sm.store_code) as vis_codes
    from scoped_members sm
    group by sm.cluster_id
  )
  select
    c.id as cluster_id,
    c.category,
    c.department,
    c.store_count as total_store_count,
    coalesce(a.vis_stores, 0) as visible_store_count,
    greatest(0, c.store_count - coalesce(a.vis_stores, 0)) as out_of_scope_peer_count,
    coalesce(a.vis_incidents, '{}'::uuid[]) as visible_incident_ids,
    coalesce(a.vis_codes, '{}'::text[]) as visible_store_codes,
    c.window_start_at,
    c.window_end_at,
    c.confidence,
    c.shared_terms,
    c.possible_shared_causes,
    c.limitations
  from public.cross_store_clusters c
  cross join caller cal
  left join agg a on a.cluster_id = c.id
  where c.status = 'active'
    and cal.role_val is not null
    and (
      cal.role_val = 'admin'
      or (cal.store_val is null and cal.region_val is null and cal.role_val <> 'store_ops')
      or coalesce(a.vis_stores, 0) > 0
    )
  order by c.store_count desc, c.window_end_at desc
$$;

do $$ declare f text; begin
  foreach f in array array[
    'review_recurrence_link(uuid,text,boolean,text)',
    'decide_action_recommendation(uuid,text,uuid,severity_level,date,text)',
    'get_cross_store_advisories()'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
