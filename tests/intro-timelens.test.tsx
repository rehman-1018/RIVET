// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { EntryIntroHost, INTRO_SESSION_KEY } from '@/components/EntryIntroHost';
import { RivetIntro } from '@/components/RivetIntro';
import { TimeLensPlayer, classifyEventSemantic, type ReplayIncident } from '@/components/TimeLensPlayer';
import { AUDIO_MUTED_KEY, AUDIO_VOL_KEY, RivetIntroSoundtrack } from '@/lib/intro-audio';

vi.mock('next/navigation', () => ({
  usePathname: () => '/replay',
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const SAMPLE_INCIDENTS: ReplayIncident[] = [
  {
    id: '11111111-1111-4111-8111-111111111111',
    title: 'Cold storage temperature drift in dairy aisle',
    store_name: 'Demo Mart Chennai 3',
    store_code: 'CHN-03',
    region: 'South',
    category: 'refrigeration',
    department: 'Store Operations',
    severity: 'critical',
    priority: 'P1',
    status: 'investigating',
    observed_count: 7,
    first_detected_at: '2026-11-10T08:00:00Z',
    last_observed_at: '2026-11-14T10:00:00Z',
    is_signal: true,
    signal_detected_at: '2026-11-11T09:30:00Z',
    detection_lead_hours: 18,
    resolved_at: '2026-11-14T10:00:00Z',
  },
  {
    id: '22222222-2222-4222-8222-222222222222',
    title: 'UPI terminal timeouts at express lane',
    store_name: 'Demo Mart Indiranagar',
    store_code: 'BLR-02',
    region: 'South',
    category: 'billing_payment',
    department: 'Digital',
    severity: 'high',
    priority: 'P2',
    status: 'acknowledged',
    observed_count: 4,
    first_detected_at: '2026-11-12T11:00:00Z',
    last_observed_at: '2026-11-13T14:00:00Z',
    is_signal: false,
    signal_detected_at: null,
    detection_lead_hours: null,
    resolved_at: null,
  },
];

describe('EntryIntroHost root entry & tab-session persistence', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    vi.useFakeTimers();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    delete document.documentElement.dataset.introPending;
  });

  it('plays once per fresh tab session, skips on refresh/navigation even if localStorage exists, and replays in a new tab or via Replay event', () => {
    // Even if legacy localStorage flag exists, a fresh tab (empty sessionStorage) still plays the intro
    localStorage.setItem('rivet.intro.done', '1');
    document.documentElement.dataset.introPending = '1';

    const first = render(<EntryIntroHost />);
    expect(document.documentElement.dataset.introPending).toBeUndefined();
    expect(screen.getByTestId('rivet-intro')).toBeInTheDocument();

    // Skip Intro lands on the sign-in experience immediately
    fireEvent.click(screen.getByTestId('skip-intro'));
    expect(screen.queryByTestId('rivet-intro')).not.toBeInTheDocument();
    expect(sessionStorage.getItem(INTRO_SESSION_KEY)).toBe('1');
    first.unmount();

    // Same-tab reload/route navigation does NOT create an intro loop
    const refresh = render(<EntryIntroHost />);
    expect(screen.queryByTestId('rivet-intro')).not.toBeInTheDocument();

    // Replay event reopens intro anytime
    act(() => {
      window.dispatchEvent(new CustomEvent('rivet:replay-intro'));
    });
    expect(screen.getByTestId('rivet-intro')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('rivet-intro')).not.toBeInTheDocument();
    refresh.unmount();

    // New browser tab (empty sessionStorage) plays the intro again
    sessionStorage.clear();
    render(<EntryIntroHost />);
    expect(screen.getByTestId('rivet-intro')).toBeInTheDocument();
  });
});

