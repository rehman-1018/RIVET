import { normalize } from '@/engine';
import { getTaxonomyEntry, R5_NON_ISSUE_IDS, type R5IssueTypeId } from './r5-taxonomy';

export interface DedupeCandidate {
  id: string;
  store_code: string | null;
  issue_type_id: string | null;
  channel: string;
  timestamp: string;
  text: string;
}

export interface DedupeMatch {
  primaryId: string;
  matchedId: string;
  store_code: string;
  issue_type_id: string;
  confidence: number;
  relation: 'duplicate' | 'related_uncertain';
  needsReview: boolean;
  reasons: string[];
}

export interface CrossChannelCluster {
  clusterId: string;
  primaryId: string;
  memberIds: string[];
  channels: string[];
  store_code: string;
  issue_type_id: string;
  confidence: number;
  needsReview: boolean;
}

const STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'was', 'were', 'are', 'not', 'but', 'from', 'have',
  'had', 'very', 'here', 'agent', 'customer', 'saffron', 'retail', 'store', 'branch', 'please',
  'hai', 'nahi', 'nhi', 'mein', 'ka', 'ki', 'ko', 'se', 'aur', 'par', 'kya', 'tha', 'thi',
]);

const PRODUCT_TOKENS = new Set([
  'milk', 'dudh', 'curd', 'paneer', 'atta', 'rice', 'rava', 'maida', 'toor', 'dal', 'oil', 'bread',
  'biscuits', 'eggs', 'eggless', 'cake', 'tomato', 'tomatoes', 'banana', 'bananas', 'guava', 'ice',
  'cream', 'freezer', 'chiller', 'ac', 'pos', 'upi', 'card', 'otp', 'coupon', 'points', 'lift',
  'escalator', 'washroom', 'bakery', 'cockroach', 'rat', 'veg', 'sesame', 'onion', 'onions',
]);

function significantTokens(text: string): Set<string> {
  const words = normalize(text)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOP.has(w));
  return new Set(words);
}

function tokenCosine(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / Math.sqrt(a.size * b.size);
}

/**
 * Cross-channel deduplication across online_review, in_app, staff_shift_note, call_centre_ticket, and qr_feedback.
 * Requires matching store + issue_type_id + <= 72h proximity + shared product/semantic context, never merging unrelated
 * issues and flagging borderline matches (`0.45..0.77`) with `needsReview: true` while preserving every original record.
 */
export function detectCrossChannelDuplicates(
  rows: readonly DedupeCandidate[],
  opts: { maxGapHours?: number } = {},
): { clusters: CrossChannelCluster[]; matches: DedupeMatch[] } {
  const maxGapMs = (opts.maxGapHours ?? 72) * 36e5;
  const sorted = [...rows]
    .filter((r) => {
      if (!r.store_code || !r.issue_type_id) return false;
      const iid = r.issue_type_id.toUpperCase() as R5IssueTypeId;
      return !!getTaxonomyEntry(iid) && !R5_NON_ISSUE_IDS.has(iid);
    })
    .map((r) => ({ ...r, t: Date.parse(r.timestamp), tokens: significantTokens(r.text) }))
    .filter((r) => !Number.isNaN(r.t))
    .sort((a, b) => a.t - b.t || a.id.localeCompare(b.id));

  const byBucket = new Map<string, typeof sorted>();
  for (const r of sorted) {
    const k = `${r.store_code}|${r.issue_type_id!.toUpperCase()}`;
    const list = byBucket.get(k) ?? [];
    list.push(r);
    byBucket.set(k, list);
  }

  const matches: DedupeMatch[] = [];
  const clusters: CrossChannelCluster[] = [];

  for (const [bucketKey, group] of byBucket.entries()) {
    if (group.length < 2) continue;
    const [storeCode, issueTypeId] = bucketKey.split('|');
    const used = new Set<string>();

    for (let i = 0; i < group.length; i++) {
      const anchor = group[i];
      if (used.has(anchor.id)) continue;

      const memberIds = [anchor.id];
      const channels = new Set<string>([anchor.channel]);
      let minConf = 1;
      let anyReview = false;

      for (let j = i + 1; j < group.length; j++) {
        const cand = group[j];
        if (used.has(cand.id)) continue;
        const dt = cand.t - anchor.t;
        if (dt > maxGapMs) break;

        const cos = tokenCosine(anchor.tokens, cand.tokens);
        const sharedProducts = [...anchor.tokens].filter((t) => cand.tokens.has(t) && PRODUCT_TOKENS.has(t));
        const timeScore = 1 - dt / maxGapMs;
        const crossChannelBonus = anchor.channel !== cand.channel ? 0.12 : 0.0;
        const productBonus = sharedProducts.length ? 0.18 : 0.0;

        // Weighted linkage score across metadata + semantic similarity
        const confidence = Math.round(Math.min(0.99, cos * 0.58 + timeScore * 0.18 + crossChannelBonus + productBonus) * 100) / 100;

        if (confidence < 0.45) continue;
        // Guard: do not merge purely by coincidence if neither text similarity nor shared item/entity cues exist
        if (cos < 0.16 && sharedProducts.length === 0) continue;

        const isConfidentDup = confidence >= 0.78;
        const needsReview = !isConfidentDup;
        const reasons: string[] = [
          `same store (${storeCode}) & issue (${issueTypeId}) within ${Math.max(1, Math.round(dt / 36e5))}h`,
          `text similarity ${(cos * 100).toFixed(0)}%`,
        ];
        if (sharedProducts.length) reasons.push(`shared entity (${sharedProducts.slice(0, 3).join(', ')})`);
        if (anchor.channel !== cand.channel) reasons.push(`cross-channel (${anchor.channel} ↔ ${cand.channel})`);

        matches.push({
          primaryId: anchor.id,
          matchedId: cand.id,
          store_code: storeCode,
          issue_type_id: issueTypeId,
          confidence,
          relation: isConfidentDup ? 'duplicate' : 'related_uncertain',
          needsReview,
          reasons,
        });

        used.add(cand.id);
        memberIds.push(cand.id);
        channels.add(cand.channel);
        minConf = Math.min(minConf, confidence);
        anyReview = anyReview || needsReview;
      }

      if (memberIds.length > 1) {
        used.add(anchor.id);
        clusters.push({
          clusterId: `${bucketKey}|${anchor.id}`,
          primaryId: anchor.id,
          memberIds,
          channels: [...channels],
          store_code: storeCode,
          issue_type_id: issueTypeId,
          confidence: minConf,
          needsReview: anyReview,
        });
      }
    }
  }

  return { clusters, matches };
}
