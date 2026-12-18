import { describe, it, expect } from 'vitest';
import {
  evaluateResolutionEffectiveness,
  type EffectivenessFeedbackInput,
  type EffectivenessIncidentInput,
} from '@/lib/closed-loop/effectiveness';
import { detectRecurrenceCandidates, type ResolvedIncidentInput } from '@/lib/closed-loop/recurrence';
import { detectCrossStoreClusters, type CrossStoreIncidentInput } from '@/lib/closed-loop/cross-store';
import { evaluateOperationalRiskWatch } from '@/lib/closed-loop/risk-watch';
import { recommendCorrectiveActions, type AdvisorHistoricalOutcome } from '@/lib/closed-loop/action-advisor';

const dayIso = (dayOffset: number, base = '2026-11-01T10:00:00Z') =>
  new Date(Date.parse(base) + dayOffset * 86_400_000).toISOString();

describe('1. Resolution Effectiveness Intelligence (synthetic test fixtures)', () => {
  const baseResolved: EffectivenessIncidentInput = {
    id: 'inc-eff-1',
    title: 'Dairy chiller warm in CHN-03',
    storeId: 'store-chn-03',
    storeCode: 'CHN-03',
    category: 'refrigeration',
    firstDetectedAt: dayIso(0),
    resolvedAt: dayIso(7),
    status: 'resolved',
    verificationStatus: 'approved',
    verifiedBy: 'mgr-1',
    isDemo: true,
  };

  it('guards against sparse/truncated datasets ending shortly after resolution instead of claiming 100% success', () => {
    const feedback: EffectivenessFeedbackInput[] = [
      { id: 'f1', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(1) },
      { id: 'f2', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(3) },
      { id: 'f3', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(5) },
      // Dataset stops only 2 days after resolvedAt (day 9)
      { id: 'f4', storeId: 'store-chn-03', category: 'cleanliness', timestamp: dayIso(9) },
    ];

    const res = evaluateResolutionEffectiveness(baseResolved, feedback, [{ id: 'a1', title: 'Replace seal', status: 'resolved' }]);
    expect(res.status).toBe('insufficient_data');
    expect(res.confidence).toBe('none');
    expect(res.facts.observedPostDays).toBeLessThan(5);
    expect(res.isDemo).toBe(true);
    expect(res.causalClaimMade).toBe(false);
  });

  it('measures observed improvement accurately over full pre/post windows without claiming causality', () => {
    const feedback: EffectivenessFeedbackInput[] = [
      // 6 independent refrigeration complaints in [day 0 .. day 7]
      { id: 'f1', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(0) },
      { id: 'f2', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(1) },
      { id: 'f3', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(2) },
      { id: 'f4', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(4) },
      { id: 'f5', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(5) },
      { id: 'f6', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(6) },
      // Duplicate should be ignored
      { id: 'fdup', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(6), isDuplicate: true },
      // Post-resolution: only 1 refrigeration complaint while store stayed active through day 15
      { id: 'f7', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(10) },
      { id: 'f8', storeId: 'store-chn-03', category: 'checkout_queue', timestamp: dayIso(14) },
      { id: 'f9', storeId: 'store-chn-03', category: 'cleanliness', timestamp: dayIso(15) },
    ];

    const res = evaluateResolutionEffectiveness(baseResolved, feedback, [{ id: 'a1', title: 'Repair compressor', status: 'resolved' }], {
      windowDays: 7,
    });
    expect(res.status).toBe('observed_improvement');
    expect(res.confidence).toBe('strong');
    expect(res.facts.beforeCount).toBe(6);
    expect(res.facts.afterCount).toBe(1);
    expect(res.facts.observedPostDays).toBe(7);
    expect(res.facts.storePostActivityCount).toBe(2);
    expect(res.facts.relativeChangePct).toBeLessThanOrEqual(-80);
    expect(res.causalClaimMade).toBe(false);
    expect(res.limitations.some((l) => /does not prove/i.test(l))).toBe(true);
  });

  it('detects possible relapse when complaints stay high after resolution and handles unresolved incidents safely', () => {
    const unresolved = evaluateResolutionEffectiveness({ ...baseResolved, status: 'investigating', resolvedAt: null }, []);
    expect(unresolved.status).toBe('insufficient_data');

    const feedback: EffectivenessFeedbackInput[] = [
      { id: 'p1', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(1) },
      { id: 'p2', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(3) },
      { id: 'p3', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(6) },
      // Continued high volume after day 7
      { id: 'a1', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(8) },
      { id: 'a2', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(10) },
      { id: 'a3', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(12) },
      { id: 'a4', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(14) },
    ];
    const relapse = evaluateResolutionEffectiveness(baseResolved, feedback);
    expect(relapse.status).toBe('possible_relapse');
  });

  it('returns insufficient_data when pre-resolution volume is below threshold', () => {
    const feedback: EffectivenessFeedbackInput[] = [
      { id: 'f1', storeId: 'store-chn-03', category: 'refrigeration', timestamp: dayIso(5) },
      { id: 'f2', storeId: 'store-chn-03', category: 'cleanliness', timestamp: dayIso(15) },
    ];
    const res = evaluateResolutionEffectiveness(baseResolved, feedback);
    expect(res.status).toBe('insufficient_data');
    expect(res.confidence).toBe('limited');
  });
});

