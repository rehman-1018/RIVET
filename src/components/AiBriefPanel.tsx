import Link from 'next/link';
import type { OrchestratedBrief } from '@/lib/ai/orchestrator';
import { getTranslations, type RivetLocale } from '@/lib/i18n-core';
import { ShieldCheck, Cpu, Lightbulb, ArrowRight, Sparkles, UserCheck } from 'lucide-react';

export function AiBriefPanel({
  brief,
  title,
  compact = false,
  locale = 'en',
}: {
  brief: OrchestratedBrief;
  title?: string;
  compact?: boolean;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  const heading = title ?? tr.dashboard.aiBriefTitle;
  const quotes = brief.questions?.supportingEvidence?.quotes ?? [];
  const observedFacts = brief.epistemic?.observedFacts ?? [];
  const aiHypotheses = brief.epistemic?.aiHypotheses ?? [];
  const recommendedActions = brief.epistemic?.recommendedActions ?? [];
  const incidentLinks = brief.incidentLinks ?? [];
  return (
    <section className="panel reveal p-5" aria-label={heading} data-testid="ai-orchestration-panel">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-line pb-3">
        <div>
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <Sparkles className="h-3.5 w-3.5" aria-hidden />
            {heading} · {brief.scopeLabel}
          </div>
          <p className="mt-1 text-[12px] text-slate">{brief.providerNote}</p>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-cobalt/35 bg-cobalt/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-cobalttext">
          <ShieldCheck className="h-3 w-3" aria-hidden />
          {brief.mode === 'ai-assisted' ? tr.scout.aiAssistedNarrative : tr.scout.rulesEngineNarrative}
        </span>
      </div>

      {/* Six-Question Operational Brief */}
      <div className={`mt-4 grid gap-3 text-[13px] ${compact ? 'lg:grid-cols-2' : ''}`}>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.incidents.detail.whatHappened}</div>
          <p className="mt-1 text-ink">{brief.questions?.whatIsHappening}</p>
        </div>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.signals.howUnusual}</div>
          <p className="mt-1 text-ink">{brief.questions?.whyDetected}</p>
        </div>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.scout.actualFeedback}</div>
          <p className="mt-1 text-ink">{brief.questions?.supportingEvidence?.summary}</p>
          {quotes.length > 0 && (
            <ul className="mt-2 space-y-1.5 border-t border-line/60 pt-2 text-[12px] text-slate">
              {quotes.map((q) => (
                <li key={q.id}>
                  <span className="font-semibold capitalize text-ink">{tr.enums.channel[q.channel] ?? q.channel}:</span> &ldquo;{q.excerpt}&rdquo;
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="rounded-lg border border-line bg-elevated/45 p-3">
          <div className="eyebrow">{tr.scout.recommendedNextStep}</div>
          <p className="mt-1 text-ink">{brief.questions?.needsAttention}</p>
          <p className="mt-1.5 flex items-center gap-1.5 text-[12px] font-semibold text-cobalttext">
            <UserCheck className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {brief.questions?.recommendedOwner}
          </p>
        </div>
      </div>

      {/* Explicit Epistemic Separation */}
      <div className="mt-4 grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-line bg-surface p-3.5">
          <div className="eyebrow text-teal">{tr.scout.confirmedFacts}</div>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[12.5px] text-ink/90">
            {observedFacts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          {brief.epistemic?.mlPredictions && (
            <div className="mt-3 border-t border-line/70 pt-2.5">
              <div className="eyebrow flex items-center gap-1 text-cobalttext">
                <Cpu className="h-3 w-3" aria-hidden />
                {tr.scout.confidenceMl}
              </div>
              <div className="mt-1 text-[12px] text-ink">
                <b>{brief.epistemic.mlPredictions.issueLabel}</b> ·{' '}
                <b className="capitalize">
                  {tr.enums.severity[brief.epistemic.mlPredictions.severity as keyof typeof tr.enums.severity] ??
                    brief.epistemic.mlPredictions.severity}
                </b>
              </div>
            </div>
          )}
        </div>

        <div className="rounded-lg border border-line bg-surface p-3.5">
          <div className="eyebrow flex items-center gap-1 text-ambertext">
            <Lightbulb className="h-3 w-3" aria-hidden />
            {tr.scout.hypotheses}
          </div>
          <ul className="mt-1.5 space-y-1 text-[12.5px] text-ink/90">
            {aiHypotheses.map((h) => (
              <li key={h.text} className={h.insufficient ? 'text-slate' : 'text-ink/90'}>
                {h.text}
              </li>
            ))}
          </ul>
          <div className="mt-3 border-t border-line/70 pt-2.5">
            <div className="eyebrow text-cobalttext">{tr.incidents.closedLoop.recommendedSteps}</div>
            <ul className="mt-1 list-disc space-y-1 pl-4 text-[12.5px] text-ink">
              {recommendedActions.map((a) => (
                <li key={a}>{a}</li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {incidentLinks.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3 text-[12px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate">{tr.incidents.detail.linkedDuplicate}:</span>
            {incidentLinks.map((lnk) => (
              <Link
                key={lnk.id}
                href={`/incidents/${lnk.id}`}
                className="inline-flex items-center gap-1 rounded-full border border-line bg-elevated px-2.5 py-0.5 font-semibold text-ink hover:border-cobalt hover:text-cobalttext"
              >
                {lnk.storeCode} · {lnk.priority}
              </Link>
            ))}
          </div>
          <Link href="/scout" className="inline-flex items-center gap-1 font-semibold text-cobalttext hover:underline">
            {tr.navLabels['/scout']}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
      )}
    </section>
  );
}
