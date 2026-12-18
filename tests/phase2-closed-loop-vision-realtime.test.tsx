// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, act } from '@testing-library/react';
import {
  DEFAULT_VERIFICATION_WINDOWS,
  isWithinVerificationWindow,
  verificationWindowForCategory,
} from '@/lib/closed-loop/verification';
import { summarizeInterventionLearning } from '@/lib/closed-loop/action-advisor';
import { analyzeIssueImage, validateTriageImage } from '@/lib/vision/triage';
import { RealtimeHub } from '@/components/RealtimeHub';
import { NOTICE_LABEL } from '@/lib/notice-labels';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/dashboard',
}));

const subscribedCbs: Record<string, (status: string) => void> = {};
const tableListeners: { table?: string; filter?: string; cb: (payload: any) => void }[] = [];

vi.mock('@/lib/supabase/client', () => ({
  browserClient: () => ({
    channel: (name: string) => {
      const ch: any = {
        name,
        on: (_type: string, opts: { table?: string; filter?: string }, cb: (payload: any) => void) => {
          tableListeners.push({ table: opts.table, filter: opts.filter, cb });
          return ch;
        },
        subscribe: (statusCb?: (status: string) => void) => {
          if (statusCb) {
            subscribedCbs[name] = statusCb;
            statusCb('SUBSCRIBED');
          }
          return ch;
        },
      };
      return ch;
    },
    removeChannel: vi.fn(),
  }),
}));

describe('Phase 2 verification windows & intervention learning', () => {
  it('applies category-specific post-resolution verification windows (never flat 7d everywhere)', () => {
    expect(verificationWindowForCategory('refrigeration')).toBe(3);
    expect(verificationWindowForCategory('ac_temperature')).toBe(5);
    expect(verificationWindowForCategory('checkout_queue')).toBe(5);
    expect(verificationWindowForCategory('delivery')).toBe(10);
    expect(verificationWindowForCategory('loyalty')).toBe(14);
    expect(DEFAULT_VERIFICATION_WINDOWS.security).toBe(3);

    expect(
      isWithinVerificationWindow('2026-12-10T00:00:00Z', 'refrigeration', new Date('2026-12-12T12:00:00Z')).active,
    ).toBe(true);
    expect(
      isWithinVerificationWindow('2026-12-10T00:00:00Z', 'refrigeration', new Date('2026-12-14T12:00:00Z')).active,
    ).toBe(false);
    expect(
      isWithinVerificationWindow('2026-12-10T00:00:00Z', 'loyalty', new Date('2026-12-18T12:00:00Z')).active,
    ).toBe(true);
  });

  it('returns the required sparse-history fallback message instead of inventing effectiveness percentages', () => {
    const empty = summarizeInterventionLearning([]);
    expect(empty.items).toHaveLength(0);
    expect(empty.emptyReason).toBe('Not enough verified historical outcomes to estimate effectiveness.');

    const sparse = summarizeInterventionLearning([
      {
        id: 'inc-1',
        title: 'Freezer seal',
        storeId: 's1',
        region: 'South',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: '2026-12-01T00:00:00Z',
        verifiedBy: 'mgr-1',
        actions: [{ id: 'a1', title: 'Inspect freezer gasket' }],
        effectivenessStatus: 'observed_improvement',
        hadRecurrence: false,
      },
    ]);
    expect(sparse.items[0]?.effectivenessPct).toBeNull();
    expect(sparse.items[0]?.summary).toBe('Not enough verified historical outcomes to estimate effectiveness.');
    expect(sparse.emptyReason).toBe('Not enough verified historical outcomes to estimate effectiveness.');

    const mature = summarizeInterventionLearning([
      {
        id: 'inc-1',
        title: 'Chiller 1',
        storeId: 's1',
        region: 'South',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: '2026-12-01T00:00:00Z',
        verifiedBy: 'mgr-1',
        actions: [{ id: 'a1', title: 'Calibrate chiller compressor' }],
        effectivenessStatus: 'observed_improvement',
        hadRecurrence: false,
      },
      {
        id: 'inc-2',
        title: 'Chiller 2',
        storeId: 's2',
        region: 'South',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: '2026-12-02T00:00:00Z',
        verifiedBy: 'mgr-1',
        actions: [{ id: 'a2', title: 'Calibrate chiller compressor' }],
        effectivenessStatus: 'observed_improvement',
        hadRecurrence: false,
      },
    ]);
    expect(mature.emptyReason).toBeNull();
    expect(mature.items[0]?.effectivenessPct).toBe(100);
    expect(mature.items[0]?.summary).toContain('2 verified cases');
  });
});

