'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Lock,
  MessageSquare,
  Send,
  UserCheck,
} from 'lucide-react';
import { formatDateTimeLocalized, type RivetLocale } from '@/lib/i18n';
import type { IncidentTrackingThreadData } from '@/lib/customer-tracking-staff';

export function IncidentTrackingPanel({
  incidentId,
  initialThread,
  customerStatusLabel,
  canReply,
  isAdmin,
  locale = 'en',
}: {
  incidentId: string;
  initialThread: IncidentTrackingThreadData;
  customerStatusLabel: string;
  canReply: boolean;
  isAdmin: boolean;
  locale?: RivetLocale;
}) {
  const [thread, setThread] = useState<IncidentTrackingThreadData>(initialThread);
  const [visibility, setVisibility] = useState<'public' | 'internal'>('public');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setThread(initialThread);
  }, [initialThread]);

  // Live background sync so customer queries submitted on another device appear automatically
  useEffect(() => {
    if (!thread.schemaReady) return;
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/messages`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const json = await res.json();
        if (json.ok && json.thread) {
          setThread(json.thread as IncidentTrackingThreadData);
        }
      } catch {
        /* ignore background poll failure */
      }
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [incidentId, thread.schemaReady]);

  async function handleSend(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    const trimmed = message.trim();
    if (trimmed.length < 2) {
      setErr('Enter at least 2 characters.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'message',
          trackingCode: thread.primaryTrackingCode ?? undefined,
          visibility,
          message: trimmed,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErr(json.error || 'Could not save message.');
        return;
      }
      if (json.thread) setThread(json.thread as IncidentTrackingThreadData);
      setMessage('');
    } catch {
      setErr('Network error while saving message.');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleHandlerVisibility() {
    setErr(null);
    setToggleBusy(true);
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(incidentId)}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'toggle_public_handler',
          publicHandlerNames: !thread.publicHandlerNames,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErr(json.error || 'Could not update handler visibility setting.');
        return;
      }
      if (json.thread) setThread(json.thread as IncidentTrackingThreadData);
    } catch {
      setErr('Network error while updating setting.');
    } finally {
      setToggleBusy(false);
    }
  }

  if (!thread.schemaReady) {
    return (
      <section className="panel p-5" data-testid="incident-tracking-panel">
        <h2 className="panel-title">Customer Tracking & Communication</h2>
        <p className="mt-2 text-[12.5px] text-slate">
          Apply migration <code className="font-mono text-ink">20261218000002_customer_tracking_and_messages.sql</code> to enable cryptographic tracking IDs and two-way customer messaging.
        </p>
      </section>
    );
  }

  return (
    <section className="panel p-5 space-y-4" data-testid="incident-tracking-panel">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <MessageSquare className="h-4 w-4 text-cobalttext" aria-hidden />
            <h2 className="panel-title">Customer Tracking & Two-Way Communication</h2>
            {thread.unreadCustomerQueries > 0 && (
              <span className="rounded-full border border-coral/50 bg-coral/15 px-2 py-0.5 text-[10.5px] font-extrabold text-coraltext">
                {thread.unreadCustomerQueries} new customer {thread.unreadCustomerQueries === 1 ? 'query' : 'queries'}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] text-slate">
            Customer-facing stage: <b className="text-ink">{customerStatusLabel}</b>
          </p>
        </div>

        {thread.primaryTrackingCode && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span
              className="rounded-lg border border-cobalt/40 bg-cobalt/10 px-2.5 py-1 font-mono text-[12px] font-extrabold text-cobalttext"
              data-testid="incident-tracking-code"
            >
              {thread.primaryTrackingCode}
            </span>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(thread.primaryTrackingCode ?? '');
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
              className="btn-ghost !py-1 !px-2 !text-[11px]"
              aria-label="Copy tracking ID"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-teal" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
            </button>
            <Link
              href={`/portal/track?id=${encodeURIComponent(thread.primaryTrackingCode)}`}
              target="_blank"
              className="btn-ghost !py-1 !px-2 !text-[11px]"
            >
              Customer View <ExternalLink className="h-3 w-3" aria-hidden />
            </Link>
          </div>
        )}
      </div>

      {/* Privacy control for public handler display */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-elevated/55 px-3 py-2 text-[11.5px]">
        <div className="flex items-center gap-1.5 text-slate">
          <UserCheck className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
          <span>
            Public tracker displays:{' '}
            <b className="text-ink">
              {thread.publicHandlerNames
                ? 'Assigned Handler Name & Role + Team'
                : 'Responsible Department Team Only (Private)'}
            </b>
          </span>
        </div>
        {isAdmin && (
          <button
            type="button"
            disabled={toggleBusy}
            onClick={handleToggleHandlerVisibility}
            className="btn-ghost !py-1 !px-2 !text-[11px]"
          >
            {thread.publicHandlerNames ? <EyeOff className="h-3 w-3" aria-hidden /> : <Eye className="h-3 w-3" aria-hidden />}
            {thread.publicHandlerNames ? 'Use Team Label Only' : 'Show Handler First Name'}
          </button>
        )}
      </div>

      {/* Chronological Thread */}
      <div className="max-h-[280px] space-y-2 overflow-y-auto pr-1" data-testid="incident-tracking-messages">
        {thread.messages.length === 0 ? (
          <div className="rounded-lg border border-dashed border-line bg-elevated/35 p-4 text-center text-[12px] text-slate">
            {thread.primaryTrackingCode
              ? 'No customer messages or replies yet. Post a customer-visible status update or internal note below.'
              : 'Link or ingest feedback to generate a customer tracking ID.'}
          </div>
        ) : (
          thread.messages.map((m) => {
            const isInternal = m.visibility === 'internal';
            const isCustomer = m.sender_type === 'customer';
            return (
              <div
                key={m.id}
                className={`rounded-lg border p-3 text-[12.5px] ${
                  isInternal
                    ? 'border-amber/45 bg-amber/10'
                    : isCustomer
                      ? 'border-cobalt/40 bg-cobalt/10'
                      : 'border-mint/45 bg-mint/10'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold">
                  <span className="inline-flex items-center gap-1.5 text-ink">
                    {isInternal ? (
                      <Lock className="h-3 w-3 text-ambertext" aria-hidden />
                    ) : (
                      <Eye className="h-3 w-3 text-teal" aria-hidden />
                    )}
                    <span>{m.sender_label}</span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[9.5px] uppercase ${
                        isInternal
                          ? 'bg-amber/20 text-ambertext'
                          : isCustomer
                            ? 'bg-cobalt/20 text-cobalttext'
                            : 'bg-mint/20 text-teal'
                      }`}
                    >
                      {isInternal ? 'Internal Only' : isCustomer ? 'Customer Query' : 'Visible to Customer'}
                    </span>
                  </span>
                  <span className="text-slate">{formatDateTimeLocalized(m.created_at, locale)}</span>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-ink">{m.body}</p>
              </div>
            );
          })
        )}
      </div>

      {canReply && thread.primaryTrackingCode && (
        <form onSubmit={handleSend} className="space-y-2.5 border-t border-line pt-3" data-testid="incident-tracking-reply-form">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setVisibility('public')}
              className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-bold transition ${
                visibility === 'public'
                  ? 'border-cobalt bg-cobalt/15 text-cobalttext'
                  : 'border-line bg-surface text-slate hover:text-ink'
              }`}
            >
              <Eye className="mr-1 inline h-3.5 w-3.5" aria-hidden />
              Public Reply (Customer Sees)
            </button>
            <button
              type="button"
              onClick={() => setVisibility('internal')}
              className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-bold transition ${
                visibility === 'internal'
                  ? 'border-amber bg-amber/15 text-ambertext'
                  : 'border-line bg-surface text-slate hover:text-ink'
              }`}
            >
              <Lock className="mr-1 inline h-3.5 w-3.5" aria-hidden />
              Internal Note (Staff Only)
            </button>
          </div>
          {err && (
            <div role="alert" className="rounded border border-coral/50 bg-coral/10 px-3 py-1.5 text-[12px] font-semibold text-coraltext">
              {err}
            </div>
          )}
          <textarea
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            rows={2}
            maxLength={2000}
            placeholder={
              visibility === 'public'
                ? 'Write a helpful, privacy-safe update the customer will see on their tracking page…'
                : 'Add a private internal note (never exposed on customer tracking view)…'
            }
            className="field w-full resize-y"
            data-testid="incident-tracking-reply-input"
          />
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy || message.trim().length < 2}
              className="btn !py-1.5 !text-[12.5px]"
              data-testid="incident-tracking-reply-submit"
            >
              <Send className="h-3.5 w-3.5" aria-hidden />
              {busy
                ? 'Sending…'
                : visibility === 'public'
                  ? 'Send Customer Update'
                  : 'Save Internal Note'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
