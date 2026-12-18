-- Stage 7: store/region-scoped READ access, scoped WRITES, tighter evidence/storage policies.
--
-- Scope model (uses columns added in stage 6; nothing new on `users`):
--   admin                         -> whole network, always
--   anyone with users.store_id    -> that store only
--   else users.scope_region       -> stores in that region
--   else manager/analyst/viewer   -> whole network (unchanged behaviour for existing users; assign a scope to restrict)
--   else store_ops                -> NOTHING until a store is assigned (least privilege: store staff must be tied to a store)
-- Service role (ingestion, demo seeding, migrations) is not a user session and is not restricted.

create or replace function public.user_can_see_store(p_user uuid, p_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when u.role = 'admin' then true
      when u.store_id is not null then s.id = u.store_id
      when u.scope_region is not null then s.region = u.scope_region
      else u.role <> 'store_ops'
    end
    from public.users u, public.stores s where u.id = p_user and s.id = p_store), false) $$;
create or replace function public.can_see_store(p_store uuid) returns boolean language sql stable security definer set search_path = public as
$$ select public.user_can_see_store(auth.uid(), p_store) $$;
create or replace function public.can_see_incident(p_incident uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.incidents i where i.id = p_incident and public.can_see_store(i.store_id)) $$;
-- Regional documents (reports): network-level (region null) only for users who are not region/store scoped.
create or replace function public.can_see_region(p_region text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case
      when u.role = 'admin' then true
      when u.store_id is not null then p_region is not null and p_region = (select s.region from public.stores s where s.id = u.store_id)
      when u.scope_region is not null then p_region is not null and p_region = u.scope_region
      else u.role <> 'store_ops' end
    from public.users u where u.id = auth.uid()), false) $$;

-- ---------- read policies ----------
do $$ declare t text; begin
  foreach t in array array['stores','feedback','incidents','incident_feedback','incident_events','actions','notes','reports','ingestion_jobs','signal_feedback','classification_corrections'] loop
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
  end loop;
end $$;
create policy stores_read on public.stores for select to authenticated using (public.can_see_store(id));
create policy feedback_read on public.feedback for select to authenticated using (public.can_see_store(store_id));
create policy incidents_read on public.incidents for select to authenticated using (public.can_see_store(store_id));
create policy incident_feedback_read on public.incident_feedback for select to authenticated using (public.can_see_incident(incident_id));
create policy incident_events_read on public.incident_events for select to authenticated using (public.can_see_incident(incident_id));
create policy actions_read on public.actions for select to authenticated using (incident_id is null and public.app_role() <> 'store_ops' or public.can_see_incident(incident_id));
create policy notes_read on public.notes for select to authenticated using (public.can_see_incident(incident_id));
create policy signal_feedback_read on public.signal_feedback for select to authenticated using (public.can_see_incident(incident_id));
create policy classification_corrections_read on public.classification_corrections for select to authenticated
  using (exists (select 1 from public.feedback f where f.id = feedback_id and public.can_see_store(f.store_id)));
create policy reports_read on public.reports for select to authenticated using (public.can_see_region(region));
create policy ingestion_jobs_read on public.ingestion_jobs for select to authenticated using (public.app_role() is not null and public.app_role() <> 'store_ops');

-- Broadcast notifications (user_id null, e.g. emerging signals) carry incident titles: they must follow the same scope as the incident they describe.
drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications for select to authenticated
  using (public.app_role() is not null and (user_id = auth.uid() or (user_id is null and (incident_id is null or public.can_see_incident(incident_id)))));

-- the direct-update policy on feedback must respect scope too
drop policy if exists feedback_write on public.feedback;
create policy feedback_write on public.feedback for update to authenticated using (public.can_write() and public.can_see_store(store_id)) with check (public.can_write() and public.can_see_store(store_id));

-- ---------- scoped writes (the SECURITY DEFINER functions bypass RLS, so scope is enforced by triggers) ----------
create or replace function public.enforce_store_scope() returns trigger language plpgsql security definer set search_path = public as $$
declare v_store uuid; v_assignee uuid; j jsonb := to_jsonb(new);
begin
  if auth.uid() is null then return new; end if;                          -- service role / migrations: not a user session
  if tg_table_name = 'incidents' then v_store := new.store_id;
  elsif j->>'incident_id' is not null then select store_id into v_store from public.incidents where id = (j->>'incident_id')::uuid;
  end if;
  if v_store is not null and not public.can_see_store(v_store) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if tg_table_name in ('incidents', 'actions') and j->>'assigned_to' is not null and v_store is not null then
    v_assignee := (j->>'assigned_to')::uuid;
    if not public.user_can_see_store(v_assignee, v_store) then raise exception 'invalid_assignee' using errcode = '22023'; end if;   -- cannot hand work to someone who cannot see it
  end if;
  return new;
