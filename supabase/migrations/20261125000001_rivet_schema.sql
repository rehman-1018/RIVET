-- RIVET schema. Applies cleanly to a fresh Supabase project (uses auth.users / auth.uid()).

create type user_role as enum ('admin','manager','analyst','store_ops','viewer');
create type channel_type as enum ('online_review','app_feedback','staff_note','call_transcript');
create type severity_level as enum ('low','medium','high','critical');
create type feedback_category as enum ('billing_payment','checkout_queue','staff_behavior','product_availability','stock_shortage','product_quality','pricing_mismatch','promotions','cleanliness','facilities','ac_temperature','refrigeration','delivery','app_website','loyalty','returns_refunds','security','other');
create type department_type as enum ('Store Operations','Supply Chain','Merchandising','Digital','HR');
create type incident_status as enum ('new','acknowledged','investigating','escalated','resolved','dismissed');
create type action_status as enum ('new','acknowledged','in_progress','escalated','resolved');
create type actionability as enum ('actionable','informational','unclear');
create type processing_state as enum ('pending','processed','failed');
create type signal_feedback_kind as enum ('correct_signal','false_positive','already_known','duplicate','resolved');
create type feedback_relation as enum ('independent','related','duplicate');
create type job_status as enum ('processing','completed','failed');

create or replace function public.set_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