describe('TimeLensPlayer circular intelligence experience', () => {
  let rafSpy: ReturnType<typeof vi.spyOn>;
  let cafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 42);
    cafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: false,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rafSpy.mockRestore();
    cafSpy.mockRestore();
  });

  it('renders circular orbital nodes from real incident data, updates details on click/hover, steps Prev/Next, and cleans up rAF on unmount', () => {
    const { unmount } = render(
      <TimeLensPlayer
        incidents={SAMPLE_INCIDENTS}
        earliest="2026-11-10"
        latest="2026-11-14"
        initial="2026-11-14"
        categoryLabels={{ refrigeration: 'Refrigeration', billing_payment: 'Billing & Payment' }}
        evidenceByIncident={{
          '11111111-1111-4111-8111-111111111111': [
            {
              id: 'ev-1',
              kind: 'after_photo',
              file_name: 'chiller-fix.png',
              description: 'Compressor stabilized at 3C',
              status: 'approved',
              created_at: '2026-11-14T09:50:00Z',
            },
          ],
        }}
        actionsByIncident={{
          '22222222-2222-4222-8222-222222222222': [
            {
              id: 'act-1',
              title: 'Reset POS gateway switch',
              status: 'in_progress',
              priority: 'high',
              due_date: '2026-11-15',
            },
          ],
        }}
        historyByIncident={{
          '11111111-1111-4111-8111-111111111111': [
            {
              id: 'h-1',
              event_type: 'signal_detected',
              description: 'Anomaly z-score crossed threshold',
              created_at: '2026-11-11T09:30:00Z',
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('timelens-orbital-stage')).toBeInTheDocument();
    const nodes = screen.getAllByTestId('timelens-node');
    expect(nodes).toHaveLength(4); // CHN-03 detected, signal, resolved + BLR-02 detected

    // Hover node shows preview tooltip
    const blrNode = nodes.find((n) => n.getAttribute('aria-label')?.includes('BLR-02'))!;
    fireEvent.mouseEnter(blrNode);
    expect(screen.getByTestId('timelens-hover-preview')).toHaveTextContent('UPI terminal timeouts at express lane');

    // Click BLR-02 node immediately updates detail panel with actions & open link
    fireEvent.click(blrNode);
    const panel = screen.getByTestId('timelens-detail-panel');
    expect(panel).toHaveTextContent('UPI terminal timeouts at express lane');
    expect(panel).toHaveTextContent('Reset POS gateway switch');

    // Prev button steps to previous event node (CHN-03 signal with evidence + audit history)
    fireEvent.click(screen.getByRole('button', { name: 'Previous event' }));
    expect(panel).toHaveTextContent('Cold storage temperature drift in dairy aisle');
    expect(panel).toHaveTextContent('chiller-fix.png');
    expect(panel).toHaveTextContent('Anomaly z-score crossed threshold');

    // Store filter narrows visible nodes cleanly, and unmatched severity displays empty state + reset
    fireEvent.change(screen.getByLabelText('Store'), { target: { value: 'BLR-02' } });
    expect(screen.getAllByTestId('timelens-node')).toHaveLength(1);

    fireEvent.change(screen.getByLabelText('Severity'), { target: { value: 'low' } });
    expect(screen.getByText(/Nothing to replay yet/i)).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^Reset$/i })[0]);
    expect(screen.getAllByTestId('timelens-node')).toHaveLength(4);

    // Step back 2 days, start playback, advance 1 day, then pause mid-timeline cleanly
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }));
    fireEvent.click(screen.getByRole('button', { name: 'Prev' }));
    fireEvent.click(screen.getByTestId('timelens-play'));
    expect(screen.getByTestId('timelens-play')).toHaveAttribute('aria-pressed', 'true');
    act(() => vi.advanceTimersByTime(950));
    expect(screen.getByTestId('timelens-play')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('timelens-play'));
    expect(screen.getByTestId('timelens-play')).toHaveAttribute('aria-pressed', 'false');

    unmount();
    expect(cafSpy).toHaveBeenCalledWith(42);
  });

  it('respects prefers-reduced-motion by disabling continuous rAF beam loop while keeping interactions active', () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((q: string) => ({
        matches: q.includes('prefers-reduced-motion'),
        media: q,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });

    rafSpy.mockClear();
    render(
      <TimeLensPlayer
        incidents={SAMPLE_INCIDENTS}
        earliest="2026-11-10"
        latest="2026-11-14"
        initial="2026-11-14"
      />,
    );

    expect(rafSpy).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('timelens-node')).toHaveLength(4);
  });

  it('keeps Time Lens hover preview out of document flow without layout shift and switches smoothly between nodes', () => {
    render(
      <TimeLensPlayer
        incidents={SAMPLE_INCIDENTS}
        earliest="2026-11-10"
        latest="2026-11-14"
        initial="2026-11-14"
      />,
    );

    const nodes = screen.getAllByTestId('timelens-node');
    const stage = screen.getByTestId('timelens-orbital-stage');
    expect(stage).toHaveClass('bg-[#070D19]');

    // Verify Time Lens 4-color legend and strict separation between priority and completion status
    const legend = screen.getByTestId('timelens-semantic-legend');
    expect(legend).toHaveTextContent(/Critical/i);
    expect(legend).toHaveTextContent(/Attention required/i);
    expect(legend).toHaveTextContent(/Completed/i);
    expect(legend).toHaveTextContent(/Active tracking/i);
    // Node 0: initial detection (Nov 10) of CHN-03 incident resolved on Nov 14 -> Green completed
    expect(nodes[0]).toHaveAttribute('data-semantic', 'completed');
    // Node 1: signal tracking event (Nov 11) -> Blue active tracking
    expect(nodes[1]).toHaveAttribute('data-semantic', 'tracking');
    // Node 2: open P2/high incident (Nov 12) -> Red critical
    expect(nodes[2]).toHaveAttribute('data-semantic', 'critical');
    // Node 3: resolution closure event (Nov 14) -> Green completed regardless of P1
    expect(nodes[3]).toHaveAttribute('data-semantic', 'completed');

    // Visual circles/text inside nodes must have pointer-events-none so hover geometry never loops
    const dot = nodes[0].querySelectorAll('circle')[1];
    expect(dot).toHaveClass('pointer-events-none');

    fireEvent.mouseEnter(nodes[0]);
    const preview = screen.getByTestId('timelens-hover-preview');
    expect(preview.parentElement).toHaveClass('pointer-events-none', 'absolute');

    fireEvent.mouseEnter(nodes[1]);
    expect(screen.getByTestId('timelens-hover-preview')).toBeInTheDocument();

    fireEvent.mouseLeave(nodes[1]);
    expect(screen.queryByTestId('timelens-hover-preview')).not.toBeInTheDocument();
  });

  it('strictly separates incident priority from completion status across Red, Yellow, Green, and Blue', () => {
    const base = {
      status: 'open',
      resolvedAt: null,
    };
    expect(
      classifyEventSemantic({ ...base, kind: 'detected', severity: 'low', priority: 'P4' }, '2026-11-14'),
    ).toBe('attention');
    expect(
      classifyEventSemantic(
        { kind: 'detected', severity: 'critical', priority: 'P1', status: 'resolved', resolvedAt: '2026-11-12T10:00:00Z' },
        '2026-11-14',
      ),
    ).toBe('completed');
    expect(
      classifyEventSemantic(
        { kind: 'detected', severity: 'critical', priority: 'P1', status: 'resolved', resolvedAt: '2026-11-16T10:00:00Z' },
        '2026-11-14',
      ),
    ).toBe('critical');
    expect(
      classifyEventSemantic({ ...base, kind: 'signal', severity: 'medium', priority: 'P3' }, '2026-11-14'),
    ).toBe('tracking');
  });
});

