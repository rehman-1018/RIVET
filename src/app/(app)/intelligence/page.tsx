import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile } from '@/lib/permissions';
import { loadStores } from '@/lib/dashboard';
import { loadRetailIntelligenceSnapshot } from '@/lib/retail/service';
import { getServerTranslations } from '@/lib/i18n-server';
import { PageHeader, ErrorPanel } from '@/components/ui';
import { RetailIntelligenceClient } from '@/components/RetailIntelligenceClient';
import { PackageCheck, ListChecks } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function RetailIntelligencePage() {
  const { locale, t } = await getServerTranslations();
  const sb = await serverClient();
  const [profile, stores] = await Promise.all([currentProfile(sb), loadStores(sb).catch(() => [])]);

  if (!profile) {
    return (
      <>
        <PageHeader eyebrow="RETAIL INTELLIGENCE" title="Unified Retail Operations" />
        <ErrorPanel locale={locale} message={t.common.dataLoadErrorTitle} />
      </>
    );
  }

  let snapshot;
  let loadError: string | null = null;
  try {
    snapshot = await loadRetailIntelligenceSnapshot(sb, {
      companyId: profile.company_id,
      storeId: profile.role !== 'admin' ? profile.store_id : undefined,
    });
  } catch (err) {
    loadError = err instanceof Error ? err.message : t.common.dataLoadErrorTitle;
  }

  if (!snapshot || loadError) {
    return (
      <>
        <PageHeader
          eyebrow="SYSTEMATIC RETAIL EXPANSION"
          title="RIVET Retail Intelligence Hub"
          description="Unified Shelf-to-Stockout Radar, Smart Markdown & Waste Rescue, Customer Promise Recovery, and Store Action Autopilot."
          locale={locale}
        />
        <ErrorPanel locale={locale} message={loadError ?? t.common.dataLoadErrorTitle} />
      </>
    );
  }

  const storeOpts = stores
    .filter((s) => Boolean(s.id))
    .map((s) => ({
      id: s.id as string,
      store_code: s.store_code,
      store_name: s.store_name,
      region: s.region,
    }));

  return (
    <>
      <PageHeader
        eyebrow="SYSTEMATIC RETAIL EXPANSION"
        title="RIVET Retail Intelligence Hub"
        description="Unified Shelf-to-Stockout Radar, Smart Markdown & Waste Rescue, Customer Promise Recovery, and Store Action Autopilot."
        locale={locale}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/inventory" className="btn-ghost">
            <PackageCheck className="h-4 w-4 text-cobalttext" aria-hidden />
            Inventory &amp; Expiry
          </Link>
          <Link href="/resolve" className="btn-ghost">
            <ListChecks className="h-4 w-4 text-cobalttext" aria-hidden />
            Tasks &amp; Resolution
          </Link>
        </div>
      </PageHeader>

      <RetailIntelligenceClient
        initialSnapshot={snapshot}
        stores={storeOpts}
        userRole={profile.role}
        userStoreId={profile.store_id}
      />
    </>
  );
}
