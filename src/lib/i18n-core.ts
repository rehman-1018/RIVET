import { EN_CATALOG } from './i18n/en';
import { HI_CATALOG } from './i18n/hi';
import { KN_CATALOG } from './i18n/kn';
import { TE_CATALOG } from './i18n/te';
import {
  DATE_LOCALE_TAG,
  LOCALES,
  LOCALE_COOKIE_KEY,
  LOCALE_STORAGE_KEY,
  type RivetLocale,
  type TranslationCatalog,
} from './i18n/types';

export { LOCALE_STORAGE_KEY, LOCALE_COOKIE_KEY, LOCALES, DATE_LOCALE_TAG, type RivetLocale, type TranslationCatalog };

export function normalizeLocale(v?: string | null): RivetLocale {
  if (v === 'hi' || v === 'kn' || v === 'te' || v === 'en') return v;
  return 'en';
}

const CATALOG: Record<RivetLocale, TranslationCatalog> = {
  en: EN_CATALOG,
  hi: HI_CATALOG,
  kn: KN_CATALOG,
  te: TE_CATALOG,
};

export function getTranslations(locale: RivetLocale): TranslationCatalog {
  return CATALOG[locale] ?? CATALOG.en;
}

export function tpl(template: string, vars: Record<string, string | number | null | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

export function formatDateTimeLocalized(iso: string | Date, locale: RivetLocale = 'en'): string {
  try {
    const d = typeof iso === 'string' ? new Date(iso) : iso;
    if (Number.isNaN(d.getTime())) return String(iso);
    const tr = getTranslations(locale);
    return `${d.toLocaleString(DATE_LOCALE_TAG[locale], {
      timeZone: 'UTC',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    })} ${tr.common.utc}`;
  } catch {
    return String(iso);
  }
}

export function formatDateLocalized(
  iso: string | Date,
  locale: RivetLocale = 'en',
  opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short' },
): string {
  try {
    const d = typeof iso === 'string' ? new Date(iso) : iso;
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString(DATE_LOCALE_TAG[locale], opts);
  } catch {
    return String(iso);
  }
}

export function formatHoursLocalized(h: number | null, locale: RivetLocale = 'en'): string {
  if (h == null) return '—';
  const tr = getTranslations(locale);
  if (h >= 24) return `${(h / 24).toFixed(1)} ${tr.common.daysShort}`;
  return `${Math.round(h * 10) / 10} ${tr.common.hoursShort}`;
}

export function enumLabel(
  locale: RivetLocale,
  group: keyof TranslationCatalog['enums'],
  key: string | null | undefined,
  fallback?: string,
): string {
  if (!key) return fallback ?? '';
  const map = getTranslations(locale).enums[group] as Record<string, string>;
  return map[key] ?? (EN_CATALOG.enums[group] as Record<string, string>)[key] ?? fallback ?? key.replace(/_/g, ' ');
}

const EXTRA_CATEGORIES: Record<RivetLocale, Record<string, string>> = {
  en: {
    staff_behavior: 'Staff behaviour',
    stock_shortage: 'Stock shortage',
    delivery: 'Delivery',
    returns_refunds: 'Returns / refunds',
    security: 'Security',
  },
  hi: {
    staff_behavior: 'कर्मचारी व्यवहार',
    stock_shortage: 'स्टॉक की कमी',
    delivery: 'डिलीवरी',
    returns_refunds: 'वापसी और रिफंड',
    security: 'सुरक्षा',
  },
  kn: {
    staff_behavior: 'ಸಿಬ್ಬಂದಿ ನಡವಳಿಕೆ',
    stock_shortage: 'ಸ್ಟಾಕ್ ಕೊರತೆ',
    delivery: 'ವಿತರಣೆ',
    returns_refunds: 'ರಿಟರ್ನ್ಸ್ / ಮರುಪಾವತಿ',
    security: 'ಸುರಕ್ಷತೆ',
  },
  te: {
    staff_behavior: 'సిబ్బంది ప్రవర్తన',
    stock_shortage: 'స్టాక్ కొరత',
    delivery: 'డెలివరీ',
    returns_refunds: 'రిటర్న్‌లు / రీఫండ్',
    security: 'భద్రత',
  },
};

const EXTRA_NOTICES: Record<RivetLocale, Record<string, string>> = {
  en: {
    task_assigned: 'Assigned to you',
    priority_escalated: 'Priority raised',
    verification_required: 'Verification needed',
    help_requested: 'Help requested',
    workload_failed: 'Workload failure',
    ai_recommendation: 'AI recommendation',
    due_date_changed: 'Due date changed',
    manager_comment: 'Manager comment',
    recurrence_detected: 'Happening again',
    action_recommended: 'Suggested step',
    customer_message: 'Customer message',
  },
  hi: {
    task_assigned: 'आपको सौंपा गया',
    priority_escalated: 'प्राथमिकता बढ़ाई गई',
    verification_required: 'सत्यापन आवश्यक',
    help_requested: 'सहायता अनुरोधित',
    workload_failed: 'कार्यभार विफलता',
    ai_recommendation: 'AI अनुशंसा',
    due_date_changed: 'लक्ष्य तिथि बदली गई',
    manager_comment: 'प्रबंधक टिप्पणी',
    recurrence_detected: 'फिर से हो रहा है',
    action_recommended: 'सुझाया गया कदम',
    customer_message: 'ग्राहक संदेश',
  },
  kn: {
    task_assigned: 'ನಿಮಗೆ ಹಂಚಲಾಗಿದೆ',
    priority_escalated: 'ಆದ್ಯತೆ ಹೆಚ್ಚಿಸಲಾಗಿದೆ',
    verification_required: 'ದೃಢೀಕರಣ ಅಗತ್ಯವಿದೆ',
    help_requested: 'ಸಹಾಯ ಕೋರಲಾಗಿದೆ',
    workload_failed: 'ಕಾರ್ಯಭಾರ ವಿಫಲತೆ',
    ai_recommendation: 'AI ಶಿಫಾರಸು',
    due_date_changed: 'ಗಡುವು ದಿನಾಂಕ ಬದಲಾಗಿದೆ',
    manager_comment: 'ಮ್ಯಾನೇಜರ್ ಟಿಪ್ಪಣಿ',
    recurrence_detected: 'ಮತ್ತೆ ಮರುಕಳಿಸುತ್ತಿದೆ',
    action_recommended: 'ಸೂಚಿಸಿದ ಕ್ರಮ',
    customer_message: 'ಗ್ರಾಹಕ ಸಂದೇಶ',
  },
  te: {
    task_assigned: 'మీకు కేటాయించబడింది',
    priority_escalated: 'ప్రాధాన్యత పెంచబడింది',
    verification_required: 'ధృవీకరణ అవసరం',
    help_requested: 'సహాయం కోరబడింది',
    workload_failed: 'పనిభారం విఫలమైంది',
    ai_recommendation: 'AI సిఫార్సు',
    due_date_changed: 'గడువు తేదీ మారింది',
    manager_comment: 'మేనేజర్ వ్యాఖ్య',
    recurrence_detected: 'మళ్లీ జరుగుతోంది',
    action_recommended: 'సూచించిన చర్య',
    customer_message: 'కస్టమర్ సందేశం',
  },
};

const EXTRA_EVIDENCE: Record<RivetLocale, Record<string, string>> = {
  en: {
    inspection_photo: 'Inspection photo',
    maintenance_report: 'Maintenance report',
    repair_document: 'Repair document',
    staff_note: 'Staff verification note',
    work_order: 'Invoice / work-order reference',
  },
  hi: {
    inspection_photo: 'निरीक्षण फ़ोटो',
    maintenance_report: 'रखरखाव रिपोर्ट',
    repair_document: 'मरम्मत दस्तावेज़',
    staff_note: 'कर्मचारी सत्यापन नोट',
    work_order: 'इनवॉइस / कार्य आदेश',
  },
  kn: {
    inspection_photo: 'ತಪಾಸಣೆ ಫೋಟೋ',
    maintenance_report: 'ನಿರ್ವಹಣೆ ವರದಿ',
    repair_document: 'ದುರಸ್ತಿ ದಾಖಲೆ',
    staff_note: 'ಸಿಬ್ಬಂದಿ ದೃಢೀಕರಣ ಟಿಪ್ಪಣಿ',
    work_order: 'ಇನ್‌ವಾಯ್ಸ್ / ವರ್ಕ್-ಆರ್ಡರ್',
  },
  te: {
    inspection_photo: 'తనిఖీ ఫోటో',
    maintenance_report: 'నిర్వహణ నివేదిక',
    repair_document: 'మరమ్మతు పత్రం',
    staff_note: 'సిబ్బంది ధృవీకరణ నోట్',
    work_order: 'ఇన్‌వాయిస్ / వర్క్-ఆర్డర్',
  },
};

export function localizedCategory(cat: string, locale: RivetLocale = 'en'): string {
  return EXTRA_CATEGORIES[locale]?.[cat] ?? getTranslations(locale).enums.category[cat] ?? cat.replace(/_/g, ' ');
}

export function localizedNotice(type: string, locale: RivetLocale = 'en'): string {
  return EXTRA_NOTICES[locale]?.[type] ?? getTranslations(locale).enums.noticeType[type] ?? type.replace(/_/g, ' ');
}

export function localizedEvidenceKind(kind: string, locale: RivetLocale = 'en'): string {
  return EXTRA_EVIDENCE[locale]?.[kind] ?? getTranslations(locale).enums.evidenceKind[kind] ?? kind.replace(/_/g, ' ');
}
