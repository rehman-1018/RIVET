import { z } from 'zod';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Rpc } from './ops';
import { mapAdminDbError } from './users';

export type AssignmentMode = 'manual' | 'recommended' | 'auto';

export interface WorkloadCandidate {
  id: string;
  name: string;
  role: 'admin' | 'manager' | 'analyst' | 'store_ops' | 'viewer';
  account_status: string;
  account_type?: string | null;
  email_verified?: boolean | null;
  is_active: boolean;
  scope_region: string | null;
  store_id: string | null;
  department: string | null;
  skills: string[];
}

export interface UserWorkloadStats {
  userId: string;
  openIncidents: number;
  openActions: number;
  overdueActions: number;
  highPriorityCount: number;
}

export interface WorkloadTarget {
  targetType: 'incident' | 'action';
  targetId: string;
  incidentId: string;
  actionId?: string | null;
  title: string;
  category: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  priority: 'P1' | 'P2' | 'P3' | 'P4';
  department: string;
  storeId: string;
  storeCode: string;
  region: string;
  isSignal: boolean;
  dueDate?: string | null;
}

export interface CandidateEvaluation {
  userId: string;
  name: string;
  role: string;
  score: number;
  openLoad: number;
  overdueActions: number;
  departmentMatch: boolean;
  storeMatch: boolean;
  regionMatch: boolean;
  reasons: string[];
}

export interface WorkloadRecommendationPlan {
  target: WorkloadTarget;
  best: CandidateEvaluation | null;
  alternatives: CandidateEvaluation[];
  reason: string;
  requiresConfirmation: boolean;
}

export const WorkloadSchemas = {
  runBatch: z.object({
    mode: z.enum(['recommended', 'auto']).default('recommended'),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    includeActions: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()).default(true),
  }),
  config: z.object({
    mode: z.enum(['manual', 'recommended', 'auto']),
    autoAssignCritical: z.preprocess((v) => v === 'true' || v === true || v === '1', z.boolean()),
    maxBatchSize: z.coerce.number().int().min(1).max(500),
  }),
  decideRec: z.object({
    recommendationId: z.guid(),
    assigneeId: z.guid().optional(),
  }),
};

const ANALYST_CATEGORIES = new Set([
  'pricing_mismatch',
  'loyalty',
  'app_website',
  'promotions',
  'product_availability',
  'delivery',
]);

/** Deterministic eligibility & store/region scope check. AI never bypasses this gate. */
export function isCandidateEligible(u: WorkloadCandidate, target: WorkloadTarget): boolean {
  if (u.account_status !== 'approved' || !u.is_active) return false;
  if (u.account_type && u.account_type !== 'staff') return false;
  if (u.email_verified === false) return false;
  if (!['admin', 'manager', 'analyst', 'store_ops'].includes(u.role)) return false;
  if (u.role === 'admin') return true;
  if (u.store_id) return u.store_id === target.storeId;
  if (u.scope_region) return u.scope_region === target.region;
  return u.role === 'analyst';
}

export function computeUserStats(
  users: WorkloadCandidate[],
  openIncidents: { assigned_to: string | null; priority: string }[],
  openActions: { assigned_to: string | null; priority: string; due_date: string | null }[],
  todayIso: string,
): Map<string, UserWorkloadStats> {
  const map = new Map<string, UserWorkloadStats>();
  for (const u of users) {
    map.set(u.id, { userId: u.id, openIncidents: 0, openActions: 0, overdueActions: 0, highPriorityCount: 0 });
  }
  for (const inc of openIncidents) {
    if (!inc.assigned_to) continue;
    const s = map.get(inc.assigned_to);
    if (!s) continue;
    s.openIncidents += 1;
    if (inc.priority === 'P1' || inc.priority === 'P2') s.highPriorityCount += 1;
  }
  for (const act of openActions) {
    if (!act.assigned_to) continue;
    const s = map.get(act.assigned_to);
    if (!s) continue;
    s.openActions += 1;
    if (act.priority === 'critical' || act.priority === 'high') s.highPriorityCount += 1;
    if (act.due_date && act.due_date < todayIso) s.overdueActions += 1;
  }
  return map;
}

