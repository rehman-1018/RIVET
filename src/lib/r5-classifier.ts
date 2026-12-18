import modelWeightsJson from '@/lib/r5-model-weights.json';
import type { Severity } from '@/engine';
import { safetyRisk } from '@/lib/priority';
import {
  getTaxonomyEntry,
  inferStoreCodeFromText,
  R5_DIGITAL_ROUTABLE_WITHOUT_STORE,
  R5_NON_ISSUE_IDS,
  type R5IssueTypeId,
  type R5OwnerFunction,
  type StoreLocalityTarget,
} from '@/lib/r5-taxonomy';

export const R5_MODEL_VERSION = 'rivet-r5-ts-hybrid-v1';

export type CalibrationMethod = 'oof_temperature_scaled' | 'heuristic_fallback';

export interface R5Prediction {
  issue_type_id: R5IssueTypeId;
  issue_type: string;
  owner_function: R5OwnerFunction;
  severity: Severity;
  actionable_flag: 0 | 1;
  confidence: number;
  calibration: CalibrationMethod;
  model_version: string;
  inferred_store_code: string | null;
  evidence: string[];
}

export interface R5LinearArtifact {
  model_version: string;
  trained_on: string;
  n_train: number;
  issue_classes: string[];
  severity_levels: string[];
  channels: string[];
  meta_cols: string[];
  cnb_blend: number;
  issue_temp: number;
  act_threshold: number;
  calibration?: {
    method: string;
    oof_temperature: number;
    oof_ece_raw: number;
    oof_ece_calibrated: number;
    oof_brier_raw: number;
    oof_brier_calibrated: number;
    oof_macro_f1: number;
    oof_severity_weighted_f1: number;
    oof_actionable_f1: number;
  };
  vocab: string[];
  idf: number[];
  n_text_features: number;
  W_issue: [number, number][][];
  b_issue: number[];
  W_cnb: [number, number][][];
  W_sev: [number, number][][];
  b_sev: number[];
  W_act: [number, number][][];
  b_act: number[];
}

interface CompiledLinearArtifact {
  artifact: R5LinearArtifact;
  vocabMap: Map<string, number>;
  metaMap: Map<string, number>;
  floorByIssue: Map<string, Severity>;
}

const compiledCache = new WeakMap<object, CompiledLinearArtifact>();

function compileArtifact(artifact: R5LinearArtifact): CompiledLinearArtifact {
  const hit = compiledCache.get(artifact);
  if (hit) return hit;
  const vocabMap = new Map<string, number>();
  for (let i = 0; i < artifact.vocab.length; i++) {
    vocabMap.set(artifact.vocab[i], i);
  }
  const metaMap = new Map<string, number>();
  for (let i = 0; i < artifact.meta_cols.length; i++) {
    metaMap.set(artifact.meta_cols[i], i);
  }
  const floorByIssue = new Map<string, Severity>();
  for (const c of artifact.issue_classes) {
    const entry = getTaxonomyEntry(c);
    if (entry) floorByIssue.set(c, entry.policy_severity_floor);
  }
  const compiled = { artifact, vocabMap, metaMap, floorByIssue };
  compiledCache.set(artifact, compiled);
  return compiled;
}

const DEFAULT_ARTIFACT = modelWeightsJson as unknown as R5LinearArtifact;

const SEV_LEVELS: readonly Severity[] = ['low', 'medium', 'high', 'critical'];
const SEV_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };

const RETAIL_TOKEN_EXPAND: Record<string, string> = {
  frzr: 'freezer',
  grn: 'goods receipt note stock delivery',
  oos: 'out of stock',
  fefo: 'expiry rotate fefo',
  sm: 'store manager',
  amc: 'area manager visit',
  mrp: 'mrp price tag',
  pmt: 'payment',
  txn: 'transaction',
  cust: 'customer',
  pls: 'please',
  plz: 'please',
  yday: 'yesterday',
  qty: 'quantity',
  wt: 'weight',
  veg: 'vegetables',
  ac: 'aircon ac',
  q: 'queue',
};

