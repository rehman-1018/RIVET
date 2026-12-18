// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useState } from 'react';
import { OnboardingTour } from '@/components/OnboardingTour';
import { CommandPalette } from '@/components/CommandPalette';
import { ApprovalModal } from '@/components/ApprovalModal';
import { EmergencyAlert } from '@/components/EmergencyAlert';
import { Shell } from '@/components/Shell';
import { RivetIntro } from '@/components/RivetIntro';
import { HelpTip } from '@/components/HelpTip';
import { ActionForm } from '@/components/ActionForm';
import { NotificationBell, type Notice } from '@/components/NotificationBell';
import { TimeLensPlayer } from '@/components/TimeLensPlayer';
import { buildCircularTimeline, findAdjacentRingNode } from '@/lib/replay';
import type { IncidentRow } from '@/lib/dashboard';
import { markNotificationsReadAction, acknowledgeNotificationAction } from '@/app/notification-actions';

const mockPush = vi.fn();
const mockRefresh = vi.fn();

const mockAuthGetUser = vi.fn();
const mockUpsert = vi.fn();
const mockAuthorize = vi.fn();
const mockAckNotification = vi.fn();
const mockRevalidatePath = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => '/dashboard',
  useRouter: () => ({ push: mockPush, refresh: mockRefresh }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('next/cache', () => ({
  revalidatePath: (...args: unknown[]) => mockRevalidatePath(...args),
}));

vi.mock('@/lib/supabase/server', () => ({
  serverClient: vi.fn(async () => ({
    auth: { getUser: mockAuthGetUser },
    from: (table: string) => {
      if (table === 'notification_reads') {
        return { upsert: mockUpsert };
      }
      return {};
    },
  })),
}));

vi.mock('@/lib/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/permissions')>();
  return {
    ...actual,
    authorize: (...args: unknown[]) => mockAuthorize(...args),
  };
});

vi.mock('@/lib/ops', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ops')>();
  return {
    ...actual,
    acknowledgeNotification: (...args: unknown[]) => mockAckNotification(...args),
  };
});

vi.mock('@/app/actions', () => ({
  logout: vi.fn(),
  login: vi.fn(),
  markNotificationsRead: vi.fn(),
}));

vi.mock('@/app/ops-actions', () => ({
  acknowledgeAlertAction: vi.fn(async () => ({ ok: true })),
  assignIncidentFromAlertAction: vi.fn(async () => ({ ok: true })),
  reviewRegistrationAction: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/components/RealtimeHub', () => ({
  RealtimeHub: () => null,
  useRealtime: () => ({ status: 'connected' }),
  RealtimeBadge: () => <span data-testid="rt-badge">Live</span>,
}));

function makeIncident(overrides: Partial<IncidentRow> & { id: string }): IncidentRow {
  return {
    title: 'Sample incident',
    category: 'refrigeration',
    severity: 'high',
    status: 'open',
    region: 'South',
    department: 'Store Operations',
    store_id: 'store-1',
    store_code: 'CHN-01',
    store_name: 'Demo Mart Chennai',
    first_detected_at: '2026-11-10T00:00:00Z',
    last_observed_at: '2026-11-12T00:00:00Z',
    observed_count: 3,
    baseline_count: 1,
    anomaly_score: 0.75,
    corroboration_score: 0.8,
    is_signal: false,
    signal_detected_at: null,
    detection_lead_hours: null,
    priority_score: 70,
    resolved_at: null,
    assigned_to: null,
    summary: null,
    priority: 'P2',
    system_priority: 'P2',
    priority_reason: null,
    priority_overridden: false,
    verification_status: 'unverified',
    ...overrides,
  };
}

function makeNotice(overrides: Partial<Notice> & { id: string }): Notice {
  return {
    title: 'Alert',
    body: 'Body text',
    type: 'sla_breach',
    incident_id: 'inc-1',
    created_at: '2026-11-14T10:00:00Z',
    read: false,
    acknowledged: false,
    emergency: false,
    action_required: null,
    ...overrides,
  };
}

