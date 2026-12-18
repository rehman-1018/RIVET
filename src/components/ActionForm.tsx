'use client';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { ArrowRight, CheckCircle2 } from 'lucide-react';
import type { FormState } from '@/lib/ops';
import { toast } from './Toaster';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export const SLOW_MS = 12_000;

function Submit({
  label,
  ghost,
  danger,
  confirmMessage,
}: {
  label: string;
  ghost?: boolean;
  danger?: boolean;
  confirmMessage?: string;
}) {
  const tr = getTranslations(useRivetLocale());
  const { pending } = useFormStatus();
  const [slow, setSlow] = useState(false);
  const [armed, setArmed] = useState(false);

  useEffect(() => {
    if (!pending) {
      setSlow(false);
      return;
    }
    const t = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(t);
  }, [pending]);

  const cls = danger ? 'btn-danger' : ghost ? 'btn-ghost' : 'btn';

  if (confirmMessage && !armed) {
    return (
      <button type="button" onClick={() => setArmed(true)} disabled={pending} className={`${cls} disabled:opacity-50`}>
        {label}
      </button>
    );
  }

  return (
    <>
      {confirmMessage && armed ? (
        <span className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-coral/40 bg-coral/10 px-2.5 py-1 text-[12px]">
          <span className="font-semibold text-ink">{confirmMessage}</span>
          <button type="submit" disabled={pending} className="btn-danger !min-h-[28px] !px-2.5 !py-1 !text-[12px]">
            {pending ? tr.common.saving : tr.common.confirm}
          </button>
          <button type="button" onClick={() => setArmed(false)} disabled={pending} className="btn-ghost !min-h-[28px] !px-2.5 !py-1 !text-[12px]">
            {tr.common.cancel}
          </button>
        </span>
      ) : (
        <button disabled={pending} className={`${cls} disabled:opacity-50`}>
          {pending ? tr.common.saving : label}
        </button>
      )}
      {pending && slow && (
        <p role="alert" className="mt-1 text-[12px] font-semibold text-ambertext">
          {tr.common.takingLonger}{' '}
          <button type="button" className="underline" onClick={() => window.location.reload()}>
            {tr.common.reloadToCheck}
          </button>
        </p>
      )}
    </>
  );
}

/** Wraps a server action with pending, success and error feedback. */
export function ActionForm({
  action,
  label,
  children,
  className = '',
  ghost,
  danger,
  confirmMessage,
  nextStep,
  onSuccess,
}: {
  action: (s: FormState, fd: FormData) => Promise<FormState>;
  label: string;
  children: ReactNode;
  className?: string;
  ghost?: boolean;
  danger?: boolean;
  confirmMessage?: string;
  nextStep?: { label: string; href: string };
  onSuccess?: (message: string) => void;
}) {
  const withToast = async (prev: FormState, fd: FormData) => {
    const r = await action(prev, fd);
    if (r.ok) {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('rivet:sync-notifications'));
      }
      if (r.message) {
        toast({ type: 'success', message: r.message });
        onSuccess?.(r.message);
      }
    } else if (r.error) {
      toast({ type: 'error', message: r.error });
    }
    return r;
  };
  const [state, formAction] = useActionState(withToast, {} as FormState);
  return (
    <form action={formAction} className={className}>
      {children}
      <Submit label={label} ghost={ghost} danger={danger} confirmMessage={confirmMessage} />
      {state.error && (
        <p role="alert" className="mt-1 text-[12px] font-semibold text-coraltext">
          {state.error}
        </p>
      )}
      {state.ok && (
        <div role="status" className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-mint/40 bg-mint/10 px-2.5 py-1.5 text-[12px]">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-teal" aria-hidden />
          <span className="font-semibold text-teal">{state.message}</span>
          {nextStep && (
            <Link
              href={nextStep.href}
              className="ml-auto inline-flex items-center gap-1 rounded-md border border-mint/40 bg-bg/70 px-2 py-0.5 text-[11px] font-semibold text-accent hover:bg-surface2"
            >
              <span>{nextStep.label}</span>
              <ArrowRight className="h-3 w-3" aria-hidden />
            </Link>
          )}
        </div>
      )}
    </form>
  );
}
