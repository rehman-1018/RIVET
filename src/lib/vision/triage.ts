import { z } from 'zod';
import { CATEGORIES, assessSeverity, classify, normalize, type Category, type Severity } from '@/engine';
import { DEFAULT_ROUTING, type Department } from '@/pipeline';
import { RECOMMENDATION, categoryLabel } from '@/lib/signals';
import { safetyRisk, type Priority } from '@/lib/priority';
import { safeFileName, sniffMime } from '@/lib/evidence';
import { resolveVisionConfig } from '@/lib/scout/provider';

export const MAX_TRIAGE_IMAGE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_TRIAGE_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp'] as const);
export type TriageImageMime = 'image/jpeg' | 'image/png' | 'image/webp';

const DEPARTMENTS: readonly Department[] = [
  'Store Operations',
  'Supply Chain',
  'Merchandising',
  'Digital',
  'HR',
] as const;

export interface ImageValidationResult {
  ok: boolean;
  mime?: TriageImageMime;
  fileName?: string;
  error?: string;
}

export function validateTriageImage(input: {
  name: string;
  size: number;
  bytes: Uint8Array;
}): ImageValidationResult {
  if (!input.size || input.bytes.length === 0) {
    return { ok: false, error: 'Choose an image file to upload.' };
  }
  if (input.size > MAX_TRIAGE_IMAGE_BYTES || input.bytes.length > MAX_TRIAGE_IMAGE_BYTES) {
    return { ok: false, error: 'Image is larger than the 5 MB triage limit.' };
  }
  const mime = sniffMime(input.bytes);
  if (!mime || !ALLOWED_TRIAGE_IMAGE_MIMES.has(mime as TriageImageMime)) {
    return { ok: false, error: 'Unsupported file type. Upload a JPG, PNG, or WebP photo.' };
  }
  const ext = (input.name.split('.').pop() ?? '').toLowerCase();
  const validExt =
    (mime === 'image/jpeg' && (ext === 'jpg' || ext === 'jpeg')) ||
    (mime === 'image/png' && ext === 'png') ||
    (mime === 'image/webp' && ext === 'webp');
  if (!validExt) {
    return { ok: false, error: `File extension .${ext || '(none)'} does not match image content (${mime}).` };
  }
  return { ok: true, mime: mime as TriageImageMime, fileName: safeFileName(input.name) };
}

export interface ExistingStoreIncidentRef {
  id: string;
  title: string;
  category: string;
  status: string;
  priority: string;
  first_detected_at: string;
  resolved_at?: string | null;
}

export interface RelatedIncidentMatch {
  id: string;
  title: string;
  category: string;
  status: string;
  priority: string;
  matchReason: string;
  isRecurrenceRisk: boolean;
}

export interface ImageTriageAnalysis {
  visionConfigured: boolean;
  usedFallback: boolean;
  visionProvider: string | null;
  notice: string;
  title: string;
  description: string;
  category: Category;
  categoryDisplay: string;
  severity: Severity;
  proposedSeverityRaw: Severity;
  department: Department;
  priority: Priority;
  suggestedAction: string;
  requiresHumanReview: boolean;
  reviewNotice: string | null;
  eligibleForAutoAssign: boolean;
  observableDetails: string[];
  limitations: string[];
  relatedIncidents: RelatedIncidentMatch[];
}

const VisionJsonSchema = z.object({
  title: z.string().trim().min(4).max(160),
  description: z.string().trim().min(8).max(1200),
  category: z.enum(CATEGORIES),
  severity: z.enum(['low', 'medium', 'high', 'critical']),
  department: z.enum(['Store Operations', 'Supply Chain', 'Merchandising', 'Digital', 'HR']).optional(),
  suggestedAction: z.string().trim().min(6).max(300),
  observableDetails: z.array(z.string().trim().min(3).max(200)).max(5).default([]),
  uncertainties: z.array(z.string().trim().min(3).max(200)).max(4).default([]),
});

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced?.[1] ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) return candidate.slice(start, end + 1);
  return candidate;
}

function severityToPriority(sev: Severity): Priority {
  if (sev === 'critical') return 'P1';
  if (sev === 'high') return 'P2';
  if (sev === 'medium') return 'P3';
  return 'P4';
}

