'use client';
import dynamic from 'next/dynamic';
import type { ComponentProps } from 'react';
import type { TimeLensPlayer } from './TimeLensPlayer';

function TimeLensSkeleton() {
  return (
    <div
      className="panel min-h-[620px] animate-pulse p-5"
      aria-busy="true"
      aria-label="Loading circular Time Lens workspace"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="h-6 w-48 rounded-md bg-elevated/70" />
        <div className="h-9 w-72 rounded-lg bg-elevated/70" />
      </div>
      <div className="grid gap-5 lg:grid-cols-[1.2fr_1fr]">
        <div className="h-[520px] rounded-xl border border-line/60 bg-elevated/45" />
        <div className="h-[520px] rounded-xl border border-line/60 bg-elevated/45" />
      </div>
    </div>
  );
}

const LazyPlayer = dynamic(() => import('./TimeLensPlayer').then((m) => m.TimeLensPlayer), {
  ssr: false,
  loading: () => <TimeLensSkeleton />,
});

export function TimeLensLazy(props: ComponentProps<typeof TimeLensPlayer>) {
  return <LazyPlayer {...props} />;
}
