import type { Category } from '@/engine';
import { ACTIVE_STATUSES } from '@/lib/filters';
import { DAY_MS, jaccardTokens, meaningfulTokens, round2, safeMs, type ConfidenceLevel } from './shared';

export interface CrossStoreFeedbackSample {
  id: string;
  text: string;
  channel: string;
  timestamp: string;
}

export interface CrossStoreIncidentInput {
  id: string;
  title: string;
  storeId: string;
  storeCode: string;
  storeName?: string;
  region: string;
  category: Category | string;
  department: string;
  severity: string;
  status: string;
  firstDetectedAt: string;
  lastObservedAt: string;
  observedCount: number;
  summary?: string | null;
  feedbackSamples?: CrossStoreFeedbackSample[];
}

export interface CrossStoreMetaInput {
  id?: string;
  storeCode: string;
  storeName?: string;
  region: string;
  city?: string;
  metadata?: Record<string, unknown> | null;
}

export interface CrossStoreOptions {
  overlapWindowDays?: number;
  minStores?: number;
  includeResolved?: boolean;
  /** Optional RLS/scope guard: when provided, member incident details outside scope are redacted to aggregate peer count only. */
  allowedStoreIds?: readonly string[] | null;
  allowedRegion?: string | null;
}

export interface CrossStoreCluster {
  clusterId: string;
  category: string;
  department: string;
  regions: string[];
  storeCount: number;
  visibleStoreCount: number;
  outOfScopePeerCount: number;
  incidentIds: string[];
  visibleStoreCodes: string[];
  windowStartAt: string;
  windowEndAt: string;
  avgTextSimilarity: number;
  sharedTerms: string[];
  availableMetadataMatches: string[];
  channelsObserved: string[];
  confidence: Exclude<ConfidenceLevel, 'none'>;
  possibleSharedCauses: string[];
  supportingExcerpts: { incidentId: string; storeCode: string; channel: string; text: string }[];
  limitations: string[];
}

export interface CrossStoreAnalysisResult {
  clusters: CrossStoreCluster[];
  scopeApplied: boolean;
  limitations: string[];
}

const KNOWN_METADATA_KEYS = ['hub', 'supplier_tags', 'sku_tags', 'equipment_type', 'vendor'] as const;

function incidentTokens(i: CrossStoreIncidentInput): string[] {
  const sampleText = (i.feedbackSamples ?? []).map((s) => s.text).join(' ');
  return meaningfulTokens(`${i.title} ${i.summary ?? ''} ${sampleText}`);
}

function isAuthorized(i: CrossStoreIncidentInput, opts: CrossStoreOptions): boolean {
  if (opts.allowedStoreIds && opts.allowedStoreIds.length > 0 && !opts.allowedStoreIds.includes(i.storeId)) return false;
  if (opts.allowedStoreIds && opts.allowedStoreIds.length === 0) return false;
  if (opts.allowedRegion && i.region !== opts.allowedRegion) return false;
  return true;
}

/**
 * Connects related incidents across multiple branches using only stored incident, feedback,
 * and optional store metadata. Never fabricates supplier, SKU, or asset links.
 */
