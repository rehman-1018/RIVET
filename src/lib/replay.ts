import type { IncidentRow } from './dashboard';

export interface ReplayEvent {
  id: string;
  at: string;
  kind: 'detected' | 'signal' | 'resolved';
  incidentId: string;
  title: string;
  store: string;
  storeCode: string;
  region: string;
  category: string;
  department: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  priority: string;
  status: string;
  resolvedAt: string | null;
  observedCount: number;
  leadHours: number | null;
}

export interface CircularTimelineNode extends ReplayEvent {
  ring: 'outer' | 'mid' | 'inner';
  radius: number;
  angleDeg: number;
  x: number;
  y: number;
  isFreshDay: boolean;
}

export interface CircularConnection {
  id: string;
  fromId: string;
  toId: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cx: number;
  cy: number;
  kind: 'lifecycle' | 'store';
}

export type ZoomWindow = 'all' | '14d' | '7d' | 'day';

export interface TimelineFilters {
  storeCode?: string;
  category?: string;
  severity?: string;
  priority?: string;
  zoom?: ZoomWindow;
}

export const dayEnd = (d: string) => Date.parse(d + 'T23:59:59.999Z');
export const isIsoDay = (v: string | undefined): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/** Reconstructs what was knowable on a given day from stored timestamps only. Report counts are NOT recomputed historically (observed_count is the current total). */
export function replayAsOf(incidents: IncidentRow[], asof: string) {
  const t = dayEnd(asof);
  const events: ReplayEvent[] = [];
  const known = incidents.filter((i) => Date.parse(i.first_detected_at) <= t);
  for (const i of known) {
    const base = {
      incidentId: i.id,
      title: i.title,
      store: `${i.store_name} (${i.store_code})`,
      storeCode: i.store_code,
      region: i.region ?? 'Network',
      category: i.category ?? 'other',
      department: i.department ?? 'Store Operations',
      severity: i.severity,
      priority: i.priority ?? 'P3',
      status: i.status ?? 'new',
      resolvedAt: i.resolved_at ?? null,
      observedCount: i.observed_count ?? 1,
    };
    events.push({
      ...base,
      id: `detected:${i.id}:${i.first_detected_at}`,
      at: i.first_detected_at,
      kind: 'detected',
      leadHours: null,
    });
    if (i.is_signal && i.signal_detected_at && Date.parse(i.signal_detected_at) <= t) {
      events.push({
        ...base,
        id: `signal:${i.id}:${i.signal_detected_at}`,
        at: i.signal_detected_at,
        kind: 'signal',
        leadHours: i.detection_lead_hours,
      });
    }
    if (i.resolved_at && Date.parse(i.resolved_at) <= t) {
      events.push({
        ...base,
        id: `resolved:${i.id}:${i.resolved_at}`,
        at: i.resolved_at,
        kind: 'resolved',
        leadHours: null,
      });
    }
  }
  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const open = known.filter((i) => !(i.resolved_at && Date.parse(i.resolved_at) <= t));
  const leads = events.filter((e) => e.kind === 'signal' && e.leadHours !== null).map((e) => e.leadHours as number);
  return {
    events,
    summary: {
      known: known.length,
      open: open.length,
      signals: events.filter((e) => e.kind === 'signal').length,
      resolved: known.length - open.length,
      avgLead: leads.length ? leads.reduce((a, b) => a + b, 0) / leads.length : null,
      leadSample: leads.length,
    },
  };
}

export const shiftDay = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);

const RING_CONFIG: Record<ReplayEvent['kind'], { ring: CircularTimelineNode['ring']; radius: number }> = {
  detected: { ring: 'outer', radius: 210 },
  signal: { ring: 'mid', radius: 158 },
  resolved: { ring: 'inner', radius: 108 },
};

const CX = 280;
const CY = 280;

export function findAdjacentRingNode(
  nodes: CircularTimelineNode[],
  current: CircularTimelineNode,
  direction: 'outward' | 'inward',
): CircularTimelineNode | null {
  const order: CircularTimelineNode['ring'][] = ['outer', 'mid', 'inner'];
  const curRingIdx = order.indexOf(current.ring);
  const step = direction === 'inward' ? 1 : -1;

  for (let offset = 1; offset < order.length; offset += 1) {
    const nextRing = order[(curRingIdx + step * offset + order.length) % order.length];
    const candidates = nodes.filter((n) => n.ring === nextRing);
    if (candidates.length === 0) continue;

    return candidates.reduce((best, cand) => {
      const diffA = Math.abs((((cand.angleDeg - current.angleDeg) % 360) + 540) % 360 - 180);
      const diffB = Math.abs((((best.angleDeg - current.angleDeg) % 360) + 540) % 360 - 180);
      return diffA < diffB ? cand : best;
    }, candidates[0]);
  }
  return null;
}

