import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyR5Feedback } from '@/lib/r5-classifier';
import { DEFAULT_CONFIG, DEFAULT_ROUTING, processFeedback, type StoreRef } from '@/pipeline';
import { checkRateLimitDistributed } from '@/lib/rate-limit';

const STORES: StoreRef[] = [
  { store_code: 'CHN-01', store_name: 'Saffron Express Mylapore', region: 'South' },
];

describe('P1 Hardening — Critical Recall, Routing Taxonomy & Distributed Rate Limits', () => {
  it('promotes unnegated emergency physical/fire/gas hazards to critical while respecting negations', () => {
    const hazards = [
      'Electrical sparking near bakery counter with heavy smoke in store Mylapore',
      'Gas leak smell near kitchen exhaust at Saffron Express Mylapore',
      'Ceiling fell near aisle 3 and customer suffered injury in Mylapore',
    ];
    for (const text of hazards) {
      const pred = classifyR5Feedback({ text, channel: 'in_app', storeCode: 'CHN-01', stores: STORES });
      expect(pred.severity).toBe('critical');
    }

    const negated = classifyR5Feedback({
      text: 'Ceiling repair completed on aisle 3, no smoke and no injuries at Mylapore',
      channel: 'staff_shift_note',
      storeCode: 'CHN-01',
      stores: STORES,
    });
    expect(negated.severity).not.toBe('critical');
  });

  it('aligns default pipeline incident department routing with official R5 taxonomy while preserving custom overrides', () => {
    const rows = [
      { store_code: 'CHN-01', channel: 'in_app', text: 'Money debited Rs 950 via UPI but order failed on app', timestamp: '2026-04-08T10:00:00Z' },
      { store_code: 'CHN-01', channel: 'in_app', text: 'Refund pending for 12 days after return', timestamp: '2026-04-08T11:00:00Z' },
      { store_code: 'CHN-01', channel: 'online_review', text: 'Found insects worms inside atta packet bought today', timestamp: '2026-04-08T12:00:00Z' },
      { store_code: 'CHN-01', channel: 'online_review', text: 'Sold expired biscuits past expiry date on shelf', timestamp: '2026-04-08T13:00:00Z' },
    ];
    const res = processFeedback(rows, STORES, DEFAULT_CONFIG);
    const byIssue = new Map(res.items.map((it) => [it.issue_type_id, it.department]));
    expect(byIssue.get('IT27')).toBe('Digital');
    expect(byIssue.get('IT28')).toBe('Digital');
    expect(byIssue.get('IT17')).toBe('Merchandising');
    expect(byIssue.get('IT16')).toBe('Store Operations');

    const customCfg = {
      ...DEFAULT_CONFIG,
      routing: { ...DEFAULT_ROUTING, billing_payment: 'HR' as const },
    };
    const customRes = processFeedback([rows[0]], STORES, customCfg);
    expect(customRes.items[0].department).toBe('HR');
  });

  it('uses checkRateLimitDistributed across API route handlers rather than direct in-memory checkRateLimit calls', async () => {
    const apiDir = path.join(process.cwd(), 'src', 'app', 'api');
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((f) => {
        const p = path.join(d, f);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const routes = walk(apiDir).filter((p) => p.endsWith('route.ts'));
    expect(routes.length).toBeGreaterThan(10);

    for (const file of routes) {
      const content = readFileSync(file, 'utf8');
      if (content.includes('checkRateLimit')) {
        expect(content, `Expected checkRateLimitDistributed in ${file}`).toContain('checkRateLimitDistributed(');
        expect(content, `Found bare checkRateLimit call in ${file}`).not.toMatch(/\bcheckRateLimit\s*\(/);
      }
    }

    const r1 = await checkRateLimitDistributed('p1-test-key', { limit: 1, windowMs: 60_000 }, 1000);
    const r2 = await checkRateLimitDistributed('p1-test-key', { limit: 1, windowMs: 60_000 }, 1001);
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(false);
  });
});
