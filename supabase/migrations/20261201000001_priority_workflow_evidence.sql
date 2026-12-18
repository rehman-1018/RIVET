-- Stage 6: priority engine columns, assignment/verification/resolution workflow, evidence, emergency notifications, immutable audit.
-- Ordered and re-runnable where practical. Existing rows are backfilled, never deleted or rewritten destructively.
--
-- SECURITY MODEL CHANGE (audit finding P0/P1): previously every operator could write incidents/actions/events directly through
-- table policies, so any operator could mark anything resolved, edit priority columns and forge audit events. Now:
--   * authenticated users can no longer INSERT/UPDATE/DELETE incidents, actions, incident_events, notes or evidence directly;
--   * every mutation goes through a SECURITY DEFINER function that checks the caller's role itself and writes the audit event
--     in the same transaction. Functions pin search_path and are not executable by anon.

create type priority_level as enum ('P1','P2','P3','P4');                       -- enum order: P1 < P2 < P3 < P4 (P1 = most urgent)
create type evidence_status as enum ('awaiting_verification','approved','rejected','more_requested');

-- ---------- columns ----------
alter table public.users add column if not exists scope_region text;            -- managers: null = whole network
alter table public.users add column if not exists store_id uuid references public.stores(id) on delete set null;

alter table public.incidents
  add column if not exists priority priority_level not null default 'P3',
  add column if not exists system_priority priority_level not null default 'P3',  -- the engine's original assessment, never overwritten by a human
  add column if not exists priority_reason text,
  add column if not exists priority_rule text,
  add column if not exists priority_decision jsonb not null default '[]'::jsonb,
  add column if not exists priority_overridden boolean not null default false,
  add column if not exists priority_override_reason text,
  add column if not exists verification_status text not null default 'not_submitted'
    check (verification_status in ('not_submitted','awaiting_verification','approved','rejected','more_requested')),
  add column if not exists resolved_by uuid references public.users(id) on delete set null,
  add column if not exists verified_by uuid references public.users(id) on delete set null,
  add column if not exists resolution_note text,
  add column if not exists resolution_exception text,
  add column if not exists impact_factors jsonb not null default '{}'::jsonb;

-- Backfill: rows created before the priority engine get a priority derived from stored severity, and say so.
update public.incidents set
  priority = (case severity when 'critical' then 'P1' when 'high' then 'P2' when 'medium' then 'P3' else 'P4' end)::priority_level,
  system_priority = (case severity when 'critical' then 'P1' when 'high' then 'P2' when 'medium' then 'P3' else 'P4' end)::priority_level,
  priority_reason = 'Backfilled from stored severity (' || severity || ') before the priority engine existed.',
  priority_rule = 'backfill'
where priority_rule is null;
create index if not exists incidents_priority_idx on public.incidents(priority, status);

-- ---------- audit + notification vocab ----------
alter table public.incident_events drop constraint if exists incident_events_event_type_check;
alter table public.incident_events add constraint incident_events_event_type_check check (event_type in (
  'feedback_received','incident_created','signal_detected','alert_generated','severity_changed','status_changed','owner_assigned','action_started','note_added','signal_feedback','resolved',
  'priority_changed','task_acknowledged','work_started','help_requested','evidence_submitted','evidence_approved','evidence_rejected','more_evidence_requested',
  'verification_requested','exception_recorded','reopened','alert_acknowledged'));

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved',
  'priority_escalated','evidence_submitted','verification_required','incident_reopened','help_requested','evidence_rejected'));
alter table public.notifications add column if not exists emergency boolean not null default false;
alter table public.notifications add column if not exists action_required text;
alter table public.notification_reads add column if not exists acknowledged_at timestamptz;

create or replace function public.forbid_event_update() returns trigger language plpgsql as $$
begin raise exception 'audit_immutable' using errcode = '42501'; end $$;
drop trigger if exists incident_events_immutable on public.incident_events;
create trigger incident_events_immutable before update on public.incident_events for each row execute function public.forbid_event_update();

