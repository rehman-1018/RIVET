# Priority rules

Source of truth: `src/lib/priority.ts` (pure, deterministic, no model calls). Every incident stores the decision (`priority_rule`, `priority_reason`, `priority_decision` factors) and the original assessment (`system_priority`) so a manager override never erases it.

## Concepts that are kept apart
| Concept | Answers | Where it is decided |
|---|---|---|
| Category | what the feedback is about | classifier (rules engine; ML model is advisory) |
| Severity | how bad the issue is (low/medium/high/critical) | `assessSeverity` per report, refined per incident in `decidePriority` |
| Priority | how fast to act: **P1 Urgent, P2 High, P3 Normal, P4 Low** | `decidePriority` |
| Actionability | is there anything to do (actionable / informational / unclear) | pipeline; non-actionable is P4 and never an operational incident |
| Confidence | how sure the classification/grouping is — never shown as severity or probability | pipeline |
| Anomaly score | how unusual the volume is versus the store's own baseline | `detectSignal` |

## Rules, in order (first match decides; reasons quote the real counts)
1. **Informational / unclear** → P4 (unclear is flagged for human review).
2. **Safety hazard** (fire, smoke, injury, food poisoning, weapon, collapse… and *not negated within the three preceding words*, so "no injuries" does not count) → **P1, severity critical**. Cannot be lowered by confidence or AI.
3. **Refrigeration**: corroborated (≥ 2 channels **or** ≥ 3 reports) → severity critical → **P1**; a single report → severity high → P2.
4. **Scale / duration** lifts severity one step, never above *high*, never to critical: ≥ 8 reports on ≥ 2 channels, or ≥ 5 reports spanning ≥ 48 h.
5. **Severity → priority**: critical P1, high P2, medium P3, low P4.
6. **Multi-store spread**: ≥ 3 stores with the same category active at the same time raises one level (not for low severity; P1 is reachable only from high).
7. **Corroborated signal**: an anomaly (vs the store's baseline) on ≥ 2 channels lifts **Normal → High only**. Anomaly and scale are never double-counted into P1.
8. **Low classifier confidence (< 40 %)** caps non-critical priority at P3 and asks for human review. Safety and critical impact are never capped.

## Human override
Managers/admins can change priority with a reason (≥ 5 characters). The function `set_incident_priority` records previous, new, reason, user and time as an immutable audit event, keeps `system_priority`, flags `priority_overridden`, and raises an emergency alert if the new priority is P1. Re-ingesting data can only *escalate* the system assessment and never touches a human override.

## Known limitations
- Severity text signals are keyword-based per report (word-boundary, negation-aware); they are inputs to the decision, not the decision. Hinglish/transliterated safety terms are only partly covered.
- Rule thresholds (3 reports, 2 channels, 8 reports, 48 h, 3 stores, 40 %) are reasoned defaults, not tuned on real operational outcomes.
- The ranking score (`priority_score`, 0–100) is retained only to order queues.
