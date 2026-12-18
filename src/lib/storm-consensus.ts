import type { SupabaseClient } from '@supabase/supabase-js';
import { normalize, similarity } from '@/engine';
import { categoryLabel } from './signals';
import { formatDepartmentTeamLabel } from './customer-tracking';
import { isMissingColumnError } from './schema-probe';

export interface ConsensusExtraction {
  skuCode: string | null;
  batchCode: string | null;
  locationZone: string | null;
  significantTokens: string[];
}

export interface ConsensusMatchInput {
  storeId: string;
  category: string;
  text: string;
  timestampIso: string;
  locationZone?: string | null;
  skuCode?: string | null;
  batchCode?: string | null;
  trackingCode?: string | null;
  windowMinutes?: number;
}

export interface ExistingConsensusIncidentCandidate {
  id: string;
  store_id: string;
  category: string;
  status: string;
  title: string;
  summary: string | null;
  department: string;
  assigned_to: string | null;
  observed_count: number;
  first_detected_at: string;
  last_observed_at: string;
  location_zone?: string | null;
  matched_sku?: string | null;
  matched_batch_number?: string | null;
  consensus_independent_count?: number | null;
  memberTexts: string[];
  memberTrackingCodes: string[];
}

export interface ConsensusEvaluationResult {
  decision: 'canonical_match' | 'uncertain_review' | 'new_independent';
  matchedIncidentId: string | null;
  score: number;
  confidence: 'low' | 'medium' | 'high';
  textSimilarity: number;
  independentCount: number;
  elapsedMinutes: number;
  basis: string;
  extraction: ConsensusExtraction;
  rejectionReason?: string;
}

const CAUSE_STOP = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'was', 'were', 'are', 'not', 'but', 'from', 'have', 'has',
  'had', 'very', 'here', 'there', 'store', 'branch', 'shop', 'customer', 'please', 'near', 'section',
  'today', 'now', 'issue', 'problem', 'hai', 'nahi', 'mein', 'ka', 'ki', 'ko', 'se', 'aur', 'par',
]);

const CAUSE_GROUP_SYNONYMS: [RegExp, string][] = [
  [/\b(?:dal|daal|toor|lentils?|pulses?)\b/i, 'dal'],
  [/\b(?:milk|dudh|dairy|curd|paneer)\b/i, 'milk'],
  [/\b(?:freez\w*|chill\w*|fridge|refrigerat\w*|cool\w*|warm\w*|melt\w*)\b/i, 'freezer'],
  [/\b(?:pos|card|upi|terminal|machine|reader|scanner|pinpad)\b/i, 'pos_terminal'],
  [/\b(?:refund\w*|double\s*charg\w*|overcharg\w*|receipt\w*|wrong\s*bill\w*|duplicate\s*charge\w*)\b/i, 'refund_overcharge'],
  [/\b(?:queue\w*|line|waiting|slow\s*checkout|billing\s*counter|crowd\w*)\b/i, 'queue_delay'],
  [/\b(?:empty|out\s*of\s*stock|unavail\w*|no\s*stock|finished|shortag\w*|missing)\b/i, 'stockout'],
  [/\b(?:smell\w*|odou?r\w*|rotten|spoil\w*|contaminat\w*|mou?ld\w*|fungus|expir\w*|damag\w*|torn|bad)\b/i, 'spoilage_quality'],
  [/\b(?:spill\w*|dirty|slippery|wet\s*floor|clean\w*|garbage|cockroach\w*|washroom\w*)\b/i, 'hygiene_spill'],
];