const LANGUAGE_MARKS: Record<'hinglish' | 'tamil' | 'marathi', Set<string>> = {
  hinglish: new Set([
    'hai', 'nahi', 'nhi', 'kaam', 'bahut', 'bohot', 'mein', 'karo', 'band',
    'ganda', 'raha', 'rahi', 'gaya', 'gaye', 'hua', 'zyada', 'kya', 'paise',
    'paisa', 'dudh', 'saaman', 'saman', 'khatam', 'beemar', 'khalla', 'kharab',
  ]),
  tamil: new Set([
    'illa', 'illai', 'romba', 'seri', 'enna', 'panna', 'iruku', 'irukku',
    'sariyilla', 'seiyala', 'pannala', 'aayiduchu', 'aagiduchu', 'azhugi',
    'azhugudhu', 'theern', 'thappana', 'porul', 'nandri', 'thalaivali',
  ]),
  marathi: new Set([
    'aahe', 'ahe', 'khup', 'nahiye', 'kay', 'zala', 'zali', 'kara', 'nit',
    'hoti', 'madhe', 'honar', 'kadhi', 'sampla', 'rikama', 'sadle', 'chhan',
    'vait', 'chukicha', 'bighadle',
  ]),
};

const AGENT_BOILERPLATE_RE =
  /(?:thank you calling saffron|welcome to saffron|namaskar saffron|namaste saffron|how may i help|may i assist|aapki kya madad|aapli kay madat|kay madat karu|registered mobile|order number please|order number share|bill number share|48 ghante mein call|48 tasaat call|raised it with the concerned|store team ko escalate|escalate pannitten|complaint raise keli|complaint raise kar di)/gi;

const ANGRY_EMOJI_RE = /[\u{1F620}-\u{1F624}\u{1F92C}\u{1F44E}\u{1F644}\u{1F612}\u{1F61E}\u{1F62D}]/gu;
const POS_EMOJI_RE = /[\u{1F44D}\u{1F60A}\u{1F60D}\u{1F525}\u2764\u2B50\u{1F389}\u{1F64F}]/gu;
const ANGRY_EMOJI_TEST_RE = /[\u{1F620}-\u{1F624}\u{1F92C}\u{1F44E}\u{1F644}\u{1F612}\u{1F61E}\u{1F62D}]/u;
const POS_EMOJI_TEST_RE = /[\u{1F44D}\u{1F60A}\u{1F60D}\u{1F525}\u2764\u2B50\u{1F389}\u{1F64F}]/u;
const OTHER_EMOJI_RE = /[\u{1F300}-\u{1FAFF}\u2600-\u27BF\uFE0F]/gu;

const CRITICAL_HARM_RE =
  /\b(?:hospital\w*|sick|food\s*poison\w*|poisoning|injur\w*|stitch\w*|doctor\w*|allergic\s*reaction|reaction|rash\w*|anaphyl\w*|swelling|vomit\w*|diarrh\w*|stomach\s*(?:infection|pain|upset)|pot\s*bighad\w*|potala\s*infection|beemar\w*|bimar\w*|vaanthi|aajari|assault\w*|molest\w*|threaten\w*|fainted|electric\s*shock|electrocut\w*|short\s*circuit|sparking|gas\s*leak|fire\b|smoke\b|collapse\w*|ceiling\s*fell|knife|weapon|stampede|bleed\w*|fractur\w*|fell\s*down)\b/i;
const NEGATION_WINDOW_RE = /\b(?:no|not|never|without|nobody|zero|nahi|nhi|illa)\s+$/i;

const GENERIC_RANT_RE =
  /^(?:worst\s+store(?:\s+ever)?|bad\s+(?:store|service|experience|app)|app\s+is\s+useless|loyalty\s+program(?:me)?\s+is\s+useless|never\s+trust(?:\s+the)?\s+payment|nothing\s+works\s+properly|delivery\s+service\s+bekaar\s+hai|sarvaat\s+bekaar\s+app)[.!?\s]*$/i;

const SPECIFIC_DETAIL_RE =
  /\b(?:rs\.?\s*\d+|\d+\s*(?:min|mins|minutes|hrs?|hours|days?|kg|gm|g|ml|l|pcs)|counters?|tills?|aisle\s*\d+|shelf|bill|order|otp|card|upi|veg\s*dot|expiry|expired|milk|curd|curds|egg|eggs|rice|atta|bread|tomato\w*|banana\w*|ice\s*cream|chiller|freezer|frzr|oos|grn|fefo|cockroach|rat\w*|wire|leak|water|ac|lift|escalator|parking|salary|uniform|double\s*scan|scanned\s*twice|worm\w*|stone\w*|glass|hair|pin|carry\s*bag|price\s*tag|shelf\s*tag|mrp|buy\s*1|bogo|discount|saffron\s*(?:select|kitchen)|refund|coupon|points)\b/i;

