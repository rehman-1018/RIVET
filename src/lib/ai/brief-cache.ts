import type { OrchestratedBrief } from '@/lib/ai/orchestrator';

const CACHE_TTL_MS = 30_000;
const MAX_CACHE_ENTRIES = 100;
const scopedBriefCache = new Map<string, { at: number; brief: OrchestratedBrief }>();

export function getCachedScopedBrief(key: string): OrchestratedBrief | null {
  const hit = scopedBriefCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= CACHE_TTL_MS) {
    scopedBriefCache.delete(key);
    return null;
  }
  return hit.brief;
}

export function setCachedScopedBrief(key: string, brief: OrchestratedBrief): void {
  if (scopedBriefCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = scopedBriefCache.keys().next().value;
    if (oldestKey) scopedBriefCache.delete(oldestKey);
  }
  scopedBriefCache.set(key, { at: Date.now(), brief });
}

export function clearScopedBriefCache(): void {
  scopedBriefCache.clear();
}
