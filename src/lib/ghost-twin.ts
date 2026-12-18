import type { SupabaseClient } from '@supabase/supabase-js';
import { normalize } from '@/engine';
import type { CurrentUser } from './permissions';
import { extractStructuredConsensusMeta } from './storm-consensus';
import { isMissingColumnError } from './schema-probe';

export interface BatchMatchCandidate {
  batchId: string;
  storeId: string;
  storeName: string;
  storeCode: string;
  supplierId: string | null;
  supplierName: string;
  supplierEmail: string | null;
  supplierPhone: string | null;
  productName: string;
  productCategory: string;
  sku: string;
  batchNumber: string;
  availableQuantity: number;
  unit: string;
  expiryDate: string;
  stockStatus: string;
  saleBlocked: boolean;
  matchType: 'exact_batch' | 'exact_sku' | 'product_token';
  matchConfidence: 'high' | 'medium';
  matchReasons: string[];
}

export interface BlastRadiusEstimate {
  observedAffectedStores: number;
  observedAffectedBatches: number;
  potentiallyAffectedStores: number;
  reportRatePerHour: number;
  estimatedRiskLevel: 'low' | 'medium' | 'high' | 'critical';
  confidenceLevel: 'low' | 'medium' | 'high';
  disclaimer: 'Illustrative risk estimate — not a calibrated forecast.';
  dataLimitations: string;
}

export interface GhostTwinSimulationRecord {
  id: string;
  incident_id: string;
  batch_id: string | null;
  supplier_id: string | null;
  simulation_mode: 'virtual' | 'confirmed_virtual';
  status: 'simulated' | 'confirmed' | 'superseded' | 'reverted';
  product_name: string;
  sku: string;
  batch_number: string;
  available_quantity_snapshot: number;
  unit: string;
  report_count: number;
  observed_affected_stores: number;
  observed_affected_batches: number;
  potentially_affected_stores: number;
  estimated_risk_level: 'low' | 'medium' | 'high' | 'critical';
  confidence_level: 'low' | 'medium' | 'high';
  estimation_disclaimer: string;
  proposed_action: string;
  estimated_impact: Record<string, unknown>;
  dispute_draft: Record<string, unknown> | null;
  dispute_status: 'not_drafted' | 'draft' | 'approved' | 'rejected';
  confirmed_at: string | null;
  created_at: string;
}

export interface GhostTwinContext {
  schemaReady: boolean;
  matchFound: boolean;
  unavailableReason: string | null;
  matches: BatchMatchCandidate[];
  blastRadius: BlastRadiusEstimate;
  simulations: GhostTwinSimulationRecord[];
}

const TOKEN_STOP = new Set(['store', 'branch', 'stock', 'empty', 'item', 'product', 'shelf', 'issue', 'broken', 'smell', 'fresh', 'damaged']);

function canManageStore(user: CurrentUser, companyId: string, storeId: string): boolean {
  if (!user.company_id || user.company_id !== companyId) return false;
  if (user.role === 'admin') return true;
  if (!['manager', 'store_ops'].includes(user.role)) return false;
  return !user.store_id || user.store_id === storeId;
}

function significantProductWords(text: string): string[] {
  return normalize(text)
    .split(' ')
    .filter((w) => w.length >= 3 && !TOKEN_STOP.has(w));
}

