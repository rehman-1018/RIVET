export interface ProofPolicy {
  category: string;
  requireBeforeAfterPhotos: boolean;
  requireOperationalProof: boolean;
  supportsTemperature: boolean;
  supportsRestockQty: boolean;
  summary: string;
}

export interface ProofEvidenceInput {
  id?: string;
  kind: string;
  mime_type?: string;
  size_bytes?: number;
  status?: string;
  created_at?: string;
  measurements?: {
    temperature_c?: number | null;
    restock_qty?: number | null;
    byte_signature?: number[] | null;
  } | null;
}

export interface ProofAnalysisResult {
  policy: ProofPolicy;
  hasBefore: boolean;
  hasAfter: boolean;
  hasApprovedEvidence: boolean;
  timestampsValid: boolean;
  completenessScore: number;
  visualChangeScore: number | null;
  meetsSubmissionPolicy: boolean;
  missingRequirements: string[];
  explanation: string;
}

const BEFORE_AFTER_PHOTO_CATS = new Set([
  'refrigeration',
  'ac_temperature',
  'stock_shortage',
  'product_availability',
  'product_quality',
  'cleanliness',
  'facilities',
  'security',
]);

const OPERATIONAL_PROOF_CATS = new Set([
  'billing_payment',
  'checkout_queue',
  'pricing_mismatch',
  'promotions',
  'returns_refunds',
  'app_website',
  'loyalty',
]);

export function getProofPolicyForCategory(category: string, priority: string): ProofPolicy {
  const highOrCritical = priority === 'P1' || priority === 'P2';
  if (BEFORE_AFTER_PHOTO_CATS.has(category)) {
    const supportsTemperature = category === 'refrigeration' || category === 'ac_temperature';
    const supportsRestockQty = category === 'stock_shortage' || category === 'product_availability';
    return {
      category,
      requireBeforeAfterPhotos: highOrCritical || category === 'refrigeration' || category === 'stock_shortage' || category === 'cleanliness',
      requireOperationalProof: false,
      supportsTemperature,
      supportsRestockQty,
      summary: supportsTemperature
        ? 'Requires Before photo + After photo (and optional temperature reading).'
        : supportsRestockQty
          ? 'Requires Before shelf photo + After restocked shelf photo.'
          : 'Requires Before photo + After photo showing physical remediation.',
    };
  }
  if (OPERATIONAL_PROOF_CATS.has(category)) {
    return {
      category,
      requireBeforeAfterPhotos: false,
      requireOperationalProof: highOrCritical,
      supportsTemperature: false,
      supportsRestockQty: false,
      summary: 'Requires operational before/after evidence (photo, work-order, or maintenance report).',
    };
  }
  return {
    category,
    requireBeforeAfterPhotos: false,
    requireOperationalProof: highOrCritical,
    supportsTemperature: false,
    supportsRestockQty: false,
    summary: highOrCritical
      ? 'Requires verified supporting evidence (photo, report, or staff note).'
      : 'Supporting photo or note recommended; manager verification applies.',
  };
}

/**
 * Computes a deterministic 16-bin byte frequency histogram signature (no external binary image decoder required)
 * so before/after image pairs can be compared safely on serverless runtimes without fabricating semantics.
 */
export function computeByteSignature(bytes: Uint8Array): number[] {
  const bins = new Array<number>(16).fill(0);
  if (!bytes.length) return bins;
  const step = Math.max(1, Math.floor(bytes.length / 4096));
  let sampled = 0;
  for (let i = 0; i < bytes.length; i += step) {
    bins[bytes[i] >> 4] += 1;
    sampled += 1;
  }
  return bins.map((count) => Math.round((count / Math.max(1, sampled)) * 1000) / 1000);
}

export function computeVisualByteDeltaScore(sigBefore: number[], sigAfter: number[]): number | null {
  if (sigBefore.length !== 16 || sigAfter.length !== 16) return null;
  let l1 = 0;
  for (let i = 0; i < 16; i += 1) {
    l1 += Math.abs((sigBefore[i] ?? 0) - (sigAfter[i] ?? 0));
  }
  // L1 distance between normalized probability distributions lies in [0, 2]; scale conservatively to [0, 100]
  return Math.min(100, Math.round((l1 / 1.1) * 100 * 10) / 10);
}

