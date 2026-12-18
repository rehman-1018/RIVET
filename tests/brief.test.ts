import { describe, it, expect } from 'vitest';
import { buildBrief, incidentsCsv } from '@/lib/brief';
const i = (o: any) => ({ id: o.id, title: o.t ?? 'T' + o.id, store_name: 'S', store_code: 'S1', region: o.r ?? 'N', category: o.c ?? 'refrigeration', severity: o.sev, status: o.st ?? 'new', observed_count: 4, is_signal: !!o.sig, priority_score: o.p ?? 0, first_detected_at: 'a', last_observed_at: 'b' }) as any;
describe('intelligence brief', () => {
  it('ranks by severity then priority, counts only facts, and filters by region', () => {
    const b = buildBrief([i({ id: '1', sev: 'high', p: 5 }), i({ id: '2', sev: 'critical', sig: true }), i({ id: '3', sev: 'high', p: 9 }), i({ id: '4', sev: 'low', st: 'resolved' }), i({ id: '5', sev: 'critical', r: 'S' })], new Map([['3', 1]]), { region: 'N' });
    expect(b.priority.map((p) => p.id)).toEqual(['2', '3', '1']);
    expect(b.facts).toEqual({ active: 3, critical: 1, signals: 1, overdueActions: 1, resolved: 1 });
    expect(b.headline).toBe('3 active incidents, 1 critical, 1 emerging signal, 1 overdue action.');
    expect(b.priority[0].recommendation).toMatch(/cold-chain/);
  });
  it('empty scope says so', () => { expect(buildBrief([], new Map()).headline).toBe('No active incidents.'); });
  it('CSV neutralises formula injection, quotes commas, orders by priority, and marks resolved status', () => {
    const csv = incidentsCsv([
      { ...i({ id: '1', sev: 'low', t: '=HYPERLINK("x"),evil', st: 'resolved' }), priority: 'P4', resolved_at: '2026-12-18T10:00:00Z' },
      { ...i({ id: '2', sev: 'critical', p: 90 }), priority: 'P1' },
    ]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toContain('priority_rank,priority');
    expect(lines[0]).toContain('resolution_state,status,resolved_at');
    expect(lines[1]).toContain(',P1,');
    expect(lines[1]).toContain(',ACTIVE,');
    expect(lines[2]).toContain('RESOLVED (2026-12-18)');
    expect(lines[2]).toContain(`"'=HYPERLINK(""x""),evil"`);
  });
});