create table public.users (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null unique,
  role user_role not null default 'viewer',
  default_region text,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table public.stores (
  id uuid primary key default gen_random_uuid(),
  store_code text not null unique,
  store_name text not null,
  region text not null,
  city text not null,
  timezone text not null default 'Asia/Kolkata',
  metadata jsonb not null default '{}'::jsonb,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);
create index stores_region_idx on public.stores(region);

create table public.ingestion_jobs (
  id uuid primary key default gen_random_uuid(),
  file_name text not null,
  source text not null default 'api',
  status job_status not null default 'processing',
  records_processed int not null default 0 check (records_processed >= 0),
  records_saved int not null default 0 check (records_saved >= 0),
  records_rejected int not null default 0 check (records_rejected >= 0),
  duplicates int not null default 0 check (duplicates >= 0),
  new_incidents int not null default 0,
  new_signals int not null default 0,
  errors jsonb not null default '[]'::jsonb,
  created_by uuid references public.users(id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index ingestion_jobs_created_idx on public.ingestion_jobs(created_at desc);

create table public.feedback (
  id uuid primary key default gen_random_uuid(),
  external_id text,
  store_id uuid not null references public.stores(id) on delete restrict,
  channel channel_type not null,
  original_text text not null check (length(btrim(original_text)) > 0),
  normalized_text text,
  language text,
  rating smallint check (rating between 1 and 5),
  "timestamp" timestamptz not null,
  category feedback_category,
  severity severity_level,
  actionable actionability,
  department department_type,
  confidence numeric(3,2) check (confidence between 0 and 1),
  content_hash text not null unique,
  duplicate_of uuid references public.feedback(id) on delete set null,
  processing_status processing_state not null default 'pending',
  processing_error text,
  ingestion_job_id uuid references public.ingestion_jobs(id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  unique (channel, external_id)
);
create index feedback_store_time_idx on public.feedback(store_id, "timestamp" desc);
create index feedback_category_time_idx on public.feedback(category, "timestamp" desc);
create index feedback_time_idx on public.feedback("timestamp" desc);
create index feedback_channel_idx on public.feedback(channel);
create index feedback_dup_idx on public.feedback(duplicate_of) where duplicate_of is not null;
create index feedback_job_idx on public.feedback(ingestion_job_id);
create index feedback_status_idx on public.feedback(processing_status) where processing_status <> 'processed';

create table public.incidents (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category feedback_category not null,
  severity severity_level not null,
  confidence numeric(3,2) not null check (confidence between 0 and 1),
  store_id uuid not null references public.stores(id) on delete restrict,
  region text not null,
  department department_type not null,
  status incident_status not null default 'new',
  first_detected_at timestamptz not null,
  last_observed_at timestamptz not null,
  baseline_count numeric(10,3) not null default 0,
  observed_count int not null default 0,
  anomaly_score numeric(8,2) not null default 0,
  corroboration_score numeric(4,3) not null default 0 check (corroboration_score between 0 and 1),
  assigned_to uuid references public.users(id) on delete set null,
  summary text,
  dedupe_key text not null unique,            -- store|category|first-report-day: prevents duplicate incident creation
  is_signal boolean not null default false,
  signal_detected_at timestamptz,
  conventional_threshold_at timestamptz,
  detection_lead_hours numeric(8,2),
  baseline_source text,
  priority_score smallint not null default 0 check (priority_score between 0 and 100),
  priority_factors jsonb not null default '[]'::jsonb,
  resolved_at timestamptz,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (last_observed_at >= first_detected_at)
);
create index incidents_status_sev_idx on public.incidents(status, severity);
create index incidents_store_idx on public.incidents(store_id);
create index incidents_region_idx on public.incidents(region);
create index incidents_category_idx on public.incidents(category);
create index incidents_signal_idx on public.incidents(signal_detected_at desc) where is_signal;
create index incidents_assigned_idx on public.incidents(assigned_to);
create index incidents_last_obs_idx on public.incidents(last_observed_at desc);
create trigger incidents_updated before update on public.incidents for each row execute function public.set_updated_at();

create table public.incident_feedback (
  incident_id uuid not null references public.incidents(id) on delete cascade,
  feedback_id uuid not null references public.feedback(id) on delete cascade,
  relation feedback_relation not null default 'independent',
  primary key (incident_id, feedback_id),
  unique (feedback_id)                         -- every feedback item traces to at most one incident
);

create table public.incident_events (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  event_type text not null check (event_type in ('feedback_received','incident_created','signal_detected','alert_generated','severity_changed','status_changed','owner_assigned','action_started','note_added','signal_feedback','resolved')),
  description text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),   -- engine events carry historical timestamps (Time Lens)
  actor_id uuid references public.users(id) on delete set null
);
create index incident_events_idx on public.incident_events(incident_id, created_at);

create table public.actions (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid references public.incidents(id) on delete cascade,
  title text not null check (length(btrim(title)) > 0),
  description text,
  department department_type not null,
  assigned_to uuid references public.users(id) on delete set null,
  priority severity_level not null default 'medium',
  due_date date,
  status action_status not null default 'new',
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index actions_incident_idx on public.actions(incident_id);
create index actions_assignee_idx on public.actions(assigned_to, status);
create index actions_due_idx on public.actions(due_date) where status <> 'resolved';
create index actions_dept_status_idx on public.actions(department, status);
create trigger actions_updated before update on public.actions for each row execute function public.set_updated_at();

create table public.notes (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  user_id uuid references public.users(id) on delete set null,
  content text not null check (length(btrim(content)) > 0),
  created_at timestamptz not null default now()
);
create index notes_incident_idx on public.notes(incident_id, created_at);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  report_name text not null,
  region text,
  date_range daterange not null,
  report_content jsonb not null,
  generated_at timestamptz not null default now(),
  created_by uuid references public.users(id) on delete set null
);
create index reports_generated_idx on public.reports(generated_at desc);

create table public.signal_feedback (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  user_id uuid references public.users(id) on delete set null,
  feedback_type signal_feedback_kind not null,
  reason text,
  created_at timestamptz not null default now()
);
create index signal_feedback_incident_idx on public.signal_feedback(incident_id, created_at desc);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references public.users(id) on delete cascade,   -- null = broadcast to all users
  type text not null check (type in ('critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved')),
  title text not null,
  body text,
  incident_id uuid references public.incidents(id) on delete cascade,
  action_id uuid references public.actions(id) on delete cascade,
  dedupe_key text not null unique,                              -- prevents duplicate notifications
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications(user_id, created_at desc);
create table public.notification_reads (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key (notification_id, user_id)
);

create table public.classification_corrections (
  id uuid primary key default gen_random_uuid(),
  feedback_id uuid not null references public.feedback(id) on delete cascade,
  user_id uuid references public.users(id) on delete set null,
  old_category feedback_category,
  new_category feedback_category not null,
  old_department department_type,
  new_department department_type,
  reason text,
  created_at timestamptz not null default now()
);
create index corrections_feedback_idx on public.classification_corrections(feedback_id);

create table public.detection_config (
  key text primary key,
  value jsonb not null,
  updated_by uuid references public.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.detection_config(key, value) values
  ('detection', '{"minEvidence":3,"windowH":24,"gapH":72,"baselineDays":28,"minHistoryDays":14,"conventionalThreshold":8,"nearDupSim":0.8}'::jsonb);

create table public.scout_messages (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  session_id uuid not null,
  role text not null check (role in ('user','assistant')),
  content text not null,
  sources jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);
create index scout_session_idx on public.scout_messages(user_id, session_id, created_at);

-- Auto-provision an app profile for each new auth user (least privilege: viewer).
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.users(id, name, email)
  values (new.id, coalesce(new.raw_user_meta_data->>'name', split_part(new.email,'@',1)), new.email)
  on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user();

-- ===================== Row Level Security =====================
create or replace function public.app_role() returns user_role language sql stable security definer set search_path = public as
$$ select role from public.users where id = auth.uid() $$;
create or replace function public.can_write() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce(public.app_role() in ('admin','manager','analyst','store_ops'), false) $$;
create or replace function public.is_manager() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce(public.app_role() in ('admin','manager'), false) $$;

do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
  foreach t in array array['stores','feedback','incidents','incident_feedback','incident_events','actions','notes','reports','ingestion_jobs','signal_feedback','detection_config','classification_corrections'] loop
    execute format('create policy %I on public.%I for select to authenticated using (public.app_role() is not null)', t || '_read', t);
  end loop;
end $$;

create policy users_read on public.users for select to authenticated using (id = auth.uid() or public.is_manager());
create policy users_update_self on public.users for update to authenticated using (id = auth.uid()) with check (id = auth.uid() and role = public.app_role());
create policy users_admin_all on public.users for all to authenticated using (public.app_role() = 'admin') with check (public.app_role() = 'admin');

create policy stores_write on public.stores for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy feedback_write on public.feedback for update to authenticated using (public.can_write()) with check (public.can_write());
create policy feedback_insert on public.feedback for insert to authenticated with check (public.can_write());
create policy incidents_update on public.incidents for update to authenticated using (public.can_write()) with check (public.can_write());
create policy incidents_manage on public.incidents for insert to authenticated with check (public.is_manager());
create policy incidents_delete on public.incidents for delete to authenticated using (public.is_manager());
create policy incident_feedback_write on public.incident_feedback for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy events_insert on public.incident_events for insert to authenticated with check (public.can_write() and actor_id = auth.uid());
create policy actions_insert on public.actions for insert to authenticated with check (public.can_write());
create policy actions_update on public.actions for update to authenticated using (public.can_write()) with check (public.can_write());
create policy actions_delete on public.actions for delete to authenticated using (public.is_manager());
create policy notes_insert on public.notes for insert to authenticated with check (public.can_write() and user_id = auth.uid());
create policy notes_delete on public.notes for delete to authenticated using (user_id = auth.uid() or public.is_manager());
create policy reports_insert on public.reports for insert to authenticated with check (public.can_write() and created_by = auth.uid());
create policy reports_delete on public.reports for delete to authenticated using (public.is_manager());
create policy jobs_insert on public.ingestion_jobs for insert to authenticated with check (public.can_write());
create policy signal_feedback_insert on public.signal_feedback for insert to authenticated with check (public.can_write() and user_id = auth.uid());
create policy corrections_insert on public.classification_corrections for insert to authenticated with check (public.can_write() and user_id = auth.uid());
create policy config_write on public.detection_config for all to authenticated using (public.is_manager()) with check (public.is_manager());
create policy notifications_read on public.notifications for select to authenticated using (public.app_role() is not null and (user_id is null or user_id = auth.uid()));
create policy reads_own on public.notification_reads for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy scout_own on public.scout_messages for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;  -- RLS decides; anon gets nothing

-- ===================== Atomic ingestion (single transaction per call) =====================
create or replace function public.ingest_batch(p_job jsonb, p_feedback jsonb, p_incidents jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean := coalesce((p_job->>'is_demo')::boolean, false);
  v_total int := jsonb_array_length(coalesce(p_feedback, '[]'::jsonb));
  v_job uuid; v_saved int := 0; v_new_inc int := 0; v_new_sig int := 0;
  r jsonb; v_store uuid; v_inc uuid; v_inserted boolean;
begin
  insert into ingestion_jobs(file_name, source, status, records_processed, records_rejected, errors, is_demo)
  values (coalesce(p_job->>'file_name','batch'), coalesce(p_job->>'source','api'), 'processing',
          coalesce((p_job->>'records_processed')::int, v_total), coalesce((p_job->>'records_rejected')::int, 0),
          coalesce(p_job->'errors','[]'::jsonb), v_demo)
  returning id into v_job;

  with src as (
    select * from jsonb_to_recordset(p_feedback) as x(external_id text, store_code text, channel text, original_text text,
      normalized_text text, language text, rating int, ts timestamptz, category text, severity text, actionable text,
      department text, confidence numeric, content_hash text)
  ), ins as (
    insert into feedback(external_id, store_id, channel, original_text, normalized_text, language, rating, "timestamp",
      category, severity, actionable, department, confidence, content_hash, processing_status, ingestion_job_id, is_demo)
    select s.external_id, st.id, s.channel::channel_type, s.original_text, s.normalized_text, s.language, s.rating, s.ts,
      s.category::feedback_category, s.severity::severity_level, s.actionable::actionability, s.department::department_type,
      s.confidence, s.content_hash, 'processed', v_job, v_demo
    from src s join stores st on st.store_code = s.store_code
    on conflict do nothing returning 1
  ) select count(*) into v_saved from ins;

  update feedback f set duplicate_of = o.id
  from jsonb_to_recordset(p_feedback) as x(content_hash text, duplicate_hash text)
  join feedback o on o.content_hash = x.duplicate_hash
  where f.content_hash = x.content_hash and x.duplicate_hash is not null and f.duplicate_of is null;

  for r in select * from jsonb_array_elements(coalesce(p_incidents, '[]'::jsonb)) loop
    select id into v_store from stores where store_code = r->>'store_code';
    continue when v_store is null;
    insert into incidents(title, category, severity, confidence, store_id, region, department, status, first_detected_at,
      last_observed_at, baseline_count, observed_count, anomaly_score, corroboration_score, summary, dedupe_key, is_signal,
      signal_detected_at, conventional_threshold_at, detection_lead_hours, baseline_source, priority_score, priority_factors,
      resolved_at, is_demo)
    values (r->>'title', (r->>'category')::feedback_category, (r->>'severity')::severity_level, (r->>'confidence')::numeric,
      v_store, r->>'region', (r->>'department')::department_type, coalesce(r->>'status','new')::incident_status,
      (r->>'first_detected_at')::timestamptz, (r->>'last_observed_at')::timestamptz, (r->>'baseline_count')::numeric,
      (r->>'observed_count')::int, (r->>'anomaly_score')::numeric, (r->>'corroboration_score')::numeric, r->>'summary',
      r->>'dedupe_key', coalesce((r->>'is_signal')::boolean, false), (r->>'signal_detected_at')::timestamptz,
      (r->>'conventional_threshold_at')::timestamptz, (r->>'detection_lead_hours')::numeric, r->>'baseline_source',
      (r->>'priority_score')::smallint, coalesce(r->'priority_factors','[]'::jsonb), (r->>'resolved_at')::timestamptz, v_demo)
    on conflict (dedupe_key) do update set
      last_observed_at = greatest(incidents.last_observed_at, excluded.last_observed_at),
      observed_count = excluded.observed_count, anomaly_score = excluded.anomaly_score,
      corroboration_score = excluded.corroboration_score, priority_score = excluded.priority_score,
      priority_factors = excluded.priority_factors, summary = excluded.summary,
      is_signal = incidents.is_signal or excluded.is_signal,
      signal_detected_at = coalesce(incidents.signal_detected_at, excluded.signal_detected_at),
      conventional_threshold_at = coalesce(incidents.conventional_threshold_at, excluded.conventional_threshold_at),
      detection_lead_hours = coalesce(incidents.detection_lead_hours, excluded.detection_lead_hours)
      -- status, severity and assigned_to are operator-owned and never overwritten by re-ingestion
    returning id, (xmax = 0) into v_inc, v_inserted;

    insert into incident_feedback(incident_id, feedback_id, relation)
    select v_inc, f.id, (m->>'relation')::feedback_relation
    from jsonb_array_elements(r->'feedback') m join feedback f on f.content_hash = m->>'hash'
    on conflict do nothing;

    if v_inserted then
      v_new_inc := v_new_inc + 1;
      insert into incident_events(incident_id, event_type, description, metadata, created_at)
      values (v_inc, 'feedback_received', 'First report received', jsonb_build_object('count_at_creation', r->'observed_count'), (r->>'first_detected_at')::timestamptz),
             (v_inc, 'incident_created', 'Incident created by grouping engine', '{}'::jsonb, (r->>'incident_created_at')::timestamptz);
      if coalesce((r->>'is_signal')::boolean, false) then
        v_new_sig := v_new_sig + 1;
        insert into incident_events(incident_id, event_type, description, metadata, created_at)
        values (v_inc, 'signal_detected', 'Store baseline exceeded', jsonb_build_object('anomaly_score', r->'anomaly_score', 'baseline', r->'baseline_count', 'baseline_source', r->'baseline_source'), (r->>'signal_detected_at')::timestamptz),
               (v_inc, 'alert_generated', 'Emerging-signal alert generated', '{}'::jsonb, (r->>'signal_detected_at')::timestamptz);
      end if;
      if r->>'status' = 'resolved' then
        insert into incident_events(incident_id, event_type, description, created_at)
        values (v_inc, 'resolved', 'Marked resolved', (r->>'resolved_at')::timestamptz);
      end if;
      if coalesce((r->>'is_signal')::boolean, false) or r->>'severity' = 'critical' then
        insert into notifications(type, title, body, incident_id, dedupe_key)
        values (case when coalesce((r->>'is_signal')::boolean, false) then 'signal_detected' else 'critical_incident' end,
                r->>'title', r->>'summary', v_inc, 'incident:' || v_inc::text || ':created')
        on conflict (dedupe_key) do nothing;
      end if;
    end if;
  end loop;

  update ingestion_jobs set status = 'completed', records_saved = v_saved,
    duplicates = coalesce((p_job->>'duplicates')::int, 0) + (v_total - v_saved),
    new_incidents = v_new_inc, new_signals = v_new_sig, completed_at = now()
  where id = v_job;
  return jsonb_build_object('job_id', v_job, 'saved', v_saved, 'already_present', v_total - v_saved, 'new_incidents', v_new_inc, 'new_signals', v_new_sig);
end $$;

-- Demo reset: removes ONLY rows flagged is_demo. Notes/actions attached to demo incidents go with them.
create or replace function public.reset_demo_data() returns jsonb language plpgsql security definer set search_path = public as $$
declare a int; b int; c int; d int;
begin
  delete from incidents where is_demo; get diagnostics a = row_count;
  delete from feedback where is_demo; get diagnostics b = row_count;
  delete from ingestion_jobs where is_demo; get diagnostics c = row_count;
  delete from stores s where s.is_demo and not exists (select 1 from feedback f where f.store_id = s.id); get diagnostics d = row_count;
  return jsonb_build_object('incidents', a, 'feedback', b, 'jobs', c, 'stores', d);
end $$;

revoke all on function public.ingest_batch(jsonb, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.reset_demo_data() from public, anon, authenticated;
grant execute on function public.ingest_batch(jsonb, jsonb, jsonb) to service_role;
grant execute on function public.reset_demo_data() to service_role;
