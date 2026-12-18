import type { SupabaseClient } from '@supabase/supabase-js';
import {
  CLOSED_LOOP_DISABLED_REASON,
  CLOSED_LOOP_UNAVAILABLE_REASON,
  isClosedLoopActive,
  isMissingStage10SchemaError,
  type Stage10Result,
} from './config';
import { evaluateOperationalRiskWatch, OPERATIONAL_RISK_CATEGORIES, type RiskWatchResult } from './risk-watch';

export interface StoredEffectiveness {
  incident_id: string;
  window_days: number;
  status: 'observed_improvement' | 'no_significant_change' | 'possible_relapse' | 'insufficient_data';
  confidence: 'strong' | 'moderate' | 'limited' | 'none';
  summary: string;
  observed_pre_days: number;
  observed_post_days: number;
  before_count: number;
  after_count: number;
  before_daily_rate: number | null;
  after_daily_rate: number | null;
  relative_change_pct: number | null;
  store_post_activity_count: number;
  linked_action_count: number;
  manager_verified: boolean;
  used_exception: boolean;
  limitations: string[];
  causal_claim_made: boolean;
  is_demo: boolean;
  evaluated_at: string;
}

export interface StoredRecurrenceLink {
  id: string;
  incident_id: string;
  prior_incident_id: string;
  prior_title?: string | null;
  category: string;
  prior_department: string | null;
  prior_resolved_at: string;
  days_since_resolution: number;
  score: number;
  confidence: 'strong' | 'moderate' | 'limited';
  shared_terms: string[];
  match_reasons: string[];
  explanation: string;
  review_status: 'pending' | 'confirmed' | 'dismissed';
  reopened_prior: boolean;
  reviewed_at: string | null;
  review_note: string | null;
  prior_intervention?: string | null;
  recommended_next_action?: string | null;
}

export interface StoredActionRecommendation {
  id: string;
  incident_id: string;
  recommendation_key: string;
  source_type: 'evidence_backed' | 'rule_playbook';
  title: string;
  description: string;
  department: string;
  priority: 'low' | 'medium' | 'high' | 'critical';
  why_suggested: string;
  support_count: number;
  verified_count: number;
  non_recurrence_count: number;
  effective_count: number;
  median_resolution_hours: number | null;
  evidence_incident_ids: string[];
  score: number;
  limitations: string[];
  status: 'pending' | 'approved' | 'rejected' | 'superseded';
  decided_at: string | null;
  decision_note: string | null;
  created_action_id: string | null;
}

export interface CrossStoreAdvisoryRow {
  cluster_id: string;
  category: string;
  department: string;
  total_store_count: number;
  visible_store_count: number;
  out_of_scope_peer_count: number;
  visible_incident_ids: string[];
  visible_store_codes: string[];
  window_start_at: string;
  window_end_at: string;
  confidence: 'strong' | 'moderate' | 'limited';
  shared_terms: string[];
  possible_shared_causes: string[];
  limitations: string[];
}

export interface IncidentClosedLoopContext {
  effectiveness: StoredEffectiveness | null;
  recurrences: StoredRecurrenceLink[];
  recommendations: StoredActionRecommendation[];
}

export interface ClosedLoopBatchSummaries {
  effectivenessByIncident: Record<string, StoredEffectiveness>;
  recurrencesByIncident: Record<string, StoredRecurrenceLink[]>;
  recommendationsByIncident: Record<string, StoredActionRecommendation[]>;
}

const mapEff = (r: any): StoredEffectiveness => ({
  ...r,
  observed_pre_days: Number(r.observed_pre_days ?? 0),
  observed_post_days: Number(r.observed_post_days ?? 0),
  before_daily_rate: r.before_daily_rate === null ? null : Number(r.before_daily_rate),
  after_daily_rate: r.after_daily_rate === null ? null : Number(r.after_daily_rate),
  relative_change_pct: r.relative_change_pct === null ? null : Number(r.relative_change_pct),
  limitations: Array.isArray(r.limitations) ? r.limitations : [],
});

