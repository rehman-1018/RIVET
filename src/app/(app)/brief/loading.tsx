import { Skeleton } from '@/components/ui';

export default function BriefLoading() {
  return (
    <div aria-busy="true" aria-label="Loading Intelligence Brief" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-8 w-56" />
      </div>
      <Skeleton className="h-44 border-l-4 border-l-cobalt/50" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-64" />
        <Skeleton className="h-64" />
      </div>
    </div>
  );
}
