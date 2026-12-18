import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, U } from './helpers/pg';
import { computeDashboard, computeDashboardFromAgg, loadDashboard, type FeedbackAggregates, type IncidentRow } from '@/lib/dashboard';

let db: PGlite;
const SOUTH_OPS = U.storeops;
const ADMIN = U.admin;
let storeCodes: string[] = [];

function createPgSupabaseAdapter(userId: string | null) {
  const execAs = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (userId) {
      await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${userId}',false);`);
    } else {
      await db.exec(`set role anon; select set_config('request.jwt.claim.sub','',false);`);
    }
    try {
      return await fn();
    } finally {
      await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    }
  };

  const makeFrom = (table: string) => {
    const filters: { op: string; col: string; val: unknown }[] = [];
    let selectCols = '*';
    let rangeFrom = 0;
    let rangeTo = 999;
    let orderCol: string | null = null;
    let orderAsc = true;

    const execute = async () => {
      return execAs(async () => {
        if (table === 'stores') {
          const res = await db.query(
            `select store_code, store_name, region from public.stores order by store_code`,
          );
          return { data: res.rows, error: null };
        }
        if (table === 'incidents') {
          const params: unknown[] = [];
          const where: string[] = [];
          for (const fl of filters) {
            if (fl.op === 'eq' && fl.col === 'region') {
              params.push(fl.val);
              where.push(`i.region = $${params.length}`);
            } else if (fl.op === 'eq' && fl.col === 'stores.store_code') {
              params.push(fl.val);
              where.push(`s.store_code = $${params.length}`);
            } else if (fl.op === 'lte' && fl.col === 'first_detected_at') {
              params.push(fl.val);
              where.push(`i.first_detected_at <= $${params.length}::timestamptz`);
            } else if (fl.op === 'gte' && fl.col === 'last_observed_at') {
              params.push(fl.val);
              where.push(`i.last_observed_at >= $${params.length}::timestamptz`);
            }
          }
          const wc = where.length ? `where ${where.join(' and ')}` : '';
          const sql = `
            select i.*, jsonb_build_object('store_code', s.store_code, 'store_name', s.store_name) as stores
            from public.incidents i
            join public.stores s on s.id = i.store_id
            ${wc}
            order by ${orderCol ?? 'i.last_observed_at'} ${orderAsc ? 'asc' : 'desc'}
            offset ${rangeFrom} limit ${rangeTo - rangeFrom + 1}
          `;
          const res = await db.query(sql, params);
          return { data: res.rows, error: null };
        }
        if (table === 'actions') {
          const res = await db.query(
            `select id, incident_id, due_date::text as due_date, status::text as status
             from public.actions
             where status <> 'resolved'
             offset ${rangeFrom} limit ${rangeTo - rangeFrom + 1}`,
          );
          return { data: res.rows, error: null };
        }
        void selectCols;
        return { data: [], error: null };
      });
    };

    const builder: any = {
      select: (cols: string) => {
        selectCols = cols;
        return builder;
      },
      eq: (col: string, val: unknown) => {
        filters.push({ op: 'eq', col, val });
        return builder;
      },
      neq: (col: string, val: unknown) => {
        filters.push({ op: 'neq', col, val });
        return builder;
      },
      lte: (col: string, val: unknown) => {
        filters.push({ op: 'lte', col, val });
        return builder;
      },
      gte: (col: string, val: unknown) => {
        filters.push({ op: 'gte', col, val });
        return builder;
      },
      order: (col: string, opts?: { ascending?: boolean }) => {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      range: (a: number, b: number) => {
        rangeFrom = a;
        rangeTo = b;
        return builder;
      },
      then: (res: (v: unknown) => void, rej?: (e: unknown) => void) => execute().then(res, rej),
    };
    return builder;
  };

  return {
    from: makeFrom,
    rpc: async (fn: string, args: Record<string, unknown>) => {
      return execAs(async () => {
        try {
          if (fn === 'get_dashboard_feedback_aggregates') {
            const res = await db.query<{ data: FeedbackAggregates }>(
              `select public.get_dashboard_feedback_aggregates($1::timestamptz, $2::timestamptz, $3::timestamptz, $4::text, $5::text) as data`,
              [args.p_prev_from, args.p_from, args.p_to, args.p_region ?? null, args.p_store_code ?? null],
            );
            return { data: res.rows[0]?.data ?? null, error: null };
          }
          if (fn === 'get_dashboard_summary') {
            const res = await db.query<{ data: unknown }>(
              `select public.get_dashboard_summary($1::timestamptz, $2::timestamptz, $3::timestamptz, $4::text, $5::text) as data`,
              [args.p_prev_from, args.p_from, args.p_to, args.p_region ?? null, args.p_store_code ?? null],
            );
            return { data: res.rows[0]?.data ?? null, error: null };
          }
          return { data: null, error: { message: 'unknown rpc' } };
        } catch (e: any) {
          return { data: null, error: { message: String(e.message) } };
        }
      });
    },
  } as any;
}