const mapRec = (r: any, priorTitleMap: Map<string, string>): StoredRecurrenceLink => ({
  id: r.id,
  incident_id: r.incident_id,
  prior_incident_id: r.prior_incident_id,
  prior_title: priorTitleMap.get(r.prior_incident_id) ?? null,
  category: r.category,
  prior_department: r.prior_department ?? null,
  prior_resolved_at: r.prior_resolved_at,
  days_since_resolution: Number(r.days_since_resolution ?? 0),
  score: Number(r.score ?? 0),
  confidence: r.confidence,
  shared_terms: Array.isArray(r.shared_terms) ? r.shared_terms : [],
  match_reasons: Array.isArray(r.match_reasons) ? r.match_reasons : [],
  explanation: r.explanation,
  review_status: r.review_status,
  reopened_prior: Boolean(r.reopened_prior),
  reviewed_at: r.reviewed_at ?? null,
  review_note: r.review_note ?? null,
});

const mapActRec = (r: any): StoredActionRecommendation => ({
  ...r,
  median_resolution_hours: r.median_resolution_hours === null ? null : Number(r.median_resolution_hours),
  evidence_incident_ids: Array.isArray(r.evidence_incident_ids) ? r.evidence_incident_ids : [],
  score: Number(r.score ?? 0),
  limitations: Array.isArray(r.limitations) ? r.limitations : [],
});

export async function loadIncidentClosedLoopContext(
  sb: Pick<SupabaseClient, 'from'>,
  incidentId: string,
  opts: { env?: Record<string, string | undefined> } = {},
): Promise<Stage10Result<IncidentClosedLoopContext>> {
  if (!isClosedLoopActive(opts.env)) {
    return { status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON };
  }
  if (typeof sb?.from !== 'function') {
    return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
  }

  try {
    const [effRes, recRes, actRecRes] = await Promise.all([
      sb.from('incident_effectiveness').select('*').eq('incident_id', incidentId).maybeSingle(),
      sb
        .from('recurrence_links')
        .select('*')
        .eq('incident_id', incidentId)
        .order('score', { ascending: false })
        .limit(5),
      sb
        .from('action_recommendations')
        .select('*')
        .eq('incident_id', incidentId)
        .order('score', { ascending: false })
        .limit(6),
    ]);

    for (const r of [effRes, recRes, actRecRes]) {
      if (r.error) {
        if (isMissingStage10SchemaError(r.error)) {
          return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
        }
        return { status: 'unavailable', reason: 'Closed-Loop records are temporarily unavailable.' };
      }
    }

    const recRows = (recRes.data ?? []) as any[];
    const priorIds = [...new Set(recRows.map((r) => r.prior_incident_id).filter(Boolean))];
    const priorTitleMap = new Map<string, string>();
    if (priorIds.length > 0) {
      const { data: priors } = await sb.from('incidents').select('id,title').in('id', priorIds);
      for (const p of (priors ?? []) as { id: string; title: string }[]) {
        priorTitleMap.set(p.id, p.title);
      }
    }

    return {
      status: 'ready',
      data: {
        effectiveness: effRes.data ? mapEff(effRes.data) : null,
        recurrences: recRows.map((r) => mapRec(r, priorTitleMap)),
        recommendations: ((actRecRes.data ?? []) as any[]).map(mapActRec),
      },
    };
  } catch {
    return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
  }
}

async function fetchChunkedStage10<T>(
  ids: string[],
  build: (chunk: string[]) => any,
): Promise<{ ok: true; rows: T[] } | { ok: false; error: { code?: string; message?: string } }> {
  const PAGE = 1000;
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const chunk = ids.slice(i, i + 150);
    for (let from = 0; from < 50_000; from += PAGE) {
      const q = build(chunk);
      const hasRange = typeof q?.range === 'function';
      const paged = hasRange ? q.range(from, from + PAGE - 1) : q;
      const { data, error } = await paged;
      if (error) return { ok: false, error };
      const batch = (data ?? []) as T[];
      rows.push(...batch);
      if (!hasRange || batch.length < PAGE) break;
    }
  }
  return { ok: true, rows };
}