const CATEGORY_SPECIALTY: Record<
  string,
  { preferredRoles: WorkloadCandidate['role'][]; skillHints: string[]; label: string }
> = {
  stock_shortage: {
    preferredRoles: ['store_ops', 'analyst', 'manager'],
    skillHints: ['inventory', 'replenishment', 'stock', 'supply'],
    label: 'Inventory / replenishment lead',
  },
  product_availability: {
    preferredRoles: ['store_ops', 'analyst', 'manager'],
    skillHints: ['inventory', 'replenishment', 'assortment'],
    label: 'Inventory / merchandising lead',
  },
  billing_payment: {
    preferredRoles: ['store_ops', 'analyst', 'manager'],
    skillHints: ['billing', 'pos', 'checkout', 'payments'],
    label: 'Billing / POS supervisor',
  },
  checkout_queue: {
    preferredRoles: ['store_ops', 'manager'],
    skillHints: ['billing', 'cashier', 'checkout', 'queue'],
    label: 'Billing supervisor',
  },
  pricing_mismatch: {
    preferredRoles: ['analyst', 'store_ops', 'manager'],
    skillHints: ['pricing', 'billing', 'audit', 'promo'],
    label: 'Pricing / billing specialist',
  },
  cleanliness: {
    preferredRoles: ['store_ops', 'manager'],
    skillHints: ['housekeeping', 'sanitation', 'hygiene', 'cleaning'],
    label: 'Housekeeping supervisor',
  },
  refrigeration: {
    preferredRoles: ['store_ops', 'manager'],
    skillHints: ['maintenance', 'refrigeration', 'chiller', 'facilities', 'cold_chain'],
    label: 'Maintenance / cold-chain technician',
  },
  ac_temperature: {
    preferredRoles: ['store_ops', 'manager'],
    skillHints: ['maintenance', 'facilities', 'hvac', 'electrical'],
    label: 'Maintenance staff',
  },
  safety_hazard: {
    preferredRoles: ['store_ops', 'manager'],
    skillHints: ['maintenance', 'safety', 'facilities'],
    label: 'Facilities / safety lead',
  },
  staff_behavior: {
    preferredRoles: ['manager', 'admin'],
    skillHints: ['hr', 'customer_service', 'supervisor'],
    label: 'Store manager / customer service lead',
  },
};

export interface AiAssignmentExplanation {
  problemSummary: string;
  selectedOwner: string | null;
  ownerRole: string | null;
  reason: string;
  severity: string;
  recommendedAction: string;
  confidence: number;
  mode: 'automatic' | 'manual_review';
  fallbackUsed: boolean;
}

/**
 * Deduplicates active store issues so multiple reports for the same recurring problem
 * resolve to one canonical active owner instead of splitting ownership across staff.
 */
export function findCanonicalActiveOwner(
  target: Pick<WorkloadTarget, 'incidentId' | 'storeId' | 'category' | 'title'>,
  activeStoreIncidents: {
    id: string;
    store_id: string;
    category: string;
    title: string;
    assigned_to: string | null;
    status: string;
  }[],
): { matchedIncidentId: string; ownerId: string } | null {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2);
  const tWords = new Set(norm(target.title));

  for (const existing of activeStoreIncidents) {
    if (existing.id === target.incidentId) continue;
    if (!existing.assigned_to) continue;
    if (existing.store_id !== target.storeId || existing.category !== target.category) continue;
    if (existing.status === 'resolved' || existing.status === 'dismissed') continue;

    const eWords = norm(existing.title);
    if (eWords.length === 0 || tWords.size === 0) {
      return { matchedIncidentId: existing.id, ownerId: existing.assigned_to };
    }
    const overlap = eWords.filter((w) => tWords.has(w)).length;
    const jaccard = overlap / new Set([...tWords, ...eWords]).size;
    if (jaccard >= 0.35 || overlap >= 2) {
      return { matchedIncidentId: existing.id, ownerId: existing.assigned_to };
    }
  }
  return null;
}