describe('Stage A17-3 Modal & Drawer Accessibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('OnboardingTour traps focus with Tab/Shift+Tab, pulls stray focus inside, and restores focus on Escape', () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <button type="button" data-testid="tour-trigger" onClick={() => setOpen(true)}>
            Launch tour
          </button>
          <button type="button" data-testid="outside-btn">
            Outside
          </button>
          {open && <OnboardingTour onClose={() => setOpen(false)} />}
        </div>
      );
    }

    render(<Harness />);
    const trigger = screen.getByTestId('tour-trigger');
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);

    const focusables = dialog.querySelectorAll<HTMLElement>(
      'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])',
    );
    const first = focusables[0]!;
    const last = focusables[focusables.length - 1]!;
    first.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    const outside = screen.getByTestId('outside-btn');
    fireEvent.focusIn(outside);
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('CommandPalette opens with dialog semantics, closes on Escape, and restores focus to trigger', () => {
    render(
      <CommandPalette
        stores={[{ store_code: 'CHN-01', store_name: 'Demo Mart Chennai One', region: 'South' }]}
        userRole="analyst"
      />,
    );
    const trigger = screen.getByTestId('command-palette-trigger');
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('ApprovalModal traps focus and minimises on Escape while restoring focus', () => {
    render(
      <div>
        <button type="button" data-testid="pre-focus">
          Before
        </button>
        <ApprovalModal
          requests={[
            {
              id: 'req-1',
              user_id: 'u1',
              email: 'maya@example.com',
              full_name: 'Maya Patel',
              requested_role: 'analyst',
              city: 'Chennai',
              requested_region: null,
              requested_store_id: null,
              reason: 'Need ops access',
              status: 'pending',
              created_at: '2026-11-12T00:00:00Z',
            },
          ]}
          isAdmin
          stores={[{ store_code: 'CHN-01', store_name: 'Chennai One', region: 'South' }]}
          onHandled={vi.fn()}
        />
      </div>,
    );

    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/Maya Patel/)).toBeInTheDocument();
  });

  it('EmergencyAlert uses alertdialog, minimises on Escape, and restores focus', () => {
    render(
      <EmergencyAlert
        alerts={[
          makeNotice({
            id: 'notif-1',
            title: 'Freezer Compressor Offline',
            body: 'Temperature rising above -5C',
            emergency: true,
          }),
        ]}
        canAssign
      />,
    );

    const alertDialog = screen.getByRole('alertdialog');
    expect(alertDialog).toHaveAttribute('aria-modal', 'true');
    expect(alertDialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByTestId('emergency-banner')).toBeInTheDocument();
  });

  it('Shell mobile drawer opens as an accessible dialog, traps focus, closes on Escape, and restores focus to Open menu', () => {
    sessionStorage.setItem('rivet.intro.session', '1');
    render(
      <Shell
        stores={[{ store_code: 'CHN-01', store_name: 'Demo Mart Chennai', region: 'South' }]}
        notices={[]}
        pendingApprovals={[]}
        user={{ id: 'u1', name: 'Admin User', role: 'admin', storeId: null }}
      >
        <div>Workspace body</div>
      </Shell>,
    );

    const openMenuBtn = screen.getByRole('button', { name: 'Open menu' });
    expect(openMenuBtn).toHaveAttribute('aria-expanded', 'false');
    openMenuBtn.focus();
    fireEvent.click(openMenuBtn);

    const drawer = screen.getByTestId('mobile-nav-drawer');
    expect(drawer).toHaveAttribute('role', 'dialog');
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(openMenuBtn).toHaveAttribute('aria-expanded', 'true');
    expect(drawer.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('mobile-nav-drawer')).toBeNull();
    expect(document.activeElement).toBe(openMenuBtn);
  });

  it('RivetIntro traps focus inside the intro dialog and triggers completion on Escape', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    render(
      <div>
        <button type="button" data-testid="behind-intro">
          Behind
        </button>
        <RivetIntro onComplete={onComplete} />
      </div>,
    );

    const intro = screen.getByTestId('rivet-intro');
    expect(intro).toHaveAttribute('role', 'dialog');
    expect(intro).toHaveAttribute('aria-modal', 'true');
    expect(intro.contains(document.activeElement)).toBe(true);

    fireEvent.focusIn(screen.getByTestId('behind-intro'));
    expect(intro.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(onComplete).toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe('Stage A17-3 HelpTip Accessibility & Viewport Positioning', () => {
  const origInnerWidth = window.innerWidth;

  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: origInnerWidth, configurable: true });
    vi.restoreAllMocks();
  });

  it('closes on Escape (restoring focus) and outside pointerdown, and flips to right-0 near right edge', () => {
    Object.defineProperty(window, 'innerWidth', { value: 360, configurable: true });

    render(
      <div>
        <HelpTip label="Metric help" text="Explains how recurring incidents are ranked." />
        <button type="button" data-testid="outside">
          Outside
        </button>
      </div>,
    );

    const trigger = screen.getByRole('button', { name: 'Metric help' });
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      x: 240,
      y: 20,
      top: 20,
      left: 240,
      right: 320,
      bottom: 44,
      width: 80,
      height: 24,
      toJSON: () => ({}),
    } as DOMRect);

    trigger.focus();
    fireEvent.click(trigger);

    const note = screen.getByRole('note');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    expect(note.className).toContain('right-0');
    expect(note.className).toContain('w-[min(18rem,calc(100vw-2rem))]');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('note')).toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    expect(screen.getByRole('note')).toBeInTheDocument();
    fireEvent.pointerDown(screen.getByTestId('outside'));
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('Stage A17-3 Time Lens Geometry, Keyboard Ring Navigation & Disclosure Counts', () => {
  it('aligns chronological midpoint ratio=0.5 cleanly to angleDeg=90 (bottom MIDPOINT axis)', () => {
    const earliest = '2026-11-10';
    const asof = '2026-11-20';
    const minTs = Date.parse(`${earliest}T00:00:00.000Z`);
    const maxTs = Date.parse(`${asof}T23:59:59.999Z`);
    const atRatio = (r: number) => new Date(Math.round(minTs + (maxTs - minTs) * r)).toISOString();

    const earliestInc = makeIncident({ id: 'n-start', first_detected_at: atRatio(0), priority: 'P1' });
    const q2Inc = makeIncident({ id: 'n-q2', first_detected_at: atRatio(0.25), priority: 'P3' });
    const midInc = makeIncident({ id: 'n-mid', first_detected_at: atRatio(0.5), priority: 'P2' });
    const q4Inc = makeIncident({ id: 'n-q4', first_detected_at: atRatio(0.75), priority: 'P4' });

    const spread = buildCircularTimeline([earliestInc, q2Inc, midInc, q4Inc], asof, earliest);
    const midOut = spread.nodes.find((n) => n.incidentId === 'n-mid')!;
    const q2Out = spread.nodes.find((n) => n.incidentId === 'n-q2')!;
    const q4Out = spread.nodes.find((n) => n.incidentId === 'n-q4')!;

    expect(midOut.angleDeg).toBeCloseTo(90, 2);
    expect(midOut.x).toBeCloseTo(280, 1);
    expect(q2Out.angleDeg).toBeCloseTo(0, 2);
    expect(q4Out.angleDeg).toBeCloseTo(180, 2);
  });

  it('findAdjacentRingNode moves cleanly between outer, mid, and inner orbital rings', () => {
    const inc = makeIncident({
      id: 'ring-1',
      priority: 'P1',
      severity: 'critical',
      first_detected_at: '2026-11-12T00:00:00Z',
      is_signal: true,
      signal_detected_at: '2026-11-14T00:00:00Z',
      resolved_at: '2026-11-16T00:00:00Z',
    });

    const timeline = buildCircularTimeline([inc], '2026-11-20', '2026-11-10');
    const outerNode = timeline.nodes.find((n) => n.ring === 'outer')!;
    const nextInward = findAdjacentRingNode(timeline.nodes, outerNode, 'inward');
    expect(nextInward?.ring).toBe('mid');

    const innerFromMid = findAdjacentRingNode(timeline.nodes, nextInward!, 'inward');
    expect(innerFromMid?.ring).toBe('inner');

    const backOutward = findAdjacentRingNode(timeline.nodes, innerFromMid!, 'outward');
    expect(backOutward?.ring).toBe('mid');
  });

  it('TimeLensPlayer supports ArrowDown/ArrowUp ring switching and Showing X of Y toggles', () => {
    const id1 = '11111111-1111-4111-8111-111111111111';
    const incidents = [
      makeIncident({
        id: id1,
        title: 'Lifecycle Chain Incident',
        priority: 'P1',
        severity: 'critical',
        first_detected_at: '2026-11-12T00:00:00Z',
        is_signal: true,
        signal_detected_at: '2026-11-14T00:00:00Z',
        resolved_at: '2026-11-16T00:00:00Z',
      }),
    ];

    const evidenceItems = Array.from({ length: 5 }, (_, idx) => ({
      id: `ev-${idx}`,
      kind: 'photo',
      file_name: `pos-log-${idx + 1}.jpg`,
      description: `Evidence summary ${idx + 1}`,
      status: 'verified',
      created_at: `2026-11-12T0${idx}:00:00Z`,
    }));

    const actionItems = Array.from({ length: 4 }, (_, idx) => ({
      id: `act-${idx}`,
      title: `Action item ${idx + 1}`,
      status: 'open',
      priority: 'P1',
      due_date: null,
    }));

    const historyItems = Array.from({ length: 7 }, (_, idx) => ({
      id: `hist-${idx}`,
      event_type: 'status_change',
      description: `History entry ${idx + 1}`,
      created_at: `2026-11-12T0${idx}:00:00Z`,
    }));

    render(
      <TimeLensPlayer
        incidents={incidents}
        earliest="2026-11-10"
        latest="2026-11-20"
        initial="2026-11-20"
        evidenceByIncident={{ [id1]: evidenceItems }}
        actionsByIncident={{ [id1]: actionItems }}
        historyByIncident={{ [id1]: historyItems }}
      />,
    );

    expect(screen.getByTestId('timelens-selected-preview')).toBeInTheDocument();

    expect(screen.getByTestId('timelens-evidence-count')).toHaveTextContent('3 / 5');
    fireEvent.click(screen.getByRole('button', { name: 'View all (5)' }));
    expect(screen.getByTestId('timelens-evidence-count')).toHaveTextContent('5 / 5');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByTestId('timelens-evidence-count')).toHaveTextContent('3 / 5');

    expect(screen.getByTestId('timelens-actions-count')).toHaveTextContent('3 / 4');
    expect(screen.getByTestId('timelens-history-count')).toHaveTextContent('5 / 7');

    const outerNodeEl = screen
      .getAllByTestId('timelens-node')
      .find((el) => el.getAttribute('data-ring') === 'outer')!;
    const midNodeEl = screen
      .getAllByTestId('timelens-node')
      .find((el) => el.getAttribute('data-ring') === 'mid')!;

    outerNodeEl.focus();
    fireEvent.keyDown(outerNodeEl, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(midNodeEl);
  });
});

