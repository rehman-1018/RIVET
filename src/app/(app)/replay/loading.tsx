import { Skeleton } from '@/components/ui';

export default function TimeLensLoading() {
  return (
    <div aria-busy="true" aria-label="Loading circular Time Lens workspace" className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-3.5 w-24" />
        <Skeleton className="h-8 w-44" />
      </div>
      <Skeleton className="h-24 border-t-2 border-t-cobalt/50" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Skeleton className="h-20 border-t-2 border-t-cobalt/50" />
        <Skeleton className="h-20 border-t-2 border-t-amber/40" />
        <Skeleton className="h-20 border-t-2 border-t-violetaccent/40" />
        <Skeleton className="h-20 border-t-2 border-t-mint/40" />
      </div>
      <div className="grid gap-5 xl:grid-cols-[1.35fr_1fr]">
        <Skeleton className="min-h-[540px]" />
        <Skeleton className="min-h-[540px]" />
      </div>
    </div>
  );
}
