'use client';
import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Building2, Camera, Check, CheckCircle2, Copy, MapPin, Printer, QrCode, Search, Send, Star, Trash2 } from 'lucide-react';
import { Wordmark } from './Logo';
import { LanguageToggle } from './LanguageToggle';
import { getTranslations, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import { CATEGORIES, type Category } from '@/engine';
import { getCategoryLabel } from '@/lib/category-labels';
import { localizeCityName, localizeStoreName } from '@/lib/i18n/localize-data';
import type { CompanyIdentity, CompanyStoreOption } from '@/lib/company-qr';

interface PhotoDraft {
  name: string;
  size: number;
  dataUrl: string;
}

const PRIORITY_STYLE: Record<string, string> = {
  P1: 'border-coral/50 bg-coral/15 text-coraltext',
  P2: 'border-amber/50 bg-amber/15 text-ambertext',
  P3: 'border-cobalt/45 bg-cobalt/15 text-cobalttext',
  P4: 'border-line bg-elevated text-slate',
};

export function QrFeedbackClient({
  company,
  stores,
  initialStoreCode,
  qrToken,
  initialLocale = 'en',
}: {
  company: CompanyIdentity;
  stores: CompanyStoreOption[];
  initialStoreCode?: string;
  qrToken: string;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  const tr = getTranslations(locale);
  const [selectedStoreCode, setSelectedStoreCode] = useState(
    initialStoreCode || stores[0]?.store_code || '',
  );
  const [customerName, setCustomerName] = useState('');
  const [mobileNumber, setMobileNumber] = useState('');
  const [email, setEmail] = useState('');
  const [issueCategory, setIssueCategory] = useState<'auto' | Category>('auto');
  const [text, setText] = useState('');
  const [rating, setRating] = useState<number | ''>('');
  const [smsOptIn, setSmsOptIn] = useState(false);
  const [photos, setPhotos] = useState<PhotoDraft[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<{
    message: string;
    branchName: string;
    ref?: string;
    trackingCode?: string;
    classifiedAs?: string;
    priority?: string;
    priorityReason?: string;
    notifiedSummary?: string;
  } | null>(null);
  const [copiedId, setCopiedId] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => `qr-${crypto.randomUUID()}`);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const selectedStore = useMemo(
    () => stores.find((s) => s.store_code === selectedStoreCode) ?? stores[0] ?? null,
    [stores, selectedStoreCode],
  );

  async function handleFilesSelected(e: React.ChangeEvent<HTMLInputElement>) {
    setErr(null);
    const files = Array.from(e.target.files ?? []);
    if (!files.length) return;
    if (photos.length + files.length > 5) {
      setErr('You can attach at most 5 photo evidence images per submission.');
      e.target.value = '';
      return;
    }

    const nextDrafts: PhotoDraft[] = [];
    for (const file of files) {
      if (!/^image\/(jpeg|png|webp)$/i.test(file.type)) {
        setErr(`${file.name}: Only JPG, PNG, or WebP photos are allowed.`);
        e.target.value = '';
        return;
      }
      if (file.size > 5 * 1024 * 1024) {
        setErr(`${file.name}: Image exceeds the 5 MB limit.`);
        e.target.value = '';
        return;
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsDataURL(file);
      });
      nextDrafts.push({ name: file.name, size: file.size, dataUrl });
    }
    setPhotos((prev) => [...prev, ...nextDrafts].slice(0, 5));
    e.target.value = '';
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);

    if (!selectedStore) {
      setErr('Please select the branch you visited.');
      return;
    }
    const phoneDigits = mobileNumber.replace(/\D/g, '');
    if (phoneDigits.length < 10 || phoneDigits.length > 15) {
      setErr('Please enter a valid 10-to-15-digit mobile number for branch follow-up.');
      return;
    }
    if (text.trim().length < 5) {
      setErr('Please enter at least 5 characters describing the problem.');
      return;
    }

    setBusy(true);
    try {
      const res = await fetch('/api/qr/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          qrToken,
          storeCode: selectedStore.store_code,
          customerName: customerName.trim() || undefined,
          mobileNumber: mobileNumber.trim(),
          email: email.trim() || undefined,
          issueCategory,
          text: text.trim(),
          rating: rating === '' ? undefined : Number(rating),
          smsOptIn,
          photos: photos.map((p) => ({ name: p.name, dataUrl: p.dataUrl })),
          idempotencyKey,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setErr(json.error || 'Could not submit your feedback. Please retry.');
        return;
      }
      const nc = json.notified as { adminCount?: number; managerCount?: number; operatorCount?: number } | undefined;
      const notifiedText = nc
        ? `${nc.adminCount ?? 0} Admin · ${nc.managerCount ?? 0} Manager · ${nc.operatorCount ?? 0} Store Operator notified`
        : 'Store team notified';

      setDone({
        message: json.message,
        branchName: json.storeName ?? selectedStore.store_name,
        ref: json.trackingCode ?? json.referenceId ?? json.submissionId,
        trackingCode: typeof json.trackingCode === 'string' ? json.trackingCode : undefined,
        classifiedAs: json.classifiedAs,
        priority: json.priority,
        priorityReason: json.priorityReason,
        notifiedSummary: notifiedText,
      });
      setText('');
      setRating('');
      setPhotos([]);
      setSmsOptIn(false);
      setIdempotencyKey(`qr-${crypto.randomUUID()}`);
    } catch {
      setErr('Network error while submitting feedback. Please retry.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas px-4 py-6 text-ink">
      <div className="mx-auto max-w-lg space-y-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <Link href={`/qr/${encodeURIComponent(qrToken)}`} aria-label={tr.chrome.homeAria} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-cobalt">
            <Wordmark adaptive locale={locale} />
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/portal/track" className="btn-ghost !py-1 !px-2.5 !text-[11px]">
              <Search className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
              {locale === 'hi' ? 'स्थिति ट्रैक करें' : locale === 'kn' ? 'ಸ್ಥಿತಿ ಟ್ರ್ಯಾಕ್' : locale === 'te' ? 'స్థితి ట్రాక్' : 'Track Status'}
            </Link>
            <LanguageToggle initialLocale={locale} compact />
            <span className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-bold text-cobalttext">
              <QrCode className="h-3.5 w-3.5" aria-hidden />
              {tr.portal.qrLiveBadge}
            </span>
          </div>
        </header>

        <section className="panel border-t-2 border-t-cobalt p-5">
          <div className="flex items-start gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-cobalt/35 bg-cobalt/15 text-cobalttext">
              <Building2 className="h-5 w-5" aria-hidden />
            </span>
            <div>
              <h1 className="text-[19px] font-extrabold text-ink">Welcome to {company.name}</h1>
              <p className="mt-0.5 text-[13px] text-slate">
                We value your feedback. Please tell us about your experience.
              </p>
            </div>
          </div>
        </section>

        {done ? (
          <section role="status" className="panel border-t-2 border-t-mint p-5 space-y-3.5">
            <div className="flex items-center gap-2 text-[17px] font-extrabold text-teal">
              <CheckCircle2 className="h-5 w-5" aria-hidden />
              {tr.portal.qrConfirmedTitle}
            </div>
            <p className="text-[13.5px] leading-relaxed text-ink">
              Thank you! Your feedback for <b>{done.branchName}</b> ({company.name}) was submitted
              {done.ref ? ` (Ref: ${done.ref}).` : '.'}
            </p>
            {done.trackingCode && (
              <div className="rounded-xl border border-cobalt/40 bg-cobalt/10 p-4 space-y-2.5">
                <div className="eyebrow text-cobalttext">Your Unique Tracking ID (Save to track live status)</div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className="font-mono text-[18px] font-extrabold tracking-widest text-ink"
                    data-testid="qr-generated-tracking-id"
                  >
                    {done.trackingCode}
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(done.trackingCode ?? '');
                        setCopiedId(true);
                        setTimeout(() => setCopiedId(false), 1800);
                      }}
                      className="btn-ghost !py-1.5 !px-2.5 !text-[11.5px]"
                    >
                      {copiedId ? <Check className="h-3.5 w-3.5 text-teal" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
                      {copiedId ? 'Copied' : 'Copy ID'}
                    </button>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="btn-ghost !py-1.5 !px-2.5 !text-[11.5px]"
                    >
                      <Printer className="h-3.5 w-3.5" aria-hidden />
                      Print
                    </button>
                  </div>
                </div>
                <Link
                  href={`/portal/track?id=${encodeURIComponent(done.trackingCode)}`}
                  className="btn w-full justify-center !py-2 !text-[12.5px]"
                  data-testid="qr-track-status-link"
                >
                  Track Live Status (No login required) <ArrowRight className="h-4 w-4" aria-hidden />
                </Link>
              </div>
            )}
            <div className="space-y-1.5 rounded-xl border border-line bg-elevated/55 p-3.5 text-[12.5px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-slate">Branch:</span>
                <span className="font-bold text-ink">{done.branchName}</span>
              </div>
              {done.priority && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate">ML Assigned Priority:</span>
                  <span className={`rounded-full border px-2 py-0.5 text-[11px] font-extrabold ${PRIORITY_STYLE[done.priority] ?? PRIORITY_STYLE.P3}`}>
                    {done.priority}
                  </span>
                </div>
              )}
              {done.classifiedAs && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate">Classification:</span>
                  <span className="font-semibold text-ink">{done.classifiedAs}</span>
                </div>
              )}
              {done.notifiedSummary && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate">Alerts Dispatched:</span>
                  <span className="font-semibold text-teal">{done.notifiedSummary}</span>
                </div>
              )}
              {done.ref && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-slate">Reference:</span>
                  <span className="font-mono text-[11.5px] text-ink">{done.ref}</span>
                </div>
              )}
              {done.priorityReason && (
                <p className="border-t border-line/70 pt-2 text-[11.5px] text-slate">{done.priorityReason}</p>
              )}
            </div>

            <button
              type="button"
              onClick={() => setDone(null)}
              className="btn-ghost w-full justify-center !py-2 !text-[13px]"
            >
              {tr.portal.qrSendAnother}
            </button>
          </section>
        ) : (
          <form onSubmit={onSubmit} className="space-y-3.5">
            <div className="panel p-4">
              <label className="block">
                <span className="flex items-center gap-1.5 text-[13px] font-bold text-ink">
                  <MapPin className="h-4 w-4 text-cobalttext" aria-hidden />
                  Which branch did you visit? <span className="text-coraltext">*</span>
                </span>
                <p className="mt-0.5 text-[12px] text-slate">
                  Select the branch from the list below to route feedback directly to its team.
                </p>
                <select
                  aria-label="Which branch did you visit"
                  required
                  value={selectedStoreCode}
                  onChange={(e) => setSelectedStoreCode(e.target.value)}
                  className="field mt-2 w-full"
                >
                  {stores.map((s) => (
                    <option key={s.store_code} value={s.store_code}>
                      {localizeStoreName(s.store_name, locale)} — {localizeCityName(s.city, locale)} ({s.store_code})
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="panel p-4">
              <label className="block">
                <span className="text-[13px] font-bold text-ink">
                  Customer name <span className="font-normal text-slate">(Optional)</span>
                </span>
                <input
                  type="text"
                  maxLength={120}
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Your name"
                  className="field mt-2 w-full"
                />
              </label>
            </div>

            <div className="panel p-4">
              <label className="block">
                <span className="text-[13px] font-bold text-ink">
                  Mobile number <span className="text-coraltext">*</span>
                </span>
                <p className="mt-0.5 text-[12px] text-slate">
                  Required for branch follow-up (no OTP verification needed).
                </p>
                <input
                  type="tel"
                  required
                  maxLength={24}
                  value={mobileNumber}
                  onChange={(e) => setMobileNumber(e.target.value)}
                  placeholder="e.g. 9876543210 or +919876543210"
                  className="field mt-2 w-full"
                />
              </label>
            </div>

            <div className="panel p-4">
              <label className="block">
                <span className="text-[13px] font-bold text-ink">
                  Email address <span className="font-normal text-slate">(Optional)</span>
                </span>
                <input
                  type="email"
                  maxLength={160}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="field mt-2 w-full"
                />
              </label>
            </div>

            <div className="panel p-4">
              <label className="block">
                <span className="text-[13px] font-bold text-ink">
                  Issue category <span className="text-coraltext">*</span>
                </span>
                <select
                  aria-label="Issue category"
                  value={issueCategory}
                  onChange={(e) => setIssueCategory(e.target.value as 'auto' | Category)}
                  className="field mt-2 w-full"
                >
                  <option value="auto">Auto-detect with ML (Recommended)</option>
                  {CATEGORIES.map((cat) => (
                    <option key={cat} value={cat}>
                      {getCategoryLabel(cat, locale)}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <div className="panel p-4">
              <label className="block">
                <span className="text-[13px] font-bold text-ink">
                  Problem description <span className="text-coraltext">*</span>
                </span>
                <p className="mt-0.5 text-[12px] text-slate">
                  Tell us what happened at {selectedStore ? localizeStoreName(selectedStore.store_name, locale) : 'our store'}
                </p>
                <textarea
                  rows={4}
                  required
                  minLength={5}
                  maxLength={4000}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  placeholder="e.g. POS machine stuck at billing counter 2, fresh milk freezer warm..."
                  className="field mt-2 w-full resize-y"
                />
              </label>
            </div>

            <div className="panel p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13px] font-bold text-ink">
                  Photo evidence upload <span className="font-normal text-slate">(Optional)</span>
                </span>
                <span className="font-mono text-[11.5px] text-slate">{photos.length}/5</span>
              </div>
              <p className="mt-0.5 text-[12px] text-slate">
                Optional — upload one or more JPG, PNG, or WebP photos (max 5 MB each).
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={handleFilesSelected}
                className="hidden"
              />
              <button
                type="button"
                disabled={photos.length >= 5}
                onClick={() => fileInputRef.current?.click()}
                className="mt-2.5 flex w-full items-center justify-center gap-2 rounded-xl border border-dashed border-cobalt/50 bg-elevated/35 py-2.5 text-[12.5px] font-semibold text-cobalttext hover:bg-cobalt/10 disabled:opacity-50"
              >
                <Camera className="h-4 w-4" aria-hidden />
                Add photo evidence
              </button>
              {photos.length > 0 && (
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {photos.map((p, idx) => (
                    <div key={`${p.name}-${idx}`} className="relative overflow-hidden rounded-lg border border-line bg-surface p-1">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={p.dataUrl} alt={p.name} className="h-16 w-full rounded object-cover" />
                      <button
                        type="button"
                        onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                        aria-label={`Remove ${p.name}`}
                        className="absolute right-1.5 top-1.5 rounded bg-canvas/85 p-1 text-coraltext hover:bg-coral hover:text-white"
                      >
                        <Trash2 className="h-3 w-3" aria-hidden />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="panel p-4">
              <span className="block text-[13px] font-bold text-ink">
                Rating <span className="font-normal text-slate">(optional)</span>
              </span>
              <div className="mt-2.5 grid grid-cols-5 gap-2">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRating(rating === n ? '' : n)}
                    className={`flex flex-col items-center justify-center gap-1 rounded-xl border py-2.5 text-[12px] font-bold transition ${
                      rating === n
                        ? 'border-cobalt bg-cobalt/20 text-cobalttext'
                        : 'border-line bg-elevated/45 text-slate hover:border-cobalt/40 hover:text-ink'
                    }`}
                  >
                    <Star className={`h-4 w-4 ${rating !== '' && n <= rating ? 'fill-current text-amber' : ''}`} aria-hidden />
                    {n}
                  </button>
                ))}
              </div>
            </div>

            <label className="panel flex cursor-pointer items-center gap-3 p-4 text-[12.5px] text-ink">
              <input
                type="checkbox"
                checked={smsOptIn}
                onChange={(e) => setSmsOptIn(e.target.checked)}
                className="h-4 w-4 rounded border-line"
              />
              <span>Send me an SMS update when this issue is resolved (optional).</span>
            </label>

            {err && (
              <div role="alert" className="rounded-lg border border-coral/40 bg-coral/15 px-3 py-2.5 text-[12.5px] font-medium text-coraltext">
                {err}
              </div>
            )}

            <button type="submit" disabled={busy} className="btn-primary w-full justify-center py-3 text-[13.5px]">
              <Send className="h-4 w-4" aria-hidden />
              {busy ? tr.portal.qrSendingBtn : tr.portal.submitFeedbackBtn}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