describe('Stage A17-3 Notification Actions & Accessible ActionForm States', () => {
  beforeEach(() => {
    mockAuthGetUser.mockReset();
    mockUpsert.mockReset();
    mockAuthorize.mockReset();
    mockAckNotification.mockReset();
    mockRevalidatePath.mockReset();
  });

  it('markNotificationsReadAction & acknowledgeNotificationAction handle auth, validation, and RPC results safely', async () => {
    const emptyRes = await markNotificationsReadAction({}, new FormData());
    expect(emptyRes).toEqual({ error: 'No valid notifications selected to mark as read.' });

    const validFd = new FormData();
    validFd.append('id', '11111111-1111-4111-8111-111111111111');
    mockAuthGetUser.mockResolvedValueOnce({ data: { user: null } });
    const unauth = await markNotificationsReadAction({}, validFd);
    expect(unauth).toEqual({ error: 'You are not signed in.' });

    mockAuthGetUser.mockResolvedValueOnce({ data: { user: { id: 'u1' } } });
    mockUpsert.mockResolvedValueOnce({ error: null });
    const readRes = await markNotificationsReadAction({}, validFd);
    expect(readRes).toEqual({ ok: true, message: 'Marked 1 notification as read.' });
    expect(mockRevalidatePath).toHaveBeenCalledWith('/notifications');

    mockAuthorize.mockResolvedValueOnce({ ok: false, error: 'Insufficient permissions.' });
    const denied = await acknowledgeNotificationAction({}, new FormData());
    expect(denied).toEqual({ error: 'Insufficient permissions.' });

    const ackFd = new FormData();
    ackFd.set('notificationId', '22222222-2222-4222-8222-222222222222');
    mockAuthorize.mockResolvedValueOnce({ ok: true, user: { id: 'u1', role: 'analyst' } });
    mockAckNotification.mockResolvedValueOnce({ ok: true });
    const ackRes = await acknowledgeNotificationAction({}, ackFd);
    expect(ackRes).toEqual({ ok: true, message: 'Alert acknowledged.' });
    expect(mockAckNotification).toHaveBeenCalledWith(expect.anything(), {
      notificationId: '22222222-2222-4222-8222-222222222222',
    });
  });

  it('ActionForm announces pending, error alert, and status message accessibly', async () => {
    let resolveFn!: (v: { ok?: boolean; error?: string; message?: string }) => void;
    const action = vi.fn(
      () =>
        new Promise<{ ok?: boolean; error?: string; message?: string }>((r) => {
          resolveFn = r;
        }),
    );

    render(
      <ActionForm action={action} label="Acknowledge">
        <input type="hidden" name="notificationId" value="1" />
      </ActionForm>,
    );
    const btn = screen.getByRole('button', { name: 'Acknowledge' });
    fireEvent.click(btn);

    expect(screen.getByRole('button', { name: 'Saving…' })).toBeDisabled();
    await act(async () => {
      resolveFn({ error: 'Failed to update alert' });
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to update alert');
  });

  it('NotificationBell opens with aria-controls / aria-expanded and uses ActionForm for marking read', () => {
    render(
      <NotificationBell
        items={[
          makeNotice({
            id: '11111111-1111-4111-8111-111111111111',
            type: 'sla_breach',
            title: 'SLA Warning',
            body: 'Due soon',
          }),
        ]}
      />,
    );

    const bell = screen.getByRole('button', { name: 'Notifications, 1 unread' });
    expect(bell).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(bell);
    expect(bell).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Mark all read' })).toBeInTheDocument();
  });
});
