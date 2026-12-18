-- Stage 5 audit corrections. Additive: replaces two functions and adds one; no tables, columns or constraints change.
-- Both functions stay SECURITY INVOKER, so the existing RLS policies remain the authorization boundary.

-- 1. set_action_status now writes an audit event, in the same transaction as the status update.
--    Follows set_incident_status: row locked FOR UPDATE to read the true previous status; a no-op change writes no event;
--    RLS-invisible/unwritable rows are "not found". The event type is the existing 'status_changed' (the incident_events
--    CHECK list is unchanged); metadata.action_id tells it apart from incident status changes.
--    Limitation: incident_events.incident_id is NOT NULL, so an action with no incident (not creatable through the app)
--    is updated without an event.
create or replace function public.set_action_status(p_action uuid, p_status action_status) returns actions
language plpgsql security invoker set search_path = public as $$
declare v_old action_status; v_inc uuid; v_title text; v_row actions;
begin
  select status, incident_id, title into v_old, v_inc, v_title from actions where id = p_action for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_old = p_status then select * into v_row from actions where id = p_action; return v_row; end if;
  update actions set status = p_status where id = p_action returning * into v_row;
  if v_inc is not null then
    insert into incident_events(incident_id, event_type, description, metadata, actor_id, created_at)
    values (v_inc, 'status_changed', 'Action "' || v_title || '" status changed from ' || v_old || ' to ' || p_status,
            jsonb_build_object('action_id', p_action, 'from', v_old, 'to', p_status), auth.uid(), now());
  end if;
  return v_row;
end $$;

-- 2. Scout rate limit enforced atomically at write time. The app-level check before the investigation is only a cheap early
--    exit; concurrent requests could all pass it. This function serialises per user (transaction-scoped advisory lock),
--    re-counts, and inserts the question/answer pair only if the user is still under the limit.
create or replace function public.scout_record_turn(p_session uuid, p_question text, p_answer_summary text, p_answer jsonb,
  p_max int, p_window_minutes int) returns uuid
language plpgsql security invoker set search_path = public as $$
declare v_uid uuid := auth.uid(); v_used int; v_assistant uuid; v_t timestamptz := clock_timestamp();
begin
  if v_uid is null then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended('scout_rate:' || v_uid::text, 0));
  select count(*) into v_used from scout_messages
    where user_id = v_uid and role = 'user' and created_at >= v_t - make_interval(mins => p_window_minutes);
  if v_used >= p_max then raise exception 'rate_limited' using errcode = 'P0001'; end if;
  insert into scout_messages(user_id, session_id, role, content, sources, created_at)
  values (v_uid, p_session, 'user', p_question, '[]'::jsonb, v_t);
  insert into scout_messages(user_id, session_id, role, content, sources, created_at)
  values (v_uid, p_session, 'assistant', p_answer_summary, p_answer, v_t + interval '1 millisecond') returning id into v_assistant;
  return v_assistant;
end $$;

do $$ declare f text; begin
  foreach f in array array['set_action_status(uuid,action_status)','scout_record_turn(uuid,text,text,jsonb,int,int)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
