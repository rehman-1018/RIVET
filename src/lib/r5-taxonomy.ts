import type { Category, Severity } from '@/engine';
import type { Channel, Department } from '@/pipeline';

export type R5OwnerFunction =
  | 'Store Ops'
  | 'Supply Chain'
  | 'Merchandising'
  | 'Digital'
  | 'HR'
  | 'None (not actionable)';

export type R5IssueTypeId =
  | 'IT01' | 'IT02' | 'IT03' | 'IT04' | 'IT05' | 'IT06' | 'IT07' | 'IT08' | 'IT09' | 'IT10'
  | 'IT11' | 'IT12' | 'IT13' | 'IT14' | 'IT15' | 'IT16' | 'IT17' | 'IT18' | 'IT19' | 'IT20'
  | 'IT21' | 'IT22' | 'IT23' | 'IT24' | 'IT25' | 'IT26' | 'IT27' | 'IT28' | 'IT29' | 'IT30'
  | 'NI01' | 'NI02' | 'NI03';

export interface R5TaxonomyEntry {
  issue_type_id: R5IssueTypeId;
  issue_type: string;
  description: string;
  owner_function: R5OwnerFunction;
  policy_severity_floor: Severity;
  policy_reason: string;
  is_actionable_category: 0 | 1;
  examples: string;
  legacy_category: Category;
  legacy_department: Department;
}

