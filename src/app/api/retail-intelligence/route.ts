import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { supabaseConfigured } from '@/lib/env';
import { currentProfile, validateRequestedScope } from '@/lib/permissions';
import { loadStores } from '@/lib/dashboard';
import {
  advanceAutopilotTaskAndOutcome,
  approveOrRejectRetailSignal,
  loadRetailIntelligenceSnapshot,
  runRetailSignalPipeline,
  seedRetailExpansionDemoScenario,
} from '@/lib/retail/service';

const RetailActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('run_pipeline'), storeId: z.guid().optional() }),
  z.object({ action: z.literal('seed_demo'), storeId: z.guid().optional() }),
  z.object({
    action: z.literal('approve_signal'),
    signalId: z.guid(),
    markdownDiscountPct: z.coerce.number().min(0).max(80).optional(),
  }),
  z.object({
    action: z.literal('reject_signal'),
    signalId: z.guid(),
    rejectionReason: z.string().trim().min(3, 'Enter a short rejection reason.').max(300),
  }),
  z.object({
    action: z.literal('complete_execution'),
    signalId: z.guid(),
    outcomeNotes: z.string().trim().max(400).optional(),
    unitsRecovered: z.coerce.number().min(0).optional(),
    wasteSavedValue: z.coerce.number().min(0).optional(),
  }),
  z.object({
    action: z.literal('verify_outcome'),
    signalId: z.guid(),
    outcomeNotes: z.string().trim().max(400).optional(),
    unitsRecovered: z.coerce.number().min(0).optional(),
    wasteSavedValue: z.coerce.number().min(0).optional(),
  }),
  z.object({
    action: z.literal('reject_verification'),
    signalId: z.guid(),
    outcomeNotes: z.string().trim().min(3).max(400),
  }),
]);

async function authorizeStaff() {
  if (!supabaseConfigured()) {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 }) };
  }
  const sb = await serverClient();
  const profile = await currentProfile(sb);
  if (!profile || profile.account_type !== 'staff' || profile.account_status !== 'approved' || !profile.is_active || profile.role === 'viewer') {
    return { ok: false as const, res: NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 }) };
  }
  return { ok: true as const, sb, profile };
}

export async function GET(req: NextRequest) {
  const auth = await authorizeStaff();
  if (!auth.ok) return auth.res;
  const { sb, profile } = auth;

  const url = new URL(req.url);
  const storeId = url.searchParams.get('storeId') || undefined;
  const signalType = url.searchParams.get('type') || undefined;
  const riskLevel = url.searchParams.get('risk') || undefined;

  if (storeId && profile.role !== 'admin' && profile.store_id && storeId !== profile.store_id) {
    return NextResponse.json({ ok: false, error: 'Forbidden: cross-store request.' }, { status: 403 });
  }

  try {
    const snapshot = await loadRetailIntelligenceSnapshot(sb, {
      companyId: profile.company_id,
      storeId: profile.role !== 'admin' && profile.store_id ? profile.store_id : storeId,
      signalType,
      riskLevel,
    });
    return NextResponse.json({ ok: true, ...snapshot });
  } catch (err) {
    return NextResponse.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const auth = await authorizeStaff();
  if (!auth.ok) return auth.res;
  const { sb, profile } = auth;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = RetailActionSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid retail intelligence action.' },
      { status: 400 },
    );
  }
  const d = parsed.data;
  const actor = {
    id: profile.id,
    name: profile.name,
    role: profile.role,
    company_id: profile.company_id,
    store_id: profile.store_id,
  };

  if ((d.action === 'run_pipeline' || d.action === 'seed_demo') && d.storeId) {
    const stores = await loadStores(sb).catch(() => []);
    const target = stores.find((s) => s.id === d.storeId);
    const scope = validateRequestedScope(
      {
        id: profile.id,
        name: profile.name,
        role: profile.role,
        company_id: profile.company_id,
        scope_region: profile.scope_region,
        store_id: profile.store_id,
      },
      target?.store_code,
      undefined,
      stores,
    );
    if (!target || !scope.ok) {
      return NextResponse.json({ ok: false, error: 'Forbidden: outside authorized store scope.' }, { status: 403 });
    }
  }

  if (d.action === 'run_pipeline') {
    const res = await runRetailSignalPipeline(sb, actor, { storeId: d.storeId });
    return NextResponse.json(res, { status: res.ok ? 200 : res.schemaPending ? 503 : 400 });
  }
  if (d.action === 'seed_demo') {
    if (profile.role !== 'admin' && profile.role !== 'manager') {
      return NextResponse.json({ ok: false, error: 'Only Company Admins or Store Managers may load the demo scenario.' }, { status: 403 });
    }
    const res = await seedRetailExpansionDemoScenario(sb, actor, { storeId: d.storeId });
    return NextResponse.json(res, { status: res.ok ? 200 : 400 });
  }
  if (d.action === 'approve_signal' || d.action === 'reject_signal') {
    const res = await approveOrRejectRetailSignal(sb, actor, {
      signalId: d.signalId,
      decision: d.action === 'approve_signal' ? 'approve' : 'reject',
      rejectionReason: d.action === 'reject_signal' ? d.rejectionReason : undefined,
      markdownDiscountPct: d.action === 'approve_signal' ? d.markdownDiscountPct : undefined,
    });
    return NextResponse.json(res, { status: res.ok ? 200 : 403 });
  }

  const outRes = await advanceAutopilotTaskAndOutcome(sb, actor, {
    signalId: d.signalId,
    step: d.action,
    outcomeNotes: d.outcomeNotes,
    unitsRecovered: 'unitsRecovered' in d ? d.unitsRecovered : undefined,
    wasteSavedValue: 'wasteSavedValue' in d ? d.wasteSavedValue : undefined,
  });
  return NextResponse.json(outRes, { status: outRes.ok ? 200 : 403 });
}
