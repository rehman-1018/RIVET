import { R5_MODEL_VERSION, classifyR5Feedback, type R5Prediction } from '@/lib/r5-classifier';
import { type Category, type Severity } from '@/engine';
import { RECOMMENDATION, categoryLabel } from '@/lib/signals';
import { groundNarrative } from '@/lib/scout/validate';
import { providerFromEnv, type LlmProvider } from '@/lib/scout/provider';
import type { IncidentRow } from '@/lib/dashboard';

export interface OrchestratorEvidenceRow {
  id: string;
  original_text: string;
  channel: string;
  timestamp: string;
  rating?: number | null;
  issue_type_id?: string | null;
  actionable_flag?: number | null;
  model_version?: string | null;
}

export interface OrchestratorActionRow {
  id: string;
  title: string;
  status: string;
  department?: string | null;
  assigned_to?: string | null;
  due_date?: string | null;
}

export interface OrchestratedBrief {
  scopeLabel: string;
  mode: 'ai-assisted' | 'rules-fallback';
  providerNote: string;
  insufficientData: boolean;
  incidentLinks: { id: string; title: string; priority: string; storeCode: string }[];
  questions: {
    whatIsHappening: string;
    whyDetected: string;
    supportingEvidence: { summary: string; quotes: { id: string; channel: string; excerpt: string; timestamp: string }[] };
    needsAttention: string;
    recommendedAction: string;
    recommendedOwner: string;
  };
  epistemic: {
    observedFacts: string[];
    mlPredictions: {
      modelVersion: string;
      issueTypeId: string;
      issueLabel: string;
      severity: Severity;
      actionable: boolean;
      confidencePct: number;
      note: string;
    } | null;
    aiHypotheses: { text: string; source: 'ai' | 'rules'; insufficient: boolean }[];
    recommendedActions: string[];
  };
}

function buildHypothesisCandidates(category: Category, storeName: string, observedCount: number): string[] {
  if (observedCount < 2) {
    return [];
  }
  const byCategory: Partial<Record<Category, string[]>> = {
    refrigeration: [
      `Compressor cycling, door-seal wear, or power-backup droop at ${storeName} may be causing temperature drift.`,
      'Restocking load during peak delivery windows may have delayed thermal recovery.',
    ],
    billing_payment: [
      'POS terminal software update, card-network latency, or receipt-printer jams could be slowing checkout settlement.',
      'Peak-hour cashier staffing or scanner calibration issues may explain repeated billing retries.',
    ],
    checkout_queue: [
      'Shift overlap gaps or open-lane bottlenecks during peak footfall windows may be extending queue wait times.',
    ],
    stock_shortage: [
      'Replenishment cycle lag or shelf-scan variance between warehouse GRN and store floor could be leaving high-velocity SKUs empty.',
    ],
    product_quality: [
      'Cold-chain breaks in transit or FEFO rotation gaps at store level may be affecting perishable batch freshness.',
    ],
    staff_behavior: [
      'Shift handoff pressure or floor coverage fatigue may be contributing to service friction on the floor.',
    ],
    app_website: [
      'Recent mobile checkout/OTP session timeout or store inventory sync delay may be affecting digital orders.',
    ],
    delivery: [
      'Last-mile dispatch SLA slippage or store-picking handoff delays could be driving late arrivals.',
    ],
  };
  return (
    byCategory[category] ?? [
      `Local operational process drift or recurring equipment wear at ${storeName} may explain repeated reports across ${observedCount} records.`,
    ]
  );
}

const LLM_CACHE = new Map<string, { at: number; val: { interpretation?: string; hypotheses?: string[]; note?: string } }>();
const LLM_CACHE_TTL_MS = 30_000;

function extractAllowedNums(text: string): Set<string> {
  return new Set((text.match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n))));
}

