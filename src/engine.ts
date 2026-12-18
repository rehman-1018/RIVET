import { safetyRisk } from './lib/priority';
export const CATEGORIES = ['billing_payment','checkout_queue','staff_behavior','product_availability','stock_shortage','product_quality','pricing_mismatch','promotions','cleanliness','facilities','ac_temperature','refrigeration','delivery','app_website','loyalty','returns_refunds','security','other'] as const;
export type Category = (typeof CATEGORIES)[number];
export type Severity = 'low' | 'medium' | 'high' | 'critical';

const EMOJI = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu;
const ABBR: Record<string, string> = { pmt: 'payment', ac: 'ac', cust: 'customer', plz: 'please', pls: 'please', txn: 'transaction', upi: 'upi' };

export function normalize(raw: string): string {
  return raw.replace(EMOJI, ' ').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .split(/\s+/).filter(Boolean).map((w) => ABBR[w] ?? w).join(' ');
}

const LANG: Record<string, string[]> = {
  hinglish: ['hai', 'nahi', 'nhi', 'kaam', 'bahut', 'ka', 'ki', 'mein', 'karo', 'band', 'ganda', 'bohot', 'raha', 'rahi', 'gaya', 'gaye', 'hua', 'aayi', 'zyada', 'se', 'pe'],
  tamil_translit: ['illa', 'romba', 'seri', 'enna', 'panna', 'iruku', 'vera', 'sariyilla', 'seiyala', 'pannala', 'aayiduchu', 'aagiduchu', 'vela', 'sonnaru', 'neelam', 'kammi', 'pesinanga', 'vara'],
  marathi_translit: ['aahe', 'khup', 'nahiye', 'kay', 'zala', 'zali', 'kara', 'nit', 'ahe', 'hoti', 'madhe', 'honar', 'kadhi'],
};
export function detectLanguage(text: string): string {
  const words = new Set(normalize(text).split(' '));
  let best = 'english', top = 1;
  for (const [lang, marks] of Object.entries(LANG)) {
    const hits = marks.filter((m) => words.has(m)).length;
    if (hits > top) { best = lang; top = hits; }
  }
  return best;
}

