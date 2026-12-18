import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { loadStores, persistBatch } from '@/db';
import { DEFAULT_CONFIG, processFeedback, toBatchPayload } from '@/pipeline';
import { classifyR5Feedback } from './r5-classifier';
import { detectR5WeeklyFlags } from './r5-detector';
import {
  parseR5EmergingFlagsCsv,
  parseR5FeedbackCsv,
  parseR5TrainingLabelsCsv,
  parseStoreMasterCsv,
  parseWeekCalendarCsv,
  type R5EmergingFlagRow,
  type R5RawFeedbackRow,
  type R5StoreRow,
  type R5TrainLabelRow,
  type R5WeekRow,
} from './r5-import';
import type { R5IssueTypeId } from './r5-taxonomy';

export const R5_BATCH_SIZE = 500;
export const R5_RATE_LIMIT = { limit: 600, windowMs: 15 * 60_000 } as const;

export const R5LoadRequestSchema = z.object({
  step: z.enum(['init', 'r5_chunk', 'labels_chunk', 'ops_chunk', 'flags_chunk']),
  offset: z.number().int().min(0).default(0),
  chunkSize: z.number().int().min(50).max(R5_BATCH_SIZE).default(R5_BATCH_SIZE),
});

export type R5LoadStep = z.infer<typeof R5LoadRequestSchema>['step'];

export interface CachedR5Dataset {
  key: string;
  stores: R5StoreRow[];
  weeks: R5WeekRow[];
  feedback: R5RawFeedbackRow[];
  labels: R5TrainLabelRow[];
  flags?: R5EmergingFlagRow[];
}

let datasetCache: CachedR5Dataset | null = null;

/** Active per-user batch locks with stale-TTL protection so crashes never deadlock future runs. */
const ACTIVE_IMPORT_LOCKS = new Map<string, number>();
const LOCK_TTL_MS = 60_000;

export function acquireR5ImportLock(userId: string, now = Date.now()): boolean {
  const existing = ACTIVE_IMPORT_LOCKS.get(userId);
  if (existing !== undefined && now - existing < LOCK_TTL_MS) {
    return false;
  }
  ACTIVE_IMPORT_LOCKS.set(userId, now);
  return true;
}

export function releaseR5ImportLock(userId: string): void {
  ACTIVE_IMPORT_LOCKS.delete(userId);
}

export function resetR5LoaderStateForTest(): void {
  ACTIVE_IMPORT_LOCKS.clear();
  datasetCache = null;
}

export function isTransientSupabaseError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /timeout|timed out|abort|429|502|503|504|temporar|deadlock|econnreset|fetch failed|connection|too many requests|rate limit/i.test(
    msg,
  );
}

export async function runWithTransientRetry<T>(
  fn: () => Promise<T>,
  opts: { maxAttempts?: number; baseDelayMs?: number } = {},
): Promise<T> {
  const maxAttempts = opts.maxAttempts ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 250;
  let lastErr: unknown;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (!isTransientSupabaseError(err) || attempt === maxAttempts - 1) break;
      await new Promise((r) => setTimeout(r, baseDelayMs * (attempt + 1)));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr ?? 'Transient operation failed'));
}

