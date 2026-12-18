-- Phase 1 R5 Completion & Security Hardening (additive, local-only until owner review)

-- 1. Hide customer phone PII & customer rows on public.users from non-admin staff
drop policy if exists users_read on public.users;
create policy users_read on public.users for select to authenticated using (
  id = auth.uid()
  or public.app_role() = 'admin'
  or (public.is_manager() and account_type = 'staff')
);

-- 2. Block authenticated clients from spoofing verified phone/email identity fields directly via RLS updates
create or replace function public.protect_customer_verification_fields()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' or current_setting('request.jwt.claim.role', true) = 'authenticated' then
    if new.user_id is distinct from old.user_id
       or new.phone_verified is distinct from old.phone_verified
       or new.phone_e164 is distinct from old.phone_e164
       or new.email is distinct from old.email then
      raise exception 'cannot_modify_verified_contact_fields' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists customers_protect_verified_fields on public.customers;
create trigger customers_protect_verified_fields
  before update on public.customers
  for each row execute function public.protect_customer_verification_fields();

create or replace function public.protect_user_phone_fields()
returns trigger language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' or current_setting('request.jwt.claim.role', true) = 'authenticated' then
    if new.phone_e164 is distinct from old.phone_e164
       or new.phone_verified is distinct from old.phone_verified then
      raise exception 'cannot_modify_verified_phone_fields' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists users_protect_phone_fields on public.users;
create trigger users_protect_phone_fields
  before update on public.users
  for each row execute function public.protect_user_phone_fields();

-- 3. Allow cancelled_opt_out on sms_outbox cleanly alongside atomic claiming
alter table public.sms_outbox
  drop constraint if exists sms_outbox_status_check;
alter table public.sms_outbox
  add constraint sms_outbox_status_check
  check (status in ('pending','processing','sent','failed','skipped_unconfigured','cancelled_opt_out'));

-- 4. Customer-safe portal RPCs (strict projection, zero staff/internal PII or ML scores)
create or replace function public.list_portal_categories()
returns table (
  issue_type_id text,
  issue_type text,
  description text,
  owner_function text
)
language sql stable security definer set search_path = public as $$
  select t.issue_type_id, t.issue_type, t.description, t.owner_function
  from public.issue_taxonomy t
  where t.is_actionable_category = 1
  order by t.issue_type_id;
$$;
revoke all on function public.list_portal_categories() from public;
grant execute on function public.list_portal_categories() to anon, authenticated, service_role;

create or replace function public.list_customer_submissions_with_status()
returns table (
  id uuid,
  store_id uuid,
  city text,
  original_text text,
  rating smallint,
  optional_category text,
  processing_status text,
  created_at timestamptz,
  store_code text,
  store_name text,
  incident_status text,
  incident_resolved_at timestamptz,
  incident_summary_status text
)
language sql stable security definer set search_path = public as $$
  select
    cs.id,
    cs.store_id,
    cs.city,
    cs.original_text,
    cs.rating::smallint,
    cs.optional_category,
    cs.processing_status,
    cs.created_at,
    st.store_code,
    st.store_name,
    inc.status::text as incident_status,
    inc.resolved_at as incident_resolved_at,
    case
      when inc.status = 'resolved' then 'Resolved by store team'
      when inc.status in ('acknowledged','investigating','escalated') then 'Under investigation'
      when inc.status = 'new' then 'Queued for store review'
      else null
    end as incident_summary_status
  from public.customer_submissions cs
  left join public.stores st on st.id = cs.store_id
  left join lateral (
    select i.status, i.resolved_at
    from public.incident_feedback inf
    join public.incidents i on i.id = inf.incident_id
    where cs.feedback_id is not null and inf.feedback_id = cs.feedback_id
    order by i.last_observed_at desc
    limit 1
  ) inc on true
  where cs.customer_id = auth.uid()
    and exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.account_type = 'customer'
        and u.account_status = 'approved'
        and u.is_active = true
    )
  order by cs.created_at desc
  limit 50;
$$;
revoke all on function public.list_customer_submissions_with_status() from public, anon;
grant execute on function public.list_customer_submissions_with_status() to authenticated, service_role;

