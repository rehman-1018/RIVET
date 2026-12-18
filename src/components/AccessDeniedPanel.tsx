import Link from 'next/link';
import { ShieldAlert, ArrowLeft } from 'lucide-react';
import { getTranslations, tpl, type RivetLocale } from '@/lib/i18n-core';

export function AccessDeniedPanel({
  locale = 'en',
  deniedTarget,
  reason,
  returnHref = '/dashboard',
}: {
  locale?: RivetLocale;
  deniedTarget: string;
  reason: 'store_locked' | 'region_locked' | 'outside_company';
  returnHref?: string;
}) {
  const t = getTranslations(locale);
  const msg =
    reason === 'store_locked'
      ? tpl(t.auth.gates.accessDeniedStoreLocked, { target: deniedTarget })
      : reason === 'region_locked'
        ? tpl(t.auth.gates.accessDeniedRegionLocked, { target: deniedTarget })
        : tpl(t.auth.gates.accessDeniedCompanyBoundary, { target: deniedTarget });

  return (
    <section
      className="mx-auto my-10 max-w-xl rounded-card border border-coral/40 bg-surface p-7 shadow-card"
      role="alert"
      data-testid="access-denied-panel"
    >
      <div className="flex items-start gap-4">
        <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-coral/40 bg-coral/15 text-coraltext">
          <ShieldAlert className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="eyebrow text-coraltext">{t.auth.gates.accessDeniedEyebrow}</div>
          <h2 className="mt-1 text-[20px] font-extrabold tracking-tight text-ink">{t.auth.gates.accessDeniedTitle}</h2>
          <p className="mt-2 text-[13.5px] leading-relaxed text-slate">{msg}</p>
          <div className="mt-5">
            <Link href={returnHref} className="btn-primary inline-flex items-center gap-2 text-[13px]">
              <ArrowLeft className="h-4 w-4" aria-hidden />
              {t.auth.gates.returnAuthorizedBtn}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
