import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q } from './helpers/pg';
import {
  CUSTOMER_STAGE_LABELS,
  INVALID_TRACKING_MSG,
  formatPublicHandlerDisplay,
  generateTrackingCode,
  isValidTrackingCode,
  lookupPublicTrackingByCode,
  mapToCustomerStage,
  normalizeTrackingCode,
  postCustomerTrackingQuery,
} from '@/lib/customer-tracking';
import { loadIncidentTrackingThread, postStaffTrackingMessage } from '@/lib/customer-tracking-staff';
import { submitCustomerFeedback } from '@/lib/portal-feedback';
import { guard } from '@/lib/route-guard';
import { processFeedback, toBatchPayload } from '@/pipeline';

const ADMIN_ID = '91000000-0000-4000-a000-000000000001';
const MGR_ID = '91000000-0000-4000-a000-000000000002';
const OPS_ID = '91000000-0000-4000-a000-000000000003';
const OTHER_COMP_MGR = '91000000-0000-4000-a000-000000000004';
const CUST_ID = '91000000-0000-4000-a000-000000000005';

let db: PGlite;
let compAId = '';
let compBId = '';
let storeAId = '';
let storeBId = '';

function makePgAdapter(pg: PGlite) {
  function applyFilters(rows: any[], filters: ((r: any) => boolean)[]) {
    return rows.filter((r) => filters.every((f) => f(r)));
  }

  return {
    from(table: string) {
      const filters: ((r: any) => boolean)[] = [];
      let orderCol: string | null = null;
      let orderAsc = true;
      let limitVal = 1000;

      const buildSelect = (cols?: string) => {
        const execSelect = async () => {
          const raw = await q(pg, `select * from public.${table}`);
          const enriched = await Promise.all(
            raw.map(async (row) => {
              const out = { ...row };
              if (table === 'customer_submissions' || table === 'feedback') {
                if (row.store_id) {
                  const st = (await q(pg, 'select id,company_id,store_code,store_name,city,region from public.stores where id=$1', [row.store_id]))[0];
                  out.stores = st ?? null;
                }
              }
              return out;
            }),
          );
          let out = applyFilters(enriched, filters);
          if (orderCol) {
            out = [...out].sort((a, b) =>
              orderAsc
                ? String(a[orderCol!] ?? '').localeCompare(String(b[orderCol!] ?? ''))
                : String(b[orderCol!] ?? '').localeCompare(String(a[orderCol!] ?? '')),
            );
          }
          if (cols && !cols.includes('*') && !cols.includes('stores')) {
            // Keep selected shape intact
          }
          return out.slice(0, limitVal);
        };

        const chain: any = {
          eq(col: string, val: unknown) {
            filters.push((r) => r[col] === val);
            return chain;
          },
          neq(col: string, val: unknown) {
            filters.push((r) => r[col] !== val);
            return chain;
          },
          in(col: string, vals: unknown[]) {
            filters.push((r) => vals.includes(r[col]));
            return chain;
          },
          is(col: string, val: unknown) {
            filters.push((r) => (val === null ? r[col] == null : r[col] === val));
            return chain;
          },
          gte(col: string, val: unknown) {
            filters.push((r) => String(r[col] ?? '') >= String(val));
            return chain;
          },
          or(expr: string) {
            const parts = expr.split(',').map((p) => {
              const [col, op, ...rest] = p.split('.');
              return { col, op, val: rest.join('.') };
            });
            filters.push((r) => parts.some((p) => p.op === 'eq' && String(r[p.col] ?? '') === p.val));
            return chain;
          },
          order(col: string, opts?: { ascending?: boolean }) {
            orderCol = col;
            orderAsc = opts?.ascending !== false;
            return chain;
          },
          limit(n: number) {
            limitVal = n;
            return chain;
          },
          async maybeSingle() {
            const rows = await execSelect();
            return { data: rows[0] ?? null, error: null };
          },
          async single() {
            const rows = await execSelect();
            return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'Row not found' } };
          },
          then(resolve: (v: any) => void, reject?: (e: any) => void) {
            return execSelect().then((data) => resolve({ data, error: null }), reject);
          },
        };
        return chain;
      };

      const builder: any = {
        select(cols?: string) {
          return buildSelect(cols);
        },
        insert(payload: Record<string, unknown> | Record<string, unknown>[]) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const runInsert = async () => {
            const inserted: any[] = [];
            for (const row of rows) {
              const keys = Object.keys(row).filter((k) => row[k] !== undefined);
              const vals = keys.map((k) => {
                const v = row[k];
                if (typeof v === 'object' && v !== null && !(v instanceof Date) && !Array.isArray(v)) {
                  return JSON.stringify(v);
                }
                return v;
              });
              const res = await q(
                pg,
                `insert into public.${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, idx) => `$${idx + 1}`).join(',')}) returning *`,
                vals,
              );
              if (res[0]) inserted.push(res[0]);
            }
            return inserted;
          };
          return {
            select() {
              return {
                async single() {
                  const res = await runInsert();
                  return { data: res[0] ?? null, error: null };
                },
                async maybeSingle() {
                  const res = await runInsert();
                  return { data: res[0] ?? null, error: null };
                },
                then(resolve: (v: any) => void, reject?: (e: any) => void) {
                  return runInsert().then((data) => resolve({ data, error: null }), reject);
                },
              };
            },
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runInsert().then((data) => resolve({ data, error: null }), reject);
            },
          };
        },
        upsert(payload: Record<string, unknown> | Record<string, unknown>[], opts?: { onConflict?: string }) {
          const rows = Array.isArray(payload) ? payload : [payload];
          const conflictCol = opts?.onConflict ?? 'id';
          const runUpsert = async () => {
            for (const row of rows) {
              const keys = Object.keys(row).filter((k) => row[k] !== undefined);
              const vals = keys.map((k) => row[k]);
              const updateSet = keys
                .filter((k) => k !== conflictCol)
                .map((k) => `"${k}" = excluded."${k}"`)
                .join(', ');
              await q(
                pg,
                `insert into public.${table}(${keys.map((k) => `"${k}"`).join(',')}) values (${keys.map((_, i) => `$${i + 1}`).join(',')}) on conflict (${conflictCol}) do ${updateSet ? `update set ${updateSet}` : 'nothing'}`,
                vals,
              );
            }
            return { data: null, error: null };
          };
          return {
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runUpsert().then(resolve, reject);
            },
          };
        },
        update(patch: Record<string, unknown>) {
          const uFilters: ((r: any) => boolean)[] = [];
          const runUpdate = async () => {
            const all = await q(pg, `select * from public.${table}`);
            const matching = all.filter((r) => uFilters.every((f) => f(r)));
            const keys = Object.keys(patch).filter((k) => patch[k] !== undefined);
            for (const row of matching) {
              const vals = keys.map((k) => patch[k]);
              vals.push(row.id);
              await q(
                pg,
                `update public.${table} set ${keys.map((k, idx) => `"${k}" = $${idx + 1}`).join(', ')} where id = $${keys.length + 1}`,
                vals,
              );
            }
            return { data: matching, error: null };
          };
          const chain: any = {
            eq(col: string, val: unknown) {
              uFilters.push((r) => r[col] === val);
              return chain;
            },
            is(col: string, val: unknown) {
              uFilters.push((r) => (val === null ? r[col] == null : r[col] === val));
              return chain;
            },
            then(resolve: (v: any) => void, reject?: (e: any) => void) {
              return runUpdate().then(resolve, reject);
            },
          };
          return chain;
        },
      };
      return builder;
    },
  } as any;
}

