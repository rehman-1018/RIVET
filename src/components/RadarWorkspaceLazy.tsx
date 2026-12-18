'use client';
import dynamic from 'next/dynamic';
import type { ComponentProps } from 'react';
import type { RadarWorkspace } from './RadarWorkspace';

function RadarSkeleton() {
  return (
    <section
      className="panel mb-5 min-h-[480px] animate-pulse p-5"
      aria-busy="true"
      aria-label="Loading Store Health Radar"
    >
      <div className="mb-4 flex items-center justify-between">
        <div className="h-5 w-52 rounded-md bg-elevated/70" />
        <div className="h-5 w-28 rounded-full bg-elevated/70" />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.35fr_1fr]">
        <div className="h-[390px] rounded-xl border border-line/60 bg-elevated/45" />
        <div className="h-[390px] rounded-xl border border-line/60 bg-elevated/45" />
      </div>
    </section>
  );
}

const LazyWorkspace = dynamic(() => import('./RadarWorkspace').then((m) => m.RadarWorkspace), {
  ssr: false,
  loading: () => <RadarSkeleton />,
});

export function RadarWorkspaceLazy(props: ComponentProps<typeof RadarWorkspace>) {
  return <LazyWorkspace {...props} />;
}
