export type RetailSignalType =
  | 'stockout_risk'
  | 'markdown_rescue'
  | 'customer_recovery'
  | 'store_autopilot';

export type RetailRiskLevel =
  | 'critical'
  | 'high'
  | 'moderate'
  | 'low'
  | 'insufficient_data';

export type RetailConfidenceLevel = 'high' | 'medium' | 'low' | 'unavailable';

export type RecoveryLifecycleStatus =
  | 'not_applicable'
  | 'suggested'
  | 'awaiting_approval'
  | 'approved'
  | 'customer_contacted'
  | 'resolved'
  | 'declined'
  | 'closed';

export const STOCKOUT_THRESHOLDS = {
  criticalHours: 4,
  highHours: 12,
  moderateHours: 36,
} as const;

export const MARKDOWN_TIERS = {
  noMarkdownAboveDays: 7,
  mildMinDays: 3,
  mildMaxDays: 7,
  mildDiscountPct: 20,
  perishableMildDiscountPct: 25,
  strongMinDays: 1,
  strongMaxDays: 2,
  strongDiscountPct: 40,
} as const;

const PERISHABLE_CATEGORIES = new Set([
  'dairy',
  'fresh produce',
  'produce',
  'bakery',
  'meat',
  'frozen',
  'chilled',
  'beverages',
]);

export interface StockoutEvaluationInput {
  storeId: string;
  sku: string;
  productName: string;
  productCategory: string;
  availableQuantity: number;
  backroomQuantity?: number;
  hourlySalesVelocity: number;
  supplierLeadTimeHours?: number;
  replenishmentStatus?: string;
  availabilityComplaintCount?: number;
  activeIncidentCount?: number;
  aisleZone?: string | null;
}

export interface StockoutEvaluationResult {
  dedupeKey: string;
  sku: string;
  productName: string;
  productCategory: string;
  availableQuantity: number;
  backroomQuantity: number;
  hourlySalesVelocity: number;
  estimatedHoursUntilStockout: number | null;
  riskLevel: RetailRiskLevel;
  confidenceLevel: RetailConfidenceLevel;
  reason: string;
  dataLimitations: string | null;
  recommendedAction: string;
  recommendationKind: 'backroom_replenish' | 'supplier_replenish' | 'review_velocity';
  requiresApproval: boolean;
}

/**
 * Feature 1: Deterministic Shelf-to-Stockout baseline.
 * Never divides by zero or fabricates sales velocity; marks zero/missing velocity as insufficient_data.
 */
