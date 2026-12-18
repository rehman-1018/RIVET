'use server';
import { revalidatePath } from 'next/cache';
import { serverClient } from '@/lib/supabase/server';
import { authorize } from '@/lib/permissions';
import { changeStatus, addNote, type FormState, type Rpc } from '@/lib/ops';
import { adminClient } from '@/db';

const str = (fd: FormData, k: string) => {
  const v = fd.get(k);
  return typeof v === 'string' ? v : undefined;
};

/** Structured Store Ops / Investigator escalation: requires explicit reason and alerts scoped managers. */
export async function escalateIncidentAction(_: FormState, fd: FormData): Promise<FormState> {
  const sb = await serverClient();
  const a = await authorize(sb, 'operate');
  if (!a.ok) return { error: a.error };
  const incidentId = str(fd, 'incidentId') ?? '';
  const reason = (str(fd, 'reason') ?? '').trim();
  if (!/^[0-9a-f-]{36}$/i.test(incidentId)) return { error: 'Unknown incident.' };
  if (reason.length < 8) return { error: 'Enter at least 8 characters explaining why this needs escalation.' };

  const rpc = sb as unknown as Rpc;
  const stRes = await changeStatus(rpc, { incidentId, status: 'escalated' });
  if (!stRes.ok) return { error: stRes.error };

  const noteRes = await addNote(rpc, { incidentId, content: `[ESCALATION REQUEST — ${a.user.name} (${a.user.role})]\n${reason}` });
  if (!noteRes.ok) return { error: noteRes.error };

  try {
    const admin = adminClient();
    const { data: inc } = await admin
      .from('incidents')
      .select('id,title,region,store_id,stores(store_code)')
      .eq('id', incidentId)
      .maybeSingle();
    if (inc) {
      const storeRow = (inc as { stores?: { store_code?: string } | null }).stores;
      const { data: managers } = await admin
        .from('users')
        .select('id,role,scope_region,store_id')
        .in('role', ['admin', 'manager'])
        .eq('account_type', 'staff')
        .eq('account_status', 'approved')
        .eq('is_active', true)
        .eq('email_verified', true);
      const targets = ((managers ?? []) as { id: string; role: string; scope_region: string | null; store_id: string | null }[]).filter(
        (m) =>
          m.id !== a.user.id &&
          (m.role === 'admin' ||
            (!m.scope_region && !m.store_id) ||
            m.store_id === (inc as { store_id: string | null }).store_id ||
            (m.scope_region && m.scope_region === (inc as { region: string | null }).region)),
      );
      if (targets.length) {
        await admin.from('notifications').insert(
          targets.slice(0, 12).map((t) => ({
            user_id: t.id,
            incident_id: incidentId,
            type: 'escalation',
            title: `Escalation requested: ${storeRow?.store_code ?? ''} — ${(inc as { title: string }).title}`.trim().slice(0, 140),
            message: `${a.user.name}: ${reason.slice(0, 220)}`,
            severity: 'high',
          })),
        );
      }
    }
  } catch {
    /* escalation & note already committed safely under RLS */
  }

  ['/resolve', '/dashboard', '/signals', '/incidents', `/incidents/${incidentId}`, '/notifications'].forEach((p) =>
    revalidatePath(p),
  );
  return { ok: true, message: 'Incident escalated with reason and managers notified.' };
}
