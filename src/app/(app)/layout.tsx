import { redirect } from 'next/navigation';
import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { serverClient } from '@/lib/supabase/server';
import { supabaseConfigured } from '@/lib/env';
import { currentProfile, getAuthUser } from '@/lib/permissions';
import { Shell } from '@/components/Shell';
import { loadStores } from '@/lib/dashboard';
import { getServerLocale, getServerTranslations } from '@/lib/i18n-server';
import { LanguageToggle } from '@/components/LanguageToggle';
import { ErrorPanel } from '@/components/ui';
import { Wordmark } from '@/components/Logo';
import { logout } from '@/app/actions';
import { Clock, ShieldAlert, XCircle, LogOut, MailWarning, CheckCircle2 } from 'lucide-react';
import { ResendVerificationCard } from '@/components/ResendVerificationCard';
import { isMissingColumnError, isSchemaFeatureMissing, markSchemaFeatureMissing } from '@/lib/schema-probe';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function AppLayout({ children }: { children: ReactNode }) {
  if (!supabaseConfigured()) redirect('/login');
  const [{ locale, t }, sb] = await Promise.all([getServerTranslations(), serverClient()]);
  const profile = await currentProfile(sb);
  if (!profile) {
    const { data: auth } = await getAuthUser(sb);
    if (!auth.user) redirect('/login');
    return (
      <div className="mx-auto max-w-lg p-10">
        <ErrorPanel locale={locale} message={t.auth.gates.unprovisionedBody} />
      </div>
    );
  }

  // Strictly isolate customers, viewer profiles, and unassigned/direct-signup identities away from internal staff operations
  if (profile.account_type === 'customer') {
    redirect('/portal');
  }

  // Strictly block unverified, pending, rejected, suspended, viewer, or unassigned profiles from entering the staff Command Center
  if (!profile.email_verified || profile.account_status !== 'approved' || !profile.is_active || profile.account_type !== 'staff' || profile.role === 'viewer') {
    const status = !profile.is_active && profile.account_status === 'approved' ? 'suspended' : profile.account_status;
    const { data: reqRow } = await sb
      .from('registration_requests')
      .select('requested_role,city,requested_region,decision_reason,created_at')
      .eq('user_id', profile.id)
      .maybeSingle();

    const isProvisionedAccount = profile.account_type === 'staff' || !!reqRow;
    if (profile.email_verified && (!isProvisionedAccount || (profile.role === 'viewer' && profile.account_status === 'approved'))) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
          <div className="panel w-full max-w-md p-7" data-testid="account-status-gate">
            <div className="mb-6 flex items-center justify-between gap-2">
              <Wordmark adaptive locale={locale} />
              <div className="flex items-center gap-2">
                <LanguageToggle initialLocale={locale} compact />
                <form action={logout}>
                  <button className="btn-ghost !py-1.5 !text-[12px]">
                    <LogOut className="h-3.5 w-3.5" aria-hidden />
                    {t.shell.signOut}
                  </button>
                </form>
              </div>
            </div>
            <div className="rounded-xl border border-amber/50 bg-amber/10 p-4 text-ambertext">
              <div className="flex items-center gap-2.5 text-[16px] font-extrabold">
                <ShieldAlert className="h-5 w-5 shrink-0" aria-hidden />
                <span>{t.auth.gates.unprovisionedTitle}</span>
              </div>
              <p className="mt-2 text-[13.5px] leading-relaxed text-ink">
                {t.auth.gates.unprovisionedBody}
              </p>
            </div>
          </div>
        </div>
      );
    }

    const { data: myNotes } = await sb
      .from('notifications')
      .select('id,title,body,created_at,type')
      .eq('user_id', profile.id)
      .order('created_at', { ascending: false })
      .limit(3);

    const meta = !profile.email_verified
      ? {
          Icon: MailWarning,
          tone: 'border-amber/50 bg-amber/10 text-ambertext',
          heading: t.auth.gates.emailReqTitle,
          summary: t.auth.gates.emailReqSummary,
        }
      : status === 'pending'
        ? {
            Icon: Clock,
            tone: 'border-amber/50 bg-amber/10 text-ambertext',
            heading: t.auth.gates.pendingTitle,
            summary: t.auth.gates.pendingSummary,
          }
        : status === 'rejected'
          ? {
              Icon: XCircle,
              tone: 'border-coral/50 bg-coral/10 text-coraltext',
              heading: t.auth.gates.rejectedTitle,
              summary: (reqRow as any)?.decision_reason || t.auth.gates.rejectedSummary,
            }
          : {
              Icon: ShieldAlert,
              tone: 'border-coral/50 bg-coral/10 text-coraltext',
              heading: t.auth.gates.suspendedTitle,
              summary: t.auth.gates.suspendedSummary,
            };
    const Icon = meta.Icon;
    const reqRoleKey = (reqRow as any)?.requested_role as keyof typeof t.enums.role | undefined;
    const reqRegionKey = (reqRow as any)?.requested_region as string | undefined;
    const statusDisplay = t.enums.accountStatus[status as keyof typeof t.enums.accountStatus] ?? status;

    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
        <div className="panel w-full max-w-lg p-7" data-testid="account-status-gate">
          <div className="mb-6 flex items-center justify-between gap-2">
            <Wordmark adaptive locale={locale} />
            <div className="flex items-center gap-2">
              <LanguageToggle initialLocale={locale} compact />
              <form action={logout}>
                <button className="btn-ghost !py-1.5 !text-[12px]">
                  <LogOut className="h-3.5 w-3.5" aria-hidden />
                  {t.shell.signOut}
                </button>
              </form>
            </div>
          </div>
          <div className={`rounded-xl border p-4 ${meta.tone}`}>
            <div className="flex items-center gap-2.5 text-[16px] font-extrabold">
              <Icon className="h-5 w-5 shrink-0" aria-hidden />
              <span>{meta.heading}</span>
            </div>
            <p className="mt-2 text-[13.5px] leading-relaxed text-ink">{meta.summary}</p>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2.5 text-[12px]">
            <div className="rounded-lg border border-line bg-elevated/55 p-3">
              <div className="eyebrow">{t.auth.gates.emailVerificationLabel}</div>
              <div className={`mt-1 flex items-center gap-1.5 font-bold ${profile.email_verified ? 'text-teal' : 'text-ambertext'}`}>
                {profile.email_verified ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> : <MailWarning className="h-3.5 w-3.5" aria-hidden />}
                {profile.email_verified ? t.common.verified : t.common.unverified}
              </div>
            </div>
            <div className="rounded-lg border border-line bg-elevated/55 p-3">
              <div className="eyebrow">{t.auth.gates.operationalApprovalLabel}</div>
              <div className="mt-1 font-bold uppercase text-ink">{statusDisplay}</div>
            </div>
          </div>

          {!profile.email_verified && <ResendVerificationCard email={profile.email} next="/dashboard" />}
          <dl className="mt-5 grid grid-cols-2 gap-3 rounded-xl border border-line bg-elevated/55 p-4 text-[12.5px]">
            <div>
              <dt className="eyebrow">{t.auth.gates.applicantLabel}</dt>
              <dd className="font-semibold text-ink">{profile.name}</dd>
            </div>
            <div>
              <dt className="eyebrow">{t.auth.emailLabel}</dt>
              <dd className="truncate font-semibold text-ink">{profile.email}</dd>
            </div>
            {reqRoleKey && (
              <div>
                <dt className="eyebrow">{t.auth.gates.requestedRoleLabel}</dt>
                <dd className="font-semibold text-ink">{t.enums.role[reqRoleKey] ?? reqRoleKey}</dd>
              </div>
            )}
            {(reqRow as any)?.city && (
              <div>
                <dt className="eyebrow">{t.auth.gates.cityRegionLabel}</dt>
                <dd className="font-semibold text-ink">
                  {(reqRow as any).city}
                  {reqRegionKey ? ` · ${t.regions[reqRegionKey] ?? reqRegionKey}` : ''}
                </dd>
              </div>
            )}
          </dl>
          {(myNotes ?? []).length > 0 && (
            <div className="mt-4 space-y-2">
              <div className="eyebrow">{t.auth.gates.accountNoticesLabel}</div>
              {(myNotes as any[]).map((n) => (
                <div key={n.id} className="rounded-lg border border-line bg-surface p-3 text-[12.5px]">
                  <div className="font-bold text-ink">{n.title}</div>
                  {n.body && <div className="mt-0.5 text-slate">{n.body}</div>}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const notifCols = isSchemaFeatureMissing('notifications.extended')
    ? 'id,title,body,type,incident_id,created_at,emergency,action_required'
    : 'id,title,body,type,incident_id,request_id,created_at,emergency,action_required,metadata';

  const [stores, notesRes, emergRes, { data: reads }, { data: pendingReqs }] = await Promise.all([
    loadStores(sb).catch(() => []),
    sb
      .from('notifications')
      .select(notifCols)
      .order('created_at', { ascending: false })
      .limit(20),
    sb
      .from('notifications')
      .select(notifCols)
      .eq('emergency', true)
      .order('created_at', { ascending: false })
      .limit(5),
    sb.from('notification_reads').select('notification_id,acknowledged_at').eq('user_id', profile.id).limit(80),
    profile.role === 'admin' || profile.role === 'manager'
      ? sb
          .from('registration_requests')
          .select('id,user_id,full_name,email,requested_role,city,requested_region,requested_store_id,reason,status,created_at,stores!registration_requests_requested_store_id_fkey(store_code,store_name)')
          .eq('status', 'pending')
          .order('created_at', { ascending: false })
          .limit(10)
      : Promise.resolve({ data: [] as any[] }),
  ]);

  let notes = notesRes.data;
  let emerg = emergRes.data;
  if (notesRes.error && isMissingColumnError(notesRes.error)) {
    markSchemaFeatureMissing('notifications.extended');
    const [nFb, eFb] = await Promise.all([
      sb
        .from('notifications')
        .select('id,title,body,type,incident_id,created_at,emergency,action_required')
        .order('created_at', { ascending: false })
        .limit(20),
      sb
        .from('notifications')
        .select('id,title,body,type,incident_id,created_at,emergency,action_required')
        .eq('emergency', true)
        .order('created_at', { ascending: false })
        .limit(10),
    ]);
    notes = nFb.data as any;
    emerg = eFb.data as any;
  }

  const readMap = new Map((reads ?? []).map((r: any) => [r.notification_id, !!r.acknowledged_at]));
  const merged = [...(notes ?? []), ...(emerg ?? []).filter((e: any) => !(notes ?? []).some((n: any) => n.id === e.id))] as any[];
  const notices = merged.map((n: any) => ({ ...n, read: readMap.has(n.id), acknowledged: readMap.get(n.id) === true }));

  return (
    <Shell
      stores={stores}
      notices={notices}
      pendingApprovals={(pendingReqs ?? []) as any[]}
      initialLocale={locale}
      user={{
        id: profile.id,
        name: profile.name,
        role: profile.role,
        scopeRegion: profile.scope_region,
        storeId: profile.store_id,
      }}
    >
      {children}
    </Shell>
  );
}
