import Link from 'next/link';
import { getTranslations, tpl, type RivetLocale } from '@/lib/i18n-core';

export function Pager({
  page,
  pages,
  href,
  locale = 'en',
}: {
  page: number;
  pages: number;
  href: (p: number) => string;
  locale?: RivetLocale;
}) {
  if (pages <= 1) return null;
  const tr = getTranslations(locale);
  return (
    <div className="flex items-center justify-between border-t border-line px-4 py-2.5 text-[12px]">
      <span className="text-slate">{tpl(tr.common.pageOf, { page, pages })}</span>
      <div className="flex gap-2">
        {page > 1 ? (
          <Link className="btn-ghost !py-1.5" href={href(page - 1)}>
            {tr.common.previous}
          </Link>
        ) : (
          <span className="btn-ghost !py-1.5 opacity-40">{tr.common.previous}</span>
        )}
        {page < pages ? (
          <Link className="btn-ghost !py-1.5" href={href(page + 1)}>
            {tr.common.next}
          </Link>
        ) : (
          <span className="btn-ghost !py-1.5 opacity-40">{tr.common.next}</span>
        )}
      </div>
    </div>
  );
}
