import net from 'node:net';
import tls from 'node:tls';
import type { SupabaseClient } from '@supabase/supabase-js';
import { appBaseUrl, smtpConfigured } from './env';

export interface OutboxRow {
  id: string;
  idempotency_key: string;
  recipient_email: string;
  recipient_user_id: string | null;
  template: 'registration_alert' | 'approval_approved' | 'approval_rejected';
  subject: string;
  payload: Record<string, any>;
  status: 'pending' | 'processing' | 'sent' | 'failed';
  attempts: number;
  max_attempts: number;
  next_retry_at: string;
  last_error: string | null;
}

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  html: string;
}

export interface OutboxDeps {
  isConfigured?: () => boolean;
  sendMail?: (msg: EmailMessage) => Promise<void>;
  baseUrl?: string;
}

export interface OutboxProcessSummary {
  configured: boolean;
  processed: number;
  sent: number;
  failed: number;
  deferred: number;
  errors: string[];
}

function escapeHtml(s: unknown): string {
  return String(s ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function stripHeaderBreaks(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').trim();
}

export function renderOutboxMessage(row: Pick<OutboxRow, 'template' | 'subject' | 'payload'>, baseUrl = appBaseUrl()): {
  subject: string;
  text: string;
  html: string;
} {
  const p = row.payload ?? {};
  const subject = stripHeaderBreaks(row.subject);

  if (row.template === 'registration_alert') {
    const link = `${baseUrl}/users`;
    const applicant = String(p.applicant_name ?? 'New applicant');
    const email = String(p.applicant_email ?? '');
    const role = String(p.requested_role ?? 'viewer');
    const city = String(p.city ?? 'Unknown');
    const region = p.requested_region ? ` · ${String(p.requested_region)}` : '';
    const status = String(p.status ?? 'pending');
    const submitted = p.submitted_at ? String(p.submitted_at) : 'Just now';

    const text = [
      'RIVET Account Approval Required',
      `Applicant: ${applicant} (${email})`,
      `Requested Role: ${role}`,
      `Location: ${city}${region}`,
      `Status: ${status}`,
      `Submitted: ${submitted}`,
      `Review in RIVET: ${link}`,
    ].join('\n');

    const html = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#17263B;">
        <h2 style="margin-bottom:8px;">RIVET Account Approval Required</h2>
        <p>A new user requested operational access to RIVET:</p>
        <ul>
          <li><strong>Applicant:</strong> ${escapeHtml(applicant)} (${escapeHtml(email)})</li>
          <li><strong>Requested role:</strong> ${escapeHtml(role)}</li>
          <li><strong>Location:</strong> ${escapeHtml(city)}${escapeHtml(region)}</li>
          <li><strong>Status:</strong> ${escapeHtml(status)}</li>
          <li><strong>Registration time:</strong> ${escapeHtml(submitted)}</li>
        </ul>
        <p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#2864B8;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold;">Open Team &amp; Approvals</a></p>
      </div>`;
    return { subject, text, html };
  }

  if (row.template === 'approval_approved') {
    const link = `${baseUrl}/login`;
    const name = String(p.applicant_name ?? 'User');
    const role = String(p.approved_role ?? 'staff');
    const region = p.assigned_region ? ` (${String(p.assigned_region)})` : '';
    const text = [
      `Hello ${name},`,
      `Your RIVET account request was approved with role: ${role}${region}.`,
      `Next step: verify your email if not verified yet, then sign in at ${link}.`,
    ].join('\n\n');
    const html = `
      <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#17263B;">
        <h2>Your RIVET Account Request Was Approved</h2>
        <p>Hello ${escapeHtml(name)},</p>
        <p>Your account request has been approved with role <strong>${escapeHtml(role)}</strong>${escapeHtml(region)}.</p>
        <p>Next step: ensure your email address is verified, then sign in to open RIVET.</p>
        <p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#2864B8;color:#fff;text-decoration:none;border-radius:6px;font-weight:bold;">Sign In to RIVET</a></p>
      </div>`;
    return { subject, text, html };
  }

  const name = String(p.applicant_name ?? 'Applicant');
  const reason = p.decision_reason ? String(p.decision_reason) : null;
  const text = [
    `Hello ${name},`,
    'Your RIVET operational account request was not approved.',
    reason ? `Reason: ${reason}` : 'Please contact your workspace administrator if you need access re-evaluated.',
  ].join('\n\n');
  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#17263B;">
      <h2>Update on Your RIVET Account Request</h2>
      <p>Hello ${escapeHtml(name)},</p>
      <p>Your request for RIVET operational access was not approved.</p>
      ${reason ? `<p><strong>Reason:</strong> ${escapeHtml(reason)}</p>` : ''}
      <p>Next step: contact your store manager or workspace administrator if you need assistance.</p>
    </div>`;
  return { subject, text, html };
}

/** Zero-dependency SMTP client (supports SMTPS port 465 and STARTTLS port 587) for reliable Gmail/SMTP relay without external deps. */
export async function sendSmtpMail(msg: EmailMessage): Promise<void> {
  const host = process.env.SMTP_HOST?.trim();
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASS;
  const fromRaw = process.env.SMTP_FROM?.trim() || user;
  const port = Number(process.env.SMTP_PORT || '587');
  const directTls = process.env.SMTP_SECURE === 'true' || port === 465;

  if (!host || !user || !pass || !fromRaw) {
    throw new Error('SMTP credentials (SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM) are not configured.');
  }
  const fromMatch = fromRaw.match(/<([^>]+)>/);
  const fromAddr = stripHeaderBreaks(fromMatch ? fromMatch[1] : fromRaw);
  const toAddr = stripHeaderBreaks(msg.to);

  await new Promise<void>((resolve, reject) => {
    let sock: net.Socket | tls.TLSSocket = directTls
      ? tls.connect({ host, port, servername: host })
      : net.connect({ host, port });

    let settled = false;
    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      reject(err);
    };
    const timer = setTimeout(() => fail(new Error('SMTP connection timed out after 15s')), 15_000);
    const done = () => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        sock.end();
        resolve();
      }
    };

    const readReply = () =>
      new Promise<{ code: number; lines: string[] }>((res, rej) => {
        let buf = '';
        const onData = (chunk: Buffer) => {
          buf += chunk.toString('utf8');
          const lines = buf.split(/\r?\n/).filter(Boolean);
          const last = lines[lines.length - 1];
          if (last && /^\d{3}\s/.test(last)) {
            cleanup();
            res({ code: Number(last.slice(0, 3)), lines });
          }
        };
        const onErr = (e: Error) => {
          cleanup();
          rej(e);
        };
        const cleanup = () => {
          sock.off('data', onData);
          sock.off('error', onErr);
        };
        sock.on('data', onData);
        sock.once('error', onErr);
      });

    const cmd = async (line: string, expected: number[]) => {
      sock.write(`${line}\r\n`);
      const rep = await readReply();
      if (!expected.includes(rep.code)) {
        throw new Error(`SMTP error (${rep.code}): ${rep.lines.join(' ')}`);
      }
      return rep;
    };

    sock.once('error', (e) => fail(e));

    (async () => {
      const greeting = await readReply();
      if (greeting.code !== 220) throw new Error(`Unexpected SMTP greeting (${greeting.code})`);
      await cmd('EHLO rivet.local', [250]);

      if (!directTls && port === 587) {
        await cmd('STARTTLS', [220]);
        sock = await new Promise<tls.TLSSocket>((resTls, rejTls) => {
          const t = tls.connect({ socket: sock as net.Socket, servername: host }, () => resTls(t));
          t.once('error', rejTls);
        });
        await cmd('EHLO rivet.local', [250]);
      }

      const authToken = Buffer.from(`\0${user}\0${pass}`, 'utf8').toString('base64');
      await cmd(`AUTH PLAIN ${authToken}`, [235]);
      await cmd(`MAIL FROM:<${fromAddr}>`, [250]);
      await cmd(`RCPT TO:<${toAddr}>`, [250, 251]);
      await cmd('DATA', [354]);

      const boundary = `rivet-${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const body = [
        `From: ${stripHeaderBreaks(fromRaw)}`,
        `To: <${toAddr}>`,
        `Subject: ${stripHeaderBreaks(msg.subject)}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset=UTF-8',
        '',
        msg.text.replace(/^\./gm, '..'),
        `--${boundary}`,
        'Content-Type: text/html; charset=UTF-8',
        '',
        msg.html.replace(/^\./gm, '..'),
        `--${boundary}--`,
        '.',
      ].join('\r\n');
      sock.write(`${body}\r\n`);
      const dataRep = await readReply();
      if (dataRep.code !== 250) throw new Error(`SMTP DATA rejected (${dataRep.code})`);
      await cmd('QUIT', [221, 250]).catch(() => {});
      done();
    })().catch((e) => fail(e instanceof Error ? e : new Error(String(e))));
  });
}

