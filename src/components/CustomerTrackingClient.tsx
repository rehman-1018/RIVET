'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowLeft,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  MapPin,
  MessageSquare,
  Printer,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import { Wordmark } from './Logo';
import { LanguageToggle } from './LanguageToggle';
import { ThemeToggle } from './ThemeToggle';
import { formatDateTimeLocalized, useRivetLocale, type RivetLocale } from '@/lib/i18n';
import { localizeCityName, localizeStoreName } from '@/lib/i18n/localize-data';
import type { CustomerStageKey, PublicTrackingView } from '@/lib/customer-tracking';

interface TrackStrings {
  eyebrow: string;
  title: string;
  subtitle: string;
  backPortal: string;
  inputLabel: string;
  inputPlaceholder: string;
  trackBtn: string;
  searching: string;
  copyId: string;
  copied: string;
  printBtn: string;
  refreshBtn: string;
  progressTitle: string;
  detailsTitle: string;
  storeLabel: string;
  categoryLabel: string;
  handlerLabel: string;
  submittedLabel: string;
  updatedLabel: string;
  summaryLabel: string;
  chatTitle: string;
  chatSub: string;
  emptyChat: string;
  msgPlaceholder: string;
  sendMsg: string;
  sending: string;
  privacyNote: string;
  noLoginNote: string;
  youLabel: string;
  stages: Record<CustomerStageKey, string>;
  stepLabels: Record<'submitted' | 'investigating' | 'assigned' | 'action_in_progress' | 'resolved', string>;
}