export function detectCrossStoreClusters(
  incidents: CrossStoreIncidentInput[],
  stores: CrossStoreMetaInput[],
  opts: CrossStoreOptions = {},
): CrossStoreAnalysisResult {
  const overlapWindowMs = Math.max(1, opts.overlapWindowDays ?? 14) * DAY_MS;
  const minStores = Math.max(2, opts.minStores ?? 2);
  const scopeApplied = opts.allowedStoreIds != null || Boolean(opts.allowedRegion);

  const pool = incidents.filter((i) => opts.includeResolved || ACTIVE_STATUSES.includes(i.status));
  const storeMetaByCode = new Map(stores.map((s) => [s.storeCode, s]));

  const byCategory = new Map<string, CrossStoreIncidentInput[]>();
  for (const inc of pool) {
    const key = String(inc.category);
    byCategory.set(key, [...(byCategory.get(key) ?? []), inc]);
  }

  const clusters: CrossStoreCluster[] = [];
  const globalLimitations: string[] = [];

  const anyCustomMeta = stores.some(
    (s) => s.metadata && KNOWN_METADATA_KEYS.some((k) => s.metadata && s.metadata[k] != null),
  );
  if (!anyCustomMeta) {
    globalLimitations.push(
      'No supplier, SKU, or equipment asset metadata is present in store records; shared causes are inferred strictly from category, timing, and reported feedback text.',
    );
  }

  for (const [category, list] of [...byCategory.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    // Group overlapping incidents chronologically via sweep-line on [firstDetectedAt, lastObservedAt]
    const parsed = list
      .map((inc) => ({
        inc,
        start: safeMs(inc.firstDetectedAt) ?? 0,
        end: safeMs(inc.lastObservedAt) ?? safeMs(inc.firstDetectedAt) ?? 0,
      }))
      .sort((a, b) => a.start - b.start || a.inc.storeCode.localeCompare(b.inc.storeCode));

    const groups: (typeof parsed)[] = [];
    for (const item of parsed) {
      const target = groups.find((g) => {
        const gMaxEnd = Math.max(...g.map((x) => x.end));
        return item.start <= gMaxEnd + overlapWindowMs;
      });
      if (target) target.push(item);
      else groups.push([item]);
    }

    for (const g of groups) {
      const allStores = new Set(g.map((x) => x.inc.storeId));
      if (allStores.size < minStores) continue;

      const visibleMembers = g.filter((x) => isAuthorized(x.inc, opts)).map((x) => x.inc);
      const visibleStores = new Set(visibleMembers.map((m) => m.storeId));
      if (scopeApplied && visibleStores.size === 0) continue;

      const outOfScopePeerCount = scopeApplied ? allStores.size - visibleStores.size : 0;
      const evidencePool = scopeApplied ? visibleMembers : g.map((x) => x.inc);

      // Compute lexical overlap exclusively on visible records so private feedback is never leaked across scopes
      const perStoreTokens = new Map<string, Set<string>>();
      for (const m of evidencePool) {
        const toks = incidentTokens(m);
        const cur = perStoreTokens.get(m.storeCode) ?? new Set<string>();
        toks.forEach((t) => cur.add(t));
        perStoreTokens.set(m.storeCode, cur);
      }

      const termStoreFreq = new Map<string, number>();
      for (const set of perStoreTokens.values()) {
        for (const t of set) termStoreFreq.set(t, (termStoreFreq.get(t) ?? 0) + 1);
      }
      const sharedTerms = [...termStoreFreq.entries()]
        .filter(([, cnt]) => cnt >= 2)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 8)
        .map(([t]) => t);

      const storeTokenLists = [...perStoreTokens.values()].map((s) => [...s]);
      let simSum = 0;
      let pairs = 0;
      for (let i = 0; i < storeTokenLists.length; i++) {
        for (let j = i + 1; j < storeTokenLists.length; j++) {
          simSum += jaccardTokens(storeTokenLists[i], storeTokenLists[j]);
          pairs++;
        }
      }
      const avgTextSimilarity = pairs > 0 ? round2(simSum / pairs) : 0;

      // Check genuinely populated metadata across visible stores
      const metaHits: string[] = [];
      for (const k of KNOWN_METADATA_KEYS) {
        const vals = new Map<string, number>();
        for (const sc of visibleStores.size ? [...new Set(evidencePool.map((m) => m.storeCode))] : []) {
          const raw = storeMetaByCode.get(sc)?.metadata?.[k];
          if (typeof raw === 'string' && raw.trim()) vals.set(raw.trim(), (vals.get(raw.trim()) ?? 0) + 1);
          else if (Array.isArray(raw)) {
            raw.forEach((v) => {
              if (typeof v === 'string' && v.trim()) vals.set(v.trim(), (vals.get(v.trim()) ?? 0) + 1);
            });
          }
        }
        for (const [val, cnt] of vals) {
          if (cnt >= 2) metaHits.push(`${k}:${val} (${cnt} stores)`);
        }
      }

      const channelsObserved = [
        ...new Set(evidencePool.flatMap((m) => (m.feedbackSamples ?? []).map((s) => s.channel))),
      ].sort();
      const supportingExcerpts = evidencePool
        .flatMap((m) =>
          (m.feedbackSamples ?? []).slice(0, 2).map((s) => ({
            incidentId: m.id,
            storeCode: m.storeCode,
            channel: s.channel,
            text: s.text,
          })),
        )
        .slice(0, 6);

      const startMs = Math.min(...g.map((x) => x.start));
      const endMs = Math.max(...g.map((x) => x.end));

      const confidence: Exclude<ConfidenceLevel, 'none'> =
        allStores.size >= 3 && (avgTextSimilarity >= 0.2 || sharedTerms.length >= 2) && channelsObserved.length >= 2
          ? 'strong'
          : sharedTerms.length >= 1 || metaHits.length > 0 || allStores.size >= 3
            ? 'moderate'
            : 'limited';

      const possibleSharedCauses: string[] = [];
      if (sharedTerms.length > 0) {
        possibleSharedCauses.push(
          `Multiple branches independently mention similar symptoms (${sharedTerms.slice(0, 4).join(', ')}); investigate shared upstream process, provider, or equipment common to these stores.`,
        );
      } else {
        possibleSharedCauses.push(
          `Concurrent ${category} incidents across ${allStores.size} branches within ${Math.max(1, Math.ceil((endMs - startMs) / DAY_MS))} day(s); review regional rollout or operational overlap.`,
        );
      }
      if (metaHits.length > 0) {
        possibleSharedCauses.push(`Shared recorded store attribute(s): ${metaHits.join(', ')}.`);
      }

      const limitations: string[] = [];
      if (scopeApplied && outOfScopePeerCount > 0) {
        limitations.push(
          `${outOfScopePeerCount} additional peer store(s) experienced overlapping ${category} activity; details are withheld by store/region access permissions.`,
        );
      }
      if (supportingExcerpts.length === 0) {
        limitations.push('No detailed feedback text samples attached; correlation is based on category and timing only.');
      }

      const visibleCodes = [...new Set(evidencePool.map((m) => m.storeCode))].sort();
      clusters.push({
        clusterId: `${category}:${new Date(startMs).toISOString().slice(0, 10)}:${visibleCodes[0] ?? 'scoped'}`,
        category,
        department: evidencePool[0]?.department ?? g[0].inc.department,
        regions: [...new Set(evidencePool.map((m) => m.region))].sort(),
        storeCount: allStores.size,
        visibleStoreCount: visibleStores.size,
        outOfScopePeerCount,
        incidentIds: evidencePool.map((m) => m.id),
        visibleStoreCodes: visibleCodes,
        windowStartAt: new Date(startMs).toISOString(),
        windowEndAt: new Date(endMs).toISOString(),
        avgTextSimilarity,
        sharedTerms,
        availableMetadataMatches: metaHits,
        channelsObserved,
        confidence,
        possibleSharedCauses,
        supportingExcerpts,
        limitations,
      });
    }
  }

  clusters.sort(
    (a, b) => b.storeCount - a.storeCount || b.avgTextSimilarity - a.avgTextSimilarity || a.clusterId.localeCompare(b.clusterId),
  );

  return { clusters, scopeApplied, limitations: globalLimitations };
}
