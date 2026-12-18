import Link from 'next/link';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import { providerFromEnv } from '@/lib/scout/provider';
import { listConversations, loadConversation, hydrate, loadRatings } from '@/lib/scout/store';
import { suggestPrompts } from '@/lib/scout/prompts';
import { PageHeader, ErrorPanel, fmtDateTime } from '@/components/ui';
import { ScoutComposer, PromptButton, ScoutThinkingIndicator } from '@/components/ScoutClient';
import { AnswerView } from '@/components/ScoutAnswer';
import { getServerLocale } from '@/lib/i18n-server';
import { getTranslations } from '@/lib/i18n-core';
import { Sparkles, ShieldCheck, TriangleAlert, History, Compass } from 'lucide-react';
import { ScoutMascotIcon } from '@/components/Logo';

export const dynamic = 'force-dynamic';

export default async function Scout(props: { searchParams: Promise<{ c?: string; error?: string }> }) {
  const sp = await props.searchParams;
  const locale = await getServerLocale();
  const tr = getTranslations(locale);
  const sb = await serverClient();
  const me = await currentUser(sb);
  const head = (
    <PageHeader
      eyebrow={tr.scout.eyebrow}
      title={tr.pages.scoutTitle}
      description={tr.pages.scoutSub}
    />
  );
  if (!me)
    return (
      <>
        {head}
        <ErrorPanel message={tr.common.dataLoadErrorTitle} locale={locale} />
      </>
    );

  const status = providerFromEnv().status;
  const convId = z.guid().safeParse(sp.c).success ? sp.c : undefined;
  let data;
  try {
    const [convs, prompts, msgs] = await Promise.all([
      listConversations(sb, me.id),
      suggestPrompts(sb),
      convId ? loadConversation(sb, convId) : Promise.resolve([]),
    ]);
    const answers = msgs.flatMap((m) => (m.answer ? [m.answer] : []));
    const [hydrated, ratings] = await Promise.all([
      hydrate(sb, answers),
      loadRatings(
        sb,
        me.id,
        msgs.filter((m) => m.role === 'assistant').map((m) => m.id),
      ),
    ]);
    data = { convs, prompts, msgs, hydrated, ratings };
  } catch (e) {
    return (
      <>
        {head}
        <ErrorPanel message={(e as Error).message} locale={locale} />
      </>
    );
  }
  const { convs, prompts, msgs, hydrated, ratings } = data;
  const starters = tr.scout.starters;
  const followUps = [...new Set([...prompts, ...starters])].filter((q) => !prompts.includes(q)).slice(0, 3);

  return (
    <>
      <PageHeader
        eyebrow={tr.scout.eyebrow}
        title={tr.pages.scoutTitle}
        description={tr.scout.heroSub}
        helpTip={tr.scout.groundingNote}
      >
        <div className="flex items-center gap-2.5">
          <span
            className="grid h-10 w-10 place-items-center rounded-xl border border-cobalt/35 bg-elevated/80 shadow-sm"
            aria-hidden
          >
            <ScoutMascotIcon size={28} className="h-7 w-7" />
          </span>
          <Link href="/scout" className="btn" data-testid="new-investigation">
            <Sparkles className="h-4 w-4" aria-hidden />
            {tr.scout.newInvestigation}
          </Link>
        </div>
      </PageHeader>

      <div
        className={`reveal mb-5 flex items-start gap-3 rounded-card border p-3.5 text-[12.5px] ${
          status.configured
            ? 'border-cobalt/35 bg-cobalt/10 text-ink'
            : 'border-amber/45 bg-amber/10 text-ink'
        }`}
        data-testid="provider-status"
      >
        {status.configured ? (
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cobalttext" aria-hidden />
        ) : (
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-ambertext" aria-hidden />
        )}
        <div>
          {status.configured ? (
            <>
              {tr.scout.aiAssistedNarrative} ({status.provider}, {status.model}). {tr.scout.groundingNote}
            </>
          ) : (
            <>
              <b>{tr.scout.rulesEngineNarrative}</b> ({status.reason}). {tr.scout.groundingNote}
            </>
          )}
        </div>
      </div>

      {sp.error && (
        <div role="alert" className="mb-4 rounded-lg border border-coral/60 bg-coral/10 p-3 text-[13px] font-semibold text-coraltext">
          {sp.error}
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[300px_1fr]">
        <aside className="space-y-5 xl:sticky xl:top-[142px] xl:self-start">
          <section className="panel p-4">
            <div className="eyebrow mb-2.5 flex items-center gap-1.5 text-cobalttext">
              <Sparkles className="h-3.5 w-3.5" aria-hidden />
              {tr.scout.suggestedQuestions}
            </div>
            <div className="space-y-2">
              {prompts.map((p) => (
                <PromptButton key={p} prompt={p} conversationId={convId} />
              ))}
            </div>
            {followUps.length > 0 && (
              <div className="mt-4 border-t border-line pt-3">
                <div className="eyebrow mb-2 flex items-center gap-1.5 text-violettext">
                  <Compass className="h-3.5 w-3.5" aria-hidden />
                  {tr.scout.quickPrompts}
                </div>
                <div className="space-y-2">
                  {followUps.map((p) => (
                    <PromptButton key={p} prompt={p} conversationId={convId} />
                  ))}
                </div>
              </div>
            )}
          </section>

          <section className="panel p-4">
            <div className="eyebrow mb-2.5 flex items-center gap-1.5">
              <History className="h-3.5 w-3.5 text-slate" aria-hidden />
              {tr.scout.pastInvestigations}
            </div>
            {convs.length === 0 ? (
              <p className="text-[12.5px] text-slate">{tr.scout.noInvestigations}</p>
            ) : (
              <ul className="space-y-1.5">
                {convs.map((c) => (
                  <li key={c.id}>
                    <Link
                      href={`/scout?c=${c.id}`}
                      className={`block rounded-lg border px-3 py-2 text-[12.5px] transition-colors hover:border-cobalt/60 ${
                        c.id === convId
                          ? 'border-cobalt bg-cobalt/15 font-bold text-ink'
                          : 'border-line bg-elevated/45 text-ink/90'
                      }`}
                    >
                      <div className="line-clamp-2">{c.title}</div>
                      <div className="mt-0.5 text-[11px] font-normal text-slate">{fmtDateTime(c.updatedAt, locale)}</div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </aside>

        <section className="min-w-0 space-y-5">
          {msgs.length === 0 ? (
            <div className="panel-accent reveal p-7">
              <div className="mb-3 grid h-11 w-11 place-items-center rounded-xl border border-cobalt/35 bg-cobalt/15 text-cobalttext">
                <Sparkles className="h-5 w-5" aria-hidden />
              </div>
              <div className="eyebrow text-cobalttext">{tr.scout.heroTitle}</div>
              <h2 className="mt-1 text-[24px] font-extrabold leading-tight tracking-tight text-ink sm:text-[26px]">
                {tr.scout.askScout}
              </h2>
              <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-slate">
                {tr.scout.heroSub}
              </p>
              <div className="mt-5 grid gap-2.5 sm:grid-cols-2">
                {starters.slice(0, 4).map((q) => (
                  <PromptButton key={`hero-${q}`} prompt={q} conversationId={convId} />
                ))}
              </div>
            </div>
          ) : (
            <>
              {msgs.map((m) =>
                m.role === 'user' ? (
                  <div
                    key={m.id}
                    className="ml-auto max-w-[85%] rounded-card rounded-br-sm border border-cobalt/40 bg-cobalt/15 px-4 py-3 text-[14px] font-semibold text-ink shadow-card"
                    data-testid="user-message"
                  >
                    {m.content}
                  </div>
                ) : m.answer ? (
                  <AnswerView key={m.id} answer={m.answer} hydrated={hydrated} messageId={m.id} rating={ratings.get(m.id)} locale={locale} />
                ) : (
                  <div key={m.id} className="panel p-4 text-[13px] text-slate">
                    {tr.scout.insufficientEvidence}
                  </div>
                ),
              )}
              <div className="panel p-4">
                <div className="eyebrow mb-2 text-violettext">{tr.scout.quickPrompts}</div>
                <div className="grid gap-2 sm:grid-cols-3">
                  {starters.slice(0, 3).map((q) => (
                    <PromptButton key={`followup-${q}`} prompt={q} conversationId={convId} />
                  ))}
                </div>
              </div>
            </>
          )}
          <ScoutThinkingIndicator />
          <div className="panel border-t-2 border-t-cobalt p-4">
            <ScoutComposer conversationId={convId} />
          </div>
        </section>
      </div>
    </>
  );
}
