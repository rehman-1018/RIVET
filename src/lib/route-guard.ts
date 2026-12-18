import { isMissingColumnError, isSchemaFeatureMissing, markSchemaFeatureMissing } from './schema-probe';

export type GuardResult = { action: 'allow' } | { action: 'redirect'; to: string };

const PUBLIC = [
  '/login',
  '/portal',
  '/qr',
  '/forgot-password',
  '/reset-password',
  '/auth/callback',
  '/api/auth/register',
  '/api/auth/resend',
  '/api/auth/stores',
  '/api/auth/companies',
  '/api/auth/invite',
  '/api/portal/stores',
  '/api/portal/public',
  '/api/portal/feedback',
  '/api/portal/otp',
  '/api/portal/track',
  '/api/qr',
  '/api/worker/run',
];

const STAFF_ROOTS = [
  '/dashboard',
  '/incidents',
  '/signals',
  '/ingestion',
  '/store-qr',
  '/inventory',
  '/suppliers',
  '/intelligence',
  '/radar',
  '/scout',
  '/replay',
  '/resolve',
  '/brief',
  '/model',
  '/notifications',
  '/settings',
  '/users',
  '/workload',
  '/api/approvals',
  '/api/notifications',
  '/api/retail-intelligence',
  '/api/workload',
];

export type AccountType = 'staff' | 'customer' | 'unassigned';

const ACCOUNT_TYPE_FEATURE = 'users.account_type';

/**
 * Resolves account classification strictly from server-verified `public.users` (never client-controlled `user_metadata`).
 * Fails closed to `'unassigned'` when the profile is absent or unprovisioned, and gracefully falls back when Stage 9
 * `users.account_type` column does not exist yet.
 */
export async function resolveMiddlewareAccountType(
  sb: { from: (table: string) => any },
  userId: string,
): Promise<AccountType | null> {
  if (!isSchemaFeatureMissing(ACCOUNT_TYPE_FEATURE)) {
    const res = await sb.from('users').select('account_type').eq('id', userId).maybeSingle();
    if (!res.error) {
      const row = res.data as { account_type?: string | null } | null;
      if (!row) return 'unassigned';
      if (row.account_type === 'customer') return 'customer';
      if (row.account_type === 'staff') return 'staff';
      return 'unassigned';
    }
    if (!isMissingColumnError(res.error)) return null;
    markSchemaFeatureMissing(ACCOUNT_TYPE_FEATURE);
  }
  const s8 = await sb.from('users').select('id,role').eq('id', userId).maybeSingle();
  if (s8.error) return null;
  const s8Row = s8.data as { id?: string; role?: string | null } | null;
  if (!s8Row || s8Row.role === 'viewer') return 'unassigned';
  return 'staff';
}

const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

export function isPortalRoute(path: string): boolean {
  const pathname = path.split(/[?#]/, 1)[0] ?? '';
  return pathname === '/portal' || pathname.startsWith('/portal/');
}

export function safeNextPath(raw: string | null, trustedOrigin = 'http://localhost:3000'): string {
  if (!raw || raw !== raw.trim()) return '/dashboard';
  if (CONTROL_CHARS.test(raw) || raw.includes('\\')) return '/dashboard';
  if (!raw.startsWith('/') || raw.startsWith('//') || /^\/%(?:2f|5c)/i.test(raw)) {
    return '/dashboard';
  }
  try {
    const base = new URL(trustedOrigin);
    const resolved = new URL(raw, base.origin);
    if (resolved.origin !== base.origin || resolved.protocol !== base.protocol) {
      return '/dashboard';
    }
    if (resolved.username || resolved.password) {
      return '/dashboard';
    }
    const normalized = `${resolved.pathname}${resolved.search}${resolved.hash}`;
    if (
      !normalized.startsWith('/') ||
      normalized.startsWith('//') ||
      normalized.includes('\\') ||
      CONTROL_CHARS.test(normalized)
    ) {
      return '/dashboard';
    }
    return normalized;
  } catch {
    return '/dashboard';
  }
}

export function guard(o: {
  pathname: string;
  authed: boolean;
  configured: boolean;
  accountType?: AccountType | null;
}): GuardResult {
  const isPublic = PUBLIC.some((p) => o.pathname === p || o.pathname.startsWith(p + '/'));
  if (!o.configured) return isPublic ? { action: 'allow' } : { action: 'redirect', to: '/login' };
  if (!o.authed && !isPublic) return { action: 'redirect', to: '/login' };

  if (o.authed && o.accountType === 'customer') {
    const isStaffPath = STAFF_ROOTS.some((p) => o.pathname === p || o.pathname.startsWith(p + '/'));
    if (isStaffPath || o.pathname === '/login' || o.pathname === '/') {
      return { action: 'redirect', to: '/portal' };
    }
  }

  if (o.authed && o.pathname === '/login') return { action: 'redirect', to: '/dashboard' };
  return { action: 'allow' };
}
