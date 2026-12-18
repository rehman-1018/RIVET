import type { SupabaseClient } from '@supabase/supabase-js';
import { loadIncidents, type IncidentRow } from '@/lib/dashboard';
import { loadScoutStores } from './data';
import type { StoreInfo } from './plan';

const NOUN: Record<string, string> = { refrigeration: 'refrigeration', billing_payment: 'payment failures', ac_temperature: 'AC and temperature problems', stock_shortage: 'stock shortages', cleanliness: 'cleanliness problems', checkout_queue: 'checkout queues' };
/** Prompts are built from the data that actually exists, so every suggestion can be answered. */
export function buildPrompts(incidents: IncidentRow[], stores: StoreInfo[]): string[] {
  const city = new Map(stores.map((s) => [s.store_code, s.city]));
  const active = incidents.filter((i) => ['new', 'acknowledged', 'investigating', 'escalated'].includes(i.status));
  const specific = active.filter((i) => i.is_signal).sort((a, b) => b.priority_score - a.priority_score).slice(0, 3)
    .map((i) => `Why is ${NOUN[i.category] ?? i.category.replace('_', ' ')} emerging as an issue in ${city.get(i.store_code) ?? i.region}?`);
  const generic = [
    'What needs attention today?',
    'What should the operations team investigate first?',
    "What issue is emerging that we haven't escalated yet?",
    'Which issues are increasing compared with last week?',
    'Are customers and employees reporting the same issue across channels?',
    'Which actions are overdue or ineffective after resolution?',
    'Did past fixes stop issues from happening again?',
    'Which closed issues may be coming back?',
  ];
  if (active.some((i) => i.category === 'billing_payment')) generic.push('Is the payment issue affecting multiple regions?');
  generic.push('What is the most serious problem and what should the manager do next?');
  return [...new Set([...specific, ...generic])].slice(0, 10);
}
export async function suggestPrompts(sb: SupabaseClient): Promise<string[]> {
  const [stores, incidents] = await Promise.all([loadScoutStores(sb), loadIncidents(sb, {})]);
  return buildPrompts(incidents, stores);
}
