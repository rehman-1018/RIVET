-- =====================================================================
-- RIVET Performance, AI Ownership Safety & Separate Inventory/Expiry Module
-- Strict separation rule: inventory_batches, suppliers, inventory_notifications,
-- and inventory_audit_log NEVER write into public.feedback or public.incidents.
-- =====================================================================

-- 1. Suppliers table (company & store scoped, synthetic demo flag supported)
create table if not exists public.suppliers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid references public.stores(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 160),
  contact_person text not null check (char_length(btrim(contact_person)) between 2 and 120),
  email text not null check (position('@' in email) > 1),
  phone text not null check (char_length(btrim(phone)) between 6 and 40),
  address text not null default '',
  supported_categories text[] not null default '{}',
  is_demo boolean not null default false,
  created_by uuid references public.users(id) on delete set null,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint suppliers_store_company_fkey foreign key (store_id, company_id) references public.stores(id, company_id) on delete cascade
);

create index if not exists idx_suppliers_company on public.suppliers(company_id, name);
create index if not exists idx_suppliers_store on public.suppliers(store_id) where store_id is not null;

-- 2. Inventory Batches (distinct batches of same SKU tracked independently)
create table if not exists public.inventory_batches (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  supplier_id uuid not null references public.suppliers(id) on delete restrict,
  product_name text not null check (char_length(btrim(product_name)) between 1 and 160),
  product_category text not null check (char_length(btrim(product_category)) between 1 and 80),
  sku text not null check (char_length(btrim(sku)) between 1 and 64),
  batch_number text not null check (char_length(btrim(batch_number)) between 1 and 80),
  quantity_received numeric(12, 2) not null check (quantity_received > 0),
  available_quantity numeric(12, 2) not null check (available_quantity >= 0),
  unit text not null default 'kg' check (char_length(btrim(unit)) between 1 and 24),
  manufacturing_date date,
  expiry_date date not null,
  received_date date not null default current_date,
  stock_status text not null default 'active' check (
    stock_status in ('active', 'near_expiry', 'expired', 'quarantined', 'replenishment_requested', 'removed')
  ),
  sale_blocked boolean not null default false,
  alert_threshold_days int not null default 3 check (alert_threshold_days between 1 and 30),
  urgent_threshold_days int not null default 2 check (urgent_threshold_days between 1 and 30),
  alert_status text not null default 'none' check (
    alert_status in ('none', 'warning_7d', 'high_3d', 'urgent_2d', 'critical_1d', 'expired', 'resolved')
  ),
  last_evaluated_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references public.users(id) on delete set null,
  alert_resolved_at timestamptz,
  alert_resolved_by uuid references public.users(id) on delete set null,
  is_demo boolean not null default false,
  created_by uuid references public.users(id) on delete set null,
  updated_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint inventory_batches_unique_batch_per_store unique (store_id, sku, batch_number),
  constraint inventory_batches_store_company_fkey foreign key (store_id, company_id) references public.stores(id, company_id) on delete cascade
);

create index if not exists idx_inventory_batches_company_expiry on public.inventory_batches(company_id, expiry_date asc);
create index if not exists idx_inventory_batches_store_status on public.inventory_batches(store_id, stock_status, expiry_date asc);

