// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import SignalWatch from '@/app/(app)/signals/page';

let mockRole = 'analyst';

vi.mock('@/lib/supabase/server', () => ({
  serverClient: vi.fn(async () => ({})),
}));

vi.mock('@/lib/permissions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/permissions')>();
  return {
    ...actual,
    currentUser: vi.fn(async () => ({ id: 'u1', name: 'Test User', role: mockRole })),
  };
});

vi.mock('@/lib/dashboard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/dashboard')>();
  return {
    ...actual,
    loadIncidents: vi.fn(async () => [
      {
        id: '11111111-1111-4111-8111-111111111111',
        title: 'CHN-03 Refrigeration failure',
        category: 'refrigeration',
        severity: 'critical',
        status: 'new',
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
    ]),
  };
});

vi.mock('@/lib/signals', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/signals')>();
  return {
    ...actual,
    loadEvidence: vi.fn(async () => ({})),
  };
});

vi.mock('@/app/ops-actions', () => ({
  statusAction: vi.fn(),
}));

vi.mock('@/components/SignalWatchClient', () => ({
  InspectSignalButton: () => <button type="button">Inspect</button>,
  SignalAnomalyChart: () => <div data-testid="chart" />,
  SignalInspectorPanel: () => <aside data-testid="inspector" />,
}));

describe('SignalWatch (/signals) workflow action gating', () => {
  beforeEach(() => {
    mockRole = 'analyst';
  });

  it('routes resolution through /incidents/[id]#resolution instead of statusAction="resolved" and hides manager-only Dismiss/Assign for analysts', async () => {
    const ui = await SignalWatch({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
    expect(document.querySelector('input[name="status"][value="resolved"]')).toBeNull();

    const verifyLink = screen.getByRole('link', { name: /Verify & resolve/i });
    expect(verifyLink).toHaveAttribute('href', '/incidents/11111111-1111-4111-8111-111111111111#resolution');

    expect(screen.getByRole('button', { name: 'Acknowledge' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Assign/i })).not.toBeInTheDocument();
  });

  it('shows Assign and Dismiss controls to managers', async () => {
    mockRole = 'manager';
    const ui = await SignalWatch({ searchParams: Promise.resolve({}) });
    render(ui);

    expect(screen.getByRole('link', { name: /Assign/i })).toHaveAttribute(
      'href',
      '/incidents/11111111-1111-4111-8111-111111111111#assign',
    );
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve' })).not.toBeInTheDocument();
  });
});
