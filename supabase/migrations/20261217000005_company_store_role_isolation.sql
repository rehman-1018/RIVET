-- Stage 11: Strict Company, Store & Role Isolation + Account Creation & Invitations
-- Backward-compatible & additive: preserves existing RIVET data, Stage 8/9 security invariants,
-- and existing test harnesses while enforcing strict multi-company and per-store boundaries.

-- 1. Companies table
create table if not exists public.companies (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 120),
  company_code text not null unique check (company_code ~ '^[A-Z0-9_-]{3,24}$'),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.companies enable row level security;

insert into public.companies (id, name, company_code, is_demo)
values ('00000000-0000-4000-a000-000000000001', 'RIVET Retail Network', 'RIVET-CORE', false)
on conflict (id) do nothing;

-- 2. Extend stores with strict company ownership
alter table public.stores
  add column if not exists company_id uuid references public.companies(id) on delete restrict;

update public.stores
set company_id = '00000000-0000-4000-a000-000000000001'
where company_id is null;

alter table public.stores
  alter column company_id set default '00000000-0000-4000-a000-000000000001',
  alter column company_id set not null;

-- Retain stores(store_code) unique key for upstream importers & RPCs while enforcing per-company composite FK
do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'stores_company_store_code_uidx'
  ) then
    alter table public.stores add constraint stores_company_store_code_uidx unique (company_id, store_code);
  end if;
  if not exists (
    select 1 from pg_constraint where conname = 'stores_id_company_uidx'
  ) then
    alter table public.stores add constraint stores_id_company_uidx unique (id, company_id);
  end if;
end $$;

create index if not exists idx_stores_company on public.stores(company_id, store_code);

-- 3. Extend users with company_id, designation, and legacy scope-review flag
alter table public.users
  add column if not exists company_id uuid references public.companies(id) on delete restrict,
  add column if not exists designation text,
  add column if not exists scope_review_required boolean not null default false;

-- Backfill existing users safely without breaking accounts or guessing missing store assignments
update public.users u
set company_id = s.company_id
from public.stores s
where u.store_id = s.id
  and u.company_id is distinct from s.company_id;

update public.users
set company_id = '00000000-0000-4000-a000-000000000001'
where company_id is null
  and account_type = 'staff'
  and (role <> 'viewer' or account_status <> 'pending');

update public.users
set scope_review_required = true
where account_type = 'staff'
  and account_status = 'approved'
  and role in ('manager', 'store_ops')
  and store_id is null;

create index if not exists idx_users_company_role on public.users(company_id, role, account_status);
create index if not exists idx_users_company_store on public.users(company_id, store_id);

-- 4. Add company_id & metadata to related operational/audit tables
alter table public.registration_requests
  add column if not exists company_id uuid references public.companies(id) on delete cascade,
  add column if not exists company_name text,
  add column if not exists company_code text,
  add column if not exists designation text,
  add column if not exists phone text,
  add column if not exists invitation_id uuid;

update public.registration_requests r
set company_id = s.company_id
from public.stores s
where r.requested_store_id = s.id
  and r.company_id is null;

update public.registration_requests
set company_id = '00000000-0000-4000-a000-000000000001'
where company_id is null;

create index if not exists idx_reg_req_company_status on public.registration_requests(company_id, status, created_at desc);

alter table public.user_role_audit
  add column if not exists company_id uuid references public.companies(id) on delete set null;

-- Temporarily lift immutability trigger strictly for this one-time company_id column backfill
drop trigger if exists user_role_audit_immutable on public.user_role_audit;
update public.user_role_audit a
set company_id = coalesce(
  (select u.company_id from public.users u where u.id = a.target_user_id),
  (select u2.company_id from public.users u2 where u2.id = a.actor_id),
  '00000000-0000-4000-a000-000000000001'
)
where a.company_id is null;
create trigger user_role_audit_immutable
  before update on public.user_role_audit
  for each row execute function public.forbid_event_update();

alter table public.user_role_audit drop constraint if exists user_role_audit_action_check;
alter table public.user_role_audit
  add constraint user_role_audit_action_check check (
    action in (
      'registration_submitted',
      'registration_approved',
      'registration_rejected',
      'role_changed',
      'scope_changed',
      'user_suspended',
      'user_reactivated',
      'policy_updated',
      'workload_assigned',
      'company_registered',
      'store_created',
      'invitation_created',
      'invitation_accepted',
      'invitation_revoked'
    )
  );

create index if not exists idx_role_audit_company on public.user_role_audit(company_id, created_at desc);

alter table public.feedback
  add column if not exists company_id uuid references public.companies(id) on delete restrict;

update public.feedback f
set company_id = coalesce(
  (select s.company_id from public.stores s where s.id = coalesce(f.store_id, f.inferred_store_id)),
  '00000000-0000-4000-a000-000000000001'
)
where f.company_id is null;

create index if not exists idx_feedback_company on public.feedback(company_id, "timestamp" desc);

alter table public.actions
  add column if not exists company_id uuid references public.companies(id) on delete cascade;

update public.actions a
set company_id = coalesce(
  (select s.company_id from public.incidents i join public.stores s on s.id = i.store_id where i.id = a.incident_id),
  '00000000-0000-4000-a000-000000000001'
)
where a.company_id is null;

alter table public.reports
  add column if not exists company_id uuid references public.companies(id) on delete cascade;

update public.reports
set company_id = '00000000-0000-4000-a000-000000000001'
where company_id is null;

alter table public.ingestion_jobs
  add column if not exists company_id uuid references public.companies(id) on delete cascade;

update public.ingestion_jobs
set company_id = coalesce(
  (select u.company_id from public.users u where u.id = created_by),
  '00000000-0000-4000-a000-000000000001'
)
where company_id is null;

alter table public.notifications
  add column if not exists company_id uuid references public.companies(id) on delete cascade;

update public.notifications n
set company_id = coalesce(
  (select s.company_id from public.incidents i join public.stores s on s.id = i.store_id where i.id = n.incident_id),
  (select u.company_id from public.users u where u.id = n.user_id),
  '00000000-0000-4000-a000-000000000001'
)
where n.company_id is null;

alter table public.workload_batches
  add column if not exists company_id uuid references public.companies(id) on delete cascade;

update public.workload_batches w
set company_id = coalesce(
  (select u.company_id from public.users u where u.id = w.created_by),
  '00000000-0000-4000-a000-000000000001'
)
where w.company_id is null;

alter table public.cross_store_clusters
  add column if not exists company_id uuid references public.companies(id) on delete cascade;

update public.cross_store_clusters
set company_id = '00000000-0000-4000-a000-000000000001'
where company_id is null;

