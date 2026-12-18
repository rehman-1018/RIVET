-- =====================================================================
-- RIVET Systematic Retail Intelligence Expansion:
--   1. Shelf-to-Stockout Radar fields on `public.inventory_batches`
--   2. Store Action Autopilot extensions on existing `public.actions`
--   3. Unified `public.retail_signals` ledger (Stockout Radar,
--      Smart Markdown & Waste Rescue, Customer Promise Recovery,
--      and Outcome Tracking) with strict company/store RLS + dedupe
--   4. TimeLens `incident_events` & `notifications` vocabularies
-- =====================================================================

-- 1. Extend existing inventory_batches additively for deterministic velocity & markdown math
alter table public.inventory_batches
  add column if not exists unit_price numeric(10, 2) not null default 0 check (unit_price >= 0),
  add column if not exists hourly_sales_velocity numeric(8, 2) not null default 0 check (hourly_sales_velocity >= 0),
  add column if not exists supplier_lead_time_hours int not null default 24 check (supplier_lead_time_hours between 1 and 720),
  add column if not exists backroom_quantity numeric(12, 2) not null default 0 check (backroom_quantity >= 0),
  add column if not exists aisle_zone text;

-- 2. Extend existing public.actions (Store Action Autopilot reuses existing task manager)
alter table public.actions
  add column if not exists company_id uuid references public.companies(id) on delete cascade,
  add column if not exists store_id uuid references public.stores(id) on delete cascade,
  add column if not exists retail_signal_id uuid,
  add column if not exists sku text,
  add column if not exists batch_number text,
  add column if not exists task_type text not null default 'general' check (
    task_type in ('general', 'replenishment', 'markdown_review', 'quality_inspection', 'customer_followup', 'aisle_inspection')
  ),
  add column if not exists approval_state text not null default 'not_required' check (
    approval_state in ('not_required', 'pending_approval', 'approved', 'rejected')
  ),
  add column if not exists verification_state text not null default 'pending' check (
    verification_state in ('pending', 'completed', 'verified', 'rejected', 'cancelled')
  ),
  add column if not exists verified_by uuid references public.users(id) on delete set null,
  add column if not exists verified_at timestamptz,
  add column if not exists outcome_notes text;

create index if not exists idx_actions_company_store_type
  on public.actions(company_id, store_id, status, verification_state);

-- 3. Unified Retail Signal & Recovery Ledger (shared signal pipeline across all 4 capabilities)
create table if not exists public.retail_signals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  signal_type text not null check (
    signal_type in ('stockout_risk', 'markdown_rescue', 'customer_recovery', 'store_autopilot')
  ),
  risk_level text not null check (
    risk_level in ('critical', 'high', 'moderate', 'low', 'insufficient_data')
  ),
  confidence_level text not null check (
    confidence_level in ('high', 'medium', 'low', 'unavailable')
  ),
  title text not null,
  reason text not null,
  recommended_action text not null,
  recommendation_kind text not null default 'review',
  data_limitations text,
  sku text,
  batch_number text,
  product_name text,
  product_category text,
  aisle_zone text,
  source_batch_id uuid references public.inventory_batches(id) on delete set null,
  source_incident_id uuid references public.incidents(id) on delete set null,
  source_feedback_id uuid references public.feedback(id) on delete set null,
  linked_action_id uuid references public.actions(id) on delete set null,
  customer_tracking_code text,
  metrics_snapshot jsonb not null default '{}'::jsonb,
  approval_status text not null default 'not_required' check (
    approval_status in ('not_required', 'pending_approval', 'approved', 'rejected')
  ),
  approved_by uuid references public.users(id) on delete set null,
  approved_at timestamptz,
  rejection_reason text,
  recovery_status text not null default 'not_applicable' check (
    recovery_status in ('not_applicable', 'suggested', 'awaiting_approval', 'approved', 'customer_contacted', 'resolved', 'declined', 'closed')
  ),
  customer_safe_status text,
  estimated_impact jsonb not null default '{}'::jsonb,
  actual_impact jsonb not null default '{}'::jsonb,
  verified_impact jsonb not null default '{}'::jsonb,
  is_demo boolean not null default false,
  dedupe_key text not null unique,
  created_by uuid references public.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint retail_signals_store_company_fkey foreign key (store_id, company_id) references public.stores(id, company_id) on delete cascade
);

create index if not exists idx_retail_signals_company_type
  on public.retail_signals(company_id, signal_type, risk_level, created_at desc);

create index if not exists idx_retail_signals_store_sku
  on public.retail_signals(store_id, sku, approval_status)
  where sku is not null;

-- Add foreign key from actions.retail_signal_id -> retail_signals.id idempotently
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'actions_retail_signal_fkey'
  ) then
    alter table public.actions
      add constraint actions_retail_signal_fkey
      foreign key (retail_signal_id) references public.retail_signals(id) on delete set null;
  end if;
end $$;

alter table public.retail_signals enable row level security;

revoke all on public.retail_signals from public, anon;
grant select, insert, update on public.retail_signals to authenticated, service_role;

drop policy if exists retail_signals_read_scoped on public.retail_signals;
create policy retail_signals_read_scoped on public.retail_signals for select to authenticated
using (
  public.app_role() in ('admin', 'manager', 'analyst', 'store_ops')
  and public.can_see_company(company_id)
  and public.can_see_store(store_id)
);

drop policy if exists retail_signals_manage_scoped on public.retail_signals;
create policy retail_signals_manage_scoped on public.retail_signals for all to authenticated
using (
  public.app_role() in ('admin', 'manager')
  and public.can_see_company(company_id)
  and public.can_see_store(store_id)
)
with check (
  public.app_role() in ('admin', 'manager')
  and public.can_see_company(company_id)
  and public.can_see_store(store_id)
);

-- 4. Extend TimeLens incident_events & notifications vocabularies safely
alter table public.incident_events drop constraint if exists incident_events_event_type_check;
alter table public.incident_events add constraint incident_events_event_type_check check (event_type in (
  'feedback_received','incident_created','signal_detected','alert_generated','severity_changed','status_changed',
  'owner_assigned','action_started','note_added','signal_feedback','resolved',
  'priority_changed','task_acknowledged','work_started','help_requested','evidence_submitted','evidence_approved',
  'evidence_rejected','more_evidence_requested','verification_requested','exception_recorded','reopened','alert_acknowledged',
  'recurrence_confirmed','recurrence_dismissed','recommendation_approved','recommendation_rejected',
  'consensus_incident_created','feedback_linked_to_consensus','ghost_twin_simulated','virtual_quarantine_confirmed',
  'real_quarantine_executed','customer_status_broadcast','supplier_dispute_approved',
  'retail_signal_detected','markdown_approved','markdown_rejected','recovery_approved','recovery_contacted',
  'autopilot_task_created','autopilot_task_verified','outcome_recorded'
));

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved',
  'priority_escalated','evidence_submitted','verification_required','incident_reopened','help_requested','evidence_rejected',
  'account_registration','account_approved','account_rejected','role_changed',
  'workload_assigned','workload_failed','ai_recommendation','due_date_changed','manager_comment',
  'recurrence_detected','action_recommended','customer_message',
  'ghost_twin_alert','evidence_required',
  'stockout_risk_alert','markdown_approval_required','promise_recovery_alert','autopilot_task_assigned'
));
