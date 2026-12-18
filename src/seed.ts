import type { Category } from './engine';
import type { StoreRef, Channel, IncidentCandidate } from './pipeline';

const DAY = 864e5, H = 36e5;
const CITIES: [string, string, string, number, string][] = [
  ['North', 'Delhi', 'DEL', 2, ''], ['North', 'Gurugram', 'GGN', 1, ''], ['North', 'Noida', 'NOI', 1, ''], ['North', 'Jaipur', 'JAI', 1, ''], ['North', 'Lucknow', 'LKO', 1, ''],
  ['South', 'Chennai', 'CHN', 3, ''], ['South', 'Bengaluru', 'BLR', 3, ''], ['South', 'Hyderabad', 'HYD', 2, ''], ['South', 'Kochi', 'COK', 1, ''],
  ['West', 'Mumbai', 'MUM', 3, ''], ['West', 'Pune', 'PUN', 3, ''], ['West', 'Ahmedabad', 'AMD', 1, ''], ['West', 'Surat', 'STV', 1, ''],
  ['East', 'Kolkata', 'CCU', 2, ''], ['East', 'Bhubaneswar', 'BBI', 1, ''], ['East', 'Guwahati', 'GAU', 1, ''], ['East', 'Patna', 'PAT', 1, ''],
  ['Central', 'Bhopal', 'BHO', 1, ''], ['Central', 'Indore', 'IDR', 2, ''], ['Central', 'Nagpur', 'NAG', 1, ''],
];
export interface DemoStore extends StoreRef { city: string; timezone: string; metadata: { demo: true } }
export const DEMO_STORES: DemoStore[] = CITIES.flatMap(([region, city, code, n]) =>
  Array.from({ length: n }, (_, i) => ({ store_code: `${code}-${String(i + 1).padStart(2, '0')}`, store_name: `Demo Mart ${city} ${i + 1}`, region, city, timezone: 'Asia/Kolkata', metadata: { demo: true as const } })));

export interface SeedRow { external_id: string; store_code: string; channel: Channel; text: string; rating?: number; timestamp: string; _truth: Category }

