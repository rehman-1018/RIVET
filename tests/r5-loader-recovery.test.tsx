// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';
import { makeDb, q } from './helpers/pg';
import {
  acquireR5ImportLock,
  executeR5LoadStep,
  fetchR5DbStatus,
  loadBundledR5Dataset,
  R5_BATCH_SIZE,
  R5LoadRequestSchema,
  releaseR5ImportLock,
  resetR5LoaderStateForTest,
  type CachedR5Dataset,
} from '@/lib/r5-loader';
import { DEFAULT_CONFIG, processFeedback } from '@/pipeline';
import { IngestionClient } from '@/components/IngestionClient';

vi.mock('@/app/ops-actions', () => ({
  previewCsvAction: vi.fn(async () => ({ ok: true })),
  commitCsvAction: vi.fn(async () => ({ ok: true })),
}));

function makeFakeDataset(count = 1500): CachedR5Dataset {
  const stores = [
    {
      store_code: 'CHN-03',
      store_name: 'Saffron Market Adyar',
      city: 'Chennai',
      state: 'Tamil Nadu',
      region: 'South',
      format: 'Saffron Market',
      size_sqft: 20000,
      avg_weekly_footfall: 14000,
      opened_date: '2019-01-10',
      locality: 'Adyar',
      is_synthetic: true,
    },
  ];
  const weeks = [
    { week_index: 1, week_start: '2026-03-30', week_end: '2026-04-05', labelled_period: 'train' as const },
  ];
  const feedback = Array.from({ length: count }, (_, idx) => ({
    feedback_id: `FB-TST-${String(idx).padStart(5, '0')}`,
    channel: 'staff_shift_note' as const,
    created_at_local: '2026-04-01T10:00:00',
    created_at: `2026-04-01T${String(Math.floor(idx / 60) % 24).padStart(2, '0')}:${String(idx % 60).padStart(2, '0')}:00.000Z`,
    raw_store_id: 'CHN-03',
    inferred_store_code: null,
    rating: 2,
    raw_text: `Chiller compressor alarm ${idx} in dairy bay`,
    week_index: 1,
    as_of_week_start: '2026-03-30',
    is_synthetic: true,
  }));
  const labels = Array.from({ length: Math.min(count, 600) }, (_, idx) => ({
    feedback_id: feedback[idx].feedback_id,
    issue_type_id: 'IT17' as const,
    severity: 'high' as const,
    actionable: 1 as const,
    week_index: 1,
  }));
  return { key: `test:${count}`, stores, weeks, feedback, labels };
}

