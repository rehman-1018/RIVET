'use client';

import {
  formatDateLocalized,
  formatDateTimeLocalized,
  formatHoursLocalized,
  getTranslations,
  localizedCategory,
  tpl,
  useRivetLocale,
  type RivetLocale,
} from '@/lib/i18n';
import {
  localizeCityName,
  localizeDepartment,
  localizeIncidentTitle,
  localizePriorityReason,
  localizeRecommendedAction,
  localizeRoleDisplay,
  localizeSignalSummary,
  localizeStatusHeadline,
  localizeStoreName,
} from '@/lib/i18n/localize-data';

function resolvePath(obj: unknown, path: string): string {
  let cur: unknown = obj;
  for (const part of path.split('.')) {
    if (cur && typeof cur === 'object' && part in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[part];
    } else {
      return path;
    }
  }
  return typeof cur === 'string' ? cur : path;
}

/** Reactive translation lookup that flips instantaneously on language switch even inside Server Components. */
export function Tr({
  k,
  vars,
  initialLocale = 'en',
}: {
  k: string;
  vars?: Record<string, string | number | null | undefined>;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  const tr = getTranslations(locale);
  const text = resolvePath(tr, k);
  return <>{vars ? tpl(text, vars) : text}</>;
}

export type LocKind =
  | 'store'
  | 'city'
  | 'title'
  | 'priority'
  | 'action'
  | 'signal'
  | 'dept'
  | 'role'
  | 'category'
  | 'region'
  | 'hours'
  | 'date'
  | 'datetime';

/** Reactive dynamic-data localizer for DB-stored names, titles, reasons, and metrics inside Server Components. */
export function LocValue({
  kind,
  value,
  category,
  initialLocale = 'en',
  stripDemoPrefix = false,
}: {
  kind: LocKind;
  value: string | number | null | undefined;
  category?: string | null;
  initialLocale?: RivetLocale;
  stripDemoPrefix?: boolean;
}) {
  const locale = useRivetLocale(initialLocale);
  if (value == null || value === '') return null;
  const raw = String(value);

  switch (kind) {
    case 'store': {
      const cleaned = stripDemoPrefix ? raw.replace(/^Demo Mart\s+/i, '') : raw;
      return <>{localizeStoreName(cleaned, locale)}</>;
    }
    case 'city':
      return <>{localizeCityName(raw, locale)}</>;
    case 'title':
      return <>{localizeIncidentTitle(raw, locale, category)}</>;
    case 'priority':
      return <>{localizePriorityReason(raw, locale)}</>;
    case 'action':
      return <>{localizeRecommendedAction(raw, locale)}</>;
    case 'signal':
      return <>{localizeSignalSummary(raw, locale)}</>;
    case 'dept':
      return <>{localizeDepartment(raw, locale)}</>;
    case 'role':
      return <>{localizeRoleDisplay(raw, locale)}</>;
    case 'category':
      return <>{localizedCategory(raw, locale)}</>;
    case 'region': {
      const tr = getTranslations(locale);
      return <>{tr.regions[raw] ?? raw}</>;
    }
    case 'hours':
      return <>{formatHoursLocalized(typeof value === 'number' ? value : Number(value), locale)}</>;
    case 'date':
      return <>{formatDateLocalized(raw, locale)}</>;
    case 'datetime':
      return <>{formatDateTimeLocalized(raw, locale)}</>;
    default:
      return <>{raw}</>;
  }
}

export function LocHeadline({
  p1,
  attentionStores,
  active,
  initialLocale = 'en',
}: {
  p1: number;
  attentionStores: number;
  active: number;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  return <>{localizeStatusHeadline(locale, p1, attentionStores, active)}</>;
}

export function LocGreeting({
  hour,
  name,
  initialLocale = 'en',
}: {
  hour: number;
  name?: string;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  const tr = getTranslations(locale);
  const phrase = hour < 12 ? tr.pages.goodMorning : hour < 17 ? tr.pages.goodAfternoon : tr.pages.goodEvening;
  return <>{phrase}{name ? `, ${name}` : ''}.</>;
}

export function LocDate({
  iso,
  initialLocale = 'en',
}: {
  iso: string;
  initialLocale?: RivetLocale;
}) {
  const locale = useRivetLocale(initialLocale);
  return (
    <>
      {formatDateLocalized(iso, locale, {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Asia/Kolkata',
      })}
    </>
  );
}
