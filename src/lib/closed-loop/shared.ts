import { normalize } from '@/engine';

export const DAY_MS = 86_400_000;

export type ConfidenceLevel = 'strong' | 'moderate' | 'limited' | 'none';

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'was', 'were', 'are', 'but',
  'not', 'been', 'being', 'into', 'very', 'more', 'most', 'also', 'near', 'around', 'over', 'some',
  'store', 'mart', 'demo', 'customer', 'customers', 'staff', 'issue', 'problem', 'report', 'reports',
  'hai', 'nahi', 'nhi', 'bahut', 'bohot', 'aahe', 'khup', 'illa', 'romba', 'please', 'plz',
]);

/** Parses an ISO timestamp safely to epoch ms, returning null on invalid/missing input. */
export function safeMs(iso: string | Date | null | undefined): number | null {
  if (!iso) return null;
  const t = iso instanceof Date ? iso.getTime() : Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/** Extracts normalized, non-filler operational tokens for transparent similarity & shared-cause matching. */
export function meaningfulTokens(text: string | null | undefined): string[] {
  if (!text) return [];
  const words = normalize(text)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)];
}

/** Deterministic Jaccard overlap over two pre-extracted token lists. */
export function jaccardTokens(a: readonly string[], b: readonly string[]): number {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const x of setA) if (setB.has(x)) inter++;
  const union = setA.size + setB.size - inter;
  return union === 0 ? 0 : inter / union;
}

/**
 * Finds the newest valid timestamp in a dataset (clamped to `asOf` when supplied) so sparse or
 * historical demo windows are evaluated against actual ingested activity rather than empty wall-clock gaps.
 */
export function datasetAnchorMs(
  timestamps: (string | null | undefined)[],
  asOf?: string | Date | null,
): number | null {
  let max: number | null = null;
  for (const ts of timestamps) {
    const t = safeMs(ts);
    if (t !== null && (max === null || t > max)) max = t;
  }
  const cap = safeMs(asOf);
  if (max !== null && cap !== null) return Math.min(max, cap);
  return max ?? cap;
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