-- ---------- evidence ----------
create table public.evidence (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  action_id uuid references public.actions(id) on delete set null,
  uploaded_by uuid not null references public.users(id) on delete restrict,
  kind text not null check (kind in ('before_photo','after_photo','inspection_photo','maintenance_report','repair_document','staff_note','work_order','other')),
  description text not null check (length(btrim(description)) between 3 and 2000),
  storage_path text not null unique,          -- private bucket 'evidence'; never a public URL, never base64 in Postgres
  file_name text not null,
  mime_type text not null check (mime_type in ('image/jpeg','image/png','image/webp','application/pdf','text/plain')),
  size_bytes integer not null check (size_bytes > 0 and size_bytes <= 10485760),
  status evidence_status not null default 'awaiting_verification',
  verified_by uuid references public.users(id) on delete set null,
  verified_at timestamptz,
  review_reason text,
  created_at timestamptz not null default now(),
  check (status in ('awaiting_verification','approved') or length(btrim(coalesce(review_reason, ''))) >= 3)
);
create index evidence_incident_idx on public.evidence(incident_id, created_at);
alter table public.evidence enable row level security;

-- ---------- helpers ----------
create or replace function public.app_scope_region() returns text language sql stable security definer set search_path = public as $$ select scope_region from public.users where id = auth.uid() $$;
create or replace function public.app_store() returns uuid language sql stable security definer set search_path = public as $$ select store_id from public.users where id = auth.uid() $$;

-- users may edit their own profile but not the fields that decide who is alerted
drop policy if exists users_update_self on public.users;
create policy users_update_self on public.users for update to authenticated using (id = auth.uid())
  with check (id = auth.uid() and role = public.app_role() and scope_region is not distinct from public.app_scope_region() and store_id is not distinct from public.app_store());

create or replace function public.require_operate() returns void language plpgsql stable security definer set search_path = public as $$
begin if not public.can_write() then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if; end $$;
create or replace function public.require_manager() returns void language plpgsql stable security definer set search_path = public as $$
begin if not public.is_manager() then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if; end $$;