export function buildCircularTimeline(
  incidents: IncidentRow[],
  asof: string,
  earliest: string,
  filters: TimelineFilters = {},
) {
  const filteredIncidents = incidents.filter((i) => {
    if (filters.storeCode && i.store_code !== filters.storeCode) return false;
    if (filters.category && i.category !== filters.category) return false;
    if (filters.severity && i.severity !== filters.severity) return false;
    if (filters.priority && i.priority !== filters.priority) return false;
    return true;
  });

  const base = replayAsOf(filteredIncidents, asof);
  const zoom = filters.zoom ?? 'all';
  const zoomStartDay =
    zoom === 'day'
      ? asof
      : zoom === '7d'
        ? shiftDay(asof, -6)
        : zoom === '14d'
          ? shiftDay(asof, -13)
          : earliest;

  const minTs = Date.parse((zoomStartDay < earliest ? earliest : zoomStartDay) + 'T00:00:00.000Z');
  const maxTs = Math.max(minTs + 3600_000, dayEnd(asof));

  // Filter events to active zoom window & sort chronologically (oldest -> newest clockwise)
  const visibleEvents = base.events
    .filter((e) => Date.parse(e.at) >= minTs && Date.parse(e.at) <= maxTs)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  // Keep SVG DOM light and legible even on large datasets
  const capped = visibleEvents.length > 96 ? visibleEvents.slice(-96) : visibleEvents;
  const slotCounts = new Map<string, number>();

  const nodes: CircularTimelineNode[] = capped.map((ev) => {
    const t = Date.parse(ev.at);
    const ratio = (t - minTs) / Math.max(1, maxTs - minTs);
    const cfg = RING_CONFIG[ev.kind];
    // Spread only co-located nodes in the same ring + angular bucket so exact MIDPOINT/Q2/Q4 coordinates stay exact
    const bucket = `${cfg.ring}:${Math.round(ratio * 120)}`;
    const collisionIdx = slotCounts.get(bucket) ?? 0;
    slotCounts.set(bucket, collisionIdx + 1);
    const jitterDeg = collisionIdx === 0 ? 0 : (collisionIdx % 2 === 1 ? 1 : -1) * Math.ceil(collisionIdx / 2) * 2.2;
    const jitterR = collisionIdx === 0 ? 0 : ((collisionIdx % 3) - 1) * 9;
    const baseDeg = capped.length === 1 ? 0 : ratio * 360;
    const angleDeg = -90 + baseDeg + jitterDeg;
    const angleRad = (angleDeg * Math.PI) / 180;
    const radius = cfg.radius + jitterR;

    return {
      ...ev,
      ring: cfg.ring,
      radius,
      angleDeg,
      x: Number((CX + Math.cos(angleRad) * radius).toFixed(1)),
      y: Number((CY + Math.sin(angleRad) * radius).toFixed(1)),
      isFreshDay: ev.at.slice(0, 10) === asof,
    };
  });

  // Build real lifecycle connections (detected -> signal -> resolved for same incident)
  // plus capped same-store concurrency links
  const connections: CircularConnection[] = [];
  const byIncident = new Map<string, CircularTimelineNode[]>();
  const byStore = new Map<string, CircularTimelineNode[]>();

  for (const n of nodes) {
    const incList = byIncident.get(n.incidentId) ?? [];
    incList.push(n);
    byIncident.set(n.incidentId, incList);

    const stList = byStore.get(n.storeCode) ?? [];
    stList.push(n);
    byStore.set(n.storeCode, stList);
  }

  for (const list of byIncident.values()) {
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i];
      const b = list[i + 1];
      connections.push({
        id: `life:${a.id}->${b.id}`,
        fromId: a.id,
        toId: b.id,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        cx: Number(((a.x + b.x) * 0.5 + (CX - (a.x + b.x) * 0.5) * 0.25).toFixed(1)),
        cy: Number(((a.y + b.y) * 0.5 + (CY - (a.y + b.y) * 0.5) * 0.25).toFixed(1)),
        kind: 'lifecycle',
      });
    }
  }

  for (const list of byStore.values()) {
    const uniqueIncNodes: CircularTimelineNode[] = [];
    const seenInc = new Set<string>();
    for (const n of list) {
      if (!seenInc.has(n.incidentId)) {
        seenInc.add(n.incidentId);
        uniqueIncNodes.push(n);
      }
    }
    for (let i = 0; i < Math.min(uniqueIncNodes.length - 1, 8); i++) {
      const a = uniqueIncNodes[i];
      const b = uniqueIncNodes[i + 1];
      connections.push({
        id: `store:${a.id}->${b.id}`,
        fromId: a.id,
        toId: b.id,
        x1: a.x,
        y1: a.y,
        x2: b.x,
        y2: b.y,
        cx: Number(((a.x + b.x) * 0.5 + (CX - (a.x + b.x) * 0.5) * 0.42).toFixed(1)),
        cy: Number(((a.y + b.y) * 0.5 + (CY - (a.y + b.y) * 0.5) * 0.42).toFixed(1)),
        kind: 'store',
      });
    }
  }

  return {
    summary: base.summary,
    totalMatchingEvents: visibleEvents.length,
    nodes,
    connections,
    zoomStartDay: zoomStartDay < earliest ? earliest : zoomStartDay,
  };
}