export async function loadGhostTwinContext(
  admin: SupabaseClient,
  opts: {
    incidentId: string;
    companyId: string;
    storeId: string;
    category: string;
    severity: string;
    title: string;
    observedCount: number;
    firstDetectedAt: string;
    matchedSku?: string | null;
    matchedBatchNumber?: string | null;
    feedbackTexts: string[];
  },
): Promise<GhostTwinContext> {
  const combinedText = [opts.title, ...opts.feedbackTexts].join(' ');
  const meta = extractStructuredConsensusMeta(combinedText, {
    skuCode: opts.matchedSku,
    batchCode: opts.matchedBatchNumber,
  });

  // Load company inventory batches + suppliers + stores cleanly
  const [batchesRes, suppliersRes, storesRes, simsRes] = await Promise.all([
    admin
      .from('inventory_batches')
      .select('id,company_id,store_id,supplier_id,product_name,product_category,sku,batch_number,available_quantity,unit,expiry_date,stock_status,sale_blocked')
      .eq('company_id', opts.companyId)
      .limit(250),
    admin.from('suppliers').select('id,name,email,phone').eq('company_id', opts.companyId).limit(100),
    admin.from('stores').select('id,store_name,store_code').eq('company_id', opts.companyId).limit(100),
    admin
      .from('ghost_twin_simulations')
      .select('*')
      .eq('incident_id', opts.incidentId)
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  const schemaReady = !isMissingColumnError(simsRes.error);
  const batches = (batchesRes.error ? [] : batchesRes.data ?? []) as any[];
  const supplierMap = new Map<string, any>(((suppliersRes.data ?? []) as any[]).map((s) => [s.id, s]));
  const storeMap = new Map<string, any>(((storesRes.data ?? []) as any[]).map((s) => [s.id, s]));

  const textWords = new Set(significantProductWords(combinedText));
  const storeBatches = batches.filter((b) => b.store_id === opts.storeId && b.stock_status !== 'removed');

  const matches: BatchMatchCandidate[] = [];
  for (const b of storeBatches) {
    const reasons: string[] = [];
    let matchType: BatchMatchCandidate['matchType'] | null = null;
    let matchConfidence: BatchMatchCandidate['matchConfidence'] = 'medium';

    if (meta.batchCode && String(b.batch_number).toUpperCase() === meta.batchCode) {
      matchType = 'exact_batch';
      matchConfidence = 'high';
      reasons.push(`Exact batch match: ${b.batch_number}`);
    } else if (meta.skuCode && String(b.sku).toUpperCase() === meta.skuCode) {
      matchType = 'exact_sku';
      matchConfidence = 'high';
      reasons.push(`Exact SKU match: ${b.sku}`);
    } else {
      const prodWords = significantProductWords(`${b.product_name} ${b.product_category}`);
      const hits = prodWords.filter((w) => textWords.has(w));
      const categoryCompatible = ['stock_shortage', 'product_availability', 'product_quality', 'refrigeration', 'pricing_mismatch'].includes(opts.category);
      if (hits.length >= 1 && (categoryCompatible || hits.length >= 2)) {
        matchType = 'product_token';
        matchConfidence = hits.length >= 2 ? 'high' : 'medium';
        reasons.push(`Matched product terms: ${hits.join(', ')}`);
      }
    }

    if (matchType) {
      const sup = b.supplier_id ? supplierMap.get(b.supplier_id) : null;
      const st = storeMap.get(b.store_id);
      matches.push({
        batchId: b.id,
        storeId: b.store_id,
        storeName: st?.store_name ?? 'Store',
        storeCode: st?.store_code ?? '',
        supplierId: b.supplier_id ?? null,
        supplierName: sup?.name ?? 'Unknown Supplier',
        supplierEmail: sup?.email ?? null,
        supplierPhone: sup?.phone ?? null,
        productName: b.product_name,
        productCategory: b.product_category,
        sku: b.sku,
        batchNumber: b.batch_number,
        availableQuantity: Number(b.available_quantity ?? 0),
        unit: b.unit ?? 'units',
        expiryDate: b.expiry_date,
        stockStatus: b.stock_status,
        saleBlocked: Boolean(b.sale_blocked),
        matchType,
        matchConfidence,
        matchReasons: reasons,
      });
    }
  }

  // Grounded Blast-Radius Estimator based purely on observed inventory distribution & active company incidents
  const sameCategoryOpenRes = await admin
    .from('incidents')
    .select('id,store_id')
    .eq('category', opts.category)
    .neq('status', 'resolved')
    .neq('status', 'dismissed')
    .in('store_id', [...storeMap.keys()])
    .limit(100);
  const openStoreIds = new Set<string>([
    opts.storeId,
    ...((sameCategoryOpenRes.data ?? []) as { store_id: string }[]).map((r) => r.store_id),
  ]);

  const leadSkus = new Set(matches.map((m) => m.sku));
  const leadSuppliers = new Set(matches.map((m) => m.supplierId).filter(Boolean));
  const siblingExposedStoreIds = new Set<string>();
  for (const b of batches) {
    if (b.store_id === opts.storeId || b.stock_status === 'removed') continue;
    if (leadSkus.has(b.sku) || (b.supplier_id && leadSuppliers.has(b.supplier_id))) {
      siblingExposedStoreIds.add(b.store_id);
    }
  }

  const elapsedHours = Math.max(0.25, (Date.now() - (Date.parse(opts.firstDetectedAt) || Date.now())) / 36e5);
  const reportRatePerHour = Math.round((Math.max(1, opts.observedCount) / elapsedHours) * 100) / 100;

  const estimatedRiskLevel: BlastRadiusEstimate['estimatedRiskLevel'] =
    opts.severity === 'critical' || (matches.length > 0 && opts.observedCount >= 5)
      ? 'critical'
      : matches.length > 0 && (opts.observedCount >= 3 || siblingExposedStoreIds.size >= 1)
        ? 'high'
        : matches.length > 0 || opts.observedCount >= 2
          ? 'medium'
          : 'low';

  const confidenceLevel: BlastRadiusEstimate['confidenceLevel'] =
    matches.some((m) => m.matchConfidence === 'high') && opts.observedCount >= 3
      ? 'high'
      : matches.length > 0
        ? 'medium'
        : 'low';

  return {
    schemaReady,
    matchFound: matches.length > 0,
    unavailableReason: matches.length === 0 ? 'Batch match unavailable — manager investigation required.' : null,
    matches,
    blastRadius: {
      observedAffectedStores: openStoreIds.size,
      observedAffectedBatches: matches.length,
      potentiallyAffectedStores: siblingExposedStoreIds.size,
      reportRatePerHour,
      estimatedRiskLevel,
      confidenceLevel,
      disclaimer: 'Illustrative risk estimate — not a calibrated forecast.',
      dataLimitations:
        matches.length === 0
          ? 'No store batch matched SKU/batch or product text cleanly; risk uses open store incident count only.'
          : 'Sibling store exposure reflects shared SKU or supplier stock records only; it is not a time-to-spread prediction.',
    },
    simulations: (simsRes.error ? [] : simsRes.data ?? []) as GhostTwinSimulationRecord[],
  };
}

/**
 * Simulates OR confirms a virtual quarantine without mutating `inventory_batches.sale_blocked`,
 * `available_quantity`, or supplier records.
 */
export async function runVirtualQuarantineOp(
  admin: SupabaseClient,
  user: CurrentUser,
  input: {
    incidentId: string;
    batchId: string;
    mode: 'simulate' | 'confirm_virtual';
    note?: string;
  },
): Promise<{ ok: true; simulation: GhostTwinSimulationRecord } | { ok: false; status: number; error: string }> {
  if (!['admin', 'manager'].includes(user.role)) {
    return { ok: false, status: 403, error: 'Store Manager or Company Admin permission required for Ghost Twin quarantine simulation.' };
  }

  const [{ data: incRow }, { data: batchRow }] = await Promise.all([
    admin.from('incidents').select('id,store_id,category,severity,title,observed_count,first_detected_at,matched_sku,matched_batch_number').eq('id', input.incidentId).maybeSingle(),
    admin.from('inventory_batches').select('*').eq('id', input.batchId).maybeSingle(),
  ]);

  if (!incRow || !batchRow) {
    return { ok: false, status: 404, error: 'Incident or inventory batch not found.' };
  }
  const inc = incRow as any;
  const batch = batchRow as any;

  if (!canManageStore(user, batch.company_id, batch.store_id) || batch.store_id !== inc.store_id) {
    return { ok: false, status: 403, error: 'Target batch does not belong to this authorized store incident.' };
  }

  const ctx = await loadGhostTwinContext(admin, {
    incidentId: inc.id,
    companyId: batch.company_id,
    storeId: batch.store_id,
    category: inc.category,
    severity: inc.severity,
    title: inc.title,
    observedCount: inc.observed_count,
    firstDetectedAt: inc.first_detected_at,
    matchedSku: inc.matched_sku,
    matchedBatchNumber: inc.matched_batch_number,
    feedbackTexts: [],
  });

  const proposedAction = `Consider a virtual quarantine hold on batch ${batch.batch_number} (${batch.product_name}, ${batch.available_quantity} ${batch.unit}) pending manager physical inspection.`;
  const estimatedImpact = {
    currentStockUntouched: true,
    realSaleBlockedChanged: false,
    realQuantityChanged: false,
    wouldQuarantineUnits: Number(batch.available_quantity ?? 0),
    unit: batch.unit ?? 'units',
    wouldNotifyStoreTeamOnRealExecution: true,
    note: input.note?.trim() || null,
  };

  const isConfirm = input.mode === 'confirm_virtual';
  const nowIso = new Date().toISOString();

  const { data: created, error: insErr } = await admin
    .from('ghost_twin_simulations')
    .insert({
      company_id: batch.company_id,
      store_id: batch.store_id,
      incident_id: inc.id,
      batch_id: batch.id,
      supplier_id: batch.supplier_id ?? null,
      simulation_mode: isConfirm ? 'confirmed_virtual' : 'virtual',
      status: isConfirm ? 'confirmed' : 'simulated',
      product_name: batch.product_name,
      sku: batch.sku,
      batch_number: batch.batch_number,
      available_quantity_snapshot: Number(batch.available_quantity ?? 0),
      unit: batch.unit ?? 'units',
      report_count: inc.observed_count ?? 1,
      observed_affected_stores: ctx.blastRadius.observedAffectedStores,
      observed_affected_batches: Math.max(1, ctx.blastRadius.observedAffectedBatches),
      potentially_affected_stores: ctx.blastRadius.potentiallyAffectedStores,
      estimated_risk_level: ctx.blastRadius.estimatedRiskLevel,
      confidence_level: ctx.blastRadius.confidenceLevel,
      estimation_disclaimer: ctx.blastRadius.disclaimer,
      proposed_action: proposedAction,
      estimated_impact: estimatedImpact,
      created_by: user.id,
      confirmed_by: isConfirm ? user.id : null,
      confirmed_at: isConfirm ? nowIso : null,
    })
    .select('*')
    .single();

  if (insErr || !created) {
    return {
      ok: false,
      status: isMissingColumnError(insErr) ? 503 : 500,
      error: isMissingColumnError(insErr)
        ? 'Ghost Twin migration (20261218000003) is not applied yet.'
        : insErr?.message ?? 'Could not record Ghost Twin simulation.',
    };
  }

  await admin.from('incident_events').insert({
    incident_id: inc.id,
    event_type: isConfirm ? 'virtual_quarantine_confirmed' : 'ghost_twin_simulated',
    description: isConfirm
      ? `Manager confirmed virtual quarantine simulation for batch ${batch.batch_number} (stock unchanged).`
      : `Ghost Twin simulated virtual quarantine for batch ${batch.batch_number} (${batch.available_quantity} ${batch.unit} snapshot).`,
    metadata: {
      simulation_id: (created as any).id,
      batch_id: batch.id,
      sku: batch.sku,
      batch_number: batch.batch_number,
      stock_untouched: true,
    },
    actor_id: user.id,
  });

  return { ok: true, simulation: created as GhostTwinSimulationRecord };
}

/** Controlled REAL quarantine: requires explicit confirmation, updates batch `stock_status='quarantined'` + `sale_blocked=true` + audit log + TimeLens. */
export async function executeRealQuarantineOp(
  admin: SupabaseClient,
  user: CurrentUser,
  input: {
    incidentId: string;
    batchId: string;
    confirmRealQuarantine: boolean;
    revert?: boolean;
    reason: string;
  },
): Promise<{ ok: true; stockStatus: string; saleBlocked: boolean } | { ok: false; status: number; error: string }> {
  if (!['admin', 'manager'].includes(user.role)) {
    return { ok: false, status: 403, error: 'Store Manager or Company Admin permission required for real quarantine actions.' };
  }
  if (!input.confirmRealQuarantine) {
    return { ok: false, status: 400, error: 'Explicit manager confirmation is required before blocking real batch sales.' };
  }
  if (input.reason.trim().length < 5) {
    return { ok: false, status: 400, error: 'Provide a concise operational reason (min 5 characters).' };
  }

  const [{ data: incRow }, { data: batchRow }] = await Promise.all([
    admin.from('incidents').select('id,store_id,title').eq('id', input.incidentId).maybeSingle(),
    admin.from('inventory_batches').select('id,company_id,store_id,supplier_id,product_name,batch_number,expiry_date,stock_status,sale_blocked').eq('id', input.batchId).maybeSingle(),
  ]);

  if (!incRow || !batchRow) {
    return { ok: false, status: 404, error: 'Incident or inventory batch not found.' };
  }
  const batch = batchRow as any;
  if (!canManageStore(user, batch.company_id, batch.store_id) || batch.store_id !== (incRow as any).store_id) {
    return { ok: false, status: 403, error: 'Target batch is outside your authorized store.' };
  }

  const isExpired = batch.expiry_date < new Date().toISOString().slice(0, 10);
  if (input.revert && isExpired) {
    return { ok: false, status: 400, error: 'Cannot release quarantine on an expired batch.' };
  }

  const nextStatus = input.revert ? 'active' : 'quarantined';
  const nextBlocked = !input.revert;
  const nowIso = new Date().toISOString();

  await admin
    .from('inventory_batches')
    .update({
      stock_status: nextStatus,
      sale_blocked: nextBlocked,
      reviewed_by: user.id,
      reviewed_at: nowIso,
      updated_by: user.id,
      updated_at: nowIso,
    })
    .eq('id', batch.id);

  await admin.from('inventory_audit_log').insert({
    company_id: batch.company_id,
    store_id: batch.store_id,
    batch_id: batch.id,
    supplier_id: batch.supplier_id,
    action_type: input.revert ? 'quarantine_released' : 'stock_quarantined',
    actor_id: user.id,
    note: `${input.revert ? 'Quarantine released' : 'Controlled real quarantine'} (${batch.batch_number}): ${input.reason.trim()}`,
    metadata: { incident_id: input.incidentId, sale_blocked: nextBlocked },
  });

  await admin.from('incident_events').insert({
    incident_id: input.incidentId,
    event_type: 'real_quarantine_executed',
    description: input.revert
      ? `Manager released real quarantine on batch ${batch.batch_number}.`
      : `Manager placed batch ${batch.batch_number} under REAL quarantine (sale blocked).`,
    metadata: { batch_id: batch.id, batch_number: batch.batch_number, sale_blocked: nextBlocked, reason: input.reason.trim() },
    actor_id: user.id,
  });

  return { ok: true, stockStatus: nextStatus, saleBlocked: nextBlocked };
}

/** Generates an editable Supplier Dispute Evidence Draft (NEVER auto-sent). Requires explicit manager review to approve. */
export async function manageSupplierDisputeDraftOp(
  admin: SupabaseClient,
  user: CurrentUser,
  input:
    | { action: 'generate'; simulationId: string; incidentId: string }
    | { action: 'approve' | 'reject'; simulationId: string; incidentId: string; note?: string },
): Promise<{ ok: true; simulation: GhostTwinSimulationRecord } | { ok: false; status: number; error: string }> {
  if (!['admin', 'manager'].includes(user.role)) {
    return { ok: false, status: 403, error: 'Store Manager or Company Admin permission required for supplier dispute drafts.' };
  }

  const { data: simRow } = await admin
    .from('ghost_twin_simulations')
    .select('*')
    .eq('id', input.simulationId)
    .eq('incident_id', input.incidentId)
    .maybeSingle();

  if (!simRow) {
    return { ok: false, status: 404, error: 'Ghost Twin simulation record not found.' };
  }
  const sim = simRow as any;
  if (!canManageStore(user, sim.company_id, sim.store_id)) {
    return { ok: false, status: 403, error: 'Simulation is outside your authorized scope.' };
  }

  if (input.action === 'generate') {
    const [{ data: storeRow }, { data: supRow }, { data: fbLinks }, { data: evRows }] = await Promise.all([
      admin.from('stores').select('store_name,store_code,city').eq('id', sim.store_id).maybeSingle(),
      sim.supplier_id
        ? admin.from('suppliers').select('name,contact_person').eq('id', sim.supplier_id).maybeSingle()
        : Promise.resolve({ data: null }),
      admin.from('incident_feedback').select('feedback_id').eq('incident_id', sim.incident_id).limit(20),
      admin.from('evidence').select('id,kind,file_name,created_at').eq('incident_id', sim.incident_id).limit(10),
    ]);

    const draft = {
      generatedAt: new Date().toISOString(),
      storeLabel: storeRow ? `${(storeRow as any).store_name} (${(storeRow as any).store_code})` : 'Store',
      supplierName: (supRow as any)?.name ?? 'Supplier',
      sku: sim.sku,
      batchNumber: sim.batch_number,
      productName: sim.product_name,
      affectedQuantity: `${sim.available_quantity_snapshot} ${sim.unit}`,
      feedbackReferenceCount: (fbLinks ?? []).length || sim.report_count,
      evidenceArtifacts: ((evRows ?? []) as any[]).map((e) => ({ kind: e.kind, fileName: e.file_name })),
      summaryNote: `DRAFT (Requires Manager Approval — NOT SENT): Quality/availability incident linked to ${sim.product_name} (Batch ${sim.batch_number}, SKU ${sim.sku}) with ${(fbLinks ?? []).length || sim.report_count} corroborated store report(s). Requesting supplier batch inspection and credit review.`,
    };

    const { data: upd, error: updErr } = await admin
      .from('ghost_twin_simulations')
      .update({ dispute_draft: draft, dispute_status: 'draft', updated_at: new Date().toISOString() })
      .eq('id', sim.id)
      .select('*')
      .single();
    if (updErr || !upd) return { ok: false, status: 500, error: 'Could not save supplier dispute draft.' };
    return { ok: true, simulation: upd as GhostTwinSimulationRecord };
  }

  const nextStatus = input.action === 'approve' ? 'approved' : 'rejected';
  const nowIso = new Date().toISOString();
  const updatedDraft = {
    ...(sim.dispute_draft ?? {}),
    reviewDecision: nextStatus,
    reviewNote: input.note?.trim() || null,
    reviewedAt: nowIso,
  };

  const { data: upd, error: updErr } = await admin
    .from('ghost_twin_simulations')
    .update({
      dispute_draft: updatedDraft,
      dispute_status: nextStatus,
      dispute_approved_by: user.id,
      dispute_approved_at: nowIso,
      updated_at: nowIso,
    })
    .eq('id', sim.id)
    .select('*')
    .single();

  if (updErr || !upd) {
    return { ok: false, status: 500, error: 'Failed to update supplier dispute approval.' };
  }

  if (nextStatus === 'approved') {
    await admin.from('incident_events').insert({
      incident_id: sim.incident_id,
      event_type: 'supplier_dispute_approved',
      description: `Manager approved supplier dispute evidence bundle for batch ${sim.batch_number} (ready for external dispatch).`,
      metadata: { simulation_id: sim.id, batch_number: sim.batch_number },
      actor_id: user.id,
    });
  }

  return { ok: true, simulation: upd as GhostTwinSimulationRecord };
}
