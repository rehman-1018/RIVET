import type { Metadata } from 'next';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile, getAuthUser } from '@/lib/permissions';
import { googleOAuthUiEnabled, supabaseConfigured } from '@/lib/env';
import { customerLogoutAction } from '@/app/auth-actions';
import { CustomerPortalClient, type PortalCategory, type PortalStore, type PortalSubmission } from '@/components/CustomerPortalClient';
import { R5_TAXONOMY } from '@/lib/r5-taxonomy';
import Link from 'next/link';
import { ArrowRight, ShieldCheck } from 'lucide-react';
import { Wordmark } from '@/components/Logo';
import { LanguageToggle } from '@/components/LanguageToggle';
import { getServerTranslations } from '@/lib/i18n-server';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Customer Feedback Portal',
  description: 'Share store feedback, track live resolution progress, and communicate directly with store teams.',
  openGraph: {
    title: 'Customer Feedback Portal · RIVET',
    description: 'Submit store feedback and get an instant RVT tracking ID.',
  },
};

export default async function CustomerPortalPage(props: { searchParams: Promise<{ error?: string; submission?: string }> }) {
  const [searchParams, { locale, t }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const fallbackCategories: PortalCategory[] = R5_TAXONOMY.filter((tItem) => tItem.is_actionable_category === 1).map((tItem) => ({
    issue_type_id: tItem.issue_type_id,
    issue_type: tItem.issue_type,
    owner_function: tItem.owner_function,
  }));
  if (!supabaseConfigured()) {
    return (
      <CustomerPortalClient
        customer={null}
        initialStores={[]}
        initialCategories={fallbackCategories}
        initialStoresError={t.common.supabaseMissingTitle}
        initialSubmissions={[]}
        googleEnabled={false}
        initialLocale={locale}
      />
    );
  }

  const sb = await serverClient();
  const [{ data: authData }, profile] = await Promise.all([getAuthUser(sb), currentProfile(sb)]);

  // If an operational staff account (approved or pending) visits /portal, keep contexts strictly separated
  if (profile && profile.account_type === 'staff') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
        <div className="panel w-full max-w-md p-7">
          <div className="flex items-center justify-between gap-2">
            <Wordmark adaptive locale={locale} />
            <LanguageToggle initialLocale={locale} compact />
          </div>
          <div className="mt-5 flex items-center gap-2 text-[15px] font-extrabold text-cobalttext">
            <ShieldCheck className="h-5 w-5" aria-hidden />
            {t.portal.staffWarningTitle}
          </div>
          <p className="mt-2 text-[13.5px] leading-relaxed text-slate">
            {t.portal.staffWarningBody} ({profile.name} · {t.enums.role[profile.role as keyof typeof t.enums.role] ?? profile.role})
          </p>
          <div className="mt-5 flex gap-2">
            <Link href="/dashboard" className="btn flex-1 justify-center">
              {t.portal.openOpsBtn} <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
            <form action={customerLogoutAction}>
              <button className="btn-ghost justify-center">{t.shell.signOut}</button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  // Fail closed for signed-in accounts without an approved customer profile (e.g. unassigned direct signup or missing Stage 9 schema)
  if (authData?.user && (!profile || profile.account_type !== 'customer' || profile.account_status !== 'approved' || !profile.is_active)) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
        <div className="panel w-full max-w-md p-7" data-testid="portal-unauthorized-gate">
          <div className="flex items-center justify-between gap-2">
            <Wordmark adaptive locale={locale} />
            <LanguageToggle initialLocale={locale} compact />
          </div>
          <div className="mt-5 flex items-center gap-2 text-[15px] font-extrabold text-ambertext">
            <ShieldCheck className="h-5 w-5" aria-hidden />
            {t.portal.profileRequiredTitle}
          </div>
          <p className="mt-2 text-[13.5px] leading-relaxed text-slate">
            {t.portal.profileRequiredBody}
          </p>
          <div className="mt-5 flex gap-2">
            <form action={customerLogoutAction} className="flex-1">
              <button className="btn w-full justify-center">{t.shell.signOut}</button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  const [storesRes, catsRes, subsRpcRes, custRes] = await Promise.all([
    sb.rpc('list_portal_stores'),
    sb.rpc('list_portal_categories'),
    profile ? sb.rpc('list_customer_submissions_with_status') : Promise.resolve({ data: null, error: null }),
    profile
      ? sb.from('customers').select('phone_verified,phone_e164,sms_opt_in').eq('user_id', profile.id).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);

  let submissions: PortalSubmission[] = [];
  if (profile) {
    if (!subsRpcRes.error && Array.isArray(subsRpcRes.data)) {
      submissions = (subsRpcRes.data as any[]).map((r) => ({
        id: r.id,
        tracking_code: r.tracking_code ?? null,
        store_id: r.store_id,
        city: r.city,
        original_text: r.original_text,
        rating: r.rating,
        processing_status: r.processing_status,
        created_at: r.created_at,
        incident_status: r.incident_status ?? null,
        incident_summary_status: r.incident_summary_status ?? null,
        stores: r.store_code ? { store_code: r.store_code, store_name: r.store_name } : null,
      }));
    } else {
      let subsData: any[] | null = null;
      const subsFallback = await sb
        .from('customer_submissions')
        .select('id,tracking_code,store_id,city,original_text,rating,processing_status,created_at,stores(store_code,store_name)')
        .eq('customer_id', profile.id)
        .order('created_at', { ascending: false })
        .limit(50);
      if (subsFallback.error && /column|does not exist|schema cache/i.test(subsFallback.error.message)) {
        const legacyFallback = await sb
          .from('customer_submissions')
          .select('id,store_id,city,original_text,rating,processing_status,created_at,stores(store_code,store_name)')
          .eq('customer_id', profile.id)
          .order('created_at', { ascending: false })
          .limit(50);
        subsData = (legacyFallback.data ?? []) as any[];
      } else {
        subsData = (subsFallback.data ?? []) as any[];
      }
      submissions = subsData.map((s) => ({
        ...s,
        stores: Array.isArray(s.stores) ? (s.stores[0] ?? null) : (s.stores ?? null),
      })) as PortalSubmission[];
    }
  }

  const initialCategories: PortalCategory[] =
    !catsRes.error && Array.isArray(catsRes.data) && catsRes.data.length > 0
      ? (catsRes.data as PortalCategory[])
      : fallbackCategories;

  const phoneVerified = Boolean((custRes.data as { phone_verified?: boolean } | null)?.phone_verified);
  const phoneE164 = (custRes.data as { phone_e164?: string | null } | null)?.phone_e164 ?? null;
  const smsOptIn = Boolean((custRes.data as { sms_opt_in?: boolean } | null)?.sms_opt_in);

  const storesError = storesRes.error
    ? /could not find the function|does not exist/i.test(storesRes.error.message)
      ? 'Customer portal tables are not initialized yet. Apply Stage Two migration 20261211000001_stage2_portal_auth_outbox_jobs.sql.'
      : storesRes.error.message
    : custRes.error && /column|does not exist|schema cache/i.test(custRes.error.message)
      ? 'Customer Phone OTP schema (20261216000001_r5_voice_of_store_integration.sql) is not initialized yet.'
      : null;

  return (
    <CustomerPortalClient
      customer={
        profile
          ? {
              id: profile.id,
              name: profile.name,
              email: profile.email,
              emailVerified: profile.email_verified,
              phoneVerified,
              phoneE164,
              smsOptIn,
              city: profile.city,
            }
          : null
      }
      initialStores={(storesRes.data ?? []) as PortalStore[]}
      initialCategories={initialCategories}
      initialStoresError={storesError}
      initialSubmissions={submissions}
      highlightSubmissionId={searchParams.submission}
      authError={searchParams.error}
      googleEnabled={googleOAuthUiEnabled()}
      initialLocale={locale}
    />
  );
}