export function loadBundledR5Dataset(baseDir = process.cwd()): CachedR5Dataset {
  const dataDir = path.join(baseDir, 'data');
  const fbPath = path.join(dataDir, 'feedback.csv');
  const stPath = path.join(dataDir, 'store_master.csv');
  const wkPath = path.join(dataDir, 'week_calendar.csv');
  const lblPath = path.join(dataDir, 'feedback_labels_train.csv');

  if (!existsSync(fbPath) || !existsSync(stPath) || !existsSync(wkPath)) {
    throw new Error('Bundled 40k dataset CSV files are missing from data/.');
  }
  const subFlagsPath = path.join(baseDir, 'submission', 'R5_emerging_flags.csv');
  const dataFlagsPath = path.join(dataDir, 'R5_emerging_flags.csv');
  const flagsPath = existsSync(subFlagsPath) ? subFlagsPath : existsSync(dataFlagsPath) ? dataFlagsPath : null;

  const statTag = (p: string | null) => {
    if (!p || !existsSync(p)) return 'missing';
    const s = statSync(p);
    return `${s.size}:${s.mtimeMs}`;
  };
  const key = [
    baseDir,
    statTag(fbPath),
    statTag(stPath),
    statTag(wkPath),
    statTag(lblPath),
    statTag(flagsPath),
  ].join('|');
  if (datasetCache?.key === key) return datasetCache;

  const stores = parseStoreMasterCsv(readFileSync(stPath, 'utf8'));
  const weeks = parseWeekCalendarCsv(readFileSync(wkPath, 'utf8'));
  const feedback = parseR5FeedbackCsv(readFileSync(fbPath, 'utf8'), stores, weeks);
  const rawById = new Map(feedback.map((f) => [f.feedback_id, { week_index: f.week_index }]));
  const labels = existsSync(lblPath) ? parseR5TrainingLabelsCsv(readFileSync(lblPath, 'utf8'), rawById) : [];

  let flags: R5EmergingFlagRow[];
  if (flagsPath) {
    flags = parseR5EmergingFlagsCsv(readFileSync(flagsPath, 'utf8'));
  } else {
    const storeTargets = stores.map((s) => ({
      store_code: s.store_code,
      store_name: s.store_name,
      region: s.region,
      avg_weekly_footfall: s.avg_weekly_footfall,
    }));
    const detectorRows = feedback.map((f) => {
      const pred = classifyR5Feedback({
        text: f.raw_text,
        channel: f.channel,
        rating: f.rating,
        storeCode: f.raw_store_id || f.inferred_store_code,
        stores: storeTargets,
      });
      return {
        feedback_id: f.feedback_id,
        created_at: f.created_at_local || f.created_at,
        store_id: f.raw_store_id || null,
        inferred_store_code: f.inferred_store_code ?? pred.inferred_store_code,
        channel: f.channel,
        text: f.raw_text,
        issue_type_id: pred.issue_type_id,
        confidence: pred.confidence,
      };
    });
    flags = detectR5WeeklyFlags({
      feedback: detectorRows,
      stores: storeTargets,
      allWeeks: weeks.map((w) => w.week_start),
    }).map((fl) => ({
      as_of_week_start: fl.as_of_week_start,
      store_code: fl.store_code,
      issue_type_id: fl.issue_type_id as R5IssueTypeId,
      confidence: fl.confidence,
      z_score: fl.z_score,
      footfall_rate: fl.footfall_rate,
      evidence_feedback_ids: fl.evidence_feedback_ids,
      model_version: fl.model_version,
      is_synthetic: true,
    }));
  }

  datasetCache = { key, stores, weeks, feedback, labels, flags };
  return datasetCache;
}

export interface R5StepResultInit {
  ok: true;
  step: 'init';
  chunkSize: number;
  storesUpserted: number;
  weeksUpserted: number;
  totalFeedbackRows: number;
  totalLabels: number;
  totalFlags: number;
}

export interface R5StepResultChunk {
  ok: true;
  step: 'r5_chunk' | 'labels_chunk' | 'flags_chunk';
  offset: number;
  processed: number;
  upserted: number;
  nextOffset: number;
}

export interface R5StepResultOps {
  ok: true;
  step: 'ops_chunk';
  offset: number;
  processed: number;
  eligibleForStoreOps: number;
  skippedNoStore: number;
  rejectedNormalized: number;
  exactDuplicates: number;
  nearDuplicates: number;
  saved: number;
  alreadyPresent: number;
  newIncidents: number;
  newSignals: number;
  nextOffset: number;
}

export type R5StepResult = R5StepResultInit | R5StepResultChunk | R5StepResultOps;

export interface R5DbStatus {
  archiveCount: number;
  labelsCount: number;
  operationalR5Count: number;
}