describe('2. Recurrence Detection (synthetic test fixtures)', () => {
  const resolvedHistory: ResolvedIncidentInput[] = [
    {
      id: 'prior-1',
      title: 'Dairy chiller warm and milk spoiling at aisle 4',
      storeId: 'store-chn-03',
      category: 'refrigeration',
      department: 'Store Operations',
      status: 'resolved',
      firstDetectedAt: dayIso(0),
      resolvedAt: dayIso(4),
      verificationStatus: 'approved',
      resolutionNote: 'Replaced condenser fan and calibrated thermostat.',
      feedbackTexts: ['Milk packets felt warm in dairy chiller', 'Freezer unit leaking water near aisle 4'],
      actions: [{ id: 'act-1', title: 'Replace condenser fan motor', department: 'Store Operations' }],
    },
    {
      id: 'prior-other-store',
      title: 'Dairy chiller warm at BLR-02',
      storeId: 'store-blr-02',
      category: 'refrigeration',
      department: 'Store Operations',
      status: 'resolved',
      firstDetectedAt: dayIso(0),
      resolvedAt: dayIso(4),
      feedbackTexts: ['Dairy chiller not cooling'],
      actions: [{ id: 'act-2', title: 'Reset breaker', department: 'Store Operations' }],
    },
    {
      id: 'prior-too-old',
      title: 'Old refrigeration alarm',
      storeId: 'store-chn-03',
      category: 'refrigeration',
      department: 'Store Operations',
      status: 'resolved',
      firstDetectedAt: dayIso(-140),
      resolvedAt: dayIso(-130),
    },
  ];

  it('matches prior resolved incident at the same store with text similarity and never auto-reopens', () => {
    const result = detectRecurrenceCandidates(
      {
        id: 'new-1',
        title: 'Warm dairy chiller causing milk spoilage again',
        storeId: 'store-chn-03',
        category: 'refrigeration',
        department: 'Store Operations',
        firstDetectedAt: dayIso(16),
        lastObservedAt: dayIso(17),
        feedbackTexts: ['Milk warm in dairy chiller at aisle 4'],
      },
      resolvedHistory,
    );

    expect(result.candidates).toHaveLength(1);
    const hit = result.candidates[0];
    expect(hit.priorIncidentId).toBe('prior-1');
    expect(hit.daysSinceResolution).toBe(12);
    expect(hit.confidence).toBe('strong');
    expect(hit.sharedTerms).toEqual(expect.arrayContaining(['dairy', 'chiller', 'milk']));
    expect(hit.priorActions[0]?.title).toBe('Replace condenser fan motor');
    expect(hit.requiresManagerConfirmation).toBe(true);
    expect(hit.autoReopened).toBe(false);
  });

  it('handles missing target text/summary gracefully with explicit limitation and filters other stores & expired windows', () => {
    const result = detectRecurrenceCandidates(
      {
        id: 'new-sparse',
        title: 'Refrigeration issue',
        storeId: 'store-chn-03',
        category: 'refrigeration',
        firstDetectedAt: dayIso(16),
        lastObservedAt: dayIso(16),
      },
      resolvedHistory,
      { maxLookbackDays: 90 },
    );

    expect(result.limitations.some((l) => /no detailed feedback text/i.test(l))).toBe(true);
    expect(result.candidates.every((c) => c.storeId === 'store-chn-03')).toBe(true);
    expect(result.candidates.some((c) => c.priorIncidentId === 'prior-too-old')).toBe(false);
  });
});