export function buildAiAssignmentExplanation(opts: {
  target: WorkloadTarget;
  selected: CandidateEvaluation | null;
  confidence: number;
  mode: 'automatic' | 'manual_review';
  fallbackUsed?: boolean;
}): AiAssignmentExplanation {
  const spec = CATEGORY_SPECIALTY[opts.target.category];
  const recommendedAction = spec
    ? `Route to ${spec.label} and resolve ${opts.target.category.replace(/_/g, ' ')} at ${opts.target.storeCode}.`
    : `Assign ${opts.target.department} specialist for ${opts.target.storeCode}.`;
  return {
    problemSummary: `${opts.target.title} (${opts.target.severity} severity at ${opts.target.storeCode})`,
    selectedOwner: opts.selected?.name ?? null,
    ownerRole: opts.selected?.role ?? null,
    reason: opts.selected
      ? `${opts.selected.name} (${opts.selected.role}) selected: ${opts.selected.reasons.join(' · ')}`
      : `Low confidence or no store-authorized specialist available; routed to Manager Review.`,
    severity: opts.target.severity,
    recommendedAction,
    confidence: Number(opts.confidence.toFixed(2)),
    mode: opts.mode,
    fallbackUsed: Boolean(opts.fallbackUsed),
  };
}

export function evaluateCandidate(
  u: WorkloadCandidate,
  target: WorkloadTarget,
  stats: UserWorkloadStats,
  projectedExtra = 0,
): CandidateEvaluation {
  let score = 50;
  const reasons: string[] = [];
  const spec = CATEGORY_SPECIALTY[target.category];

  // Category-aware domain role alignment (avoids dumping all issues onto Store Manager)
  if (spec) {
    const roleIdx = spec.preferredRoles.indexOf(u.role);
    if (roleIdx === 0) {
      score += 24;
      reasons.push(`Specialist role fit for ${spec.label}`);
    } else if (roleIdx === 1) {
      score += 14;
      reasons.push(`Secondary operational fit (${u.role})`);
    } else if (u.role === 'manager' && target.category !== 'staff_behavior') {
      score += 4;
    }
  } else if (target.targetType === 'action') {
    if (u.role === 'store_ops' && u.store_id === target.storeId) {
      score += 28;
      reasons.push('Store Operator assigned to this store');
    } else if (u.role === 'manager') {
      score += 18;
      reasons.push('Manager oversight');
    } else if (u.role === 'analyst') {
      score += 8;
    }
  } else {
    if (target.priority === 'P1' && u.role === 'manager') {
      score += 20;
      reasons.push('Manager ownership for P1 urgency');
    } else if ((target.isSignal || ANALYST_CATEGORIES.has(target.category)) && u.role === 'analyst') {
      score += 25;
      reasons.push('Analyst suited for signal/pattern investigation');
    } else if (u.role === 'store_ops' && u.store_id === target.storeId) {
      score += 22;
      reasons.push('Store Operator on site');
    } else if (u.role === 'manager') {
      score += 14;
      reasons.push('Regional/store Manager coordination');
    } else if (u.role === 'admin') {
      score += 6;
    }
  }

  const departmentMatch = !!u.department && u.department === target.department;
  if (departmentMatch) {
    score += 20;
    reasons.push(`Department match (${target.department})`);
  }

  const storeMatch = u.store_id === target.storeId;
  const regionMatch = !u.store_id && u.scope_region === target.region;
  if (storeMatch) {
    score += 18;
    reasons.push(`Pinned to store ${target.storeCode}`);
  } else if (regionMatch) {
    score += 10;
    reasons.push(`Scoped to ${target.region} region`);
  }

  const loweredSkills = u.skills.map((s) => s.toLowerCase());
  const exactSkill = loweredSkills.some(
    (sk) =>
      target.category.includes(sk) ||
      sk === target.category ||
      (spec?.skillHints.some((hint) => sk.includes(hint) || hint.includes(sk)) ?? false),
  );
  if (exactSkill) {
    score += 22;
    reasons.push('Matching domain specialty tag');
  }

  // Fair workload balancing penalties (never assign blindly to an overloaded user)
  const effectiveOpen = stats.openIncidents + stats.openActions + projectedExtra;
  const penalty =
    stats.openIncidents * 6 +
    stats.openActions * 4 +
    projectedExtra * 7 +
    stats.overdueActions * 12 +
    stats.highPriorityCount * 5;
  score -= penalty;

  if (effectiveOpen === 0) reasons.push('Currently has zero open tasks');
  else reasons.push(`Current open load: ${effectiveOpen}`);
  if (stats.overdueActions > 0) reasons.push(`Penalty: ${stats.overdueActions} overdue task(s)`);

  return {
    userId: u.id,
    name: u.name,
    role: u.role,
    score: Number(score.toFixed(2)),
    openLoad: effectiveOpen,
    overdueActions: stats.overdueActions,
    departmentMatch,
    storeMatch,
    regionMatch,
    reasons,
  };
}

