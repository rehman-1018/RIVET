import { Suspense } from 'react';
import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import { getModel, getComparison } from '@/ml/data';
import { analyzeStores, windowEnd, type FeedbackPoint } from '@/lib/store-anomaly';
import { loadIncidents, fetchAll } from '@/lib/dashboard';
import { ACTIVE_STATUSES } from '@/lib/filters';
import { findDisagreements } from '@/lib/ml-review';
import { getCategoryLabel } from '@/lib/category-labels';
import { getServerTranslations } from '@/lib/i18n-server';
import type { RivetLocale } from '@/lib/i18n-core';
import { PageHeader, EmptyState, ErrorPanel, Skeleton } from '@/components/ui';
import { MlTry } from '@/components/MlTry';

export const dynamic = 'force-dynamic';
const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

function ComparisonSkeleton({ title, sub }: { title: string; sub: string }) {
  return (
    <section aria-busy="true" aria-label={title} className="panel mt-6 overflow-hidden">
      <div className="border-b border-line bg-elevated/50 px-5 py-4">
        <h2 className="panel-title">{title}</h2>
        <div className="mt-0.5 text-[12px] text-slate">{sub}</div>
      </div>
      <div className="space-y-2.5 p-5">
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
        <Skeleton className="h-9" />
      </div>
    </section>
  );
}