/** Queries actual committed row counts (never relies solely on ingestion_jobs history). */
export async function fetchR5DbStatus(
  sb: Pick<SupabaseClient, 'from'>,
): Promise<R5DbStatus | null> {
  try {
    const [archRes, lblRes, opsRes] = await Promise.all([
      sb.from('r5_raw_feedback').select('feedback_id', { count: 'exact', head: true }),
      sb.from('r5_training_labels').select('feedback_id', { count: 'exact', head: true }),
      sb.from('feedback').select('id', { count: 'exact', head: true }).eq('data_source', 'r5_synthetic'),
    ]);
    if (archRes.error || lblRes.error || opsRes.error) return null;
    return {
      archiveCount: Number(archRes.count ?? 0),
      labelsCount: Number(lblRes.count ?? 0),
      operationalR5Count: Number(opsRes.count ?? 0),
    };
  } catch {
    return null;
  }
}

export async function fetchR5FlagsCount(
  sb: Pick<SupabaseClient, 'from'> | null | undefined,
): Promise<number | null> {
  if (!sb || typeof (sb as { from?: unknown }).from !== 'function') return null;
  try {
    const res = await sb.from('r5_emerging_flags').select('id', { count: 'exact', head: true });
    if (res.error) return null;
    return Number(res.count ?? 0);
  } catch {
    return null;
  }
}