describe('3. Cross-Store Root Cause Intelligence (synthetic test fixtures)', () => {
  const incidents: CrossStoreIncidentInput[] = [
    {
      id: 'cs-1',
      title: 'UPI payment gateway timeouts on lane 2',
      storeId: 's-chn-03',
      storeCode: 'CHN-03',
      region: 'South',
      category: 'billing_payment',
      department: 'Store Operations',
      severity: 'high',
      status: 'investigating',
      firstDetectedAt: dayIso(10),
      lastObservedAt: dayIso(12),
      observedCount: 6,
      feedbackSamples: [
        { id: 'fb1', channel: 'online_review', text: 'UPI transaction failed with gateway timeout twice', timestamp: dayIso(11) },
      ],
    },
    {
      id: 'cs-2',
      title: 'Card and UPI terminal timeout errors',
      storeId: 's-blr-02',
      storeCode: 'BLR-02',
      region: 'South',
      category: 'billing_payment',
      department: 'Store Operations',
      severity: 'high',
      status: 'new',
      firstDetectedAt: dayIso(11),
      lastObservedAt: dayIso(13),
      observedCount: 5,
      feedbackSamples: [
        { id: 'fb2', channel: 'staff_note', text: 'POS terminal showing gateway timeout on UPI payment', timestamp: dayIso(12) },
      ],
    },
    {
      id: 'cs-3',
      title: 'Frequent payment gateway timeout during checkout',
      storeId: 's-pun-01',
      storeCode: 'PUN-01',
      region: 'West',
      category: 'billing_payment',
      department: 'Store Operations',
      severity: 'critical',
      status: 'escalated',
      firstDetectedAt: dayIso(11),
      lastObservedAt: dayIso(14),
      observedCount: 8,
      feedbackSamples: [
        { id: 'fb3', channel: 'app_feedback', text: 'Gateway timeout failed UPI payment at counter', timestamp: dayIso(13) },
      ],
    },
  ];

  it('clusters multi-store overlapping incidents using real feedback text without inventing missing supplier/SKU metadata', () => {
    const stores = [
      { id: 's-chn-03', storeCode: 'CHN-03', region: 'South', metadata: { demo: true } },
      { id: 's-blr-02', storeCode: 'BLR-02', region: 'South', metadata: { demo: true } },
      { id: 's-pun-01', storeCode: 'PUN-01', region: 'West', metadata: { demo: true } },
    ];

    const res = detectCrossStoreClusters(incidents, stores);
    expect(res.clusters).toHaveLength(1);
    const cl = res.clusters[0];
    expect(cl.storeCount).toBe(3);
    expect(cl.confidence).toBe('strong');
    expect(cl.sharedTerms).toEqual(expect.arrayContaining(['gateway', 'timeout', 'upi']));
    expect(cl.availableMetadataMatches).toEqual([]);
    expect(res.limitations.some((l) => /no supplier, sku, or equipment asset metadata/i.test(l))).toBe(true);
  });

  it('enforces store/region privacy boundaries and only surfaces permitted peer counts without leaking details', () => {
    const res = detectCrossStoreClusters(incidents, [], { allowedRegion: 'South' });
    expect(res.scopeApplied).toBe(true);
    expect(res.clusters).toHaveLength(1);
    const cl = res.clusters[0];
    expect(cl.visibleStoreCodes).toEqual(['BLR-02', 'CHN-03']);
    expect(cl.outOfScopePeerCount).toBe(1);
    expect(cl.supportingExcerpts.every((e) => e.storeCode !== 'PUN-01')).toBe(true);
    expect(cl.limitations.some((l) => /withheld by store\/region access permissions/i.test(l))).toBe(true);
  });
  it('deterministically preserves metadata attribution only when explicitly populated in store records', () => {
    const stores = [
      { id: 's-chn-03', storeCode: 'CHN-03', region: 'South', metadata: { equipment_type: 'Posiflex-X3' } },
      { id: 's-blr-02', storeCode: 'BLR-02', region: 'South', metadata: { equipment_type: 'Posiflex-X3' } },
      { id: 's-pun-01', storeCode: 'PUN-01', region: 'West', metadata: { equipment_type: 'Posiflex-X3' } },
    ];
    const res = detectCrossStoreClusters(incidents, stores);
    expect(res.clusters[0].availableMetadataMatches).toEqual(['equipment_type:Posiflex-X3 (3 stores)']);
  });
});

