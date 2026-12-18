'use client';

import { useState } from 'react';
import { ActionForm } from './ActionForm';
import type { FormState } from '@/lib/ops';
import { getTranslations, useRivetLocale } from '@/lib/i18n';
import { Building2, Copy, Check, SlidersHorizontal, QrCode } from 'lucide-react';
import { StoreQrCard } from './StoreQrCard';

export interface AdminStoreRow {
  id: string;
  store_code: string;
  store_name: string;
  region: string;
  city: string;
  qr_token?: string | null;
  avg_weekly_footfall?: number | null;
}

export function AdminConfigPanels({
  stores,
  cfg,
  companyName = 'RIVET Retail Network',
  companyQrToken = 'QR-RIVET-CORE',
  manageStoreAction,
  updateDetectionConfigAction,
}: {
  stores: AdminStoreRow[];
  cfg: Record<string, number> | null;
  companyName?: string;
  companyQrToken?: string;
  manageStoreAction: (prev: FormState, fd: FormData) => Promise<FormState>;
  updateDetectionConfigAction: (prev: FormState, fd: FormData) => Promise<FormState>;
}) {
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  async function copyQrLink(storeCode: string, token: string) {
    const url = `${window.location.origin}/qr/${encodeURIComponent(token)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedCode(storeCode);
      setTimeout(() => setCopiedCode((prev) => (prev === storeCode ? null : prev)), 2000);
    } catch {
      /* clipboard permission optional */
    }
  }

  return (
    <div id="org-config" className="grid gap-6 lg:col-span-2 lg:grid-cols-2">
      <section className="panel fade-in p-5">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div>
            <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
              <Building2 className="h-3.5 w-3.5" aria-hidden />
              {tr.settings.storeQrTitle}
            </div>
            <h2 className="panel-title mt-0.5">{tr.settings.storeQrSub} ({stores.length})</h2>
          </div>
        </div>

        <ActionForm action={manageStoreAction} label={tr.settings.saveStoreBtn} className="mb-4 grid gap-2.5 rounded-xl border border-line bg-elevated/45 p-3.5 sm:grid-cols-2">
          <div className="sm:col-span-2 text-[12px] font-semibold text-ink">{tr.settings.storeQrSub}</div>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.storeCodeInput}</span>
            <input
              name="storeCode"
              required
              maxLength={16}
              pattern="[A-Za-z0-9_-]{3,16}"
              placeholder="e.g. BLR-08"
              className="field mt-1 w-full uppercase"
            />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.storeNameInput}</span>
            <input name="storeName" required maxLength={120} placeholder="e.g. Koramangala Flagship" className="field mt-1 w-full" />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.regionInput}</span>
            <select name="region" defaultValue="South" className="field mt-1 w-full">
              {(['North', 'South', 'East', 'West', 'Central'] as const).map((r) => (
                <option key={r} value={r}>
                  {tr.regions[r]}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.cityInput}</span>
            <input name="city" required maxLength={80} placeholder="e.g. Bengaluru" className="field mt-1 w-full" />
          </label>
          <label className="block text-[12px] sm:col-span-2">
            <span className="eyebrow">{tr.settings.footfallInput}</span>
            <input name="avgWeeklyFootfall" type="number" min={100} max={250000} placeholder="e.g. 8500" className="field mt-1 w-full" />
          </label>
        </ActionForm>

        <div className="mb-4">
          <StoreQrCard
            companyName={companyName}
            companyQrToken={companyQrToken}
            branchCount={stores.length}
            compact
          />
        </div>

        <div className="max-h-[260px] overflow-y-auto rounded-lg border border-line">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr>
                <th className="th">{tr.common.storeLabel}</th>
                <th className="th">{tr.common.regionLabel} / {tr.settings.cityInput}</th>
                <th className="th">{tr.settings.colQrFeedback}</th>
              </tr>
            </thead>
            <tbody>
              {stores.map((s) => {
                const qr = s.qr_token || `QR-${s.store_code}`;
                return (
                  <tr key={s.id}>
                    <td className="td">
                      <div className="font-mono font-bold text-ink">{s.store_code}</div>
                      <div className="text-[11.5px] text-slate">{s.store_name}</div>
                    </td>
                    <td className="td text-slate">
                      {(tr.regions as Record<string, string>)[s.region] ?? s.region} · {s.city}
                      {s.avg_weekly_footfall ? <div className="text-[11px]">{s.avg_weekly_footfall.toLocaleString('en-IN')}</div> : null}
                    </td>
                    <td className="td">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <a
                          href={`/qr/${encodeURIComponent(qr)}`}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded border border-line bg-elevated px-2 py-0.5 font-mono text-[11px] text-cobalttext hover:border-cobalt"
                        >
                          <QrCode className="h-3 w-3" aria-hidden />
                          /qr/{qr}
                        </a>
                        <button
                          type="button"
                          onClick={() => void copyQrLink(s.store_code, qr)}
                          className="rounded border border-line bg-surface px-1.5 py-0.5 text-[11px] text-slate hover:text-ink"
                          aria-label={`${tr.settings.colQrFeedback}: ${s.store_code}`}
                        >
                          {copiedCode === s.store_code ? <Check className="h-3 w-3 text-teal" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel fade-in p-5">
        <div className="mb-3">
          <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
            <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden />
            {tr.settings.calibrationTitle}
          </div>
          <h2 className="panel-title mt-0.5">{tr.settings.calibrationSub}</h2>
          <p className="mt-0.5 text-[12px] text-slate">
            {tr.settings.capNote}
          </p>
        </div>

        <ActionForm action={updateDetectionConfigAction} label={tr.settings.saveThresholdsBtn} className="grid gap-3 sm:grid-cols-2">
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.thresholdLabels.minEvidence}</span>
            <input name="minEvidence" type="number" min={2} max={20} defaultValue={cfg?.minEvidence ?? 3} className="field mt-1 w-full tabular-nums" />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.thresholdLabels.conventionalThreshold}</span>
            <input name="conventionalThreshold" type="number" min={3} max={100} defaultValue={cfg?.conventionalThreshold ?? 8} className="field mt-1 w-full tabular-nums" />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.thresholdLabels.windowH}</span>
            <input name="windowH" type="number" min={1} max={168} defaultValue={cfg?.windowH ?? 24} className="field mt-1 w-full tabular-nums" />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.thresholdLabels.gapH}</span>
            <input name="gapH" type="number" min={1} max={720} defaultValue={cfg?.gapH ?? 72} className="field mt-1 w-full tabular-nums" />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.thresholdLabels.baselineDays}</span>
            <input name="baselineDays" type="number" min={7} max={90} defaultValue={cfg?.baselineDays ?? 28} className="field mt-1 w-full tabular-nums" />
          </label>
          <label className="block text-[12px]">
            <span className="eyebrow">{tr.settings.thresholdLabels.minHistoryDays}</span>
            <input name="minHistoryDays" type="number" min={3} max={60} defaultValue={cfg?.minHistoryDays ?? 14} className="field mt-1 w-full tabular-nums" />
          </label>
          <label className="block text-[12px] sm:col-span-2">
            <span className="eyebrow">{tr.settings.thresholdLabels.nearDupSim}</span>
            <input name="nearDupSim" type="number" step="0.05" min={0.5} max={1} defaultValue={cfg?.nearDupSim ?? 0.8} className="field mt-1 w-full tabular-nums" />
          </label>
        </ActionForm>
      </section>
    </div>
  );
}
