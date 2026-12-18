'use client';

import { useState } from 'react';
import { ActionForm } from './ActionForm';
import {
  decideRegistrationAction,
  manageUserAction,
  managerManageWorkerAction,
  updatePolicyAction,
  createInvitationAction,
  revokeInvitationAction,
  manageStoreAction,
} from '@/app/admin-actions';
import { ALL_ROLES } from '@/lib/users';
import { DEPARTMENTS } from '@/lib/filters';
import { getTranslations, formatDateTimeLocalized, tpl, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import {
  Check,
  X,
  ShieldCheck,
  UserCog,
  Ban,
  RotateCcw,
  Building2,
  MailPlus,
  Copy,
  AlertTriangle,
  PlusCircle,
  QrCode,
  Users,
} from 'lucide-react';
import { StoreSelector } from './StoreSelector';
import { toast } from './Toaster';

export interface ApprovalReqRow {
  id: string;
  user_id: string;
  full_name: string;
  email: string;
  requested_role: string;
  city: string;
  requested_region: string | null;
  requested_store_id: string | null;
  reason: string | null;
  status: 'pending' | 'approved' | 'rejected';
  approved_role: string | null;
  assigned_region: string | null;
  assigned_store_id: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  created_at: string;
  designation?: string | null;
}

export interface ManagedUserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  account_status: string;
  is_active: boolean;
  scope_region: string | null;
  store_id: string | null;
  city: string | null;
  department: string | null;
  designation?: string | null;
  scope_review_required?: boolean | null;
  company_id?: string | null;
  created_at: string;
  last_active_at: string | null;
}

export interface PolicyRow {
  role_name: string;
  allow_manager_approval: boolean;
}

export interface StoreOption {
  id: string;
  company_id?: string | null;
  store_code: string;
  store_name: string;
  region: string;
  city?: string | null;
  qr_token?: string | null;
}