export interface OrbitalClusterItem {
  id: string;
  x: number;
  y: number;
  ring: CircularTimelineNode['ring'];
  angleDeg: number;
  nodes: CircularTimelineNode[];
  representative: CircularTimelineNode;
  isCluster: boolean;
}

/**
 * Reduces visual congestion on dense circular timelines (>28 nodes) by grouping
 * angularly colliding events on the same ring into expandable cluster orbs while
 * preserving exact 1:1 nodes on smaller windows or inside an expanded cluster.
 */
export function buildOrbitalDisplayNodes(
  nodes: CircularTimelineNode[],
  expandedClusterId: string | null = null,
  clusterThreshold = 28,
): OrbitalClusterItem[] {
  if (nodes.length <= clusterThreshold) {
    return nodes.map((n) => ({
      id: n.id,
      x: n.x,
      y: n.y,
      ring: n.ring,
      angleDeg: n.angleDeg,
      nodes: [n],
      representative: n,
      isCluster: false,
    }));
  }

  const buckets = new Map<string, CircularTimelineNode[]>();
  for (const n of nodes) {
    const slice = Math.round(((n.angleDeg + 360) % 360) / 14);
    const key = `${n.ring}:${slice}`;
    const arr = buckets.get(key) ?? [];
    arr.push(n);
    buckets.set(key, arr);
  }

  const sevWeight = (n: CircularTimelineNode) =>
    n.severity === 'critical' || n.priority === 'P1'
      ? 4
      : n.severity === 'high' || n.priority === 'P2'
        ? 3
        : n.severity === 'medium'
          ? 2
          : 1;

  const out: OrbitalClusterItem[] = [];
  for (const [key, group] of buckets.entries()) {
    const clusterId = `cluster:${key}`;
    if (group.length === 1) {
      const n = group[0];
      out.push({
        id: n.id,
        x: n.x,
        y: n.y,
        ring: n.ring,
        angleDeg: n.angleDeg,
        nodes: group,
        representative: n,
        isCluster: false,
      });
      continue;
    }

    if (expandedClusterId === clusterId) {
      // Fan up to 18 child events cleanly across an expanded arc around the cluster center
      const subset = group.slice(-18);
      const baseAngle = group.reduce((s, x) => s + x.angleDeg, 0) / group.length;
      const baseRadius = RING_CONFIG[group[0].kind].radius;
      const fanSpan = Math.min(72, Math.max(24, subset.length * 6.5));
      subset.forEach((n, idx) => {
        const u = subset.length === 1 ? 0 : idx / (subset.length - 1) - 0.5;
        const ang = baseAngle + u * fanSpan;
        const rad = baseRadius + ((idx % 3) - 1) * 14;
        const radAng = (ang * Math.PI) / 180;
        out.push({
          id: n.id,
          x: Number((CX + Math.cos(radAng) * rad).toFixed(1)),
          y: Number((CY + Math.sin(radAng) * rad).toFixed(1)),
          ring: n.ring,
          angleDeg: ang,
          nodes: [n],
          representative: n,
          isCluster: false,
        });
      });
      continue;
    }

    const sorted = [...group].sort((a, b) => sevWeight(b) - sevWeight(a) || Date.parse(b.at) - Date.parse(a.at));
    const rep = sorted[0];
    const avgAngle = group.reduce((s, x) => s + x.angleDeg, 0) / group.length;
    const baseRadius = RING_CONFIG[rep.kind].radius;
    const radAng = (avgAngle * Math.PI) / 180;
    out.push({
      id: clusterId,
      x: Number((CX + Math.cos(radAng) * baseRadius).toFixed(1)),
      y: Number((CY + Math.sin(radAng) * baseRadius).toFixed(1)),
      ring: rep.ring,
      angleDeg: avgAngle,
      nodes: sorted,
      representative: rep,
      isCluster: true,
    });
  }

  return out;
}
