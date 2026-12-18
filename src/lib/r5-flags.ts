import type { SupabaseClient } from '@supabase/supabase-js';
import { capFlagsPerWeek, mondayWeekStartUtc, R5_FLAG_BUDGET_PER_WEEK } from './r5-detector';
import { getTaxonomyEntry } from './r5-taxonomy';

export interface R5EmergingFlagView {
  id: string;
  as_of_week_start: string;
  store_code: string;
  store_name: string;
  region: string;
  issue_type_id: string;
  confidence: number;
  z_score: number | null;
  footfall_rate: number | null;
  evidence_feedback_ids: string[];
  model_version: string;
}

interface RawFlagDbRow {
  id?: string;
  as_of_week_start: string;
  store_code: string;
  issue_type_id: string;
  confidence: number | null;
  z_score?: number | null;
  footfall_rate?: number | null;
  evidence_feedback_ids: string[] | null;
  model_version?: string | null;
  stores?: { store_name?: string; region?: string } | { store_name?: string; region?: string }[] | null;
}

export async function loadR5EmergingFlags(
  sb: Pick<SupabaseClient, 'from'> | null | undefined,
  opts: {
    weekStart?: string;
    store?: string;
    region?: string;
    category?: string;
    stores?: readonly { store_code: string; store_name: string; region: string }[];
    limit?: number;
  } = {},
): Promise<R5EmergingFlagView[]> {
  if (!sb || typeof (sb as { from?: unknown }).from !== 'function') return [];
  try {
    let query = sb
      .from('r5_emerging_flags')
      .select(
        'id,as_of_week_start,store_code,issue_type_id,confidence,z_score,footfall_rate,evidence_feedback_ids,model_version,stores(store_name,region)',
      )
      .order('as_of_week_start', { ascending: false })
      .order('confidence', { ascending: false })
      .limit(opts.limit ?? 100);

    if (opts.weekStart) {
      query = query.eq('as_of_week_start', opts.weekStart);
    }
    if (opts.store) {
      query = query.eq('store_code', opts.store);
    }

    const { data, error } = await query;
    if (error || !Array.isArray(data)) return [];

    const storeByCode = new Map((opts.stores ?? []).map((s) => [s.store_code, s]));
    const mapped: R5EmergingFlagView[] = [];

    for (const row of data as RawFlagDbRow[]) {
      const stRel = Array.isArray(row.stores) ? row.stores[0] : row.stores;
      const fallbackStore = storeByCode.get(row.store_code);
      const storeName = stRel?.store_name || fallbackStore?.store_name || row.store_code;
      const region = stRel?.region || fallbackStore?.region || '';

      if (opts.region && region && region !== opts.region) continue;
      if (opts.region && !region) continue;
      if (opts.category) {
        const tax = getTaxonomyEntry(row.issue_type_id);
        if (tax?.legacy_category !== opts.category) continue;
      }

      const evidenceIds = (row.evidence_feedback_ids ?? []).filter(Boolean);
      if (evidenceIds.length < 2) continue;

      mapped.push({
        id: row.id ?? `${row.as_of_week_start}:${row.store_code}:${row.issue_type_id}`,
        as_of_week_start: row.as_of_week_start,
        store_code: row.store_code,
        store_name: storeName,
        region,
        issue_type_id: row.issue_type_id,
        confidence: Number(row.confidence ?? 0.5),
        z_score: row.z_score !== null && row.z_score !== undefined ? Number(row.z_score) : null,
        footfall_rate: row.footfall_rate !== null && row.footfall_rate !== undefined ? Number(row.footfall_rate) : null,
        evidence_feedback_ids: evidenceIds,
        model_version: row.model_version ?? 'rivet-r5-detector-v1',
      });
    }

    // Preserve newest week first after enforcing <= 3 flags per week budget
    return capFlagsPerWeek(mapped, R5_FLAG_BUDGET_PER_WEEK).sort(
      (a, b) => b.as_of_week_start.localeCompare(a.as_of_week_start) || b.confidence - a.confidence,
    );
  } catch {
    return [];
  }
}

export async function resolveDefaultBriefWeek(
  sb: Pick<SupabaseClient, 'from'>,
  reqWeek?: string | null,
): Promise<string> {
  if (reqWeek && /^\d{4}-\d{2}-\d{2}$/.test(reqWeek)) return reqWeek;
  try {
    const [calRes, flagRes, fbRes] = await Promise.all([
      sb.from('r5_week_calendar').select('week_start').order('week_start', { ascending: false }).limit(1),
      sb.from('r5_emerging_flags').select('as_of_week_start').order('as_of_week_start', { ascending: false }).limit(1),
      sb.from('feedback').select('timestamp').order('timestamp', { ascending: false }).limit(1),
    ]);
    const calWeek = (calRes.data?.[0] as { week_start?: string } | undefined)?.week_start;
    if (calWeek) return calWeek;
    const flagWeek = (flagRes.data?.[0] as { as_of_week_start?: string } | undefined)?.as_of_week_start;
    if (flagWeek) return flagWeek;
    const fbTs = (fbRes.data?.[0] as { timestamp?: string } | undefined)?.timestamp;
    if (fbTs) return mondayWeekStartUtc(fbTs);
  } catch {
    /* fallback to current week */
  }
  return mondayWeekStartUtc(new Date().toISOString());
}