interface CueRule {
  id: R5IssueTypeId;
  rx: RegExp;
  label: string;
}

/** Domain regex cues shared by feature extractor (`cue_*`) and offline heuristic fallback. */
const ISSUE_CUES: readonly CueRule[] = [
  { id: 'IT01', rx: /\b(?:queue|line|slow billing|counters? open|counters?\s*(?:is\s+)?(?:taking\s+too\s+long|very\s+slow|too\s+slow)|wait(?:ed|ing)? \d+|lamb[aei] line|\bq\b)/i, label: 'checkout queue cue' },
  { id: 'IT02', rx: /\b(?:understaff\w*|short of staff|absent|nobody (?:on|in|at|to)|no (?:one|staff) (?:in|to|at)|koi nahi|yaarum illa|staff kam)\b/i, label: 'understaffing cue' },
  { id: 'IT03', rx: /\b(?:shrug|ignore[ds]?|unhelpful|poorly trained|did not know|attitude|taraf dekha nahi)\b/i, label: 'staff training/helpfulness cue' },
  { id: 'IT04', rx: /\b(?:abus\w*|gaali|shivya|thitt\w*|harass\w*|shout\w*|chilla\w*|orad\w*|badtameez\w*|uddhat|thief|chor|thirudan|cheat\w*|dhok[ah]|misbehav\w*|aggressive|push(?:ed|ing)?)\b/i, label: 'staff misconduct cue' },
  { id: 'IT05', rx: /\b(?:salary|sambalam|pagar|weekly off|incentive|overtime|uniform|shift allowance)\b/i, label: 'staff welfare cue' },
  { id: 'IT06', rx: /\b(?:cockroach\w*|karappan|jhur|\brats?\b|chuh\w*|undir|\beli\b|flies|makkhi|mashya|pest\w*|filth\w*|unhygien\w*|hygiene|dirty|washroom|toilet smell|foul\s*smell|badbu|naatram|ghaan)\b/i, label: 'hygiene/pest cue' },
  { id: 'IT07', rx: /\b(?:carton|clutter|untidy|messy?|bikhr\w*|pasara|kalanju|trolley|unlabelled shelf|aisle block)\b/i, label: 'store upkeep/clutter cue' },
  { id: 'IT08', rx: /\b(?:wet floor|geela|fisal|vazhuk|ghasar|slip(?:ped|pery)?|loose wire|exposed wir\w*|shock|current|sparking|heavy\s*smoke|gas\s*leak|fire\b|collapse\w*|ceiling\s*fell|fire exit|falling stock|broken glass|no caution)\b/i, label: 'physical safety hazard' },
  { id: 'IT09', rx: /\b(?:roof leak|water leak|drip(?:ping)?|seepage|seelan|ceiling|chhat|tapak|ozhug|bucket)\b/i, label: 'roof/ceiling leak cue' },
  { id: 'IT10', rx: /\b(?:refrigerat\w*|fridge|freez\w*|frzr|chiller|cold.?chain|thaw\w*|melt\w*|pighal|urugi|vitalun|not cool(?:ing)?|warm milk|curd sour|14 degrees)\b/i, label: 'refrigeration/cold-chain cue' },
  { id: 'IT11', rx: /\b(?:aircon|\bac\b|lift|escalator|weighing scale|card machine|pos down|billing machine|lights?\b|printer|no cooling ac)\b/i, label: 'equipment breakdown cue' },
  { id: 'IT12', rx: /\b(?:carry bag|paper bag|plastic bag|bag charge|packing|packed under|Rs ?15.*bag)\b/i, label: 'carry-bag/packing cue' },
  { id: 'IT13', rx: /\b(?:parking|ramp|closed early|opened late|store timing|shut before|entry exit)\b/i, label: 'parking/access/timing cue' },
  { id: 'IT14', rx: /\b(?:out of stock|\boos\b|empty shel\w*|khaali|kaali|rikam\w*|khatam|theern|sampla|restock|stock nahi|unavailable)\b/i, label: 'out-of-stock cue' },
  { id: 'IT15', rx: /\b(?:rotten|stale|sade|sadle|azhug\w*|baasi|shila|black inside|fungus|spoiled fruit|tomato|banana)\b/i, label: 'fresh produce quality cue' },
  { id: 'IT16', rx: /\b(?:expir\w*|use.?by|\bfefo\b|past expiry|old stock|purana date)\b/i, label: 'expiry/FEFO cue' },
  { id: 'IT17', rx: /\b(?:worm|insect|keed\w*|puzhu|kide|stone|pathar|dagad|kankar|glass piece|kaanch|lohe ka tukda|metal|pin|plastic piece|hair strand|baal|mudi|foreign object)\b/i, label: 'foreign object contamination' },
  { id: 'IT18', rx: /\b(?:allerg\w*|ingredient|veg dot|non.?veg mark|eggless|sesame|peanut|nut free|gluten|label mismatch|declared)\b/i, label: 'allergen/labelling mismatch' },
  { id: 'IT19', rx: /\b(?:shelf price|shelf tag|price tag|bill price mismatch|mrp|overcharg\w*|rate alag|tag showed)\b/i, label: 'shelf vs bill price mismatch' },
  { id: 'IT20', rx: /\b(?:bogo|buy 1|promo\w*|offer not|discount not|% off|combo offer)\b/i, label: 'promotion not applied' },
  { id: 'IT21', rx: /\b(?:saffron select|saffron kitchen|own brand|private label|half empty packet)\b/i, label: 'private-label quality cue' },
  { id: 'IT22', rx: /\b(?:assortment|limited range|variety|please keep|rakho|vechu kudunga|do not carry|no sugar.?free|jain products)\b/i, label: 'assortment request cue' },
  { id: 'IT23', rx: /\b(?:delivery delay|missed slot|late deliver|slot|next morning|order still not delivered)\b/i, label: 'delivery delay/slot cue' },
  { id: 'IT24', rx: /\b(?:missing item|wrong item|galat saman|thappana porul|chukicha saaman|substitut\w*|instead of)\b/i, label: 'wrong/missing online order item' },
  { id: 'IT25', rx: /\b(?:leaking|leaked|crushed|broken egg|toot\w*|udanj|futl\w*|torn pack|spilled delivery)\b/i, label: 'damaged/leaking delivery item' },
  { id: 'IT26', rx: /\b(?:app crash|not opening|login|logout|\botp\b|search bug|cart bug|bekaar app)\b/i, label: 'digital app/website cue' },
  { id: 'IT27', rx: /\b(?:money debited|amount deducted|payment fail|kat gaye|cut aay|katle|upi fail|double debit|order failed)\b/i, label: 'payment debit/failure cue' },
  { id: 'IT28', rx: /\b(?:refund|return not processed|money back|waapas)\b/i, label: 'refund/return cue' },
  { id: 'IT29', rx: /\b(?:loyalty|saffron rewards|points|coupon|voucher)\b/i, label: 'loyalty/coupon cue' },
  { id: 'IT30', rx: /\b(?:scanned twice|double scan|do baar|rendu dhadava|don vela|wrong weight|vajan|wazan|billed \d+ kg|extra in bill)\b/i, label: 'counter billing error' },
  { id: 'NI01', rx: /\b(?:great store|awesome|love saffron|friendly staff|helpful|thank u|thank you|accha|nalla|chhan|taarif)\b/i, label: 'compliment/praise cue' },
  { id: 'NI02', rx: /\b(?:when will you open|handover done|all ok|question|just checking|fyi)\b/i, label: 'general comment/question cue' },
  { id: 'NI03', rx: /\b(?:earn \d+|click link|telegram|crypto|loan offer|youtube channel|asdf|subscribe now)\b/i, label: 'spam/ad pattern' },
];

