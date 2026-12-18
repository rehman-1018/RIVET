import { normalize, type Category } from '@/engine';
import { DEFAULT_ROUTING, type Department } from '@/pipeline';
import { RECOMMENDATION, categoryLabel } from '@/lib/signals';
import { jaccardTokens, meaningfulTokens, median, round2 } from './shared';
import type { EffectivenessStatus } from './effectiveness';

export type RecommendationSourceType = 'evidence_backed' | 'rule_playbook';

export interface AdvisorTargetIncident {
  id: string;
  title: string;
  storeId: string;
  region: string;
  category: Category | string;
  department: Department | string;
  severity: string;
  summary?: string | null;
  feedbackTexts?: string[];
}

export interface AdvisorHistoricalAction {
  id: string;
  title: string;
  description?: string | null;
  department?: string | null;
}

export interface AdvisorHistoricalOutcome {
  id: string;
  title: string;
  storeId: string;
  region: string;
  category: Category | string;
  department: string;
  resolvedAt: string | null;
  verifiedBy?: string | null;
  resolutionException?: string | null;
  summary?: string | null;
  feedbackTexts?: string[];
  actions: AdvisorHistoricalAction[];
  effectivenessStatus?: EffectivenessStatus;
  hadRecurrence?: boolean;
  hoursToResolve?: number | null;
}

export interface ActionAdvisorOptions {
  minHistoricalSupport?: number;
  maxRecommendations?: number;
}

export interface ActionRecommendationItem {
  key: string;
  sourceType: RecommendationSourceType;
  title: string;
  description: string;
  department: string;
  whySuggested: string;
  supportCount: number;
  verifiedCount: number;
  nonRecurrenceCount: number;
  effectiveCount: number;
  medianResolutionHours: number | null;
  evidenceIncidentIds: string[];
  score: number;
  requiresHumanApproval: true;
  approvalState: 'pending_review';
  limitations: string[];
}

export interface ActionAdviceResult {
  targetIncidentId: string;
  recommendations: ActionRecommendationItem[];
  usedFallbackPlaybook: boolean;
  historicalMatchesFound: number;
  limitations: string[];
}

/**
 * Generates corrective action recommendations ranked by historical resolution & non-recurrence outcomes,
 * clearly separating evidence-backed suggestions from static rule-based fallbacks.
 * Never auto-creates actions without manager/operator review.
 */