create or replace function public.can_view_evidence(p_incident uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.is_manager()
      or exists (select 1 from incidents i where i.id = p_incident and i.assigned_to = auth.uid())
      or exists (select 1 from actions a where a.incident_id = p_incident and a.assigned_to = auth.uid())
      or exists (select 1 from evidence e where e.incident_id = p_incident and e.uploaded_by = auth.uid()) $$;
create or replace function public.can_upload_evidence(p_incident uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.can_write() and (public.is_manager()
      or exists (select 1 from incidents i where i.id = p_incident and i.assigned_to = auth.uid())
      or exists (select 1 from actions a where a.incident_id = p_incident and a.assigned_to = auth.uid())) $$;

create policy evidence_read on public.evidence for select to authenticated using (public.can_view_evidence(incident_id));

-- Close the direct-write paths (all writes now go through the functions below).
revoke insert, update, delete on public.incidents, public.actions, public.incident_events, public.notes, public.evidence, public.notifications from authenticated;
grant select on public.evidence to authenticated;
grant select on public.evidence to service_role;

-- ---------- notifications ----------
-- Recipients, role-scoped: admins; managers whose scope covers the incident (no scope = network manager); store_ops of that store; plus explicit extras (assignee).
create or replace function public.notify_recipients(p_incident uuid, p_type text, p_title text, p_body text, p_key text,
  p_emergency boolean default false, p_extra uuid[] default '{}', p_action_required text default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_store uuid; v_region text; n int := 0; u record; v_rows int;
begin
  select store_id, region into v_store, v_region from incidents where id = p_incident;
  for u in select id from users where
      role = 'admin'
      or (role = 'manager' and (scope_region is null or scope_region = v_region) and (store_id is null or store_id = v_store))
      or (role = 'store_ops' and store_id = v_store)
      or id = any(coalesce(p_extra, '{}'))
  loop
    insert into notifications(user_id, type, title, body, incident_id, dedupe_key, emergency, action_required)
    values (u.id, p_type, p_title, p_body, p_incident, p_key || ':' || u.id::text, p_emergency, p_action_required)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count; n := n + v_rows;
  end loop;
  return n;
end $$;

create or replace function public.acknowledge_notification(p_id uuid) returns notification_reads language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid(); v_n notifications; v_row notification_reads;
begin
  if v_uid is null or public.app_role() is null then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  select * into v_n from notifications where id = p_id and (user_id is null or user_id = v_uid);
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  insert into notification_reads(notification_id, user_id, read_at, acknowledged_at) values (p_id, v_uid, now(), now())
  on conflict (notification_id, user_id) do update set acknowledged_at = coalesce(notification_reads.acknowledged_at, now())
  returning * into v_row;
  if v_n.incident_id is not null and public.can_write() and not exists (
      select 1 from incident_events where incident_id = v_n.incident_id and event_type = 'alert_acknowledged' and actor_id = v_uid and metadata->>'notification_id' = p_id::text) then
    insert into incident_events(incident_id, event_type, description, metadata, actor_id)
    values (v_n.incident_id, 'alert_acknowledged', 'Alert acknowledged', jsonb_build_object('notification_id', p_id), v_uid);
  end if;
  return v_row;
end $$;

-- ---------- incident operations (replaces the SECURITY INVOKER versions) ----------
create or replace function public.set_incident_status(p_incident uuid, p_status incident_status) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_old incident_status; v_row incidents;
begin
  perform public.require_operate();
  select status into v_old from incidents where id = p_incident for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_old = p_status then select * into v_row from incidents where id = p_incident; return v_row; end if;
  if p_status = 'resolved' then raise exception 'use_resolve_incident' using errcode = '22023'; end if;
  if v_old in ('resolved','dismissed') then raise exception 'use_reopen_incident' using errcode = '22023'; end if;
  if p_status in ('dismissed','new') and not public.is_manager() then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  update incidents set status = p_status where id = p_incident returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'status_changed', 'Status changed from ' || v_old || ' to ' || p_status, jsonb_build_object('from', v_old, 'to', p_status), auth.uid());
  if p_status = 'escalated' then
    perform public.notify_recipients(p_incident, 'incident_escalated', v_row.title, 'Incident escalated by a team member.',
      'incident:' || p_incident || ':escalated:' || (select count(*) from incident_events where incident_id = p_incident and event_type = 'status_changed'), false, '{}', 'Review the escalation.');
  end if;
  return v_row;
end $$;

create or replace function public.assign_incident(p_incident uuid, p_assignee uuid) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_old uuid; v_row incidents; v_name text;
begin
  perform public.require_manager();                                   -- assignment is a manager/admin decision
  select assigned_to into v_old from incidents where id = p_incident for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if p_assignee is not null and not public.is_assignable(p_assignee) then raise exception 'invalid_assignee' using errcode = '22023'; end if;
  if v_old is not distinct from p_assignee then select * into v_row from incidents where id = p_incident; return v_row; end if;
  update incidents set assigned_to = p_assignee where id = p_incident returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'owner_assigned', case when p_assignee is null then 'Owner removed' else 'Owner assigned' end, jsonb_build_object('from', v_old, 'to', p_assignee), auth.uid());
  if p_assignee is not null then
    insert into notifications(user_id, type, title, body, incident_id, dedupe_key, action_required)
    values (p_assignee, 'task_assigned', v_row.title, 'You have been assigned this incident.', p_incident,
            'incident:' || p_incident || ':assigned:' || p_assignee || ':' || (select count(*) from incident_events where incident_id = p_incident and event_type = 'owner_assigned'), 'Acknowledge and start work.')
    on conflict (dedupe_key) do nothing;
  end if;
  return v_row;
end $$;

create or replace function public.add_incident_note(p_incident uuid, p_content text) returns notes
language plpgsql security definer set search_path = public as $$
declare v_row notes;
begin
  perform public.require_operate();
  if p_content is null or length(btrim(p_content)) = 0 or length(p_content) > 4000 then raise exception 'invalid_input' using errcode = '22023'; end if;
  if not exists (select 1 from incidents where id = p_incident) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  insert into notes(incident_id, user_id, content) values (p_incident, auth.uid(), btrim(p_content)) returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'note_added', 'Note added', jsonb_build_object('note_id', v_row.id), auth.uid());
  return v_row;
end $$;

create or replace function public.create_incident_action(p_incident uuid, p_title text, p_description text, p_department department_type,
  p_assignee uuid, p_priority severity_level, p_due date) returns actions