function rng(seed: number) { return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---- Ground truth, used ONLY by tests. The pipeline never sees this. ----
export const PLANTED = [
  { id: 'A', store_code: 'BLR-02', category: 'billing_payment' as Category, channels: 4, daysBack: 3, hourBase: 4, offsets: [0, 6, 14, 27, 36, 44, 50, 58, 66] },
  { id: 'B', store_code: 'CHN-03', category: 'refrigeration' as Category, channels: 4, daysBack: 5, hourBase: 4, offsets: [0, 4, 13, 30, 45, 52, 60, 70] },
  { id: 'C', store_code: 'PUN-02', category: 'ac_temperature' as Category, channels: 4, daysBack: 4, hourBase: 3, offsets: [0, 5, 16, 31, 40, 50, 57, 66, 75] },
];
export const ORGANIC = [
  { id: 'O1', store_code: 'DEL-02', category: 'stock_shortage' as Category, daysBack: 27, hourBase: 4, offsets: [0, 9, 20, 31, 38] },
  { id: 'O2', store_code: 'MUM-01', category: 'cleanliness' as Category, daysBack: 16, hourBase: 4, offsets: [0, 7, 19, 26, 35] },
];

type T = [Channel, string];
const TEXTS: Record<string, T[]> = {
  A: [['staff_note', 'POS down again at counter 2, card declined for 3 customers, they left without paying'], ['call_transcript', 'payment nahi ho raha UPI se, customer bol raha system down hai'],
    ['online_review', 'UPI payment failed twice, money got deducted 😡 horrible billing experience'], ['app_feedback', 'Card declined at the counter, transaction error again, billing very slow'],
    ['online_review', 'payment failing since yesterday, had to pay cash'], ['call_transcript', 'billing mein payment fail ho raha hai bar bar'],
    ['staff_note', 'POS not working properly, UPI transaction pending for most customers'], ['app_feedback', 'Tried 3 times, payment declined. Please fix'],
    ['online_review', 'UPI payment error at this store, switching to cash only']],
  B: [['staff_note', 'Freezer 2 temp -4 la illa, ice cream melted aayiduchu'], ['app_feedback', 'freezer vela seiyala, ice cream melt aagiduchu romba'],
    ['call_transcript', 'Customer sonnaru dairy section romba warm, chiller work pannala'], ['online_review', 'Bought curd from this store, chiller not cooling and curd smelled sour'],
    ['staff_note', 'Fridge compressor noise, cold illa, milk packets warm - need technician'], ['staff_note', 'milk spoil aagiduchu, 40 packets waste, freezer still down'],
    ['call_transcript', 'chiller thanda nahi hai still, customers complaining'], ['online_review', 'Refrigerated items warm, avoid buying dairy here']],
  C: [['app_feedback', 'AC band aahe, khup garmi zali aahe store madhe'], ['online_review', 'Store is very hot, AC not working, sweating while shopping'],
    ['staff_note', 'AC compressor tripped, store temperature high, customers leaving early'], ['call_transcript', 'customer bola garmi bahut hai, AC kaam nahi kar raha'],
    ['online_review', 'No AC since morning, impossible to shop in this heat'], ['app_feedback', 'khup ukaada, AC kadhi theek honar?'],
    ['staff_note', 'Temperature inside still high, technician has not arrived for AC'], ['call_transcript', 'heat in store, customers asking for AC to be fixed'],
    ['online_review', 'Third visit this week, AC still broken and the store is hot']],
  O1: [['staff_note', 'Out of stock: atta and rice since morning'], ['online_review', 'Empty shelves in staples aisle, nothing available'], ['app_feedback', 'Rice out of stock again, third time this month'],
    ['call_transcript', 'atta ka stock nahi hai, customer pooch rahe hain'], ['staff_note', 'Stock nahi aaya truck late hai, shelves empty']],
  O2: [['online_review', 'Washroom very dirty, bad smell near entrance'], ['staff_note', 'Washroom needs cleaning, floor dirty'], ['app_feedback', 'Spill near dairy aisle not cleaned for hours'],
    ['call_transcript', 'washroom bahut ganda hai, smell aa rahi hai'], ['staff_note', 'Dirty floor again, housekeeping missing today']],
};

const NOISE: [Category, number, string[]][] = [
  ['billing_payment', 4, ['UPI payment failed at checkout, had to retry twice', 'Billing system hung, transaction failed twice', 'payment fail ho gaya, paisa kat gaya but bill nahi bana', 'payment fail aayiduchu, UPI romba slow']],
  ['checkout_queue', 5, ['Long queue at counter, waiting 20 minutes', 'Only one counter open and a huge line', 'counter pe bahut line hai, waiting zyada', 'queue romba neelam, counter kammi']],
  ['staff_behavior', 3, ['Staff was rude when I asked for help', 'Cashier ignored me and kept chatting', 'staff ka behaviour theek nahi tha, rude', 'staff romba rude ah pesinanga']],
  ['stock_shortage', 5, ['Out of stock on milk again', 'Empty shelves in the snacks aisle', 'atta ka stock nahi hai teen din se', 'rice stock illa, romba disappointing']],
  ['product_quality', 4, ['Bought bread that was stale', 'Vegetables looked rotten', 'sabzi bilkul kharab thi', 'bhaji kharab hoti, khup disappointing']],
  ['cleanliness', 4, ['Floor was dirty near entrance', 'Washroom smell is terrible', 'washroom bahut ganda tha', 'washroom khup ghan aahe, kara kahitari']],
  ['app_website', 4, ['App crash every time I open my cart', 'OTP not coming on the app login', 'app crash ho raha hai login pe', 'app login romba slow, OTP vara illa']],
  ['returns_refunds', 3, ['Refund still not received after 10 days', 'Return policy was not explained properly', 'refund kab milega, 10 din ho gaye']],
  ['pricing_mismatch', 3, ['MRP on tag is different from price charged', 'Overcharged on shampoo, shelf tag showed lower rate', 'price tag alag tha, overcharge kiya']],
  ['promotions', 3, ['Offer on detergent not applied at checkout', 'Discount coupon rejected', 'offer lagaya nahi, discount nahi mila']],
  ['facilities', 2, ['Parking lights are off at night', 'Lift not working again']],
  ['delivery', 2, ['Home delivery came 3 hours late', 'delivery bahut late aayi']],
  ['loyalty', 2, ['Loyalty points not credited for last purchase']],
  ['security', 1, ['Saw a theft attempt near the electronics aisle']],
  ['product_quality', 1, ['Bought expired yogurt, kid got upset stomach']],
];

export function generateDataset(endMs: number = Date.UTC(2026, 10, 20, 12), noiseCount = 300) {
  const r = rng(20261125), pick = <X,>(a: X[]) => a[Math.floor(r() * a.length)];
  const endDay = Math.floor(endMs / DAY) * DAY;
  const reserved = new Set([...PLANTED, ...ORGANIC].map((p) => `${p.store_code}|${p.category}`));
  const rows: SeedRow[] = []; let n = 0;
  const add = (store_code: string, channel: Channel, text: string, t: number, truth: Category) => {
    const rating = channel === 'online_review' || channel === 'app_feedback' ? 1 + Math.floor(r() * 3) : undefined;
    rows.push({ external_id: `${channel.slice(0, 3)}-${++n}`, store_code, channel, text, rating, timestamp: new Date(t).toISOString(), _truth: truth });
  };
  for (const g of [...PLANTED, ...ORGANIC]) {
    const base = endDay - g.daysBack * DAY + g.hourBase * H;
    TEXTS[g.id].forEach(([ch, text], i) => add(g.store_code, ch, text, base + g.offsets[i] * H, g.category));
  }
  const pool = NOISE.flatMap(([c, w, t]) => Array.from({ length: w }, () => [c, t] as const));
  const chPool: Channel[] = ['online_review', 'online_review', 'online_review', 'app_feedback', 'app_feedback', 'staff_note', 'staff_note', 'call_transcript'];
  const emo = ['😡', '😤', '🙄', '👎', '😞'];
  let made = 0, guard = 0;
  while (made < noiseCount && guard++ < 50000) {
    const [cat, texts] = pick(pool); const store = pick(DEMO_STORES);
    if (reserved.has(`${store.store_code}|${cat}`)) continue;
    let text = pick(texts as string[]);
    if (r() < 0.07) { const w = text.split(' '); const k = Math.floor(r() * w.length); if (w[k].length > 4) w[k] = w[k][0] + w[k][2] + w[k][1] + w[k].slice(3); text = w.join(' '); }
    if (r() < 0.2) text += ' ' + pick(emo);
    if (r() < 0.05) text = text.toUpperCase();
    add(store.store_code, pick(chPool), text, endDay - Math.floor(r() * 35 * DAY) + (3 + Math.floor(r() * 13)) * H, cat); made++;
  }
  // injected duplicates: 3 exact repeats and 3 near-duplicates (same text 2h later) of random noise rows
  const noise = rows.slice(-noiseCount);
  for (let i = 0; i < 3; i++) { const s = noise[i * 7]; rows.push({ ...s, external_id: `${s.external_id}-dup` }); }
  for (let i = 0; i < 3; i++) { const s = noise[i * 11 + 3]; add(s.store_code, s.channel, s.text + ' !!', Date.parse(s.timestamp) + 2 * H, s._truth); }
  return { stores: DEMO_STORES, rows };
}

/** Demo only: mark old incidents as resolved so the demo has resolved history. Planted incidents are recent, so stay open. */
export function applyDemoResolution(incs: IncidentCandidate[], endMs: number): IncidentCandidate[] {
  return incs.map((i) => Date.parse(i.last_observed_at) < endMs - 10 * DAY
    ? { ...i, status: 'resolved' as const, resolved_at: new Date(Date.parse(i.last_observed_at) + 30 * H).toISOString() } : i);
}
