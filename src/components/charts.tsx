'use client';
import dynamic from 'next/dynamic';

export { useChartColors, ChartTooltip, PRIORITY_COLOR } from './chart-theme';

const skel = (cls: string) => (
  <div className={`${cls} animate-pulse rounded-lg bg-elevated/45`} aria-hidden="true" />
);

export const TrendChart = dynamic(
  () => import('./ChartsImpl').then((m) => m.TrendChartImpl),
  { ssr: false, loading: () => skel('h-[300px]') },
);

export const SeverityChart = dynamic(
  () => import('./ChartsImpl').then((m) => m.SeverityChartImpl),
  { ssr: false, loading: () => skel('h-[180px]') },
);

export const DepartmentChart = dynamic(
  () => import('./ChartsImpl').then((m) => m.DepartmentChartImpl),
  { ssr: false, loading: () => skel('h-[180px]') },
);

export const SimpleBar = dynamic(
  () => import('./ChartsImpl').then((m) => m.SimpleBarImpl),
  { ssr: false, loading: () => skel('h-[150px]') },
);