export async function loadClosedLoopBatchSummaries(
  sb: Pick<SupabaseClient, 'from'>,
  incidentIds: string[],
  opts: { env?: Record<string, string | undefined> } = {},
): Promise<Stage10Result<ClosedLoopBatchSummaries>> {
  if (!isClosedLoopActive(opts.env)) {
    return { status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON };
  }
  if (typeof sb?.from !== 'function') {
    return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
  }
  const ids = [...new Set(incidentIds)];
  if (ids.length === 0) {
    return {
      status: 'ready',
      data: { effectivenessByIncident: {}, recurrencesByIncident: {}, recommendationsByIncident: {} },
    };
  }

  try {
    const [effRes, recRes, actRecRes] = await Promise.all([
      fetchChunkedStage10<any>(ids, (chunk) => sb.from('incident_effectiveness').select('*').in('incident_id', chunk)),
      fetchChunkedStage10<any>(ids, (chunk) =>
        sb
          .from('recurrence_links')
          .select('*')
          .in('incident_id', chunk)
          .in('review_status', ['pending', 'confirmed'])
          .order('score', { ascending: false }),
      ),
      fetchChunkedStage10<any>(ids, (chunk) =>
        sb.from('action_recommendations').select('*').in('incident_id', chunk).order('score', { ascending: false }),
      ),
    ]);

    for (const r of [effRes, recRes, actRecRes]) {
      if (!r.ok) {
        return {
          status: 'unavailable',
          reason: isMissingStage10SchemaError(r.error)
            ? CLOSED_LOOP_UNAVAILABLE_REASON
            : 'Closed-Loop records are temporarily unavailable.',
        };
      }
    }

    const effData = (effRes as { ok: true; rows: any[] }).rows;
    const recRows = (recRes as { ok: true; rows: any[] }).rows;
    const actRecRows = (actRecRes as { ok: true; rows: any[] }).rows;

    const effectivenessByIncident: Record<string, StoredEffectiveness> = {};
    for (const row of effData) {
      effectivenessByIncident[row.incident_id] = mapEff(row);
    }

    const priorIds = [...new Set(recRows.map((r) => r.prior_incident_id).filter(Boolean))];
    const priorTitleMap = new Map<string, string>();
    if (priorIds.length > 0) {
      const priorRes = await fetchChunkedStage10<{ id: string; title: string }>(priorIds, (chunk) =>
        sb.from('incidents').select('id,title').in('id', chunk),
      );
      if (priorRes.ok) {
        for (const p of priorRes.rows) {
          if (p?.id && p?.title) priorTitleMap.set(p.id, p.title);
        }
      }
    }

    const recurrencesByIncident: Record<string, StoredRecurrenceLink[]> = {};
    for (const row of recRows) {
      (recurrencesByIncident[row.incident_id] ??= []).push(mapRec(row, priorTitleMap));
    }

    const recommendationsByIncident: Record<string, StoredActionRecommendation[]> = {};
    for (const row of actRecRows) {
      (recommendationsByIncident[row.incident_id] ??= []).push(mapActRec(row));
    }

    return {
      status: 'ready',
      data: { effectivenessByIncident, recurrencesByIncident, recommendationsByIncident },
    };
  } catch {
    return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
  }
}

