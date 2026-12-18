import type { Filters } from './filters';
/** Build a query string from the current filters plus overrides; undefined/empty values are dropped. */
export function qs(f: Partial<Filters>, over: Record<string, string | undefined> = {}) {
  const base: Record<string, string | undefined> = { region: f.region, store: f.store, range: f.range, q: f.q, severity: f.severity, department: f.department, category: f.category, status: f.status, sort: f.sort, page: f.page && f.page > 1 ? String(f.page) : undefined };
  const all = { ...base, ...over }; const p = new URLSearchParams();
  Object.entries(all).forEach(([k, v]) => { if (v && !(k === 'range' && v === '30d') && !(k === 'status' && v === 'active') && !(k === 'sort' && v === 'detected')) p.set(k, v); });
  const s = p.toString(); return s ? `?${s}` : '';
}
