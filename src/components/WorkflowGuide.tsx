'use client';
import { memo, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, CheckCircle2, Compass, Sparkles } from 'lucide-react';
import { qs } from '@/lib/qs';
import type { Filters } from '@/lib/filters';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export type WorkflowStageId = 'feedback' | 'issues' | 'actions' | 'resolution' | 'insights';

export interface WorkflowStageMeta {
  id: WorkflowStageId;
  step: number;
  label: string;
  subtitle: string;
  href: string;
  metric?: ReactNode;
}

export interface NextStepRecommendation {
  eyebrow?: ReactNode;
  title: ReactNode;
  detail: ReactNode;
  tone?: 'info' | 'warn' | 'critical' | 'ok';
  primary: { label: ReactNode; href: string };
  secondary?: { label: ReactNode; key?: string; href: string }[];
}

export function WorkflowJourneyStrip({
  current,
  filter,
  counts,
}: {
  current: WorkflowStageId;
  filter?: Partial<Pick<Filters, 'region' | 'store' | 'range'>>;
  counts?: Partial<Record<WorkflowStageId, ReactNode>>;
}) {
  const tr = getTranslations(useRivetLocale());
  const f = filter ?? {};
  const briefQs = f.region ? `?region=${encodeURIComponent(f.region)}` : '';
  const stages: WorkflowStageMeta[] = [
    {
      id: 'feedback',
      step: 1,
      label: tr.workflow.stages.feedback.label,
      subtitle: tr.workflow.stages.feedback.subtitle,
      href: '/ingestion',
      metric: counts?.feedback,
    },
    {
      id: 'issues',
      step: 2,
      label: tr.workflow.stages.issues.label,
      subtitle: tr.workflow.stages.issues.subtitle,
      href: `/incidents${qs(f)}`,
      metric: counts?.issues,
    },
    {
      id: 'actions',
      step: 3,
      label: tr.workflow.stages.actions.label,
      subtitle: tr.workflow.stages.actions.subtitle,
      href: `/resolve${qs(f)}`,
      metric: counts?.actions,
    },
    {
      id: 'resolution',
      step: 4,
      label: tr.workflow.stages.resolution.label,
      subtitle: tr.workflow.stages.resolution.subtitle,
      href: `/resolve${qs(f, { view: 'action' })}`,
      metric: counts?.resolution,
    },
    {
      id: 'insights',
      step: 5,
      label: tr.workflow.stages.insights.label,
      subtitle: tr.workflow.stages.insights.subtitle,
      href: `/brief${briefQs}`,
      metric: counts?.insights,
    },
  ];

  const currentIdx = Math.max(0, stages.findIndex((s) => s.id === current));

  return (
    <nav
      aria-label={tr.workflow.heading}
      data-testid="workflow-journey-strip"
      className="panel mb-5 p-3 sm:p-4"
    >
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 px-1">
        <span className="eyebrow flex items-center gap-1.5 text-cobalttext">
          <Compass className="h-3.5 w-3.5" aria-hidden />
          {tr.workflow.heading}
        </span>
        <span className="text-[11.5px] text-slate">
          {tr.workflow.hint}
        </span>
      </div>
      <ol className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {stages.map((st, idx) => {
          const active = st.id === current;
          const completed = idx < currentIdx;
          return (
            <li key={st.id} className="min-w-0">
              <Link
                href={st.href}
                aria-current={active ? 'step' : undefined}
                className={`group flex h-full items-center justify-between gap-2 rounded-lg border px-3 py-2.5 transition-all ${
                  active
                    ? 'border-cobalt bg-cobalt/15 text-ink ring-1 ring-cobalt/35'
                    : completed
                      ? 'border-mint/40 bg-mint/10 text-ink hover:border-cobalt/50'
                      : 'border-line bg-elevated/55 text-ink hover:border-cobalt/50 hover:bg-elevated'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <span
                    className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-[11px] font-extrabold ${
                      active
                        ? 'bg-cobalt text-white'
                        : completed
                          ? 'bg-mint text-inknavy'
                          : 'border border-line bg-surface text-slate'
                    }`}
                  >
                    {completed ? <CheckCircle2 className="h-3.5 w-3.5" aria-hidden /> : st.step}
                  </span>
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-bold leading-tight text-ink">
                      {st.label}
                    </div>
                    <div className="truncate text-[11px] text-slate">
                      {st.metric ?? st.subtitle}
                    </div>
                  </div>
                </div>
                <ArrowRight
                  className={`h-3.5 w-3.5 shrink-0 transition-transform group-hover:translate-x-0.5 ${
                    active ? 'text-cobalttext' : 'text-slate/70'
                  }`}
                  aria-hidden
                />
              </Link>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

const TONE_CLS: Record<NonNullable<NextStepRecommendation['tone']>, string> = {
  info: 'border-cobalt/45 bg-cobalt/10',
  warn: 'border-amber/50 bg-amber/10',
  critical: 'border-coral/55 bg-coral/10',
  ok: 'border-mint/50 bg-mint/10',
};

export function NextStepBanner({
  recommendation,
  className = '',
}: {
  recommendation: NextStepRecommendation;
  className?: string;
}) {
  const tr = getTranslations(useRivetLocale());
  const tone = recommendation.tone ?? 'info';
  return (
    <section
      aria-label={tr.pages.recommendedNext}
      data-testid="next-step-panel"
      className={`panel border p-4 sm:p-5 ${TONE_CLS[tone]} ${className}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {recommendation.eyebrow ?? tr.pages.recommendedNext}
          </div>
          <h2 className="text-[16px] font-extrabold tracking-tight text-ink">
            {recommendation.title}
          </h2>
          <p className="text-[13px] leading-relaxed text-slate">{recommendation.detail}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:shrink-0">
          <Link href={recommendation.primary.href} className="btn !min-h-[38px] !py-1.5 !text-[13px]">
            {recommendation.primary.label}
            <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
          {recommendation.secondary?.map((sec, idx) => (
            <Link key={sec.href + (sec.key ?? String(idx))} href={sec.href} className="btn-ghost !min-h-[38px] !py-1.5 !text-[12.5px]">
              {sec.label}
            </Link>
          ))}
        </div>
      </div>
    </section>
  );
}
