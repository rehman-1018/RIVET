import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isMissingColumnError } from '@/lib/schema-probe';
import { isSchemaMissingError } from '@/lib/users';
import { allocateUniqueTrackingCode } from '@/lib/customer-tracking';
import {
  evaluateCustomerRecovery,
  evaluateMarkdownRescue,
  evaluateStockoutRisk,
  selectAutopilotAssignee,
  type RetailRiskLevel,
  type RetailSignalType,
  type StaffAssigneeCandidate,
} from './pipeline';

export interface RetailActor {
  id: string;
  name: string;
  role: string;
  company_id: string | null;
  store_id: string | null;
}

export interface RetailSignalRecord {
  id: string;
  company_id: string;
  store_id: string;
  signal_type: RetailSignalType;
  risk_level: RetailRiskLevel;
  confidence_level: string;
  title: string;
  reason: string;
  recommended_action: string;
  recommendation_kind: string;
  data_limitations: string | null;
  sku: string | null;
  batch_number: string | null;
  product_name: string | null;
  product_category: string | null;
  aisle_zone: string | null;
  source_batch_id: string | null;
  source_incident_id: string | null;
  source_feedback_id: string | null;
  linked_action_id: string | null;
  customer_tracking_code: string | null;
  metrics_snapshot: Record<string, any>;
  approval_status: 'not_required' | 'pending_approval' | 'approved' | 'rejected';
  approved_by: string | null;
  approved_at: string | null;
  rejection_reason: string | null;
  recovery_status: string;
  customer_safe_status: string | null;
  estimated_impact: Record<string, any>;
  actual_impact: Record<string, any>;
  verified_impact: Record<string, any>;
  is_demo: boolean;
  dedupe_key: string;
  created_at: string;
  updated_at: string;
  stores?: { store_code: string; store_name: string; region?: string } | null;
  actions?: {
    id: string;
    title: string;
    status: string;
    assigned_to: string | null;
    due_date: string | null;
    task_type?: string | null;
    approval_state?: string | null;
    verification_state?: string | null;
    verified_at?: string | null;
    outcome_notes?: string | null;
  } | null;
}

export interface RetailSummaryMetrics {
  activeStockoutRisks: number;
  nearExpiryValueAtRisk: number | null;
  pendingMarkdownApprovals: number;
  openAutopilotTasks: number;
  pendingRecoveryCases: number;
  estimatedWasteRescue: number | null;
  verifiedWasteRescue: number | null;
  verifiedRecoveryOutcomes: number;
  hasDemoData: boolean;
}

export interface RetailSnapshotResult {
  schemaReady: boolean;
  reason?: string;
  summary: RetailSummaryMetrics;
  signals: RetailSignalRecord[];
  timelineEvents: Array<{ id: string; event_type: string; description: string; created_at: string; incident_id: string }>;
}

function toYmdStr(val: unknown): string {
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  return String(val ?? '').slice(0, 10);
}

