import type { Category } from '@/engine';
import { ewma, cusum } from '@/ml/anomaly';
import { ACTIVE_STATUSES } from '@/lib/filters';
import { DAY_MS, clamp, datasetAnchorMs, round2, safeMs } from './shared';

export type RiskLevel = 'low' | 'watch' | 'elevated';

export const OPERATIONAL_RISK_CATEGORIES: readonly Category[] = [
  'refrigeration',
  'ac_temperature',
  'billing_payment',
  'facilities',
] as const;

export interface RiskWatchStoreInput {
  id: string;
  storeCode: string;
  storeName?: string;
  region: string;
}

export interface RiskWatchFeedbackInput {
  id: string;
  storeId: string;
  category: Category | string | null;
  channel: string;
  severity?: string | null;
  rating?: number | null;
  originalText?: string | null;
  timestamp: string;
  isDuplicate?: boolean;
}

export interface RiskWatchIncidentInput {
  id: string;
  storeId: string;
  category: Category | string;
  status: string;
  resolvedAt?: string | null;
}

export interface RiskWatchOptions {
  categories?: readonly (Category | string)[];
  lookbackDays?: number;
  recentDays?: number;
  minRecentForAlert?: number;
  includeLow?: boolean;
  asOf?: string | Date | null;
}

export interface RiskWatchIndicator {
  storeId: string;
  storeCode: string;
  storeName: string;
  region: string;
  category: string;
  riskLevel: RiskLevel;
  indicatorKind: 'feedback_risk_indicator';
  score: number;
  facts: {
    recentCount: number;
    recentDays: number;
    baselineExpected: number;
    ewmaAlarm: boolean;
    cusumAlarm: boolean;
    trendSlope: number;
    staffObservationsRecent: number;
    highOrCriticalRecent: number;
    hasActiveIncident: boolean;
    recentlyResolvedCount: number;
    supportingFeedbackIds: string[];
    sampleExcerpts: { id: string; channel: string; timestamp: string; text: string }[];
  };
  reasons: string[];
  disclaimer: string;
  missingOperationalData: string[];
}

export interface RiskWatchResult {
  evaluatedAsOf: string | null;
  indicators: RiskWatchIndicator[];
  limitations: string[];
}

const TELEMETRY_GAPS: Record<string, string[]> = {
  refrigeration: [
    'Cold-chain chiller/freezer compressor & coil temperature sensor logs',
    'Refrigeration unit preventive maintenance & repair history',
  ],
  ac_temperature: [
    'Store HVAC zone thermostat telemetry & compressor runtime logs',
    'HVAC vendor service schedule & ambient weather data',
  ],
  billing_payment: [
    'POS terminal heartbeat, crash, and latency logs',
    'Payment-gateway / UPI failure-code telemetry',
  ],
  facilities: [
    'Store asset registry & electrical/generator outage logs',
    'Facilities work-order completion & inspection history',
  ],
};

const DEFAULT_GAPS = [
  'Direct equipment/system telemetry logs',
  'Preventive maintenance and asset health records',
];

const DISCLAIMER =
  'Feedback-derived operational risk indicator based on complaint velocity, staff observations, and incident history; not a physical equipment or sensor failure prediction.';

/**
 * Computes per-(store, category) operational risk indicators across critical store infrastructure areas.
 * Reuses EWMA & CUSUM change detectors while guarding against single-report noise.
 */
