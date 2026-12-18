import { Skeleton } from '@/components/ui';

export default function NotificationsLoading() {
  return (
    <div aria-busy="true" aria-label="Loading Notifications" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-20" />
        <Skeleton className="h-8 w-64" />
      </div>
      <div className="flex gap-2">
        <Skeleton className="h-8 w-24 rounded-full" />
        <Skeleton className="h-8 w-24 rounded-full" />
        <Skeleton className="h-8 w-36 rounded-full" />
      </div>
      <Skeleton className="h-72" />
    </div>
  );
}
