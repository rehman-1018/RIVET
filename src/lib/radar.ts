import { ACTIVE_STATUSES } from './filters';
import type { IncidentRow, StoreLite } from './dashboard';

/** Deterministic, explainable store health: start at 100 and subtract fixed penalties. No model is involved. */
export const HEALTH_RULE = 'Health starts at 100. Each active incident subtracts by severity (critical 30, high 15, medium 7, low 3); each emerging signal subtracts 5; each overdue action subtracts 4. Floor 0. Healthy ≥ 75, Watch 50–74, At risk < 50.';
const PENALTY = { critical: 30, high: 15, medium: 7, low: 3 } as const;
export type Band = 'healthy' | 'watch' | 'risk';
export const band = (score: number): Band => (score >= 75 ? 'healthy' : score >= 50 ? 'watch' : 'risk');

export interface StoreHealth { store_code: string; store_name: string; region: string; score: number; band: Band; active: number; critical: number; signals: number; overdue: number; top: { id: string; title: string; severity: string } | null }
const RANK = { critical: 3, high: 2, medium: 1, low: 0 } as const;

export function computeRadar(stores: StoreLite[], incidents: IncidentRow[], overdue: Map<string, number>) {
  const rows: StoreHealth[] = stores.map((s) => {
    const active = incidents.filter((i) => i.store_code === s.store_code && ACTIVE_STATUSES.includes(i.status));
    const od = active.reduce((n, i) => n + (overdue.get(i.id) ?? 0), 0);
    const signals = active.filter((i) => i.is_signal).length;
    const raw = 100 - active.reduce((n, i) => n + PENALTY[i.severity], 0) - signals * 5 - od * 4;
    const score = Math.max(0, raw);
    const top = [...active].sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.priority_score - a.priority_score)[0];
    return { store_code: s.store_code, store_name: s.store_name, region: s.region, score, band: band(score), active: active.length, critical: active.filter((i) => i.severity === 'critical').length, signals, overdue: od, top: top ? { id: top.id, title: top.title, severity: top.severity } : null };
  }).sort((a, b) => a.score - b.score || a.store_code.localeCompare(b.store_code));
  const regions = [...new Set(rows.map((r) => r.region))].sort().map((region) => {
    const rs = rows.filter((r) => r.region === region);
    return { region, stores: rs.length, avg: Math.round(rs.reduce((n, r) => n + r.score, 0) / rs.length), atRisk: rs.filter((r) => r.band === 'risk').length };
  });
  return { rows, regions, counts: { healthy: rows.filter((r) => r.band === 'healthy').length, watch: rows.filter((r) => r.band === 'watch').length, risk: rows.filter((r) => r.band === 'risk').length } };
}
