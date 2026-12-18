import { Skeleton } from '@/components/ui';

export default function IncidentDetailLoading() {
  return (
    <div aria-busy="true" aria-label="Loading incident trace" className="space-y-5">
      <Skeleton className="h-4 w-28" />
      <Skeleton className="h-36 border-t-2 border-t-cobalt/50" />
      <div className="grid gap-5 xl:grid-cols-[1.08fr_1.32fr_0.95fr]">
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
        <Skeleton className="h-96" />
      </div>
    </div>
  );
}
