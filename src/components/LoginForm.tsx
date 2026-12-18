'use client';

import { useActionState, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Lock,
  Mail,
  ArrowRight,
  UserPlus,
  User,
  MapPin,
  Building2,
  ShieldCheck,
  AlertCircle,
  Phone,
  Briefcase,
  KeyRound,
  CheckCircle2,
} from 'lucide-react';
import { login, registerAction } from '@/app/actions';
import { resendVerificationAction, type AuthFormState } from '@/app/auth-actions';
import type { RegisterResult } from '@/lib/auth-register';
import { getTranslations, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import { StoreSelector, type StoreSelectorOption } from './StoreSelector';

export interface LoginStoreOption extends StoreSelectorOption {
  city: string;
}

export interface LoginCompanyOption {
  id: string;
  name: string;
  company_code: string;
}

interface InviteMeta {
  id: string;
  company_id: string;
  company_name: string;
  company_code: string;
  store_id: string | null;
  store_code: string | null;
  store_name: string | null;
  city: string | null;
  region: string | null;
  assigned_role: 'manager' | 'store_ops' | 'analyst';
  designation: string | null;
  invited_email: string | null;
  invited_phone_masked: string | null;
  expires_at: string;
}

export function LoginForm({
  error,
  stores: propStores,
  companies: propCompanies,
  googleEnabled = true,
  initialLocale = 'en',
  inviteToken: initialInviteToken,
}: {
  error?: string;
  stores?: LoginStoreOption[];
  companies?: LoginCompanyOption[];
  googleEnabled?: boolean;
  initialLocale?: RivetLocale;
  inviteToken?: string;
}) {
  const locale = useRivetLocale(initialLocale);
  const t = getTranslations(locale);

  const [tab, setTab] = useState<'signin' | 'register'>(initialInviteToken ? 'register' : 'signin');
  const [reqRole, setReqRole] = useState<'admin' | 'manager' | 'analyst' | 'store_ops'>('analyst');
  const [companyMode, setCompanyMode] = useState<'create_company' | 'join_existing'>('join_existing');
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const [selectedStoreId, setSelectedStoreId] = useState('');
  const [cityInput, setCityInput] = useState('');
  const [companyNameInput, setCompanyNameInput] = useState('');
  const [companyCodeInput, setCompanyCodeInput] = useState('');

  const [companies, setCompanies] = useState<LoginCompanyOption[]>(propCompanies ?? []);
  const [companiesLoading, setCompaniesLoading] = useState(false);
  const [companiesLoaded, setCompaniesLoaded] = useState(propCompanies !== undefined);

  const [oauthErr, setOauthErr] = useState<string | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [showResend, setShowResend] = useState(false);

  // Invitation state
  const [showInviteBox, setShowInviteBox] = useState(Boolean(initialInviteToken));
  const [inviteRawInput, setInviteRawInput] = useState(initialInviteToken ?? '');
  const [activeInviteToken, setActiveInviteToken] = useState(initialInviteToken ?? '');
  const [inviteMeta, setInviteMeta] = useState<InviteMeta | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteBusy, setInviteBusy] = useState(false);

  const [regState, regFormAction, regPending] = useActionState<RegisterResult, FormData>(registerAction, { ok: false });
  const [resendState, resendFormAction, resendPending] = useActionState<AuthFormState, FormData>(resendVerificationAction, {});

  const fetchCompanies = useCallback(async (signal?: AbortSignal) => {
    setCompaniesLoading(true);
    try {
      const res = await fetch('/api/auth/companies', { signal });
      const json = (await res.json()) as { ok?: boolean; companies?: LoginCompanyOption[] };
      if (!signal?.aborted && Array.isArray(json.companies)) {
        setCompanies(json.companies);
        if (json.companies.length === 1) {
          setSelectedCompanyId(json.companies[0].id);
        }
        setCompaniesLoaded(true);
      }
    } catch {
      if (!signal?.aborted) setCompaniesLoaded(true);
    } finally {
      if (!signal?.aborted) setCompaniesLoading(false);
    }
  }, []);

  useEffect(() => {
    if (propCompanies !== undefined || tab !== 'register' || companiesLoaded) return;
    const ctrl = new AbortController();
    void fetchCompanies(ctrl.signal);
    return () => ctrl.abort();
  }, [propCompanies, tab, companiesLoaded, fetchCompanies]);

  const verifyInviteToken = useCallback(async (rawInput: string) => {
    let clean = rawInput.trim();
    if (!clean) return;
    try {
      if (clean.includes('invite=')) {
        const u = new URL(clean, window.location.origin);
        clean = u.searchParams.get('invite') ?? clean;
      }
    } catch {
      /* keep clean */
    }
    setInviteBusy(true);
    setInviteError(null);
    try {
      const res = await fetch(`/api/auth/invite?token=${encodeURIComponent(clean)}`);
      const json = (await res.json()) as { ok?: boolean; error?: string; invitation?: InviteMeta };
      if (!res.ok || !json.ok || !json.invitation) {
        setInviteMeta(null);
        setActiveInviteToken('');
        setInviteError(json.error ?? t.auth.inviteInvalidTitle);
      } else {
        setInviteMeta(json.invitation);
        setActiveInviteToken(clean);
        setTab('register');
        if (json.invitation.city) setCityInput(json.invitation.city);
      }
    } catch {
      setInviteError(t.auth.inviteInvalidTitle);
    } finally {
      setInviteBusy(false);
    }
  }, [t.auth.inviteInvalidTitle]);

  useEffect(() => {
    if (initialInviteToken) {
      void verifyInviteToken(initialInviteToken);
    }
  }, [initialInviteToken, verifyInviteToken]);

  // Keep companyMode aligned cleanly with role
  const handleRoleChange = (nextRole: 'admin' | 'manager' | 'analyst' | 'store_ops') => {
    setReqRole(nextRole);
    setSelectedStoreId('');
    if (nextRole === 'admin') {
      setCompanyMode('create_company');
    } else {
      setCompanyMode('join_existing');
    }
  };

  async function signInWithGoogle() {
    setOauthErr(null);
    const { browserClient } = await import('@/lib/supabase/client');
    const sb = browserClient();
    if (!sb) {
      setOauthErr('Authentication client is unavailable.');
      return;
    }
    setOauthBusy(true);
    try {
      const { error: err } = await sb.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: `${window.location.origin}/auth/callback?next=/dashboard`,
          queryParams: { prompt: 'select_account' },
        },
      });
      if (err) {
        setOauthErr('Google Sign-In is not configured on this Supabase project yet. Use email & password.');
        setOauthBusy(false);
      }
    } catch {
      setOauthErr('Could not initiate Google Sign-In.');
      setOauthBusy(false);
    }
  }

  const effectiveCompanyMode = inviteMeta
    ? 'join_existing'
    : reqRole === 'admin'
      ? companyMode
      : propStores !== undefined && companies.length === 0
        ? 'legacy'
        : 'join_existing';

  const requiresStore = !inviteMeta && (reqRole === 'manager' || reqRole === 'store_ops') && effectiveCompanyMode !== 'legacy';
  const selectedStoreObj = propStores?.find((s) => s.id === selectedStoreId) ?? null;

  return (
    <div>
      <div
        role="tablist"
        aria-label={t.auth.authModeAria}
        className="mb-5 grid grid-cols-2 rounded-xl border border-line bg-elevated/80 p-1"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'signin'}
          onClick={() => setTab('signin')}
          data-testid="tab-signin"
          className={`flex min-h-[38px] items-center justify-center gap-2 rounded-lg text-[13px] font-bold transition-colors ${
            tab === 'signin' ? 'bg-cobalt text-white shadow-sm' : 'text-slate hover:text-ink'
          }`}
        >
          <Lock className="h-3.5 w-3.5" aria-hidden />
          {t.auth.signInTab}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'register'}
          onClick={() => setTab('register')}
          data-testid="tab-register"
          className={`flex min-h-[38px] items-center justify-center gap-2 rounded-lg text-[13px] font-bold transition-colors ${
            tab === 'register' ? 'bg-cobalt text-white shadow-sm' : 'text-slate hover:text-ink'
          }`}
        >
          <UserPlus className="h-3.5 w-3.5" aria-hidden />
          {t.auth.createAccountTab}
        </button>
      </div>

      {tab === 'signin' ? (
        <div className="space-y-4">
          <form action={login} className="space-y-4" data-testid="signin-form">
            <div>
              <label htmlFor="signin-email" className="eyebrow">
                {t.auth.emailLabel}
              </label>
              <div className="relative mt-1.5">
                <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                <input
                  id="signin-email"
                  name="email"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder={t.auth.emailPlaceholder}
                  className="input h-11 w-full !pl-10 text-[14px]"
                />
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between">
                <label htmlFor="signin-password" className="eyebrow">
                  {t.auth.passwordLabel}
                </label>
                <Link href="/forgot-password" className="text-[12px] font-semibold text-cobalttext hover:underline">
                  {t.auth.forgotPassword}
                </Link>
              </div>
              <div className="relative mt-1.5">
                <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                <input
                  id="signin-password"
                  name="password"
                  type="password"
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  className="input h-11 w-full !pl-10 text-[14px]"
                />
              </div>
            </div>

            {(error || oauthErr) && (
              <div className="rounded-lg border border-coral/35 bg-coral/10 px-3.5 py-2.5 text-[13px] font-medium text-coraltext" role="alert">
                {error || oauthErr}
              </div>
            )}

            <button className="btn-primary h-11 w-full text-[14px]" type="submit">
              {t.auth.signInBtn}
              <ArrowRight className="h-4 w-4" aria-hidden />
            </button>
          </form>

          {googleEnabled && (
            <>
              <div className="relative flex items-center py-1">
                <div className="flex-1 border-t border-line" />
                <span className="px-3 text-[11px] font-semibold uppercase tracking-wider text-slate">{t.auth.orDivider}</span>
                <div className="flex-1 border-t border-line" />
              </div>

              <button
                type="button"
                onClick={signInWithGoogle}
                disabled={oauthBusy}
                data-testid="google-signin-btn"
                className="btn-ghost flex h-11 w-full items-center justify-center gap-2.5 text-[13.5px] font-semibold"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden>
                  <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z" />
                  <path fill="#34A853" d="M12 24c3.3 0 6.08-1.09 8.105-2.96l-3.88-3.05c-1.1.74-2.51 1.18-4.225 1.18-3.24 0-5.99-2.19-6.975-5.13H1.015v3.14C3.03 21.18 7.21 24 12 24Z" />
                  <path fill="#FBBC05" d="M5.025 14.04c-.25-.74-.39-1.54-.39-2.36 0-.82.14-1.62.39-2.36V6.18H1.015C.365 7.47 0 8.91 0 10.42c0 1.51.365 2.95 1.015 4.24l4.01-3.14Z" />
                  <path fill="#EA4335" d="M12 4.75c1.8 0 3.41.62 4.685 1.84l3.51-3.51C18.07 1.19 15.29 0 12 0 7.21 0 3.03 2.82 1.015 6.94l4.01 3.14C6.01 6.94 8.76 4.75 12 4.75Z" />
                </svg>
                {oauthBusy ? t.auth.redirectingGoogle : t.auth.continueGoogle}
              </button>
            </>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px]">
            <button
              type="button"
              onClick={() => setShowResend((s) => !s)}
              className="font-semibold text-cobalttext hover:underline"
            >
              {t.auth.resendVerificationLink}
            </button>
            <Link href="/portal" className="font-semibold text-slate hover:text-ink hover:underline">
              {t.auth.customerPortalLink}
            </Link>
          </div>

          {showResend && (
            <form action={resendFormAction} className="space-y-2.5 rounded-xl border border-line bg-elevated/60 p-3.5">
              <div className="text-[12px] font-bold text-ink">{t.auth.resendTitle}</div>
              <input name="email" type="email" required placeholder={t.auth.emailPlaceholder} className="input h-9 text-[13px]" />
              {resendState.error && <div className="text-[12px] text-coraltext">{resendState.error}</div>}
              {resendState.ok && <div className="text-[12px] text-teal">{resendState.message}</div>}
              <button type="submit" disabled={resendPending} className="btn-ghost h-8 text-[12px]">
                {resendPending ? t.auth.sending : t.auth.resendBtn}
              </button>
            </form>
          )}

          <p className="border-t border-line pt-3 text-[11.5px] leading-relaxed text-slate">{t.auth.authFooterNote}</p>
        </div>
      ) : regState.ok ? (
        <div
          className="space-y-4 rounded-xl border border-mint/40 bg-mint/10 p-5 text-[13.5px]"
          data-testid="register-success"
          role="status"
        >
          <div className="flex items-start gap-2.5">
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-teal" aria-hidden />
            <div>
              <div className="font-bold text-ink">
                {regState.companyCode
                  ? t.auth.regAdminSuccessTitle
                  : regState.status === 'approved'
                    ? t.auth.regInviteSuccessTitle
                    : t.auth.regSuccessTitle}
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-slate">{regState.message}</p>
              {regState.companyCode && (
                <div className="mt-2 inline-flex items-center gap-2 rounded-lg border border-mint/40 bg-surface px-3 py-1.5 text-[12px] font-mono text-ink">
                  <span>{t.users.companyCodeLabel}:</span>
                  <b>{regState.companyCode}</b>
                </div>
              )}
            </div>
          </div>

          <ul className="space-y-1.5 rounded-lg border border-line bg-surface/80 p-3 text-[12px] text-ink">
            <li>1. {t.auth.regStepVerify}</li>
            {regState.status !== 'approved' && <li>2. {t.auth.regStepReview}</li>}
            <li>{regState.status !== 'approved' ? '3.' : '2.'} {t.auth.regStepEmailApproved}</li>
          </ul>

          <button
            type="button"
            onClick={() => setTab('signin')}
            className="btn-ghost h-10 w-full text-[13px]"
          >
            {t.auth.backToSignIn}
          </button>
        </div>
      ) : (
        <div className="space-y-3.5">
          {/* Invite Inspector Toggle & Verified Banner */}
          {!inviteMeta ? (
            <div className="rounded-xl border border-line bg-elevated/55 p-3">
              <button
                type="button"
                onClick={() => setShowInviteBox((s) => !s)}
                className="flex w-full items-center justify-between text-left text-[12px] font-bold text-cobalttext hover:underline"
              >
                <span className="inline-flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5" aria-hidden />
                  {t.auth.haveInviteLink}
                </span>
                <span>{showInviteBox ? '−' : '+'}</span>
              </button>
              {showInviteBox && (
                <div className="mt-2.5 flex gap-2">
                  <input
                    type="text"
                    value={inviteRawInput}
                    onChange={(e) => setInviteRawInput(e.target.value)}
                    placeholder={t.auth.pasteInviteLabel}
                    className="input h-9 flex-1 text-[12.5px]"
                  />
                  <button
                    type="button"
                    disabled={inviteBusy || !inviteRawInput.trim()}
                    onClick={() => void verifyInviteToken(inviteRawInput)}
                    className="btn-primary h-9 px-3 text-[12px]"
                  >
                    {inviteBusy ? t.common.loading : t.auth.loadInviteBtn}
                  </button>
                </div>
              )}
              {inviteError && <div className="mt-2 text-[12px] font-semibold text-coraltext">{inviteError}</div>}
            </div>
          ) : (
            <div
              className="rounded-xl border border-cobalt/40 bg-cobalt/10 p-3.5 text-[12.5px]"
              data-testid="invite-locked-banner"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-cobalttext">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
                  {t.auth.inviteBannerTitle}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setInviteMeta(null);
                    setActiveInviteToken('');
                  }}
                  className="text-[11px] font-semibold text-slate underline hover:text-ink"
                >
                  {t.common.clear}
                </button>
              </div>
              <p className="mt-1 text-[11.5px] text-slate">{t.auth.inviteLockedNotice}</p>
              <div className="mt-2 grid grid-cols-2 gap-1.5 rounded-lg border border-line bg-surface/75 p-2 text-[11.5px]">
                <div>
                  <span className="text-slate">{t.auth.gates.companyLabel}:</span>{' '}
                  <b className="text-ink">{inviteMeta.company_name}</b>
                </div>
                <div>
                  <span className="text-slate">{t.auth.accountRoleLabel}:</span>{' '}
                  <b className="text-ink">{t.enums.role[inviteMeta.assigned_role]}</b>
                </div>
                {inviteMeta.store_name && (
                  <div className="col-span-2">
                    <span className="text-slate">{t.auth.gates.storeLabel}:</span>{' '}
                    <b className="text-ink">
                      {inviteMeta.store_code} · {inviteMeta.store_name} ({inviteMeta.city})
                    </b>
                  </div>
                )}
                {inviteMeta.designation && (
                  <div className="col-span-2">
                    <span className="text-slate">{t.auth.designationLabel}:</span>{' '}
                    <b className="text-ink">{inviteMeta.designation}</b>
                  </div>
                )}
              </div>
            </div>
          )}

          <form action={regFormAction} className="space-y-3.5" data-testid="register-form">
            <input type="hidden" name="invitationToken" value={activeInviteToken} />
            <input type="hidden" name="companyMode" value={effectiveCompanyMode} />
            {selectedStoreObj && <input type="hidden" name="requestedRegion" value={selectedStoreObj.region} />}

            {/* Full Name */}
            <div>
              <label htmlFor="reg-name" className="eyebrow">{t.auth.fullNameLabel}</label>
              <div className="relative mt-1">
                <User className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                <input
                  id="reg-name"
                  name="fullName"
                  required
                  minLength={2}
                  maxLength={120}
                  placeholder="Priya Nair"
                  className="input h-10 pl-9 text-[13.5px]"
                />
              </div>
            </div>

            {/* Email + Optional Phone */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-email" className="eyebrow">{t.auth.emailLabel}</label>
                <div className="relative mt-1">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                  <input
                    id="reg-email"
                    name="email"
                    type="email"
                    required
                    defaultValue={inviteMeta?.invited_email ?? ''}
                    readOnly={Boolean(inviteMeta?.invited_email)}
                    placeholder={t.auth.emailPlaceholder}
                    className={`input h-10 pl-9 text-[13.5px] ${inviteMeta?.invited_email ? 'opacity-80' : ''}`}
                  />
                </div>
              </div>
              <div>
                <label htmlFor="reg-phone" className="eyebrow">{t.auth.phoneLabel}</label>
                <div className="relative mt-1">
                  <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                  <input
                    id="reg-phone"
                    name="phone"
                    type="tel"
                    placeholder={t.auth.phoneOptionalHint}
                    className="input h-10 pl-9 text-[13.5px]"
                  />
                </div>
              </div>
            </div>

            {/* Passwords */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="reg-pass" className="eyebrow">{t.auth.passwordLabel}</label>
                <input
                  id="reg-pass"
                  name="password"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="input mt-1 h-10 text-[13.5px]"
                />
              </div>
              <div>
                <label htmlFor="reg-pass2" className="eyebrow">{t.auth.confirmPasswordLabel}</label>
                <input
                  id="reg-pass2"
                  name="confirmPassword"
                  type="password"
                  required
                  minLength={8}
                  autoComplete="new-password"
                  className="input mt-1 h-10 text-[13.5px]"
                />
              </div>
            </div>

            {/* Non-invite Role, Company, Store, Designation */}
            {!inviteMeta && (
              <>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="reg-role" className="eyebrow">
                      {locale === 'en' ? 'Requested role' : t.auth.accountRoleLabel}
                    </label>
                    <select
                      id="reg-role"
                      name="requestedRole"
                      value={reqRole}
                      onChange={(e) => handleRoleChange(e.target.value as any)}
                      className="input mt-1 h-10 text-[13.5px]"
                      data-testid="reg-role-select"
                    >
                      <option value="admin">{t.enums.role.admin}</option>
                      <option value="manager">{t.enums.role.manager}</option>
                      <option value="store_ops">{t.enums.role.store_ops}</option>
                      <option value="analyst">{t.enums.role.analyst}</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="reg-city" className="eyebrow">{t.auth.cityLabel}</label>
                    <div className="relative mt-1">
                      <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                      <input
                        id="reg-city"
                        name="city"
                        required
                        minLength={2}
                        maxLength={80}
                        value={cityInput}
                        onChange={(e) => setCityInput(e.target.value)}
                        placeholder="Bengaluru"
                        className="input h-10 pl-9 text-[13.5px]"
                      />
                    </div>
                  </div>
                </div>

                <p className="rounded-lg border border-line bg-elevated/45 px-3 py-2 text-[11.5px] text-slate">
                  {reqRole === 'admin'
                    ? t.auth.roleAdminDesc
                    : reqRole === 'manager'
                      ? t.auth.roleManagerDesc
                      : reqRole === 'store_ops'
                        ? t.auth.roleWorkerDesc
                        : t.auth.roleAnalystDesc}
                </p>

                {/* Company Admin: Create Company or Request Join */}
                {reqRole === 'admin' ? (
                  <div className="space-y-3 rounded-xl border border-cobalt/30 bg-cobalt/5 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="eyebrow text-cobalttext">{t.auth.companyModeLabel}</span>
                      {companies.length > 0 && (
                        <div className="flex gap-1 text-[11px]">
                          <button
                            type="button"
                            onClick={() => setCompanyMode('create_company')}
                            className={`rounded-md px-2 py-0.5 font-semibold ${
                              companyMode === 'create_company' ? 'bg-cobalt text-white' : 'bg-elevated text-slate'
                            }`}
                          >
                            {t.auth.createNewCompanyOpt}
                          </button>
                          <button
                            type="button"
                            onClick={() => setCompanyMode('join_existing')}
                            className={`rounded-md px-2 py-0.5 font-semibold ${
                              companyMode === 'join_existing' ? 'bg-cobalt text-white' : 'bg-elevated text-slate'
                            }`}
                          >
                            {t.auth.joinExistingCompanyOpt}
                          </button>
                        </div>
                      )}
                    </div>

                    {companyMode === 'create_company' ? (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label htmlFor="reg-company-name" className="eyebrow">{t.auth.companyNameLabel}</label>
                          <div className="relative mt-1">
                            <Building2 className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                            <input
                              id="reg-company-name"
                              name="companyName"
                              required
                              minLength={2}
                              maxLength={120}
                              value={companyNameInput}
                              onChange={(e) => {
                                setCompanyNameInput(e.target.value);
                                if (!companyCodeInput) {
                                  const auto = e.target.value
                                    .toUpperCase()
                                    .replace(/[^A-Z0-9]+/g, '-')
                                    .replace(/^-+|-+$/g, '')
                                    .slice(0, 18);
                                  if (auto.length >= 3) setCompanyCodeInput(auto);
                                }
                              }}
                              placeholder={t.auth.companyNamePlaceholder}
                              className="input h-10 pl-9 text-[13px]"
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor="reg-company-code" className="eyebrow">{t.auth.companyCodeLabel}</label>
                          <input
                            id="reg-company-code"
                            name="companyCode"
                            maxLength={24}
                            value={companyCodeInput}
                            onChange={(e) => setCompanyCodeInput(e.target.value.toUpperCase())}
                            placeholder={t.auth.companyCodePlaceholder}
                            className="input mt-1 h-10 font-mono text-[13px]"
                          />
                        </div>
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="reg-company-select" className="eyebrow">{t.auth.selectCompanyLabel}</label>
                        <select
                          id="reg-company-select"
                          name="companyId"
                          value={selectedCompanyId}
                          onChange={(e) => setSelectedCompanyId(e.target.value)}
                          required
                          className="input mt-1 h-10 text-[13px]"
                        >
                          <option value="">{t.auth.selectCompanyPlaceholder}</option>
                          {companies.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.company_code})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                  </div>
                ) : (
                  /* Manager, Worker, Analyst: Company + Mandatory StoreSelector + Designation */
                  <div className="space-y-3 rounded-xl border border-line bg-elevated/45 p-3.5">
                    {companies.length > 0 || companiesLoading || propStores === undefined ? (
                      <div>
                        <label htmlFor="reg-company-id" className="eyebrow">{t.auth.selectCompanyLabel} *</label>
                        <select
                          id="reg-company-id"
                          name="companyId"
                          value={selectedCompanyId}
                          onChange={(e) => {
                            setSelectedCompanyId(e.target.value);
                            setSelectedStoreId('');
                          }}
                          required={effectiveCompanyMode === 'join_existing'}
                          disabled={companiesLoading}
                          className="input mt-1 h-10 text-[13px]"
                          data-testid="reg-company-select"
                        >
                          <option value="">
                            {companiesLoading
                              ? t.auth.loadingCompanies
                              : companies.length === 0
                                ? t.auth.noCompaniesEmpty
                                : t.auth.selectCompanyPlaceholder}
                          </option>
                          {companies.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name} ({c.company_code})
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}

                    <StoreSelector
                      name="requestedStoreId"
                      companyId={selectedCompanyId || null}
                      value={selectedStoreId}
                      onChange={(id) => setSelectedStoreId(id)}
                      required={requiresStore}
                      stores={propStores}
                      initialLocale={locale}
                      testId="register-store-selector"
                    />

                    {(reqRole === 'manager' || reqRole === 'store_ops') && (
                      <div>
                        <label htmlFor="reg-designation" className="eyebrow">{t.auth.designationLabel} *</label>
                        <div className="relative mt-1">
                          <Briefcase className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
                          <input
                            id="reg-designation"
                            name="designation"
                            required={effectiveCompanyMode === 'join_existing'}
                            minLength={2}
                            maxLength={80}
                            placeholder={
                              reqRole === 'manager' ? t.auth.designationManagerPlaceholder : t.auth.designationWorkerPlaceholder
                            }
                            className="input h-10 pl-9 text-[13px]"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {reqRole !== 'admin' && (
                  <div>
                    <label htmlFor="reg-reason" className="eyebrow">{t.auth.reasonLabel}</label>
                    <input
                      id="reg-reason"
                      name="reason"
                      maxLength={500}
                      placeholder={t.auth.reasonPlaceholder}
                      className="input mt-1 h-10 text-[13px]"
                    />
                  </div>
                )}
              </>
            )}

            {regState.error && (
              <div
                className="flex items-start gap-2 rounded-lg border border-coral/35 bg-coral/10 px-3.5 py-2.5 text-[12.5px] font-medium text-coraltext"
                role="alert"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>{regState.error}</span>
              </div>
            )}

            <button
              className="btn-primary h-11 w-full text-[14px]"
              type="submit"
              disabled={regPending || (requiresStore && !selectedStoreId && effectiveCompanyMode === 'join_existing')}
            >
              {regPending
                ? t.auth.submittingRequest
                : inviteMeta
                  ? t.auth.submitInviteBtn
                  : reqRole === 'admin' && companyMode === 'create_company'
                    ? t.auth.submitAdminBtn
                    : locale === 'en'
                      ? 'Submit access request'
                      : t.auth.submitRequestBtn}
            </button>

            <p className="text-[11px] leading-relaxed text-slate">{t.auth.regDisclaimer}</p>
          </form>
        </div>
      )}
    </div>
  );
}