-- 5. Invitations table (secure, expiring, single-use, hash-verified)
create table if not exists public.invitations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid references public.stores(id) on delete cascade,
  invited_email text,
  invited_phone text,
  assigned_role user_role not null check (assigned_role in ('manager', 'store_ops', 'analyst')),
  designation text,
  invited_by uuid not null references public.users(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references public.users(id) on delete set null,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  constraint invitations_contact_present check (invited_email is not null or invited_phone is not null),
  constraint invitations_store_required_for_mgr_worker check (
    assigned_role not in ('manager', 'store_ops') or store_id is not null
  ),
  constraint invitations_store_company_fkey foreign key (store_id, company_id) references public.stores(id, company_id) on delete cascade
);

alter table public.invitations enable row level security;
create index if not exists idx_invitations_company on public.invitations(company_id, created_at desc);
create index if not exists idx_invitations_store on public.invitations(store_id, created_at desc);

-- 6. Helper functions (security definer, fixed search_path, strict company+store enforcement)
create or replace function public.app_company() returns uuid
language sql stable security definer set search_path = public as $$
  select company_id from public.users where id = auth.uid()
$$;

create or replace function public.can_see_company(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.users u
    where u.id = auth.uid()
      and u.account_type = 'staff'
      and u.account_status = 'approved'
      and u.is_active = true
      and u.email_verified = true
      and u.company_id is not null
      and u.company_id = p_company
  )
$$;

create or replace function public.user_can_see_store(p_user uuid, p_store uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when u.account_type <> 'staff'
        or u.account_status <> 'approved'
        or not u.is_active
        or not u.email_verified then false
      when u.company_id is null or s.company_id <> u.company_id then false
      when u.role = 'admin' then true
      when u.store_id is not null then s.id = u.store_id
      when u.scope_region is not null then s.region = u.scope_region
      else u.role <> 'store_ops'
    end
    from public.users u
    join public.stores s on s.id = p_store
    where u.id = p_user
  ), false)
$$;

create or replace function public.can_see_region(p_region text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when u.account_type <> 'staff'
        or u.account_status <> 'approved'
        or not u.is_active
        or not u.email_verified then false
      when u.company_id is null then false
      when u.role = 'admin' then true
      when u.store_id is not null then p_region is not null and p_region = (select s.region from public.stores s where s.id = u.store_id and s.company_id = u.company_id)
      when u.scope_region is not null then p_region is not null and p_region = u.scope_region
      else u.role <> 'store_ops'
    end
    from public.users u
    where u.id = auth.uid()
  ), false)
$$;

create or replace function public.can_review_request(
  p_req_role user_role,
  p_req_region text,
  p_req_store uuid
) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when u.account_type <> 'staff'
        or u.account_status <> 'approved'
        or not u.is_active
        or not u.email_verified then false
      when u.company_id is null then false
      when u.role = 'admin' then (
        p_req_store is null or exists (select 1 from public.stores s where s.id = p_req_store and s.company_id = u.company_id)
      )
      when u.role = 'manager' then (
        coalesce((select ap.allow_manager_approval from public.approval_policy ap where ap.role_name = p_req_role), false)
        and p_req_role in ('analyst', 'store_ops', 'viewer')
        and (
          (u.store_id is not null and p_req_store = u.store_id)
          or (
            u.store_id is null
            and (
              (p_req_store is not null and public.user_can_see_store(u.id, p_req_store))
              or (p_req_store is null and (u.scope_region is null or p_req_region is null or u.scope_region = p_req_region))
            )
          )
        )
      )
      else false
    end
    from public.users u
    where u.id = auth.uid()
  ), false)
$$;

create or replace function public.is_assignable(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.users u
    where u.id = p_user
      and u.account_type = 'staff'
      and u.account_status = 'approved'
      and u.is_active = true
      and u.email_verified = true
      and u.role in ('admin', 'manager', 'analyst', 'store_ops')
      and (auth.uid() is null or (u.company_id is not null and u.company_id = public.app_company()))
  )
$$;

create or replace function public.list_assignable_users()
returns table(id uuid, name text, role user_role)
language sql stable security definer set search_path = public as $$
  select u.id, u.name, u.role
  from public.users u
  where public.app_role() is not null
    and u.account_type = 'staff'
    and u.account_status = 'approved'
    and u.is_active = true
    and u.email_verified = true
    and u.role in ('admin', 'manager', 'analyst', 'store_ops')
    and u.company_id is not null
    and u.company_id = public.app_company()
    and (
      public.app_role() in ('admin', 'analyst', 'viewer')
      or (public.app_store() is null and public.app_scope_region() is null)
      or u.store_id = public.app_store()
      or (public.app_store() is null and public.app_scope_region() is not null and u.scope_region = public.app_scope_region())
    )
  order by u.name
$$;

revoke all on function public.app_company() from public, anon;
grant execute on function public.app_company() to authenticated, service_role;
revoke all on function public.can_see_company(uuid) from public, anon;
grant execute on function public.can_see_company(uuid) to authenticated, service_role;
revoke all on function public.list_assignable_users() from public, anon;
grant execute on function public.list_assignable_users() to authenticated, service_role;

-- 7. Integrity & default company_id triggers
create or replace function public.enforce_store_company_on_write() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    new.company_id := public.app_company();
  end if;
  if new.company_id is null then
    new.company_id := '00000000-0000-4000-a000-000000000001';
  end if;
  return new;
end $$;

drop trigger if exists stores_company_guard on public.stores;
create trigger stores_company_guard before insert or update on public.stores
for each row execute function public.enforce_store_company_on_write();

create or replace function public.enforce_user_company_store_integrity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_store_company uuid;
  v_trusted text := coalesce(current_setting('rivet.trusted_op', true), '');
begin
  -- Verify store belongs to user's company whenever store_id is set
  if new.store_id is not null then
    select company_id into v_store_company from public.stores where id = new.store_id;
    if not found then
      raise exception 'invalid_input' using errcode = '22023';
    end if;
    if new.company_id is null then
      new.company_id := v_store_company;
    elsif new.company_id <> v_store_company then
      raise exception 'cross_company_store_mismatch' using errcode = '22023';
    end if;
  end if;

  -- Legacy/test compatibility when service_role seeds a staff account without explicit company_id
  if auth.uid() is null and new.company_id is null and new.account_type = 'staff' and (new.role <> 'viewer' or new.account_status <> 'pending') then
    new.company_id := '00000000-0000-4000-a000-000000000001';
  end if;

  -- Prevent any direct non-RPC cross-company transfer even by an admin (self-updates fall through to RLS users_update_self check)
  if tg_op = 'UPDATE' and auth.uid() is not null and v_trusted <> '1' and auth.uid() is distinct from old.id and old.company_id is not null and new.company_id is distinct from old.company_id then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  -- Non-admin updates on OTHER users cannot mutate privilege/company/store columns outside trusted RPCs
  if tg_op = 'UPDATE' and auth.uid() is not null and v_trusted <> '1' and auth.uid() is distinct from old.id and public.app_role() is distinct from 'admin' then
    if new.role is distinct from old.role
      or new.company_id is distinct from old.company_id
      or new.store_id is distinct from old.store_id
      or new.account_status is distinct from old.account_status
      or new.account_type is distinct from old.account_type
      or new.email_verified is distinct from old.email_verified
      or new.scope_region is distinct from old.scope_region
      or new.is_active is distinct from old.is_active then
      raise exception 'not_permitted_or_not_found' using errcode = '42501';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists users_company_store_integrity on public.users;
