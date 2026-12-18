import { NextResponse, type NextRequest } from 'next/server';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile } from '@/lib/permissions';
import { isPortalRoute, safeNextPath } from '@/lib/route-guard';
import { supabaseConfigured } from '@/lib/env';

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const code = url.searchParams.get('code');
  const tokenHash = url.searchParams.get('token_hash');
  const type = url.searchParams.get('type');
  const oauthError = url.searchParams.get('error_description') || url.searchParams.get('error');
  const next = safeNextPath(url.searchParams.get('next'), url.origin);
  const portalRequested = isPortalRoute(next);
  const fallbackLogin = portalRequested ? '/portal' : '/login';

  if (!supabaseConfigured()) {
    return NextResponse.redirect(new URL('/login?error=' + encodeURIComponent('Supabase is not configured.'), url.origin));
  }

  if (oauthError) {
    return NextResponse.redirect(
      new URL(`${fallbackLogin}?error=` + encodeURIComponent(`Authentication error: ${oauthError.slice(0, 180)}`), url.origin),
    );
  }

  const sb = await serverClient();

  if (code) {
    const { error } = await sb.auth.exchangeCodeForSession(code);
    if (error) {
      return NextResponse.redirect(
        new URL(`${fallbackLogin}?error=` + encodeURIComponent('Verification or sign-in link has expired or is invalid. Request a new link.'), url.origin),
      );
    }
  } else if (tokenHash && type) {
    const allowedTypes = ['signup', 'recovery', 'email', 'email_change'] as const;
    const otpType = (allowedTypes as readonly string[]).includes(type) ? (type as (typeof allowedTypes)[number]) : 'email';
    const { error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type: otpType });
    if (error) {
      const target = type === 'recovery' ? '/forgot-password' : fallbackLogin;
      return NextResponse.redirect(
        new URL(`${target}?error=` + encodeURIComponent('This link has expired or already been used. Please request a fresh one.'), url.origin),
      );
    }
  } else {
    return NextResponse.redirect(
      new URL(`${fallbackLogin}?error=` + encodeURIComponent('Missing authentication verification code.'), url.origin),
    );
  }

  const { data: userRes } = await sb.auth.getUser();
  const user = userRes?.user;
  if (!user) {
    return NextResponse.redirect(new URL(`${fallbackLogin}?error=` + encodeURIComponent('Could not verify your session.'), url.origin));
  }

  const provider = String((user.app_metadata as { provider?: string } | undefined)?.provider ?? 'email');
  try {
    // Best-effort sync when Stage 9 RPC exists; ignores missing-RPC responses safely without mutating roles/account_type.
    await sb.rpc('sync_my_email_verification', { p_provider: provider });
  } catch {
    /* non-fatal if DB uses Stage 8 schema without sync_my_email_verification */
  }

  if (type === 'recovery') {
    return NextResponse.redirect(new URL('/reset-password', url.origin));
  }

  // Never trust `?next=/portal` as proof of customer authorization and never auto-promote profiles in callback.
  const profile = await currentProfile(sb);
  let target = next;
  if (profile?.account_type === 'customer' && profile.account_status === 'approved' && profile.is_active) {
    target = portalRequested ? next : '/portal';
  } else if (portalRequested) {
    target = '/dashboard';
  }

  return NextResponse.redirect(new URL(target, url.origin));
}
