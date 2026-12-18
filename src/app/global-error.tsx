'use client';

import { useEffect } from 'react';
import { AlertTriangle, LayoutDashboard, RotateCcw } from 'lucide-react';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import './globals.css';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useRivetLocale('en');
  const tr = getTranslations(locale);

  useEffect(() => {
    try {
      const pref = localStorage.getItem('rivet.theme');
      const resolved =
        pref === 'light' || pref === 'dark'
          ? pref
          : pref === 'system' && window.matchMedia?.('(prefers-color-scheme: light)').matches
            ? 'light'
            : 'dark';
      document.documentElement.dataset.theme = resolved;
    } catch {
      document.documentElement.dataset.theme = 'dark';
    }
  }, []);

  return (
    <html lang={locale} data-theme="dark">
      <body className="min-h-screen bg-canvas font-sans text-ink antialiased">
        <main className="mx-auto flex min-h-screen w-full max-w-xl items-center justify-center px-4 py-10">
          <section
            role="alert"
            aria-labelledby="global-error-title"
            className="panel w-full min-w-0 overflow-hidden border-t-2 border-t-coral p-6 sm:p-7"
          >
            <div className="flex items-start gap-3">
              <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-coral/40 bg-coral/15 text-coraltext">
                <AlertTriangle className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <div className="eyebrow text-coraltext">{tr.errors.globalEyebrow}</div>
                <h1
                  id="global-error-title"
                  className="mt-1 font-sans text-[22px] font-extrabold leading-tight tracking-tight text-ink"
                >
                  {tr.errors.globalTitle}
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
              <button type="button" onClick={() => reset()} className="btn w-full sm:w-auto">
                <RotateCcw className="h-4 w-4" aria-hidden />
                {tr.errors.tryAgain}
              </button>
              <a href="/dashboard" className="btn-ghost w-full sm:w-auto">
                <LayoutDashboard className="h-4 w-4 text-cobalttext" aria-hidden />
                {tr.errors.backCommandCenter}
              </a>
            </div>
          </section>
        </main>
      </body>
    </html>
  );
}
