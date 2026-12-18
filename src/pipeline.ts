import { createHash } from 'node:crypto';
import { z } from 'zod';
import { decidePriority, safetyRisk, type Priority, type Factor } from './lib/priority';
import { normalize, detectLanguage, classify, assessSeverity, similarity, baseline, detectSignal, type Category, type Severity, type Baseline } from './engine';
import { classifyR5Feedback } from './lib/r5-classifier';
import { getTaxonomyEntry, mapR5ChannelToLegacy, type R5IssueTypeId, type R5OwnerFunction } from './lib/r5-taxonomy';
import { CATEGORY_LABEL } from './lib/category-labels';

export { CATEGORY_LABEL };

export const CHANNELS = ['online_review', 'app_feedback', 'staff_note', 'call_transcript'] as const;
export type Channel = (typeof CHANNELS)[number];
export type Department = 'Store Operations' | 'Supply Chain' | 'Merchandising' | 'Digital' | 'HR';
export type Actionability = 'actionable' | 'informational' | 'unclear';

export const DEFAULT_ROUTING: Record<Category, Department> = {
  billing_payment: 'Store Operations', checkout_queue: 'Store Operations', staff_behavior: 'HR', product_availability: 'Merchandising',
  stock_shortage: 'Supply Chain', product_quality: 'Supply Chain', pricing_mismatch: 'Merchandising', promotions: 'Merchandising',
  cleanliness: 'Store Operations', facilities: 'Store Operations', ac_temperature: 'Store Operations', refrigeration: 'Store Operations',
  delivery: 'Supply Chain', app_website: 'Digital', loyalty: 'Digital', returns_refunds: 'Store Operations', security: 'Store Operations', other: 'Store Operations',
};

export const ConfigSchema = z.object({
  minEvidence: z.number().int().min(2).max(20), windowH: z.number().min(1).max(168), gapH: z.number().min(1).max(720),
  baselineDays: z.number().int().min(7).max(90), minHistoryDays: z.number().int().min(3).max(60),
  conventionalThreshold: z.number().int().min(3).max(100), nearDupSim: z.number().min(0.5).max(1),
}).refine((c) => c.minHistoryDays <= c.baselineDays && c.conventionalThreshold > c.minEvidence, 'minHistoryDays must be <= baselineDays and conventionalThreshold > minEvidence');
export type Config = z.infer<typeof ConfigSchema> & { routing: Record<Category, Department> };
export const DEFAULT_CONFIG: Config = { minEvidence: 3, windowH: 24, gapH: 72, baselineDays: 28, minHistoryDays: 14, conventionalThreshold: 8, nearDupSim: 0.8, routing: DEFAULT_ROUTING };

const RAW_CHANNEL_SET = new Set<string>(['online_review', 'app_feedback', 'staff_note', 'call_transcript', 'in_app', 'staff_shift_note', 'call_centre_ticket', 'qr_feedback']);

export const RawSchema = z.object({
  external_id: z.string().trim().min(1).optional(),
  store_code: z.string().trim().min(1),
  channel: z.preprocess((v) => {
    if (typeof v !== 'string') return v;
    const low = v.trim().toLowerCase();
    return RAW_CHANNEL_SET.has(low) ? mapR5ChannelToLegacy(low).channel : low;
  }, z.enum(CHANNELS)),
  text: z.string().trim().min(1, 'empty text'),
  rating: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().min(1).max(5).optional()),
  timestamp: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'invalid timestamp'),
});

export interface StoreRef { store_code: string; store_name: string; region: string }
export interface PF {
  index: number; external_id?: string; store_code: string; region: string; channel: Channel; original_text: string; normalized_text: string;
  language: string; rating: number | null; ts: string; t: number; category: Category; confidence: number; severity: Severity;
  actionable: Actionability; department: Department; content_hash: string; duplicate_hash: string | null; evidence: boolean;
  issue_type_id: R5IssueTypeId; owner_function: R5OwnerFunction; actionable_flag: 0 | 1; model_version: string; prediction_evidence: string[];
}
export interface IncidentCandidate {
  dedupe_key: string; title: string; category: Category; severity: Severity; confidence: number; store_code: string; region: string;
  department: Department; status: 'new' | 'resolved'; first_detected_at: string; last_observed_at: string; incident_created_at: string;
  baseline_count: number; observed_count: number; anomaly_score: number; corroboration_score: number; is_signal: boolean;
  signal_detected_at: string | null; conventional_threshold_at: string | null; detection_lead_hours: number | null; baseline_source: string;
  priority_score: number; priority_factors: { name: string; points: number; reason: string }[]; summary: string; resolved_at: string | null;
  channels: Channel[]; feedback: { hash: string; relation: 'independent' | 'related' | 'duplicate' }[];
  safety: boolean;                                   // any member report names an un-negated safety hazard
  priority: Priority; system_priority: Priority; priority_reason: string; priority_rule: string; priority_decision: Factor[]; needs_review: boolean;
  issue_type_id: R5IssueTypeId; owner_function: R5OwnerFunction;
}
export interface ProcessResult { items: PF[]; incidents: IncidentCandidate[]; rejected: { index: number; reason: string }[]; exactDuplicates: number; nearDuplicates: number; totalRows: number }

