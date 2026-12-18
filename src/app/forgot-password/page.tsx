'use client';
import { useActionState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Mail, KeyRound } from 'lucide-react';
import { requestPasswordResetAction, type AuthFormState } from '@/app/auth-actions';
import { Wordmark } from '@/components/Logo';
import { ThemeToggle } from '@/components/ThemeToggle';
import { LanguageToggle } from '@/components/LanguageToggle';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export default function ForgotPasswordPage() {
  const [state, action, pending] = useActionState<AuthFormState, FormData>(requestPasswordResetAction, {});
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
          <div className="eyebrow text-cobalttext">{tr.auth.forgot.eyebrow}</div>
          <h1 className="mt-1 text-[24px] font-extrabold tracking-tight text-ink">{tr.auth.forgot.heading}</h1>
          <p className="mt-2 text-[13.5px] leading-relaxed text-slate">{tr.auth.forgot.sub}</p>

          <form action={action} className="mt-5 space-y-4">
            {state.error && (
              <div role="alert" className="rounded-lg border border-coral/60 bg-coral/10 p-3 text-[12.5px] font-semibold text-coraltext">
                {state.error}
              </div>
            )}
            {state.ok && state.message && (
              <div role="status" className="rounded-lg border border-mint/50 bg-mint/10 p-3 text-[12.5px] font-semibold text-teal">
                {state.message}
              </div>
            )}
            <label className="block">
              <span className="eyebrow flex items-center gap-1.5">
                <Mail className="h-3 w-3 text-slate" aria-hidden />
                {tr.auth.emailLabel}
              </span>
              <input name="email" type="email" required autoComplete="email" placeholder={tr.auth.emailPlaceholder} className="field mt-1.5 w-full" />
            </label>
            <button disabled={pending} className="btn w-full justify-center py-2.5">
              <KeyRound className="h-4 w-4" aria-hidden />
              {pending ? tr.auth.forgot.submittingBtn : tr.auth.forgot.submitBtn}
            </button>
          </form>

          <div className="mt-5 flex items-center justify-between border-t border-line pt-4 text-[12.5px]">
            <Link href="/login" className="inline-flex items-center gap-1.5 font-semibold text-cobalttext hover:underline">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              {tr.auth.forgot.backSignIn}
            </Link>
            <Link href="/portal" className="font-semibold text-slate hover:text-ink">
              {tr.auth.forgot.portal}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
