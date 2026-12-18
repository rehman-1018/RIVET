const PROBE_TTL_MS = 5 * 60_000;
const missingMemo = new Map<string, number>();
const tierMemo = new Map<string, { tier: string; expiresAt: number }>();

function isTestEnv(): boolean {
  return Boolean(process.env.VITEST || process.env.NODE_ENV === 'test');
}

function memoKey(feature: string): string {
  return `${feature}:${process.env.NEXT_PUBLIC_SUPABASE_URL ?? 'default'}`;
}

export function isSchemaFeatureMissing(feature: string): boolean {
  if (isTestEnv()) return false;
  return (missingMemo.get(memoKey(feature)) ?? 0) > Date.now();
}

export function markSchemaFeatureMissing(feature: string): void {
  if (isTestEnv()) return;
  missingMemo.set(memoKey(feature), Date.now() + PROBE_TTL_MS);
}

export function getSchemaTier<T extends string>(feature: string, fallback: T): T {
  if (isTestEnv()) return fallback;
  const hit = tierMemo.get(memoKey(feature));
  if (hit && hit.expiresAt > Date.now()) return hit.tier as T;
  return fallback;
}

export function setSchemaTier<T extends string>(feature: string, tier: T): void {
  if (isTestEnv()) return;
  tierMemo.set(memoKey(feature), { tier, expiresAt: Date.now() + PROBE_TTL_MS });
}

export function isMissingColumnError(err: { code?: string | null; message?: string | null } | null | undefined): boolean {
  if (!err) return false;
  return err.code === '42703' || err.code === 'PGRST204' || /does not exist|schema cache/i.test(err.message ?? '');
}