end $$;
revoke all on function public.enforce_store_scope() from public, anon, authenticated;
do $$ declare t text; begin
  foreach t in array array['incidents','actions','notes','incident_events','evidence'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_store_scope', t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.enforce_store_scope()', t || '_store_scope', t);
  end loop;
end $$;


-- ---------- scope check up front (so validation errors never run before the permission check) ----------
create or replace function public.require_incident_scope(p_incident uuid) returns void language plpgsql stable security definer set search_path = public as $$
begin if p_incident is null or not public.can_see_incident(p_incident) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if; end $$;
revoke all on function public.require_incident_scope(uuid) from public, anon;
grant execute on function public.require_incident_scope(uuid) to authenticated, service_role;

-- FOR ALL policies also grant SELECT; replace them with write-only policies so the scoped read policies above are the only read path
drop policy if exists stores_write on public.stores;
create policy stores_insert on public.stores for insert to authenticated with check (public.is_manager());
create policy stores_update on public.stores for update to authenticated using (public.is_manager() and public.can_see_store(id)) with check (public.is_manager() and public.can_see_store(id));
create policy stores_delete on public.stores for delete to authenticated using (public.is_manager() and public.can_see_store(id));
drop policy if exists incident_feedback_write on public.incident_feedback;
create policy incident_feedback_insert on public.incident_feedback for insert to authenticated with check (public.is_manager() and public.can_see_incident(incident_id));
create policy incident_feedback_update on public.incident_feedback for update to authenticated using (public.is_manager() and public.can_see_incident(incident_id)) with check (public.is_manager() and public.can_see_incident(incident_id));
create policy incident_feedback_delete on public.incident_feedback for delete to authenticated using (public.is_manager() and public.can_see_incident(incident_id));

create or replace function public.set_incident_priority(p_incident uuid, p_priority priority_level, p_reason text) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_old priority_level; v_sys priority_level; v_row incidents; v_n int;
begin
  perform public.require_manager();
  perform public.require_incident_scope(p_incident);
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

create or replace function public.resolve_incident(p_incident uuid, p_note text, p_exception text default null) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_row incidents; v_performer uuid; v_started timestamptz; v_hours numeric;
begin
  perform public.require_manager();
  perform public.require_incident_scope(p_incident);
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
  perform public.require_incident_scope(p_incident);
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

create or replace function public.request_verification(p_incident uuid, p_note text) returns incidents
language plpgsql security definer set search_path = public as $$
declare v_row incidents; v_n int;
begin
  perform public.require_operate();
  perform public.require_incident_scope(p_incident);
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
  perform public.require_incident_scope((select incident_id from public.evidence where id = p_evidence));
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

-- ---------- evidence + storage: scope AND assignment ----------
create or replace function public.can_view_evidence(p_incident uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.can_see_incident(p_incident) and (public.is_manager()
      or exists (select 1 from incidents i where i.id = p_incident and i.assigned_to = auth.uid())
      or exists (select 1 from actions a where a.incident_id = p_incident and a.assigned_to = auth.uid())
      or exists (select 1 from evidence e where e.incident_id = p_incident and e.uploaded_by = auth.uid())) $$;
create or replace function public.can_upload_evidence(p_incident uuid) returns boolean language sql stable security definer set search_path = public as $$
  select public.can_write() and public.can_see_incident(p_incident) and (public.is_manager()
      or exists (select 1 from incidents i where i.id = p_incident and i.assigned_to = auth.uid())
      or exists (select 1 from actions a where a.incident_id = p_incident and a.assigned_to = auth.uid())) $$;
-- Storage object names must be exactly '<incident uuid>/<file>' (one level), so the folder check cannot be bypassed by odd paths.
create or replace function public.evidence_object_incident(p_name text) returns uuid language sql immutable as $$
  select case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]{1,200}$' then split_part(p_name, '/', 1)::uuid end $$;

do $$ begin
  if to_regclass('storage.buckets') is not null and to_regclass('storage.objects') is not null then
    drop policy if exists evidence_obj_select on storage.objects;
    drop policy if exists evidence_obj_insert on storage.objects;
    create policy evidence_obj_select on storage.objects for select to authenticated
      using (bucket_id = 'evidence' and public.can_view_evidence(public.evidence_object_incident(name)));
    create policy evidence_obj_insert on storage.objects for insert to authenticated
      with check (bucket_id = 'evidence' and public.can_upload_evidence(public.evidence_object_incident(name)));
    -- Deliberately NO update/delete policies: evidence objects are write-once for users. Orphans from a refused upload are removed by the server (service role).
  end if;
end $$;
do $$ declare f text; begin
  foreach f in array array['user_can_see_store(uuid,uuid)','can_see_store(uuid)','can_see_incident(uuid)','can_see_region(text)','evidence_object_incident(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;