create trigger users_company_store_integrity before insert or update on public.users
for each row execute function public.enforce_user_company_store_integrity();

create or replace function public.assign_default_company_id() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_store_comp uuid;
  j jsonb := to_jsonb(new);
begin
  if new.company_id is not null then
    return new;
  end if;

  if j->>'store_id' is not null then
    select company_id into v_store_comp from public.stores where id = (j->>'store_id')::uuid;
  elsif j->>'incident_id' is not null then
    select s.company_id into v_store_comp
    from public.incidents i
    join public.stores s on s.id = i.store_id
    where i.id = (j->>'incident_id')::uuid;
  elsif j->>'inferred_store_id' is not null then
    select company_id into v_store_comp from public.stores where id = (j->>'inferred_store_id')::uuid;
  end if;

  new.company_id := coalesce(
    v_store_comp,
    case when auth.uid() is not null then public.app_company() else null end,
    '00000000-0000-4000-a000-000000000001'
  );
  return new;
end $$;

do $$ declare t text; begin
  foreach t in array array['feedback','actions','reports','ingestion_jobs','notifications','workload_batches','cross_store_clusters'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_assign_company', t);
    execute format('create trigger %I before insert on public.%I for each row execute function public.assign_default_company_id()', t || '_assign_company', t);
  end loop;
end $$;

-- 8. Update RLS policies for strict company & store isolation
drop policy if exists companies_read on public.companies;
create policy companies_read on public.companies for select to authenticated
  using (id = public.app_company());

drop policy if exists stores_insert on public.stores;
drop policy if exists stores_update on public.stores;
drop policy if exists stores_delete on public.stores;
create policy stores_insert on public.stores for insert to authenticated
  with check (public.app_role() = 'admin' and company_id = public.app_company());
create policy stores_update on public.stores for update to authenticated
  using (public.app_role() = 'admin' and company_id = public.app_company())
  with check (public.app_role() = 'admin' and company_id = public.app_company());
create policy stores_delete on public.stores for delete to authenticated
  using (public.app_role() = 'admin' and company_id = public.app_company());

drop policy if exists users_read on public.users;
create policy users_read on public.users for select to authenticated
  using (
    id = auth.uid()
    or (
      account_type = 'staff'
      and company_id is not null
      and company_id = public.app_company()
      and (
        public.app_role() = 'admin'
        or (
          public.app_role() = 'manager'
          and (
            (public.app_store() is not null and store_id = public.app_store())
            or (public.app_store() is null and (scope_region is null or scope_region = public.app_scope_region()))
          )
        )
      )
    )
  );

drop policy if exists users_update_self on public.users;
create policy users_update_self on public.users for update to authenticated
  using (
    id = auth.uid()
    and account_type = 'staff'
    and account_status = 'approved'
    and is_active = true
    and email_verified = true
  )
  with check (
    id = auth.uid()
    and role = (select u.role from public.users u where u.id = auth.uid())
    and company_id is not distinct from (select u.company_id from public.users u where u.id = auth.uid())
    and account_status = (select u.account_status from public.users u where u.id = auth.uid())
    and account_type = (select u.account_type from public.users u where u.id = auth.uid())
    and email_verified = (select u.email_verified from public.users u where u.id = auth.uid())
    and is_active = (select u.is_active from public.users u where u.id = auth.uid())
    and scope_region is not distinct from (select u.scope_region from public.users u where u.id = auth.uid())
    and store_id is not distinct from (select u.store_id from public.users u where u.id = auth.uid())
  );

drop policy if exists users_admin_all on public.users;
create policy users_admin_all on public.users for all to authenticated
  using (
    public.app_role() = 'admin'
    and (
      company_id = public.app_company()
      or (account_type = 'customer' and company_id is null and public.app_company() = '00000000-0000-4000-a000-000000000001')
    )
  )
  with check (
    public.app_role() = 'admin'
    and (
      company_id = public.app_company()
      or (account_type = 'customer' and company_id is null and public.app_company() = '00000000-0000-4000-a000-000000000001')
    )
  );

drop policy if exists reg_req_read on public.registration_requests;
create policy reg_req_read on public.registration_requests for select to authenticated
  using (
    user_id = auth.uid()
    or (
      company_id is not null
      and company_id = public.app_company()
      and (
        public.app_role() = 'admin'
        or (public.app_role() = 'manager' and public.can_review_request(requested_role, requested_region, requested_store_id))
      )
    )
  );

drop policy if exists user_role_audit_read on public.user_role_audit;
create policy user_role_audit_read on public.user_role_audit for select to authenticated
  using (
    (public.app_role() = 'admin' and company_id = public.app_company())
    or (public.app_role() = 'manager' and target_user_id = auth.uid())
  );

drop policy if exists invitations_read on public.invitations;
create policy invitations_read on public.invitations for select to authenticated
  using (
    public.can_see_company(company_id)
    and (
      public.app_role() = 'admin'
      or (public.app_role() = 'manager' and store_id is not null and store_id = public.app_store())
    )
  );

drop policy if exists reports_read on public.reports;
create policy reports_read on public.reports for select to authenticated
  using (company_id = public.app_company() and public.can_see_region(region));

drop policy if exists ingestion_jobs_read on public.ingestion_jobs;
create policy ingestion_jobs_read on public.ingestion_jobs for select to authenticated
  using (company_id = public.app_company() and public.app_role() in ('admin', 'manager', 'analyst'));

drop policy if exists actions_read on public.actions;
create policy actions_read on public.actions for select to authenticated
  using (
    (incident_id is null and company_id = public.app_company() and public.app_role() <> 'store_ops')
    or public.can_see_incident(incident_id)
  );

drop policy if exists feedback_read on public.feedback;
create policy feedback_read on public.feedback for select to authenticated
  using (
    (store_id is not null and public.can_see_store(store_id))
    or (inferred_store_id is not null and public.can_see_store(inferred_store_id))
    or (store_id is null and inferred_store_id is null and company_id = public.app_company() and public.app_role() in ('admin', 'manager', 'analyst'))
  );

drop policy if exists feedback_write on public.feedback;
create policy feedback_write on public.feedback for update to authenticated
  using (
    public.can_write()
    and (
      (store_id is not null and public.can_see_store(store_id))
      or (inferred_store_id is not null and public.can_see_store(inferred_store_id))
      or (store_id is null and inferred_store_id is null and company_id = public.app_company() and public.app_role() in ('admin', 'manager', 'analyst'))
    )
  )
  with check (
    public.can_write()
    and company_id = public.app_company()
  );

drop policy if exists notifications_read on public.notifications;
create policy notifications_read on public.notifications for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.app_role() is not null
      and user_id is null
      and company_id = public.app_company()
      and (incident_id is null or public.can_see_incident(incident_id))
    )
  );

