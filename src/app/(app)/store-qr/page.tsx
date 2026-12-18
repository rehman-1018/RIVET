import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import { loadStores } from '@/lib/dashboard';
import { loadUserCompanyIdentity } from '@/lib/company-qr';
import { getServerTranslations } from '@/lib/i18n-server';
import { PageHeader, EmptyState, ErrorPanel } from '@/components/ui';
import { StoreQrCard } from '@/components/StoreQrCard';
import { WorkflowJourneyStrip } from '@/components/WorkflowGuide';

export const dynamic = 'force-dynamic';

export default async function StoreQrPage() {
  const [{ locale, t: tr }, sb] = await Promise.all([getServerTranslations(), serverClient()]);
  const [me, stores] = await Promise.all([
    currentUser(sb),
    loadStores(sb).catch(() => []),
  ]);

  if (!me) {
    return <ErrorPanel message="Sign in to view your company QR code poster." locale={locale} />;
  }

  const company = await loadUserCompanyIdentity(sb, me.company_id);

  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['1. Feedback']}
        title={tr.navLabels['/store-qr'] ?? 'Store QR Codes'}
        description={tr.navDescriptions['/store-qr'] ?? 'One scannable company QR code for all branches with automatic ML priority and separate Admin, Manager, and Store Operator notifications.'}
        locale={locale}
      />

      <WorkflowJourneyStrip current="feedback" />

      <div className="space-y-6">
        <StoreQrCard
          companyName={company.name}
          companyQrToken={company.qr_token}
          branchCount={stores.length}
        />

        <section className="panel overflow-hidden p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="panel-title">Branches Covered by This QR ({stores.length})</h2>
              <p className="mt-0.5 text-[12px] text-slate">
                Customers scanning <code className="text-cobalttext">{company.qr_token}</code> select their branch in the form, get auto-scored by ML priority (`P1–P4`), and trigger separate notifications to the Company Admin, Branch Manager, and Store Operator.
              </p>
            </div>
          </div>
          {stores.length === 0 ? (
            <EmptyState title="No branches registered yet." hint="Add a store in Settings to appear in the customer branch dropdown." />
          ) : (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {stores.map((s) => (
                <div key={s.id ?? s.store_code} className="rounded-lg border border-line bg-elevated/45 px-3.5 py-2.5 text-[12.5px]">
                  <div className="font-mono text-[11.5px] font-bold text-cobalttext">{s.store_code}</div>
                  <div className="font-semibold text-ink">{s.store_name}</div>
                  <div className="text-[11.5px] text-slate">
                    {(tr.regions as Record<string, string>)[s.region] ?? s.region}
                    {s.city ? ` · ${s.city}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
