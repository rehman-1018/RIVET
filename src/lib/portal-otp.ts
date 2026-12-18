import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isSchemaMissingError } from './users';

export const PhoneSendSchema = z.object({
  countryCode: z.string().trim().regex(/^\+?[1-9]\d{0,3}$/, 'Enter a valid country code (e.g. +91).'),
  phone: z.string().trim().regex(/^[\d\s-]{6,14}$/, 'Enter a valid phone number.'),
});

export const PhoneVerifySchema = z.object({
  countryCode: z.string().trim().regex(/^\+?[1-9]\d{0,3}$/, 'Enter a valid country code.'),
  phone: z.string().trim().regex(/^[\d\s-]{6,14}$/, 'Enter a valid phone number.'),
  token: z.string().trim().regex(/^\d{4,8}$/, 'Enter the numeric SMS verification code.'),
  fullName: z.string().trim().min(2).max(120).optional(),
  city: z.string().trim().min(2).max(80).optional(),
  smsOptIn: z.boolean().optional().default(false),
});

export function normalizeE164(countryCode: string, phone: string): string {
  const cc = countryCode.replace(/[^\d]/g, '');
  const num = phone.replace(/[^\d]/g, '').replace(/^0+/, '');
  const e164 = `+${cc}${num}`;
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) {
    throw new Error('Phone number must be 8–15 digits in E.164 format.');
  }
  return e164;
}

/**
 * Promotes a Supabase Phone-OTP verified user into an isolated Customer Portal profile.
 * Never trusts client metadata, never promotes existing staff accounts or registration requests.
 */
export async function promotePhoneCustomerWithAdmin(
  admin: Pick<SupabaseClient, 'from'>,
  args: {
    userId: string;
    phoneE164: string;
    phoneConfirmedAt: string | null;
    fullName?: string;
    city?: string | null;
    smsOptIn?: boolean;
  },
): Promise<{ ok: true } | { ok: false; error: string; code?: 'staff_crossover' | 'schema_not_migrated' }> {
  if (!args.phoneConfirmedAt) {
    return { ok: false, error: 'Phone OTP verification has not been confirmed by Supabase Auth.' };
  }

  const [{ data: existingUser, error: uErr }, { data: existingReq, error: rErr }] = await Promise.all([
    admin
      .from('users')
      .select('id,role,account_status,account_type,is_active,email,auth_provider,phone_e164')
      .eq('id', args.userId)
      .maybeSingle(),
    admin.from('registration_requests').select('id').eq('user_id', args.userId).maybeSingle(),
  ]);

  if ((uErr && isSchemaMissingError(uErr)) || (rErr && isSchemaMissingError(rErr))) {
    return { ok: false, code: 'schema_not_migrated', error: 'Customer phone portal tables are not initialized.' };
  }
  if (existingReq) {
    return { ok: false, code: 'staff_crossover', error: 'Staff registration identities cannot enter the customer portal.' };
  }
  const u = existingUser as {
    id: string;
    role: string;
    account_status: string;
    account_type?: string;
    is_active?: boolean;
    email?: string | null;
    auth_provider?: string | null;
    phone_e164?: string | null;
  } | null;
  const isPhoneOnlyTriggerStub =
    u !== null &&
    u.account_type === 'staff' &&
    u.account_status === 'pending' &&
    u.role === 'viewer' &&
    u.is_active !== false &&
    !u.email &&
    (u.auth_provider === 'phone' || u.phone_e164 === args.phoneE164);

  if (
    u &&
    !isPhoneOnlyTriggerStub &&
    (u.account_type === 'staff' ||
      u.role !== 'viewer' ||
      u.account_status === 'rejected' ||
      u.account_status === 'suspended' ||
      u.is_active === false)
  ) {
    return { ok: false, code: 'staff_crossover', error: 'This account cannot be converted into a customer OTP profile.' };
  }

  const displayName = (args.fullName?.trim() || `Customer ${args.phoneE164.slice(-4)}`).slice(0, 120);
  const { error: upUserErr } = await admin.from('users').upsert(
    {
      id: args.userId,
      name: displayName,
      phone_e164: args.phoneE164,
      phone_verified: true,
      role: 'viewer',
      account_status: 'approved',
      account_type: 'customer',
      auth_provider: 'phone',
      city: args.city ?? null,
    },
    { onConflict: 'id' },
  );
  if (upUserErr) {
    return isSchemaMissingError(upUserErr)
      ? { ok: false, code: 'schema_not_migrated', error: 'Customer phone portal tables are not initialized.' }
      : { ok: false, error: 'Could not update verified customer user record.' };
  }

  const { error: upCustErr } = await admin.from('customers').upsert(
    {
      user_id: args.userId,
      full_name: displayName,
      phone_e164: args.phoneE164,
      phone_verified: true,
      sms_opt_in: Boolean(args.smsOptIn),
      city: args.city ?? null,
    },
    { onConflict: 'user_id' },
  );
  if (upCustErr) {
    return isSchemaMissingError(upCustErr)
      ? { ok: false, code: 'schema_not_migrated', error: 'Customer phone portal tables are not initialized.' }
      : { ok: false, error: 'Could not save verified customer phone profile.' };
  }
  return { ok: true };
}
