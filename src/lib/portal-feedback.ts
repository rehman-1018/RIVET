import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { DEFAULT_CONFIG, processFeedback, toBatchPayload, type StoreRef } from '@/pipeline';
import { persistBatch } from '@/db';
import { enqueueWorkloadJobsForUnassigned, processWorkloadQueue, type WorkloadQueueSummary } from './workload-auto';
import { closedLoopEnabled } from './env';
import { syncClosedLoopAfterIngest } from './closed-loop/service';
import { allocateUniqueTrackingCode } from './customer-tracking';
import { isMissingColumnError } from './schema-probe';

export const CustomerSubmissionSchema = z.object({
  storeId: z.guid('Select a valid store.'),
  text: z.string().trim().min(5, 'Please enter at least 5 characters describing your experience.').max(4000),
  rating: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().min(1).max(5).optional()),
  optionalCategory: z.string().trim().max(80).optional(),
  contactInfo: z.string().trim().max(160).optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
  sourceChannel: z.enum(['portal', 'qr_feedback']).optional().default('portal'),
});

interface CustomerSubmissionRecord {
  id: string;
  customer_id: string;
  store_id: string;
  feedback_id: string | null;
  tracking_code?: string | null;
  city: string | null;
  original_text: string;
  rating: number | null;
  optional_category: string | null;
  source_channel: string | null;
  processing_status: 'pending' | 'processed' | 'failed';
  retry_count: number | null;
  created_at: string;
}

interface PortalStoreRecord {
  id: string;
  store_code: string;
  store_name: string;
  region: string;
  city?: string | null;
}

interface PortalHistoryRow {
  external_id: string | null;
  channel: string;
  original_text: string;
  rating: number | null;
  timestamp: string;
  stores: { store_code: string } | null;
}

export interface CustomerSubmissionOutcome {
  ok: boolean;
  submissionId?: string;
  trackingCode?: string;
  processingStatus?: 'pending' | 'processed' | 'failed';
  duplicateOfExisting?: boolean;
  error?: string;
  workloadSummary?: WorkloadQueueSummary;
}

/**
 * Processes a stored customer submission row through the shared RIVET pipeline:
 * raw persistence already succeeded, so failures mark processing_status='failed' for safe idempotent retry.
 */
