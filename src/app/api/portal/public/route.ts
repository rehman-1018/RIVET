import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { adminClient, persistBatch } from '@/db';
import { closedLoopEnabled, supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { DEFAULT_CONFIG, processFeedback, toBatchPayload, type StoreRef } from '@/pipeline';
import { enqueueWorkloadJobsForUnassigned, processWorkloadQueue } from '@/lib/workload-auto';
import { syncClosedLoopAfterIngest } from '@/lib/closed-loop/service';
import { isMissingColumnError } from '@/lib/schema-probe';
import { allocateUniqueTrackingCode } from '@/lib/customer-tracking';
import { consolidateLiveFeedbackConsensus } from '@/lib/storm-consensus';
import { CATEGORIES, assessSeverity, type Category } from '@/engine';
import { categoryLabel } from '@/lib/signals';
import { decidePriority, safetyRisk } from '@/lib/priority';

const PublicPortalSubmitSchema = z.object({
  storeId: z.guid('Select a valid store.'),
  customerName: z.string().trim().max(120).optional(),
  text: z.string().trim().min(5, 'Please describe your experience in at least 5 characters.').max(4000),
  rating: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().min(1).max(5).optional()),
  optionalCategory: z.string().trim().max(80).optional(),
  contactInfo: z.string().trim().max(160).optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

async function notifyScopedTeamOnPortal(
  admin: ReturnType<typeof adminClient>,
  opts: {
    store: { id: string; company_id: string | null; store_code: string; store_name: string; region: string };
    refId: string;
    incidentId: string | null;
    categoryLabelText: string;
    issueTypeId: string;
    ownerFunction: string;
    severity: string;
    priority: string;
    priorityReason: string;
    customerName?: string;
    contactInfo?: string;
    rating?: number;
  },
): Promise<{ primaryStaffId: string | null }> {
  try {
    let q = admin
      .from('user_profiles')
      .select('id,role,store_id,region,company_id,account_type,account_status,is_active')
      .eq('account_type', 'staff')
      .eq('account_status', 'approved')
      .eq('is_active', true);

    if (opts.store.company_id) {
      q = q.eq('company_id', opts.store.company_id);
    }

    const res = await q;
    if (res.error || !Array.isArray(res.data)) {
      return { primaryStaffId: null };
    }

    const users = res.data as Array<{
      id: string;
      role: string;
      store_id: string | null;
      region: string | null;
    }>;

    const admins = users.filter((u) => u.role === 'admin');
    const managers = users.filter(
      (u) => u.role === 'manager' && (u.store_id === opts.store.id || (!u.store_id && u.region === opts.store.region)),
    );
    const operators = users.filter(
      (u) =>
        (u.role === 'store_ops' || u.role === 'analyst') &&
        (u.store_id === opts.store.id || (!u.store_id && u.region === opts.store.region)),
    );

    const contactSummary = [
      opts.customerName ? `Customer: ${opts.customerName}` : null,
      opts.contactInfo ? `Contact: ${opts.contactInfo}` : null,
      opts.rating ? `Rating: ${opts.rating}/5` : null,
    ]
      .filter(Boolean)
      .join(' · ');

    const rows: Record<string, unknown>[] = [];
    const seenIds = new Set<string>();
    const addTarget = (u: { id: string }, roleTag: 'Company Admin' | 'Branch Manager' | 'Store Operator') => {
      if (seenIds.has(u.id)) return;
      seenIds.add(u.id);
      rows.push({
        user_id: u.id,
        company_id: opts.store.company_id ?? null,
        incident_id: opts.incidentId,
        type:
          opts.priority === 'P1'
            ? 'critical_incident'
            : roleTag === 'Store Operator'
              ? 'task_assigned'
              : 'signal_detected',
        title: `[${opts.priority} · ${roleTag}] ${opts.store.store_code} · ${opts.categoryLabelText} (${opts.issueTypeId})`,
        body: `Customer portal submission at ${opts.store.store_name} routed to ${opts.ownerFunction} (${opts.severity}). ${opts.priorityReason}${contactSummary ? ` — ${contactSummary}` : ''}`,
        emergency: opts.priority === 'P1',
        action_required:
          roleTag === 'Store Operator' ? 'Inspect & resolve customer issue' : 'Review portal feedback alert',
        dedupe_key: `portal-pub:${opts.refId}:${u.id}`,
        metadata: {
          source: 'public_portal',
          store_code: opts.store.store_code,
          priority: opts.priority,
          severity: opts.severity,
          role_target: roleTag,
          ref_id: opts.refId,
        },
      });
    };

    admins.slice(0, 6).forEach((u) => addTarget(u, 'Company Admin'));
    managers.slice(0, 8).forEach((u) => addTarget(u, 'Branch Manager'));
    operators.slice(0, 10).forEach((u) => addTarget(u, 'Store Operator'));

    if (rows.length > 0) {
      let ins = await admin.from('notifications').upsert(rows, { onConflict: 'dedupe_key', ignoreDuplicates: true });
      if (ins.error && isMissingColumnError(ins.error)) {
        const legacy = rows.map(({ company_id: _c, metadata: _m, ...rest }) => rest);
        ins = await admin.from('notifications').upsert(legacy, { onConflict: 'dedupe_key', ignoreDuplicates: true });
      }
    }

    return { primaryStaffId: operators[0]?.id ?? managers[0]?.id ?? admins[0]?.id ?? null };
  } catch {
    return { primaryStaffId: null };
  }
}

/**
 * Direct customer feedback submission endpoint without SMS OTP barrier.
 * Classifies, persists, runs Storm-to-Story consensus, triggers AI workload assignment,
 * and returns a CSPRNG RVT-XXXX-XXXX tracking code so the customer can track progress anytime.
 */
export async function POST(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = PublicPortalSubmitSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid feedback submission.' },
      { status: 400 },
    );
  }
  const d = parsed.data;

  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimitDistributed(`portal-pub:${ip}`, { limit: 20, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Please wait ${rl.retryAfterSec}s before submitting another feedback.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let admin: ReturnType<typeof adminClient>;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Server processing credentials are missing.' }, { status: 503 });
  }

  const { data: storeData, error: storeErr } = await admin
    .from('stores')
    .select('id,company_id,store_code,store_name,region')
    .eq('id', d.storeId)
    .maybeSingle();

  const store = storeData as {
    id: string;
    company_id: string | null;
    store_code: string;
    store_name: string;
    region: string;
  } | null;

  if (storeErr || !store) {
    return NextResponse.json({ ok: false, error: 'Selected store could not be verified.' }, { status: 400 });
  }

  const { data: allStores } = await admin.from('stores').select('store_code,store_name,region');
  const stores = (allStores ?? []) as StoreRef[];

  const sinceIso = new Date(Date.now() - 45 * 864e5).toISOString();
  const { data: histRows } = await admin
    .from('feedback')
    .select('external_id,channel,original_text,rating,timestamp,stores!feedback_store_id_fkey(store_code)')
    .eq('store_id', store.id)
    .gte('timestamp', sinceIso)
    .order('timestamp', { ascending: false })
    .limit(600);

  const history = (histRows ?? []).map((h: any) => ({
    external_id: h.external_id ?? undefined,
    channel: h.channel,
    store_code: h.stores?.store_code ?? store.store_code,
    rating: h.rating ?? undefined,
    text: h.original_text,
    timestamp: h.timestamp,
  }));

  const extId = `portal-${store.store_code}-${d.idempotencyKey ?? randomUUID()}`;
  const portalRow = {
    external_id: extId,
    channel: 'app_feedback' as const,
    store_code: store.store_code,
    rating: d.rating,
    text: d.text.trim(),
    timestamp: new Date().toISOString(),
  };

  const singleResult = processFeedback([portalRow], stores, DEFAULT_CONFIG);
  const item = singleResult.items[0];
  if (!item) {
    return NextResponse.json(
      { ok: false, error: singleResult.rejected[0]?.reason ?? 'Unable to classify customer feedback.' },
      { status: 400 },
    );
  }

  const explicitCategory =
    d.optionalCategory && d.optionalCategory !== 'auto' && (CATEGORIES as readonly string[]).includes(d.optionalCategory)
      ? (d.optionalCategory as Category)
      : null;
  const effectiveCategory: Category = explicitCategory ?? item.category;
  const effectiveSeverity = assessSeverity(d.text, effectiveCategory);
  const effectiveCatLabel = categoryLabel(effectiveCategory);

  const combined = processFeedback([...history, portalRow], stores, DEFAULT_CONFIG);
  const payload = toBatchPayload(combined, {
    file_name: `portal-${store.store_code}`,
    source: 'customer_portal',
    is_demo: false,
    data_source: 'portal',
    is_synthetic: false,
  });
  payload.feedback = payload.feedback
    .filter((f) => f.content_hash === item.content_hash)
    .map((f) => ({
      ...f,
      category: effectiveCategory,
      severity: effectiveSeverity,
      source_channel: 'portal',
    }));

  const persisted = await persistBatch(admin, payload);

  let trackingCode: string | undefined;
  let feedbackId: string | null = null;
  try {
    const candidateCode = await allocateUniqueTrackingCode(admin);
    const fbTarget = await admin
      .from('feedback')
      .select('id,tracking_code')
      .or(`external_id.eq.${extId},content_hash.eq.${item.content_hash}`)
      .limit(1)
      .maybeSingle();
    const fbRec = fbTarget.data as { id?: string; tracking_code?: string | null } | null;
    feedbackId = fbRec?.id ?? null;
    if (fbRec?.tracking_code) {
      trackingCode = fbRec.tracking_code;
    } else if (fbRec?.id) {
      const updRes = await admin.from('feedback').update({ tracking_code: candidateCode }).eq('id', fbRec.id);
      if (!updRes.error) {
        trackingCode = candidateCode;
      }
    }
  } catch {
    /* non-blocking tracking assignment fallback */
  }

  const computedPriority = decidePriority({
    category: effectiveCategory,
    baseSeverity: effectiveSeverity,
    safety: safetyRisk(d.text),
    observed: 1,
    channels: 1,
    spanHours: 0,
    anomalyScore: 0,
    isSignal: false,
    confidence: item.confidence,
    actionability: item.actionable,
  });

  let consensusResult: Awaited<ReturnType<typeof consolidateLiveFeedbackConsensus>> | null = null;
  const shouldOpenIncident =
    item.actionable_flag === 1 ||
    effectiveCategory !== 'other' ||
    Boolean(explicitCategory) ||
    (typeof d.rating === 'number' && d.rating <= 3);

  if (feedbackId) {
    try {
      consensusResult = await consolidateLiveFeedbackConsensus(admin, {
        feedbackId,
        storeId: store.id,
        companyId: store.company_id,
        storeName: store.store_name,
        region: store.region,
        category: effectiveCategory,
        severity: computedPriority.severity,
        department: item.department,
        priority: computedPriority.priority,
        priorityReason: computedPriority.reason,
        text: d.text,
        timestampIso: portalRow.timestamp,
        trackingCode,
        createIncidentOnSingleReport: shouldOpenIncident,
      });
    } catch {
      /* fallback cleanly if consensus migration isn't active */
    }
  }

  const targetIncId = consensusResult?.incidentId ?? null;
  const incMatchRes = targetIncId
    ? await admin
        .from('incidents')
        .select('id,priority,priority_reason,assigned_to')
        .eq('id', targetIncId)
        .maybeSingle()
    : await admin
        .from('incidents')
        .select('id,priority,priority_reason,assigned_to')
        .eq('store_id', store.id)
        .eq('category', effectiveCategory)
        .neq('status', 'resolved')
        .order('last_observed_at', { ascending: false })
        .limit(1)
        .maybeSingle();

  const matchedInc = (incMatchRes.data as {
    id: string;
    priority: string;
    priority_reason: string;
    assigned_to?: string | null;
  } | null) ?? null;

  const consolidatedIntoExisting = Boolean(consensusResult && !consensusResult.createdNew && consensusResult.incidentId);
  const priority = matchedInc?.priority || computedPriority.priority;
  const priorityReason = matchedInc?.priority_reason || computedPriority.reason;

  if (!consolidatedIntoExisting) {
    await notifyScopedTeamOnPortal(admin, {
      store,
      refId: extId,
      incidentId: matchedInc?.id ?? null,
      categoryLabelText: effectiveCatLabel,
      issueTypeId: item.issue_type_id,
      ownerFunction: item.owner_function,
      severity: computedPriority.severity,
      priority,
      priorityReason,
      customerName: d.customerName,
      contactInfo: d.contactInfo,
      rating: d.rating,
    });
  }

  if (item.actionable_flag === 1 && !consolidatedIntoExisting && !matchedInc?.assigned_to && (persisted.new_incidents > 0 || consensusResult?.createdNew)) {
    try {
      await enqueueWorkloadJobsForUnassigned(admin, 'customer_portal', new Date(Date.now() - 120_000).toISOString());
      await processWorkloadQueue(admin, { limit: 10 });
    } catch {
      /* queue remains durable */
    }
  }
  if (closedLoopEnabled()) {
    try {
      await syncClosedLoopAfterIngest(admin);
    } catch {
      /* best-effort sync */
    }
  }

  return NextResponse.json(
    {
      ok: true,
      processingStatus: 'processed',
      storeName: store.store_name,
      trackingCode,
      classifiedAs: `${effectiveCatLabel} · ${item.issue_type_id}`,
      priority,
      priorityReason,
      consolidatedIntoExisting,
      message: trackingCode
        ? `Thank you! Your feedback for ${store.store_name} was saved (Tracking ID: ${trackingCode}).`
        : `Thank you! Your feedback for ${store.store_name} was received by the store team.`,
    },
    { status: 201 },
  );
}
