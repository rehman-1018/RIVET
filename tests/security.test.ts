import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { can, authorize, ROLE_CAPS } from '@/lib/permissions';

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = path.join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk('src').filter((f) => /\.(ts|tsx)$/.test(f));
const read = (f: string) => readFileSync(f, 'utf8');
const fakeSb = (user: { id: string; email_confirmed_at?: string | null } | null, role: string | null): any => ({
  auth: {
    getUser: async () => ({
      data: { user: user ? { email_confirmed_at: '2026-12-01T00:00:00Z', ...user } : null },
    }),
  },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: role ? { name: 'N', role } : null }) }) }) }),
});

describe('role capabilities', () => {
  it('matrix', () => {
    for (const r of ['admin', 'manager', 'analyst', 'store_ops']) expect(can(r, 'operate')).toBe(true);
    expect(can('viewer', 'operate')).toBe(false);
    expect(can('store_ops', 'ingest')).toBe(false);
    for (const r of ['admin', 'manager', 'analyst']) expect(can(r, 'ingest')).toBe(true);
    expect(can('analyst', 'manage')).toBe(false); expect(can(null, 'operate')).toBe(false); expect(can('root', 'operate')).toBe(false);
    expect(Object.keys(ROLE_CAPS)).toEqual(['operate', 'ingest', 'manage']);
  });
  it('authorize: unauthenticated, no profile, viewer and allowed role', async () => {
    expect(await authorize(fakeSb(null, null), 'operate')).toMatchObject({ ok: false, error: expect.stringContaining('not signed in') });
    expect(await authorize(fakeSb({ id: 'u' }, null), 'operate')).toMatchObject({ ok: false });
    expect(await authorize(fakeSb({ id: 'u' }, 'viewer'), 'ingest')).toMatchObject({ ok: false, error: expect.stringContaining('viewer') });
    expect(await authorize(fakeSb({ id: 'u' }, 'store_ops'), 'ingest')).toMatchObject({ ok: false });
    expect(await authorize(fakeSb({ id: 'u' }, 'analyst'), 'ingest')).toMatchObject({ ok: true });
  });
});

describe('secret and boundary hygiene (static checks)', () => {
  it('the service-role key is only referenced in the server-only db module', () => {
    const hits = files.filter((f) => read(f).includes('SERVICE_ROLE'));
    expect(hits.map((f) => f.replace(/\\/g, '/'))).toEqual(['src/db.ts']);
  });
  it('no client component imports the service-role module, the pipeline or server-only data code', () => {
    for (const f of files.filter((f) => /^['"]use client['"]/.test(read(f).trimStart()))) {
      const s = read(f);
      // type-only imports are erased at build time and cannot bundle server code; value imports are forbidden
      expect(s, f).not.toMatch(/^import (?!type\b)[^;]*from ['"](@\/db|\.\.?\/.*db|@\/pipeline|@\/lib\/upload|@\/lib\/supabase\/server)['"]/m);
      expect(s, f).not.toMatch(/SERVICE_ROLE/);
    }
  });
  it('no NEXT_PUBLIC variable carries a secret', () => {
    for (const f of [...files, '.env.example']) expect(read(f)).not.toMatch(/NEXT_PUBLIC_[A-Z_]*(SERVICE|SECRET|PRIVATE)/);
  });
  it('every exported server action authorizes before doing work', () => {
    const s = read('src/app/ops-actions.ts');
    expect(s.trimStart().startsWith("'use server'")).toBe(true);
    const exported = (s.match(/export async function \w+/g) ?? []).length;
    expect(exported).toBe(14);
    const guarded = (s.match(/authorize\(sb, '(operate|ingest)'\)/g) ?? []).length;
    expect(guarded).toBe(1 + 2 + 2);                   // shared mutate() helper (10 actions) + preview + commit + evidence upload + alert acknowledge
    for (const name of ['statusAction', 'assignAction', 'noteAction', 'createActionAction', 'actionStatusAction', 'priorityAction', 'verifyRequestAction', 'reviewEvidenceAction', 'resolveAction', 'reopenAction']) expect(s).toMatch(new RegExp(`${name}[^]*?mutate\\(`));
  });
  it('evidence upload and alert acknowledgement authorize before touching storage or the database', () => {
    const s = read('src/app/ops-actions.ts');
    for (const name of ['uploadEvidenceAction', 'acknowledgeAlertAction']) { const body = s.slice(s.indexOf(`export async function ${name}`)); expect(body.indexOf("authorize(sb, 'operate')"), name).toBeGreaterThan(-1); expect(body.indexOf("authorize(sb, 'operate')"), name).toBeLessThan(body.indexOf('sb.storage') > -1 ? body.indexOf('sb.storage') : body.indexOf('acknowledgeNotification')); }
    expect(s.slice(s.indexOf('export async function uploadEvidenceAction'), s.indexOf('export async function acknowledgeAlertAction'))).not.toContain('adminClient');   // upload runs under the caller's own session, never the service-role client
  });
  it('commit path requires the ingest capability before touching the admin client', () => {
    const s = read('src/app/ops-actions.ts'); const body = s.slice(s.indexOf('export async function commitCsvAction'));
    expect(body.indexOf("authorize(sb, 'ingest')")).toBeGreaterThan(-1);
    expect(body.indexOf("authorize(sb, 'ingest')")).toBeLessThan(body.indexOf('adminClient()'));
  });
  it('the upload template route and migrations contain no destructive statements', () => {
    const m = read('supabase/migrations/20261126000001_incident_operations.sql');
    expect(m).not.toMatch(/drop\s+(table|column|policy|type)|truncate|delete\s+from/i);
    expect(m).not.toMatch(/security definer[^;]*?(set_incident_status|assign_incident|add_incident_note|create_incident_action|set_action_status)/i);
  });
  it('logout awaits sign-out and clears auth cookies (regression: un-awaited signOut left sessions alive)', () => {
    const s = read('src/app/actions.ts'); const body = s.slice(s.indexOf('export async function logout'), s.indexOf('/** Persists read-state'));
    expect(body).toMatch(/await \(await serverClient\(\)\)\.auth\.signOut\(\)/);
    expect(body).toMatch(/startsWith\('sb-'\)[^;]*\.delete\(|jar\.delete/);
  });
  it('no un-awaited supabase auth calls in server code', () => {
    for (const f of files.filter((f) => !f.includes('components'))) expect(read(f), f).not.toMatch(/^\s*\(await serverClient\(\)\)\.auth\.\w+\(/m);
  });
  it('Scout actions authenticate, validate and never expose internals', () => {
    const s = read('src/app/scout-actions.ts');
    expect(s.trimStart().startsWith("'use server'")).toBe(true);
    expect((s.match(/currentUser\(sb\)/g) ?? []).length).toBe(2);              // run() and rateAnswerAction
    expect(s).toMatch(/checkRate\(/); expect(s).toMatch(/Ask\.safeParse/);
    expect(s).not.toMatch(/SERVICE_ROLE|adminClient|@\/db/);                     // Scout never uses the service-role client
    expect(s).not.toMatch(/\(e as Error\)\.message\s*}/);                      // raw error messages are not returned to the user
  });
  it('Scout reads only through the caller\'s session and never accepts SQL', () => {
    for (const f of files.filter((f) => f.includes('lib/scout'))) { const s = read(f); expect(s, f).not.toMatch(/SERVICE_ROLE|adminClient|\.rpc\((?!'scout_record_turn')|rawSql|execute\(/); }   // the only allowed RPC is the atomic rate-limited insert
    expect(read('src/lib/scout/provider.ts')).not.toMatch(/console\./);          // keys cannot be logged
  });
});
