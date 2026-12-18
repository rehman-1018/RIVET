import { getTranslations, tpl, type RivetLocale } from '@/lib/i18n-core';

/** Observed vs expected baseline, drawn to a shared scale so the gap is visible at a glance. Values are the incident's real counts. */
export function BaselineBar({
  observed,
  expected,
  locale = 'en',
}: {
  observed: number;
  expected: number;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  const max = Math.max(observed, expected, 1),
    pct = (v: number) => `${Math.max(3, (v / max) * 100)}%`;
  const ratio = expected > 0 ? observed / expected : null;
  return (
    <div className="w-full" aria-label={`Observed ${observed} / ${expected.toFixed(2)}`}>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <span className="w-[68px] text-[10.5px] font-semibold uppercase tracking-wider text-slate">
            {tr.incidents.closedLoop.beforeLabel}
          </span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-elevated">
            <div className="h-2 rounded-full bg-slate/60" style={{ width: pct(expected) }} />
          </div>
          <span className="w-10 text-right text-[12px] tabular-nums text-slate">{expected.toFixed(1)}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className="w-[68px] text-[10.5px] font-semibold uppercase tracking-wider text-ink">
            {tr.incidents.closedLoop.afterLabel}
          </span>
          <div className="h-2 flex-1 overflow-hidden rounded-full bg-elevated">
            <div className="h-2 rounded-full bg-cobalt" style={{ width: pct(observed) }} />
          </div>
          <span className="w-10 text-right text-[12px] font-bold tabular-nums text-ink">{observed}</span>
        </div>
      </div>
      <div className="mt-1.5 text-[11.5px] text-slate">
        {ratio === null ? (
          '—'
        ) : ratio >= 1.5 ? (
          <b className="text-ambertext">{ratio >= 10 ? '10×+' : `${ratio.toFixed(1)}×`}</b>
        ) : (
          `≈ ${ratio.toFixed(1)}×`
        )}
      </div>
    </div>
  );
}

export function ScoreMeter({ value, label, max = 1, text }: { value: number; label: string; max?: number; text?: string }) {
  const v = Math.max(0, Math.min(1, value / max));
  const shown = text ?? `${Math.round(v * 100)}%`;
  return (
    <div className="inline-flex items-center gap-2 text-[11.5px] text-slate" title={`${label}: ${shown}`}>
      <span>{label}</span>
      <span className="h-1.5 w-16 overflow-hidden rounded-full bg-elevated">
        <span className="block h-1.5 rounded-full bg-violetaccent" style={{ width: `${v * 100}%` }} />
      </span>
      <b className="tabular-nums text-ink">{shown}</b>
    </div>
  );
}

export function NetworkHealth({
  n,
  locale = 'en',
}: {
  n: { total: number; healthy: number; attention: number; critical: number };
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  const seg = [
    [tr.bands.healthy, n.healthy, 'bg-mint'],
    [tr.bands.watch, n.attention, 'bg-amber'],
    [tr.bands.risk, n.critical, 'bg-coral'],
  ] as const;
  return (
    <div>
      <div
        className="flex h-3 overflow-hidden rounded-full bg-elevated"
        role="img"
        aria-label={tpl(tr.dashboard.storesHealthySummary, { healthy: n.healthy, total: n.total, active: n.attention + n.critical })}
      >
        {seg.map(([l, v, c]) =>
          v ? <div key={l} className={`${c} h-3 transition-all`} style={{ width: `${(v / Math.max(n.total, 1)) * 100}%` }} /> : null,
        )}
      </div>
      <dl className="mt-4 grid grid-cols-3 gap-3">
        {seg.map(([l, v, c]) => (
          <div key={l} className="rounded-lg border border-line bg-elevated/55 p-2.5">
            <dt className="flex items-center gap-1.5 text-[11px] text-slate">
              <span className={`h-2 w-2 rounded-full ${c}`} aria-hidden />
              {l}
            </dt>
            <dd className="mt-1 font-sans text-[24px] font-extrabold leading-none tabular-nums text-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-[11.5px] text-slate">
        {n.total} {tr.common.storesUnit}
      </p>
    </div>
  );
}
