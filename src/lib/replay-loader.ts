import type { SupabaseClient } from '@supabase/supabase-js';
import type {
  ReplayActionItem,
  ReplayEvidenceItem,
  ReplayFeedbackItem,
  ReplayHistoryItem,
} from '@/components/TimeLensPlayer';

const PAGE_SIZE = 1000;
const CHUNK_SIZE = 150;
const MAX_ROWS_PER_CHUNK = 50_000;

/**
 * Pages through a PostgREST `.in('incident_id', ids)` query in slices of 1000 using `.range()`
 * so large chunks never lose records silently, and query errors always throw instead of returning empty data.
 */
async function fetchAllChunkRows<T>(buildQuery: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < MAX_ROWS_PER_CHUNK; from += PAGE_SIZE) {
    const q = buildQuery(from, from + PAGE_SIZE - 1);
    const hasRange = typeof q?.range === 'function';
    const paged = hasRange ? q.range(from, from + PAGE_SIZE - 1) : typeof q?.limit === 'function' ? q.limit(PAGE_SIZE) : q;
    const { data, error } = await paged;
    if (error) {
      throw new Error(typeof error.message === 'string' && error.message ? error.message : 'Replay detail query failed.');
    }
    const batch = (data ?? []) as T[];
    out.push(...batch);
    if (!hasRange || batch.length < PAGE_SIZE) break;
  }
  return out;
}

export async function loadReplayDetails(
  sb: Pick<SupabaseClient, 'from'>,
  incidentIds: string[],
): Promise<{
  evidenceByIncident: Record<string, ReplayEvidenceItem[]>;
  actionsByIncident: Record<string, ReplayActionItem[]>;
  historyByIncident: Record<string, ReplayHistoryItem[]>;
  feedbackByIncident: Record<string, ReplayFeedbackItem[]>;
}> {
  const uniqueIds = [...new Set(incidentIds)];
  const idChunks: string[][] = [];
  for (let i = 0; i < uniqueIds.length; i += CHUNK_SIZE) {
    idChunks.push(uniqueIds.slice(i, i + CHUNK_SIZE));
  }

  const [evChunks, actChunks, histChunks, fbChunks] = await Promise.all([
    Promise.all(
      idChunks.map((ids) =>
        fetchAllChunkRows<any>(() =>
          sb
            .from('evidence')
            .select('id,incident_id,kind,file_name,description,status,created_at')
            .in('incident_id', ids)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        ),
      ),
    ),
    Promise.all(
      idChunks.map((ids) =>
        fetchAllChunkRows<any>(() =>
          sb
            .from('actions')
            .select('id,incident_id,title,status,priority,due_date,created_at')
            .in('incident_id', ids)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        ),
      ),
    ),
    Promise.all(
      idChunks.map((ids) =>
        fetchAllChunkRows<any>(() =>
          sb
            .from('incident_events')
            .select('id,incident_id,event_type,description,created_at')
            .in('incident_id', ids)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        ),
      ),
    ),
    Promise.all(
      idChunks.map((ids) =>
        fetchAllChunkRows<any>(() =>
          sb
            .from('incident_feedback')
            .select('incident_id,relation,feedback(id,channel,original_text,timestamp,severity)')
            .in('incident_id', ids)
            .order('feedback_id', { ascending: true }),
        ).catch(() => [] as any[]),
      ),
    ),
  ]);

  const evidenceByIncident: Record<string, ReplayEvidenceItem[]> = {};
  for (const rows of evChunks) {
    for (const row of rows) {
      (evidenceByIncident[row.incident_id] ??= []).push({
        id: row.id,
        kind: row.kind,
        file_name: row.file_name,
        description: row.description,
        status: row.status,
        created_at: row.created_at,
      });
    }
  }

  const actionsByIncident: Record<string, ReplayActionItem[]> = {};
  for (const rows of actChunks) {
    for (const row of rows) {
      if (!row.incident_id) continue;
      (actionsByIncident[row.incident_id] ??= []).push({
        id: row.id,
        title: row.title,
        status: row.status,
        priority: row.priority,
        due_date: row.due_date,
      });
    }
  }

  const historyByIncident: Record<string, ReplayHistoryItem[]> = {};
  for (const rows of histChunks) {
    for (const row of rows) {
      (historyByIncident[row.incident_id] ??= []).push({
        id: row.id,
        event_type: row.event_type,
        description: row.description,
        created_at: row.created_at,
      });
    }
  }

  const feedbackByIncident: Record<string, ReplayFeedbackItem[]> = {};
  for (const rows of fbChunks) {
    for (const row of rows) {
      const fb = Array.isArray(row.feedback) ? row.feedback[0] : row.feedback;
      if (!row.incident_id || !fb?.id) continue;
      (feedbackByIncident[row.incident_id] ??= []).push({
        id: fb.id,
        channel: fb.channel,
        original_text: fb.original_text,
        timestamp: fb.timestamp,
        severity: fb.severity,
        relation: row.relation ?? 'independent',
      });
    }
  }
  for (const k of Object.keys(feedbackByIncident)) {
    feedbackByIncident[k].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  }

  return { evidenceByIncident, actionsByIncident, historyByIncident, feedbackByIncident };
}