language plpgsql security definer set search_path = public as $$
declare v_row actions; v_title text;
begin
  perform public.require_manager();
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 200 or length(coalesce(p_description, '')) > 4000 then raise exception 'invalid_input' using errcode = '22023'; end if;
  select title into v_title from incidents where id = p_incident;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if p_assignee is not null and not public.is_assignable(p_assignee) then raise exception 'invalid_assignee' using errcode = '22023'; end if;
  insert into actions(incident_id, title, description, department, assigned_to, priority, due_date, created_by)
  values (p_incident, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), p_department, p_assignee, p_priority, p_due, auth.uid()) returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'action_started', 'Action created: ' || v_row.title, jsonb_build_object('action_id', v_row.id), auth.uid());
  if p_assignee is not null then
    insert into notifications(user_id, type, title, body, incident_id, action_id, dedupe_key, action_required)
    values (p_assignee, 'task_assigned', v_row.title, 'Task for incident: ' || v_title, p_incident, v_row.id, 'action:' || v_row.id || ':assigned', 'Acknowledge and start work.')
    on conflict (dedupe_key) do nothing;
  end if;
  return v_row;
end $$;

-- Work execution: the assignee (or a manager) moves a task through new -> acknowledged -> in_progress (or escalated = "I need help").
-- 'resolved' is never set here: only resolve_incident, after verification, can resolve work.
create or replace function public.set_action_status(p_action uuid, p_status action_status) returns actions
language plpgsql security definer set search_path = public as $$
declare v_old action_status; v_inc uuid; v_title text; v_assignee uuid; v_row actions;
begin
  perform public.require_operate();
  select status, incident_id, title, assigned_to into v_old, v_inc, v_title, v_assignee from actions where id = p_action for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if not (public.is_manager() or v_assignee = auth.uid()) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_old = p_status then select * into v_row from actions where id = p_action; return v_row; end if;
  if p_status = 'resolved' then raise exception 'use_resolve_incident' using errcode = '22023'; end if;
  if v_old = 'resolved' then raise exception 'use_reopen_incident' using errcode = '22023'; end if;
  if p_status = 'new' then raise exception 'invalid_input' using errcode = '22023'; end if;
  update actions set status = p_status where id = p_action returning * into v_row;
  if v_inc is not null then
    insert into incident_events(incident_id, event_type, description, metadata, actor_id)
    values (v_inc, case p_status when 'acknowledged' then 'task_acknowledged' when 'in_progress' then 'work_started' else 'help_requested' end,
            case p_status when 'acknowledged' then 'Task acknowledged: ' when 'in_progress' then 'Work started: ' else 'Help requested: ' end || v_title,
            jsonb_build_object('action_id', p_action, 'from', v_old, 'to', p_status), auth.uid());
    if p_status = 'escalated' then
      perform public.notify_recipients(v_inc, 'help_requested', v_title, 'The assignee asked for additional help.',
        'action:' || p_action || ':help:' || (select count(*) from incident_events where incident_id = v_inc and event_type = 'help_requested'), false, '{}', 'Contact the assignee and unblock the work.');
    end if;
  end if;
  return v_row;
end $$;

create or replace function public.set_incident_priority(p_incident uuid, p_priority priority_level, p_reason text) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_old priority_level; v_sys priority_level; v_row incidents; v_n int;
begin
  perform public.require_manager();
  if p_reason is null or length(btrim(p_reason)) < 5 or length(p_reason) > 1000 then raise exception 'invalid_input' using errcode = '22023'; end if;
  select priority, system_priority into v_old, v_sys from incidents where id = p_incident for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_old = p_priority then select * into v_row from incidents where id = p_incident; return v_row; end if;
  update incidents set priority = p_priority, priority_overridden = (p_priority <> v_sys),
    priority_override_reason = case when p_priority <> v_sys then btrim(p_reason) else null end
  where id = p_incident returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'priority_changed', 'Priority changed from ' || v_old || ' to ' || p_priority,
          jsonb_build_object('from', v_old, 'to', p_priority, 'reason', btrim(p_reason), 'system_priority', v_sys), auth.uid());
  select count(*) into v_n from incident_events where incident_id = p_incident and event_type = 'priority_changed';
  if p_priority = 'P1' then
    perform public.notify_recipients(p_incident, 'critical_incident', v_row.title, 'Priority raised to P1 — Urgent. Reason: ' || btrim(p_reason),
      'incident:' || p_incident || ':p1:' || v_n, true, array[v_row.assigned_to]::uuid[], 'Assign an owner and begin the response now.');
  elsif p_priority < v_old then
    perform public.notify_recipients(p_incident, 'priority_escalated', v_row.title, 'Priority raised from ' || v_old || ' to ' || p_priority || '. Reason: ' || btrim(p_reason),
      'incident:' || p_incident || ':prio:' || v_n, false, array[v_row.assigned_to]::uuid[], null);
  end if;
  return v_row;
