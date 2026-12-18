import Link from 'next/link';
import { categoryLabel } from '@/lib/signals';
import { fmtDateTime, SeverityBadge } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { rateAnswerAction } from '@/app/scout-actions';
import type { Answer, Finding } from '@/lib/scout/types';
import type { Hydrated } from '@/lib/scout/store';
import { classifyR5Feedback, R5_MODEL_VERSION } from '@/lib/r5-classifier';
import { enumLabel, getTranslations, type RivetLocale } from '@/lib/i18n-core';
import { getCategoryLabel } from '@/lib/category-labels';

const LEVEL = {
  strong: 'bg-mint/15 text-teal border border-mint/40',
  moderate: 'bg-amber/15 text-ambertext border border-amber/40',
  limited: 'bg-elevated text-slate border border-line',
} as const;
const H = ({ children }: { children: string }) => <div className="eyebrow mb-1.5 text-cobalttext">{children}</div>;

function FindingView({ f, h, locale = 'en' }: { f: Finding; h: Hydrated; locale?: RivetLocale }) {
  const tr = getTranslations(locale);
  const ev = f.evidence;
  const incs = ev.incidentIds.slice(0, 6).map((id) => ({ id, ...h.incidents.get(id) }));
  const firstExcerptId = ev.excerptIds?.[0];
  const sampleText = (firstExcerptId ? h.feedback.get(firstExcerptId)?.text : undefined) || f.title;
  const mlTag = classifyR5Feedback({ text: sampleText, channel: 'staff_note', storeCode: ev.stores[0] });
  const levelLabel = f.confidence.level === 'strong' ? tr.incidents.workflow.steps.verified : f.confidence.level === 'moderate' ? tr.incidents.detail.confirmedSources : tr.scout.insufficientEvidence;
  return (
    <article className="panel overflow-hidden" data-testid="finding">
      <header className="flex flex-wrap items-start justify-between gap-2 border-b border-line bg-elevated/50 p-4">
        <div>
          <H>{tr.scout.findingLabel}</H>
          <h3 className="text-[20px] font-extrabold leading-tight text-ink">{f.title}</h3>
        </div>
        <span
          className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider ${LEVEL[f.confidence.level]}`}
          title={f.confidence.rule}
        >
          {levelLabel}
        </span>
      </header>
      <div className="grid gap-px bg-line lg:grid-cols-2">
        <div className="space-y-4 bg-surface p-4">
          <section>
            <H>{tr.scout.evidenceHeading}</H>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[12.5px]">
              <dt className="text-slate">{tr.scout.indepReports}</dt>
              <dd className="font-bold text-ink">
                {ev.independent}
                {ev.duplicates > 0 && <span className="font-normal text-slate"> (+{ev.duplicates} {tr.scout.duplicatesLabel})</span>}
              </dd>
              <dt className="text-slate">{tr.scout.channelsLabel}</dt>
              <dd className="text-ink">
                {Object.entries(ev.byChannel)
                  .map(([c, n]) => `${n} ${enumLabel(locale, 'channel', c)}`)
                  .join(', ') || '—'}
              </dd>
              <dt className="text-slate">{tr.scout.storesLabel}</dt>
              <dd className="text-ink">
                {ev.stores.slice(0, 8).join(', ') || '—'}
                {ev.stores.length > 8 && ` +${ev.stores.length - 8}`}
              </dd>
              <dt className="text-slate">{tr.scout.regionsLabel}</dt>
              <dd className="text-ink">{ev.regions.map((rg) => (tr.regions as Record<string, string>)[rg] ?? rg).join(', ') || '—'}</dd>
              <dt className="text-slate">{tr.scout.dateRangeLabel}</dt>
              <dd className="text-ink">{ev.firstAt ? `${fmtDateTime(ev.firstAt, locale)} → ${fmtDateTime(ev.lastAt, locale)}` : '—'}</dd>
            </dl>
            {incs.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {incs.map((i) => (
                  <Link
                    key={i.id}
                    href={`/incidents/${i.id}`}
                    className="rounded-md border border-line bg-elevated/60 px-2.5 py-1 text-[11.5px] font-semibold text-ink transition-colors hover:border-cobalt"
                    data-testid="incident-link"
                  >
                    {i.title ? `${i.store_code} · ${i.title.split(' — ')[0]}` : tr.common.inspect}
                    {i.status && <span className="ml-1 text-slate">({enumLabel(locale, 'status', i.status)})</span>}
                  </Link>
                ))}
              </div>
            )}
          </section>
          <section>
            <H>{tr.scout.actualFeedback}</H>
            {ev.excerptIds.length === 0 ? (
              <p className="text-[12px] text-slate">{tr.scout.noLinkedFeedback}</p>
            ) : (
              <ul className="space-y-2.5">
                {ev.excerptIds.map((id) => {
                  const r = h.feedback.get(id);
                  return r ? (
                    <li key={id}>
                      <blockquote className="rounded-r-lg border-l-2 border-l-cobalt bg-elevated/50 px-3 py-2 text-[12.5px] text-ink">
                        {r.text}
                      </blockquote>
                      <div className="mt-0.5 pl-2 text-[10.5px] font-bold uppercase tracking-wider text-slate">
                        {enumLabel(locale, 'channel', r.channel)} · {fmtDateTime(r.ts, locale)}
                        {r.language ? ` · ${r.language}` : ''}
                      </div>
                    </li>
                  ) : (
                    <li key={id} className="text-[11.5px] text-slate">
                      {tr.scout.noLinkedFeedback}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>
        <div className="space-y-4 bg-surface p-4">
          <section>
            <H>{tr.scout.confirmedFacts}</H>
            <ul className="space-y-1.5 text-[12.5px] text-ink">
              {f.facts.map((c, i) => (
                <li key={i}>
                  {c.text}{' '}
                  <span className="text-[11px] text-slate">
                    [{c.refs.length}]
                  </span>
                </li>
              ))}
            </ul>
          </section>
          {f.patterns.length > 0 && (
            <section>
              <H>{tr.scout.inferredPatterns}</H>
              <ul className="space-y-1.5 text-[12.5px] text-ink/90">
                {f.patterns.map((c, i) => (
                  <li key={i}>{c.text}</li>
                ))}
              </ul>
            </section>
          )}
          <section>
            <H>
              {f.interpretation.source === 'ai'
                ? tr.scout.aiAssistedNarrative
                : tr.scout.rulesEngineNarrative}
            </H>
            <p className="text-[12.5px] leading-relaxed text-ink/95">{f.interpretation.text}</p>
          </section>
          {f.hypotheses.length > 0 && (
            <section>
              <H>{tr.scout.hypotheses}</H>
              <ul className="space-y-1.5 text-[12.5px] text-ink/90">
                {f.hypotheses.map((x, i) => (
                  <li key={i}>
                    {x.text}
                    <div className="text-[11px] text-slate">{x.basis}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {f.timeline.length > 0 && (
            <section>
              <H>{tr.scout.evidenceTimeline}</H>
              <ol className="space-y-1 border-l border-line pl-3 text-[12px] text-ink/90">
                {f.timeline.map((t, i) => (
                  <li key={i}>
                    <span className="font-semibold text-slate">{fmtDateTime(t.at, locale)}</span> · {t.label}
                  </li>
                ))}
              </ol>
            </section>
          )}
          <section>
            <H>{tr.scout.confidenceMl}</H>
            <p className="text-[11.5px] text-slate">{f.confidence.rule}</p>
            <p className="mt-1 text-[11px] text-cobalttext">
              {R5_MODEL_VERSION}: <b>{getCategoryLabel(mlTag.issue_type_id, locale) || mlTag.issue_type}</b> ·{' '}
              <b>{enumLabel(locale, 'department', mlTag.owner_function)}</b> · {Math.round(mlTag.confidence * 100)}%
            </p>
          </section>
          {f.nextStep && (
            <section className="rounded-lg border border-violetaccent/35 bg-violetaccent/10 p-3">
              <H>{tr.scout.recommendedNextStep}</H>
              <p className="text-[12.5px] font-semibold text-ink">{f.nextStep}</p>
            </section>
          )}
        </div>
      </div>
    </article>
  );
}

export function AnswerView({
  answer,
  hydrated,
  messageId,
  rating,
  locale = 'en',
}: {
  answer: Answer;
  hydrated: Hydrated;
  messageId: string;
  rating?: string;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  return (
    <div className="space-y-3" data-testid="answer">
      <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
        <span
          className={`rounded-full px-2.5 py-0.5 font-bold uppercase tracking-wider ${
            answer.mode === 'ai-assisted'
              ? 'border border-cobalt/40 bg-cobalt/15 text-cobalttext'
              : 'border border-line bg-elevated text-ink'
          }`}
          data-testid="answer-mode"
        >
          {answer.mode === 'ai-assisted' ? tr.scout.aiAssistedNarrative : tr.scout.rulesEngineNarrative}
        </span>
        <span className="text-slate">
          {answer.intent.replace('_', ' ')} · {fmtDateTime(answer.generatedAt, locale)}
        </span>
      </div>
      <p className="text-[14px] leading-relaxed text-ink">{answer.summary}</p>
      {answer.notices.map((n) => (
        <p key={n} className="rounded-lg border border-amber/45 bg-amber/15 p-2.5 text-[12.5px] text-ambertext">
          {n}
        </p>
      ))}
      {answer.insufficient && (
        <div
          role="status"
          className="rounded-lg border border-line bg-surface p-4 text-[13.5px] text-ink"
          data-testid="insufficient"
        >
          <b>{tr.scout.insufficientEvidence}</b> {answer.insufficient}
        </div>
      )}
      {answer.findings.map((f) => (
        <FindingView key={f.id} f={f} h={hydrated} locale={locale} />
      ))}
      <div className="flex flex-wrap items-center gap-3 text-[12px]">
        <span className="text-slate">{tr.scout.wasHelpful}</span>
        {(['useful', 'not_useful'] as const).map((r) => (
          <ActionForm key={r} action={rateAnswerAction} label={r === 'useful' ? tr.scout.useful : tr.scout.notUseful} ghost className="flex items-center gap-2">
            <input type="hidden" name="messageId" value={messageId} />
            <input type="hidden" name="rating" value={r} />
            {rating === r && <span className="text-[11px] font-bold text-teal">{tr.scout.selectedTick}</span>}
          </ActionForm>
        ))}
      </div>
    </div>
  );
}

export { SeverityBadge, categoryLabel };