describe('Release 10 — CSPRNG Tracking IDs, Zero-Login Public Lookup & Two-Way Messaging', () => {
  beforeAll(async () => {
    const setup = await makeDb({ seed: false });
    db = setup.db;

    compAId = (
      await q(
        db,
        `insert into public.companies(name, company_code) values ('Alpha Mart', 'ALPHA') returning id`,
      )
    )[0].id;
    compBId = (
      await q(
        db,
        `insert into public.companies(name, company_code) values ('Beta Retail', 'BETA') returning id`,
      )
    )[0].id;

    storeAId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'ST-A01', 'Alpha Mart Indiranagar', 'South', 'Bengaluru') returning id`,
        [compAId],
      )
    )[0].id;
    storeBId = (
      await q(
        db,
        `insert into public.stores(company_id, store_code, store_name, region, city) values ($1, 'ST-B01', 'Beta Retail Mumbai', 'West', 'Mumbai') returning id`,
        [compBId],
      )
    )[0].id;

    for (const [id, email, name, role, comp, store, type] of [
      [ADMIN_ID, 'admin-a@rivet.test', 'Asha Admin', 'admin', compAId, null, 'staff'],
      [MGR_ID, 'mgr-a@rivet.test', 'Manoj Manager', 'manager', compAId, storeAId, 'staff'],
      [OPS_ID, 'ops-a@rivet.test', 'Omkar Specialist', 'store_ops', compAId, storeAId, 'staff'],
      [OTHER_COMP_MGR, 'mgr-b@rivet.test', 'Bharat Beta', 'manager', compBId, storeBId, 'staff'],
      [CUST_ID, 'cust-a@rivet.test', 'Kavya Customer', 'viewer', null, null, 'customer'],
    ] as const) {
      await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, email]);
      await db.query(
        `update public.users set name=$1, role=$2, company_id=$3, store_id=$4, account_type=$5, account_status='approved', email_verified=true, is_active=true where id=$6`,
        [name, role, comp, store, type, id],
      );
    }
  }, 60_000);

  it('generates cryptographically random RVT-XXXX-XXXX tracking IDs with 100% uniqueness and zero PII', () => {
    const generated = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const code = generateTrackingCode();
      expect(isValidTrackingCode(code, true)).toBe(true);
      expect(code).toMatch(/^RVT-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
      generated.add(code);
    }
    expect(generated.size).toBe(200);
    expect(normalizeTrackingCode(' rvt-7k2m-9p4x ')).toBe('RVT-7K2M-9P4X');
  });

  it('allows public access to /portal/track and /api/portal/track without authentication', () => {
    expect(guard({ pathname: '/portal/track', authed: false, configured: true })).toEqual({ action: 'allow' });
    expect(guard({ pathname: '/api/portal/track', authed: false, configured: true })).toEqual({ action: 'allow' });
    expect(guard({ pathname: '/api/portal/track/message', authed: false, configured: true })).toEqual({ action: 'allow' });
  });

  it('maps internal states accurately into the 6 customer-friendly stages & sanitizes handler privacy', () => {
    expect(mapToCustomerStage({ hasOwner: false }).label).toBe(CUSTOMER_STAGE_LABELS.received);
    expect(mapToCustomerStage({ incidentStatus: 'investigating', hasOwner: false }).label).toBe(
      CUSTOMER_STAGE_LABELS.investigating,
    );
    expect(mapToCustomerStage({ incidentStatus: 'acknowledged', hasOwner: true }).label).toBe(
      CUSTOMER_STAGE_LABELS.assigned,
    );
    expect(mapToCustomerStage({ incidentStatus: 'investigating', hasOwner: true, actionStatuses: ['in_progress'] }).label).toBe(
      CUSTOMER_STAGE_LABELS.action_in_progress,
    );
    expect(mapToCustomerStage({ incidentStatus: 'resolved', verificationStatus: 'awaiting_verification', hasOwner: true }).label).toBe(
      CUSTOMER_STAGE_LABELS.resolved,
    );
    expect(mapToCustomerStage({ incidentStatus: 'resolved', verificationStatus: 'approved', hasOwner: true }).label).toBe(
      CUSTOMER_STAGE_LABELS.closed,
    );

    expect(
      formatPublicHandlerDisplay({
        department: 'Supply Chain',
        handlerName: 'Omkar Specialist',
        handlerRole: 'store_ops',
        hasAssignedHandler: true,
        publicHandlerNames: false,
      }).assignedHandlerLabel,
    ).toBe('Store Inventory & Supply Team');

    expect(
      formatPublicHandlerDisplay({
        department: 'Supply Chain',
        handlerName: 'Omkar Specialist',
        handlerRole: 'store_ops',
        hasAssignedHandler: true,
        publicHandlerNames: true,
      }).assignedHandlerLabel,
    ).toBe('Omkar · Store Specialist (Store Inventory & Supply Team)');
  });

  it('runs complete portal feedback -> CSPRNG tracking lookup -> two-way public/internal messaging -> RLS protection', async () => {
    const pgAdmin = makePgAdapter(db);

    const stores = await q(db, 'select id, store_code, store_name, region, city from public.stores where id = $1', [storeAId]);
    const submissionOutcome = await submitCustomerFeedback(
      pgAdmin,
      {
        id: CUST_ID,
        name: 'Kavya Customer',
        email: 'kavya.private@example.com',
        city: 'Bengaluru',
        phoneE164: '+919988776655',
      },
      {
        storeId: storeAId,
        text: 'Freezer section in Indiranagar dairy aisle is warm and leaking water. Call me at +919988776655 or kavya.private@example.com.',
        rating: 1,
        contactInfo: 'Call 9988776655 after 5pm',
        idempotencyKey: 'r10-portal-test-001',
      },
      {
        processSubmission: async (subId) => {
          const processed = processFeedback(
            [
              {
                external_id: `portal:${subId}`,
                store_code: 'ST-A01',
                channel: 'app_feedback',
                text: 'Freezer section in Indiranagar dairy aisle is warm and leaking water.',
                rating: 1,
                timestamp: new Date().toISOString(),
              },
            ],
            stores,
          );
          const batch = toBatchPayload(processed, {
            file_name: 'portal-test',
            source: 'customer_portal',
            is_demo: false,
            data_source: 'portal',
            is_synthetic: false,
          });
          await db.query('select public.ingest_batch($1::jsonb,$2::jsonb,$3::jsonb)', [
            JSON.stringify(batch.job),
            JSON.stringify(batch.feedback),
            JSON.stringify(batch.incidents),
          ]);
          const fb = (await q(db, `select id from public.feedback where external_id=$1`, [`portal:${subId}`]))[0];
          const cs = (await q(db, `select tracking_code from public.customer_submissions where id=$1`, [subId]))[0];
          await q(db, `update public.feedback set tracking_code=$1, company_id=$2 where id=$3`, [cs.tracking_code, compAId, fb.id]);
          await q(db, `update public.customer_submissions set feedback_id=$1, processing_status='processed' where id=$2`, [
            fb.id,
            subId,
          ]);
          // Link feedback directly to a P1 incident owned by OPS_ID
          const inc = (
            await q(
              db,
              `insert into public.incidents(store_id, region, title, category, severity, department, priority, priority_score, priority_reason, status, observed_count, baseline_count, anomaly_score, corroboration_score, confidence, first_detected_at, last_observed_at, assigned_to, dedupe_key)
               values ($1, 'South', 'Cold chain leak — Alpha Mart', 'refrigeration', 'critical', 'Supply Chain', 'P1', 90, 'Safety floor triggered', 'investigating', 3, 0.5, 4.2, 0.8, 0.92, now(), now(), $2, 'r10-test-inc-1')
               returning id`,
              [storeAId, OPS_ID],
            )
          )[0];
          await q(db, `insert into public.incident_feedback(incident_id, feedback_id) values ($1, $2)`, [inc.id, fb.id]);
          return { status: 'processed', feedbackId: fb.id };
        },
      },
    );

    expect(submissionOutcome.ok).toBe(true);
    expect(submissionOutcome.trackingCode).toMatch(/^RVT-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    const code = submissionOutcome.trackingCode!;

    // Verify list_customer_submissions_with_status returns tracking_code cleanly for customer
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${CUST_ID}', false);`);
    const customerList = await q(db, `select * from public.list_customer_submissions_with_status()`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    expect(customerList[0]?.tracking_code).toBe(code);

    // Invalid & nonexistent tracking IDs both return generic message without enumerating
    const invalidRes = await lookupPublicTrackingByCode(pgAdmin, 'BAD-123');
    expect(invalidRes.ok).toBe(false);
    if (!invalidRes.ok) expect(invalidRes.error).toBe(INVALID_TRACKING_MSG);

    const missingRes = await lookupPublicTrackingByCode(pgAdmin, 'RVT-ZZZZ-9999');
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) expect(missingRes.error).toBe(INVALID_TRACKING_MSG);

    // Public tracking lookup returns sanitized status + redacts PII cleanly
    const foundRes = await lookupPublicTrackingByCode(pgAdmin, code.toLowerCase());
    expect(foundRes.ok).toBe(true);
    if (!foundRes.ok) throw new Error('Expected foundRes ok');
    expect(foundRes.tracking.trackingCode).toBe(code);
    expect(foundRes.tracking.statusLabel).toBe('Assigned / Being Handled');
    expect(foundRes.tracking.assignedHandlerLabel).toBe('Store Inventory & Supply Team');
    expect(JSON.stringify(foundRes.tracking)).not.toContain('kavya.private@example.com');
    expect(JSON.stringify(foundRes.tracking)).not.toContain('+919988776655');
    expect(JSON.stringify(foundRes.tracking)).not.toContain(CUST_ID);

    const incCountBefore = (await q(db, 'select count(*)::int as c from public.incidents'))[0].c;

    // Customer posts a follow-up query via public tracker -> creates notification, zero duplicate incidents
    const queryRes = await postCustomerTrackingQuery(pgAdmin, code, 'Is the dairy freezer fixed now? Any ETA?');
    expect(queryRes.ok).toBe(true);
    if (!queryRes.ok) throw new Error('Expected queryRes ok');
    expect(queryRes.tracking.messages.length).toBe(1);
    expect(queryRes.tracking.messages[0].body).toContain('dairy freezer fixed');

    const incCountAfter = (await q(db, 'select count(*)::int as c from public.incidents'))[0].c;
    expect(incCountAfter).toBe(incCountBefore);

    const customerNotices = await q(
      db,
      `select type, title, user_id from public.notifications where type='customer_message'`,
    );
    expect(customerNotices.length).toBeGreaterThanOrEqual(2); // owner + manager + admin
    expect(customerNotices[0].title).toBe(`Customer query received for tracking ID ${code}`);

    // Staff sends BOTH a public reply and an internal note on the incident
    const incId = (await q(db, `select id from public.incidents where store_id=$1`, [storeAId]))[0].id as string;
    const threadBefore = await loadIncidentTrackingThread(pgAdmin, { incidentId: incId, companyId: compAId, storeId: storeAId });
    expect(threadBefore.unreadCustomerQueries).toBe(1);

    const pubReply = await postStaffTrackingMessage(
      pgAdmin,
      pgAdmin,
      { id: MGR_ID, name: 'Manoj Manager', role: 'manager', company_id: compAId },
      { incidentId: incId, trackingCode: code, visibility: 'public', body: 'Technician is replacing the thermostat right now.' },
    );
    expect(pubReply.ok).toBe(true);

    const privNote = await postStaffTrackingMessage(
      pgAdmin,
      pgAdmin,
      { id: ADMIN_ID, name: 'Asha Admin', role: 'admin', company_id: compAId },
      { incidentId: incId, trackingCode: code, visibility: 'internal', body: 'INTERNAL ONLY: Compressor warranty claim #W-442.' },
    );
    expect(privNote.ok).toBe(true);

    // Public tracking view MUST see the public reply and MUST NEVER see the internal note
    const publicView = await lookupPublicTrackingByCode(pgAdmin, code);
    expect(publicView.ok).toBe(true);
    if (!publicView.ok) throw new Error('Expected ok');
    expect(publicView.tracking.messages.map((m) => m.body)).toContain(
      'Technician is replacing the thermostat right now.',
    );
    expect(JSON.stringify(publicView.tracking)).not.toContain('INTERNAL ONLY');
    expect(JSON.stringify(publicView.tracking)).not.toContain('Compressor warranty claim');

    // Enforce PostgreSQL RLS on customer_messages: anon gets zero rows; Company B manager gets zero Company A messages
    await db.exec(`set role anon;`);
    await expect(db.query(`select * from public.customer_messages`)).rejects.toThrow();
    await db.exec(`reset role;`);

    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${OTHER_COMP_MGR}', false);`);
    const crossCompanyMsgs = await q(db, `select * from public.customer_messages where tracking_code = $1`, [code]);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
    expect(crossCompanyMsgs).toHaveLength(0);
  });
});
