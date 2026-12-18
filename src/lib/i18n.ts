'use client';

import { useEffect, useState } from 'react';
import {
  LOCALE_STORAGE_KEY,
  LOCALE_COOKIE_KEY,
  LOCALES,
  DATE_LOCALE_TAG,
  normalizeLocale,
  getTranslations,
  tpl,
  formatDateTimeLocalized,
  formatDateLocalized,
  formatHoursLocalized,
  enumLabel,
  localizedCategory,
  localizedNotice,
  localizedEvidenceKind,
  type RivetLocale,
  type TranslationCatalog,
} from './i18n-core';

export {
  LOCALE_STORAGE_KEY,
  LOCALE_COOKIE_KEY,
  LOCALES,
  DATE_LOCALE_TAG,
  normalizeLocale,
  getTranslations,
  tpl,
  formatDateTimeLocalized,
  formatDateLocalized,
  formatHoursLocalized,
  enumLabel,
  localizedCategory,
  localizedNotice,
  localizedEvidenceKind,
  type RivetLocale,
  type TranslationCatalog,
};

const LOCALE_EVENT = 'rivet:locale-change';

export function readClientLocale(fallback: RivetLocale = 'en'): RivetLocale {
  if (typeof window === 'undefined') return fallback;
  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (stored) return normalizeLocale(stored);
    const cookieMatch = document.cookie.match(/(?:^|;\s*)rivet_locale=([^;]+)/);
    if (cookieMatch?.[1]) return normalizeLocale(decodeURIComponent(cookieMatch[1]));
  } catch {
    /* fallback cleanly */
  }
  return fallback;
}

export function setClientLocale(next: RivetLocale) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    /* ignore storage errors */
  }
  try {
    document.cookie = `${LOCALE_COOKIE_KEY}=${encodeURIComponent(next)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    document.documentElement.lang = next;
  } catch {
    /* ignore cookie errors */
  }
  window.dispatchEvent(new CustomEvent<RivetLocale>(LOCALE_EVENT, { detail: next }));
}

export function useRivetLocale(initial: RivetLocale = 'en'): RivetLocale {
  const [locale, setLocale] = useState<RivetLocale>(initial);

  useEffect(() => {
    setLocale(readClientLocale(initial));
    const onCustom = (e: Event) => {
      const detail = (e as CustomEvent<RivetLocale>).detail;
      setLocale(normalizeLocale(detail));
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCALE_STORAGE_KEY) {
        setLocale(normalizeLocale(e.newValue));
      }
    };
    window.addEventListener(LOCALE_EVENT, onCustom);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(LOCALE_EVENT, onCustom);
      window.removeEventListener('storage', onStorage);
    };
  }, [initial]);

  return locale;
}
