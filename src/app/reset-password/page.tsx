'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import { Lock, CheckCircle2, ArrowRight } from 'lucide-react';
import { updatePasswordAction, type AuthFormState } from '@/app/auth-actions';
import { Wordmark } from '@/components/Logo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { LanguageToggle } from '@/components/LanguageToggle';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export default function ResetPasswordPage() {
  const [state, action, pending] = useActionState<AuthFormState, FormData>(updatePasswordAction, {});
  const locale = useRivetLocale();
  const tr = getTranslations(locale);

  return (
    <div className="flex min-h-screen min-w-0 flex-col bg-canvas p-4 sm:p-10">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <Wordmark adaptive locale={locale} />
        <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
          <LanguageToggle initialLocale={locale} compact />
          <ThemeToggle segmented />
        </div>
      </div>
      <div className="mx-auto my-auto w-full min-w-0 max-w-md py-6 sm:py-8">
        <div className="panel min-w-0 p-5 sm:p-8">
          <div className="eyebrow text-cobalttext">{tr.auth.reset.eyebrow}</div>
          <h1 className="mt-1 text-[24px] font-extrabold tracking-tight text-ink">{tr.auth.reset.heading}</h1>
          <p className="mt-2 text-[13.5px] text-slate">{tr.auth.reset.sub}</p>

          {state.ok ? (
            <div role="status" className="mt-5 space-y-4 rounded-xl border border-mint/50 bg-mint/10 p-4 text-ink">
              <div className="flex items-center gap-2 font-bold text-teal">
                <CheckCircle2 className="h-5 w-5" aria-hidden />
                {tr.auth.reset.updatedTitle}
              </div>
              <p className="text-[13px]">{state.message}</p>
              <div className="flex flex-wrap gap-2">
                <Link href="/login" className="btn flex-1 justify-center">
                  {tr.auth.reset.staffSignIn} <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
                <Link href="/portal" className="btn-ghost flex-1 justify-center">
                  {tr.auth.forgot.portal}
                </Link>
              </div>
            </div>
          ) : (
            <form action={action} className="mt-5 space-y-4">
              {state.error && (
                <div role="alert" className="rounded-lg border border-coral/60 bg-coral/10 p-3 text-[12.5px] font-semibold text-coraltext">
                  {state.error}
                </div>
              )}
              <label className="block">
                <span className="eyebrow flex items-center gap-1.5">
                  <Lock className="h-3 w-3 text-slate" aria-hidden />
                  {tr.auth.reset.newPassLabel}
                </span>
                <input name="password" type="password" required minLength={8} autoComplete="new-password" className="field mt-1.5 w-full" />
              </label>
              <label className="block">
                <span className="eyebrow">{tr.auth.reset.confirmPassLabel}</span>
                <input name="confirmPassword" type="password" required minLength={8} autoComplete="new-password" className="field mt-1.5 w-full" />
              </label>
              <button disabled={pending} className="btn w-full justify-center py-2.5">
                {pending ? tr.auth.reset.submittingBtn : tr.auth.reset.submitBtn}
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
