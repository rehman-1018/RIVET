import { CATEGORY_LABEL } from '@/pipeline';
import { RECOMMENDATION } from '@/lib/signals';
import type { Category } from '@/engine';
import type { IncidentRow } from '@/lib/dashboard';
import { scopeCodesFor, type ScoutData } from './data';
import type { Claim, Confidence, Finding, Plan, Ref } from './types';

const ACTIVE = ['new', 'acknowledged', 'investigating', 'escalated'];
const UNESCALATED = ['new', 'acknowledged', 'investigating'];
const CUSTOMER = new Set(['online_review', 'app_feedback', 'call_transcript']);
export const CONFIDENCE_RULE = 'Strong: at least 5 independent reports across at least 3 channels. Moderate: at least 3 reports across at least 2 channels. Otherwise limited.';
const label = (c: string) => CATEGORY_LABEL[c as Category] ?? c;
const fmt = (iso: string) => iso.slice(0, 16).replace('T', ' ') + ' UTC';
const day = (iso: string) => iso.slice(0, 10);
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const fbRef = (id: string): Ref => ({ type: 'feedback', id });
const incRef = (id: string): Ref => ({ type: 'incident', id });

export function confidenceFor(independent: number, channels: number): Confidence {
  const level = independent >= 5 && channels >= 3 ? 'strong' : independent >= 3 && channels >= 2 ? 'moderate' : 'limited';
  return { level, rule: CONFIDENCE_RULE };
}
const HYPOTHESES: Partial<Record<Category, string[]>> = {
  refrigeration: ['A fault in the affected refrigeration or chiller unit (compressor, thermostat or door seal).', 'A power or cold-chain interruption affecting several units at once.'],
  ac_temperature: ['An HVAC compressor or controller fault in the store.', 'A maintenance contract or technician-dispatch delay prolonging the outage.'],
  billing_payment: ['A POS terminal or payment-gateway connectivity fault at the store.', 'A change or outage at the payment provider affecting UPI or card transactions.'],
  stock_shortage: ['A missed or delayed replenishment delivery for the affected lines.'],
  cleanliness: ['A gap in the housekeeping roster or supplies for the affected areas.'],
  checkout_queue: ['Too few open counters at peak hours, or a slow POS.'],
  app_website: ['A recent app release or an upstream service problem.'],
  product_quality: ['A bad batch or a storage problem with the affected products.'],
};
const hypothesesFor = (cat: string) => (HYPOTHESES[cat as Category] ?? ['Not enough category-specific information to suggest a cause; review the underlying reports.']).map((text) => ({ text, basis: `Domain heuristic for ${label(cat)} issues. No record confirms it; it needs investigation.` }));

