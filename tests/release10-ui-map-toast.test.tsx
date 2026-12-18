// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { Toaster, toast } from '@/components/Toaster';
import { OnboardingTour } from '@/components/OnboardingTour';
import { IndiaGeoMap, clampCamera, INDIA_MAP_MAX_ZOOM, INDIA_MAP_MIN_ZOOM } from '@/components/IndiaGeoMap';
import { CustomerTrackingClient } from '@/components/CustomerTrackingClient';
import { IncidentTrackingPanel } from '@/components/IncidentTrackingPanel';

vi.mock('next/navigation', () => ({
  usePathname: () => '/portal/track',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

describe('Release 10 UI: Top-Left Toasts, Centered Tour, Map Zoom & Tracking Views', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('positions transient Toaster notifications in the top-left corner and allows dismissal', () => {
    render(<Toaster />);
    const container = screen.getByTestId('toaster');
    expect(container.className).toContain('top-16');
    expect(container.className).toContain('left-4');
    expect(container.className).not.toContain('bottom-4');
    expect(container.className).not.toContain('right-4');
    expect(container.getAttribute('role')).toBe('status');
    expect(container.getAttribute('aria-live')).toBe('polite');

    act(() => {
      toast({ type: 'success', message: 'Tracking ID RVT-7K2M-9P4X created' });
    });
    expect(screen.getByText('Tracking ID RVT-7K2M-9P4X created')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /dismiss/i }));
    expect(screen.queryByText('Tracking ID RVT-7K2M-9P4X created')).not.toBeInTheDocument();
  });

  it('centers OnboardingTour modal cleanly in the viewport across steps', () => {
    const onClose = vi.fn();
    render(<OnboardingTour onClose={onClose} />);
    const dialog = screen.getByTestId('onboarding-tour');
    const backdrop = dialog.parentElement!;
    expect(backdrop.className).toContain('flex');
    expect(backdrop.className).toContain('items-center');
    expect(backdrop.className).toContain('justify-center');
    fireEvent.click(screen.getByTestId('skip-tour'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('clamps IndiaGeoMap camera strictly within bounds and updates zoom controls cleanly', () => {
    const full = clampCamera(0, 0, INDIA_MAP_MIN_ZOOM);
    expect(full).toEqual({ cx: 310, cy: 330, zoom: 1 });

    const edge = clampCamera(-500, 9999, 4);
    const halfW = 620 / 4 / 2;
    const halfH = 660 / 4 / 2;
    expect(edge.cx).toBe(halfW);
    expect(edge.cy).toBe(660 - halfH);

    const maxZoom = clampCamera(310, 330, 99);
    expect(maxZoom.zoom).toBe(INDIA_MAP_MAX_ZOOM);

    render(
      <IndiaGeoMap
        items={[
          {
            id: 's1',
            store_code: 'ST-A01',
            store_name: 'Alpha Bengaluru',
            region: 'South',
            tone: 'critical',
            headline: 'Cooler Warm',
            metricBadge: 'P1',
            subline: 'Dairy aisle',
          },
        ]}
        onSelectItem={vi.fn()}
      />,
    );

    expect(screen.getByTestId('india-map-3d-toggle')).toHaveTextContent('3D');
    fireEvent.click(screen.getByTestId('india-map-3d-toggle'));
    expect(screen.getByTestId('india-map-3d-toggle')).toHaveTextContent('2D');
    fireEvent.click(screen.getByTestId('india-map-3d-toggle'));
    expect(screen.getByTestId('india-map-3d-toggle')).toHaveTextContent('3D');

    expect(screen.getByTestId('india-map-zoom-level')).toHaveTextContent('1.0×');
    fireEvent.click(screen.getByRole('button', { name: /zoom in/i }));
    expect(screen.getByTestId('india-map-zoom-level')).toHaveTextContent('1.4×');
    fireEvent.click(screen.getAllByRole('button', { name: /reset/i })[0]);
    expect(screen.getByTestId('india-map-zoom-level')).toHaveTextContent('1.0×');
  });

  it('renders CustomerTrackingClient with progress timeline and sends follow-up message', async () => {
    const initialView = {
      trackingCode: 'RVT-7K2M-9P4X',
      statusKey: 'action_in_progress' as const,
      statusLabel: 'Action in Progress',
      issueSummary: 'Dairy chiller warm at shelf 2',
      categoryLabel: 'Refrigeration',
      storeName: 'Alpha Bengaluru',
      city: 'Bengaluru',
      submittedAt: '2026-12-18T10:00:00Z',
      lastUpdatedAt: '2026-12-18T11:00:00Z',
      assignedHandlerLabel: 'Store Inventory Team',
      handlerTeamLabel: 'Store Inventory Team',
      timeline: [
        { key: 'submitted' as const, label: 'Feedback Submitted', completed: true, current: false, timestamp: '2026-12-18T10:00:00Z' },
        { key: 'investigating' as const, label: 'Investigation Started', completed: true, current: false, timestamp: '2026-12-18T10:15:00Z' },
        { key: 'assigned' as const, label: 'Assigned to Responsible Team', completed: true, current: false, timestamp: '2026-12-18T10:25:00Z' },
        { key: 'action_in_progress' as const, label: 'Action in Progress', completed: true, current: true, timestamp: '2026-12-18T11:00:00Z' },
        { key: 'resolved' as const, label: 'Resolved', completed: false, current: false, timestamp: null },
      ],
      messages: [
        {
          id: 'm1',
          senderRole: 'team' as const,
          senderLabel: 'Store Inventory Team',
          body: 'Technician is inspecting the chiller unit.',
          createdAt: '2026-12-18T11:00:00Z',
        },
      ],
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ok: true,
          tracking: {
            ...initialView,
            messages: [
              ...initialView.messages,
              {
                id: 'm2',
                senderRole: 'customer',
                senderLabel: 'You',
                body: 'Thank you for checking quickly!',
                createdAt: '2026-12-18T11:05:00Z',
              },
            ],
          },
        }),
      })),
    );

    render(<CustomerTrackingClient initialCode="RVT-7K2M-9P4X" initialTracking={initialView} />);

    expect(screen.getByTestId('track-result-code')).toHaveTextContent('RVT-7K2M-9P4X');
    expect(screen.getByTestId('track-result-stage')).toHaveTextContent('Action in Progress');
    expect(screen.getByTestId('track-handler-label')).toHaveTextContent('Store Inventory Team');
    expect(screen.getByText('Technician is inspecting the chiller unit.')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('track-message-input'), {
      target: { value: 'Thank you for checking quickly!' },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId('track-message-submit'));
    });

    expect(screen.getByText('Thank you for checking quickly!')).toBeInTheDocument();
  });

  it('shows public vs internal separation on IncidentTrackingPanel', async () => {
    render(
      <IncidentTrackingPanel
        incidentId="inc-1"
        customerStatusLabel="Assigned / Being Handled"
        canReply
        isAdmin
        initialThread={{
          primaryTrackingCode: 'RVT-7K2M-9P4X',
          trackingCodes: ['RVT-7K2M-9P4X'],
          publicHandlerNames: false,
          unreadCustomerQueries: 1,
          schemaReady: true,
          messages: [
            {
              id: 'c1',
              tracking_code: 'RVT-7K2M-9P4X',
              sender_type: 'customer',
              sender_label: 'Customer',
              body: 'When will this be repaired?',
              visibility: 'public',
              read_by_staff_at: null,
              created_at: '2026-12-18T10:30:00Z',
            },
            {
              id: 'i1',
              tracking_code: 'RVT-7K2M-9P4X',
              sender_type: 'admin',
              sender_label: 'Asha Admin (Internal)',
              body: 'Vendor call scheduled 4 PM.',
              visibility: 'internal',
              read_by_staff_at: '2026-12-18T10:35:00Z',
              created_at: '2026-12-18T10:35:00Z',
            },
          ],
        }}
      />,
    );

    expect(screen.getByTestId('incident-tracking-code')).toHaveTextContent('RVT-7K2M-9P4X');
    expect(screen.getByText(/1 new customer query/i)).toBeInTheDocument();
    expect(screen.getByText('Customer Query')).toBeInTheDocument();
    expect(screen.getByText('Internal Only')).toBeInTheDocument();
  });
});
