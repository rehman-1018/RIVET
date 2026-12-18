import { closedLoopEnabled } from '@/lib/env';

export type Stage10Result<T> =
  | { status: 'ready'; data: T }
  | { status: 'disabled'; reason: string }
  | { status: 'unavailable'; reason: string };

export const CLOSED_LOOP_DISABLED_REASON =
  'Closed-Loop Intelligence is disabled by default until Stage 10 is explicitly enabled.';

export const CLOSED_LOOP_UNAVAILABLE_REASON =
  'Closed-Loop database tables or RPCs (Stage 10 migration) are not initialized on this database yet.';

export function isClosedLoopActive(env: Record<string, string | undefined> = process.env): boolean {
  return closedLoopEnabled(env);
}

export function isMissingStage10SchemaError(
  err: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!err) return false;
  const code = err.code ?? '';
  const msg = err.message ?? '';
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST205' ||
    code === 'PGRST202' ||
    code === '42703' ||
    /does not exist|schema cache|could not find the function|could not find the table/i.test(msg)
  );
}
