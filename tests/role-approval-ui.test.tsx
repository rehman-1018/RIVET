// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LoginForm } from '@/components/LoginForm';
import { ApprovalModal, type PendingApprovalItem } from '@/components/ApprovalModal';
import { UsersClient } from '@/components/UsersClient';
import { WorkloadClient } from '@/components/WorkloadClient';
import { Sidebar } from '@/components/Sidebar';

const decideMock = vi.fn(async () => ({ ok: true }));

vi.mock('next/navigation', () => ({
  usePathname: () => '/users',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/app/actions', () => ({
  logout: vi.fn(),
  login: vi.fn(),
  registerAction: vi.fn(async () => ({ ok: true, message: 'Account created and pending Admin/Manager approval.' })),
  markNotificationsRead: vi.fn(),
}));

vi.mock('@/app/admin-actions', () => ({
  decideRegistrationAction: (...args: any[]) => (decideMock as any)(...args),
  manageUserAction: vi.fn(async () => ({ ok: true })),
  updatePolicyAction: vi.fn(async () => ({ ok: true })),
  manageStoreAction: vi.fn(async () => ({ ok: true })),
  createInvitationAction: vi.fn(async () => ({ ok: true })),
  revokeInvitationAction: vi.fn(async () => ({ ok: true })),
  reassignUsersStoreAction: vi.fn(async () => ({ ok: true })),
}));

vi.mock('@/app/workload-actions', () => ({
  runWorkloadBatchAction: vi.fn(async () => ({ ok: true })),
  acceptRecommendationAction: vi.fn(async () => ({ ok: true })),
  rejectRecommendationAction: vi.fn(async () => ({ ok: true })),
  retryFailedAssignmentsAction: vi.fn(async () => ({ ok: true })),
  updateWorkloadConfigAction: vi.fn(async () => ({ ok: true })),
}));

const STORES = [
  { id: '11111111-1111-4111-8111-111111111111', store_code: 'BLR-02', store_name: 'Demo Mart Bengaluru', region: 'South', city: 'Bengaluru' },
  { id: '22222222-2222-4222-8222-222222222222', store_code: 'PUN-02', store_name: 'Demo Mart Pune', region: 'West', city: 'Pune' },
];

const SAMPLE_REQ: PendingApprovalItem = {
  id: 'aaaa1111-1111-4111-8111-111111111111',
  user_id: 'bbbb1111-1111-4111-8111-111111111111',
  full_name: 'Neha Rao',
  email: 'neha@rivet.test',
  requested_role: 'analyst',
  city: 'Bengaluru',
  requested_region: 'South',
  requested_store_id: STORES[0].id,
  reason: 'Store telemetry coverage',
  status: 'pending',
  created_at: '2026-12-10T10:00:00Z',
  stores: { store_code: 'BLR-02', store_name: 'Demo Mart Bengaluru' },
};

describe('LoginForm Sign In & Self-Service Registration', () => {
  beforeEach(() => vi.clearAllMocks());

  it('switches cleanly between Sign In and Create Account tabs and shows role/city/store fields', () => {
    render(<LoginForm stores={STORES} />);
    expect(screen.getByTestId('tab-signin')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('button', { name: /^sign in$/i })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('tab-register'));
    expect(screen.getByTestId('register-form')).toBeInTheDocument();
    expect(screen.getByLabelText(/requested role/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/^City$/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Submit access request|Submit Scoped Account Request|Create Company Admin Account/i })).toBeInTheDocument();
  });
});

describe('ApprovalModal real-time registration pop-up', () => {
  beforeEach(() => vi.clearAllMocks());

  it('displays applicant metadata and renders Accept / Reject decision controls', async () => {
    const onHandled = vi.fn();
    render(
      <ApprovalModal
        requests={[SAMPLE_REQ]}
        isAdmin={true}
        stores={STORES.map(({ id, store_code, store_name, region }) => ({ id, store_code, store_name, region }))}
        onHandled={onHandled}
      />,
    );

    const dialog = screen.getByTestId('approval-modal');
    expect(dialog).toHaveTextContent('New Account Approval Required');
    expect(dialog).toHaveTextContent('Neha Rao');
    expect(dialog).toHaveTextContent('neha@rivet.test');
    expect(dialog).toHaveTextContent('Bengaluru');
    expect(dialog).toHaveTextContent('Store telemetry coverage');

    const acceptBtn = screen.getByTestId('approve-request-btn') as HTMLButtonElement;
    const rejectBtn = screen.getByTestId('reject-request-btn') as HTMLButtonElement;
    expect(acceptBtn).toHaveAttribute('value', 'approved');
    expect(rejectBtn).toHaveAttribute('value', 'rejected');

    await act(async () => {
      fireEvent.click(acceptBtn);
    });
    expect(decideMock).toHaveBeenCalledTimes(1);
    const fd = (decideMock.mock.calls[0] as any[])[1] as FormData;
    expect(fd.get('requestId')).toBe(SAMPLE_REQ.id);
    expect(onHandled).toHaveBeenCalledWith(SAMPLE_REQ.id);
  });
});

