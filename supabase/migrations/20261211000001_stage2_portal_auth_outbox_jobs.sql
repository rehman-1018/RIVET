-- Stage 9 (RIVET Stage Two): Customer Feedback Portal, Email Verification & OAuth Sync,
-- Transactional Email Outbox, Automatic Workload Assignment Queue & Audit Trail,
-- and Strict Recipient/Customer Isolation.
-- Additive & idempotent migration compatible with existing RIVET schema and PGlite tests.

-- ---------- 1. Account Type, Email Verification & Provider Tracking ----------
alter table public.users
  add column if not exists account_type text not null default 'staff'
    check (account_type in ('staff','customer')),
  add column if not exists email_verified boolean not null default false,
  add column if not exists email_verified_at timestamptz,
  add column if not exists auth_provider text not null default 'email';

create index if not exists users_account_type_idx on public.users(account_type, account_status, is_active);

-- Safely backfill existing users from authoritative auth.users confirmation state (idempotent & non-promoting).
-- Never defaults an unconfirmed existing user (e.g. unconfirmed store_ops) to verified and never modifies roles/status.
do $$
declare
  v_has_confirmed boolean;
begin
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'auth'
      and table_name = 'users'
      and column_name = 'email_confirmed_at'
  ) into v_has_confirmed;

  if v_has_confirmed then
    update public.users pu
    set
      email_verified = (au.email_confirmed_at is not null),
      email_verified_at = case
        when au.email_confirmed_at is not null
          then coalesce(pu.email_verified_at, au.email_confirmed_at)
        else null
      end
    from auth.users au
    where au.id = pu.id
      and (
        pu.email_verified is distinct from (au.email_confirmed_at is not null)
        or pu.email_verified_at is distinct from (
          case
            when au.email_confirmed_at is not null
              then coalesce(pu.email_verified_at, au.email_confirmed_at)
            else null
          end
        )
      );
  else
    update public.users
    set email_verified = false
    where email_verified = true
      and email_verified_at is null;
  end if;
end $$;

-- Update handle_new_user: never trust client-editable user metadata for role, approval status, or customer provisioning.
-- Every newly created Auth user starts in least-privilege pending viewer state; promotion happens strictly server-side.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_j jsonb := to_jsonb(new);
  v_meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_app jsonb := coalesce(v_j->'raw_app_meta_data', '{}'::jsonb);
  v_has_confirmed_col boolean := v_j ? 'email_confirmed_at';
  v_confirmed boolean := case
    when v_has_confirmed_col then nullif(v_j->>'email_confirmed_at', '') is not null
    else false
  end;
  v_provider text := coalesce(nullif(btrim(v_app->>'provider'), ''), 'email');
  v_name text := left(
    coalesce(nullif(btrim(v_meta->>'full_name'), ''), nullif(btrim(v_meta->>'name'), ''), split_part(new.email, '@', 1)),
    120
  );
  v_city text := nullif(left(btrim(coalesce(v_meta->>'city', '')), 80), '');
begin
  insert into public.users(id, name, email, role, account_status, account_type, email_verified, email_verified_at, auth_provider, city)
  values (
    new.id,
    v_name,
    lower(btrim(new.email)),
    'viewer',
    'pending',
    'staff',
    v_confirmed,
    case when v_confirmed then now() else null end,
    v_provider,
    v_city
  )
  on conflict (id) do nothing;

  return new;
end $$;

-- Core authorization helper: customers, unverified accounts, pending/rejected/suspended or inactive staff get NULL -> denied across all staff RLS & RPCs.
create or replace function public.app_role() returns user_role language sql stable security definer set search_path = public as $$
  select role from public.users
  where id = auth.uid()
    and account_type = 'staff'
    and account_status = 'approved'
    and is_active = true
    and email_verified = true
$$;

create or replace function public.user_can_see_store(p_user uuid, p_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when u.account_type <> 'staff' or u.account_status <> 'approved' or not u.is_active or not u.email_verified then false
      when u.role = 'admin' then true
      when u.store_id is not null then s.id = u.store_id
      when u.scope_region is not null then s.region = u.scope_region
      else u.role <> 'store_ops'
    end
    from public.users u, public.stores s where u.id = p_user and s.id = p_store), false) $$;