end $$;

-- ---------- evidence + verification ----------
create or replace function public.register_evidence(p_incident uuid, p_action uuid, p_kind text, p_description text, p_path text, p_file_name text, p_mime text, p_size int)
returns evidence language plpgsql security definer set search_path = public as $$
declare v_row evidence; v_title text; v_st incident_status;
begin
  perform public.require_operate();
  select title, status into v_title, v_st from incidents where id = p_incident;
  if not found or not public.can_upload_evidence(p_incident) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_st in ('resolved','dismissed') then raise exception 'invalid_input' using errcode = '22023'; end if;
  if p_path is null or position((p_incident::text || '/') in p_path) <> 1 or p_path like '%..%' then raise exception 'invalid_input' using errcode = '22023'; end if;
  if p_action is not null and not exists (select 1 from actions where id = p_action and incident_id = p_incident) then raise exception 'invalid_input' using errcode = '22023'; end if;
  insert into evidence(incident_id, action_id, uploaded_by, kind, description, storage_path, file_name, mime_type, size_bytes)
  values (p_incident, p_action, auth.uid(), p_kind, btrim(p_description), p_path, left(p_file_name, 200), p_mime, p_size) returning * into v_row;
  update incidents set verification_status = 'awaiting_verification' where id = p_incident and verification_status <> 'approved';
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'evidence_submitted', 'Evidence submitted: ' || v_row.file_name, jsonb_build_object('evidence_id', v_row.id, 'kind', p_kind), auth.uid());
  perform public.notify_recipients(p_incident, 'evidence_submitted', v_title, 'New evidence was submitted and needs review.', 'evidence:' || v_row.id, false, '{}', 'Review the evidence.');
  return v_row;
end $$;

-- "Mark work as ready for verification". P1/P2 incidents need at least one piece of evidence first.
create or replace function public.request_verification(p_incident uuid, p_note text) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_row incidents; v_n int;
begin
  perform public.require_operate();
  select * into v_row from incidents where id = p_incident for update;
  if not found or not public.can_upload_evidence(p_incident) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_row.status in ('resolved','dismissed') then raise exception 'invalid_input' using errcode = '22023'; end if;
  if v_row.priority in ('P1','P2') and not exists (select 1 from evidence where incident_id = p_incident and status in ('awaiting_verification','approved')) then
    raise exception 'evidence_required' using errcode = '22023';
  end if;
  update incidents set verification_status = 'awaiting_verification', status = case when status in ('new','acknowledged') then 'investigating' else status end
  where id = p_incident returning * into v_row;
  select count(*) + 1 into v_n from incident_events where incident_id = p_incident and event_type = 'verification_requested';
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'verification_requested', 'Work marked ready for verification', jsonb_build_object('note', nullif(btrim(coalesce(p_note, '')), '')), auth.uid());
  perform public.notify_recipients(p_incident, 'verification_required', v_row.title, 'Work is ready for verification.', 'incident:' || p_incident || ':verify:' || v_n, false, '{}', 'Verify the evidence and resolve, or send it back.');
  return v_row;
end $$;

