import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { currentUser, can } from '@/lib/permissions';
import { PageHeader, ErrorPanel, EmptyState } from '@/components/ui';
import {
  UsersClient,
  type ApprovalReqRow,
  type InvitationRow,
  type ManagedUserRow,
  type PolicyRow,
  type StoreOption,
} from '@/components/UsersClient';
import { getServerTranslations } from '@/lib/i18n-server';
import { formatDateTimeLocalized } from '@/lib/i18n-core';
import { Building2, Briefcase, ClipboardCheck } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function UsersPage() {
  const sb = await serverClient();
  const [me, { locale, t }] = await Promise.all([currentUser(sb), getServerTranslations()]);

  const head = (
    <PageHeader
      eyebrow={t.users.eyebrow}
      title={t.users.title}
      description={t.users.sub}
    />
  );

  if (!me) {
    return (
      <>
        {head}
        <ErrorPanel message={t.users.permissionError} locale={locale} />
      </>
    );
  }

  // Worker / Analyst read-only assigned branch view
  if (!can(me.role, 'manage')) {
    const [{ data: storeData }, { data: compData }] = await Promise.all([
      me.store_id
        ? sb.from('stores').select('id,store_code,store_name,city,region').eq('id', me.store_id).maybeSingle()
        : Promise.resolve({ data: null }),
      me.company_id
        ? sb.from('companies').select('id,name,company_code').eq('id', me.company_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    const st = storeData as { store_code: string; store_name: string; city: string; region: string } | null;
    const comp = compData as { name: string; company_code: string } | null;
    return (
      <>
        {head}
        <section className="panel p-6" data-testid="worker-branch-overview">
          <div className="eyebrow text-cobalttext">{t.users.workerOverviewTitle}</div>
          <h2 className="mt-1 text-[20px] font-extrabold text-ink">{me.name}</h2>
          <p className="mt-1 text-[13px] text-slate">{t.users.workerOverviewSub}</p>
          <dl className="mt-4 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-line bg-elevated/55 p-3.5">
              <dt className="eyebrow flex items-center gap-1"><Building2 className="h-3 w-3" aria-hidden /> {t.auth.gates.companyLabel}</dt>
              <dd className="mt-1 font-bold text-ink">{comp ? `${comp.name} (${comp.company_code})` : '—'}</dd>
            </div>
            <div className="rounded-xl border border-line bg-elevated/55 p-3.5">
              <dt className="eyebrow">{t.auth.gates.storeLabel}</dt>
              <dd className="mt-1 font-bold text-ink">
                {st ? `${st.store_code} · ${st.store_name} (${st.city})` : t.common.unassigned}
              </dd>
            </div>
            <div className="rounded-xl border border-line bg-elevated/55 p-3.5">
              <dt className="eyebrow flex items-center gap-1"><Briefcase className="h-3 w-3" aria-hidden /> {t.users.colRole}</dt>
              <dd className="mt-1 font-bold text-ink">
                {t.enums.role[me.role as keyof typeof t.enums.role] ?? me.role}
                {me.designation ? ` · ${me.designation}` : ''}
              </dd>
            </div>
          </dl>
          <div className="mt-5">
            <Link href="/resolve" className="btn-primary inline-flex items-center gap-2 text-[13px]">
              <ClipboardCheck className="h-4 w-4" aria-hidden />
              {t.navLabels['/resolve']}
            </Link>
          </div>
        </section>
      </>
    );
  }

  const isAdmin = me.role === 'admin';

  const [reqRes, userRes, polRes, storeRes, compRes, invRes, auditRes, outboxRes] = await Promise.all([
    sb
      .from('registration_requests')
      .select(
        'id,user_id,full_name,email,requested_role,city,requested_region,requested_store_id,reason,status,approved_role,assigned_region,assigned_store_id,decided_by,decided_at,decision_reason,created_at,designation',
      )
      .order('created_at', { ascending: false })
      .limit(100),
    sb
      .from('users')
      .select('id,name,email,role,account_status,is_active,scope_region,store_id,city,department,designation,scope_review_required,company_id,created_at,last_active_at')
      .order('created_at', { ascending: false })
      .limit(200),
    sb.from('approval_policy').select('role_name,allow_manager_approval').order('role_name'),
    sb.from('stores').select('id,company_id,store_code,store_name,region,city,qr_token').order('store_code'),
    me.company_id
      ? sb.from('companies').select('id,name,company_code').eq('id', me.company_id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    sb
      .from('invitations')
      .select('id,company_id,store_id,invited_email,invited_phone,assigned_role,designation,expires_at,accepted_at,revoked_at,created_at')
      .order('created_at', { ascending: false })
      .limit(50),
    isAdmin
      ? sb.from('user_role_audit').select('id,target_user_id,actor_id,action,details,created_at').order('created_at', { ascending: false }).limit(25)
      : Promise.resolve({ data: [] as any[] }),
    isAdmin
      ? sb.from('email_outbox').select('id,recipient_email,template,status,attempts,last_error,sent_at,created_at').order('created_at', { ascending: false }).limit(20)
      : Promise.resolve({ data: [] as any[], error: null }),
  ]);

  if (reqRes.error || userRes.error) {
    const rawMsg = (reqRes.error ?? userRes.error)?.message ?? 'Could not load user directory.';
    const missingMig = /does not exist|schema cache|PGRST205/i.test(rawMsg);
    return (
      <>
        {head}
        <ErrorPanel
          locale={locale}
          message={
            missingMig
              ? 'Database migrations for team/company isolation have not been applied to this Supabase project yet.'
              : rawMsg
          }
        />
      </>
    );
  }

  const requests = (reqRes.data ?? []) as ApprovalReqRow[];
  const users = (userRes.data ?? []) as ManagedUserRow[];
  const policies = (polRes.data ?? []) as PolicyRow[];
  const stores = (storeRes.data ?? []) as StoreOption[];
  const company = compRes && !(compRes as any).error ? ((compRes as any).data as { id: string; name: string; company_code: string } | null) : null;
  const invitations = invRes && !(invRes as any).error ? ((invRes as any).data ?? []) as InvitationRow[] : [];
  const audits = (auditRes.data ?? []) as any[];
  const outboxRows = (outboxRes && !(outboxRes as any).error ? (outboxRes as any).data ?? [] : []) as any[];
  const nameOf = (id: string | null) => (id ? users.find((u) => u.id === id)?.name ?? id.slice(0, 8) : t.common.systemActor);

  return (
    <>
      {head}

      <section className="mb-5 grid grid-cols-2 gap-3 md:grid-cols-4" aria-label={t.users.title}>
        {[
          [t.users.summaryPending, requests.filter((r) => r.status === 'pending').length, 'border-t-amber text-ambertext'],
          [t.users.summaryApproved, users.filter((u) => u.account_status === 'approved').length, 'border-t-mint text-teal'],
          [t.users.summaryRejected, requests.filter((r) => r.status === 'rejected').length, 'border-t-coral text-coraltext'],
          [t.users.summarySuspended, users.filter((u) => u.account_status === 'suspended').length, 'border-t-coral text-coraltext'],
        ].map(([k, v, cls]) => (
          <div key={k as string} className={`panel border-t-2 ${String(cls).split(' ')[0]} p-4`}>
            <div className="eyebrow">{k}</div>
            <div className={`stat mt-2 ${String(cls).split(' ')[1] ?? ''}`}>{v}</div>
          </div>
        ))}
      </section>

      <UsersClient
        isAdmin={isAdmin}
        requests={requests}
        users={users}
        policies={policies}
        stores={stores}
        company={company}
        invitations={invitations}
        viewerStoreId={me.store_id ?? null}
        initialLocale={locale}
      />

      {isAdmin && (
        <section className="panel mt-6 overflow-hidden" aria-label={t.users.auditLogTitle}>
          <div className="border-b border-line bg-elevated/50 px-5 py-4">
            <h2 className="panel-title">{t.users.auditLogTitle}</h2>
            <p className="mt-0.5 text-[12px] text-slate">{t.users.auditLogSub}</p>
          </div>
          {audits.length === 0 ? (
            <EmptyState title={t.users.noAuditEvents} />
          ) : (
            <ul className="divide-y divide-line">
              {audits.map((a) => (
                <li key={a.id} className="flex flex-wrap items-baseline gap-x-2 px-5 py-3 text-[12.5px]">
                  <span className="font-mono text-[11.5px] text-slate">{formatDateTimeLocalized(a.created_at, locale)}</span>
                  <span className="rounded bg-elevated px-2 py-0.5 text-[11px] font-bold uppercase text-cobalttext">{a.action.replace(/_/g, ' ')}</span>
                  <span className="font-semibold text-ink">{nameOf(a.target_user_id)}</span>
                  <span className="text-slate">{nameOf(a.actor_id)}</span>
                  {a.details?.reason && <span className="text-slate">· {String(a.details.reason)}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {isAdmin && outboxRows.length > 0 && (
        <section className="panel mt-6 overflow-hidden" aria-label={t.users.outboxTitle}>
          <div className="border-b border-line bg-elevated/50 px-5 py-4">
            <h2 className="panel-title">{t.users.outboxTitle} ({outboxRows.length})</h2>
            <p className="mt-0.5 text-[12px] text-slate">{t.users.outboxSub}</p>
          </div>
          <ul className="divide-y divide-line">
            {outboxRows.map((m) => (
              <li key={m.id} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3 text-[12.5px]">
                <div>
                  <span className="font-semibold text-ink">{m.recipient_email}</span>
                  <span className="ml-2 text-slate">{m.template.replace(/_/g, ' ')}</span>
                  {m.last_error && <div className="mt-0.5 text-[11.5px] text-coraltext">{m.last_error}</div>}
                </div>
                <div className="flex items-center gap-2">
                  <span className="rounded-full border border-line bg-elevated px-2 py-0.5 text-[10.5px] font-bold uppercase text-ink">
                    {m.status} ({m.attempts})
                  </span>
                  <span className="font-mono text-[11.5px] text-slate">{formatDateTimeLocalized(m.sent_at ?? m.created_at, locale)}</span>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
