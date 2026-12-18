'use client';
import { useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import dynamic from 'next/dynamic';
import { browserClient } from '@/lib/supabase/client';
import { toast } from './Toaster';
import type { Notice } from './NotificationBell';
import type { PendingApprovalItem } from './ApprovalModal';
import type { StoreLite } from '@/lib/dashboard';

const LazyApprovalModal = dynamic(
  () => import('./ApprovalModal').then((m) => m.ApprovalModal),
  { ssr: false },
);

export type SyncStatus = 'connecting' | 'live' | 'reconnecting' | 'offline';
export interface SyncState {
  status: SyncStatus;
  lastSyncedAt: string | null;
}

const REFRESH_COALESCE_MS = 1000;
const DEGRADED_SYNC_MS = 4000;
const STEADY_SYNC_MS = 12000;
const OPS_ROUTES = [
  '/dashboard',
  '/incidents',
  '/signals',
  '/radar',
  '/resolve',
  '/brief',
  '/replay',
  '/workload',
  '/inventory',
  '/suppliers',
  '/intelligence',
  '/ingestion',
  '/users',
  '/notifications',
  '/store-qr',
];

const isOpsRoute = (pathname: string | null) =>
  !!pathname && OPS_ROUTES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

export function RealtimeHub({
  userId,
  userRole,
  stores,
  initialApprovals,
  onLiveNotice,
  onSyncNotices,
  onStatusChange,
  paused,
}: {
  userId?: string;
  userRole: string;
  stores: StoreLite[];
  initialApprovals: PendingApprovalItem[];
  onLiveNotice: (notice: Notice) => void;
  onSyncNotices?: (notices: Notice[]) => void;
  onStatusChange?: (state: SyncState) => void;
  paused: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  const [approvals, setApprovals] = useState<PendingApprovalItem[]>(initialApprovals);
  const seenNoticeIds = useRef<Set<string>>(new Set());
  const onLiveNoticeRef = useRef(onLiveNotice);
  onLiveNoticeRef.current = onLiveNotice;
  const onSyncNoticesRef = useRef(onSyncNotices);
  onSyncNoticesRef.current = onSyncNotices;
  const onStatusChangeRef = useRef(onStatusChange);
  onStatusChangeRef.current = onStatusChange;

  useEffect(() => {
    setApprovals(initialApprovals);
  }, [initialApprovals]);

  useEffect(() => {
    if (!userId) return;
    const sb = browserClient();
    if (!sb) {
      onStatusChangeRef.current?.({ status: 'offline', lastSyncedAt: null });
      return;
    }

    const isApprover = userRole === 'admin' || userRole === 'manager';
    let disposed = false;
    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    let fetchCtrl: AbortController | null = null;
    let seededInitialNotices = false;
    let pendingHiddenRefresh = false;
    let lastSyncedAt: string | null = null;
    let personalState: string | null = null;
    let opsState: string | null = null;

    const emitStatus = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        onStatusChangeRef.current?.({ status: 'offline', lastSyncedAt });
        return;
      }
      if (personalState === 'SUBSCRIBED' && opsState === 'SUBSCRIBED') {
        lastSyncedAt = new Date().toISOString();
        onStatusChangeRef.current?.({ status: 'live', lastSyncedAt });
        return;
      }
      if (
        personalState === 'CHANNEL_ERROR' ||
        personalState === 'TIMED_OUT' ||
        personalState === 'CLOSED' ||
        opsState === 'CHANNEL_ERROR' ||
        opsState === 'TIMED_OUT' ||
        opsState === 'CLOSED'
      ) {
        onStatusChangeRef.current?.({ status: 'reconnecting', lastSyncedAt });
        return;
      }
      onStatusChangeRef.current?.({ status: 'connecting', lastSyncedAt });
    };

    const touchSynced = () => {
      if (typeof navigator === 'undefined' || navigator.onLine !== false) {
        lastSyncedAt = new Date().toISOString();
        onStatusChangeRef.current?.({ status: 'live', lastSyncedAt });
      }
    };

    emitStatus();

    const syncNotificationsFast = async (showToastsForNew: boolean) => {
      if (disposed || typeof fetch !== 'function' || document.visibilityState === 'hidden') return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      fetchCtrl?.abort();
      fetchCtrl = new AbortController();
      try {
        const res = await fetch('/api/notifications', {
          method: 'GET',
          cache: 'no-store',
          signal: fetchCtrl.signal,
        });
        if (!res.ok || disposed) return;
        const json = (await res.json()) as { ok?: boolean; notifications?: Notice[] };
        if (!json.ok || !Array.isArray(json.notifications) || disposed) return;
        touchSynced();
        const freshUnread: Notice[] = [];
        for (const item of json.notifications) {
          if (!item?.id) continue;
          if (!seenNoticeIds.current.has(item.id)) {
            if (seenNoticeIds.current.size > 500) {
              const oldest = seenNoticeIds.current.values().next().value;
              if (oldest) seenNoticeIds.current.delete(oldest);
            }
            seenNoticeIds.current.add(item.id);
            if (seededInitialNotices && showToastsForNew && !item.read && !item.acknowledged) {
              freshUnread.push(item);
            }
          }
        }
        seededInitialNotices = true;
        onSyncNoticesRef.current?.(json.notifications);
        if (!onSyncNoticesRef.current) {
          for (const n of freshUnread) onLiveNoticeRef.current(n);
        }
        for (const n of freshUnread.slice(0, 2)) {
          toast({ type: n.emergency ? 'error' : 'success', message: n.title });
        }
      } catch {
        /* fallback sync never breaks active workspace */
      }
    };

    const armSyncHeartbeat = () => {
      if (syncTimer || disposed) return;
      const delay = personalState === 'SUBSCRIBED' ? STEADY_SYNC_MS : DEGRADED_SYNC_MS;
      syncTimer = setTimeout(async () => {
        syncTimer = null;
        await syncNotificationsFast(true);
        armSyncHeartbeat();
      }, delay);
    };

    const scheduleRefresh = (scope: 'ops' | 'approvals' | 'always' = 'ops') => {
      touchSynced();
      const p = pathRef.current;
      if (scope === 'ops' && !isOpsRoute(p)) return;
      if (scope === 'approvals' && p !== '/users' && !p?.startsWith('/users/')) return;

      if (document.visibilityState === 'hidden') {
        pendingHiddenRefresh = true;
        return;
      }

      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        pendingHiddenRefresh = false;
        router.refresh();
      }, REFRESH_COALESCE_MS);
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncNotificationsFast(true);
        if (pendingHiddenRefresh) {
          pendingHiddenRefresh = false;
          scheduleRefresh('always');
        }
      }
    };
    const onFocus = () => {
      void syncNotificationsFast(true);
    };
    const onSyncEvent = () => {
      void syncNotificationsFast(true);
    };
    const onOnline = () => {
      emitStatus();
      void syncNotificationsFast(true);
      scheduleRefresh('always');
    };
    const onOffline = () => {
      onStatusChangeRef.current?.({ status: 'offline', lastSyncedAt });
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('rivet:sync-notifications', onSyncEvent);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    const handleNotificationRow = (payload: { new?: Record<string, any> }) => {
      const row = payload.new;
      if (!row || !row.id) return;
      // Defense-in-depth alongside server filter + Postgres RLS notifications_read:
      if (row.user_id && row.user_id !== userId) return;
      if (seenNoticeIds.current.has(row.id)) return;
      if (seenNoticeIds.current.size > 500) {
        const oldest = seenNoticeIds.current.values().next().value;
        if (oldest) seenNoticeIds.current.delete(oldest);
      }
      seenNoticeIds.current.add(row.id);
      touchSynced();

      const liveNotice: Notice = {
        id: row.id,
        title: row.title,
        body: row.body ?? null,
        type: row.type,
        incident_id: row.incident_id ?? null,
        action_id: row.action_id ?? null,
        request_id: row.request_id ?? null,
        created_at: row.created_at ?? new Date().toISOString(),
        read: false,
        acknowledged: false,
        emergency: Boolean(row.emergency),
        action_required: row.action_required ?? null,
      };
      // Notifications update Shell/NotificationBell state immediately without full RSC page refreshes
      onLiveNoticeRef.current(liveNotice);
      toast({
        type: row.emergency ? 'error' : 'success',
        message: row.title,
      });
      if (
        (typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith('portal-feedback:')) ||
        [
          'critical_incident',
          'signal_detected',
          'task_assigned',
          'incident_resolved',
          'workload_assigned',
          'ai_recommendation',
          'customer_message',
          'evidence_submitted',
        ].includes(row.type)
      ) {
        scheduleRefresh('ops');
      }
    };

    // Channel 1: Strictly recipient-specific notifications (`user_id=eq.${userId}`)
    const personalChannel = sb
      .channel(`rivet-user-${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        handleNotificationRow,
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
        () => {
          void syncNotificationsFast(false);
        },
      )
      .subscribe((status: string) => {
        personalState = status;
        emitStatus();
      });

    // Channel 2: Scoped operational updates & broadcasts (`user_id=is.null`, RLS gated by Postgres)
    const opsChannel = sb
      .channel(`rivet-ops-${userId}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'notifications', filter: 'user_id=is.null' },
        handleNotificationRow,
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'incidents' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'actions' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'incident_events' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'recurrence_links' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'incident_effectiveness' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'action_recommendations' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'feedback' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'evidence' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'workload_recommendations' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'workload_jobs' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'inventory_batches' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'inventory_notifications' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'suppliers' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'customer_messages' },
        () => scheduleRefresh('ops'),
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'ghost_twin_simulations' },
        () => scheduleRefresh('ops'),
      );

    if (isApprover) {
      opsChannel.on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'registration_requests' },
        async () => {
          try {
            const resp = await fetch('/api/approvals');
            if (resp.ok) {
              const json = await resp.json();
              if (Array.isArray(json.requests)) {
                setApprovals(json.requests.filter((r: PendingApprovalItem) => r.status === 'pending'));
              }
            }
          } catch {
            /* best effort */
          }
          scheduleRefresh('approvals');
        },
      );
    }

    opsChannel.subscribe((status: string) => {
      opsState = status;
      emitStatus();
    });

    void syncNotificationsFast(false);
    armSyncHeartbeat();

    return () => {
      disposed = true;
      fetchCtrl?.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('rivet:sync-notifications', onSyncEvent);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      if (refreshTimer) clearTimeout(refreshTimer);
      if (syncTimer) clearTimeout(syncTimer);
      sb.removeChannel(personalChannel);
      sb.removeChannel(opsChannel);
    };
  }, [userId, userRole, router]);

  if (paused || (userRole !== 'admin' && userRole !== 'manager') || approvals.length === 0) return null;

  return (
    <LazyApprovalModal
      requests={approvals}
      isAdmin={userRole === 'admin'}
      stores={stores}
      onHandled={(handledId) => {
        setApprovals((prev) => prev.filter((r) => r.id !== handledId));
        router.refresh();
      }}
    />
  );
}