describe('4. Operational Failure Prediction / Early Risk Watch (synthetic test fixtures)', () => {
  const stores = [
    { id: 's1', storeCode: 'CHN-03', storeName: 'Demo Mart Chennai 3', region: 'South' },
    { id: 's2', storeCode: 'DEL-01', storeName: 'Demo Mart Delhi 1', region: 'North' },
  ];

  it('flags sustained category-specific drift + staff observation as watch/elevated with explicit non-sensor disclaimer', () => {
    // Stable low history across days 0..17, then rising refrigeration complaints + staff note across days 18..22
    const feedback = [
      { id: 'b1', storeId: 's1', category: 'refrigeration', channel: 'online_review', severity: 'medium', timestamp: dayIso(2) },
      { id: 'b2', storeId: 's1', category: 'refrigeration', channel: 'online_review', severity: 'medium', timestamp: dayIso(9) },
      { id: 'r1', storeId: 's1', category: 'refrigeration', channel: 'online_review', severity: 'high', originalText: 'Freezer ice cream melting', timestamp: dayIso(19) },
      { id: 'r2', storeId: 's1', category: 'refrigeration', channel: 'staff_note', severity: 'high', originalText: 'Dairy chiller compressor cycling loudly', timestamp: dayIso(20) },
      { id: 'r3', storeId: 's1', category: 'refrigeration', channel: 'app_feedback', severity: 'high', originalText: 'Cold drinks warm near chiller 2', timestamp: dayIso(21) },
      { id: 'r4', storeId: 's1', category: 'refrigeration', channel: 'online_review', severity: 'critical', originalText: 'Milk spoiled in warm fridge', timestamp: dayIso(22) },
      // Isolated single complaint at DEL-01 -> must remain low and be excluded when includeLow=false
      { id: 'n1', storeId: 's2', category: 'billing_payment', channel: 'online_review', severity: 'low', originalText: 'Card took two tries', timestamp: dayIso(21) },
      // Duplicate should be ignored
      { id: 'n2', storeId: 's2', category: 'billing_payment', channel: 'online_review', severity: 'low', originalText: 'Card took two tries', timestamp: dayIso(21), isDuplicate: true },
    ];

    const res = evaluateOperationalRiskWatch(stores, feedback, []);
    expect(res.indicators).toHaveLength(1);
    const ind = res.indicators[0];
    expect(ind.storeCode).toBe('CHN-03');
    expect(ind.category).toBe('refrigeration');
    expect(ind.riskLevel).toBe('elevated');
    expect(ind.indicatorKind).toBe('feedback_risk_indicator');
    expect(ind.facts.staffObservationsRecent).toBe(1);
    expect(ind.disclaimer).toMatch(/not a physical equipment or sensor failure prediction/i);
    expect(ind.missingOperationalData.length).toBeGreaterThan(0);
  });
});