function daysBetweenDateStrings(fromYmd: unknown, toYmd: unknown): number {
  const a = Date.parse(`${toYmdStr(fromYmd)}T00:00:00Z`);
  const b = Date.parse(`${toYmdStr(toYmd)}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

async function recordTimeLensEventSafe(
  sb: SupabaseClient,
  opts: { incidentId?: string | null; eventType: string; description: string; metadata?: Record<string, unknown>; actorId: string | null },
) {
  if (!opts.incidentId) return;
  try {
    await sb.from('incident_events').insert({
      incident_id: opts.incidentId,
      event_type: opts.eventType,
      description: opts.description,
      metadata: opts.metadata ?? {},
      actor_id: opts.actorId,
    });
  } catch {
    /* non-blocking when older enum lacks new event types */
  }
}

async function loadScopedAssignees(sb: SupabaseClient, companyId: string): Promise<StaffAssigneeCandidate[]> {
  const [{ data: users }, { data: openActs }] = await Promise.all([
    sb
      .from('users')
      .select('id,name,role,store_id,company_id,department,account_status,is_active,account_type')
      .eq('company_id', companyId)
      .eq('is_active', true)
      .eq('account_status', 'approved'),
    sb.from('actions').select('assigned_to,status').neq('status', 'resolved'),
  ]);

  const counts = new Map<string, number>();
  for (const a of (openActs ?? []) as any[]) {
    if (a.assigned_to) counts.set(a.assigned_to, (counts.get(a.assigned_to) ?? 0) + 1);
  }

  return ((users ?? []) as any[])
    .filter((u) => u.account_type === 'staff' && (u.role === 'store_ops' || u.role === 'manager' || u.role === 'admin'))
    .map((u) => ({
      id: u.id,
      name: u.name,
      role: u.role,
      store_id: u.store_id ?? null,
      company_id: u.company_id ?? null,
      department: u.department ?? null,
      openTaskCount: counts.get(u.id) ?? 0,
    }));
}

/**
 * Phase 1: Shared Retail Signal Pipeline runner.
 * Evaluates inventory batches, availability feedback, active incidents, and customer recovery opportunities,
 * persisting deduplicated risk/opportunity rows cleanly inside company/store isolation.
 */
export async function runRetailSignalPipeline(
  sb: SupabaseClient,
  actor: RetailActor,
  opts: { storeId?: string; todayYmd?: string } = {},
): Promise<{ ok: boolean; evaluated: number; createdOrUpdated: number; tasksCreated: number; error?: string; schemaPending?: boolean }> {
  if (!actor.company_id) {
    return { ok: false, evaluated: 0, createdOrUpdated: 0, tasksCreated: 0, error: 'Missing company scope for account.' };
  }
  const todayYmd = opts.todayYmd ?? new Date().toISOString().slice(0, 10);
  const effectiveStoreId =
    actor.role !== 'admin' && actor.store_id ? actor.store_id : opts.storeId || undefined;

  let batchQuery = sb
    .from('inventory_batches')
    .select(
      'id,company_id,store_id,supplier_id,product_name,product_category,sku,batch_number,available_quantity,quantity_received,unit,expiry_date,stock_status,sale_blocked,unit_price,hourly_sales_velocity,supplier_lead_time_hours,backroom_quantity,aisle_zone,is_demo',
    )
    .eq('company_id', actor.company_id)
    .neq('stock_status', 'removed');
  if (effectiveStoreId) batchQuery = batchQuery.eq('store_id', effectiveStoreId);

  const batchRes = await batchQuery;
  if (batchRes.error) {
    if (isSchemaMissingError(batchRes.error) || isMissingColumnError(batchRes.error)) {
      return {
        ok: false,
        evaluated: 0,
        createdOrUpdated: 0,
        tasksCreated: 0,
        schemaPending: true,
        error: 'Apply migration 20261218000004_systematic_retail_expansion.sql in Supabase SQL Editor first.',
      };
    }
    return { ok: false, evaluated: 0, createdOrUpdated: 0, tasksCreated: 0, error: batchRes.error.message };
  }

  let incQuery = sb
    .from('incidents')
    .select('id,store_id,category,status,title,priority,matched_sku,assigned_to,observed_count')
    .neq('status', 'resolved')
    .neq('status', 'dismissed')
    .order('last_observed_at', { ascending: false })
    .limit(60);
  if (effectiveStoreId) incQuery = incQuery.eq('store_id', effectiveStoreId);

  let fbQuery = sb
    .from('feedback')
    .select('id,store_id,category,sku_code,tracking_code,original_text,timestamp')
    .in('category', ['product_availability', 'stock_shortage', 'product_quality', 'pricing_mismatch', 'delivery'])
    .order('timestamp', { ascending: false })
    .limit(120);
  if (effectiveStoreId) fbQuery = fbQuery.eq('store_id', effectiveStoreId);

  const [{ data: incRows }, { data: fbRows }, { data: existingSignals }, assignees] = await Promise.all([
    incQuery,
    fbQuery,
    sb.from('retail_signals').select('id,dedupe_key,approval_status,linked_action_id').eq('company_id', actor.company_id),
    loadScopedAssignees(sb, actor.company_id),
  ]);

  const existingByKey = new Map<string, { id: string; approval_status: string; linked_action_id: string | null }>();
  for (const s of (existingSignals ?? []) as any[]) {
    existingByKey.set(s.dedupe_key, s);
  }

  const batches = (batchRes.data ?? []) as any[];
  const incidents = (incRows ?? []) as any[];
  const feedbacks = (fbRows ?? []) as any[];

  // Aggregate SKU-level availability & batch pools per store
  const skuAgg = new Map<
    string,
    {
      storeId: string;
      sku: string;
      productName: string;
      productCategory: string;
      aisleZone: string | null;
      available: number;
      backroom: number;
      velocity: number;
      leadTime: number;
      replenishmentStatus: string;
      firstBatchId: string;
      isDemo: boolean;
    }
  >();

  for (const b of batches) {
    const k = `${b.store_id}|${String(b.sku).toUpperCase()}`;
    const cur = skuAgg.get(k);
    const sellableQty = b.sale_blocked || b.stock_status === 'expired' ? 0 : Number(b.available_quantity ?? 0);
    if (!cur) {
      skuAgg.set(k, {
        storeId: b.store_id,
        sku: b.sku,
        productName: b.product_name,
        productCategory: b.product_category,
        aisleZone: b.aisle_zone ?? null,
        available: sellableQty,
        backroom: Number(b.backroom_quantity ?? 0),
        velocity: Number(b.hourly_sales_velocity ?? 0),
        leadTime: Number(b.supplier_lead_time_hours ?? 24),
        replenishmentStatus: b.stock_status,
        firstBatchId: b.id,
        isDemo: Boolean(b.is_demo),
      });
    } else {
      cur.available += sellableQty;
      cur.backroom += Number(b.backroom_quantity ?? 0);
      cur.velocity = Math.max(cur.velocity, Number(b.hourly_sales_velocity ?? 0));
      cur.isDemo = cur.isDemo || Boolean(b.is_demo);
    }
  }

  let createdOrUpdated = 0;
  let tasksCreated = 0;
  let evaluated = 0;

  // 1. Shelf-to-Stockout Radar evaluation per store/SKU
  for (const agg of skuAgg.values()) {
    evaluated++;
    const relatedIncs = incidents.filter(
      (i) =>
        i.store_id === agg.storeId &&
        ((i.matched_sku && String(i.matched_sku).toUpperCase() === agg.sku.toUpperCase()) ||
          i.category === 'product_availability' ||
          i.category === 'stock_shortage'),
    );
    const complaints = feedbacks.filter(
      (f) =>
        f.store_id === agg.storeId &&
        ((f.sku_code && String(f.sku_code).toUpperCase() === agg.sku.toUpperCase()) ||
          f.original_text.toLowerCase().includes(agg.productName.toLowerCase().split(' ')[0] ?? '')),
    );

    const stOut = evaluateStockoutRisk({
      storeId: agg.storeId,
      sku: agg.sku,
      productName: agg.productName,
      productCategory: agg.productCategory,
      availableQuantity: agg.available,
      backroomQuantity: agg.backroom,
      hourlySalesVelocity: agg.velocity,
      supplierLeadTimeHours: agg.leadTime,
      replenishmentStatus: agg.replenishmentStatus,
      availabilityComplaintCount: complaints.length,
      activeIncidentCount: relatedIncs.length,
      aisleZone: agg.aisleZone,
    });

    const prev = existingByKey.get(stOut.dedupeKey);
    if (prev && (prev.approval_status === 'approved' || prev.approval_status === 'rejected')) continue;

    const approvalStatus = stOut.requiresApproval ? 'pending_approval' : 'not_required';
    const { data: savedSig } = await sb
      .from('retail_signals')
      .upsert(
        {
          company_id: actor.company_id,
          store_id: agg.storeId,
          signal_type: 'stockout_risk',
          risk_level: stOut.riskLevel,
          confidence_level: stOut.confidenceLevel,
          title: `${agg.productName} (${agg.sku}) — ${stOut.riskLevel.replace('_', ' ').toUpperCase()}`,
          reason: stOut.reason,
          recommended_action: stOut.recommendedAction,
          recommendation_kind: stOut.recommendationKind,
          data_limitations: stOut.dataLimitations,
          sku: agg.sku,
          product_name: agg.productName,
          product_category: agg.productCategory,
          aisle_zone: agg.aisleZone,
          source_batch_id: agg.firstBatchId,
          source_incident_id: relatedIncs[0]?.id ?? null,
          source_feedback_id: complaints[0]?.id ?? null,
          metrics_snapshot: {
            available_quantity: stOut.availableQuantity,
            backroom_quantity: stOut.backroomQuantity,
            hourly_sales_velocity: stOut.hourlySalesVelocity,
            estimated_hours_until_stockout: stOut.estimatedHoursUntilStockout,
            complaints_linked: complaints.length,
          },
          approval_status: prev?.approval_status ?? approvalStatus,
          estimated_impact: {
            kind: 'estimated',
            units_at_risk: stOut.riskLevel === 'critical' || stOut.riskLevel === 'high' ? stOut.availableQuantity : 0,
            disclaimer: 'Estimated hours = available / velocity. Illustrative baseline only.',
          },
          is_demo: agg.isDemo,
          dedupe_key: stOut.dedupeKey,
          created_by: actor.id,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'dedupe_key' },
      )
      .select('id,linked_action_id')
      .single();

    createdOrUpdated++;
    const sigId = (savedSig as { id?: string; linked_action_id?: string | null } | null)?.id;
    const existingActionId = (savedSig as { linked_action_id?: string | null } | null)?.linked_action_id ?? prev?.linked_action_id;

    // Feature 4: Autopilot creates low-risk backroom replenishment task immediately without duplicating
    if (sigId && !existingActionId && (stOut.riskLevel === 'critical' || stOut.riskLevel === 'high') && !stOut.requiresApproval) {
      const assignee = selectAutopilotAssignee(assignees, { companyId: actor.company_id, storeId: agg.storeId });
      const { data: createdAct } = await sb
        .from('actions')
        .insert({
          incident_id: relatedIncs[0]?.id ?? null,
          company_id: actor.company_id,
          store_id: agg.storeId,
          retail_signal_id: sigId,
          sku: agg.sku,
          task_type: 'replenishment',
          department: 'Store Operations',
          title: `Replenish ${agg.productName} (${agg.sku}) from backroom`,
          assigned_to: assignee?.id ?? null,
          status: assignee ? 'in_progress' : 'new',
          approval_state: 'not_required',
          verification_state: 'pending',
          due_date: todayYmd,
          created_by: actor.id,
        })
        .select('id')
        .single();
      if (createdAct && (createdAct as { id?: string }).id) {
        await sb.from('retail_signals').update({ linked_action_id: (createdAct as { id: string }).id }).eq('id', sigId);
        tasksCreated++;
        await recordTimeLensEventSafe(sb, {
          incidentId: relatedIncs[0]?.id ?? null,
          eventType: 'autopilot_task_created',
          description: `Store Action Autopilot created replenishment task for ${agg.sku}${assignee ? ` assigned to ${assignee.name}` : ''}.`,
          actorId: actor.id,
        });
      }
    }
  }

  // 2. Smart Markdown & Waste Rescue evaluation per batch
  for (const b of batches) {
    evaluated++;
    const expStr = toYmdStr(b.expiry_date);
    const daysRemaining = daysBetweenDateStrings(todayYmd, expStr);
    const md = evaluateMarkdownRescue({
      storeId: b.store_id,
      batchId: b.id,
      sku: b.sku,
      batchNumber: b.batch_number,
      productName: b.product_name,
      productCategory: b.product_category,
      availableQuantity: Number(b.available_quantity ?? 0),
      unit: b.unit ?? 'units',
      unitPrice: Number(b.unit_price ?? 0),
      daysUntilExpiry: daysRemaining,
      expiryDate: expStr,
    });
    if (!md.recommended) continue;

    const prev = existingByKey.get(md.dedupeKey);
    if (prev && (prev.approval_status === 'approved' || prev.approval_status === 'rejected')) continue;

    await sb.from('retail_signals').upsert(
      {
        company_id: actor.company_id,
        store_id: b.store_id,
        signal_type: 'markdown_rescue',
        risk_level: md.riskLevel,
        confidence_level: md.confidenceLevel,
        title: `${b.product_name} (${b.batch_number}) — ${md.tierLabel}`,
        reason: md.reason,
        recommended_action: md.recommendedAction,
        recommendation_kind: md.suggestedDiscountPct > 0 ? 'simulated_markdown' : 'expired_review',
        data_limitations: md.dataLimitations,
        sku: b.sku,
        batch_number: b.batch_number,
        product_name: b.product_name,
        product_category: b.product_category,
        aisle_zone: b.aisle_zone ?? null,
        source_batch_id: b.id,
        metrics_snapshot: {
          available_quantity: Number(b.available_quantity ?? 0),
          unit: b.unit,
          days_until_expiry: daysRemaining,
          expiry_date: b.expiry_date,
          current_unit_price: md.currentUnitPrice,
          suggested_discount_pct: md.suggestedDiscountPct,
          suggested_markdown_price: md.suggestedMarkdownPrice,
          estimated_value_at_risk: md.estimatedValueAtRisk,
        },
        approval_status: 'pending_approval',
        estimated_impact: {
          kind: 'estimated',
          value_at_risk: md.estimatedValueAtRisk,
          suggested_discount_pct: md.suggestedDiscountPct,
          disclaimer: 'Estimated exposure only; does not assume guaranteed sell-through.',
        },
        is_demo: Boolean(b.is_demo),
        dedupe_key: md.dedupeKey,
        created_by: actor.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'dedupe_key' },
    );
    createdOrUpdated++;
  }

  // 3. Customer Promise Recovery evaluation from open incidents + available substitutes
  for (const inc of incidents) {
    evaluated++;
    const storeBatches = batches
      .filter((b) => b.store_id === inc.store_id && !b.sale_blocked && b.stock_status === 'active' && Number(b.available_quantity ?? 0) > 0)
      .map((b) => ({
        sku: String(b.sku),
        productName: String(b.product_name),
        availableQuantity: Number(b.available_quantity ?? 0),
        unit: String(b.unit ?? 'units'),
      }));
    const linkedFb = feedbacks.find((f) => f.store_id === inc.store_id && (f.category === inc.category || f.tracking_code));

    const plan = evaluateCustomerRecovery({
      storeId: inc.store_id,
      incidentId: inc.id,
      feedbackId: linkedFb?.id ?? null,
      trackingCode: linkedFb?.tracking_code ?? null,
      category: inc.category,
      title: inc.title,
      matchedSku: inc.matched_sku ?? null,
      availableSubstitutes: storeBatches,
    });
    if (!plan) continue;

    const prev = existingByKey.get(plan.dedupeKey);
    if (prev && (prev.approval_status === 'approved' || prev.approval_status === 'rejected')) continue;

    await sb.from('retail_signals').upsert(
      {
        company_id: actor.company_id,
        store_id: inc.store_id,
        signal_type: 'customer_recovery',
        risk_level: plan.riskLevel,
        confidence_level: plan.confidenceLevel,
        title: `${plan.scenario} — ${inc.title.split(' — ')[0]}`,
        reason: `Active incident (${inc.observed_count} report(s)) eligible for promise recovery.`,
        recommended_action: plan.recommendedAction,
        recommendation_kind: plan.substituteSuggestion ? 'substitute_and_followup' : 'followup_and_credit_sim',
        data_limitations: plan.simulatedCourtesyCredit.label,
        sku: inc.matched_sku ?? plan.substituteSuggestion?.sku ?? null,
        product_name: plan.substituteSuggestion?.productName ?? null,
        source_incident_id: inc.id,
        source_feedback_id: linkedFb?.id ?? null,
        customer_tracking_code: linkedFb?.tracking_code ?? null,
        metrics_snapshot: {
          substitute: plan.substituteSuggestion,
          simulated_credit: plan.simulatedCourtesyCredit,
          tracking_code: linkedFb?.tracking_code ?? null,
        },
        approval_status: 'pending_approval',
        recovery_status: 'awaiting_approval',
        customer_safe_status: plan.customerSafeStatus,
        estimated_impact: {
          kind: 'estimated',
          substitute_available: Boolean(plan.substituteSuggestion),
          disclaimer: 'Recovery outcome is unverified until customer follow-up resolves the case.',
        },
        is_demo: false,
        dedupe_key: plan.dedupeKey,
        created_by: actor.id,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'dedupe_key' },
    );
    createdOrUpdated++;
  }

  return { ok: true, evaluated, createdOrUpdated, tasksCreated };
}

/**
 * Manager Approval / Rejection for Smart Markdowns, Replenishment Orders, and Customer Recovery Plans.
 */
export async function approveOrRejectRetailSignal(
  sb: SupabaseClient,
  actor: RetailActor,
  input: {
    signalId: string;
    decision: 'approve' | 'reject';
    rejectionReason?: string;
    markdownDiscountPct?: number;
  },
): Promise<{ ok: boolean; error?: string; taskId?: string | null }> {
  if (actor.role !== 'admin' && actor.role !== 'manager') {
    return { ok: false, error: 'Only Company Admins or Store Managers can approve or reject retail recommendations.' };
  }
  const { data: sigRow, error: sigErr } = await sb
    .from('retail_signals')
    .select('*')
    .eq('id', input.signalId)
    .maybeSingle();

  const sig = sigRow as RetailSignalRecord | null;
  if (sigErr || !sig) {
    return { ok: false, error: 'Retail signal not found or outside your authorized scope.' };
  }
  if (actor.company_id && sig.company_id !== actor.company_id) {
    return { ok: false, error: 'Cross-company approval is forbidden.' };
  }
  if (actor.role !== 'admin' && actor.store_id && sig.store_id !== actor.store_id) {
    return { ok: false, error: 'Store Managers may only approve signals for their assigned store.' };
  }

  const nowIso = new Date().toISOString();
  if (input.decision === 'reject') {
    const reason = input.rejectionReason?.trim() || 'Declined by manager during review.';
    const { error: updErr } = await sb
      .from('retail_signals')
      .update({
        approval_status: 'rejected',
        approved_by: actor.id,
        approved_at: nowIso,
        rejection_reason: reason,
        recovery_status: sig.signal_type === 'customer_recovery' ? 'declined' : sig.recovery_status,
        updated_at: nowIso,
      })
      .eq('id', sig.id);
    if (updErr) return { ok: false, error: updErr.message };

    await recordTimeLensEventSafe(sb, {
      incidentId: sig.source_incident_id,
      eventType: 'markdown_rejected',
      description: `Recommendation rejected by ${actor.name}: ${reason}`,
      metadata: { signal_id: sig.id, signal_type: sig.signal_type },
      actorId: actor.id,
    });
    return { ok: true, taskId: null };
  }

  // Approve recommendation + create Autopilot Action Task cleanly (idempotent)
  const snap = { ...(sig.metrics_snapshot ?? {}) };
  if (sig.signal_type === 'markdown_rescue') {
    const oldPrice = Number(snap.current_unit_price ?? 0);
    const pct =
      typeof input.markdownDiscountPct === 'number' && input.markdownDiscountPct >= 0 && input.markdownDiscountPct <= 80
        ? input.markdownDiscountPct
        : Number(snap.suggested_discount_pct ?? 20);
    const newPrice = oldPrice > 0 ? Number((oldPrice * (1 - pct / 100)).toFixed(2)) : null;
    snap.approved_discount_pct = pct;
    snap.approved_old_price = oldPrice > 0 ? oldPrice : null;
    snap.approved_new_price = newPrice;
    snap.approved_mode = 'simulated_markdown_demo';
  }

  let taskId = sig.linked_action_id;
  if (!taskId) {
    const assignees = actor.company_id ? await loadScopedAssignees(sb, actor.company_id) : [];
    const assignee = actor.company_id
      ? selectAutopilotAssignee(assignees, { companyId: actor.company_id, storeId: sig.store_id })
      : null;

    const taskType =
      sig.signal_type === 'markdown_rescue'
        ? 'markdown_review'
        : sig.signal_type === 'customer_recovery'
          ? 'customer_followup'
          : 'replenishment';

    const { data: createdAct } = await sb
      .from('actions')
      .insert({
        incident_id: sig.source_incident_id ?? null,
        company_id: sig.company_id,
        store_id: sig.store_id,
        retail_signal_id: sig.id,
        sku: sig.sku,
        batch_number: sig.batch_number,
        task_type: taskType,
        department: sig.signal_type === 'customer_recovery' ? 'Merchandising' : 'Store Operations',
        title: sig.recommended_action.slice(0, 140),
        assigned_to: assignee?.id ?? actor.id,
        status: 'in_progress',
        approval_state: 'approved',
        verification_state: 'pending',
        due_date: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
        created_by: actor.id,
      })
      .select('id')
      .single();

    taskId = (createdAct as { id?: string } | null)?.id ?? null;
  }

  const nextRecStatus = sig.signal_type === 'customer_recovery' ? 'approved' : sig.recovery_status;
  const { error: updErr } = await sb
    .from('retail_signals')
    .update({
      approval_status: 'approved',
      approved_by: actor.id,
      approved_at: nowIso,
      recovery_status: nextRecStatus,
      metrics_snapshot: snap,
      linked_action_id: taskId,
      updated_at: nowIso,
    })
    .eq('id', sig.id);

  if (updErr) return { ok: false, error: updErr.message };

  await recordTimeLensEventSafe(sb, {
    incidentId: sig.source_incident_id,
    eventType: sig.signal_type === 'customer_recovery' ? 'recovery_approved' : 'markdown_approved',
    description:
      sig.signal_type === 'markdown_rescue'
        ? `Simulated markdown (${snap.approved_discount_pct ?? 0}%) approved by ${actor.name} on batch ${sig.batch_number ?? sig.sku ?? 'stock'}.`
        : `Approved by ${actor.name}: ${sig.recommended_action}`,
    metadata: { signal_id: sig.id, task_id: taskId },
    actorId: actor.id,
  });

  if (sig.source_incident_id && sig.customer_safe_status) {
    await sb
      .from('incidents')
      .update({
        customer_broadcast_message: sig.customer_safe_status,
        customer_broadcast_updated_at: nowIso,
      })
      .eq('id', sig.source_incident_id);
  }

  return { ok: true, taskId };
}

/**
 * Execution -> Manager Verification -> Verified Outcome separation for Store Action Autopilot.
 */
export async function advanceAutopilotTaskAndOutcome(
  sb: SupabaseClient,
  actor: RetailActor,
  input: {
    signalId: string;
    step: 'complete_execution' | 'verify_outcome' | 'reject_verification';
    outcomeNotes?: string;
    unitsRecovered?: number;
    wasteSavedValue?: number;
  },
): Promise<{ ok: boolean; error?: string }> {
  const { data: sigRow } = await sb.from('retail_signals').select('*').eq('id', input.signalId).maybeSingle();
  const sig = sigRow as RetailSignalRecord | null;
  if (!sig) return { ok: false, error: 'Retail signal not found or outside scope.' };
  if (actor.company_id && sig.company_id !== actor.company_id) {
    return { ok: false, error: 'Unauthorized company scope.' };
  }
  if (actor.role !== 'admin' && actor.store_id && sig.store_id !== actor.store_id) {
    return { ok: false, error: 'Cross-store task updates are forbidden for store-scoped accounts.' };
  }
  if (sig.approval_status === 'rejected' || sig.approval_status === 'pending_approval') {
    return { ok: false, error: 'Recommendation must be approved by a manager before execution or verification.' };
  }

  if ((input.step === 'verify_outcome' || input.step === 'reject_verification') && actor.role !== 'admin' && actor.role !== 'manager') {
    return { ok: false, error: 'Only Company Admins or Store Managers can verify operational outcomes.' };
  }

  const nowIso = new Date().toISOString();
  const cleanNotes = input.outcomeNotes?.trim() || '';
  const units = Number.isFinite(input.unitsRecovered) ? Math.max(0, Number(input.unitsRecovered)) : undefined;
  const savedVal = Number.isFinite(input.wasteSavedValue) ? Math.max(0, Number(input.wasteSavedValue)) : undefined;

  if (input.step === 'complete_execution') {
    if (sig.linked_action_id) {
      await sb
        .from('actions')
        .update({
          status: 'resolved',
          verification_state: 'completed',
          outcome_notes: cleanNotes || 'Completed on store floor; awaiting manager verification.',
        })
        .eq('id', sig.linked_action_id);
    }
    await sb
      .from('retail_signals')
      .update({
        actual_impact: {
          kind: 'reported_by_staff',
          reported_by: actor.name,
          reported_at: nowIso,
          units_recovered: units ?? null,
          waste_saved_value: savedVal ?? null,
          notes: cleanNotes || 'Execution completed; unverified until manager check.',
        },
        recovery_status: sig.signal_type === 'customer_recovery' ? 'customer_contacted' : sig.recovery_status,
        updated_at: nowIso,
      })
      .eq('id', sig.id);

    await recordTimeLensEventSafe(sb, {
      incidentId: sig.source_incident_id,
      eventType: 'outcome_recorded',
      description: `Store execution completed by ${actor.name}${cleanNotes ? `: ${cleanNotes}` : ''} (pending manager verification).`,
      metadata: { signal_id: sig.id, task_id: sig.linked_action_id },
      actorId: actor.id,
    });
    return { ok: true };
  }

  if (input.step === 'reject_verification') {
    if (sig.linked_action_id) {
      await sb
        .from('actions')
        .update({ status: 'in_progress', verification_state: 'rejected', outcome_notes: cleanNotes || 'Re-work required.' })
        .eq('id', sig.linked_action_id);
    }
    await recordTimeLensEventSafe(sb, {
      incidentId: sig.source_incident_id,
      eventType: 'evidence_rejected',
      description: `Verification returned for rework by ${actor.name}${cleanNotes ? `: ${cleanNotes}` : ''}.`,
      metadata: { signal_id: sig.id, task_id: sig.linked_action_id },
      actorId: actor.id,
    });
    return { ok: true };
  }

  // Manager Verification — explicitly records manager-verified impact separately from estimates
  if (sig.linked_action_id) {
    await sb
      .from('actions')
      .update({
        status: 'resolved',
        verification_state: 'verified',
        verified_by: actor.id,
        verified_at: nowIso,
        outcome_notes: cleanNotes || 'Verified by manager.',
      })
      .eq('id', sig.linked_action_id);
  }

  const verifiedImpact = {
    kind: 'manager_verified',
    verified_by: actor.name,
    verified_at: nowIso,
    units_recovered: units ?? sig.actual_impact?.units_recovered ?? null,
    waste_saved_value: savedVal ?? sig.actual_impact?.waste_saved_value ?? null,
    notes: cleanNotes || 'Outcome verified by manager.',
  };

  await sb
    .from('retail_signals')
    .update({
      verified_impact: verifiedImpact,
      recovery_status: sig.signal_type === 'customer_recovery' ? 'resolved' : sig.recovery_status,
      updated_at: nowIso,
    })
    .eq('id', sig.id);

  await recordTimeLensEventSafe(sb, {
    incidentId: sig.source_incident_id,
    eventType: 'autopilot_task_verified',
    description: `Outcome verified by ${actor.name}${verifiedImpact.waste_saved_value ? ` (₹${verifiedImpact.waste_saved_value} waste avoided verified)` : ''}.`,
    metadata: { signal_id: sig.id, verified_impact: verifiedImpact },
    actorId: actor.id,
  });

  // If linked customer tracking code exists, post SAFE customer message (never internal notes or metrics)
  if (sig.signal_type === 'customer_recovery' && sig.customer_tracking_code && sig.source_incident_id) {
    try {
      await sb.from('customer_messages').insert({
        incident_id: sig.source_incident_id,
        company_id: sig.company_id,
        store_id: sig.store_id,
        tracking_code: sig.customer_tracking_code,
        sender_user_id: actor.id,
        sender_type: 'manager',
        sender_label: 'Store Manager',
        visibility: 'public',
        body: 'Update on your visit: our store team has completed the review and prepared recovery options for you. Thank you for helping us improve.',
      });
    } catch {
      /* non-fatal if optional messaging table unavailable */
    }
  }

  return { ok: true };
}

function isRetailSchemaOrRelationError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false;
  const normalized = { code: err.code ?? undefined, message: err.message ?? undefined };
  if (isSchemaMissingError(normalized) || isMissingColumnError(err)) return true;
  if (err.code === 'PGRST200' || err.code === 'PGRST201') return true;
  return /more than one relationship|could not find .* relationship|schema cache|does not exist/i.test(err.message ?? '');
}

function emptyRetailSnapshot(reason?: string): RetailSnapshotResult {
  return {
    schemaReady: false,
    reason: reason ?? 'Systematic Retail Intelligence migration 20261218000004 has not been applied to this database yet.',
    summary: {
      activeStockoutRisks: 0,
      nearExpiryValueAtRisk: null,
      pendingMarkdownApprovals: 0,
      openAutopilotTasks: 0,
      pendingRecoveryCases: 0,
      estimatedWasteRescue: null,
      verifiedWasteRescue: null,
      verifiedRecoveryOutcomes: 0,
      hasDemoData: false,
    },
    signals: [],
    timelineEvents: [],
  };
}

/**
 * Unified RIVET Intelligence Snapshot across all 4 capabilities.
 * Never fabricates numbers — returns null for unmeasured currency values so UI shows "Not available".
 */
export async function loadRetailIntelligenceSnapshot(
  sb: SupabaseClient,
  opts: { companyId?: string | null; storeId?: string | null; signalType?: string | null; riskLevel?: string | null } = {},
): Promise<RetailSnapshotResult> {
  const applyFilters = (q: any) => {
    let next = q.order('created_at', { ascending: false }).limit(120);
    if (opts.companyId) next = next.eq('company_id', opts.companyId);
    if (opts.storeId) next = next.eq('store_id', opts.storeId);
    if (opts.signalType && opts.signalType !== 'all') next = next.eq('signal_type', opts.signalType);
    if (opts.riskLevel && opts.riskLevel !== 'all') next = next.eq('risk_level', opts.riskLevel);
    return next;
  };

  let res = await applyFilters(
    sb
      .from('retail_signals')
      .select(
        '*,stores!retail_signals_store_id_fkey(store_code,store_name,region),actions!retail_signals_linked_action_id_fkey(id,title,status,assigned_to,due_date,task_type,approval_state,verification_state,verified_at,outcome_notes)',
      ),
  );

  let signals: RetailSignalRecord[] = [];
  if (res.error) {
    // If PostgREST embed fails due to relationship/schema cache mismatch (e.g. PGRST200/PGRST201),
    // fall back to flat select('*') + targeted store/action hydration instead of crashing SSR.
    if (res.error.code === 'PGRST200' || res.error.code === 'PGRST201' || /relationship|embed/i.test(res.error.message ?? '')) {
      const flatRes = await applyFilters(sb.from('retail_signals').select('*'));
      if (flatRes.error) {
        if (isRetailSchemaOrRelationError(flatRes.error)) {
          return emptyRetailSnapshot();
        }
        throw new Error(flatRes.error.message);
      }
      const rawSignals = (flatRes.data ?? []) as RetailSignalRecord[];
      const storeIds = [...new Set(rawSignals.map((s) => s.store_id).filter(Boolean))];
      const actionIds = [...new Set(rawSignals.map((s) => s.linked_action_id).filter(Boolean) as string[])];
      const [{ data: storeRows }, { data: actionRows }] = await Promise.all([
        storeIds.length ? sb.from('stores').select('id,store_code,store_name,region').in('id', storeIds) : Promise.resolve({ data: [] }),
        actionIds.length
          ? sb
              .from('actions')
              .select('id,title,status,assigned_to,due_date,task_type,approval_state,verification_state,verified_at,outcome_notes')
              .in('id', actionIds)
          : Promise.resolve({ data: [] }),
      ]);
      const storeById = new Map(((storeRows ?? []) as Array<{ id: string; store_code: string; store_name: string; region?: string }>).map((st) => [st.id, st]));
      const actionById = new Map(((actionRows ?? []) as Array<NonNullable<RetailSignalRecord['actions']>>).map((a) => [a.id, a]));
      signals = rawSignals.map((s) => ({
        ...s,
        stores: storeById.get(s.store_id) ?? null,
        actions: s.linked_action_id ? (actionById.get(s.linked_action_id) ?? null) : null,
      }));
    } else if (isRetailSchemaOrRelationError(res.error)) {
      return emptyRetailSnapshot();
    } else {
      throw new Error(res.error.message);
    }
  } else {
    signals = (res.data ?? []) as RetailSignalRecord[];
  }
  const stockoutRisks = signals.filter(
    (s) => s.signal_type === 'stockout_risk' && (s.risk_level === 'critical' || s.risk_level === 'high' || s.risk_level === 'moderate'),
  );
  const markdowns = signals.filter((s) => s.signal_type === 'markdown_rescue');
  const pendingMarkdownApprovals = markdowns.filter((s) => s.approval_status === 'pending_approval').length;
  const openAutopilotTasks = signals.filter(
    (s) => s.actions && s.actions.verification_state !== 'verified' && s.actions.status !== 'resolved',
  ).length;
  const pendingRecoveryCases = signals.filter(
    (s) => s.signal_type === 'customer_recovery' && ['suggested', 'awaiting_approval', 'approved', 'customer_contacted'].includes(s.recovery_status),
  ).length;

  const estVals = markdowns
    .map((s) => Number(s.estimated_impact?.value_at_risk))
    .filter((v) => Number.isFinite(v) && v > 0);
  const nearExpiryValueAtRisk = estVals.length ? Number(estVals.reduce((a, b) => a + b, 0).toFixed(2)) : null;

  const verVals = markdowns
    .map((s) => Number(s.verified_impact?.waste_saved_value))
    .filter((v) => Number.isFinite(v) && v > 0);
  const verifiedWasteRescue = verVals.length ? Number(verVals.reduce((a, b) => a + b, 0).toFixed(2)) : null;

  const verifiedRecoveryOutcomes = signals.filter(
    (s) => s.signal_type === 'customer_recovery' && s.recovery_status === 'resolved',
  ).length;

  const evIncIds = [...new Set(signals.map((s) => s.source_incident_id).filter(Boolean) as string[])].slice(0, 15);
  let timelineEvents: RetailSnapshotResult['timelineEvents'] = [];
  if (evIncIds.length) {
    const evRes = await sb
      .from('incident_events')
      .select('id,event_type,description,created_at,incident_id')
      .in('incident_id', evIncIds)
      .order('created_at', { ascending: false })
      .limit(25);
    timelineEvents = (evRes.data ?? []) as RetailSnapshotResult['timelineEvents'];
  }

  return {
    schemaReady: true,
    summary: {
      activeStockoutRisks: stockoutRisks.length,
      nearExpiryValueAtRisk,
      pendingMarkdownApprovals,
      openAutopilotTasks,
      pendingRecoveryCases,
      estimatedWasteRescue: nearExpiryValueAtRisk,
      verifiedWasteRescue,
      verifiedRecoveryOutcomes,
      hasDemoData: signals.some((s) => s.is_demo),
    },
    signals,
    timelineEvents,
  };
}

/**
 * Coherent End-to-End Demo Scenario Seeder (visibly marked is_demo = true / DEMO DATA).
 */
export async function seedRetailExpansionDemoScenario(
  sb: SupabaseClient,
  actor: RetailActor,
  opts: { storeId?: string } = {},
): Promise<{ ok: boolean; message?: string; error?: string }> {
  if (!actor.company_id) return { ok: false, error: 'Company scope is required.' };
  let targetStoreId = opts.storeId || actor.store_id;
  if (!targetStoreId) {
    const { data: firstStore } = await sb.from('stores').select('id').eq('company_id', actor.company_id).order('store_code').limit(1).maybeSingle();
    targetStoreId = (firstStore as { id?: string } | null)?.id ?? null;
  }
  if (!targetStoreId) return { ok: false, error: 'Create at least one store first before loading demo scenario.' };

  const { data: storeRow } = await sb
    .from('stores')
    .select('id,store_code,store_name,region,company_id')
    .eq('id', targetStoreId)
    .maybeSingle();
  const store = storeRow as { id: string; store_code: string; store_name: string; region: string; company_id: string } | null;
  if (!store || store.company_id !== actor.company_id) return { ok: false, error: 'Invalid target store.' };

  // Reuse or create demo supplier
  let { data: supRow } = await sb
    .from('suppliers')
    .select('id')
    .eq('company_id', actor.company_id)
    .ilike('name', '%Sunrise Dairy%')
    .limit(1)
    .maybeSingle();
  if (!supRow) {
    const supIns = await sb
      .from('suppliers')
      .insert({
        company_id: actor.company_id,
        store_id: store.id,
        name: 'Sunrise Dairy & Staples Supply (Demo)',
        contact_person: 'Vikram Rao',
        email: 'supply-demo@rivet.example',
        phone: '+91-98000-00101',
        address: 'Industrial Cold Hub, Phase 2',
        supported_categories: ['Dairy', 'Staples', 'Beverages'],
        is_demo: true,
        created_by: actor.id,
      })
      .select('id')
      .single();
    supRow = supIns.data;
  }
  const supplierId = (supRow as { id?: string } | null)?.id;
  if (!supplierId) return { ok: false, error: 'Could not initialize demo supplier.' };

  const todayMs = Date.now();
  const dayYmd = (offsetDays: number) => new Date(todayMs + offsetDays * 86_400_000).toISOString().slice(0, 10);

  await sb.from('inventory_batches').upsert(
    [
      {
        company_id: actor.company_id,
        store_id: store.id,
        supplier_id: supplierId,
        product_name: 'Fresh Whole Milk 1L',
        product_category: 'Dairy',
        sku: 'MLK-204',
        batch_number: 'MLK-DEMO-101',
        quantity_received: 120,
        available_quantity: 14,
        backroom_quantity: 18,
        unit: 'packs',
        unit_price: 68,
        hourly_sales_velocity: 4.5,
        supplier_lead_time_hours: 18,
        aisle_zone: 'Dairy Chiller Aisle 2',
        expiry_date: dayYmd(6),
        stock_status: 'active',
        sale_blocked: false,
        is_demo: true,
        created_by: actor.id,
      },
      {
        company_id: actor.company_id,
        store_id: store.id,
        supplier_id: supplierId,
        product_name: 'Artisan Greek Yogurt 400g',
        product_category: 'Dairy',
        sku: 'YOG-108',
        batch_number: 'YOG-DEMO-701',
        quantity_received: 60,
        available_quantity: 36,
        backroom_quantity: 0,
        unit: 'packs',
        unit_price: 120,
        hourly_sales_velocity: 1.5,
        supplier_lead_time_hours: 24,
        aisle_zone: 'Dairy Chiller Aisle 2',
        expiry_date: dayYmd(2),
        stock_status: 'near_expiry',
        sale_blocked: false,
        is_demo: true,
        created_by: actor.id,
      },
      {
        company_id: actor.company_id,
        store_id: store.id,
        supplier_id: supplierId,
        product_name: 'Organic Toor Dal 1kg',
        product_category: 'Staples',
        sku: 'DAL-002',
        batch_number: 'DAL-DEMO-402',
        quantity_received: 100,
        available_quantity: 85,
        backroom_quantity: 30,
        unit: 'packs',
        unit_price: 185,
        hourly_sales_velocity: 2.0,
        supplier_lead_time_hours: 24,
        aisle_zone: 'Dry Staples Aisle 4',
        expiry_date: dayYmd(90),
        stock_status: 'active',
        sale_blocked: false,
        is_demo: true,
        created_by: actor.id,
      },
    ],
    { onConflict: 'store_id,sku,batch_number' },
  );

  // Seed one connected unavailable-item feedback + incident + CSPRNG tracking code cleanly
  const demoTrack = await allocateUniqueTrackingCode(sb);
  const demoExt = `demo-retail-${store.id.slice(0, 8)}`;
  const { data: fbRow } = await sb
    .from('feedback')
    .upsert(
      {
        external_id: demoExt,
        store_id: store.id,
        company_id: actor.company_id,
        channel: 'app_feedback',
        original_text: 'Shelf for Toor Dal 1kg is empty again; need substitute or restock time.',
        normalized_text: 'shelf for toor dal 1kg is empty again need substitute or restock time',
        language: 'en',
        rating: 2,
        timestamp: new Date(todayMs - 1800_000).toISOString(),
        category: 'product_availability',
        severity: 'high',
        actionable: 'actionable',
        department: 'Merchandising',
        confidence: 0.91,
        content_hash: randomUUID(),
        processing_status: 'processed',
        tracking_code: demoTrack,
        sku_code: 'DAL-001',
        data_source: 'portal',
        is_synthetic: true,
      },
      { onConflict: 'channel,external_id', ignoreDuplicates: true },
    )
    .select('id')
    .maybeSingle();

  await sb.from('incidents').upsert(
    {
      store_id: store.id,
      region: store.region,
      title: `Product unavailability (DAL-001) — ${store.store_name} [DEMO]`,
      summary: 'DEMO DATA: Customer reported Toor Dal shelf empty; substitute DAL-002 available.',
      category: 'product_availability',
      severity: 'high',
      department: 'Merchandising',
      status: 'new',
      priority: 'P2',
      system_priority: 'P2',
      priority_score: 72,
      priority_reason: 'DEMO DATA: Stock availability impact + low rating.',
      priority_rule: 'retail_demo',
      observed_count: 2,
      baseline_count: 0.4,
      anomaly_score: 2.1,
      corroboration_score: 0.6,
      confidence: 0.88,
      first_detected_at: new Date(todayMs - 3600_000).toISOString(),
      last_observed_at: new Date(todayMs - 1200_000).toISOString(),
      matched_sku: 'DAL-001',
      dedupe_key: `demo-retail-inc-${store.id}`,
      is_demo: true,
    },
    { onConflict: 'dedupe_key', ignoreDuplicates: true },
  );

  void fbRow;
  const run = await runRetailSignalPipeline(sb, actor, { storeId: store.id });
  if (!run.ok) return { ok: false, error: run.error };
  return {
    ok: true,
    message: `DEMO DATA ready for ${store.store_name}: evaluated ${run.evaluated} batch/incident signals (${run.createdOrUpdated} active cards, tracking ${demoTrack}).`,
  };
}