export function evaluateProofOfFix(opts: {
  category: string;
  priority: string;
  evidence: readonly ProofEvidenceInput[];
  resolutionNote?: string | null;
}): ProofAnalysisResult {
  const policy = getProofPolicyForCategory(opts.category, opts.priority);
  const validItems = opts.evidence.filter((e) => e.status !== 'rejected');

  const beforeItems = validItems.filter((e) => e.kind === 'before_photo' || e.kind === 'inspection_photo');
  const afterItems = validItems.filter((e) => e.kind === 'after_photo');
  const operationalItems = validItems.filter((e) =>
    ['after_photo', 'before_photo', 'inspection_photo', 'maintenance_report', 'repair_document', 'work_order', 'staff_note'].includes(e.kind),
  );

  const hasBefore = beforeItems.length > 0;
  const hasAfter = afterItems.length > 0;
  const hasApprovedEvidence = opts.evidence.some((e) => e.status === 'approved');

  // Verify timestamps when both before and after photos exist
  let timestampsValid = true;
  if (beforeItems.length > 0 && afterItems.length > 0) {
    const earliestBefore = Math.min(...beforeItems.map((b) => Date.parse(b.created_at ?? '') || 0).filter(Boolean));
    const latestAfter = Math.max(...afterItems.map((a) => Date.parse(a.created_at ?? '') || 0).filter(Boolean));
    if (earliestBefore > 0 && latestAfter > 0 && latestAfter < earliestBefore) {
      timestampsValid = false;
    }
  }

  // Visual byte/frame signature comparison when before & after both captured byte_signature
  let visualChangeScore: number | null = null;
  const sigB = beforeItems.find((b) => Array.isArray(b.measurements?.byte_signature))?.measurements?.byte_signature;
  const sigA = afterItems.find((a) => Array.isArray(a.measurements?.byte_signature))?.measurements?.byte_signature;
  if (sigB && sigA) {
    visualChangeScore = computeVisualByteDeltaScore(sigB, sigA);
  }

  const missingRequirements: string[] = [];
  if (policy.requireBeforeAfterPhotos) {
    if (!hasBefore) missingRequirements.push('Upload Before photo (or Inspection photo)');
    if (!hasAfter) missingRequirements.push('Upload After photo showing remediation');
  } else if (policy.requireOperationalProof && operationalItems.length === 0) {
    missingRequirements.push('Upload operational resolution proof (photo, maintenance report, or work order)');
  }
  if (!timestampsValid) {
    missingRequirements.push('After photo must be captured after Before photo');
  }

  const hasNote = Boolean(opts.resolutionNote && opts.resolutionNote.trim().length >= 5);
  const hasMeasurement = validItems.some(
    (e) =>
      (e.measurements?.temperature_c !== undefined && e.measurements?.temperature_c !== null) ||
      (e.measurements?.restock_qty !== undefined && e.measurements?.restock_qty !== null),
  );

  // Weighted completeness score (never auto-approves resolution!)
  let score = 0;
  if (policy.requireBeforeAfterPhotos) {
    if (hasBefore) score += 35;
    if (hasAfter) score += 40;
    if (timestampsValid && hasBefore && hasAfter) score += 10;
    if (hasNote) score += 10;
    if (hasMeasurement || operationalItems.length >= 2) score += 5;
  } else if (policy.requireOperationalProof) {
    if (operationalItems.length >= 1) score += 55;
    if (operationalItems.length >= 2 || (hasBefore && hasAfter)) score += 20;
    if (hasNote) score += 15;
    if (hasApprovedEvidence) score += 10;
  } else {
    if (validItems.length > 0) score += 70;
    if (hasNote) score += 20;
    if (hasApprovedEvidence) score += 10;
  }
  const completenessScore = Math.min(100, Math.round(score));
  const meetsSubmissionPolicy = missingRequirements.length === 0;

  const detailParts = [
    `Evidence completeness: ${completenessScore}%`,
    visualChangeScore !== null
      ? `Image frame/byte difference signal: ${visualChangeScore}% (byte distribution delta only — does NOT prove physical fix semantically)`
      : null,
    meetsSubmissionPolicy
      ? 'Category proof checklist satisfied; requires explicit manager approval before closing.'
      : `Missing: ${missingRequirements.join('; ')}.`,
  ].filter(Boolean);

  return {
    policy,
    hasBefore,
    hasAfter,
    hasApprovedEvidence,
    timestampsValid,
    completenessScore,
    visualChangeScore,
    meetsSubmissionPolicy,
    missingRequirements,
    explanation: detailParts.join(' · '),
  };
}
