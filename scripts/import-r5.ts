#!/usr/bin/env tsx
/**
 * Repeatable, batched R5 dataset importer into Supabase R5 tables (strictly service-role CLI).
 * Usage: npx tsx scripts/import-r5.ts --data <path-to-R5-data-folder>
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { adminClient, loadStores, persistBatch } from '../src/db';
import { DEFAULT_CONFIG, processFeedback, toBatchPayload } from '../src/pipeline';
import {
  importR5DatasetBatched,
  parseR5EmergingFlagsCsv,
  parseR5FeedbackCsv,
  parseR5TrainingLabelsCsv,
  parseStoreMasterCsv,
  parseWeekCalendarCsv,
} from '../src/lib/r5-import';

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && process.argv[idx + 1] ? process.argv[idx + 1] : null;
}

async function main() {
  const dirArg = parseArg('--data') ?? process.env.R5_DATA_DIR;
  const withOps = process.argv.includes('--with-operational');
  if (!dirArg) {
    console.error('Usage: npx tsx scripts/import-r5.ts --data <path-to-R5-data-dir> [--with-operational]');
    process.exit(2);
  }
  const dir = resolve(dirArg);
  const stores = parseStoreMasterCsv(readFileSync(join(dir, 'store_master.csv'), 'utf8'));
  const weeks = parseWeekCalendarCsv(readFileSync(join(dir, 'week_calendar.csv'), 'utf8'));
  const feedback = parseR5FeedbackCsv(readFileSync(join(dir, 'feedback.csv'), 'utf8'), stores, weeks);
  const rawById = new Map(feedback.map((f) => [f.feedback_id, { week_index: f.week_index }]));
  const labels = parseR5TrainingLabelsCsv(readFileSync(join(dir, 'feedback_labels_train.csv'), 'utf8'), rawById);
  const flagsCandidate = existsSync(join(dir, 'R5_emerging_flags.csv'))
    ? join(dir, 'R5_emerging_flags.csv')
    : existsSync(join(dir, '..', 'submission', 'R5_emerging_flags.csv'))
      ? join(dir, '..', 'submission', 'R5_emerging_flags.csv')
      : null;
  const flags = flagsCandidate ? parseR5EmergingFlagsCsv(readFileSync(flagsCandidate, 'utf8')) : [];

  const c = adminClient();
  const summary = await importR5DatasetBatched(c, { stores, weeks, feedback, labels, flags }, 500);

  let opsSaved = 0;
  let opsIncidents = 0;
  if (withOps) {
    const storeRefs = await loadStores(c);
    for (let i = 0; i < feedback.length; i += 500) {
      const slice = feedback.slice(i, i + 500);
      const rawRows = slice
        .map((f) => {
          const sc = f.raw_store_id || f.inferred_store_code;
          if (!sc) return null;
          return {
            external_id: f.feedback_id,
            store_code: sc,
            channel: f.channel,
            text: f.raw_text,
            rating: f.rating ?? undefined,
            timestamp: f.created_at,
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      if (!rawRows.length) continue;
      const res = processFeedback(rawRows, storeRefs, DEFAULT_CONFIG);
      const payload = toBatchPayload(res, {
        file_name: `R5_cli_ops_${i}`,
        source: 'csv',
        is_demo: false,
        data_source: 'r5_synthetic',
        is_synthetic: true,
      });
      payload.job.records_processed = slice.length;
      payload.job.records_rejected = (slice.length - rawRows.length) + res.rejected.length;
      const batch = await persistBatch(c, payload);
      opsSaved += Number(batch.saved ?? 0);
      opsIncidents += Number(batch.new_incidents ?? 0);
    }
  }

  console.log('R5 dataset import completed:', JSON.stringify({ ...summary, withOps, opsSaved, opsIncidents }));
}

main().catch((err) => {
  console.error('R5 import failed:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
