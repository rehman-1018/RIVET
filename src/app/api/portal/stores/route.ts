import { NextResponse } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { supabaseConfigured } from '@/lib/env';

export async function GET() {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }
  const sb = await serverClient();
  const { data, error } = await sb.rpc('list_portal_stores');
  if (error) {
    return NextResponse.json(
      {
        ok: false,
        error:
          /could not find the function|does not exist/i.test(error.message)
            ? 'Customer portal database function is not initialized yet. Apply migration 20261211000001_stage2_portal_auth_outbox_jobs.sql.'
            : 'Unable to load store directory right now.',
      },
      { status: 500 },
    );
  }
  const stores = (data ?? []) as { id: string; store_code: string; store_name: string; region: string; city: string }[];
  const cities = [...new Set(stores.map((s) => s.city))].sort();
  return NextResponse.json({ ok: true, cities, stores });
}