drop policy if exists workload_batches_read on public.workload_batches;
create policy workload_batches_read on public.workload_batches for select to authenticated
  using (company_id = public.app_company() and (public.is_manager() or public.app_role() = 'analyst'));

drop policy if exists cross_store_clusters_read on public.cross_store_clusters;
create policy cross_store_clusters_read on public.cross_store_clusters for select to authenticated
  using (
    company_id = public.app_company()
    and (
      (public.app_role() = 'admin' or (public.app_role() in ('manager', 'analyst') and public.app_store() is null and public.app_scope_region() is null))
      or exists (select 1 from public.cross_store_cluster_members m where m.cluster_id = id and public.can_see_incident(m.incident_id))
    )
  );

-- 9. Update handle_new_user() to preserve strict defaults (null company until registered/invited)
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public, auth as $$
declare
  v_j jsonb := to_jsonb(new);
  v_provider text := coalesce(v_j->'raw_app_meta_data'->>'provider', 'email');
  v_email text := nullif(btrim(coalesce(new.email, '')), '');
  v_phone text := nullif(btrim(coalesce(v_j->>'phone', '')), '');
  v_email_confirmed timestamptz := nullif(v_j->>'email_confirmed_at', '')::timestamptz;
  v_phone_confirmed timestamptz := nullif(v_j->>'phone_confirmed_at', '')::timestamptz;
  v_email_verified boolean := (v_email_confirmed is not null);
  v_phone_verified boolean := (v_phone_confirmed is not null);
  v_is_phone_customer boolean := (v_provider = 'phone' and v_email is null and v_phone is not null);
  v_name text := coalesce(
    nullif(btrim(coalesce(new.raw_user_meta_data->>'name', new.raw_user_meta_data->>'full_name', '')), ''),
    case
      when v_is_phone_customer then 'Customer ' || right(v_phone, 4)
      else coalesce(nullif(split_part(coalesce(v_email, 'user@rivet.local'), '@', 1), ''), 'RIVET User')
    end
  );
begin
  perform set_config('rivet.trusted_op', '1', true);
  insert into public.users(
    id, name, email, role, account_status, account_type, email_verified, email_verified_at, auth_provider, phone_e164, phone_verified
  )
  values (
    new.id,
    v_name,
    v_email,
    'viewer',
    case when v_is_phone_customer and v_phone_verified then 'approved' else 'pending' end,
    case when v_is_phone_customer then 'customer' else 'staff' end,
    case when v_is_phone_customer then false else v_email_verified end,
    v_email_confirmed,
    v_provider,
    v_phone,
    v_phone_verified
  )
  on conflict (id) do nothing;
  return new;
end $$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- 10. Public company lookup helper (safe metadata only: id, name, company_code)
create or replace function public.list_public_companies()
returns table(id uuid, name text, company_code text)
language sql stable security definer set search_path = public as $$
  select c.id, c.name, c.company_code
  from public.companies c
  order by c.name
$$;

create or replace function public.list_stores_for_company(p_company_id uuid)
returns table(id uuid, company_id uuid, store_code text, store_name text, region text, city text)
language sql stable security definer set search_path = public as $$
  select s.id, s.company_id, s.store_code, s.store_name, s.region, s.city
  from public.stores s
  where s.company_id = p_company_id
  order by s.store_code
$$;

revoke all on function public.list_public_companies() from public;
grant execute on function public.list_public_companies() to anon, authenticated, service_role;
revoke all on function public.list_stores_for_company(uuid) from public;
grant execute on function public.list_stores_for_company(uuid) to anon, authenticated, service_role;

