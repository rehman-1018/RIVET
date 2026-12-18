import type { SupabaseClient } from '@supabase/supabase-js';
import { planQuestion } from './plan';
import { fetchScoutData, loadScoutStores, type ScoutData } from './data';
import { analyze } from './analyze';
import { validateAnswer } from './validate';
import { narrate, type LlmProvider } from './provider';
import type { Answer } from './types';

/** Pure core: plan → analyze → (optional validated narration) → citation validation. Used by tests with in-memory data. */
export async function buildAnswer(question: string, d: ScoutData, opts: { provider?: LlmProvider | null; plan?: ReturnType<typeof planQuestion> } = {}): Promise<Answer> {
  const planned = opts.plan ?? planQuestion(question, d.stores);
  if (!planned.ok) throw new Error(planned.error);
  const { plan } = planned;
  const a = analyze(plan, d, question); const notices: string[] = []; let mode: Answer['mode'] = 'rules';
  if (d.truncated) notices.push('Retrieved feedback hit the safety cap, so counts may be incomplete.');
  let summaryText = a.summary;
  if (opts.provider && plan.intent === 'rivet_qa') {
    try {
      const statsPacket = {
        question: question.slice(0, 300),
        stores: d.stores.length,
        activeIncidents: d.incidents.filter((i) => ['new', 'acknowledged', 'investigating', 'escalated'].includes(i.status)).length,
        resolvedIncidents: d.incidents.filter((i) => i.status === 'resolved').length,
        criticalIncidents: d.incidents.filter((i) => i.severity === 'critical' && i.status !== 'resolved').length,
        feedbackInScope: d.feedback.length,
        capabilities: [
          'Multi-channel ML Classification (33 R5 taxonomy types across Online Reviews, In-App Feedback, Staff Notes, Call Transcripts)',
          'Storm-to-Story Consensus (sliding-window incident consolidation)',
          'Ghost Twin Virtual Quarantine (pre-action batch risk simulation)',
          'Proof-of-Fix Evidence Gate (AI photo relevance + byte-signature uniqueness + manager verification)',
          'OTP-free Customer Portal & RVT-XXXX-XXXX Unique ID Tracking + Two-way Messaging',
          'AI Workload Auto-Routing, Inventory & Expiry Management, Supplier Management, 3D India Geo Map & Brief Priority Exports',
        ],
      };
      const aiReply = await opts.provider.complete(
        'You are RIVET AI Assistant (like ChatGPT/Gemini for Retail Operations). Answer the user question clearly in 2-4 concise sentences using ONLY the supplied RIVET capabilities and aggregate stats JSON. Never invent store names, metrics, URLs, or credentials.',
        JSON.stringify(statsPacket),
      );
      const clean = aiReply.replace(/[\u0000-\u001f]/g, ' ').trim();
      if (clean && clean.length <= 1150 && !/https?:\/\/|www\.|</i.test(clean)) {
        summaryText = clean;
        mode = 'ai-assisted';
      }
    } catch {
      /* gracefully preserve deterministic RIVET Q&A summary */
    }
  }
  if (opts.provider && a.findings.length) {
    try {
      const { accepted, rejected } = await narrate(opts.provider, a.findings);
      for (const f of a.findings) { const n = accepted.get(f.id); if (n) { f.interpretation = { text: n.interpretation, source: 'ai' }; n.hypotheses.forEach((h) => f.hypotheses.push({ text: h, basis: 'Written by the AI provider as a hypothesis; not confirmed by any record.' })); f.hypotheses = f.hypotheses.slice(0, 4); } }
      if (accepted.size) mode = 'ai-assisted';
      if (rejected.length) notices.push(`${rejected.length} AI-written passage(s) were rejected because they were not grounded in the retrieved evidence; rules-based text is shown instead.`);
    } catch (e) { notices.push('The AI provider was unavailable, so this answer uses the evidence-based rules engine.'); }
  }
  const draft: Answer = { intent: plan.intent, plan, summary: summaryText, findings: a.findings, insufficient: a.insufficient, mode, notices, truncated: d.truncated, generatedAt: d.now };
  const { answer, removed } = validateAnswer(draft, d);
  if (removed.length) answer.notices.push(`${removed.length} finding(s) were withheld because their citations could not be verified.`);
  return answer;
}
export async function investigate(sb: SupabaseClient, question: string, opts: { provider?: LlmProvider | null; now?: Date } = {}): Promise<{ answer: Answer; data: ScoutData }> {
  const stores = await loadScoutStores(sb);
  const planned = planQuestion(question, stores); if (!planned.ok) throw new Error(planned.error);
  const data = planned.plan.intent === 'unsupported'
    ? { now: (opts.now ?? new Date()).toISOString(), stores, scopeCodes: null, incidents: [], feedback: [], links: [], events: [], actions: [], truncated: false } satisfies ScoutData   // nothing to retrieve
    : await fetchScoutData(sb, planned.plan, stores, opts.now);
  return { answer: await buildAnswer(question, data, { provider: opts.provider, plan: planned }), data };
}