const RULES: [Category, RegExp][] = [
  ['security', /(theft|stolen|fight|harass|unsafe|chori)/],
  ['refrigeration', /(freezer|fridge|refrigerat|chiller|thanda nahi|spoil|melted)/],
  ['ac_temperature', /\b(ac|aircon|hot|heat|garmi|ukaada|sweating|temperature|veyil)\b/],
  ['billing_payment', /(payment|upi|card (declin|fail)|pos (down|not)|billing(?!\s+counter\b)|transaction|paisa kat)/],
  ['checkout_queue', /(queue|line|waiting|counter|long wait|billing counter)/],
  ['stock_shortage', /(out of stock|stock nahi|no stock|empty shel|unavailable|illa)/],
  ['product_quality', /(expired|rotten|stale|damaged|quality|kharab|decompos\w*|spoil\w*)/],
  ['cleanliness', /(dirty|ganda|smell|washroom|clean|spill)/],
  ['staff_behavior', /(rude|staff|behaviou?r|ignored|misbehav)/],
  ['app_website', /(app (crash|not)|website|login|otp)/],
  ['returns_refunds', /(refund|return)/],
  ['pricing_mismatch', /(mrp|overcharg|price tag|price (mismatch|different|higher)|rate alag)/],
  ['promotions', /(offer|discount|coupon|promo)/],
  ['facilities', /(lift|escalator|parking|toilet|power cut)/],
  ['delivery', /(delivery|delivered|rider)/],
  ['loyalty', /(loyalty|points|membership|reward)/],
  ['product_availability', /(not available|dont have|don't have|nahi milta)/],
];
export function classify(text: string): { category: Category; confidence: number } {
  const t = normalize(text);
  const hits = RULES.filter(([, re]) => re.test(t));
  if (!hits.length) return { category: 'other', confidence: 0.2 };
  const conf = Math.min(0.9, 0.55 + 0.15 * (hits.length === 1 ? 1 : 0.5) + 0.1);
  // Physical counter cleanliness issues (e.g. "billing counter is dirty") belong to cleanliness rather than checkout_queue unless waiting is also reported
  const hasCleanliness = hits.some(([c]) => c === 'cleanliness');
  if (hasCleanliness && hits[0][0] === 'checkout_queue' && !/\b(queue|line|waiting|wait|long|slow)\b/.test(t)) {
    return { category: 'cleanliness', confidence: conf };
  }
  return { category: hits[0][0], confidence: conf };
}

/** Text/category severity of ONE report. Safety terms are negation-aware ("no injuries" is not critical); spoilage/theft are high, not
 *  critical, unless a safety hazard is actually reported. Incident-level severity (scale, perishables, duration) is decided in lib/priority. */
export function assessSeverity(text: string, category: Category): Severity {
  const t = normalize(text);
  if (safetyRisk(text)) return 'critical';
  if (category === 'security' || /\b(spoil\w*|expired|rotten|melted|melting|decompos\w*)\b/.test(t)) return 'high';
  if (category === 'billing_payment' || category === 'refrigeration') return 'high';
  if (['ac_temperature', 'stock_shortage', 'product_quality', 'checkout_queue'].includes(category)) return 'medium';
  return 'low';
}

export function similarity(a: string, b: string): number {
  const A = new Set(normalize(a).split(' ')), B = new Set(normalize(b).split(' '));
  const inter = [...A].filter((x) => B.has(x)).length;
  const uni = new Set([...A, ...B]).size;
  return uni === 0 ? 0 : inter / uni;
}
export const isDuplicate = (a: string, b: string, th = 0.8) => similarity(a, b) >= th;

export interface Baseline { mean: number; std: number; source: 'store' | 'regional' }
/** EWMA baseline over daily counts; falls back to regional history when store history is sparse. */
export function baseline(storeDaily: number[], regionalDaily: number[] = [], alpha = 0.3, minDays = 14): Baseline {
  const useStore = storeDaily.length >= minDays;
  const series = useStore ? storeDaily : regionalDaily;
  if (!series.length) return { mean: 0, std: 0, source: useStore ? 'store' : 'regional' };
  let mean = series[0], varr = 0;
  for (const x of series.slice(1)) { const d = x - mean; mean += alpha * d; varr = (1 - alpha) * (varr + alpha * d * d); }
  return { mean, std: Math.sqrt(varr), source: useStore ? 'store' : 'regional' };
}

export interface Signal { fire: boolean; observed: number; expected: number; score: number; channels: number; reason: string }
/** Std floor of 0.5 avoids divide-by-zero; min evidence + >=2 channels or >=3 reports required. */
export function detectSignal(observed: number, b: Baseline, channels: number, minEvidence = 3): Signal {
  const score = (observed - b.mean) / Math.max(b.std, 0.5);
  if (observed < minEvidence) return { fire: false, observed, expected: b.mean, score, channels, reason: 'below minimum evidence' };
  const fire = score >= 3 || (score >= 2 && channels >= 2);
  return { fire, observed, expected: b.mean, score, channels, reason: fire ? 'unusual for baseline' : 'within normal variation' };
}

/** Replay: first time a rolling window (hours) reaches `minEvidence` reports on >=2 channels vs a conventional volume threshold. */
export function leadTimeHours(events: { t: number; channel: string }[], b: Baseline, conventionalThreshold: number, minEvidence = 3, windowH = 24) {
  const sorted = [...events].sort((x, y) => x.t - y.t);
  let signalAt: number | null = null, thresholdAt: number | null = null;
  for (let i = 0; i < sorted.length; i++) {
    const win = sorted.filter((e) => e.t <= sorted[i].t && e.t > sorted[i].t - windowH * 3600e3);
    const ch = new Set(win.map((e) => e.channel)).size;
    if (signalAt === null && detectSignal(win.length, b, ch, minEvidence).fire) signalAt = sorted[i].t;
    if (thresholdAt === null && win.length >= conventionalThreshold) thresholdAt = sorted[i].t;
  }
  return { signalAt, thresholdAt, leadHours: signalAt !== null && thresholdAt !== null ? (thresholdAt - signalAt) / 3600e3 : null };
}