export async function executeR5LoadStep(
  admin: SupabaseClient,
  ds: CachedR5Dataset,
  req: { step: R5LoadStep; offset: number; chunkSize: number },
  retryOpts?: { maxAttempts?: number; baseDelayMs?: number },
): Promise<R5StepResult> {
  const chunkSize = Math.min(Math.max(1, req.chunkSize), R5_BATCH_SIZE);
  const offset = Math.max(0, req.offset);
  const flags = ds.flags ?? [];

  if (req.step === 'init') {
    const [storesUpserted, weeksUpserted] = await Promise.all([
      runWithTransientRetry(async () => {
        const { data, error } = await admin.rpc('r5_upsert_stores', { p_rows: ds.stores });
        if (error) throw new Error(`Store sync failed: ${error.message}`);
        return Number(data ?? ds.stores.length);
      }, retryOpts),
      runWithTransientRetry(async () => {
        const { data, error } = await admin.rpc('r5_upsert_weeks', { p_rows: ds.weeks });
        if (error) throw new Error(`Calendar sync failed: ${error.message}`);
        return Number(data ?? ds.weeks.length);
      }, retryOpts),
    ]);
    return {
      ok: true,
      step: 'init',
      chunkSize: R5_BATCH_SIZE,
      storesUpserted,
      weeksUpserted,
      totalFeedbackRows: ds.feedback.length,
      totalLabels: ds.labels.length,
      totalFlags: flags.length,
    };
  }

  if (req.step === 'flags_chunk') {
    const slice = flags.slice(offset, offset + chunkSize);
    if (!slice.length) {
      return { ok: true, step: 'flags_chunk', offset, processed: 0, upserted: 0, nextOffset: offset };
    }
    const upserted = await runWithTransientRetry(async () => {
      const { data, error } = await admin.rpc('r5_upsert_flags', { p_rows: slice });
      if (error) throw new Error(`r5_upsert_flags batch ${offset}..${offset + slice.length}: ${error.message}`);
      return Number(data ?? slice.length);
    }, retryOpts);
    return {
      ok: true,
      step: 'flags_chunk',
      offset,
      processed: slice.length,
      upserted,
      nextOffset: offset + slice.length,
    };
  }

  if (req.step === 'r5_chunk') {
    const slice = ds.feedback.slice(offset, offset + chunkSize);
    if (!slice.length) {
      return { ok: true, step: 'r5_chunk', offset, processed: 0, upserted: 0, nextOffset: offset };
    }
    const upserted = await runWithTransientRetry(async () => {
      const { data, error } = await admin.rpc('r5_upsert_raw_feedback', { p_rows: slice });
      if (error) throw new Error(`r5_upsert_raw_feedback batch ${offset}..${offset + slice.length}: ${error.message}`);
      return Number(data ?? slice.length);
    }, retryOpts);
    return {
      ok: true,
      step: 'r5_chunk',
      offset,
      processed: slice.length,
      upserted,
      nextOffset: offset + slice.length,
    };
  }

  if (req.step === 'labels_chunk') {
    const slice = ds.labels.slice(offset, offset + chunkSize);
    if (!slice.length) {
      return { ok: true, step: 'labels_chunk', offset, processed: 0, upserted: 0, nextOffset: offset };
    }
    const upserted = await runWithTransientRetry(async () => {
      const { data, error } = await admin.rpc('r5_upsert_training_labels', { p_rows: slice });
      if (error) throw new Error(`r5_upsert_training_labels batch ${offset}..${offset + slice.length}: ${error.message}`);
      return Number(data ?? slice.length);
    }, retryOpts);
    return {
      ok: true,
      step: 'labels_chunk',
      offset,
      processed: slice.length,
      upserted,
      nextOffset: offset + slice.length,
    };
  }

  // ops_chunk: feed resolved-store 500-row feedback slice into idempotent ingest_batch
  const slice = ds.feedback.slice(offset, offset + chunkSize);
  if (!slice.length) {
    return {
      ok: true,
      step: 'ops_chunk',
      offset,
      processed: 0,
      eligibleForStoreOps: 0,
      skippedNoStore: 0,
      rejectedNormalized: 0,
      exactDuplicates: 0,
      nearDuplicates: 0,
      saved: 0,
      alreadyPresent: 0,
      newIncidents: 0,
      newSignals: 0,
      nextOffset: offset,
    };
  }

  const stores = await runWithTransientRetry(() => loadStores(admin), retryOpts);
  const skippedRows: { line: number; reason: string }[] = [];
  const rawRows: {
    external_id: string;
    store_code: string;
    channel: R5RawFeedbackRow['channel'];
    text: string;
    rating?: number;
    timestamp: string;
  }[] = [];

  slice.forEach((f, idx) => {
    const sc = f.raw_store_id || f.inferred_store_code;
    if (!sc) {
      skippedRows.push({
        line: offset + idx + 1,
        reason: `${f.feedback_id}: no store_id or inferred locality (preserved in r5_raw_feedback only)`,
      });
      return;
    }
    rawRows.push({
      external_id: f.feedback_id,
      store_code: sc,
      channel: f.channel,
      text: f.raw_text,
      rating: f.rating ?? undefined,
      timestamp: f.created_at,
    });
  });

  const skippedNoStore = slice.length - rawRows.length;

  if (!rawRows.length) {
    return {
      ok: true,
      step: 'ops_chunk',
      offset,
      processed: slice.length,
      eligibleForStoreOps: 0,
      skippedNoStore,
      rejectedNormalized: 0,
      exactDuplicates: 0,
      nearDuplicates: 0,
      saved: 0,
      alreadyPresent: 0,
      newIncidents: 0,
      newSignals: 0,
      nextOffset: offset + slice.length,
    };
  }

  const res = processFeedback(rawRows, stores, DEFAULT_CONFIG);
  const payload = toBatchPayload(res, {
    file_name: `R5_dataset_ops (${offset + 1}-${offset + slice.length})`,
    source: 'csv',
    is_demo: false,
    data_source: 'r5_synthetic',
    is_synthetic: true,
  });
  // Reflect complete 500-row slice accounting rather than omitting unassigned/rejected rows
  payload.job.records_processed = slice.length;
  payload.job.records_rejected = skippedNoStore + res.rejected.length;
  payload.job.errors = [
    ...res.rejected.map((r) => ({ index: r.index, reason: r.reason })),
    ...skippedRows.slice(0, Math.max(0, 50 - res.rejected.length)).map((s) => ({ index: s.line, reason: s.reason })),
  ].slice(0, 200);

  const out = await persistBatch(admin, payload);
  return {
    ok: true,
    step: 'ops_chunk',
    offset,
    processed: slice.length,
    eligibleForStoreOps: rawRows.length,
    skippedNoStore,
    rejectedNormalized: res.rejected.length,
    exactDuplicates: res.exactDuplicates,
    nearDuplicates: res.nearDuplicates,
    saved: Number(out.saved ?? 0),
    alreadyPresent: Number(out.already_present ?? 0),
    newIncidents: Number(out.new_incidents ?? 0),
    newSignals: Number(out.new_signals ?? 0),
    nextOffset: offset + slice.length,
  };
}
