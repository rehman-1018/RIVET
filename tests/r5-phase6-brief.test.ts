import { describe, it, expect } from 'vitest';
import { buildRegionalWeeklyBrief, R5_REGIONS, weeklyBriefMarkdown, type WeeklyFeedbackInput } from '@/lib/brief';

const makeFb = (o: Partial<WeeklyFeedbackInput> & { feedback_id: string; region: string; created_at: string; issue_type_id: string }): WeeklyFeedbackInput => ({
  store_code: o.store_code ?? 'ST-001',
  store_name: o.store_name ?? 'Saffron Market Sample',
  channel: o.channel ?? 'in_app',
  severity: o.severity ?? 'medium',
  actionable_flag: o.actionable_flag ?? 1,
  original_text: o.original_text ?? 'Specific issue quote recorded in store.',
  ...o,
});

describe('Phase 6 — Five Regional Weekly Intelligence Briefs', () => {
  it('supports all 5 official regions (North, South, East, West, Central) with strict week isolation and WoW trends', () => {
    expect(R5_REGIONS).toEqual(['North', 'South', 'East', 'West', 'Central']);

    const feedback: WeeklyFeedbackInput[] = [
      // Target week: 2026-05-04..2026-05-10 in East
      makeFb({ feedback_id: 'FB-E1', region: 'East', created_at: '2026-05-05T10:00:00Z', issue_type_id: 'IT17', severity: 'high', store_code: 'ST-D69EG', store_name: 'Saffron Market Kankarbagh', original_text: 'keeda inside atta pack' }),
      makeFb({ feedback_id: 'FB-E2', region: 'East', created_at: '2026-05-06T12:00:00Z', issue_type_id: 'IT17', severity: 'high', store_code: 'ST-D69EG', store_name: 'Saffron Market Kankarbagh', original_text: 'insect in rava packet' }),
      makeFb({ feedback_id: 'FB-E3', region: 'East', created_at: '2026-05-07T09:00:00Z', issue_type_id: 'IT14', severity: 'low', store_code: 'ST-001JY', store_name: 'Saffron Market Gariahat', original_text: 'Milk out of stock by 9am' }),
      // Non-issue in target week must be ignored from actionable top issues
      makeFb({ feedback_id: 'FB-NI1', region: 'East', created_at: '2026-05-07T14:00:00Z', issue_type_id: 'NI01', severity: 'low', actionable_flag: 0, original_text: 'Very good store!' }),
      // Previous week: 2026-04-27..2026-05-03 in East (2 IT14 reports -> down trend vs 1)
      makeFb({ feedback_id: 'FB-P1', region: 'East', created_at: '2026-04-28T10:00:00Z', issue_type_id: 'IT14' }),
      makeFb({ feedback_id: 'FB-P2', region: 'East', created_at: '2026-04-29T10:00:00Z', issue_type_id: 'IT14' }),
      // Future week: 2026-05-11 must NEVER leak into 2026-05-04 brief
      makeFb({ feedback_id: 'FB-FUT', region: 'East', created_at: '2026-05-12T10:00:00Z', issue_type_id: 'IT08', severity: 'critical' }),
      // Different region
      makeFb({ feedback_id: 'FB-N1', region: 'North', created_at: '2026-05-06T11:00:00Z', issue_type_id: 'IT01', store_code: 'ST-NPYQ5', store_name: 'Saffron Hyper Sohna Road' }),
    ];

    const flags = [
      {
        as_of_week_start: '2026-05-04',
        store_code: 'ST-D69EG',
        store_name: 'Saffron Market Kankarbagh',
        region: 'East',
        issue_type_id: 'IT17',
        confidence: 0.72,
        evidence_feedback_ids: ['FB-E1', 'FB-E2'],
      },
    ];

    const eastBrief = buildRegionalWeeklyBrief({ region: 'East', weekStart: '2026-05-04', feedback, flags });
    expect(eastBrief.region).toBe('East');
    expect(eastBrief.weekStart).toBe('2026-05-04');
    expect(eastBrief.weekEnd).toBe('2026-05-10');
    expect(eastBrief.actionableCount).toBe(3);
    expect(eastBrief.prevActionableCount).toBe(2);
    expect(eastBrief.emergingFlags).toHaveLength(1);
    expect(eastBrief.topIssues.map((i) => i.issue_type_id)).toEqual(['IT17', 'IT14']);
    expect(eastBrief.topIssues[0]).toMatchObject({
      owner_function: 'Merchandising',
      severity: 'high',
      trend: 'up',
      trendDelta: 2,
      emergingFlagged: true,
      evidenceIds: ['FB-E1', 'FB-E2'],
    });
    expect(eastBrief.topIssues[1]).toMatchObject({
      owner_function: 'Supply Chain',
      trend: 'down',
      trendDelta: -1,
    });
    expect(weeklyBriefMarkdown(eastBrief)).toContain('IT17: Foreign object / contamination in product');
    expect(weeklyBriefMarkdown(eastBrief)).toContain('FB-E1');
  });
});