-- 3. Inventory Notifications (manager & supplier alerts linked to batch, deduplicated)
create table if not exists public.inventory_notifications (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  batch_id uuid not null references public.inventory_batches(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  recipient_type text not null check (recipient_type in ('manager', 'supplier')),
  recipient_user_id uuid references public.users(id) on delete set null,
  recipient_label text not null,
  alert_level text not null check (
    alert_level in ('warning_7d', 'high_3d', 'urgent_2d', 'critical_1d', 'expired', 'replenishment_requested', 'replacement_requested')
  ),
  title text not null,
  body text not null,
  delivery_mode text not null default 'demo_notification' check (
    delivery_mode in ('in_app', 'demo_notification', 'delivery_not_configured', 'external_sent')
  ),
  delivery_note text,
  dedupe_key text not null unique,
  acknowledged_at timestamptz,
  acknowledged_by uuid references public.users(id) on delete set null,
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists idx_inv_notif_company_created on public.inventory_notifications(company_id, created_at desc);
create index if not exists idx_inv_notif_store_batch on public.inventory_notifications(store_id, batch_id);

-- 4. Inventory Audit Log (immutable record of stock & supplier actions)
create table if not exists public.inventory_audit_log (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid references public.stores(id) on delete cascade,
  batch_id uuid references public.inventory_batches(id) on delete cascade,
  supplier_id uuid references public.suppliers(id) on delete set null,
  action_type text not null check (
    action_type in (
      'batch_registered',
      'stock_reviewed',
      'replenishment_requested',
      'replacement_requested',
      'stock_removed',
      'quantity_updated',
      'supplier_changed',
      'alert_resolved',
      'supplier_created',
      'supplier_edited'
    )
  ),
  actor_id uuid references public.users(id) on delete set null,
  note text not null default '',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_inv_audit_company_created on public.inventory_audit_log(company_id, created_at desc);

-- 5. Enable RLS with strict company & store isolation
alter table public.suppliers enable row level security;
alter table public.inventory_batches enable row level security;
alter table public.inventory_notifications enable row level security;
alter table public.inventory_audit_log enable row level security;

drop policy if exists suppliers_read_company on public.suppliers;
create policy suppliers_read_company on public.suppliers for select to authenticated using (
  public.can_see_company(company_id)
  and (
    store_id is null
    or public.can_see_store(store_id)
  )
);

drop policy if exists suppliers_manage_scoped on public.suppliers;
create policy suppliers_manage_scoped on public.suppliers for all to authenticated
using (
  public.can_see_company(company_id)
  and public.app_role() in ('admin', 'manager')
  and (
    public.app_role() = 'admin'
    or store_id is null
    or public.can_see_store(store_id)
  )
)
with check (
  public.can_see_company(company_id)
  and public.app_role() in ('admin', 'manager')
  and (
    public.app_role() = 'admin'
    or store_id is null
    or public.can_see_store(store_id)
  )
);

drop policy if exists inv_batches_read_scoped on public.inventory_batches;
create policy inv_batches_read_scoped on public.inventory_batches for select to authenticated using (
  public.can_see_company(company_id)
  and public.can_see_store(store_id)
);

drop policy if exists inv_batches_write_scoped on public.inventory_batches;
create policy inv_batches_write_scoped on public.inventory_batches for all to authenticated
using (
  public.can_see_company(company_id)
  and public.app_role() in ('admin', 'manager', 'store_ops')
  and public.can_see_store(store_id)
)
with check (
  public.can_see_company(company_id)
  and public.app_role() in ('admin', 'manager', 'store_ops')
  and public.can_see_store(store_id)
);

drop policy if exists inv_notif_read_scoped on public.inventory_notifications;
create policy inv_notif_read_scoped on public.inventory_notifications for select to authenticated using (
  public.can_see_company(company_id)
  and public.can_see_store(store_id)
);

drop policy if exists inv_notif_update_scoped on public.inventory_notifications;
create policy inv_notif_update_scoped on public.inventory_notifications for update to authenticated
using (
  public.can_see_company(company_id)
  and public.app_role() in ('admin', 'manager')
  and public.can_see_store(store_id)
)
with check (
  public.can_see_company(company_id)
  and public.app_role() in ('admin', 'manager')
  and public.can_see_store(store_id)
);

drop policy if exists inv_audit_read_scoped on public.inventory_audit_log;
create policy inv_audit_read_scoped on public.inventory_audit_log for select to authenticated using (
  public.can_see_company(company_id)
  and (store_id is null or public.can_see_store(store_id))
);

grant select, insert, update on public.suppliers, public.inventory_batches, public.inventory_notifications, public.inventory_audit_log to authenticated, service_role;

-- 6. AI Assignment Explanation, Single Active Ownership & Query Performance Indexes
alter table public.incidents
  add column if not exists ai_assignment_explanation jsonb;

alter table public.workload_jobs
  add column if not exists ai_assignment_explanation jsonb;

-- Enforce at DB level that an incident can never have >1 active pending AI recommendation or >1 active job
create unique index if not exists idx_workload_recs_single_pending_incident
  on public.workload_recommendations(incident_id)
  where status = 'pending';

create unique index if not exists idx_workload_jobs_single_active_incident
  on public.workload_jobs(incident_id)
  where status in ('queued', 'processing');

-- Composite operational indexes for fast command center, incidents & action queue queries
create index if not exists idx_incidents_store_cat_status_obs
  on public.incidents(store_id, category, status, last_observed_at desc);

create index if not exists idx_actions_assignee_status_due
  on public.actions(assigned_to, status, due_date);
