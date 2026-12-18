import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { currentUser, validateRequestedScope } from '@/lib/permissions';
import { CATEGORIES } from '@/engine';
import { ACTIVE_STATUSES, parseFilters } from '@/lib/filters';
import { loadIncidents, loadStores } from '@/lib/dashboard';
import { orchestratePortfolioBriefAsync } from '@/lib/ai/orchestrator';
import { getCachedScopedBrief, setCachedScopedBrief } from '@/lib/ai/brief-cache';

export async function POST(req: Request) {
  const sb = await serverClient();
  const me = await currentUser(sb);
  if (!me) {
    return NextResponse.json({ ok: false, error: 'Authentication required.' }, { status: 401 });
  }

  let body: {
    surface?: string;
    region?: string;
    store?: string;
    range?: string;
    refresh?: boolean;
  } = {};
  try {
    body = (await req.json()) as typeof body;
  } catch {
    body = {};
  }

  const surface = body.surface === 'signals' ? 'signals' : 'dashboard';
  const f = parseFilters(
    {
      region: typeof body.region === 'string' ? body.region : undefined,
      store: typeof body.store === 'string' ? body.store : undefined,
      range: typeof body.range === 'string' ? body.range : undefined,
    },
    CATEGORIES,
  );

  const authStores = await loadStores(sb).catch(() => []);
  const scopeCheck = validateRequestedScope(me, f.store, f.region, authStores);
  if (!scopeCheck.ok) {
    return NextResponse.json(
      { ok: false, error: 'Requested store or region is outside your authorized company scope.' },
      { status: 403 },
    );
  }

  // Strict per-user + role + store/region scope key: zero cross-user or cross-scope cache reuse.
  const cacheKey = `${me.id}:${me.role}:${me.scope_region ?? ''}:${me.store_id ?? ''}:${surface}:${f.region ?? ''}:${f.store ?? ''}:${f.range}`;
  if (!body.refresh) {
    const cachedBrief = getCachedScopedBrief(cacheKey);
    if (cachedBrief) {
      return NextResponse.json({ ok: true, cached: true, brief: cachedBrief });
    }
  }

  try {
    const onlySignals = surface === 'signals';
    const [incidents, peopleRes, overdueRes] = await Promise.all([
      loadIncidents(sb, f, undefined, onlySignals),
      sb.rpc('list_assignable_users'),
      surface === 'dashboard'
        ? sb.from('actions').select('incident_id,due_date,status').neq('status', 'resolved').limit(500)
        : Promise.resolve({ data: [] as any[], error: null }),
    ]);

    const active = incidents.filter((i) => ACTIVE_STATUSES.includes(i.status));
    const today = new Date().toISOString().slice(0, 10);
    const overdueIds = [
      ...new Set(
        ((overdueRes.data ?? []) as { incident_id: string | null; due_date: string | null; status: string }[])
          .filter((a) => a.incident_id && a.due_date && a.due_date < today && a.status !== 'resolved')
          .map((a) => a.incident_id as string),
      ),
    ];
    const team = (peopleRes.data ?? []) as { id: string; name: string; role: string }[];
    const scopeName =
      surface === 'signals'
        ? f.region
          ? `${f.region} Emerging Signals`
          : 'Emerging Signals Watch'
        : f.region
          ? `${f.region} Region`
          : me.scope_region
            ? `${me.scope_region} Region`
            : 'Authorized Network';

    const brief = await orchestratePortfolioBriefAsync({
      scopeName,
      incidents: surface === 'signals' ? incidents : active,
      overdueIncidentIds: overdueIds,
      feedbackCount: incidents.reduce((sum, r) => sum + (Number(r.observed_count) || 0), 0),
      team,
      useLlm: true,
    });

    setCachedScopedBrief(cacheKey, brief);

    return NextResponse.json({ ok: true, cached: false, brief });
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Could not generate AI intelligence brief right now.' },
      { status: 500 },
    );
  }
}
