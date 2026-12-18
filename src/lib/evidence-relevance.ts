import { z } from 'zod';
import { CATEGORIES, normalize, type Category } from '@/engine';
import { categoryLabel } from '@/lib/signals';
import { resolveVisionConfig } from '@/lib/scout/provider';
import type { EvidenceMime } from '@/lib/evidence';

export type EvidenceRelevanceResult =
  | {
      ok: true;
      checkedWith: 'vision' | 'pattern';
      detectedSubject?: string;
      detectedCategory?: string;
    }
  | {
      ok: false;
      checkedWith: 'vision' | 'pattern';
      detectedSubject: string;
      detectedCategory: string;
      error: string;
    };

const IMAGE_MIMES = new Set<EvidenceMime>(['image/jpeg', 'image/png', 'image/webp']);

const RelevanceSchema = z.object({
  detectedSubject: z.string().trim().min(2).max(160),
  detectedCategory: z.string().trim().min(2).max(60),
  matchesIncident: z.boolean(),
  confidence: z.number().min(0).max(1).default(0.8),
  reason: z.string().trim().min(4).max(300),
});

/** Mutually exclusive physical subject patterns used as deterministic fallback & cross-check. */
const EXCLUSIVE_PATTERNS: { category: Category | 'unrelated'; label: string; regex: RegExp }[] = [
  {
    category: 'ac_temperature',
    label: 'AC / HVAC air conditioning',
    regex: /\b(ac|a\/c|air[\s_-]*conditioner|aircon|split[\s_-]*ac|window[\s_-]*ac|hvac|thermostat|ac[\s_-]*unit|ac[\s_-]*vent|ceiling[\s_-]*ac)\b/i,
  },
  {
    category: 'refrigeration',
    label: 'refrigerator / cold-storage freezer',
    regex: /\b(fridge|refrigerator|freezer|chiller|cold[\s_-]*room|deep[\s_-]*freezer|ice[\s_-]*cream[\s_-]*cabinet|dairy[\s_-]*cooler)\b/i,
  },
  {
    category: 'billing_payment',
    label: 'POS billing / payment terminal',
    regex: /\b(pos|cash[\s_-]*register|billing[\s_-]*counter|card[\s_-]*machine|edc|upi|qr[\s_-]*stand|receipt[\s_-]*printer|checkout[\s_-]*lane)\b/i,
  },
  {
    category: 'checkout_queue',
    label: 'checkout queue / crowd waiting',
    regex: /\b(long[\s_-]*queue|crowd[\s_-]*line|waiting[\s_-]*line|checkout[\s_-]*crowd)\b/i,
  },
  {
    category: 'cleanliness',
    label: 'floor spill / sanitation / washroom cleanliness',
    regex: /\b(washroom|toilet|restroom|spill|garbage|trash|dirty[\s_-]*floor|mop|rodent|cockroach|pest)\b/i,
  },
  {
    category: 'product_availability',
    label: 'empty shelf / stock-out display',
    regex: /\b(empty[\s_-]*shelf|out[\s_-]*of[\s_-]*stock|stockout|missing[\s_-]*rack)\b/i,
  },
  {
    category: 'unrelated',
    label: 'unrelated personal or non-store image',
    regex: /\b(selfie|wallpaper|meme|screenshot[\s_-]*game|vacation|beach|sunset|portrait[\s_-]*dog|cat[\s_-]*photo)\b/i,
  },
];

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced?.[1] ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start !== -1 && end > start) return candidate.slice(start, end + 1);
  return candidate;
}

/** Reads lightweight printable ASCII header strings (e.g. PNG tEXt / XMP tags) without parsing arbitrary binary. */
function readHeaderTextHints(bytes: Uint8Array): string {
  const slice = bytes.subarray(0, Math.min(bytes.length, 6144));
  let out = '';
  let run = '';
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    if (c >= 32 && c <= 126) {
      run += String.fromCharCode(c);
    } else {
      if (run.length >= 4 && !/^(JFIF|Exif|IHDR|IDAT|IEND|sRGB|pHYs|WEBP|RIFF|VP8|ICC_PROFILE)/i.test(run)) {
        out += ' ' + run;
      }
      run = '';
    }
  }
  if (run.length >= 4) out += ' ' + run;
  return out.slice(0, 600);
}

/** Categories that are distinct enough that an image clearly showing one is NOT proof for another. */
function areIncompatibleCategories(detected: string, target: string): boolean {
  if (!detected || !target || detected === target || detected === 'other') return false;
  if (detected === 'unrelated') return true;
  // Treat cooling equipment carefully: AC / HVAC room units vs food/dairy refrigerators are distinct!
  const relatedPairs = new Set([
    'billing_payment:pricing_mismatch',
    'pricing_mismatch:billing_payment',
    'billing_payment:checkout_queue',
    'checkout_queue:billing_payment',
    'facilities:ac_temperature',
    'ac_temperature:facilities',
    'facilities:security',
    'security:facilities',
    'product_availability:stock_shortage',
    'stock_shortage:product_availability',
    'product_availability:product_quality',
    'product_quality:product_availability',
  ]);
  if (relatedPairs.has(`${detected}:${target}`)) return false;
  return true;
}

