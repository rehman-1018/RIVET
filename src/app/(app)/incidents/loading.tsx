import { Skeleton } from '@/components/ui';
export default function Loading() { return <div aria-busy="true" aria-label="Loading" className="space-y-4"><Skeleton className="h-10 w-1/3" /><Skeleton className="h-28" /><Skeleton className="h-64" /></div>; }
