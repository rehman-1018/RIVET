import { NextResponse, type NextRequest } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { authorizeAdmin } from '@/lib/permissions';
import { supabaseConfigured } from '@/lib/env';
import { processEmailOutbox } from '@/lib/email-outbox';
import { processSmsOutbox, syncMissedResolutionSms } from '@/lib/sms-outbox';
import { processWorkloadQueue } from '@/lib/workload-auto';
import { retryPendingCustomerSubmissions } from '@/lib/portal-feedback';
import { runClosedLoopWorkerTick } from '@/lib/closed-loop/service';
import { runInventoryExpiryMonitor } from '@/lib/inventory';
import { syncOverdueNotifications, type Rpc } from '@/lib/ops';

function validWorkerSecret(req: NextRequest): boolean {
  const configured = process.env.WORKER_SECRET?.trim();
  if (!configured) return false;
  const header =
    req.headers.get('x-worker-secret') ||
    req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
    '';
  if (!header) return false;
  const a = Buffer.from(header, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }

  let adminSessionRpc: Rpc | null = null;
  if (!validWorkerSecret(req)) {
    const sb = await serverClient();
    const auth = await authorizeAdmin(sb);
    if (!auth.ok) {
      return NextResponse.json({ ok: false, error: 'Unauthorized worker trigger.' }, { status: 403 });
    }
    adminSessionRpc = sb as unknown as Rpc;
  }

  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Server service-role credentials are missing.' }, { status: 503 });
  }

  try {
    await syncMissedResolutionSms(admin, 25);
    const [overdue, submissions, workload, outbox, smsOutbox, closedLoop, inventoryExpiry] = await Promise.all([
      syncOverdueNotifications(admin, adminSessionRpc),
      retryPendingCustomerSubmissions(admin, 15),
      processWorkloadQueue(admin, { limit: 25 }),
      processEmailOutbox(admin, { limit: 25 }),
      processSmsOutbox(admin, { limit: 25 }),
      runClosedLoopWorkerTick(admin),
      (async () => {
        try {
          const { data: comps } = await admin.from('companies').select('id').limit(25);
          let evaluated = 0;
          let notificationsCreated = 0;
          for (const c of (comps ?? []) as { id: string }[]) {
            const res = await runInventoryExpiryMonitor(admin, { companyId: c.id });
            evaluated += res.evaluated;
            notificationsCreated += res.notificationsCreated;
          }
          return { evaluated, notificationsCreated };
        } catch {
          return { evaluated: 0, notificationsCreated: 0 };
        }
      })(),
    ]);

    return NextResponse.json({ ok: true, overdue, submissions, workload, outbox, smsOutbox, closedLoop, inventoryExpiry });
  } catch {
    return NextResponse.json({ ok: false, error: 'Background worker execution failed.' }, { status: 500 });
  }
}