export function matchRelatedStoreIncidents(
  category: Category,
  summaryText: string,
  candidates: ExistingStoreIncidentRef[],
): RelatedIncidentMatch[] {
  const tokens = new Set(
    normalize(summaryText)
      .split(' ')
      .filter((w) => w.length >= 4),
  );
  const matches: RelatedIncidentMatch[] = [];
  for (const c of candidates) {
    const sameCat = c.category === category;
    const titleWords = normalize(c.title).split(' ').filter((w) => w.length >= 4);
    const shared = titleWords.filter((w) => tokens.has(w));
    if (!sameCat && shared.length < 2) continue;
    const isResolved = c.status === 'resolved' || c.status === 'dismissed';
    matches.push({
      id: c.id,
      title: c.title,
      category: c.category,
      status: c.status,
      priority: c.priority,
      matchReason: sameCat
        ? isResolved
          ? 'Same issue category previously resolved at this store'
          : 'Same issue category already active at this store'
        : `Matching keywords (${shared.slice(0, 3).join(', ')})`,
      isRecurrenceRisk: isResolved && sameCat,
    });
  }
  return matches.slice(0, 4);
}

const VISION_SYSTEM_PROMPT = `You are RIVET's retail issue photo analyzer.
Describe ONLY what is directly visible in the store photo and optional staff caption.
Rules:
1. Never invent brand names, customer counts, temperatures, or hidden causes not visible in the image or stated in the staff note.
2. If the image is blurry or ambiguous, list uncertainties explicitly.
3. Reply with ONLY valid JSON matching:
{
  "title": "short operational summary (4-14 words)",
  "description": "plain description of what is visible and what store impact exists",
  "category": one of [${CATEGORIES.join(', ')}],
  "severity": "low" | "medium" | "high" | "critical",
  "department": one of ["Store Operations", "Supply Chain", "Merchandising", "Digital", "HR"],
  "suggestedAction": "concrete next fix step",
  "observableDetails": ["factual visual observation 1"],
  "uncertainties": ["what still needs human verification"]
}`;

