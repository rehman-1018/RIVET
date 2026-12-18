import type { Category } from '@/engine';

/** Default category-specific post-resolution verification monitoring periods (in days). */
export const DEFAULT_VERIFICATION_WINDOWS: Record<Category, number> = {
  refrigeration: 3,
  security: 3,
  cleanliness: 3,
  product_quality: 3,
  billing_payment: 5,
  checkout_queue: 5,
  ac_temperature: 5,
  facilities: 5,
  stock_shortage: 7,
  product_availability: 7,
  pricing_mismatch: 7,
  staff_behavior: 7,
  delivery: 10,
  app_website: 10,
  returns_refunds: 10,
  promotions: 14,
  loyalty: 14,
  other: 14,
};

export function verificationWindowForCategory(
  category: Category | string,
  overrides?: Partial<Record<string, number>> | null,
): number {
  const override = overrides?.[String(category)];
  if (typeof override === 'number' && Number.isFinite(override) && override >= 1 && override <= 60) {
    return Math.round(override);
  }
  return DEFAULT_VERIFICATION_WINDOWS[category as Category] ?? 7;
}

export function isWithinVerificationWindow(
  resolvedAt: string | null | undefined,
  category: Category | string,
  now: Date = new Date(),
  overrides?: Partial<Record<string, number>> | null,
): { active: boolean; windowDays: number; daysRemaining: number } {
  const windowDays = verificationWindowForCategory(category, overrides);
  if (!resolvedAt) return { active: false, windowDays, daysRemaining: 0 };
  const resolvedMs = Date.parse(resolvedAt);
  if (!Number.isFinite(resolvedMs)) return { active: false, windowDays, daysRemaining: 0 };
  const endMs = resolvedMs + windowDays * 86_400_000;
  const rem = Math.max(0, Math.ceil((endMs - now.getTime()) / 86_400_000));
  return {
    active: now.getTime() <= endMs,
    windowDays,
    daysRemaining: rem,
  };
}
