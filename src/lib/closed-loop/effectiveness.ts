import type { Category } from '@/engine';
import { DAY_MS, clamp, datasetAnchorMs, round2, safeMs, type ConfidenceLevel } from './shared';

export type EffectivenessStatus =
  | 'observed_improvement'
  | 'no_significant_change'
  | 'possible_relapse'
  | 'insufficient_data';

export interface EffectivenessIncidentInput {
  id: string;
  title: string;
  storeId: string;
  storeCode?: string;
  category: Category | string;
  department?: string;
  firstDetectedAt: string;
  resolvedAt: string | null;
  status: string;
  verificationStatus?: string | null;
  verifiedBy?: string | null;
  resolutionException?: string | null;
  isDemo?: boolean;
}

export interface EffectivenessFeedbackInput {
  id: string;
  storeId: string;
  category: Category | string | null;
  timestamp: string;
  isDuplicate?: boolean;
  actionable?: string | null;
}

export interface EffectivenessActionInput {
  id: string;
  title: string;
  status: string;
}

export interface EffectivenessOptions {
  windowDays?: number;
  minPreCount?: number;
  minPostDays?: number;
  datasetEndAt?: string | Date | null;
  asOf?: string | Date | null;
}

export interface EffectivenessAssessment {
  incidentId: string;
  status: EffectivenessStatus;
  confidence: ConfidenceLevel;
  summary: string;
  facts: {
    windowDays: number;
    preStartAt: string | null;
    resolvedAt: string | null;
    postEndAt: string | null;
    observedPreDays: number;
    observedPostDays: number;
    beforeCount: number;
    afterCount: number;
    beforeDailyRate: number | null;
    afterDailyRate: number | null;
    relativeChangePct: number | null;
    storePostActivityCount: number;
    linkedActionCount: number;
    managerVerified: boolean;
    usedException: boolean;
    supportingFeedbackIds: string[];
  };
  limitations: string[];
  isDemo: boolean;
  causalClaimMade: false;
}

const OBSERVATION_CAVEAT =
  'Comparison measures complaint frequency before vs. after resolution at the same store and category; it is observational only and does not prove a corrective action was the sole cause.';

/**
 * Evaluates post-resolution complaint trends cleanly without fabricating causal attribution or misclassifying
 * truncated demo/historical windows as 100% improvements.
 */