export function evaluateStockoutRisk(
  input: StockoutEvaluationInput,
  thresholds = STOCKOUT_THRESHOLDS,
): StockoutEvaluationResult {
  const available = Number.isFinite(input.availableQuantity) ? Math.max(0, input.availableQuantity) : 0;
  const backroom = Number.isFinite(input.backroomQuantity ?? 0) ? Math.max(0, input.backroomQuantity ?? 0) : 0;
  const velocity = Number.isFinite(input.hourlySalesVelocity) ? Math.max(0, input.hourlySalesVelocity) : 0;
  const complaints = Math.max(0, input.availabilityComplaintCount ?? 0);
  const incCount = Math.max(0, input.activeIncidentCount ?? 0);
  const dedupeKey = `retail:stockout:${input.storeId}:${input.sku.toUpperCase()}`;

  if (velocity <= 0) {
    const elevatedByComplaints = available <= 5 && (complaints > 0 || incCount > 0);
    return {
      dedupeKey,
      sku: input.sku,
      productName: input.productName,
      productCategory: input.productCategory,
      availableQuantity: available,
      backroomQuantity: backroom,
      hourlySalesVelocity: 0,
      estimatedHoursUntilStockout: null,
      riskLevel: elevatedByComplaints ? 'moderate' : 'insufficient_data',
      confidenceLevel: 'unavailable',
      reason:
        elevatedByComplaints
          ? `${available} unit(s) on record with ${complaints} customer availability complaint(s), but sales velocity is 0/unavailable.`
          : 'Estimated hourly sales velocity is 0 or unavailable; stockout time cannot be reliably predicted.',
      dataLimitations: 'No positive hourly velocity recorded — prediction unavailable until sell-through data is supplied.',
      recommendedAction:
        backroom > 0
          ? 'Verify backroom stock on floor & record hourly velocity'
          : 'Audit physical shelf count and enable velocity tracking',
      recommendationKind: 'review_velocity',
      requiresApproval: false,
    };
  }

  const hours = Number((available / velocity).toFixed(1));
  let riskLevel: RetailRiskLevel =
    hours <= thresholds.criticalHours
      ? 'critical'
      : hours <= thresholds.highHours
        ? 'high'
        : hours <= thresholds.moderateHours
          ? 'moderate'
          : 'low';

  if (complaints >= 2 && riskLevel === 'moderate') {
    riskLevel = 'high';
  }

  const confidenceLevel: RetailConfidenceLevel =
    complaints > 0 || incCount > 0 ? 'high' : velocity > 0 ? 'medium' : 'low';

  const signalContext =
    complaints > 0 || incCount > 0
      ? ` Corroborated by ${complaints} availability report(s) and ${incCount} active incident(s).`
      : '';

  const leadNote =
    input.supplierLeadTimeHours && hours < input.supplierLeadTimeHours
      ? ` Runout (${hours}h) is shorter than supplier lead time (${input.supplierLeadTimeHours}h).`
      : '';

  const recKind = backroom > 0 ? 'backroom_replenish' : 'supplier_replenish';
  const recommendedAction =
    backroom > 0
      ? `Replenish shelf from ${backroom} backroom unit(s) and create floor replenishment task`
      : `Request supplier replenishment (lead ${input.supplierLeadTimeHours ?? 24}h) — requires manager approval`;

  return {
    dedupeKey,
    sku: input.sku,
    productName: input.productName,
    productCategory: input.productCategory,
    availableQuantity: available,
    backroomQuantity: backroom,
    hourlySalesVelocity: velocity,
    estimatedHoursUntilStockout: hours,
    riskLevel,
    confidenceLevel,
    reason: `${available} unit(s) remaining at ~${velocity}/hr (~${hours}h until stockout).${leadNote}${signalContext}`,
    dataLimitations: 'Deterministic straight-line estimate (available / hourly velocity); excludes promotional surges.',
    recommendedAction,
    recommendationKind: recKind,
    requiresApproval: recKind === 'supplier_replenish',
  };
}

export interface MarkdownEvaluationInput {
  storeId: string;
  batchId: string;
  sku: string;
  batchNumber: string;
  productName: string;
  productCategory: string;
  availableQuantity: number;
  unit: string;
  unitPrice: number;
  daysUntilExpiry: number;
  expiryDate: string;
}

export interface MarkdownEvaluationResult {
  dedupeKey: string;
  recommended: boolean;
  riskLevel: RetailRiskLevel;
  confidenceLevel: RetailConfidenceLevel;
  tierLabel: string;
  suggestedDiscountPct: number;
  currentUnitPrice: number | null;
  suggestedMarkdownPrice: number | null;
  estimatedValueAtRisk: number | null;
  reason: string;
  dataLimitations: string;
  recommendedAction: string;
  requiresApproval: boolean;
}

/**
 * Feature 2: Smart Markdown & Waste Rescue.
 * Recommends configurable markdowns for near-expiry inventory requiring manager approval.
 * Clearly distinguishes estimated value at risk from verified financial outcomes.
 */