const DAY = 864e5, H = 36e5;
const SEV_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };
const SEV_PTS: Record<Severity, number> = { low: 10, medium: 25, high: 40, critical: 55 };
const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);
const bump = (m: Map<string, Map<number, number>>, key: string, day: number) => { const d = m.get(key) ?? new Map(); d.set(day, (d.get(day) ?? 0) + 1); m.set(key, d); };

export function actionability(category: Category, confidence: number, rating: number | null): Actionability {
  if (category === 'other') return rating !== null && rating >= 4 ? 'informational' : 'unclear';
  return confidence >= 0.5 ? 'actionable' : 'unclear';
}

export function processFeedback(rows: unknown[], stores: StoreRef[], cfg: Config = DEFAULT_CONFIG): ProcessResult {
  const sm = new Map(stores.map((s) => [s.store_code, s]));
  const rejected: { index: number; reason: string }[] = [];
  const seen = new Set<string>(); let exactDuplicates = 0; const items: PF[] = [];
  rows.forEach((row, index) => {
    const p = RawSchema.safeParse(row);
    if (!p.success) { rejected.push({ index, reason: p.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') }); return; }
    const d = p.data; const st = sm.get(d.store_code);
    if (!st) { rejected.push({ index, reason: `unknown store_code '${d.store_code}'` }); return; }
    const normalized = normalize(d.text);
    if (!normalized) { rejected.push({ index, reason: 'text empty after normalization' }); return; }
    const t = Date.parse(d.timestamp); const ts = new Date(t).toISOString();
    const content_hash = createHash('sha256').update(`${d.store_code}|${d.channel}|${ts}|${normalized}`).digest('hex');
    if (seen.has(content_hash)) { exactDuplicates++; return; }
    seen.add(content_hash);
    const cls = classify(d.text); const rating = d.rating ?? null;
    const r5 = classifyR5Feedback({ text: d.text, channel: d.channel, rating, storeCode: d.store_code, stores });
    const taxDept = cfg.routing === DEFAULT_ROUTING ? getTaxonomyEntry(r5.issue_type_id)?.legacy_department : undefined;
    items.push({ index, external_id: d.external_id, store_code: d.store_code, region: st.region, channel: d.channel, original_text: d.text,
      normalized_text: normalized, language: detectLanguage(d.text), rating, ts, t, category: cls.category, confidence: cls.confidence,
      severity: assessSeverity(d.text, cls.category), actionable: actionability(cls.category, cls.confidence, rating), department: taxDept ?? cfg.routing[cls.category],
      content_hash, duplicate_hash: null, evidence: false,
      issue_type_id: r5.issue_type_id, owner_function: r5.owner_function, actionable_flag: r5.actionable_flag,
      model_version: r5.model_version, prediction_evidence: r5.evidence });
  });
  items.sort((a, b) => a.t - b.t || a.index - b.index);

  // near-duplicate detection: same store + channel + category within 24h with near-identical text
  const recent = new Map<string, PF[]>(); let nearDuplicates = 0;
  for (const it of items) {
    const k = `${it.store_code}|${it.channel}`;
    const list = (recent.get(k) ?? []).filter((o) => it.t - o.t <= 24 * H);
    const dup = list.find((o) => o.category === it.category && similarity(o.normalized_text, it.normalized_text) >= cfg.nearDupSim);
    if (dup) { it.duplicate_hash = dup.duplicate_hash ?? dup.content_hash; nearDuplicates++; }
    it.evidence = !dup && it.actionable === 'actionable';
    list.push(it); recent.set(k, list);
  }
  const base = { items, rejected, exactDuplicates, nearDuplicates, totalRows: rows.length };
  if (!items.length) return { ...base, incidents: [] };

  // daily count tables (independent evidence only) for store-level and regional baselines
  const cellDays = new Map<string, Map<number, number>>(), regionDays = new Map<string, Map<number, number>>();
  const regionStores = new Map<string, number>(); stores.forEach((s) => regionStores.set(s.region, (regionStores.get(s.region) ?? 0) + 1));
  const dataStartDay = Math.floor(items[0].t / DAY);
  for (const e of items.filter((i) => i.evidence)) { const day = Math.floor(e.t / DAY); bump(cellDays, `${e.store_code}|${e.category}`, day); bump(regionDays, `${e.region}|${e.category}`, day); }
  const baselineAt = (e: PF, windowStart: number): Baseline => {
    const endDay = Math.floor(windowStart / DAY), startDay = Math.max(dataStartDay, endDay - cfg.baselineDays);
    const own = range(startDay, endDay).map((d) => cellDays.get(`${e.store_code}|${e.category}`)?.get(d) ?? 0);
    const n = regionStores.get(e.region) || 1;
    const reg = range(startDay, endDay).map((d) => (regionDays.get(`${e.region}|${e.category}`)?.get(d) ?? 0) / n);
    return baseline(own, reg, 0.3, cfg.minHistoryDays);
  };

  const cells = new Map<string, PF[]>();
  for (const e of items) {
    if (!e.evidence) continue;
    const k = `${e.store_code}|${e.category}`;
    let list = cells.get(k);
    if (!list) { list = []; cells.set(k, list); }
    list.push(e);
  }
  const incidents: IncidentCandidate[] = [];
  const dupsByTarget = new Map<string, PF[]>();
  for (const it of items) {
    if (!it.duplicate_hash) continue;
    let dlist = dupsByTarget.get(it.duplicate_hash);
    if (!dlist) { dlist = []; dupsByTarget.set(it.duplicate_hash, dlist); }
    dlist.push(it);
  }

  const build = (cl: PF[]) => {
    const n = cl.length, first = cl[0], st = sm.get(first.store_code)!;
    let firstFire = -1, lo = 0; let best: { score: number; observed: number; expected: number; base: Baseline } | null = null;
    for (let i = 0; i < n; i++) {
      while (cl[i].t - cl[lo].t >= cfg.windowH * H) lo++;
      const win = cl.slice(lo, i + 1);
      const b = baselineAt(first, cl[i].t - cfg.windowH * H);
      const s = detectSignal(win.length, b, new Set(win.map((w) => w.channel)).size, cfg.minEvidence);
      if (s.fire && firstFire < 0) firstFire = i;
      if (!best || s.score > best.score) best = { score: s.score, observed: s.observed, expected: s.expected, base: b };
    }
    const critIdx = cl.findIndex((c) => c.severity === 'critical');
    if (n < cfg.minEvidence && critIdx < 0) return;
    const createdIdx = firstFire >= 0 ? firstFire : n >= cfg.minEvidence ? cfg.minEvidence - 1 : critIdx;
    const channels = [...new Set(cl.map((c) => c.channel))];
    const corr = Math.min(1, (channels.length - 1) / 3);
    const sev = cl.reduce<Severity>((m, c) => (SEV_RANK[c.severity] > SEV_RANK[m] ? c.severity : m), 'low');
    const avgConf = cl.reduce((s, c) => s + c.confidence, 0) / n;
    const confidence = Math.round(Math.min(1, avgConf * 0.5 + corr * 0.3 + (Math.min(n, 5) / 5) * 0.2) * 100) / 100;
    const sigT = firstFire >= 0 ? cl[firstFire].t : null;
    const convT = n >= cfg.conventionalThreshold ? cl[cfg.conventionalThreshold - 1].t : null;
    const anomaly = Math.round(best!.score * 100) / 100;
    const factors = [
      { name: 'severity', points: SEV_PTS[sev], reason: `${sev} severity` },
      { name: 'anomaly', points: Math.round(Math.min(20, Math.max(0, anomaly) * 2)), reason: `anomaly score ${anomaly} vs ${best!.base.source} baseline ${best!.expected.toFixed(2)}` },
      { name: 'corroboration', points: Math.round(corr * 15), reason: `${channels.length} independent channel(s)` },
      { name: 'volume', points: Math.min(10, n), reason: `${n} independent report(s)` },
    ];
    const members = new Set(cl.map((c) => c.content_hash)); const seenCh = new Set<Channel>();
    const feedback: IncidentCandidate['feedback'] = cl.map((c) => { const rel = seenCh.has(c.channel) ? 'related' : 'independent'; seenCh.add(c.channel); return { hash: c.content_hash, relation: rel as 'related' | 'independent' }; });
    for (const m of members) for (const d of dupsByTarget.get(m) ?? []) feedback.push({ hash: d.content_hash, relation: 'duplicate' });
    const lead = sigT !== null && convT !== null ? Math.round(((convT - sigT) / H) * 100) / 100 : null;
    incidents.push({
      dedupe_key: `${first.store_code}|${first.category}|${new Date(first.t).toISOString().slice(0, 10)}`,
      title: `${CATEGORY_LABEL[first.category]} — ${st.store_name}`, category: first.category, severity: sev, confidence,
      store_code: first.store_code, region: first.region, department: first.department, status: 'new',
      first_detected_at: first.ts, last_observed_at: cl[n - 1].ts, incident_created_at: cl[createdIdx].ts,
      baseline_count: Math.round(best!.expected * 1000) / 1000, observed_count: n, anomaly_score: anomaly, corroboration_score: Math.round(corr * 1000) / 1000,
      is_signal: firstFire >= 0, signal_detected_at: sigT === null ? null : new Date(sigT).toISOString(),
      conventional_threshold_at: convT === null ? null : new Date(convT).toISOString(), detection_lead_hours: lead, baseline_source: best!.base.source,
      priority_score: Math.min(100, factors.reduce((s, f) => s + f.points, 0)), priority_factors: factors,
      summary: `${n} independent report(s) across ${channels.length} channel(s) (${channels.join(', ')}) between ${first.ts} and ${cl[n - 1].ts}. Peak 24h count ${best!.observed} vs expected ${best!.expected.toFixed(2)} (${best!.base.source} baseline).`,
      resolved_at: null, channels, feedback, safety: cl.some((c) => safetyRisk(c.original_text)),
      priority: 'P3', system_priority: 'P3', priority_reason: '', priority_rule: '', priority_decision: [], needs_review: false,
      issue_type_id: first.issue_type_id, owner_function: first.owner_function,
    });
  };
  for (const list of cells.values()) {
    let cl: PF[] = [];
    for (const e of list) { if (cl.length && e.t - cl[cl.length - 1].t > cfg.gapH * H) { build(cl); cl = []; } cl.push(e); }
    if (cl.length) build(cl);
  }
  incidents.sort((a, b) => a.first_detected_at.localeCompare(b.first_detected_at));
  // Priority decision (one deterministic engine). storesAffected = distinct stores with the same category whose activity overlaps (+/-24h).
  for (const inc of incidents) {
    const a0 = Date.parse(inc.first_detected_at) - 24 * H, a1 = Date.parse(inc.last_observed_at) + 24 * H;
    const storesAffected = new Set(incidents.filter((o) => o.category === inc.category && Date.parse(o.first_detected_at) <= a1 && Date.parse(o.last_observed_at) >= a0).map((o) => o.store_code)).size;
    const d = decidePriority({ category: inc.category, baseSeverity: inc.severity, safety: inc.safety, observed: inc.observed_count, channels: inc.channels.length,
      spanHours: (Date.parse(inc.last_observed_at) - Date.parse(inc.first_detected_at)) / H, anomalyScore: inc.anomaly_score, isSignal: inc.is_signal,
      confidence: inc.confidence, storesAffected, actionability: 'actionable' });
    inc.severity = d.severity; inc.priority = d.priority; inc.system_priority = d.priority; inc.priority_reason = d.reason; inc.priority_rule = d.rule;
    inc.priority_decision = d.factors; inc.needs_review = d.needsHumanReview;
  }
  return { ...base, incidents };
}

export const VALID_DATA_SOURCES = ['operational', 'r5_synthetic', 'csv', 'portal', 'qr'] as const;
export type FeedbackDataSource = (typeof VALID_DATA_SOURCES)[number];

export function toBatchPayload(r: ProcessResult, o: { file_name: string; source: string; is_demo: boolean; data_source?: FeedbackDataSource; is_synthetic?: boolean }) {
  return {
    job: { file_name: o.file_name, source: o.source, is_demo: o.is_demo, records_processed: r.totalRows, records_rejected: r.rejected.length,
      duplicates: r.exactDuplicates + r.nearDuplicates, errors: r.rejected.slice(0, 200) },
    feedback: r.items.map((i) => ({ external_id: i.external_id ?? null, store_code: i.store_code, channel: i.channel, original_text: i.original_text,
      normalized_text: i.normalized_text, language: i.language, rating: i.rating, ts: i.ts, category: i.category, severity: i.severity,
      actionable: i.actionable, department: i.department, confidence: i.confidence, content_hash: i.content_hash, duplicate_hash: i.duplicate_hash,
      issue_type_id: i.issue_type_id, actionable_flag: i.actionable_flag, model_version: i.model_version, prediction_evidence: i.prediction_evidence,
      data_source: o.data_source ?? 'operational', is_synthetic: o.is_synthetic ?? o.is_demo })),
    incidents: r.incidents.map((inc) => ({ ...inc, is_synthetic: o.is_synthetic ?? o.is_demo })),
  };
}