const TRACK_STRINGS: Record<RivetLocale, TrackStrings> = {
  en: {
    eyebrow: 'Customer Status Tracker',
    title: 'Track Your Feedback',
    subtitle: 'Enter your unique RIVET tracking ID to view live progress and message the store team — no sign-in required.',
    backPortal: 'Customer Portal',
    inputLabel: 'Tracking ID',
    inputPlaceholder: 'Enter Tracking ID (e.g. RVT-7K2M-9P4X)',
    trackBtn: 'Track Status',
    searching: 'Checking status…',
    copyId: 'Copy ID',
    copied: 'Copied',
    printBtn: 'Print',
    refreshBtn: 'Refresh',
    progressTitle: 'Resolution Progress',
    detailsTitle: 'Submission Details',
    storeLabel: 'Store Location',
    categoryLabel: 'Issue Category',
    handlerLabel: 'Handled By',
    submittedLabel: 'Submitted',
    updatedLabel: 'Last Updated',
    summaryLabel: 'Summary',
    chatTitle: 'Updates & Follow-Up Messages',
    chatSub: 'Ask a follow-up question or read updates from the store team handling your case.',
    emptyChat: 'No messages yet. If you need an update, send a short message below.',
    msgPlaceholder: 'Type a follow-up question or additional detail for the store team…',
    sendMsg: 'Send Message',
    sending: 'Sending…',
    privacyNote: 'Protected view: personal contact details and internal team notes remain private.',
    noLoginNote: 'No account, password, or phone verification required.',
    youLabel: 'You',
    stages: {
      received: 'Received',
      investigating: 'Investigating',
      assigned: 'Assigned / Being Handled',
      action_in_progress: 'Action in Progress',
      resolved: 'Resolved',
      closed: 'Closed',
    },
    stepLabels: {
      submitted: 'Feedback Submitted',
      investigating: 'Investigation Started',
      assigned: 'Assigned to Responsible Team',
      action_in_progress: 'Action in Progress',
      resolved: 'Resolved',
    },
  },
  hi: {
    eyebrow: 'ग्राहक स्थिति ट्रैकर',
    title: 'अपनी फ़ीडबैक स्थिति ट्रैक करें',
    subtitle: 'लाइव प्रगति देखने और स्टोर टीम को संदेश भेजने के लिए अपना RIVET ट्रैकिंग आईडी दर्ज करें — लॉगिन की आवश्यकता नहीं है।',
    backPortal: 'ग्राहक पोर्टल',
    inputLabel: 'ट्रैकिंग आईडी',
    inputPlaceholder: 'ट्रैकिंग आईडी दर्ज करें (जैसे RVT-7K2M-9P4X)',
    trackBtn: 'स्थिति देखें',
    searching: 'स्थिति जाँची जा रही है…',
    copyId: 'आईडी कॉपी करें',
    copied: 'कॉपी किया गया',
    printBtn: 'प्रिंट करें',
    refreshBtn: 'रीफ़्रेश करें',
    progressTitle: 'समाधान प्रगति',
    detailsTitle: 'शिकायत विवरण',
    storeLabel: 'स्टोर स्थान',
    categoryLabel: 'समस्या श्रेणी',
    handlerLabel: 'जिम्मेदार टीम',
    submittedLabel: 'सबमिट समय',
    updatedLabel: 'अंतिम अपडेट',
    summaryLabel: 'सारांश',
    chatTitle: 'अपडेट और संवाद संदेश',
    chatSub: 'इस मामले को संभाल रही स्टोर टीम से सीधे प्रश्न पूछें या उत्तर पढ़ें।',
    emptyChat: 'अभी तक कोई संदेश नहीं है। नीचे संक्षिप्त प्रश्न भेज सकते हैं।',
    msgPlaceholder: 'स्टोर टीम के लिए अपना प्रश्न या अतिरिक्त जानकारी लिखें…',
    sendMsg: 'संदेश भेजें',
    sending: 'भेजा जा रहा है…',
    privacyNote: 'सुरक्षित दृश्य: व्यक्तिगत संपर्क विवरण और आंतरिक टिप्पणियाँ गोपनीय रहती हैं।',
    noLoginNote: 'खाता, पासवर्ड या ओटीपी सत्यापन की आवश्यकता नहीं।',
    youLabel: 'आप',
    stages: {
      received: 'प्राप्त हुआ',
      investigating: 'जाँच जारी',
      assigned: 'टीम को सौंपा गया',
      action_in_progress: 'कार्रवाई प्रगति पर',
      resolved: 'समाधान हो गया',
      closed: 'बंद किया गया',
    },
    stepLabels: {
      submitted: 'फ़ीडबैक सबमिट हुआ',
      investigating: 'जाँच शुरू हुई',
      assigned: 'जिम्मेदार टीम को सौंपा गया',
      action_in_progress: 'सुधारात्मक कार्रवाई जारी',
      resolved: 'समाधान पूर्ण',
    },
  },
  kn: {
    eyebrow: 'ಗ್ರಾಹಕ ಸ್ಥಿತಿ ಟ್ರ್ಯಾಕರ್',
    title: 'ನಿಮ್ಮ ಪ್ರತಿಕ್ರಿಯೆಯನ್ನು ಟ್ರ್ಯಾಕ್ ಮಾಡಿ',
    subtitle: 'ನೇರ ಪ್ರಗತಿಯನ್ನು ನೋಡಲು ಮತ್ತು ಸ್ಟೋರ್ ತಂಡಕ್ಕೆ ಸಂದೇಶ ಕಳುಹಿಸಲು ನಿಮ್ಮ RIVET ಟ್ರ್ಯಾಕಿಂಗ್ ಐಡಿ ನಮೂದಿಸಿ — ಲಾಗಿನ್ ಅಗತ್ಯವಿಲ್ಲ.',
    backPortal: 'ಗ್ರಾಹಕ ಪೋರ್ಟಲ್',
    inputLabel: 'ಟ್ರ್ಯಾಕಿಂಗ್ ಐಡಿ',
    inputPlaceholder: 'ಟ್ರ್ಯಾಕಿಂಗ್ ಐಡಿ ನಮೂದಿಸಿ (ಉದಾ. RVT-7K2M-9P4X)',
    trackBtn: 'ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಿ',
    searching: 'ಸ್ಥಿತಿ ಪರಿಶೀಲಿಸಲಾಗುತ್ತಿದೆ…',
    copyId: 'ಐಡಿ ನಕಲಿಸಿ',
    copied: 'ನಕಲಿಸಲಾಗಿದೆ',
    printBtn: 'ಮುದ್ರಿಸಿ',
    refreshBtn: 'ನವೀಕರಿಸಿ',
    progressTitle: 'ಪರಿಹಾರ ಪ್ರಗತಿ',
    detailsTitle: 'ದೂರಿನ ವಿವರಗಳು',
    storeLabel: 'ಸ್ಟೋರ್ ಸ್ಥಳ',
    categoryLabel: 'ಸಮಸ್ಯೆಯ ವರ್ಗ',
    handlerLabel: 'ನಿರ್ವಹಿಸುವ ತಂಡ',
    submittedLabel: 'ಸಲ್ಲಿಸಿದ ಸಮಯ',
    updatedLabel: 'ಕೊನೆಯ ನವೀಕರಣ',
    summaryLabel: 'ಸಾರಾಂಶ',
    chatTitle: 'ನವೀಕರಣಗಳು ಮತ್ತು ಸಂದೇಶಗಳು',
    chatSub: 'ನಿಮ್ಮ ದೂರನ್ನು ನಿರ್ವಹಿಸುತ್ತಿರುವ ಸ್ಟೋರ್ ತಂಡಕ್ಕೆ ಪ್ರಶ್ನೆ ಕಳುಹಿಸಿ ಅಥವಾ ಉತ್ತರವನ್ನು ಓದಿ.',
    emptyChat: 'ಇನ್ನೂ ಯಾವುದೇ ಸಂದೇಶಗಳಿಲ್ಲ. ಕೆಳಗೆ ಪ್ರಶ್ನೆ ಕಳುಹಿಸಬಹುದು.',
    msgPlaceholder: 'ಸ್ಟೋರ್ ತಂಡಕ್ಕೆ ನಿಮ್ಮ ಪ್ರಶ್ನೆ ಅಥವಾ ಹೆಚ್ಚಿನ ಮಾಹಿತಿಯನ್ನು ಬರೆಯಿರಿ…',
    sendMsg: 'ಸಂದೇಶ ಕಳುಹಿಸಿ',
    sending: 'ಕಳುಹಿಸಲಾಗುತ್ತಿದೆ…',
    privacyNote: 'ಸುರಕ್ಷಿತ ವೀಕ್ಷಣೆ: ವೈಯಕ್ತಿಕ ಸಂಪರ್ಕ ಮಾಹಿತಿ ಮತ್ತು ಆಂತರಿಕ ಟಿಪ್ಪಣಿಗಳು ಗೌಪ್ಯವಾಗಿರುತ್ತವೆ.',
    noLoginNote: 'ಖಾತೆ, ಪಾಸ್‌ವರ್ಡ್ ಅಥವಾ ಓಟಿಪಿ ಅಗತ್ಯವಿಲ್ಲ.',
    youLabel: 'ನೀವು',
    stages: {
      received: 'ಸ್ವೀಕರಿಸಲಾಗಿದೆ',
      investigating: 'ಪರಿಶೀಲನೆ ನಡೆಯುತ್ತಿದೆ',
      assigned: 'ತಂಡಕ್ಕೆ ನಿಯೋಜಿಸಲಾಗಿದೆ',
      action_in_progress: 'ಕ್ರಮ ಪ್ರಗತಿಯಲ್ಲಿದೆ',
      resolved: 'ಪರಿಹಾರವಾಗಿದೆ',
      closed: 'ಮುಚ್ಚಲಾಗಿದೆ',
    },
    stepLabels: {
      submitted: 'ಪ್ರತಿಕ್ರಿಯೆ ಸಲ್ಲಿಸಲಾಗಿದೆ',
      investigating: 'ಪರಿಶೀಲನೆ ಪ್ರಾರಂಭವಾಗಿದೆ',
      assigned: 'ಜವಾಬ್ದಾರಿಯುತ ತಂಡಕ್ಕೆ ನಿಯೋಜಿಸಲಾಗಿದೆ',
      action_in_progress: 'ಪರಿಹಾರ ಕ್ರಮ ಪ್ರಗತಿಯಲ್ಲಿದೆ',
      resolved: 'ಪರಿಹಾರ ಪೂರ್ಣಗೊಂಡಿದೆ',
    },
  },
  te: {
    eyebrow: 'కస్టమర్ స్టేటస్ ట్రాకర్',
    title: 'మీ ఫీడ్‌బ్యాక్ స్థితిని ట్రాక్ చేయండి',
    subtitle: 'ప్రత్యక్ష పురోగతిని చూడటానికి మరియు స్టోర్ బృందానికి సందేశం పంపడానికి మీ RIVET ట్రాకింగ్ ఐడిని నమోదు చేయండి — లాగిన్ అవసరం లేదు.',
    backPortal: 'కస్టమర్ పోర్టల్',
    inputLabel: 'ట్రాకింగ్ ఐడి',
    inputPlaceholder: 'ట్రాకింగ్ ఐడి నమోదు చేయండి (ఉదా. RVT-7K2M-9P4X)',
    trackBtn: 'స్థితిని చూడండి',
    searching: 'స్థితిని తనిఖీ చేస్తోంది…',
    copyId: 'ఐడి కాపీ చేయండి',
    copied: 'కాపీ అయింది',
    printBtn: 'ప్రింట్',
    refreshBtn: 'రిఫ్రెష్',
    progressTitle: 'పరిష్కార పురోగతి',
    detailsTitle: 'ఫిర్యాదు వివరాలు',
    storeLabel: 'స్టోర్ స్థానం',
    categoryLabel: 'సమస్య వర్గం',
    handlerLabel: 'నిర్వహించే బృందం',
    submittedLabel: 'సమర్పించిన సమయం',
    updatedLabel: 'చివరి అప్‌డేట్',
    summaryLabel: 'సారాంశం',
    chatTitle: 'అప్‌డేట్లు & సందేశాలు',
    chatSub: 'మీ ఫిర్యాదును నిర్వహిస్తున్న స్టోర్ బృందానికి ప్రశ్న పంపండి లేదా సమాధానాలు చూడండి.',
    emptyChat: 'ఇంకా సందేశాలు లేవు. దిగువ మీ ప్రశ్నను పంపవచ్చు.',
    msgPlaceholder: 'స్టోర్ బృందానికి మీ ప్రశ్న లేదా అదనపు వివరాలు రాయండి…',
    sendMsg: 'సందేశం పంపండి',
    sending: 'పంపబడుతోంది…',
    privacyNote: 'రక్షిత వీక్షణ: వ్యక్తిగత సంప్రదింపు వివరాలు మరియు అంతర్గత గమనికలు గోప్యంగా ఉంటాయి.',
    noLoginNote: 'ఖాతా, పాస్‌వర్డ్ లేదా ఓటీపీ అవసరం లేదు.',
    youLabel: 'మీరు',
    stages: {
      received: 'అందింది',
      investigating: 'పరిశీలనలో ఉంది',
      assigned: 'బృందానికి కేటాయించబడింది',
      action_in_progress: 'చర్య పురోగతిలో ఉంది',
      resolved: 'పరిష్కరించబడింది',
      closed: 'మూసివేయబడింది',
    },
    stepLabels: {
      submitted: 'ఫీడ్‌బ్యాక్ సమర్పించబడింది',
      investigating: 'పరిశీలన ప్రారంభమైంది',
      assigned: 'బాధ్యతగల బృందానికి కేటాయించబడింది',
      action_in_progress: 'పరిష్కార చర్య కొనసాగుతోంది',
      resolved: 'పరిష్కారం పూర్తయింది',
    },
  },
};