export function evaluateOperationalRiskWatch(
  stores: RiskWatchStoreInput[],
  feedback: RiskWatchFeedbackInput[],
  incidents: RiskWatchIncidentInput[] = [],
  opts: RiskWatchOptions = {},
): RiskWatchResult {
  const categories = opts.categories ?? OPERATIONAL_RISK_CATEGORIES;
  const lookbackDays = clamp(Math.round(opts.lookbackDays ?? 30), 14, 60);
  const recentDays = clamp(Math.round(opts.recentDays ?? 7), 3, 14);
  const minRecentForAlert = Math.max(2, opts.minRecentForAlert ?? 2);
  const includeLow = Boolean(opts.includeLow);

  const validFb = feedback.filter((f) => !f.isDuplicate && safeMs(f.timestamp) !== null);
  const anchorMs = datasetAnchorMs(validFb.map((f) => f.timestamp), opts.asOf);
  if (anchorMs === null || stores.length === 0) {
    return {
      evaluatedAsOf: anchorMs !== null ? new Date(anchorMs).toISOString() : null,
      indicators: [],
      limitations: ['No timestamped feedback or store records available to evaluate operational risk.'],
    };
  }

  const endDayMs = Date.UTC(
    new Date(anchorMs).getUTCFullYear(),
    new Date(anchorMs).getUTCMonth(),
    new Date(anchorMs).getUTCDate(),
  );

  let earliestMs = endDayMs;
  for (const f of validFb) {
    const t = safeMs(f.timestamp)!;
    if (t <= endDayMs + DAY_MS) earliestMs = Math.min(earliestMs, Math.floor(t / DAY_MS) * DAY_MS);
  }
  const days = clamp(Math.round((endDayMs - earliestMs) / DAY_MS) + 1, 14, lookbackDays);
  const startDayMs = endDayMs - (days - 1) * DAY_MS;
  const recentCutoffMs = endDayMs - (recentDays - 1) * DAY_MS;
  const warmup = clamp(Math.floor(days / 2), 7, 14);

  const indicators: RiskWatchIndicator[] = [];

  for (const store of stores) {
    for (const rawCat of categories) {
      const cat = String(rawCat);
      const cellFb = validFb.filter(
        (f) => f.storeId === store.id && String(f.category ?? '') === cat,
      );
      if (cellFb.length === 0 && !includeLow) continue;

      const series = new Array<number>(days).fill(0);
      const recentItems: RiskWatchFeedbackInput[] = [];

      for (const f of cellFb) {
        const t = safeMs(f.timestamp)!;
        if (t < startDayMs || t >= endDayMs + DAY_MS) continue;
        const idx = Math.floor((t - startDayMs) / DAY_MS);
        if (idx >= 0 && idx < days) series[idx]++;
        if (t >= recentCutoffMs) recentItems.push(f);
      }

      const recentCount = recentItems.length;
      if (recentCount === 0 && !includeLow) continue;

      const ew = ewma(series, { warmup });
      const cu = cusum(series, { warmup });
      const ewmaAlarm = recentCount >= minRecentForAlert && ew.alarms.some((t) => t >= days - 4);
      const cusumAlarm = recentCount >= minRecentForAlert && cu.alarms.some((a) => a.at >= days - recentDays);

      const recentSlice = series.slice(-recentDays);
      const half = Math.max(1, Math.floor(recentSlice.length / 2));
      const prevHalfAvg = recentSlice.slice(0, half).reduce((a, b) => a + b, 0) / half;
      const lateHalfAvg = recentSlice.slice(half).reduce((a, b) => a + b, 0) / Math.max(1, recentSlice.length - half);
      const trendSlope = round2(lateHalfAvg - prevHalfAvg);
      const baselineExpected = round2(ew.mu * recentDays);

      const staffObservationsRecent = recentItems.filter((f) => f.channel === 'staff_note').length;
      const highOrCriticalRecent = recentItems.filter(
        (f) => f.severity === 'high' || f.severity === 'critical',
      ).length;

      const catIncidents = incidents.filter((i) => i.storeId === store.id && String(i.category) === cat);
      const hasActiveIncident = catIncidents.some((i) => ACTIVE_STATUSES.includes(i.status));
      const recentlyResolvedCount = catIncidents.filter((i) => {
        if (i.status !== 'resolved') return false;
        const rMs = safeMs(i.resolvedAt);
        return rMs !== null && anchorMs - rMs <= 30 * DAY_MS && rMs <= anchorMs;
      }).length;

      const reasons: string[] = [];
      let riskLevel: RiskLevel = 'low';

      const elevatedCondition =
        recentCount >= 3 &&
        (ewmaAlarm ||
          cusumAlarm ||
          (baselineExpected > 0 && recentCount >= baselineExpected * 1.8 && staffObservationsRecent >= 1) ||
          (highOrCriticalRecent >= 2 && trendSlope > 0));

      const watchCondition =
        recentCount >= minRecentForAlert &&
        (trendSlope > 0.1 ||
          (baselineExpected > 0 && recentCount >= baselineExpected * 1.35) ||
          staffObservationsRecent >= 1 ||
          recentlyResolvedCount > 0 ||
          highOrCriticalRecent >= 2 ||
          (recentCount >= 3 && hasActiveIncident));

      if (elevatedCondition) {
        riskLevel = 'elevated';
      } else if (watchCondition) {
        riskLevel = 'watch';
      }

      if (recentCount > 0) {
        reasons.push(
          `${recentCount} independent report(s) in the last ${recentDays}d vs. ${baselineExpected} expected baseline.`,
        );
      }
      if (ewmaAlarm) reasons.push('EWMA detected sustained upward frequency drift.');
      if (cusumAlarm) reasons.push('CUSUM flagged a step-change above store historical average.');
      if (trendSlope > 0.1) reasons.push(`Recent daily rate is accelerating (+${trendSlope}/day late vs. early window).`);
      if (staffObservationsRecent > 0) {
        reasons.push(`Includes ${staffObservationsRecent} internal staff observation(s).`);
      }
      if (recentlyResolvedCount > 0) {
        reasons.push(`${recentlyResolvedCount} prior incident(s) in this category resolved within 30d.`);
      }

      if (riskLevel === 'low' && !includeLow) continue;

      const score = clamp(
        Math.round(
          recentCount * 10 +
            (ewmaAlarm ? 22 : 0) +
            (cusumAlarm ? 18 : 0) +
            Math.max(0, trendSlope) * 15 +
            staffObservationsRecent * 10 +
            highOrCriticalRecent * 8 +
            recentlyResolvedCount * 8,
        ),
        0,
        100,
      );

      indicators.push({
        storeId: store.id,
        storeCode: store.storeCode,
        storeName: store.storeName ?? store.storeCode,
        region: store.region,
        category: cat,
        riskLevel,
        indicatorKind: 'feedback_risk_indicator',
        score,
        facts: {
          recentCount,
          recentDays,
          baselineExpected,
          ewmaAlarm,
          cusumAlarm,
          trendSlope,
          staffObservationsRecent,
          highOrCriticalRecent,
          hasActiveIncident,
          recentlyResolvedCount,
          supportingFeedbackIds: recentItems.slice(0, 20).map((f) => f.id),
          sampleExcerpts: recentItems
            .filter((f) => Boolean(f.originalText))
            .slice(0, 3)
            .map((f) => ({
              id: f.id,
              channel: f.channel,
              timestamp: f.timestamp,
              text: String(f.originalText),
            })),
        },
        reasons,
        disclaimer: DISCLAIMER,
        missingOperationalData: TELEMETRY_GAPS[cat] ?? DEFAULT_GAPS,
      });
    }
  }

  const rank: Record<RiskLevel, number> = { elevated: 2, watch: 1, low: 0 };
  indicators.sort(
    (a, b) =>
      rank[b.riskLevel] - rank[a.riskLevel] ||
      b.score - a.score ||
      a.storeCode.localeCompare(b.storeCode) ||
      a.category.localeCompare(b.category),
  );

  return {
    evaluatedAsOf: new Date(anchorMs).toISOString(),
    indicators,
    limitations: [
      DISCLAIMER,
      'Sensor, POS terminal, and asset maintenance tables are not yet integrated into RIVET; risk levels rely strictly on human feedback and incident history.',
    ],
  };
}