export async function processStoredCustomerSubmission(
  admin: SupabaseClient,
  submissionId: string,
  deps: {
    loadStores?: () => Promise<StoreRef[]>;
    loadHistory?: (sinceIso: string) => Promise<unknown[]>;
    persist?: (payload: ReturnType<typeof toBatchPayload>) => Promise<{ job_id: string; new_incidents: number }>;
    runWorkload?: () => Promise<WorkloadQueueSummary>;
  } = {},
): Promise<{ status: 'processed' | 'failed'; error?: string; feedbackId?: string; workload?: WorkloadQueueSummary }> {
  let subQuery = await admin
    .from('customer_submissions')
    .select('id,customer_id,store_id,feedback_id,tracking_code,city,original_text,rating,optional_category,source_channel,processing_status,retry_count,created_at')
    .eq('id', submissionId)
    .maybeSingle();

  if (subQuery.error && isMissingColumnError(subQuery.error)) {
    subQuery = await admin
      .from('customer_submissions')
      .select('id,customer_id,store_id,feedback_id,city,original_text,rating,optional_category,source_channel,processing_status,retry_count,created_at')
      .eq('id', submissionId)
      .maybeSingle();
  }
  const { data: subRow, error: subErr } = subQuery;

  if (subErr || !subRow) {
    return { status: 'failed', error: subErr?.message ?? 'Submission record not found.' };
  }
  const sub = subRow as CustomerSubmissionRecord;
  if (sub.processing_status === 'processed' && sub.feedback_id) {
    return { status: 'processed', feedbackId: sub.feedback_id };
  }

  try {
    const { data: storeRow, error: stErr } = await admin
      .from('stores')
      .select('id,store_code,store_name,region')
      .eq('id', sub.store_id)
      .maybeSingle();

    const store = storeRow as PortalStoreRecord | null;
    if (stErr || !store) {
      throw new Error('Selected store could not be verified.');
    }

    const stores: StoreRef[] = deps.loadStores
      ? await deps.loadStores()
      : (((await admin.from('stores').select('store_code,store_name,region')).data ?? []) as StoreRef[]);

    const sinceIso = new Date(Date.now() - 45 * 864e5).toISOString();
    let history: unknown[] = [];
    if (deps.loadHistory) {
      history = await deps.loadHistory(sinceIso);
    } else {
      const { data: histRows, error: histErr } = await admin
        .from('feedback')
        .select('external_id,channel,original_text,rating,timestamp,stores!feedback_store_id_fkey(store_code)')
        .gte('timestamp', sinceIso)
        .limit(50000);
      if (histErr) throw new Error(`History lookup failed: ${histErr.message}`);
      history = ((histRows ?? []) as unknown as PortalHistoryRow[])
        .filter((f) => Boolean(f.stores?.store_code))
        .map((f) => ({
          external_id: f.external_id ?? undefined,
          store_code: f.stores!.store_code,
          channel: f.channel,
          text: f.original_text,
          rating: f.rating,
          timestamp: f.timestamp,
        }));
    }

    const ts = new Date(sub.created_at).toISOString();
    const isQr = sub.source_channel === 'qr_feedback';
    const portalRow = {
      external_id: `portal:${sub.id}`,
      store_code: store.store_code,
      channel: isQr ? 'qr_feedback' : 'app_feedback',
      text: sub.original_text,
      rating: sub.rating ?? undefined,
      timestamp: ts,
    };

    const single = processFeedback([portalRow], stores, DEFAULT_CONFIG);
    if (!single.items.length) {
      const reason = single.rejected[0]?.reason ?? 'Feedback text could not be processed.';
      throw new Error(reason);
    }
    const newHash = single.items[0].content_hash;

    const combined = processFeedback([...history, portalRow], stores, DEFAULT_CONFIG);
    const payload = toBatchPayload(combined, {
      file_name: isQr ? `qr-${store.store_code}-${sub.id.slice(0, 8)}` : `customer-portal-${sub.id.slice(0, 8)}`,
      source: isQr ? 'qr_feedback' : 'customer_portal',
      is_demo: false,
      data_source: isQr ? 'qr' : 'portal',
      is_synthetic: false,
    });
    payload.feedback = payload.feedback
      .filter((f) => f.content_hash === newHash)
      .map((f) => ({ ...f, source_channel: isQr ? 'qr_feedback' : 'portal' }));
    payload.job = {
      ...payload.job,
      records_processed: 1,
      records_rejected: 0,
      duplicates: payload.feedback[0]?.duplicate_hash ? 1 : 0,
      errors: [],
    };

    if (deps.persist) await deps.persist(payload);
    else await persistBatch(admin, payload);

    // Resolve persisted feedback ID safely even if duplicate/retry hit on conflict do nothing
    const { data: fbRow } = await admin
      .from('feedback')
      .select('id')
      .or(`external_id.eq.portal:${sub.id},content_hash.eq.${newHash}`)
      .limit(1)
      .maybeSingle();

    const feedbackId = (fbRow as { id?: string } | null)?.id ?? sub.feedback_id ?? null;

    if (feedbackId && sub.tracking_code) {
      await admin
        .from('feedback')
        .update({ tracking_code: sub.tracking_code })
        .eq('id', feedbackId)
        .is('tracking_code', null);
    }

    await admin
      .from('customer_submissions')
      .update({
        feedback_id: feedbackId,
        processing_status: 'processed',
        processing_error: null,
        processed_at: new Date().toISOString(),
        last_attempt_at: new Date().toISOString(),
      })
      .eq('id', sub.id);

    // Notify scoped Admins & Store/Region Managers immediately so live portal/QR complaints appear in Bell & Toast popups
    try {
      const item = single.items[0];
      const [linkRes, usersRes] = await Promise.all([
        feedbackId
          ? admin.from('incident_feedback').select('incident_id').eq('feedback_id', feedbackId).limit(1).maybeSingle()
          : Promise.resolve({ data: null }),
        admin
          .from('users')
          .select('id,role,scope_region,store_id,is_active,account_status,account_type')
          .in('role', ['admin', 'manager']),
      ]);
      const linkedIncidentId = (linkRes?.data as { incident_id?: string } | null)?.incident_id ?? null;
      const recipients = ((usersRes?.data ?? []) as {
        id: string;
        role: string;
        scope_region?: string | null;
        store_id?: string | null;
        is_active?: boolean;
        account_status?: string;
        account_type?: string;
      }[]).filter((u) => {
        if (u.is_active === false) return false;
        if (u.account_status && u.account_status !== 'approved') return false;
        if (u.account_type && u.account_type !== 'staff') return false;
        if (u.role === 'admin') return true;
        if (u.role !== 'manager') return false;
        if (u.store_id) return u.store_id === store.id;
        return !u.scope_region || u.scope_region === store.region;
      });

      if (recipients.length > 0) {
        const channelTag = isQr ? 'QR Feedback' : 'Customer Portal';
        const isCritical = item.severity === 'critical';
        const title = `${channelTag} · ${store.store_code} (${item.category.replace(/_/g, ' ')})`;
        const excerpt = String(sub.original_text ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
        const body = linkedIncidentId
          ? `${excerpt} — linked to active incident (${item.severity}).`
          : `${excerpt} — saved (${item.severity}, waiting for 3+ reports or safety threshold to escalate).`;
        const noticeRows = recipients.map((u) => ({
          user_id: u.id,
          type: isCritical ? 'critical_incident' : linkedIncidentId ? 'signal_detected' : 'manager_comment',
          title,
          body,
          incident_id: linkedIncidentId,
          dedupe_key: `portal-feedback:${sub.id}:${u.id}`,
          emergency: isCritical,
          action_required: isCritical
            ? 'Critical customer safety complaint — assign an owner immediately.'
            : item.severity === 'high'
              ? 'High-severity customer report — inspect store unit.'
              : null,
        }));
        await admin.from('notifications').upsert(noticeRows, { onConflict: 'dedupe_key', ignoreDuplicates: true });
      }
    } catch {
      /* best-effort live notification must never break feedback processing */
    }

    let workload: WorkloadQueueSummary | undefined;
    try {
      await enqueueWorkloadJobsForUnassigned(admin, 'customer_portal', new Date(Date.now() - 120_000).toISOString());
      workload = deps.runWorkload ? await deps.runWorkload() : await processWorkloadQueue(admin, { limit: 15 });
    } catch {
      /* incident is already persisted with queued workload_jobs row for retry */
    }
    if (closedLoopEnabled() && !deps.persist) {
      try {
        await syncClosedLoopAfterIngest(admin);
      } catch {
        /* best-effort closed-loop sync never affects portal feedback processing */
      }
    }

    return { status: 'processed', feedbackId: feedbackId ?? undefined, workload };
  } catch (e) {
    const errMsg = (e as Error).message?.slice(0, 400) || 'Downstream processing failed';
    await admin
      .from('customer_submissions')
      .update({
        processing_status: 'failed',
        processing_error: errMsg,
        retry_count: (sub.retry_count ?? 0) + 1,
        last_attempt_at: new Date().toISOString(),
      })
      .eq('id', sub.id);
    return { status: 'failed', error: errMsg };
  }
}

/**
 * End-to-end customer submission entrypoint:
 * 1) Validates store & payload server-side
 * 2) Guarantees customer profile row exists
 * 3) Persists raw `customer_submissions` row idempotently FIRST
 * 4) Executes shared processing + automatic workload pipeline without dropping submission on transient failure
 */
export async function submitCustomerFeedback(
  admin: SupabaseClient,
  customer: { id: string; name: string; email: string; city?: string | null; phoneE164?: string | null },
  input: unknown,
  deps: {
    processSubmission?: (id: string) => Promise<{ status: 'processed' | 'failed'; error?: string; workload?: WorkloadQueueSummary }>;
  } = {},
): Promise<CustomerSubmissionOutcome> {
  const parsed = CustomerSubmissionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(' ') };
  }
  const d = parsed.data;
  const idemKey = d.idempotencyKey || `portal:${customer.id}:${randomUUID()}`;

  // Idempotency return for duplicate client retries
  let existingRes = await admin
    .from('customer_submissions')
    .select('id,customer_id,processing_status,tracking_code')
    .eq('idempotency_key', idemKey)
    .maybeSingle();
  if (existingRes.error && isMissingColumnError(existingRes.error)) {
    existingRes = await admin
      .from('customer_submissions')
      .select('id,customer_id,processing_status')
      .eq('idempotency_key', idemKey)
      .maybeSingle();
  }
  const existing = existingRes.data;

  const existingRow = existing as { id: string; customer_id: string; processing_status: 'pending' | 'processed' | 'failed'; tracking_code?: string | null } | null;
  if (existingRow) {
    if (existingRow.customer_id !== customer.id) {
      return { ok: false, error: 'Duplicate idempotency key mismatch.' };
    }
    return {
      ok: true,
      submissionId: existingRow.id,
      trackingCode: existingRow.tracking_code ?? undefined,
      processingStatus: existingRow.processing_status,
      duplicateOfExisting: true,
    };
  }

  const { data: storeRow, error: storeErr } = await admin
    .from('stores')
    .select('id,city,store_code,store_name')
    .eq('id', d.storeId)
    .maybeSingle();

  const store = storeRow as PortalStoreRecord | null;
  if (storeErr || !store) {
    return { ok: false, error: 'Selected store was not found.' };
  }

  // Ensure isolated customer profile exists (never overwrites existing verified phone with null or modifies staff privileges)
  const cleanEmail = customer.email?.trim() ? customer.email.toLowerCase() : null;
  const cleanPhone = customer.phoneE164 ?? null;
  const custPatch: Record<string, unknown> = {
    user_id: customer.id,
    full_name: customer.name.slice(0, 120) || 'Customer',
    email: cleanEmail,
    city: customer.city ?? store.city,
    preferred_store_id: store.id,
  };
  if (cleanPhone) custPatch.phone_e164 = cleanPhone;
  await admin.from('customers').upsert(custPatch, { onConflict: 'user_id' });

  const generatedCode = await allocateUniqueTrackingCode(admin);

  // Persist raw submission FIRST so downstream failures never lose feedback
  let { data: inserted, error: insErr } = await admin
    .from('customer_submissions')
    .insert({
      customer_id: customer.id,
      store_id: store.id,
      idempotency_key: idemKey,
      tracking_code: generatedCode,
      city: store.city,
      original_text: d.text,
      rating: d.rating ?? null,
      optional_category: d.optionalCategory ?? null,
      contact_info: d.contactInfo ?? null,
      source_channel: d.sourceChannel,
      phone_e164: cleanPhone,
      processing_status: 'pending',
    })
    .select('id,tracking_code')
    .single();

  if (insErr && isMissingColumnError(insErr)) {
    const legacyIns = await admin
      .from('customer_submissions')
      .insert({
        customer_id: customer.id,
        store_id: store.id,
        idempotency_key: idemKey,
        city: store.city,
        original_text: d.text,
        rating: d.rating ?? null,
        optional_category: d.optionalCategory ?? null,
        contact_info: d.contactInfo ?? null,
        source_channel: d.sourceChannel,
        phone_e164: cleanPhone,
        processing_status: 'pending',
      })
      .select('id')
      .single();
    inserted = legacyIns.data ? { ...legacyIns.data, tracking_code: null } : null;
    insErr = legacyIns.error;
  }

  const insertedRow = inserted as { id: string; tracking_code?: string | null } | null;
  if (insErr || !insertedRow) {
    return { ok: false, error: 'Could not save your feedback right now. Please retry.' };
  }

  const outcome = deps.processSubmission
    ? await deps.processSubmission(insertedRow.id)
    : await processStoredCustomerSubmission(admin, insertedRow.id);

  return {
    ok: true,
    submissionId: insertedRow.id,
    trackingCode: insertedRow.tracking_code ?? undefined,
    processingStatus: outcome.status,
    workloadSummary: outcome.workload,
  };
}

/** Retries pending/failed customer submissions idempotently in background workers. */
export async function retryPendingCustomerSubmissions(admin: SupabaseClient, limit = 15) {
  const { data } = await admin
    .from('customer_submissions')
    .select('id')
    .in('processing_status', ['pending', 'failed'])
    .lt('retry_count', 5)
    .order('created_at', { ascending: true })
    .limit(limit);

  let processed = 0;
  let failed = 0;
  for (const row of (data ?? []) as { id: string }[]) {
    const res = await processStoredCustomerSubmission(admin, row.id);
    if (res.status === 'processed') processed += 1;
    else failed += 1;
  }
  return { attempted: (data ?? []).length, processed, failed };
}
