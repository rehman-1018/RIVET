import { z } from 'zod';
import { parseCsv } from './csv';
import { capFlagsPerWeek, R5_FLAG_BUDGET_PER_WEEK } from './r5-detector';
import { extractStoreLocality, inferStoreCodeFromText, type R5IssueTypeId } from './r5-taxonomy';

export interface R5StoreRow {
  store_code: string;
  store_name: string;
  city: string;
  state: string;
  region: string;
  format: string;
  size_sqft: number;
  avg_weekly_footfall: number;
  opened_date: string;
  locality: string;
  is_synthetic: boolean;
}

export interface R5WeekRow {
  week_index: number;
  week_start: string;
  week_end: string;
  labelled_period: 'train' | 'test';
}

export interface R5RawFeedbackRow {
  feedback_id: string;
  channel: 'online_review' | 'in_app' | 'staff_shift_note' | 'call_centre_ticket';
  created_at_local: string;
  created_at: string;
  raw_store_id: string;
  inferred_store_code: string | null;
  rating: number | null;
  raw_text: string;
  week_index: number | null;
  as_of_week_start: string | null;
  is_synthetic: boolean;
}

export interface R5TrainLabelRow {
  feedback_id: string;
  issue_type_id: R5IssueTypeId;
  severity: 'low' | 'medium' | 'high' | 'critical';
  actionable: 0 | 1;
  week_index: number;
}

export interface R5EmergingFlagRow {
  as_of_week_start: string;
  store_code: string;
  issue_type_id: R5IssueTypeId;
  confidence: number;
  z_score: number | null;
  footfall_rate: number | null;
  evidence_feedback_ids: string[];
  model_version: string;
  is_synthetic: boolean;
}

const StoreRowSchema = z.object({
  store_id: z.string().trim().min(1),
  store_name: z.string().trim().min(1),
  city: z.string().trim().min(1),
  state: z.string().trim().min(1),
  region: z.string().trim().min(1),
  format: z.string().trim().min(1),
  size_sqft: z.coerce.number().int().positive(),
  avg_weekly_footfall: z.coerce.number().int().positive(),
  opened_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const WeekRowSchema = z.object({
  week_index: z.coerce.number().int().min(1).max(104),
  week_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  week_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  labelled_period: z.enum(['train', 'test']),
});

const RawFeedbackRowSchema = z.object({
  feedback_id: z.string().trim().min(1),
  channel: z.enum(['online_review', 'in_app', 'staff_shift_note', 'call_centre_ticket']),
  created_at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/),
  store_id: z.string().trim(),
  rating: z.string().trim(),
  text: z.string().trim().min(1),
});

const LabelRowSchema = z.object({
  feedback_id: z.string().trim().min(1),
  issue_type_id: z.string().trim().regex(/^(IT(0[1-9]|[12][0-9]|30)|NI0[1-3])$/),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  actionable: z.enum(['0', '1']),
});

const EmergingFlagRowSchema = z.object({
  as_of_week_start: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  store_id: z.string().trim().min(1),
  issue_type_id: z.string().trim().regex(/^IT(0[1-9]|[12][0-9]|30)$/),
  confidence: z.coerce.number().finite().min(0).max(1),
  evidence_feedback_ids: z.string().trim().min(1),
});

function rowsToObjects(csvText: string): Record<string, string>[] {
  const { rows } = parseCsv(csvText);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim());
  const out: Record<string, string>[] = [];
  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (r.length !== header.length) continue;
    const obj: Record<string, string> = {};
    for (let j = 0; j < header.length; j++) obj[header[j]] = r[j];
    out.push(obj);
  }
  return out;
}

/** Local naive timestamps in R5 data/feedback.csv are specified in IST (+05:30). */
export function r5LocalTsToIso(localTs: string): string {
  const s = localTs.trim();
  if (/(Z|[+-]\d{2}:\d{2})$/i.test(s)) return new Date(s).toISOString();
  return new Date(`${s}+05:30`).toISOString();
}

export function resolveR5Week(localTs: string, weeks: readonly R5WeekRow[]): R5WeekRow | null {
  const d = localTs.slice(0, 10);
  return weeks.find((w) => d >= w.week_start && d <= w.week_end) ?? null;
}

export function parseStoreMasterCsv(csvText: string): R5StoreRow[] {
  return rowsToObjects(csvText).map((raw) => {
    const p = StoreRowSchema.parse(raw);
    return {
      store_code: p.store_id,
      store_name: p.store_name,
      city: p.city,
      state: p.state,
      region: p.region,
      format: p.format,
      size_sqft: p.size_sqft,
      avg_weekly_footfall: p.avg_weekly_footfall,
      opened_date: p.opened_date,
      locality: extractStoreLocality(p.store_name),
      is_synthetic: true,
    };
  });
}

export function parseWeekCalendarCsv(csvText: string): R5WeekRow[] {
  return rowsToObjects(csvText).map((raw) => WeekRowSchema.parse(raw));
}

