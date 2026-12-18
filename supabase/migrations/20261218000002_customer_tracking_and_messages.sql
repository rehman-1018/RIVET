-- =====================================================================
-- RIVET Release 10: Cryptographic Customer Feedback Tracking & Two-Way Messaging
--   1. Non-sequential CSPRNG-compatible `tracking_code` (RVT-XXXX-XXXX) on
--      `public.feedback` and `public.customer_submissions`
--   2. `public.customer_messages` table with strict public/internal visibility
--   3. Company/store-isolated RLS + zero anonymous direct table access
--   4. Updated `list_customer_submissions_with_status` returning `tracking_code`
--   5. `customer_message` notification type + complete Realtime publication
-- =====================================================================

-- 1. Cryptographic 40-bit alphanumeric tracking code helper (excludes confusing 0/O/1/I/L)
create or replace function public.generate_tracking_code()
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_raw text;
  v_code text;
  i int;
begin
  loop
    v_raw := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
    v_code := 'RVT-';
    for i in 1..8 loop
      v_code := v_code || substr(v_alphabet, 1 + (('x' || substr(v_raw, (i - 1) * 2 + 1, 2))::bit(8)::int % 32), 1);
      if i = 4 then
        v_code := v_code || '-';
      end if;
    end loop;
    if not exists (select 1 from public.feedback where tracking_code = v_code)
       and not exists (select 1 from public.customer_submissions where tracking_code = v_code) then
      return v_code;
    end if;
  end loop;
end;
$$;

revoke all on function public.generate_tracking_code() from public, anon;
grant execute on function public.generate_tracking_code() to authenticated, service_role;

-- 2. Add `tracking_code` columns and constraints cleanly
alter table public.feedback
  add column if not exists tracking_code text;

alter table public.customer_submissions
  add column if not exists tracking_code text;

alter table public.feedback drop constraint if exists feedback_tracking_code_format_check;
alter table public.feedback add constraint feedback_tracking_code_format_check
  check (tracking_code is null or tracking_code ~ '^RVT-[A-Z0-9]{4}-[A-Z0-9]{4}$');

alter table public.customer_submissions drop constraint if exists customer_submissions_tracking_code_format_check;
alter table public.customer_submissions add constraint customer_submissions_tracking_code_format_check
  check (tracking_code is null or tracking_code ~ '^RVT-[A-Z0-9]{4}-[A-Z0-9]{4}$');

create unique index if not exists idx_feedback_tracking_code
  on public.feedback(tracking_code)
  where tracking_code is not null;

create unique index if not exists idx_customer_submissions_tracking_code
  on public.customer_submissions(tracking_code)
  where tracking_code is not null;

-- Optional company privacy setting controlling whether assigned handler display names appear on public tracking
alter table public.companies
  add column if not exists public_handler_names boolean not null default false;

-- Safe non-blocking backfill for operational / portal / QR / demo submissions and feedback
update public.customer_submissions cs
set tracking_code = f.tracking_code
from public.feedback f
where cs.tracking_code is null
  and cs.feedback_id = f.id
  and f.tracking_code is not null;

update public.customer_submissions
set tracking_code = public.generate_tracking_code()
where tracking_code is null;

update public.feedback f
set tracking_code = cs.tracking_code
from public.customer_submissions cs
where f.tracking_code is null
  and cs.feedback_id = f.id
  and cs.tracking_code is not null;

update public.feedback
set tracking_code = public.generate_tracking_code()
where tracking_code is null
  and (is_synthetic = false or data_source in ('portal', 'qr', 'demo', 'operational'));

