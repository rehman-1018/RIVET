import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { authorize, validateRequestedScope } from '@/lib/permissions';
import { loadStores } from '@/lib/dashboard';
import { runInventoryExpiryMonitor, seedDemoInventoryForCompany } from '@/lib/inventory';
import { executeInventoryBatchActionOp, registerInventoryBatchOp } from '@/lib/inventory-actions';

function hydrateInventoryBatches(
  rawBatches: any[],
  stores: { id?: string; store_code: string; store_name: string; region: string }[],
  suppliers: any[],
) {
  const storeById = new Map(stores.filter((s) => s.id).map((s) => [s.id!, s]));
  const supById = new Map(suppliers.map((sup) => [sup.id, sup]));
  return rawBatches.map((b) => ({
    ...b,
    stores: storeById.get(b.store_id) ?? null,
    suppliers: supById.get(b.supplier_id) ?? null,
  }));
}

export async function GET(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const user = auth.user;
  if (!user.company_id) return NextResponse.json({ ok: false, error: 'Company scope required.' }, { status: 403 });

  const url = new URL(req.url);
  const storeCode = url.searchParams.get('store') || undefined;
  const stores = await loadStores(sb).catch(() => []);
  const scope = validateRequestedScope(user, storeCode, undefined, stores);
  if (!scope.ok) return NextResponse.json({ ok: false, error: 'Store outside authorized scope.' }, { status: 403 });

  const selectedStore = storeCode ? stores.find((s) => s.store_code === storeCode) : null;
  let bq = sb
    .from('inventory_batches')
    .select('*')
    .order('expiry_date', { ascending: true })
    .limit(200);
  if (selectedStore?.id) bq = bq.eq('store_id', selectedStore.id);

  let nq = sb
    .from('inventory_notifications')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);
  if (selectedStore?.id) nq = nq.eq('store_id', selectedStore.id);

  const [{ data: rawBatches, error: bErr }, { data: notifications, error: nErr }, { data: suppliers, error: sErr }, { data: audit }] = await Promise.all([
    bq,
    nq,
    sb.from('suppliers').select('*').order('name', { ascending: true }).limit(200),
    sb.from('inventory_audit_log').select('*').order('created_at', { ascending: false }).limit(50),
  ]);

  if (bErr) return NextResponse.json({ ok: false, error: bErr.message }, { status: 400 });
  if (nErr) return NextResponse.json({ ok: false, error: nErr.message }, { status: 400 });
  if (sErr) return NextResponse.json({ ok: false, error: sErr.message }, { status: 400 });
  const supList = suppliers ?? [];
  return NextResponse.json({
    ok: true,
    batches: hydrateInventoryBatches(rawBatches ?? [], stores, supList),
    notifications: notifications ?? [],
    suppliers: supList,
    audit: audit ?? [],
  });
}

export async function POST(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  const user = auth.user;

  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const admin = adminClient();
  if (body.mode === 'monitor') {
    if (!['admin', 'manager'].includes(user.role) || !user.company_id) {
      return NextResponse.json({ ok: false, error: 'Manager or Admin access required.' }, { status: 403 });
    }
    try {
      const summary = await runInventoryExpiryMonitor(admin, {
        companyId: user.company_id,
        storeId: user.store_id ?? null,
      });
      return NextResponse.json({ ok: true, summary });
    } catch (e) {
      return NextResponse.json(
        { ok: false, error: e instanceof Error ? e.message : 'Inventory expiry monitor failed.' },
        { status: 400 },
      );
    }
  }

  if (body.mode === 'seed_demo') {
    if (!['admin', 'manager'].includes(user.role) || !user.company_id) {
      return NextResponse.json({ ok: false, error: 'Manager or Admin access required.' }, { status: 403 });
    }
    try {
      const allStores = await loadStores(sb).catch(() => []);
      const stores = allStores
        .filter((s) => Boolean(s.id))
        .map((s) => ({ id: s.id!, store_code: s.store_code, store_name: s.store_name }));
      const seeded = await seedDemoInventoryForCompany(admin, {
        companyId: user.company_id,
        stores,
        actorId: user.id,
      });
      const [{ data: rawBatches, error: bErr }, { data: notifications }, { data: suppliers }] = await Promise.all([
        sb.from('inventory_batches').select('*').order('expiry_date', { ascending: true }).limit(200),
        sb.from('inventory_notifications').select('*').order('created_at', { ascending: false }).limit(100),
        sb.from('suppliers').select('*').order('name', { ascending: true }).limit(200),
      ]);
      if (bErr) {
        return NextResponse.json({ ok: false, error: `Demo batches persisted, but readback failed: ${bErr.message}` }, { status: 400 });
      }
      const supList = suppliers ?? [];
      return NextResponse.json({
        ok: true,
        seeded,
        batches: hydrateInventoryBatches(rawBatches ?? [], allStores, supList),
        notifications: notifications ?? [],
        suppliers: supList,
      });
    } catch (e) {
      return NextResponse.json(
        { ok: false, error: e instanceof Error ? e.message : 'Failed to load demo inventory stock.' },
        { status: 400 },
      );
    }
  }

  const res = await registerInventoryBatchOp(admin, user, body);
  return NextResponse.json(res.ok ? { ok: true, batch: res.data } : { ok: false, error: res.error }, { status: res.status });
}

export async function PATCH(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) return NextResponse.json({ ok: false, error: auth.error }, { status: 401 });
  let body: unknown = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }
  const res = await executeInventoryBatchActionOp(adminClient(), auth.user, body);
  return NextResponse.json(res.ok ? { ok: true, batch: res.data } : { ok: false, error: res.error }, { status: res.status });
}
