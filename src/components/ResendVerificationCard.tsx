'use client';
import { useActionState } from 'react';
import { RefreshCw } from 'lucide-react';
import { resendVerificationAction, type AuthFormState } from '@/app/auth-actions';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export function ResendVerificationCard({ email, next = '/dashboard' }: { email: string; next?: string }) {
  const [state, action, pending] = useActionState<AuthFormState, FormData>(resendVerificationAction, {});
  const tr = getTranslations(useRivetLocale());

  return (
    <form action={action} className="mt-4 rounded-xl border border-amber/40 bg-elevated/60 p-4">
      <input type="hidden" name="email" value={email} />
      <input type="hidden" name="next" value={next} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="text-[13px] font-bold text-ink">{tr.auth.resendTitle}</div>
          <div className="text-[12px] text-slate">{email}</div>
        </div>
        <button disabled={pending} className="btn !py-1.5 !px-3.5 text-[12px]" data-testid="resend-verification-btn">
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          {pending ? tr.auth.sending : tr.auth.resendBtn}
        </button>
      </div>
      {state.error && (
        <div role="alert" className="mt-2 text-[12px] font-semibold text-coraltext">
          {state.error}
        </div>
      )}
      {state.ok && state.message && (
        <div role="status" className="mt-2 text-[12px] font-semibold text-teal">
          {state.message}
        </div>
      )}
    </form>
  );
}