export function evaluateResolutionEffectiveness(
  incident: EffectivenessIncidentInput,
  feedback: EffectivenessFeedbackInput[],
  actions: EffectivenessActionInput[] = [],
  opts: EffectivenessOptions = {},
): EffectivenessAssessment {
  const windowDays = clamp(Math.round(opts.windowDays ?? 7), 3, 30);
  const minPreCount = Math.max(1, opts.minPreCount ?? 3);
  const minPostDays = clamp(Math.round(opts.minPostDays ?? Math.min(5, windowDays)), 2, windowDays);
  const isDemo = Boolean(incident.isDemo);
  const managerVerified = Boolean(incident.verifiedBy) || incident.verificationStatus === 'approved';
  const usedException = Boolean(incident.resolutionException);

  const baseFail = (summary: string, limitations: string[]): EffectivenessAssessment => ({
    incidentId: incident.id,
    status: 'insufficient_data',
    confidence: 'none',
    summary,
    facts: {
      windowDays,
      preStartAt: null,
      resolvedAt: incident.resolvedAt,
      postEndAt: null,
      observedPreDays: 0,
      observedPostDays: 0,
      beforeCount: 0,
      afterCount: 0,
      beforeDailyRate: null,
      afterDailyRate: null,
      relativeChangePct: null,
      storePostActivityCount: 0,
      linkedActionCount: actions.length,
      managerVerified,
      usedException,
      supportingFeedbackIds: [],
    },
    limitations: [OBSERVATION_CAVEAT, ...limitations],
    isDemo,
    causalClaimMade: false,
  });

  if (incident.status !== 'resolved') {
    return baseFail('Resolution effectiveness is evaluated only after an incident is marked resolved.', [
      `Incident status is currently '${incident.status}'.`,
    ]);
  }

  const resolvedMs = safeMs(incident.resolvedAt);
  const firstMs = safeMs(incident.firstDetectedAt);
  if (resolvedMs === null || firstMs === null) {
    return baseFail('Missing valid detection or resolution timestamps for pre/post comparison.', [
      'Both firstDetectedAt and resolvedAt timestamps are required.',
    ]);
  }

  const storeFeedback = feedback.filter((f) => f.storeId === incident.storeId && !f.isDuplicate);
  const explicitEndMs = safeMs(opts.datasetEndAt);
  const anchorMs =
    explicitEndMs ?? datasetAnchorMs(storeFeedback.map((f) => f.timestamp), opts.asOf) ?? safeMs(opts.asOf);

  const postEndMs = anchorMs !== null ? Math.min(resolvedMs + windowDays * DAY_MS, anchorMs) : resolvedMs;
  const observedPostDays = postEndMs > resolvedMs ? round2((postEndMs - resolvedMs) / DAY_MS) : 0;

  const preStartMs = Math.min(firstMs, resolvedMs - windowDays * DAY_MS);
  const observedPreDays = Math.max(1, round2((resolvedMs - preStartMs) / DAY_MS));

  const matchingFeedback = storeFeedback.filter(
    (f) => f.category === incident.category && (f.actionable == null || f.actionable === 'actionable'),
  );

  const beforeItems: EffectivenessFeedbackInput[] = [];
  const afterItems: EffectivenessFeedbackInput[] = [];
  let storePostActivityCount = 0;

  for (const f of storeFeedback) {
    const t = safeMs(f.timestamp);
    if (t !== null && t > resolvedMs && t <= postEndMs) storePostActivityCount++;
  }

  for (const f of matchingFeedback) {
    const t = safeMs(f.timestamp);
    if (t === null) continue;
    if (t >= preStartMs && t <= resolvedMs) beforeItems.push(f);
    else if (t > resolvedMs && t <= postEndMs) afterItems.push(f);
  }

  const beforeCount = beforeItems.length;
  const afterCount = afterItems.length;
  const beforeDailyRate = round2(beforeCount / observedPreDays);
  const afterDailyRate = observedPostDays > 0 ? round2(afterCount / observedPostDays) : null;
  const relativeChangePct =
    afterDailyRate !== null && beforeDailyRate > 0
      ? round2(((afterDailyRate - beforeDailyRate) / beforeDailyRate) * 100)
      : null;

  const limitations: string[] = [OBSERVATION_CAVEAT];
  if (!managerVerified) {
    limitations.push('Incident resolution lacks approved verification evidence.');
  }
  if (usedException) {
    limitations.push('Resolved under an administrative exception without approved physical evidence.');
  }
  if (isDemo) {
    limitations.push('Evaluated on demonstration dataset records.');
  }
  if (actions.length === 0) {
    limitations.push('No formal corrective action rows are linked to this incident.');
  }

  const supportingFeedbackIds = [...beforeItems, ...afterItems].slice(0, 50).map((f) => f.id);

  if (observedPostDays < minPostDays) {
    limitations.push(
      `Only ${observedPostDays} post-resolution day(s) are covered by available store data (minimum ${minPostDays} required).`,
    );
    return {
      incidentId: incident.id,
      status: 'insufficient_data',
      confidence: 'none',
      summary: `Insufficient post-resolution data: only ${observedPostDays} day(s) observed after resolution (${beforeCount} complaints before vs. ${afterCount} after).`,
      facts: {
        windowDays,
        preStartAt: new Date(preStartMs).toISOString(),
        resolvedAt: new Date(resolvedMs).toISOString(),
        postEndAt: postEndMs > resolvedMs ? new Date(postEndMs).toISOString() : null,
        observedPreDays,
        observedPostDays,
        beforeCount,
        afterCount,
        beforeDailyRate,
        afterDailyRate,
        relativeChangePct,
        storePostActivityCount,
        linkedActionCount: actions.length,
        managerVerified,
        usedException,
        supportingFeedbackIds,
      },
      limitations,
      isDemo,
      causalClaimMade: false,
    };
  }

  if (beforeCount < minPreCount) {
    limitations.push(
      `Pre-resolution baseline has only ${beforeCount} independent actionable report(s) (minimum ${minPreCount} required for reliable rate comparison).`,
    );
    return {
      incidentId: incident.id,
      status: 'insufficient_data',
      confidence: 'limited',
      summary: `Insufficient baseline volume before resolution (${beforeCount} reports in ${observedPreDays}d vs. ${afterCount} reports in ${observedPostDays}d post-resolution).`,
      facts: {
        windowDays,
        preStartAt: new Date(preStartMs).toISOString(),
        resolvedAt: new Date(resolvedMs).toISOString(),
        postEndAt: new Date(postEndMs).toISOString(),
        observedPreDays,
        observedPostDays,
        beforeCount,
        afterCount,
        beforeDailyRate,
        afterDailyRate,
        relativeChangePct,
        storePostActivityCount,
        linkedActionCount: actions.length,
        managerVerified,
        usedException,
        supportingFeedbackIds,
      },
      limitations,
      isDemo,
      causalClaimMade: false,
    };
  }

  if (storePostActivityCount === 0) {
    limitations.push('No feedback of any kind was recorded at this store in the post-resolution window; drop may reflect missing ingestion coverage.');
  }

  let status: EffectivenessStatus;
  let summary: string;
  const postRate = afterDailyRate ?? 0;

  if (postRate >= beforeDailyRate * 0.85 || (afterCount >= 3 && (relativeChangePct ?? 0) > -20)) {
    status = 'possible_relapse';
    summary = `Possible relapse observed: complaints averaged ${postRate}/day over ${observedPostDays}d after resolution vs. ${beforeDailyRate}/day over ${observedPreDays}d prior (${afterCount} vs. ${beforeCount} reports).`;
  } else if ((relativeChangePct ?? 0) <= -40) {
    status = 'observed_improvement';
    summary = `Observed improvement: independent ${incident.category} complaints fell by ${Math.abs(relativeChangePct ?? 0)}% (${beforeDailyRate}/day over ${observedPreDays}d prior to ${postRate}/day over ${observedPostDays}d post-resolution).`;
  } else {
    status = 'no_significant_change';
    summary = `Mixed/modest change: complaints shifted from ${beforeDailyRate}/day (${beforeCount} prior) to ${postRate}/day (${afterCount} in ${observedPostDays}d post-resolution).`;
  }

  const confidence: ConfidenceLevel =
    storePostActivityCount === 0
      ? 'limited'
      : observedPostDays >= windowDays && beforeCount >= 5 && managerVerified && !usedException
        ? 'strong'
        : 'moderate';

  return {
    incidentId: incident.id,
    status,
    confidence,
    summary,
    facts: {
      windowDays,
      preStartAt: new Date(preStartMs).toISOString(),
      resolvedAt: new Date(resolvedMs).toISOString(),
      postEndAt: new Date(postEndMs).toISOString(),
      observedPreDays,
      observedPostDays,
      beforeCount,
      afterCount,
      beforeDailyRate,
      afterDailyRate,
      relativeChangePct,
      storePostActivityCount,
      linkedActionCount: actions.length,
      managerVerified,
      usedException,
      supportingFeedbackIds,
    },
    limitations,
    isDemo,
    causalClaimMade: false,
  };
}