export interface ViewerScope {
  role: string;
  scope_region?: string | null;
  store_id?: string | null;
}

export interface ScopedStoreRef {
  id: string;
  store_code: string;
  store_name: string;
  region: string;
}

export type ScopedCandidatesResult =
  | { ok: true; candidates: WorkloadCandidate[]; scopeLabel: string }
  | { ok: false; candidates: []; reason: 'forbidden' | 'missing_scope' | 'invalid_scope'; error: string };

/**
 * Restricts team workload visibility strictly to the authenticated viewer's verified server scope.
 * Admins retain network-wide visibility; managers are restricted to their `store_id` or `scope_region`
 * and fail closed whenever scope metadata is missing, unknown, or contradictory.
 */
export function scopeWorkloadCandidates(
  candidates: WorkloadCandidate[],
  viewer: ViewerScope | null | undefined,
  stores: ScopedStoreRef[],
): ScopedCandidatesResult {
  if (!viewer || !['admin', 'manager'].includes(viewer.role)) {
    return {
      ok: false,
      candidates: [],
      reason: 'forbidden',
      error: 'Only Admin and Manager accounts can view AI workload distribution.',
    };
  }

  const operational = candidates.filter(
    (u) => u.account_status === 'approved' && u.is_active && ['admin', 'manager', 'analyst', 'store_ops'].includes(u.role),
  );

  if (viewer.role === 'admin') {
    return { ok: true, candidates: operational, scopeLabel: 'All stores & regions' };
  }

  const storeId = viewer.store_id?.trim() || null;
  const region = viewer.scope_region?.trim() || null;

  if (storeId) {
    const store = stores.find((s) => s.id === storeId);
    if (!store) {
      return {
        ok: false,
        candidates: [],
        reason: 'invalid_scope',
        error: 'Your assigned store scope could not be verified. Contact an administrator to review your scope.',
      };
    }
    if (region && region !== store.region) {
      return {
        ok: false,
        candidates: [],
        reason: 'invalid_scope',
        error: 'Your assigned store and region scopes conflict. Contact an administrator to repair your scope.',
      };
    }
    const scoped = operational.filter((u) => u.role !== 'admin' && u.store_id === store.id);
    return { ok: true, candidates: scoped, scopeLabel: `${store.store_code} (${store.region})` };
  }

  if (region) {
    const regionStoreIds = new Set(stores.filter((s) => s.region === region).map((s) => s.id));
    if (regionStoreIds.size === 0) {
      return {
        ok: false,
        candidates: [],
        reason: 'invalid_scope',
        error: 'Your assigned region scope does not match any active store region. Contact an administrator.',
      };
    }
    const scoped = operational.filter(
      (u) =>
        u.role !== 'admin' &&
        ((u.store_id !== null && regionStoreIds.has(u.store_id)) || (!u.store_id && u.scope_region === region)),
    );
    return { ok: true, candidates: scoped, scopeLabel: `${region} region` };
  }

  return {
    ok: false,
    candidates: [],
    reason: 'missing_scope',
    error: 'Manager workload visibility requires an assigned region or store scope. Ask an administrator to assign your scope.',
  };
}