const STAGE_BADGE_STYLE: Record<CustomerStageKey, string> = {
  received: 'border-cobalt/45 bg-cobalt/15 text-cobalttext',
  investigating: 'border-cobalt/55 bg-cobalt/20 text-cobalttext',
  assigned: 'border-violetaccent/45 bg-violetaccent/15 text-violettext',
  action_in_progress: 'border-amber/50 bg-amber/15 text-ambertext',
  resolved: 'border-mint/55 bg-mint/20 text-teal',
  closed: 'border-mint/55 bg-mint/25 text-teal',
};

export function CustomerTrackingClient({
  initialCode = '',
  initialTracking = null,
  initialError = null,
  initialLocale = 'en',
}: {
  initialCode?: string;
  initialTracking?: PublicTrackingView | null;
  initialError?: string | null;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  const tr = TRACK_STRINGS[locale] ?? TRACK_STRINGS.en;

  const [codeInput, setCodeInput] = useState(initialCode);
  const [tracking, setTracking] = useState<PublicTrackingView | null>(initialTracking);
  const [lookupErr, setLookupErr] = useState<string | null>(initialError);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const [messageText, setMessageText] = useState('');
  const [sendingMsg, setSendingMsg] = useState(false);
  const [msgError, setMsgError] = useState<string | null>(null);

  const fetchStatus = useCallback(async (targetCode: string, quiet = false) => {
    const trimmed = targetCode.trim().toUpperCase();
    if (!trimmed) {
      if (!quiet) setLookupErr('Please enter your Tracking ID (e.g. RVT-XXXX-XXXX).');
      return;
    }
    if (!quiet) {
      setLoading(true);
      setLookupErr(null);
    }
    try {
      const resp = await fetch(`/api/portal/track?id=${encodeURIComponent(trimmed)}`, {
        cache: 'no-store',
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        if (!quiet) {
          setTracking(null);
          setLookupErr(json.error || 'Invalid tracking ID. Please check your ID and try again.');
        }
        return;
      }
      setTracking(json.tracking as PublicTrackingView);
      setLookupErr(null);
    } catch {
      if (!quiet) {
        setLookupErr('Connection error while checking status. Please retry.');
      }
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  // Live background sync every 8 seconds while viewing a valid tracking code (zero page refresh needed)
  useEffect(() => {
    if (!tracking?.trackingCode) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchStatus(tracking.trackingCode, true);
      }
    }, 8_000);
    return () => window.clearInterval(timer);
  }, [tracking?.trackingCode, fetchStatus]);

  async function handleTrackSubmit(e: React.FormEvent) {
    e.preventDefault();
    const cleaned = codeInput.trim().toUpperCase();
    if (typeof window !== 'undefined' && cleaned) {
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('id', cleaned);
      window.history.replaceState(null, '', nextUrl.toString());
    }
    await fetchStatus(cleaned);
  }

  async function handleCopyId() {
    if (!tracking?.trackingCode) return;
    try {
      await navigator.clipboard.writeText(tracking.trackingCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* ignore clipboard refusal */
    }
  }

  async function handleSendMessage(e: React.FormEvent) {
    e.preventDefault();
    if (!tracking?.trackingCode) return;
    setMsgError(null);
    const trimmed = messageText.trim();
    if (trimmed.length < 2) {
      setMsgError('Please write at least 2 characters.');
      return;
    }
    setSendingMsg(true);
    try {
      const resp = await fetch('/api/portal/track/message', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          trackingId: tracking.trackingCode,
          message: trimmed,
        }),
      });
      const json = await resp.json();
      if (!resp.ok || !json.ok) {
        setMsgError(json.error || 'Could not send message. Please try again.');
        return;
      }
      setTracking(json.tracking as PublicTrackingView);
      setMessageText('');
    } catch {
      setMsgError('Network error while sending your message. Please retry.');
    } finally {
      setSendingMsg(false);
    }
  }

  return (
    <div className="min-h-screen bg-canvas text-ink">
      <header className="border-b border-line bg-surface/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <Link href="/portal" aria-label={tr.backPortal} className="rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-cobalt">
              <Wordmark adaptive locale={locale} />
            </Link>
            <span className="hidden rounded-full border border-cobalt/35 bg-cobalt/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-cobalttext sm:inline-block">
              {tr.eyebrow}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/portal" className="btn-ghost !py-1.5 !text-[12px]">
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
              {tr.backPortal}
            </Link>
            <LanguageToggle initialLocale={locale} compact />
            <ThemeToggle segmented />
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-5 px-4 py-8 sm:px-6">
        <section className="panel border-t-2 border-t-cobalt p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <span className="eyebrow text-cobalttext">{tr.eyebrow}</span>
              <h1 className="mt-1 text-[26px] font-extrabold tracking-tight text-ink sm:text-[30px]">
                {tr.title}
              </h1>
              <p className="mt-1.5 max-w-2xl text-[13.5px] leading-relaxed text-slate">
                {tr.subtitle}
              </p>
            </div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-mint/45 bg-mint/15 px-3 py-1 text-[11.5px] font-semibold text-teal">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
              <span>{tr.noLoginNote}</span>
            </div>
          </div>

          <form onSubmit={handleTrackSubmit} className="mt-5 flex flex-col gap-2.5 sm:flex-row" data-testid="track-lookup-form">
            <label className="sr-only" htmlFor="tracking-code-input">
              {tr.inputLabel}
            </label>
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate" aria-hidden />
              <input
                id="tracking-code-input"
                type="text"
                value={codeInput}
                onChange={(e) => setCodeInput(e.target.value.toUpperCase())}
                placeholder={tr.inputPlaceholder}
                maxLength={24}
                spellCheck={false}
                autoCapitalize="characters"
                className="field w-full !pl-9 font-mono text-[14px] tracking-wider uppercase"
                data-testid="track-code-input"
              />
            </div>
            <button
              type="submit"
              disabled={loading}
              className="btn justify-center px-5"
              data-testid="track-submit-btn"
            >
              {loading ? tr.searching : tr.trackBtn}
            </button>
          </form>

          {lookupErr && (
            <div
              role="alert"
              data-testid="track-error"
              className="mt-4 rounded-xl border border-coral/55 bg-coral/10 px-4 py-3 text-[13px] font-semibold text-coraltext"
            >
              {lookupErr}
            </div>
          )}
        </section>

        {tracking && (
          <div className="space-y-5" data-testid="track-result-view">
            {/* Status Header & Visual Progress Timeline */}
            <section className="panel p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4">
                <div>
                  <div className="eyebrow">{tr.inputLabel}</div>
                  <div className="mt-1 flex flex-wrap items-center gap-2.5">
                    <span
                      className="rounded-lg border border-cobalt/40 bg-cobalt/10 px-3 py-1 font-mono text-[16px] font-extrabold tracking-wider text-cobalttext"
                      data-testid="track-result-code"
                    >
                      {tracking.trackingCode}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[12px] font-extrabold ${STAGE_BADGE_STYLE[tracking.statusKey]}`}
                      data-testid="track-result-stage"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      {tr.stages[tracking.statusKey] ?? tracking.statusLabel}
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" onClick={handleCopyId} className="btn-ghost !py-1.5 !text-[12px]">
                    {copied ? <Check className="h-3.5 w-3.5 text-teal" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
                    {copied ? tr.copied : tr.copyId}
                  </button>
                  <button type="button" onClick={() => window.print()} className="btn-ghost !py-1.5 !text-[12px]">
                    <Printer className="h-3.5 w-3.5" aria-hidden />
                    {tr.printBtn}
                  </button>
                  <button
                    type="button"
                    onClick={() => void fetchStatus(tracking.trackingCode)}
                    className="btn-ghost !py-1.5 !text-[12px]"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    {tr.refreshBtn}
                  </button>
                </div>
              </div>

              {tracking.broadcastStatus && (
                <div
                  data-testid="track-broadcast-banner"
                  className="mt-4 rounded-xl border border-cobalt/35 bg-cobalt/10 px-4 py-3 text-[13px] font-medium text-ink"
                >
                  {tracking.broadcastStatus}
                </div>
              )}

              <div className="mt-5">
                <h2 className="panel-title mb-4">{tr.progressTitle}</h2>
                <ol className="grid gap-3 sm:grid-cols-5" data-testid="track-timeline">
                  {tracking.timeline.map((step, idx) => (
                    <li
                      key={step.key}
                      className={`rounded-xl border p-3 transition-colors ${
                        step.current
                          ? 'border-cobalt bg-cobalt/10'
                          : step.completed
                            ? 'border-mint/45 bg-mint/10'
                            : 'border-line bg-elevated/40 opacity-75'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`grid h-6 w-6 place-items-center rounded-full text-[11px] font-extrabold ${
                            step.completed
                              ? 'bg-cobalt text-white'
                              : 'border border-line bg-surface text-slate'
                          }`}
                        >
                          {step.completed ? <Check className="h-3.5 w-3.5" aria-hidden /> : idx + 1}
                        </span>
                        {step.completed ? (
                          <CheckCircle2 className="h-4 w-4 text-teal" aria-hidden />
                        ) : (
                          <Clock className="h-4 w-4 text-slate" aria-hidden />
                        )}
                      </div>
                      <div className="mt-2.5 text-[12.5px] font-bold leading-snug text-ink">
                        {tr.stepLabels[step.key] ?? step.label}
                      </div>
                      {step.timestamp && (
                        <div className="mt-1 text-[10.5px] text-slate">
                          {formatDateTimeLocalized(step.timestamp, locale)}
                        </div>
                      )}
                    </li>
                  ))}
                </ol>
              </div>
            </section>

            {/* Non-PII Submission Metadata + Two-Way Messaging */}
            <div className="grid gap-5 lg:grid-cols-[0.95fr_1.25fr]">
              <section className="panel space-y-4 p-5">
                <h2 className="panel-title">{tr.detailsTitle}</h2>
                <dl className="space-y-3 text-[13px]">
                  <div className="border-b border-line/70 pb-2.5">
                    <dt className="eyebrow flex items-center gap-1.5">
                      <MapPin className="h-3 w-3 text-slate" aria-hidden />
                      {tr.storeLabel}
                    </dt>
                    <dd className="mt-1 font-bold text-ink">
                      {localizeStoreName(tracking.storeName, locale)}
                      {tracking.city ? ` · ${localizeCityName(tracking.city, locale)}` : ''}
                    </dd>
                  </div>
                  <div className="border-b border-line/70 pb-2.5">
                    <dt className="eyebrow">{tr.categoryLabel}</dt>
                    <dd className="mt-1 font-semibold text-ink">{tracking.categoryLabel}</dd>
                  </div>
                  <div className="border-b border-line/70 pb-2.5">
                    <dt className="eyebrow flex items-center gap-1.5">
                      <UserCheck className="h-3 w-3 text-slate" aria-hidden />
                      {tr.handlerLabel}
                    </dt>
                    <dd className="mt-1 font-semibold text-cobalttext" data-testid="track-handler-label">
                      {tracking.assignedHandlerLabel}
                    </dd>
                  </div>
                  <div className="grid grid-cols-2 gap-3 border-b border-line/70 pb-2.5">
                    <div>
                      <dt className="eyebrow">{tr.submittedLabel}</dt>
                      <dd className="mt-1 text-[12px] text-ink">
                        {formatDateTimeLocalized(tracking.submittedAt, locale)}
                      </dd>
                    </div>
                    <div>
                      <dt className="eyebrow">{tr.updatedLabel}</dt>
                      <dd className="mt-1 text-[12px] text-ink">
                        {formatDateTimeLocalized(tracking.lastUpdatedAt, locale)}
                      </dd>
                    </div>
                  </div>
                  <div>
                    <dt className="eyebrow">{tr.summaryLabel}</dt>
                    <dd className="mt-1 text-[13px] leading-relaxed text-ink/90">
                      {tracking.issueSummary}
                    </dd>
                  </div>
                </dl>
                <p className="rounded-lg border border-line bg-elevated/50 px-3 py-2 text-[11.5px] text-slate">
                  {tr.privacyNote}
                </p>
              </section>

              <section className="panel flex flex-col p-5" data-testid="track-messages-panel">
                <div className="border-b border-line pb-3">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="h-4 w-4 text-cobalttext" aria-hidden />
                    <h2 className="panel-title">{tr.chatTitle}</h2>
                  </div>
                  <p className="mt-1 text-[12px] text-slate">{tr.chatSub}</p>
                </div>

                <div className="my-4 flex-1 space-y-2.5 max-h-[340px] overflow-y-auto pr-1" data-testid="track-message-list">
                  {tracking.messages.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-line bg-elevated/35 p-5 text-center text-[12.5px] text-slate">
                      {tr.emptyChat}
                    </div>
                  ) : (
                    tracking.messages.map((m) => (
                      <div
                        key={m.id}
                        className={`rounded-xl border p-3 text-[13px] ${
                          m.senderRole === 'customer'
                            ? 'ml-6 border-cobalt/35 bg-cobalt/10'
                            : 'mr-6 border-mint/45 bg-elevated/80'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate">
                          <span className={m.senderRole === 'customer' ? 'text-cobalttext' : 'text-teal'}>
                            {m.senderRole === 'customer' ? tr.youLabel : m.senderLabel}
                          </span>
                          <span>{formatDateTimeLocalized(m.createdAt, locale)}</span>
                        </div>
                        <p className="mt-1 whitespace-pre-wrap text-ink">{m.body}</p>
                      </div>
                    ))
                  )}
                </div>

                <form onSubmit={handleSendMessage} className="space-y-2.5 border-t border-line pt-3" data-testid="track-message-form">
                  {msgError && (
                    <div role="alert" className="rounded-lg border border-coral/55 bg-coral/10 px-3 py-2 text-[12px] font-semibold text-coraltext">
                      {msgError}
                    </div>
                  )}
                  <textarea
                    value={messageText}
                    onChange={(e) => setMessageText(e.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder={tr.msgPlaceholder}
                    className="field w-full resize-y"
                    data-testid="track-message-input"
                  />
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] tabular-nums text-slate">{messageText.length}/1000</span>
                    <button
                      type="submit"
                      disabled={sendingMsg || messageText.trim().length < 2}
                      className="btn !py-2"
                      data-testid="track-message-submit"
                    >
                      <Send className="h-3.5 w-3.5" aria-hidden />
                      {sendingMsg ? tr.sending : tr.sendMsg}
                    </button>
                  </div>
                </form>
              </section>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
