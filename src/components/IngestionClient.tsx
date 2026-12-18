'use client';
import { useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { UploadCloud, FileText, Check, Loader2, Download, RefreshCw } from 'lucide-react';
import { NextStepBanner } from '@/components/WorkflowGuide';
import { previewCsvAction, commitCsvAction } from '@/app/ops-actions';
import { CHANNEL_VALUES, CHUNK_UPLOAD_LIMITS, LIMITS, jsonToCsv, splitCsvIntoChunks } from '@/lib/csv';
import type { PreviewResult, CommitOutcome } from '@/lib/upload';
import { enumLabel, getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import { getCategoryLabel } from '@/lib/category-labels';

type Commit = CommitOutcome & { rejectedRows?: { line: number; reason: string }[] } | { ok: false; errors: string[] };

const SAMPLES = [
  {
    label: 'English · Refrigeration',
    store_code: 'CHN-03',
    channel: 'staff_note',
    text: 'Dairy chiller unit 2 temperature rising above 8C, ice cream softening in aisle 4.',
    rating: '',
  },
  {
    label: 'Hinglish · Checkout',
    store_code: 'DEL-01',
    channel: 'online_review',
    text: 'Billing counter pe bahut lamba queue hai aur UPI payment baar baar fail ho raha hai.',
    rating: '2',
  },
  {
    label: 'Tamil translit · Freezer',
    store_code: 'CHN-03',
    channel: 'app_feedback',
    text: 'Freezer romba warm aayiduchu, cold storage section la cooling vela seiyala.',
    rating: '1',
  },
  {
    label: 'Marathi translit · Call transcript',
    store_code: 'PUN-02',
    channel: 'call_transcript',
    text: 'Store madhe AC band aahe khup ukaada hoti ahe nit kara.',
    rating: '',
  },
] as const;

export function IngestionClient({
  canIngest,
  dbR5Status = null,
  dbR5FlagsCount = null,
}: {
  canIngest: boolean;
  dbR5Status?: { archiveCount: number; labelsCount: number; operationalR5Count: number } | null;
  dbR5FlagsCount?: number | null;
}) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [result, setResult] = useState<Commit | null>(null);
  const [pending, start] = useTransition();
  const [chunkProgress, setChunkProgress] = useState<{ done: number; total: number; saved: number; rejected: number } | null>(null);
  const [reprocessMsg, setReprocessMsg] = useState<string | null>(null);
  const [reprocessing, setReprocessing] = useState(false);
  const [r5Loading, setR5Loading] = useState(false);
  const [r5Status, setR5Status] = useState<string | null>(null);
  const [r5Error, setR5Error] = useState<string | null>(null);
  const [r5CanResume, setR5CanResume] = useState(false);
  const [r5StaleNotice, setR5StaleNotice] = useState<string | null>(null);
  const [r5Percent, setR5Percent] = useState<number>(0);
  const r5InFlightRef = useRef(false);

  const R5_CHECKPOINT_KEY = 'rivet.r5_import_checkpoint.v1';
  const R5_LOCK_KEY = 'rivet.r5_import_lock.v1';
  const R5_CHUNK = 500;

  interface R5Checkpoint {
    stage: 'r5_chunk' | 'labels_chunk' | 'ops_chunk' | 'flags_chunk';
    offset: number;
    totalRows: number;
    totalLabels: number;
    totalFlags?: number;
    storesUpserted: number;
    archiveCommitted: number;
    labelsCommitted: number;
    opsCommitted: number;
    flagsCommitted?: number;
    opsSaved: number;
    opsIncidents: number;
  }

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(R5_CHECKPOINT_KEY);
      if (!raw) return;
      const cp = JSON.parse(raw) as Partial<R5Checkpoint>;
      if (cp.stage && typeof cp.offset === 'number' && cp.totalRows) {
        setR5CanResume(true);
        const totalBatches =
          Math.ceil(cp.totalRows / R5_CHUNK) +
          Math.ceil((cp.totalLabels ?? 0) / R5_CHUNK) +
          Math.ceil(cp.totalRows / R5_CHUNK) +
          Math.ceil((cp.totalFlags ?? 0) / R5_CHUNK);
        const doneBatches =
          Math.floor((cp.archiveCommitted ?? 0) / R5_CHUNK) +
          Math.floor((cp.labelsCommitted ?? 0) / R5_CHUNK) +
          Math.floor((cp.opsCommitted ?? 0) / R5_CHUNK) +
          Math.floor((cp.flagsCommitted ?? 0) / R5_CHUNK);
        setR5Percent(totalBatches > 0 ? Math.min(99, Math.round((doneBatches / totalBatches) * 100)) : 0);
        const stageText =
          cp.stage === 'r5_chunk'
            ? 'Step 1/4 Archive'
            : cp.stage === 'labels_chunk'
              ? 'Step 2/4 Labels'
              : cp.stage === 'ops_chunk'
                ? 'Step 3/4 Store Incidents'
                : 'Step 4/4 Emerging Flags';
        setR5Status(
          `Paused checkpoint at ${stageText} (offset ${cp.offset.toLocaleString()}). Archive committed: ${(cp.archiveCommitted ?? 0).toLocaleString()} / ${cp.totalRows.toLocaleString()}; Incidents synced: ${(cp.opsCommitted ?? 0).toLocaleString()} / ${cp.totalRows.toLocaleString()}.`,
        );
        if (
          dbR5Status &&
          ((cp.stage === 'r5_chunk' && dbR5Status.archiveCount > (cp.archiveCommitted ?? 0)) ||
            (dbR5Status.operationalR5Count >= 32394 && cp.offset < cp.totalRows))
        ) {
          setR5StaleNotice(
            `Browser checkpoint (${cp.stage} offset ${cp.offset.toLocaleString()}) lags behind committed database rows (Archive: ${dbR5Status.archiveCount.toLocaleString()}, Operational R5: ${dbR5Status.operationalR5Count.toLocaleString()}). Resuming skips already-committed rows idempotently, or click Reset to dismiss the old browser checkpoint.`,
          );
        }
      }
    } catch {
      /* ignore corrupt storage */
    }
  }, [dbR5Status]);
  const [mode, setMode] = useState<'file' | 'manual'>('file');
  const [m, setM] = useState({
    store_code: '',
    channel: 'staff_note',
    text: '',
    timestamp: '',
    rating: '',
  });
  useEffect(() => {
    setM((prev) => (prev.timestamp ? prev : { ...prev, timestamp: new Date().toISOString().slice(0, 19) + 'Z' }));
  }, []);
  const reset = () => {
    setPreview(null);
    setResult(null);
    setChunkProgress(null);
  };

  async function runChunkedUpload(targetFile: File) {
    const raw = await targetFile.text();
    const csvText = /\.json$/i.test(targetFile.name) ? (() => { const j = jsonToCsv(raw); return j.ok ? j.csv : ''; })() : raw;
    if (!csvText) {
      setResult({ ok: false, errors: ['File could not be converted to CSV chunks.'] });
      return;
    }
    const { chunks } = splitCsvIntoChunks(csvText, 500);
    if (!chunks.length) {
      setResult({ ok: false, errors: ['No data rows found in file.'] });
      return;
    }
    const agg = { saved: 0, alreadyPresent: 0, rejected: 0, duplicates: 0, newIncidents: 0, newSignals: 0, jobId: '', rejectedRows: [] as { line: number; reason: string }[] };
    setChunkProgress({ done: 0, total: chunks.length, saved: 0, rejected: 0 });
    const src = /\.json$/i.test(targetFile.name) ? 'json' : 'csv';

    for (const ch of chunks) {
      let attemptOk = false;
      let lastErr = 'Chunk failed.';
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const resp = await fetch('/api/ingestion/chunk', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              fileName: targetFile.name.slice(0, 120),
              source: src,
              chunkIndex: ch.chunkIndex,
              totalChunks: chunks.length,
              csv: ch.csv,
            }),
          });
          const data = await resp.json();
          if (resp.ok && data.ok) {
            agg.saved += Number(data.saved ?? 0);
            agg.alreadyPresent += Number(data.alreadyPresent ?? 0);
            agg.rejected += Number(data.rejected ?? 0);
            agg.duplicates += Number(data.duplicates ?? 0);
            agg.newIncidents += Number(data.newIncidents ?? 0);
            agg.newSignals += Number(data.newSignals ?? 0);
            agg.jobId = String(data.jobId ?? agg.jobId);
            if (Array.isArray(data.rejectedRows)) {
              for (const rr of data.rejectedRows) {
                agg.rejectedRows.push({ line: ch.startRowNumber + Number(rr.line ?? 1) - 1, reason: String(rr.reason ?? 'Invalid row') });
              }
            }
            attemptOk = true;
            break;
          }
          lastErr = data.error ?? `HTTP ${resp.status}`;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : 'Network error';
        }
      }
      if (!attemptOk) {
        setChunkProgress(null);
        setResult({ ok: false, errors: [`Chunk ${ch.chunkIndex + 1}/${chunks.length} failed after retry: ${lastErr}. Previously saved chunks remain safe and idempotent.`] });
        return;
      }
      setChunkProgress({ done: ch.chunkIndex + 1, total: chunks.length, saved: agg.saved, rejected: agg.rejected });
    }
    setChunkProgress(null);
    setResult({ ok: true, ...agg });
  }

  function downloadRejectedCsv(rows: { line: number; reason: string }[]) {
    const csv = ['line,reason', ...rows.map((r) => `${r.line},"${String(r.reason).replace(/"/g, '""')}"`)].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rivet-rejected-rows.csv';
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleReprocessUnclassified() {
    setReprocessing(true);
    setReprocessMsg(null);
    try {
      const resp = await fetch('/api/ingestion/reprocess', { method: 'POST' });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setReprocessMsg(data.error ?? 'Reprocess failed.');
      } else {
        setReprocessMsg(
          data.processed > 0
            ? `Updated ${data.processed} previously unclassified record(s). Remaining unclassified: ${data.remainingEstimate}.`
            : data.message ?? 'All records already classified.',
        );
      }
    } catch {
      setReprocessMsg('Network error while checking unclassified rows.');
    } finally {
      setReprocessing(false);
    }
  }

  function saveR5Checkpoint(cp: R5Checkpoint | null) {
    try {
      if (!cp) {
        window.localStorage.removeItem(R5_CHECKPOINT_KEY);
        setR5CanResume(false);
      } else {
        window.localStorage.setItem(R5_CHECKPOINT_KEY, JSON.stringify(cp));
        setR5CanResume(true);
      }
    } catch {
      /* storage unavailable */
    }
  }

  function resetR5ImportState() {
    if (r5InFlightRef.current || r5Loading) return;
    saveR5Checkpoint(null);
    setR5Percent(0);
    setR5Error(null);
    setR5StaleNotice(null);
    setR5Status(null);
  }

  async function handleLoadBundledR5(forceRestart = false) {
    if (r5InFlightRef.current || r5Loading) return;

    const lockId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    try {
      const existingLock = window.localStorage.getItem(R5_LOCK_KEY);
      if (existingLock) {
        const parsedLock = JSON.parse(existingLock) as { id: string; at: number };
        if (Date.now() - Number(parsedLock.at ?? 0) < 55_000) {
          setR5Error('Another R5 import session is already active in this browser. Wait for it to finish before resuming.');
          return;
        }
      }
      window.localStorage.setItem(R5_LOCK_KEY, JSON.stringify({ id: lockId, at: Date.now() }));
    } catch {
      /* continue with in-memory lock */
    }

    r5InFlightRef.current = true;
    setR5Loading(true);
    setR5Error(null);

    let cp: R5Checkpoint | null = null;
    if (!forceRestart) {
      try {
        const raw = window.localStorage.getItem(R5_CHECKPOINT_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as R5Checkpoint;
          if (parsed && parsed.stage && typeof parsed.offset === 'number' && parsed.totalRows > 0) {
            cp = parsed;
          }
        }
      } catch {
        cp = null;
      }
    } else {
      saveR5Checkpoint(null);
    }

    const callStepWithRetry = async (
      step: 'init' | 'r5_chunk' | 'labels_chunk' | 'ops_chunk' | 'flags_chunk',
      offset = 0,
      chunkSize = R5_CHUNK,
    ) => {
      const maxAttempts = 4;
      let lastErr = 'Unknown error';
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          window.localStorage.setItem(R5_LOCK_KEY, JSON.stringify({ id: lockId, at: Date.now() }));
        } catch {
          /* ignore */
        }
        try {
          const resp = await fetch('/api/ingestion/load-r5', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ step, offset, chunkSize }),
            signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(45_000) : undefined,
          });
          let data: any = null;
          try {
            data = await resp.json();
          } catch {
            data = null;
          }
          if (resp.ok && data?.ok) return data;

          lastErr = String(data?.error ?? `HTTP ${resp.status}`);
          const retryableStatus = resp.status === 429 || resp.status === 409 || resp.status === 502 || resp.status === 503 || resp.status === 504;
          const retryable = Boolean(data?.retryable) || retryableStatus;
          if (!retryable || attempt === maxAttempts - 1) {
            throw new Error(lastErr);
          }

          const retryAfterHdr = Number(resp.headers?.get('Retry-After') ?? data?.retryAfterSec ?? 0);
          const delayMs =
            resp.status === 429 && retryAfterHdr > 0
              ? Math.min(30_000, retryAfterHdr * 1000)
              : 1000 * Math.pow(2, attempt);
          setR5Status(
            `Transient issue on ${step} (offset ${offset.toLocaleString()}): ${lastErr}. Retrying (${attempt + 1}/${maxAttempts - 1})…`,
          );
          await new Promise((r) => setTimeout(r, delayMs));
        } catch (err) {
          lastErr = err instanceof Error ? err.message : 'Network timeout';
          if (attempt === maxAttempts - 1 || !/timeout|abort|network|fetch|429|409|502|503|504|temporar|deadlock/i.test(lastErr)) {
            throw new Error(lastErr);
          }
          const delayMs = 1000 * Math.pow(2, attempt);
          setR5Status(
            `Network retry (${attempt + 1}/${maxAttempts - 1}) on ${step} at offset ${offset.toLocaleString()}: ${lastErr}…`,
          );
          await new Promise((r) => setTimeout(r, delayMs));
        }
      }
      throw new Error(lastErr);
    };

    const pctFor = (c: R5Checkpoint) => {
      const archiveBatches = Math.ceil(c.totalRows / R5_CHUNK);
      const labelBatches = Math.ceil(c.totalLabels / R5_CHUNK);
      const opsBatches = Math.ceil(c.totalRows / R5_CHUNK);
      const flagBatches = Math.ceil((c.totalFlags ?? 0) / R5_CHUNK);
      const totalBatches = Math.max(1, archiveBatches + labelBatches + opsBatches + flagBatches);
      const done =
        Math.floor(c.archiveCommitted / R5_CHUNK) +
        Math.floor(c.labelsCommitted / R5_CHUNK) +
        Math.floor(c.opsCommitted / R5_CHUNK) +
        Math.floor((c.flagsCommitted ?? 0) / R5_CHUNK);
      return Math.min(99, Math.round((done / totalBatches) * 100));
    };

    try {
      if (!cp) {
        setR5Status('Initializing 60 stores and 26-week calendar…');
        const init = await callStepWithRetry('init', 0, R5_CHUNK);
        cp = {
          stage: 'r5_chunk',
          offset: 0,
          totalRows: Number(init.totalFeedbackRows ?? 0),
          totalLabels: Number(init.totalLabels ?? 0),
          totalFlags: Number(init.totalFlags ?? 0),
          storesUpserted: Number(init.storesUpserted ?? 60),
          archiveCommitted: 0,
          labelsCommitted: 0,
          opsCommitted: 0,
          flagsCommitted: 0,
          opsSaved: 0,
          opsIncidents: 0,
        };
        saveR5Checkpoint(cp);
      } else {
        const resumeStageLabel =
          cp.stage === 'r5_chunk'
            ? 'Step 1/3 Archive'
            : cp.stage === 'labels_chunk'
              ? 'Step 2/3 Labels'
              : cp.stage === 'ops_chunk'
                ? 'Step 3/3 Store Incidents'
                : 'Step 4/4 Emerging Flags';
        setR5Status(
          `Resuming from ${resumeStageLabel} at offset ${cp.offset.toLocaleString()}…`,
        );
      }

      if (cp.stage === 'r5_chunk') {
        const totalRows = cp.totalRows;
        const totalBatches = Math.ceil(totalRows / R5_CHUNK);
        for (let off = cp.offset; off < totalRows; off += R5_CHUNK) {
          const res: Record<string, unknown> = await callStepWithRetry('r5_chunk', off, R5_CHUNK);
          const processed: number = Number(res.processed ?? Math.min(R5_CHUNK, totalRows - off));
          const nextOff: number = off + processed;
          const prevCp: R5Checkpoint = cp;
          cp = {
            ...prevCp,
            stage: nextOff >= totalRows ? 'labels_chunk' : 'r5_chunk',
            offset: nextOff >= totalRows ? 0 : nextOff,
            archiveCommitted: Math.max(prevCp.archiveCommitted, nextOff),
          };
          saveR5Checkpoint(cp);
          const batchNum = Math.min(totalBatches, Math.floor(off / R5_CHUNK) + 1);
          setR5Percent(pctFor(cp));
          setR5Status(
            `Step 1/3 · Archive committed: ${cp.archiveCommitted.toLocaleString()} / ${totalRows.toLocaleString()} (Batch ${batchNum}/${totalBatches})`,
          );
        }
        if (cp.stage === 'r5_chunk') {
          const prevCp: R5Checkpoint = cp;
          cp = { ...prevCp, stage: 'labels_chunk', offset: 0 };
          saveR5Checkpoint(cp);
        }
      }

      if (cp.stage === 'labels_chunk') {
        const totalLabels = cp.totalLabels;
        const totalBatches = Math.max(1, Math.ceil(totalLabels / R5_CHUNK));
        for (let off = cp.offset; off < totalLabels; off += R5_CHUNK) {
          const res: Record<string, unknown> = await callStepWithRetry('labels_chunk', off, R5_CHUNK);
          const processed: number = Number(res.processed ?? Math.min(R5_CHUNK, totalLabels - off));
          const nextOff: number = off + processed;
          const prevCp: R5Checkpoint = cp;
          cp = {
            ...prevCp,
            stage: nextOff >= totalLabels ? 'ops_chunk' : 'labels_chunk',
            offset: nextOff >= totalLabels ? 0 : nextOff,
            labelsCommitted: Math.max(prevCp.labelsCommitted, nextOff),
          };
          saveR5Checkpoint(cp);
          const batchNum = Math.min(totalBatches, Math.floor(off / R5_CHUNK) + 1);
          setR5Percent(pctFor(cp));
          setR5Status(
            `Step 2/3 · Training labels committed: ${cp.labelsCommitted.toLocaleString()} / ${totalLabels.toLocaleString()} (Batch ${batchNum}/${totalBatches})`,
          );
        }
        if (cp.stage === 'labels_chunk') {
          const prevCp: R5Checkpoint = cp;
          cp = { ...prevCp, stage: 'ops_chunk', offset: 0 };
          saveR5Checkpoint(cp);
        }
      }

      if (cp.stage === 'ops_chunk') {
        const totalRows = cp.totalRows;
        const totalBatches = Math.ceil(totalRows / R5_CHUNK);
        for (let off = cp.offset; off < totalRows; off += R5_CHUNK) {
          const res: Record<string, unknown> = await callStepWithRetry('ops_chunk', off, R5_CHUNK);
          const processed: number = Number(res.processed ?? Math.min(R5_CHUNK, totalRows - off));
          const nextOff: number = off + processed;
          const prevCp: R5Checkpoint = cp;
          const hasFlagsNext = nextOff >= totalRows && (prevCp.totalFlags ?? 0) > 0;
          cp = {
            ...prevCp,
            stage: hasFlagsNext ? 'flags_chunk' : 'ops_chunk',
            offset: hasFlagsNext ? 0 : nextOff,
            opsCommitted: Math.max(prevCp.opsCommitted, nextOff),
            opsSaved: prevCp.opsSaved + Number(res.saved ?? 0),
            opsIncidents: prevCp.opsIncidents + Number(res.newIncidents ?? 0),
          };
          saveR5Checkpoint(cp);
          const batchNum = Math.min(totalBatches, Math.floor(off / R5_CHUNK) + 1);
          setR5Percent(pctFor(cp));
          setR5Status(
            `Step 3/${(cp.totalFlags ?? 0) > 0 ? 4 : 3} · Store incidents synced: ${cp.opsCommitted.toLocaleString()} / ${totalRows.toLocaleString()} (Batch ${batchNum}/${totalBatches} · ${cp.opsSaved.toLocaleString()} new saved)`,
          );
        }
        if (cp.stage === 'ops_chunk' && (cp.totalFlags ?? 0) > 0) {
          const prevCp: R5Checkpoint = cp;
          cp = { ...prevCp, stage: 'flags_chunk', offset: 0 };
          saveR5Checkpoint(cp);
        }
      }

      if (cp.stage === 'flags_chunk' && (cp.totalFlags ?? 0) > 0) {
        const totalFlags = cp.totalFlags ?? 0;
        const totalBatches = Math.max(1, Math.ceil(totalFlags / R5_CHUNK));
        for (let off = cp.offset; off < totalFlags; off += R5_CHUNK) {
          const res: Record<string, unknown> = await callStepWithRetry('flags_chunk', off, R5_CHUNK);
          const processed: number = Number(res.processed ?? Math.min(R5_CHUNK, totalFlags - off));
          const nextOff: number = off + processed;
          const prevCp: R5Checkpoint = cp;
          cp = {
            ...prevCp,
            stage: 'flags_chunk',
            offset: nextOff,
            flagsCommitted: Math.max(prevCp.flagsCommitted ?? 0, nextOff),
          };
          saveR5Checkpoint(cp);
          const batchNum = Math.min(totalBatches, Math.floor(off / R5_CHUNK) + 1);
          setR5Percent(pctFor(cp));
          setR5Status(
            `Step 4/4 · Emerging flags synced: ${(cp.flagsCommitted ?? 0).toLocaleString()} / ${totalFlags.toLocaleString()} (Batch ${batchNum}/${totalBatches})`,
          );
        }
      }

      saveR5Checkpoint(null);
      setR5Percent(100);
      setR5Status(
        `Import complete: ${cp.totalRows.toLocaleString()} archive records committed across ${cp.storesUpserted} stores (${cp.opsSaved.toLocaleString()} new operational records, ${cp.opsIncidents} new incidents${(cp.flagsCommitted ?? 0) > 0 ? `, ${(cp.flagsCommitted ?? 0).toLocaleString()} emerging flags` : ''}). Switch time filter to Last 12 months in Command Center to view historical weeks.`,
      );
    } catch (err) {
      const stageLabel =
        cp?.stage === 'r5_chunk'
          ? 'Step 1/3 Archive'
          : cp?.stage === 'labels_chunk'
            ? 'Step 2/3 Labels'
            : cp?.stage === 'ops_chunk'
              ? 'Step 3/3 Store Incidents'
              : cp?.stage === 'flags_chunk'
                ? 'Step 4/4 Emerging Flags'
                : 'Initialization';
      const failedAt = cp?.offset ?? 0;
      const msg = err instanceof Error ? err.message : 'Failed to load built-in R5 dataset.';
      setR5Error(
        `Failed at ${stageLabel} (batch rows ${(failedAt + 1).toLocaleString()}–${Math.min(failedAt + R5_CHUNK, cp?.totalRows || failedAt + R5_CHUNK).toLocaleString()}, offset ${failedAt.toLocaleString()}): ${msg}. Previously committed batches are preserved — click Resume to continue safely.`,
      );
    } finally {
      r5InFlightRef.current = false;
      setR5Loading(false);
      try {
        const cur = window.localStorage.getItem(R5_LOCK_KEY);
        if (cur && JSON.parse(cur).id === lockId) {
          window.localStorage.removeItem(R5_LOCK_KEY);
        }
      } catch {
        /* ignore */
      }
    }
  }
  const [drag, setDrag] = useState(false);
  const [dropErr, setDropErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const pick = (f: File | null | undefined) => {
    setDropErr('');
    if (!f) return;
    if (!/\.(csv|json)$/i.test(f.name)) {
      setDropErr('Only .csv and .json files are supported.');
      return;
    }
    setFile(f);
    reset();
  };
  const [chunkModeTotal, setChunkModeTotal] = useState<number | null>(null);
  const ready = mode === 'file' ? !!file : !!(m.store_code.trim() && m.text.trim() && m.timestamp.trim());
  const body = () => {
    const fd = new FormData();
    if (mode === 'manual') fd.set('manual', JSON.stringify([{ ...m, rating: m.rating || undefined }]));
    else if (file) fd.set('file', file);
    return fd;
  };
  async function previewBody() {
    if (mode === 'manual' || !file) return { fd: body(), chunkedRows: null as number | null };
    if (file.size <= LIMITS.maxBytes) {
      if (/\.csv$/i.test(file.name)) {
        const raw = await file.text();
        const split = splitCsvIntoChunks(raw, 500);
        if (split.totalDataRows <= LIMITS.maxRows) return { fd: body(), chunkedRows: null };
        if (split.totalDataRows > CHUNK_UPLOAD_LIMITS.maxRows) {
          return { error: `Too many rows: ${split.totalDataRows.toLocaleString()} (chunk limit ${CHUNK_UPLOAD_LIMITS.maxRows.toLocaleString()}).` };
        }
        const fd = new FormData();
        fd.set('file', new File([split.chunks[0]?.csv ?? raw], file.name, { type: 'text/csv' }));
        return { fd, chunkedRows: split.totalDataRows };
      }
      return { fd: body(), chunkedRows: null };
    }
    if (file.size > CHUNK_UPLOAD_LIMITS.maxBytes) {
      return { error: `File is larger than ${CHUNK_UPLOAD_LIMITS.maxBytes / 1024 / 1024} MB chunk limit.` };
    }
    const raw = await file.text();
    const csvText = /\.json$/i.test(file.name) ? (() => { const j = jsonToCsv(raw); return j.ok ? j.csv : ''; })() : raw;
    if (!csvText) return { error: 'Large JSON file could not be parsed cleanly into CSV chunks.' };
    const split = splitCsvIntoChunks(csvText, 500);
    if (split.totalDataRows > CHUNK_UPLOAD_LIMITS.maxRows) {
      return { error: `Too many rows: ${split.totalDataRows.toLocaleString()} (chunk limit ${CHUNK_UPLOAD_LIMITS.maxRows.toLocaleString()}).` };
    }
    const fd = new FormData();
    fd.set('file', new File([split.chunks[0]?.csv ?? csvText], file.name.replace(/\.json$/i, '.csv'), { type: 'text/csv' }));
    return { fd, chunkedRows: split.totalDataRows };
  }
  const step = result?.ok ? 3 : preview?.ok ? 2 : ready ? 1 : 0;

  if (!canIngest) {
    return (
      <div className="panel p-5 text-[13.5px] text-slate">
        {tr.users.permissionError}
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <ol className="panel flex items-center gap-1 overflow-x-auto p-3.5" aria-label={tr.ingestion.formatsBadge}>
        {[tr.ingestion.stepChoose, tr.ingestion.stepPreview, tr.ingestion.stepImport, tr.ingestion.stepSummary].map((l, n) => (
          <li key={l} className="flex flex-1 items-center gap-2" aria-current={n === step ? 'step' : undefined}>
            <span
              className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-bold transition-colors ${
                n < step
                  ? 'bg-mint text-white'
                  : n === step
                    ? 'bg-cobalt text-white'
                    : 'bg-elevated text-slate'
              }`}
            >
              {n < step ? <Check className="h-3.5 w-3.5" aria-hidden /> : n + 1}
            </span>
            <span className={`whitespace-nowrap text-[12.5px] font-semibold ${n <= step ? 'text-ink' : 'text-slate'}`}>
              {l}
            </span>
            {n < 3 && <span className={`h-px flex-1 ${n < step ? 'bg-mint' : 'bg-line'}`} aria-hidden />}
          </li>
        ))}
      </ol>

      <div className="panel p-5">
        <div className="mb-4 inline-flex rounded-lg border border-line bg-elevated/80 p-1" role="tablist" aria-label={tr.ingestion.formatsBadge}>
          {(
            [
              ['file', tr.ingestion.uploadTab],
              ['manual', tr.ingestion.manualTab],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={mode === k}
              onClick={() => {
                setMode(k);
                reset();
              }}
              className={`rounded-md px-3.5 py-1.5 text-[12.5px] font-semibold transition ${
                mode === k ? 'bg-cobalt text-white shadow-card' : 'text-slate hover:text-ink'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {mode === 'file' ? (
          <div>
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDrag(true);
              }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDrag(false);
                pick(e.dataTransfer.files?.[0]);
              }}
              className={`flex flex-col items-center justify-center rounded-card border-2 border-dashed px-6 py-10 text-center transition-all ${
                drag
                  ? 'border-cobalt bg-cobalt/10'
                  : 'border-line bg-elevated/40 hover:border-cobalt/50'
              }`}
            >
              <span className="grid h-12 w-12 place-items-center rounded-xl border border-line bg-surface text-cobalttext">
                {file ? <FileText className="h-6 w-6 text-violettext" aria-hidden /> : <UploadCloud className="h-6 w-6" aria-hidden />}
              </span>
              {file ? (
                <div className="mt-3 text-[14px] font-bold text-ink">
                  {file.name}
                  <span className="ml-2 font-medium text-slate">
                    {(file.size / 1024).toFixed(file.size > 102400 ? 0 : 1)} KB
                  </span>
                </div>
              ) : (
                <div className="mt-3 text-[14px] font-bold text-ink">{tr.ingestion.dropPrompt}</div>
              )}
              <div className="mt-1 text-[12.5px] text-slate">
                {tr.ingestion.sizeLimitsNote}
              </div>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" className="btn" onClick={() => input.current?.click()}>
                  {file ? tr.ingestion.chooseDifferentFile : tr.ingestion.chooseFile}
                </button>
                <a className="btn-ghost" href="/ingestion/template" download>
                  <Download className="h-4 w-4 text-cobalttext" aria-hidden />
                  {tr.ingestion.downloadTemplate}
                </a>
              </div>
              <input
                ref={input}
                type="file"
                accept=".csv,.json,text/csv,application/json"
                className="sr-only"
                aria-label={tr.ingestion.chooseFile}
                onChange={(e) => pick(e.target.files?.[0])}
              />
            </div>
            {dropErr && (
              <p role="alert" className="mt-2 text-[12.5px] font-semibold text-coraltext">
                {dropErr}
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
              <span className="eyebrow mr-1">{tr.ingestion.trySample}</span>
              {SAMPLES.map((s) => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => {
                    setM((prev) => ({
                      ...prev,
                      store_code: s.store_code,
                      channel: s.channel,
                      text: s.text,
                      rating: s.rating,
                    }));
                    reset();
                  }}
                  className="chip hover:border-cobalt/60 hover:text-cobalttext"
                >
                  {s.label}
                </button>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="eyebrow">{tr.ingestion.storeCodeLabel}</span>
                <input
                  className="field"
                  value={m.store_code}
                  onChange={(e) => {
                    setM({ ...m, store_code: e.target.value });
                    reset();
                  }}
                  placeholder="e.g. BLR-02"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="eyebrow">{tr.ingestion.channelLabel}</span>
                <select
                  className="field"
                  value={m.channel}
                  onChange={(e) => {
                    setM({ ...m, channel: e.target.value });
                    reset();
                  }}
                >
                  {CHANNEL_VALUES.map((c) => (
                    <option key={c} value={c}>
                      {enumLabel(locale, 'channel', c)} ({c})
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className="eyebrow">{tr.ingestion.feedbackTextLabel}</span>
                <textarea
                  className="field min-h-[84px]"
                  value={m.text}
                  maxLength={2000}
                  onChange={(e) => {
                    setM({ ...m, text: e.target.value });
                    reset();
                  }}
                  placeholder={tr.ingestion.feedbackTextLabel}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="eyebrow">{tr.ingestion.timestampLabel}</span>
                <input
                  className="field"
                  value={m.timestamp}
                  onChange={(e) => {
                    setM({ ...m, timestamp: e.target.value });
                    reset();
                  }}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="eyebrow">{tr.ingestion.ratingLabel}</span>
                <input
                  className="field"
                  inputMode="numeric"
                  value={m.rating}
                  onChange={(e) => {
                    setM({ ...m, rating: e.target.value });
                    reset();
                  }}
                />
              </label>
            </div>
          </div>
        )}

        <button
          className="btn mt-4"
          disabled={!ready || pending}
          onClick={() =>
            start(async () => {
              setResult(null);
              const prep = await previewBody();
              if ('error' in prep && prep.error) {
                setChunkModeTotal(null);
                setPreview({ ok: false, errors: [prep.error] });
                return;
              }
              setChunkModeTotal(prep.chunkedRows ?? null);
              setPreview(await previewCsvAction(prep.fd!));
            })
          }
        >
          {pending && !preview ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              {tr.ingestion.checkingFile}
            </>
          ) : (
            tr.ingestion.previewBtn
          )}
        </button>
      </div>

      {preview && !preview.ok && (
        <div role="alert" className="panel border-coral/60 bg-coral/10 p-4 text-[13px]">
          <b className="text-coraltext">{tr.ingestion.cannotImport}</b>
          <ul className="mt-1 list-disc pl-5 text-ink">
            {preview.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {preview?.ok && (
        <div className="panel overflow-hidden">
          <div className="grid grid-cols-2 gap-px bg-line md:grid-cols-6">
            {[
              [tr.ingestion.statRowsRead, preview.totalRows],
              [tr.ingestion.statValid, preview.accepted],
              [tr.ingestion.statRejected, preview.rejectedCount],
              [tr.ingestion.statFileDups, preview.duplicatesInFile],
              [tr.ingestion.statNearDups, preview.nearDuplicates],
              [tr.ingestion.statAlreadyStored, preview.alreadyInDb],
            ].map(([k, v]) => (
              <div key={k as string} className="bg-surface p-3.5">
                <div className="eyebrow">{k}</div>
                <div className="text-[26px] font-extrabold tabular-nums text-ink">{v}</div>
              </div>
            ))}
          </div>
          <div className="border-t border-line p-4 text-[13px]">
            <p className="text-ink">
              {chunkModeTotal ? (
                <>
                  {preview.accepted}/{preview.totalRows} · <b>{chunkModeTotal.toLocaleString('en-IN')}</b>
                </>
              ) : (
                <>
                  <b>{preview.willSave}</b> · {tr.ingestion.normalisingNote}
                </>
              )}
              {preview.ignoredColumns.length > 0 && <> ({preview.ignoredColumns.join(', ')})</>}
            </p>
            <button
              className="btn mt-3"
              disabled={pending || (!chunkModeTotal && preview.willSave === 0)}
              onClick={() =>
                start(async () => {
                  if (mode === 'file' && file && (chunkModeTotal || preview.totalRows > 500)) {
                    await runChunkedUpload(file);
                  } else {
                    const out = await commitCsvAction(body());
                    setResult(out.ok ? { ...out, rejectedRows: preview.rejected } : out);
                  }
                })
              }
            >
              {pending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
                  {chunkProgress ? tpl(tr.ingestion.batchProgress, { current: chunkProgress.done, total: chunkProgress.total }) : tr.ingestion.stepImport}
                </>
              ) : chunkModeTotal ? (
                `${tr.ingestion.importBtn} (~${chunkModeTotal.toLocaleString('en-IN')})`
              ) : (
                `${tr.ingestion.importBtn} (${preview.willSave})`
              )}
            </button>
            {chunkProgress && (
              <div className="mt-3 space-y-1.5" role="status" aria-live="polite">
                <div className="flex justify-between text-[12px] text-slate">
                  <span>
                    {tpl(tr.ingestion.batchProgress, { current: chunkProgress.done, total: chunkProgress.total })} ({Math.round((chunkProgress.done / chunkProgress.total) * 100)}%)
                  </span>
                  <span>
                    {chunkProgress.saved} {tr.ingestion.statValid} · {chunkProgress.rejected} {tr.ingestion.statRejected}
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-elevated">
                  <div
                    className="h-full bg-cobalt transition-all"
                    style={{ width: `${Math.round((chunkProgress.done / chunkProgress.total) * 100)}%` }}
                  />
                </div>
              </div>
            )}
            {pending && !chunkProgress && (
              <p role="status" className="mt-2 text-[12px] text-slate">
                {tr.ingestion.normalisingNote}
              </p>
            )}
            {preview.willSave === 0 && <span className="ml-3 text-slate">{tr.ingestion.nothingNew}</span>}
          </div>
          {preview.rejected.length > 0 && (
            <div className="overflow-x-auto border-t border-line">
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 pt-3">
                <div className="eyebrow text-coraltext">
                  {tr.ingestion.rejectedRowsTitle}
                  {preview.rejectedCount > preview.rejected.length && ` (${preview.rejected.length} / ${preview.rejectedCount})`}
                </div>
                <button
                  type="button"
                  onClick={() => downloadRejectedCsv(preview.rejected)}
                  className="btn-ghost !min-h-[28px] !px-2.5 !py-0.5 !text-[11.5px]"
                >
                  <Download className="h-3 w-3" aria-hidden />
                  {tr.ingestion.downloadErrorCsv}
                </button>
              </div>
              <table className="w-full">
                <thead>
                  <tr>
                    <th className="th">{tr.ingestion.lineCol}</th>
                    <th className="th">{tr.ingestion.reasonCol}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.rejected.map((r) => (
                    <tr key={r.line}>
                      <td className="td">{r.line}</td>
                      <td className="td text-coraltext">{r.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="overflow-x-auto border-t border-line">
            <div className="eyebrow px-4 pt-3">{tr.ingestion.previewTableTitle} ({preview.sample.length})</div>
            <table className="w-full min-w-[720px]">
              <thead>
                <tr>
                  {[
                    tr.ingestion.lineCol,
                    tr.common.storeLabel,
                    tr.ingestion.channelLabel,
                    tr.ingestion.feedbackTextLabel,
                    tr.ingestion.timestampLabel,
                    tr.common.categoryLabel,
                    tr.common.severityLabel,
                    tr.common.languageLabel,
                  ].map((h) => (
                    <th key={h} className="th">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.sample.map((r) => (
                  <tr key={r.line}>
                    <td className="td">{r.line}</td>
                    <td className="td font-semibold">{r.store_code}</td>
                    <td className="td">{enumLabel(locale, 'channel', r.channel)}</td>
                    <td className="td max-w-[280px]">{r.text}</td>
                    <td className="td whitespace-nowrap font-mono text-[12px] text-slate">{r.timestamp.slice(0, 16)}Z</td>
                    <td className="td">{getCategoryLabel(r.category, locale)}</td>
                    <td className="td">{enumLabel(locale, 'severity', r.severity)}</td>
                    <td className="td">{r.language}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result && !result.ok && (
        <div role="alert" className="panel border-coral/60 bg-coral/10 p-4 text-[13px]">
          <b className="text-coraltext">{tr.ingestion.importDidNotComplete}</b>
          <ul className="mt-1 list-disc pl-5 text-ink">
            {result.errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </div>
      )}

      {result?.ok && (
        <div role="status" className="panel reveal border-mint/50 p-5">
          <div className="flex items-center gap-2 text-[15px] font-bold text-ink">
            <span className="grid h-6 w-6 place-items-center rounded-full bg-mint text-white">
              <Check className="h-3.5 w-3.5" aria-hidden />
            </span>
            {tr.ingestion.importComplete}
          </div>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {[
              [tr.ingestion.colSaved, result.saved, 'text-teal'],
              [tr.ingestion.statAlreadyStored, result.alreadyPresent, ''],
              [tr.ingestion.statRejected, result.rejected, result.rejected ? 'text-coraltext' : ''],
              [tr.ingestion.colDuplicates, result.duplicates, ''],
              [tr.ingestion.colIncidents, result.newIncidents, 'text-cobalttext'],
              [tr.ingestion.colSignals, result.newSignals, result.newSignals ? 'text-violettext' : ''],
            ].map(([k, v, t]) => (
              <div key={k as string} className="rounded-lg border border-line bg-elevated/55 p-3">
                <div className="eyebrow">{k}</div>
                <div className={`stat mt-2 !text-[26px] ${t}`}>{v}</div>
              </div>
            ))}
          </div>
          <NextStepBanner
            className="mt-4"
            recommendation={{
              eyebrow: tr.workflow.heading,
              title: `${result.saved} ${tr.ingestion.colSaved} · ${result.newIncidents} ${tr.ingestion.colIncidents} · ${result.newSignals} ${tr.ingestion.colSignals}`,
              detail: tr.workflow.hint,
              tone: result.newSignals > 0 ? 'warn' : 'ok',
              primary: {
                label: result.newSignals > 0 ? tr.navLabels['/signals'] : tr.navLabels['/incidents'],
                href: result.newSignals > 0 ? '/signals' : '/incidents',
              },
              secondary: [
                ...(result.newSignals > 0
                  ? [{ label: tr.navLabels['/incidents'], href: '/incidents' }]
                  : [{ label: tr.navLabels['/signals'], href: '/signals' }]),
                { label: tr.navLabels['/dashboard'], href: '/dashboard' },
              ],
            }}
          />
          {result.rejectedRows && result.rejectedRows.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => downloadRejectedCsv(result.rejectedRows ?? [])}
                className="btn-ghost"
              >
                <Download className="h-4 w-4" aria-hidden />
                {tr.ingestion.downloadRejectedCsv}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="panel flex flex-wrap items-center justify-between gap-3 border-cobalt/35 bg-cobalt/5 p-4 text-[12.5px]">
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-ink">{tr.ingestion.r5DatasetTitle}</div>
          <div className="text-slate">
            39,769 {tr.common.reportsUnit} (32,394 + 7,375)
          </div>
          {dbR5Status && (
            <div data-testid="r5-db-status" className="mt-1.5 text-[11.5px] font-medium text-ink">
              <b>{dbR5Status.archiveCount.toLocaleString()}</b> / 39,769 ·{' '}
              <b>{dbR5Status.labelsCount.toLocaleString()}</b> / 3,000 ·{' '}
              <b>{dbR5Status.operationalR5Count.toLocaleString()}</b> / 32,394
              {dbR5FlagsCount !== null && dbR5FlagsCount !== undefined && (
                <>
                  {' '}
                  · <b>{dbR5FlagsCount.toLocaleString()}</b> {tr.brief.emergingFlags.replace(/:\s*$/, '')}
                </>
              )}
            </div>
          )}
          {r5StaleNotice && (
            <div data-testid="r5-stale-notice" className="mt-1.5 rounded-md border border-amber/50 bg-amber/10 px-2.5 py-1.5 text-[11.5px] font-medium text-ambertext">
              {r5StaleNotice}
            </div>
          )}
          {(r5Loading || r5Percent > 0) && (
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-elevated" role="progressbar" aria-valuenow={r5Percent} aria-valuemin={0} aria-valuemax={100}>
              <div className="h-full bg-cobalt transition-all" style={{ width: `${r5Percent}%` }} />
            </div>
          )}
          {r5Status && <div data-testid="r5-status" className="mt-1.5 font-medium text-cobalttext">{r5Status}</div>}
          {!r5Loading && !r5Error && r5Percent === 100 && (
            <div className="mt-2 flex flex-wrap gap-2">
              <Link href="/signals" className="btn !text-[12px]">
                {tr.navLabels['/signals']}
              </Link>
              <Link href="/incidents" className="btn-ghost !text-[12px]">
                {tr.navLabels['/incidents']}
              </Link>
            </div>
          )}
          {r5Error && (
            <div data-testid="r5-error" role="alert" className="mt-1.5 rounded-md border border-coral/50 bg-coral/10 px-2.5 py-1.5 font-medium text-coraltext">
              {r5Error}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={r5Loading}
            onClick={() => void handleLoadBundledR5(false)}
            className="btn !text-[12px]"
          >
            {r5Loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <UploadCloud className="h-3.5 w-3.5" aria-hidden />}
            {r5Loading ? tr.ingestion.r5LoadingBtn : r5CanResume ? tr.ingestion.r5ResumeBtn : tr.ingestion.r5LoadBtn}
          </button>
          {r5CanResume && !r5Loading && (
            <button
              type="button"
              onClick={() => resetR5ImportState()}
              className="btn-ghost !text-[12px]"
            >
              {tr.ingestion.r5ResetBtn}
            </button>
          )}
        </div>
      </div>

      <div className="panel flex flex-wrap items-center justify-between gap-3 p-4 text-[12.5px]">
        <div>
          <div className="font-semibold text-ink">{tr.ingestion.autoCatTitle}</div>
          <div className="text-slate">
            {tr.ingestion.normalisingNote}
          </div>
          {reprocessMsg && <div className="mt-1 font-medium text-cobalttext">{reprocessMsg}</div>}
        </div>
        <button
          type="button"
          disabled={reprocessing}
          onClick={() => void handleReprocessUnclassified()}
          className="btn-ghost !text-[12px]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${reprocessing ? 'animate-spin' : ''}`} aria-hidden />
          {reprocessing ? tr.ingestion.backfillingBtn : tr.ingestion.backfillBtn}
        </button>
      </div>
    </div>
  );
}