export const R5_TAXONOMY: readonly R5TaxonomyEntry[] = [
  {
    issue_type_id: 'IT01',
    issue_type: 'Long checkout queue / slow billing',
    description: 'Customers wait too long at billing; too few counters open; slow scanning.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Waited 40 min at billing, only 2 counters open | Q at POS too long in evening peak',
    legacy_category: 'checkout_queue',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT02',
    issue_type: 'Understaffing / staff shortage on floor',
    description: 'Not enough staff on the floor or at counters; absenteeism; shift gaps.',
    owner_function: 'HR',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'No one in fruits section to weigh | 3 staff absent today, managed with 2 tills',
    legacy_category: 'staff_behavior',
    legacy_department: 'HR',
  },
  {
    issue_type_id: 'IT03',
    issue_type: 'Unhelpful or poorly trained staff',
    description: 'Staff indifferent, ignore customers, do not know products or policies (no abuse or cheating).',
    owner_function: 'HR',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Asked for ragi flour, staff just shrugged | Floor boy did not know about the offer',
    legacy_category: 'staff_behavior',
    legacy_department: 'HR',
  },
  {
    issue_type_id: 'IT04',
    issue_type: 'Staff misconduct (abusive, harassment, cheating customers)',
    description: 'Abusive language, shouting, harassment, physical aggression, deliberate overcharging or cheating by staff.',
    owner_function: 'HR',
    policy_severity_floor: 'high',
    policy_reason: 'staff misconduct',
    is_actionable_category: 1,
    examples: 'Billing staff shouted and used abusive language | Guard called a customer a thief in front of everyone',
    legacy_category: 'staff_behavior',
    legacy_department: 'HR',
  },
  {
    issue_type_id: 'IT05',
    issue_type: 'Staff welfare grievance',
    description: 'Internal staff grievances: salary or incentive delays, overtime, weekly off, breaks, uniforms.',
    owner_function: 'HR',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Salary not credited yet | Weekly off cancelled again for 2 staff',
    legacy_category: 'staff_behavior',
    legacy_department: 'HR',
  },
  {
    issue_type_id: 'IT06',
    issue_type: 'Hygiene lapse (pests, dirty food areas, foul smell)',
    description: 'Pests (cockroaches, rats, flies), dirty food counters or bakery, foul smell, unclean washroom.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'high',
    policy_reason: 'hygiene',
    is_actionable_category: 1,
    examples: 'Cockroach near bakery counter | Rat droppings in the grocery aisle',
    legacy_category: 'cleanliness',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT07',
    issue_type: 'Store untidy / poor upkeep',
    description: 'Clutter, cartons in aisles, messy or unlabelled shelves, broken trolleys (no hygiene risk).',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Cartons lying in every aisle | Shelves are a mess, cannot find anything',
    legacy_category: 'cleanliness',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT08',
    issue_type: 'Physical safety hazard (wet floor, wiring, falling stock)',
    description: 'Slip or trip hazards, wet floors, exposed wiring, falling stock, blocked fire exit, broken glass.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'high',
    policy_reason: 'safety',
    is_actionable_category: 1,
    examples: 'Floor wet near entrance, no caution board | Loose wire hanging near billing',
    legacy_category: 'security',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT09',
    issue_type: 'Roof leak / water seepage',
    description: 'Water leaking from roof or AC ducts, seepage on walls or shelves, buckets kept in aisles.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Water dripping from ceiling in aisle 6 | Seepage on the wall behind atta shelf',
    legacy_category: 'facilities',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT10',
    issue_type: 'Refrigeration / cold-chain failure',
    description: 'Freezer or chiller not cooling; frozen goods thawed or melted; dairy warm or spoiled because of temperature.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'high',
    policy_reason: 'food safety',
    is_actionable_category: 1,
    examples: 'Ice cream tubs soft and dripping | Chiller showing 14 degrees, curd sour',
    legacy_category: 'refrigeration',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT11',
    issue_type: 'Equipment breakdown (AC, lift, lights, scale, POS)',
    description: 'Non-refrigeration equipment broken: AC, lift/escalator, lights, weighing scale, billing machine, card machine.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'AC not working, store very hot | Weighing scale in veg section showing error',
    legacy_category: 'ac_temperature',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT12',
    issue_type: 'Carry-bag charge / checkout packing',
    description: 'Complaints about being charged for carry bags, poor packing at checkout.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Charged Rs 15 for a carry bag without asking | Eggs packed under heavy items',
    legacy_category: 'checkout_queue',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT13',
    issue_type: 'Parking, access or store timings',
    description: 'Parking problems, entry/exit access, ramp, store opened late or closed early.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'No parking space, guard rude about it | Store closed at 9:30 though board says 10',
    legacy_category: 'facilities',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT14',
    issue_type: 'Out of stock / empty shelves',
    description: 'Regular items not available, empty shelves, repeated stock-outs.',
    owner_function: 'Supply Chain',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Toor dal out of stock for a week | Milk over by 9 am every day',
    legacy_category: 'stock_shortage',
    legacy_department: 'Supply Chain',
  },
  {
    issue_type_id: 'IT15',
    issue_type: 'Poor quality fresh produce',
    description: 'Rotten or stale fruits, vegetables, bread; poor fresh quality (not temperature-related).',
    owner_function: 'Supply Chain',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Half the tomatoes were rotten | Bananas black inside',
    legacy_category: 'product_quality',
    legacy_department: 'Supply Chain',
  },
  {
    issue_type_id: 'IT16',
    issue_type: 'Expired / near-expiry product on shelf',
    description: 'Expired or about-to-expire items on shelf or delivered; old stock not rotated.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'high',
    policy_reason: 'food safety',
    is_actionable_category: 1,
    examples: 'Bread on shelf was 2 days past expiry | Got biscuits that expired last month',
    legacy_category: 'product_quality',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'IT17',
    issue_type: 'Foreign object / contamination in product',
    description: 'Insects, stones, hair, plastic, glass or metal pieces found in a product.',
    owner_function: 'Merchandising',
    policy_severity_floor: 'high',
    policy_reason: 'food safety',
    is_actionable_category: 1,
    examples: 'Found worms in the atta | Small stone in rice packet',
    legacy_category: 'product_quality',
    legacy_department: 'Merchandising',
  },
  {
    issue_type_id: 'IT18',
    issue_type: 'Allergen / ingredient labelling error',
    description: 'Wrong or missing ingredient/allergen information, wrong veg/non-veg mark, label does not match contents.',
    owner_function: 'Merchandising',
    policy_severity_floor: 'high',
    policy_reason: 'allergen',
    is_actionable_category: 1,
    examples: 'Green veg dot on a product that contains egg | Sesame present but not declared on the label',
    legacy_category: 'product_quality',
    legacy_department: 'Merchandising',
  },
  {
    issue_type_id: 'IT19',
    issue_type: 'Shelf price vs bill price mismatch',
    description: 'Price on shelf tag differs from price charged at billing; wrong price tags.',
    owner_function: 'Merchandising',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Shelf said Rs 99, billed Rs 120 | Old price tags still on shelf',
    legacy_category: 'pricing_mismatch',
    legacy_department: 'Merchandising',
  },
  {
    issue_type_id: 'IT20',
    issue_type: 'Promotion / offer not applied',
    description: 'Advertised offer, discount or buy-one-get-one not applied at billing or online.',
    owner_function: 'Merchandising',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Buy 1 get 1 on shampoo not given | 20% off on oil not applied in bill',
    legacy_category: 'promotions',
    legacy_department: 'Merchandising',
  },
  {
    issue_type_id: 'IT21',
    issue_type: 'Private-label product quality',
    description: 'Saffron own-brand (Saffron Select / Saffron Kitchen) products: taste, texture, quantity, packaging quality.',
    owner_function: 'Merchandising',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Saffron Select atta makes hard rotis | Saffron Kitchen namkeen packet half empty',
    legacy_category: 'product_quality',
    legacy_department: 'Merchandising',
  },
  {
    issue_type_id: 'IT22',
    issue_type: 'Assortment request / product not carried',
    description: 'Store does not carry a product or variety customers want (not a temporary stock-out).',
    owner_function: 'Merchandising',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Please keep Jain products | No sugar-free options at all',
    legacy_category: 'product_availability',
    legacy_department: 'Merchandising',
  },
  {
    issue_type_id: 'IT23',
    issue_type: 'Online order delivery delay / missed slot',
    description: 'Home delivery late, missed slot, order not delivered.',
    owner_function: 'Supply Chain',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Ordered for 7-9 pm slot, came next morning | Order still not delivered',
    legacy_category: 'delivery',
    legacy_department: 'Supply Chain',
  },
  {
    issue_type_id: 'IT24',
    issue_type: 'Wrong or missing items in online order',
    description: 'Items missing from delivery, wrong item or wrong variant delivered, substitution without consent.',
    owner_function: 'Supply Chain',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: '2 items missing from my order | Got toned milk instead of full cream',
    legacy_category: 'delivery',
    legacy_department: 'Supply Chain',
  },
  {
    issue_type_id: 'IT25',
    issue_type: 'Damaged or leaking items on delivery',
    description: 'Items arrived broken, crushed, leaking or with torn packaging.',
    owner_function: 'Supply Chain',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Oil pouch leaking all over the bag | 4 eggs broken',
    legacy_category: 'delivery',
    legacy_department: 'Supply Chain',
  },
  {
    issue_type_id: 'IT26',
    issue_type: 'App / website crash, login or bug',
    description: 'App or website not opening, crashing, login/OTP problems, cart or search bugs.',
    owner_function: 'Digital',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'App crashes at checkout | OTP not coming',
    legacy_category: 'app_website',
    legacy_department: 'Digital',
  },
  {
    issue_type_id: 'IT27',
    issue_type: 'Payment failure / money debited but order failed',
    description: 'UPI/card payment failed, amount debited without order or bill, double debit.',
    owner_function: 'Digital',
    policy_severity_floor: 'medium',
    policy_reason: 'customer money held without service (RBI turn-around-time rules for failed digital payments)',
    is_actionable_category: 1,
    examples: 'Money debited but order failed | UPI failed at counter but amount deducted',
    legacy_category: 'billing_payment',
    legacy_department: 'Digital',
  },
  {
    issue_type_id: 'IT28',
    issue_type: 'Refund / return not processed',
    description: 'Refund or return pending, refund amount wrong, no update on refund.',
    owner_function: 'Digital',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Refund pending for 12 days | Returned item but refund not received',
    legacy_category: 'returns_refunds',
    legacy_department: 'Digital',
  },
  {
    issue_type_id: 'IT29',
    issue_type: 'Loyalty points / coupon problem',
    description: 'Saffron Rewards points not credited or not redeemable, coupon code not working.',
    owner_function: 'Digital',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Points not credited for last 3 bills | Coupon code shows invalid',
    legacy_category: 'loyalty',
    legacy_department: 'Digital',
  },
  {
    issue_type_id: 'IT30',
    issue_type: 'Billing error at counter (double scan, wrong weight/qty)',
    description: 'Honest billing mistakes at the counter: item scanned twice, wrong weight or quantity, wrong variant billed.',
    owner_function: 'Store Ops',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 1,
    examples: 'Milk scanned twice | Billed 2 kg onions, I took 1 kg',
    legacy_category: 'billing_payment',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'NI01',
    issue_type: 'Praise / compliment',
    description: 'Positive feedback; nothing to fix.',
    owner_function: 'None (not actionable)',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 0,
    examples: 'Great store, staff very helpful | Fresh veggies today',
    legacy_category: 'other',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'NI02',
    issue_type: 'General comment / suggestion / question',
    description: 'Neutral comments, questions, routine notes, second-hand chatter; not an operational problem.',
    owner_function: 'None (not actionable)',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 0,
    examples: 'When will you open in Wakad? | Handover done, all ok',
    legacy_category: 'other',
    legacy_department: 'Store Operations',
  },
  {
    issue_type_id: 'NI03',
    issue_type: 'Spam / irrelevant',
    description: 'Spam, adverts, gibberish, content unrelated to the store.',
    owner_function: 'None (not actionable)',
    policy_severity_floor: 'low',
    policy_reason: '',
    is_actionable_category: 0,
    examples: 'Earn 5000 daily from home click link | asdf',
    legacy_category: 'other',
    legacy_department: 'Store Operations',
  },
] as const;

