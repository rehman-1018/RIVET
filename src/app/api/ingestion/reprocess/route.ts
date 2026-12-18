import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { checkRateLimitDistributed } from '@/lib/rate-limit';
import { adminClient, BULK_ADMIN_TIMEOUT_MS } from '@/db';
import { classifyR5Feedback, R5_MODEL_VERSION } from '@/lib/r5-classifier';

const BATCH_LIMIT = 250;

/**
 * Safely re-classifies previously ingested feedback rows whose R5 issue_type_id is missing
 * without creating duplicate feedback records or touching historical resolved timestamps.
 */
export async function POST() {
  const sb = await serverClient();
  const auth = await authorize(sb, 'ingest');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  const rl = await checkRateLimitDistributed(`reprocess:${auth.user.id}`, { limit: 20, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Reprocess rate limit reached. Retry in ${rl.retryAfterSec}s.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let admin;
  try {
    admin = adminClient(process.env, BULK_ADMIN_TIMEOUT_MS);
  } catch {
    return NextResponse.json({ ok: false, error: 'Server service-role credentials are missing.' }, { status: 500 });
  }

  const { data: rows, error } = await admin
    .from('feedback')
    .select('id,original_text,channel,rating,stores!feedback_store_id_fkey(store_code)')
    .is('issue_type_id', null)
    .order('timestamp', { ascending: false })
    .limit(BATCH_LIMIT);

  if (error) {
    return NextResponse.json({ ok: false, error: `Failed to query unclassified feedback: ${error.message}` }, { status: 500 });
  }

  const candidates = (rows ?? []) as any[];
  if (!candidates.length) {
    return NextResponse.json({ ok: true, processed: 0, remainingEstimate: 0, message: 'All feedback records already carry R5 classifications.' });
  }

  let updated = 0;
  let failed = 0;

  for (const r of candidates) {
    const storeCode = Array.isArray(r.stores) ? r.stores[0]?.store_code : r.stores?.store_code;
    const pred = classifyR5Feedback({
      text: r.original_text,
      channel: r.channel,
      rating: r.rating,
      storeCode,
    });
    const { error: updErr } = await admin
      .from('feedback')
      .update({
        issue_type_id: pred.issue_type_id,
        actionable_flag: pred.actionable_flag,
        model_version: R5_MODEL_VERSION,
        prediction_evidence: pred.evidence,
        processing_status: 'processed',
      })
      .eq('id', r.id);

    if (updErr) failed++;
    else updated++;
  }

  const { count: remaining } = await admin
    .from('feedback')
    .select('id', { count: 'exact', head: true })
    .is('issue_type_id', null);

  return NextResponse.json({
    ok: true,
    processed: updated,
    failed,
    remainingEstimate: remaining ?? 0,
    modelVersion: R5_MODEL_VERSION,
  });
}
