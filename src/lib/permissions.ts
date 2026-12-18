import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { ROLE_CAPS, type Cap, can } from './capabilities';
import { getSchemaTier, isMissingColumnError, setSchemaTier } from './schema-probe';

export { ROLE_CAPS, type Cap, can };

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  role: string;
  account_status: 'pending' | 'approved' | 'rejected' | 'suspended';
  account_type: 'staff' | 'customer' | 'unassigned';
  email_verified: boolean;
  auth_provider: string;
  is_active: boolean;
  company_id: string | null;
  designation: string | null;
  scope_review_required: boolean;
  scope_region: string | null;
  store_id: string | null;
  city: string | null;
  department: string | null;
}

export interface CurrentUser {
  id: string;
  name: string;
  role: string;
  account_status?: string;
  account_type?: 'staff' | 'customer' | 'unassigned';
  email_verified?: boolean;
  company_id?: string | null;
  designation?: string | null;
  scope_review_required?: boolean;
  scope_region?: string | null;
  store_id?: string | null;
}

type ProfileSchemaTier = 'company' | 'full' | 'stage8' | 'legacy' | 'minimal';
const PROFILE_SCHEMA_KEY = 'users.profile';

const isMissingSchemaError = isMissingColumnError;
const getKnownProfileSchemaTier = () => getSchemaTier<ProfileSchemaTier>(PROFILE_SCHEMA_KEY, 'company');
const setKnownProfileSchemaTier = (tier: ProfileSchemaTier) => setSchemaTier(PROFILE_SCHEMA_KEY, tier);

export const getAuthUser = cache(async function getAuthUser(sb: Pick<SupabaseClient, 'auth'>) {
  return sb.auth.getUser();
});

export const currentProfile = cache(async function currentProfile(
  sb: Pick<SupabaseClient, 'auth' | 'from'>,
): Promise<UserProfile | null> {
  const { data } = await getAuthUser(sb);
  if (!data?.user) return null;

  const authUser = data.user as unknown as {
    id: string;
    email?: string;
    email_confirmed_at?: string | null;
    app_metadata?: { provider?: string };
  };

  let p: Record<string, any> | null = null;
  let hasAccountTypeCol = false;
  let tier = getKnownProfileSchemaTier();

  if (tier === 'company') {
    const comp = await sb
      .from('users')
      .select('name,email,role,account_status,account_type,email_verified,auth_provider,is_active,company_id,designation,scope_review_required,scope_region,store_id,city,department')
      .eq('id', authUser.id)
      .maybeSingle();
    p = comp.data as Record<string, any> | null;
    hasAccountTypeCol = !comp.error;
    if (!p && isMissingSchemaError((comp as { error?: { code?: string; message?: string } | null }).error)) {
      hasAccountTypeCol = false;
      tier = 'full';
      setKnownProfileSchemaTier('full');
    }
  }

  if (!p && tier === 'full') {
    const res = await sb
      .from('users')
      .select('name,email,role,account_status,account_type,email_verified,auth_provider,is_active,scope_region,store_id,city,department')
      .eq('id', authUser.id)
      .maybeSingle();
    p = res.data as Record<string, any> | null;
    hasAccountTypeCol = !res.error;
    if (!p && isMissingSchemaError((res as { error?: { code?: string; message?: string } | null }).error)) {
      hasAccountTypeCol = false;
      tier = 'stage8';
      setKnownProfileSchemaTier('stage8');
    }
  }

  // Backward-compatibility for projects running Stage 1/8 migrations before Stage 9 columns exist.
  if (!p && tier === 'stage8') {
    const s8 = await sb
      .from('users')
      .select('name,email,role,account_status,is_active,scope_region,store_id,city,department')
      .eq('id', authUser.id)
      .maybeSingle();
    p = s8.data as Record<string, any> | null;
    if (!p && isMissingSchemaError((s8 as { error?: { code?: string; message?: string } | null }).error)) {
      tier = 'legacy';
      setKnownProfileSchemaTier('legacy');
    }
  }

  if (!p && tier === 'legacy') {
    const legacy = await sb
      .from('users')
      .select('name,email,role,scope_region,store_id')
      .eq('id', authUser.id)
      .maybeSingle();
    p = legacy.data as Record<string, any> | null;
    if (!p && isMissingSchemaError((legacy as { error?: { code?: string; message?: string } | null }).error)) {
      tier = 'minimal';
      setKnownProfileSchemaTier('minimal');
    }
  }

  if (!p && tier === 'minimal') {
    const minimal = await sb.from('users').select('name,email,role').eq('id', authUser.id).maybeSingle();
    p = minimal.data as Record<string, any> | null;
  }

  if (!p) return null;

  // Fail closed: if email_confirmed_at is missing or null on authUser, never assume the account is verified.
  const authConfirmed = Boolean(authUser.email_confirmed_at);
  const hasDbVerified = 'email_verified' in p && p.email_verified !== undefined && p.email_verified !== null;
  const dbVerified = hasDbVerified ? Boolean(p.email_verified) : authConfirmed;

  // Never trust client-editable user_metadata (portal_customer / account_type) for account classification.
  // Also never classify role='viewer' as staff merely because Stage 9 users.account_type column is absent.
  let accountType: 'staff' | 'customer' | 'unassigned';
  if (hasAccountTypeCol && 'account_type' in p) {
    accountType = p.account_type === 'customer' ? 'customer' : p.account_type === 'staff' ? 'staff' : 'unassigned';
  } else {
    accountType = p.role === 'viewer' ? 'unassigned' : 'staff';
  }

  return {
    id: authUser.id,
    name: p.name,
    email: p.email ?? authUser.email ?? '',
    role: p.role,
    account_status: p.account_status ?? 'approved',
    account_type: accountType,
    email_verified: Boolean(dbVerified && authConfirmed),
    auth_provider: p.auth_provider ?? authUser.app_metadata?.provider ?? 'email',
    is_active: p.is_active ?? true,
    company_id: p.company_id ?? null,
    designation: p.designation ?? null,
    scope_review_required: Boolean(p.scope_review_required),
    scope_region: p.scope_region ?? null,
    store_id: p.store_id ?? null,
    city: p.city ?? null,
    department: p.department ?? null,
  };
});