/**
 * Processes due rows in `public.email_outbox` idempotently.
 * - Never rolls back an approval/rejection decision if email sending fails.
 * - Leaves rows safely queued (`pending`) when SMTP is not configured.
 * - Applies bounded exponential backoff on transient failures up to `max_attempts`.
 */
export async function processEmailOutbox(
  admin: Pick<SupabaseClient, 'from'>,
  opts: { limit?: number } & OutboxDeps = {},
): Promise<OutboxProcessSummary> {
  const configured = opts.isConfigured ? opts.isConfigured() : smtpConfigured();
  const limit = opts.limit ?? 25;
  const nowIso = new Date().toISOString();

  const { data, error } = await admin
    .from('email_outbox')
    .select('id,idempotency_key,recipient_email,recipient_user_id,template,subject,payload,status,attempts,max_attempts,next_retry_at,last_error')
    .in('status', ['pending', 'failed'])
    .lte('next_retry_at', nowIso)
    .order('created_at', { ascending: true })
    .limit(limit);

  if (error || !data) {
    return {
      configured,
      processed: 0,
      sent: 0,
      failed: 0,
      deferred: 0,
      errors: error ? [error.message] : [],
    };
  }

  const rows = (data as OutboxRow[]).filter((r) => r.attempts < r.max_attempts);
  if (!configured) {
    if (rows.length > 0) {
      await admin
        .from('email_outbox')
        .update({ last_error: 'SMTP not configured (set SMTP_HOST, SMTP_USER, SMTP_PASS, SMTP_FROM). Queued for retry.' })
        .in('id', rows.map((r) => r.id));
    }
    return {
      configured: false,
      processed: 0,
      sent: 0,
      failed: 0,
      deferred: rows.length,
      errors: rows.length > 0 ? ['SMTP is not configured; notification emails remain queued in email_outbox.'] : [],
    };
  }

  const sender = opts.sendMail ?? sendSmtpMail;
  let sent = 0;
  let failed = 0;
  const errors: string[] = [];

  for (const row of rows) {
    // Claim atomically so concurrent workers cannot double-send the same row.
    const { data: claimed, error: claimErr } = await admin
      .from('email_outbox')
      .update({ status: 'processing' })
      .eq('id', row.id)
      .in('status', ['pending', 'failed'])
      .select('id')
      .maybeSingle();

    if (claimErr || !claimed) continue;

    const rendered = renderOutboxMessage(row, opts.baseUrl ?? appBaseUrl());
    try {
      await sender({
        to: row.recipient_email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html,
      });
      await admin
        .from('email_outbox')
        .update({
          status: 'sent',
          attempts: row.attempts + 1,
          sent_at: new Date().toISOString(),
          last_error: null,
        })
        .eq('id', row.id);
      sent += 1;
    } catch (e) {
      const nextAttempts = row.attempts + 1;
      const delaySec = Math.min(3600, 30 * Math.pow(2, nextAttempts));
      const msg = (e as Error).message?.slice(0, 400) || 'SMTP delivery failed';
      await admin
        .from('email_outbox')
        .update({
          status: 'failed',
          attempts: nextAttempts,
          next_retry_at: new Date(Date.now() + delaySec * 1000).toISOString(),
          last_error: msg,
        })
        .eq('id', row.id);
      failed += 1;
      errors.push(`${row.recipient_email}: ${msg}`);
    }
  }

  return {
    configured: true,
    processed: sent + failed,
    sent,
    failed,
    deferred: 0,
    errors,
  };
}
