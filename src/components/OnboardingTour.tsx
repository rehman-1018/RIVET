'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useFocusTrap } from '@/lib/use-focus-trap';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  GitBranch,
  LayoutDashboard,
  ListChecks,
  Radar,
  Sparkles,
  X,
} from 'lucide-react';
import { LogoMark } from './Logo';
import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';

const TOUR_STEPS = [
  {
    id: 'welcome',
    eyebrow: 'Step 1 of 7 · Welcome',
    title: 'Welcome to RIVET',
    summary:
      'RIVET helps retail teams turn scattered customer feedback and staff notes into clear, prioritized store actions.',
    detail:
      'Everything here is designed so you can understand what is happening across your stores in under 30 seconds — no technical jargon required.',
    Icon: Sparkles,
    href: '/dashboard',
    cta: 'Stay on Command Center',
  },
  {
    id: 'platform',
    eyebrow: 'Step 2 of 7 · How it works',
    title: 'What RIVET does for your stores',
    summary:
      'Reviews, app ratings, shift notes, and call transcripts are grouped automatically into evidence-backed incidents.',
    detail:
      'Instead of reading hundreds of separate complaints, RIVET connects related reports at the same store and tracks every fix from assignment to manager verification.',
    Icon: CheckCircle2,
    href: '/ingestion',
    cta: 'See Feedback Ingestion',
  },
  {
    id: 'command-center',
    eyebrow: 'Step 3 of 7 · Overview',
    title: 'Start at the Command Center',
    summary:
      'Your homepage answers four questions immediately: what is happening, what needs attention, which stores are affected, and what to do next.',
    detail:
      'Click any summary tile (Critical P1, High P2, Emerging Signals, Overdue Tasks, or Stores Needing Attention) to focus the action queue right on the page.',
    Icon: LayoutDashboard,
    href: '/dashboard',
    cta: 'Explore Command Center',
  },
  {
    id: 'incidents',
    eyebrow: 'Step 4 of 7 · Operations',
    title: 'Find and inspect incidents',
    summary:
      'Incidents are ranked from P1 (Urgent) to P4 (Low) with a plain-English explanation of why each priority was assigned.',
    detail:
      'Open any incident to read the original customer quotes, check which channels reported it, and review the store baseline comparison.',
    Icon: GitBranch,
    href: '/incidents',
    cta: 'Browse Incidents',
  },
  {
    id: 'signals',
    eyebrow: 'Step 5 of 7 · Early Detection',
    title: 'Understand emerging signals',
    summary:
      'Signals highlight issues that are unusual for a specific store compared with its own normal history.',
    detail:
      'Even a quiet store with just a few critical complaints is flagged early if that issue rarely happens there — before volume spikes across the whole region.',
    Icon: Radar,
    href: '/signals',
    cta: 'Open Emerging Signals',
  },
  {
    id: 'scout',
    eyebrow: 'Step 6 of 7 · Intelligence',
    title: 'Ask Scout AI in plain English',
    summary:
      'Use Scout to ask questions like "Which stores have the most incidents?" or "What patterns are emerging this week?"',
    detail:
      'Scout never invents numbers or answers: every finding links directly to the retrieved feedback records and incident pages you are permitted to view.',
    Icon: Sparkles,
    href: '/scout',
    cta: 'Try Scout AI',
  },
  {
    id: 'resolution',
    eyebrow: 'Step 7 of 7 · Accountability',
    title: 'Take action and verify resolution',
    summary:
      'High-priority incidents follow a clear loop: Assign owner → Work → Upload evidence → Manager verification → Resolved.',
    detail:
      'Every status update, note, and uploaded photo is recorded in the audit log so teams stay accountable. You can revisit this tour anytime from Settings or the top bar.',
    Icon: ListChecks,
    href: '/resolve',
    cta: 'Open Tasks & Resolution',
  },
] as const;

export function OnboardingTour({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useFocusTrap(true, dialogRef, { onEscape: () => onCloseRef.current() });

  const tr = getTranslations(useRivetLocale());
  const current = TOUR_STEPS[step];
  const localizedStep = tr.chrome.tour.steps[step] ?? current;
  const Icon = current.Icon;
  const isLast = step === TOUR_STEPS.length - 1;

  return (
    <div
      className="fixed inset-0 z-[95] flex items-center justify-center bg-inknavy/75 p-4 backdrop-blur-sm"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        data-testid="onboarding-tour"
        className="panel alert-in w-full max-w-2xl overflow-hidden border-cobalt/35 shadow-lift"
      >
        <div className="flex items-center justify-between border-b border-line bg-elevated/60 px-6 py-4">
          <div className="flex items-center gap-3">
            <LogoMark size={30} />
            <div>
              <div className="eyebrow text-cobalttext">{tr.chrome.tour.header}</div>
              <div className="text-[12px] text-slate">{tr.chrome.tour.sub}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            data-testid="skip-tour"
            className="btn-ghost !min-h-[32px] !px-3 !py-1 !text-[12px]"
          >
            <span>{tr.chrome.tour.closeAria}</span>
            <X className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>

        <div className="p-6 sm:p-7">
          <div className="flex items-start gap-4">
            <span className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border border-cobalt/30 bg-cobalt/15 text-cobalttext">
              <Icon className="h-6 w-6" aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="eyebrow text-violettext">{localizedStep.eyebrow}</div>
              <h2 id="onboarding-title" className="mt-1 text-[22px] font-extrabold tracking-tight text-ink sm:text-[24px]">
                {localizedStep.title}
              </h2>
              <p className="mt-2.5 text-[14.5px] font-medium leading-relaxed text-ink">{localizedStep.summary}</p>
              <p className="mt-2.5 rounded-xl border border-line bg-elevated/55 p-3.5 text-[13px] leading-relaxed text-slate">
                {localizedStep.detail}
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-center gap-1.5" aria-label={tr.chrome.tour.progressAria}>
            {TOUR_STEPS.map((s, idx) => {
              const stepTitle = tr.chrome.tour.steps[idx]?.title ?? s.title;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setStep(idx)}
                  aria-label={`${tr.chrome.tour.goTo} ${stepTitle}`}
                  aria-current={idx === step ? 'step' : undefined}
                  className={`h-2 rounded-full transition-all ${
                    idx === step
                      ? 'w-8 bg-cobalt'
                      : idx < step
                        ? 'w-4 bg-violetaccent/70 hover:bg-violetaccent'
                        : 'w-4 bg-line hover:bg-slate/50'
                  }`}
                />
              );
            })}
            <span className="ml-auto text-[11.5px] font-semibold text-slate">
              {tpl(tr.common.pageOf, { page: step + 1, pages: TOUR_STEPS.length })}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line bg-elevated/50 px-6 py-4">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(0, s - 1))}
              disabled={step === 0}
              className="btn-ghost"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden />
              {tr.common.back}
            </button>
            {current.href !== '/dashboard' && (
              <Link href={current.href} onClick={onClose} className="btn-violet">
                {localizedStep.cta ?? current.cta}
              </Link>
            )}
          </div>

          {isLast ? (
            <button type="button" onClick={onClose} className="btn">
              {tr.chrome.tour.startUsing}
              <CheckCircle2 className="h-4 w-4" aria-hidden />
            </button>
          ) : (
            <button type="button" onClick={() => setStep((s) => Math.min(TOUR_STEPS.length - 1, s + 1))} className="btn">
              {tr.common.next}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
