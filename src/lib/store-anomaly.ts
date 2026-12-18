import { ewma, cusum, isolationForest } from '@/ml/anomaly';
export interface FeedbackPoint { store_code: string; timestamp: string; rating: number | null }
export interface StoreAnomaly { store_code: string; series: number[]; ewmaAlarm: boolean; cusumAlarm: boolean; changeStartedDaysAgo: number | null; recent: number; baseline: number; forestScore: number; forestFlag: boolean; negShare: number; reasons: string[] }
const DAY = 864e5;
export const MIN_RECENT = 5;   // minimum reports in the last 7 days before EWMA/CUSUM may alarm
/** Daily report counts per store over `days` days ending on `asOf` (UTC days). Stores with no history stay all-zero and never alarm. */
export function analyzeStores(points: FeedbackPoint[], storeCodes: string[], asOf: Date, extra: Map<string, { active: number; critical: number }> = new Map(), maxDays = 45): StoreAnomaly[] {
  const end = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate());
  // The window starts at the first real data (at most maxDays back): otherwise the 14-day baseline would be mostly empty days and every store would look like a surge.
  let first = end; for (const p of points) { const t = Date.parse(p.timestamp); if (!Number.isNaN(t) && t <= end + DAY) first = Math.min(first, Math.floor(t / DAY) * DAY); }
  const days = Math.max(14, Math.min(maxDays, Math.round((end - first) / DAY) + 1)); const start = end - (days - 1) * DAY;
  const by = new Map(storeCodes.map((s) => [s, { c: new Array<number>(days).fill(0), neg: 0, tot: 0 }]));
  for (const p of points) { const b = by.get(p.store_code); const t = Date.parse(p.timestamp); if (!b || Number.isNaN(t) || t < start || t >= end + DAY) continue; b.c[Math.floor((t - start) / DAY)]++; b.tot++; if (p.rating !== null && p.rating <= 2) b.neg++; }
  const rows = storeCodes.map((s) => { const b = by.get(s)!; const ex = extra.get(s) ?? { active: 0, critical: 0 }; return { s, b, ex, e: ewma(b.c), cu: cusum(b.c) }; });
  const feats = rows.map(({ b, ex }) => [b.tot, b.tot ? b.neg / b.tot : 0, Math.max(...b.c, 0), b.c.slice(-7).reduce((a, x) => a + x, 0), ex.active, ex.critical]);
  const scores = isolationForest(feats); const sorted = [...scores].sort((a, b) => a - b); const cut = Math.max(0.6, sorted[Math.floor(sorted.length * 0.9)] ?? 1);   // top ~10%, and never below 0.6
  return rows.map(({ s, b, e, cu }, i) => {
    const n = b.c.length, recent7 = b.c.slice(-7).reduce((a, x) => a + x, 0), enough = recent7 >= MIN_RECENT;   // a handful of reports is noise, not a trend
    const ewmaAlarm = enough && e.alarms.some((t) => t >= n - 3), recentCu = enough ? cu.alarms.filter((a) => a.at >= n - 7).pop() : undefined;
    const out: StoreAnomaly = { store_code: s, series: b.c, ewmaAlarm, cusumAlarm: !!recentCu, changeStartedDaysAgo: recentCu ? n - 1 - recentCu.startedAt : null, recent: b.c.slice(-7).reduce((a, x) => a + x, 0), baseline: Math.round(e.mu * 7 * 10) / 10, forestScore: scores[i], forestFlag: scores[i] >= cut && b.tot > 0, negShare: b.tot ? b.neg / b.tot : 0, reasons: [] };
    if (out.ewmaAlarm) out.reasons.push('EWMA: sustained rise over the last days');
    if (out.cusumAlarm) out.reasons.push(`CUSUM: step change began about ${out.changeStartedDaysAgo} day(s) ago`);
    if (out.forestFlag) out.reasons.push('Isolation Forest: unusual combination of store metrics vs. peers');
    return out;
  }).sort((a, b) => b.reasons.length - a.reasons.length || b.forestScore - a.forestScore || a.store_code.localeCompare(b.store_code));
}

/** The window should end at the newest data, not at the wall clock: stale or demo data would otherwise look like a collapse in volume. */
export function windowEnd(points: FeedbackPoint[], now: Date): Date {
  let max = 0; for (const p of points) { const t = Date.parse(p.timestamp); if (!Number.isNaN(t) && t > max) max = t; }
  return max ? new Date(Math.min(max, now.getTime())) : now;
}