function stubCanvas2d() {
  const grad = { addColorStop: vi.fn() };
  const ctx: any = new Proxy({}, { get: (_t, k) => (k === 'createLinearGradient' || k === 'createRadialGradient' ? () => grad : k === 'measureText' ? () => ({ width: 10 }) : k === 'canvas' ? {} : () => {}), set: () => true });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
}

describe('RivetIntro original ambient soundtrack & autoplay handling', () => {
  const origAudioCtx = (window as any).AudioContext;

  afterEach(() => {
    (window as any).AudioContext = origAudioCtx;
    localStorage.clear();
  });

  function makeMockAudioCtx(initialState: 'running' | 'suspended', resumeTo: 'running' | 'suspended') {
    const closeSpy = vi.fn(async () => {});
    const resumeSpy = vi.fn(async function (this: any) {
      this.state = resumeTo;
    });
    const fakeParam = () => ({
      value: 0,
      setValueAtTime: vi.fn(),
      linearRampToValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
      cancelScheduledValues: vi.fn(),
      setTargetAtTime: vi.fn(),
    });
    class MockAudioContext {
      state = initialState;
      currentTime = 1;
      destination = {};
      close = closeSpy;
      resume = resumeSpy;
      createBiquadFilter = () => ({ type: 'lowpass', frequency: fakeParam(), Q: fakeParam(), connect: vi.fn() });
      createGain = () => ({ gain: fakeParam(), connect: vi.fn(), disconnect: vi.fn() });
      createOscillator = () => ({ type: 'sine', frequency: fakeParam(), connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null });
    }
    return { MockAudioContext, closeSpy, resumeSpy };
  }

  it('plays ambient synth layers when autoplay succeeds, persists mute/volume, and fades out cleanly', async () => {
    const { MockAudioContext, closeSpy } = makeMockAudioCtx('running', 'running');
    (window as any).AudioContext = MockAudioContext;

    const statusCalls: string[] = [];
    const track = new RivetIntroSoundtrack({ muted: false, volume: 0.5 }, (s) => statusCalls.push(s));
    const st = await track.start(0);
    expect(st).toBe('playing');
    expect(statusCalls).toContain('playing');

    track.triggerScene(2);
    track.playEnterConfirmation();
    track.setVolume(0.75);
    expect(localStorage.getItem(AUDIO_VOL_KEY)).toBe('0.75');

    track.setMuted(true);
    expect(localStorage.getItem(AUDIO_MUTED_KEY)).toBe('1');
    expect(statusCalls).toContain('muted');

    vi.useFakeTimers();
    track.fadeOutAndDestroy(360);
    act(() => vi.advanceTimersByTime(400));
    vi.useRealTimers();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('runs minimal Skip-only intro header without stage pills or audio mute/volume controls', async () => {
    const { MockAudioContext } = makeMockAudioCtx('suspended', 'running');
    (window as any).AudioContext = MockAudioContext;
    stubCanvas2d();

    render(<RivetIntro onComplete={vi.fn()} />);
    expect(screen.getByTestId('skip-intro')).toBeInTheDocument();
    expect(screen.queryByTestId('intro-mute')).toBeNull();
    expect(screen.queryByTestId('intro-volume')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Introduction stages' })).toBeNull();
  });
});
