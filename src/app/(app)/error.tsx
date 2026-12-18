'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle, LayoutDashboard, RotateCcw } from 'lucide-react';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const tr = getTranslations(useRivetLocale());

  useEffect(() => {
    if (!error) return;
    console.error('[RIVET AppError]', error.digest ?? error.name);
    const isChunkError =
      error.name === 'ChunkLoadError' ||
      /loading chunk|failed to fetch dynamically imported module|chunkloaderror/i.test(error.message ?? '');
    if (isChunkError) {
      try {
        if (sessionStorage.getItem('rivet.chunk.reload') !== '1') {
          sessionStorage.setItem('rivet.chunk.reload', '1');
          window.location.reload();
        }
      } catch {
        /* ignore storage restrictions */
      }
    }
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[55vh] w-full max-w-xl items-center justify-center px-2 py-8">
      <section
        role="alert"
        aria-labelledby="app-error-title"
        className="panel w-full min-w-0 overflow-hidden border-t-2 border-t-coral p-6 sm:p-7"
      >
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-coral/40 bg-coral/15 text-coraltext">
            <AlertTriangle className="h-5 w-5" aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="eyebrow text-coraltext">{tr.errors.appEyebrow}</div>
            <h1 id="app-error-title" className="mt-1 font-sans text-[22px] font-extrabold leading-tight tracking-tight text-ink">
              {tr.errors.appTitle}
            </h1>
            <p className="mt-2 text-[13.5px] leading-relaxed text-slate">{tr.errors.appDesc}</p>
            {error?.digest && (
              <p className="mt-2 font-mono text-[11.5px] text-slate">
                {tr.errors.referenceLabel} {error.digest}
              </p>
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => {
              try {
                sessionStorage.removeItem('rivet.chunk.reload');
              } catch {
                /* ignore */
              }
              reset();
            }}
            className="btn w-full sm:w-auto"
          >
            <RotateCcw className="h-4 w-4" aria-hidden />
            {tr.errors.tryAgain}
          </button>
          <Link href="/dashboard" className="btn-ghost w-full sm:w-auto">
            <LayoutDashboard className="h-4 w-4 text-cobalttext" aria-hidden />
            {tr.errors.backCommandCenter}
          </Link>
        </div>
      </section>
    </div>
  );
}
