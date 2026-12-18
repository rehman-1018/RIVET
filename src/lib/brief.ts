import { ACTIVE_STATUSES } from './filters';
import { RECOMMENDATION, categoryLabel } from './signals';
import { getTaxonomyEntry, R5_NON_ISSUE_IDS, type R5IssueTypeId, type R5OwnerFunction } from './r5-taxonomy';
import { R5_FLAG_BUDGET_PER_WEEK, capFlagsPerWeek } from './r5-detector';
import type { IncidentRow } from './dashboard';
import type { Severity } from '@/engine';

export const R5_REGIONS = ['North', 'South', 'East', 'West', 'Central'] as const;
export type R5Region = (typeof R5_REGIONS)[number];

const RANK: Record<Severity, number> = { critical: 3, high: 2, medium: 1, low: 0 };

export const R5_ISSUE_RECOMMENDATION: Partial<Record<R5IssueTypeId, string>> = {
  IT01: 'Open peak-hour express billing lanes, rebalance floor staff to POS counters, and audit scanner latency.',
  IT02: 'Reallocate cross-trained associates to high-footfall aisles and trigger emergency shift-roster backup.',
  IT03: 'Run a 15-minute pre-shift coaching huddle on active promotions, product lookup, and service etiquette.',
  IT04: 'Escalate immediately to HR Employee Relations for witness review, CCTV audit, and store manager intervention.',
  IT05: 'Coordinate HR payroll/shift-desk audit on pending incentives, overtime logs, and weekly-off schedules.',
  IT06: 'Execute immediate sanitation & pest-control deep clean; inspect bakery/food prep zones before opening.',
  IT07: 'Clear aisle cartons to backroom staging, reset shelf labels, and verify opening floor-walk checklist.',
  IT08: 'Isolate hazard zone immediately (caution cones, power lock-out, glass cleanup) and file Facilities sign-off.',
  IT09: 'Contain seepage away from inventory, move vulnerable stock, and dispatch civil/roof maintenance.',
  IT10: 'Quarantine affected dairy/frozen stock, transfer salvagable goods to backup chillers, and dispatch cold-chain tech.',
  IT11: 'Log priority Facilities/IT ticket for broken AC, scale, lift, or POS terminal and deploy standby unit.',
  IT12: 'Audit checkout bag-fee script compliance and reinforce delicate-item bagging standards at counters.',
  IT13: 'Verify opening/closing shutter log adherence with Store Manager and review parking marshalling.',
  IT14: 'Trigger fast-track DC replenishment/indent adjustment and verify GRN receiving accuracy for top SKUs.',
  IT15: 'Reject sub-standard fresh produce lots at receiving, cull bruised stock twice daily, and tighten cold holding.',
  IT16: 'Conduct full-aisle FEFO batch sweep today, pull near-expiry stock immediately, and enforce expiry log sign-off.',
  IT17: 'Quarantine implicated batch/lot chain-wide, preserve returned sample for Merchandising QA, and notify supplier.',
  IT18: 'Freeze affected SKU sale immediately, audit FSSAI/allergen/veg-dot label artwork with Merchandising QA.',
  IT19: 'Run urgent shelf-tag audit against POS price master and correct mismatched price labels before peak hours.',
  IT20: 'Validate active promo rules in POS promotions engine and align end-cap/aisle offer signage.',
  IT21: 'Send customer feedback samples from implicated Saffron Select/Kitchen batch to Private-Label QA team.',
  IT22: 'Review local demand requests with Category Merchandising for next assortment/planogram cycle.',
  IT23: 'Rebalance last-mile rider slots, audit dispatch cutoffs, and proactively notify delayed customers.',
  IT24: 'Enforce picker scan-verification at packing desk and restrict unapproved substitutions.',
  IT25: 'Upgrade liquid/fragile secondary cushioning in dark-store/store packing SOPs.',
  IT26: 'Capture failing device/OS logs for Digital engineering hotfix and monitor OTP/checkout gateway latency.',
  IT27: 'Verify payment-gateway reconciliation queue within RBI TAT limits and auto-refund failed debits.',
  IT28: 'Clear pending refund queue backlog and send automated payout status confirmation.',
  IT29: 'Reconcile Saffron Rewards ledger sync and re-validate promo coupon eligibility rules.',
  IT30: 'Recalibrate checkout weigh scales and brief cashiers on double-scan/PLU verification.',
};

