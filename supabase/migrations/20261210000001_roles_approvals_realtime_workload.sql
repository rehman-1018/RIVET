-- Stage 8: Multi-user Role Management, Self-Service Registration & Approval Workflow,
-- Realtime Notifications, and AI Workload Distribution.
-- Additive & idempotent migration compatible with existing RIVET schema and PGlite tests.

-- ---------- 1. User lifecycle, profile metadata, and active status ----------
alter table public.users
  add column if not exists account_status text not null default 'approved'
    check (account_status in ('pending','approved','rejected','suspended')),
  add column if not exists city text,
  add column if not exists department department_type,
  add column if not exists skills text[] not null default '{}'::text[],
  add column if not exists is_active boolean not null default true,
  add column if not exists last_active_at timestamptz;

create index if not exists users_status_role_idx on public.users(account_status, role, is_active);

-- Update handle_new_user: never trust client-submitted role; mark self-registered accounts pending.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_self boolean := coalesce((new.raw_user_meta_data->>'self_registered')::boolean, false);
begin
  insert into public.users(id, name, email, role, account_status, city)
  values (
    new.id,
    coalesce(nullif(btrim(new.raw_user_meta_data->>'name'), ''), split_part(new.email, '@', 1)),
    new.email,
    'viewer',
    case when v_self then 'pending' else 'approved' end,
    nullif(btrim(coalesce(new.raw_user_meta_data->>'city', '')), '')
  )
  on conflict (id) do nothing;
  return new;
end $$;

-- Core authorization helper: non-approved or inactive users receive NULL role -> denied across all RLS & RPCs.
create or replace function public.app_role() returns user_role language sql stable security definer set search_path = public as
$$ select role from public.users where id = auth.uid() and account_status = 'approved' and is_active = true $$;

create or replace function public.user_can_see_store(p_user uuid, p_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when u.account_status <> 'approved' or not u.is_active then false
      when u.role = 'admin' then true
      when u.store_id is not null then s.id = u.store_id
      when u.scope_region is not null then s.region = u.scope_region
      else u.role <> 'store_ops'
    end
    from public.users u, public.stores s where u.id = p_user and s.id = p_store), false) $$;

create or replace function public.can_see_region(p_region text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case
      when u.account_status <> 'approved' or not u.is_active then false
      when u.role = 'admin' then true
      when u.store_id is not null then p_region is not null and p_region = (select s.region from public.stores s where s.id = u.store_id)
      when u.scope_region is not null then p_region is not null and p_region = u.scope_region
      else u.role <> 'store_ops' end
    from public.users u where u.id = auth.uid()), false) $$;

create or replace function public.is_assignable(p_user uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (
  select 1 from public.users
  where id = p_user
    and account_status = 'approved'
    and is_active = true
    and role in ('admin','manager','analyst','store_ops')
) $$;

create or replace function public.list_assignable_users() returns table(id uuid, name text, role user_role)
language sql stable security definer set search_path = public as
$$ select u.id, u.name, u.role from public.users u
   where public.app_role() is not null
     and u.account_status = 'approved'
     and u.is_active = true
     and u.role in ('admin','manager','analyst','store_ops')
   order by u.name $$;

-- Prevent users from self-modifying privileged fields
drop policy if exists users_update_self on public.users;
create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid() and account_status = 'approved' and is_active = true)
  with check (
    id = auth.uid()
    and role = (select u.role from public.users u where u.id = auth.uid())
    and account_status = (select u.account_status from public.users u where u.id = auth.uid())
    and is_active = (select u.is_active from public.users u where u.id = auth.uid())
    and scope_region is not distinct from public.app_scope_region()
    and store_id is not distinct from public.app_store()
  );