/** Converts a resolved UserProfile to an operational staff CurrentUser (null if unverified, non-staff, viewer, or inactive). */
export function toCurrentUser(profile: UserProfile | null): CurrentUser | null {
  if (!profile) return null;
  if (profile.account_type !== 'staff') return null;
  if (profile.role === 'viewer') return null;
  if (!profile.email_verified) return null;
  if (profile.account_status !== 'approved' || !profile.is_active) return null;
  return {
    id: profile.id,
    name: profile.name,
    role: profile.role,
    account_status: profile.account_status,
    account_type: profile.account_type,
    email_verified: profile.email_verified,
    company_id: profile.company_id,
    designation: profile.designation,
    scope_review_required: profile.scope_review_required,
    scope_region: profile.scope_region,
    store_id: profile.store_id,
  };
}

/** Returns null if the user is a customer, unassigned, viewer, unverified, pending/rejected/suspended, or inactive. */
export const currentUser = cache(async function currentUser(sb: Pick<SupabaseClient, 'auth' | 'from'>): Promise<CurrentUser | null> {
  return toCurrentUser(await currentProfile(sb));
});

export async function authorize(
  sb: Pick<SupabaseClient, 'auth' | 'from'>,
  cap: Cap,
): Promise<{ ok: true; user: CurrentUser } | { ok: false; error: string }> {
  const profile = await currentProfile(sb);
  if (!profile) return { ok: false, error: 'You are not signed in.' };
  if (profile.account_type === 'customer') {
    return { ok: false, error: 'Customer accounts are isolated to the Customer Feedback Portal (/portal).' };
  }
  if (profile.role === 'viewer') {
    return { ok: false, error: `Your role (${profile.role}) is not permitted to access operational staff actions.` };
  }
  if (profile.account_type !== 'staff') {
    return { ok: false, error: 'Your account has not been assigned an authorized workspace profile.' };
  }
  if (!profile.email_verified) {
    return { ok: false, error: 'Verify your email address before accessing RIVET operations.' };
  }
  if (profile.account_status !== 'approved' || !profile.is_active) {
    return {
      ok: false,
      error:
        profile.account_status === 'pending'
          ? 'Your account is pending approval.'
          : profile.account_status === 'rejected'
            ? 'Your account request was rejected.'
            : 'Your account is suspended.',
    };
  }
  if (!can(profile.role, cap)) return { ok: false, error: `Your role (${profile.role}) is not permitted to do this.` };
  return {
    ok: true,
    user: {
      id: profile.id,
      name: profile.name,
      role: profile.role,
      account_status: profile.account_status,
      account_type: profile.account_type,
      email_verified: profile.email_verified,
      company_id: profile.company_id,
      designation: profile.designation,
      scope_review_required: profile.scope_review_required,
      scope_region: profile.scope_region,
      store_id: profile.store_id,
    },
  };
}

/**
 * Validates URL-supplied `store` / `region` query parameters against the user's server-verified scope.
 * Never allows a Store Manager or Worker (or a Company Admin probing another company's store) to switch context via URL parameters.
 */
export function validateRequestedScope(
  user: CurrentUser | null | undefined,
  requestedStoreCode: string | undefined,
  requestedRegion: string | undefined,
  authorizedStores: { id?: string; store_code: string; region: string }[],
): { ok: true } | { ok: false; deniedTarget: string; reason: 'store_locked' | 'region_locked' | 'outside_company' } {
  if (!user) return { ok: true };
  if (user.store_id) {
    const pinned = authorizedStores.find((s) => s.id === user.store_id) ?? authorizedStores[0];
    if (requestedStoreCode && (!pinned || requestedStoreCode.toUpperCase() !== pinned.store_code.toUpperCase())) {
      return { ok: false, deniedTarget: requestedStoreCode, reason: 'store_locked' };
    }
    if (requestedRegion && (!pinned || requestedRegion !== pinned.region)) {
      return { ok: false, deniedTarget: requestedRegion, reason: 'region_locked' };
    }
    return { ok: true };
  }
  if (user.role !== 'admin' && user.scope_region) {
    if (requestedRegion && requestedRegion !== user.scope_region) {
      return { ok: false, deniedTarget: requestedRegion, reason: 'region_locked' };
    }
    if (requestedStoreCode && !authorizedStores.some((s) => s.store_code.toUpperCase() === requestedStoreCode.toUpperCase())) {
      return { ok: false, deniedTarget: requestedStoreCode, reason: 'store_locked' };
    }
    return { ok: true };
  }
  if (requestedStoreCode && authorizedStores.length > 0 && !authorizedStores.some((s) => s.store_code.toUpperCase() === requestedStoreCode.toUpperCase())) {
    return { ok: false, deniedTarget: requestedStoreCode, reason: 'outside_company' };
  }
  return { ok: true };
}

export async function authorizeAdmin(
  sb: Pick<SupabaseClient, 'auth' | 'from'>,
): Promise<{ ok: true; user: CurrentUser } | { ok: false; error: string }> {
  const res = await authorize(sb, 'manage');
  if (!res.ok) return res;
  if (res.user.role !== 'admin') {
    return { ok: false, error: 'Only administrators can perform this action.' };
  }
  return res;
}
