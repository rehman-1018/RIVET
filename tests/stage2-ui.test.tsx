// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { guard } from '@/lib/route-guard';
import { googleOAuthUiEnabled } from '@/lib/env';
import { CustomerPortalClient } from '@/components/CustomerPortalClient';
import { LoginForm } from '@/components/LoginForm';
import { RealtimeHub } from '@/components/RealtimeHub';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/portal',
}));

vi.mock('@/app/actions', () => ({
  login: vi.fn(),
  registerAction: vi.fn(async () => ({ ok: false })),
  logout: vi.fn(),
  markNotificationsRead: vi.fn(),
}));

vi.mock('@/app/auth-actions', () => ({
  customerLoginAction: vi.fn(async () => ({})),
  customerRegisterAction: vi.fn(async () => ({ ok: false })),
  customerLogoutAction: vi.fn(),
  resendVerificationAction: vi.fn(async () => ({})),
  requestPasswordResetAction: vi.fn(async () => ({})),
  updatePasswordAction: vi.fn(async () => ({})),
}));

const channelOnMocks: any[] = [];
vi.mock('@/lib/supabase/client', () => ({
  browserClient: () => ({
    auth: {
      signInWithOAuth: vi.fn(async () => ({ error: null })),
    },
    channel: (name: string) => {
      const ch: any = {
        name,
        on: (_type: string, opts: any, cb: any) => {
          channelOnMocks.push({ name, opts, cb });
          return ch;
        },
        subscribe: () => ch,
      };
      return ch;
    },
    removeChannel: vi.fn(),
  }),
}));

describe('Stage Two route guard & boundary enforcement', () => {
  it('blocks customers from staff operations and keeps public Stage Two routes reachable', () => {
    expect(guard({ pathname: '/portal', authed: false, configured: true }).action).toBe('allow');
    expect(guard({ pathname: '/forgot-password', authed: false, configured: true }).action).toBe('allow');
    expect(guard({ pathname: '/auth/callback', authed: false, configured: true }).action).toBe('allow');
    expect(guard({ pathname: '/dashboard', authed: true, configured: true, accountType: 'customer' })).toEqual({
      action: 'redirect',
      to: '/portal',
    });
    expect(guard({ pathname: '/users', authed: true, configured: true, accountType: 'customer' })).toEqual({
      action: 'redirect',
      to: '/portal',
    });
    expect(guard({ pathname: '/portal', authed: true, configured: true, accountType: 'customer' }).action).toBe('allow');
  });
});

describe('Stage Two LoginForm controls', () => {
  it('fails closed on Google OAuth UI unless NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED=true', () => {
    expect(googleOAuthUiEnabled({})).toBe(false);
    expect(googleOAuthUiEnabled({ NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED: 'false' })).toBe(false);
    expect(googleOAuthUiEnabled({ NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED: 'true' })).toBe(true);
  });

  it('hides Google OAuth button and messaging when googleEnabled is false', () => {
    render(<LoginForm stores={[]} googleEnabled={false} />);
    expect(screen.queryByTestId('google-signin-btn')).not.toBeInTheDocument();
    expect(screen.queryByText(/Continue with Google/i)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Forgot password\?/i })).toHaveAttribute('href', '/forgot-password');
    expect(screen.getByRole('link', { name: /Customer Portal/i })).toHaveAttribute('href', '/portal');
  });

  it('renders Google OAuth button, Forgot Password, Resend Verification, and Customer Portal link when enabled', () => {
    render(<LoginForm stores={[]} googleEnabled={true} />);
    expect(screen.getByTestId('google-signin-btn')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Forgot password\?/i })).toHaveAttribute('href', '/forgot-password');
    expect(screen.getByRole('link', { name: /Customer Portal/i })).toHaveAttribute('href', '/portal');
    expect(screen.getByRole('button', { name: /Resend verification email/i })).toBeInTheDocument();
  });
});