create or replace function public.review_evidence(p_evidence uuid, p_decision text, p_reason text) returns evidence
language plpgsql security definer set search_path = public as $$
declare v_e evidence; v_inc incidents; v_pending int; v_new_status evidence_status;
begin
  perform public.require_manager();
  if p_decision not in ('approved','rejected','more_requested') then raise exception 'invalid_input' using errcode = '22023'; end if;
  if p_decision <> 'approved' and (p_reason is null or length(btrim(p_reason)) < 3 or length(p_reason) > 1000) then raise exception 'reason_required' using errcode = '22023'; end if;
  select * into v_e from evidence where id = p_evidence for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_e.uploaded_by = auth.uid() then raise exception 'self_verification' using errcode = '22023'; end if;   -- nobody verifies their own evidence
  v_new_status := p_decision::evidence_status;
  update evidence set status = v_new_status, verified_by = auth.uid(), verified_at = now(), review_reason = nullif(btrim(coalesce(p_reason, '')), '') where id = p_evidence returning * into v_e;
  select count(*) into v_pending from evidence where incident_id = v_e.incident_id and status = 'awaiting_verification';
  update incidents set verification_status = case when p_decision = 'approved' then (case when v_pending > 0 then 'awaiting_verification' else 'approved' end) else p_decision end
  where id = v_e.incident_id returning * into v_inc;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (v_e.incident_id, case p_decision when 'approved' then 'evidence_approved' when 'rejected' then 'evidence_rejected' else 'more_evidence_requested' end,
          case p_decision when 'approved' then 'Evidence approved: ' when 'rejected' then 'Evidence rejected: ' else 'Additional evidence requested: ' end || v_e.file_name,
          jsonb_build_object('evidence_id', p_evidence, 'reason', v_e.review_reason), auth.uid());
  if p_decision <> 'approved' then
    update actions set status = 'in_progress' where incident_id = v_e.incident_id and status in ('new','acknowledged','escalated','in_progress') and (assigned_to = v_e.uploaded_by or assigned_to is null) and status <> 'in_progress';
    insert into notifications(user_id, type, title, body, incident_id, dedupe_key, action_required)
    values (v_e.uploaded_by, 'evidence_rejected', v_inc.title, case p_decision when 'rejected' then 'Evidence rejected: ' else 'More evidence requested: ' end || v_e.review_reason, v_e.incident_id,
            'evidence:' || p_evidence || ':review', 'Do the additional work and submit new evidence.')
    on conflict (dedupe_key) do nothing;
  end if;
  return v_e;
end $$;

create or replace function public.resolve_incident(p_incident uuid, p_note text, p_exception text default null) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_row incidents; v_performer uuid; v_started timestamptz; v_hours numeric;
begin
  perform public.require_manager();
  select * into v_row from incidents where id = p_incident for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_row.status = 'resolved' then return v_row; end if;
  select coalesce((select assigned_to from actions where incident_id = p_incident and assigned_to is not null order by updated_at desc limit 1), v_row.assigned_to) into v_performer;
  if v_row.priority in ('P1','P2') then
    if v_performer is not null and v_performer = auth.uid() then raise exception 'self_verification' using errcode = '22023'; end if;
    if not exists (select 1 from evidence where incident_id = p_incident and status = 'approved') then
      if p_exception is not null and length(btrim(p_exception)) >= 10 and public.app_role() = 'admin' then
        update incidents set resolution_exception = btrim(p_exception) where id = p_incident;
        insert into incident_events(incident_id, event_type, description, metadata, actor_id)
        values (p_incident, 'exception_recorded', 'Resolved without approved evidence (administrator exception)', jsonb_build_object('reason', btrim(p_exception)), auth.uid());
      else raise exception 'evidence_required' using errcode = '22023'; end if;
    end if;
  end if;
  update incidents set status = 'resolved', resolved_at = now(), resolved_by = v_performer, verified_by = auth.uid(),
    resolution_note = nullif(btrim(coalesce(p_note, '')), ''), verification_status = case when exists (select 1 from evidence where incident_id = p_incident and status = 'approved') then 'approved' else verification_status end
  where id = p_incident returning * into v_row;
  update actions set status = 'resolved' where incident_id = p_incident and status <> 'resolved';
  v_hours := round(extract(epoch from (v_row.resolved_at - v_row.first_detected_at)) / 3600, 2);
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'resolved', 'Resolved and verified', jsonb_build_object('resolved_by', v_performer, 'verified_by', auth.uid(), 'hours_to_resolve', v_hours, 'note', v_row.resolution_note), auth.uid());
  perform public.notify_recipients(p_incident, 'incident_resolved', v_row.title, 'Incident resolved and verified.', 'incident:' || p_incident || ':resolved:' ||
    (select count(*) from incident_events where incident_id = p_incident and event_type = 'resolved'), false, array[v_performer]::uuid[], null);
  return v_row;