-- ---------- 2. Approval Policy, Registration Requests & Role Audit ----------
create table if not exists public.approval_policy (
  role_name user_role primary key,
  allow_manager_approval boolean not null default false,
  updated_by uuid references public.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

insert into public.approval_policy(role_name, allow_manager_approval) values
  ('admin', false),
  ('manager', false),
  ('analyst', true),
  ('store_ops', true),
  ('viewer', true)
on conflict (role_name) do nothing;

create table if not exists public.registration_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references public.users(id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) between 2 and 120),
  email text not null,
  requested_role user_role not null check (requested_role in ('admin','manager','analyst','store_ops')),
  city text not null check (length(btrim(city)) between 2 and 80),
  requested_region text,
  requested_store_id uuid references public.stores(id) on delete set null,
  reason text,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  approved_role user_role,
  assigned_region text,
  assigned_store_id uuid references public.stores(id) on delete set null,
  decided_by uuid references public.users(id) on delete set null,
  decided_at timestamptz,
  decision_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists reg_req_status_created_idx on public.registration_requests(status, created_at desc);
create index if not exists reg_req_region_idx on public.registration_requests(requested_region, status);
drop trigger if exists reg_req_updated on public.registration_requests;
create trigger reg_req_updated before update on public.registration_requests for each row execute function public.set_updated_at();

create table if not exists public.user_role_audit (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid references public.users(id) on delete set null,
  request_id uuid references public.registration_requests(id) on delete set null,
  actor_id uuid references public.users(id) on delete set null,
  action text not null check (action in (
    'registration_submitted','registration_approved','registration_rejected',
    'role_changed','scope_changed','user_suspended','user_reactivated',
    'policy_updated','workload_assigned'
  )),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists user_role_audit_target_idx on public.user_role_audit(target_user_id, created_at desc);
create index if not exists user_role_audit_created_idx on public.user_role_audit(created_at desc);

drop trigger if exists user_role_audit_immutable on public.user_role_audit;
create trigger user_role_audit_immutable before update on public.user_role_audit for each row execute function public.forbid_event_update();

alter table public.approval_policy enable row level security;
alter table public.registration_requests enable row level security;
alter table public.user_role_audit enable row level security;

drop policy if exists approval_policy_read on public.approval_policy;
create policy approval_policy_read on public.approval_policy for select to authenticated
  using (public.app_role() is not null);

create or replace function public.can_review_request(p_req_role user_role, p_req_region text, p_req_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when public.app_role() = 'admin' then true
    when public.app_role() = 'manager' then
      coalesce((select allow_manager_approval from public.approval_policy where role_name = p_req_role), false)
      and p_req_role in ('analyst','store_ops','viewer')
      and (
        (public.app_store() is not null and p_req_store = public.app_store())
        or (
          public.app_store() is null and (
            public.app_scope_region() is null
            or (p_req_store is not null and (select s.region from public.stores s where s.id = p_req_store) = public.app_scope_region())
            or (p_req_region is not null and p_req_region = public.app_scope_region())
          )
        )
      )
    else false
  end
$$;

drop policy if exists reg_req_read on public.registration_requests;
create policy reg_req_read on public.registration_requests for select to authenticated
  using (
    user_id = auth.uid()
    or public.app_role() = 'admin'
    or (public.app_role() = 'manager' and public.can_review_request(requested_role, requested_region, requested_store_id))
  );

drop policy if exists user_role_audit_read on public.user_role_audit;
create policy user_role_audit_read on public.user_role_audit for select to authenticated
  using (public.app_role() = 'admin' or (public.app_role() = 'manager' and target_user_id = auth.uid()));

-- ---------- 3. Expanded Notifications & Realtime Support ----------
alter table public.notifications
  add column if not exists request_id uuid references public.registration_requests(id) on delete cascade,
  add column if not exists metadata jsonb not null default '{}'::jsonb;

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved',
  'priority_escalated','evidence_submitted','verification_required','incident_reopened','help_requested','evidence_rejected',
  'account_registration','account_approved','account_rejected','role_changed',
  'workload_assigned','workload_failed','ai_recommendation','due_date_changed','manager_comment'
));

-- Allow applicants (even pending/rejected) to read direct notifications addressed to them (user_id = auth.uid())
-- while keeping broadcast/operational notifications strictly gated on active approved app_role().
drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications for select to authenticated
  using (
    user_id = auth.uid()
    or (public.app_role() is not null and user_id is null and (incident_id is null or public.can_see_incident(incident_id)))
  );