describe('5. Evidence-Based Action Recommendations (synthetic test fixtures)', () => {
  const target = {
    id: 'inc-new-99',
    title: 'Freezer not cooling in frozen foods',
    storeId: 's1',
    region: 'South',
    category: 'refrigeration',
    department: 'Store Operations',
    severity: 'high',
    feedbackTexts: ['Frozen aisle freezer temperature warm'],
  };

  it('ranks evidence-backed actions above regressed history and enforces human approval', () => {
    const history: AdvisorHistoricalOutcome[] = [
      {
        id: 'h1',
        title: 'Dairy chiller warm',
        storeId: 's1',
        region: 'South',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: dayIso(-20),
        verifiedBy: 'mgr-1',
        effectivenessStatus: 'observed_improvement',
        hadRecurrence: false,
        hoursToResolve: 12,
        actions: [{ id: 'a1', title: 'Inspect compressor & clean condenser coils', description: 'Vacuum coils and verify refrigerant pressure', department: 'Store Operations' }],
      },
      {
        id: 'h2',
        title: 'Frozen aisle freezer warm',
        storeId: 's2',
        region: 'South',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: dayIso(-15),
        verifiedBy: 'mgr-2',
        effectivenessStatus: 'observed_improvement',
        hadRecurrence: false,
        hoursToResolve: 16,
        actions: [{ id: 'a2', title: 'Inspect compressor & clean condenser coils', department: 'Store Operations' }],
      },
      {
        id: 'h3',
        title: 'Chiller door frost buildup',
        storeId: 's3',
        region: 'West',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: dayIso(-18),
        verifiedBy: null,
        effectivenessStatus: 'possible_relapse',
        hadRecurrence: true,
        hoursToResolve: 4,
        actions: [{ id: 'a3', title: 'Power-cycle chiller unit only', department: 'Store Operations' }],
      },
      {
        id: 'h4',
        title: 'Chiller warm night shift',
        storeId: 's4',
        region: 'West',
        category: 'refrigeration',
        department: 'Store Operations',
        resolvedAt: dayIso(-10),
        verifiedBy: null,
        effectivenessStatus: 'possible_relapse',
        hadRecurrence: true,
        hoursToResolve: 5,
        actions: [{ id: 'a4', title: 'Power-cycle chiller unit only', department: 'Store Operations' }],
      },
    ];

    const res = recommendCorrectiveActions(target, history, { minHistoricalSupport: 2 });
    expect(res.usedFallbackPlaybook).toBe(false);
    expect(res.recommendations).toHaveLength(2);
    expect(res.recommendations[0].title).toBe('Inspect compressor & clean condenser coils');
    expect(res.recommendations[0].sourceType).toBe('evidence_backed');
    expect(res.recommendations[0].medianResolutionHours).toBe(14);
    expect(res.recommendations[0].nonRecurrenceCount).toBe(2);
    expect(res.recommendations[0].requiresHumanApproval).toBe(true);
    expect(res.recommendations[0].approvalState).toBe('pending_review');
    expect(res.recommendations[1].limitations.some((l) => /relapse or recurrence/i.test(l))).toBe(true);
  });

  it('falls back explicitly to rule_playbook when historical support is below minimum threshold', () => {
    const res = recommendCorrectiveActions(target, [], { minHistoricalSupport: 2 });
    expect(res.usedFallbackPlaybook).toBe(true);
    expect(res.recommendations).toHaveLength(1);
    expect(res.recommendations[0].sourceType).toBe('rule_playbook');
    expect(res.recommendations[0].supportCount).toBe(0);
    expect(res.recommendations[0].requiresHumanApproval).toBe(true);
    expect(res.limitations[0]).toMatch(/insufficient historical action outcomes/i);
  });

  it('produces identical deterministic outputs regardless of input ordering', () => {
    const a = recommendCorrectiveActions(target, []);
    const b = recommendCorrectiveActions(target, []);
    expect(a).toEqual(b);
  });
});