export const R5_TAXONOMY_MAP = new Map<R5IssueTypeId, R5TaxonomyEntry>(
  R5_TAXONOMY.map((t) => [t.issue_type_id, t]),
);

export const R5_NON_ISSUE_IDS = new Set<R5IssueTypeId>(['NI01', 'NI02', 'NI03']);
export const R5_DIGITAL_ROUTABLE_WITHOUT_STORE = new Set<R5IssueTypeId>([
  'IT23', 'IT24', 'IT25', 'IT26', 'IT27', 'IT28', 'IT29',
]);

export function getTaxonomyEntry(id: string | null | undefined): R5TaxonomyEntry | null {
  if (!id) return null;
  return R5_TAXONOMY_MAP.get(id.toUpperCase() as R5IssueTypeId) ?? null;
}

export function isNonIssue(id: string | null | undefined): boolean {
  return !!id && R5_NON_ISSUE_IDS.has(id.toUpperCase() as R5IssueTypeId);
}

/** Maps an official R5 channel (or QR source) into RIVET's legacy channel_type enum while keeping source fidelity. */
export function mapR5ChannelToLegacy(rawChannel: string): { channel: Channel; sourceChannel: string } {
  const c = rawChannel.trim().toLowerCase();
  if (c === 'online_review') return { channel: 'online_review', sourceChannel: 'online_review' };
  if (c === 'in_app' || c === 'app_feedback') return { channel: 'app_feedback', sourceChannel: 'in_app' };
  if (c === 'staff_shift_note' || c === 'staff_note') return { channel: 'staff_note', sourceChannel: 'staff_shift_note' };
  if (c === 'call_centre_ticket' || c === 'call_transcript') return { channel: 'call_transcript', sourceChannel: 'call_centre_ticket' };
  if (c === 'qr_feedback') return { channel: 'app_feedback', sourceChannel: 'qr_feedback' };
  return { channel: 'app_feedback', sourceChannel: c || 'in_app' };
}