async function ModelComparisonSection(_props?: { locale?: RivetLocale }) {
  const { t: tr } = await getServerTranslations();
  try {
    const sb = await serverClient();
    const cmp = await getComparison(sb);
    if (!cmp || cmp.length === 0) {
      return (
        <section className="panel mt-6 overflow-hidden" aria-label={tr.model.comparisonTitle}>
          <div className="border-b border-line bg-elevated/50 px-5 py-4">
            <h2 className="panel-title">{tr.model.comparisonTitle}</h2>
            <div className="mt-0.5 text-[12px] text-slate">{tr.model.comparisonSub}</div>
          </div>
          <EmptyState title={tr.common.none} />
        </section>
      );
    }
    return (
      <section className="panel mt-6 overflow-hidden" aria-label={tr.model.comparisonTitle}>
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title">{tr.model.comparisonTitle}</h2>
          <div className="mt-0.5 text-[12px] text-slate">{tr.model.comparisonSub}</div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px]">
            <thead>
              <tr>
                {[tr.model.colModel, tr.model.colAccuracy, tr.model.colMacroF1, tr.model.colNotes].map((h) => (
                  <th key={h} className="th">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cmp.map((r) => (
                <tr key={r.name}>
                  <td className="td font-semibold text-ink">{r.name}</td>
                  <td className="td font-bold tabular-nums text-cobalttext">{pct(r.accuracy)}</td>
                  <td className="td tabular-nums">{Number.isNaN(r.macroF1) ? 'n/a' : r.macroF1.toFixed(2)}</td>
                  <td className="td text-slate">{r.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    );
  } catch {
    return (
      <section className="panel mt-6 overflow-hidden" aria-label={tr.model.comparisonTitle}>
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title">{tr.model.comparisonTitle}</h2>
          <div className="mt-0.5 text-[12px] text-slate">{tr.model.comparisonSub}</div>
        </div>
        <div role="alert" className="m-5 rounded-card border border-amber/50 bg-amber/10 p-4 text-[13px] text-ink">
          <div className="font-bold text-ambertext">{tr.common.dataLoadErrorTitle}</div>
        </div>
      </section>
    );
  }
}

export default async function ModelPage() {
  const { locale, t: tr } = await getServerTranslations();
  let t, review, anomalies;
  try {
    const sb = await serverClient();
    const me = await currentUser(sb);
    if (!me || me.role !== 'admin') {
      return (
        <>
          <PageHeader eyebrow={tr.model.restrictedEyebrow} title={tr.model.restrictedTitle} locale={locale} />
          <section className="panel p-6 text-[13.5px]">
            <h2 className="panel-title">{tr.model.restrictedTitle}</h2>
            <p className="mt-1.5 text-slate">{tr.model.restrictedBody}</p>
            <div className="mt-4">
              <Link href="/dashboard" className="btn">
                {tr.model.returnCommandCenter}
              </Link>
            </div>
          </section>
        </>
      );
    }
    const since = new Date(Date.now() - 60 * 864e5).toISOString();
    const [trained, feedRes, fb, incidents] = await Promise.all([
      getModel(sb),
      sb
        .from('feedback')
        .select('id,original_text,category')
        .not('category', 'is', null)
        .order('timestamp', { ascending: false })
        .limit(500),
      fetchAll<any>((a, b) =>
        sb
          .from('feedback')
          .select('timestamp,rating,stores!feedback_store_id_fkey(store_code)')
          .gte('timestamp', since)
          .order('timestamp', { ascending: false })
          .range(a, b),
      ),
      loadIncidents(sb, {}),
    ]);
    t = trained;
    if (feedRes.error) throw new Error(feedRes.error.message);
    const data = feedRes.data;
    const points: FeedbackPoint[] = fb
      .map((r) => ({
        store_code: (Array.isArray(r.stores) ? r.stores[0] : r.stores)?.store_code,
        timestamp: r.timestamp,
        rating: r.rating,
      }))
      .filter((p) => p.store_code);
    const extra = new Map<string, { active: number; critical: number }>();
    for (const i of incidents)
      if (ACTIVE_STATUSES.includes(i.status)) {
        const x = extra.get(i.store_code) ?? { active: 0, critical: 0 };
        x.active++;
        if (i.severity === 'critical') x.critical++;
        extra.set(i.store_code, x);
      }
    anomalies = analyzeStores(
      points,
      [...new Set(incidents.map((i) => i.store_code).concat(points.map((p) => p.store_code)))].sort(),
      windowEnd(points, new Date()),
      extra,
    );
    review = findDisagreements(
      t.model,
      ((data ?? []) as any[]).map((r) => ({ id: r.id, text: r.original_text, category: r.category })),
    );
  } catch (e) {
    return (
      <>
        <PageHeader eyebrow={tr.model.eyebrow} title={tr.model.title} locale={locale} />
        <ErrorPanel locale={locale} message={(e as Error).message} />
      </>
    );
  }
  const e = t.evaluation;

  return (
    <>
      <PageHeader
        eyebrow={tr.model.eyebrow}
        title={tr.model.title}
        description={tr.model.sub}
        locale={locale}
        helpTip={tr.model.advisoryBadge}
      >
        <span className="chip border-cobalt/35 bg-cobalt/10 text-cobalttext">{tr.model.advisoryBadge}</span>
      </PageHeader>

      <section className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          [tr.model.colAccuracy, pct(e.accuracy), `${e.folds}`, 'border-t-cobalt', 'text-cobalttext'],
          [tr.model.colMacroF1, e.macroF1.toFixed(2), `${e.classes.length}`, 'border-t-violetaccent', 'text-violettext'],
          [tr.model.rulesEngine, pct(e.rulesAccuracy), tr.model.colAccuracy, 'border-t-amber', 'text-ambertext'],
          [
            tr.model.colExamples,
            t.seedRows + t.correctionRows,
            `${e.distinctTexts} · ${t.correctionRows}`,
            'border-t-indigoaccent',
            'text-ink',
          ],
        ].map(([k, v, n, border, tone]) => (
          <div key={k as string} className={`panel border-t-2 ${border} p-4`}>
            <div className="eyebrow">{k}</div>
            <div className={`stat mt-2 ${tone}`}>{v}</div>
            <div className="mt-1 text-[11.5px] text-slate">{n}</div>
          </div>
        ))}
      </section>

      <Suspense fallback={<ComparisonSkeleton title={tr.model.comparisonTitle} sub={tr.model.comparisonSub} />}>
        <ModelComparisonSection locale={locale} />
      </Suspense>

      <section className="panel mt-6 p-5">
        <h2 className="panel-title">{tr.model.anomalyScreeningTitle}</h2>
        <div className="mt-0.5 mb-3 text-[12px] text-slate">{tr.model.localFooterNote}</div>
        {anomalies.filter((a) => a.reasons.length).length === 0 ? (
          <EmptyState title={tr.model.noUnusualStore} />
        ) : (
          <ul className="space-y-2.5">
            {anomalies
              .filter((a) => a.reasons.length)
              .slice(0, 10)
              .map((a) => (
                <li key={a.store_code} className="rounded-xl border border-line bg-elevated/45 p-3.5 text-[13px]">
                  <div className="flex flex-wrap items-center gap-2">
                    <b className="text-ink">{a.store_code}</b>
                    <span className="text-slate">
                      {a.recent} / ~{a.baseline}
                    </span>
                    <span className="chip border-violetaccent/40 bg-violetaccent/15 !py-0.5 text-[11px] text-violettext">
                      {tr.model.scorePrefix} {a.forestScore.toFixed(2)}
                    </span>
                  </div>
                  <ul className="mt-1.5 list-disc pl-5 text-[12px] text-slate">
                    {a.reasons.map((r) => (
                      <li key={r}>{r}</li>
                    ))}
                  </ul>
                </li>
              ))}
          </ul>
        )}
      </section>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <section className="panel min-w-0 p-5">
          <h2 className="panel-title mb-3">{tr.model.testClassifierTitle}</h2>
          <MlTry />
        </section>
        <section className="panel min-w-0 p-5">
          <h2 className="panel-title mb-3">{tr.model.commonMixupsTitle}</h2>
          {e.confusions.length === 0 ? (
            <EmptyState title={tr.model.noCvErrors} />
          ) : (
            <ul className="space-y-2">
              {e.confusions.map((c) => (
                <li
                  key={c.actual + c.predicted}
                  className="flex items-center justify-between rounded-xl border border-line bg-elevated/55 px-3.5 py-2.5 text-[13px]"
                >
                  <span>
                    <span className="font-semibold text-ink">{getCategoryLabel(c.actual, locale)}</span>{' '}
                    <span className="text-slate">→</span>{' '}
                    <span className="font-semibold text-cobalttext">{getCategoryLabel(c.predicted, locale)}</span>
                  </span>
                  <b className="tabular-nums text-ambertext">{c.count}</b>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="panel mt-6 p-5">
        <h2 className="panel-title mb-1">{tr.model.worthSecondLookTitle}</h2>
        <div className="mb-3 text-[12px] text-slate">{tr.model.comparisonSub}</div>
        {review.length === 0 ? (
          <EmptyState title={tr.model.noDisagreements} />
        ) : (
          <ul className="space-y-2.5">
            {review.map((r) => (
              <li key={r.id} className="rounded-xl border border-line bg-elevated/45 p-3.5 text-[13px]">
                <p className="line-clamp-2 text-ink">
                  {r.text}
                  {r.count > 1 && <span className="chip ml-2 !py-0 text-[11px]">×{r.count}</span>}
                </p>
                <div className="mt-1.5 text-[12px] text-slate">
                  {tr.model.storedTag} <b className="text-ink">{getCategoryLabel(r.stored, locale)}</b> · {tr.model.suggestsTag}{' '}
                  <b className="text-cobalttext">{getCategoryLabel(r.suggested, locale)}</b> (
                  {r.probability >= 0.99 ? '≥99' : Math.round(r.probability * 100)}%)
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="panel mt-6 overflow-hidden">
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title">{tr.model.perCategoryTitle}</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px]">
            <thead>
              <tr>
                {[tr.model.colCategory, tr.model.colExamples, tr.model.colPrecision, tr.model.colRecall, tr.model.colF1].map((h) => (
                  <th key={h} className="th">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...e.classes]
                .sort((a, b) => a.f1 - b.f1)
                .map((c) => (
                  <tr key={c.label}>
                    <td className="td font-semibold text-ink">{getCategoryLabel(c.label, locale)}</td>
                    <td className="td tabular-nums">{c.support}</td>
                    <td className="td tabular-nums">{pct(c.precision)}</td>
                    <td className="td tabular-nums">{pct(c.recall)}</td>
                    <td className="td">
                      <div className="flex items-center gap-2">
                        <div className="h-1.5 w-24 overflow-hidden rounded-full bg-elevated">
                          <div className="h-1.5 rounded-full bg-cobalt" style={{ width: `${c.f1 * 100}%` }} />
                        </div>
                        <span className="font-semibold tabular-nums">{c.f1.toFixed(2)}</span>
                      </div>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="mt-4 text-[12px] text-slate">
        {tr.model.localFooterNote}{' '}
        <Link className="text-cobalttext underline" href="/settings">
          {tr.shell.settings}
        </Link>
      </p>
    </>
  );
}
