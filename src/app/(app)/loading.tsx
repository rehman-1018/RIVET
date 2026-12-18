import { Skeleton } from '@/components/ui';
import { getServerTranslations } from '@/lib/i18n-server';

export default async function AppRouteLoading() {
  const { t } = await getServerTranslations();
  return (
    <div aria-busy="true" aria-label={t.errors.loadingWorkspace} className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-8 w-64" />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
        <Skeleton className="h-24" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}