export function evaluateMarkdownRescue(
  input: MarkdownEvaluationInput,
  tiers = MARKDOWN_TIERS,
): MarkdownEvaluationResult {
  const dedupeKey = `retail:markdown:${input.storeId}:${input.sku.toUpperCase()}:${input.batchNumber.toUpperCase()}`;
  const qty = Number.isFinite(input.availableQuantity) ? Math.max(0, input.availableQuantity) : 0;
  const hasPrice = Number.isFinite(input.unitPrice) && input.unitPrice > 0;
  const valueAtRisk = hasPrice ? Number((qty * input.unitPrice).toFixed(2)) : null;
  const isPerishable = PERISHABLE_CATEGORIES.has(input.productCategory.trim().toLowerCase());

  if (!Number.isFinite(input.daysUntilExpiry) || !input.expiryDate) {
    return {
      dedupeKey,
      recommended: false,
      riskLevel: 'insufficient_data',
      confidenceLevel: 'unavailable',
      tierLabel: 'Missing Expiry Metadata',
      suggestedDiscountPct: 0,
      currentUnitPrice: hasPrice ? input.unitPrice : null,
      suggestedMarkdownPrice: null,
      estimatedValueAtRisk: valueAtRisk,
      reason: `Batch ${input.batchNumber} is missing a valid expiry date; markdown eligibility cannot be calculated.`,
      dataLimitations: 'Add a valid batch expiry date before evaluating markdown rescue tiers.',
      recommendedAction: 'Record verified batch expiry date on inventory intake',
      requiresApproval: false,
    };
  }

  if (input.daysUntilExpiry > tiers.noMarkdownAboveDays) {
    return {
      dedupeKey,
      recommended: false,
      riskLevel: 'low',
      confidenceLevel: hasPrice ? 'medium' : 'low',
      tierLabel: 'No Markdown Needed',
      suggestedDiscountPct: 0,
      currentUnitPrice: hasPrice ? input.unitPrice : null,
      suggestedMarkdownPrice: null,
      estimatedValueAtRisk: valueAtRisk,
      reason: `${input.daysUntilExpiry} days remain before expiry (${input.expiryDate}); above ${tiers.noMarkdownAboveDays}-day threshold.`,
      dataLimitations: hasPrice ? 'Estimated exposure only; no demand guarantee.' : 'Unit price not set; estimated exposure unavailable.',
      recommendedAction: 'Monitor FEFO rotation normally',
      requiresApproval: false,
    };
  }

  if (input.daysUntilExpiry <= 0) {
    return {
      dedupeKey,
      recommended: true,
      riskLevel: 'critical',
      confidenceLevel: hasPrice ? 'high' : 'medium',
      tierLabel: 'Expiring Today / Expired — Urgent Manager Review',
      suggestedDiscountPct: 0,
      currentUnitPrice: hasPrice ? input.unitPrice : null,
      suggestedMarkdownPrice: null,
      estimatedValueAtRisk: valueAtRisk,
      reason:
        input.daysUntilExpiry < 0
          ? `Batch ${input.batchNumber} expired on ${input.expiryDate}. Sale must remain blocked.`
          : `Batch ${input.batchNumber} expires today (${input.expiryDate}) with ${qty} ${input.unit} remaining.`,
      dataLimitations: 'Expired or day-of-expiry stock requires compliance check before any markdown or disposal.',
      recommendedAction: 'Urgent manager review: verify sale block, removal, or supplier replacement',
      requiresApproval: true,
    };
  }

  const pct =
    input.daysUntilExpiry <= tiers.strongMaxDays
      ? tiers.strongDiscountPct
      : isPerishable
        ? tiers.perishableMildDiscountPct
        : tiers.mildDiscountPct;

  const newPrice = hasPrice ? Number((input.unitPrice * (1 - pct / 100)).toFixed(2)) : null;

  return {
    dedupeKey,
    recommended: true,
    riskLevel: input.daysUntilExpiry <= tiers.strongMaxDays ? 'high' : 'moderate',
    confidenceLevel: hasPrice ? 'medium' : 'low',
    tierLabel: input.daysUntilExpiry <= tiers.strongMaxDays ? 'Stronger Near-Expiry Markdown' : 'Mild Near-Expiry Markdown',
    suggestedDiscountPct: pct,
    currentUnitPrice: hasPrice ? input.unitPrice : null,
    suggestedMarkdownPrice: newPrice,
    estimatedValueAtRisk: valueAtRisk,
    reason: `${qty} ${input.unit} expiring in ${input.daysUntilExpiry} day(s) (${input.expiryDate}). Suggest ${pct}% simulated markdown${newPrice !== null ? ` (₹${input.unitPrice} → ₹${newPrice})` : ''}.`,
    dataLimitations: hasPrice
      ? 'Estimated value at risk is unverified gross retail value; realized waste avoided depends on verified post-markdown sell-through.'
      : 'Unit price is not set on this batch — price & rupee risk shown as Not available until price is entered.',
    recommendedAction: `Manager approval required to apply ${pct}% markdown on ${input.batchNumber}`,
    requiresApproval: true,
  };
}

export interface CustomerRecoveryInput {
  storeId: string;
  incidentId: string;
  feedbackId?: string | null;
  trackingCode?: string | null;
  category: string;
  title: string;
  matchedSku?: string | null;
  availableSubstitutes: Array<{ sku: string; productName: string; availableQuantity: number; unit: string }>;
}

export interface CustomerRecoveryPlan {
  dedupeKey: string;
  scenario: string;
  riskLevel: RetailRiskLevel;
  confidenceLevel: RetailConfidenceLevel;
  recommendedAction: string;
  substituteSuggestion: { sku: string; productName: string; availableQuantity: number; unit: string } | null;
  simulatedCourtesyCredit: { label: string; simulated: true };
  customerSafeStatus: string;
  requiresApproval: boolean;
}

