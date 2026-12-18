import { Skeleton } from '@/components/ui';

export default function UsersLoading() {
  return (
    <div aria-busy="true" aria-label="Loading Team and Approvals" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-28" />
        <Skeleton className="h-8 w-52" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Skeleton className="h-24 border-t-2 border-t-amber/40" />
        <Skeleton className="h-24 border-t-2 border-t-mint/40" />
        <Skeleton className="h-24 border-t-2 border-t-coral/40" />
        <Skeleton className="h-24 border-t-2 border-t-coral/40" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}
