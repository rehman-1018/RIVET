import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { getAuthUser } from '@/lib/permissions';
import { PageHeader, EmptyState, ErrorPanel, fmtDateTime } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { getNoticeLabel } from '@/lib/notice-labels';
import { getServerLocale } from '@/lib/i18n-server';
import { getTranslations, tpl } from '@/lib/i18n-core';
import { acknowledgeNotificationAction, markNotificationsReadAction } from '@/app/notification-actions';

export const dynamic = 'force-dynamic';

interface NotificationRow {
  id: string;
  title: string;
  body: string | null;
  type: string;
  incident_id: string | null;
  created_at: string;
  emergency: boolean;
  action_required: string | null;
}

interface NotificationReadRow {
  notification_id: string;
  acknowledged_at: string | null;
}

interface AssignablePersonRow {
  id: string;
  name: string;
}

export default async function Notifications(props: { searchParams: Promise<{ tab?: string }> }) {
  const sp = await props.searchParams;
  const validTabs = ['all', 'unread', 'urgent', 'workflow'] as const;
  type NotifTab = (typeof validTabs)[number];
  const tab: NotifTab = validTabs.includes((sp.tab ?? '') as NotifTab) ? (sp.tab as NotifTab) : 'all';
  const locale = await getServerLocale();
  const tr = getTranslations(locale);
  const sb = await serverClient();
  const { data: auth } = await getAuthUser(sb);
  const [notes, reads, events, people] = await Promise.all([
    sb
      .from('notifications')
      .select('id,title,body,type,incident_id,created_at,emergency,action_required')
      .order('created_at', { ascending: false })
      .limit(100),
    sb.from('notification_reads').select('notification_id,acknowledged_at').eq('user_id', auth.user?.id ?? ''),
    sb
      .from('incident_events')
      .select('id,event_type,description,created_at,actor_id,incident_id,incidents(title)')
      .order('created_at', { ascending: false })
      .limit(40),
    sb.rpc('list_assignable_users'),
  ]);
  if (notes.error)
    return (
      <>
        <PageHeader eyebrow={tr.notifications.eyebrow} title={tr.notifications.title} />
        <ErrorPanel message={notes.error.message} locale={locale} />
      </>
    );

  const rd = new Map(
    ((reads.data ?? []) as NotificationReadRow[]).map((r) => [r.notification_id, r.acknowledged_at]),
  );
  const name = (id: string | null) =>
    id
      ? ((people.data ?? []) as AssignablePersonRow[]).find((p) => p.id === id)?.name ?? tr.common.systemActor
      : tr.common.systemActor;
  const items = (notes.data ?? []) as NotificationRow[];
  const unread = items.filter((n) => !rd.has(n.id));
  const urgent = items.filter((n) => n.emergency || ['critical_incident', 'incident_escalated', 'priority_escalated', 'action_overdue', 'help_requested'].includes(n.type));
  const workflow = items.filter((n) => ['task_assigned', 'evidence_submitted', 'verification_required', 'evidence_rejected', 'incident_resolved', 'incident_reopened'].includes(n.type));
  const shown =
    tab === 'unread' ? unread : tab === 'urgent' ? urgent : tab === 'workflow' ? workflow : items;
  const tabs: { key: typeof tab; label: string; count: number }[] = [
    { key: 'all', label: tr.notifications.tabs.all, count: items.length },
    { key: 'unread', label: tr.notifications.tabs.unread, count: unread.length },
    { key: 'urgent', label: tr.notifications.tabs.critical, count: urgent.length },
    { key: 'workflow', label: tr.notifications.tabs.assignments, count: workflow.length },
  ];

  return (
    <>
      <PageHeader
        eyebrow={tr.notifications.eyebrow}
        title={tr.notifications.title}
        description={tr.notifications.sub}
      >
        {unread.length > 0 && (
          <ActionForm
            action={markNotificationsReadAction}
            label={tpl(tr.notifications.markAllCountRead, { count: unread.length })}
            ghost
          >
            {unread.map((n) => (
              <input key={n.id} type="hidden" name="id" value={n.id} />
            ))}
          </ActionForm>
        )}
      </PageHeader>

      <div className="mb-4 flex flex-wrap gap-2" role="navigation" aria-label={tr.common.filtersAria}>
        {tabs.map((t) => (
          <Link
            key={t.key}
            href={t.key === 'all' ? '/notifications' : `/notifications?tab=${t.key}`}
            aria-current={tab === t.key ? 'page' : undefined}
            className={`chip ${
              tab === t.key ? '!border-cobalt !bg-cobalt !text-white' : 'hover:border-cobalt/50'
            }`}
          >
            <span>{t.label}</span>
            <span
              className={`rounded-full px-1.5 py-px text-[10.5px] tabular-nums ${
                tab === t.key ? 'bg-white/20 text-white' : 'bg-surface text-slate'
              }`}
            >
              {t.count}
            </span>
          </Link>
        ))}
      </div>

      <div className="grid gap-6 xl:grid-cols-[1.2fr_1fr]">
        <section className="panel min-w-0 overflow-hidden" aria-label={tr.notifications.alertsTitle}>
          <div className="border-b border-line bg-elevated/50 px-5 py-4">
            <h2 className="panel-title">{tr.notifications.alertsTitle}</h2>
            <p className="mt-0.5 text-[12px] text-slate">{tr.notifications.alertsSub}</p>
          </div>
          {shown.length === 0 ? (
            <EmptyState
              title={tr.notifications.emptyAlerts}
              hint={tr.notifications.alertsSub}
            />
          ) : (
            <ul>
              {shown.map((n) => {
                const ack = !!rd.get(n.id);
                const read = rd.has(n.id);
                return (
                  <li
                    key={n.id}
                    className={`border-t border-line/70 px-5 py-3.5 first:border-t-0 ${
                      !read ? 'bg-cobalt/5' : ''
                    }`}
                    data-testid="notification-row"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      {n.emergency && (
                        <span className="rounded-full bg-coral px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                          {tr.common.urgent}
                        </span>
                      )}
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-cobalttext">
                        {getNoticeLabel(n.type, locale)}
                      </span>
                      <span className="ml-auto font-mono text-[11.5px] text-slate">{fmtDateTime(n.created_at, locale)}</span>
                    </div>
                    <div className={`mt-1 text-[13.5px] text-ink ${read ? '' : 'font-bold'}`}>
                      {n.incident_id ? (
                        <Link href={`/incidents/${n.incident_id}`} className="hover:text-cobalttext hover:underline">
                          {n.title}
                        </Link>
                      ) : (
                        n.title
                      )}
                    </div>
                    {n.body && <p className="mt-0.5 text-[12.5px] text-slate">{n.body}</p>}
                    {n.action_required && !ack && (
                      <p className="mt-1.5 rounded-md border border-amber/40 bg-amber/10 px-2.5 py-1.5 text-[12px] text-ink">
                        <b>{tr.notifications.actionNeeded}</b> {n.action_required}
                      </p>
                    )}
                    <div className="mt-2.5 flex items-center gap-3 text-[12px]">
                      {n.incident_id && (
                        <Link className="font-semibold text-cobalttext underline" href={`/incidents/${n.incident_id}`}>
                          {tr.common.inspect}
                        </Link>
                      )}
                      {ack ? (
                        <span className="font-semibold text-teal">{tr.common.acknowledged}</span>
                      ) : (
                        <ActionForm
                          action={acknowledgeNotificationAction}
                          label={tr.common.acknowledge}
                          ghost
                          className="inline-flex flex-wrap items-center gap-2 [&>button]:!min-h-[30px] [&>button]:!px-2.5 [&>button]:!py-0.5 [&>button]:!text-[12px]"
                        >
                          <input type="hidden" name="notificationId" value={n.id} />
                        </ActionForm>
                      )}
                      {!read && <span className="rounded-full bg-cobalt/15 px-2 py-0.5 text-[10.5px] font-bold text-cobalttext">{tr.common.unread}</span>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="panel min-w-0 overflow-hidden" aria-label={tr.notifications.auditTitle}>
          <div className="border-b border-line bg-elevated/50 px-5 py-4">
            <h2 className="panel-title">{tr.notifications.auditTitle}</h2>
            <p className="mt-0.5 text-[12px] text-slate">{tr.notifications.auditSub}</p>
          </div>
          {events.error ? (
            <div className="p-4">
              <ErrorPanel message={events.error.message} locale={locale} />
            </div>
          ) : (events.data ?? []).length === 0 ? (
            <EmptyState title={tr.notifications.noActivity} />
          ) : (
            <ul>
              {((events.data ?? []) as any[]).map((e) => (
                <li key={e.id} className="border-t border-line/70 px-5 py-3 text-[12.5px] first:border-t-0 hover:bg-elevated/35">
                  <div className="font-mono text-[11px] font-semibold text-slate">
                    {fmtDateTime(e.created_at, locale)} · <span className="text-cobalttext">{name(e.actor_id)}</span>
                  </div>
                  <div className="mt-0.5">
                    <Link href={`/incidents/${e.incident_id}`} className="font-semibold text-ink hover:text-cobalttext hover:underline">
                      {e.description}
                    </Link>
                    <span className="text-slate"> — {e.incidents?.title}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}