describe('CustomerPortalClient', () => {
  const STORES = [
    { id: '11111111-1111-4111-8111-111111111111', store_code: 'BLR-02', store_name: 'RIVET Mart Indiranagar', region: 'South', city: 'Bengaluru' },
    { id: '22222222-2222-4222-8222-222222222222', store_code: 'CHN-03', store_name: 'RIVET Mart Velachery', region: 'South', city: 'Chennai' },
  ];

  it('shows OTP-free direct feedback form and Unique ID login/track panel for unauthenticated visitors', () => {
    render(
      <CustomerPortalClient
        customer={null}
        initialStores={STORES}
        initialSubmissions={[]}
      />,
    );
    expect(screen.queryByTestId('portal-phone-otp-panel')).not.toBeInTheDocument();
    expect(screen.queryByTestId('portal-otp-send-form')).not.toBeInTheDocument();
    expect(screen.getByTestId('portal-unique-id-login-panel')).toBeInTheDocument();
    expect(screen.getByTestId('portal-unique-id-input')).toBeInTheDocument();
    expect(screen.getByTestId('portal-feedback-form')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Staff Command Sign In/i })).toHaveAttribute('href', '/login');
  });

  it('blocks unverified customers from submitting feedback and shows Resend Verification', () => {
    render(
      <CustomerPortalClient
        customer={{ id: 'c1', name: 'Customer 1', email: 'c1@gmail.com', emailVerified: false, city: 'Bengaluru' }}
        initialStores={STORES}
        initialSubmissions={[]}
      />,
    );
    expect(screen.getByTestId('portal-unverified-gate')).toBeInTheDocument();
    expect(screen.getByTestId('resend-verification-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('portal-feedback-form')).not.toBeInTheDocument();
  });

  it('filters stores dynamically by city and renders verified customer feedback form + own submissions', () => {
    render(
      <CustomerPortalClient
        customer={{ id: 'c1', name: 'Aarav', email: 'aarav@gmail.com', emailVerified: true, city: 'Bengaluru' }}
        initialStores={STORES}
        initialSubmissions={[
          {
            id: 's1',
            store_id: STORES[0].id,
            city: 'Bengaluru',
            original_text: 'Checkout terminal slow near exit',
            rating: 2,
            processing_status: 'processed',
            created_at: '2026-12-11T09:00:00Z',
            stores: { store_code: 'BLR-02', store_name: 'RIVET Mart Indiranagar' },
          },
        ]}
      />,
    );

    const storeSelect = screen.getByTestId('portal-store-select') as HTMLSelectElement;
    // Pre-filtered to Bengaluru -> 1 option + placeholder
    expect(storeSelect.options).toHaveLength(2);
    expect(storeSelect.options[1].text).toContain('BLR-02');

    // Switch city filter to Chennai -> updates available store list dynamically
    fireEvent.change(screen.getByTestId('portal-city-select'), { target: { value: 'Chennai' } });
    expect(storeSelect.options).toHaveLength(2);
    expect(storeSelect.options[1].text).toContain('CHN-03');

    // Own history displayed without internal incident details
    expect(screen.getByTestId('portal-history-item')).toHaveTextContent('Checkout terminal slow near exit');
  });

  it('submits short feedback like "ac is not working" via /api/portal/public and issues RVT tracking ID without OTP', async () => {
    const { processFeedback, DEFAULT_CONFIG } = await import('@/pipeline');
    const pf = processFeedback(
      [
        {
          external_id: 'portal-test-ac',
          channel: 'app_feedback',
          store_code: 'BLR-02',
          rating: 4,
          text: 'ac is not working',
          timestamp: '2026-12-18T12:00:00Z',
        },
      ],
      [{ store_code: 'BLR-02', store_name: 'RIVET Mart Indiranagar', region: 'South' }],
      DEFAULT_CONFIG,
    );
    expect(pf.rejected).toHaveLength(0);
    expect(pf.items).toHaveLength(1);
    expect(pf.items[0].category).toBe('ac_temperature');

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 201,
      json: async () => ({
        ok: true,
        processingStatus: 'processed',
        trackingCode: 'RVT-8M4Q-2Z9K',
      }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(<CustomerPortalClient customer={null} initialStores={STORES} initialSubmissions={[]} />);
    fireEvent.change(screen.getByTestId('portal-store-select'), { target: { value: STORES[0].id } });
    fireEvent.change(screen.getByTestId('portal-feedback-text'), { target: { value: 'ac is not working' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('portal-submit-btn'));
    });

    expect(fetchMock).toHaveBeenCalledWith('/api/portal/public', expect.objectContaining({ method: 'POST' }));
    expect(await screen.findByTestId('portal-generated-tracking-id')).toHaveTextContent('RVT-8M4Q-2Z9K');
    vi.unstubAllGlobals();
  });
});

describe('RealtimeHub user-specific channel filter', () => {
  beforeEach(() => {
    channelOnMocks.length = 0;
  });

  it('subscribes personal notifications strictly with user_id=eq.<userId> filter', () => {
    render(
      <RealtimeHub
        userId="00000000-0000-0000-0000-0000000000a3"
        userRole="store_ops"
        stores={[]}
        initialApprovals={[]}
        onLiveNotice={vi.fn()}
        paused={false}
      />,
    );

    const personal = channelOnMocks.find((c) => c.opts?.filter === 'user_id=eq.00000000-0000-0000-0000-0000000000a3');
    expect(personal).toBeDefined();
    expect(personal.opts.table).toBe('notifications');
    // store_ops should not subscribe to registration_requests approvals channel
    expect(channelOnMocks.some((c) => c.opts?.table === 'registration_requests')).toBe(false);
  });
});
