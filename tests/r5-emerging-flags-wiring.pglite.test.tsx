// @vitest-environment jsdom
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { makeDb, q, U } from './helpers/pg';
import { importR5DatasetBatched, parseR5EmergingFlagsCsv } from '@/lib/r5-import';
import {
  executeR5LoadStep,
  fetchR5FlagsCount,
  loadBundledR5Dataset,
  R5LoadRequestSchema,
  resetR5LoaderStateForTest,
} from '@/lib/r5-loader';
import { loadR5EmergingFlags, resolveDefaultBriefWeek } from '@/lib/r5-flags';
import { IngestionClient } from '@/components/IngestionClient';

vi.mock('@/app/ops-actions', () => ({
  previewCsvAction: vi.fn(async () => ({ ok: true })),
  commitCsvAction: vi.fn(async () => ({ ok: true })),
  statusAction: vi.fn(),
}));

const SAMPLE_STORES_CSV = [
  'store_id,store_name,city,state,region,format,size_sqft,avg_weekly_footfall,opened_date',
  'ST-JSCIU,Saffron Hyper Gariahat,Kolkata,West Bengal,East,Saffron Hyper,62000,52000,2018-03-10',
  'ST-NWRDO,Saffron Hyper Kothrud,Pune,Maharashtra,West,Saffron Hyper,74100,62500,2016-04-10',
].join('\n');

const SAMPLE_WEEKS_CSV = [
  'week_index,week_start,week_end,labelled_period',
  '1,2026-03-30,2026-04-05,train',
  '2,2026-04-06,2026-04-12,train',
].join('\n');

const SAMPLE_FEEDBACK_CSV = [
  'feedback_id,channel,created_at,store_id,rating,text',
  'FB-EVID-01,online_review,2026-04-07T09:10:00,ST-JSCIU,1,"Expired curd packet sold from dairy bay"',
  'FB-EVID-02,in_app,2026-04-07T11:20:00,ST-JSCIU,1,"Found fungus on paneer pouch expiry crossed"',
  'FB-EVID-03,call_centre_ticket,2026-04-08T13:05:00,ST-JSCIU,1,"Dairy items expired still kept on shelf"',
  'FB-WEST-01,staff_shift_note,2026-04-08T14:00:00,ST-NWRDO,2,"Chiller unit warm near ice cream section"',
  'FB-WEST-02,in_app,2026-04-09T15:30:00,ST-NWRDO,1,"Ice cream melted freezer temperature high"',
].join('\n');

const SAMPLE_FLAGS_CSV = [
  'as_of_week_start,store_id,issue_type_id,confidence,evidence_feedback_ids',
  '2026-04-06,ST-JSCIU,IT16,0.812,FB-EVID-01;FB-EVID-02;FB-EVID-03',
  '2026-04-06,ST-NWRDO,IT17,0.745,FB-WEST-01;FB-WEST-02',
].join('\n');