/** Legacy rules-based briefing kept intact for command center exports & tests. */
export function buildBrief(incidents: IncidentRow[], overdue: Map<string, number>, opts: { region?: string } = {}) {
  const scope = incidents.filter((i) => !opts.region || i.region === opts.region);
  const active = scope.filter((i) => ACTIVE_STATUSES.includes(i.status));
  const priority = [...active]
    .sort((a, b) => RANK[b.severity] - RANK[a.severity] || b.priority_score - a.priority_score)
    .slice(0, 5)
    .map((i) => ({
      id: i.id,
      title: i.title,
      store: `${i.store_name} (${i.store_code})`,
      region: i.region,
      severity: i.severity,
      status: i.status,
      reports: i.observed_count,
      overdue: overdue.get(i.id) ?? 0,
      recommendation: RECOMMENDATION[i.category as keyof typeof RECOMMENDATION] ?? RECOMMENDATION.other,
      category: categoryLabel(i.category),
    }));
  const byCat = new Map<string, number>();
  for (const i of active) byCat.set(i.category, (byCat.get(i.category) ?? 0) + 1);
  const themes = [...byCat.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
    .map(([c, n]) => ({ category: categoryLabel(c), count: n }));
  const overdueTotal = active.reduce((n, i) => n + (overdue.get(i.id) ?? 0), 0);
  const facts = {
    active: active.length,
    critical: active.filter((i) => i.severity === 'critical').length,
    signals: active.filter((i) => i.is_signal).length,
    overdueActions: overdueTotal,
    resolved: scope.filter((i) => i.status === 'resolved').length,
  };
  const headline =
    facts.active === 0
      ? 'No active incidents.'
      : `${facts.active} active incident${facts.active === 1 ? '' : 's'}${facts.critical ? `, ${facts.critical} critical` : ''}${facts.signals ? `, ${facts.signals} emerging signal${facts.signals === 1 ? '' : 's'}` : ''}${overdueTotal ? `, ${overdueTotal} overdue action${overdueTotal === 1 ? '' : 's'}` : ''}.`;
  return { headline, facts, themes, priority };
}

export interface WeeklyFeedbackInput {
  feedback_id: string;
  created_at: string;
  store_code: string | null;
  store_name: string | null;
  region: string;
  channel: string;
  issue_type_id: string | null;
  severity: Severity | null;
  actionable_flag: number | null;
  original_text: string;
}

export interface WeeklyFlagInput {
  as_of_week_start: string;
  store_code: string;
  store_name: string;
  region: string;
  issue_type_id: string;
  confidence: number;
  evidence_feedback_ids: string[];
}

export interface WeeklyIssueBriefItem {
  rank: number;
  issue_type_id: R5IssueTypeId;
  issue_type: string;
  owner_function: R5OwnerFunction;
  severity: Severity;
  count: number;
  prevCount: number;
  trend: 'up' | 'down' | 'flat';
  trendDelta: number;
  trendLabel: string;
  affectedStores: { store_code: string; store_name: string; count: number }[];
  evidenceQuotes: { feedback_id: string; channel: string; store_code: string | null; quote: string }[];
  evidenceIds: string[];
  emergingFlagged: boolean;
  recommendedAction: string;
}

export interface RegionalWeeklyBrief {
  region: string;
  weekStart: string;
  weekEnd: string;
  prevWeekStart: string;
  totalFeedback: number;
  actionableCount: number;
  prevActionableCount: number;
  emergingFlags: WeeklyFlagInput[];
  topIssues: WeeklyIssueBriefItem[];
  headline: string;
}

export function mondayIsoOf(dateOrIso: string | Date): string {
  const d = typeof dateOrIso === 'string' ? new Date(dateOrIso) : new Date(dateOrIso.getTime());
  const day = d.getUTCDay();
  const diff = (day + 6) % 7;
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

export function weekEndIsoOf(mondayIso: string): string {
  const d = new Date(`${mondayIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 6);
  return d.toISOString().slice(0, 10);
}

export function prevWeekIsoOf(mondayIso: string): string {
  const d = new Date(`${mondayIso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
}

function cleanQuote(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > 200 ? `${compact.slice(0, 197)}…` : compact;
}

/**
 * Deterministic one-page regional weekly brief using strictly feedback/flags from `weekStart`
 * and comparing counts solely against `prevWeekStart` for the week-over-week trend arrow.
 */
export function buildRegionalWeeklyBrief(args: {
  region: string;
  weekStart: string;
  feedback: readonly WeeklyFeedbackInput[];
  flags: readonly WeeklyFlagInput[];
}): RegionalWeeklyBrief {
  const { region, weekStart } = args;
  const weekEnd = weekEndIsoOf(weekStart);
  const prevWeekStart = prevWeekIsoOf(weekStart);
  const weekStartMs = Date.parse(`${weekStart}T00:00:00Z`);
  const weekEndMs = Date.parse(`${weekEnd}T23:59:59.999Z`);
  const prevStartMs = Date.parse(`${prevWeekStart}T00:00:00Z`);
  const prevEndMs = weekStartMs - 1;

  const regFeedback = args.feedback.filter((f) => f.region === region);
  const curWeekRows: WeeklyFeedbackInput[] = [];
  const prevCounts = new Map<string, number>();
  let prevActionableCount = 0;

  for (const r of regFeedback) {
    const t = Date.parse(r.created_at);
    if (Number.isNaN(t)) continue;
    const iid = (r.issue_type_id ?? '').toUpperCase();
    const isRealIssue = !!iid && !R5_NON_ISSUE_IDS.has(iid as R5IssueTypeId);

    if (t >= weekStartMs && t <= weekEndMs) {
      curWeekRows.push(r);
    } else if (t >= prevStartMs && t <= prevEndMs && isRealIssue) {
      prevCounts.set(iid, (prevCounts.get(iid) ?? 0) + 1);
      if (r.actionable_flag === 1 || r.actionable_flag === null) prevActionableCount++;
    }
  }

  const emergingFlags = capFlagsPerWeek(
    args.flags.filter((fl) => fl.region === region && fl.as_of_week_start === weekStart),
    R5_FLAG_BUDGET_PER_WEEK,
  );
  const emergingIssuesSet = new Set(emergingFlags.map((fl) => fl.issue_type_id.toUpperCase()));

  const grouped = new Map<string, WeeklyFeedbackInput[]>();
  let actionableCount = 0;
  for (const r of curWeekRows) {
    const iid = (r.issue_type_id ?? '').toUpperCase();
    const tax = getTaxonomyEntry(iid);
    if (!tax || R5_NON_ISSUE_IDS.has(tax.issue_type_id)) continue;
    if (r.actionable_flag === 0) continue;
    actionableCount++;
    const list = grouped.get(tax.issue_type_id) ?? [];
    list.push(r);
    grouped.set(tax.issue_type_id, list);
  }

  const candidates: Omit<WeeklyIssueBriefItem, 'rank'>[] = [];
  for (const [iid, rows] of grouped.entries()) {
    const tax = getTaxonomyEntry(iid)!;
    let maxSev: Severity = tax.policy_severity_floor;
    const storeCounts = new Map<string, { store_code: string; store_name: string; count: number }>();

    for (const r of rows) {
      const sev = r.severity ?? tax.policy_severity_floor;
      if (RANK[sev] > RANK[maxSev]) maxSev = sev;
      if (r.store_code) {
        const cur = storeCounts.get(r.store_code) ?? {
          store_code: r.store_code,
          store_name: r.store_name ?? r.store_code,
          count: 0,
        };
        cur.count++;
        storeCounts.set(r.store_code, cur);
      }
    }

    const prevCount = prevCounts.get(iid) ?? 0;
    const delta = rows.length - prevCount;
    const trend: 'up' | 'down' | 'flat' = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
    const arrow = trend === 'up' ? '↑' : trend === 'down' ? '↓' : '→';
    const sign = delta > 0 ? `+${delta}` : `${delta}`;
    const trendLabel = `${arrow} ${sign} vs prev wk (${prevCount})`;

    const affectedStores = [...storeCounts.values()].sort(
      (a, b) => b.count - a.count || a.store_code.localeCompare(b.store_code),
    );
    const orderedQuotes = [...rows]
      .sort((a, b) => RANK[b.severity ?? 'low'] - RANK[a.severity ?? 'low'] || a.created_at.localeCompare(b.created_at))
      .slice(0, 3);

    candidates.push({
      issue_type_id: tax.issue_type_id,
      issue_type: tax.issue_type,
      owner_function: tax.owner_function,
      severity: maxSev,
      count: rows.length,
      prevCount,
      trend,
      trendDelta: delta,
      trendLabel,
      affectedStores,
      evidenceQuotes: orderedQuotes.map((q) => ({
        feedback_id: q.feedback_id,
        channel: q.channel,
        store_code: q.store_code,
        quote: cleanQuote(q.original_text),
      })),
      evidenceIds: orderedQuotes.map((q) => q.feedback_id),
      emergingFlagged: emergingIssuesSet.has(tax.issue_type_id),
      recommendedAction:
        R5_ISSUE_RECOMMENDATION[tax.issue_type_id] ??
        RECOMMENDATION[tax.legacy_category as keyof typeof RECOMMENDATION] ??
        RECOMMENDATION.other,
    });
  }

  // Rank by: emerging-flagged priority + severity + count
  candidates.sort(
    (a, b) =>
      RANK[b.severity] - RANK[a.severity] ||
      Number(b.emergingFlagged) - Number(a.emergingFlagged) ||
      b.count - a.count ||
      a.issue_type_id.localeCompare(b.issue_type_id),
  );

  const topIssues: WeeklyIssueBriefItem[] = candidates.slice(0, 5).map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));

  const headline =
    topIssues.length === 0
      ? `${region} recorded no actionable operational issues during ${weekStart}–${weekEnd}.`
      : `${region} (${weekStart} to ${weekEnd}): ${actionableCount} actionable report${actionableCount === 1 ? '' : 's'} across ${new Set(topIssues.flatMap((t) => t.affectedStores.map((s) => s.store_code))).size || 'multiple'} stores${emergingFlags.length ? `, ${emergingFlags.length} emerging signal${emergingFlags.length === 1 ? '' : 's'}` : ''}; lead priority is ${topIssues[0].issue_type_id} (${topIssues[0].issue_type}).`;

  return {
    region,
    weekStart,
    weekEnd,
    prevWeekStart,
    totalFeedback: curWeekRows.length,
    actionableCount,
    prevActionableCount,
    emergingFlags,
    topIssues,
    headline,
  };
}

export function weeklyBriefMarkdown(b: RegionalWeeklyBrief): string {
  const lines: string[] = [
    `# RIVET Regional Weekly Brief — ${b.region}`,
    `**Reporting Week:** ${b.weekStart} to ${b.weekEnd} | **Previous Week:** ${b.prevWeekStart}`,
    `**Summary:** ${b.headline}`,
    `**Volume:** ${b.totalFeedback} total feedback (${b.actionableCount} actionable vs ${b.prevActionableCount} prior week) | **Emerging Flags:** ${b.emergingFlags.length}`,
    '',
    '## Emerging Issue Indicators',
  ];
  if (!b.emergingFlags.length) {
    lines.push('- None flagged for this region in the selected reporting week.');
  } else {
    for (const fl of b.emergingFlags) {
      lines.push(
        `- **${fl.store_name} (${fl.store_code}) — ${fl.issue_type_id}** (confidence ${Math.round(fl.confidence * 100)}%) | Evidence IDs: ${fl.evidence_feedback_ids.join('; ')}`,
      );
    }
  }
  lines.push('', '## Top 5 Issues');
  if (!b.topIssues.length) {
    lines.push('- No actionable issues recorded in this reporting week.');
  } else {
    for (const it of b.topIssues) {
      const storesStr = it.affectedStores.length
        ? it.affectedStores.map((s) => `${s.store_name} (${s.store_code}: ${s.count})`).join(', ')
        : 'Digital / Chain-wide (no store tag)';
      lines.push(
        `### ${it.rank}. ${it.issue_type_id}: ${it.issue_type}`,
        `- **Owner:** ${it.owner_function} | **Severity:** ${it.severity.toUpperCase()} | **Trend:** ${it.trendLabel} | **Emerging:** ${it.emergingFlagged ? 'YES' : 'No'}`,
        `- **Affected Stores:** ${storesStr}`,
        `- **Recommended Action:** ${it.recommendedAction}`,
        `- **Evidence IDs:** ${it.evidenceIds.join(', ')}`,
        ...it.evidenceQuotes.map((q) => `  - [${q.feedback_id} · ${q.channel}${q.store_code ? ` · ${q.store_code}` : ''}] "${q.quote}"`),
        '',
      );
    }
  }
  return lines.join('\n');
}

const cell = (v: unknown) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}; // neutralises spreadsheet formula injection

const PRIORITY_RANK: Record<string, number> = { P1: 0, P2: 1, P3: 2, P4: 3 };

export function sortIncidentsByPriorityOrder(rows: IncidentRow[]): IncidentRow[] {
  return [...rows].sort((a, b) => {
    const aResolved = a.status === 'resolved' ? 1 : 0;
    const bResolved = b.status === 'resolved' ? 1 : 0;
    const aPri = PRIORITY_RANK[a.priority ?? 'P3'] ?? 2;
    const bPri = PRIORITY_RANK[b.priority ?? 'P3'] ?? 2;
    return (
      aPri - bPri ||
      aResolved - bResolved ||
      RANK[b.severity] - RANK[a.severity] ||
      (b.priority_score ?? 0) - (a.priority_score ?? 0) ||
      b.last_observed_at.localeCompare(a.last_observed_at)
    );
  });
}

export function incidentsCsv(rows: IncidentRow[]) {
  const ordered = sortIncidentsByPriorityOrder(rows);
  const head = [
    'priority_rank',
    'priority',
    'priority_score',
    'resolution_state',
    'status',
    'resolved_at',
    'id',
    'title',
    'store_code',
    'region',
    'category',
    'severity',
    'reports',
    'first_detected_at',
    'last_observed_at',
  ];
  return (
    [
      head.join(','),
      ...ordered.map((i, idx) =>
        [
          idx + 1,
          i.priority ?? 'P3',
          i.priority_score ?? 0,
          i.status === 'resolved' ? `RESOLVED${i.resolved_at ? ` (${i.resolved_at.slice(0, 10)})` : ''}` : 'ACTIVE',
          i.status,
          i.resolved_at ?? '',
          i.id,
          i.title,
          i.store_code,
          i.region,
          i.category,
          i.severity,
          i.observed_count,
          i.first_detected_at,
          i.last_observed_at,
        ]
          .map(cell)
          .join(','),
      ),
    ].join('\n') + '\n'
  );
}
