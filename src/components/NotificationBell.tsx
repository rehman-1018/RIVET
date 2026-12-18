'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Bell, X } from 'lucide-react';
import { ActionForm } from './ActionForm';
import { markNotificationsReadAction } from '@/app/notification-actions';
import { getNoticeLabel } from '@/lib/notice-labels';
import { formatDateTimeLocalized, getTranslations, tpl, useRivetLocale } from '@/lib/i18n';

export interface Notice {
  id: string;
  title: string;
  body: string | null;
  type: string;
  incident_id: string | null;
  action_id?: string | null;
  request_id?: string | null;
  created_at: string;
  read: boolean;
  acknowledged: boolean;
  emergency: boolean;
  action_required: string | null;
}

export function noticeHref(n: Notice): string | null {
  if (n.request_id || n.type === 'account_registration') return '/users';
  if (n.type === 'ai_recommendation' || n.type === 'workload_failed' || n.type === 'workload_assigned') {
    return n.incident_id ? `/incidents/${n.incident_id}` : '/workload';
  }
  if (n.incident_id) return `/incidents/${n.incident_id}`;
  if (n.action_id) return '/resolve?mine=1';
  return '/notifications';
}

export function NotificationBell({ items }: { items: Notice[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const unread = items.filter((i) => !i.read && !i.acknowledged);
  const locale = useRivetLocale();
  const tr = getTranslations(locale);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        className="btn-ghost relative !px-2.5 !py-1.5"
        aria-label={tpl(tr.chrome.bell.buttonAria, { count: unread.length })}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Bell className="h-4 w-4" aria-hidden />
        {unread.length > 0 && (
          <span
            data-testid="unread-count"
            className="absolute -right-1 -top-1 grid h-4 min-w-4 place-items-center rounded-full bg-coral px-1 text-[10px] font-bold text-white"
          >
            {unread.length}
          </span>
        )}
      </button>
      {open && (
        <div className="panel alert-in absolute right-0 z-30 mt-2 w-[min(380px,92vw)] overflow-hidden shadow-lift">
          <div className="flex items-center justify-between gap-2 border-b border-line bg-elevated/60 px-3.5 py-2.5">
            <span className="eyebrow">{tr.chrome.bell.title}</span>
            <div className="flex items-center gap-1.5">
              {unread.length > 0 && (
                <ActionForm
                  action={markNotificationsReadAction}
                  label={tr.chrome.bell.markAllRead}
                  ghost
                  className="flex flex-wrap items-center gap-1.5 [&>button]:!min-h-[28px] [&>button]:!px-2 [&>button]:!py-0.5 [&>button]:!text-[12px]"
                >
                  {unread.map((n) => (
                    <input key={n.id} type="hidden" name="id" value={n.id} />
                  ))}
                </ActionForm>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={tr.chrome.bell.closeAria}
                title={tr.chrome.bell.closeAria}
                className="grid h-7 w-7 place-items-center rounded-md text-slate transition-colors hover:bg-surface hover:text-ink"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          </div>
          {items.length === 0 ? (
            <div className="px-3 py-6 text-center text-[12.5px] text-slate">{tr.chrome.bell.empty}</div>
          ) : (
            <ul className="max-h-80 overflow-auto">
              {items.slice(0, 8).map((n) => {
                const href = noticeHref(n);
                return (
                  <li
                    key={n.id}
                    className={`border-b border-line/70 px-3.5 py-2.5 text-[12.5px] transition-colors hover:bg-elevated/50 ${
                      n.read || n.acknowledged ? 'text-slate' : 'font-semibold text-ink'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      {n.emergency && !n.acknowledged && (
                        <span className="rounded-full bg-coral px-1.5 py-px text-[9.5px] font-bold uppercase tracking-wider text-white">
                          {tr.common.urgent}
                        </span>
                      )}
                      {href ? (
                        <Link href={href} onClick={() => setOpen(false)} className="hover:text-cobalttext hover:underline">
                          {n.title}
                        </Link>
                      ) : (
                        n.title
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] font-normal text-slate">
                      {getNoticeLabel(n.type, locale)} · {formatDateTimeLocalized(n.created_at, locale)}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          <Link
            href="/notifications"
            onClick={() => setOpen(false)}
            className="block border-t border-line bg-elevated/50 px-3 py-2.5 text-center text-[12px] font-semibold text-cobalttext hover:bg-elevated"
          >
            {tr.chrome.bell.openCenter}
          </Link>
        </div>
      )}
    </div>
  );
}
