import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { authorize, can } from '@/lib/permissions';
import {
  analyzeIssueImage,
  validateTriageImage,
  type ExistingStoreIncidentRef,
} from '@/lib/vision/triage';

export async function POST(req: Request) {
  const sb = await serverClient();
  const auth = await authorize(sb, 'operate');
  if (!auth.ok) {
    return NextResponse.json(
      { ok: false, error: auth.error },
      { status: /not signed in|sign in/i.test(auth.error) ? 401 : 403 },
    );
  }

  let fd: FormData;
  try {
    fd = await req.formData();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid multipart upload request.' }, { status: 400 });
  }

  const file = fd.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: 'Attach a JPG, PNG, or WebP photo to analyze.' }, { status: 400 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  const check = validateTriageImage({ name: file.name, size: file.size, bytes });
  if (!check.ok || !check.mime || !check.fileName) {
    return NextResponse.json({ ok: false, error: check.error ?? 'Invalid image upload.' }, { status: 400 });
  }

  const storeInput = typeof fd.get('storeId') === 'string' ? (fd.get('storeId') as string).trim() : '';
  const notes = typeof fd.get('notes') === 'string' ? (fd.get('notes') as string).slice(0, 1000) : '';

  const [storesRes, usersRes, cfgRes] = await Promise.all([
    sb.from('stores').select('id,store_code,store_name,region').order('store_code'),
    sb.rpc('list_assignable_users'),
    sb.from('workload_config').select('mode,auto_assign_critical').eq('key', 'default').maybeSingle(),
  ]);

  const stores = (storesRes.data ?? []) as { id: string; store_code: string; store_name: string; region: string }[];
  const selectedStore =
    stores.find((s) => s.id === storeInput || s.store_code === storeInput) ?? stores[0] ?? null;

  let existingIncidents: ExistingStoreIncidentRef[] = [];
  if (selectedStore) {
    const { data: incRows } = await sb
      .from('incidents')
      .select('id,title,category,status,priority,first_detected_at,resolved_at')
      .eq('store_id', selectedStore.id)
      .order('last_observed_at', { ascending: false })
      .limit(40);
    existingIncidents = (incRows ?? []) as ExistingStoreIncidentRef[];
  }

  const mode = (cfgRes.data as { mode?: string } | null)?.mode ?? 'manual';
  const analysis = await analyzeIssueImage({
    bytes,
    mime: check.mime,
    fileName: check.fileName,
    notes,
    existingIncidents,
    autoAssignLowRisk: mode === 'auto',
  });

  return NextResponse.json({
    ok: true,
    canManage: can(auth.user.role, 'manage'),
    selectedStoreId: selectedStore?.id ?? null,
    stores,
    assignableUsers: (usersRes.data ?? []) as { id: string; name: string; role: string }[],
    analysis,
  });
}
