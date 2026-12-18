import { serverClient } from '@/lib/supabase/server';
import { loadIncidents, loadStores } from '@/lib/dashboard';
import {
  buildRegionalWeeklyBrief,
  incidentsCsv,
  mondayIsoOf,
  R5_REGIONS,
  weeklyBriefMarkdown,
  type WeeklyFeedbackInput,
  type WeeklyFlagInput,
} from '@/lib/brief';
import { classifyR5Feedback } from '@/lib/r5-classifier';
import { currentProfile, currentUser, validateRequestedScope } from '@/lib/permissions';

export const dynamic = 'force-dynamic';

interface BriefFeedbackRow {
  id: string;
  external_id: string | null;
  original_text: string;
  channel: string;
  timestamp: string;
  issue_type_id: string | null;
  severity: string | null;
  actionable_flag: number | null;
  rating: number | null;
  stores:
    | { store_code: string; store_name: string; region: string }
    | { store_code: string; store_name: string; region: string }[]
    | null;
}

interface BriefFlagRow {
  as_of_week_start: string;
  store_code: string;
  issue_type_id: string;
  confidence: number | null;
  evidence_feedback_ids: string[] | null;
  stores: { store_name: string; region: string } | { store_name: string; region: string }[] | null;
}

/** Active incidents (CSV) or Weekly Regional Intelligence Brief (Markdown), strictly RLS & role scoped. */
export async function GET(req: Request) {
  const sb = await serverClient();
  const [user, profile] = await Promise.all([currentUser(sb), currentProfile(sb)]);
  if (!user || !profile || profile.account_type !== 'staff' || profile.role === 'viewer') {
    return new Response('Unauthorized', { status: 401 });
  }

  const url = new URL(req.url);
  const region = url.searchParams.get('region') || undefined;
  const store = url.searchParams.get('store') || undefined;
  const format = url.searchParams.get('format') || 'csv';
  const reqWeek = url.searchParams.get('week');

  const authStores = await loadStores(sb).catch(() => []);
  const scopeCheck = validateRequestedScope(user, store, region, authStores);
  if (!scopeCheck.ok) {
    return new Response('Forbidden: outside authorized company or store scope', { status: 403 });
  }

  try {
    if (format === 'md') {
      const storesRes = await sb.from('stores').select('store_code,store_name,region');
      const stores = (storesRes.data ?? []) as { store_code: string; store_name: string; region: string }[];
      const weekStart = reqWeek && /^\d{4}-\d{2}-\d{2}$/.test(reqWeek) ? reqWeek : mondayIsoOf(new Date());
      const curStartMs = Date.parse(`${weekStart}T00:00:00Z`);
      const prevStartIso = new Date(curStartMs - 7 * 864e5).toISOString();
      const curEndIso = new Date(curStartMs + 7 * 864e5 - 1).toISOString();

      const [fbRes, flagsRes] = await Promise.all([
        sb
          .from('feedback')
          .select('id,external_id,original_text,channel,timestamp,issue_type_id,severity,actionable_flag,rating,stores!feedback_store_id_fkey(store_code,store_name,region)')
          .gte('timestamp', prevStartIso)
          .lte('timestamp', curEndIso)
          .limit(3000),
        sb
          .from('r5_emerging_flags')
          .select('as_of_week_start,store_code,issue_type_id,confidence,evidence_feedback_ids,stores(store_name,region)')
          .eq('as_of_week_start', weekStart)
          .limit(50),
      ]);

      const fbInputs: WeeklyFeedbackInput[] = ((fbRes.data ?? []) as BriefFeedbackRow[])
        .map((r) => {
          const st = Array.isArray(r.stores) ? r.stores[0] : r.stores;
          const cls = !r.issue_type_id ? classifyR5Feedback({ text: r.original_text, channel: r.channel, rating: r.rating, storeCode: st?.store_code, stores }) : null;
          const code = st?.store_code ?? cls?.inferred_store_code ?? null;
          const matched = code ? stores.find((s) => s.store_code === code) : undefined;
          const reg = st?.region ?? matched?.region;
          if (!reg) return null;
          return {
            feedback_id: r.external_id ?? r.id,
            created_at: r.timestamp,
            store_code: code,
            store_name: st?.store_name ?? matched?.store_name ?? code,
            region: reg,
            channel: r.channel,
            issue_type_id: r.issue_type_id ?? cls?.issue_type_id ?? null,
            severity: (r.severity ?? cls?.severity ?? null) as WeeklyFeedbackInput['severity'],
            actionable_flag: r.actionable_flag ?? cls?.actionable_flag ?? null,
            original_text: r.original_text,
          } satisfies WeeklyFeedbackInput;
        })
        .filter((x): x is WeeklyFeedbackInput => !!x);

      const flags: WeeklyFlagInput[] = ((flagsRes.data ?? []) as BriefFlagRow[])
        .map((fl) => {
          const st = Array.isArray(fl.stores) ? fl.stores[0] : fl.stores;
          return {
            as_of_week_start: fl.as_of_week_start,
            store_code: fl.store_code,
            store_name: st?.store_name ?? fl.store_code,
            region: st?.region ?? '',
            issue_type_id: fl.issue_type_id,
            confidence: Number(fl.confidence ?? 0.5),
            evidence_feedback_ids: (fl.evidence_feedback_ids ?? []) as string[],
          };
        })
        .filter((x) => !!x.region);

      const regs = region ? [region] : [...R5_REGIONS].filter((r) => profile.role === 'admin' || !profile.scope_region || profile.scope_region === r);
      const md = regs.map((r) => weeklyBriefMarkdown(buildRegionalWeeklyBrief({ region: r, weekStart, feedback: fbInputs, flags }))).join('\n---\n\n');
      return new Response(md, {
        headers: {
          'content-type': 'text/markdown; charset=utf-8',
          'content-disposition': `attachment; filename="rivet-weekly-brief-${weekStart}.md"`,
        },
      });
    }

    const rows = (await loadIncidents(sb, { region, store })).filter((i) =>
      ['new', 'acknowledged', 'investigating', 'escalated', 'resolved'].includes(i.status),
    );
    return new Response(incidentsCsv(rows), {
      headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="rivet-incidents-priority-report.csv"' },
    });
  } catch {
    return new Response('Unable to export incidents right now.', { status: 500 });
  }
}
