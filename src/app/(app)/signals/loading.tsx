import { Skeleton } from '@/components/ui';

export default function SignalsLoading() {
  return (
    <div aria-busy="true" aria-label="Loading Emerging Signals" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-8 w-56" />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Skeleton className="h-24 border-t-2 border-t-cobalt/50" />
        <Skeleton className="h-24 border-t-2 border-t-coral/40" />
        <Skeleton className="h-24 border-t-2 border-t-violetaccent/40" />
        <Skeleton className="h-24 border-t-2 border-t-indigoaccent/40" />
      </div>
      <Skeleton className="h-20" />
      <Skeleton className="h-72" />
    </div>
  );
}