create or replace function public.can_see_region(p_region text) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select case
      when u.account_type <> 'staff' or u.account_status <> 'approved' or not u.is_active or not u.email_verified then false
      when u.role = 'admin' then true
      when u.store_id is not null then p_region is not null and p_region = (select s.region from public.stores s where s.id = u.store_id)
      when u.scope_region is not null then p_region is not null and p_region = u.scope_region
      else u.role <> 'store_ops' end
    from public.users u where u.id = auth.uid()), false) $$;

create or replace function public.is_assignable(p_user uuid) returns boolean language sql stable security definer set search_path = public as
$$ select exists (
  select 1 from public.users
  where id = p_user
    and account_type = 'staff'
    and account_status = 'approved'
    and is_active = true
    and email_verified = true
    and role in ('admin','manager','analyst','store_ops')
) $$;

create or replace function public.list_assignable_users() returns table(id uuid, name text, role user_role)
language sql stable security definer set search_path = public as
$$ select u.id, u.name, u.role from public.users u
   where public.app_role() is not null
     and u.account_type = 'staff'
     and u.account_status = 'approved'
     and u.is_active = true
     and u.email_verified = true
     and u.role in ('admin','manager','analyst','store_ops')
   order by u.name $$;

-- Lock down self-updates so neither staff nor customers can escalate account_type, email_verified, role, or approval state.
drop policy if exists users_update_self on public.users;
create policy users_update_self on public.users for update to authenticated
  using (id = auth.uid() and account_type = 'staff' and account_status = 'approved' and is_active = true and email_verified = true)
  with check (
    id = auth.uid()
    and role = (select u.role from public.users u where u.id = auth.uid())
    and account_status = (select u.account_status from public.users u where u.id = auth.uid())
    and account_type = (select u.account_type from public.users u where u.id = auth.uid())
    and email_verified = (select u.email_verified from public.users u where u.id = auth.uid())
    and is_active = (select u.is_active from public.users u where u.id = auth.uid())
    and scope_region is not distinct from public.app_scope_region()
    and store_id is not distinct from public.app_store()
  );