describe('UsersClient & WorkloadClient RBAC management panels', () => {
  it('renders pending requests, approval policy toggles, and user controls for Admin', () => {
    render(
      <UsersClient
        isAdmin={true}
        requests={[{ ...SAMPLE_REQ, status: 'pending', approved_role: null, assigned_region: null, assigned_store_id: null, decided_by: null, decided_at: null, decision_reason: null }]}
        users={[
          {
            id: SAMPLE_REQ.user_id,
            name: 'Neha Rao',
            email: 'neha@rivet.test',
            role: 'viewer',
            account_status: 'pending',
            is_active: true,
            scope_region: null,
            store_id: null,
            city: 'Bengaluru',
            department: null,
            created_at: '2026-12-10T10:00:00Z',
            last_active_at: null,
          },
        ]}
        policies={[{ role_name: 'analyst', allow_manager_approval: true }]}
        stores={STORES}
      />,
    );

    expect(screen.getByText(/Pending account requests/i)).toBeInTheDocument();
    expect(screen.getByText(/Manager approval policy/i)).toBeInTheDocument();
    expect(screen.getAllByText('Neha Rao').length).toBeGreaterThanOrEqual(2);
  });

  it('renders explainable AI workload recommendations and team capacity meters', () => {
    render(
      <WorkloadClient
        isAdmin={true}
        canManage={true}
        recommendations={[
          {
            id: 'cccc1111-1111-4111-8111-111111111111',
            target_type: 'incident',
            incident_id: 'dddd1111-1111-4111-8111-111111111111',
            action_id: null,
            recommended_user_id: 'eeee1111-1111-4111-8111-111111111111',
            status: 'pending',
            score: 88,
            reason: 'Matched BLR-02 Store Operations',
            explanation: {
              department: 'Store Operations',
              storeCode: 'BLR-02',
              region: 'South',
              priority: 'P1',
              openLoad: 1,
              reasons: ['Pinned to store BLR-02', 'Current open load: 1'],
            },
            alternatives: [{ userId: 'ffff1111-1111-4111-8111-111111111111', name: 'Rohan', role: 'manager', score: 70, openLoad: 2 }],
            error_message: null,
            created_at: '2026-12-10T10:00:00Z',
            targetTitle: 'Chiller breakdown in aisle 4',
          },
        ]}
        teamLoad={[
          {
            id: 'eeee1111-1111-4111-8111-111111111111',
            name: 'Priya Ops',
            role: 'store_ops',
            department: 'Store Operations',
            scope_region: 'South',
            openIncidents: 1,
            openActions: 0,
            overdueActions: 0,
            highPriorityCount: 1,
          },
        ]}
        batches={[]}
        config={{ mode: 'recommended', auto_assign_critical: false, max_batch_size: 50 }}
        assignable={[{ id: 'eeee1111-1111-4111-8111-111111111111', name: 'Priya Ops', role: 'store_ops' }]}
      />,
    );

    expect(screen.getByText(/Chiller breakdown in aisle 4/i)).toBeInTheDocument();
    expect(screen.getByText(/Matched BLR-02 Store Operations/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Priya Ops/i).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole('button', { name: /Accept & Assign/i })).toBeInTheDocument();
  });

  it('shows Admin/Manager team & workload links in Sidebar only for admin and manager roles', () => {
    const { rerender } = render(<Sidebar user={{ name: 'Analyst', role: 'analyst' }} />);
    expect(screen.getAllByRole('link')).toHaveLength(13);
    expect(screen.queryByRole('link', { name: /Team & Approvals/i })).toBeNull();
    expect(screen.queryByRole('link', { name: /Model Insights/i })).toBeNull();

    rerender(<Sidebar user={{ name: 'Manager', role: 'manager' }} />);
    expect(screen.getAllByRole('link')).toHaveLength(15);
    expect(screen.getByRole('link', { name: /Team & Approvals/i })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /AI Workload/i })).toBeInTheDocument();
  });

  it('filters registration requests by status, resolves approver name, and reveals applicant details', () => {
    render(
      <UsersClient
        isAdmin={true}
        requests={[
          { ...SAMPLE_REQ, status: 'pending', approved_role: null, assigned_region: null, assigned_store_id: null, decided_by: null, decided_at: null, decision_reason: null },
          {
            ...SAMPLE_REQ,
            id: 'cccc1111-1111-4111-8111-111111111111',
            user_id: 'dddd1111-1111-4111-8111-111111111111',
            full_name: 'Kiran Declined',
            email: 'kiran@rivet.test',
            status: 'rejected',
            approved_role: null,
            assigned_region: null,
            assigned_store_id: null,
            decided_by: 'eeee1111-1111-4111-8111-111111111111',
            decided_at: '2026-12-10T11:30:00Z',
            decision_reason: 'Outside store scope',
          },
        ]}
        users={[
          {
            id: 'eeee1111-1111-4111-8111-111111111111',
            name: 'Priya Admin',
            email: 'admin@rivet.test',
            role: 'admin',
            account_status: 'approved',
            is_active: true,
            scope_region: null,
            store_id: null,
            city: 'Mumbai',
            department: null,
            created_at: '2026-12-01T10:00:00Z',
            last_active_at: null,
          },
        ]}
        policies={[{ role_name: 'analyst', allow_manager_approval: true }]}
        stores={STORES}
      />,
    );

    expect(screen.getAllByTestId('registration-history-row')).toHaveLength(2);
    expect(screen.getAllByText('Priya Admin').length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole('button', { name: /rejected \(1\)/i }));
    expect(screen.getAllByTestId('registration-history-row')).toHaveLength(1);
    expect(screen.getByText('Kiran Declined')).toBeInTheDocument();
    expect(screen.getByText(/Outside store scope/i)).toBeInTheDocument();
  });
});