export function formatRejectionMessage(detectedSubject: string, detectedCategory: string, incidentCategory: string): string {
  const targetLabel = categoryLabel(incidentCategory as Category);
  const detectedLabel =
    detectedCategory === 'unrelated'
      ? detectedSubject
      : `${detectedSubject} (${categoryLabel(detectedCategory as Category)})`;
  return `Image rejected: This photo appears to show ${detectedLabel}, which is not valid evidence for this ${targetLabel} incident. Please upload a photo matching the reported ${targetLabel.toLowerCase()} issue.`;
}

/**
 * Checks whether an uploaded evidence image actually matches the target incident's subject/category.
 * Uses Vision AI when configured (inspecting actual image pixels) + deterministic filename/metadata pattern checks.
 */
export async function verifyEvidenceRelevance(params: {
  bytes: Uint8Array;
  mime: EvidenceMime;
  fileName: string;
  incidentCategory: string;
  incidentTitle: string;
  description?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}): Promise<EvidenceRelevanceResult> {
  if (!IMAGE_MIMES.has(params.mime)) {
    return { ok: true, checkedWith: 'pattern' };
  }

  const targetCat = String(params.incidentCategory || 'other');
  const targetLabel = categoryLabel(targetCat as Category);
  const cfg = resolveVisionConfig(params.env ?? process.env);
  const fetchImpl = params.fetchImpl ?? fetch;

  if (cfg.configured) {
    try {
      const b64 = Buffer.from(params.bytes).toString('base64');
      const sysPrompt = `You verify whether an uploaded retail store evidence image genuinely matches the target incident.
Target incident category: "${targetCat}" (${targetLabel}).
Target incident title: "${params.incidentTitle.slice(0, 180)}".
${params.description ? `Staff description: "${params.description.slice(0, 200)}"` : ''}

Examine the image visually. Distinguish clearly between:
- ac_temperature (wall-mounted split AC, ceiling HVAC diffuser, room thermostat)
- refrigeration (commercial food/dairy chiller, ice-cream freezer, cold storage fridge)
- billing_payment (POS billing counter, card/UPI terminal, receipt printer)
- checkout_queue, cleanliness, product_availability, stock_shortage, product_quality, facilities, security, staff_behavior, app_website, delivery, or unrelated (selfies, landscapes, pets, random screenshots).

Reply ONLY with valid JSON:
{
  "detectedSubject": "short visual description of what is actually in the photo",
  "detectedCategory": one of [${CATEGORIES.join(', ')}, "unrelated"],
  "matchesIncident": boolean (false if the photo clearly depicts different equipment/context or unrelated content, e.g. AC unit uploaded for a refrigerator complaint),
  "confidence": number between 0 and 1,
  "reason": "1 sentence explaining why it matches or conflicts"
}`;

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
            max_tokens: 400,
            system: sysPrompt,
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'image', source: { type: 'base64', media_type: params.mime, data: b64 } },
                  { type: 'text', text: `Check if this image (${params.fileName}) is valid evidence for: ${params.incidentTitle}` },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const json = (await res.json()) as { content?: { type?: string; text?: string }[] };
          rawText = (json.content ?? [])
            .filter((b) => b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n');
        }
      } else {
        const res = await fetchImpl(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${cfg.key}`,
          },
          body: JSON.stringify({
            model: cfg.model,
            max_tokens: 400,
            messages: [
              { role: 'system', content: sysPrompt },
              {
                role: 'user',
                content: [
                  { type: 'text', text: `Check if this image (${params.fileName}) is valid evidence for: ${params.incidentTitle}` },
                  { type: 'image_url', image_url: { url: `data:${params.mime};base64,${b64}` } },
                ],
              },
            ],
          }),
          signal: AbortSignal.timeout(15_000),
        });
        if (res.ok) {
          const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
          rawText = String(json.choices?.[0]?.message?.content ?? '');
        }
      }

      if (rawText) {
        const parsed = RelevanceSchema.safeParse(JSON.parse(extractJsonObject(rawText)));
        if (parsed.success) {
          const v = parsed.data;
          const mismatch =
            !v.matchesIncident ||
            (v.confidence >= 0.65 && areIncompatibleCategories(v.detectedCategory, targetCat));
          if (mismatch) {
            return {
              ok: false,
              checkedWith: 'vision',
              detectedSubject: v.detectedSubject,
              detectedCategory: v.detectedCategory,
              error: formatRejectionMessage(v.detectedSubject, v.detectedCategory, targetCat),
            };
          }
          return {
            ok: true,
            checkedWith: 'vision',
            detectedSubject: v.detectedSubject,
            detectedCategory: v.detectedCategory,
          };
        }
      }
    } catch {
      /* Vision network error or invalid JSON falls through to deterministic pattern check */
    }
  }

  // Deterministic pattern guard (filename, embedded header/XMP metadata, and user note)
  const clueCorpus = normalize(`${params.fileName.replace(/[-_.]/g, ' ')} ${readHeaderTextHints(params.bytes)} ${params.description ?? ''}`);
  for (const pat of EXCLUSIVE_PATTERNS) {
    if (pat.regex.test(clueCorpus) && areIncompatibleCategories(pat.category, targetCat)) {
      return {
        ok: false,
        checkedWith: 'pattern',
        detectedSubject: pat.label,
        detectedCategory: pat.category,
        error: formatRejectionMessage(pat.label, pat.category, targetCat),
      };
    }
  }

  return { ok: true, checkedWith: 'pattern' };
}
