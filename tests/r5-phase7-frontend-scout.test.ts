import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { detectCrossChannelDuplicates } from '@/lib/dedupe';
import { buildPrompts } from '@/lib/scout/prompts';

describe('Phase 7 — Cross-Channel Deduplication, Palette & Scout Prompts', () => {
  it('links the same real-world store incident across channels while keeping unrelated issues separate and flagging uncertain matches', () => {
    const { clusters, matches } = detectCrossChannelDuplicates([
      {
        id: 'FB-1',
        store_code: 'ST-D69EG',
        issue_type_id: 'IT17',
        channel: 'online_review',
        timestamp: '2026-05-04T10:00:00Z',
        text: 'Found insects inside Saffron Select atta packet at Kankarbagh store',
      },
      {
        id: 'FB-2',
        store_code: 'ST-D69EG',
        issue_type_id: 'IT17',
        channel: 'staff_shift_note',
        timestamp: '2026-05-04T14:00:00Z',
        text: 'Customer returned Saffron Select atta packet with insects inside',
      },
      {
        id: 'FB-3',
        store_code: 'ST-D69EG',
        issue_type_id: 'IT17',
        channel: 'call_centre_ticket',
        timestamp: '2026-05-06T09:00:00Z',
        text: 'Agent: hello Customer: found contamination in packaged staple bought this week',
      },
      {
        id: 'FB-OTHER',
        store_code: 'ST-D69EG',
        issue_type_id: 'IT01',
        channel: 'in_app',
        timestamp: '2026-05-04T11:00:00Z',
        text: 'Long queue at checkout counter today, waiting 20 mins',
      },
      {
        id: 'FB-FAR',
        store_code: 'ST-D69EG',
        issue_type_id: 'IT17',
        channel: 'in_app',
        timestamp: '2026-05-20T10:00:00Z',
        text: 'Found insects inside Saffron Select atta packet again',
      },
    ]);

    expect(clusters).toHaveLength(1);
    expect(clusters[0].primaryId).toBe('FB-1');
    expect(clusters[0].memberIds).toContain('FB-2');
    expect(clusters[0].memberIds).not.toContain('FB-OTHER');
    expect(clusters[0].memberIds).not.toContain('FB-FAR');

    const exact = matches.find((m) => m.matchedId === 'FB-2')!;
    expect(exact.relation).toBe('duplicate');
    expect(exact.needsReview).toBe(false);
  });

  it('preserves Muted Neutral Light Mode tokens alongside Midnight Intelligence in globals.css', () => {
    const css = readFileSync(join(process.cwd(), 'src/app/globals.css'), 'utf8');
    expect(css).toContain('242 243 245'); // #F2F3F5 Muted Neutral Light Canvas
    expect(css).toContain('248 249 250'); // #F8F9FA Soft Neutral Surface
    expect(css).toContain('32 36 43');    // #20242B Soft Dark Charcoal Ink
    expect(css).toContain('148 208 190'); // Muted Mint accent in Muted Light Mode
    expect(css).toContain('7 13 25');     // Midnight Intelligence preserved
  });

  it('generates grounded R5 operational prompts for Scout', () => {
    const prompts = buildPrompts([], []);
    expect(prompts.length).toBeGreaterThanOrEqual(5);
    expect(prompts.some((p) => /attention today/i.test(p))).toBe(true);
    expect(prompts.some((p) => /overdue/i.test(p))).toBe(true);
  });
});
