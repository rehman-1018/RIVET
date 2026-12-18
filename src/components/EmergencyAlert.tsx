'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Siren, X } from 'lucide-react';
import { acknowledgeAlertAction } from '@/app/ops-actions';
import { useFocusTrap } from '@/lib/use-focus-trap';
import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import type { Notice } from './NotificationBell';

const FALLBACK_SYNC_MS = 8_000;
const VISIBILITY_STALE_MS = 5_000;

/** Persistent emergency alert driven by database rows until acknowledged, synced via RealtimeHub with a lightweight JSON fallback. */
export function EmergencyAlert({
  alerts,
  canAssign,
  onSyncNotices,
}: {
  alerts: Notice[];
  canAssign: boolean;
  onSyncNotices?: (notices: Notice[]) => void;
}) {
  const [min, setMin] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const lastSyncRef = useRef<number>(Date.now());
  const onSyncRef = useRef(onSyncNotices);
  onSyncRef.current = onSyncNotices;
  const tr = getTranslations(useRivetLocale());

  useEffect(() => {
    if (!onSyncRef.current || typeof fetch !== 'function') return;
    let active = true;
    let ctrl: AbortController | null = null;

    const syncNotices = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      ctrl?.abort();
      ctrl = new AbortController();
      lastSyncRef.current = Date.now();
      try {
        const res = await fetch('/api/notifications', {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        if (!res.ok || !active) return;
        const json = (await res.json()) as { ok?: boolean; notifications?: Notice[] };
        if (json.ok && Array.isArray(json.notifications) && active) {
          onSyncRef.current?.(json.notifications);
        }
      } catch {
        /* Fallback only: live RealtimeHub updates remain primary */
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastSyncRef.current >= VISIBILITY_STALE_MS) {
        void syncNotices();
      }
    };

    const timer = setInterval(() => {
      if (Date.now() - lastSyncRef.current >= FALLBACK_SYNC_MS) {
        void syncNotices();
      }
    }, FALLBACK_SYNC_MS);

    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      ctrl?.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  const a = alerts[0];
  const aid = a?.id;
  useEffect(() => {
    try {
      setMin(!!aid && sessionStorage.getItem(`rivet.alert.min.${aid}`) === '1');
    } catch {
      setMin(false);
    }
  }, [aid]);

  const minimise = useCallback(() => {
    try {
      if (a) sessionStorage.setItem(`rivet.alert.min.${a.id}`, '1');
    } catch {
      /* storage unavailable */
    }
    setMin(true);
  }, [a]);

  useFocusTrap(!min && !!a, dialogRef, { onEscape: minimise });

  if (!a) return null;
  if (min) {
    return (
      <div
        role="alert"
        className="alert-in fixed inset-x-3 bottom-3 z-40 mx-auto max-w-xl rounded-card border border-coral bg-coral px-4 py-2.5 text-[13px] font-bold text-white shadow-lift"
        data-testid="emergency-banner"
      >
        <button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setMin(false)}>
          <Siren className="h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            {tpl(tr.chrome.alert.minimizedText, { count: alerts.length, title: a.title })}
          </span>
          <span className="shrink-0 underline">{tr.chrome.alert.show}</span>
        </button>
      </div>
    );
  }
  return (
    <div
      className="fixed inset-0 z-50 grid place-items-start justify-items-center bg-inknavy/70 p-4 pt-[12vh] backdrop-blur-sm"
      data-testid="emergency-alert"
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="em-title"
        aria-describedby="em-body"
        className="alert-in w-full max-w-lg overflow-hidden rounded-card border-2 border-coral bg-surface text-ink shadow-lift"
      >
        <div className="flex items-center gap-2 bg-coral px-5 py-2.5 text-white">
          <Siren className="pulse-dot h-5 w-5 rounded-full" aria-hidden />
          <span className="text-[12px] font-extrabold uppercase tracking-[0.14em]">{tr.chrome.alert.heading}</span>
          <div className="ml-auto flex items-center gap-2">
            {alerts.length > 1 && (
              <span className="rounded-full bg-white/20 px-2 py-0.5 text-[11px] font-bold">
                {tpl(tr.chrome.alert.counter, { current: 1, total: alerts.length })}
              </span>
            )}
            <button
              type="button"
              onClick={minimise}
              data-testid="minimise-alert"
              aria-label={tr.chrome.alert.closeAria}
              title={tr.chrome.alert.closeAria}
              className="grid h-7 w-7 place-items-center rounded-full text-white/90 transition-colors hover:bg-white/20 hover:text-white"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        </div>
        <div className="p-5">
          <h2 id="em-title" className="text-[20px] font-extrabold leading-tight text-ink">
            {a.title}
          </h2>
          <div className="mt-1 text-[12px] font-bold uppercase tracking-wider text-coraltext">
            {tr.chrome.alert.priorityBanner}
          </div>
          {a.body && (
            <p id="em-body" className="mt-3 text-[13.5px] leading-relaxed text-ink/90">
              {a.body}
            </p>
          )}
          {a.action_required && (
            <p className="mt-3 rounded-lg border border-coral/35 bg-coral/10 px-3 py-2 text-[13px] text-ink">
              <b>{tr.chrome.alert.requiredAction}</b> {a.action_required}
            </p>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-2">
            {a.incident_id && (
              <Link href={`/incidents/${a.incident_id}`} className="btn">
                {tr.chrome.alert.viewIncident}
              </Link>
            )}
            <form action={acknowledgeAlertAction}>
              <input type="hidden" name="notificationId" value={a.id} />
              <button className="btn-ghost" data-testid="ack-alert">
                {tr.chrome.alert.acknowledge}
              </button>
            </form>
            {canAssign && a.incident_id && (
              <Link href={`/incidents/${a.incident_id}#assign`} className="btn-ghost">
                {tr.chrome.alert.assignOwner}
              </Link>
            )}
          </div>
          <p className="mt-3 text-[11.5px] text-slate">{tr.chrome.alert.footerNote}</p>
        </div>
      </div>
    </div>
  );
}