/** Deterministic + fair batch planning with projected load balancing across items. */
export function planWorkloadBatch(
  targets: WorkloadTarget[],
  candidates: WorkloadCandidate[],
  baseStats: Map<string, UserWorkloadStats>,
  opts: { mode: AssignmentMode; autoAssignCritical: boolean },
): WorkloadRecommendationPlan[] {
  const projected = new Map<string, number>();

  // Process P1/P2 first so highest priority gets first pick of fresh capacity
  const priRank = (p: string) => ['P1', 'P2', 'P3', 'P4'].indexOf(p);
  const ordered = [...targets].sort((a, b) => priRank(a.priority) - priRank(b.priority));

  return ordered.map((target) => {
    const eligible = candidates.filter((u) => isCandidateEligible(u, target));
    const evals = eligible
      .map((u) =>
        evaluateCandidate(
          u,
          target,
          baseStats.get(u.id) ?? { userId: u.id, openIncidents: 0, openActions: 0, overdueActions: 0, highPriorityCount: 0 },
          projected.get(u.id) ?? 0,
        ),
      )
      .sort((a, b) => b.score - a.score || a.openLoad - b.openLoad || a.name.localeCompare(b.name));

    const best = evals[0] ?? null;
    if (best) {
      projected.set(best.userId, (projected.get(best.userId) ?? 0) + 1);
    }

    const requiresConfirmation =
      opts.mode !== 'auto' || (target.priority === 'P1' && !opts.autoAssignCritical);

    const reason = best
      ? `Recommended ${best.name} (${best.role}): ${best.reasons.join(' · ')}.`
      : `No eligible active user found for ${target.storeCode} (${target.region}).`;

    return {
      target,
      best,
      alternatives: evals.slice(1, 4),
      reason,
      requiresConfirmation,
    };
  });
}

/** Filters targets strictly to a verified actor's store/region scope (Admins retain network targets). */
export function filterTargetsByActorScope(
  targets: WorkloadTarget[],
  actor: ViewerScope,
  stores: ScopedStoreRef[],
): WorkloadTarget[] {
  if (actor.role === 'admin') return targets;
  if (actor.role !== 'manager') return [];
  const storeId = actor.store_id?.trim() || null;
  const region = actor.scope_region?.trim() || null;
  if (storeId) {
    const store = stores.find((s) => s.id === storeId);
    if (!store || (region && region !== store.region)) return [];
    return targets.filter((t) => t.storeId === store.id);
  }
  if (region) {
    const regionStoreIds = new Set(stores.filter((s) => s.region === region).map((s) => s.id));
    if (regionStoreIds.size === 0) return [];
    return targets.filter((t) => t.region === region && (!t.storeId || regionStoreIds.has(t.storeId)));
  }
  return [];
}

