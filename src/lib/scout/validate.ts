import { AnswerSchema, type Answer, type Finding } from './types';
import { confidenceFor } from './analyze';
import type { ScoutData } from './data';

/** Feedback text is untrusted. Flag instruction-like content so it is shown with a warning and never given to a model. */
const INJECTION = /(ignore (all |any |the )?(previous|prior|above) (instructions|prompts?)|disregard (the )?(system|previous)|system prompt|you are now|act as (an? )?(admin|system|developer)|reveal (your|the) (prompt|instructions|key)|<\|[a-z_]+\|>|\bassistant\s*:|\bsystem\s*:|api[_ -]?key|service[_ -]?role)/i;
export const isSuspicious = (t: string) => INJECTION.test(t);

const nums = (s: string) => (s.match(/\d+(?:\.\d+)?/g) ?? []);
/** Numbers a narrative may mention: exactly those that already appear in the finding's computed facts/evidence. */
export function allowedNumbers(f: Finding): Set<string> {
  const s = new Set<string>();
  [...f.facts.map((x) => x.text), ...f.patterns.map((x) => x.text), f.title].forEach((t) => nums(t).forEach((n) => s.add(n)));
  [f.evidence.total, f.evidence.independent, f.evidence.duplicates, f.evidence.stores.length, f.evidence.regions.length, ...Object.values(f.evidence.byChannel)].forEach((n) => s.add(String(n)));
  return s;
}
export function groundNarrative(text: string, allowed: Set<string>): { ok: true; text: string } | { ok: false; reason: string } {
  const t = text.replace(/[\u0000-\u001f]/g, ' ').trim();
  if (!t) return { ok: false, reason: 'empty' };
  if (t.length > 600) return { ok: false, reason: 'too long' };
  if (/https?:\/\/|www\.|\]\(|<[a-z/]/i.test(t)) return { ok: false, reason: 'contains a link or markup' };
  const bad = nums(t).find((n) => !allowed.has(n));
  return bad ? { ok: false, reason: `number ${bad} is not in the retrieved evidence` } : { ok: true, text: t };
}

/** Citation validation: schema, every claim cites existing records, counts match, confidence matches the stated rule. Unsupported findings are removed, never repaired. */
export function validateAnswer(answer: Answer, d: ScoutData): { answer: Answer; removed: { findingId: string; reason: string }[] } {
  const parsed = AnswerSchema.safeParse(answer); if (!parsed.success) throw new Error('Answer failed schema validation: ' + parsed.error.issues[0]?.message);
  const incidentIds = new Set(d.incidents.map((i) => i.id)); const fbIds = new Set([...d.feedback.map((f) => f.id), ...d.links.map((l) => l.fb.id)]);
  const removed: { findingId: string; reason: string }[] = [];
  const kept = answer.findings.filter((f) => {
    const refs = [...f.facts, ...f.patterns].flatMap((c) => c.refs);
    const missing = refs.find((r) => !(r.type === 'incident' ? incidentIds : fbIds).has(r.id));
    if (missing) return removed.push({ findingId: f.id, reason: `unknown ${missing.type} reference ${missing.id}` }), false;
    if (!f.facts.length) return removed.push({ findingId: f.id, reason: 'no supported facts' }), false;
    if (f.evidence.feedbackIds.some((id) => !fbIds.has(id)) || f.evidence.incidentIds.some((id) => !incidentIds.has(id))) return removed.push({ findingId: f.id, reason: 'evidence lists unknown records' }), false;
    if (f.evidence.independent > f.evidence.total || f.evidence.independent !== Object.values(f.evidence.byChannel).reduce((a, b) => a + b, 0)) return removed.push({ findingId: f.id, reason: 'evidence counts are inconsistent' }), false;
    if (confidenceFor(f.evidence.independent, Object.keys(f.evidence.byChannel).length).level !== f.confidence.level) return removed.push({ findingId: f.id, reason: 'confidence does not follow the stated rule' }), false;
    return true;
  });
  const fallbackInsufficient =
    answer.intent === 'rivet_qa' ? null : (answer.insufficient ?? 'No finding could be supported by retrieved evidence.');
  return {
    answer: { ...answer, findings: kept, insufficient: kept.length ? answer.insufficient : fallbackInsufficient },
    removed,
  };
}
