export const ROLE_CAPS = {
  operate: ['admin', 'manager', 'analyst', 'store_ops'],
  ingest: ['admin', 'manager', 'analyst'],
  manage: ['admin', 'manager'],
} as const;

export type Cap = keyof typeof ROLE_CAPS;

export const can = (role: string | null | undefined, cap: Cap): boolean =>
  !!role && (ROLE_CAPS[cap] as readonly string[]).includes(role);