export function recommendCorrectiveActions(
  target: AdvisorTargetIncident,
  historicalOutcomes: AdvisorHistoricalOutcome[],
  opts: ActionAdvisorOptions = {},
): ActionAdviceResult {
  const minSupport = Math.max(1, opts.minHistoricalSupport ?? 2);
  const maxRecommendations = Math.max(1, opts.maxRecommendations ?? 3);

  const targetTokens = meaningfulTokens(
    [target.title, target.summary ?? '', ...(target.feedbackTexts ?? [])].join(' '),
  );

  // Consider only completed historical incidents matching the category (or same department + lexical overlap)
  const relevant = historicalOutcomes.filter((h) => {
    if (h.id === target.id || !h.resolvedAt || !h.actions.length) return false;
    if (String(h.category) === String(target.category)) return true;
    if (h.department === target.department) {
      const hTokens = meaningfulTokens([h.title, h.summary ?? '', ...(h.feedbackTexts ?? [])].join(' '));
      return jaccardTokens(targetTokens, hTokens) >= 0.25;
    }
    return false;
  });

  type Bucket = {
    key: string;
    title: string;
    description: string;
    department: string;
    incidentIds: Set<string>;
    verifiedCount: number;
    nonRecurrenceCount: number;
    effectiveCount: number;
    regressedCount: number;
    hours: number[];
    sameStoreHits: number;
    sameRegionHits: number;
    simSum: number;
  };

  const buckets = new Map<string, Bucket>();

  for (const h of relevant) {
    const hTokens = meaningfulTokens([h.title, h.summary ?? '', ...(h.feedbackTexts ?? [])].join(' '));
    const sim = jaccardTokens(targetTokens, hTokens);
    const verified = Boolean(h.verifiedBy) && !h.resolutionException;
    const noRecurrence = h.hadRecurrence === false;
    const effective = h.effectivenessStatus === 'observed_improvement' || h.effectivenessStatus === 'effective' as unknown as EffectivenessStatus;
    const regressed = h.effectivenessStatus === 'possible_relapse' || h.hadRecurrence === true;

    for (const act of h.actions) {
      const normTitle = normalize(act.title);
      if (!normTitle) continue;
      let b = buckets.get(normTitle);
      if (!b) {
        b = {
          key: normTitle,
          title: act.title.trim(),
          description: (act.description ?? '').trim() || act.title.trim(),
          department: act.department ?? h.department ?? String(target.department),
          incidentIds: new Set<string>(),
          verifiedCount: 0,
          nonRecurrenceCount: 0,
          effectiveCount: 0,
          regressedCount: 0,
          hours: [],
          sameStoreHits: 0,
          sameRegionHits: 0,
          simSum: 0,
        };
        buckets.set(normTitle, b);
      }

      if (b.incidentIds.has(h.id)) continue;
      b.incidentIds.add(h.id);
      if (verified) b.verifiedCount++;
      if (noRecurrence) b.nonRecurrenceCount++;
      if (effective) b.effectiveCount++;
      if (regressed) b.regressedCount++;
      if (h.hoursToResolve != null && Number.isFinite(h.hoursToResolve) && h.hoursToResolve >= 0) {
        b.hours.push(h.hoursToResolve);
      }
      if (h.storeId === target.storeId) b.sameStoreHits++;
      if (h.region === target.region) b.sameRegionHits++;
      b.simSum += sim;
    }
  }

  const evidenceBacked: ActionRecommendationItem[] = [];

  for (const b of buckets.values()) {
    const supportCount = b.incidentIds.size;
    if (supportCount < minSupport) continue;

    const avgSim = b.simSum / supportCount;
    const medHours = median(b.hours);
    const nonRecRate = b.nonRecurrenceCount / supportCount;
    const score = round2(
      supportCount * 15 +
        b.effectiveCount * 20 +
        b.nonRecurrenceCount * 12 +
        b.verifiedCount * 8 +
        b.sameStoreHits * 8 +
        b.sameRegionHits * 4 +
        avgSim * 20 -
        b.regressedCount * 18,
    );

    const parts: string[] = [`Used in ${supportCount} resolved ${categoryLabel(String(target.category))} incident(s)`];
    if (b.effectiveCount > 0) parts.push(`${b.effectiveCount} showed post-resolution complaint reduction`);
    if (b.nonRecurrenceCount > 0) parts.push(`${b.nonRecurrenceCount}/${supportCount} had no recorded recurrence`);
    if (b.verifiedCount > 0) parts.push(`${b.verifiedCount} manager-verified with evidence`);
    if (medHours !== null) parts.push(`median ${round2(medHours)}h to resolve`);

    const limitations: string[] = [];
    if (b.verifiedCount < supportCount) {
      limitations.push(`${supportCount - b.verifiedCount} historical case(s) lacked full verified evidence.`);
    }
    if (b.regressedCount > 0) {
      limitations.push(`${b.regressedCount} historical case(s) showed subsequent relapse or recurrence — review details before reusing.`);
    }
    if (nonRecRate < 0.5 && b.effectiveCount === 0) {
      limitations.push('Post-resolution effectiveness data is mixed or incomplete.');
    }

    evidenceBacked.push({
      key: b.key,
      sourceType: 'evidence_backed',
      title: b.title,
      description: b.description,
      department: b.department,
      whySuggested: `${parts.join('; ')}.`,
      supportCount,
      verifiedCount: b.verifiedCount,
      nonRecurrenceCount: b.nonRecurrenceCount,
      effectiveCount: b.effectiveCount,
      medianResolutionHours: medHours !== null ? round2(medHours) : null,
      evidenceIncidentIds: [...b.incidentIds].sort(),
      score,
      requiresHumanApproval: true,
      approvalState: 'pending_review',
      limitations,
    });
  }

  evidenceBacked.sort((a, b) => b.score - a.score || b.supportCount - a.supportCount || a.key.localeCompare(b.key));

  if (evidenceBacked.length > 0) {
    return {
      targetIncidentId: target.id,
      recommendations: evidenceBacked.slice(0, maxRecommendations),
      usedFallbackPlaybook: false,
      historicalMatchesFound: relevant.length,
      limitations: [
        'Historical effectiveness shows observed past outcomes, not guaranteed future resolution; manager review is required before creating an action.',
      ],
    };
  }

  const cat = target.category as Category;
  const playbookText = RECOMMENDATION[cat] ?? RECOMMENDATION.other;
  const playbookDept = DEFAULT_ROUTING[cat] ?? String(target.department ?? 'Store Operations');

  return {
    targetIncidentId: target.id,
    recommendations: [
      {
        key: `playbook:${String(target.category)}`,
        sourceType: 'rule_playbook',
        title: `Standard ${categoryLabel(String(target.category))} response`,
        description: playbookText,
        department: playbookDept,
        whySuggested: `Standard rule-based category playbook (only ${relevant.length} matching historical resolved incident(s) with recorded actions; minimum ${minSupport} matching cases per action required for evidence-backed status).`,
        supportCount: 0,
        verifiedCount: 0,
        nonRecurrenceCount: 0,
        effectiveCount: 0,
        medianResolutionHours: null,
        evidenceIncidentIds: [],
        score: 0,
        requiresHumanApproval: true,
        approvalState: 'pending_review',
        limitations: [
          'This is a deterministic rule-based playbook fallback, not learned from historical store outcomes.',
          'Requires operator/manager review and approval before creating a store task.',
        ],
      },
    ],
    usedFallbackPlaybook: true,
    historicalMatchesFound: relevant.length,
    limitations: [
      `Insufficient historical action outcomes for '${String(target.category)}' (minimum ${minSupport} supporting resolved incidents required); showing standard rule-based playbook instead.`,
    ],
  };
}