describe('R5 40k Loader Recovery, Retry, Concurrency & Idempotency', () => {
  beforeEach(() => {
    resetR5LoaderStateForTest();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('enforces 500-row max batch size and prevents concurrent import locks per user', () => {
    expect(R5_BATCH_SIZE).toBe(500);
    expect(R5LoadRequestSchema.safeParse({ step: 'r5_chunk', offset: 0, chunkSize: 500 }).success).toBe(true);
    expect(R5LoadRequestSchema.safeParse({ step: 'r5_chunk', offset: 0, chunkSize: 1000 }).success).toBe(false);

    expect(acquireR5ImportLock('user-a', 1000)).toBe(true);
    expect(acquireR5ImportLock('user-a', 2000)).toBe(false);
    expect(acquireR5ImportLock('user-b', 2000)).toBe(true);
    releaseR5ImportLock('user-a');
    expect(acquireR5ImportLock('user-a', 2500)).toBe(true);
    releaseR5ImportLock('user-a');
    releaseR5ImportLock('user-b');
  });

  it('retries transient RPC failures with bounded backoff and persists 500-row batches idempotently in Postgres', async () => {
    const ds = makeFakeDataset(600);
    let attempts = 0;
    const fakeTransientAdmin = {
      rpc: vi.fn(async (_fn: string, args: any) => {
        attempts += 1;
        if (attempts < 3) {
          return { data: null, error: { message: 'HTTP 503 Service Unavailable timeout' } };
        }
        return { data: (args.p_rows ?? []).length, error: null };
      }),
    } as any;

    const r = await executeR5LoadStep(fakeTransientAdmin, ds, { step: 'r5_chunk', offset: 0, chunkSize: 500 }, { maxAttempts: 3, baseDelayMs: 1 });
    expect(r).toMatchObject({ ok: true, step: 'r5_chunk', processed: 500, nextOffset: 500 });
    expect(attempts).toBe(3);

    // Real Postgres idempotency check via PGlite RPCs
    const { db } = await makeDb();
    await db.query('select public.r5_upsert_stores($1::jsonb)', [JSON.stringify(ds.stores)]);
    await db.query('select public.r5_upsert_weeks($1::jsonb)', [JSON.stringify(ds.weeks)]);

    const slice = ds.feedback.slice(0, 500);
    await db.query('select public.r5_upsert_raw_feedback($1::jsonb)', [JSON.stringify(slice)]);
    await db.query('select public.r5_upsert_raw_feedback($1::jsonb)', [JSON.stringify(slice)]);
    const rawRows = await q(db, `select count(*)::int as n from public.r5_raw_feedback where feedback_id like 'FB-TST-%'`);
    expect(rawRows[0].n).toBe(500);

    // Regression: 'r5_dataset' must fail feedback_data_source_check, whereas executeR5LoadStep('ops_chunk') uses 'r5_synthetic'
    await expect(
      db.query('select public.ingest_batch($1::jsonb, $2::jsonb, $3::jsonb)', [
        JSON.stringify({ file_name: 'invalid_ds', source: 'csv', is_demo: false }),
        JSON.stringify([
          {
            external_id: 'FB-INVALID-DS',
            store_code: 'CHN-03',
            channel: 'staff_note',
            original_text: 'Chiller broken',
            normalized_text: 'chiller broken',
            language: 'en',
            rating: 2,
            ts: '2026-04-01T10:00:00Z',
            category: 'refrigeration',
            severity: 'high',
            actionable: 'actionable',
            department: 'Store Operations',
            confidence: 0.9,
            content_hash: 'hash-invalid-ds-001',
            duplicate_hash: null,
            issue_type_id: 'IT17',
            actionable_flag: 1,
            model_version: 'test',
            prediction_evidence: [],
            data_source: 'r5_dataset',
            is_synthetic: true,
          },
        ]),
        '[]',
      ]),
    ).rejects.toThrow(/feedback_data_source_check/);

    const pgliteAdmin = {
      from: (table: string) => ({
        select: async () => {
          if (table === 'stores') {
            return { data: await q(db, 'select store_code, store_name, region from public.stores'), error: null };
          }
          return { data: [], error: null };
        },
      }),
      rpc: async (fn: string, args: any) => {
        if (fn === 'ingest_batch') {
          const res = await db.query('select public.ingest_batch($1::jsonb, $2::jsonb, $3::jsonb) as out', [
            JSON.stringify(args.p_job),
            JSON.stringify(args.p_feedback),
            JSON.stringify(args.p_incidents),
          ]);
          return { data: (res.rows[0] as any).out, error: null };
        }
        return { data: null, error: { message: `Unsupported rpc ${fn}` } };
      },
    } as any;

    const ops1 = await executeR5LoadStep(pgliteAdmin, ds, { step: 'ops_chunk', offset: 0, chunkSize: 500 });
    expect(ops1).toMatchObject({ ok: true, step: 'ops_chunk', processed: 500 });
    expect((ops1 as any).saved).toBeGreaterThan(0);

    // Repeat identical ops_chunk batch -> must remain strictly idempotent (saved: 0)
    const ops2 = await executeR5LoadStep(pgliteAdmin, ds, { step: 'ops_chunk', offset: 0, chunkSize: 500 });
    expect(ops2).toMatchObject({ ok: true, step: 'ops_chunk', processed: 500, saved: 0, newIncidents: 0 });

    const opsRows = await q(
      db,
      `select count(*)::int as n, min(data_source) as ds from public.feedback where data_source = 'r5_synthetic' and external_id like 'FB-TST-%'`,
    );
    expect(opsRows[0]).toEqual({ n: 500, ds: 'r5_synthetic' });
  }, 60_000);

  it('recovers from mid-import batch failure at committed offset and resumes without restarting or duplicating prior batches', async () => {
    const calls: { step: string; offset: number; chunkSize: number }[] = [];
    let failArchiveAt1000 = true;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { step: string; offset: number; chunkSize: number };
        calls.push(body);
        expect(body.chunkSize).toBe(500);

        if (body.step === 'init') {
          return new Response(
            JSON.stringify({ ok: true, storesUpserted: 60, weeksUpserted: 26, totalFeedbackRows: 1500, totalLabels: 500 }),
            { status: 200 },
          );
        }
        if (body.step === 'r5_chunk' && body.offset === 1000 && failArchiveAt1000) {
          return new Response(
            JSON.stringify({ ok: false, retryable: false, error: 'Injected constraint failure on batch 1000' }),
            { status: 500 },
          );
        }
        if (body.step === 'r5_chunk' || body.step === 'labels_chunk') {
          return new Response(
            JSON.stringify({ ok: true, step: body.step, offset: body.offset, processed: 500, upserted: 500, nextOffset: body.offset + 500 }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ ok: true, step: 'ops_chunk', offset: body.offset, processed: 500, saved: 250, newIncidents: 2, newSignals: 1, nextOffset: body.offset + 500 }),
          { status: 200 },
        );
      }),
    );

    render(<IngestionClient canIngest={true} />);

    // Trigger load and test double-click protection (second immediate click should not fire parallel init)
    const startBtn = screen.getByRole('button', { name: /Load R5 40k dataset/i });
    fireEvent.click(startBtn);
    fireEvent.click(startBtn);

    // Wait for failure notice naming exact failing stage + batch offset
    const errBox = await screen.findByTestId('r5-error');
    expect(errBox.textContent).toContain('Step 1/3 Archive');
    expect(errBox.textContent).toContain('offset 1,000');
    expect(errBox.textContent).toContain('Injected constraint failure on batch 1000');

    // Button must release from loading state into Resume mode, and checkpoint is saved at offset 1000
    const resumeBtn = screen.getByRole('button', { name: /Resume R5 40k dataset/i });
    expect(resumeBtn).not.toBeDisabled();
    const savedCp = JSON.parse(window.localStorage.getItem('rivet.r5_import_checkpoint.v1')!);
    expect(savedCp).toMatchObject({ stage: 'r5_chunk', offset: 1000, archiveCommitted: 1000 });

    // Record calls made so far and clear before resuming
    expect(calls.filter((c) => c.step === 'init')).toHaveLength(1);
    calls.length = 0;
    failArchiveAt1000 = false;

    // Click Resume — must start from r5_chunk offset 1000, NEVER re-running init or offsets 0 / 500!
    fireEvent.click(resumeBtn);

    await waitFor(() => {
      expect(screen.getByTestId('r5-status').textContent).toContain('Import complete');
    });

    expect(calls[0]).toEqual({ step: 'r5_chunk', offset: 1000, chunkSize: 500 });
    expect(calls.some((c) => c.step === 'init')).toBe(false);
    expect(calls.some((c) => c.step === 'r5_chunk' && c.offset < 1000)).toBe(false);
    expect(calls.filter((c) => c.step === 'ops_chunk').map((c) => c.offset)).toEqual([0, 500, 1000]);
    expect(window.localStorage.getItem('rivet.r5_import_checkpoint.v1')).toBeNull();
  });

  it('handles HTTP 429 rate-limit and 503 transient responses with bounded retries without losing progress', async () => {
    let transientCount = 0;
    const offsetsSeen: number[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { step: string; offset: number };
        if (body.step === 'init') {
          return new Response(
            JSON.stringify({ ok: true, storesUpserted: 60, weeksUpserted: 26, totalFeedbackRows: 500, totalLabels: 0 }),
            { status: 200 },
          );
        }
        if (body.step === 'r5_chunk') {
          offsetsSeen.push(body.offset);
          transientCount += 1;
          if (transientCount === 1) {
            return new Response(
              JSON.stringify({ ok: false, retryable: true, retryAfterSec: 0, error: 'Rate limit test' }),
              { status: 429, headers: { 'Retry-After': '0' } },
            );
          }
        }
        return new Response(
          JSON.stringify({ ok: true, step: body.step, offset: body.offset, processed: 500, upserted: 500, saved: 100, newIncidents: 1, nextOffset: 500 }),
          { status: 200 },
        );
      }),
    );

    render(<IngestionClient canIngest={true} />);
    fireEvent.click(screen.getByRole('button', { name: /Load R5 40k dataset/i }));

    await waitFor(
      () => {
        expect(screen.getByTestId('r5-status').textContent).toContain('Import complete');
      },
      { timeout: 6000 },
    );
    expect(offsetsSeen).toEqual([0, 0]);
    expect(screen.queryByTestId('r5-error')).toBeNull();
  });

  it('reconciles exact 39,769 vs 32,394 R5 completeness counts, honest job accounting, and stale-checkpoint UI display', async () => {
    const ds = loadBundledR5Dataset();
    expect(ds.feedback).toHaveLength(39769);
    expect(ds.labels).toHaveLength(3000);
    expect(ds.stores).toHaveLength(60);
    expect(ds.weeks).toHaveLength(26);

    const withRawStore = ds.feedback.filter((f) => Boolean(f.raw_store_id)).length;
    const withInferredStore = ds.feedback.filter((f) => !f.raw_store_id && Boolean(f.inferred_store_code)).length;
    const unassignedNoStore = ds.feedback.filter((f) => !f.raw_store_id && !f.inferred_store_code).length;
    expect(withRawStore).toBe(28770);
    expect(withInferredStore).toBe(3636);
    expect(unassignedNoStore).toBe(7363);

    const storeRefs = ds.stores.map((s) => ({ store_code: s.store_code, store_name: s.store_name, region: s.region }));
    let totalPipelineItems = 0;
    let totalRejected = 0;
    for (let off = 0; off < ds.feedback.length; off += 500) {
      const slice = ds.feedback.slice(off, off + 500);
      const rawRows = slice
        .map((f) => {
          const sc = f.raw_store_id || f.inferred_store_code;
          return sc
            ? { external_id: f.feedback_id, store_code: sc, channel: f.channel, text: f.raw_text, rating: f.rating ?? undefined, timestamp: f.created_at }
            : null;
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (!rawRows.length) continue;
      const res = processFeedback(rawRows, storeRefs, DEFAULT_CONFIG);
      totalPipelineItems += res.items.length;
      totalRejected += res.rejected.length;
    }
    expect(totalRejected).toBe(12);
    expect(totalPipelineItems).toBe(32394);
    expect(unassignedNoStore + totalRejected).toBe(7375);

    // Verify ops_chunk accounts honestly for unassigned/rejected rows in job metadata
    const capturedPayloads: any[] = [];
    const mixedSliceAdmin = {
      from: () => ({ select: async () => ({ data: storeRefs, error: null }) }),
      rpc: async (_fn: string, args: any) => {
        capturedPayloads.push(args.p_job);
        return { data: { job_id: 'j1', saved: args.p_feedback.length, already_present: 0, new_incidents: 0, new_signals: 0 }, error: null };
      },
    } as any;
    const opsMixed = await executeR5LoadStep(mixedSliceAdmin, ds, { step: 'ops_chunk', offset: 0, chunkSize: 500 });
    expect(opsMixed).toMatchObject({ ok: true, step: 'ops_chunk', processed: 500 });
    expect((opsMixed as any).skippedNoStore).toBeGreaterThan(0);
    expect(capturedPayloads[0].records_processed).toBe(500);
    expect(capturedPayloads[0].records_rejected).toBe((opsMixed as any).skippedNoStore + (opsMixed as any).rejectedNormalized);

    // Verify fetchR5DbStatus reads exact head counts
    const fakeCountSb = {
      from: (tbl: string) => ({
        select: () => ({
          eq: async () => ({ count: tbl === 'feedback' ? 32394 : 0, error: null }),
          then: (resolve: (v: any) => void) =>
            resolve({ count: tbl === 'r5_raw_feedback' ? 39769 : tbl === 'r5_training_labels' ? 3000 : 0, error: null }),
        }),
      }),
    } as any;
    const dbStatus = await fetchR5DbStatus(fakeCountSb);
    expect(dbStatus).toEqual({ archiveCount: 39769, labelsCount: 3000, operationalR5Count: 32394 });

    // Stale browser checkpoint (Step 1/3 offset 3500) must NOT be deleted silently, while stale notice + verified DB counts render cleanly
    window.localStorage.setItem(
      'rivet.r5_import_checkpoint.v1',
      JSON.stringify({
        stage: 'r5_chunk',
        offset: 3500,
        totalRows: 39769,
        totalLabels: 3000,
        storesUpserted: 60,
        archiveCommitted: 3500,
        labelsCommitted: 0,
        opsCommitted: 0,
        opsSaved: 0,
        opsIncidents: 0,
      }),
    );
    render(<IngestionClient canIngest={true} dbR5Status={dbStatus} />);
    expect(screen.getByTestId('r5-db-status').textContent).toContain('39,769');
    expect(screen.getByTestId('r5-db-status').textContent).toContain('32,394');
    expect(screen.getByTestId('r5-stale-notice').textContent).toContain('offset 3,500');
    expect(window.localStorage.getItem('rivet.r5_import_checkpoint.v1')).not.toBeNull();
  }, 60_000);
});
