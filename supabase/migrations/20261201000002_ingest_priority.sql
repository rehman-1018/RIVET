-- Stage 6: ingest_batch now stores the priority decision and raises per-recipient emergency alerts for P1 incidents (same transaction).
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
    select system_priority, priority_overridden into v_old_sys, v_old_ovr from incidents where dedupe_key = r->>'dedupe_key';
    v_new_p := coalesce(r->>'priority','P3')::priority_level;
    insert into incidents(title, category, severity, confidence, store_id, region, department, status, first_detected_at,
      last_observed_at, baseline_count, observed_count, anomaly_score, corroboration_score, summary, dedupe_key, is_signal,
      signal_detected_at, conventional_threshold_at, detection_lead_hours, baseline_source, priority_score, priority_factors,
      resolved_at, is_demo, priority, system_priority, priority_reason, priority_rule, priority_decision)
    values (r->>'title', (r->>'category')::feedback_category, (r->>'severity')::severity_level, (r->>'confidence')::numeric,
      v_store, r->>'region', (r->>'department')::department_type, coalesce(r->>'status','new')::incident_status,
      (r->>'first_detected_at')::timestamptz, (r->>'last_observed_at')::timestamptz, (r->>'baseline_count')::numeric,
      (r->>'observed_count')::int, (r->>'anomaly_score')::numeric, (r->>'corroboration_score')::numeric, r->>'summary',
      r->>'dedupe_key', coalesce((r->>'is_signal')::boolean, false), (r->>'signal_detected_at')::timestamptz,
      (r->>'conventional_threshold_at')::timestamptz, (r->>'detection_lead_hours')::numeric, r->>'baseline_source',
      (r->>'priority_score')::smallint, coalesce(r->'priority_factors','[]'::jsonb), (r->>'resolved_at')::timestamptz, v_demo,
      v_new_p, v_new_p, r->>'priority_reason', r->>'priority_rule', coalesce(r->'priority_decision','[]'::jsonb))
    on conflict (dedupe_key) do update set
      last_observed_at = greatest(incidents.last_observed_at, excluded.last_observed_at),
      observed_count = excluded.observed_count, anomaly_score = excluded.anomaly_score,
      corroboration_score = excluded.corroboration_score, priority_score = excluded.priority_score,
      priority_factors = excluded.priority_factors, summary = excluded.summary,
      is_signal = incidents.is_signal or excluded.is_signal,
      signal_detected_at = coalesce(incidents.signal_detected_at, excluded.signal_detected_at),
      conventional_threshold_at = coalesce(incidents.conventional_threshold_at, excluded.conventional_threshold_at),
      detection_lead_hours = coalesce(incidents.detection_lead_hours, excluded.detection_lead_hours)
      -- status, assigned_to and human priority overrides are operator-owned and never overwritten by re-ingestion
    returning id, (xmax = 0) into v_inc, v_inserted;

    -- Re-ingestion can only ESCALATE the system assessment (never silently lower it), and never touches a human override.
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
