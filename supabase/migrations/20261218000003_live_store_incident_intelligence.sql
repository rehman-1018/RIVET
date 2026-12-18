-- =====================================================================
-- RIVET Live Store Incident Intelligence:
--   1. Storm-to-Story Consensus columns on `public.feedback` & `public.incidents`
--   2. Ghost Twin Virtual Quarantine table (`public.ghost_twin_simulations`) + RLS
--   3. Proof-of-Fix Evidence Gate columns on `public.evidence`
--   4. TimeLens `incident_events` & `notifications` vocabularies + Realtime
-- =====================================================================

-- 1. Feedback structured matching metadata (nullable / additive)
alter table public.feedback
  add column if not exists location_zone text,
  add column if not exists sku_code text,
  add column if not exists batch_code text,
  add column if not exists consensus_similarity numeric(4,3);

create index if not exists idx_feedback_zone_sku
  on public.feedback(store_id, location_zone, sku_code)
  where location_zone is not null or sku_code is not null;

-- 2. Canonical Incident Consensus & Customer Broadcast fields
alter table public.incidents
  add column if not exists location_zone text,
  add column if not exists matched_sku text,
  add column if not exists matched_batch_number text,
  add column if not exists consensus_score numeric(5,2),
  add column if not exists consensus_confidence text,
  add column if not exists consensus_basis text,
  add column if not exists consensus_independent_count int not null default 1,
  add column if not exists customer_broadcast_message text,
  add column if not exists customer_broadcast_updated_at timestamptz;

alter table public.incidents drop constraint if exists incidents_consensus_confidence_check;
alter table public.incidents add constraint incidents_consensus_confidence_check
  check (consensus_confidence is null or consensus_confidence in ('low', 'medium', 'high'));

create index if not exists idx_incidents_consensus_active
  on public.incidents(store_id, status, last_observed_at desc)
  where consensus_score is not null;

-- 3. Proof-of-Fix Evidence Gate telemetry on `public.evidence`
alter table public.evidence
  add column if not exists pair_role text,
  add column if not exists completeness_score numeric(5,2),
  add column if not exists visual_change_score numeric(5,2),
  add column if not exists score_explanation text,
  add column if not exists measurements jsonb not null default '{}'::jsonb;

alter table public.evidence drop constraint if exists evidence_pair_role_check;
alter table public.evidence add constraint evidence_pair_role_check
  check (pair_role is null or pair_role in ('before', 'after', 'supporting'));

-- 4. Ghost Twin Virtual Quarantine Simulations & Supplier Dispute Drafts
create table if not exists public.ghost_twin_simulations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  store_id uuid not null references public.stores(id) on delete cascade,
  incident_id uuid not null references public.incidents(id) on delete cascade,
  batch_id uuid references public.inventory_batches(id) on delete set null,
  supplier_id uuid references public.suppliers(id) on delete set null,
  simulation_mode text not null default 'virtual' check (simulation_mode in ('virtual', 'confirmed_virtual')),
  status text not null default 'simulated' check (status in ('simulated', 'confirmed', 'superseded', 'reverted')),
  product_name text not null,
  sku text not null,
  batch_number text not null,
  available_quantity_snapshot numeric(12,2) not null default 0 check (available_quantity_snapshot >= 0),
  unit text not null default 'units',
  report_count int not null default 1 check (report_count >= 1),
  observed_affected_stores int not null default 1 check (observed_affected_stores >= 1),
  observed_affected_batches int not null default 1 check (observed_affected_batches >= 1),
  potentially_affected_stores int not null default 0 check (potentially_affected_stores >= 0),
  estimated_risk_level text not null check (estimated_risk_level in ('low', 'medium', 'high', 'critical')),
  confidence_level text not null check (confidence_level in ('low', 'medium', 'high')),
  estimation_disclaimer text not null default 'Illustrative risk estimate — not a calibrated forecast.',
  proposed_action text not null,
  estimated_impact jsonb not null default '{}'::jsonb,
  dispute_draft jsonb,
  dispute_status text not null default 'not_drafted' check (dispute_status in ('not_drafted', 'draft', 'approved', 'rejected')),
  dispute_approved_by uuid references public.users(id) on delete set null,
  dispute_approved_at timestamptz,
  created_by uuid references public.users(id) on delete set null,
  confirmed_by uuid references public.users(id) on delete set null,
  confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_ghost_twin_incident
  on public.ghost_twin_simulations(incident_id, created_at desc);

create index if not exists idx_ghost_twin_company_store
  on public.ghost_twin_simulations(company_id, store_id, created_at desc);

alter table public.ghost_twin_simulations enable row level security;

revoke all on public.ghost_twin_simulations from public, anon;
grant select, insert, update on public.ghost_twin_simulations to authenticated, service_role;

drop policy if exists ghost_twin_read_scoped on public.ghost_twin_simulations;
create policy ghost_twin_read_scoped on public.ghost_twin_simulations for select to authenticated
using (
  public.app_role() in ('admin', 'manager', 'analyst', 'store_ops')
  and public.can_see_company(company_id)
  and public.can_see_store(store_id)
);

drop policy if exists ghost_twin_write_scoped on public.ghost_twin_simulations;
create policy ghost_twin_write_scoped on public.ghost_twin_simulations for all to authenticated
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

-- 5. Extend audit event & notification vocabularies (preserving all prior values)
alter table public.incident_events drop constraint if exists incident_events_event_type_check;
alter table public.incident_events add constraint incident_events_event_type_check check (event_type in (
  'feedback_received','incident_created','signal_detected','alert_generated','severity_changed','status_changed',
  'owner_assigned','action_started','note_added','signal_feedback','resolved',
  'priority_changed','task_acknowledged','work_started','help_requested','evidence_submitted','evidence_approved',
  'evidence_rejected','more_evidence_requested','verification_requested','exception_recorded','reopened','alert_acknowledged',
  'recurrence_confirmed','recurrence_dismissed','recommendation_approved','recommendation_rejected',
  'consensus_incident_created','feedback_linked_to_consensus','ghost_twin_simulated','virtual_quarantine_confirmed',
  'real_quarantine_executed','customer_status_broadcast','supplier_dispute_approved'
));

alter table public.notifications drop constraint if exists notifications_type_check;
alter table public.notifications add constraint notifications_type_check check (type in (
  'critical_incident','signal_detected','task_assigned','action_overdue','incident_escalated','incident_resolved',
  'priority_escalated','evidence_submitted','verification_required','incident_reopened','help_requested','evidence_rejected',
  'account_registration','account_approved','account_rejected','role_changed',
  'workload_assigned','workload_failed','ai_recommendation','due_date_changed','manager_comment',
  'recurrence_detected','action_recommended','customer_message',
  'ghost_twin_alert','evidence_required'
));

alter table public.inventory_audit_log drop constraint if exists inventory_audit_log_action_type_check;
alter table public.inventory_audit_log add constraint inventory_audit_log_action_type_check check (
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
    'supplier_edited',
    'stock_quarantined',
    'quarantine_released'
  )
);

-- 6. Register `ghost_twin_simulations` in Realtime publication safely
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.ghost_twin_simulations;
    exception
      when duplicate_object then null;
      when undefined_table then null;
    end;
  end if;
exception
  when undefined_object then null;
end $$;
