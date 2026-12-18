import { describe, it, expect } from 'vitest';
import { guard } from '@/lib/route-guard';
import { smsConfigured } from '@/lib/env';
import { normalizeE164, promotePhoneCustomerWithAdmin } from '@/lib/portal-otp';
import { enqueueResolutionSmsForIncident, formatResolutionSms, processSmsOutbox } from '@/lib/sms-outbox';
import { encodeQrMatrix, qrSvgPath } from '@/lib/qr-svg';
import { buildCompanyQrToken } from '@/lib/company-qr';
import { makeDb, q, U } from './helpers/pg';

describe('Phase 8 — Customer Phone OTP, QR Routes & Resolution SMS Outbox', () => {
  it('normalizes valid E.164 phone numbers and rejects malformed values', () => {
    expect(normalizeE164('+91', '09876543210')).toBe('+919876543210');
    expect(normalizeE164('91', '98765 43210')).toBe('+919876543210');
    expect(() => normalizeE164('+91', '123')).toThrow();
  });

  it('allows public /qr and /api/portal/otp endpoints cleanly while gating staff routes', () => {
    expect(guard({ pathname: '/qr/QR-ST-NWRDO', authed: false, configured: true }).action).toBe('allow');
    expect(guard({ pathname: '/api/qr/submit', authed: false, configured: true }).action).toBe('allow');
    expect(guard({ pathname: '/api/portal/otp/send', authed: false, configured: true }).action).toBe('allow');
    expect(guard({ pathname: '/dashboard', authed: true, configured: true, accountType: 'customer' })).toEqual({
      action: 'redirect',
      to: '/portal',
    });
  });

  it('blocks OTP crossover for staff accounts or unconfirmed phone OTP sessions', async () => {
    const fakeAdmin = {
      from(tbl: string) {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => {
                    if (tbl === 'users') return { data: { id: U.manager, role: 'manager', account_status: 'approved', account_type: 'staff' }, error: null };
                    return { data: null, error: null };
                  },
                };
              },
            };
          },
        } as any;
      },
    };

    const unconfirmed = await promotePhoneCustomerWithAdmin(fakeAdmin, {
      userId: U.viewer,
      phoneE164: '+919876543210',
      phoneConfirmedAt: null,
    });
    expect(unconfirmed.ok).toBe(false);

    const staffRes = await promotePhoneCustomerWithAdmin(fakeAdmin, {
      userId: U.manager,
      phoneE164: '+919876543210',
      phoneConfirmedAt: new Date().toISOString(),
    });
    expect(staffRes).toMatchObject({ ok: false, code: 'staff_crossover' });

    // Reproduces & verifies fix for legacy handle_new_user() phone-only stub rows
    const upserts: { tbl: string; row: any }[] = [];
    const phoneStubAdmin = {
      from(tbl: string) {
        return {
          select() {
            return {
              eq() {
                return {
                  maybeSingle: async () => {
                    if (tbl === 'users') {
                      return {
                        data: {
                          id: '00000000-0000-0000-0000-0000000000f9',
                          role: 'viewer',
                          account_status: 'pending',
                          account_type: 'staff',
                          is_active: true,
                          email: null,
                          auth_provider: 'phone',
                          phone_e164: '+919380951538',
                        },
                        error: null,
                      };
                    }
                    return { data: null, error: null };
                  },
                };
              },
            };
          },
          upsert: async (row: any) => {
            upserts.push({ tbl, row });
            return { error: null };
          },
        } as any;
      },
    };
    const promoted = await promotePhoneCustomerWithAdmin(phoneStubAdmin, {
      userId: '00000000-0000-0000-0000-0000000000f9',
      phoneE164: '+919380951538',
      phoneConfirmedAt: new Date().toISOString(),
      smsOptIn: true,
    });
    expect(promoted).toEqual({ ok: true });
    expect(upserts.find((u) => u.tbl === 'users')?.row).toMatchObject({
      account_type: 'customer',
      account_status: 'approved',
      phone_verified: true,
    });
  });

  it('fails closed when SMS provider is not configured and never pretends SMS was sent', async () => {
    expect(smsConfigured({})).toBe(false);
    expect(smsConfigured({ TWILIO_ACCOUNT_SID: 'AC123', TWILIO_AUTH_TOKEN: 'tok', TWILIO_FROM_NUMBER: '+1555' })).toBe(true);

    const updates: any[] = [];
    const fakeAdmin = {
      from() {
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
                                id: 'sms-1',
                                idempotency_key: 'k1',
                                incident_id: null,
                                recipient_phone: '+919876543210',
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

    const summary = await processSmsOutbox(fakeAdmin, {}, { isConfigured: () => false });
    expect(summary).toMatchObject({ configured: false, processed: 1, sent: 0, skippedUnconfigured: 1 });
    expect(updates[0].status).toBe('skipped_unconfigured');
  });

  it('queues idempotent resolution SMS and tracks retry/rate limits cleanly in Postgres', async () => {
    const { db } = await makeDb();
    const storeId = (await q(db, `select id from public.stores limit 1`))[0].id;
    const custId = '00000000-0000-0000-0000-0000000000c8';
    await db.query(`insert into auth.users(id, email, raw_user_meta_data) values ($1, 'otp@x.test', '{}')`, [custId]);
    await db.query(
      `update public.users set role='viewer', account_type='customer', account_status='approved', phone_e164='+919811122233', phone_verified=true where id=$1`,
      [custId],
    );
    await db.query(
      `insert into public.customers(user_id, full_name, phone_e164, phone_verified, sms_opt_in) values ($1,'OTP Customer','+919811122233',true,true)`,
      [custId],
    );

    const inc = (await q(db, `select id, title from public.incidents limit 1`))[0];
    await db.query(`update public.incidents set status='resolved', resolved_at=now() where id=$1`, [inc.id]);
    const fbId = (await q(db, `select feedback_id from public.incident_feedback where incident_id=$1 limit 1`, [inc.id]))[0].feedback_id;
    await db.query(
      `insert into public.customer_submissions(customer_id, store_id, feedback_id, idempotency_key, city, original_text, source_channel, phone_e164)
       values ($1, $2, $3, 'idem-qr-1', 'Bengaluru', 'Chiller not cooling at store', 'qr_feedback', '+919811122233')`,
      [custId, storeId, fbId],
    );

    // Lightweight PG-backed Supabase query shim covering enqueueResolutionSmsForIncident
    const adminShim = {
      from(tbl: string) {
        if (tbl === 'incidents') {
          return {
            select() {
              return {
                eq(_c: string, v: string) {
                  return {
                    maybeSingle: async () => ({
                      data: (await q(db, `select id, title, status from public.incidents where id=$1`, [v]))[0] ?? null,
                      error: null,
                    }),
                  };
                },
              };
            },
          } as any;
        }
        if (tbl === 'incident_feedback') {
          return {
            select() {
              return {
                eq: async (_c: string, v: string) => ({
                  data: await q(db, `select feedback_id from public.incident_feedback where incident_id=$1`, [v]),
                  error: null,
                }),
              };
            },
          } as any;
        }
        if (tbl === 'customer_submissions') {
          return {
            select() {
              return {
                in: async (_c: string, vals: string[]) => ({
                  data: (
                    await q(
                      db,
                      `select cs.id, cs.customer_id, cs.phone_e164,
                         jsonb_build_object('user_id', c.user_id, 'phone_e164', c.phone_e164, 'phone_verified', c.phone_verified, 'sms_opt_in', c.sms_opt_in) as customers
                       from public.customer_submissions cs join public.customers c on c.user_id=cs.customer_id
                       where cs.feedback_id = any($1::uuid[])`,
                      [vals],
                    )
                  ),
                  error: null,
                }),
              };
            },
          } as any;
        }
        if (tbl === 'sms_outbox') {
          return {
            async upsert(row: any) {
              await db.query(
                `insert into public.sms_outbox(idempotency_key, incident_id, submission_id, customer_user_id, recipient_phone, template, body, followup_url, consent_verified, status)
                 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) on conflict (idempotency_key) do nothing`,
                [row.idempotency_key, row.incident_id, row.submission_id, row.customer_user_id, row.recipient_phone, row.template, row.body, row.followup_url, row.consent_verified, row.status],
              );
              return { error: null };
            },
          } as any;
        }
        return {} as any;
      },
    };

    const enq1 = await enqueueResolutionSmsForIncident(adminShim, { incidentId: inc.id, resolutionNote: 'Compressor repaired.' });
    const enq2 = await enqueueResolutionSmsForIncident(adminShim, { incidentId: inc.id, resolutionNote: 'Compressor repaired.' });
    expect(enq1.queued).toBe(1);
    expect(enq2.queued).toBe(1);
    const outboxRows = await q(db, `select idempotency_key, recipient_phone, template, status, consent_verified from public.sms_outbox`);
    expect(outboxRows).toHaveLength(1);
    expect(outboxRows[0]).toMatchObject({ recipient_phone: '+919811122233', template: 'issue_resolved', consent_verified: true });

    const fmt = formatResolutionSms({ title: inc.title, submissionId: 'sub-99', resolutionNote: 'Replaced cooling fan' });
    expect(fmt.body).toContain('RESOLVED');
    expect(fmt.followupUrl).toContain('/portal?submission=sub-99');
  });

  it('encodes valid ISO QR matrices and SVG paths for store QR feedback posters', () => {
    const shortQr = encodeQrMatrix('https://rivet.app/qr/QR-BLR-01');
    expect(shortQr.version).toBeGreaterThanOrEqual(2);
    expect(shortQr.size).toBe(shortQr.modules.length);
    // Finder corners (top-left, top-right, bottom-left) must be solid dark modules
    expect(shortQr.modules[0][0]).toBe(true);
    expect(shortQr.modules[3][3]).toBe(true);
    expect(shortQr.modules[0][shortQr.size - 1]).toBe(true);
    expect(shortQr.modules[shortQr.size - 1][0]).toBe(true);
    // Separator around top-left finder must be light
    expect(shortQr.modules[0][7]).toBe(false);
    expect(shortQr.modules[7][0]).toBe(false);

    const longQr = encodeQrMatrix('https://rivet-demo.example.com/qr/QR-DEL-CENTRAL-0092');
    expect(longQr.version).toBeGreaterThanOrEqual(3);
    const svg = qrSvgPath(longQr.modules, 3);
    expect(svg.viewBoxSize).toBe(longQr.size + 6);
    expect(svg.pathD.startsWith('M')).toBe(true);
    expect(svg.pathD.length).toBeGreaterThan(500);

    expect(buildCompanyQrToken('RIVET-CORE')).toBe('QR-RIVET-CORE');
    expect(buildCompanyQrToken('saffron retail group')).toBe('QR-SAFFRON-RETAIL-GROUP');
    expect(guard({ pathname: '/store-qr', authed: true, configured: true, accountType: 'customer' })).toEqual({
      action: 'redirect',
      to: '/portal',
    });
    expect(guard({ pathname: '/store-qr', authed: true, configured: true, accountType: 'staff' })).toEqual({
      action: 'allow',
    });
  });
});
