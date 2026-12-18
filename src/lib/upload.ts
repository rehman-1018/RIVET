import { parseUpload, type RowError } from './csv';
import { processFeedback, toBatchPayload, DEFAULT_CONFIG, type StoreRef, type Config, type ProcessResult } from '@/pipeline';

export interface IngestOut { job_id: string; saved: number; already_present: number; new_incidents: number; new_signals: number }
/** Everything the upload flow needs from storage. Production binds this to Supabase (service role, server-only); tests bind it to Postgres. */
export interface UploadDeps {
  loadStores(): Promise<StoreRef[]>;
  loadHistory(sinceIso: string): Promise<unknown[]>;
  existingHashes(hashes: string[]): Promise<Set<string>>;
  ingest(payload: ReturnType<typeof toBatchPayload>): Promise<IngestOut>;
}
export interface Preview {
  ok: true; totalRows: number; accepted: number; rejectedCount: number; rejected: RowError[]; duplicatesInFile: number; nearDuplicates: number; alreadyInDb: number; willSave: number;
  ignoredColumns: string[]; sample: { line: number; store_code: string; channel: string; text: string; timestamp: string; category: string; severity: string; language: string }[];
}
export type PreviewResult = Preview | { ok: false; errors: string[] };

function analyze(text: string, stores: StoreRef[], cfg: Config) {
  const p = parseUpload(text);
  if (!p.ok) return p;
  const rows = p.records.map((r) => ({ ...r }));
  const res = processFeedback(rows, stores, cfg);
  const rejected: RowError[] = [...p.structural, ...res.rejected.map((r) => ({ line: p.lines[r.index], reason: r.reason }))].sort((a, b) => a.line - b.line);
  return { ok: true as const, p, rows, res, rejected };
}

export async function previewUpload(deps: UploadDeps, text: string, cfg: Config = DEFAULT_CONFIG): Promise<PreviewResult> {
  const a = analyze(text, await deps.loadStores(), cfg);
  if (!a.ok) return a;
  const existing = await deps.existingHashes(a.res.items.map((i) => i.content_hash));
  const exactInFile = a.res.exactDuplicates;
  return {
    ok: true, totalRows: a.p.totalRows, accepted: a.res.items.length, rejectedCount: a.rejected.length, rejected: a.rejected.slice(0, 100),
    duplicatesInFile: exactInFile, nearDuplicates: a.res.nearDuplicates, alreadyInDb: existing.size, willSave: a.res.items.length - existing.size, ignoredColumns: a.p.ignoredColumns,
    sample: a.res.items.slice(0, 8).map((i) => ({ line: a.p.lines[i.index], store_code: i.store_code, channel: i.channel, text: i.original_text, timestamp: i.ts, category: i.category, severity: i.severity, language: i.language })),
  };
}

export interface CommitOutcome { ok: true; saved: number; alreadyPresent: number; rejected: number; duplicates: number; newIncidents: number; newSignals: number; jobId: string }
/**
 * Re-parses and re-validates the file (never trusts the preview). New rows are processed together with recent stored history
 * so baselines and grouping see real context, but ONLY the new rows are persisted as feedback and counted in the job.
 * Persistence is the existing atomic, idempotent ingest_batch function.
 */
export async function commitUpload(deps: UploadDeps, text: string, opts: { fileName: string; source?: 'csv' | 'json' | 'manual'; historyDays?: number; cfg?: Config }): Promise<CommitOutcome | { ok: false; errors: string[] }> {
  const cfg = opts.cfg ?? DEFAULT_CONFIG;
  const stores = await deps.loadStores();
  const a = analyze(text, stores, cfg);
  if (!a.ok) return a;
  if (!a.res.items.length) return { ok: false, errors: ['No valid rows to import. Fix the errors shown in the preview.'] };
  const history = await deps.loadHistory(new Date(Date.now() - (opts.historyDays ?? 45) * 864e5).toISOString());
  const combined: ProcessResult = processFeedback([...history, ...a.rows], stores, cfg);
  const newHashes = new Set(a.res.items.map((i) => i.content_hash));
  const payload = toBatchPayload(combined, { file_name: opts.fileName, source: opts.source ?? 'csv', is_demo: false });
  const newItems = payload.feedback.filter((f) => newHashes.has(f.content_hash));
  const dupCount = a.res.exactDuplicates + newItems.filter((f) => f.duplicate_hash).length;
  payload.feedback = newItems;
  payload.job = { ...payload.job, records_processed: a.p.totalRows, records_rejected: a.rejected.length, duplicates: dupCount, errors: a.rejected.slice(0, 200) as any };
  const out = await deps.ingest(payload);
  return { ok: true, saved: out.saved, alreadyPresent: out.already_present, rejected: a.rejected.length, duplicates: dupCount, newIncidents: out.new_incidents, newSignals: out.new_signals, jobId: out.job_id };
}
