import Link from 'next/link';
import { ArrowDownRight, ArrowUpRight, type LucideIcon } from 'lucide-react';
import { getTranslations, type RivetLocale } from '@/lib/i18n-core';

export function Spark({ values, color = 'rgb(var(--c-primary))' }: { values: number[]; color?: string }) {
  if (values.length < 2 || !values.some((v) => v > 0)) return null;
  const max = Math.max(...values),
    w = 96,
    h = 26;
  const pts = values
    .map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 5)).toFixed(1)}`)
    .join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden className="shrink-0">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

/** Only renders a comparison when a real previous value exists. */
export function Delta({
  now,
  before,
  goodWhen = 'up',
  locale = 'en',
}: {
  now: number;
  before: number | null;
  goodWhen?: 'up' | 'down' | 'neutral';
  locale?: RivetLocale;
}) {
  if (!before) return null;
  const tr = getTranslations(locale);
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return <span className="text-[11px] text-slate">{tr.common.noChangeVsPrev}</span>;
  const up = pct > 0,
    good = goodWhen === 'neutral' ? null : (goodWhen === 'up') === up;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span
      className={`inline-flex items-center gap-0.5 text-[11px] font-bold ${
        good === null ? 'text-slate' : good ? 'text-teal' : 'text-coraltext'
      }`}
    >
      <Icon className="h-3 w-3" aria-hidden />
      {Math.abs(pct)}%<span className="ml-1 font-medium text-slate">{tr.common.vsPrevPeriod}</span>
    </span>
  );
}

export interface Kpi {
  label: React.ReactNode;
  value: string | number;
  note: React.ReactNode;
  href?: string;
  tone?: 'critical' | 'warn' | 'ok' | 'info' | 'violet';
  icon: LucideIcon;
  spark?: number[];
  delta?: React.ReactNode;
}

export function KpiCard({ k, i = 0, locale = 'en' }: { k: Kpi; i?: number; locale?: RivetLocale }) {
  void locale;
  const Icon = k.icon;
  const tone =
    k.tone === 'critical'
      ? 'text-coraltext'
      : k.tone === 'warn'
        ? 'text-ambertext'
        : k.tone === 'ok'
          ? 'text-teal'
          : k.tone === 'violet'
            ? 'text-violettext'
            : k.tone === 'info'
              ? 'text-cobalttext'
              : 'text-ink';
  const accent =
    k.tone === 'critical'
      ? 'border-t-2 border-t-coral'
      : k.tone === 'warn'
        ? 'border-t-2 border-t-amber'
        : k.tone === 'ok'
          ? 'border-t-2 border-t-mint'
          : k.tone === 'violet'
            ? 'border-t-2 border-t-violetaccent'
            : 'border-t-2 border-t-cobalt';
  const sparkColor =
    k.tone === 'critical'
      ? 'rgb(var(--c-coral-text))'
      : k.tone === 'warn'
        ? 'rgb(var(--c-amber-text))'
        : k.tone === 'ok'
          ? 'rgb(var(--c-teal))'
          : 'rgb(var(--c-primary))';
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div className="eyebrow">{k.label}</div>
        <span className="grid h-8 w-8 place-items-center rounded-lg border border-line bg-elevated">
          <Icon className={`h-4 w-4 ${tone}`} aria-hidden />
        </span>
      </div>
      <div className="mt-2.5 flex items-end justify-between gap-2">
        <div className={`stat ${tone}`}>{k.value}</div>
        {k.spark && <Spark values={k.spark} color={sparkColor} />}
      </div>
      <div className="mt-2.5 min-h-[28px] text-[12px] leading-snug text-slate">
        {k.delta ? <div className="mb-0.5">{k.delta}</div> : null}
        {k.note}
      </div>
    </>
  );
  const cls = `panel reveal block p-4 ${accent}`;
  return k.href ? (
    <Link href={k.href} style={{ ['--i' as string]: i }} className={cls}>
      {body}
    </Link>
  ) : (
    <div style={{ ['--i' as string]: i }} className={cls}>
      {body}
    </div>
  );
}
