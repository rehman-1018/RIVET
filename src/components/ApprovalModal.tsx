'use client';
import { useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { UserCheck, Check, X, Clock, MapPin, Building2, Mail } from 'lucide-react';
import { ALL_ROLES } from '@/lib/users';
import { decideRegistrationAction } from '@/app/admin-actions';
import { useFocusTrap } from '@/lib/use-focus-trap';
import { toast } from './Toaster';
import { getTranslations, formatDateTimeLocalized, tpl, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import type { StoreLite } from '@/lib/dashboard';

export interface PendingApprovalItem {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  requested_role: string;
  city: string;
  requested_region: string | null;
  requested_store_id: string | null;
  reason: string | null;
  status: string;
  created_at: string;
  stores?: { store_code: string; store_name: string } | null;
}

export function ApprovalModal({
  requests,
  isAdmin,
  stores,
  onHandled,
  initialLocale = 'en',
}: {
  requests: PendingApprovalItem[];
  isAdmin: boolean;
  stores: StoreLite[];
  onHandled: (requestId: string) => void;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  const t = getTranslations(locale);
  const [minimised, setMinimised] = useState(false);
  const [rejectReason, setRejectReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const dialogRef = useRef<HTMLDivElement>(null);

  const current = requests[0];
  useFocusTrap(!minimised && !!current, dialogRef, { onEscape: () => setMinimised(true) });
  if (!current) return null;

  const allowedRoles = isAdmin ? ALL_ROLES : (['analyst', 'store_ops', 'viewer'] as const);
  const regions = [...new Set(stores.map((s) => s.region))].sort();
  const roleText = (r: string) => t.enums.role[r as keyof typeof t.enums.role] ?? r;

  const submitDecision = (fd: FormData) => {
    setError(null);
    start(async () => {
      const res = await decideRegistrationAction({}, fd);
      if (res.error) {
        setError(res.error);
        toast({ type: 'error', message: res.error });
        if (/already been handled/i.test(res.error)) {
          onHandled(current.id);
        }
        return;
      }
      toast({ type: 'success', message: res.message ?? t.chrome.approvalModal.saved });
      setRejectReason('');
      onHandled(current.id);
    });
  };

  if (minimised) {
    return (
      <div
        role="status"
        className="alert-in fixed bottom-16 right-4 z-40 rounded-card border border-amber bg-surface px-4 py-2.5 text-[13px] font-semibold text-ink shadow-lift"
        data-testid="approval-banner"
      >
        <button type="button" onClick={() => setMinimised(false)} className="flex items-center gap-2 text-left">
          <UserCheck className="h-4 w-4 text-ambertext" aria-hidden />
          <span>
            {tpl(t.chrome.approvalModal.bannerText, { count: requests.length })}: {current.full_name}
          </span>
          <span className="text-cobalttext underline">{t.chrome.approvalModal.reviewBtn}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 grid place-items-center bg-inknavy/70 p-4 backdrop-blur-sm"
      data-testid="approval-modal"
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="approval-modal-title"
        className="panel alert-in w-full max-w-xl overflow-hidden border-2 border-amber shadow-lift"
      >
        <div className="flex items-center gap-2.5 border-b border-amber/35 bg-amber/20 px-5 py-3 text-ink">
          <UserCheck className="h-5 w-5 text-ambertext" aria-hidden />
          <span id="approval-modal-title" className="text-[13px] font-extrabold uppercase tracking-[0.1em] text-ambertext">
            {t.chrome.approvalModal.title}
          </span>
          {requests.length > 1 && (
            <span className="ml-auto rounded-full border border-amber/40 bg-surface px-2.5 py-0.5 text-[11px] font-bold">
              {tpl(t.chrome.approvalModal.counter, { current: 1, total: requests.length })}
            </span>
          )}
          <button
            type="button"
            onClick={() => setMinimised(true)}
            aria-label={t.common.close}
            className="ml-auto rounded-lg p-1 text-slate hover:bg-surface/60 hover:text-ink"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>

        <div className="space-y-4 p-5">
          <p className="text-[13.5px] text-slate">{t.chrome.approvalModal.subtitle}</p>

          <dl className="grid gap-3 rounded-xl border border-line bg-elevated/55 p-4 text-[12.5px] sm:grid-cols-2">
            <div>
              <dt className="eyebrow">{t.chrome.approvalModal.fullName}</dt>
              <dd className="mt-0.5 text-[14px] font-bold text-ink">{current.full_name}</dd>
            </div>
            <div>
              <dt className="eyebrow flex items-center gap-1">
                <Mail className="h-3 w-3" aria-hidden />
                {t.chrome.approvalModal.email}
              </dt>
              <dd className="mt-0.5 truncate font-semibold text-ink">{current.email}</dd>
            </div>
            <div>
              <dt className="eyebrow">{t.chrome.approvalModal.requestedRole}</dt>
              <dd className="mt-0.5">
                <span className="rounded-full border border-cobalt/35 bg-cobalt/15 px-2.5 py-0.5 text-[11px] font-bold uppercase text-cobalttext">
                  {roleText(current.requested_role)}
                </span>
              </dd>
            </div>
            <div>
              <dt className="eyebrow flex items-center gap-1">
                <MapPin className="h-3 w-3" aria-hidden />
                {t.chrome.approvalModal.cityRegion}
              </dt>
              <dd className="mt-0.5 font-semibold text-ink">
                {current.city}
                {current.requested_region ? ` · ${t.regions[current.requested_region] ?? current.requested_region}` : ''}
              </dd>
            </div>
            {current.stores && (
              <div>
                <dt className="eyebrow flex items-center gap-1">
                  <Building2 className="h-3 w-3" aria-hidden />
                  {t.chrome.approvalModal.requestedStore}
                </dt>
                <dd className="mt-0.5 font-semibold text-ink">
                  {current.stores.store_code} · {current.stores.store_name.replace('Demo Mart ', '')}
                </dd>
              </div>
            )}
            <div>
              <dt className="eyebrow flex items-center gap-1">
                <Clock className="h-3 w-3" aria-hidden />
                {t.chrome.approvalModal.registeredAt}
              </dt>
              <dd className="mt-0.5 font-mono text-[11.5px] text-ink">{formatDateTimeLocalized(current.created_at, locale)}</dd>
            </div>
            {current.reason && (
              <div className="sm:col-span-2">
                <dt className="eyebrow">{t.chrome.approvalModal.reasonProvided}</dt>
                <dd className="mt-0.5 text-ink">{current.reason}</dd>
              </div>
            )}
          </dl>

          <form action={submitDecision} className="space-y-3">
            <input type="hidden" name="requestId" value={current.id} />
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="eyebrow">{t.chrome.approvalModal.grantRole}</span>
                <select
                  name="approvedRole"
                  defaultValue={allowedRoles.includes(current.requested_role as any) ? current.requested_role : 'store_ops'}
                  className="field mt-1 w-full !py-2 text-[13px]"
                >
                  {allowedRoles.map((r) => (
                    <option key={r} value={r}>
                      {roleText(r)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="block">
                <span className="eyebrow">{t.chrome.approvalModal.assignRegion}</span>
                <select name="region" defaultValue={current.requested_region ?? ''} className="field mt-1 w-full !py-2 text-[13px]">
                  <option key="__unscoped" value="">{t.chrome.approvalModal.networkUnscoped}</option>
                  {regions.map((r) => (
                    <option key={r} value={r}>
                      {t.regions[r] ?? r}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {stores.length > 0 && (
              <label className="block">
                <span className="eyebrow">{t.chrome.approvalModal.assignStore}</span>
                <select name="storeId" defaultValue={current.requested_store_id ?? ''} className="field mt-1 w-full !py-2 text-[13px]">
                  <option key="__unscoped" value="">{t.chrome.approvalModal.networkUnscoped}</option>
                  {stores.map((s) => (
                    <option key={s.id ?? s.store_code} value={s.id ?? ''}>
                      {s.store_code} · {s.store_name.replace('Demo Mart ', '')} ({t.regions[s.region] ?? s.region})
                    </option>
                  ))}
                </select>
              </label>
            )}

            <input
              name="reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder={t.chrome.approvalModal.decisionNotePlaceholder}
              className="field w-full text-[13px]"
            />

            {error && <div className="rounded-lg border border-coral/35 bg-coral/10 px-3 py-2 text-[12.5px] text-coraltext">{error}</div>}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="submit"
                name="decision"
                value="approved"
                disabled={pending}
                data-testid="approve-request-btn"
                className="btn-primary inline-flex items-center gap-1.5"
              >
                <Check className="h-4 w-4" aria-hidden />
                {pending ? t.common.saving : t.chrome.approvalModal.accept}
              </button>
              <button
                type="submit"
                name="decision"
                value="rejected"
                disabled={pending}
                data-testid="reject-request-btn"
                className="btn-danger inline-flex items-center gap-1.5"
              >
                <X className="h-4 w-4" aria-hidden />
                {t.chrome.approvalModal.reject}
              </button>
              <Link href="/users" onClick={() => setMinimised(true)} className="btn-ghost ml-auto text-[12.5px]">
                {t.chrome.approvalModal.openTeamPage}
              </Link>
              <button type="button" onClick={() => setMinimised(true)} className="btn-ghost text-[12.5px]">
                {t.chrome.approvalModal.minimise}
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