export interface InterventionLearningSummary {
  key: string;
  title: string;
  category: string;
  department: string;
  supportCount: number;
  verifiedCount: number;
  effectiveCount: number;
  nonRecurrenceCount: number;
  effectivenessPct: number | null;
  summary: string;
}

/**
 * Computes historical intervention effectiveness strictly from verified resolved incidents.
 * Never fabricates success percentages when fewer than `minSupport` verified outcomes exist.
 */
export function summarizeInterventionLearning(
  historicalOutcomes: AdvisorHistoricalOutcome[],
  opts: { category?: string; minSupport?: number } = {},
): { items: InterventionLearningSummary[]; emptyReason: string | null } {
  const minSupport = Math.max(2, opts.minSupport ?? 2);
  const filtered = opts.category
    ? historicalOutcomes.filter((h) => String(h.category) === String(opts.category))
    : historicalOutcomes;

  const byKey = new Map<
    string,
    {
      title: string;
      category: string;
      department: string;
      incidents: Set<string>;
      verifiedIncidents: Set<string>;
      effectiveIncidents: Set<string>;
      nonRecurrentIncidents: Set<string>;
    }
  >();

  for (const h of filtered) {
    if (!h.resolvedAt || !h.actions.length) continue;
    const isVerified = Boolean(h.verifiedBy) && !h.resolutionException;
    const isEffective = h.effectivenessStatus === 'observed_improvement';
    const noRec = h.hadRecurrence === false;

    for (const a of h.actions) {
      const norm = normalize(a.title);
      if (!norm) continue;
      const mapKey = `${String(h.category)}:${norm}`;
      let cur = byKey.get(mapKey);
      if (!cur) {
        cur = {
          title: a.title.trim(),
          category: String(h.category),
          department: a.department ?? h.department,
          incidents: new Set(),
          verifiedIncidents: new Set(),
          effectiveIncidents: new Set(),
          nonRecurrentIncidents: new Set(),
        };
        byKey.set(mapKey, cur);
      }
      cur.incidents.add(h.id);
      if (isVerified) cur.verifiedIncidents.add(h.id);
      if (isEffective) cur.effectiveIncidents.add(h.id);
      if (noRec) cur.nonRecurrentIncidents.add(h.id);
    }
  }

  const items: InterventionLearningSummary[] = [];
  for (const [key, b] of byKey.entries()) {
    const supportCount = b.incidents.size;
    const verifiedCount = b.verifiedIncidents.size;
    const effectiveCount = b.effectiveIncidents.size;
    const nonRecurrenceCount = b.nonRecurrentIncidents.size;
    const hasEnoughVerified = verifiedCount >= minSupport;
    const effectivenessPct = hasEnoughVerified ? Math.round((nonRecurrenceCount / verifiedCount) * 100) : null;

    items.push({
      key,
      title: b.title,
      category: b.category,
      department: b.department,
      supportCount,
      verifiedCount,
      effectiveCount,
      nonRecurrenceCount,
      effectivenessPct,
      summary: hasEnoughVerified
        ? `${nonRecurrenceCount}/${verifiedCount} verified cases had no recurrence (${effectivenessPct}% non-recurrence rate).`
        : 'Not enough verified historical outcomes to estimate effectiveness.',
    });
  }

  items.sort((a, b) => (b.effectivenessPct ?? -1) - (a.effectivenessPct ?? -1) || b.verifiedCount - a.verifiedCount);
  return {
    items,
    emptyReason: items.some((i) => i.effectivenessPct !== null)
      ? null
      : 'Not enough verified historical outcomes to estimate effectiveness.',
  };
}