interface Row { id: string; channel: string; ts: string; text?: string; duplicate: boolean }
function evidence(rows: Row[], stores: string[], regions: string[], incidentIds: string[]) {
  const ind = rows.filter((r) => !r.duplicate).sort((a, b) => a.ts.localeCompare(b.ts));
  const byChannel: Record<string, number> = {}; ind.forEach((r) => (byChannel[r.channel] = (byChannel[r.channel] ?? 0) + 1));
  const picked: string[] = []; const seen = new Set<string>();
  for (const r of ind) if (!seen.has(r.channel) && picked.length < 4) { seen.add(r.channel); picked.push(r.id); }
  for (const r of ind) if (picked.length < 4 && !picked.includes(r.id)) picked.push(r.id);
  return { total: rows.length, independent: ind.length, duplicates: rows.length - ind.length, byChannel, firstAt: ind[0]?.ts ?? null, lastAt: ind.at(-1)?.ts ?? null,
    stores: [...new Set(stores)].sort().slice(0, 60), regions: [...new Set(regions)].sort(), incidentIds: incidentIds.slice(0, 30), feedbackIds: ind.map((r) => r.id).slice(0, 60), excerptIds: picked };
}
const channelText = (by: Record<string, number>) => Object.entries(by).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${n} ${c.replace('_', ' ')}`).join(', ');
const interpret = (indep: number, channels: number, both: boolean) =>
  indep === 0 ? 'No independent reports are linked to this item, so no interpretation is possible.'
    : channels >= 3 ? `Reports from ${channels} independent channels${both ? ' (customers and staff)' : ''} make a single-customer or single-employee explanation unlikely; this looks like a store-level problem.`
      : channels === 2 ? 'Two channels agree, which is some corroboration, but more sources would be needed to rule out a coincidence.'
        : 'All reports come from one channel, so a single-source explanation cannot be ruled out.';

let seq = 0;
const fid = () => `f${++seq}`;

export function incidentFinding(inc: IncidentRow, d: ScoutData): Finding {
  const links = d.links.filter((l) => l.incident_id === inc.id);
  const rows: Row[] = links.map((l) => ({ id: l.fb.id, channel: l.fb.channel, ts: l.fb.ts, text: l.fb.text, duplicate: l.relation === 'duplicate' }));
  const ev = evidence(rows, [inc.store_code], [inc.region], [inc.id]);
  const all: Ref[] = [incRef(inc.id), ...ev.feedbackIds.slice(0, 40).map(fbRef)];
  const facts: Claim[] = [];
  facts.push({ text: `${inc.title} (${inc.store_code}, ${inc.region} region): ${plural(ev.independent, 'independent report')}${ev.duplicates ? ` plus ${plural(ev.duplicates, 'duplicate')}` : ''}${ev.firstAt ? ` between ${fmt(ev.firstAt)} and ${fmt(ev.lastAt!)}` : ''}${ev.independent ? `, from ${channelText(ev.byChannel)}` : ''}.`, refs: all });
  if (inc.is_signal && inc.signal_detected_at) facts.push({ text: `Flagged as an emerging signal at ${fmt(inc.signal_detected_at)}: ${inc.observed_count} reports against an expected ${inc.baseline_count.toFixed(2)} for this store (${inc.anomaly_score.toFixed(1)} anomaly score).`, refs: [incRef(inc.id)] });
  if (inc.detection_lead_hours !== null && inc.detection_lead_hours !== undefined) facts.push({ text: `The signal was raised ${inc.detection_lead_hours >= 48 ? (inc.detection_lead_hours / 24).toFixed(1) + ' days' : inc.detection_lead_hours.toFixed(1) + ' hours'} before the conventional report-volume threshold was crossed.`, refs: [incRef(inc.id)] });
  facts.push({ text: `Severity ${inc.severity}; priority score ${inc.priority_score}; status ${inc.status}; ${inc.assigned_to ? 'assigned to an owner' : 'no owner assigned'}; department ${inc.department}.`, refs: [incRef(inc.id)] });
  const acts = d.actions.filter((a) => a.incident_id === inc.id), open = acts.filter((a) => a.status !== 'resolved'), today = d.now.slice(0, 10);
  const overdue = open.filter((a) => a.due_date && a.due_date < today);
  facts.push({ text: acts.length ? `${plural(open.length, 'open action')}${overdue.length ? `, ${overdue.length} overdue` : ''} (${plural(acts.length, 'action')} in total).` : 'No actions have been created for this incident yet.', refs: [incRef(inc.id)] });
  const buckets: Record<string, number> = {}; rows.filter((r) => !r.duplicate).forEach((r) => (buckets[day(r.ts)] = (buckets[day(r.ts)] ?? 0) + 1));
  const days = Object.keys(buckets).sort();
  if (days.length >= 2) facts.push({ text: `Independent reports per day: ${days.map((k) => `${k}: ${buckets[k]}`).join('; ')}.`, refs: ev.feedbackIds.slice(0, 40).map(fbRef) });
  const patterns: Claim[] = []; const fr = ev.feedbackIds.slice(0, 40).map(fbRef);
  const chans = Object.keys(ev.byChannel); const both = chans.some((c) => CUSTOMER.has(c)) && chans.includes('staff_note');
  if (chans.length >= 3 && fr.length) patterns.push({ text: `Reports arrived from ${chans.length} different channels (${chans.map((c) => c.replace('_', ' ')).join(', ')}).`, refs: fr });
  if (both && fr.length) patterns.push({ text: 'Customers and store staff are independently describing the same problem.', refs: fr });
  if (days.length >= 2 && buckets[days.at(-1)!] > buckets[days[0]] && fr.length) patterns.push({ text: 'Daily report volume is higher on the latest day than on the first day, so the problem was still growing in the data.', refs: fr });
  const lastMs = Date.parse(inc.last_observed_at), recent = rows.filter((r) => !r.duplicate && Date.parse(r.ts) >= lastMs - 48 * 36e5).length;
  if (ACTIVE.includes(inc.status) && recent >= 2 && Date.parse(d.now) - lastMs <= 72 * 36e5 && fr.length) patterns.push({ text: `${plural(recent, 'independent report')} arrived in the 48 hours up to the latest report, within 72 hours of now: the incident is still active.`, refs: fr });
  const timeline = d.events.filter((e) => e.incident_id === inc.id).sort((a, b) => a.at.localeCompare(b.at)).slice(0, 20).map((e) => ({ at: e.at, label: e.description }));
  let nextStep: string | null = RECOMMENDATION[inc.category as Category] ?? null;
  if (d.closedLoop?.status === 'ready') {
    const eff = d.closedLoop.data.effectivenessByIncident[inc.id];
    if (eff) {
      facts.push({
        text: `Post-resolution follow-up (${eff.status.replace(/_/g, ' ')}, ${eff.confidence} confidence): ${eff.before_count} complaint(s) in ${eff.observed_pre_days}d before vs ${eff.after_count} in ${eff.observed_post_days}d after (observational comparison only).`,
        refs: [incRef(inc.id)],
      });
    }
    const recs = d.closedLoop.data.recommendationsByIncident[inc.id] ?? [];
    const evBacked = recs.find((r) => r.source_type === 'evidence_backed' && (r.status === 'approved' || r.status === 'pending'));
    if (evBacked) {
      nextStep = `${evBacked.title} — ${evBacked.description} (evidence-backed across ${evBacked.support_count} prior cases)`;
    }
  }
  return { id: fid(), kind: 'incident', title: inc.title, category: inc.category, facts, patterns, hypotheses: hypothesesFor(inc.category), evidence: ev, timeline,
    confidence: confidenceFor(ev.independent, chans.length), nextStep, interpretation: { text: interpret(ev.independent, chans.length, both), source: 'rules' } };
}

function categoryFinding(cat: string, rows: Row[] & { store?: string; region?: string }[], d: ScoutData, days: number, kind: Finding['kind'], extra?: { c0?: number }): Finding {
  const full = rows as (Row & { store: string; region: string })[];
  const incs = d.incidents.filter((i) => i.category === cat && ACTIVE.includes(i.status));
  const ev = evidence(full, full.map((r) => r.store), full.map((r) => r.region), incs.map((i) => i.id));
  const byStore: Record<string, number> = {}; full.filter((r) => !r.duplicate).forEach((r) => (byStore[r.store] = (byStore[r.store] ?? 0) + 1));
  const fr = ev.feedbackIds.map(fbRef);
  const facts: Claim[] = [];
  if (fr.length) {
    facts.push({ text: `${label(cat)}: ${plural(ev.independent, 'independent report')} in the last ${days} days across ${plural(ev.stores.length, 'store')} (${Object.entries(byStore).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, n]) => `${s}: ${n}`).join(', ')}), from ${channelText(ev.byChannel)}.`, refs: fr });
    if (extra?.c0 !== undefined) facts.push({ text: `In the ${days} days before that there were ${plural(extra.c0, 'independent report')}.`, refs: fr });
  }
  if (incs.length) facts.push({ text: `${plural(incs.length, 'active incident')}: ${incs.slice(0, 4).map((i) => `${i.store_code} (${i.status}, severity ${i.severity})`).join('; ')}.`, refs: incs.slice(0, 30).map((i) => incRef(i.id)) });
  const patterns: Claim[] = [];
  if (ev.stores.length >= 2 && fr.length) patterns.push({ text: `The same issue appears at ${ev.stores.length} stores, which points beyond a single location.`, refs: fr });
  const chans = Object.keys(ev.byChannel); const both = chans.some((c) => CUSTOMER.has(c)) && chans.includes('staff_note');
  if (both && fr.length) patterns.push({ text: 'Customer channels and staff notes both mention it.', refs: fr });
  if (ev.independent > 0 && ev.independent < 3 && fr.length) patterns.push({ text: 'Fewer than 3 independent reports: too few to call this a trend.', refs: fr });
  return { id: fid(), kind, title: `${label(cat)} reports`, category: cat, facts, patterns, hypotheses: hypothesesFor(cat), evidence: ev, timeline: [],
    confidence: confidenceFor(ev.independent, chans.length), nextStep: RECOMMENDATION[cat as Category] ?? null, interpretation: { text: interpret(ev.independent, chans.length, both), source: 'rules' } };
}

export function answerRivetQuestion(question: string, d: ScoutData): string {
  const q = question.toLowerCase();
  const active = d.incidents.filter((i) => ACTIVE.includes(i.status));
  const resolved = d.incidents.filter((i) => i.status === 'resolved');
  const critical = active.filter((i) => i.severity === 'critical');
  const liveLine = `Live workspace telemetry (${d.stores.length} store(s)): ${active.length} active incident(s) (${critical.length} critical), ${resolved.length} resolved, and ${d.feedback.length} feedback record(s) in scope.`;

  if (/\b(storm|consensus|duplicate|consolida)/.test(q)) {
    return `Storm-to-Story Consensus consolidates multiple related complaints from the same store, category, location zone, SKU, or batch inside a sliding time window into a single canonical incident instead of flooding your team with duplicate alerts. ${liveLine}`;
  }
  if (/\b(ghost[- ]?twin|quarantine|simulat)/.test(q)) {
    return `Ghost Twin Virtual Quarantine lets store managers simulate holding an implicated batch or category in quarantine before taking physical action, estimating affected stock exposure alongside active customer complaints. ${liveLine}`;
  }
  if (/\b(proof[- ]?of[- ]?fix|evidence|verif|reopen|recurren)/.test(q)) {
    return `Proof-of-Fix requires field staff to upload relevant before/after photo evidence verified by AI relevance checks and unique cryptographic byte signatures before closing an incident, followed by a configurable verification window that catches recurring problems. ${liveLine}`;
  }
  if (/\b(track(?:ing)?|unique id|rvt-|qr|portal|otp)\b/.test(q)) {
    return `Customers submit feedback directly via Store QR posters or the OTP-free Customer Portal (/portal) and immediately receive a cryptographic Unique Tracking ID (RVT-XXXX-XXXX) to monitor progress and exchange two-way updates with staff on /portal/track without logging in. ${liveLine}`;
  }
  if (/\b(inventory|expir|supplier|batch|stock)\b/.test(q)) {
    return `RIVET isolates Inventory & Expiry Management (/inventory) and Supplier Management (/suppliers) from Voice-of-Store customer feedback so perishable batch expiry dates, priority replenishment requests, and manager/supplier expiry notifications stay strictly organized. ${liveLine}`;
  }
  if (/\b(map|time ?lens|store health|radar|3d|geo)\b/.test(q)) {
    return `Store Health (/radar) and Time Lens (/replay) visualize India retail locations across state and district boundaries in interactive Satellite Hybrid & 3D Terrain views with timeline replay and store drill-down. ${liveLine}`;
  }
  if (/\b(role|isolat|security|rls|company|admin|manager|worker|store_ops|workload)\b/.test(q)) {
    return `RIVET enforces strict company and store isolation via Supabase Row-Level Security: Company Admins govern their entire company, Managers oversee assigned stores, Store Operators resolve assigned tasks, and AI Workload routes unassigned incidents automatically by priority and load. ${liveLine}`;
  }
  return `RIVET (Retail Incident Intelligence) turns multi-channel store feedback and operations data into prioritized, verified store actions: Intake & ML Classification -> Storm-to-Story Consensus -> AI Workload Assignment -> Proof-of-Fix Resolution -> Post-Fix Verification & Intelligence Brief exports. ${liveLine} Ask about any store, region, urgent incident, recurrence pattern, or RIVET feature.`;
}

export function analyze(plan: Plan, d: ScoutData, question = ''): { findings: Finding[]; insufficient: string | null; summary: string } {
  seq = 0;
  const now = Date.parse(d.now), W = plan.days * 864e5, scope = d.scopeCodes ?? scopeCodesFor(plan, d.stores), inScope = (c: string) => !scope || scope.includes(c);
  const scopeLabel = plan.place ?? plan.region ?? (plan.storeCodes?.join(', ') || 'all stores');
  const incs = d.incidents.filter((i) => inScope(i.store_code) && (!plan.category || i.category === plan.category) && (!plan.department || i.department === plan.department));
  const fb = d.feedback.filter((f) => inScope(f.store_code) && (!plan.category || f.category === plan.category));
  const w1 = fb.filter((f) => Date.parse(f.ts) > now - W && Date.parse(f.ts) <= now), w0 = fb.filter((f) => Date.parse(f.ts) > now - 2 * W && Date.parse(f.ts) <= now - W);
  const toRows = (xs: typeof fb) => xs.map((f) => ({ id: f.id, channel: f.channel, ts: f.ts, duplicate: f.duplicate, store: f.store_code, region: f.region, category: f.category }));
  const none = (msg: string) => ({ findings: [], insufficient: msg, summary: `No evidence-backed finding: ${msg}` });
  const out = (findings: Finding[], note = '') => ({ findings, insufficient: findings.length ? null : `There is insufficient evidence for ${scopeLabel} in the retrieved data.`,
    summary: `Reviewed ${d.feedback.length} feedback record(s) and ${incs.length} incident(s) in scope (${scopeLabel}, last ${plan.days} days where a window applies). ${plural(findings.length, 'finding')}${note ? '. ' + note : '.'}` });
  const where = ` for ${scopeLabel}${plan.category ? ` / ${label(plan.category)}` : ''}${plan.department ? ` / ${plan.department}` : ''}`;
  const rank = (xs: IncidentRow[]) => [...xs].sort((a, b) => b.priority_score - a.priority_score || b.last_observed_at.localeCompare(a.last_observed_at) || a.store_code.localeCompare(b.store_code) || a.category.localeCompare(b.category));   // ties never depend on ids

  switch (plan.intent) {
    case 'unsupported': return none('Scout answers questions about stores, regions, issues and incidents in RIVET data. Try one of the suggested investigations.');
    case 'rivet_qa': {
      const topLive = rank(incs.filter((i) => ACTIVE.includes(i.status))).slice(0, 2).map((i) => incidentFinding(i, d));
      return {
        findings: topLive,
        insufficient: null,
        summary: answerRivetQuestion(question, d),
      };
    }
    case 'emerging': {
      const c = incs.filter((i) => UNESCALATED.includes(i.status) && (!plan.small || i.observed_count <= 12)).sort((a, b) => Number(b.is_signal) - Number(a.is_signal) || b.anomaly_score - a.anomaly_score || b.priority_score - a.priority_score || a.store_code.localeCompare(b.store_code) || a.category.localeCompare(b.category)).slice(0, plan.topN);
      return c.length ? out(c.map((i) => incidentFinding(i, d)), 'Shown: active incidents not yet escalated, ordered by signal status and anomaly score.') : none(`No active, unescalated incidents match${where}.`);
    }
    case 'prioritize': case 'recommend': case 'overview': case 'explain_incident': {
      const byId = plan.incidentId ? d.incidents.filter((i) => i.id === plan.incidentId) : null;
      if (plan.incidentId && !byId?.length) return none('That incident was not found, or you do not have access to it.');
      const c = byId ?? rank(incs.filter((i) => ACTIVE.includes(i.status))).slice(0, plan.topN);
      if (!c.length) return none(`No active incidents match${where}.`);
      const findings = c.map((i) => {
        const f = incidentFinding(i, d);
        if (plan.intent === 'recommend' && d.closedLoop?.status === 'ready') {
          const recs = d.closedLoop.data.recommendationsByIncident[i.id] ?? [];
          if (recs.length) {
            const proven = recs.filter((r) => r.verified_count >= 2);
            const learningText = proven.length
              ? `Past verified interventions: ${proven
                  .slice(0, 2)
                  .map((r) => `${r.title} (${r.non_recurrence_count}/${r.verified_count} non-recurring)`)
                  .join('; ')}.`
              : 'Not enough verified historical outcomes to estimate effectiveness.';
            f.facts.push({ text: learningText, refs: [incRef(i.id)] });
          }
        }
        return f;
      });
      return out(findings, 'Ordered by the stored priority score.');
    }
    case 'cross_channel': {
      const groups = new Map<string, Set<string>>(); d.links.filter((l) => l.relation !== 'duplicate').forEach((l) => { const s = groups.get(l.incident_id) ?? new Set(); s.add(l.fb.channel); groups.set(l.incident_id, s); });
      const scoped = incs.filter((i) => groups.has(i.id));
      if (!scoped.length) return none(`No incidents with linked reports match${where}.`);
      const kind = (i: IncidentRow) => { const g = groups.get(i.id)!; const cu = [...g].some((c) => CUSTOMER.has(c)), st = g.has('staff_note'); return cu && st ? 'both' : cu ? 'customers' : 'staff'; };
      const both = scoped.filter((i) => kind(i) === 'both'), cu = scoped.filter((i) => kind(i) === 'customers'), st = scoped.filter((i) => kind(i) === 'staff');
      const rows = d.links.filter((l) => both.some((i) => i.id === l.incident_id)).map((l) => ({ id: l.fb.id, channel: l.fb.channel, ts: l.fb.ts, duplicate: l.relation === 'duplicate' }));
      const ev = evidence(rows, both.map((i) => i.store_code), both.map((i) => i.region), scoped.map((i) => i.id));
      const refs = [...scoped.slice(0, 30).map((i) => incRef(i.id)), ...ev.feedbackIds.slice(0, 20).map(fbRef)];
      const agg: Finding = { id: fid(), kind: 'cross_channel', title: 'Customers and staff reporting the same issue', facts: [
        { text: `Of ${plural(scoped.length, 'incident')} with linked reports${where}, ${both.length} were reported by both customer channels and staff notes, ${cu.length} by customers only and ${st.length} by staff only.`, refs },
        ...(both.length ? [{ text: `Reported by both: ${both.slice(0, 5).map((i) => `${i.store_code} ${label(i.category)}`).join('; ')}.`, refs: both.slice(0, 30).map((i) => incRef(i.id)) }] : []) ],
        patterns: both.length ? [{ text: `In ${plural(both.length, 'incident')}, customers and staff independently reported the same issue, which strengthens corroboration.`, refs }] : [],
        hypotheses: [], evidence: ev, timeline: [], confidence: confidenceFor(ev.independent, Object.keys(ev.byChannel).length), nextStep: both.length ? 'Start with the incidents reported by both groups: they have the strongest corroboration.' : null,
        interpretation: { text: both.length ? 'Staff and customers describing the same problem separately is strong evidence that it is real and operationally visible.' : 'No incident in scope is corroborated by both customers and staff.', source: 'rules' } };
      return out([agg, ...rank(both).slice(0, 2).map((i) => incidentFinding(i, d))]);
    }
    case 'multi_region': {
      if (!plan.category) return none('Name the issue (for example payment failures or refrigeration) so Scout can check which regions it affects.');
      const rows = toRows(w1), byRegion = new Map<string, { n: number; stores: Set<string> }>();
      rows.filter((r) => !r.duplicate).forEach((r) => { const g = byRegion.get(r.region) ?? { n: 0, stores: new Set() }; g.n++; g.stores.add(r.store); byRegion.set(r.region, g); });
      if (!byRegion.size) return none(`No ${label(plan.category)} reports in the last ${plan.days} days.`);
      const f = categoryFinding(plan.category, rows, d, plan.days, 'multi_region'); const regs = [...byRegion.entries()].sort((a, b) => b[1].n - a[1].n);
      f.facts.unshift({ text: `${label(plan.category)} reports appear in ${plural(regs.length, 'region')}: ${regs.map(([r, g]) => `${r} (${g.n} across ${plural(g.stores.size, 'store')})`).join('; ')}.`, refs: f.evidence.feedbackIds.map(fbRef) });
      f.patterns.unshift({ text: regs.length >= 2 ? `The issue is not confined to one region: ${regs.length} regions report it.` : 'In this window the issue is confined to one region.', refs: f.evidence.feedbackIds.map(fbRef) });
      if (d.closedLoop?.status === 'ready' && f.evidence.incidentIds.length) {
        const match = d.closedLoop.data.advisories.find((a) => a.category === plan.category);
        if (match) {
          const scopeText = match.out_of_scope_peer_count > 0 ? ` (+${match.out_of_scope_peer_count} additional out-of-scope peer store(s))` : '';
          f.facts.push({
            text: `Cross-store pattern (${match.confidence} confidence): ${match.visible_store_count} authorized store(s) share clues${scopeText}. ${match.possible_shared_causes[0] ?? ''}`.trim(),
            refs: f.evidence.incidentIds.slice(0, 15).map(incRef),
          });
        }
      }
      return out([f]);
    }
    case 'effectiveness': {
      if (!d.closedLoop || d.closedLoop.status !== 'ready') {
        return none(d.closedLoop?.reason ?? 'Closed-Loop post-resolution effectiveness data is disabled or unavailable on this database yet.');
      }
      const effMap = d.closedLoop.data.effectivenessByIncident;
      const evaluated = rank(incs.filter((i) => !!effMap[i.id])).slice(0, plan.topN);
      if (!evaluated.length) return none(`No post-resolution effectiveness evaluations match${where}.`);
      const fs = evaluated.map((i) => {
        const f = incidentFinding(i, d);
        f.kind = 'effectiveness';
        const eff = effMap[i.id];
        f.facts.push({
          text: `${eff.window_days}-day check: ${eff.summary}`,
          refs: [incRef(i.id)],
        });
        return f;
      });
      return out(fs, 'Follow-up comparisons are observational only and do not establish causal proof.');
    }
    case 'recurrence': {
      if (!d.closedLoop || d.closedLoop.status !== 'ready') {
        return none(d.closedLoop?.reason ?? 'Closed-Loop recurrence tracking is disabled or unavailable on this database yet.');
      }
      const recMap = d.closedLoop.data.recurrencesByIncident;
      const recurring = rank(incs.filter((i) => (recMap[i.id]?.length ?? 0) > 0)).slice(0, plan.topN);
      if (!recurring.length) return none(`No candidate or confirmed recurrence links match${where}.`);
      const fs = recurring.map((i) => {
        const f = incidentFinding(i, d);
        f.kind = 'recurrence';
        for (const rl of (recMap[i.id] ?? []).slice(0, 2)) {
          const priorStep = rl.prior_intervention ? ` Prior fix: ${rl.prior_intervention}.` : '';
          const nextStep = rl.recommended_next_action ? ` Suggested next step: ${rl.recommended_next_action}.` : '';
          f.facts.push({
            text: `Recurrence candidate (${rl.review_status}, ${Math.round(rl.score * 100)}% match, ${rl.days_since_resolution}d after prior resolution): ${rl.explanation}${priorStep}${nextStep}`,
            refs: [incRef(i.id)],
          });
        }
        return f;
      });
      return out(fs, 'Recurrence links remain candidates until confirmed by an authorized manager.');
    }
    case 'compare': case 'trend': {
      const a = toRows(w1), b = toRows(w0);
      if (!a.length && !b.length) return none(`No feedback in either window${where}.`);
      const cats = [...new Set([...a, ...b].map((r) => r.category).filter((c) => c !== 'other'))];
      const n = (rs: typeof a, c: string) => rs.filter((r) => r.category === c && !r.duplicate).length;
      const deltas = cats.map((c) => ({ c, n1: n(a, c), n0: n(b, c), d: n(a, c) - n(b, c) })).filter((x) => (plan.intent === 'trend' ? x.d > 0 : x.d !== 0)).sort((x, y) => (plan.intent === 'trend' ? y.d - x.d : Math.abs(y.d) - Math.abs(x.d))).slice(0, plan.topN);
      if (!deltas.length) return none(`No category changed between the last ${plan.days} days and the ${plan.days} days before${where}.`);
      const fs = deltas.map((x) => { const f = categoryFinding(x.c, a.filter((r) => r.category === x.c), d, plan.days, plan.intent === 'trend' ? 'trend' : 'comparison', { c0: x.n0 });
        if (!f.evidence.feedbackIds.length) { const old = evidence(b.filter((r) => r.category === x.c), b.map((r) => r.store), b.map((r) => r.region), []); f.facts.unshift({ text: `${label(x.c)}: 0 independent reports in the last ${plan.days} days versus ${x.n0} in the ${plan.days} days before (${x.d}).`, refs: old.feedbackIds.slice(0, 20).map(fbRef).concat([]) }); }
        else f.facts.unshift({ text: `Change: ${x.n1} vs ${x.n0} (${x.d > 0 ? '+' : ''}${x.d}) between the previous and the latest ${plan.days}-day window.`, refs: f.evidence.feedbackIds.map(fbRef) });
        return f; });
      return out(fs.filter((f) => f.facts.length), `Windows: last ${plan.days} days vs the ${plan.days} days before.`);
    }
    default: { // regional, store
      const rows = toRows(w1); if (!rows.length) return none(`No feedback in the last ${plan.days} days${where}.`);
      const cats = plan.category ? [plan.category] : [...new Set(rows.map((r) => r.category).filter((c) => c !== 'other'))].sort((x, y) => rows.filter((r) => r.category === y && !r.duplicate).length - rows.filter((r) => r.category === x && !r.duplicate).length).slice(0, plan.topN);
      return out(cats.map((c) => categoryFinding(c, rows.filter((r) => r.category === c), d, plan.days, 'category')).filter((f) => f.facts.length));
    }
  }
}