async function optionalLlmHypothesisWording(
  provider: LlmProvider,
  factsSummary: string,
  draftSummary: string,
  allowedNums: Set<string>,
): Promise<{ interpretation?: string; hypotheses?: string[]; note?: string }> {
  const cacheKey = `${provider.name}:${provider.model}:${factsSummary.slice(0, 240)}|${draftSummary.slice(0, 120)}`;
  const cached = LLM_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.at < LLM_CACHE_TTL_MS) {
    return cached.val;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    const raw = await Promise.race([
      provider.complete(
        'You summarize verified retail incident facts cleanly for store managers. Output JSON only: {"interpretation":"1-2 clear executive sentences using ONLY supplied numbers","hypotheses":["practical possible cause using may or could"]}. Never invent numbers, dates, stores, or quotes.',
        JSON.stringify({ factsSummary, draftSummary }),
      ),
      new Promise<never>((_, rej) => controller.signal.addEventListener('abort', () => rej(new Error('timeout')))),
    ]).finally(() => clearTimeout(timer));

    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return { note: 'Using instant operational summary from store records.' };
    const parsed = JSON.parse(match[0]) as { interpretation?: unknown; hypotheses?: unknown };
    const out: { interpretation?: string; hypotheses?: string[]; note?: string } = {};
    if (typeof parsed.interpretation === 'string') {
      const g = groundNarrative(parsed.interpretation, allowedNums);
      if (g.ok) out.interpretation = g.text;
    }
    if (Array.isArray(parsed.hypotheses)) {
      const valid = parsed.hypotheses
        .filter((h): h is string => typeof h === 'string')
        .filter((h) => groundNarrative(h, allowedNums).ok && /\b(may|might|could|possibly|potentially)\b/i.test(h))
        .slice(0, 2);
      if (valid.length) out.hypotheses = valid;
    }
    if (LLM_CACHE.size >= 64) {
      const firstKey = LLM_CACHE.keys().next().value;
      if (firstKey) LLM_CACHE.delete(firstKey);
    }
    LLM_CACHE.set(cacheKey, { at: Date.now(), val: out });
    return out;
  } catch {
    return { note: 'Using instant operational summary from store records.' };
  }
}

/**
 * Centralized server-side AI orchestration for a single incident & its linked evidence/actions.
 * Never invents counts, quotes, stores, or root causes; separates observed facts, ML predictions, AI hypotheses, and actions.
 */
