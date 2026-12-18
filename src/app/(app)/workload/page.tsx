import { serverClient } from '@/lib/supabase/server';
import { currentUser, can } from '@/lib/permissions';
import { computeUserStats, scopeWorkloadCandidates, type ScopedStoreRef, type WorkloadCandidate } from '@/lib/workload';
import { PageHeader, ErrorPanel } from '@/components/ui';
import { WorkloadClient, type AssignmentAuditRow, type AutoJobRow, type BatchRow, type TeamWorkloadView, type WorkloadRecView } from '@/components/WorkloadClient';
import { getServerTranslations } from '@/lib/i18n-server';

export const dynamic = 'force-dynamic';

export default async function WorkloadPage() {
  const { locale, t: tr } = await getServerTranslations();
  const sb = await serverClient();
  const me = await currentUser(sb);
  const head = (
    <PageHeader
      eyebrow={tr.workload.eyebrow}
      title={tr.workload.title}
      description={tr.workload.sub}
      helpTip={tr.workload.sub}
    />
  );

  if (!me || !can(me.role, 'manage')) {
    return (
      <>
        {head}
        <ErrorPanel
          message={
            locale === 'en'
              ? 'Only Admin and Manager accounts can view AI workload distribution.'
              : tr.users.permissionError
          }
          locale={locale}
        />
      </>
    );
  }

  const todayIso = new Date().toISOString().slice(0, 10);
  const [
    storesRes,
    { data: openInc },
    { data: openAct },
    { data: recs },
    { data: batches },
    { data: cfg },
    { data: assignable },
    usersRes,
    jobsRes,
    auditRes,
  ] = await Promise.all([
    sb.from('stores').select('id,store_code,store_name,region').order('store_code'),
    sb
      .from('incidents')
      .select('id,assigned_to,priority,department,region,status')
      .in('status', ['new', 'acknowledged', 'investigating', 'escalated'])
      .limit(400),
    sb
      .from('actions')
      .select('id,assigned_to,priority,due_date,status')
      .neq('status', 'resolved')
      .limit(400),
    sb
      .from('workload_recommendations')
      .select('id,target_type,incident_id,action_id,recommended_user_id,status,score,reason,explanation,alternatives,error_message,created_at,incidents(title),actions(title)')
      .order('created_at', { ascending: false })
      .limit(60),
    sb.from('workload_batches').select('*').order('created_at', { ascending: false }).limit(15),
    sb.from('workload_config').select('mode,auto_assign_critical,max_batch_size').eq('key', 'default').maybeSingle(),
    sb.rpc('list_assignable_users'),
    sb
      .from('users')
      .select('id,name,role,account_status,is_active,scope_region,store_id,department,skills')
      .eq('account_status', 'approved')
      .eq('is_active', true),
    sb
      .from('workload_jobs')
      .select('id,incident_id,source,status,attempts,reason,last_error,assigned_to,created_at,completed_at')
      .order('created_at', { ascending: false })
      .limit(20),
    sb
      .from('assignment_audit')
      .select('id,incident_id,assigned_to,previous_assignee,mode,score,reason,trigger_source,actor_type,outcome,created_at')
      .order('created_at', { ascending: false })
      .limit(20),
  ]);

  if (storesRes.error) {
    return (
      <>
        {head}
        <ErrorPanel message={tr.common.dataLoadErrorTitle} locale={locale} />
      </>
    );
  }
  const stores = (storesRes.data ?? []) as ScopedStoreRef[];

  // Fail closed for managers missing or holding invalid store_id/scope_region before loading workload tables.
  const precheckScope = scopeWorkloadCandidates([], me, stores);
  if (!precheckScope.ok) {
    return (
      <>
        {head}
        <ErrorPanel message={precheckScope.error} locale={locale} />
      </>
    );
  }

  let rawUsers = usersRes.data as any[] | null;
  if (usersRes.error) {
    const legacyUsers = await sb
      .from('users')
      .select('id,name,role,account_status,is_active,scope_region,store_id,department')
      .eq('account_status', 'approved')
      .eq('is_active', true);
    if (legacyUsers.error) {
      if (me.role !== 'admin') {
        return (
          <>
            {head}
            <ErrorPanel message={tr.common.dataLoadErrorTitle} locale={locale} />
          </>
        );
      }
      rawUsers = ((assignable ?? []) as any[]).map((u) => ({
        id: u.id,
        name: u.name,
        role: u.role,
        account_status: 'approved',
        is_active: true,
        scope_region: null,
        store_id: null,
        department: null,
        skills: [],
      }));
    } else {
      rawUsers = (legacyUsers.data ?? []).map((u: any) => ({ ...u, skills: [] }));
    }
  }

  const normalizedCandidates: WorkloadCandidate[] = (rawUsers ?? []).map((u: any) => ({
    ...u,
    skills: Array.isArray(u.skills) ? u.skills : [],
  }));
  const scoped = scopeWorkloadCandidates(normalizedCandidates, me, stores);
  if (!scoped.ok) {
    return (
      <>
        {head}
        <ErrorPanel message={scoped.error} locale={locale} />
      </>
    );
  }
  const candidates = scoped.candidates;
  const scopedCandidateIds = new Set(candidates.map((c) => c.id));
  const scopedAssignable = ((assignable ?? []) as { id: string; name: string; role: string }[]).filter((u) =>
    me.role === 'admin' ? true : scopedCandidateIds.has(u.id),
  );

  const statsMap = computeUserStats(candidates, (openInc ?? []) as any[], (openAct ?? []) as any[], todayIso);
  const teamLoad: TeamWorkloadView[] = candidates
    .filter((u) => ['admin', 'manager', 'analyst', 'store_ops'].includes(u.role))
    .map((u) => {
      const st = statsMap.get(u.id);
      return {
        id: u.id,
        name: u.name,
        role: u.role,
        department: u.department,
        scope_region: u.scope_region,
        openIncidents: st?.openIncidents ?? 0,
        openActions: st?.openActions ?? 0,
        overdueActions: st?.overdueActions ?? 0,
        highPriorityCount: st?.highPriorityCount ?? 0,
      };
    })
    .sort((a, b) => a.openIncidents + a.openActions - (b.openIncidents + b.openActions));

  const incRows = (openInc ?? []) as any[];
  const actRows = (openAct ?? []) as any[];
  const unassignedCount = incRows.filter((i) => !i.assigned_to).length + actRows.filter((a) => !a.assigned_to).length;
  const overdueTotal = actRows.filter((a) => a.due_date && a.due_date < todayIso).length;
  const recViews: WorkloadRecView[] = ((recs ?? []) as any[]).map((r) => ({
    ...r,
    targetTitle:
      r.target_type === 'incident'
        ? r.incidents?.title ?? 'Incident'
        : r.actions?.title ?? 'Action',
  }));

  return (
    <>
      {head}

      <section className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={tr.workload.title}>
        {[
          [tr.workload.unassignedWork, unassignedCount, 'border-t-cobalt text-cobalttext'],
          [tr.workload.openIncidents, incRows.length, 'border-t-indigoaccent text-ink'],
          [tr.workload.overdueTasks, overdueTotal, overdueTotal ? 'border-t-coral text-coraltext' : 'border-t-line text-ink'],
          [tr.workload.pendingReviews, recViews.filter((r) => r.status === 'pending').length, 'border-t-violetaccent text-violettext'],
        ].map(([k, v, cls]) => (
          <div key={k as string} className={`panel border-t-2 ${String(cls).split(' ')[0]} p-4`}>
            <div className="eyebrow">{k}</div>
            <div className={`stat mt-2 ${String(cls).split(' ')[1] ?? ''}`}>{v}</div>
          </div>
        ))}
      </section>

      <WorkloadClient
        isAdmin={me.role === 'admin'}
        canManage={can(me.role, 'manage')}
        recommendations={recViews}
        teamLoad={teamLoad}
        batches={(batches ?? []) as BatchRow[]}
        config={(cfg as any) ?? { mode: 'auto', auto_assign_critical: false, max_batch_size: 50 }}
        assignable={scopedAssignable}
        jobs={(jobsRes.error ? [] : jobsRes.data ?? []) as AutoJobRow[]}
        audits={(auditRes.error ? [] : auditRes.data ?? []) as AssignmentAuditRow[]}
      />
    </>
  );
}
