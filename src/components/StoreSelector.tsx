'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { Building2, RefreshCw, Search, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { getTranslations, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import { localizeCityName, localizeStoreName } from '@/lib/i18n/localize-data';

export interface StoreSelectorOption {
  id: string;
  company_id?: string | null;
  store_code: string;
  store_name: string;
  region: string;
  city?: string | null;
}

export function StoreSelector({
  name = 'requestedStoreId',
  companyId,
  value,
  onChange,
  required = false,
  disabled = false,
  stores: staticStores,
  label,
  errorText,
  initialLocale = 'en',
  testId = 'store-selector',
}: {
  name?: string;
  companyId?: string | null;
  value?: string;
  onChange?: (storeId: string, store: StoreSelectorOption | null) => void;
  required?: boolean;
  disabled?: boolean;
  stores?: StoreSelectorOption[];
  label?: string;
  errorText?: string | null;
  initialLocale?: RivetLocale;
  testId?: string;
}) {
  const inputId = useId();
  const locale = useRivetLocale(initialLocale);
  const t = getTranslations(locale);

  const [selectedId, setSelectedId] = useState(value ?? '');
  const [search, setSearch] = useState('');
  const [fetchedStores, setFetchedStores] = useState<StoreSelectorOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [networkErr, setNetworkErr] = useState(false);

  const activeValue = value !== undefined ? value : selectedId;

  const loadStores = useCallback(
    async (cId: string | null | undefined, signal?: AbortSignal) => {
      if (staticStores !== undefined) return;
      if (!cId) {
        setFetchedStores([]);
        setNetworkErr(false);
        setLoading(false);
        return;
      }
      setLoading(true);
      setNetworkErr(false);
      try {
        const res = await fetch(`/api/auth/stores?companyId=${encodeURIComponent(cId)}`, { signal });
        const json = (await res.json()) as { ok?: boolean; stores?: StoreSelectorOption[]; degraded?: boolean };
        if (!signal?.aborted) {
          setFetchedStores(Array.isArray(json.stores) ? json.stores : []);
          setNetworkErr(!res.ok || !json.ok || Boolean(json.degraded));
        }
      } catch {
        if (!signal?.aborted) {
          setFetchedStores([]);
          setNetworkErr(true);
        }
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [staticStores],
  );

  useEffect(() => {
    if (staticStores !== undefined) return;
    const ctrl = new AbortController();
    void loadStores(companyId, ctrl.signal);
    return () => ctrl.abort();
  }, [staticStores, companyId, loadStores]);

  const pool = useMemo(() => {
    const base = staticStores ?? fetchedStores;
    if (!companyId) return base;
    return base.filter((s) => !s.company_id || s.company_id === companyId);
  }, [staticStores, fetchedStores, companyId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter((s) =>
      `${s.store_code} ${s.store_name} ${s.city ?? ''} ${s.region}`.toLowerCase().includes(q),
    );
  }, [pool, search]);

  const handleSelect = (nextId: string) => {
    if (value === undefined) setSelectedId(nextId);
    const match = pool.find((s) => s.id === nextId) ?? null;
    onChange?.(nextId, match);
  };

  // Clear stale selection if company changed and store no longer belongs to that company
  useEffect(() => {
    if (!activeValue || loading) return;
    if (pool.length > 0 && !pool.some((s) => s.id === activeValue)) {
      handleSelect('');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [companyId, pool.length]);

  const selectedStore = pool.find((s) => s.id === activeValue) ?? null;
  const needCompanyFirst = staticStores === undefined && !companyId;

  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="eyebrow">
          {label ?? t.auth.storeSelector.label}
        </label>
        {selectedStore && (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-teal">
            <CheckCircle2 className="h-3 w-3" aria-hidden />
            {selectedStore.store_code}
          </span>
        )}
      </div>

      {!needCompanyFirst && !loading && pool.length > 0 && !disabled && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate" aria-hidden />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t.auth.storeSelector.searchPlaceholder}
            aria-label={t.auth.storeSelector.searchPlaceholder}
            className="input h-9 pl-8 text-[12.5px]"
            data-testid={`${testId}-search`}
          />
        </div>
      )}

      <div className="relative">
        <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
        <select
          id={inputId}
          name={name}
          value={activeValue}
          onChange={(e) => handleSelect(e.target.value)}
          required={required}
          disabled={disabled || needCompanyFirst || loading || pool.length === 0}
          className={`input h-10 pl-9 text-[13px] ${errorText ? 'border-coral/60' : ''}`}
          data-testid={`${testId}-select`}
        >
          <option value="">
            {needCompanyFirst
              ? t.auth.storeSelector.selectCompanyFirst
              : loading
                ? t.auth.storeSelector.loadingStores
                : pool.length === 0
                  ? t.auth.storeSelector.emptyForCompany
                  : filtered.length === 0
                    ? t.auth.storeSelector.noMatches
                    : t.auth.storeSelector.selectStorePlaceholder}
          </option>
          {filtered.map((s) => (
            <option key={s.id} value={s.id}>
              {s.store_code} · {localizeStoreName(s.store_name.replace('Demo Mart ', ''), locale)} — {s.city ? localizeCityName(s.city, locale) : ''} ({t.regions[s.region] ?? s.region})
            </option>
          ))}
        </select>
      </div>

      {networkErr && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-coral/35 bg-coral/10 px-3 py-2 text-[12px] text-coraltext" role="alert">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
            {t.auth.storeSelector.networkError}
          </span>
          <button
            type="button"
            onClick={() => void loadStores(companyId)}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold underline hover:no-underline"
          >
            <RefreshCw className="h-3 w-3" aria-hidden />
            {t.common.retry}
          </button>
        </div>
      )}

      {!needCompanyFirst && !loading && !networkErr && pool.length === 0 && (
        <div
          className="rounded-lg border border-amber/40 bg-amber/10 px-3 py-2.5 text-[12px] text-ambertext"
          data-testid={`${testId}-empty`}
        >
          <div className="font-bold">{t.auth.storeSelector.emptyForCompany}</div>
          <div className="mt-0.5 opacity-90">{t.auth.storeSelector.emptyForCompanyHint}</div>
        </div>
      )}

      {errorText && (
        <p className="text-[12px] font-semibold text-coraltext" role="alert">
          {errorText}
        </p>
      )}
    </div>
  );
}