describe('P0-1 — Wire R5 Emerging Flags End-to-End', () => {
  const tempDirs: string[] = [];

  beforeEach(() => {
    resetR5LoaderStateForTest();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
    while (tempDirs.length) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses submission/R5_emerging_flags.csv safely and validates evidence & taxonomy constraints', () => {
    const ds = loadBundledR5Dataset();
    expect(ds.flags).toBeDefined();
    expect(ds.flags!.length).toBe(75);
    for (const fl of ds.flags!) {
      expect(fl.issue_type_id).toMatch(/^IT\d{2}$/);
      expect(fl.evidence_feedback_ids.length).toBeGreaterThanOrEqual(2);
      expect(fl.confidence).toBeGreaterThanOrEqual(0);
      expect(fl.confidence).toBeLessThanOrEqual(1);
    }

    // Rejects NI non-issue flags and <2 evidence IDs
    expect(() =>
      parseR5EmergingFlagsCsv(
        'as_of_week_start,store_id,issue_type_id,confidence,evidence_feedback_ids\n2026-04-06,ST-JSCIU,NI01,0.8,FB-1;FB-2',
      ),
    ).toThrow();
    expect(() =>
      parseR5EmergingFlagsCsv(
        'as_of_week_start,store_id,issue_type_id,confidence,evidence_feedback_ids\n2026-04-06,ST-JSCIU,IT16,0.8,FB-ONLY-ONE',
      ),
    ).toThrow(/at least 2 distinct evidence/);

    // Falls back cleanly to causal detector when submission/R5_emerging_flags.csv is absent
    const tmp = mkdtempSync(path.join(tmpdir(), 'rivet-flags-fb-'));
    tempDirs.push(tmp);
    mkdirSync(path.join(tmp, 'data'), { recursive: true });
    writeFileSync(path.join(tmp, 'data', 'store_master.csv'), SAMPLE_STORES_CSV, 'utf8');
    writeFileSync(path.join(tmp, 'data', 'week_calendar.csv'), SAMPLE_WEEKS_CSV, 'utf8');
    writeFileSync(path.join(tmp, 'data', 'feedback.csv'), SAMPLE_FEEDBACK_CSV, 'utf8');

    resetR5LoaderStateForTest();
    const fallbackDs = loadBundledR5Dataset(tmp);
    expect(Array.isArray(fallbackDs.flags)).toBe(true);
    expect(fallbackDs.flags!.length).toBeGreaterThanOrEqual(1);
    expect(fallbackDs.flags![0].evidence_feedback_ids.length).toBeGreaterThanOrEqual(2);
  });

  it('persists R5 emerging flags idempotently via flags_chunk & r5_upsert_flags and enforces store RLS', async () => {
    expect(R5LoadRequestSchema.safeParse({ step: 'flags_chunk', offset: 0, chunkSize: 500 }).success).toBe(true);

    const tmp = mkdtempSync(path.join(tmpdir(), 'rivet-flags-sub-'));
    tempDirs.push(tmp);
    mkdirSync(path.join(tmp, 'data'), { recursive: true });
    mkdirSync(path.join(tmp, 'submission'), { recursive: true });
    writeFileSync(path.join(tmp, 'data', 'store_master.csv'), SAMPLE_STORES_CSV, 'utf8');
    writeFileSync(path.join(tmp, 'data', 'week_calendar.csv'), SAMPLE_WEEKS_CSV, 'utf8');
    writeFileSync(path.join(tmp, 'data', 'feedback.csv'), SAMPLE_FEEDBACK_CSV, 'utf8');
    writeFileSync(path.join(tmp, 'submission', 'R5_emerging_flags.csv'), SAMPLE_FLAGS_CSV, 'utf8');

    resetR5LoaderStateForTest();
    const ds = loadBundledR5Dataset(tmp);
    expect(ds.flags).toHaveLength(2);

    const { db } = await makeDb({ seed: false });
    const pgliteAdmin = {
      rpc: async (fn: string, args: Record<string, unknown>) => {
        const res = await db.query(`select public.${fn}($1::jsonb) as out`, [JSON.stringify(args.p_rows)]);
        return { data: (res.rows[0] as { out: unknown }).out, error: null };
      },
      from: (table: string) => ({
        select: () => {
          const buildQuery = (filters: { eqCol?: string; eqVal?: string; orderCols: string[]; lim?: number }) => {
            const run = async () => {
              if (table === 'r5_emerging_flags') {
                const where = filters.eqCol ? `where f.${filters.eqCol} = $1` : '';
                const params = filters.eqCol ? [filters.eqVal] : [];
                const rows = await q(
                  db,
                  `select f.id, f.as_of_week_start::text as as_of_week_start, f.store_code, f.issue_type_id,
                          f.confidence::float8 as confidence, f.z_score::float8 as z_score, f.footfall_rate::float8 as footfall_rate,
                          f.evidence_feedback_ids, f.model_version,
                          json_build_object('store_name', s.store_name, 'region', s.region) as stores
                   from public.r5_emerging_flags f
                   join public.stores s on s.id = f.store_id
                   ${where}
                   order by f.as_of_week_start desc, f.confidence desc`,
                  params,
                );
                return { data: rows, error: null, count: rows.length };
              }
              if (table === 'r5_week_calendar') {
                const rows = await q(db, `select week_start::text as week_start from public.r5_week_calendar order by week_start desc limit 1`);
                return { data: rows, error: null };
              }
              return { data: [], error: null, count: 0 };
            };
            const qObj: any = {
              eq: (col: string, val: string) => buildQuery({ ...filters, eqCol: col, eqVal: val }),
              order: () => qObj,
              limit: () => qObj,
              then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) => run().then(resolve, reject),
            };
            return qObj;
          };
          return buildQuery({ orderCols: [] });
        },
      }),
    } as any;

    // Step 1: init creates stores + weeks and reports totalFlags
    const initRes = await executeR5LoadStep(pgliteAdmin, ds, { step: 'init', offset: 0, chunkSize: 500 });
    expect(initRes).toMatchObject({ ok: true, step: 'init', storesUpserted: 2, weeksUpserted: 2, totalFlags: 2 });

    // Step 2: flags_chunk persists flags idempotently via r5_upsert_flags
    const flagRes1 = await executeR5LoadStep(pgliteAdmin, ds, { step: 'flags_chunk', offset: 0, chunkSize: 500 });
    expect(flagRes1).toMatchObject({ ok: true, step: 'flags_chunk', processed: 2, upserted: 2, nextOffset: 2 });

    // Re-running must remain strictly idempotent
    const flagRes2 = await executeR5LoadStep(pgliteAdmin, ds, { step: 'flags_chunk', offset: 0, chunkSize: 500 });
    expect(flagRes2).toMatchObject({ ok: true, step: 'flags_chunk', processed: 2, upserted: 2 });

    const countRows = await q(db, 'select count(*)::int as n from public.r5_emerging_flags');
    expect(countRows[0].n).toBe(2);
    expect(await fetchR5FlagsCount(pgliteAdmin)).toBe(2);

    // Also test importR5DatasetBatched directly with flags
    const summary = await importR5DatasetBatched(
      pgliteAdmin,
      { stores: ds.stores, weeks: ds.weeks, feedback: ds.feedback, labels: ds.labels, flags: ds.flags },
      500,
    );
    expect(summary.flagsUpserted).toBe(2);
    const countAfterBatch = await q(db, 'select count(*)::int as n from public.r5_emerging_flags');
    expect(countAfterBatch[0].n).toBe(2);

    // Enforce RLS: store_ops scoped to ST-JSCIU must only read ST-JSCIU's emerging flag
    const gariahatId = (await q(db, `select id from public.stores where store_code = 'ST-JSCIU'`))[0].id;
    await db.query(`update public.users set store_id = $1 where id = $2`, [gariahatId, U.storeops]);

    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${U.storeops}', false);`);
    const opsFlags = await q(db, 'select store_code, issue_type_id from public.r5_emerging_flags order by store_code');
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    expect(opsFlags).toEqual([{ store_code: 'ST-JSCIU', issue_type_id: 'IT16' }]);

    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${U.viewer}', false);`);
    const viewerFlags = await q(db, 'select id from public.r5_emerging_flags');
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    expect(viewerFlags).toHaveLength(0);

    // Query helper reads region-scoped flags and resolves default brief week cleanly
    const defaultWeek = await resolveDefaultBriefWeek(pgliteAdmin);
    expect(defaultWeek).toBe('2026-04-06');
    const eastFlags = await loadR5EmergingFlags(pgliteAdmin, { weekStart: defaultWeek, region: 'East' });
    expect(eastFlags).toHaveLength(1);
    expect(eastFlags[0]).toMatchObject({
      store_code: 'ST-JSCIU',
      store_name: 'Saffron Hyper Gariahat',
      region: 'East',
      issue_type_id: 'IT16',
    });
  }, 60_000);

  it('executes flags_chunk after ops_chunk in IngestionClient when totalFlags > 0 and renders dbR5FlagsCount', async () => {
    const stepsCalled: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { step: string; offset: number };
        stepsCalled.push(body.step);
        if (body.step === 'init') {
          return new Response(
            JSON.stringify({
              ok: true,
              storesUpserted: 2,
              weeksUpserted: 2,
              totalFeedbackRows: 500,
              totalLabels: 0,
              totalFlags: 2,
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            ok: true,
            step: body.step,
            offset: body.offset,
            processed: body.step === 'flags_chunk' ? 2 : 500,
            upserted: body.step === 'flags_chunk' ? 2 : 500,
            saved: body.step === 'ops_chunk' ? 400 : 0,
            newIncidents: body.step === 'ops_chunk' ? 2 : 0,
            nextOffset: body.offset + (body.step === 'flags_chunk' ? 2 : 500),
          }),
          { status: 200 },
        );
      }),
    );

    render(
      <IngestionClient
        canIngest={true}
        dbR5Status={{ archiveCount: 39769, labelsCount: 3000, operationalR5Count: 32394 }}
        dbR5FlagsCount={75}
      />,
    );
    expect(screen.getByTestId('r5-db-status').textContent).toContain('75');

    fireEvent.click(screen.getByRole('button', { name: /Load R5 40k dataset/i }));
    await waitFor(() => {
      expect(screen.getByTestId('r5-status').textContent).toContain('Import complete');
    });
    expect(stepsCalled).toEqual(['init', 'r5_chunk', 'ops_chunk', 'flags_chunk']);
    expect(screen.getByTestId('r5-status').textContent).toContain('2 emerging flags');
  });

  it('renders persisted R5 emerging flags inside SignalWatch (/signals) cleanly', async () => {
    vi.resetModules();
    vi.doMock('@/lib/supabase/server', () => ({
      serverClient: vi.fn(async () => ({})),
    }));
    vi.doMock('@/lib/permissions', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/permissions')>();
      return {
        ...actual,
        currentUser: vi.fn(async () => ({ id: 'u-admin', name: 'Admin', role: 'admin' })),
      };
    });
    vi.doMock('@/lib/dashboard', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/dashboard')>();
      return {
        ...actual,
        loadIncidents: vi.fn(async () => []),
        loadStores: vi.fn(async () => [
          {
            id: 's-1',
            store_code: 'ST-JSCIU',
            store_name: 'Saffron Hyper Gariahat',
            region: 'East',
            city: 'Kolkata',
            company_id: 'c-1',
          },
        ]),
      };
    });
    vi.doMock('@/lib/signals', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/signals')>();
      return { ...actual, loadEvidence: vi.fn(async () => ({})) };
    });
    vi.doMock('@/lib/r5-flags', async (importOriginal) => {
      const actual = await importOriginal<typeof import('@/lib/r5-flags')>();
      return {
        ...actual,
        loadR5EmergingFlags: vi.fn(async () => [
          {
            id: 'flag-1',
            as_of_week_start: '2026-04-06',
            store_code: 'ST-JSCIU',
            store_name: 'Saffron Hyper Gariahat',
            region: 'East',
            issue_type_id: 'IT16',
            confidence: 0.812,
            z_score: 4.2,
            footfall_rate: 1.5,
            evidence_feedback_ids: ['FB-EVID-01', 'FB-EVID-02'],
            model_version: 'rivet-r5-detector-v1',
          },
        ]),
      };
    });

    const { default: SignalWatch } = await import('@/app/(app)/signals/page');
    const ui = await SignalWatch({ searchParams: Promise.resolve({}) });
    render(ui);

    const panel = screen.getByTestId('r5-emerging-flags');
    expect(panel.textContent).toContain('IT16');
    expect(panel.textContent).toContain('ST-JSCIU');
    expect(panel.textContent).toContain('FB-EVID-01');
    expect(panel.textContent).toContain('FB-EVID-02');
    expect(panel.textContent).toContain('81%');
    vi.doUnmock('@/lib/r5-flags');
    vi.doUnmock('@/lib/supabase/server');
    vi.doUnmock('@/lib/permissions');
    vi.doUnmock('@/lib/dashboard');
    vi.doUnmock('@/lib/signals');
  });
});
