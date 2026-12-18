export const RANGES = { '7d': 7, '14d': 14, '30d': 30, '90d': 90, '365d': 365 } as const;
export type RangeKey = keyof typeof RANGES;
export const SEVERITIES = ['low', 'medium', 'high', 'critical'] as const;
export const DEPARTMENTS = ['Store Operations', 'Supply Chain', 'Merchandising', 'Digital', 'HR'] as const;
export const STATUSES = ['new', 'acknowledged', 'investigating', 'escalated', 'resolved', 'dismissed'] as const;
export const SORTS = ['detected', 'anomaly', 'priority', 'lead', 'count'] as const;
export type SortKey = (typeof SORTS)[number];
export interface Filters { region?: string; store?: string; range: RangeKey; q?: string; severity?: string; department?: string; category?: string; status: string; sort: SortKey; page: number }
type SP = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const oneOf = <T extends readonly string[]>(v: string | undefined, allowed: T): T[number] | undefined => (v && (allowed as readonly string[]).includes(v) ? v : undefined);

export function parseFilters(sp: SP, categories: readonly string[] = []): Filters {
  const range = (oneOf(one(sp.range), Object.keys(RANGES) as RangeKey[]) ?? '30d') as RangeKey;
  const page = Math.max(1, parseInt(one(sp.page) ?? '1', 10) || 1);
  const status = one(sp.status);
  return {
    region: one(sp.region)?.slice(0, 40), store: one(sp.store)?.slice(0, 20), range, q: one(sp.q)?.slice(0, 80),
    severity: oneOf(one(sp.severity), SEVERITIES), department: oneOf(one(sp.department), DEPARTMENTS),
    category: categories.length ? oneOf(one(sp.category), categories) : one(sp.category)?.slice(0, 40),
    status: status === 'all' || (status && (STATUSES as readonly string[]).includes(status)) ? status : 'active',
    sort: oneOf(one(sp.sort), SORTS) ?? 'detected', page,
  };
}
export function rangeBounds(range: RangeKey, now: Date = new Date()) {
  return { from: new Date(now.getTime() - RANGES[range] * 864e5), to: now };
}
export const ACTIVE_STATUSES = ['new', 'acknowledged', 'investigating', 'escalated'];
