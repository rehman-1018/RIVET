import { NextResponse, type NextRequest } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { authorize, can } from '@/lib/permissions';
import { executeWorkloadBatch, scopeWorkloadCandidates, WorkloadSchemas, type ScopedStoreRef } from '@/lib/workload';

export async function GET() {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok || !can(auth.user.role, 'manage')) {
    return NextResponse.json({ ok: false, error: 'Only Admin and Manager accounts can view AI workload distribution.' }, { status: 403 });
  }

  if (auth.user.role === 'manager') {
    const { data: storesData, error: storesErr } = await sb.from('stores').select('id,store_code,store_name,region');
    if (storesErr) {
      return NextResponse.json({ ok: false, error: 'Could not verify manager workload scope.' }, { status: 403 });
    }
    const scopeCheck = scopeWorkloadCandidates([], auth.user, (storesData ?? []) as ScopedStoreRef[]);
    if (!scopeCheck.ok) {
      return NextResponse.json({ ok: false, error: scopeCheck.error }, { status: 403 });
    }
  }

  const [recsRes, batchesRes, cfgRes] = await Promise.all([
    sb
      .from('workload_recommendations')
      .select('id,batch_id,target_type,incident_id,action_id,recommended_user_id,status,score,reason,explanation,alternatives,error_message,created_at')
      .order('created_at', { ascending: false })
      .limit(50),
    sb.from('workload_batches').select('*').order('created_at', { ascending: false }).limit(15),
    sb.from('workload_config').select('*').eq('key', 'default').maybeSingle(),
  ]);

  if (recsRes.error || batchesRes.error || cfgRes.error) {
    return NextResponse.json({ ok: false, error: 'Unable to load workload distribution data.' }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    config: cfgRes.data ?? null,
    recommendations: recsRes.data ?? [],
    batches: batchesRes.data ?? [],
  });
}

export async function POST(req: NextRequest) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'manage');
  if (!auth.ok || !can(auth.user.role, 'manage')) {
    return NextResponse.json({ ok: false, error: 'Only Admin and Manager accounts can run workload distribution.' }, { status: 403 });
  }

  if (auth.user.role === 'manager') {
    const { data: storesData, error: storesErr } = await sb.from('stores').select('id,store_code,store_name,region');
    if (storesErr) {
      return NextResponse.json({ ok: false, error: 'Could not verify manager workload scope.' }, { status: 403 });
    }
    const scopeCheck = scopeWorkloadCandidates([], auth.user, (storesData ?? []) as ScopedStoreRef[]);
    if (!scopeCheck.ok) {
      return NextResponse.json({ ok: false, error: scopeCheck.error }, { status: 403 });
    }
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = WorkloadSchemas.runBatch.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ ok: false, error: parsed.error.issues.map((i) => i.message).join('; ') }, { status: 400 });
  }

  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Server service-role credentials are missing.' }, { status: 503 });
  }

  try {
    const result = await executeWorkloadBatch(sb, admin, auth.user.id, parsed.data);
    return NextResponse.json({ ok: true, result });
  } catch (e) {
    const msg = (e as Error).message;
    const isPermOrScope = /scope|only active approved admin|only admin and manager|verify actor/i.test(msg);
    return NextResponse.json(
      { ok: false, error: isPermOrScope ? msg : 'Workload batch execution failed.' },
      { status: isPermOrScope ? 403 : 500 },
    );
  }
}
