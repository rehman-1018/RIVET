'use client';
import { Compass, Sparkles } from 'lucide-react';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export function ReplayIntroButton({ label }: { label?: string }) {
  const tr = getTranslations(useRivetLocale());
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent('rivet:replay-intro'))}
      className="btn-ghost !py-1.5 !text-[12px]"
      data-testid="replay-intro"
    >
      <Sparkles className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
      <span>{label ?? tr.shell.replayIntro}</span>
    </button>
  );
}

export function TakeTourButton({ label }: { label?: string }) {
  const tr = getTranslations(useRivetLocale());
  return (
    <button
      type="button"
      onClick={() => window.dispatchEvent(new CustomEvent('rivet:open-tour'))}
      className="btn-ghost !py-1.5 !text-[12px]"
      data-testid="open-tour"
    >
      <Compass className="h-3.5 w-3.5 text-violettext" aria-hidden />
      <span>{label ?? tr.shell.productTour}</span>
    </button>
  );
}
