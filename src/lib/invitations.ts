import { createHash, randomBytes } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { appBaseUrl } from './env';
import { processEmailOutbox } from './email-outbox';
import { mapAdminDbError } from './users';

export const INVITABLE_ROLES = ['manager', 'store_ops', 'analyst'] as const;

export const CreateInvitationSchema = z
  .object({
    email: z.preprocess(
      (v) => (v === '' || v == null ? null : String(v).trim().toLowerCase()),
      z.string().email('Enter a valid email address.').max(200).nullable(),
    ),
    phone: z.preprocess(
      (v) => (v === '' || v == null ? null : String(v).trim()),
      z.string().regex(/^\+?[0-9]{8,15}$/, 'Enter a valid phone number (8-15 digits).').nullable(),
    ),
    assignedRole: z.enum(INVITABLE_ROLES),
    storeId: z.preprocess((v) => (v === '' || v == null ? null : v), z.guid().nullable()),
    designation: z.preprocess(
      (v) => (v === '' || v == null ? null : String(v).trim()),
      z.string().max(80).nullable(),
    ),
    expiresInDays: z.coerce.number().int().min(1).max(30).default(7),
  })
  .refine((d) => Boolean(d.email || d.phone), {
    message: 'Enter an invited email address or phone number.',
    path: ['email'],
  })
  .refine((d) => (d.assignedRole !== 'manager' && d.assignedRole !== 'store_ops') || Boolean(d.storeId), {
    message: 'Store selection is mandatory when inviting a Store Manager or Worker.',
    path: ['storeId'],
  });

export interface InvitationInspection {
  ok: boolean;
  status: 'valid' | 'not_found' | 'expired' | 'revoked' | 'already_used';
  error?: string;
  invitation?: {
    id: string;
    company_id: string;
    company_name: string;
    company_code: string;
    store_id: string | null;
    store_code: string | null;
    store_name: string | null;
    city: string | null;
    region: string | null;
    assigned_role: 'manager' | 'store_ops' | 'analyst';
    designation: string | null;
    invited_email: string | null;
    invited_phone_masked: string | null;
    expires_at: string;
  };
}

export function generateInvitationToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashInvitationToken(rawToken: string): string {
  return createHash('sha256').update(rawToken.trim()).digest('hex');
}

function maskPhone(phone: string | null): string | null {
  if (!phone) return null;
  if (phone.length <= 4) return '••••';
  return `${phone.slice(0, Math.max(0, phone.length - 4)).replace(/[0-9]/g, '•')}${phone.slice(-4)}`;
}

/**
 * Inspects an invitation token safely using the server admin client, exposing only
 * non-secret workspace/store context required to render the locked onboarding UI.
 */
export async function inspectInvitationToken(
  admin: Pick<SupabaseClient, 'from'>,
  rawToken: string,
): Promise<InvitationInspection> {
  const clean = rawToken.trim();
  if (!clean || clean.length < 16 || clean.length > 160) {
    return { ok: false, status: 'not_found', error: 'Invalid or unrecognized invitation link.' };
  }
  const tokenHash = hashInvitationToken(clean);
  const { data, error } = await admin
    .from('invitations')
    .select(
      'id,company_id,store_id,invited_email,invited_phone,assigned_role,designation,expires_at,accepted_at,revoked_at,companies(name,company_code),stores(store_code,store_name,city,region)',
    )
    .eq('token_hash', tokenHash)
    .maybeSingle();

  if (error || !data) {
    return { ok: false, status: 'not_found', error: 'This invitation link does not exist or is no longer valid.' };
  }

  const row = data as any;
  if (row.revoked_at) {
    return { ok: false, status: 'revoked', error: 'This invitation has been revoked by an administrator or manager.' };
  }
  if (row.accepted_at) {
    return { ok: false, status: 'already_used', error: 'This invitation has already been used.' };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    return { ok: false, status: 'expired', error: 'This invitation link has expired. Ask your admin or manager for a new one.' };
  }

  const comp = Array.isArray(row.companies) ? row.companies[0] : row.companies;
  const st = Array.isArray(row.stores) ? row.stores[0] : row.stores;

  return {
    ok: true,
    status: 'valid',
    invitation: {
      id: row.id,
      company_id: row.company_id,
      company_name: comp?.name ?? 'Retail Company',
      company_code: comp?.company_code ?? '',
      store_id: row.store_id ?? null,
      store_code: st?.store_code ?? null,
      store_name: st?.store_name ?? null,
      city: st?.city ?? null,
      region: st?.region ?? null,
      assigned_role: row.assigned_role,
      designation: row.designation ?? null,
      invited_email: row.invited_email ?? null,
      invited_phone_masked: maskPhone(row.invited_phone ?? null),
      expires_at: row.expires_at,
    },
  };
}

export async function createStaffInvitation(
  sb: Pick<SupabaseClient, 'rpc'>,
  admin: Pick<SupabaseClient, 'from' | 'rpc'> | null,
  input: unknown,
  opts: { baseUrl?: string; flushOutbox?: () => Promise<unknown> } = {},
): Promise<{
  ok: boolean;
  error?: string;
  invitation?: Record<string, unknown>;
  inviteUrl?: string;
}> {
  const parsed = CreateInvitationSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join(' ') };
  }

  const d = parsed.data;
  const rawToken = generateInvitationToken();
  const tokenHash = hashInvitationToken(rawToken);
  const expiresAt = new Date(Date.now() + d.expiresInDays * 24 * 60 * 60 * 1000).toISOString();

  const { data, error } = await sb.rpc('create_invitation', {
    p_email: d.email,
    p_phone: d.phone,
    p_assigned_role: d.assignedRole,
    p_store_id: d.storeId,
    p_designation: d.designation,
    p_token_hash: tokenHash,
    p_expires_at: expiresAt,
  });

  if (error) {
    return { ok: false, error: mapAdminDbError(error).error };
  }

  const base = opts.baseUrl ?? appBaseUrl();
  const inviteUrl = `${base}/login?invite=${encodeURIComponent(rawToken)}`;
  const invRow = data as Record<string, unknown>;

  if (d.email && admin) {
    try {
      await admin.from('email_outbox').upsert(
        {
          idempotency_key: `invite:${String(invRow?.id ?? tokenHash)}`,
          recipient_email: d.email,
          template: 'staff_invitation',
          subject: 'You are invited to join RIVET Retail Intelligence',
          payload: {
            invite_url: inviteUrl,
            assigned_role: d.assignedRole,
            designation: d.designation,
            expires_at: expiresAt,
          },
        },
        { onConflict: 'idempotency_key', ignoreDuplicates: true },
      );
      if (opts.flushOutbox) await opts.flushOutbox();
      else await processEmailOutbox(admin as SupabaseClient);
    } catch {
      /* non-fatal: invitation record is already committed and link can be copied directly */
    }
  }

  return { ok: true, invitation: invRow, inviteUrl };
}
