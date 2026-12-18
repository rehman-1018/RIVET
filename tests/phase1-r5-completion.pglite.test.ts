// @vitest-environment jsdom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import React from 'react';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { makeDb, q, U, END } from './helpers/pg';
import { splitCsvIntoChunks, parseUpload } from '@/lib/csv';
import { orchestrateIncidentBrief, orchestratePortfolioBrief, orchestratePortfolioBriefAsync } from '@/lib/ai/orchestrator';
import { promotePhoneCustomerWithAdmin } from '@/lib/portal-otp';
import { processSmsOutbox, enqueueResolutionSmsForIncident } from '@/lib/sms-outbox';
import { CustomerPortalClient } from '@/components/CustomerPortalClient';
import { AiBriefPanel } from '@/components/AiBriefPanel';

vi.mock('next/navigation', () => ({
  usePathname: () => '/portal',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

describe('Phase 1 Completion — Security, AI Orchestration, Chunked ML Ingestion, OTP & SMS Hardening', () => {
  let db: PGlite;
  const CUST_USER = '00000000-0000-0000-0000-0000000000f1';

  beforeAll(async () => {
    ({ db } = await makeDb());
    await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, 'cust.pii@x.test', '{}')`, [CUST_USER]);
    await db.query(
      `update public.users set role='viewer', account_type='customer', account_status='approved', is_active=true, email_verified=true, phone_e164='+919988776655', phone_verified=true where id=$1`,
      [CUST_USER],
    );
    await db.query(
      `insert into public.customers(user_id, full_name, phone_e164, phone_verified, sms_opt_in, city)
       values ($1, 'Protected Customer', '+919988776655', true, true, 'Bengaluru')`,
      [CUST_USER],
    );
  }, 90_000);

  it('hides customer phone PII on public.users from non-admin managers and blocks customer spoofing of phone_verified via RLS', async () => {
    // Manager sees staff users, NOT customer users or their phone_e164
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.manager}',false);`);
    const mgrRows = await q(db, `select id, account_type, phone_e164 from public.users`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(mgrRows.some((r) => r.id === CUST_USER)).toBe(false);

    // Admin sees all accounts as expected
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.admin}',false);`);
    const admRows = await q(db, `select id, account_type from public.users`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(admRows.some((r) => r.id === CUST_USER)).toBe(true);

    // Authenticated customer cannot spoof phone_e164 or phone_verified directly
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${CUST_USER}',false);`);
    await expect(
      db.query(`update public.customers set phone_e164='+911111111111', phone_verified=true where user_id=$1`, [CUST_USER]),
    ).rejects.toThrow(/cannot_modify_verified_contact_fields/);

    // Authenticated customer CAN update sms_opt_in safely
    await db.query(`update public.customers set sms_opt_in=false where user_id=$1`, [CUST_USER]);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    const updated = await q(db, `select sms_opt_in, phone_e164 from public.customers where user_id=$1`, [CUST_USER]);
    expect(updated[0]).toMatchObject({ sms_opt_in: false, phone_e164: '+919988776655' });
  });

  it('exposes list_portal_categories with 30 actionable R5 categories and isolates list_customer_submissions_with_status', async () => {
    await db.exec(`set role anon;`);
    const cats = await q(db, `select issue_type_id, issue_type from public.list_portal_categories()`);
    await db.exec(`reset role;`);
    expect(cats).toHaveLength(30);
    expect(cats[0].issue_type_id).toBe('IT01');

    const storeId = (await q(db, `select id from public.stores limit 1`))[0].id;
    const inc = (await q(db, `select id from public.incidents limit 1`))[0];
    const fbId = (await q(db, `select feedback_id from public.incident_feedback where incident_id=$1 limit 1`, [inc.id]))[0].feedback_id;
    await db.query(
      `insert into public.customer_submissions(customer_id, store_id, feedback_id, idempotency_key, city, original_text, rating, processing_status)
       values ($1, $2, $3, 'cust-status-test-1', 'Bengaluru', 'AC warm near billing desk', 2, 'processed')`,
      [CUST_USER, storeId, fbId],
    );

    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${CUST_USER}',false);`);
    const ownSubs = await q(db, `select id, original_text, store_code, incident_summary_status from public.list_customer_submissions_with_status()`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(ownSubs.length).toBeGreaterThanOrEqual(1);
    expect(ownSubs[0]).toHaveProperty('incident_summary_status');

    // Another customer/viewer cannot see CUST_USER submissions
    await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U.viewer}',false);`);
    const otherSubs = await q(db, `select id from public.list_customer_submissions_with_status()`);
    await db.exec(`reset role; select set_config('request.jwt.claim.sub','',false);`);
    expect(otherSubs).toHaveLength(0);
  });

  it('splits large CSV inputs into valid 500-row chunks preserving headers and quotes', () => {
    const header = 'store_code,channel,text,timestamp';
    const rows = Array.from({ length: 1125 }, (_, i) => `DEL-01,staff_note,"POS delay #${i}, counter 2",2026-11-20T10:00:00Z`);
    const full = [header, ...rows].join('\n');
    const split = splitCsvIntoChunks(full, 500);
    expect(split.totalDataRows).toBe(1125);
    expect(split.chunks).toHaveLength(3);
    expect(parseUpload(split.chunks[0].csv)).toMatchObject({ ok: true, totalRows: 500 });
    expect(parseUpload(split.chunks[2].csv)).toMatchObject({ ok: true, totalRows: 125 });
  });

  it('orchestrates 6-part evidence-grounded brief separating facts, ML prediction, and insufficient hypotheses', async () => {
    const briefLowEvidence = await orchestrateIncidentBrief({
      incident: {
        id: 'inc-low',
        title: 'Chiller complaint',
        category: 'refrigeration',
        severity: 'high',
        status: 'new',
        region: 'South',
        department: 'Store Operations',
        store_id: 's1',
        store_code: 'CHN-03',
        store_name: 'Demo Mart Chennai 3',
        first_detected_at: new Date(END - 36e5).toISOString(),
        last_observed_at: new Date(END).toISOString(),
        observed_count: 1,
        baseline_count: 0.4,
        anomaly_score: 2.1,
        corroboration_score: 0.3,
        is_signal: false,
        signal_detected_at: null,
        detection_lead_hours: null,
        priority_score: 70,
        resolved_at: null,
        assigned_to: null,
        summary: null,
        priority: 'P2',
        system_priority: 'P2',
        priority_reason: null,
        priority_overridden: false,
        verification_status: 'not_submitted',
      },
      evidence: [
        {
          id: 'fb-1',
          original_text: 'Freezer feeling warm near dairy aisle',
          channel: 'online_review',
          timestamp: new Date(END).toISOString(),
        },
      ],
      actions: [],
      ownerName: null,
      overdueCount: 0,
      useLlm: false,
    });

    expect(briefLowEvidence.insufficientData).toBe(true);
    expect(briefLowEvidence.epistemic.aiHypotheses[0].insufficient).toBe(true);
    expect(briefLowEvidence.epistemic.mlPredictions?.modelVersion).toBe('rivet-r5-ts-hybrid-v1');
    expect(briefLowEvidence.questions.recommendedOwner).toContain('Unassigned');

    const { container } = render(React.createElement(AiBriefPanel, { brief: briefLowEvidence }));
    expect(container.querySelector('[data-testid="ai-orchestration-panel"]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/offline Python CLI|rivet-r5-ts-hybrid-v1/i);
  });

  it('orchestrates portfolio brief cleanly, invokes AI synthesis safely, and includes bundled 40k R5 CSVs', async () => {
    const empty = orchestratePortfolioBrief({
      scopeName: 'South Region',
      incidents: [],
      overdueIncidentIds: [],
      feedbackCount: 0,
      team: [],
    });
    expect(empty.insufficientData).toBe(true);
    expect(empty.questions.whatIsHappening).toContain('No active incidents');

    const asyncEmpty = await orchestratePortfolioBriefAsync({
      scopeName: 'South Region',
      incidents: [],
      overdueIncidentIds: [],
      feedbackCount: 0,
      team: [],
      useLlm: false,
    });
    expect(asyncEmpty.mode).toBe('rules-fallback');

    const dataDir = join(process.cwd(), 'data');
    expect(existsSync(join(dataDir, 'feedback.csv'))).toBe(true);
    expect(existsSync(join(dataDir, 'store_master.csv'))).toBe(true);
    expect(existsSync(join(dataDir, 'week_calendar.csv'))).toBe(true);
    const lines = readFileSync(join(dataDir, 'feedback.csv'), 'utf8').trimEnd().split(/\r?\n/);
    expect(lines.length).toBeGreaterThan(39000);
  });

  it('blocks OTP crossover for rejected/non-viewer accounts and skips opted-out SMS in outbox processing', async () => {
    const fakeRejectedAdmin = {
      from(tbl: string) {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => {
                    if (tbl === 'users') {
                      return { data: { id: 'u-rej', role: 'viewer', account_status: 'rejected', account_type: 'staff', is_active: false }, error: null };
                    }
                    return { data: null, error: null };
                  },
                };
              },
            };
          },
        } as any;
      },
    };
    const res = await promotePhoneCustomerWithAdmin(fakeRejectedAdmin, {
      userId: 'u-rej',
      phoneE164: '+919876543210',
      phoneConfirmedAt: new Date().toISOString(),
    });
    expect(res).toMatchObject({ ok: false, code: 'staff_crossover' });

    const updates: any[] = [];
    const fakeSmsAdmin = {
      from(tbl: string) {
        if (tbl === 'customers') {
          return {
            select() {
              return {
                eq() {
                  return { maybeSingle: async () => ({ data: { phone_verified: true, sms_opt_in: false }, error: null }) };
                },
              };
            },
          } as any;
        }
        return {
          select() {
            return {
              in() {
                return {
                  lte() {
                    return {
                      order() {
                        return {
                          limit: async () => ({
                            data: [
                              {
                                id: 'sms-opt-out',
                                idempotency_key: 'k-opt',
                                incident_id: null,
                                customer_user_id: CUST_USER,
                                recipient_phone: '+919988776655',
                                body: 'Resolved issue',
                                consent_verified: true,
                                status: 'pending',
                                attempts: 0,
                                max_attempts: 5,
                              },
                            ],
                            error: null,
                          }),
                        };
                      },
                    };
                  },
                };
              },
            };
          },
          update(patch: any) {
            updates.push(patch);
            return { eq: async () => ({ error: null }) };
          },
        } as any;
      },
    };
    const summary = await processSmsOutbox(fakeSmsAdmin, {}, { isConfigured: () => true, sendSms: async () => ({ providerMessageId: 'msg-1' }) });
    expect(summary).toMatchObject({ cancelledOptOut: 1, sent: 0 });
    expect(updates[0].status).toBe('cancelled_opt_out');
  });

  it('includes resolution epoch in SMS idempotency key and renders DB categories & ?submission highlight in CustomerPortalClient', async () => {
    const incAdmin = {
      from(tbl: string) {
        if (tbl === 'incidents') {
          return {
            select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'inc-e', title: 'Freezer warm', status: 'resolved', resolved_at: '2026-12-17T01:00:00Z' }, error: null }) }) }),
          } as any;
        }
        if (tbl === 'incident_feedback') {
          return { select: () => ({ eq: async () => ({ data: [{ feedback_id: 'fb-e' }], error: null }) }) } as any;
        }
        if (tbl === 'customer_submissions') {
          return {
            select: () => ({
              in: async () => ({
                data: [{ id: 'sub-e', customer_id: 'cust-e', customers: { user_id: 'cust-e', phone_e164: '+919876543210', phone_verified: true, sms_opt_in: true } }],
                error: null,
              }),
            }),
          } as any;
        }
        return {
          upsert: async (row: any) => {
            expect(row.idempotency_key).toContain('2026-12-17T01:00:00');
            return { error: null };
          },
        } as any;
      },
    };
    const enq = await enqueueResolutionSmsForIncident(incAdmin, { incidentId: 'inc-e' });
    expect(enq.queued).toBe(1);

    render(
      React.createElement(CustomerPortalClient, {
        customer: {
          id: 'cust-e',
          name: 'Priya',
          email: '',
          emailVerified: false,
          phoneVerified: true,
          phoneE164: '+919876543210',
          smsOptIn: true,
          city: 'Bengaluru',
        },
        initialStores: [{ id: 'st-1', store_code: 'BLR-02', store_name: 'Indiranagar', region: 'South', city: 'Bengaluru' }],
        initialCategories: [{ issue_type_id: 'IT01', issue_type: 'POS / billing failure', owner_function: 'Digital' }],
        initialSubmissions: [
          {
            id: 'sub-e',
            store_id: 'st-1',
            city: 'Bengaluru',
            original_text: 'Freezer warm in dairy lane',
            rating: 2,
            processing_status: 'processed',
            created_at: '2026-12-17T00:30:00Z',
            incident_status: 'resolved',
            incident_summary_status: 'Resolved by store team',
            stores: { store_code: 'BLR-02', store_name: 'Indiranagar' },
          },
        ],
        highlightSubmissionId: 'sub-e',
      }),
    );

    expect(screen.getByText('POS / billing failure')).toBeInTheDocument();
    expect(screen.getByText('Resolved by store team')).toBeInTheDocument();
    expect(screen.getByText('SMS alerts: On')).toBeInTheDocument();
  });

  it('disambiguates every feedback -> stores PostgREST embed in src/ using !feedback_store_id_fkey', () => {
    const srcRoot = join(process.cwd(), 'src');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(entry)) files.push(full);
      }
    };
    walk(srcRoot);

    const violations: string[] = [];
    const re = /\.from\(['"]feedback['"]\)[\s\S]{0,220}?\.select\(([^)]+)\)/g;
    for (const file of files) {
      const content = readFileSync(file, 'utf8');
      for (const m of content.matchAll(re)) {
        const sel = m[1];
        if (/\bstores(?:!inner)?\(/.test(sel) && !sel.includes('stores!feedback_store_id_fkey')) {
          violations.push(`${file}: ${sel}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