const ZONE_PATTERNS: [RegExp, string][] = [
  [/\baisle\s*#?\s*\d+\b/i, ''],
  [/\bcounter\s*#?\s*\d+\b/i, ''],
  [/\b(?:dairy|milk|freezer|chiller|cold\s*chain)\b/i, 'Dairy & Cold Chain Zone'],
  [/\b(?:staples|grains|pulses|dal|grocery|dry\s*goods)\b/i, 'Dry Staples & Grocery Zone'],
  [/\b(?:produce|vegetable|vegetables|fruits|fresh)\b/i, 'Fresh Produce Zone'],
  [/\b(?:bakery|bread|cake)\b/i, 'Bakery Zone'],
  [/\b(?:billing|checkout|cash\s*counter|pos)\b/i, 'Billing & Checkout Zone'],
  [/\b(?:entrance|exit|parking|lobby|washroom|restroom)\b/i, 'Front Entrance & Facilities'],
];

function extractCauseCanonicalTokens(text: string): string[] {
  const norm = normalize(text);
  const words = norm.split(' ').filter((w) => w.length >= 3 && !CAUSE_STOP.has(w));
  const out = new Set(words);
  for (const [rx, tag] of CAUSE_GROUP_SYNONYMS) {
    if (rx.test(text)) out.add(`cause:${tag}`);
  }
  return [...out];
}

export function extractStructuredConsensusMeta(
  text: string,
  explicit?: { locationZone?: string | null; skuCode?: string | null; batchCode?: string | null },
): ConsensusExtraction {
  const rawSku = explicit?.skuCode?.trim().toUpperCase() || null;
  const batchMatch = text.match(/\b([A-Z]{2,5}-BATCH-\d{1,6})\b/i);
  const textWithoutBatch = batchMatch ? text.replace(/\b[A-Z]{2,5}-BATCH-\d{1,6}\b/gi, ' ') : text;
  const skuMatch = textWithoutBatch.match(/\b([A-Z]{2,5}-\d{2,5})\b/i);
  const explicitBatch = explicit?.batchCode?.trim().toUpperCase() || null;

  let zone = explicit?.locationZone?.trim() || null;
  if (!zone) {
    for (const [rx, label] of ZONE_PATTERNS) {
      const m = text.match(rx);
      if (m) {
        zone = label || m[0].replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        break;
      }
    }
  }

  return {
    skuCode: rawSku ?? (skuMatch ? skuMatch[1].toUpperCase() : null),
    batchCode: explicitBatch ?? (batchMatch ? batchMatch[1].toUpperCase() : null),
    locationZone: zone,
    significantTokens: extractCauseCanonicalTokens(text),
  };
}

function cosineOverlap(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const item of setA) if (setB.has(item)) inter += 1;
  return inter / Math.sqrt(setA.size * setB.size);
}

/**
 * Evaluates whether incoming feedback should consolidate into an active canonical incident
 * within a configurable sliding window (default 15m), without blindly collapsing distinct causes
 * that merely share the same taxonomy category.
 */
export function evaluateStormConsensus(
  input: ConsensusMatchInput,
  candidates: readonly ExistingConsensusIncidentCandidate[],
): ConsensusEvaluationResult {
  const windowMin = Math.max(5, Math.min(60, input.windowMinutes ?? 15));
  const extraction = extractStructuredConsensusMeta(input.text, {
    locationZone: input.locationZone,
    skuCode: input.skuCode,
    batchCode: input.batchCode,
  });
  const nowMs = Date.parse(input.timestampIso) || Date.now();

  let best: ConsensusEvaluationResult | null = null;

  for (const cand of candidates) {
    if (cand.store_id !== input.storeId || cand.category !== input.category) continue;
    if (cand.status === 'resolved' || cand.status === 'dismissed') continue;

    const rawLast = cand.last_observed_at as unknown;
    const lastMs = rawLast instanceof Date ? rawLast.getTime() : Date.parse(String(rawLast));
    if (Number.isNaN(lastMs)) continue;
    const elapsedMinutes = Math.max(0, Math.round((nowMs - lastMs) / 60_000));
    if (elapsedMinutes > windowMin) continue;

    // Anti-conflict guard: explicit SKU or Batch mismatches stay separate
    if (extraction.skuCode && cand.matched_sku && extraction.skuCode !== cand.matched_sku) {
      continue;
    }
    if (extraction.batchCode && cand.matched_batch_number && extraction.batchCode !== cand.matched_batch_number) {
      continue;
    }

    // Distinct cause check inside the same category (compare per member report so growing lists do not dilute cosine similarity)
    const candMemberList = cand.memberTexts.length > 0 ? cand.memberTexts : [cand.title];
    const candTokens = extractCauseCanonicalTokens([cand.title, ...candMemberList].join(' '));
    const maxCos = candMemberList.reduce(
      (mx, t) => Math.max(mx, cosineOverlap(extraction.significantTokens, extractCauseCanonicalTokens(t))),
      0,
    );
    const maxTextSim = candMemberList.reduce(
      (mx, t) => Math.max(mx, similarity(normalize(input.text), normalize(t))),
      0,
    );
    const simScore = Math.max(maxCos, maxTextSim);

    const sameSku = Boolean(extraction.skuCode && cand.matched_sku && extraction.skuCode === cand.matched_sku);
    const sameBatch = Boolean(extraction.batchCode && cand.matched_batch_number && extraction.batchCode === cand.matched_batch_number);
    const zoneMatch =
      Boolean(extraction.locationZone && cand.location_zone) &&
      extraction.locationZone!.toLowerCase() === cand.location_zone!.toLowerCase();

    // Prevent unrelated same-category reports from grouping together
    const sharedCauseTags = extraction.significantTokens.filter(
      (t) => t.startsWith('cause:') && candTokens.includes(t),
    );
    const shareAnyCauseTag = sharedCauseTags.length > 0;
    const conflictingCauseTags =
      extraction.significantTokens.some((t) => t.startsWith('cause:')) &&
      candTokens.some((t) => t.startsWith('cause:')) &&
      !shareAnyCauseTag &&
      !sameSku &&
      !sameBatch;

    if (conflictingCauseTags) continue;
    if (simScore < 0.22 && !sameSku && !sameBatch && !(zoneMatch && shareAnyCauseTag)) {
      continue;
    }

    // Anti-inflation guard: do not count repeat bursts from the same tracking ID as independent reports
    const baseIndependent = cand.consensus_independent_count ?? Math.max(1, cand.observed_count);
    const alreadySeenTracker =
      Boolean(input.trackingCode) && cand.memberTrackingCodes.includes(input.trackingCode!);
    const independentCount = alreadySeenTracker ? baseIndependent : baseIndependent + 1;

    // Grounded transparent score 0..100 (based strictly on observed signals)
    const countPts = Math.min(32, independentCount * 8);
    const simPts = Math.round(Math.min(1, simScore) * 26);
    const causeTagPts = Math.min(18, sharedCauseTags.length * 9);
    const proximityPts = Math.round(Math.max(0, 1 - elapsedMinutes / windowMin) * 14);
    const zonePts = zoneMatch ? 12 : 0;
    const skuBatchPts = sameBatch ? 15 : sameSku ? 10 : 0;
    const score = Math.min(100, Math.round((countPts + simPts + causeTagPts + proximityPts + zonePts + skuBatchPts) * 10) / 10);

    const decision: ConsensusEvaluationResult['decision'] =
      score >= 55 ? 'canonical_match' : score >= 35 ? 'uncertain_review' : 'new_independent';
    if (decision === 'new_independent') continue;

    const confidence: ConsensusEvaluationResult['confidence'] =
      score >= 70 && independentCount >= 3 ? 'high' : score >= 45 ? 'medium' : 'low';

    const locText =
      extraction.locationZone ?? cand.location_zone ?? 'the same store area';
    const windowText = elapsedMinutes === 0 ? 'within the last minute' : `within ${elapsedMinutes} minute(s)`;
    const skuNote = sameBatch
      ? ` matching batch ${extraction.batchCode}`
      : sameSku
        ? ` matching SKU ${extraction.skuCode}`
        : '';

    const basis = `Consensus confidence: ${confidence.charAt(0).toUpperCase() + confidence.slice(1)} — ${independentCount} similar report(s) from the same store (${locText}${skuNote}) ${windowText}.`;

    const candidateResult: ConsensusEvaluationResult = {
      decision,
      matchedIncidentId: cand.id,
      score,
      confidence,
      textSimilarity: Math.round(simScore * 1000) / 1000,
      independentCount,
      elapsedMinutes,
      basis,
      extraction,
    };

    if (!best || candidateResult.score > best.score) {
      best = candidateResult;
    }
  }

  if (best) return best;

  return {
    decision: 'new_independent',
    matchedIncidentId: null,
    score: 20,
    confidence: 'low',
    textSimilarity: 0,
    independentCount: 1,
    elapsedMinutes: 0,
    basis: `Initial report logged (${extraction.locationZone ?? 'store-wide'}). Monitoring ${windowMin}-minute consensus window for corroborating reports.`,
    extraction,
  };
}

/** Customer-safe aggregate status broadcast (never exposes PII, other customers' text, or tracking IDs). */
export function buildCustomerBroadcastMessage(opts: {
  category: string;
  department: string;
  status: string;
  reportCount: number;
  hasAssignee: boolean;
  resolved?: boolean;
}): string {
  const catName = categoryLabel(opts.category as any).toLowerCase();
  const team = formatDepartmentTeamLabel(opts.department).toLowerCase();
  const pluralPrefix =
    opts.reportCount > 1
      ? `Several shoppers reported a ${catName} issue in this area.`
      : `Your ${catName} report has been logged for this store.`;

  if (opts.resolved || opts.status === 'resolved' || opts.status === 'dismissed') {
    return 'The reported issue has been resolved and verified. Thank you for helping us improve the store.';
  }
  if (opts.status === 'escalated' || opts.hasAssignee) {
    return `${pluralPrefix} A ${team} member is actively handling the issue.`;
  }
  return `${pluralPrefix} Our ${team} is investigating.`;
}

export async function consolidateLiveFeedbackConsensus(
  admin: SupabaseClient,
  opts: {
    feedbackId: string;
    storeId: string;
    storeName: string;
    region: string;
    category: string;
    severity: string;
    department: string;
    priority: string;
    priorityReason: string;
    priorityScore?: number;
    companyId?: string | null;
    text: string;
    timestampIso: string;
    trackingCode?: string | null;
    locationZone?: string | null;
    skuCode?: string | null;
    batchCode?: string | null;
    windowMinutes?: number;
    createIncidentOnSingleReport?: boolean;
    actorId?: string | null;
  },
): Promise<{
  incidentId: string | null;
  createdNew: boolean;
  evaluation: ConsensusEvaluationResult;
}> {
  const windowMin = opts.windowMinutes ?? 15;
  const sinceIso = new Date((Date.parse(opts.timestampIso) || Date.now()) - windowMin * 60_000).toISOString();

  // Load recent active candidates in same store + category (bounded query, never scans full history)
  let rawCands: any[] = [];
  const candRes = await admin
    .from('incidents')
    .select(
      'id,store_id,category,status,title,summary,department,assigned_to,observed_count,first_detected_at,last_observed_at,location_zone,matched_sku,matched_batch_number,consensus_independent_count',
    )
    .eq('store_id', opts.storeId)
    .eq('category', opts.category)
    .neq('status', 'resolved')
    .neq('status', 'dismissed')
    .gte('last_observed_at', sinceIso)
    .order('last_observed_at', { ascending: false })
    .limit(10);

  if (candRes.error && isMissingColumnError(candRes.error)) {
    const legacyCandRes = await admin
      .from('incidents')
      .select('id,store_id,category,status,title,summary,department,assigned_to,observed_count,first_detected_at,last_observed_at')
      .eq('store_id', opts.storeId)
      .eq('category', opts.category)
      .neq('status', 'resolved')
      .neq('status', 'dismissed')
      .gte('last_observed_at', sinceIso)
      .order('last_observed_at', { ascending: false })
      .limit(10);
    rawCands = (legacyCandRes.data ?? []) as any[];
  } else {
    rawCands = (candRes.data ?? []) as any[];
  }

  const candIds = rawCands.map((c) => c.id);

  // Hydrate member feedback texts & tracking codes in ONE batch query (avoid N+1)
  const memberTextsByInc = new Map<string, string[]>();
  const memberTracksByInc = new Map<string, string[]>();
  if (candIds.length > 0) {
    const linkRes = await admin
      .from('incident_feedback')
      .select('incident_id,feedback(original_text,tracking_code)')
      .in('incident_id', candIds)
      .limit(100);
    for (const row of (linkRes.data ?? []) as any[]) {
      const incId = row.incident_id as string;
      const fb = Array.isArray(row.feedback) ? row.feedback[0] : row.feedback;
      if (!fb) continue;
      if (fb.original_text) {
        const list = memberTextsByInc.get(incId) ?? [];
        list.push(fb.original_text);
        memberTextsByInc.set(incId, list);
      }
      if (fb.tracking_code) {
        const tlist = memberTracksByInc.get(incId) ?? [];
        tlist.push(fb.tracking_code);
        memberTracksByInc.set(incId, tlist);
      }
    }
  }

  const candidates: ExistingConsensusIncidentCandidate[] = rawCands.map((c) => ({
    ...c,
    memberTexts: memberTextsByInc.get(c.id) ?? [],
    memberTrackingCodes: memberTracksByInc.get(c.id) ?? [],
  }));

  const evaluation = evaluateStormConsensus(
    {
      storeId: opts.storeId,
      category: opts.category,
      text: opts.text,
      timestampIso: opts.timestampIso,
      locationZone: opts.locationZone,
      skuCode: opts.skuCode,
      batchCode: opts.batchCode,
      trackingCode: opts.trackingCode,
      windowMinutes: windowMin,
    },
    candidates,
  );

  // Persist structured extraction metadata onto the feedback row (fails gracefully if schema pre-19)
  await admin
    .from('feedback')
    .update({
      location_zone: evaluation.extraction.locationZone,
      sku_code: evaluation.extraction.skuCode,
      batch_code: evaluation.extraction.batchCode,
      consensus_similarity: evaluation.textSimilarity,
    })
    .eq('id', opts.feedbackId);

  if (evaluation.matchedIncidentId) {
    const matched = candidates.find((c) => c.id === evaluation.matchedIncidentId)!;
    const newObserved = Math.max(matched.observed_count + 1, evaluation.independentCount);
    const relation = evaluation.textSimilarity >= 0.8 ? 'duplicate' : 'related';

    await admin
      .from('incident_feedback')
      .upsert(
        { incident_id: matched.id, feedback_id: opts.feedbackId, relation },
        { onConflict: 'incident_id,feedback_id', ignoreDuplicates: true },
      );

    const broadcastMsg = buildCustomerBroadcastMessage({
      category: opts.category,
      department: matched.department,
      status: matched.status,
      reportCount: newObserved,
      hasAssignee: Boolean(matched.assigned_to),
    });

    await admin
      .from('incidents')
      .update({
        observed_count: newObserved,
        last_observed_at: opts.timestampIso,
        location_zone: matched.location_zone ?? evaluation.extraction.locationZone,
        matched_sku: matched.matched_sku ?? evaluation.extraction.skuCode,
        matched_batch_number: matched.matched_batch_number ?? evaluation.extraction.batchCode,
        consensus_score: evaluation.score,
        consensus_confidence: evaluation.confidence,
        consensus_basis: evaluation.basis,
        consensus_independent_count: evaluation.independentCount,
        customer_broadcast_message: broadcastMsg,
        customer_broadcast_updated_at: new Date().toISOString(),
      })
      .eq('id', matched.id);

    await admin.from('incident_events').insert([
      {
        incident_id: matched.id,
        event_type: 'feedback_linked_to_consensus',
        description: `Corroborating report #${newObserved} consolidated (${evaluation.confidence} consensus, score ${evaluation.score}/100).`,
        metadata: {
          feedback_id: opts.feedbackId,
          similarity: evaluation.textSimilarity,
          consensus_score: evaluation.score,
          decision: evaluation.decision,
          location_zone: evaluation.extraction.locationZone,
          sku: evaluation.extraction.skuCode,
          batch: evaluation.extraction.batchCode,
        },
        actor_id: opts.actorId ?? null,
      },
      {
        incident_id: matched.id,
        event_type: 'customer_status_broadcast',
        description: `Customer status broadcast updated: "${broadcastMsg}"`,
        metadata: { report_count: newObserved, status: matched.status },
        actor_id: opts.actorId ?? null,
      },
    ]);

    return { incidentId: matched.id, createdNew: false, evaluation };
  }

  if (!opts.createIncidentOnSingleReport) {
    return { incidentId: null, createdNew: false, evaluation };
  }

  // Create a live canonical consensus incident cleanly (e.g. direct QR store alert)
  const dedupeKey = `qr-consensus:${opts.storeId}:${opts.category}:${opts.feedbackId.slice(0, 8)}`;
  const broadcastMsg = buildCustomerBroadcastMessage({
    category: opts.category,
    department: opts.department,
    status: 'new',
    reportCount: 1,
    hasAssignee: false,
  });

  const baseTitle = `${categoryLabel(opts.category as any)}${evaluation.extraction.skuCode ? ` (${evaluation.extraction.skuCode})` : ''} — ${opts.storeName}`;
  const insertRow: Record<string, unknown> = {
    store_id: opts.storeId,
    region: opts.region,
    title: baseTitle,
    summary: `Live report${evaluation.extraction.locationZone ? ` (${evaluation.extraction.locationZone})` : ''}: ${opts.text.slice(0, 220)}`,
    category: opts.category,
    severity: opts.severity,
    department: opts.department,
    status: 'new',
    priority: opts.priority,
    system_priority: opts.priority,
    priority_score: opts.priorityScore ?? (opts.priority === 'P1' ? 85 : opts.priority === 'P2' ? 62 : 40),
    priority_reason: opts.priorityReason,
    priority_rule: 'storm_to_story_qr',
    observed_count: 1,
    baseline_count: 0.5,
    anomaly_score: 1.5,
    corroboration_score: 0.25,
    confidence: 0.82,
    first_detected_at: opts.timestampIso,
    last_observed_at: opts.timestampIso,
    dedupe_key: dedupeKey,
    location_zone: evaluation.extraction.locationZone,
    matched_sku: evaluation.extraction.skuCode,
    matched_batch_number: evaluation.extraction.batchCode,
    consensus_score: evaluation.score,
    consensus_confidence: evaluation.confidence,
    consensus_basis: evaluation.basis,
    consensus_independent_count: 1,
    customer_broadcast_message: broadcastMsg,
    customer_broadcast_updated_at: new Date().toISOString(),
  };
  let createdIncRes = await admin.from('incidents').insert(insertRow).select('id').single();
  if (createdIncRes.error && isMissingColumnError(createdIncRes.error)) {
    const { location_zone: _z, matched_sku: _s, matched_batch_number: _b, consensus_score: _cs, consensus_confidence: _cc, consensus_basis: _cb, consensus_independent_count: _ci, customer_broadcast_message: _cm, customer_broadcast_updated_at: _cu, ...legacyRow } = insertRow;
    createdIncRes = await admin.from('incidents').insert(legacyRow).select('id').single();
  }
  const { data: createdInc, error: incErr } = createdIncRes;

  if (incErr || !createdInc) {
    return { incidentId: null, createdNew: false, evaluation };
  }

  const incidentId = (createdInc as { id: string }).id;
  await admin
    .from('incident_feedback')
    .upsert(
      { incident_id: incidentId, feedback_id: opts.feedbackId, relation: 'independent' },
      { onConflict: 'incident_id,feedback_id', ignoreDuplicates: true },
    );

  await admin.from('incident_events').insert({
    incident_id: incidentId,
    event_type: 'consensus_incident_created',
    description: `Live canonical incident opened${evaluation.extraction.locationZone ? ` for ${evaluation.extraction.locationZone}` : ''}.`,
    metadata: {
      feedback_id: opts.feedbackId,
      location_zone: evaluation.extraction.locationZone,
      sku: evaluation.extraction.skuCode,
      batch: evaluation.extraction.batchCode,
    },
    actor_id: opts.actorId ?? null,
  });

  return { incidentId, createdNew: true, evaluation };
}

/** Synchronizes canonical incident status changes to customer_broadcast_message and TimeLens history. */
export async function syncIncidentBroadcastById(
  admin: SupabaseClient,
  incidentId: string,
  opts?: { resolved?: boolean; actorId?: string | null },
) {
  try {
    const { data: inc } = await admin
      .from('incidents')
      .select('id,category,department,status,observed_count,assigned_to')
      .eq('id', incidentId)
      .maybeSingle();
    if (!inc) return;
    const row = inc as {
      id: string;
      category: string;
      department: string;
      status: string;
      observed_count: number;
      assigned_to: string | null;
    };
    const msg = buildCustomerBroadcastMessage({
      category: row.category,
      department: row.department,
      status: row.status,
      reportCount: row.observed_count,
      hasAssignee: Boolean(row.assigned_to),
      resolved: opts?.resolved,
    });
    const upd = await admin
      .from('incidents')
      .update({
        customer_broadcast_message: msg,
        customer_broadcast_updated_at: new Date().toISOString(),
      })
      .eq('id', incidentId);
    if (!upd.error) {
      await admin.from('incident_events').insert({
        incident_id: incidentId,
        event_type: 'customer_status_broadcast',
        description: `Customer status updated: "${msg}"`,
        metadata: { status: opts?.resolved ? 'resolved' : row.status, report_count: row.observed_count },
        actor_id: opts?.actorId ?? null,
      });
    }
  } catch {
    /* graceful when tracking migration 19 isn't applied yet */
  }
}
