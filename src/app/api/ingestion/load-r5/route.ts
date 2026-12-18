import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { checkRateLimitDistributed } from '@/lib/rate-limit';
import { adminClient, BULK_ADMIN_TIMEOUT_MS } from '@/db';
import {
  acquireR5ImportLock,
  executeR5LoadStep,
  isTransientSupabaseError,
  loadBundledR5Dataset,
  R5_RATE_LIMIT,
  R5LoadRequestSchema,
  releaseR5ImportLock,
} from '@/lib/r5-loader';

export async function POST(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'ingest');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  const rl = await checkRateLimitDistributed(`load-r5:${auth.user.id}`, R5_RATE_LIMIT);
  if (!rl.ok) {
    return NextResponse.json(
      {
        ok: false,
        retryable: true,
        retryAfterSec: rl.retryAfterSec,
        error: `Dataset loader rate limit reached. Retry in ${rl.retryAfterSec}s.`,
      },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, retryable: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = R5LoadRequestSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, retryable: false, error: parsed.error.issues[0]?.message ?? 'Invalid request.' },
      { status: 400 },
    );
  }

  if (!acquireR5ImportLock(auth.user.id)) {
    return NextResponse.json(
      {
        ok: false,
        retryable: true,
        retryAfterSec: 2,
        step: parsed.data.step,
        offset: parsed.data.offset,
        error: 'An R5 dataset batch is already in progress for your account. Wait for it to finish before resuming.',
      },
      { status: 409 },
    );
  }

  try {
    let admin;
    try {
      admin = adminClient(process.env, BULK_ADMIN_TIMEOUT_MS);
    } catch {
      return NextResponse.json(
        { ok: false, retryable: false, error: 'Server ingestion credentials are not configured.' },
        { status: 500 },
      );
    }

    let ds;
    try {
      ds = loadBundledR5Dataset();
    } catch (err) {
      return NextResponse.json(
        { ok: false, retryable: false, error: err instanceof Error ? err.message : 'Bundled dataset unavailable.' },
        { status: 404 },
      );
    }

    const result = await executeR5LoadStep(admin, ds, parsed.data);
    return NextResponse.json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Dataset import step failed.';
    const retryable = isTransientSupabaseError(err);
    return NextResponse.json(
      {
        ok: false,
        retryable,
        step: parsed.data.step,
        offset: parsed.data.offset,
        error: msg,
      },
      { status: retryable ? 503 : 500 },
    );
  } finally {
    releaseR5ImportLock(auth.user.id);
  }
}