-- ---------- 2. Customer Profiles, Portal Store Lookup & Isolated Submissions ----------
create table if not exists public.customers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (length(btrim(full_name)) between 2 and 120),
  email text not null,
  city text,
  preferred_store_id uuid references public.stores(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists customers_updated on public.customers;
create trigger customers_updated before update on public.customers for each row execute function public.set_updated_at();

create table if not exists public.customer_submissions (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers(user_id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete restrict,
  feedback_id uuid references public.feedback(id) on delete set null,
  idempotency_key text not null unique,
  city text not null check (length(btrim(city)) between 1 and 80),
  original_text text not null check (length(btrim(original_text)) between 3 and 4000),
  rating smallint check (rating between 1 and 5),
  optional_category text,
  contact_info text,
  processing_status processing_state not null default 'pending',
  processing_error text,
  retry_count int not null default 0 check (retry_count >= 0),
  last_attempt_at timestamptz,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cust_sub_customer_idx on public.customer_submissions(customer_id, created_at desc);
create index if not exists cust_sub_retry_idx on public.customer_submissions(processing_status, last_attempt_at) where processing_status <> 'processed';
drop trigger if exists cust_sub_updated on public.customer_submissions;
create trigger cust_sub_updated before update on public.customer_submissions for each row execute function public.set_updated_at();

alter table public.customers enable row level security;
alter table public.customer_submissions enable row level security;

drop policy if exists customers_read on public.customers;
create policy customers_read on public.customers for select to authenticated
  using (user_id = auth.uid() or public.app_role() = 'admin');

-- Customer profile creation happens strictly through the server-side service-role promotion flow
-- (never via direct authenticated PostgREST inserts from pending/staff accounts).
drop policy if exists customers_insert on public.customers;

drop policy if exists customers_update on public.customers;
create policy customers_update on public.customers for update to authenticated
  using (
    user_id = auth.uid()
    and exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.account_type = 'customer'
        and u.account_status = 'approved'
        and u.is_active = true
    )
  )
  with check (user_id = auth.uid());

drop policy if exists cust_sub_read on public.customer_submissions;
create policy cust_sub_read on public.customer_submissions for select to authenticated
  using (customer_id = auth.uid());

-- Customers can NEVER insert or modify feedback_id, processing_status, or other customers' records directly via client,
-- and pending/staff users cannot insert customer_submissions directly either.
drop policy if exists cust_sub_insert on public.customer_submissions;
create policy cust_sub_insert on public.customer_submissions for insert to authenticated
  with check (
    customer_id = auth.uid()
    and feedback_id is null
    and processing_status = 'pending'
    and retry_count = 0
    and exists (
      select 1 from public.users u
      where u.id = auth.uid()
        and u.account_type = 'customer'
        and u.account_status = 'approved'
        and u.is_active = true
        and u.email_verified = true
    )
  );

create or replace function public.list_portal_stores()
returns table(id uuid, store_code text, store_name text, region text, city text)
language sql stable security definer set search_path = public as $$
  select id, store_code, store_name, region, city from public.stores order by city, store_code
$$;
revoke all on function public.list_portal_stores() from public;
grant execute on function public.list_portal_stores() to anon, authenticated, service_role;

-- ---------- 3. Transactional Email Outbox ----------
create table if not exists public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  recipient_email text not null,
  recipient_user_id uuid references public.users(id) on delete set null,
  template text not null check (template in ('registration_alert','approval_approved','approval_rejected')),
  subject text not null,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending','processing','sent','failed')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 5 check (max_attempts between 1 and 20),
  next_retry_at timestamptz not null default now(),
  last_error text,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_outbox_due_idx on public.email_outbox(status, next_retry_at) where status in ('pending','failed');
drop trigger if exists email_outbox_updated on public.email_outbox;
create trigger email_outbox_updated before update on public.email_outbox for each row execute function public.set_updated_at();

alter table public.email_outbox enable row level security;
drop policy if exists email_outbox_admin_read on public.email_outbox;
create policy email_outbox_admin_read on public.email_outbox for select to authenticated
  using (public.app_role() = 'admin');

-- ---------- 4. Durable Automatic Workload Assignment Queue & Audit ----------
create table if not exists public.workload_jobs (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid not null references public.incidents(id) on delete cascade,
  source text not null default 'ingest' check (source in ('customer_portal','csv','json','manual','api','ingest')),
  idempotency_key text not null unique,
  status text not null default 'queued' check (status in ('queued','processing','assigned','awaiting_confirmation','unassigned_no_eligible','skipped','failed')),
  attempts int not null default 0 check (attempts >= 0),
  max_attempts int not null default 3 check (max_attempts between 1 and 10),
  next_retry_at timestamptz not null default now(),
  worker_lock_id text,
  locked_at timestamptz,
  last_error text,
  recommendation_id uuid references public.workload_recommendations(id) on delete set null,
  assigned_to uuid references public.users(id) on delete set null,
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  completed_at timestamptz
);
create unique index if not exists workload_jobs_active_inc_uniq on public.workload_jobs(incident_id) where status in ('queued','processing');
create index if not exists workload_jobs_due_idx on public.workload_jobs(status, next_retry_at) where status in ('queued','failed');
drop trigger if exists workload_jobs_updated on public.workload_jobs;
create trigger workload_jobs_updated before update on public.workload_jobs for each row execute function public.set_updated_at();

create table if not exists public.assignment_audit (
  id uuid primary key default gen_random_uuid(),
  incident_id uuid references public.incidents(id) on delete cascade,
  action_id uuid references public.actions(id) on delete cascade,
  assigned_to uuid references public.users(id) on delete set null,
  previous_assignee uuid references public.users(id) on delete set null,
  mode text not null check (mode in ('manual','recommended','auto','override')),
  score numeric(6,2),
  reason text,
  trigger_source text not null,
  actor_id uuid references public.users(id) on delete set null,
  actor_type text not null default 'system' check (actor_type in ('user','system')),
  outcome text not null default 'assigned' check (outcome in ('assigned','awaiting_confirmation','unassigned_no_eligible','failed')),
  created_at timestamptz not null default now()
);
create index if not exists assignment_audit_inc_idx on public.assignment_audit(incident_id, created_at desc);
create index if not exists assignment_audit_user_idx on public.assignment_audit(assigned_to, created_at desc);
drop trigger if exists assignment_audit_immutable on public.assignment_audit;
create trigger assignment_audit_immutable before update on public.assignment_audit for each row execute function public.forbid_event_update();

alter table public.workload_jobs enable row level security;
alter table public.assignment_audit enable row level security;

drop policy if exists workload_jobs_read on public.workload_jobs;
create policy workload_jobs_read on public.workload_jobs for select to authenticated
  using ((public.is_manager() or public.app_role() = 'analyst') and public.can_see_incident(incident_id));

drop policy if exists assignment_audit_read on public.assignment_audit;
create policy assignment_audit_read on public.assignment_audit for select to authenticated
  using (
    (incident_id is not null and public.can_see_incident(incident_id))
    or assigned_to = auth.uid()
    or public.app_role() = 'admin'
  );

-- Enable automatic workload mode on ingest by default while keeping critical (P1) confirmation mandatory.
update public.workload_config
set mode = 'auto'
where key = 'default' and mode = 'recommended';

create or replace function public.on_incident_insert_enqueue_workload() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_src text := coalesce(nullif(current_setting('rivet.ingest_source', true), ''), 'ingest');
begin
  if new.assigned_to is not null or new.status in ('resolved','dismissed') then
    return new;
  end if;
  if v_src not in ('customer_portal','csv','json','manual','api','ingest') then
    v_src := 'ingest';
  end if;
  insert into public.workload_jobs(incident_id, source, idempotency_key, status)
  values (new.id, v_src, 'autoassign:inc:' || new.id::text, 'queued')
  on conflict (idempotency_key) do nothing;
  return new;
end $$;

drop trigger if exists incident_auto_workload_enqueue on public.incidents;
create trigger incident_auto_workload_enqueue
  after insert on public.incidents
  for each row execute function public.on_incident_insert_enqueue_workload();

-- Extend notify_recipients: exclude customers and unverified users.
create or replace function public.notify_recipients(p_incident uuid, p_type text, p_title text, p_body text, p_key text,
  p_emergency boolean default false, p_extra uuid[] default '{}', p_action_required text default null)
returns int language plpgsql security definer set search_path = public as $$
declare v_store uuid; v_region text; n int := 0; u record; v_rows int;
begin
  select store_id, region into v_store, v_region from incidents where id = p_incident;
  for u in select id from users where
      account_type = 'staff' and account_status = 'approved' and is_active = true and email_verified = true and (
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

-- ---------- 5. Registration, Decision + Outbox & Verification Sync RPCs ----------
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
  v_verified boolean := false;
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
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  if p_requested_store_id is not null then
    select region into v_store_region from stores where id = p_requested_store_id;
    if not found then raise exception 'invalid_input' using errcode = '22023'; end if;
  end if;

  select coalesce(email_verified, false) into v_verified from users where id = p_user_id;

  insert into users(id, name, email, role, account_status, account_type, city, email_verified)
  values (p_user_id, btrim(p_full_name), lower(btrim(p_email)), 'viewer', 'pending', 'staff', btrim(p_city), coalesce(v_verified, false))
  on conflict (id) do update set
    name = excluded.name,
    role = 'viewer',
    account_status = 'pending',
    account_type = 'staff',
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

  for u in select id, email, name from users where
      account_type = 'staff' and account_status = 'approved' and is_active = true and email_verified = true and id <> p_user_id and (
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
        'requested_region', v_req.requested_region,
        'status', 'pending'
      )
    )
    on conflict (dedupe_key) do nothing;

    insert into email_outbox(idempotency_key, recipient_email, recipient_user_id, template, subject, payload)
    values (
      'reg_alert:' || v_req.id::text || ':' || u.id::text || ':' || extract(epoch from v_req.updated_at)::text,
      u.email,
      u.id,
      'registration_alert',
      'RIVET Account Approval Required: ' || v_req.full_name,
      jsonb_build_object(
        'recipient_name', u.name,
        'request_id', v_req.id,
        'applicant_name', v_req.full_name,
        'applicant_email', v_req.email,
        'requested_role', v_req.requested_role,
        'city', v_req.city,
        'requested_region', v_req.requested_region,
        'submitted_at', v_req.created_at,
        'status', 'pending'
      )
    )
    on conflict (idempotency_key) do nothing;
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
    end if;
    v_final_region := coalesce(nullif(btrim(coalesce(p_region, '')), ''), v_store_region, v_req.requested_region);

    if v_actor_role = 'manager' then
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

  -- Mark pending approval alerts for other approvers as read/handled once a decision lands.
  insert into notification_reads(notification_id, user_id, acknowledged_at)
  select n.id, n.user_id, now()
  from notifications n
  where n.request_id = v_req.id and n.type = 'account_registration' and n.user_id is not null
  on conflict (notification_id, user_id) do update set acknowledged_at = now();

  return v_req;
end $$;

-- Update apply_workload_assignment: backward-compatible 6 args + optional trigger_source + system worker support + assignment_audit.
drop function if exists public.apply_workload_assignment(text,uuid,uuid,text,uuid,boolean);
create or replace function public.apply_workload_assignment(
  p_target_type text,
  p_target_id uuid,
  p_assignee uuid,
  p_reason text default null,
  p_recommendation_id uuid default null,
  p_force boolean default false,
  p_trigger_source text default 'manual',
  p_mode text default null,
  p_score numeric default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_is_system boolean := (auth.uid() is null);
  v_inc incidents;
  v_act actions;
  v_store uuid;
  v_title text;
  v_inc_id uuid;
  v_prev uuid;
  v_ev_n int;
  v_mode text := coalesce(nullif(p_mode, ''), case when v_is_system then 'auto' else 'manual' end);
  v_src text := coalesce(nullif(btrim(coalesce(p_trigger_source, '')), ''), case when v_is_system then 'auto_worker' else 'manual' end);
begin
  if not v_is_system then
    perform public.require_manager();
  end if;
  if p_target_type not in ('incident','action') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if v_mode not in ('manual','recommended','auto','override') then
    v_mode := 'manual';
  end if;
  if not public.is_assignable(p_assignee) then
    raise exception 'invalid_assignee' using errcode = '22023';
  end if;

  if p_target_type = 'incident' then
    select * into v_inc from incidents where id = p_target_id for update;
    if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
    if not v_is_system then
      perform public.require_incident_scope(v_inc.id);
    end if;
    if v_inc.assigned_to is not null and not p_force then
      raise exception 'already_assigned' using errcode = '22023';
    end if;
    if not public.user_can_see_store(p_assignee, v_inc.store_id) then
      raise exception 'invalid_assignee' using errcode = '22023';
    end if;
    v_prev := v_inc.assigned_to;
    update incidents set assigned_to = p_assignee where id = v_inc.id returning * into v_inc;
    v_inc_id := v_inc.id;
    v_title := v_inc.title;
    insert into incident_events(incident_id, event_type, description, metadata, actor_id)
    values (
      v_inc.id,
      'owner_assigned',
      case when v_is_system then 'Owner auto-assigned by workload engine' else 'Owner assigned via workload engine' end,
      jsonb_build_object('to', p_assignee, 'from', v_prev, 'mode', v_mode, 'source', v_src, 'score', p_score, 'reason', coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Workload assignment')),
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

    insert into assignment_audit(incident_id, assigned_to, previous_assignee, mode, score, reason, trigger_source, actor_id, actor_type, outcome)
    values (
      v_inc.id, p_assignee, v_prev, v_mode, p_score,
      coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Workload assignment'),
      v_src, v_actor, case when v_is_system then 'system' else 'user' end, 'assigned'
    );
  else
    select * into v_act from actions where id = p_target_id for update;
    if not found then raise exception 'not_permitted_or_not_found' using errcode = '42501'; end if;
    if v_act.incident_id is not null then
      if not v_is_system then
        perform public.require_incident_scope(v_act.incident_id);
      end if;
      select store_id into v_store from incidents where id = v_act.incident_id;
      if v_store is not null and not public.user_can_see_store(p_assignee, v_store) then
        raise exception 'invalid_assignee' using errcode = '22023';
      end if;
    end if;
    if v_act.assigned_to is not null and not p_force then
      raise exception 'already_assigned' using errcode = '22023';
    end if;
    v_prev := v_act.assigned_to;
    update actions set assigned_to = p_assignee where id = v_act.id returning * into v_act;
    v_inc_id := v_act.incident_id;
    v_title := v_act.title;
    if v_inc_id is not null then
      insert into incident_events(incident_id, event_type, description, metadata, actor_id)
      values (
        v_inc_id,
        'action_started',
        'Action assigned: ' || v_act.title,
        jsonb_build_object('action_id', v_act.id, 'to', p_assignee, 'from', v_prev, 'mode', v_mode, 'reason', p_reason),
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

    insert into assignment_audit(incident_id, action_id, assigned_to, previous_assignee, mode, score, reason, trigger_source, actor_id, actor_type, outcome)
    values (
      v_inc_id, v_act.id, p_assignee, v_prev, v_mode, p_score,
      coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'Action assignment'),
      v_src, v_actor, case when v_is_system then 'system' else 'user' end, 'assigned'
    );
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
    jsonb_build_object('target_type', p_target_type, 'target_id', p_target_id, 'title', v_title, 'mode', v_mode, 'source', v_src, 'reason', p_reason)
  );

  return jsonb_build_object('ok', true, 'target_type', p_target_type, 'target_id', p_target_id, 'assignee', p_assignee, 'mode', v_mode);
end $$;

-- Called by authenticated user after email callback or OAuth callback to sync email_verified without touching role/approval.
create or replace function public.sync_my_email_verification(p_provider text default null)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_au jsonb;
  v_confirmed boolean;
begin
  if v_uid is null then return false; end if;
  select to_jsonb(a) into v_au from auth.users a where a.id = v_uid;
  if v_au is null then return false; end if;
  v_confirmed := case
    when v_au ? 'email_confirmed_at' then nullif(v_au->>'email_confirmed_at', '') is not null
    else false
  end;
  if v_confirmed then
    update users set
      email_verified = true,
      email_verified_at = coalesce(email_verified_at, now()),
      auth_provider = coalesce(nullif(btrim(coalesce(p_provider, '')), ''), auth_provider)
    where id = v_uid;
  end if;
  return v_confirmed;
end $$;

-- ---------- 6. Grants & Realtime Publication ----------
revoke all on function public.submit_registration_request(uuid,text,text,user_role,text,text,uuid,text) from public, anon;
grant execute on function public.submit_registration_request(uuid,text,text,user_role,text,text,uuid,text) to authenticated, service_role;

revoke all on function public.decide_registration_request(uuid,text,user_role,text,uuid,text) from public, anon;
grant execute on function public.decide_registration_request(uuid,text,user_role,text,uuid,text) to authenticated, service_role;

revoke all on function public.apply_workload_assignment(text,uuid,uuid,text,uuid,boolean,text,text,numeric) from public, anon;
grant execute on function public.apply_workload_assignment(text,uuid,uuid,text,uuid,boolean,text,text,numeric) to authenticated, service_role;

revoke all on function public.sync_my_email_verification(text) from public, anon;
grant execute on function public.sync_my_email_verification(text) to authenticated, service_role;

revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.on_incident_insert_enqueue_workload() from public, anon, authenticated;

revoke all on public.customers from public, anon, authenticated;
grant select, update on public.customers to authenticated;
grant select, insert, update, delete on public.customers to service_role;

grant select on public.customer_submissions, public.workload_jobs, public.assignment_audit, public.email_outbox to authenticated;
grant insert on public.customer_submissions to authenticated;

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.workload_jobs;
    exception when duplicate_object then null;
    end;
  end if;
end $$;
