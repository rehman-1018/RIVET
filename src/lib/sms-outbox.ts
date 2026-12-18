import type { SupabaseClient } from '@supabase/supabase-js';
import { appBaseUrl, smsConfigured } from './env';

export interface SmsMessage {
  to: string;
  body: string;
}

export interface SmsOutboxDeps {
  isConfigured?: () => boolean;
  sendSms?: (msg: SmsMessage) => Promise<{ providerMessageId?: string }>;
  baseUrl?: string;
}

export interface SmsProcessSummary {
  configured: boolean;
  processed: number;
  sent: number;
  failed: number;
  deferred: number;
  skippedUnconfigured: number;
  cancelledOptOut: number;
  errors: string[];
}

const RETRY_MINUTES = [5, 15, 45, 135, 360];
const MAX_SMS_PER_PHONE_24H = 3;

export function formatResolutionSms(args: {
  title: string;
  submissionId: string;
  resolutionNote?: string | null;
  baseUrl?: string;
}): { body: string; followupUrl: string } {
  const base = (args.baseUrl ?? appBaseUrl()).replace(/\/+$/, '');
  const followupUrl = `${base}/portal?submission=${encodeURIComponent(args.submissionId)}`;
  const shortTitle = args.title.replace(/\s+/g, ' ').trim().slice(0, 90);
  const notePart = args.resolutionNote?.trim() ? ` Summary: ${args.resolutionNote.trim().slice(0, 120)}.` : '';
  const body = `RIVET Update: Your reported issue "${shortTitle}" has been marked RESOLVED.${notePart} Track details: ${followupUrl}`.slice(0, 580);
  return { body, followupUrl };
}

/**
 * Queues idempotent resolution SMS messages for every consented, phone-verified customer submission
 * linked to `incidentId`. Never duplicates notifications for the same `(incidentId, customerUserId)`.
 */
export async function enqueueResolutionSmsForIncident(
  admin: Pick<SupabaseClient, 'from'>,
  args: { incidentId: string; title?: string; resolutionNote?: string | null; baseUrl?: string },
): Promise<{ queued: number }> {
  const { data: incRow } = await admin
    .from('incidents')
    .select('id,title,status,resolved_at')
    .eq('id', args.incidentId)
    .maybeSingle();

  const inc = incRow as { id: string; title: string; status: string; resolved_at?: string | null } | null;
  if (!inc || inc.status !== 'resolved') return { queued: 0 };

  const { data: links } = await admin
    .from('incident_feedback')
    .select('feedback_id')
    .eq('incident_id', args.incidentId);

  const feedbackIds = [...new Set(((links ?? []) as { feedback_id: string }[]).map((l) => l.feedback_id))];
  if (!feedbackIds.length) return { queued: 0 };

  const { data: subs } = await admin
    .from('customer_submissions')
    .select('id,customer_id,phone_e164,customers(user_id,phone_e164,phone_verified,sms_opt_in)')
    .in('feedback_id', feedbackIds);

  let queued = 0;
  const epochSuffix = inc.resolved_at ? `:${String(inc.resolved_at).slice(0, 19)}` : '';
  for (const s of (subs ?? []) as any[]) {
    const cust = Array.isArray(s.customers) ? s.customers[0] : s.customers;
    const phone: string | null = cust?.phone_verified && cust?.sms_opt_in ? cust?.phone_e164 : null;
    if (!phone) continue;

    const { body, followupUrl } = formatResolutionSms({
      title: args.title ?? inc.title,
      submissionId: s.id,
      resolutionNote: args.resolutionNote,
      baseUrl: args.baseUrl,
    });
    const idem = `sms:resolved:${inc.id}:${s.customer_id}${epochSuffix}`;
    const { error } = await admin.from('sms_outbox').upsert(
      {
        idempotency_key: idem,
        incident_id: inc.id,
        submission_id: s.id,
        customer_user_id: s.customer_id,
        recipient_phone: phone,
        template: 'issue_resolved',
        body,
        followup_url: followupUrl,
        consent_verified: true,
        status: 'pending',
      },
      { onConflict: 'idempotency_key', ignoreDuplicates: true },
    );
    if (!error) queued++;
  }
  return { queued };
}

