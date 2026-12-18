import { getTranslations, type RivetLocale } from '@/lib/i18n-core';

export function Planned({ title, locale = 'en' }: { title?: string; locale?: RivetLocale }) {
  const tr = getTranslations(locale);
  return (
    <div className="panel p-6">
      <div className="eyebrow">{title ?? tr.common.notBuiltTitle}</div>
      <p className="mt-2 text-sm text-slate">{tr.common.notBuiltBody}</p>
    </div>
  );
}
