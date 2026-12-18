import type { Category } from '@/engine';
import { localizedCategory, type RivetLocale } from './i18n-core';

export const CATEGORY_LABEL: Record<Category, string> = {
  billing_payment: 'Billing / payment failures',
  checkout_queue: 'Checkout queue',
  staff_behavior: 'Staff behaviour',
  product_availability: 'Product availability',
  stock_shortage: 'Stock shortage',
  product_quality: 'Product quality',
  pricing_mismatch: 'Pricing mismatch',
  promotions: 'Promotions',
  cleanliness: 'Cleanliness',
  facilities: 'Facilities',
  ac_temperature: 'AC / temperature',
  refrigeration: 'Refrigeration',
  delivery: 'Delivery',
  app_website: 'App / website',
  loyalty: 'Loyalty',
  returns_refunds: 'Returns / refunds',
  security: 'Security',
  other: 'Other',
};

export function getCategoryLabel(category: string, locale: RivetLocale = 'en'): string {
  if (locale === 'en' && category in CATEGORY_LABEL) return CATEGORY_LABEL[category as Category];
  return localizedCategory(category, locale);
}
