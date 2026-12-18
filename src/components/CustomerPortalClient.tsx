'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  MapPin,
  Store,
  Star,
  Send,
  CheckCircle2,
  Clock,
  AlertTriangle,
  LogOut,
  MailWarning,
  MessageSquareHeart,
  RefreshCw,
  KeyRound,
  Copy,
  Check,
  Search,
  Printer,
  ArrowRight,
  User,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { customerLogoutAction } from '@/app/auth-actions';
import { Wordmark } from './Logo';
import { ThemeToggle } from './ThemeToggle';
import { LanguageToggle } from './LanguageToggle';
import { ResendVerificationCard } from './ResendVerificationCard';
import { formatDateTimeLocalized, getTranslations, tpl, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import { localizeCityName, localizeStoreName } from '@/lib/i18n/localize-data';

export interface PortalStore {
  id: string;
  store_code: string;
  store_name: string;
  region: string;
  city: string;
}

export interface PortalCategory {
  issue_type_id: string;
  issue_type: string;
  owner_function?: string;
}

export interface PortalSubmission {
  id: string;
  tracking_code?: string | null;
  store_id: string;
  city: string;
  original_text: string;
  rating: number | null;
  processing_status: 'pending' | 'processed' | 'failed';
  created_at: string;
  incident_status?: string | null;
  incident_summary_status?: string | null;
  stores?: { store_code: string; store_name: string } | null;
}

export function CustomerPortalClient({
  customer,
  initialStores,
  initialCategories = [],
  initialStoresError,
  initialSubmissions,
  highlightSubmissionId,
  authError,
  initialLocale = 'en',
}: {
  customer: {
    id: string;
    name: string;
    email: string;
    emailVerified: boolean;
    phoneVerified?: boolean;
    phoneE164?: string | null;
    smsOptIn?: boolean;
    city: string | null;
  } | null;
  initialStores: PortalStore[];
  initialCategories?: PortalCategory[];
  initialStoresError?: string | null;
  initialSubmissions: PortalSubmission[];
  highlightSubmissionId?: string;
  authError?: string;
  googleEnabled?: boolean;
  initialLocale?: RivetLocale;
}) {
  const router = useRouter();
  const locale = useRivetLocale(initialLocale);
  const tr = getTranslations(locale);
  const [smsOptIn, setSmsOptIn] = useState(Boolean(customer?.smsOptIn));
  const [smsConsentBusy, setSmsConsentBusy] = useState(false);

  const [stores, setStores] = useState<PortalStore[]>(initialStores);
  const [storesError, setStoresError] = useState<string | null>(initialStoresError ?? null);
  const [loadingStores, setLoadingStores] = useState(false);

  const [selectedCity, setSelectedCity] = useState<string>(customer?.city ?? '');
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  const [guestName, setGuestName] = useState<string>('');
  const [text, setText] = useState('');
  const [rating, setRating] = useState<number | ''>('');
  const [optionalCategory, setOptionalCategory] = useState('');
  const [contactInfo, setContactInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitOk, setSubmitOk] = useState<{ message: string; delayed: boolean; trackingCode?: string } | null>(null);
  const [copiedTrackId, setCopiedTrackId] = useState(false);
  const [submissions, setSubmissions] = useState<PortalSubmission[]>(initialSubmissions);

  const [uniqueTrackInput, setUniqueTrackInput] = useState('');
  const [uniqueTrackError, setUniqueTrackError] = useState<string | null>(null);
  const [recentTrackIds, setRecentTrackIds] = useState<
    Array<{ code: string; storeName: string; summary: string; createdAt: string }>
  >([]);

  const cities = [...new Set(stores.map((s) => s.city))].sort();
  const filteredStores = selectedCity ? stores.filter((s) => s.city === selectedCity) : stores;

  useEffect(() => {
    if (selectedStoreId && !filteredStores.some((s) => s.id === selectedStoreId)) {
      setSelectedStoreId('');
    }
  }, [selectedCity, filteredStores, selectedStoreId]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem('rivet.portal.recent_ids');
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setRecentTrackIds(parsed.slice(0, 6));
        }
      }
    } catch {
      /* ignore localStorage unavailable */
    }
  }, []);

  function rememberTrackingCode(code: string, storeName: string, summary: string) {
    setRecentTrackIds((prev) => {
      const next = [
        { code, storeName, summary: summary.slice(0, 80), createdAt: new Date().toISOString() },
        ...prev.filter((item) => item.code !== code),
      ].slice(0, 6);
      try {
        localStorage.setItem('rivet.portal.recent_ids', JSON.stringify(next));
      } catch {
        /* ignore storage quota */
      }
      return next;
    });
  }

  async function reloadStores() {
    setLoadingStores(true);
    setStoresError(null);
    try {
      const resp = await fetch('/api/portal/stores');
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        setStoresError(json.error || 'Could not load stores.');
      } else {
        setStores(json.stores ?? []);
      }
    } catch {
      setStoresError('Network error while loading store directory.');
    } finally {
      setLoadingStores(false);
    }
  }

  async function refreshSubmissions() {
    if (!customer) return;
    try {
      const resp = await fetch('/api/portal/feedback');
      const json = await resp.json();
      if (resp.ok && json.ok && Array.isArray(json.submissions)) {
        setSubmissions(json.submissions);
      }
    } catch {
      /* best effort */
    }
  }

  function handleUniqueIdTrackSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = uniqueTrackInput.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
    if (cleaned.length < 4) {
      setUniqueTrackError(
        locale === 'hi'
          ? 'कृपया अपना यूनिक ट्रैकिंग आईडी दर्ज करें (जैसे RVT-XXXX-XXXX)।'
          : locale === 'kn'
            ? 'ದಯವಿಟ್ಟು ನಿಮ್ಮ ವಿಶಿಷ್ಟ ಟ್ರ್ಯಾಕಿಂಗ್ ಐಡಿ ನಮೂದಿಸಿ (ಉದಾ. RVT-XXXX-XXXX).'
            : locale === 'te'
              ? 'దయచేసి మీ యూనిక్ ట్రాకింగ్ ఐడీని నమోదు చేయండి (ఉదా. RVT-XXXX-XXXX).'
              : 'Enter your Unique Tracking ID (e.g. RVT-XXXX-XXXX).',
      );
      return;
    }
    setUniqueTrackError(null);
    router.push(`/portal/track?id=${encodeURIComponent(cleaned)}`);
  }

  async function toggleSmsConsent(nextVal: boolean) {
    setSmsConsentBusy(true);
    try {
      const resp = await fetch('/api/portal/consent', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ smsOptIn: nextVal }),
      });
      if (resp.status === 401) {
        window.location.assign('/portal?error=Session%20expired.%20Please%20sign%20in%20again.');
        return;
      }
      const json = await resp.json();
      if (resp.ok && json.ok) {
        setSmsOptIn(Boolean(json.smsOptIn));
      }
    } catch {
      /* ignore network toggle errors cleanly */
    } finally {
      setSmsConsentBusy(false);
    }
  }

  async function handleSubmitFeedback(e: React.FormEvent) {
    e.preventDefault();
    setSubmitError(null);
    setSubmitOk(null);
    if (!selectedStoreId) {
      setSubmitError('Please choose your store before sending feedback.');
      return;
    }
    if (text.trim().length < 5) {
      setSubmitError('Please describe your store experience (at least 5 characters).');
      return;
    }

    const idempotencyKey = `portal-${crypto.randomUUID()}`;
    setSubmitting(true);
    try {
      const endpoint = customer ? '/api/portal/feedback' : '/api/portal/public';
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeId: selectedStoreId,
          customerName: !customer && guestName.trim() ? guestName.trim() : undefined,
          text: text.trim(),
          rating: rating === '' ? undefined : Number(rating),
          optionalCategory: optionalCategory || undefined,
          contactInfo: contactInfo.trim() || undefined,
          idempotencyKey,
        }),
      });
      const json = await resp.json();
      if (resp.status === 401 && customer) {
        setSubmitError('Your session expired. You can still submit directly without signing in.');
        return;
      }
      if (!resp.ok || !json.ok) {
        setSubmitError(json.error || 'Could not save your feedback. Please try again.');
        return;
      }
      const delayed = Boolean(json.processingStatus && json.processingStatus !== 'processed');
      const code = typeof json.trackingCode === 'string' ? json.trackingCode : undefined;
      const storeLabel = stores.find((s) => s.id === selectedStoreId)?.store_name ?? 'Store';
      if (code) {
        rememberTrackingCode(code, storeLabel, text.trim());
      }
      setSubmitOk({
        delayed,
        trackingCode: code,
        message: delayed
          ? 'Thank you! Your feedback has been saved safely. Detailed analysis is queued for retry — you do not need to submit again.'
          : 'Thank you! Your feedback was received and shared with the store operations team.',
      });
      setText('');
      setRating('');
      setOptionalCategory('');
      setContactInfo('');
      setGuestName('');
      await refreshSubmissions();
    } catch {
      setSubmitError('Connection error while sending your feedback. Please retry.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line bg-surface/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/portal" aria-label={tr.chrome.homeAria} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-cobalt">
              <Wordmark adaptive locale={locale} />
            </Link>
            <span className="hidden rounded-full border border-cobalt/35 bg-cobalt/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-cobalttext sm:inline-block">
              {tr.portal.eyebrow}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/portal/track"
              className="btn-ghost !py-1.5 !text-[12px]"
              data-testid="portal-track-nav"
            >
              <Search className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
              {locale === 'hi' ? 'स्थिति ट्रैक करें' : locale === 'kn' ? 'ಸ್ಥಿತಿ ಟ್ರ್ಯಾಕ್ ಮಾಡಿ' : locale === 'te' ? 'స్థితిని ట్రాక్ చేయండి' : 'Track Feedback'}
            </Link>
            <LanguageToggle initialLocale={locale} compact />
            <ThemeToggle segmented />
            {customer && (
              <form action={customerLogoutAction}>
                <button className="btn-ghost !py-1.5 !text-[12px]" data-testid="portal-logout">
                  <LogOut className="h-3.5 w-3.5" aria-hidden />
                  {tr.shell.signOut}
                </button>
              </form>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
        {!customer ? (
          <div className="space-y-8">
            <div className="grid gap-6 lg:grid-cols-[1.25fr_0.95fr] lg:items-start">
              {/* Direct OTP-free Feedback Form -> issues Unique ID RVT-XXXX-XXXX immediately */}
              <section className="panel p-6 sm:p-7">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="inline-flex items-center gap-2 rounded-full border border-cobalt/35 bg-cobalt/10 px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-cobalttext">
                      <MessageSquareHeart className="h-3.5 w-3.5" aria-hidden />
                      {tr.portal.eyebrow} · Instant Tracking ID
                    </div>
                    <h1 className="mt-2 text-[26px] font-extrabold tracking-tight text-ink sm:text-[30px]">
                      {tr.portal.heroTitle}
                    </h1>
                  </div>
                  <button
                    type="button"
                    onClick={reloadStores}
                    disabled={loadingStores}
                    className="btn-ghost !py-1.5 !text-[12px]"
                    title={tr.portal.refreshStores}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingStores ? 'animate-spin' : ''}`} aria-hidden />
                    {tr.portal.refreshStores}
                  </button>
                </div>
                <p className="mt-1.5 text-[13.5px] leading-relaxed text-slate">
                  {locale === 'hi'
                    ? 'बिना किसी OTP या पासवर्ड के अपनी प्रतिक्रिया साझा करें। आपको तुरंत एक यूनिक ट्रैकिंग आईडी (RVT-XXXX-XXXX) मिलेगी।'
                    : locale === 'kn'
                      ? 'OTP ಅಥವಾ ಪಾಸ್‌ವರ್ಡ್ ಇಲ್ಲದೆ ನೇರವಾಗಿ ಪ್ರತಿಕ್ರಿಯೆ ನೀಡಿ. ತಕ್ಷಣವೇ ನಿಮಗೆ ವಿಶಿಷ್ಟ ಟ್ರ್ಯಾಕಿಂಗ್ ಐಡಿ (RVT-XXXX-XXXX) ಸಿಗುತ್ತದೆ.'
                      : locale === 'te'
                        ? 'OTP లేదా పాస్‌వర్డ్ లేకుండా నేరుగా అభిప్రాయం పంపండి. వెంటనే మీకు యూనిక్ ట్రాకింగ్ ఐడీ (RVT-XXXX-XXXX) లభిస్తుంది.'
                        : 'Submit feedback directly with no OTP or password required. You will receive a Unique Tracking ID (RVT-XXXX-XXXX) to check live status & chat anytime.'}
                </p>

                {authError && (
                  <div role="alert" className="mt-4 rounded-lg border border-coral/60 bg-coral/10 p-3 text-[12.5px] font-semibold text-coraltext">
                    {authError}
                  </div>
                )}

                {storesError ? (
                  <div role="alert" className="mt-4 rounded-xl border border-coral/60 bg-coral/10 p-4 text-[13px] text-coraltext">
                    <div className="flex items-center gap-2 font-bold">
                      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                      {storesError}
                    </div>
                  </div>
                ) : stores.length === 0 ? (
                  <div className="mt-4 rounded-xl border border-line bg-elevated/50 p-5 text-[13px] text-slate">
                    {tr.portal.noStoresPublished}
                  </div>
                ) : (
                  <form onSubmit={handleSubmitFeedback} className="mt-5 space-y-4" data-testid="portal-feedback-form">
                    {submitError && (
                      <div role="alert" className="rounded-lg border border-coral/60 bg-coral/10 p-3 text-[12.5px] font-semibold text-coraltext">
                        {submitError}
                      </div>
                    )}
                    {submitOk && (
                      <div
                        role="status"
                        data-testid="portal-submit-success"
                        className="rounded-xl border border-mint/50 bg-mint/10 p-4 text-[13px] text-ink"
                      >
                        <div className="flex items-center gap-2 font-bold">
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-teal" aria-hidden />
                          <span>{submitOk.message}</span>
                        </div>
                        {submitOk.trackingCode && (
                          <div className="mt-3 rounded-lg border border-cobalt/35 bg-surface p-3">
                            <div className="eyebrow">Your Unique Tracking ID (Save this to login & track anytime)</div>
                            <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                              <span
                                className="font-mono text-[16px] font-extrabold tracking-wider text-cobalttext"
                                data-testid="portal-generated-tracking-id"
                              >
                                {submitOk.trackingCode}
                              </span>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(submitOk.trackingCode ?? '');
                                    setCopiedTrackId(true);
                                    setTimeout(() => setCopiedTrackId(false), 1800);
                                  }}
                                  className="btn-ghost !py-1 !px-2 !text-[11px]"
                                >
                                  {copiedTrackId ? <Check className="h-3 w-3 text-teal" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                                  {copiedTrackId ? 'Copied' : 'Copy ID'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => window.print()}
                                  className="btn-ghost !py-1 !px-2 !text-[11px]"
                                >
                                  <Printer className="h-3 w-3" aria-hidden />
                                  Print
                                </button>
                                <Link
                                  href={`/portal/track?id=${encodeURIComponent(submitOk.trackingCode)}`}
                                  className="btn !py-1 !px-2.5 !text-[11px]"
                                >
                                  Open Live Tracker <ArrowRight className="h-3 w-3" aria-hidden />
                                </Link>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="eyebrow flex items-center gap-1.5">
                          <MapPin className="h-3 w-3 text-slate" aria-hidden />
                          {tr.auth.cityLabel}
                        </span>
                        <select
                          value={selectedCity}
                          onChange={(e) => setSelectedCity(e.target.value)}
                          className="field mt-1 w-full"
                          data-testid="portal-city-select"
                        >
                          <option value="">{tr.portal.allCities} ({cities.length})</option>
                          {cities.map((c) => (
                            <option key={c} value={c}>
                              {localizeCityName(c, locale)}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="block">
                        <span className="eyebrow flex items-center gap-1.5">
                          <Store className="h-3 w-3 text-slate" aria-hidden />
                          {tr.portal.storeRequiredLabel}
                        </span>
                        <select
                          required
                          value={selectedStoreId}
                          onChange={(e) => setSelectedStoreId(e.target.value)}
                          className="field mt-1 w-full"
                          data-testid="portal-store-select"
                        >
                          <option value="">{tr.portal.selectStoreOpt}</option>
                          {filteredStores.map((s) => (
                            <option key={s.id} value={s.id}>
                              {s.store_code} · {localizeStoreName(s.store_name, locale)} ({localizeCityName(s.city, locale)})
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="eyebrow flex items-center gap-1.5">
                          <User className="h-3 w-3 text-slate" aria-hidden />
                          Customer name (Optional)
                        </span>
                        <input
                          value={guestName}
                          onChange={(e) => setGuestName(e.target.value)}
                          maxLength={120}
                          placeholder="Your name"
                          className="field mt-1 w-full"
                        />
                      </label>
                      <label className="block">
                        <span className="eyebrow">{tr.portal.followUpLabel}</span>
                        <input
                          value={contactInfo}
                          onChange={(e) => setContactInfo(e.target.value)}
                          maxLength={160}
                          placeholder={tr.portal.followUpPlaceholder}
                          className="field mt-1 w-full"
                        />
                      </label>
                    </div>

                    <label className="block">
                      <span className="eyebrow">{tr.portal.yourFeedbackLabel}</span>
                      <textarea
                        required
                        rows={4}
                        minLength={5}
                        maxLength={4000}
                        value={text}
                        onChange={(e) => setText(e.target.value)}
                        placeholder={tr.portal.feedbackPlaceholder}
                        className="field mt-1 w-full"
                        data-testid="portal-feedback-text"
                      />
                    </label>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div>
                        <span className="eyebrow flex items-center gap-1.5">
                          <Star className="h-3 w-3 text-slate" aria-hidden />
                          {tr.portal.ratingOptionalLabel}
                        </span>
                        <div className="mt-1.5 flex gap-1.5" role="group" aria-label={tr.portal.ratingOptionalLabel}>
                          {[1, 2, 3, 4, 5].map((n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setRating(rating === n ? '' : n)}
                              aria-pressed={rating === n}
                              className={`flex h-9 w-9 items-center justify-center rounded-lg border text-[13px] font-bold transition-colors ${
                                rating === n
                                  ? 'border-cobalt bg-cobalt text-white'
                                  : 'border-line bg-surface text-slate hover:text-ink'
                              }`}
                            >
                              {n}
                            </button>
                          ))}
                        </div>
                      </div>

                      <label className="block">
                        <span className="eyebrow">{tr.portal.categoryOptionalLabel}</span>
                        <select value={optionalCategory} onChange={(e) => setOptionalCategory(e.target.value)} className="field mt-1 w-full">
                          <option value="">{tr.portal.autoDetectOpt}</option>
                          {initialCategories.map((c) => (
                            <option key={c.issue_type_id} value={c.issue_type_id}>
                              {c.issue_type}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <button type="submit" disabled={submitting} className="btn w-full justify-center py-2.5" data-testid="portal-submit-btn">
                      <Send className="h-4 w-4" aria-hidden />
                      {submitting ? tr.portal.sendingFeedbackBtn : tr.portal.submitFeedbackBtn}
                    </button>
                  </form>
                )}
              </section>

              {/* Track Anytime / Customer Login via Unique ID (No OTP Needed) */}
              <div className="space-y-4">
                <section className="panel p-6 sm:p-7" data-testid="portal-unique-id-login-panel">
                  <div className="mb-4 border-b border-line pb-3">
                    <div className="inline-flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wider text-cobalttext">
                      <KeyRound className="h-4 w-4" aria-hidden />
                      {locale === 'hi'
                        ? 'यूनिक आईडी से लॉगिन / स्थिति देखें'
                        : locale === 'kn'
                          ? 'ವಿಶಿಷ್ಟ ಐಡಿ ಮೂಲಕ ಲಾಗಿನ್ / ಸ್ಥಿತಿ ನೋಡಿ'
                          : locale === 'te'
                            ? 'యూనిక్ ఐడీతో లాగిన్ / స్థితి చూడండి'
                            : 'Sign In & Track with Unique ID'}
                    </div>
                    <p className="mt-1 text-[12.5px] text-slate">
                      {locale === 'hi'
                        ? 'अपनी शिकायत की लाइव स्थिति, प्रूफ-ऑफ़-फिक्स और मैनेजर से चैट देखने के लिए अपना RVT ट्रैकिंग आईडी डालें।'
                        : locale === 'kn'
                          ? 'ನಿಮ್ಮ ದೂರಿನ ಲೈವ್ ಸ್ಥಿತಿ ಮತ್ತು ವ್ಯವಸ್ಥಾಪಕರ ಪ್ರತಿಕ್ರಿಯೆ ನೋಡಲು RVT ಟ್ರ್ಯಾಕಿಂಗ್ ಐಡಿ ನಮೂದಿಸಿ.'
                          : locale === 'te'
                            ? 'మీ ఫిర్యాదు లైవ్ స్థితి మరియు మేనేజర్ స్పందన చూడటానికి మీ RVT ట్రాకింగ్ ఐడీ నమోదు చేయండి.'
                            : 'Already submitted feedback? Enter your Unique Tracking ID anytime to see live progress, proof-of-fix updates, and message the store team.'}
                    </p>
                  </div>

                  <form onSubmit={handleUniqueIdTrackSubmit} className="space-y-3" data-testid="portal-unique-id-form">
                    {uniqueTrackError && (
                      <div role="alert" className="rounded-lg border border-coral/60 bg-coral/10 p-2.5 text-[12px] font-semibold text-coraltext">
                        {uniqueTrackError}
                      </div>
                    )}
                    <label className="block">
                      <span className="eyebrow">Unique Tracking ID</span>
                      <input
                        value={uniqueTrackInput}
                        onChange={(e) => setUniqueTrackInput(e.target.value)}
                        placeholder="RVT-XXXX-XXXX"
                        className="field mt-1 w-full font-mono text-[14px] uppercase tracking-wider"
                        data-testid="portal-unique-id-input"
                      />
                    </label>
                    <button type="submit" className="btn w-full justify-center py-2.5" data-testid="portal-unique-id-submit">
                      <Search className="h-4 w-4" aria-hidden />
                      {locale === 'hi'
                        ? 'लाइव ट्रैकर खोलें'
                        : locale === 'kn'
                          ? 'ಲೈವ್ ಟ್ರ್ಯಾಕರ್ ತೆರೆಯಿರಿ'
                          : locale === 'te'
                            ? 'లైవ్ ట్రాకర్ తెరవండి'
                            : 'Open Live Status & Messages'}
                    </button>
                  </form>

                  {recentTrackIds.length > 0 && (
                    <div className="mt-5 border-t border-line pt-4">
                      <div className="eyebrow">Recent Tracking IDs on This Device</div>
                      <ul className="mt-2 space-y-2">
                        {recentTrackIds.map((item) => (
                          <li key={item.code}>
                            <Link
                              href={`/portal/track?id=${encodeURIComponent(item.code)}`}
                              className="flex items-center justify-between gap-2 rounded-lg border border-line bg-elevated/50 px-3 py-2 text-[12px] transition-colors hover:border-cobalt/50 hover:bg-elevated"
                            >
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-cobalttext">{item.code}</div>
                                <div className="truncate text-[11px] text-slate">{item.storeName} · {item.summary}</div>
                              </div>
                              <ArrowRight className="h-3.5 w-3.5 shrink-0 text-cobalttext" aria-hidden />
                            </Link>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="mt-4 border-t border-line pt-3 text-center text-[12px] text-slate">
                    {tr.portal.staffPrompt}{' '}
                    <Link href="/login" className="font-semibold text-cobalttext hover:underline">
                      {tr.portal.staffSignInLink}
                    </Link>
                  </div>
                </section>

                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-1">
                  <div className="rounded-xl border border-line bg-surface p-4">
                    <div className="text-[13px] font-bold text-ink">{tr.portal.feature1Title}</div>
                    <p className="mt-1 text-[12px] text-slate">{tr.portal.feature1Body}</p>
                  </div>
                  <div className="rounded-xl border border-line bg-surface p-4">
                    <div className="text-[13px] font-bold text-ink">{tr.portal.feature2Title}</div>
                    <p className="mt-1 text-[12px] text-slate">{tr.portal.feature2Body}</p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : !customer.emailVerified && !customer.phoneVerified ? (
          <div className="mx-auto max-w-lg panel p-6" data-testid="portal-unverified-gate">
            <div className="flex items-start gap-3 rounded-xl border border-amber/50 bg-amber/10 p-4">
              <MailWarning className="mt-0.5 h-5 w-5 shrink-0 text-ambertext" aria-hidden />
              <div>
                <h1 className="text-[16px] font-extrabold text-ink">{tr.auth.gates.emailReqTitle}</h1>
                <p className="mt-1 text-[13px] text-slate">
                  {tr.portal.verifyEmailNotice} ({customer.email})
                </p>
              </div>
            </div>
            <ResendVerificationCard email={customer.email} next="/portal" />
          </div>
        ) : (
          <div className="grid gap-6 lg:grid-cols-[1.25fr_1fr] lg:items-start">
            <section className="panel p-6 sm:p-7">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="eyebrow text-cobalttext">{tpl(tr.portal.signedInAs, { name: customer.name })}</div>
                  <h1 className="mt-1 text-[24px] font-extrabold tracking-tight text-ink">{tr.portal.submitHeading}</h1>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {customer.phoneVerified && (
                    <button
                      type="button"
                      disabled={smsConsentBusy}
                      onClick={() => void toggleSmsConsent(!smsOptIn)}
                      className={`btn-ghost !py-1.5 !text-[12px] ${smsOptIn ? '!border-mint/50 text-teal' : ''}`}
                    >
                      {smsOptIn ? tr.portal.smsAlertsOn : tr.portal.smsAlertsOff}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={reloadStores}
                    disabled={loadingStores}
                    className="btn-ghost !py-1.5 !text-[12px]"
                    title={tr.portal.refreshStores}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${loadingStores ? 'animate-spin' : ''}`} aria-hidden />
                    {tr.portal.refreshStores}
                  </button>
                </div>
              </div>
              <p className="mt-1.5 text-[13px] text-slate">{tr.portal.hintLanguages}</p>

              {storesError ? (
                <div role="alert" className="mt-4 rounded-xl border border-coral/60 bg-coral/10 p-4 text-[13px] text-coraltext">
                  <div className="flex items-center gap-2 font-bold">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
                    {storesError}
                  </div>
                </div>
              ) : stores.length === 0 ? (
                <div className="mt-4 rounded-xl border border-line bg-elevated/50 p-5 text-[13px] text-slate">
                  {tr.portal.noStoresPublished}
                </div>
              ) : (
                <form onSubmit={handleSubmitFeedback} className="mt-5 space-y-4" data-testid="portal-feedback-form">
                  {submitError && (
                    <div role="alert" className="rounded-lg border border-coral/60 bg-coral/10 p-3 text-[12.5px] font-semibold text-coraltext">
                      {submitError}
                    </div>
                  )}
                  {submitOk && (
                    <div
                      role="status"
                      data-testid="portal-submit-success"
                      className={`rounded-xl border p-4 text-[13px] ${
                        submitOk.delayed
                          ? 'border-amber/50 bg-amber/10 text-ink'
                          : 'border-mint/50 bg-mint/10 text-ink'
                      }`}
                    >
                      <div className="flex items-center gap-2 font-bold">
                        <CheckCircle2 className={`h-4 w-4 shrink-0 ${submitOk.delayed ? 'text-ambertext' : 'text-teal'}`} aria-hidden />
                        <span>{submitOk.message}</span>
                      </div>
                      {submitOk.trackingCode && (
                        <div className="mt-3 rounded-lg border border-cobalt/35 bg-surface p-3">
                          <div className="eyebrow">Your Tracking ID (No login needed to track)</div>
                          <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
                            <span
                              className="font-mono text-[15px] font-extrabold tracking-wider text-cobalttext"
                              data-testid="portal-generated-tracking-id"
                            >
                              {submitOk.trackingCode}
                            </span>
                            <div className="flex flex-wrap items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard?.writeText(submitOk.trackingCode ?? '');
                                  setCopiedTrackId(true);
                                  setTimeout(() => setCopiedTrackId(false), 1800);
                                }}
                                className="btn-ghost !py-1 !px-2 !text-[11px]"
                              >
                                {copiedTrackId ? <Check className="h-3 w-3 text-teal" aria-hidden /> : <Copy className="h-3 w-3" aria-hidden />}
                                {copiedTrackId ? 'Copied' : 'Copy ID'}
                              </button>
                              <button
                                type="button"
                                onClick={() => window.print()}
                                className="btn-ghost !py-1 !px-2 !text-[11px]"
                              >
                                <Printer className="h-3 w-3" aria-hidden />
                                Print
                              </button>
                              <Link
                                href={`/portal/track?id=${encodeURIComponent(submitOk.trackingCode)}`}
                                className="btn !py-1 !px-2.5 !text-[11px]"
                              >
                                Track Status <ArrowRight className="h-3 w-3" aria-hidden />
                              </Link>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="eyebrow flex items-center gap-1.5">
                        <MapPin className="h-3 w-3 text-slate" aria-hidden />
                        {tr.auth.cityLabel}
                      </span>
                      <select
                        value={selectedCity}
                        onChange={(e) => setSelectedCity(e.target.value)}
                        className="field mt-1 w-full"
                        data-testid="portal-city-select"
                      >
                        <option value="">{tr.portal.allCities} ({cities.length})</option>
                        {cities.map((c) => (
                          <option key={c} value={c}>
                            {localizeCityName(c, locale)}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block">
                      <span className="eyebrow flex items-center gap-1.5">
                        <Store className="h-3 w-3 text-slate" aria-hidden />
                        {tr.portal.storeRequiredLabel}
                      </span>
                      <select
                        required
                        value={selectedStoreId}
                        onChange={(e) => setSelectedStoreId(e.target.value)}
                        className="field mt-1 w-full"
                        data-testid="portal-store-select"
                      >
                        <option value="">{tr.portal.selectStoreOpt}</option>
                        {filteredStores.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.store_code} · {localizeStoreName(s.store_name, locale)} ({localizeCityName(s.city, locale)})
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block">
                    <span className="eyebrow">{tr.portal.yourFeedbackLabel}</span>
                    <textarea
                      required
                      rows={4}
                      minLength={5}
                      maxLength={4000}
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      placeholder={tr.portal.feedbackPlaceholder}
                      className="field mt-1 w-full"
                      data-testid="portal-feedback-text"
                    />
                  </label>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <span className="eyebrow flex items-center gap-1.5">
                        <Star className="h-3 w-3 text-slate" aria-hidden />
                        {tr.portal.ratingOptionalLabel}
                      </span>
                      <div className="mt-1.5 flex gap-1.5" role="group" aria-label={tr.portal.ratingOptionalLabel}>
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setRating(rating === n ? '' : n)}
                            aria-pressed={rating === n}
                            className={`flex h-9 w-9 items-center justify-center rounded-lg border text-[13px] font-bold transition-colors ${
                              rating === n
                                ? 'border-cobalt bg-cobalt text-white'
                                : 'border-line bg-surface text-slate hover:text-ink'
                            }`}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>

                    <label className="block">
                      <span className="eyebrow">{tr.portal.categoryOptionalLabel}</span>
                      <select value={optionalCategory} onChange={(e) => setOptionalCategory(e.target.value)} className="field mt-1 w-full">
                        <option value="">{tr.portal.autoDetectOpt}</option>
                        {initialCategories.map((c) => (
                          <option key={c.issue_type_id} value={c.issue_type_id}>
                            {c.issue_type}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <label className="block">
                    <span className="eyebrow">{tr.portal.followUpLabel}</span>
                    <input
                      value={contactInfo}
                      onChange={(e) => setContactInfo(e.target.value)}
                      maxLength={160}
                      placeholder={tr.portal.followUpPlaceholder}
                      className="field mt-1 w-full"
                    />
                  </label>

                  <button type="submit" disabled={submitting} className="btn w-full justify-center py-2.5" data-testid="portal-submit-btn">
                    <Send className="h-4 w-4" aria-hidden />
                    {submitting ? tr.portal.sendingFeedbackBtn : tr.portal.submitFeedbackBtn}
                  </button>
                </form>
              )}
            </section>

            <section className="panel overflow-hidden" aria-label={tr.portal.privateHistoryNote}>
              <div className="border-b border-line bg-elevated/55 px-5 py-4">
                <h2 className="panel-title">{tpl(tr.portal.mySubmissions, { count: submissions.length })}</h2>
                <p className="mt-0.5 text-[12px] text-slate">{tr.portal.privateHistoryNote}</p>
              </div>
              {submissions.length === 0 ? (
                <div className="p-5 text-[13px] text-slate" data-testid="portal-empty-history">
                  {tr.portal.noSubmissionsYet}
                </div>
              ) : (
                <ul className="divide-y divide-line">
                  {submissions.map((s) => (
                    <li
                      key={s.id}
                      className={`p-4 text-[13px] ${highlightSubmissionId === s.id ? 'bg-cobalt/10 ring-1 ring-inset ring-cobalt/40' : ''}`}
                      data-testid="portal-history-item"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-ink">
                          {s.stores ? `${s.stores.store_code} · ${localizeStoreName(s.stores.store_name, locale)}` : localizeCityName(s.city, locale)}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-bold uppercase ${
                            s.incident_status === 'resolved'
                              ? 'border-mint/50 bg-mint/15 text-teal'
                              : s.processing_status === 'processed'
                                ? 'border-mint/45 bg-mint/10 text-teal'
                                : s.processing_status === 'pending'
                                  ? 'border-amber/45 bg-amber/10 text-ambertext'
                                  : 'border-coral/45 bg-coral/10 text-coraltext'
                          }`}
                        >
                          {s.incident_status === 'resolved' || s.processing_status === 'processed' ? (
                            <CheckCircle2 className="h-3 w-3" aria-hidden />
                          ) : (
                            <Clock className="h-3 w-3" aria-hidden />
                          )}
                          {s.incident_summary_status
                            ? s.incident_summary_status
                            : s.processing_status === 'processed'
                              ? tr.portal.processedBadge
                              : s.processing_status === 'pending'
                                ? tr.portal.pendingBadge
                                : tr.portal.queuedRetryBadge}
                        </span>
                      </div>
                      <p className="mt-1.5 text-ink">{s.original_text}</p>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate">
                        <div className="flex flex-wrap items-center gap-2">
                          <span>{s.rating ? tpl(tr.portal.ratingOutOf5, { rating: s.rating }) : tr.portal.noRatingGiven}</span>
                          {s.tracking_code && (
                            <Link
                              href={`/portal/track?id=${encodeURIComponent(s.tracking_code)}`}
                              className="inline-flex items-center gap-1 rounded border border-cobalt/35 bg-cobalt/10 px-2 py-0.5 font-mono text-[10.5px] font-bold text-cobalttext hover:bg-cobalt/20"
                            >
                              {s.tracking_code} <ArrowRight className="h-3 w-3" aria-hidden />
                            </Link>
                          )}
                        </div>
                        <span>{formatDateTimeLocalized(s.created_at, locale)}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