/** Executes a controlled batch on Supabase: verifies actor scope, filters candidates by scope, creates batch row, writes recommendations, and auto-assigns eligible targets when mode='auto'. */
export async function executeWorkloadBatch(
  sb: SupabaseClient,
  admin: SupabaseClient,
  actorId: string,
  opts: { mode: 'recommended' | 'auto'; limit: number; includeActions: boolean },
) {
  const todayIso = new Date().toISOString().slice(0, 10);

  // 1. Load trusted server-side actor profile and store directory first; fail closed on missing/invalid scope.
  const [{ data: actorRow, error: actorErr }, { data: storesData, error: storesErr }] = await Promise.all([
    admin
      .from('users')
      .select('id,role,account_status,is_active,company_id,scope_region,store_id')
      .eq('id', actorId)
      .maybeSingle(),
    sb.from('stores').select('id,store_code,store_name,region'),
  ]);

  if (actorErr || !actorRow) {
    throw new Error('Could not verify actor authorization for workload execution.');
  }
  if (storesErr) {
    throw new Error('Could not verify store directory for workload scope.');
  }

  const actor = actorRow as {
    id: string;
    role: string;
    account_status: string;
    is_active: boolean;
    company_id?: string | null;
    scope_region: string | null;
    store_id: string | null;
  };
  if (actor.account_status !== 'approved' || !actor.is_active || !['admin', 'manager'].includes(actor.role)) {
    throw new Error('Only active approved Admin or Manager accounts can run workload distribution.');
  }

  const stores = (storesData ?? []) as ScopedStoreRef[];
  const precheck = scopeWorkloadCandidates([], actor, stores);
  if (!precheck.ok) {
    throw new Error(precheck.error);
  }

  // Narrow DB user query directly to actor's company & store scope (never fetch unrelated company/store pool).
  let usersQuery = admin
    .from('users')
    .select('id,name,role,account_status,is_active,scope_region,store_id,department,skills')
    .eq('account_status', 'approved')
    .eq('is_active', true)
    .neq('role', 'viewer');

  if (actor.company_id) {
    usersQuery = usersQuery.eq('company_id', actor.company_id);
  }

  if (actor.role === 'manager') {
    usersQuery = usersQuery.neq('role', 'admin');
    const actorStoreId = actor.store_id?.trim() || null;
    if (actorStoreId) {
      usersQuery = usersQuery.eq('store_id', actorStoreId);
    }
  }

  const [cfgRes, usersRes, incRes, actRes] = await Promise.all([
    sb.from('workload_config').select('mode,auto_assign_critical,max_batch_size').eq('key', 'default').maybeSingle(),
    usersQuery,
    sb
      .from('incidents')
      .select('id,title,category,severity,priority,department,store_id,region,is_signal,assigned_to,status,stores!inner(store_code)')
      .in('status', ['new', 'acknowledged', 'investigating', 'escalated']),
    sb
      .from('actions')
      .select('id,incident_id,title,department,assigned_to,priority,due_date,status,incidents(category,store_id,region,is_signal,priority,stores(store_code))')
      .neq('status', 'resolved'),
  ]);

  if (usersRes.error || incRes.error || actRes.error || cfgRes.error) {
    throw new Error('Could not load scoped workload inputs from the database.');
  }

  const cfgRow = cfgRes.data;
  const maxBatch = Math.min(opts.limit, (cfgRow as any)?.max_batch_size ?? 50);
  const autoAssignCritical = !!(cfgRow as any)?.auto_assign_critical;

  const rawCandidates = ((usersRes.data ?? []) as any[]).map((u) => ({
    ...u,
    skills: Array.isArray(u.skills) ? u.skills : [],
  })) as WorkloadCandidate[];

  // Apply authoritative candidate scope isolation BEFORE stats computation or target planning.
  const scoped = scopeWorkloadCandidates(rawCandidates, actor, stores);
  if (!scoped.ok) {
    throw new Error(scoped.error);
  }
  const candidates = scoped.candidates;

  const openIncAll = (incRes.data ?? []) as any[];
  const openActAll = (actRes.data ?? []) as any[];

  const unassignedIncidents: WorkloadTarget[] = openIncAll
    .filter((i) => !i.assigned_to)
    .map((i) => ({
      targetType: 'incident' as const,
      targetId: i.id,
      incidentId: i.id,
      title: i.title,
      category: i.category,
      severity: i.severity,
      priority: i.priority,
      department: i.department,
      storeId: i.store_id,
      storeCode: i.stores?.store_code ?? '',
      region: i.region,
      isSignal: !!i.is_signal,
    }));

  const unassignedActions: WorkloadTarget[] = opts.includeActions
    ? openActAll
        .filter((a) => !a.assigned_to && a.incident_id && a.incidents)
        .map((a) => ({
          targetType: 'action' as const,
          targetId: a.id,
          incidentId: a.incident_id,
          actionId: a.id,
          title: a.title,
          category: a.incidents.category,
          severity: a.priority,
          priority: a.incidents.priority ?? 'P3',
          department: a.department,
          storeId: a.incidents.store_id,
          storeCode: a.incidents.stores?.store_code ?? '',
          region: a.incidents.region,
          isSignal: !!a.incidents.is_signal,
          dueDate: a.due_date,
        }))
    : [];

  const scopedTargets = filterTargetsByActorScope([...unassignedIncidents, ...unassignedActions], actor, stores);
  const targets = scopedTargets.slice(0, maxBatch);
  const stats = computeUserStats(candidates, openIncAll, openActAll, todayIso);
  const plans = planWorkloadBatch(targets, candidates, stats, {
    mode: opts.mode,
    autoAssignCritical,
  });

  const { data: batchRow, error: batchErr } = await admin
    .from('workload_batches')
    .insert({
      mode: opts.mode,
      status: 'processing',
      total_items: plans.length,
      created_by: actorId,
    })
    .select('id')
    .single();

  if (batchErr || !batchRow) {
    throw new Error(batchErr?.message ?? 'Could not create workload batch.');
  }

  let assignedCount = 0;
  let recommendedCount = 0;
  let failedCount = 0;
  const failures: string[] = [];

  for (const plan of plans) {
    const recPayload = {
      batch_id: batchRow.id,
      target_type: plan.target.targetType,
      incident_id: plan.target.incidentId,
      action_id: plan.target.actionId ?? null,
      recommended_user_id: plan.best?.userId ?? null,
      score: plan.best?.score ?? 0,
      reason: plan.reason,
      explanation: {
        department: plan.target.department,
        storeCode: plan.target.storeCode,
        region: plan.target.region,
        priority: plan.target.priority,
        openLoad: plan.best?.openLoad ?? 0,
        overdueActions: plan.best?.overdueActions ?? 0,
        reasons: plan.best?.reasons ?? [],
        selectedOwner: plan.best?.name,
        ownerRole: plan.best?.role,
        recommendedAction: plan.requiresConfirmation ? 'Manager confirmation required (P1)' : 'Accept & assign',
      },
      alternatives: plan.alternatives,
      status: plan.best ? 'pending' : 'failed',
      error_message: plan.best ? null : 'No eligible active assignee in store/region scope.',
    };

    // Replace any stale pending recommendation for the same target
    if (plan.target.targetType === 'incident') {
      await admin
        .from('workload_recommendations')
        .delete()
        .eq('target_type', 'incident')
        .eq('incident_id', plan.target.incidentId)
        .eq('status', 'pending');
    } else if (plan.target.actionId) {
      await admin
        .from('workload_recommendations')
        .delete()
        .eq('target_type', 'action')
        .eq('action_id', plan.target.actionId)
        .eq('status', 'pending');
    }

    const { data: insertedRec, error: recErr } = await admin
      .from('workload_recommendations')
      .insert(recPayload)
      .select('id')
      .single();

    if (recErr || !insertedRec) {
      failedCount += 1;
      failures.push(`${plan.target.title}: ${recErr?.message ?? 'insert failed'}`);
      continue;
    }

    if (!plan.best) {
      failedCount += 1;
      failures.push(`${plan.target.title}: no eligible assignee`);
      continue;
    }

    if (opts.mode === 'auto' && !plan.requiresConfirmation) {
      const { error: assignErr } = await (sb as unknown as Rpc).rpc('apply_workload_assignment', {
        p_target_type: plan.target.targetType,
        p_target_id: plan.target.targetId,
        p_assignee: plan.best.userId,
        p_reason: plan.reason,
        p_recommendation_id: insertedRec.id,
        p_force: false,
      });

      if (assignErr) {
        const msg = mapAdminDbError(assignErr).error;
        failedCount += 1;
        failures.push(`${plan.target.title}: ${msg}`);
        await admin
          .from('workload_recommendations')
          .update({ status: 'failed', error_message: msg })
          .eq('id', insertedRec.id);
      } else {
        assignedCount += 1;
      }
    } else {
      recommendedCount += 1;
    }
  }

  const finalStatus =
    failedCount > 0 && assignedCount === 0 && recommendedCount === 0
      ? 'failed'
      : failedCount > 0
        ? 'partial'
        : 'completed';

  await admin
    .from('workload_batches')
    .update({
      status: finalStatus,
      assigned_count: assignedCount,
      recommended_count: recommendedCount,
      failed_count: failedCount,
      error_summary: failures.length ? failures.slice(0, 5).join('; ') : null,
      completed_at: new Date().toISOString(),
    })
    .eq('id', batchRow.id);

  if (failedCount > 0) {
    await admin.from('notifications').insert({
      user_id: actorId,
      type: 'workload_failed',
      title: `Workload batch completed with ${failedCount} failure${failedCount === 1 ? '' : 's'}`,
      body: failures.slice(0, 3).join(' · '),
      dedupe_key: `workload:batch:${batchRow.id}:failed`,
      action_required: 'Review failed assignments and retry or assign manually.',
    });
  } else if (recommendedCount > 0) {
    await admin.from('notifications').insert({
      user_id: actorId,
      type: 'ai_recommendation',
      title: `${recommendedCount} AI assignment recommendation${recommendedCount === 1 ? '' : 's'} ready for review`,
      body: 'Open AI Workload Distribution to review and apply fair team assignments.',
      dedupe_key: `workload:batch:${batchRow.id}:rec`,
      action_required: 'Review AI workload recommendations.',
    });
  }

  return {
    batchId: batchRow.id,
    totalItems: plans.length,
    assignedCount,
    recommendedCount,
    failedCount,
    status: finalStatus,
  };
}
