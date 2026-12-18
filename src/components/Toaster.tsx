'use client';
import { useEffect, useState } from 'react';
import { CheckCircle2, TriangleAlert, X } from 'lucide-react';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export type ToastDetail = { type: 'success' | 'error'; message: string };
export const toast = (d: ToastDetail) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<ToastDetail>('rivet:toast', { detail: d }));
};

/** Visual confirmation for server actions. */
export function Toaster() {
  const tr = getTranslations(useRivetLocale());
  const [items, setItems] = useState<(ToastDetail & { id: number })[]>([]);
  useEffect(() => {
    let n = 0;
    const on = (e: Event) => {
      const id = ++n;
      const d = (e as CustomEvent<ToastDetail>).detail;
      setItems((x) => [...x.slice(-2), { ...d, id }]);
      setTimeout(() => setItems((x) => x.filter((t) => t.id !== id)), d.type === 'error' ? 6000 : 3500);
    };
    window.addEventListener('rivet:toast', on);
    return () => window.removeEventListener('rivet:toast', on);
  }, []);
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="false"
      className="pointer-events-none fixed left-4 top-16 z-[60] flex w-[min(92vw,360px)] flex-col gap-2 sm:left-6"
      data-testid="toaster"
    >
      {items.map((t) => (
        <div
          key={t.id}
          className={`reveal pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-surface/95 p-3 text-[13px] font-semibold text-ink shadow-lift backdrop-blur-md ${
            t.type === 'error' ? 'border-coral' : 'border-cobalt'
          }`}
        >
          {t.type === 'error' ? (
            <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-coraltext" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-cobalttext" />
          )}
          <span className="flex-1">{t.message}</span>
          <button
            type="button"
            aria-label={tr.common.dismissNotification}
            className="text-slate hover:text-ink"
            onClick={() => setItems((x) => x.filter((i) => i.id !== t.id))}
            tabIndex={-1}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