export interface InvitationRow {
  id: string;
  company_id: string;
  store_id: string | null;
  invited_email: string | null;
  invited_phone: string | null;
  assigned_role: string;
  designation: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

const STATUS_BADGE: Record<string, string> = {
  pending: 'border-amber/40 bg-amber/15 text-ambertext',
  approved: 'border-mint/40 bg-mint/15 text-teal',
  rejected: 'border-coral/40 bg-coral/15 text-coraltext',
  suspended: 'border-coral/45 bg-coral/20 text-coraltext',
};

export function UsersClient({
  isAdmin,
  requests,
  users,
  policies,
  stores,
  company,
  invitations = [],
  viewerStoreId = null,
  initialLocale = 'en',
}: {
  isAdmin: boolean;
  requests: ApprovalReqRow[];
  users: ManagedUserRow[];
  policies: PolicyRow[];
  stores: StoreOption[];
  company?: { id: string; name: string; company_code: string } | null;
  invitations?: InvitationRow[];
  viewerStoreId?: string | null;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  const t = getTranslations(locale);

  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'approved' | 'rejected' | 'suspended'>('all');
  const [reqFilter, setReqFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [roleView, setRoleView] = useState<'all' | 'manager' | 'store_ops'>('all');
  const [search, setSearch] = useState('');
  const [inviteRole, setInviteRole] = useState<'manager' | 'store_ops' | 'analyst'>(isAdmin ? 'manager' : 'store_ops');
  const [inviteStoreId, setInviteStoreId] = useState<string>(isAdmin ? (stores[0]?.id ?? '') : (viewerStoreId ?? stores[0]?.id ?? ''));

  const regions = [...new Set(stores.map((s) => s.region))].sort();
  const pendingReqs = requests.filter((r) => r.status === 'pending');
  const filteredReqs = requests.filter((r) => reqFilter === 'all' || r.status === reqFilter);
  const reviewUsers = isAdmin
    ? users.filter(
        (u) =>
          u.account_status === 'approved' &&
          (u.scope_review_required || ((u.role === 'manager' || u.role === 'store_ops') && !u.store_id)),
      )
    : [];

  const myStore = viewerStoreId ? stores.find((s) => s.id === viewerStoreId) ?? stores[0] : null;
  const managerCount = users.filter((u) => u.role === 'manager' && u.account_status === 'approved').length;
  const workerCount = users.filter((u) => u.role === 'store_ops' && u.account_status === 'approved').length;

  const roleText = (r: string) => t.enums.role[r as keyof typeof t.enums.role] ?? r;
  const accountStatusText = (s: string) => t.enums.accountStatus[s as keyof typeof t.enums.accountStatus] ?? s;

  const approverName = (id: string | null) => {
    if (!id) return '—';
    const match = users.find((u) => u.id === id);
    return match ? match.name : id.slice(0, 8);
  };

  const storeLabel = (id: string | null) => {
    if (!id) return t.common.all + ' / ' + t.common.none;
    const st = stores.find((s) => s.id === id);
    return st ? `${st.store_code} · ${st.store_name.replace('Demo Mart ', '')}` : id.slice(0, 8);
  };

  const filteredUsers = users.filter((u) => {
    const matchStatus = statusFilter === 'all' || u.account_status === statusFilter;
    const matchRole = roleView === 'all' || u.role === roleView;
    const q = search.trim().toLowerCase();
    const sTxt = u.store_id ? storeLabel(u.store_id) : '';
    const matchSearch =
      !q || `${u.name} ${u.email} ${u.role} ${u.designation ?? ''} ${u.scope_region ?? ''} ${u.city ?? ''} ${sTxt}`.toLowerCase().includes(q);
    return matchStatus && matchRole && matchSearch;
  });

  const allowedApprovalRoles = isAdmin ? ALL_ROLES : (['analyst', 'store_ops', 'viewer'] as const);

  return (
    <div className="space-y-6">
      {/* Top Role Header: Company Admin Overview OR Store Manager Branch Context */}
      {isAdmin ? (
        <section className="panel p-5" data-testid="company-admin-overview">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="eyebrow text-cobalttext">{t.users.companyOverviewTitle}</div>
              <h2 className="mt-1 flex flex-wrap items-center gap-2 text-[19px] font-extrabold text-ink">
                <Building2 className="h-5 w-5 text-cobalttext" aria-hidden />
                {company?.name ?? 'RIVET Retail Workspace'}
                {company?.company_code && (
                  <span className="rounded-full border border-cobalt/35 bg-cobalt/15 px-2.5 py-0.5 font-mono text-[11px] font-bold text-cobalttext">
                    {company.company_code}
                  </span>
                )}
              </h2>
            </div>
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl border border-line bg-elevated/55 px-3.5 py-2">
                <div className="text-[18px] font-extrabold text-ink">{stores.length}</div>
                <div className="text-[11px] text-slate">{t.common.storesUnit}</div>
              </div>
              <div className="rounded-xl border border-line bg-elevated/55 px-3.5 py-2">
                <div className="text-[18px] font-extrabold text-ink">{managerCount}</div>
                <div className="text-[11px] text-slate">{t.enums.role.manager}</div>
              </div>
              <div className="rounded-xl border border-line bg-elevated/55 px-3.5 py-2">
                <div className="text-[18px] font-extrabold text-ink">{workerCount}</div>
                <div className="text-[11px] text-slate">{t.enums.role.store_ops}</div>
              </div>
            </div>
          </div>

          {/* Store Directory & Quick Store Creation for Company Admin */}
          <div className="mt-5 grid gap-4 lg:grid-cols-[1.35fr_1fr]">
            <div className="rounded-xl border border-line bg-elevated/40 p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h3 className="text-[13.5px] font-extrabold text-ink">{t.users.storeDirectoryTitle} ({stores.length})</h3>
              </div>
              {stores.length === 0 ? (
                <p className="text-[12.5px] text-slate">{t.auth.storeSelector.emptyForCompany}</p>
              ) : (
                <div className="max-h-56 overflow-y-auto">
                  <ul className="divide-y divide-line text-[12.5px]">
                    {stores.map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <div>
                          <span className="font-mono text-[11.5px] font-bold text-cobalttext">{s.store_code}</span>{' '}
                          <span className="font-semibold text-ink">{s.store_name.replace('Demo Mart ', '')}</span>
                          <span className="text-slate"> · {s.city ?? ''} ({t.regions[s.region] ?? s.region})</span>
                        </div>
                        {s.qr_token && (
                          <span className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 font-mono text-[10.5px] text-slate">
                            <QrCode className="h-3 w-3" aria-hidden />
                            /qr/{s.qr_token}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-cobalt/30 bg-cobalt/5 p-4">
              <h3 className="mb-2.5 flex items-center gap-1.5 text-[13.5px] font-extrabold text-ink">
                <PlusCircle className="h-4 w-4 text-cobalttext" aria-hidden />
                {t.users.createStoreTitle}
              </h3>
              <ActionForm action={manageStoreAction} label={t.settings.saveStoreBtn} className="space-y-2.5">
                <div className="grid grid-cols-2 gap-2">
                  <input name="storeCode" required placeholder="BLR-09" maxLength={16} className="field !py-1.5 !text-[12px] font-mono uppercase" />
                  <select name="region" required defaultValue="South" className="field !py-1.5 !text-[12px]">
                    {(['North', 'South', 'East', 'West', 'Central'] as const).map((r) => (
                      <option key={r} value={r}>{t.regions[r] ?? r}</option>
                    ))}
                  </select>
                </div>
                <input name="storeName" required placeholder={t.settings.storeNameInput} maxLength={120} className="field w-full !py-1.5 !text-[12px]" />
                <input name="city" required placeholder={t.settings.cityInput} maxLength={80} className="field w-full !py-1.5 !text-[12px]" />
              </ActionForm>
            </div>
          </div>
        </section>
      ) : (
        <section className="panel p-5" data-testid="store-manager-overview">
          <div className="eyebrow text-cobalttext">{t.users.managerPortalTitle}</div>
          <h2 className="mt-1 flex items-center gap-2 text-[18px] font-extrabold text-ink">
            <Building2 className="h-4 w-4 text-cobalttext" aria-hidden />
            {myStore ? `${myStore.store_code} · ${myStore.store_name} (${myStore.city ?? ''})` : t.common.unassigned}
          </h2>
          <p className="mt-1 text-[12.5px] text-slate">{t.users.managerPortalSub}</p>
        </section>
      )}

      {/* Legacy Account Store Review Alert */}
      {reviewUsers.length > 0 && (
        <section className="panel border-2 border-amber bg-amber/10 p-5" role="region" aria-label={t.users.reviewBannerTitle}>
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-ambertext" aria-hidden />
            <div className="flex-1">
              <h2 className="text-[15px] font-extrabold text-ink">
                {tpl(t.users.reviewBannerTitle, { count: reviewUsers.length })}
              </h2>
              <p className="mt-1 text-[12.5px] text-slate">{t.users.reviewBannerDesc}</p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {reviewUsers.map((u) => (
                  <ActionForm key={u.id} action={manageUserAction} label={t.users.saveChanges} className="rounded-xl border border-line bg-surface p-3 space-y-2">
                    <input type="hidden" name="userId" value={u.id} />
                    <div className="text-[12.5px] font-bold text-ink">
                      {u.name} · <span className="text-cobalttext">{roleText(u.role)}</span>
                    </div>
                    <select name="storeId" required defaultValue="" className="field w-full !py-1 !text-[12px]">
                      <option value="">{t.auth.storeSelector.selectStorePlaceholder}</option>
                      {stores.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.store_code} · {s.store_name} ({s.city ?? s.region})
                        </option>
                      ))}
                    </select>
                  </ActionForm>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Staff Invitations Section (Company Admin invites Managers/Workers; Store Manager invites Workers to own store) */}
      <section className="panel overflow-hidden" aria-label={t.users.invitationsTitle} data-testid="invitations-panel">
        <div className="border-b border-line bg-elevated/50 px-5 py-4">
          <h2 className="panel-title flex items-center gap-2">
            <MailPlus className="h-4 w-4 text-cobalttext" aria-hidden />
            {t.users.invitationsTitle}
          </h2>
          <p className="mt-0.5 text-[12px] text-slate">{t.users.invitationsSub}</p>
        </div>
        <div className="grid gap-5 p-5 lg:grid-cols-[1fr_1.35fr]">
          <ActionForm
            action={createInvitationAction}
            label={t.users.sendInviteBtn}
            className="space-y-3 rounded-xl border border-line bg-elevated/45 p-4"
            onSuccess={(msg) => {
              const match = msg.match(/https?:\/\/\S+|\/login\?invite=\S+/);
              if (match?.[0] && typeof navigator !== 'undefined' && navigator.clipboard) {
                void navigator.clipboard.writeText(match[0]).catch(() => {});
              }
            }}
          >
            <div>
              <label className="eyebrow">{t.users.inviteEmailOrPhoneLabel} *</label>
              <input name="email" type="email" required placeholder={t.auth.emailPlaceholder} className="input mt-1 h-9 text-[12.5px]" />
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div>
                <label className="eyebrow">{t.users.inviteRoleLabel}</label>
                <select
                  name="assignedRole"
                  value={inviteRole}
                  onChange={(e) => setInviteRole(e.target.value as any)}
                  disabled={!isAdmin}
                  className="field mt-1 w-full !py-1.5 !text-[12.5px]"
                  data-testid="invite-role-select"
                >
                  {isAdmin && <option value="manager">{t.enums.role.manager}</option>}
                  <option value="store_ops">{t.enums.role.store_ops}</option>
                  {isAdmin && <option value="analyst">{t.enums.role.analyst}</option>}
                </select>
                {!isAdmin && <input type="hidden" name="assignedRole" value="store_ops" />}
              </div>
              <div>
                <label className="eyebrow">{t.users.inviteDesignationLabel}</label>
                <input
                  name="designation"
                  placeholder={inviteRole === 'manager' ? t.auth.designationManagerPlaceholder : t.auth.designationWorkerPlaceholder}
                  maxLength={80}
                  className="input mt-1 h-9 text-[12.5px]"
                />
              </div>
            </div>

            {isAdmin ? (
              <StoreSelector
                name="storeId"
                stores={stores}
                value={inviteStoreId}
                onChange={(id) => setInviteStoreId(id)}
                required={inviteRole === 'manager' || inviteRole === 'store_ops'}
                label={t.users.inviteStoreLabel}
                initialLocale={locale}
                testId="invite-store-selector"
              />
            ) : (
              <div>
                <div className="eyebrow">{t.users.inviteStoreLabel}</div>
                <input type="hidden" name="storeId" value={viewerStoreId ?? myStore?.id ?? ''} />
                <div className="mt-1 rounded-lg border border-line bg-surface px-3 py-2 text-[12.5px] font-semibold text-ink">
                  {myStore ? `${myStore.store_code} · ${myStore.store_name}` : t.common.unassigned}
                </div>
              </div>
            )}
          </ActionForm>

          <div>
            {invitations.length === 0 ? (
              <div className="rounded-xl border border-dashed border-line p-6 text-center text-[13px] text-slate">
                {t.users.activeInvitesEmpty}
              </div>
            ) : (
              <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
                {invitations.slice(0, 15).map((inv) => {
                  const statusKey = inv.revoked_at
                    ? 'revoked'
                    : inv.accepted_at
                      ? 'accepted'
                      : new Date(inv.expires_at).getTime() <= Date.now()
                        ? 'expired'
                        : 'active';
                  const statusLabel =
                    statusKey === 'accepted'
                      ? t.users.inviteStatusAccepted
                      : statusKey === 'revoked'
                        ? t.users.inviteStatusRevoked
                        : statusKey === 'expired'
                          ? t.users.inviteStatusExpired
                          : t.users.inviteStatusActive;
                  return (
                    <li key={inv.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[12.5px]">
                      <div>
                        <div className="font-bold text-ink">
                          {inv.invited_email ?? inv.invited_phone}
                          <span className="ml-2 rounded-full border border-cobalt/35 bg-cobalt/15 px-2 py-0.5 text-[10px] font-bold uppercase text-cobalttext">
                            {roleText(inv.assigned_role)}
                          </span>
                        </div>
                        <div className="mt-0.5 text-[11.5px] text-slate">
                          {storeLabel(inv.store_id)}
                          {inv.designation ? ` · ${inv.designation}` : ''} · {formatDateTimeLocalized(inv.created_at, locale)}
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold uppercase ${
                            statusKey === 'active'
                              ? 'border-mint/40 bg-mint/15 text-teal'
                              : statusKey === 'accepted'
                                ? 'border-cobalt/40 bg-cobalt/15 text-cobalttext'
                                : 'border-coral/35 bg-coral/10 text-coraltext'
                          }`}
                        >
                          {statusLabel}
                        </span>
                        {statusKey === 'active' && (
                          <ActionForm action={revokeInvitationAction} label={t.users.revokeInviteBtn} danger ghost>
                            <input type="hidden" name="invitationId" value={inv.id} />
                          </ActionForm>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </section>

      {/* Pending Registration Approvals */}
      <section className="panel overflow-hidden border-t-2 border-t-amber" aria-label={t.users.pendingRequestsTitle}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-elevated/50 px-5 py-4">
          <div>
            <h2 className="panel-title">{tpl(t.users.pendingRequestsTitle, { count: pendingReqs.length })}</h2>
            <p className="mt-0.5 text-[12px] text-slate">{t.users.pendingRequestsSub}</p>
          </div>
        </div>
        {pendingReqs.length === 0 ? (
          <div className="p-6 text-center text-[13px] text-slate">{t.users.noPendingRequests}</div>
        ) : (
          <ul className="divide-y divide-line">
            {pendingReqs.map((r) => (
              <li key={r.id} className="p-5" data-testid="pending-request-row">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[15.5px] font-extrabold text-ink">{r.full_name}</span>
                      <span className="rounded-full border border-amber/40 bg-amber/15 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-ambertext">
                        {roleText(r.requested_role)}
                      </span>
                      {r.designation && (
                        <span className="rounded-full border border-line bg-elevated px-2.5 py-0.5 text-[10.5px] font-semibold text-slate">
                          {r.designation}
                        </span>
                      )}
                    </div>
                    <div className="mt-1 text-[12.5px] text-slate">
                      {r.email} · {t.auth.cityLabel}: <b className="text-ink">{r.city}</b>
                      {r.requested_region && <> · {t.common.regionLabel}: <b className="text-ink">{t.regions[r.requested_region] ?? r.requested_region}</b></>}
                      {r.requested_store_id && <> · {t.common.storeLabel}: <b className="text-ink">{storeLabel(r.requested_store_id)}</b></>}
                      {' '}· {formatDateTimeLocalized(r.created_at, locale)}
                    </div>
                    {r.reason && (
                      <p className="mt-2 rounded-lg border border-line bg-elevated/45 px-3 py-2 text-[12.5px] text-ink">
                        <b>{t.auth.reasonLabel}:</b> {r.reason}
                      </p>
                    )}
                  </div>
                </div>

                <div className="mt-4 grid gap-3 lg:grid-cols-2">
                  <ActionForm action={decideRegistrationAction} label={t.users.acceptGrantAccess} className="space-y-2.5 rounded-xl border border-mint/35 bg-mint/5 p-3.5">
                    <input type="hidden" name="requestId" value={r.id} />
                    <input type="hidden" name="decision" value="approved" />
                    <div className="eyebrow flex items-center gap-1.5 text-teal">
                      <Check className="h-3.5 w-3.5" aria-hidden />
                      {t.users.acceptGrantAccess}
                    </div>
                    <div className="grid gap-2 sm:grid-cols-3">
                      <label className="block">
                        <span className="text-[11px] font-semibold text-slate">{t.users.approvedRole}</span>
                        <select
                          name="approvedRole"
                          defaultValue={allowedApprovalRoles.includes(r.requested_role as any) ? r.requested_role : 'store_ops'}
                          className="field mt-1 w-full !py-1.5 !text-[12px]"
                        >
                          {allowedApprovalRoles.map((role) => (
                            <option key={role} value={role}>
                              {roleText(role)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-[11px] font-semibold text-slate">{t.users.regionScope}</span>
                        <select name="region" defaultValue={r.requested_region ?? ''} className="field mt-1 w-full !py-1.5 !text-[12px]">
                          <option value="">{t.users.allStoresInRegion}</option>
                          {regions.map((reg) => (
                            <option key={reg} value={reg}>
                              {t.regions[reg] ?? reg}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="block">
                        <span className="text-[11px] font-semibold text-slate">{t.users.storeScope}</span>
                        <select name="storeId" defaultValue={r.requested_store_id ?? ''} className="field mt-1 w-full !py-1.5 !text-[12px]">
                          <option value="">{t.users.allStoresInRegion}</option>
                          {stores.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.store_code} · {t.regions[s.region] ?? s.region}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <input name="reason" placeholder={t.chrome.approvalModal.decisionNotePlaceholder} className="field w-full !py-1.5 !text-[12px]" />
                  </ActionForm>

                  <ActionForm
                    action={decideRegistrationAction}
                    label={t.users.rejectRequest}
                    danger
                    confirmMessage={t.users.rejectConfirm}
                    className="space-y-2.5 rounded-xl border border-coral/35 bg-coral/5 p-3.5"
                  >
                    <input type="hidden" name="requestId" value={r.id} />
                    <input type="hidden" name="decision" value="rejected" />
                    <div className="eyebrow flex items-center gap-1.5 text-coraltext">
                      <X className="h-3.5 w-3.5" aria-hidden />
                      {t.users.declineAccess}
                    </div>
                    <textarea
                      name="reason"
                      rows={2}
                      placeholder={t.chrome.approvalModal.decisionNotePlaceholder}
                      className="field w-full !py-1.5 !text-[12px]"
                    />
                  </ActionForm>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Admin Approval Policy Config */}
      {isAdmin && (
        <section className="panel p-5" aria-label={t.users.policyTitle}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="panel-title flex items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-cobalttext" aria-hidden />
                {t.users.policyTitle}
              </h2>
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {policies
              .filter((p) => p.role_name !== 'admin')
              .map((p) => (
                <div key={p.role_name} className="rounded-xl border border-line bg-elevated/55 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-ink">{roleText(p.role_name)}</span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        p.allow_manager_approval ? 'border-mint/40 bg-mint/15 text-teal' : 'border-line bg-surface text-slate'
                      }`}
                    >
                      {p.allow_manager_approval ? t.users.managerAllowed : t.users.adminOnly}
                    </span>
                  </div>
                  <ActionForm
                    action={updatePolicyAction}
                    label={p.allow_manager_approval ? t.users.adminOnly : t.users.managerAllowed}
                    ghost
                    className="mt-3"
                  >
                    <input type="hidden" name="roleName" value={p.role_name} />
                    <input type="hidden" name="allowManagerApproval" value={String(!p.allow_manager_approval)} />
                  </ActionForm>
                </div>
              ))}
          </div>
        </section>
      )}

      {/* User Directory (Filtered by Role / Store / Status) */}
      <section className="panel overflow-hidden" aria-label={t.users.usersDirectoryTitle}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-elevated/50 px-5 py-4">
          <div>
            <h2 className="panel-title flex items-center gap-2">
              <Users className="h-4 w-4 text-cobalttext" aria-hidden />
              {t.users.usersDirectoryTitle} ({filteredUsers.length})
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-line bg-surface p-0.5 text-[11.5px]">
              {([
                ['all', t.common.all],
                ['manager', t.enums.role.manager],
                ['store_ops', t.enums.role.store_ops],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRoleView(key)}
                  className={`rounded-md px-2.5 py-1 font-semibold transition-colors ${
                    roleView === key ? 'bg-cobalt text-white' : 'text-slate hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t.users.searchPlaceholder}
              aria-label={t.users.searchPlaceholder}
              className="field !min-h-[34px] !py-1 !text-[12.5px]"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as any)}
              aria-label={t.users.allStatuses}
              className="field !min-h-[34px] !py-1 !text-[12.5px]"
            >
              <option value="all">{t.users.allStatuses}</option>
              <option value="pending">{t.common.pending}</option>
              <option value="approved">{t.common.approved}</option>
              <option value="rejected">{t.common.rejected}</option>
              <option value="suspended">{t.common.suspended}</option>
            </select>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px]">
            <thead>
              <tr>
                {[
                  t.users.colUser,
                  t.common.statusLabel,
                  t.users.colRole,
                  t.users.colScope,
                  t.users.colDept,
                  t.users.colCreated,
                  t.users.colControls,
                ].map((h, i) => (
                  <th key={i} className="th">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => (
                <tr key={u.id} data-testid="user-row">
                  <td className="td">
                    <div className="font-bold text-ink">{u.name}</div>
                    <div className="text-[12px] text-slate">{u.email}</div>
                    {u.city && <div className="text-[11px] text-slate">{t.auth.cityLabel}: {u.city}</div>}
                  </td>
                  <td className="td">
                    <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold uppercase ${STATUS_BADGE[u.account_status] ?? ''}`}>
                      {accountStatusText(u.account_status)}
                    </span>
                  </td>
                  <td className="td">
                    <div className="font-semibold text-ink">{roleText(u.role)}</div>
                    {u.designation && <div className="text-[11.5px] text-slate">{u.designation}</div>}
                  </td>
                  <td className="td text-[12.5px]">
                    <div>{u.scope_region ? (t.regions[u.scope_region] ?? u.scope_region) : t.users.allStoresInRegion}</div>
                    <div className="text-[11.5px] text-slate">{storeLabel(u.store_id)}</div>
                  </td>
                  <td className="td text-[12.5px] text-slate">
                    {u.department ? (t.enums.department[u.department] ?? u.department) : t.users.anyDept}
                  </td>
                  <td className="td whitespace-nowrap font-mono text-[11.5px] text-slate">
                    {formatDateTimeLocalized(u.created_at, locale)}
                  </td>
                  <td className="td">
                    {isAdmin ? (
                      <details>
                        <summary className="cursor-pointer text-[12px] font-semibold text-cobalttext hover:underline">
                          {t.users.editRoleScope}
                        </summary>
                        <div className="mt-2 space-y-2 rounded-lg border border-line bg-elevated/45 p-3">
                          <ActionForm action={manageUserAction} label={t.users.saveChanges} className="space-y-2">
                            <input type="hidden" name="userId" value={u.id} />
                            <div className="grid grid-cols-2 gap-2">
                              <select name="role" defaultValue={u.role} aria-label={`${t.users.colRole} — ${u.name}`} className="field !py-1 !text-[12px]">
                                {ALL_ROLES.map((r) => (
                                  <option key={r} value={r}>{roleText(r)}</option>
                                ))}
                              </select>
                              <select name="department" defaultValue={u.department ?? ''} aria-label={`${t.users.colDept} — ${u.name}`} className="field !py-1 !text-[12px]">
                                <option value="">{t.users.anyDept}</option>
                                {DEPARTMENTS.map((d) => (
                                  <option key={d} value={d}>{t.enums.department[d] ?? d}</option>
                                ))}
                              </select>
                              <select name="scopeRegion" defaultValue={u.scope_region ?? ''} aria-label={`${t.users.regionScope} — ${u.name}`} className="field !py-1 !text-[12px]">
                                <option value="">{t.users.keepUnchanged}</option>
                                {regions.map((r) => (
                                  <option key={r} value={r}>{t.regions[r] ?? r}</option>
                                ))}
                              </select>
                              <select name="storeId" defaultValue={u.store_id ?? ''} aria-label={`${t.users.storeScope} — ${u.name}`} className="field !py-1 !text-[12px]">
                                <option value="">{t.users.keepUnchanged}</option>
                                {stores.map((s) => (
                                  <option key={s.id} value={s.id}>{s.store_code}</option>
                                ))}
                              </select>
                            </div>
                            <input name="designation" defaultValue={u.designation ?? ''} placeholder={t.auth.designationLabel} className="field w-full !py-1 !text-[12px]" />
                            <label className="flex items-center gap-2 text-[11.5px] text-slate">
                              <input type="checkbox" name="clearScope" value="true" />
                              {t.users.resetScopeLabel}
                            </label>
                            <input name="reason" placeholder={t.chrome.approvalModal.decisionNotePlaceholder} className="field w-full !py-1 !text-[12px]" />
                          </ActionForm>
                          {u.account_status === 'approved' ? (
                            <ActionForm action={manageUserAction} label={t.users.suspendAccount} danger confirmMessage={t.users.suspendConfirm}>
                              <input type="hidden" name="userId" value={u.id} />
                              <input type="hidden" name="accountStatus" value="suspended" />
                              <input type="hidden" name="isActive" value="false" />
                              <Ban className="hidden" aria-hidden />
                            </ActionForm>
                          ) : (
                            <ActionForm action={manageUserAction} label={t.users.reactivateAccount} ghost>
                              <input type="hidden" name="userId" value={u.id} />
                              <input type="hidden" name="accountStatus" value="approved" />
                              <input type="hidden" name="isActive" value="true" />
                              <RotateCcw className="hidden" aria-hidden />
                            </ActionForm>
                          )}
                        </div>
                      </details>
                    ) : u.role === 'store_ops' && viewerStoreId && u.store_id === viewerStoreId ? (
                      u.account_status === 'approved' ? (
                        <ActionForm action={managerManageWorkerAction} label={t.users.suspendAccount} danger confirmMessage={t.users.suspendConfirm}>
                          <input type="hidden" name="userId" value={u.id} />
                          <input type="hidden" name="accountStatus" value="suspended" />
                        </ActionForm>
                      ) : (
                        <ActionForm action={managerManageWorkerAction} label={t.users.reactivateAccount} ghost>
                          <input type="hidden" name="userId" value={u.id} />
                          <input type="hidden" name="accountStatus" value="approved" />
                        </ActionForm>
                      )
                    ) : (
                      <span className="text-[11.5px] text-slate">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Registration Requests History & Filter */}
      <section className="panel overflow-hidden" aria-label={t.users.historyTitle}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-elevated/50 px-5 py-4">
          <div>
            <h2 className="panel-title">{t.users.historyTitle} ({filteredReqs.length})</h2>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={t.users.historyTitle}>
            {(['all', 'pending', 'approved', 'rejected'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setReqFilter(tab)}
                aria-pressed={reqFilter === tab}
                className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-bold transition-colors ${
                  reqFilter === tab
                    ? 'border-cobalt bg-cobalt text-white'
                    : 'border-line bg-surface text-slate hover:text-ink'
                }`}
              >
                {(tab === 'all' ? t.common.all : accountStatusText(tab))} ({tab === 'all' ? requests.length : requests.filter((r) => r.status === tab).length})
              </button>
            ))}
          </div>
        </div>
        {filteredReqs.length === 0 ? (
          <div className="p-5 text-[13px] text-slate">{t.users.noPendingRequests}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px]">
              <thead>
                <tr>
                  {[
                    t.auth.gates.applicantLabel,
                    t.auth.gates.requestedRoleLabel,
                    t.common.statusLabel,
                    t.users.approvedRole,
                    t.users.colScope,
                    t.users.colCreated,
                    t.common.moreInfo,
                  ].map((h) => (
                    <th key={h} className="th">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filteredReqs.slice(0, 50).map((r) => (
                  <tr key={r.id} data-testid="registration-history-row">
                    <td className="td">
                      <div className="font-semibold text-ink">{r.full_name}</div>
                      <div className="text-[11.5px] text-slate">{r.email}</div>
                    </td>
                    <td className="td text-[12.5px]">{roleText(r.requested_role)}</td>
                    <td className="td">
                      <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold uppercase ${STATUS_BADGE[r.status] ?? ''}`}>
                        {accountStatusText(r.status)}
                      </span>
                    </td>
                    <td className="td text-[12.5px]">
                      {r.approved_role ? roleText(r.approved_role) : '—'}
                      {r.assigned_region ? ` · ${t.regions[r.assigned_region] ?? r.assigned_region}` : ''}
                    </td>
                    <td className="td text-[12px] font-semibold text-ink">{approverName(r.decided_by)}</td>
                    <td className="td whitespace-nowrap font-mono text-[11.5px] text-slate">
                      {formatDateTimeLocalized(r.decided_at ?? r.created_at, locale)}
                    </td>
                    <td className="td text-[12px] text-slate">
                      <details>
                        <summary className="cursor-pointer font-semibold text-cobalttext hover:underline">{t.common.inspect}</summary>
                        <div className="mt-2 space-y-1 rounded-lg border border-line bg-elevated/45 p-2.5 text-[11.5px] text-ink">
                          <div><b>{t.auth.cityLabel}:</b> {r.city}</div>
                          <div><b>{t.users.storeScope}:</b> {storeLabel(r.requested_store_id)}</div>
                          <div><b>{t.auth.reasonLabel}:</b> {r.reason || '—'}</div>
                          {r.decision_reason && <div><b>{t.chrome.approvalModal.decisionNotePlaceholder}:</b> {r.decision_reason}</div>}
                        </div>
                      </details>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