end $$;

create or replace function public.reopen_incident(p_incident uuid, p_reason text) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_row incidents; v_old incident_status;
begin
  perform public.require_manager();
  if p_reason is null or length(btrim(p_reason)) < 5 or length(p_reason) > 1000 then raise exception 'reason_required' using errcode = '22023'; end if;
  select status into v_old from incidents where id = p_incident for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_old not in ('resolved','dismissed') then raise exception 'invalid_input' using errcode = '22023'; end if;
  update incidents set status = 'investigating', resolved_at = null, resolved_by = null, verified_by = null, resolution_note = null, resolution_exception = null, verification_status = 'not_submitted'
  where id = p_incident returning * into v_row;
  update actions set status = 'in_progress' where incident_id = p_incident and status = 'resolved';
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'reopened', 'Incident reopened', jsonb_build_object('reason', btrim(p_reason), 'from', v_old), auth.uid());
  perform public.notify_recipients(p_incident, 'incident_reopened', v_row.title, 'Incident reopened. Reason: ' || btrim(p_reason),
    'incident:' || p_incident || ':reopen:' || (select count(*) from incident_events where incident_id = p_incident and event_type = 'reopened'), false, array[v_row.assigned_to]::uuid[], 'Review and resume work.');
  return v_row;
end $$;

-- Idempotent: one notification per overdue action per due date. Safe to call on every dashboard load.
create or replace function public.generate_overdue_notifications() returns int language plpgsql security definer set search_path = public as $$
declare a record; n int := 0;
begin
  perform public.require_operate();
  for a in select ac.id, ac.incident_id, ac.title, ac.due_date, ac.assigned_to from actions ac
           where ac.status <> 'resolved' and ac.due_date < current_date and ac.incident_id is not null loop
    n := n + public.notify_recipients(a.incident_id, 'action_overdue', a.title, 'Task was due ' || a.due_date::text || ' and is not resolved.',
      'action:' || a.id || ':overdue:' || a.due_date::text, false, array[a.assigned_to]::uuid[], 'Follow up on the overdue task.');
  end loop;
  return n;
end $$;

do $$ declare f text; begin
  foreach f in array array['app_scope_region()','app_store()','require_operate()','require_manager()','can_view_evidence(uuid)','can_upload_evidence(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
  foreach f in array array['notify_recipients(uuid,text,text,text,text,boolean,uuid[],text)','forbid_event_update()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['acknowledge_notification(uuid)','set_incident_status(uuid,incident_status)','assign_incident(uuid,uuid)','add_incident_note(uuid,text)',
    'create_incident_action(uuid,text,text,department_type,uuid,severity_level,date)','set_action_status(uuid,action_status)','set_incident_priority(uuid,priority_level,text)',
    'register_evidence(uuid,uuid,text,text,text,text,text,int)','request_verification(uuid,text)','review_evidence(uuid,text,text)','resolve_incident(uuid,text,text)',
    'reopen_incident(uuid,text)','generate_overdue_notifications()'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ---------- private storage for evidence (Supabase only; skipped on plain Postgres) ----------
do $$ begin
  if to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null then
    insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
    values ('evidence', 'evidence', false, 10485760, array['image/jpeg','image/png','image/webp','application/pdf','text/plain'])
    on conflict (id) do update set public = false, file_size_limit = 10485760, allowed_mime_types = excluded.allowed_mime_types;
    drop policy if exists evidence_obj_select on storage.objects;
    drop policy if exists evidence_obj_insert on storage.objects;
    create policy evidence_obj_select on storage.objects for select to authenticated
      using (bucket_id = 'evidence' and public.can_view_evidence(((storage.foldername(name))[1])::uuid));
    create policy evidence_obj_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'evidence' and public.can_upload_evidence(((storage.foldername(name))[1])::uuid));
  end if;
end $$;
