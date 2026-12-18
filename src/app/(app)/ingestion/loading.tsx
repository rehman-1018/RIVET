import { Skeleton } from '@/components/ui';

export default function IngestionLoading() {
  return (
    <div aria-busy="true" aria-label="Loading feedback ingestion" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-8 w-56" />
      </div>
      <Skeleton className="h-64 border-t-2 border-t-cobalt/50" />
      <Skeleton className="h-52" />
    </div>
  );
}
