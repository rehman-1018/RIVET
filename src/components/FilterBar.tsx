'use client';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useMemo } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { RANGES } from '@/lib/filters';
import type { StoreLite } from '@/lib/dashboard';
import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import { localizeStoreName } from '@/lib/i18n/localize-data';

export function FilterBar({ stores }: { stores: StoreLite[] }) {
  const activeLocale = useRivetLocale();
  const tr = getTranslations(activeLocale);
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const set = useCallback(
    (key: string, value: string) => {
      const next = new URLSearchParams(sp.toString());
      if (value) next.set(key, value);
      else next.delete(key);
      if (key === 'region') next.delete('store');
      next.delete('page');
      router.push(`${path}?${next.toString()}`);
    },
    [router, path, sp],
  );
  const regions = useMemo(() => [...new Set(stores.map((s) => s.region))].sort(), [stores]);
  const region = sp.get('region') ?? '';
  const visible = useMemo(() => stores.filter((s) => !region || s.region === region), [stores, region]);

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={tr.common.filtersAria}>
      <span className="hidden items-center gap-1.5 pr-1 text-[11px] font-bold uppercase tracking-[0.12em] text-slate sm:inline-flex">
        <SlidersHorizontal className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
        {tr.shell.filterScope}
      </span>
      <select
        aria-label={tr.common.regionLabel}
        className="field min-w-0 max-w-full flex-1 basis-[110px] !min-h-[36px] !py-1 !text-[12.5px] sm:flex-initial"
        value={region}
        onChange={(e) => set('region', e.target.value)}
      >
        <option value="">{tr.shell.allRegions}</option>
        {regions.map((r) => (
          <option key={r} value={r}>
            {tr.regions[r] ?? r}
          </option>
        ))}
      </select>
      <select
        aria-label={tr.common.storeLabel}
        className="field min-w-0 max-w-full flex-1 basis-[130px] !min-h-[36px] !py-1 !text-[12.5px] sm:max-w-[200px] sm:flex-initial"
        value={sp.get('store') ?? ''}
        onChange={(e) => set('store', e.target.value)}
      >
        <option value="">{tr.shell.allStores}</option>
        {visible.map((s) => (
          <option key={s.store_code} value={s.store_code}>
            {s.store_code} · {localizeStoreName(s.store_name.replace('Demo Mart ', ''), activeLocale)}
          </option>
        ))}
      </select>
      <select
        aria-label={tr.common.timeRangeLabel}
        className="field min-w-0 max-w-full flex-1 basis-[120px] !min-h-[36px] !py-1 !text-[12.5px] sm:flex-initial"
        value={sp.get('range') ?? '30d'}
        onChange={(e) => set('range', e.target.value)}
      >
        {Object.keys(RANGES).map((r) => (
          <option key={r} value={r}>
            {r === '365d'
              ? tr.common.last12Months
              : tpl(tr.common.lastNDays, { days: RANGES[r as keyof typeof RANGES] })}
          </option>
        ))}
      </select>
    </div>
  );
}
