'use server';
import { redirect } from 'next/navigation';
import { cookies, headers } from 'next/headers';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { appBaseUrl, supabaseConfigured } from '@/lib/env';
import { checkRateLimit } from '@/lib/rate-limit';
import { registerCustomerAccount, type CustomerRegisterResult } from '@/lib/portal-auth';

export interface AuthFormState {
  ok?: boolean;
  message?: string;
  error?: string;
}

const EmailSchema = z.string().trim().email('Enter a valid email address.');
const ResetPasswordSchema = z
  .object({
    password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
    confirmPassword: z.string().min(8, 'Confirm your password.'),
  })
  .refine((v) => v.password === v.confirmPassword, { message: 'Passwords do not match.', path: ['confirmPassword'] });

export async function requestPasswordResetAction(_: AuthFormState, fd: FormData): Promise<AuthFormState> {
  if (!supabaseConfigured()) return { error: 'Supabase is not configured.' };
  const parsed = EmailSchema.safeParse(fd.get('email'));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' };

  const hdrs = await headers();
  const ip = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() || 'reset';
  const rl = checkRateLimit(`reset:${ip}:${parsed.data.toLowerCase()}`, { limit: 5, windowMs: 10 * 60_000 });
  if (!rl.ok) return { error: `Too many reset attempts. Retry in ${rl.retryAfterSec}s.` };

  const sb = await serverClient();
  const { error } = await sb.auth.resetPasswordForEmail(parsed.data.toLowerCase(), {
    redirectTo: `${appBaseUrl()}/auth/callback?type=recovery&next=/reset-password`,
  });
  if (error) {
    if (/rate limit|too many/i.test(error.message)) {
      return { error: 'Email rate limit reached. Configure custom SMTP in Supabase Auth or wait before retrying.' };
    }
    return { error: 'Unable to send password recovery email right now. Check SMTP configuration in Supabase Auth.' };
  }
  return {
    ok: true,
    message: 'If an account matches that email address, a password recovery link has been dispatched to your inbox.',
  };
}

export async function updatePasswordAction(_: AuthFormState, fd: FormData): Promise<AuthFormState> {
  if (!supabaseConfigured()) return { error: 'Supabase is not configured.' };
  const parsed = ResetPasswordSchema.safeParse({
    password: fd.get('password'),
    confirmPassword: fd.get('confirmPassword'),
  });
  if (!parsed.success) return { error: parsed.error.issues.map((i) => i.message).join(' ') };

  const sb = await serverClient();
  const { data: u } = await sb.auth.getUser();
  if (!u?.user) {
    return { error: 'Your recovery session has expired. Request a new password reset link.' };
  }
  const { error } = await sb.auth.updateUser({ password: parsed.data.password });
  if (error) return { error: 'Could not update password. Choose a stronger password and retry.' };
  return { ok: true, message: 'Password updated successfully. You can now sign in with your new password.' };
}

export async function resendVerificationAction(_: AuthFormState, fd: FormData): Promise<AuthFormState> {
  if (!supabaseConfigured()) return { error: 'Supabase is not configured.' };
  const parsed = EmailSchema.safeParse(fd.get('email'));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Enter a valid email address.' };

  const next = typeof fd.get('next') === 'string' && String(fd.get('next')).startsWith('/portal') ? '/portal' : '/dashboard';
  const hdrs = await headers();
  const ip = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() || 'resend';
  const rl = checkRateLimit(`resend:${ip}:${parsed.data.toLowerCase()}`, { limit: 4, windowMs: 10 * 60_000 });
  if (!rl.ok) return { error: `Please wait ${rl.retryAfterSec}s before requesting another verification email.` };

  const sb = await serverClient();
  const { error } = await sb.auth.resend({
    type: 'signup',
    email: parsed.data.toLowerCase(),
    options: { emailRedirectTo: `${appBaseUrl()}/auth/callback?next=${encodeURIComponent(next)}` },
  });
  if (error) {
    if (/rate limit|too many/i.test(error.message)) {
      return { error: 'Supabase email rate limit reached. Wait a few minutes or configure custom SMTP.' };
    }
    return { error: 'Could not resend verification email. Verify your email address or SMTP configuration.' };
  }
  return { ok: true, message: 'Verification email sent. Check your inbox (and spam folder) and click the verification link.' };
}

export async function customerRegisterAction(_: CustomerRegisterResult, fd: FormData): Promise<CustomerRegisterResult> {
  if (!supabaseConfigured()) return { ok: false, error: 'Supabase is not configured.' };
  let admin;
  try {
    admin = adminClient();
  } catch {
    return { ok: false, error: 'Server registration credentials are not configured. Contact an administrator.' };
  }
  const hdrs = await headers();
  const ip = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() || 'portal-form';
  return registerCustomerAccount(
    {
      fullName: fd.get('fullName'),
      email: fd.get('email'),
      password: fd.get('password'),
      confirmPassword: fd.get('confirmPassword'),
      city: fd.get('city') || undefined,
    },
    ip,
    { admin },
  );
}

export async function customerLoginAction(_: AuthFormState, fd: FormData): Promise<AuthFormState> {
  if (!supabaseConfigured()) return { error: 'Supabase is not configured.' };
  const email = EmailSchema.safeParse(fd.get('email'));
  const pw = typeof fd.get('password') === 'string' ? fd.get('password') as string : '';
  if (!email.success || pw.length < 6) {
    return { error: 'Enter a valid email address and password.' };
  }
  const sb = await serverClient();
  const { data, error } = await sb.auth.signInWithPassword({ email: email.data.toLowerCase(), password: pw });
  if (error || !data?.user) {
    if (error && /confirm|verif/i.test(error.message)) {
      return { error: 'Please verify your email address from the inbox link before signing in.' };
    }
    return { error: 'Sign-in failed. Check your email and password.' };
  }
  redirect('/portal');
}

export async function customerLogoutAction() {
  if (supabaseConfigured()) {
    try {
      await (await serverClient()).auth.signOut();
    } catch {
      /* best effort */
    }
    const jar = await cookies();
    for (const c of jar.getAll()) if (c.name.startsWith('sb-')) jar.delete(c.name);
  }
  redirect('/portal');
}