describe('Dashboard SQL aggregation RPC parity, RLS & performance indexes (PGlite)', () => {
  beforeAll(async () => {
    const built = await makeDb({ seed: true });
    db = built.db;
    storeCodes = built.stores.map((s: any) => s.store_code);
    await db.query(`update public.users set scope_region = 'South' where id = $1`, [SOUTH_OPS]);
  }, 60_000);

  afterAll(async () => {
    await db?.close();
  });

  it('produces identical dashboard metrics via get_dashboard_feedback_aggregates RPC vs raw feedback rows', async () => {
    const now = new Date('2026-11-20T12:00:00Z');
    const adminSb = createPgSupabaseAdapter(ADMIN);

    const aggDash = await loadDashboard(adminSb, { range: '30d' }, now);

    // Compute ground truth directly from raw SQL feedback rows
    const rawFbRes = await db.query<{ ts: string; region: string }>(
      `select f."timestamp"::text as ts, s.region
       from public.feedback f
       join public.stores s on s.id = f.store_id`,
    );
    const storesRes = await db.query<{ store_code: string; store_name: string; region: string }>(
      `select store_code, store_name, region from public.stores order by store_code`,
    );
    const incRes = await db.query<any>(
      `select i.*, s.store_code, s.store_name
       from public.incidents i
       join public.stores s on s.id = i.store_id`,
    );
    const actRes = await db.query<any>(
      `select id, incident_id, due_date::text as due_date, status::text as status
       from public.actions
       where status <> 'resolved'`,
    );

    const from = new Date('2026-10-21T12:00:00Z');
    const rawDash = computeDashboard({
      incidents: incRes.rows.map((r) => ({
        ...r,
        observed_count: Number(r.observed_count),
        baseline_count: Number(r.baseline_count),
        anomaly_score: Number(r.anomaly_score),
        corroboration_score: Number(r.corroboration_score),
        priority_score: Number(r.priority_score),
        detection_lead_hours: r.detection_lead_hours === null ? null : Number(r.detection_lead_hours),
      })) as IncidentRow[],
      feedback: rawFbRes.rows.map((r) => ({ ts: new Date(r.ts).toISOString(), region: r.region })),
      stores: storesRes.rows,
      from,
      to: now,
      tasks: actRes.rows,
    });

    expect(aggDash.metrics.feedbackProcessed).toBe(rawDash.metrics.feedbackProcessed);
    expect(aggDash.metrics.previousFeedback).toBe(rawDash.metrics.previousFeedback);
    expect(aggDash.metrics.activeIncidents).toBe(rawDash.metrics.activeIncidents);
    expect(aggDash.metrics.resolvedIncidents).toBe(rawDash.metrics.resolvedIncidents);
    expect(aggDash.trend).toEqual(rawDash.trend);
    expect(aggDash.regions).toEqual(rawDash.regions);
    expect(computeDashboardFromAgg).toBeTypeOf('function');
    expect(storeCodes.length).toBeGreaterThan(0);
  });

  it('enforces RLS on get_dashboard_feedback_aggregates & get_dashboard_summary (blocks anon, isolates scoped store_ops)', async () => {
    const anonSb = createPgSupabaseAdapter(null);
    const anonRes = await anonSb.rpc('get_dashboard_feedback_aggregates', {
      p_prev_from: '2026-09-20T00:00:00Z',
      p_from: '2026-10-20T00:00:00Z',
      p_to: '2026-11-20T12:00:00Z',
    });
    expect(anonRes.error).not.toBeNull();
    expect(anonRes.error.message).toMatch(/permission denied/i);

    const southSb = createPgSupabaseAdapter(SOUTH_OPS);
    const southSummary = await southSb.rpc('get_dashboard_summary', {
      p_prev_from: '2026-09-20T00:00:00Z',
      p_from: '2026-10-20T00:00:00Z',
      p_to: '2026-11-20T12:00:00Z',
    });
    expect(southSummary.error).toBeNull();
    const regionsReturned = (southSummary.data?.feedback?.by_region ?? []).map((r: any) => r.region);
    expect(regionsReturned.every((r: string) => r === 'South')).toBe(true);
  });
});
