'use server';
import { redirect } from 'next/navigation';
import { cookies, headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { serverClient } from '@/lib/supabase/server';
import { supabaseConfigured } from '@/lib/env';
import { adminClient } from '@/db';
import { registerUserAccount, type RegisterResult } from '@/lib/auth-register';

const Creds = z.object({ email: z.string().trim().email(), password: z.string().min(6) });

export async function login(formData: FormData) {
  if (!supabaseConfigured()) redirect('/login');
  const p = Creds.safeParse({ email: formData.get('email'), password: formData.get('password') });
  if (!p.success) redirect('/login?error=' + encodeURIComponent('Enter a valid email and a password of at least 6 characters.'));
  const { error } = await (await serverClient()).auth.signInWithPassword(p.data);
  if (error) redirect('/login?error=' + encodeURIComponent('Sign-in failed. Check your email and password.'));
  redirect('/dashboard');
}

export async function registerAction(_: RegisterResult, formData: FormData): Promise<RegisterResult> {
  if (!supabaseConfigured()) {
    return { ok: false, error: 'Supabase is not configured.' };
  }
  let admin;
  try {
    admin = adminClient();
  } catch {
    return { ok: false, error: 'Server registration credentials are not configured. Contact an administrator.' };
  }
  const hdrs = await headers();
  const ip = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim() || 'form';
  const input = {
    fullName: formData.get('fullName'),
    email: formData.get('email'),
    phone: formData.get('phone'),
    password: formData.get('password'),
    confirmPassword: formData.get('confirmPassword'),
    invitationToken: formData.get('invitationToken'),
    companyMode: formData.get('companyMode'),
    companyName: formData.get('companyName'),
    companyCode: formData.get('companyCode'),
    companyId: formData.get('companyId'),
    requestedRole: formData.get('requestedRole'),
    designation: formData.get('designation'),
    city: formData.get('city'),
    requestedRegion: formData.get('requestedRegion'),
    requestedStoreId: formData.get('requestedStoreId'),
    reason: formData.get('reason'),
  };
  return registerUserAccount(admin, input, ip);
}

export async function logout() {
  if (supabaseConfigured()) {
    try {
      await (await serverClient()).auth.signOut();
    } catch {
      /* revocation is best-effort; cookies are cleared below regardless */
    }
    const jar = await cookies();
    for (const c of jar.getAll()) if (c.name.startsWith('sb-')) jar.delete(c.name);
  }
  redirect('/login');
}

/** Persists read-state per user in notification_reads (RLS: own rows only). */
export async function markNotificationsRead(formData: FormData) {
  const ids = z.array(z.string().uuid()).safeParse(formData.getAll('id'));
  if (!ids.success || !ids.data.length) return;
  const sb = await serverClient();
  const { data } = await sb.auth.getUser();
  if (!data.user) return;
  await sb
    .from('notification_reads')
    .upsert(
      ids.data.map((id) => ({ notification_id: id, user_id: data.user!.id })),
      { onConflict: 'notification_id,user_id', ignoreDuplicates: true },
    );
  revalidatePath('/', 'layout');
}