async function sendViaConfiguredProvider(msg: SmsMessage): Promise<{ providerMessageId?: string }> {
  const sid = process.env.TWILIO_ACCOUNT_SID;
  const tok = process.env.TWILIO_AUTH_TOKEN;
  const from = process.env.TWILIO_FROM_NUMBER;
  if (sid && tok && from) {
    const form = new URLSearchParams({ To: msg.to, From: from, Body: msg.body });
    const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Messages.json`, {
      method: 'POST',
      headers: {
        authorization: `Basic ${Buffer.from(`${sid}:${tok}`).toString('base64')}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
    if (!res.ok) throw new Error(json.message || `Twilio HTTP ${res.status}`);
    return { providerMessageId: json.sid };
  }

  const hook = process.env.SMS_WEBHOOK_URL;
  const apiKey = process.env.SMS_API_KEY;
  if (hook && apiKey) {
    const res = await fetch(hook, {
      method: 'POST',
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(msg),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`SMS gateway HTTP ${res.status}`);
    const json = (await res.json().catch(() => ({}))) as { id?: string };
    return { providerMessageId: json.id };
  }
  throw new Error('SMS provider not configured');
}

export async function syncMissedResolutionSms(admin: Pick<SupabaseClient, 'from'>, limit = 25): Promise<{ scanned: number; queued: number }> {
  const since = new Date(Date.now() - 30 * 864e5).toISOString();
  const { data: resolvedInc } = await admin
    .from('incidents')
    .select('id,title,resolved_at')
    .eq('status', 'resolved')
    .gte('resolved_at', since)
    .order('resolved_at', { ascending: false })
    .limit(limit);

  let queued = 0;
  const rows = (resolvedInc ?? []) as { id: string; title: string }[];
  for (const inc of rows) {
    const res = await enqueueResolutionSmsForIncident(admin, { incidentId: inc.id, title: inc.title });
    queued += res.queued;
  }
  return { scanned: rows.length, queued };
}

export async function processSmsOutbox(
  admin: Pick<SupabaseClient, 'from'>,
  opts: { limit?: number } = {},
  deps: SmsOutboxDeps = {},
): Promise<SmsProcessSummary> {
  const configured = (deps.isConfigured ?? smsConfigured)();
  const nowIso = new Date().toISOString();
  const eligibleStatuses = configured || deps.sendSms ? ['pending', 'failed', 'skipped_unconfigured'] : ['pending', 'failed'];
  const { data: rows, error } = await admin
    .from('sms_outbox')
    .select('id,idempotency_key,incident_id,customer_user_id,recipient_phone,body,consent_verified,status,attempts,max_attempts,next_retry_at')
    .in('status', eligibleStatuses)
    .lte('next_retry_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(opts.limit ?? 20);

  if (error) {
    return { configured, processed: 0, sent: 0, failed: 0, deferred: 0, skippedUnconfigured: 0, cancelledOptOut: 0, errors: [error.message] };
  }

  const queue = ((rows ?? []) as any[]).filter((r) => Number(r.attempts ?? 0) < Number(r.max_attempts ?? 5));
  const summary: SmsProcessSummary = {
    configured,
    processed: queue.length,
    sent: 0,
    failed: 0,
    deferred: 0,
    skippedUnconfigured: 0,
    cancelledOptOut: 0,
    errors: [],
  };
  if (!queue.length) return summary;

  // Never pretend SMS was sent when provider credentials are missing
  if (!configured && !deps.sendSms) {
    for (const r of queue) {
      await admin
        .from('sms_outbox')
        .update({
          status: 'skipped_unconfigured',
          last_error: 'SMS provider credentials are not configured on the server.',
        })
        .eq('id', r.id);
      summary.skippedUnconfigured++;
    }
    return summary;
  }

  const sendFn = deps.sendSms ?? sendViaConfiguredProvider;
  const since24h = new Date(Date.now() - 24 * 3600_000).toISOString();

  for (const r of queue) {
    // Re-check live customer SMS opt-in consent before dispatching queued/retried messages
    let liveConsent = Boolean(r.consent_verified);
    if (r.customer_user_id) {
      try {
        const custRes = await admin
          .from('customers')
          .select('phone_verified,sms_opt_in')
          .eq('user_id', r.customer_user_id)
          .maybeSingle();
        if (custRes?.data) {
          liveConsent = Boolean((custRes.data as any).phone_verified && (custRes.data as any).sms_opt_in);
        }
      } catch {
        /* keep initial consent flag if customer lookup fails */
      }
    }
    if (!liveConsent) {
      await admin
        .from('sms_outbox')
        .update({ status: 'cancelled_opt_out', last_error: 'Customer opted out or phone is no longer verified.' })
        .eq('id', r.id);
      summary.cancelledOptOut++;
      continue;
    }

    // Atomic row claim when supported by client so concurrent workers never send duplicate SMS
    try {
      const claimEq = admin.from('sms_outbox').update({ status: 'processing' }).eq('id', r.id) as any;
      if (typeof claimEq?.in === 'function') {
        const claimed = await claimEq.in('status', eligibleStatuses).select('id').maybeSingle();
        if (!claimed?.data) continue;
      }
    } catch {
      continue;
    }

    const { count: recentSentCount } = await admin
      .from('sms_outbox')
      .select('id', { count: 'exact', head: true })
      .eq('recipient_phone', r.recipient_phone)
      .eq('status', 'sent')
      .gte('sent_at', since24h);

    if ((recentSentCount ?? 0) >= MAX_SMS_PER_PHONE_24H) {
      const nextRetry = new Date(Date.now() + 60 * 60_000).toISOString();
      await admin
        .from('sms_outbox')
        .update({ status: 'pending', next_retry_at: nextRetry, last_error: 'Per-recipient 24h rate limit reached; deferred.' })
        .eq('id', r.id);
      summary.deferred++;
      continue;
    }

    const attemptNo = Number(r.attempts ?? 0) + 1;
    try {
      const sent = await sendFn({ to: r.recipient_phone, body: r.body });
      await admin
        .from('sms_outbox')
        .update({
          status: 'sent',
          attempts: attemptNo,
          provider_message_id: sent.providerMessageId ?? null,
          sent_at: new Date().toISOString(),
          last_error: null,
        })
        .eq('id', r.id);
      if (r.incident_id) {
        await admin.from('incident_events').insert({
          incident_id: r.incident_id,
          event_type: 'alert_acknowledged',
          description: 'Resolution SMS delivered to verified customer phone.',
          metadata: { outbox_id: r.id, provider_message_id: sent.providerMessageId ?? null },
        });
      }
      summary.sent++;
    } catch (e) {
      const msg = (e as Error).message?.slice(0, 300) || 'SMS delivery error';
      const exhausted = attemptNo >= Number(r.max_attempts ?? 5);
      const mins = RETRY_MINUTES[Math.min(RETRY_MINUTES.length - 1, attemptNo - 1)];
      await admin
        .from('sms_outbox')
        .update({
          status: 'failed',
          attempts: attemptNo,
          last_error: msg,
          next_retry_at: exhausted ? new Date(Date.now() + 365 * 864e5).toISOString() : new Date(Date.now() + mins * 60_000).toISOString(),
        })
        .eq('id', r.id);
      if (exhausted) summary.failed++;
      else summary.deferred++;
      summary.errors.push(msg);
    }
  }
  return summary;
}