-- 5. Preserve exact source_channel in ingest_batch (e.g. 'qr_feedback' vs 'portal')
create or replace function public.ingest_batch(p_job jsonb, p_feedback jsonb, p_incidents jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_demo boolean := coalesce((p_job->>'is_demo')::boolean, false);
  v_total int := jsonb_array_length(coalesce(p_feedback, '[]'::jsonb));
  v_job uuid; v_saved int := 0; v_new_inc int := 0; v_new_sig int := 0;
  r jsonb; v_store uuid; v_inc uuid; v_inserted boolean; v_old_sys priority_level; v_old_ovr boolean; v_new_p priority_level; v_n int;
begin
  insert into ingestion_jobs(file_name, source, status, records_processed, records_rejected, errors, is_demo)
  values (coalesce(p_job->>'file_name','batch'), coalesce(p_job->>'source','api'), 'processing',
          coalesce((p_job->>'records_processed')::int, v_total), coalesce((p_job->>'records_rejected')::int, 0),
          coalesce(p_job->'errors','[]'::jsonb), v_demo)
  returning id into v_job;

  with src as (
    select * from jsonb_to_recordset(p_feedback) as x(
      external_id text, store_code text, channel text, source_channel text, original_text text,
      normalized_text text, language text, rating int, ts timestamptz, category text, severity text, actionable text,
      department text, confidence numeric, content_hash text,
      issue_type_id text, actionable_flag smallint, model_version text, prediction_evidence jsonb,
      data_source text, is_synthetic boolean
    )
  ), ins as (
    insert into feedback(external_id, store_id, channel, source_channel, original_text, normalized_text, language, rating, "timestamp",
      category, severity, actionable, department, confidence, content_hash, processing_status, ingestion_job_id, is_demo,
      issue_type_id, actionable_flag, model_version, prediction_evidence, data_source, is_synthetic)
    select s.external_id, st.id, s.channel::channel_type, coalesce(nullif(s.source_channel, ''), s.channel),
      s.original_text, s.normalized_text, s.language, s.rating, s.ts,
      s.category::feedback_category, s.severity::severity_level, s.actionable::actionability, s.department::department_type,
      s.confidence, s.content_hash, 'processed', v_job, v_demo,
      s.issue_type_id, s.actionable_flag, s.model_version, s.prediction_evidence,
      coalesce(s.data_source, 'operational'), coalesce(s.is_synthetic, v_demo)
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
    select system_priority, priority_overridden into v_old_sys, v_old_ovr from incidents where dedupe_key = r->>'dedupe_key';
    v_new_p := coalesce(r->>'priority','P3')::priority_level;
    insert into incidents(title, category, severity, confidence, store_id, region, department, status, first_detected_at,
      last_observed_at, baseline_count, observed_count, anomaly_score, corroboration_score, summary, dedupe_key, is_signal,
      signal_detected_at, conventional_threshold_at, detection_lead_hours, baseline_source, priority_score, priority_factors,
      resolved_at, is_demo, priority, system_priority, priority_reason, priority_rule, priority_decision,
      issue_type_id, owner_function, is_synthetic)
    values (r->>'title', (r->>'category')::feedback_category, (r->>'severity')::severity_level, (r->>'confidence')::numeric,
      v_store, r->>'region', (r->>'department')::department_type, coalesce(r->>'status','new')::incident_status,
      (r->>'first_detected_at')::timestamptz, (r->>'last_observed_at')::timestamptz, (r->>'baseline_count')::numeric,
      (r->>'observed_count')::int, (r->>'anomaly_score')::numeric, (r->>'corroboration_score')::numeric, r->>'summary',
      r->>'dedupe_key', coalesce((r->>'is_signal')::boolean, false), (r->>'signal_detected_at')::timestamptz,
      (r->>'conventional_threshold_at')::timestamptz, (r->>'detection_lead_hours')::numeric, r->>'baseline_source',
      (r->>'priority_score')::smallint, coalesce(r->'priority_factors','[]'::jsonb), (r->>'resolved_at')::timestamptz, v_demo,
      v_new_p, v_new_p, r->>'priority_reason', r->>'priority_rule', coalesce(r->'priority_decision','[]'::jsonb),
      r->>'issue_type_id', r->>'owner_function', coalesce((r->>'is_synthetic')::boolean, v_demo))
    on conflict (dedupe_key) do update set
      last_observed_at = greatest(incidents.last_observed_at, excluded.last_observed_at),
      observed_count = excluded.observed_count, anomaly_score = excluded.anomaly_score,
      corroboration_score = excluded.corroboration_score, priority_score = excluded.priority_score,
      priority_factors = excluded.priority_factors, summary = excluded.summary,
      is_signal = incidents.is_signal or excluded.is_signal,
      signal_detected_at = coalesce(incidents.signal_detected_at, excluded.signal_detected_at),
      conventional_threshold_at = coalesce(incidents.conventional_threshold_at, excluded.conventional_threshold_at),
      detection_lead_hours = coalesce(incidents.detection_lead_hours, excluded.detection_lead_hours),
      issue_type_id = coalesce(incidents.issue_type_id, excluded.issue_type_id),
      owner_function = coalesce(incidents.owner_function, excluded.owner_function)
    returning id, (xmax = 0) into v_inc, v_inserted;

    if not v_inserted and v_old_sys is not null and v_new_p < v_old_sys then
      update incidents set system_priority = v_new_p, priority_reason = r->>'priority_reason', priority_rule = r->>'priority_rule',
        priority_decision = coalesce(r->'priority_decision','[]'::jsonb), severity = greatest(severity, (r->>'severity')::severity_level),
        priority = case when v_old_ovr then priority else v_new_p end where id = v_inc and status not in ('resolved','dismissed');
      if found and not v_old_ovr then
        insert into incident_events(incident_id, event_type, description, metadata)
        values (v_inc, 'priority_changed', 'System priority escalated from ' || v_old_sys || ' to ' || v_new_p, jsonb_build_object('from', v_old_sys, 'to', v_new_p, 'reason', r->>'priority_reason', 'by', 'system'));
        select count(*) into v_n from incident_events where incident_id = v_inc and event_type = 'priority_changed';
        perform public.notify_recipients(v_inc, case when v_new_p = 'P1' then 'critical_incident' else 'priority_escalated' end, r->>'title',
          r->>'priority_reason', 'incident:' || v_inc::text || ':sysprio:' || v_n, v_new_p = 'P1', '{}', case when v_new_p = 'P1' then 'Assign an owner and begin the response now.' else null end);
      end if;
    end if;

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
      if v_new_p = 'P1' and r->>'status' is distinct from 'resolved' then
        perform public.notify_recipients(v_inc, 'critical_incident', r->>'title', r->>'priority_reason', 'incident:' || v_inc::text || ':created', true, '{}', 'Assign an owner and begin the response now.');
      elsif coalesce((r->>'is_signal')::boolean, false) then
        insert into notifications(type, title, body, incident_id, dedupe_key)
        values ('signal_detected', r->>'title', r->>'summary', v_inc, 'incident:' || v_inc::text || ':created')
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

revoke all on function public.ingest_batch(jsonb, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_batch(jsonb, jsonb, jsonb) to service_role;

-- 6. Restore Stage 8 scope & store guards in decide_registration_request
create or replace function public.decide_registration_request(
  p_request_id uuid,
  p_decision text,
  p_approved_role user_role default null,
  p_region text default null,
  p_store_id uuid default null,
  p_reason text default null
)
returns public.registration_requests
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_actor_role user_role := public.app_role();
  v_req public.registration_requests%rowtype;
  v_final_role user_role;
  v_final_region text;
  v_final_store uuid;
  v_store_region text;
begin
  if v_actor is null or v_actor_role not in ('admin','manager') then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'invalid_decision' using errcode = '22023';
  end if;

  select * into v_req from registration_requests where id = p_request_id for update;
  if not found then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if v_req.user_id = v_actor then
    raise exception 'self_approval_forbidden' using errcode = '42501';
  end if;
  if v_req.status <> 'pending' then
    raise exception 'already_decided' using errcode = '22023';
  end if;

  if v_actor_role = 'manager' then
    if not public.can_review_request(v_req.requested_role, v_req.requested_region, v_req.requested_store_id) then
      raise exception 'not_permitted_or_not_found' using errcode = '42501';
    end if;
  end if;

  if p_decision = 'approved' then
    v_final_role := coalesce(p_approved_role, v_req.requested_role);
    if v_actor_role = 'manager' and v_final_role in ('admin','manager') then
      raise exception 'role_escalation_forbidden' using errcode = '42501';
    end if;
    v_final_store := coalesce(p_store_id, v_req.requested_store_id);
    if v_final_store is not null then
      select region into v_store_region from stores where id = v_final_store;
      if not found then raise exception 'invalid_input' using errcode = '22023'; end if;
    end if;
    if v_final_role = 'store_ops' and v_final_store is null then
      raise exception 'store_required_for_store_ops' using errcode = '22023';
    end if;
    if v_final_role = 'admin' then
      v_final_store := null;
      v_final_region := null;
    else
      v_final_region := coalesce(nullif(btrim(coalesce(p_region, '')), ''), v_store_region, v_req.requested_region);
    end if;

    if v_actor_role = 'manager' then
      if v_final_store is not null and not public.can_see_store(v_final_store) then
        raise exception 'not_permitted_or_not_found' using errcode = '42501';
      end if;
      if public.app_store() is not null and v_final_store is distinct from public.app_store() then
        raise exception 'not_permitted_or_not_found' using errcode = '42501';
      end if;
      if public.app_scope_region() is not null and v_final_region is distinct from public.app_scope_region() then
        raise exception 'not_permitted_or_not_found' using errcode = '42501';
      end if;
    end if;

    update registration_requests set
      status = 'approved',
      approved_role = v_final_role,
      assigned_region = v_final_region,
      assigned_store_id = v_final_store,
      decided_by = v_actor,
      decided_at = now(),
      decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
    where id = v_req.id returning * into v_req;

    update users set
      role = v_final_role,
      account_status = 'approved',
      account_type = 'staff',
      is_active = true,
      scope_region = v_final_region,
      store_id = v_final_store
    where id = v_req.user_id;

    insert into user_role_audit(target_user_id, request_id, actor_id, action, details)
    values (
      v_req.user_id,
      v_req.id,
      v_actor,
      'registration_approved',
      jsonb_build_object('role', v_final_role, 'region', v_final_region, 'store_id', v_final_store, 'reason', v_req.decision_reason)
    );

    insert into notifications(user_id, type, title, body, request_id, dedupe_key, action_required)
    values (
      v_req.user_id,
      'account_approved',
      'Your RIVET account request has been approved',
      'Granted role: ' || v_final_role::text || coalesce(' · Region: ' || v_final_region, '') || '. Sign in with your verified email to open RIVET.',
      v_req.id,
      'regdecision:' || v_req.id::text || ':approved',
      'Refresh or sign in to access your workspace.'
    )
    on conflict (dedupe_key) do nothing;

    insert into email_outbox(idempotency_key, recipient_email, recipient_user_id, template, subject, payload)
    values (
      'reg_decision:' || v_req.id::text || ':approved',
      v_req.email,
      v_req.user_id,
      'approval_approved',
      'Your RIVET Account Has Been Approved',
      jsonb_build_object(
        'applicant_name', v_req.full_name,
        'approved_role', v_final_role,
        'assigned_region', v_final_region,
        'decided_at', v_req.decided_at
      )
    )
    on conflict (idempotency_key) do nothing;
  else
    update registration_requests set
      status = 'rejected',
      decided_by = v_actor,
      decided_at = now(),
      decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
    where id = v_req.id returning * into v_req;

    update users set
      role = 'viewer',
      account_status = 'rejected',
      is_active = false
    where id = v_req.user_id;

    insert into user_role_audit(target_user_id, request_id, actor_id, action, details)
    values (
      v_req.user_id,
      v_req.id,
      v_actor,
      'registration_rejected',
      jsonb_build_object('reason', v_req.decision_reason)
    );

    insert into notifications(user_id, type, title, body, request_id, dedupe_key, action_required)
    values (
      v_req.user_id,
      'account_rejected',
      'Your RIVET account request was not approved',
      coalesce(v_req.decision_reason, 'Contact a workspace administrator if you believe this was in error.'),
      v_req.id,
      'regdecision:' || v_req.id::text || ':rejected',
      'Review the decision note or contact your administrator.'
    )
    on conflict (dedupe_key) do nothing;

    insert into email_outbox(idempotency_key, recipient_email, recipient_user_id, template, subject, payload)
    values (
      'reg_decision:' || v_req.id::text || ':rejected',
      v_req.email,
      v_req.user_id,
      'approval_rejected',
      'Update on Your RIVET Account Request',
      jsonb_build_object(
        'applicant_name', v_req.full_name,
        'decision_reason', v_req.decision_reason,
        'decided_at', v_req.decided_at
      )
    )
    on conflict (idempotency_key) do nothing;
  end if;

  insert into notification_reads(notification_id, user_id, acknowledged_at)
  select n.id, n.user_id, now()
  from notifications n
  where n.request_id = v_req.id and n.type = 'account_registration' and n.user_id is not null
  on conflict (notification_id, user_id) do update set acknowledged_at = now();

  return v_req;
end $$;
