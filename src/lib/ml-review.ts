import { predict, type Model } from '@/ml/nb';
export interface Reviewed { id: string; text: string; stored: string; suggested: string; probability: number; count: number }
/** Stored classifications the model confidently disagrees with: candidates for a human to review. Advisory only; nothing is changed automatically. */
export function findDisagreements(model: Model, rows: { id: string; text: string; category: string | null }[], minProbability = 0.6, limit = 12): Reviewed[] {
  const seen = new Map<string, Reviewed>();   // identical text + same stored category collapses to one row with a count
  for (const r of rows) {
    if (!r.category) continue;
    const [top] = predict(model, r.text, 1);
    if (top.probability < minProbability || top.label === r.category) continue;
    const key = r.category + '\u0000' + r.text.trim().toLowerCase().replace(/\s+/g, ' ');
    const hit = seen.get(key); if (hit) hit.count++; else seen.set(key, { id: r.id, text: r.text, stored: r.category, suggested: top.label, probability: top.probability, count: 1 });
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || b.probability - a.probability || a.id.localeCompare(b.id)).slice(0, limit);
}
