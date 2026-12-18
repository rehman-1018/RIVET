import { Skeleton } from '@/components/ui';

export default function WorkloadLoading() {
  return (
    <div aria-busy="true" aria-label="Loading AI Workload Distribution" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-36" />
        <Skeleton className="h-8 w-64" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Skeleton className="h-24 border-t-2 border-t-cobalt/50" />
        <Skeleton className="h-24 border-t-2 border-t-violetaccent/40" />
        <Skeleton className="h-24 border-t-2 border-t-amber/40" />
        <Skeleton className="h-24 border-t-2 border-t-mint/40" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}
