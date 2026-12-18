import { NextResponse } from 'next/server';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { checkRateLimitDistributed } from '@/lib/rate-limit';
import { adminClient, BULK_ADMIN_TIMEOUT_MS, supabaseUploadDeps } from '@/db';
import { commitUpload } from '@/lib/upload';
import { parseUpload } from '@/lib/csv';
import { enqueueWorkloadJobsForUnassigned, processWorkloadQueue } from '@/lib/workload-auto';

const ChunkSchema = z.object({
  fileName: z.string().trim().min(1).max(120),
  source: z.enum(['csv', 'json', 'manual']).default('csv'),
  chunkIndex: z.number().int().min(0).max(500),
  totalChunks: z.number().int().min(1).max(500),
  csv: z.string().min(1).max(2 * 1024 * 1024),
});

export async function POST(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'ingest');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 403 });

  const rl = await checkRateLimitDistributed(`ingest-chunk:${auth.user.id}`, { limit: 150, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Chunk upload rate limit reached. Retry in ${rl.retryAfterSec}s.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = ChunkSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid chunk payload.' }, { status: 400 });
  }

  const d = parsed.data;
  const quickCheck = parseUpload(d.csv);
  if (!quickCheck.ok) {
    return NextResponse.json({ ok: false, error: quickCheck.errors.join(' ') }, { status: 400 });
  }
  if (quickCheck.totalRows > 1000) {
    return NextResponse.json({ ok: false, error: 'Each chunk may contain at most 1,000 rows.' }, { status: 400 });
  }

  let admin;
  try {
    admin = adminClient(process.env, BULK_ADMIN_TIMEOUT_MS);
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Server ingestion credentials are not configured.' },
      { status: 500 },
    );
  }

  try {
    const labelName = `${d.fileName} (chunk ${d.chunkIndex + 1}/${d.totalChunks})`.slice(0, 120);
    const out = await commitUpload(supabaseUploadDeps(admin), d.csv, {
      fileName: labelName,
      source: d.source,
    });

    if (!out.ok) {
      return NextResponse.json({
        ok: true,
        saved: 0,
        alreadyPresent: 0,
        rejected: quickCheck.totalRows,
        duplicates: 0,
        newIncidents: 0,
        newSignals: 0,
        errors: out.errors,
        rejectedRows: [{ line: 1, reason: out.errors[0] ?? 'Chunk had no valid rows' }],
      });
    }

    await admin.from('ingestion_jobs').update({ created_by: auth.user.id }).eq('id', out.jobId);

    const { data: jobRow } = await admin
      .from('ingestion_jobs')
      .select('errors')
      .eq('id', out.jobId)
      .maybeSingle();

    if (out.newIncidents > 0) {
      try {
        await enqueueWorkloadJobsForUnassigned(admin, d.source, new Date(Date.now() - 120_000).toISOString());
        await processWorkloadQueue(admin, { limit: 20 });
      } catch {
        /* non-fatal; queued for worker */
      }
    }

    return NextResponse.json({
      ...out,
      rejectedRows: ((jobRow as { errors?: { line: number; reason: string }[] } | null)?.errors ?? []).slice(0, 200),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Chunk commit failed.' },
      { status: 500 },
    );
  }
}
