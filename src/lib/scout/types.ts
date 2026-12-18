import { z } from 'zod';

export const INTENTS = ['trend', 'regional', 'store', 'explain_incident', 'cross_channel', 'emerging', 'prioritize', 'compare', 'recommend', 'multi_region', 'overview', 'effectiveness', 'recurrence', 'rivet_qa', 'unsupported'] as const;
export type Intent = (typeof INTENTS)[number];
export const MAX_QUESTION = 500;

export const PlanSchema = z.object({
  intent: z.enum(INTENTS), days: z.number().int().min(1).max(90), topN: z.number().int().min(1).max(5),
  region: z.string().max(40).optional(), place: z.string().max(40).optional(), storeCodes: z.array(z.string().max(12)).max(60).optional(),
  category: z.string().max(40).optional(), department: z.string().max(40).optional(), incidentId: z.string().max(40).optional(), small: z.boolean().optional(),
});
export type Plan = z.infer<typeof PlanSchema>;

export const RefSchema = z.object({ type: z.enum(['incident', 'feedback']), id: z.string() });
export type Ref = z.infer<typeof RefSchema>;
export const ClaimSchema = z.object({ text: z.string().max(600), refs: z.array(RefSchema).min(1).max(60) });
export type Claim = z.infer<typeof ClaimSchema>;
export const ConfidenceSchema = z.object({ level: z.enum(['strong', 'moderate', 'limited']), rule: z.string() });
export type Confidence = z.infer<typeof ConfidenceSchema>;

export const FindingSchema = z.object({
  id: z.string(), kind: z.enum(['incident', 'trend', 'category', 'comparison', 'cross_channel', 'multi_region', 'effectiveness', 'recurrence', 'rivet_guide']), title: z.string().max(200),
  category: z.string().optional(),
  facts: z.array(ClaimSchema).max(12), patterns: z.array(ClaimSchema).max(6),
  hypotheses: z.array(z.object({ text: z.string().max(300), basis: z.string().max(200) })).max(4),
  evidence: z.object({
    total: z.number().int(), independent: z.number().int(), duplicates: z.number().int(), byChannel: z.record(z.string(), z.number().int()),
    firstAt: z.string().nullable(), lastAt: z.string().nullable(), stores: z.array(z.string()).max(60), regions: z.array(z.string()).max(10),
    incidentIds: z.array(z.string()).max(30), feedbackIds: z.array(z.string()).max(60), excerptIds: z.array(z.string()).max(4),
  }),
  timeline: z.array(z.object({ at: z.string(), label: z.string().max(200) })).max(20),
  confidence: ConfidenceSchema, nextStep: z.string().max(400).nullable(),
  interpretation: z.object({ text: z.string().max(700), source: z.enum(['rules', 'ai']) }),
});
export type Finding = z.infer<typeof FindingSchema>;

export const AnswerSchema = z.object({
  intent: z.enum(INTENTS), plan: PlanSchema, summary: z.string().max(1200), findings: z.array(FindingSchema).max(8), insufficient: z.string().nullable(),
  mode: z.enum(['rules', 'ai-assisted']), notices: z.array(z.string().max(300)).max(6), truncated: z.boolean(), generatedAt: z.string(),
});
export type Answer = z.infer<typeof AnswerSchema>;