export async function orchestrateIncidentBrief(params: {
  incident: IncidentRow & { baseline_source?: string | null; confidence?: number | null };
  evidence: OrchestratorEvidenceRow[];
  actions: OrchestratorActionRow[];
  ownerName: string | null;
  candidateOwnerName?: string | null;
  overdueCount: number;
  useLlm?: boolean;
}): Promise<OrchestratedBrief> {
  const { incident: inc, evidence, actions, ownerName, candidateOwnerName, overdueCount } = params;
  const channels = [...new Set(evidence.map((e) => e.channel))];
  const quotes = evidence.slice(0, 3).map((e) => ({
    id: e.id,
    channel: e.channel.replace('_', ' '),
    excerpt: e.original_text.slice(0, 180) + (e.original_text.length > 180 ? '…' : ''),
    timestamp: e.timestamp,
  }));

  const insufficientData = evidence.length < 2;
  const mlSampleText = evidence[0]?.original_text || inc.summary || inc.title;
  const mlPred: R5Prediction = classifyR5Feedback({
    text: mlSampleText,
    channel: evidence[0]?.channel ?? 'staff_note',
    storeCode: inc.store_code,
  });

  const catLabel = categoryLabel(inc.category);
  const playbook = RECOMMENDATION[inc.category as Category] ?? RECOMMENDATION.other;

  const whatIsHappening = `${inc.observed_count} report${inc.observed_count === 1 ? '' : 's'} flagged for ${catLabel.toLowerCase()} at ${inc.store_name} (${inc.store_code}, ${inc.region} region), status ${inc.status.replace('_', ' ')} (${inc.priority}).`;

  const whyDetected = inc.is_signal
    ? `Signal triggered vs ${inc.baseline_source ?? 'store'} baseline: ${inc.observed_count} observed vs ${inc.baseline_count.toFixed(2)} expected (${inc.anomaly_score.toFixed(1)}σ anomaly, ${Math.round(inc.corroboration_score * 100)}% corroboration${inc.detection_lead_hours !== null ? `, ${Math.round(inc.detection_lead_hours)}h lead time` : ''}).`
    : `Grouped via ${inc.observed_count} matching report${inc.observed_count === 1 ? '' : 's'} (${inc.priority} priority rule) across ${channels.length || 1} channel${channels.length === 1 ? '' : 's'}.`;

  const supportingSummary = insufficientData
    ? `Insufficient corroborating feedback (${evidence.length} linked feedback record). Gather more evidence before treating this as a systemic issue.`
    : `${evidence.length} linked feedback record${evidence.length === 1 ? '' : 's'} across ${channels.length} channel${channels.length === 1 ? '' : 's'} (${channels.map((c) => c.replace('_', ' ')).join(', ')}).`;

  const attentionParts: string[] = [];
  if (!ownerName) attentionParts.push('No owner assigned yet.');
  if (overdueCount > 0) attentionParts.push(`${overdueCount} overdue corrective action${overdueCount === 1 ? '' : 's'}.`);
  if (inc.verification_status === 'awaiting_verification') attentionParts.push('Completion evidence awaits manager verification.');
  if (inc.verification_status === 'rejected' || inc.verification_status === 'more_requested') attentionParts.push('Previous evidence was sent back and needs re-upload.');
  if (!attentionParts.length) {
    attentionParts.push(actions.length ? `${actions.length} tracked action${actions.length === 1 ? '' : 's'} in progress.` : 'Create a targeted corrective action or verify resolution evidence.');
  }

  const recommendedOwner = ownerName
    ? `Current owner: ${ownerName} (${inc.department}).`
    : candidateOwnerName
      ? `Unassigned — suggested candidate: ${candidateOwnerName} (${mlPred.owner_function} / ${inc.department} for ${inc.store_code}).`
      : `Unassigned — route to ${mlPred.owner_function} (${inc.department}) lead for ${inc.store_code}.`;

  let baseHypotheses = buildHypothesisCandidates(inc.category as Category, inc.store_name, Math.max(evidence.length, inc.observed_count));
  let finalWhat = whatIsHappening;
  let mode: 'ai-assisted' | 'rules-fallback' = 'rules-fallback';
  let providerNote = 'Instant operational summary generated from live store records.';

  if (params.useLlm) {
    const { provider, status } = providerFromEnv();
    if (provider) {
      const allowed = extractAllowedNums(`${whatIsHappening} ${whyDetected} ${supportingSummary} ${attentionParts.join(' ')}`);
      const llm = await optionalLlmHypothesisWording(
        provider,
        `${whatIsHappening} ${whyDetected} ${supportingSummary}`,
        playbook,
        allowed,
      );
      if (llm.interpretation) {
        finalWhat = llm.interpretation;
        mode = 'ai-assisted';
        providerNote = `AI executive summary (${status.model}) verified against live store records.`;
      } else if (llm.note) {
        providerNote = llm.note;
      }
      if (llm.hypotheses?.length) {
        baseHypotheses = llm.hypotheses;
        mode = 'ai-assisted';
      }
    } else {
      providerNote = 'Instant operational summary generated from live store records.';
    }
  }

  const hypothesesList: OrchestratedBrief['epistemic']['aiHypotheses'] = baseHypotheses.length
    ? baseHypotheses.map((text) => ({
        text,
        source: mode === 'ai-assisted' ? 'ai' : 'rules',
        insufficient: false,
      }))
    : [
        {
          text: 'Insufficient corroborating evidence to rank root-cause hypotheses; collect at least 2 independent reports.',
          source: 'rules',
          insufficient: true,
        },
      ];

  return {
    scopeLabel: `${inc.store_code} · ${inc.title}`,
    mode,
    providerNote,
    insufficientData,
    incidentLinks: [{ id: inc.id, title: inc.title, priority: inc.priority, storeCode: inc.store_code }],
    questions: {
      whatIsHappening: finalWhat,
      whyDetected,
      supportingEvidence: { summary: supportingSummary, quotes },
      needsAttention: attentionParts.join(' '),
      recommendedAction: playbook,
      recommendedOwner,
    },
    epistemic: {
      observedFacts: [
        `${inc.observed_count} feedback reports observed vs ${inc.baseline_count.toFixed(2)} store baseline (${inc.anomaly_score.toFixed(1)}σ).`,
        `${channels.length || 0} distinct feedback channels corroborated (${Math.round(inc.corroboration_score * 100)}%).`,
        `Workflow status: ${inc.status} · priority ${inc.priority} · verification ${inc.verification_status}.`,
      ],
      mlPredictions: {
        modelVersion: R5_MODEL_VERSION,
        issueTypeId: mlPred.issue_type_id,
        issueLabel: mlPred.issue_type,
        severity: mlPred.severity,
        actionable: mlPred.actionable_flag === 1,
        confidencePct: Math.round(mlPred.confidence * 100),
        note: 'Live TypeScript classifier prediction (independent of offline Python CLI benchmarks).',
      },
      aiHypotheses: hypothesesList,
      recommendedActions: [
        playbook,
        recommendedOwner,
        ...(actions.slice(0, 2).map((a) => `Open task (${a.status}): ${a.title}`)),
      ],
    },
  };
}

