-- Stage 3: incident operations. Additive only: no tables or columns are changed or dropped.
-- All mutation functions are SECURITY INVOKER, so the existing RLS policies remain the authorization boundary.
-- Each function runs in one transaction: the change and its audit event commit or roll back together.

create or replace function public.is_assignable(p_user uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.users where id = p_user and role in ('admin','manager','analyst','store_ops')) $$;

-- Names/roles of users who can own work. Visible to any provisioned user (needed to show note authors and owners).
create or replace function public.list_assignable_users() returns table(id uuid, name text, role user_role)
language sql stable security definer set search_path = public as
$$ select u.id, u.name, u.role from public.users u
   where public.app_role() is not null and u.role in ('admin','manager','analyst','store_ops') order by u.name $$;

create or replace function public.set_incident_status(p_incident uuid, p_status incident_status) returns incidents
language plpgsql security invoker set search_path = public as $$
declare v_old incident_status; v_row incidents;
begin
  select status into v_old from incidents where id = p_incident for update;   -- RLS: invisible/unwritable rows are "not found"
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if v_old = p_status then select * into v_row from incidents where id = p_incident; return v_row; end if;
  update incidents set status = p_status,
    resolved_at = case when p_status = 'resolved' then now() when v_old = 'resolved' then null else resolved_at end
  where id = p_incident returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, case when p_status = 'resolved' then 'resolved' else 'status_changed' end,
          'Status changed from ' || v_old || ' to ' || p_status, jsonb_build_object('from', v_old, 'to', p_status), auth.uid());
  return v_row;
end $$;

create or replace function public.assign_incident(p_incident uuid, p_assignee uuid) returns incidents
language plpgsql security invoker set search_path = public as $$
declare v_old uuid; v_row incidents;
begin
  select assigned_to into v_old from incidents where id = p_incident for update;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if p_assignee is not null and not public.is_assignable(p_assignee) then raise exception 'invalid_assignee' using errcode = '22023'; end if;
  if v_old is not distinct from p_assignee then select * into v_row from incidents where id = p_incident; return v_row; end if;
  update incidents set assigned_to = p_assignee where id = p_incident returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'owner_assigned', case when p_assignee is null then 'Owner removed' else 'Owner assigned' end,
          jsonb_build_object('from', v_old, 'to', p_assignee), auth.uid());
  return v_row;
end $$;

create or replace function public.add_incident_note(p_incident uuid, p_content text) returns notes
language plpgsql security invoker set search_path = public as $$
declare v_row notes;
begin
  if p_content is null or length(btrim(p_content)) = 0 or length(p_content) > 4000 then raise exception 'invalid_input' using errcode = '22023'; end if;
  if not exists (select 1 from incidents where id = p_incident) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  insert into notes(incident_id, user_id, content) values (p_incident, auth.uid(), btrim(p_content)) returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'note_added', 'Note added', jsonb_build_object('note_id', v_row.id), auth.uid());
  return v_row;
end $$;

create or replace function public.create_incident_action(p_incident uuid, p_title text, p_description text, p_department department_type,
  p_assignee uuid, p_priority severity_level, p_due date) returns actions
language plpgsql security invoker set search_path = public as $$
declare v_row actions;
begin
  if p_title is null or length(btrim(p_title)) = 0 or length(p_title) > 200 or length(coalesce(p_description, '')) > 4000 then raise exception 'invalid_input' using errcode = '22023'; end if;
  if not exists (select 1 from incidents where id = p_incident) then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  if p_assignee is not null and not public.is_assignable(p_assignee) then raise exception 'invalid_assignee' using errcode = '22023'; end if;
  insert into actions(incident_id, title, description, department, assigned_to, priority, due_date, created_by)
  values (p_incident, btrim(p_title), nullif(btrim(coalesce(p_description, '')), ''), p_department, p_assignee, p_priority, p_due, auth.uid()) returning * into v_row;
  insert into incident_events(incident_id, event_type, description, metadata, actor_id)
  values (p_incident, 'action_started', 'Action created: ' || v_row.title, jsonb_build_object('action_id', v_row.id), auth.uid());
  return v_row;
end $$;

create or replace function public.set_action_status(p_action uuid, p_status action_status) returns actions
language plpgsql security invoker set search_path = public as $$
declare v_row actions;
begin
  update actions set status = p_status where id = p_action returning * into v_row;
  if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
  return v_row;
end $$;

do $$ declare f text; begin
  foreach f in array array['is_assignable(uuid)','list_assignable_users()','set_incident_status(uuid,incident_status)','assign_incident(uuid,uuid)','add_incident_note(uuid,text)',
    'create_incident_action(uuid,text,text,department_type,uuid,severity_level,date)','set_action_status(uuid,action_status)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;
