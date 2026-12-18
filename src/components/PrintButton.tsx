'use client';
import { Printer } from 'lucide-react';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export function PrintButton() {
  const tr = getTranslations(useRivetLocale());
  return (
    <button type="button" className="btn-ghost" onClick={() => window.print()}>
      <Printer className="h-4 w-4 text-cobalttext" aria-hidden />
      {tr.common.printPdf}
    </button>
  );
}