/**
 * Orchestrates a network-wide or regional portfolio brief directly from DB incident rows.
 */
export function orchestratePortfolioBrief(params: {
  scopeName: string;
  incidents: IncidentRow[];
  overdueIncidentIds: string[];
  feedbackCount: number;
  team: { id: string; name: string; role: string }[];
}): OrchestratedBrief {
  const { scopeName, incidents, overdueIncidentIds, feedbackCount, team } = params;
  const active = incidents.filter((i) => i.status !== 'resolved' && i.status !== 'dismissed');
  const p1 = active.filter((i) => i.priority === 'P1');
  const signals = active.filter((i) => i.is_signal);
  const unassignedUrgent = active.filter((i) => !i.assigned_to && (i.priority === 'P1' || i.priority === 'P2'));
  const top = [...active].sort((a, b) => b.priority_score - a.priority_score)[0] ?? null;

  const ownerName = top?.assigned_to ? team.find((t) => t.id === top.assigned_to)?.name ?? 'Assigned staff' : null;
  const insufficientData = active.length === 0;

  return {
    scopeLabel: scopeName,
    mode: 'rules-fallback',
    providerNote: 'Instant operational summary generated from live store records.',
    insufficientData,
    incidentLinks: active.slice(0, 4).map((i) => ({
      id: i.id,
      title: i.title,
      priority: i.priority,
      storeCode: i.store_code,
    })),
    questions: {
      whatIsHappening: active.length
        ? `${active.length} active incident${active.length === 1 ? '' : 's'} across ${scopeName} (${p1.length} critical P1, ${signals.length} emerging signals) from ${feedbackCount.toLocaleString('en-IN')} analyzed records.`
        : `No active incidents in ${scopeName} across ${feedbackCount.toLocaleString('en-IN')} analyzed records.`,
      whyDetected: top
        ? `Highest-urgency issue is ${top.title} (${top.priority}, ${top.observed_count} observed vs ${top.baseline_count.toFixed(1)} baseline, ${top.anomaly_score.toFixed(1)}σ).`
        : 'All monitored baselines are currently within normal range.',
      supportingEvidence: {
        summary: top
          ? `${top.observed_count} linked customer/staff records back ${top.title} at ${top.store_name}.`
          : 'No unresolved incident evidence chains currently pending.',
        quotes: [],
      },
      needsAttention: `${unassignedUrgent.length} urgent unassigned issue${unassignedUrgent.length === 1 ? '' : 's'} and ${overdueIncidentIds.length} incident${overdueIncidentIds.length === 1 ? '' : 's'} with overdue tasks.`,
      recommendedAction: top
        ? RECOMMENDATION[top.category as Category] ?? RECOMMENDATION.other
        : 'Continue routine monitoring and daily feedback ingestion.',
      recommendedOwner: top
        ? ownerName
          ? `${ownerName} owns top issue (${top.department}).`
          : `Assign ${top.department} owner for ${top.store_code}.`
        : 'No immediate escalation required.',
    },
    epistemic: {
      observedFacts: [
        `${active.length} active incidents (${p1.length} P1, ${signals.length} emerging signals).`,
        `${overdueIncidentIds.length} incidents have overdue corrective actions.`,
        `${feedbackCount.toLocaleString('en-IN')} total feedback records in scope.`,
      ],
      mlPredictions: top
        ? (() => {
            const pred = classifyR5Feedback({ text: top.title, channel: 'staff_note', storeCode: top.store_code });
            return {
              modelVersion: R5_MODEL_VERSION,
              issueTypeId: pred.issue_type_id,
              issueLabel: pred.issue_type,
              severity: pred.severity,
              actionable: pred.actionable_flag === 1,
              confidencePct: Math.round(pred.confidence * 100),
              note: 'Live TypeScript classifier tag on top-ranked incident.',
            };
          })()
        : null,
      aiHypotheses: top
        ? [
            {
              text: `${categoryLabel(top.category)} concentration at ${top.store_name} may reflect recurring operational equipment or staffing load that warrants verification.`,
              source: 'rules',
              insufficient: false,
            },
          ]
        : [
            {
              text: 'Insufficient active anomalies to generate risk hypotheses.',
              source: 'rules',
              insufficient: true,
            },
          ],
      recommendedActions: top
        ? [
            `Prioritize ${top.title} (${top.store_code}): ${RECOMMENDATION[top.category as Category] ?? RECOMMENDATION.other}`,
            ...(unassignedUrgent.length > 0 ? [`Assign owners to ${unassignedUrgent.length} unassigned P1/P2 incident(s).`] : []),
          ]
        : ['Maintain scheduled monitoring across stores.'],
    },
  };
}

