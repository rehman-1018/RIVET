import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { currentUser, ROLE_CAPS, can } from '@/lib/permissions';
import { loadUserCompanyIdentity } from '@/lib/company-qr';
import { providerFromEnv } from '@/lib/scout/provider';
import { isDemoMode } from '@/lib/demo-mode';
import { PageHeader } from '@/components/ui';
import { ThemeToggle } from '@/components/ThemeToggle';
import { LanguageToggle } from '@/components/LanguageToggle';
import { getServerTranslations } from '@/lib/i18n-server';
import { ReplayIntroButton, TakeTourButton } from '@/components/ReplayIntroButton';
import { AdminConfigPanels, type AdminStoreRow } from '@/components/AdminConfigPanels';
import { manageStoreAction, updateDetectionConfigAction } from '@/app/admin-actions';
import { enumLabel } from '@/lib/i18n-core';
import { Check, Minus, Users, BrainCircuit } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function Settings() {
  const { locale, t } = await getServerTranslations();
  const sb = await serverClient();
  const me = await currentUser(sb);
  const ai = providerFromEnv().status;
  const isAdmin = me?.role === 'admin';
  const [dataRes, adminStoresRes, company] = await Promise.all([
    sb.from('detection_config').select('value').eq('key', 'detection').maybeSingle(),
    isAdmin
      ? sb
          .from('stores')
          .select('id,store_code,store_name,region,city,qr_token,avg_weekly_footfall')
          .order('store_code')
      : Promise.resolve({ data: [] as AdminStoreRow[] }),
    loadUserCompanyIdentity(sb, me?.company_id),
  ]);
  const cfg = (dataRes.data as { value: Record<string, number> } | null)?.value ?? null;
  const adminStores = (adminStoresRes.data as AdminStoreRow[] | null) ?? [];

  const CAPS = [
    ['operate', t.navLabels['/incidents']],
    ['ingest', t.navLabels['/ingestion']],
    ['manage', t.navLabels['/workload']],
  ] as const;
  const LABEL = t.settings.thresholdLabels as Record<string, string>;

  return (
    <>
      <PageHeader
        eyebrow={t.settings.eyebrow}
        title={t.pages.settingsTitle}
        description={t.settings.sub}
      />
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="panel fade-in p-5">
          <h2 className="panel-title mb-4">{t.settings.accountPermsTitle}</h2>
          <div className="flex items-center gap-4">
            <div className="grid h-14 w-14 place-items-center rounded-2xl border border-cobalt/40 bg-cobalt/15 text-[22px] font-extrabold text-cobalttext">
              {me?.name?.trim().slice(0, 1).toUpperCase() || '?'}
            </div>
            <div>
              <div className="text-[16px] font-bold text-ink">{me?.name ?? t.common.none}</div>
              <span className="chip mt-1 !py-0.5 text-[10.5px] uppercase tracking-wider">
                {me?.role ? enumLabel(locale, 'role', me.role) : t.common.none}
              </span>
            </div>
          </div>
          <ul className="mt-5 space-y-2.5">
            {CAPS.map(([k, label]) => {
              const ok = can(me?.role, k);
              return (
                <li key={k} className="flex items-center gap-3 text-[13px]">
                  <span
                    className={`grid h-6 w-6 place-items-center rounded-full ${
                      ok ? 'bg-mint/20 text-teal' : 'bg-elevated text-slate'
                    }`}
                  >
                    {ok ? (
                      <Check className="h-3.5 w-3.5" aria-label={t.settings.allowed} />
                    ) : (
                      <Minus className="h-3.5 w-3.5" aria-label={t.settings.notAllowed} />
                    )}
                  </span>
                  <span className={ok ? 'text-ink' : 'text-slate'}>{label}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-4 text-[12px] text-slate">
            {t.settings.capNote} ({Object.keys(ROLE_CAPS).length})
          </p>
          {can(me?.role, 'manage') && (
            <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-4">
              <Link href="/users" className="btn-ghost !py-1.5 !text-[12.5px]">
                <Users className="h-4 w-4 text-cobalttext" aria-hidden />
                {t.navLabels['/users']}
              </Link>
              <Link href="/workload" className="btn-ghost !py-1.5 !text-[12.5px]">
                <BrainCircuit className="h-4 w-4 text-violettext" aria-hidden />
                {t.navLabels['/workload']}
              </Link>
            </div>
          )}
        </section>

        <section className="panel fade-in space-y-4 p-5">
          <h2 className="panel-title">{t.settings.appearanceTitle}</h2>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-elevated/55 p-3.5">
            <div>
              <div className="eyebrow text-cobalttext">{t.settings.langPrefLabel}</div>
              <div className="mt-0.5 text-[12px] text-slate">
                {t.settings.langPrefSub}
              </div>
            </div>
            <LanguageToggle initialLocale={locale} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-elevated/55 p-3.5">
            <div>
              <div className="eyebrow text-cobalttext">{t.settings.themePrefLabel}</div>
              <div className="mt-0.5 text-[12px] text-slate">
                {t.settings.themePrefSub}
              </div>
            </div>
            <ThemeToggle segmented />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-elevated/55 p-3.5">
            <div>
              <div className="eyebrow text-violettext">{t.settings.onboardingLabel}</div>
              <div className="mt-0.5 text-[12px] text-slate">{t.settings.onboardingSub}</div>
            </div>
            <div className="flex flex-wrap gap-2">
              <ReplayIntroButton />
              <TakeTourButton />
            </div>
          </div>

          <div className="rounded-xl border border-line bg-elevated/55 p-3.5 text-[13px]">
            <div className="eyebrow text-cobalttext">{t.settings.scoutEngineLabel}</div>
            <div className="mt-1 font-semibold text-ink">
              {ai.configured ? `${t.scout.aiAssistedNarrative} (${ai.provider}, ${ai.model})` : t.scout.rulesEngineNarrative}
            </div>
            <div className="mt-0.5 text-[12px] text-slate">
              {t.scout.groundingNote}
            </div>
          </div>

          <div className="rounded-xl border border-line bg-elevated/55 p-3.5 text-[13px]">
            <div className="eyebrow">{t.settings.environmentLabel}</div>
            <div className="mt-1 font-semibold text-ink">{isDemoMode() ? t.settings.demoDataMode : t.settings.standardMode}</div>
          </div>
        </section>

        <section className="panel fade-in p-5 lg:col-span-2">
          <h2 className="panel-title mb-1">{t.settings.thresholdsTitle}</h2>
          <div className="mb-4 text-[12px] text-slate">{t.settings.companyAdminOnlyNote}</div>
          {cfg ? (
            <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {Object.entries(cfg).map(([k, v]) => (
                <div key={k} className="rounded-xl border border-line bg-elevated/55 p-3.5">
                  <dd className="text-[22px] font-extrabold tabular-nums text-cobalttext">{String(v)}</dd>
                  <dt className="mt-0.5 text-[12px] text-slate">{LABEL[k] ?? k}</dt>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-[13px] text-slate">{t.settings.companyAdminOnlyNote}</p>
          )}
          <p className="mt-4 text-[12px] text-slate">
            {t.settings.companyAdminOnlyNote}
          </p>
        </section>

        {isAdmin && (
          <AdminConfigPanels
            stores={adminStores}
            cfg={cfg}
            companyName={company.name}
            companyQrToken={company.qr_token}
            manageStoreAction={manageStoreAction}
            updateDetectionConfigAction={updateDetectionConfigAction}
          />
        )}
      </div>
    </>
  );
}
