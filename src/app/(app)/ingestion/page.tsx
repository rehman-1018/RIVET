import { serverClient } from '@/lib/supabase/server';
import { currentUser, can } from '@/lib/permissions';
import { fetchR5DbStatus, fetchR5FlagsCount } from '@/lib/r5-loader';
import { loadStores } from '@/lib/dashboard';
import { loadUserCompanyIdentity } from '@/lib/company-qr';
import { CHANNEL_VALUES, REQUIRED, OPTIONAL, LIMITS, CHUNK_UPLOAD_LIMITS } from '@/lib/csv';
import { PageHeader, EmptyState, ErrorPanel, fmtDateTime } from '@/components/ui';
import { getServerTranslations } from '@/lib/i18n-server';
import { WorkflowJourneyStrip, NextStepBanner } from '@/components/WorkflowGuide';
import { IngestionClient } from '@/components/IngestionClient';
import { StoreQrCard } from '@/components/StoreQrCard';
import { Database, ShieldCheck } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function Ingestion() {
  const [{ locale, t: tr }, sb] = await Promise.all([getServerTranslations(), serverClient()]);
  const [user, { data: jobs, error }, dbR5Status, dbR5FlagsCount, stores] = await Promise.all([
    currentUser(sb),
    sb
      .from('ingestion_jobs')
      .select('id,file_name,source,status,records_processed,records_saved,records_rejected,duplicates,new_incidents,new_signals,created_at')
      .order('created_at', { ascending: false })
      .limit(15),
    fetchR5DbStatus(sb),
    fetchR5FlagsCount(sb),
    loadStores(sb).catch(() => []),
  ]);
  const company = await loadUserCompanyIdentity(sb, user?.company_id);

  return (
    <>
      <PageHeader
        eyebrow={tr.navSections['1. Feedback']}
        title={tr.pages.ingestionTitle}
        description={tr.pages.ingestionSub}
        locale={locale}
        helpTip={tr.pages.ingestionSub}
      >
        <span className="rounded-full border border-line bg-elevated/70 px-3 py-1 text-[12px] font-semibold text-slate">
          {tr.ingestion.formatsBadge}
        </span>
      </PageHeader>

      <WorkflowJourneyStrip
        current="feedback"
        counts={{
          feedback: jobs?.length ? `${jobs.length}` : undefined,
        }}
      />

      {(dbR5Status?.operationalR5Count ?? 0) > 0 && (
        <NextStepBanner
          className="mb-5"
          recommendation={{
            eyebrow: tr.pages.recommendedNext,
            title: tr.navLabels['/signals'],
            detail: `${(dbR5Status?.operationalR5Count ?? 0).toLocaleString()} ${tr.common.reportsUnit}`,
            tone: 'info',
            primary: { label: tr.navLabels['/signals'], href: '/signals' },
            secondary: [
              { label: tr.navLabels['/incidents'], href: '/incidents' },
              { label: tr.navLabels['/dashboard'], href: '/dashboard' },
            ],
          }}
        />
      )}

      <div className="mb-6 grid gap-6 xl:grid-cols-[1.6fr_1fr] xl:items-start">
        <div className="min-w-0">
          <IngestionClient canIngest={can(user?.role, 'ingest')} dbR5Status={dbR5Status} dbR5FlagsCount={dbR5FlagsCount} />
        </div>

        <section className="panel min-w-0 space-y-4 p-5 text-[13px]">
          <StoreQrCard
            companyName={company.name}
            companyQrToken={company.qr_token}
            branchCount={stores.length}
            compact
          />

          <div className="flex items-center gap-2.5">
            <span className="grid h-9 w-9 place-items-center rounded-lg border border-line bg-elevated text-cobalttext">
              <Database className="h-4 w-4" aria-hidden />
            </span>
            <div>
              <div className="eyebrow">{tr.ingestion.schemaGuideTitle}</div>
              <h2 className="panel-title">{tr.ingestion.fileRulesTitle}</h2>
            </div>
          </div>
          <p className="text-slate leading-relaxed">
            <code className="rounded bg-elevated px-1 py-0.5 text-ink">{'{"records": [...]}'}</code>
          </p>
          <div className="rounded-lg border border-line bg-elevated/55 p-3">
            <div className="eyebrow text-cobalttext">{tr.ingestion.requiredCols}</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {REQUIRED.map((c) => (
                <code key={c} className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11.5px] font-semibold text-ink">
                  {c}
                </code>
              ))}
            </div>
            <div className="eyebrow mt-3">{tr.ingestion.optionalCols}</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {OPTIONAL.map((c) => (
                <code key={c} className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11.5px] text-slate">
                  {c}
                </code>
              ))}
            </div>
          </div>
          <div>
            <div className="eyebrow">{tr.ingestion.supportedChannels}</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {[
                ['online_review', tr.enums.channel.google_review],
                ['app_feedback', tr.enums.channel.app_store],
                ['staff_note', tr.enums.channel.shift_note],
                ['call_transcript', tr.enums.channel.call_transcript],
              ].map(([code, label]) => (
                <span key={code} className="chip !py-0.5 text-[11.5px]" title={code}>
                  <span className="h-1.5 w-1.5 rounded-full bg-cobalt" />
                  {label}
                </span>
              ))}
            </div>
            <p className="mt-2 text-[12px] text-slate">
              <code>{CHANNEL_VALUES.join(', ')}</code>
            </p>
          </div>
          <div>
            <div className="eyebrow">{tr.ingestion.supportedLangs}</div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {['English', 'हिन्दी', 'ಕನ್ನಡ', 'తెలుగు', 'Hinglish'].map((lang) => (
                <span key={lang} className="chip border-violetaccent/35 bg-violetaccent/10 !py-0.5 text-[11.5px] text-violettext">
                  {lang}
                </span>
              ))}
            </div>
          </div>
          <div className="flex items-start gap-2 rounded-lg border border-cobalt/30 bg-cobalt/10 p-3 text-[12px] text-ink">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cobalttext" aria-hidden />
            <span>
              {LIMITS.maxBytes / 1024 / 1024} MB / {LIMITS.maxRows.toLocaleString('en-IN')} · {CHUNK_UPLOAD_LIMITS.maxBytes / 1024 / 1024} MB / {CHUNK_UPLOAD_LIMITS.maxRows.toLocaleString('en-IN')}
            </span>
          </div>
        </section>
      </div>

      <section className="panel overflow-hidden">
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title">{tr.ingestion.recentHistoryTitle}</h2>
          <div className="mt-0.5 text-[12px] text-slate">{tr.ingestion.latest15Sub}</div>
        </div>
        {error ? (
          <div className="p-4">
            <ErrorPanel locale={locale} message={error.message} />
          </div>
        ) : !jobs?.length ? (
          <EmptyState title={tr.common.none} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead>
                <tr>
                  {[
                    tr.ingestion.colWhen,
                    tr.ingestion.colFile,
                    tr.ingestion.colSource,
                    tr.common.statusLabel,
                    tr.ingestion.statRowsRead,
                    tr.ingestion.colSaved,
                    tr.ingestion.statRejected,
                    tr.ingestion.colDuplicates,
                    tr.ingestion.colIncidents,
                    tr.ingestion.colSignals,
                  ].map((h) => (
                    <th key={h} className="th">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {jobs.map((j: any) => (
                  <tr key={j.id}>
                    <td className="td whitespace-nowrap font-mono text-[12px] text-slate">{fmtDateTime(j.created_at, locale)}</td>
                    <td className="td font-semibold text-ink">{j.file_name}</td>
                    <td className="td text-slate">{j.source}</td>
                    <td className="td">
                      <span className="rounded-full border border-mint/40 bg-mint/15 px-2 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-teal">
                        {j.status}
                      </span>
                    </td>
                    <td className="td tabular-nums">{j.records_processed}</td>
                    <td className="td font-bold tabular-nums text-teal">{j.records_saved}</td>
                    <td className={`td tabular-nums ${j.records_rejected ? 'font-bold text-coraltext' : ''}`}>
                      {j.records_rejected}
                    </td>
                    <td className="td tabular-nums">{j.duplicates}</td>
                    <td className="td tabular-nums">{j.new_incidents}</td>
                    <td className="td font-semibold tabular-nums text-violettext">{j.new_signals}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