/**
 * Async portfolio AI orchestration: builds verified operational facts deterministically and upgrades
 * executive wording & possible causes via the configured LLM (validated against observed numbers).
 */
export async function orchestratePortfolioBriefAsync(
  params: Parameters<typeof orchestratePortfolioBrief>[0] & { useLlm?: boolean },
): Promise<OrchestratedBrief> {
  const base = orchestratePortfolioBrief(params);
  if (!params.useLlm || base.insufficientData) return base;
  const { provider, status } = providerFromEnv();
  if (!provider) return base;

  const factsSummary = [
    base.questions.whatIsHappening,
    base.questions.whyDetected,
    base.questions.needsAttention,
    ...base.epistemic.observedFacts,
  ].join(' ');
  const allowed = extractAllowedNums(factsSummary);
  const llm = await optionalLlmHypothesisWording(provider, factsSummary, base.questions.recommendedAction, allowed);
  if (!llm.interpretation && !llm.hypotheses?.length) {
    return llm.note ? { ...base, providerNote: llm.note } : base;
  }
  return {
    ...base,
    mode: 'ai-assisted',
    providerNote: `AI executive summary (${status.model}) verified against live store records.`,
    questions: {
      ...base.questions,
      whatIsHappening: llm.interpretation ?? base.questions.whatIsHappening,
    },
    epistemic: {
      ...base.epistemic,
      aiHypotheses: llm.hypotheses?.length
        ? llm.hypotheses.map((text) => ({ text, source: 'ai' as const, insufficient: false }))
        : base.epistemic.aiHypotheses,
    },
  };
}
