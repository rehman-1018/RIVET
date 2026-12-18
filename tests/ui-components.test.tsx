// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { OnboardingTour } from '@/components/OnboardingTour';
import { Shell } from '@/components/Shell';
import { Sidebar } from '@/components/Sidebar';
import { ThemeToggle } from '@/components/ThemeToggle';
import { CommandPalette } from '@/components/CommandPalette';
import { ActionForm } from '@/components/ActionForm';
import { RadarWorkspace } from '@/components/RadarWorkspace';
import { ScoutComposer, ScoutThinkingIndicator } from '@/components/ScoutClient';
import { MlTry } from '@/components/MlTry';
import { IngestionClient } from '@/components/IngestionClient';
import { StatusPill, VerificationPill } from '@/components/ui';
import { EN_CATALOG } from '@/lib/i18n/en';

let mockPath = '/dashboard';
const mockPush = vi.fn();
vi.mock('next/navigation', () => ({
  usePathname: () => mockPath,
  useRouter: () => ({ push: mockPush, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/app/actions', () => ({
  logout: vi.fn(),
  login: vi.fn(),
  markNotificationsRead: vi.fn(),
}));
vi.mock('@/app/ops-actions', () => ({
  acknowledgeAlertAction: vi.fn(),
  previewCsvAction: vi.fn(async () => ({ ok: false, errors: ['Mocked'] })),
  commitCsvAction: vi.fn(async () => ({ ok: false, errors: ['Mocked'] })),
}));
vi.mock('@/app/scout-actions', () => ({
  askScout: vi.fn(async () => ({ ok: false, error: 'Mocked' })),
}));
vi.mock('@/app/ml-actions', () => ({
  tryClassifier: vi.fn(async () => ({
    ok: true,
    rules: { label: 'Refrigeration' },
    model: [{ label: 'Refrigeration', probability: 0.9 }],
  })),
}));

describe('OnboardingTour 7-step product walkthrough', () => {
  it('steps through all 7 onboarding cards and closes cleanly', () => {
    const onClose = vi.fn();
    render(<OnboardingTour onClose={onClose} />);

    expect(screen.getByText(EN_CATALOG.chrome.tour.steps[0].title)).toBeInTheDocument();
    expect(screen.getByText('Page 1 of 7')).toBeInTheDocument();

    const expectedTitles = EN_CATALOG.chrome.tour.steps.slice(1).map((s) => s.title);

    for (const title of expectedTitles) {
      fireEvent.click(screen.getByRole('button', { name: /Next/i }));
      expect(screen.getByText(title)).toBeInTheDocument();
    }

    expect(screen.getByText('Page 7 of 7')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Start using RIVET/i }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Shell intro lifecycle, product tour, theme selector, and command palette', () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    mockPush.mockReset();
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation(() => ({
        matches: true,
        media: '(prefers-color-scheme: dark)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themePref;
  });

  it('shows Cinematic Intro once per browser tab session, does not replay on refresh/nav, plays again in a new session, and keeps tour separate', async () => {
    const props = {
      stores: [{ store_code: 'BLR-02', store_name: 'Demo Mart Indiranagar', region: 'South' }],
      notices: [],
      user: { name: 'Meera Manager', role: 'manager' },
    };

    const { unmount } = render(
      <Shell {...props}>
        <div>Dashboard content</div>
      </Shell>,
    );
    expect(screen.getByTestId('rivet-intro')).toBeInTheDocument();
    // OnboardingTour must not open simultaneously while Cinematic Intro is open
    act(() => {
      window.dispatchEvent(new CustomEvent('rivet:open-tour'));
    });
    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('skip-intro'));
    expect(screen.queryByTestId('rivet-intro')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('rivet.intro.session')).toBe('1');
    expect(await screen.findByTestId('onboarding-tour')).toBeInTheDocument();
    unmount();

    // Refresh / internal route navigation inside the same tab does not replay the intro
    render(
      <Shell {...props}>
        <div>Incidents content</div>
      </Shell>,
    );
    expect(screen.queryByTestId('rivet-intro')).not.toBeInTheDocument();

    // User can open the 7-step product tour from the header (dynamically loaded on demand)
    fireEvent.click(screen.getByRole('button', { name: 'Take a product tour' }));
    expect(await screen.findByTestId('onboarding-tour')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('skip-tour'));
    expect(screen.queryByTestId('onboarding-tour')).not.toBeInTheDocument();

    // And replay the cinematic intro anytime
    act(() => {
      window.dispatchEvent(new CustomEvent('rivet:replay-intro'));
    });
    expect(screen.getByTestId('rivet-intro')).toBeInTheDocument();
  });

  it('falls back gracefully for blank user names and links RIVET breadcrumb to /dashboard', () => {
    sessionStorage.setItem('rivet.intro.session', '1');
    render(
      <Shell stores={[]} notices={[]} user={{ name: '   ', role: 'viewer' }}>
        <div>Body</div>
      </Shell>,
    );
    expect(screen.getByRole('link', { name: 'RIVET' })).toHaveAttribute('href', '/dashboard');
  });

  it('supports Dark, Light, and System theme switching and persists preference', () => {
    render(<ThemeToggle segmented />);
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('rivet.theme')).toBe('light');

    fireEvent.click(screen.getByRole('button', { name: 'System' }));
    expect(document.documentElement.dataset.themePref).toBe('system');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('rivet.theme')).toBe('system');
  });

  it('renders connected workflow sidebar categories with expandable groups and non-redundant navigation links', () => {
    render(<Sidebar user={{ name: '   ', role: 'analyst' }} />);
    expect(screen.getAllByRole('link')).toHaveLength(13);
    expect(screen.getByRole('link', { name: /Store QR Codes/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Inventory & Expiry/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Supplier Management/i })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Model Insights/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Notifications/i })).not.toBeInTheDocument();
    expect(screen.getByText('1. Feedback')).toBeInTheDocument();
    expect(screen.getByText('2. Issues & Detection')).toBeInTheDocument();
    expect(screen.getByText('3. Actions')).toBeInTheDocument();
    expect(screen.getByText('4. Insights')).toBeInTheDocument();
    expect(screen.getByText('Configuration')).toBeInTheDocument();
    expect(screen.getByText('?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '2. Issues & Detection' }));
    expect(screen.queryByRole('link', { name: /^Time Lens/ })).not.toBeInTheDocument();
  });

  it('supports V11 animated sliding pill rail and collapsed capsule silhouette using RIVET palette', () => {
    const onToggle = vi.fn();
    const { container } = render(<Sidebar collapsed onToggle={onToggle} user={{ name: 'Rehman', role: 'admin' }} />);
    const nav = screen.getByTestId('rivet-sidebar-v11');
    expect(nav.className).toContain('bg-sidebar');
    expect(nav.className).toContain('rounded-[24px]');
    expect(screen.getByTestId('sidebar-active-pill')).toBeInTheDocument();
    expect(screen.getByTestId('sidebar-hover-pill')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Toggle sidebar rail' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.rivet-nav-item-enter')).toBeInTheDocument();
  });

  it('starts Shell desktop sidebar as collapsed icon rail and expands smoothly on hover like Supabase', () => {
    sessionStorage.setItem('rivet.intro.session', '1');
    render(
      <Shell stores={[]} notices={[]} user={{ name: 'Rehman', role: 'admin' }}>
        <div>Body</div>
      </Shell>,
    );
    const rail = screen.getByTestId('desktop-sidebar-rail');
    const nav = screen.getByTestId('rivet-sidebar-v11');
    expect(rail.className).toContain('w-[84px]');
    expect(nav.className).toContain('rounded-[24px]');

    fireEvent.mouseEnter(rail);
    expect(rail.className).toContain('w-[260px]');
    expect(nav.className).not.toContain('rounded-[24px]');

    fireEvent.mouseLeave(rail);
    expect(rail.className).toContain('w-[84px]');
    expect(nav.className).toContain('rounded-[24px]');

    const scoutLink = screen.getByRole('link', { name: /Scout/i });
    expect(scoutLink.querySelector('svg')).toBeInTheDocument();
  });

  it('opens global search command palette and navigates to matching store or page', () => {
    render(<CommandPalette stores={[{ store_code: 'CHN-03', store_name: 'Demo Mart Chennai 3', region: 'South' }]} />);
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const input = screen.getByPlaceholderText(/Type a page, store code/i);
    fireEvent.change(input, { target: { value: 'CHN-03' } });
    fireEvent.click(screen.getByRole('button', { name: /CHN-03 · Chennai 3/i }));
    expect(mockPush).toHaveBeenCalledWith('/radar?focus=CHN-03');
  });
});

describe('ActionForm confirmation & RadarWorkspace', () => {
  it('asks for confirmation before submitting destructive actions when confirmMessage is set', () => {
    const action = vi.fn(async () => ({ ok: true, message: 'Done' }));
    render(
      <ActionForm action={action} label="Dismiss" confirmMessage="Dismiss this signal?">
        <input type="hidden" name="id" value="1" />
      </ActionForm>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.getByText('Dismiss this signal?')).toBeInTheDocument();
    expect(action).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Dismiss this signal?')).not.toBeInTheDocument();
  });

  it('selects and switches inspected store telemetry on click and displays baselines', () => {
    render(
      <RadarWorkspace
        allStores={[
          { store_code: 'CHN-03', store_name: 'Demo Mart Chennai 3', region: 'South', score: 42, band: 'risk', active: 2, critical: 1, signals: 1, overdue: 1, top: null },
          { store_code: 'DEL-01', store_name: 'Demo Mart Delhi 1', region: 'North', score: 92, band: 'healthy', active: 0, critical: 0, signals: 0, overdue: 0, top: null },
        ]}
        regions={[
          { region: 'South', stores: 1, avg: 42, atRisk: 1 },
          { region: 'North', stores: 1, avg: 92, atRisk: 0 },
        ]}
        activeIncidents={[
          {
            id: 'inc-1',
            title: 'CHN-03 Refrigeration',
            category: 'refrigeration',
            severity: 'critical',
            status: 'investigating',
            region: 'South',
            department: 'Cold Chain',
            store_id: 's1',
            store_code: 'CHN-03',
            store_name: 'Demo Mart Chennai 3',
            first_detected_at: '2026-11-20T10:00:00Z',
            last_observed_at: '2026-11-20T12:00:00Z',
            observed_count: 8,
            baseline_count: 1.2,
            anomaly_score: 5.4,
            corroboration_score: 0.9,
            is_signal: true,
            signal_detected_at: '2026-11-20T11:00:00Z',
            detection_lead_hours: 18,
            priority_score: 90,
            resolved_at: null,
            assigned_to: null,
            summary: null,
            priority: 'P1',
            system_priority: 'P1',
            priority_reason: null,
            priority_overridden: false,
            verification_status: 'not_submitted',
          },
        ]}
        categoryLabels={{ refrigeration: 'Refrigeration' }}
        clearHref="/radar"
      />,
    );

    expect(screen.getByLabelText('Demo Mart Chennai 3')).toBeInTheDocument();
    expect(screen.getByText(/8 \/ 1\.2 vs baseline/)).toBeInTheDocument();
    expect(screen.getByText('5.4σ')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'Network Radar' }));

    const riskButton = screen.getByRole('button', { name: /Demo Mart Chennai 3/i });
    const pulseCircle = riskButton.querySelector('circle.node-pulse') as SVGCircleElement | null;
    expect(pulseCircle).not.toBeNull();
    expect(pulseCircle?.style.transformOrigin).toMatch(/^\d+(\.\d+)?px \d+(\.\d+)?px$/);

    fireEvent.click(screen.getByRole('button', { name: /Demo Mart Delhi 1/i }));
    expect(screen.getByLabelText('Demo Mart Delhi 1')).toBeInTheDocument();
  });
});