describe('Phase 2 image-based triage validation, fallback, and safety gating', () => {
  const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  const PDF_BYTES = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]);

  it('rejects oversized, empty, non-image, and extension-spoofed uploads', () => {
    expect(validateTriageImage({ name: 'empty.png', size: 0, bytes: new Uint8Array() }).ok).toBe(false);
    expect(validateTriageImage({ name: 'huge.png', size: 6 * 1024 * 1024, bytes: PNG_BYTES }).ok).toBe(false);
    expect(validateTriageImage({ name: 'doc.pdf', size: PDF_BYTES.length, bytes: PDF_BYTES }).ok).toBe(false);
    expect(validateTriageImage({ name: 'spoof.jpg', size: PNG_BYTES.length, bytes: PNG_BYTES }).ok).toBe(false);
    expect(validateTriageImage({ name: 'freezer.png', size: PNG_BYTES.length, bytes: PNG_BYTES })).toMatchObject({
      ok: true,
      mime: 'image/png',
    });
  });

  it('fails closed with explicit fallback notice when Vision AI is unconfigured and caps critical/safety suggestions for human review', async () => {
    const analysis = await analyzeIssueImage({
      bytes: PNG_BYTES,
      mime: 'image/png',
      fileName: 'spill.png',
      notes: 'Electrical spark near freezer and slippery floor spill — customer safety hazard',
      autoAssignLowRisk: true,
      env: {},
      existingIncidents: [
        {
          id: 'inc-old-1',
          title: 'Freezer water leak',
          category: 'refrigeration',
          status: 'resolved',
          priority: 'P2',
          first_detected_at: '2026-12-01T10:00:00Z',
          resolved_at: '2026-12-02T10:00:00Z',
        },
      ],
    });

    expect(analysis.visionConfigured).toBe(false);
    expect(analysis.usedFallback).toBe(true);
    expect(analysis.notice).toContain('not configured');
    expect(analysis.requiresHumanReview).toBe(true);
    // Must cap automated priority at P2 (never auto-create Urgent P1 or auto-assign safety hazards)
    expect(analysis.priority).not.toBe('P1');
    expect(analysis.eligibleForAutoAssign).toBe(false);
    expect(analysis.observableDetails.join(' ')).not.toMatch(/visual detections available/i);
  });
});

describe('Phase 2 multi-laptop RealtimeHub status, tables, and deduplication', () => {
  beforeEach(() => {
    tableListeners.length = 0;
  });

  it('subscribes to closed-loop + operational tables, reports truthful live/offline states, and deduplicates notifications', () => {
    const onLiveNotice = vi.fn();
    const onStatusChange = vi.fn();

    render(
      <RealtimeHub
        userId="00000000-0000-0000-0000-0000000000a1"
        userRole="manager"
        stores={[]}
        initialApprovals={[]}
        onLiveNotice={onLiveNotice}
        onStatusChange={onStatusChange}
        paused={false}
      />,
    );

    const tables = new Set(tableListeners.map((l) => l.table));
    expect(tables.has('notifications')).toBe(true);
    expect(tables.has('incidents')).toBe(true);
    expect(tables.has('actions')).toBe(true);
    expect(tables.has('incident_events')).toBe(true);
    expect(tables.has('recurrence_links')).toBe(true);
    expect(tables.has('incident_effectiveness')).toBe(true);
    expect(tables.has('action_recommendations')).toBe(true);
    expect(tables.has('registration_requests')).toBe(true);

    // Status reached live after SUBSCRIBED on both channels
    expect(onStatusChange.mock.calls.some(([s]) => s.status === 'live')).toBe(true);

    // Duplicate notification delivery does not notify twice
    const personalListener = tableListeners.find(
      (l) => l.table === 'notifications' && l.filter === 'user_id=eq.00000000-0000-0000-0000-0000000000a1',
    );
    expect(personalListener).toBeDefined();
    act(() => {
      personalListener!.cb({
        new: {
          id: 'notif-dup-1',
          user_id: '00000000-0000-0000-0000-0000000000a1',
          type: 'recurrence_detected',
          title: 'Recurrence warning',
          incident_id: 'inc-1',
        },
      });
      personalListener!.cb({
        new: {
          id: 'notif-dup-1',
          user_id: '00000000-0000-0000-0000-0000000000a1',
          type: 'recurrence_detected',
          title: 'Recurrence warning',
          incident_id: 'inc-1',
        },
      });
    });
    expect(onLiveNotice).toHaveBeenCalledTimes(1);
    expect(NOTICE_LABEL.recurrence_detected).toBe('Happening again');

    // Offline event flips status immediately without faking live
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });
    expect(onStatusChange.mock.calls.at(-1)?.[0]?.status).toBe('offline');
  });

  it('reconciles new notifications immediately on rivet:sync-notifications without waiting for WebSocket reload', async () => {
    const onSyncNotices = vi.fn();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        notifications: [
          {
            id: 'notif-fast-1',
            title: 'Customer QR report received',
            body: 'BLR-01',
            type: 'critical_incident',
            incident_id: 'inc-fast-1',
            created_at: new Date().toISOString(),
            read: false,
            acknowledged: false,
            emergency: true,
            action_required: 'Review immediately',
          },
        ],
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(
      <RealtimeHub
        userId="00000000-0000-0000-0000-0000000000a1"
        userRole="admin"
        stores={[]}
        initialApprovals={[]}
        onLiveNotice={vi.fn()}
        onSyncNotices={onSyncNotices}
        paused={false}
      />,
    );

    await act(async () => {
      window.dispatchEvent(new CustomEvent('rivet:sync-notifications'));
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/notifications', expect.objectContaining({ method: 'GET' }));
    expect(onSyncNotices).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