-- 11. Company Admin registration RPC (creates isolated company + assigns founder admin; email verification still enforced)
create or replace function public.register_company_admin(
  p_user_id uuid,
  p_full_name text,
  p_email text,
  p_company_name text,
  p_company_code text,
  p_city text,
  p_phone text default null,
  p_designation text default 'Company Admin'
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_code text := upper(regexp_replace(btrim(coalesce(p_company_code, '')), '[^A-Za-z0-9_-]+', '-', 'g'));
  v_name text := btrim(coalesce(p_company_name, ''));
  v_comp public.companies;
  v_verified boolean := false;
begin
  if p_user_id is null or p_full_name is null or length(btrim(p_full_name)) < 2 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if length(v_name) < 2 or length(v_name) > 120 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if v_code !~ '^[A-Z0-9_-]{3,24}$' then
    raise exception 'invalid_company_code' using errcode = '22023';
  end if;
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  if exists (select 1 from public.companies c where c.company_code = v_code) then
    raise exception 'company_already_exists' using errcode = '23505';
  end if;

  perform set_config('rivet.trusted_op', '1', true);

  insert into public.companies(name, company_code)
  values (v_name, v_code)
  returning * into v_comp;

  select coalesce(email_verified, false) into v_verified from public.users where id = p_user_id;

  insert into public.users(
    id, name, email, role, account_status, account_type, company_id, store_id, scope_region,
    city, designation, phone_e164, email_verified, is_active, scope_review_required
  ) values (
    p_user_id,
    btrim(p_full_name),
    lower(btrim(p_email)),
    'admin',
    'approved',
    'staff',
    v_comp.id,
    null,
    null,
    btrim(p_city),
    coalesce(nullif(btrim(coalesce(p_designation, '')), ''), 'Company Admin'),
    nullif(btrim(coalesce(p_phone, '')), ''),
    coalesce(v_verified, false),
    true,
    false
  )
  on conflict (id) do update set
    name = excluded.name,
    role = 'admin',
    account_status = 'approved',
    account_type = 'staff',
    company_id = excluded.company_id,
    store_id = null,
    scope_region = null,
    city = excluded.city,
    designation = excluded.designation,
    phone_e164 = coalesce(excluded.phone_e164, public.users.phone_e164),
    is_active = true,
    scope_review_required = false;

  insert into public.user_role_audit(target_user_id, actor_id, company_id, action, details)
  values (
    p_user_id,
    p_user_id,
    v_comp.id,
    'company_registered',
    jsonb_build_object('company_id', v_comp.id, 'company_name', v_comp.name, 'company_code', v_comp.company_code, 'designation', p_designation)
  );

  return jsonb_build_object(
    'company_id', v_comp.id,
    'company_name', v_comp.name,
    'company_code', v_comp.company_code,
    'user_id', p_user_id,
    'role', 'admin',
    'account_status', 'approved'
  );
end $$;

revoke all on function public.register_company_admin(uuid, text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.register_company_admin(uuid, text, text, text, text, text, text, text) to service_role;

-- 12. Drop old submit_registration_request overload and recreate cleanly with company/designation/phone
drop function if exists public.submit_registration_request(uuid, text, text, user_role, text, text, uuid, text);
create or replace function public.submit_registration_request(
  p_user_id uuid,
  p_full_name text,
  p_email text,
  p_requested_role user_role,
  p_city text,
  p_requested_region text default null,
  p_requested_store_id uuid default null,
  p_reason text default null,
  p_company_id uuid default null,
  p_designation text default null,
  p_phone text default null
) returns public.registration_requests
language plpgsql security definer set search_path = public as $$
declare
  v_req public.registration_requests;
  v_allow_mgr boolean := false;
  v_store_region text;
  v_store_company uuid;
  v_company_id uuid;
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
    select region, company_id into v_store_region, v_store_company from public.stores where id = p_requested_store_id;
    if not found then
      raise exception 'invalid_input' using errcode = '22023';
    end if;
    if p_company_id is not null and v_store_company <> p_company_id then
      raise exception 'cross_company_store_mismatch' using errcode = '22023';
    end if;
  end if;

  v_company_id := coalesce(p_company_id, v_store_company, '00000000-0000-4000-a000-000000000001');

  -- Strict company+store enforcement when client uses explicit company registration
  if p_company_id is not null and p_requested_role in ('manager', 'store_ops') and p_requested_store_id is null then
    raise exception 'store_required_for_role' using errcode = '22023';
  end if;

  perform set_config('rivet.trusted_op', '1', true);

  select coalesce(email_verified, false) into v_verified from public.users where id = p_user_id;

  insert into public.users(id, name, email, role, account_status, account_type, company_id, city, designation, phone_e164, email_verified)
  values (
    p_user_id,
    btrim(p_full_name),
    lower(btrim(p_email)),
    'viewer',
    'pending',
    'staff',
    v_company_id,
    btrim(p_city),
    nullif(btrim(coalesce(p_designation, '')), ''),
    nullif(btrim(coalesce(p_phone, '')), ''),
    coalesce(v_verified, false)
  )
  on conflict (id) do update set
    name = excluded.name,
    role = 'viewer',
    account_status = 'pending',
    account_type = 'staff',
    company_id = excluded.company_id,
    store_id = null,
    scope_region = null,
    city = excluded.city,
    designation = coalesce(excluded.designation, public.users.designation),
    phone_e164 = coalesce(excluded.phone_e164, public.users.phone_e164);

  insert into public.registration_requests(
    user_id, full_name, email, requested_role, city, requested_region, requested_store_id,
    reason, status, company_id, designation, phone
  ) values (
    p_user_id,
    btrim(p_full_name),
    lower(btrim(p_email)),
    p_requested_role,
    btrim(p_city),
    coalesce(nullif(btrim(coalesce(p_requested_region, '')), ''), v_store_region),
    p_requested_store_id,
    nullif(btrim(coalesce(p_reason, '')), ''),
    'pending',
    v_company_id,
    nullif(btrim(coalesce(p_designation, '')), ''),
    nullif(btrim(coalesce(p_phone, '')), '')
  )
  on conflict (user_id) do update set
    full_name = excluded.full_name,
    requested_role = excluded.requested_role,
    city = excluded.city,
    requested_region = excluded.requested_region,
    requested_store_id = excluded.requested_store_id,
    reason = excluded.reason,
    status = 'pending',
    company_id = excluded.company_id,
    designation = excluded.designation,
    phone = excluded.phone,
    decided_by = null,
    decided_at = null,
    decision_reason = null
  returning * into v_req;

  insert into public.user_role_audit(target_user_id, request_id, actor_id, company_id, action, details)
  values (
    p_user_id,
    v_req.id,
    p_user_id,
    v_company_id,
    'registration_submitted',
    jsonb_build_object(
      'company_id', v_company_id,
      'requested_role', p_requested_role,
      'city', v_req.city,
      'requested_region', v_req.requested_region,
      'requested_store_id', p_requested_store_id,
      'designation', v_req.designation
    )
  );

  select allow_manager_approval into v_allow_mgr from public.approval_policy where role_name = p_requested_role;

  -- Strictly notify ONLY approvers inside the SAME company!
  for u in select id, email, name from public.users where
      account_type = 'staff'
      and account_status = 'approved'
      and is_active = true
      and email_verified = true
      and company_id = v_company_id
      and id <> p_user_id
      and (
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
    insert into public.notifications(user_id, company_id, type, title, body, request_id, dedupe_key, emergency, action_required, metadata)
    values (
      u.id,
      v_company_id,
      'account_registration',
      'New Account Approval Required: ' || v_req.full_name,
      v_req.full_name || ' (' || v_req.email || ') requested ' || v_req.requested_role::text || ' access in ' || v_req.city || '.',
      v_req.id,
      'regreq:' || v_req.id::text || ':' || u.id::text || ':' || extract(epoch from v_req.updated_at)::text,
      false,
      'Review and accept or reject the pending account request.',
      jsonb_build_object(
        'request_id', v_req.id,
        'company_id', v_company_id,
        'full_name', v_req.full_name,
        'email', v_req.email,
        'requested_role', v_req.requested_role,
        'city', v_req.city,
        'requested_region', v_req.requested_region,
        'requested_store_id', v_req.requested_store_id,
        'status', 'pending'
      )
    )
    on conflict (dedupe_key) do nothing;

    insert into public.email_outbox(idempotency_key, recipient_email, recipient_user_id, template, subject, payload)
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

-- 13. Update decide_registration_request with strict same-company & store checks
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
  v_actor_company uuid := public.app_company();
  v_req public.registration_requests%rowtype;
  v_final_role user_role;
  v_final_region text;
  v_final_store uuid;
  v_store_region text;
  v_store_company uuid;
begin
  if v_actor is null or v_actor_role not in ('admin','manager') or v_actor_company is null then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if p_decision not in ('approved','rejected') then
    raise exception 'invalid_decision' using errcode = '22023';
  end if;

  select * into v_req from public.registration_requests where id = p_request_id for update;
  if not found or v_req.company_id is distinct from v_actor_company then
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

  perform set_config('rivet.trusted_op', '1', true);

  if p_decision = 'approved' then
    v_final_role := coalesce(p_approved_role, v_req.requested_role);
    if v_actor_role = 'manager' and v_final_role in ('admin','manager') then
      raise exception 'role_escalation_forbidden' using errcode = '42501';
    end if;
    v_final_store := coalesce(p_store_id, v_req.requested_store_id);
    if v_final_store is not null then
      select region, company_id into v_store_region, v_store_company from public.stores where id = v_final_store;
      if not found or v_store_company <> v_req.company_id then
        raise exception 'cross_company_store_mismatch' using errcode = '22023';
      end if;
    end if;
    if v_final_role = 'store_ops' and v_final_store is null then
      raise exception 'store_required_for_store_ops' using errcode = '22023';
    end if;
    if v_final_role = 'manager' and v_final_store is null and v_req.designation is not null then
      raise exception 'store_required_for_manager' using errcode = '22023';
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

    update public.registration_requests set
      status = 'approved',
      approved_role = v_final_role,
      assigned_region = v_final_region,
      assigned_store_id = v_final_store,
      decided_by = v_actor,
      decided_at = now(),
      decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
    where id = v_req.id returning * into v_req;

    update public.users set
      role = v_final_role,
      account_status = 'approved',
      account_type = 'staff',
      company_id = v_req.company_id,
      is_active = true,
      scope_region = v_final_region,
      store_id = v_final_store,
      designation = coalesce(v_req.designation, designation),
      scope_review_required = false
    where id = v_req.user_id;

    insert into public.user_role_audit(target_user_id, request_id, actor_id, company_id, action, details)
    values (
      v_req.user_id,
      v_req.id,
      v_actor,
      v_req.company_id,
      'registration_approved',
      jsonb_build_object('company_id', v_req.company_id, 'role', v_final_role, 'region', v_final_region, 'store_id', v_final_store, 'reason', v_req.decision_reason)
    );

    insert into public.notifications(user_id, company_id, type, title, body, request_id, dedupe_key, action_required)
    values (
      v_req.user_id,
      v_req.company_id,
      'account_approved',
      'Your RIVET account request has been approved',
      'Granted role: ' || v_final_role::text || coalesce(' · Region: ' || v_final_region, '') || '. Sign in with your verified email to open RIVET.',
      v_req.id,
      'regdecision:' || v_req.id::text || ':approved',
      'Refresh or sign in to access your workspace.'
    )
    on conflict (dedupe_key) do nothing;

    insert into public.email_outbox(idempotency_key, recipient_email, recipient_user_id, template, subject, payload)
    values (
      'reg_decision:' || v_req.id::text || ':approved',
      v_req.email,
      v_req.user_id,
      'approval_approved',
      'Your RIVET Account Has Been Approved',
      jsonb_build_object('applicant_name', v_req.full_name, 'approved_role', v_final_role, 'assigned_region', v_final_region, 'decided_at', v_req.decided_at)
    )
    on conflict (idempotency_key) do nothing;
  else
    update public.registration_requests set
      status = 'rejected',
      decided_by = v_actor,
      decided_at = now(),
      decision_reason = nullif(btrim(coalesce(p_reason, '')), '')
    where id = v_req.id returning * into v_req;

    update public.users set
      role = 'viewer',
      account_status = 'rejected',
      is_active = false
    where id = v_req.user_id;

    insert into public.user_role_audit(target_user_id, request_id, actor_id, company_id, action, details)
    values (
      v_req.user_id,
      v_req.id,
      v_actor,
      v_req.company_id,
      'registration_rejected',
      jsonb_build_object('reason', v_req.decision_reason)
    );

    insert into public.notifications(user_id, company_id, type, title, body, request_id, dedupe_key, action_required)
    values (
      v_req.user_id,
      v_req.company_id,
      'account_rejected',
      'Your RIVET account request was not approved',
      coalesce(v_req.decision_reason, 'Contact a workspace administrator if you believe this was in error.'),
      v_req.id,
      'regdecision:' || v_req.id::text || ':rejected',
      'Review the decision note or contact your administrator.'
    )
    on conflict (dedupe_key) do nothing;

    insert into public.email_outbox(idempotency_key, recipient_email, recipient_user_id, template, subject, payload)
    values (
      'reg_decision:' || v_req.id::text || ':rejected',
      v_req.email,
      v_req.user_id,
      'approval_rejected',
      'Update on Your RIVET Account Request',
      jsonb_build_object('applicant_name', v_req.full_name, 'decision_reason', v_req.decision_reason, 'decided_at', v_req.decided_at)
    )
    on conflict (idempotency_key) do nothing;
  end if;

  insert into public.notification_reads(notification_id, user_id, acknowledged_at)
  select n.id, n.user_id, now()
  from public.notifications n
  where n.request_id = v_req.id and n.type = 'account_registration' and n.user_id is not null
  on conflict (notification_id, user_id) do update set acknowledged_at = now();

  return v_req;
end $$;

-- 14. Invitations RPCs (create, inspect, accept, revoke)
create or replace function public.create_invitation(
  p_email text,
  p_phone text,
  p_assigned_role user_role,
  p_store_id uuid,
  p_designation text,
  p_token_hash text,
  p_expires_at timestamptz
) returns public.invitations
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_role user_role := public.app_role();
  v_company uuid := public.app_company();
  v_my_store uuid := public.app_store();
  v_store_company uuid;
  v_email text := nullif(lower(btrim(coalesce(p_email, ''))), '');
  v_phone text := nullif(btrim(coalesce(p_phone, '')), '');
  v_inv public.invitations;
begin
  if v_actor is null or v_role not in ('admin', 'manager') or v_company is null then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if v_email is null and v_phone is null then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if p_assigned_role not in ('manager', 'store_ops', 'analyst') then
    raise exception 'role_escalation_forbidden' using errcode = '42501';
  end if;

  if v_role = 'manager' then
    if p_assigned_role <> 'store_ops' then
      raise exception 'role_escalation_forbidden' using errcode = '42501';
    end if;
    if v_my_store is null or p_store_id is distinct from v_my_store then
      raise exception 'not_permitted_or_not_found' using errcode = '42501';
    end if;
  end if;

  if p_assigned_role in ('manager', 'store_ops') and p_store_id is null then
    raise exception 'store_required_for_role' using errcode = '22023';
  end if;

  if p_store_id is not null then
    select company_id into v_store_company from public.stores where id = p_store_id;
    if not found or v_store_company <> v_company then
      raise exception 'cross_company_store_mismatch' using errcode = '22023';
    end if;
  end if;

  insert into public.invitations(
    company_id, store_id, invited_email, invited_phone, assigned_role, designation, invited_by, token_hash, expires_at
  ) values (
    v_company,
    p_store_id,
    v_email,
    v_phone,
    p_assigned_role,
    nullif(btrim(coalesce(p_designation, '')), ''),
    v_actor,
    p_token_hash,
    p_expires_at
  )
  returning * into v_inv;

  insert into public.user_role_audit(actor_id, company_id, action, details)
  values (
    v_actor,
    v_company,
    'invitation_created',
    jsonb_build_object(
      'invitation_id', v_inv.id,
      'assigned_role', v_inv.assigned_role,
      'store_id', v_inv.store_id,
      'invited_email', v_inv.invited_email,
      'invited_phone', v_inv.invited_phone
    )
  );

  return v_inv;
end $$;

create or replace function public.accept_invitation(
  p_user_id uuid,
  p_token_hash text,
  p_full_name text,
  p_email text,
  p_phone text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_inv public.invitations;
  v_store_region text;
  v_store_company uuid;
  v_verified boolean := false;
  v_norm_email text := lower(btrim(coalesce(p_email, '')));
  v_norm_phone text := nullif(btrim(coalesce(p_phone, '')), '');
begin
  if p_user_id is null or p_token_hash is null or length(btrim(p_full_name)) < 2 then
    raise exception 'invalid_input' using errcode = '22023';
  end if;
  if auth.uid() is not null and auth.uid() <> p_user_id then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  select * into v_inv from public.invitations where token_hash = p_token_hash for update;
  if not found then
    raise exception 'invitation_not_found' using errcode = '22023';
  end if;
  if v_inv.revoked_at is not null then
    raise exception 'invitation_revoked' using errcode = '22023';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invitation_already_used' using errcode = '22023';
  end if;
  if v_inv.expires_at <= now() then
    raise exception 'invitation_expired' using errcode = '22023';
  end if;

  if v_inv.invited_email is not null and v_inv.invited_email <> v_norm_email then
    raise exception 'invitation_identity_mismatch' using errcode = '42501';
  end if;
  if v_inv.invited_email is null and v_inv.invited_phone is not null and v_inv.invited_phone <> coalesce(v_norm_phone, '') then
    raise exception 'invitation_identity_mismatch' using errcode = '42501';
  end if;

  if v_inv.store_id is not null then
    select region, company_id into v_store_region, v_store_company from public.stores where id = v_inv.store_id;
    if not found or v_store_company <> v_inv.company_id then
      raise exception 'cross_company_store_mismatch' using errcode = '22023';
    end if;
  end if;

  perform set_config('rivet.trusted_op', '1', true);

  select coalesce(email_verified, false) into v_verified from public.users where id = p_user_id;

  insert into public.users(
    id, name, email, role, account_status, account_type, company_id, store_id, scope_region,
    designation, phone_e164, email_verified, is_active, scope_review_required
  ) values (
    p_user_id,
    btrim(p_full_name),
    v_norm_email,
    v_inv.assigned_role,
    'approved',
    'staff',
    v_inv.company_id,
    v_inv.store_id,
    v_store_region,
    v_inv.designation,
    v_norm_phone,
    coalesce(v_verified, false),
    true,
    false
  )
  on conflict (id) do update set
    name = excluded.name,
    role = excluded.role,
    account_status = 'approved',
    account_type = 'staff',
    company_id = excluded.company_id,
    store_id = excluded.store_id,
    scope_region = excluded.scope_region,
    designation = coalesce(excluded.designation, public.users.designation),
    phone_e164 = coalesce(excluded.phone_e164, public.users.phone_e164),
    is_active = true,
    scope_review_required = false;

  update public.invitations
  set accepted_at = now(), accepted_by = p_user_id
  where id = v_inv.id;

  insert into public.user_role_audit(target_user_id, actor_id, company_id, action, details)
  values (
    p_user_id,
    v_inv.invited_by,
    v_inv.company_id,
    'invitation_accepted',
    jsonb_build_object(
      'invitation_id', v_inv.id,
      'assigned_role', v_inv.assigned_role,
      'company_id', v_inv.company_id,
      'store_id', v_inv.store_id
    )
  );

  return jsonb_build_object(
    'invitation_id', v_inv.id,
    'company_id', v_inv.company_id,
    'store_id', v_inv.store_id,
    'assigned_role', v_inv.assigned_role,
    'account_status', 'approved'
  );
end $$;

create or replace function public.revoke_invitation(p_invitation_id uuid)
returns public.invitations
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_role user_role := public.app_role();
  v_company uuid := public.app_company();
  v_my_store uuid := public.app_store();
  v_inv public.invitations;
begin
  if v_actor is null or v_role not in ('admin', 'manager') or v_company is null then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  select * into v_inv from public.invitations where id = p_invitation_id for update;
  if not found or v_inv.company_id <> v_company then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if v_role = 'manager' and (v_my_store is null or v_inv.store_id is distinct from v_my_store or v_inv.assigned_role <> 'store_ops') then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if v_inv.accepted_at is not null then
    raise exception 'invitation_already_used' using errcode = '22023';
  end if;

  update public.invitations set revoked_at = coalesce(revoked_at, now()) where id = v_inv.id returning * into v_inv;
  insert into public.user_role_audit(actor_id, company_id, action, details)
  values (v_actor, v_company, 'invitation_revoked', jsonb_build_object('invitation_id', v_inv.id));
  return v_inv;
end $$;

revoke all on function public.create_invitation(text, text, user_role, uuid, text, text, timestamptz) from public, anon;
grant execute on function public.create_invitation(text, text, user_role, uuid, text, text, timestamptz) to authenticated, service_role;
revoke all on function public.accept_invitation(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.accept_invitation(uuid, text, text, text, text) to service_role;
revoke all on function public.revoke_invitation(uuid) from public, anon;
grant execute on function public.revoke_invitation(uuid) to authenticated, service_role;

-- 15. Replace admin_manage_user to enforce company isolation + store-company match + designation
drop function if exists public.admin_manage_user(uuid, user_role, text, text, uuid, department_type, boolean, text, boolean);
create or replace function public.admin_manage_user(
  p_target_user uuid,
  p_role user_role default null,
  p_account_status text default null,
  p_scope_region text default null,
  p_store_id uuid default null,
  p_department department_type default null,
  p_is_active boolean default null,
  p_reason text default null,
  p_clear_scope boolean default false,
  p_designation text default null
) returns public.users
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_actor_company uuid := public.app_company();
  v_target public.users;
  v_next_role user_role;
  v_next_status text;
  v_next_active boolean;
  v_next_store uuid;
  v_store_company uuid;
  v_store_region text;
  v_admin_count int;
  v_action text := 'role_changed';
begin
  if v_actor is null or public.app_role() <> 'admin' or v_actor_company is null then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  select * into v_target from public.users where id = p_target_user for update;
  if not found or v_target.company_id is distinct from v_actor_company then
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
      select count(*) into v_admin_count
      from public.users
      where company_id = v_actor_company
        and role = 'admin'
        and account_status = 'approved'
        and is_active = true
        and id <> p_target_user;
      if v_admin_count = 0 then
        raise exception 'last_admin_protected' using errcode = '22023';
      end if;
    end if;
  end if;

  v_next_store := case when p_clear_scope then null else coalesce(p_store_id, v_target.store_id) end;
  if v_next_role = 'admin' then
    v_next_store := null;
  end if;

  if v_next_store is not null then
    select company_id, region into v_store_company, v_store_region from public.stores where id = v_next_store;
    if not found or v_store_company <> v_actor_company then
      raise exception 'cross_company_store_mismatch' using errcode = '22023';
    end if;
  end if;

  if p_store_id is not null and v_next_role = 'store_ops' and v_next_store is null then
    raise exception 'store_required_for_store_ops' using errcode = '22023';
  end if;

  perform set_config('rivet.trusted_op', '1', true);

  update public.users set
    role = v_next_role,
    account_status = v_next_status,
    is_active = v_next_active,
    scope_region = case
      when v_next_role = 'admin' or p_clear_scope then null
      else coalesce(v_store_region, nullif(btrim(coalesce(p_scope_region, '')), ''), scope_region)
    end,
    store_id = v_next_store,
    department = coalesce(p_department, department),
    designation = coalesce(nullif(btrim(coalesce(p_designation, '')), ''), designation),
    scope_review_required = case
      when v_next_role in ('manager', 'store_ops') and v_next_store is not null then false
      when v_next_role in ('admin', 'analyst', 'viewer') then false
      else scope_review_required
    end
  where id = p_target_user returning * into v_target;

  if v_next_status = 'suspended' then v_action := 'user_suspended';
  elsif v_next_status = 'approved' and p_account_status = 'approved' then v_action := 'user_reactivated';
  elsif p_role is null and (p_scope_region is not null or p_store_id is not null or p_clear_scope) then v_action := 'scope_changed';
  end if;

  insert into public.user_role_audit(target_user_id, actor_id, company_id, action, details)
  values (
    p_target_user,
    v_actor,
    v_actor_company,
    v_action,
    jsonb_build_object(
      'role', v_target.role,
      'account_status', v_target.account_status,
      'is_active', v_target.is_active,
      'scope_region', v_target.scope_region,
      'store_id', v_target.store_id,
      'department', v_target.department,
      'designation', v_target.designation,
      'reason', nullif(btrim(coalesce(p_reason, '')), '')
    )
  );

  insert into public.notifications(user_id, company_id, type, title, body, dedupe_key)
  values (
    p_target_user,
    v_actor_company,
    'role_changed',
    'Your RIVET account settings were updated',
    'Role: ' || v_target.role::text || ' · Status: ' || v_target.account_status || coalesce(' · Reason: ' || nullif(btrim(coalesce(p_reason, '')), ''), ''),
    'user:' || p_target_user::text || ':changed:' || extract(epoch from now())::text
  ) on conflict (dedupe_key) do nothing;

  return v_target;
end $$;

-- 16. Store Manager worker management RPC (strictly scoped to manager's own store and workers only)
create or replace function public.manager_manage_worker(
  p_target_user uuid,
  p_account_status text,
  p_reason text default null
) returns public.users
language plpgsql security definer set search_path = public as $$
declare
  v_actor uuid := auth.uid();
  v_actor_role user_role := public.app_role();
  v_company uuid := public.app_company();
  v_store uuid := public.app_store();
  v_target public.users;
  v_active boolean;
begin
  if v_actor is null or v_actor_role <> 'manager' or v_company is null or v_store is null then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;
  if p_account_status not in ('approved', 'suspended') then
    raise exception 'invalid_input' using errcode = '22023';
  end if;

  select * into v_target from public.users where id = p_target_user for update;
  if not found
    or v_target.company_id <> v_company
    or v_target.store_id is distinct from v_store
    or v_target.role <> 'store_ops' then
    raise exception 'not_permitted_or_not_found' using errcode = '42501';
  end if;

  v_active := (p_account_status = 'approved');
  perform set_config('rivet.trusted_op', '1', true);

  update public.users
  set account_status = p_account_status, is_active = v_active
  where id = p_target_user
  returning * into v_target;

  insert into public.user_role_audit(target_user_id, actor_id, company_id, action, details)
  values (
    p_target_user,
    v_actor,
    v_company,
    case when p_account_status = 'suspended' then 'user_suspended' else 'user_reactivated' end,
    jsonb_build_object('store_id', v_store, 'reason', nullif(btrim(coalesce(p_reason, '')), ''))
  );

  return v_target;
end $$;

revoke all on function public.admin_manage_user(uuid, user_role, text, text, uuid, department_type, boolean, text, boolean, text) from public, anon;
grant execute on function public.admin_manage_user(uuid, user_role, text, text, uuid, department_type, boolean, text, boolean, text) to authenticated, service_role;
revoke all on function public.manager_manage_worker(uuid, text, text) from public, anon;
grant execute on function public.manager_manage_worker(uuid, text, text) to authenticated, service_role;

revoke all on function public.submit_registration_request(uuid, text, text, user_role, text, text, uuid, text, uuid, text, text) from public, anon;
grant execute on function public.submit_registration_request(uuid, text, text, user_role, text, text, uuid, text, uuid, text, text) to authenticated, service_role;

-- 17. Trusted email verification sync (preserves role/company/store immutability trigger)
create or replace function public.sync_my_email_verification(p_provider text default null)
returns boolean language plpgsql security definer set search_path = public, auth as $$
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
    perform set_config('rivet.trusted_op', '1', true);
    update public.users set
      email_verified = true,
      email_verified_at = coalesce(email_verified_at, now()),
      auth_provider = coalesce(nullif(btrim(coalesce(p_provider, '')), ''), auth_provider)
    where id = v_uid;
  end if;
  return v_confirmed;
end $$;

revoke all on function public.sync_my_email_verification(text) from public, anon;
grant execute on function public.sync_my_email_verification(text) to authenticated, service_role;