-- 3. Two-way customer/staff communication thread with strict visibility separation
create table if not exists public.customer_messages (
  id uuid primary key default gen_random_uuid(),
  tracking_code text not null check (tracking_code ~ '^RVT-[A-Z0-9]{4}-[A-Z0-9]{4}$'),
  feedback_id uuid references public.feedback(id) on delete cascade,
  submission_id uuid references public.customer_submissions(id) on delete cascade,
  incident_id uuid references public.incidents(id) on delete set null,
  company_id uuid references public.companies(id) on delete cascade,
  store_id uuid references public.stores(id) on delete cascade,
  sender_type text not null check (sender_type in ('customer', 'admin', 'manager', 'store_ops', 'system')),
  sender_user_id uuid references public.users(id) on delete set null,
  sender_label text not null check (char_length(btrim(sender_label)) between 1 and 120),
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  visibility text not null default 'public' check (visibility in ('public', 'internal')),
  read_by_staff_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_customer_messages_tracking
  on public.customer_messages(tracking_code, created_at asc);

create index if not exists idx_customer_messages_incident
  on public.customer_messages(incident_id, created_at asc)
  where incident_id is not null;

create index if not exists idx_customer_messages_unread
  on public.customer_messages(company_id, created_at desc)
  where visibility = 'public' and sender_type = 'customer' and read_by_staff_at is null;

alter table public.customer_messages enable row level security;

revoke all on public.customer_messages from public, anon;
grant select, insert, update on public.customer_messages to authenticated, service_role;

drop policy if exists customer_messages_staff_read on public.customer_messages;
create policy customer_messages_staff_read on public.customer_messages for select to authenticated
using (
  public.app_role() in ('admin', 'manager', 'analyst', 'store_ops')
  and (company_id is null or public.can_see_company(company_id))
  and (store_id is null or public.can_see_store(store_id))
);

drop policy if exists customer_messages_staff_insert on public.customer_messages;
create policy customer_messages_staff_insert on public.customer_messages for insert to authenticated
with check (
  public.app_role() in ('admin', 'manager', 'store_ops')
  and sender_user_id = auth.uid()
  and sender_type = public.app_role()::text
  and (company_id is null or public.can_see_company(company_id))
  and (store_id is null or public.can_see_store(store_id))
);

drop policy if exists customer_messages_staff_mark_read on public.customer_messages;
create policy customer_messages_staff_mark_read on public.customer_messages for update to authenticated
using (
  public.app_role() in ('admin', 'manager', 'store_ops')
  and (company_id is null or public.can_see_company(company_id))
  and (store_id is null or public.can_see_store(store_id))
)
with check (
  public.app_role() in ('admin', 'manager', 'store_ops')
  and (company_id is null or public.can_see_company(company_id))
  and (store_id is null or public.can_see_store(store_id))
);

drop policy if exists customer_messages_customer_read on public.customer_messages;
create policy customer_messages_customer_read on public.customer_messages for select to authenticated
using (
  visibility = 'public'
  and exists (
    select 1
    from public.customer_submissions cs
    where cs.customer_id = auth.uid()
      and (
        cs.id = customer_messages.submission_id
        or (cs.tracking_code is not null and cs.tracking_code = customer_messages.tracking_code)
      )
  )
);

-- 4. Extend notification vocabulary to include `customer_message` cleanly
alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved',
  'priority_escalated','evidence_submitted','verification_required','incident_reopened','help_requested','evidence_rejected',
  'account_registration','account_approved','account_rejected','role_changed',
  'workload_assigned','workload_failed','ai_recommendation','due_date_changed','manager_comment',
  'recurrence_detected','action_recommended','customer_message'
));

-- 5. Update `list_customer_submissions_with_status` so authenticated portal history includes `tracking_code`
drop function if exists public.list_customer_submissions_with_status();
create or replace function public.list_customer_submissions_with_status()
returns table (
  id uuid,
  tracking_code text,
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
    cs.tracking_code,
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

-- 6. Register operational, inventory, workload & customer messaging tables in Realtime publication
do $$
declare
  tbl text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach tbl in array array[
      'feedback',
      'evidence',
      'workload_recommendations',
      'workload_jobs',
      'inventory_batches',
      'inventory_notifications',
      'suppliers',
      'customer_messages',
      'customer_submissions'
    ] loop
      begin
        execute format('alter publication supabase_realtime add table public.%I', tbl);
      exception
        when duplicate_object then null;
        when undefined_table then null;
      end;
    end loop;
  end if;
exception
  when undefined_object then null;
end $$;