export function parseR5FeedbackCsv(
  csvText: string,
  stores: readonly R5StoreRow[],
  weeks: readonly R5WeekRow[],
): R5RawFeedbackRow[] {
  return rowsToObjects(csvText).map((raw) => {
    const p = RawFeedbackRowSchema.parse(raw);
    const w = resolveR5Week(p.created_at, weeks);
    const rating = p.rating === '' ? null : Number(p.rating);
    const validRating = rating !== null && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? rating : null;
    const rawStore = p.store_id;
    const inferred = rawStore ? null : inferStoreCodeFromText(p.text, stores);
    return {
      feedback_id: p.feedback_id,
      channel: p.channel,
      created_at_local: p.created_at,
      created_at: r5LocalTsToIso(p.created_at),
      raw_store_id: rawStore,
      inferred_store_code: inferred,
      rating: validRating,
      raw_text: p.text,
      week_index: w?.week_index ?? null,
      as_of_week_start: w?.week_start ?? null,
      is_synthetic: true,
    };
  });
}

export function parseR5TrainingLabelsCsv(
  csvText: string,
  rawById: ReadonlyMap<string, Pick<R5RawFeedbackRow, 'week_index'>>,
): R5TrainLabelRow[] {
  return rowsToObjects(csvText).map((raw) => {
    const p = LabelRowSchema.parse(raw);
    const parent = rawById.get(p.feedback_id);
    if (!parent?.week_index || parent.week_index < 1 || parent.week_index > 13) {
      throw new Error(`Training label ${p.feedback_id} must belong to public training weeks 1-13.`);
    }
    return {
      feedback_id: p.feedback_id,
      issue_type_id: p.issue_type_id as R5IssueTypeId,
      severity: p.severity,
      actionable: p.actionable === '1' ? 1 : 0,
      week_index: parent.week_index,
    };
  });
}

export function parseR5EmergingFlagsCsv(
  csvText: string,
  modelVersion = 'rivet-r5-detector-v1',
): R5EmergingFlagRow[] {
  const parsed: R5EmergingFlagRow[] = [];
  for (const raw of rowsToObjects(csvText)) {
    const p = EmergingFlagRowSchema.parse(raw);
    const evidenceIds = [
      ...new Set(
        p.evidence_feedback_ids
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean),
      ),
    ];
    if (evidenceIds.length < 2) {
      throw new Error(
        `Emerging flag (${p.as_of_week_start}, ${p.store_id}, ${p.issue_type_id}) requires at least 2 distinct evidence feedback IDs.`,
      );
    }
    parsed.push({
      as_of_week_start: p.as_of_week_start,
      store_code: p.store_id.toUpperCase(),
      issue_type_id: p.issue_type_id as R5IssueTypeId,
      confidence: Math.round(p.confidence * 1000) / 1000,
      z_score: null,
      footfall_rate: null,
      evidence_feedback_ids: evidenceIds,
      model_version: modelVersion,
      is_synthetic: true,
    });
  }
  return capFlagsPerWeek(parsed, R5_FLAG_BUDGET_PER_WEEK);
}

export interface R5ImportRpc {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export interface R5ImportSummary {
  storesUpserted: number;
  weeksUpserted: number;
  feedbackUpserted: number;
  labelsUpserted: number;
  flagsUpserted: number;
  inferredStoreMatches: number;
  batches: number;
}

export async function importR5DatasetBatched(
  db: R5ImportRpc,
  payload: {
    stores: R5StoreRow[];
    weeks: R5WeekRow[];
    feedback: R5RawFeedbackRow[];
    labels: R5TrainLabelRow[];
    flags?: R5EmergingFlagRow[];
  },
  chunkSize = 500,
): Promise<R5ImportSummary> {
  const call = async (fn: string, rows: unknown[]) => {
    const { data, error } = await db.rpc(fn, { p_rows: rows });
    if (error) throw new Error(`${fn} failed: ${error.message}`);
    return Number(data ?? 0);
  };

  let batches = 0;
  const storesUpserted = payload.stores.length ? (batches++, await call('r5_upsert_stores', payload.stores)) : 0;
  const weeksUpserted = payload.weeks.length ? (batches++, await call('r5_upsert_weeks', payload.weeks)) : 0;

  let feedbackUpserted = 0;
  for (let i = 0; i < payload.feedback.length; i += chunkSize) {
    batches++;
    feedbackUpserted += await call('r5_upsert_raw_feedback', payload.feedback.slice(i, i + chunkSize));
  }

  let labelsUpserted = 0;
  for (let i = 0; i < payload.labels.length; i += chunkSize) {
    batches++;
    labelsUpserted += await call('r5_upsert_training_labels', payload.labels.slice(i, i + chunkSize));
  }

  let flagsUpserted = 0;
  const flagRows = payload.flags ?? [];
  for (let i = 0; i < flagRows.length; i += chunkSize) {
    batches++;
    flagsUpserted += await call('r5_upsert_flags', flagRows.slice(i, i + chunkSize));
  }

  const inferredStoreMatches = payload.feedback.filter((f) => !f.raw_store_id && !!f.inferred_store_code).length;
  return {
    storesUpserted,
    weeksUpserted,
    feedbackUpserted,
    labelsUpserted,
    flagsUpserted,
    inferredStoreMatches,
    batches,
  };
}