export async function analyzeIssueImage(params: {
  bytes: Uint8Array;
  mime: TriageImageMime;
  fileName: string;
  notes?: string;
  existingIncidents?: ExistingStoreIncidentRef[];
  autoAssignLowRisk?: boolean;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<ImageTriageAnalysis> {
  const cleanNote = (params.notes ?? '').trim();
  const cfg = resolveVisionConfig(params.env ?? process.env);
  const fetchImpl = params.fetchImpl ?? fetch;

  let visionPayload: z.infer<typeof VisionJsonSchema> | null = null;
  let usedFallback = true;
  let visionProvider: string | null = null;
  let notice = '';

  if (cfg.configured) {
    try {
      const b64 = Buffer.from(params.bytes).toString('base64');
      const userPrompt = cleanNote
        ? `Staff caption/notes: ${cleanNote}\nFilename: ${safeFileName(params.fileName)}`
        : `No text caption was supplied. Filename: ${safeFileName(params.fileName)}`;
      let rawText = '';
      if (cfg.kind === 'anthropic') {
        const res = await fetchImpl('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-api-key': cfg.key,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 900,
            system: VISION_SYSTEM_PROMPT,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'image',
                    source: { type: 'base64', media_type: params.mime, data: b64 },
                  },
                  { type: 'text', text: userPrompt },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`Vision API returned HTTP ${res.status}`);
        const json = (await res.json()) as { content?: { type?: string; text?: string }[] };
        rawText = (json.content ?? [])
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n');
      } else {
        const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cfg.key}`,
          },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 900,
            messages: [
              { role: 'system', content: VISION_SYSTEM_PROMPT },
              {
                role: 'user',
                content: [
                  { type: 'text', text: userPrompt },
                  { type: 'image_url', image_url: { url: `data:${params.mime};base64,${b64}` } },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(20_000),
        });
        if (!res.ok) throw new Error(`Vision API returned HTTP ${res.status}`);
        const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        rawText = String(json.choices?.[0]?.message?.content ?? '');
      }
      const parsed = VisionJsonSchema.safeParse(JSON.parse(extractJsonObject(rawText)));
      if (parsed.success) {
        visionPayload = parsed.data;
        usedFallback = false;
        visionProvider = `${cfg.kind}:${cfg.model}`;
        notice = 'Vision AI analyzed the photo. Confirm or adjust the suggested fields before saving.';
      } else {
        notice = 'Vision AI response was not structured cleanly; using your caption and safe store defaults instead.';
      }
    } catch {
      notice = 'Vision AI request could not be completed; using your caption and safe store defaults instead.';
    }
  } else {
    notice =
      'Vision AI provider is not configured on this server; using your photo caption and file metadata only. Please verify category, description, and priority before saving.';
  }

  // Deterministic fail-closed fallback (never invents visual facts)
  const clueText = cleanNote || safeFileName(params.fileName).replace(/[-_.]/g, ' ');
  const cls = classify(clueText);
  const category: Category = visionPayload?.category ?? cls.category;
  const fallbackSeverity: Severity = cleanNote ? assessSeverity(cleanNote, category) : 'medium';
  const rawSeverity: Severity = visionPayload?.severity ?? fallbackSeverity;
  const department: Department =
    visionPayload?.department && DEPARTMENTS.includes(visionPayload.department)
      ? visionPayload.department
      : DEFAULT_ROUTING[category] ?? 'Store Operations';

  const title =
    visionPayload?.title ??
    (cleanNote ? cleanNote.slice(0, 110) : `${categoryLabel(category)} photo report — review required`);
  const description =
    visionPayload?.description ??
    (cleanNote
      ? `${cleanNote} (Photo attached for visual review; no automated image inspection was performed.)`
      : `Store photo uploaded (${safeFileName(params.fileName)}). Visual AI inspection was unavailable — add staff description before saving.`);
  const suggestedAction =
    visionPayload?.suggestedAction ?? (RECOMMENDATION[category] ?? RECOMMENDATION.other);

  const hasSafetySignal =
    rawSeverity === 'critical' ||
    safetyRisk(cleanNote) ||
    safetyRisk(description) ||
    safetyRisk(title);
  const requiresHumanReview = true;
  // Never auto-assign Critical / P1 or unreviewed safety hazards directly without human confirmation
  const safeProposedSeverity: Severity = hasSafetySignal ? 'high' : rawSeverity;
  const safePriority: Priority = hasSafetySignal ? 'P2' : severityToPriority(safeProposedSeverity);
  const reviewNotice = hasSafetySignal
    ? 'Potential safety hazard or critical issue detected. Manager review is required before confirming Critical (P1) priority.'
    : usedFallback
      ? 'Unverified rule-based draft (Vision AI offline). Staff confirmation is required before saving.'
      : 'AI suggestion only — confirm what is actually present at the store before creating the incident.';

  const eligibleForAutoAssign =
    Boolean(params.autoAssignLowRisk) &&
    !hasSafetySignal &&
    !usedFallback &&
    (safeProposedSeverity === 'low' || safeProposedSeverity === 'medium');

  const relatedIncidents = matchRelatedStoreIncidents(
    category,
    `${title} ${description}`,
    params.existingIncidents ?? [],
  );

  return {
    visionConfigured: cfg.configured && !usedFallback,
    usedFallback,
    visionProvider,
    notice,
    title,
    description,
    category,
    categoryDisplay: categoryLabel(category),
    severity: safeProposedSeverity,
    proposedSeverityRaw: rawSeverity,
    department,
    priority: safePriority,
    suggestedAction,
    requiresHumanReview,
    reviewNotice,
    eligibleForAutoAssign,
    observableDetails:
      visionPayload?.observableDetails.length
        ? visionPayload.observableDetails
        : cleanNote
          ? [`Staff caption provided: "${cleanNote.slice(0, 140)}"`]
          : ['No AI visual detections available; attached image requires manual staff inspection.'],
    limitations:
      visionPayload?.uncertainties.length
        ? visionPayload.uncertainties
        : usedFallback
          ? ['Automated visual extraction did not run; photo contents were not read by AI.']
          : ['Single photo angle only; verify root cause on site before closing.'],
    relatedIncidents,
  };
}
