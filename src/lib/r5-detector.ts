import { inferStoreCodeFromText, R5_NON_ISSUE_IDS, type StoreLocalityTarget } from '@/lib/r5-taxonomy';

export const R5_FLAG_BUDGET_PER_WEEK = 3;
export const R5_EVIDENCE_MIN_PER_FLAG = 2;

export interface R5DetectorFeedbackRow {
  feedback_id: string;
  created_at: string;
  store_id?: string | null;
  inferred_store_code?: string | null;
  channel: string;
  text: string;
  issue_type_id: string;
  confidence: number;
}

export interface R5DetectorStoreRow extends StoreLocalityTarget {
  avg_weekly_footfall?: number | null;
}

export interface R5WeeklyEmergingFlag {
  as_of_week_start: string;
  store_code: string;
  issue_type_id: string;
  confidence: number;
  z_score: number;
  footfall_rate: number;
  evidence_feedback_ids: string[];
  model_version: string;
}

export function mondayWeekStartUtc(isoOrLocalTs: string): string {
  const raw = isoOrLocalTs.trim();
  // Preserve YYYY-MM-DD local date prefix if present so Monday..Sunday aligns cleanly with week_calendar.csv
  const datePart = raw.slice(0, 10);
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? Date.parse(`${datePart}T00:00:00Z`) : Date.parse(raw);
  const d = new Date(Number.isFinite(ts) ? ts : 0);
  const day = d.getUTCDay();
  const diff = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

/**
 * Causal footfall-normalized, chain-detrended weekly emerging-issue detector (pure TypeScript).
 *
 * Guarantees:
 * - Strict causal boundary: week w uses only rows with mondayWeekStartUtc(created_at) <= w.
 * - Never emits NI01..NI03 non-issues.
 * - Requires >= 2 distinct evidence feedback_ids from that store and week.
 * - Strictly enforces `maxPerWeek` (default = 3, matching official R5 FLAG_BUDGET_PER_WEEK).
 */
export function detectR5WeeklyFlags(args: {
  feedback: readonly R5DetectorFeedbackRow[];
  stores: readonly R5DetectorStoreRow[];
  allWeeks?: readonly string[];
  targetWeeks?: readonly string[];
  maxPerWeek?: number;
  minScore?: number;
  modelVersion?: string;
}): R5WeeklyEmergingFlag[] {
  const maxPerWeek = Math.max(1, Math.floor(args.maxPerWeek ?? R5_FLAG_BUDGET_PER_WEEK));
  const minScore = args.minScore ?? 2.85;
  const modelVersion = args.modelVersion ?? 'rivet-r5-ts-detector-v1';

  const storeNames = new Map<string, string>();
  const storeFootfall = new Map<string, number>();
  let totalChainFootfall = 0;

  for (const s of args.stores) {
    const code = s.store_code.trim().toUpperCase();
    const ff = Math.max(1000, Number(s.avg_weekly_footfall ?? 15000) || 15000);
    storeNames.set(code, s.store_name || code);
    storeFootfall.set(code, ff);
    totalChainFootfall += ff;
  }
  totalChainFootfall = Math.max(totalChainFootfall, 1);
  const meanFf = totalChainFootfall / Math.max(args.stores.length, 1);

  const discoveredWeeks = new Set<string>(args.allWeeks ?? []);
  type BucketItem = R5DetectorFeedbackRow & { effStore: string; rawMatch: boolean; week: string };
  const buckets = new Map<string, BucketItem[]>();
  const counts = new Map<string, number>();
  const chainCounts = new Map<string, number>();
  const issueTypesSet = new Set<string>();

  for (const row of args.feedback) {
    const iid = row.issue_type_id.trim().toUpperCase();
    if (!iid || R5_NON_ISSUE_IDS.has(iid as 'NI01' | 'NI02' | 'NI03')) continue;
    const week = mondayWeekStartUtc(row.created_at);
    if (!args.allWeeks && week) discoveredWeeks.add(week);
    if (args.allWeeks && !discoveredWeeks.has(week)) continue;

    const rawCode = (row.store_id ?? '').trim().toUpperCase();
    const infCode =
      rawCode ||
      (row.inferred_store_code ?? '').trim().toUpperCase() ||
      (inferStoreCodeFromText(row.text, args.stores)?.toUpperCase() ?? '');
    if (!infCode) continue;

    issueTypesSet.add(iid);
    const key = `${week}|${infCode}|${iid}`;
    const item: BucketItem = { ...row, effStore: infCode, rawMatch: Boolean(rawCode), week };
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
    counts.set(key, list.length);
    const cKey = `${week}|${iid}`;
    chainCounts.set(cKey, (chainCounts.get(cKey) ?? 0) + 1);
  }

  const orderedWeeks = [...discoveredWeeks].sort();
  const targetSet = new Set(args.targetWeeks ?? orderedWeeks);
  const allStores = [...storeNames.keys()].sort();
  const issueTypes = [...issueTypesSet].sort();
  const recentFlagged = new Map<string, number>();
  const out: R5WeeklyEmergingFlag[] = [];

  for (let wi = 1; wi < orderedWeeks.length; wi++) {
    const w = orderedWeeks[wi];
    const priorWeeks = orderedWeeks.slice(Math.max(0, wi - 8), wi);

    interface Candidate {
      score: number;
      zScore: number;
      footfallRate: number;
      storeName: string;
      flag: R5WeeklyEmergingFlag;
    }
    const candidates: Candidate[] = [];

    for (const iid of issueTypes) {
      const priorChainTotal = priorWeeks.reduce((acc, pw) => acc + (chainCounts.get(`${pw}|${iid}`) ?? 0), 0);
      const priorChainRatePerFf = priorChainTotal / Math.max(priorWeeks.length * totalChainFootfall, 1);
      const curChainTotal = chainCounts.get(`${w}|${iid}`) ?? 0;
      if (curChainTotal < R5_EVIDENCE_MIN_PER_FLAG) continue;

      for (const sid of allStores) {
        const cur = counts.get(`${w}|${sid}|${iid}`) ?? 0;
        if (cur < R5_EVIDENCE_MIN_PER_FLAG) continue;

        const grp = buckets.get(`${w}|${sid}|${iid}`) ?? [];
        const strong = grp.filter((g) => g.confidence >= 0.25);
        if (strong.length < R5_EVIDENCE_MIN_PER_FLAG) continue;

        const top2Confs = [...strong]
          .map((g) => g.confidence)
          .sort((a, b) => b - a)
          .slice(0, 2);
        const top2Sum = top2Confs[0] + top2Confs[1];
        if (top2Sum < 0.72) continue;

        const ffS = storeFootfall.get(sid) ?? meanFf;
        const histVals = priorWeeks.map((pw) => counts.get(`${pw}|${sid}|${iid}`) ?? 0);
        let storeEst = 0;
        let storeSd = 0;
        if (histVals.length) {
          let ewma = histVals[0];
          for (const v of histVals.slice(1)) ewma = 0.35 * v + 0.65 * ewma;
          const storeMean = histVals.reduce((a, b) => a + b, 0) / histVals.length;
          const varr = histVals.reduce((a, v) => a + (v - storeMean) ** 2, 0) / histVals.length;
          storeSd = Math.sqrt(varr);
          storeEst = 0.55 * ewma + 0.45 * storeMean;
        }

        const chainPriorS = priorChainRatePerFf * ffS;
        const shrink = Math.min(1, histVals.length / 8);
        const baseMu = Math.max(shrink * storeEst + (1 - shrink) * chainPriorS, chainPriorS);

        const peerCur = Math.max(0, curChainTotal - cur);
        const peerFf = Math.max(totalChainFootfall - ffS, 1);
        const peerRate = peerCur / peerFf;
        const peerRatio = priorChainRatePerFf > 0 ? peerRate / Math.max(priorChainRatePerFf, 1e-8) : 1;
        const seasonMult = Math.min(2.25, Math.max(1, peerRatio));
        const expected = Math.max(baseMu * seasonMult, 0.08);

        const sigma = Math.max(storeSd, Math.sqrt(Math.max(expected, 0.2)), 0.48);
        const z = (cur - expected) / sigma;
        const poissonRatio = (cur + 0.2) / (expected + 0.2);

        const nChannels = new Set(grp.map((g) => g.channel)).size;
        const meanTop2Conf = top2Sum / 2;
        const chanBonus = nChannels >= 2 ? 0.55 : 0;
        const volBonus = cur >= 3 ? 0.35 : 0;
        const prevFlagWi = recentFlagged.get(`${sid}|${iid}`);
        const persistence = prevFlagWi !== undefined && wi - prevFlagWi <= 2 ? 0.52 : 1.0;

        const score = (z + 0.55 * Math.log1p(poissonRatio) + chanBonus + volBonus) * meanTop2Conf * persistence;
        if (z < 2.1 || score < minScore) continue;

        const evIds = [...strong]
          .sort(
            (a, b) =>
              Number(b.rawMatch) - Number(a.rawMatch) ||
              b.confidence - a.confidence ||
              a.created_at.localeCompare(b.created_at) ||
              a.feedback_id.localeCompare(b.feedback_id),
          )
          .slice(0, 6)
          .map((g) => g.feedback_id);

        const confVal = Math.round(Math.min(0.99, Math.max(0.35, score / 8.0)) * 1000) / 1000;
        candidates.push({
          score,
          zScore: Math.round(z * 1000) / 1000,
          footfallRate: Math.round((cur / (ffS / 10000)) * 1000) / 1000,
          storeName: storeNames.get(sid) ?? sid,
          flag: {
            as_of_week_start: w,
            store_code: sid,
            issue_type_id: iid,
            confidence: confVal,
            z_score: Math.round(z * 1000) / 1000,
            footfall_rate: Math.round((cur / (ffS / 10000)) * 1000) / 1000,
            evidence_feedback_ids: evIds,
            model_version: modelVersion,
          },
        });
      }
    }

    candidates.sort(
      (a, b) =>
        b.score - a.score ||
        a.storeName.localeCompare(b.storeName) ||
        a.flag.issue_type_id.localeCompare(b.flag.issue_type_id),
    );

    const chosen = candidates.slice(0, maxPerWeek);
    for (const c of chosen) {
      recentFlagged.set(`${c.flag.store_code}|${c.flag.issue_type_id}`, wi);
      if (targetSet.has(w)) out.push(c.flag);
    }
  }

  return out;
}

/**
 * Enforces the official R5 weekly alert budget (`maxPerWeek = 3`) over any list of candidate flags or incidents.
 */
export function capFlagsPerWeek<T extends { as_of_week_start: string; confidence?: number }>(
  flags: readonly T[],
  maxPerWeek = R5_FLAG_BUDGET_PER_WEEK,
): T[] {
  const byWeek = new Map<string, T[]>();
  for (const fl of flags) {
    const list = byWeek.get(fl.as_of_week_start) ?? [];
    list.push(fl);
    byWeek.set(fl.as_of_week_start, list);
  }
  const out: T[] = [];
  for (const week of [...byWeek.keys()].sort()) {
    const sorted = [...(byWeek.get(week) ?? [])].sort((a, b) => Number(b.confidence ?? 0) - Number(a.confidence ?? 0));
    out.push(...sorted.slice(0, Math.max(1, maxPerWeek)));
  }
  return out;
}
