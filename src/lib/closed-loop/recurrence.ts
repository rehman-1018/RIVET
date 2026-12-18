import type { Category } from '@/engine';
import { DAY_MS, jaccardTokens, meaningfulTokens, round2, safeMs, type ConfidenceLevel } from './shared';

export interface RecurrenceTargetInput {
  id: string;
  title: string;
  storeId: string;
  storeCode?: string;
  category: Category | string;
  department?: string;
  firstDetectedAt: string;
  lastObservedAt: string;
  summary?: string | null;
  feedbackTexts?: string[];
}

export interface ResolvedIncidentInput {
  id: string;
  title: string;
  storeId: string;
  storeCode?: string;
  category: Category | string;
  department?: string;
  status: string;
  firstDetectedAt: string;
  resolvedAt: string | null;
  resolutionNote?: string | null;
  resolutionException?: string | null;
  verificationStatus?: string | null;
  summary?: string | null;
  feedbackTexts?: string[];
  actions?: { id: string; title: string; department?: string }[];
}

export interface RecurrenceOptions {
  maxLookbackDays?: number;
  minScore?: number;
  maxCandidates?: number;
}

export interface RecurrenceCandidate {
  targetIncidentId: string;
  priorIncidentId: string;
  priorTitle: string;
  storeId: string;
  category: string;
  priorDepartment: string | null;
  resolvedAt: string;
  daysSinceResolution: number;
  score: number;
  confidence: Exclude<ConfidenceLevel, 'none'>;
  textSimilarity: number;
  sharedTerms: string[];
  matchReasons: string[];
  priorActions: { id: string; title: string; department?: string }[];
  priorResolutionNote: string | null;
  priorVerificationStatus: string | null;
  requiresManagerConfirmation: true;
  autoReopened: false;
  explanation: string;
}

export interface RecurrenceAnalysisResult {
  targetIncidentId: string;
  candidates: RecurrenceCandidate[];
  limitations: string[];
}

function buildTextCorpus(title: string, summary?: string | null, feedbackTexts: string[] = []): string[] {
  return meaningfulTokens([title, summary ?? '', ...feedbackTexts].join(' '));
}

/**
 * Compares an active/new incident against previously resolved incidents at the same store.
 * Returns ranked candidates requiring explicit manager confirmation — never reopens incidents automatically.
 */
export function detectRecurrenceCandidates(
  target: RecurrenceTargetInput,
  resolvedHistory: ResolvedIncidentInput[],
  opts: RecurrenceOptions = {},
): RecurrenceAnalysisResult {
  const maxLookbackDays = Math.max(1, opts.maxLookbackDays ?? 90);
  const minScore = opts.minScore ?? 0.45;
  const maxCandidates = Math.max(1, opts.maxCandidates ?? 5);
  const limitations: string[] = [];

  const targetFirstMs = safeMs(target.firstDetectedAt) ?? safeMs(target.lastObservedAt);
  if (targetFirstMs === null) {
    return {
      targetIncidentId: target.id,
      candidates: [],
      limitations: ['Target incident lacks valid detection timestamps.'],
    };
  }

  const targetTokens = buildTextCorpus(target.title, target.summary, target.feedbackTexts);
  if ((target.feedbackTexts?.length ?? 0) === 0 && !target.summary) {
    limitations.push('No detailed feedback text provided on target incident; similarity relies on title and metadata.');
  }

  const candidates: RecurrenceCandidate[] = [];

  for (const prior of resolvedHistory) {
    if (prior.id === target.id || prior.status !== 'resolved') continue;
    if (prior.storeId !== target.storeId) continue;

    const priorResolvedMs = safeMs(prior.resolvedAt);
    if (priorResolvedMs === null || targetFirstMs < priorResolvedMs) continue;

    const daysSince = round2((targetFirstMs - priorResolvedMs) / DAY_MS);
    if (daysSince > maxLookbackDays) continue;

    const sameCategory = prior.category === target.category;
    const sameDept = Boolean(target.department && prior.department && target.department === prior.department);
    if (!sameCategory && !sameDept) continue;

    const priorTokens = buildTextCorpus(prior.title, prior.summary, prior.feedbackTexts);
    const textSimilarity = round2(jaccardTokens(targetTokens, priorTokens));
    const priorSet = new Set(priorTokens);
    const sharedTerms = targetTokens.filter((t) => priorSet.has(t)).slice(0, 8);

    // Same-store base (0.35) + category/department alignment + lexical overlap + recency
    let score = 0.35;
    const matchReasons = ['Same store'];

    if (sameCategory) {
      score += 0.3;
      matchReasons.push(`Same category (${target.category})`);
    } else if (sameDept) {
      score += 0.15;
      matchReasons.push(`Same department (${target.department})`);
    }

    if (textSimilarity > 0) {
      score += round2(textSimilarity * 0.25);
      if (sharedTerms.length > 0) {
        matchReasons.push(`Shared terms (${sharedTerms.slice(0, 4).join(', ')})`);
      }
    }

    if (daysSince <= 14) {
      score += 0.1;
      matchReasons.push(`Reappeared within ${Math.ceil(daysSince)} day(s) of resolution`);
    } else if (daysSince <= 30) {
      score += 0.07;
      matchReasons.push(`Reappeared ${Math.round(daysSince)} days after resolution`);
    } else if (daysSince <= 60) {
      score += 0.04;
      matchReasons.push(`Reappeared ${Math.round(daysSince)} days after resolution`);
    }

    score = round2(Math.min(1, score));
    if (score < minScore) continue;

    const confidence: Exclude<ConfidenceLevel, 'none'> =
      sameCategory && (textSimilarity >= 0.25 || daysSince <= 14)
        ? 'strong'
        : score >= 0.6
          ? 'moderate'
          : 'limited';

    candidates.push({
      targetIncidentId: target.id,
      priorIncidentId: prior.id,
      priorTitle: prior.title,
      storeId: target.storeId,
      category: String(prior.category),
      priorDepartment: prior.department ?? null,
      resolvedAt: new Date(priorResolvedMs).toISOString(),
      daysSinceResolution: daysSince,
      score,
      confidence,
      textSimilarity,
      sharedTerms,
      matchReasons,
      priorActions: prior.actions ?? [],
      priorResolutionNote: prior.resolutionNote ?? null,
      priorVerificationStatus: prior.verificationStatus ?? null,
      requiresManagerConfirmation: true,
      autoReopened: false,
      explanation: `Matches resolved incident "${prior.title}" from ${Math.round(daysSince)} day(s) ago (${matchReasons.join('; ')}). Confirm recurrence before reopening or linking.`,
    });
  }

  candidates.sort(
    (a, b) => b.score - a.score || a.daysSinceResolution - b.daysSinceResolution || a.priorIncidentId.localeCompare(b.priorIncidentId),
  );

  return {
    targetIncidentId: target.id,
    candidates: candidates.slice(0, maxCandidates),
    limitations,
  };
}
