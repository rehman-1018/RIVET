'use client';
import { useEffect, useState } from 'react';
import { formatDateLocalized, useRivetLocale } from '@/lib/i18n';

export function useChartColors() {
  const [dark, setDark] = useState(true);
  useEffect(() => {
    const sync = () => setDark(document.documentElement.dataset.theme !== 'light');
    sync();
    window.addEventListener('rivet:theme', sync);
    return () => window.removeEventListener('rivet:theme', sync);
  }, []);
  return dark
    ? {
        axis: '#B7C7E0',
        grid: '#1E2E47',
        cursor: 'rgba(21, 36, 59, 0.55)',
        label: '#F1F6FF',
        fbStroke: '#3979D8',
        fbStop: '#3979D8',
        violetStroke: '#65B5FF',
        barDefault: '#3979D8',
        p3: '#65B5FF',
      }
    : {
        axis: '#77858B',
        grid: '#E2E5E0',
        cursor: 'rgba(236, 233, 224, 0.72)',
        label: '#172D38',
        fbStroke: '#213A46',
        fbStop: '#213A46',
        violetStroke: '#A8E0CF',
        barDefault: '#213A46',
        p3: '#172D38',
      };
}

export function ChartTooltip({
  active,
  payload,
  label,
}: {
  active?: boolean;
  payload?: { name?: string; value?: number; color?: string }[];
  label?: string;
}) {
  const locale = useRivetLocale();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] shadow-lift">
      <div className="mb-1 font-bold text-ink">
        {label && /^\d{4}-\d{2}-\d{2}$/.test(label)
          ? formatDateLocalized(label + 'T00:00:00Z', locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
          : label}
      </div>
      {payload.map((p) => (
        <div key={p.name} className="flex items-center gap-2 text-slate">
          <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
          <span>{p.name}</span>
          <b className="ml-auto pl-4 tabular-nums text-ink">{p.value}</b>
        </div>
      ))}
    </div>
  );
}

export const PRIORITY_COLOR: Record<string, string> = {
  P1: '#D76558',
  P2: '#D99A45',
  P3: '#213A46',
  P4: '#77858B',
  Active: '#213A46',
  Resolved: '#157A5C',
};
