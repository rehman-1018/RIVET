/**
 * RIVET priority decision engine. One place, deterministic, no model calls.
 *
 * Concepts kept separate (they answer different questions):
 *   category      what the feedback is about          (classifier)
 *   severity      how bad the underlying issue is     (this file: assessImpact)
 *   priority      how urgently the organisation acts  (this file: decidePriority)  P1 urgent .. P4 low
 *   actionability whether anything can be done        (pipeline.actionability)
 *   confidence    how sure the classifier is          (never shown as severity)
 *   anomaly score how unusual the volume is           (engine.detectSignal)
 *
 * AI never feeds this function; it cannot override a safety rule.
 */
import type { Category, Severity } from '@/engine';
import { normalize } from '@/engine';

export const PRIORITIES = ['P1', 'P2', 'P3', 'P4'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { P1: 'Urgent', P2: 'High', P3: 'Normal', P4: 'Low' };
const SEV_ORDER: Severity[] = ['low', 'medium', 'high', 'critical'];
const bumpSev = (s: Severity, to: Severity): Severity => (SEV_ORDER.indexOf(to) > SEV_ORDER.indexOf(s) ? to : s);

/* ---- safety detection (negation aware, word-boundary based) ---- */
const SAFETY = /\b(fire|smoke|short circuit|sparking|electric shock|electrocut\w*|injur\w*|hurt|bleed\w*|collapse\w*|slipped|fell down|fell on|food poison\w*|vomit\w*|stampede|knife|weapon|assault\w*|threaten\w*|gas leak|ceiling fell)\b/g;
const NEGATORS = new Set(['no', 'not', 'never', 'without', 'nobody', 'zero', 'nahi', 'nothing', 'avoided', 'prevented']);
/** True only when a safety term appears and is not negated within the three words before it ("no injuries" is not a safety risk). */
export function safetyRisk(text: string): boolean {
  const t = normalize(text); const words = t.split(' ');
  for (const m of t.matchAll(SAFETY)) {
    const idx = t.slice(0, m.index).split(' ').length - 1;                 // word index of the match start
    const before = words.slice(Math.max(0, idx - 3), idx);
    if (!before.some((w) => NEGATORS.has(w))) return true;
  }
  return false;
}

export interface PriorityInput {
  category: Category; baseSeverity: Severity;       // strongest severity among the member feedback (text/category based)
  safety: boolean;                                   // any member report names an un-negated safety hazard
  observed: number;                                  // independent reports
  channels: number; spanHours: number;
  anomalyScore: number; isSignal: boolean;
  confidence: number;                                // classifier/grouping confidence 0..1 (NOT severity)
  storesAffected?: number;                           // distinct stores with the same category active at the same time
  actionability?: 'actionable' | 'informational' | 'unclear';
}
export interface Factor { name: string; effect: string; detail: string }
export interface PriorityDecision { priority: Priority; severity: Severity; rule: string; reason: string; factors: Factor[]; needsHumanReview: boolean }

const LEVELS: Priority[] = ['P4', 'P3', 'P2', 'P1'];
const up = (p: Priority, n = 1): Priority => LEVELS[Math.min(LEVELS.length - 1, LEVELS.indexOf(p) + n)];
const fromSeverity: Record<Severity, Priority> = { critical: 'P1', high: 'P2', medium: 'P3', low: 'P4' };

export function decidePriority(i: PriorityInput): PriorityDecision {
  const f: Factor[] = [];
  const corroborated = i.channels >= 2 || i.observed >= 3;
  let severity = i.baseSeverity;
  const done = (priority: Priority, rule: string, reason: string, review = false): PriorityDecision => ({
    priority, severity, rule, reason: `${priority} — ${PRIORITY_LABEL[priority]}: ${reason}`, factors: f, needsHumanReview: review });

  if (i.actionability && i.actionability !== 'actionable') {
    f.push({ name: 'actionability', effect: 'caps at P4', detail: `feedback is ${i.actionability}, so it is not treated as an operational incident` });
    return done('P4', 'informational', `the feedback is ${i.actionability}; no operational action is implied.`, i.actionability === 'unclear');
  }

  // 1. Safety — deterministic emergency rule, cannot be lowered by confidence or AI
  if (i.safety) {
    severity = 'critical';
    f.push({ name: 'safety', effect: 'P1', detail: 'at least one report describes a safety hazard (fire, injury, food poisoning, weapon or similar), not negated' });
    return done('P1', 'safety_risk', `a reported safety hazard at this store (${i.observed} report${i.observed === 1 ? '' : 's'}, ${i.channels} channel${i.channels === 1 ? '' : 's'}).`);
  }

  // 2. Impact refinement of severity: perishables, scale and duration (never from keywords alone)
  if (i.category === 'refrigeration') {
    if (corroborated) { severity = bumpSev(severity, 'critical'); f.push({ name: 'perishable loss', effect: 'severity critical', detail: `refrigeration problem corroborated by ${i.observed} report(s) over ${i.channels} channel(s); perishable stock is at risk` }); }
    else { severity = bumpSev(severity, 'high'); f.push({ name: 'perishable risk', effect: 'severity high', detail: 'single uncorroborated refrigeration report' }); }
  }
  if (severity !== 'critical' && ((i.observed >= 8 && i.channels >= 2) || (i.spanHours >= 48 && i.observed >= 5))) {
    const next = SEV_ORDER[Math.min(SEV_ORDER.indexOf(severity) + 1, SEV_ORDER.indexOf('high'))];
    if (next !== severity) { f.push({ name: 'scale/duration', effect: `severity ${next}`, detail: `${i.observed} reports over ${Math.round(i.spanHours)}h on ${i.channels} channel(s): persistent and repeated` }); severity = next; }
  }
  f.push({ name: 'severity', effect: fromSeverity[severity], detail: `${severity} impact for ${i.category.replace(/_/g, ' ')}` });

  // 3. Base priority from severity
  let p = fromSeverity[severity]; let rule = `severity_${severity}`;
  let why = `${severity} severity ${i.category.replace(/_/g, ' ')} issue (${i.observed} report${i.observed === 1 ? '' : 's'} on ${i.channels} channel${i.channels === 1 ? '' : 's'})`;

  // 4. Escalators
  if ((i.storesAffected ?? 1) >= 3 && severity !== 'low' && p !== 'P1') { p = up(p); rule = 'multi_store'; f.push({ name: 'multi-store', effect: 'escalate one level', detail: `${i.storesAffected} stores report the same category at the same time` }); why += ` seen at ${i.storesAffected} stores`; }
  // A corroborated signal lifts Normal to High only. P1 is reserved for safety, perishables, critical impact or multi-store spread, so scale/anomaly are never double counted into 'Urgent'.
  if (i.isSignal && i.channels >= 2 && p === 'P3' && rule !== 'multi_store') { p = up(p); rule = 'corroborated_signal'; f.push({ name: 'corroborated signal', effect: 'escalate one level', detail: `unusual for this store's baseline (anomaly ${i.anomalyScore.toFixed(1)}σ) and corroborated on ${i.channels} channels` }); why += ', unusual versus the store baseline and corroborated across channels'; }
  if (severity === 'critical') { rule = i.category === 'refrigeration' ? 'perishable_corroborated' : 'severity_critical'; why = i.category === 'refrigeration' ? `refrigeration failure threatening perishable products, corroborated by ${i.observed} report(s) on ${i.channels} channel(s)` : why; }

  // 5. Low classifier confidence caps priority at P3 and asks for a human (never applies to safety, handled above, nor to critical severity)
  let review = false;
  if (i.confidence < 0.4 && severity !== 'critical' && LEVELS.indexOf(p) > LEVELS.indexOf('P3')) { p = 'P3'; rule = 'low_confidence_cap'; review = true; f.push({ name: 'confidence', effect: 'cap at P3', detail: `classification confidence ${Math.round(i.confidence * 100)}% is low; a person should confirm` }); why += ' (capped: low classification confidence, needs human review)'; }
  return done(p, rule, `${why}.`, review);
}

/** Does moving from `from` to `to` make the situation more urgent? */
export const isEscalation = (from: Priority, to: Priority) => PRIORITIES.indexOf(to) < PRIORITIES.indexOf(from);