const RECOVERY_ELIGIBLE = new Set([
  'product_availability',
  'stock_shortage',
  'product_quality',
  'pricing_mismatch',
  'delivery',
  'billing_payment',
  'ac_temperature',
  'refrigeration',
  'staff_behavior',
  'cleanliness',
]);

/**
 * Feature 3: Customer Promise Recovery.
 * Connects incident + tracking ID + substitute lookup while keeping internal details strictly private.
 */
export function evaluateCustomerRecovery(input: CustomerRecoveryInput): CustomerRecoveryPlan | null {
  if (!RECOVERY_ELIGIBLE.has(input.category)) return null;
  const sub = input.availableSubstitutes.find((s) => s.sku !== input.matchedSku && s.availableQuantity > 0) ?? null;

  const scenarioMap: Record<string, string> = {
    product_availability: 'Product unavailable recovery',
    stock_shortage: 'Stock shortage recovery',
    product_quality: 'Quality / near-expiry product recovery',
    pricing_mismatch: 'Billing / price mismatch recovery',
    delivery: 'Delivery delay / miss recovery',
    billing_payment: 'Checkout / payment failure recovery',
  };
  const scenario = scenarioMap[input.category] ?? 'Store experience recovery';

  const actionParts = [
    sub
      ? `Offer verified in-stock substitute: ${sub.productName} (${sub.sku}, ${sub.availableQuantity} ${sub.unit} available)`
      : 'Send personalized branch follow-up with restock ETA',
    'simulated store courtesy credit (requires manager approval)',
  ];

  const customerSafeStatus = sub
    ? 'We are reviewing your product issue. A store manager is checking an available in-store alternative for you.'
    : 'We are reviewing your store feedback. A branch manager is coordinating a follow-up update for you.';

  return {
    dedupeKey: `retail:recovery:${input.storeId}:${input.incidentId}`,
    scenario,
    riskLevel: input.category === 'product_quality' || input.category === 'product_availability' ? 'high' : 'moderate',
    confidenceLevel: sub ? 'high' : 'medium',
    recommendedAction: actionParts.join(' + '),
    substituteSuggestion: sub,
    simulatedCourtesyCredit: {
      label: '₹100 simulated store courtesy voucher (Demo simulation — no automatic financial credit)',
      simulated: true,
    },
    customerSafeStatus,
    requiresApproval: true,
  };
}

export interface StaffAssigneeCandidate {
  id: string;
  name: string;
  role: string;
  store_id: string | null;
  company_id: string | null;
  department: string | null;
  openTaskCount: number;
}

/**
 * Feature 4: Store Action Autopilot transparent, store-scoped assignee selection.
 * Never picks users outside the target company or store.
 */
export function selectAutopilotAssignee(
  candidates: StaffAssigneeCandidate[],
  opts: { companyId: string; storeId: string; preferredDepartment?: string },
): { id: string; name: string; reason: string } | null {
  const scoped = candidates.filter(
    (c) =>
      c.company_id === opts.companyId &&
      (c.store_id === opts.storeId || (c.store_id === null && (c.role === 'manager' || c.role === 'admin'))),
  );
  if (!scoped.length) return null;

  const sorted = [...scoped].sort((a, b) => {
    const aStoreExact = a.store_id === opts.storeId ? 0 : 1;
    const bStoreExact = b.store_id === opts.storeId ? 0 : 1;
    const aRoleRank = a.role === 'store_ops' ? 0 : a.role === 'manager' ? 1 : 2;
    const bRoleRank = b.role === 'store_ops' ? 0 : b.role === 'manager' ? 1 : 2;
    const aDeptMatch = opts.preferredDepartment && a.department === opts.preferredDepartment ? 0 : 1;
    const bDeptMatch = opts.preferredDepartment && b.department === opts.preferredDepartment ? 0 : 1;
    return (
      aStoreExact - bStoreExact ||
      aDeptMatch - bDeptMatch ||
      aRoleRank - bRoleRank ||
      a.openTaskCount - b.openTaskCount ||
      a.name.localeCompare(b.name)
    );
  });

  const best = sorted[0];
  return {
    id: best.id,
    name: best.name,
    reason: `Assigned within store scope to ${best.name} (${best.role}, ${best.openTaskCount} open task(s)).`,
  };
}
