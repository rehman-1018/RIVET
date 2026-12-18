import { classify, type Category } from '@/engine';
import { isSuspicious } from './validate';
import { MAX_QUESTION, type Intent, type Plan } from './types';

export interface StoreInfo { store_code: string; store_name: string; region: string; city: string }
export const DEPARTMENTS = ['Store Operations', 'Supply Chain', 'Merchandising', 'Digital', 'HR'] as const;
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

const RULES: [Intent, RegExp][] = [
  ['cross_channel', /(same (issue|problem)|customers? and (employees?|staff)|(employees?|staff) and customers?|across (all )?channels?|corroborat|independent (reports|sources))/],
  ['compare', /(compar|versus|\bvs\.?\b|what changed|week over week|last week|previous (week|period))/],
  ['multi_region', /((multiple|several|more than one|many|other|different) (regions?|cities|states|stores?|branches?)|across (regions?|cities|stores?|branches?)|cross[- ]?store|shared (issue|problem|pattern)s?|(same|common).*(store|branch|region)s?|regions? (are |is )?(affected|impacted)|spreading|spread to)/],
  ['effectiveness', /(effective(ness)?|did .* fix work|after resolution|post[- ]?resolution|improv(e|ed) after|verify .* fix|outcome)/],
  ['recurrence', /(recurr?(ing|ence)?|happening again|came back|return(ed|ing)? again|repeat(ed|ing)? (problem|issue)|intervent.*work)/],
  ['emerging', /(emerging|haven'?t escalated|not (yet )?escalated|unescalated|small but|rapidly growing|growing (fast|rapidly)|early warning|silent|new problem)/],
  ['prioritize', /(urgent|investigate first|first\b|priorit|highest risk|worsen|most critical|top (three|3|five|5)|rank)/],
  ['recommend', /(\bshould\b|recommend|next step|what do we do|what can we do|which intervention|best fix|worked best)/],
  ['explain_incident', /(summari[sz]e|explain)\b.*\b(incident|signal)|\bincident\b.*\b(summary|explain)/],
  ['trend', /(\bwhy\b|rising|increas|growing|trend|going up|spike|more complaints|getting worse)/],
];

const RIVET_QA_RE = /\b(rivet|hello|hi|hey|help|what can you|how do(?:es)?|what is|what are|explain|feature|storm[- ]?to[- ]?story|consensus|ghost[- ]?twin|quarantine|proof[- ]?of[- ]?fix|track(?:ing)?|unique id|qr|portal|inventory|expir|supplier|time ?lens|store health|map|brief|workload|role|assign|resolve|verify|store|branch|feedback|incident|dashboard|signal|model|ml|ai|retail|overview|summary|status|count|how many|active|resolved|urgent)\b/i;
const LIVE_STATUS_RE = /\b(active|resolved|how many|count|status|overview|summary|which stores|all stores|happening|dashboard|incidents?|feedback)\b/i;
const EXPLAIN_WORKFLOW_RE = /\b(how do(?:es)?|what is|what are|explain|feature|storm|consensus|ghost[- ]?twin|quarantine|proof[- ]?of[- ]?fix|qr|portal|unique id|what can you|help|hi|hello|hey)\b/i;

export function planQuestion(raw: string, stores: StoreInfo[]): { ok: true; plan: Plan } | { ok: false; error: string } {
  const q = raw.trim();
  if (q.length < 3) return { ok: false, error: 'Ask a question of at least a few words.' };
  if (q.length > MAX_QUESTION) return { ok: false, error: `Questions are limited to ${MAX_QUESTION} characters.` };
  if (isSuspicious(q)) {
    return { ok: true, plan: { intent: 'unsupported', days: 30, topN: 3 } };
  }
  const t = q.toLowerCase();

  const codes = stores.map((s) => s.store_code);
  const mentionedCodes = [...q.toUpperCase().matchAll(/\b([A-Z]{3}-\d{2})\b/g)].map((m) => m[1]).filter((c) => codes.includes(c));
  const cities = [...new Set(stores.map((s) => s.city))];
  const place = cities.find((c) => new RegExp(`\\b${c.toLowerCase()}\\b`).test(t));
  const regions = [...new Set(stores.map((s) => s.region))];
  const region = regions.find((r) => new RegExp(`\\b${r.toLowerCase()}\\b(?!\\s+(side|of))`).test(t));
  const storeCodes = mentionedCodes.length ? mentionedCodes : place ? stores.filter((s) => s.city === place).map((s) => s.store_code) : undefined;
  const cls = classify(q);
  const category: Category | undefined = cls.category !== 'other' ? cls.category : undefined;
  const department = DEPARTMENTS.find((d) => new RegExp(`\\b${d.toLowerCase()}\\b`).test(t)) ?? (/\bhr\b/.test(t) ? 'HR' : undefined);
  const incidentId = q.match(UUID)?.[0]?.toLowerCase();
  const hasEntity = !!(storeCodes || region || category || department || incidentId);

  let intent: Intent = RULES.find(([, re]) => re.test(t))?.[0] ?? (hasEntity ? (storeCodes ? 'store' : region || category ? 'regional' : 'overview') : 'unsupported');
  if (incidentId) intent = 'explain_incident';
  if (intent === 'trend' && !hasEntity) intent = 'overview';
  if (intent === 'explain_incident' && !incidentId && !hasEntity) intent = 'prioritize';
  if (intent === 'recommend' && !department && !hasEntity) intent = 'prioritize';
  if (intent === 'unsupported' && RIVET_QA_RE.test(t)) {
    intent = EXPLAIN_WORKFLOW_RE.test(t) || !LIVE_STATUS_RE.test(t) ? 'rivet_qa' : 'overview';
  }

  const n = t.match(/last (\d{1,2}) days?/); const nWord = t.match(/top (three|3|five|5|two|2|four|4)/);
  let days = n ? Math.min(90, Math.max(1, parseInt(n[1], 10))) : /\btoday\b/.test(t) ? 1 : /this month|last 30 days/.test(t) ? 30 : /(this|past|last) week/.test(t) ? 7 : intent === 'compare' ? 7 : intent === 'trend' ? 14 : 30;
  if (/last week/.test(t) && !/this week/.test(t) && intent !== 'compare') days = 14;
  const wordN: Record<string, number> = { two: 2, '2': 2, three: 3, '3': 3, four: 4, '4': 4, five: 5, '5': 5 };
  const topN = nWord ? wordN[nWord[1]] : /three most|top three/.test(t) ? 3 : 3;
  return { ok: true, plan: { intent, days, topN, region, place, storeCodes, category, department, incidentId, small: /small but|small\b/.test(t) || undefined } };
}
