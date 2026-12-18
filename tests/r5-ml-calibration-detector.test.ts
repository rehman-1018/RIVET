import { describe, it, expect, beforeEach } from 'vitest';
import { classifyR5Feedback, R5_MODEL_VERSION } from '@/lib/r5-classifier';
import {
  capFlagsPerWeek,
  detectR5WeeklyFlags,
  R5_FLAG_BUDGET_PER_WEEK,
  type R5DetectorFeedbackRow,
  type R5DetectorStoreRow,
} from '@/lib/r5-detector';
import { buildRegionalWeeklyBrief } from '@/lib/brief';
import { demoPassword } from '@/demo';
import {
  checkRateLimitDistributed,
  currentRateLimitMode,
  resetRateLimitsForTest,
} from '@/lib/rate-limit';

describe('R5 Calibration, Weekly 3-Flag Cap Detector & Hardening', () => {
  beforeEach(() => {
    resetRateLimitsForTest();
  });

  it('reports OOF-temperature-scaled calibration for model predictions and heuristic_fallback when no vocab matches', () => {
    const mlPred = classifyR5Feedback({
      text: 'Freezer not cooling at Saffron Market Kothrud and curd turned sour',
      channel: 'online_review',
      storeCode: 'ST-NWRDO',
    });
    expect(mlPred.issue_type_id).toBe('IT10');
    expect(mlPred.calibration).toBe('oof_temperature_scaled');
    expect(mlPred.model_version).toBe(R5_MODEL_VERSION);
    expect(mlPred.confidence).toBeGreaterThan(0.5);
    expect(mlPred.confidence).toBeLessThanOrEqual(1);

    const fbPred = classifyR5Feedback({
      text: 'zzqxyvw 999888777',
      channel: 'in_app',
      storeCode: 'ST-NWRDO',
    });
    expect(fbPred.calibration).toBe('heuristic_fallback');
    expect(fbPred.issue_type_id).toBe('NI02');
  });

  it('enforces strict max 3 flags per week, >= 2 evidence IDs, and causal week cutoff in TypeScript detector', () => {
    const stores: R5DetectorStoreRow[] = Array.from({ length: 8 }, (_, i) => ({
      store_code: `ST-T0${i + 1}`,
      store_name: `Saffron Market Loc${i + 1}`,
      avg_weekly_footfall: 10000,
    }));

    const w1 = '2026-04-06';
    const w2 = '2026-04-13';
    const w3 = '2026-04-20';

    const feedback: R5DetectorFeedbackRow[] = [];
    // Week 1: quiet baseline (1 minor report at ST-T01 only)
    feedback.push({
      feedback_id: 'FB-BASE-1',
      created_at: `${w1}T10:00:00`,
      store_id: 'ST-T01',
      channel: 'in_app',
      text: 'Milk out of stock',
      issue_type_id: 'IT14',
      confidence: 0.9,
    });

    // Week 2: 6 different stores spike strongly on distinct issues -> detector must cap strictly at 3 flags!
    const issues = ['IT10', 'IT17', 'IT06', 'IT08', 'IT16', 'IT14'] as const;
    for (let s = 0; s < 6; s++) {
      for (let k = 0; k < 4; k++) {
        feedback.push({
          feedback_id: `FB-W2-${s}-${k}`,
          created_at: `2026-04-${13 + k}T12:00:00`,
          store_id: `ST-T0${s + 1}`,
          channel: k % 2 === 0 ? 'online_review' : 'staff_shift_note',
          text: `Issue burst ${s} sample ${k}`,
          issue_type_id: issues[s],
          confidence: 0.92,
        });
      }
    }
    // Non-issues must never emit flags even if frequent
    for (let k = 0; k < 6; k++) {
      feedback.push({
        feedback_id: `FB-NI-${k}`,
        created_at: `2026-04-14T12:00:00`,
        store_id: 'ST-T07',
        channel: 'online_review',
        text: 'Great store love saffron',
        issue_type_id: 'NI01',
        confidence: 0.95,
      });
    }
    // Week 3 future burst must NOT affect week 2 output when running causally
    for (let k = 0; k < 5; k++) {
      feedback.push({
        feedback_id: `FB-W3-${k}`,
        created_at: `${w3}T12:00:00`,
        store_id: 'ST-T08',
        channel: 'in_app',
        text: 'Future issue burst',
        issue_type_id: 'IT10',
        confidence: 0.95,
      });
    }

    const flagsW2Only = detectR5WeeklyFlags({
      feedback: feedback.filter((r) => r.created_at < `${w3}T00:00:00`),
      stores,
      allWeeks: [w1, w2],
      targetWeeks: [w2],
    });
    const flagsWithFutureW2 = detectR5WeeklyFlags({
      feedback,
      stores,
      allWeeks: [w1, w2, w3],
      targetWeeks: [w2],
    });

    expect(R5_FLAG_BUDGET_PER_WEEK).toBe(3);
    expect(flagsW2Only.length).toBeLessThanOrEqual(3);
    expect(flagsW2Only.length).toBeGreaterThanOrEqual(1);
    expect(flagsW2Only).toEqual(flagsWithFutureW2);
    for (const fl of flagsW2Only) {
      expect(fl.evidence_feedback_ids.length).toBeGreaterThanOrEqual(2);
      expect(['NI01', 'NI02', 'NI03']).not.toContain(fl.issue_type_id);
    }
  });

  it('caps regional weekly brief flags at max 3 per week via capFlagsPerWeek', () => {
    const rawFlags = Array.from({ length: 6 }, (_, i) => ({
      as_of_week_start: '2026-05-04',
      store_code: `ST-0${i + 1}`,
      store_name: `Store ${i + 1}`,
      region: 'West',
      issue_type_id: `IT0${i + 1}`,
      confidence: 0.5 + i * 0.05,
      evidence_feedback_ids: [`FB-${i}A`, `FB-${i}B`],
    }));
    const capped = capFlagsPerWeek(rawFlags);
    expect(capped).toHaveLength(3);
    expect(capped.map((f) => f.confidence)).toEqual([0.75, 0.7, 0.65]);

    const brief = buildRegionalWeeklyBrief({
      region: 'West',
      weekStart: '2026-05-04',
      feedback: [],
      flags: rawFlags,
    });
    expect(brief.emergingFlags).toHaveLength(3);
  });

  it('requires DEMO_PASSWORD explicitly (no hardcoded fallback) and reports honest rate-limit mode', async () => {
    expect(() => demoPassword({})).toThrow(/DEMO_PASSWORD is not set/);
    expect(demoPassword({ DEMO_PASSWORD: 'CustomTestPassword!99' })).toBe('CustomTestPassword!99');
    expect(currentRateLimitMode()).toBe('in_memory_single_instance');

    const r1 = await checkRateLimitDistributed('hardening-rl-key', { limit: 2, windowMs: 60_000 }, 1000);
    const r2 = await checkRateLimitDistributed('hardening-rl-key', { limit: 2, windowMs: 60_000 }, 1001);
    const r3 = await checkRateLimitDistributed('hardening-rl-key', { limit: 2, windowMs: 60_000 }, 1002);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r3.ok).toBe(false);
  });
});
