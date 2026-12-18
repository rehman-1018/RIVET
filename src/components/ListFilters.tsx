import { CATEGORIES } from '@/engine';
import { getCategoryLabel } from '@/lib/category-labels';
import { DEPARTMENTS, SEVERITIES, STATUSES, type Filters } from '@/lib/filters';
import { getTranslations, type RivetLocale } from '@/lib/i18n-core';

/** GET form: every control changes the URL, which re-runs the server query. Works without client JS. */
export function ListFilters({
  f,
  action,
  sorts,
  hideStatus,
  hidden = {},
  sortValue,
  locale = 'en',
}: {
  f: Filters;
  action: string;
  sorts?: { value: string; label: string }[];
  hideStatus?: boolean;
  hidden?: Record<string, string>;
  sortValue?: string;
  locale?: RivetLocale;
}) {
  const tr = getTranslations(locale);
  const sel = 'field !min-h-[36px] w-full min-w-0 !py-1.5 !text-[12.5px] sm:w-auto';
  return (
    <form
      action={action}
      method="get"
      className="mb-3 grid grid-cols-1 gap-2.5 sm:flex sm:flex-wrap sm:items-end"
      aria-label={tr.common.filtersAria}
    >
      {f.region && <input type="hidden" name="region" value={f.region} />}
      {f.store && <input type="hidden" name="store" value={f.store} />}
      <input type="hidden" name="range" value={f.range} />
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <label className="flex min-w-0 flex-col gap-1">
        <span className="eyebrow">{tr.common.search}</span>
        <input name="q" defaultValue={f.q} placeholder={tr.incidents.searchPlaceholder} className={`${sel} sm:w-[190px]`} />
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className="eyebrow">{tr.common.severityLabel}</span>
        <select name="severity" defaultValue={f.severity ?? ''} className={sel}>
          <option value="">{tr.common.all}</option>
          {SEVERITIES.map((s) => (
            <option key={s} value={s}>
              {tr.enums.severity[s as keyof typeof tr.enums.severity] ?? s}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className="eyebrow">{tr.common.departmentLabel}</span>
        <select name="department" defaultValue={f.department ?? ''} className={sel}>
          <option value="">{tr.common.all}</option>
          {DEPARTMENTS.map((s) => (
            <option key={s} value={s}>
              {tr.enums.department[s] ?? s}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1">
        <span className="eyebrow">{tr.common.categoryLabel}</span>
        <select name="category" defaultValue={f.category ?? ''} className={sel}>
          <option value="">{tr.common.all}</option>
          {CATEGORIES.filter((c) => c !== 'other').map((c) => (
            <option key={c} value={c}>
              {getCategoryLabel(c, locale)}
            </option>
          ))}
        </select>
      </label>
      {!hideStatus && (
        <label className="flex min-w-0 flex-col gap-1">
          <span className="eyebrow">{tr.common.statusLabel}</span>
          <select name="status" defaultValue={f.status} className={sel}>
            <option value="active">{tr.common.active}</option>
            <option value="all">{tr.common.all}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {tr.enums.status[s as keyof typeof tr.enums.status] ?? s}
              </option>
            ))}
          </select>
        </label>
      )}
      {sorts && (
        <label className="flex min-w-0 flex-col gap-1">
          <span className="eyebrow">{tr.common.sortByLabel}</span>
          <select name="sort" defaultValue={sortValue ?? f.sort} className={sel}>
            {sorts.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2 sm:contents">
        <button className="btn flex-1 !py-1.5 sm:flex-initial">{tr.common.applyFilters}</button>
        <a href={action} className="btn-ghost flex-1 !py-1.5 sm:flex-initial">
          {tr.common.reset}
        </a>
      </div>
    </form>
  );
}
