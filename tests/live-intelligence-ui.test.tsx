// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { LiveIntelligenceCard } from '@/components/LiveIntelligenceCard';
import { GhostTwinPanel } from '@/components/GhostTwinPanel';
import { ResolutionPanel } from '@/components/IncidentWorkflow';

vi.mock('next/navigation', () => ({
  usePathname: () => '/incidents/inc-1',
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/app/ops-actions', () => ({
  uploadEvidenceAction: vi.fn(),
  verifyRequestAction: vi.fn(),
  reviewEvidenceAction: vi.fn(),
  resolveAction: vi.fn(),
  reopenAction: vi.fn(),
  priorityAction: vi.fn(),
}));

describe('Live Store Incident Intelligence UI Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders Command Center Live Store Incident Intelligence card cleanly', () => {
    render(
      <LiveIntelligenceCard
        simulationCount={2}
        awaitingEvidenceCount={3}
        incidents={[
          {
            id: 'inc-1',
            title: 'Product Quality (DAL-001) — Hyderabad Central Store',
            storeName: 'Hyderabad Central Store',
            locationZone: 'Dry Staples & Grocery Zone',
            matchedSku: 'DAL-001',
            matchedBatchNumber: 'DAL-BATCH-1001',
            observedCount: 4,
            consensusScore: 88,
            consensusConfidence: 'high',
            consensusBasis: '4 similar reports within 8 minutes',
            firstReportedAt: '2026-12-18T10:00:00Z',
            latestReportedAt: '2026-12-18T10:08:00Z',
            ownerName: 'Kiran Inventory',
            status: 'investigating',
            priority: 'P1',
            severity: 'critical',
            nextAction: 'Complete fix and upload evidence',
          },
        ]}
      />,
    );

    const card = screen.getByTestId('live-store-intelligence-card');
    expect(card).toHaveTextContent('Live Store Incident Intelligence');
    expect(card).toHaveTextContent('DAL-BATCH-1001');
    expect(card).toHaveTextContent('Hyderabad Central Store');
    expect(card).toHaveTextContent('Consensus 88/100 (high)');
    expect(card).toHaveTextContent('Kiran Inventory');
  });

  it('renders GhostTwinPanel batch match, disclaimer, empty fallback & triggers simulation', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            simulation: { id: 'sim-1', status: 'simulated' },
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          ok: true,
          ghostTwin: {
            schemaReady: true,
            matchFound: true,
            unavailableReason: null,
            matches: [
              {
                batchId: 'batch-1',
                storeId: 'st-1',
                storeName: 'Hyderabad Central Store',
                storeCode: 'ST-HYD-01',
                supplierId: 'sup-1',
                supplierName: 'ABC Food Distributors',
                supplierEmail: null,
                supplierPhone: null,
                productName: 'Toor Dal Premium',
                productCategory: 'Dry Staples',
                sku: 'DAL-001',
                batchNumber: 'DAL-BATCH-1001',
                availableQuantity: 85,
                unit: 'kg',
                expiryDate: '2026-12-30',
                stockStatus: 'active',
                saleBlocked: false,
                matchType: 'exact_batch',
                matchConfidence: 'high',
                matchReasons: ['Exact batch match: DAL-BATCH-1001'],
              },
            ],
            blastRadius: {
              observedAffectedStores: 1,
              observedAffectedBatches: 1,
              potentiallyAffectedStores: 2,
              reportRatePerHour: 12,
              estimatedRiskLevel: 'high',
              confidenceLevel: 'high',
              disclaimer: 'Illustrative risk estimate — not a calibrated forecast.',
              dataLimitations: 'Sibling exposure reflects shared SKU only.',
            },
            simulations: [
              {
                id: 'sim-1',
                incident_id: 'inc-1',
                batch_id: 'batch-1',
                supplier_id: 'sup-1',
                simulation_mode: 'virtual',
                status: 'simulated',
                product_name: 'Toor Dal Premium',
                sku: 'DAL-001',
                batch_number: 'DAL-BATCH-1001',
                available_quantity_snapshot: 85,
                unit: 'kg',
                report_count: 4,
                observed_affected_stores: 1,
                observed_affected_batches: 1,
                potentially_affected_stores: 2,
                estimated_risk_level: 'high',
                confidence_level: 'high',
                estimation_disclaimer: 'Illustrative risk estimate — not a calibrated forecast.',
                proposed_action: 'Consider a virtual quarantine hold on batch DAL-BATCH-1001.',
                estimated_impact: { currentStockUntouched: true },
                dispute_draft: null,
                dispute_status: 'not_drafted',
                confirmed_at: null,
                created_at: '2026-12-18T10:15:00Z',
              },
            ],
          },
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <GhostTwinPanel
        incidentId="inc-1"
        isManager
        consensus={{
          consensusScore: 86,
          consensusConfidence: 'high',
          consensusBasis: 'Consensus confidence: High — 4 similar reports within 8 minutes.',
          independentCount: 4,
          locationZone: 'Dry Staples & Grocery Zone',
          matchedSku: 'DAL-001',
          matchedBatchNumber: 'DAL-BATCH-1001',
          customerBroadcast: 'Several shoppers reported an issue; inventory team investigating.',
          observedCount: 4,
        }}
        initialGhostTwin={{
          schemaReady: true,
          matchFound: true,
          unavailableReason: null,
          matches: [
            {
              batchId: 'batch-1',
              storeId: 'st-1',
              storeName: 'Hyderabad Central Store',
              storeCode: 'ST-HYD-01',
              supplierId: 'sup-1',
              supplierName: 'ABC Food Distributors',
              supplierEmail: null,
              supplierPhone: null,
              productName: 'Toor Dal Premium',
              productCategory: 'Dry Staples',
              sku: 'DAL-001',
              batchNumber: 'DAL-BATCH-1001',
              availableQuantity: 85,
              unit: 'kg',
              expiryDate: '2026-12-30',
              stockStatus: 'active',
              saleBlocked: false,
              matchType: 'exact_batch',
              matchConfidence: 'high',
              matchReasons: ['Exact batch match: DAL-BATCH-1001'],
            },
          ],
          blastRadius: {
            observedAffectedStores: 1,
            observedAffectedBatches: 1,
            potentiallyAffectedStores: 2,
            reportRatePerHour: 12,
            estimatedRiskLevel: 'high',
            confidenceLevel: 'high',
            disclaimer: 'Illustrative risk estimate — not a calibrated forecast.',
            dataLimitations: 'Sibling exposure reflects shared SKU only.',
          },
          simulations: [],
        }}
      />,
    );

    expect(screen.getByTestId('consensus-basis-text')).toHaveTextContent('4 similar reports within 8 minutes');
    expect(screen.getByText(/Illustrative risk estimate — not a calibrated forecast\./i)).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByTestId('simulate-quarantine-btn'));
    });

    expect(screen.getByTestId('ghost-twin-sim-result')).toHaveTextContent('SIMULATED');
    expect(screen.getByTestId('ghost-twin-sim-result')).toHaveTextContent('Real stock unchanged');
  });

  it('shows empty batch fallback without guessing IDs and renders Proof-of-Fix completeness gate', () => {
    render(
      <div>
        <GhostTwinPanel
          incidentId="inc-2"
          isManager
          consensus={{ observedCount: 1 }}
          initialGhostTwin={{
            schemaReady: true,
            matchFound: false,
            unavailableReason: 'Batch match unavailable — manager investigation required.',
            matches: [],
            blastRadius: {
              observedAffectedStores: 1,
              observedAffectedBatches: 0,
              potentiallyAffectedStores: 0,
              reportRatePerHour: 1,
              estimatedRiskLevel: 'low',
              confidenceLevel: 'low',
              disclaimer: 'Illustrative risk estimate — not a calibrated forecast.',
              dataLimitations: 'No store batch matched.',
            },
            simulations: [],
          }}
        />
        <ResolutionPanel
          inc={{
            id: 'inc-2',
            category: 'refrigeration',
            status: 'investigating',
            priority: 'P1',
            system_priority: 'P1',
            priority_reason: 'Freezer warm',
            priority_rule: 'safety_risk',
            priority_overridden: false,
            priority_override_reason: null,
            priority_decision: [],
            verification_status: 'not_submitted',
            assigned_to: 'u1',
            first_detected_at: '2026-12-18T10:00:00Z',
            resolved_at: null,
            resolved_by: null,
            verified_by: null,
            resolution_note: null,
            resolution_exception: null,
          }}
          evidence={[]}
          actions={[]}
          me={{ id: 'u2', role: 'manager' }}
          name={() => 'Technician'}
          complaint="Freezer warm"
        />
      </div>,
    );

    expect(screen.getByTestId('ghost-twin-no-match')).toHaveTextContent('Batch match unavailable — manager investigation required.');
    expect(screen.getByTestId('proof-of-fix-gate')).toHaveTextContent('Evidence completeness: 0%');
    expect(screen.getByTestId('proof-of-fix-gate')).toHaveTextContent('Requires Before photo + After photo');
  });
});