export async function loadCrossStoreAdvisories(
  sb: Pick<SupabaseClient, 'rpc'>,
  opts: { env?: Record<string, string | undefined> } = {},
): Promise<Stage10Result<CrossStoreAdvisoryRow[]>> {
  if (!isClosedLoopActive(opts.env)) {
    return { status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON };
  }
  if (typeof sb?.rpc !== 'function') {
    return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
  }

  try {
    const { data, error } = await sb.rpc('get_cross_store_advisories');
    if (error) {
      return {
        status: 'unavailable',
        reason: isMissingStage10SchemaError(error)
          ? CLOSED_LOOP_UNAVAILABLE_REASON
          : 'Cross-store advisories are temporarily unavailable.',
      };
    }

    const rows: CrossStoreAdvisoryRow[] = ((data ?? []) as any[]).map((r) => ({
      cluster_id: r.cluster_id,
      category: r.category,
      department: r.department,
      total_store_count: Number(r.total_store_count ?? 0),
      visible_store_count: Number(r.visible_store_count ?? 0),
      out_of_scope_peer_count: Number(r.out_of_scope_peer_count ?? 0),
      visible_incident_ids: Array.isArray(r.visible_incident_ids) ? r.visible_incident_ids : [],
      visible_store_codes: Array.isArray(r.visible_store_codes) ? r.visible_store_codes : [],
      window_start_at: r.window_start_at,
      window_end_at: r.window_end_at,
      confidence: r.confidence,
      shared_terms: Array.isArray(r.shared_terms) ? r.shared_terms : [],
      possible_shared_causes: Array.isArray(r.possible_shared_causes) ? r.possible_shared_causes : [],
      limitations: Array.isArray(r.limitations) ? r.limitations : [],
    }));

    return { status: 'ready', data: rows };
  } catch {
    return { status: 'unavailable', reason: CLOSED_LOOP_UNAVAILABLE_REASON };
  }
}

export async function loadOperationalRiskWatch(
  sb: Pick<SupabaseClient, 'from'>,
  opts: { env?: Record<string, string | undefined>; region?: string; storeCode?: string } = {},
): Promise<Stage10Result<RiskWatchResult>> {
  if (!isClosedLoopActive(opts.env)) {
    return { status: 'disabled', reason: CLOSED_LOOP_DISABLED_REASON };
  }
  if (typeof sb?.from !== 'function') {
    return { status: 'unavailable', reason: 'Risk Watch data source is unavailable.' };
  }

  try {
    // Anchor on the latest stored category feedback rather than wall-clock Now so
    // uploaded/historical datasets (e.g. R5 40k) still evaluate accurately.
    const [stRes, fbRes, incRes] = await Promise.all([
      sb.from('stores').select('id,store_code,store_name,region').order('store_code'),
      sb
        .from('feedback')
        .select('id,store_id,category,channel,severity,rating,original_text,timestamp')
        .is('duplicate_of', null)
        .in('category', [...OPERATIONAL_RISK_CATEGORIES])
        .order('timestamp', { ascending: false })
        .limit(3000),
      sb
        .from('incidents')
        .select('id,store_id,category,status,resolved_at')
        .in('category', [...OPERATIONAL_RISK_CATEGORIES])
        .order('last_observed_at', { ascending: false })
        .limit(500),
    ]);

    for (const r of [stRes, fbRes, incRes]) {
      if (r.error) {
        return { status: 'unavailable', reason: 'Operational Risk Watch records are temporarily unavailable.' };
      }
    }

    const stores = ((stRes.data ?? []) as any[])
      .filter((s) => (!opts.region || s.region === opts.region) && (!opts.storeCode || s.store_code === opts.storeCode))
      .map((s) => ({
        id: s.id,
        storeCode: s.store_code,
        storeName: s.store_name,
        region: s.region,
      }));

    const feedback = ((fbRes.data ?? []) as any[]).map((f) => ({
      id: f.id,
      storeId: f.store_id,
      category: f.category,
      channel: f.channel,
      severity: f.severity,
      rating: f.rating,
      originalText: f.original_text,
      timestamp: f.timestamp,
      isDuplicate: false,
    }));

    const incidents = ((incRes.data ?? []) as any[]).map((i) => ({
      id: i.id,
      storeId: i.store_id,
      category: i.category,
      status: i.status,
      resolvedAt: i.resolved_at,
    }));

    return {
      status: 'ready',
      data: evaluateOperationalRiskWatch(stores, feedback, incidents),
    };
  } catch {
    return { status: 'unavailable', reason: 'Operational Risk Watch could not be evaluated.' };
  }
}