describe('ScoutClient & MlTry & StatusPill', () => {
  it('shows and hides Scout thinking indicator via event and tracks composer length', () => {
    render(
      <div>
        <ScoutThinkingIndicator />
        <ScoutComposer />
      </div>,
    );
    expect(screen.queryByText(/Scout is investigating/i)).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('rivet:scout-pending', { detail: { pending: true, question: 'Why Chennai?' } }));
    });
    expect(screen.getByText(/Scout is investigating/i)).toBeInTheDocument();
    expect(screen.getByText('Why Chennai?')).toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new CustomEvent('rivet:scout-pending', { detail: { pending: false } }));
    });
    expect(screen.queryByText(/Scout is investigating/i)).not.toBeInTheDocument();

    const input = screen.getByPlaceholderText(/Why is refrigeration/i);
    fireEvent.change(input, { target: { value: 'hello' } });
    expect(screen.getByText('5 / 500')).toBeInTheDocument();
  });

  it('populates multilingual sample text in MlTry including Marathi transliteration', () => {
    render(<MlTry />);
    const btn = screen.getByRole('button', { name: 'Classify' });
    expect(btn).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /Marathi translit/i }));
    expect(btn).not.toBeDisabled();
  });

  it('supports manual entry presets across English, Hinglish, Tamil and Marathi in IngestionClient', () => {
    render(<IngestionClient canIngest />);
    fireEvent.click(screen.getByRole('tab', { name: 'Manual entry' }));
    fireEvent.click(screen.getByRole('button', { name: /Marathi translit/i }));
    expect(screen.getByPlaceholderText(/e\.g\. BLR-02/)).toHaveValue('PUN-02');
    expect(screen.getByRole('button', { name: 'Preview' })).not.toBeDisabled();
  });

  it('renders human-readable status and verification pills', () => {
    render(
      <div>
        <StatusPill status="new" />
        <StatusPill status="investigating" />
        <StatusPill status="resolved" />
        <VerificationPill status="awaiting_verification" />
        <VerificationPill status="not_submitted" />
      </div>,
    );
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByText('In progress')).toBeInTheDocument();
    expect(screen.getByText('Resolved')).toBeInTheDocument();
    expect(screen.getByText('Awaiting verification')).toBeInTheDocument();
    expect(screen.queryByText('not_submitted')).not.toBeInTheDocument();
  });
});
