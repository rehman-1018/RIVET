'use client';
import dynamic from 'next/dynamic';

function BriefChartsSkeleton() {
  return (
    <div className="grid gap-5 lg:grid-cols-2" aria-busy="true" aria-label="Loading briefing charts">
      <div className="panel min-w-0 p-5">
        <div className="mb-3 h-8 w-44 animate-pulse rounded bg-elevated/70" />
        <div className="h-[200px] animate-pulse rounded-lg bg-elevated/45" />
      </div>
      <div className="panel min-w-0 p-5">
        <div className="mb-3 h-8 w-44 animate-pulse rounded bg-elevated/70" />
        <div className="h-[200px] animate-pulse rounded-lg bg-elevated/45" />
      </div>
    </div>
  );
}

export const BriefCharts = dynamic(
  () => import('./BriefChartsImpl').then((m) => m.BriefChartsImpl),
  { ssr: false, loading: () => <BriefChartsSkeleton /> },
);