-- Update notify_recipients: only notify approved + active users
create or replace function public.notify_recipients(p_incident uuid, p_type text, p_title text, p_body text, p_key text,
  p_emergency boolean default false, p_extra uuid[] default '{}', p_action_required text default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_store uuid; v_region text; n int := 0; u record; v_rows int;
begin
  select store_id, region into v_store, v_region from incidents where id = p_incident;
  for u in select id from users where
      account_status = 'approved' and is_active = true and (
        role = 'admin'
        or (role = 'manager' and (scope_region is null or scope_region = v_region) and (store_id is null or store_id = v_store))
        or (role = 'store_ops' and store_id = v_store)
        or id = any(coalesce(p_extra, '{}'))
      )
  loop
    insert into notifications(user_id, type, title, body, incident_id, dedupe_key, emergency, action_required)
    values (u.id, p_type, p_title, p_body, p_incident, p_key || ':' || u.id::text, p_emergency, p_action_required)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count; n := n + v_rows;
  end loop;
  return n;
end $$;

-- ---------- 4. AI Workload Distribution Tables & Indexes ----------
create table if not exists public.workload_config (
  key text primary key,
  mode text not null default 'recommended' check (mode in ('manual','recommended','auto')),
  auto_assign_critical boolean not null default false,
  max_batch_size int not null default 50 check (max_batch_size between 1 and 500),
  updated_by uuid references public.users(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.workload_config(key, mode, auto_assign_critical, max_batch_size)
values ('default', 'recommended', false, 50)
on conflict (key) do nothing;

create table if not exists public.workload_batches (
  id uuid primary key default gen_random_uuid(),
  mode text not null check (mode in ('manual','recommended','auto')),
  status text not null default 'processing' check (status in ('queued','processing','completed','partial','failed')),
  total_items int not null default 0 check (total_items >= 0),
  assigned_count int not null default 0 check (assigned_count >= 0),
  recommended_count int not null default 0 check (recommended_count >= 0),
  failed_count int not null default 0 check (failed_count >= 0),
  error_summary text,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  completed_at timestamptz
);
create index if not exists workload_batches_created_idx on public.workload_batches(created_at desc);

create table if not exists public.workload_recommendations (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid references public.workload_batches(id) on delete set null,
  target_type text not null check (target_type in ('incident','action')),
  incident_id uuid references public.incidents(id) on delete cascade,
  action_id uuid references public.actions(id) on delete cascade,
  recommended_user_id uuid references public.users(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','accepted','rejected','applied','failed')),
  score numeric(6,2) not null default 0,
  reason text not null,
  explanation jsonb not null default '{}'::jsonb,
  alternatives jsonb not null default '[]'::jsonb,
  error_message text,
  decided_by uuid references public.users(id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  check ((target_type = 'incident' and incident_id is not null) or (target_type = 'action' and action_id is not null))
);
create unique index if not exists workload_rec_pending_inc_uniq
  on public.workload_recommendations(incident_id)
  where target_type = 'incident' and status = 'pending';
create unique index if not exists workload_rec_pending_act_uniq
  on public.workload_recommendations(action_id)
  where target_type = 'action' and status = 'pending';
create index if not exists workload_rec_status_idx on public.workload_recommendations(status, created_at desc);

alter table public.workload_config enable row level security;
alter table public.workload_batches enable row level security;
alter table public.workload_recommendations enable row level security;

drop policy if exists workload_config_read on public.workload_config;
create policy workload_config_read on public.workload_config for select to authenticated
  using (public.is_manager() or public.app_role() = 'analyst');

drop policy if exists workload_batches_read on public.workload_batches;
create policy workload_batches_read on public.workload_batches for select to authenticated
  using (public.is_manager() or public.app_role() = 'analyst');

drop policy if exists workload_rec_read on public.workload_recommendations;
create policy workload_rec_read on public.workload_recommendations for select to authenticated
  using ((public.is_manager() or public.app_role() = 'analyst') and (incident_id is null or public.can_see_incident(incident_id)));

-- Large dataset performance indexes
create index if not exists incidents_queue_idx on public.incidents(status, priority, priority_score desc, last_observed_at desc);
create index if not exists incidents_assigned_status_idx on public.incidents(assigned_to, status);
create index if not exists actions_status_assigned_due_idx on public.actions(status, assigned_to, due_date);

-- ---------- 5. Atomic Server RPCs ----------
create or replace function public.submit_registration_request(
  p_user_id uuid,
  p_full_name text,
  p_email text,
  p_requested_role user_role,
  p_city text,
  p_requested_region text default null,
  p_requested_store_id uuid default null,
  p_reason text default null
) returns registration_requests
language plpgsql security definer set search_path = public as $$
declare
  v_req registration_requests;
  v_allow_mgr boolean := false;
  v_store_region text;
  u record;
begin
  if p_user_id is null or p_full_name is null or length(btrim(p_full_name)) < 2 or length(p_full_name) > 120 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if p_city is null or length(btrim(p_city)) < 2 or length(p_city) > 80 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if p_requested_role not in ('admin','manager','analyst','store_ops') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  -- If called by authenticated user directly, only allow for self
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  if p_requested_store_id is not null then
    select region into v_store_region from stores where id = p_requested_store_id;
    if not found then raise exception 'invalid_input' using errcode = '22023'; end if;
  end if;

  -- Ensure profile exists and is strictly locked to least-privilege pending state
  insert into users(id, name, email, role, account_status, city)
  values (p_user_id, btrim(p_full_name), lower(btrim(p_email)), 'viewer', 'pending', btrim(p_city))
  on conflict (id) do update set
    name = excluded.name,
    role = 'viewer',
    account_status = 'pending',
    city = excluded.city;

  insert into registration_requests(
    user_id, full_name, email, requested_role, city, requested_region, requested_store_id, reason, status
  ) values (
    p_user_id,
    btrim(p_full_name),
    lower(btrim(p_email)),
    p_requested_role,
    btrim(p_city),
    coalesce(nullif(btrim(coalesce(p_requested_region, '')), ''), v_store_region),
    p_requested_store_id,
    nullif(btrim(coalesce(p_reason, '')), ''),
    'pending'
  )
  on conflict (user_id) do update set
    full_name = excluded.full_name,
    requested_role = excluded.requested_role,
    city = excluded.city,
    requested_region = excluded.requested_region,
    requested_store_id = excluded.requested_store_id,
    reason = excluded.reason,
    status = 'pending',
    decided_by = null,
    decided_at = null,
    decision_reason = null
  returning * into v_req;

  insert into user_role_audit(target_user_id, request_id, actor_id, action, details)
  values (
    p_user_id,
    v_req.id,
    p_user_id,
    'registration_submitted',
    jsonb_build_object(
      'requested_role', p_requested_role,
      'city', v_req.city,
      'requested_region', v_req.requested_region,
      'requested_store_id', p_requested_store_id
    )
  );

  select allow_manager_approval into v_allow_mgr from approval_policy where role_name = p_requested_role;

  -- Notify all approved Admins, plus approved Managers within scope if policy permits manager approval
  for u in select id from users where
      account_status = 'approved' and is_active = true and id <> p_user_id and (
        role = 'admin'
        or (
          role = 'manager'
          and coalesce(v_allow_mgr, false) = true
          and p_requested_role in ('analyst','store_ops','viewer')
          and (
            (store_id is not null and p_requested_store_id = store_id)
            or (store_id is null and (scope_region is null or scope_region = v_req.requested_region))
          )
        )
      )
  loop
    insert into notifications(user_id, type, title, body, request_id, dedupe_key, emergency, action_required, metadata)
    values (
      u.id,
      'account_registration',
      'New Account Approval Required: ' || v_req.full_name,
      v_req.full_name || ' (' || v_req.email || ') requested ' || v_req.requested_role::text || ' access in ' || v_req.city || '.',
      v_req.id,
      'regreq:' || v_req.id::text || ':' || u.id::text || ':' || extract(epoch from v_req.updated_at)::text,
      false,
      'Review and accept or reject the pending account request.',
      jsonb_build_object(
        'request_id', v_req.id,
        'full_name', v_req.full_name,
        'email', v_req.email,
        'requested_role', v_req.requested_role,
        'city', v_req.city,
        'requested_region', v_req.requested_region
      )
    )
    on conflict (dedupe_key) do nothing;
  end loop;

  return v_req;
end $$;

create or replace function public.decide_registration_request(
  p_request_id uuid,
  p_decision text,
  p_approved_role user_role default null,
  p_region text default null,
  p_store_id uuid default null,
  p_reason text default null
) returns registration_requests
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_actor_role user_role := public.app_role();
  v_req registration_requests;
  v_final_role user_role;
  v_final_region text;
  v_final_store uuid;
  v_store_region text;
begin
  if v_actor is null or v_actor_role not in ('admin','manager') then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'invalid_input' using errcode = '22023';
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
      if v_actor_role = 'manager' and not public.can_see_store(v_final_store) then
        raise exception 'not_permitted_or_not_found' using errcode = '42501';
      end if;
    end if;

    v_final_region := coalesce(nullif(btrim(coalesce(p_region, '')), ''), v_store_region, v_req.requested_region);
    if v_actor_role = 'manager' and public.app_scope_region() is not null and v_final_region is distinct from public.app_scope_region() then
      raise exception 'not_permitted_or_not_found' using errcode = '42501';
    end if;
    if v_final_role = 'store_ops' and v_final_store is null then
      raise exception 'store_required_for_store_ops' using errcode = '22023';
    end if;

    update registration_requests set
      status = 'approved',
      approved_role = v_final_role,
      assigned_region = v_final_region,
      assigned_store_id = v_final_store,
      decided_by = v_actor,
      decided_at = now(),
      decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
    where id = p_request_id returning * into v_req;

    update users set
      role = v_final_role,
      account_status = 'approved',
      is_active = true,
      scope_region = case when v_final_role = 'admin' then null else v_final_region end,
      store_id = case when v_final_role = 'admin' then null else v_final_store end
    where id = v_req.user_id;

    insert into user_role_audit(target_user_id, request_id, actor_id, action, details)
    values (
      v_req.user_id,
      v_req.id,
      v_actor,
      'registration_approved',
      jsonb_build_object('approved_role', v_final_role, 'region', v_final_region, 'store_id', v_final_store, 'reason', v_req.decision_reason)
    );

    insert into notifications(user_id, type, title, body, request_id, dedupe_key, action_required)
    values (
      v_req.user_id,
      'account_approved',
      'Your RIVET account has been approved',
      'Role granted: ' || v_final_role::text || coalesce(' (' || v_final_region || ')', '') || '. You can now sign in and access RIVET.',
      v_req.id,
      'regdecision:' || v_req.id::text || ':approved',
      'Sign in to open your workspace.'
    ) on conflict (dedupe_key) do nothing;
  else
    update registration_requests set
      status = 'rejected',
      decided_by = v_actor,
      decided_at = now(),
      decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
    where id = p_request_id returning * into v_req;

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
      jsonb_build_object('requested_role', v_req.requested_role, 'reason', v_req.decision_reason)
    );

    insert into notifications(user_id, type, title, body, request_id, dedupe_key)
    values (
      v_req.user_id,
      'account_rejected',
      'Your RIVET account request was rejected',
      coalesce('Reason: ' || v_req.decision_reason, 'Contact an administrator if you believe this was an error.'),
      v_req.id,
      'regdecision:' || v_req.id::text || ':rejected'
    ) on conflict (dedupe_key) do nothing;
  end if;

  return v_req;
end $$;

create or replace function public.admin_manage_user(
  p_target_user uuid,
  p_role user_role default null,
  p_account_status text default null,
  p_scope_region text default null,
  p_store_id uuid default null,
  p_department department_type default null,
  p_is_active boolean default null,
  p_reason text default null,
  p_clear_scope boolean default false
) returns users
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_target users;
  v_next_role user_role;
  v_next_status text;
  v_next_active boolean;
  v_admin_count int;
  v_action text := 'role_changed';
begin
  if v_actor is null or public.app_role() <> 'admin' then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  select * into v_target from users where id = p_target_user for update;
  if not found then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  v_next_role := coalesce(p_role, v_target.role);
  v_next_status := coalesce(p_account_status, v_target.account_status);
  v_next_active := coalesce(p_is_active, case when v_next_status in ('rejected','suspended') then false when v_next_status = 'approved' then true else v_target.is_active end);

  if v_next_status not in ('pending','approved','rejected','suspended') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  if v_target.role = 'admin' and v_target.account_status = 'approved' and v_target.is_active then
    if v_next_role <> 'admin' or v_next_status <> 'approved' or not v_next_active then
      select count(*) into v_admin_count from users where role = 'admin' and account_status = 'approved' and is_active = true and id <> p_target_user;
      if v_admin_count = 0 then
        raise exception 'last_admin_protected' using errcode = '22023';
      end if;
    end if;
  end if;

  if p_store_id is not null and not exists (select 1 from stores where id = p_store_id) then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  update users set
    role = v_next_role,
    account_status = v_next_status,
    is_active = v_next_active,
    scope_region = case when p_clear_scope then null else coalesce(nullif(btrim(coalesce(p_scope_region, '')), ''), scope_region) end,
    store_id = case when p_clear_scope then null else coalesce(p_store_id, store_id) end,
    department = coalesce(p_department, department)
  where id = p_target_user returning * into v_target;

  if v_next_status = 'suspended' then v_action := 'user_suspended';
  elsif v_next_status = 'approved' and v_target.account_status = 'approved' and p_account_status = 'approved' then v_action := 'user_reactivated';
  elsif p_role is null and (p_scope_region is not null or p_store_id is not null or p_clear_scope) then v_action := 'scope_changed';
  end if;

  insert into user_role_audit(target_user_id, actor_id, action, details)
  values (
    p_target_user,
    v_actor,
    v_action,
    jsonb_build_object(
      'role', v_target.role,
      'account_status', v_target.account_status,
      'is_active', v_target.is_active,
      'scope_region', v_target.scope_region,
      'store_id', v_target.store_id,
      'department', v_target.department,
      'reason', nullif(btrim(coalesce(p_reason, '')), '')
    )
  );

  insert into notifications(user_id, type, title, body, dedupe_key)
  values (
    p_target_user,
    'role_changed',
    'Your RIVET account settings were updated',
    'Role: ' || v_target.role::text || ' · Status: ' || v_target.account_status || coalesce(' · Reason: ' || nullif(btrim(coalesce(p_reason, '')), ''), ''),
    'user:' || p_target_user::text || ':changed:' || extract(epoch from now())::text
  ) on conflict (dedupe_key) do nothing;

  return v_target;
end $$;

create or replace function public.update_approval_policy(p_role_name user_role, p_allow_manager boolean)
returns approval_policy
language plpgsql security definer set search_path = public as $$
declare v_row approval_policy;
begin
  if auth.uid() is null or public.app_role() <> 'admin' then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if p_role_name = 'admin' and p_allow_manager then
    raise exception 'manager_cannot_approve_admin' using errcode = '22023';
  end if;
  insert into approval_policy(role_name, allow_manager_approval, updated_by, updated_at)
  values (p_role_name, p_allow_manager, auth.uid(), now())
  on conflict (role_name) do update set
    allow_manager_approval = excluded.allow_manager_approval,
    updated_by = auth.uid(),
    updated_at = now()
  returning * into v_row;

  insert into user_role_audit(actor_id, action, details)
  values (auth.uid(), 'policy_updated', jsonb_build_object('role_name', p_role_name, 'allow_manager_approval', p_allow_manager));

  return v_row;
end $$;

create or replace function public.apply_workload_assignment(
  p_target_type text,
  p_target_id uuid,
  p_assignee uuid,
  p_reason text default null,
  p_recommendation_id uuid default null,
  p_force boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_inc incidents;
  v_act actions;
  v_store uuid;
  v_title text;
  v_inc_id uuid;
  v_ev_n int;
begin
  perform public.require_manager();
  if p_target_type not in ('incident','action') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if not public.is_assignable(p_assignee) then
    raise exception 'invalid_assignee' using errcode = '22023';
  end if;

  if p_target_type = 'incident' then
    select * into v_inc from incidents where id = p_target_id for update;
    if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
    perform public.require_incident_scope(v_inc.id);
    if v_inc.assigned_to is not null and not p_force then
      raise exception 'already_assigned' using errcode = '22023';
    end if;
    if not public.user_can_see_store(p_assignee, v_inc.store_id) then
      raise exception 'invalid_assignee' using errcode = '22023';
    end if;
    update incidents set assigned_to = p_assignee where id = v_inc.id returning * into v_inc;
    v_inc_id := v_inc.id;
    v_title := v_inc.title;
    insert into incident_events(incident_id, event_type, description, metadata, actor_id)
    values (
      v_inc.id,
      'owner_assigned',
      'Owner assigned via workload engine',
      jsonb_build_object('to', p_assignee, 'reason', coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Workload assignment')),
      v_actor
    );
    select count(*) into v_ev_n from incident_events where incident_id = v_inc.id and event_type = 'owner_assigned';
    insert into notifications(user_id, type, title, body, incident_id, dedupe_key, action_required)
    values (
      p_assignee,
      'task_assigned',
      v_inc.title,
      coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'You have been assigned this incident.'),
      v_inc.id,
      'incident:' || v_inc.id::text || ':assigned:' || p_assignee::text || ':' || v_ev_n::text,
      'Acknowledge and begin investigation.'
    ) on conflict (dedupe_key) do nothing;
  else
    select * into v_act from actions where id = p_target_id for update;
    if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
    if v_act.incident_id is not null then
      perform public.require_incident_scope(v_act.incident_id);
      select store_id into v_store from incidents where id = v_act.incident_id;
      if v_store is not null and not public.user_can_see_store(p_assignee, v_store) then
        raise exception 'invalid_assignee' using errcode = '22023';
      end if;
    end if;
    if v_act.assigned_to is not null and not p_force then
      raise exception 'already_assigned' using errcode = '22023';
    end if;
    update actions set assigned_to = p_assignee where id = v_act.id returning * into v_act;
    v_inc_id := v_act.incident_id;
    v_title := v_act.title;
    if v_inc_id is not null then
      insert into incident_events(incident_id, event_type, description, metadata, actor_id)
      values (
        v_inc_id,
        'action_started',
        'Action assigned: ' || v_act.title,
        jsonb_build_object('action_id', v_act.id, 'to', p_assignee, 'reason', p_reason),
        v_actor
      );
    end if;
    insert into notifications(user_id, type, title, body, incident_id, action_id, dedupe_key, action_required)
    values (
      p_assignee,
      'task_assigned',
      v_act.title,
      coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Action assigned to you.'),
      v_inc_id,
      v_act.id,
      'action:' || v_act.id::text || ':assigned:' || p_assignee::text,
      'Acknowledge and start work.'
    ) on conflict (dedupe_key) do nothing;
  end if;

  if p_recommendation_id is not null then
    update workload_recommendations set
      status = 'applied',
      decided_by = v_actor,
      decided_at = now()
    where id = p_recommendation_id;
  end if;

  insert into user_role_audit(target_user_id, actor_id, action, details)
  values (
    p_assignee,
    v_actor,
    'workload_assigned',
    jsonb_build_object('target_type', p_target_type, 'target_id', p_target_id, 'title', v_title, 'reason', p_reason)
  );

  return jsonb_build_object('ok', true, 'target_type', p_target_type, 'target_id', p_target_id, 'assignee', p_assignee);
end $$;

-- ---------- 6. Grants & Realtime Publication ----------
do $$ declare f text; begin
  foreach f in array array[
    'can_review_request(user_role,text,uuid)',
    'submit_registration_request(uuid,text,text,user_role,text,text,uuid,text)',
    'decide_registration_request(uuid,text,user_role,text,uuid,text)',
    'admin_manage_user(uuid,user_role,text,text,uuid,department_type,boolean,text,boolean)',
    'update_approval_policy(user_role,boolean)',
    'apply_workload_assignment(text,uuid,uuid,text,uuid,boolean)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated, service_role', f);
  end loop;
end $$;

grant select on public.approval_policy, public.registration_requests, public.user_role_audit,
  public.workload_config, public.workload_batches, public.workload_recommendations to authenticated;
grant insert, update, delete on public.workload_config, public.workload_batches, public.workload_recommendations to service_role;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.notifications;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.registration_requests;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.incidents;
    exception when duplicate_object then null;
    end;
    begin
      alter publication supabase_realtime add table public.actions;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