/** Extracts store locality using the exact rule enforced by R5 evaluate.py (`store_name.split(' ', 2)[2]`). */
export function extractStoreLocality(storeName: string): string {
  const trimmed = storeName.trim();
  const m = trimmed.match(/^Saffron\s+(?:Hyper|Market|Express)\s+(.+)$/i);
  if (m) return m[1].trim();
  const parts = trimmed.split(/\s+/);
  return parts.length >= 3 ? parts.slice(2).join(' ') : trimmed;
}

export interface StoreLocalityTarget {
  store_code: string;
  store_name: string;
  city?: string;
  locality?: string | null;
}

/** Word-boundary locality matching for feedback rows whose store_id is empty. Ties/ambiguous matches fail safely to null. */
export function inferStoreCodeFromText(text: string, stores: readonly StoreLocalityTarget[]): string | null {
  const hay = ` ${text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ')} `;
  const hits: { code: string; len: number }[] = [];
  for (const s of stores) {
    const loc = (s.locality ?? extractStoreLocality(s.store_name)).trim().toLowerCase();
    if (!loc || loc.length < 3) continue;
    const escaped = loc.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const rx = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, 'i');
    if (rx.test(hay)) {
      hits.push({ code: s.store_code, len: loc.length });
    }
  }
  if (!hits.length) return null;
  if (hits.length === 1) return hits[0].code;
  // Prefer unique longest locality match (e.g. "Malviya Nagar" over shorter substring); reject equal-length ambiguity
  hits.sort((a, b) => b.len - a.len);
  if (hits[0].len > hits[1].len) return hits[0].code;
  return null;
}