function extractCustomerFocus(text: string, channel: string): string {
  const normCh = channel === 'call_transcript' ? 'call_centre_ticket' : channel;
  if (normCh !== 'call_centre_ticket') return text;
  if (!/customer\s*:/i.test(text)) {
    return text.replace(AGENT_BOILERPLATE_RE, ' ');
  }
  const parts = text.split(/(Customer:|Agent:)/gi);
  const kept: string[] = [];
  let role = 'unknown';
  for (const p of parts) {
    const pl = p.trim().toLowerCase();
    if (pl === 'customer:') role = 'customer';
    else if (pl === 'agent:') role = 'agent';
    else if (p.trim()) {
      if (role === 'customer') {
        kept.push(p.trim());
      } else {
        const cleaned = p.replace(AGENT_BOILERPLATE_RE, ' ').trim();
        if (cleaned) kept.push(cleaned);
      }
    }
  }
  const joined = kept.join(' ').trim();
  return joined || text;
}

function cleanTextForNlp(raw: string): string {
  let s = raw
    .replace(ANGRY_EMOJI_RE, ' _emoangry_ ')
    .replace(POS_EMOJI_RE, ' _emopos_ ')
    .replace(OTHER_EMOJI_RE, ' ')
    .replace(/\[inaudible\]/gi, ' _inaudible_ ')
    .replace(/\[(phone|redacted)\]/gi, ' _redacted_ ')
    .toLowerCase()
    .replace(/[^a-z0-9_'\s%₹-]/g, ' ');
  const out: string[] = [];
  for (let tok of s.split(/\s+/).filter(Boolean)) {
    if (tok.length > 3 && !tok.startsWith('_')) {
      tok = tok.replace(/(.)\1{2,}/g, '$1$1');
    }
    out.push(tok);
    if (RETAIL_TOKEN_EXPAND[tok]) {
      out.push(...RETAIL_TOKEN_EXPAND[tok].split(' '));
    }
  }
  return out.join(' ');
}

function detectLangTag(tokens: string[]): 'hinglish' | 'tamil' | 'marathi' | 'english' {
  const s = new Set(tokens);
  let best: 'hinglish' | 'tamil' | 'marathi' | 'english' = 'english';
  let bestHits = 0;
  for (const lang of ['hinglish', 'tamil', 'marathi'] as const) {
    const marks = LANGUAGE_MARKS[lang];
    let hits = 0;
    for (const t of s) if (marks.has(t)) hits++;
    if (hits > bestHits) {
      bestHits = hits;
      best = lang;
    }
  }
  return bestHits >= 1 ? best : 'english';
}

function normalizeChannelName(ch: string): string {
  const c = ch.trim().toLowerCase();
  if (c === 'app_feedback' || c === 'qr_feedback') return 'in_app';
  if (c === 'staff_note') return 'staff_shift_note';
  if (c === 'call_transcript') return 'call_centre_ticket';
  return c;
}

export function preprocessRetailText(raw: string, channel = ''): string {
  const focus = extractCustomerFocus(raw, channel);
  return cleanTextForNlp(focus);
}

function hasUnnegatedHarm(text: string): boolean {
  const re = new RegExp(CRITICAL_HARM_RE.source, 'gi');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const prefix = text.slice(Math.max(0, m.index - 28), m.index);
    if (!NEGATION_WINDOW_RE.test(prefix)) return true;
  }
  return false;
}

function softmax(logits: number[]): number[] {
  let max = -Infinity;
  for (let i = 0; i < logits.length; i++) if (logits[i] > max) max = logits[i];
  const exps = new Array<number>(logits.length);
  let sum = 0;
  for (let i = 0; i < logits.length; i++) {
    const v = Math.exp(logits[i] - max);
    exps[i] = v;
    sum += v;
  }
  for (let i = 0; i < logits.length; i++) exps[i] /= sum || 1;
  return exps;
}

function addSparseMatMul(
  weights: [number, number][][],
  featureIndices: number[],
  featureVals: number[],
  logits: number[],
  scale = 1,
) {
  for (let k = 0; k < featureIndices.length; k++) {
    const fIdx = featureIndices[k];
    const fVal = featureVals[k] * scale;
    const row = weights[fIdx];
    if (!row || fVal === 0) continue;
    for (let j = 0; j < row.length; j++) {
      const [clsIdx, w] = row[j];
      logits[clsIdx] += fVal * w;
    }
  }
}

function classifyHeuristicFallback(input: {
  text: string;
  channel?: string;
  rating?: number | null;
  storeCode?: string | null;
  stores?: readonly StoreLocalityTarget[];
}): R5Prediction {
  const prep = preprocessRetailText(input.text, input.channel);
  const combined = `${input.text}\n${prep}`;
  const matched = ISSUE_CUES.filter((r) => r.rx.test(combined));
  let issueId: R5IssueTypeId = matched[0]?.id ?? 'NI02';
  if (!matched[0] && input.rating != null && input.rating >= 4) issueId = 'NI01';
  const entry = getTaxonomyEntry(issueId)!;
  const isNon = R5_NON_ISSUE_IDS.has(issueId);

  const rawStore = input.storeCode?.trim() || null;
  const inferred = !rawStore && input.stores?.length ? inferStoreCodeFromText(input.text, input.stores) : null;
  const effectiveStore = rawStore ?? inferred;

  const severity: Severity = isNon
    ? 'low'
    : entry.policy_severity_floor === 'high' && (hasUnnegatedHarm(combined) || safetyRisk(input.text))
      ? 'critical'
      : entry.policy_severity_floor;

  const specific = !GENERIC_RANT_RE.test(input.text.trim()) && SPECIFIC_DETAIL_RE.test(combined);
  const routable = Boolean(effectiveStore) || R5_DIGITAL_ROUTABLE_WITHOUT_STORE.has(issueId);
  const actionable_flag: 0 | 1 = !isNon && specific && routable ? 1 : 0;

  return {
    issue_type_id: issueId,
    issue_type: entry.issue_type,
    owner_function: entry.owner_function,
    severity,
    actionable_flag,
    confidence: matched[0] ? 0.65 : 0.4,
    calibration: 'heuristic_fallback',
    model_version: 'rivet-r5-ts-heuristic-fallback',
    inferred_store_code: inferred,
    evidence: matched.slice(0, 3).map((m) => m.label),
  };
}

/**
 * Predicts 33-class R5 issue_type_id, severity, and actionable_flag using the compiled
 * TF-IDF + Linear Softmax + ComplementNB + OOF temperature-calibrated model (trained strictly on Weeks 1-13).
 */
export function classifyWithR5Artifact(
  artifact: R5LinearArtifact,
  input: {
    text: string;
    channel?: string;
    rating?: number | null;
    storeCode?: string | null;
    stores?: readonly StoreLocalityTarget[];
  },
): R5Prediction {
  const { vocabMap, metaMap, floorByIssue } = compileArtifact(artifact);
  const rawText = input.text || '';
  const normCh = normalizeChannelName(input.channel || '');
  const fullNorm = cleanTextForNlp(rawText);
  const focusRaw = extractCustomerFocus(rawText, normCh);
  const focusNorm = cleanTextForNlp(focusRaw);

  // Extract term counts matching classifier.py _extract_doc_terms
  const counts = new Map<string, number>();
  const words = focusNorm.split(/\s+/).filter(Boolean);
  for (const w of words) {
    counts.set('W:' + w, (counts.get('W:' + w) ?? 0) + 2);
    if (w.length >= 3 && !w.startsWith('_')) {
      const padded = `<${w}>`;
      for (const n of [3, 4]) {
        for (let i = 0; i <= padded.length - n; i++) {
          const tok = 'C:' + padded.slice(i, i + n);
          counts.set(tok, (counts.get(tok) ?? 0) + 1);
        }
      }
    }
  }
  for (let i = 0; i + 1 < words.length; i++) {
    const bt = 'B:' + words[i] + '_' + words[i + 1];
    counts.set(bt, (counts.get(bt) ?? 0) + 2);
  }
  if (fullNorm !== focusNorm) {
    for (const w of new Set(fullNorm.split(/\s+/).filter(Boolean))) {
      counts.set('F:' + w, (counts.get('F:' + w) ?? 0) + 1);
    }
  }

  // Sparse TF-IDF vector (L2 normalized)
  const txtIdx: number[] = [];
  const txtVals: number[] = [];
  let normSq = 0;
  for (const [tok, tf] of counts) {
    const idx = vocabMap.get(tok);
    if (idx !== undefined) {
      const v = (1 + Math.log(tf)) * artifact.idf[idx];
      txtIdx.push(idx);
      txtVals.push(v);
      normSq += v * v;
    }
  }

  const rawStore = input.storeCode?.trim() || null;
  const inferred = !rawStore && input.stores?.length ? inferStoreCodeFromText(rawText, input.stores) : null;
  const effStore = rawStore ?? inferred;

  if (txtIdx.length === 0) {
    return classifyHeuristicFallback(input);
  }
  const invNorm = normSq > 1e-16 ? 1 / Math.sqrt(normSq) : 1;
  for (let i = 0; i < txtVals.length; i++) txtVals[i] *= invNorm;

  // Metadata + domain cue vector (weighted 0.55 when concatenated)
  const metaIdx: number[] = [];
  const metaVals: number[] = [];
  const setMeta = (name: string, val = 1) => {
    const idx = metaMap.get(name);
    if (idx !== undefined && val !== 0) {
      metaIdx.push(idx);
      metaVals.push(val);
    }
  };
  if (normCh) setMeta(`ch_${normCh}`, 1);
  if (input.rating == null) {
    setMeta('r_missing', 1);
  } else {
    const rv = Math.round(input.rating);
    if (rv >= 1 && rv <= 5) {
      setMeta(`r_${rv}`, 1);
      if (rv <= 2) setMeta('r_low', 1);
      else if (rv >= 4) setMeta('r_high', 1);
    } else {
      setMeta('r_missing', 1);
    }
  }
  if (rawStore) setMeta('has_raw_store', 1);
  if (effStore) setMeta('has_eff_store', 1);
  const tlen = rawText.trim().length;
  if (tlen <= 45) setMeta('len_short', 1);
  else if (tlen <= 130) setMeta('len_med', 1);
  else setMeta('len_long', 1);

  if (ANGRY_EMOJI_TEST_RE.test(rawText)) setMeta('angry_emoji', 1);
  if (POS_EMOJI_TEST_RE.test(rawText)) setMeta('pos_emoji', 1);
  if (/\[inaudible\]/i.test(rawText)) setMeta('inaudible', 1);
  if (/\[(phone|redacted)\]/i.test(rawText)) setMeta('has_redacted', 1);
  if (/\brs\.?\s*\d+|₹\s*\d+/i.test(rawText)) setMeta('has_currency', 1);
  if (/\b\d+\b/.test(rawText)) setMeta('has_number', 1);
  if (rawText.includes('?')) setMeta('has_qmark', 1);
  if (rawText.includes('!')) setMeta('has_excl', 1);
  setMeta(`lang_${detectLangTag(words)}`, 1);

  const matchedCues: CueRule[] = [];
  for (const cue of ISSUE_CUES) {
    if (cue.rx.test(rawText)) {
      setMeta(`cue_${cue.id}`, 1);
      matchedCues.push(cue);
    }
  }
  const evidenceCues = matchedCues.slice(0, 3).map((c) => c.label);

  const nTxt = artifact.n_text_features;
  const nMeta = artifact.meta_cols.length;
  const issueLogits = [...artifact.b_issue];
  addSparseMatMul(artifact.W_issue, txtIdx, txtVals, issueLogits, 1);
  addSparseMatMul(
    artifact.W_issue,
    metaIdx.map((i) => nTxt + i),
    metaVals,
    issueLogits,
    0.55,
  );
  const pLr = softmax(issueLogits);

  const cnbLogits = new Array<number>(artifact.issue_classes.length).fill(0);
  addSparseMatMul(artifact.W_cnb, txtIdx, txtVals, cnbLogits, 6.0);
  const pNb = softmax(cnbLogits);

  let pIssue = pLr.map((v, i) => (1 - artifact.cnb_blend) * v + artifact.cnb_blend * pNb[i]);
  if (artifact.issue_temp && artifact.issue_temp !== 1) {
    const tempLogits = pIssue.map((p) => Math.log(Math.max(p, 1e-7)) / artifact.issue_temp);
    pIssue = softmax(tempLogits);
  }

  let bestIdx = 0;
  for (let i = 1; i < pIssue.length; i++) {
    if (pIssue[i] > pIssue[bestIdx]) bestIdx = i;
  }
  let issueId = artifact.issue_classes[bestIdx] as R5IssueTypeId;
  // When sparse/short OOV text leaves the linear ensemble uncertain (< 0.45), or non-issue fallback conflicts with a single operational domain cue
  if (
    matchedCues.length === 1 &&
    (pIssue[bestIdx] < 0.45 ||
      (R5_NON_ISSUE_IDS.has(issueId) && matchedCues[0].id.startsWith('IT') && pIssue[bestIdx] < 0.7))
  ) {
    issueId = matchedCues[0].id;
  }
  const resolvedEntry = getTaxonomyEntry(issueId)!;
  const isNon = R5_NON_ISSUE_IDS.has(issueId);
  const confidence = Math.round(pIssue[bestIdx] * 10000) / 10000;

  // Severity model + exact policy floor & harm rules
  let severity: Severity = 'low';
  if (!isNon) {
    const sevLogits = [...artifact.b_sev];
    addSparseMatMul(artifact.W_sev, txtIdx, txtVals, sevLogits, 1);
    addSparseMatMul(
      artifact.W_sev,
      metaIdx.map((i) => nTxt + i),
      metaVals,
      sevLogits,
      0.55,
    );
    const pIssueIdx = pIssue.map((_, i) => nTxt + nMeta + i);
    addSparseMatMul(artifact.W_sev, pIssueIdx, pIssue, sevLogits, 1);

    const floor = floorByIssue.get(issueId) ?? 'low';
    const floorRank = SEV_RANK[floor];
    const floorIdx = [nTxt + nMeta + artifact.issue_classes.length + floorRank];
    addSparseMatMul(artifact.W_sev, floorIdx, [1], sevLogits, 1);

    const pSev = softmax(sevLogits);
    let sevIdx = 0;
    if (hasUnnegatedHarm(rawText) || safetyRisk(rawText)) {
      sevIdx = 3;
    } else if (floor === 'high') {
      sevIdx = pSev[3] >= 0.55 ? 3 : 2;
    } else if (floor === 'medium') {
      sevIdx = pSev[2] > pSev[1] ? 2 : 1;
    } else {
      let bestLow = 0;
      for (let i = 1; i < 3; i++) if (pSev[i] > pSev[bestLow]) bestLow = i;
      sevIdx = Math.max(bestLow, floorRank);
    }
    severity = SEV_LEVELS[sevIdx];
  }

  // Actionability model + 3-rule guard
  let actionable_flag: 0 | 1 = 0;
  const routable = Boolean(rawStore || effStore || R5_DIGITAL_ROUTABLE_WITHOUT_STORE.has(issueId));
  if (!isNon && routable) {
    const actLogits = [...artifact.b_act];
    addSparseMatMul(artifact.W_act, txtIdx, txtVals, actLogits, 1);
    addSparseMatMul(
      artifact.W_act,
      metaIdx.map((i) => nTxt + i),
      metaVals,
      actLogits,
      0.55,
    );
    const pIssueIdx = pIssue.map((_, i) => nTxt + nMeta + i);
    addSparseMatMul(artifact.W_act, pIssueIdx, pIssue, actLogits, 1);
    addSparseMatMul(artifact.W_act, [nTxt + nMeta + artifact.issue_classes.length], [1], actLogits, 1);
    const pAct = softmax(actLogits)[1];
    actionable_flag = pAct >= artifact.act_threshold && !GENERIC_RANT_RE.test(rawText.trim()) ? 1 : 0;
  }

  return {
    issue_type_id: issueId,
    issue_type: resolvedEntry.issue_type,
    owner_function: resolvedEntry.owner_function,
    severity,
    actionable_flag,
    confidence,
    calibration: 'oof_temperature_scaled',
    model_version: R5_MODEL_VERSION,
    inferred_store_code: inferred,
    evidence: evidenceCues.length ? evidenceCues : ['tfidf-linear-ensemble'],
  };
}

/**
 * Classifies retail feedback into the official 33-class R5 taxonomy, enforcing policy severity floors
 * and the 3 official actionability criteria (non-NI, specific, routable).
 */
export function classifyR5Feedback(input: {
  text: string;
  channel?: string;
  rating?: number | null;
  storeCode?: string | null;
  stores?: readonly StoreLocalityTarget[];
}): R5Prediction {
  return classifyWithR5Artifact(DEFAULT_ARTIFACT, input);
}
