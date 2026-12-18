import { cookies } from 'next/headers';
import { LOCALE_COOKIE_KEY, normalizeLocale, getTranslations, type RivetLocale, type TranslationCatalog } from './i18n-core';

export async function getServerLocale(): Promise<RivetLocale> {
  try {
    const store = await cookies();
    return normalizeLocale(store.get(LOCALE_COOKIE_KEY)?.value);
  } catch {
    return 'en';
  }
}

export async function getServerTranslations(): Promise<{ locale: RivetLocale; t: TranslationCatalog }> {
  const locale = await getServerLocale();
  return { locale, t: getTranslations(locale) };
}
