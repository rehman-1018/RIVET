// LOCAL STAND-IN for the Supabase edge: routes /rest/v1 to the real PostgREST and implements the minimal GoTrue endpoints
// supabase-js / @supabase/ssr use. It is NOT GoTrue: no email flows, no MFA, no token revocation, no rate limits.
// Real Supabase Auth behaviour is therefore NOT verified by anything run through this file.
import http from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import pg from 'pg';
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { sign } from './keys.mjs';

const noKeepAlive = new http.Agent({ keepAlive: false });   // avoids stale pooled-socket races between gateway and PostgREST
const SECRET = process.env.STACK_JWT_SECRET; if (!SECRET) throw new Error('STACK_JWT_SECRET required');
const TTL = Number(process.env.STACK_ACCESS_TTL ?? 3600);
const db = new pg.Pool({ connectionString: 'postgres://stack_auth:stack_auth_local_pw@127.0.0.1:5432/rivet', max: 4 });
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const err = (res, code, error_code, msg) => json(res, code, { code, error_code, msg });
const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => { try { r(JSON.parse(Buffer.concat(c).toString() || '{}')); } catch { r({}); } }); });
const verify = (token) => {
  const [h, p, s] = String(token ?? '').split('.'); if (!s) return null;
  const want = createHmac('sha256', SECRET).update(`${h}.${p}`).digest(); const got = Buffer.from(s, 'base64url');
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const c = JSON.parse(Buffer.from(p, 'base64url').toString()); return c.exp && c.exp < Date.now() / 1000 ? null : c;
};
const bearer = (req) => (req.headers.authorization ?? '').replace(/^Bearer /i, '');
const userObj = (u) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: u.email_confirmed_at, app_metadata: { provider: 'email' }, user_metadata: u.raw_user_meta_data ?? {}, created_at: u.created_at });
const refreshTok = (id) => { const exp = Math.floor(Date.now() / 1000) + 7 * 86400, body = `${id}.${exp}`; return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`; };
const session = (u) => { const now = Math.floor(Date.now() / 1000), exp = now + TTL;
  return { access_token: sign({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email, iat: now, exp, iss: 'local-stack' }, SECRET), token_type: 'bearer', expires_in: TTL, expires_at: exp, refresh_token: refreshTok(u.id), user: userObj(u) }; };

async function auth(req, res, url) {
  const path = url.pathname.replace('/auth/v1', '');
  if (req.method === 'POST' && path === '/token') {
    const body = await readBody(req), grant = url.searchParams.get('grant_type');
    if (grant === 'password') {
      const { rows } = await db.query(`select id,email,email_confirmed_at,raw_user_meta_data,created_at from auth.users where email=lower($1) and encrypted_password = crypt($2, encrypted_password)`, [body.email ?? '', body.password ?? '']);
      return rows[0] ? json(res, 200, session(rows[0])) : err(res, 400, 'invalid_credentials', 'Invalid login credentials');
    }
    if (grant === 'refresh_token') {
      const [id, exp, sig] = String(body.refresh_token ?? '').split('.'); const want = createHmac('sha256', SECRET).update(`${id}.${exp}`).digest('base64url');
      if (!sig || sig !== want || Number(exp) < Date.now() / 1000) return err(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token');
      const { rows } = await db.query('select id,email,email_confirmed_at,raw_user_meta_data,created_at from auth.users where id=$1', [id]);
      return rows[0] ? json(res, 200, session(rows[0])) : err(res, 400, 'refresh_token_not_found', 'Invalid Refresh Token');
    }
  }
  if (req.method === 'GET' && path === '/user') {
    const c = verify(bearer(req)); if (!c || c.role !== 'authenticated') return err(res, 401, 'bad_jwt', 'invalid JWT');
    const { rows } = await db.query('select id,email,email_confirmed_at,raw_user_meta_data,created_at from auth.users where id=$1', [c.sub]);
    return rows[0] ? json(res, 200, userObj(rows[0])) : err(res, 403, 'user_not_found', 'User from sub claim in JWT does not exist');
  }
  if (req.method === 'POST' && path === '/logout') { res.writeHead(204); return res.end(); }
  if (req.method === 'POST' && path === '/admin/users') {
    const c = verify(bearer(req)); if (!c || c.role !== 'service_role') return err(res, 401, 'not_admin', 'User not allowed');
    const b = await readBody(req);
    try {
      const { rows } = await db.query(`insert into auth.users(email, encrypted_password, raw_user_meta_data) values (lower($1), crypt($2, gen_salt('bf')), $3) returning id,email,email_confirmed_at,raw_user_meta_data,created_at`, [b.email, b.password, b.user_metadata ?? {}]);
      return json(res, 200, userObj(rows[0]));
    } catch (e) { return e.code === '23505' ? err(res, 422, 'email_exists', 'A user with this email address has already been registered') : err(res, 500, 'unexpected_failure', e.message); }
  }
  return err(res, 404, 'not_found', `no stand-in for ${req.method} ${path}`);
}

// ---- STORAGE STAND-IN (private bucket 'evidence'). NOT Supabase Storage: files sit on local disk. Authorisation is delegated to the SAME database
// helper functions the real storage policies call (can_upload_evidence / can_view_evidence), executed through PostgREST with the caller's JWT.
const STORE = process.env.STACK_STORAGE_DIR ?? '/tmp/rivet-stack/storage';
const rawBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
const allowed = (token, fn, folder) => new Promise((resolve) => {
  const b = JSON.stringify({ p_incident: folder });
  const up = http.request({ agent: noKeepAlive, host: '127.0.0.1', port: 3001, path: `/rpc/${fn}`, method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'content-length': Buffer.byteLength(b) } }, (r) => { const c = []; r.on('data', (d) => c.push(d)); r.on('end', () => resolve(Buffer.concat(c).toString().trim() === 'true')); });
  up.on('error', () => resolve(false)); up.end(b);
});
const safeKey = (bucket, rest) => { const k = normalize(decodeURIComponent(rest)); if (bucket !== 'evidence' || k.startsWith('..') || k.includes('\0')) return null; return k; };
async function storage(req, res, url) {
  const m = url.pathname.replace('/storage/v1/object', '').split('/').filter(Boolean);
  const claims = verify(bearer(req)); const tok = bearer(req);
  if (req.method === 'POST' && m[0] === 'sign') {   // POST /sign/{bucket}/{path}
    const key = safeKey(m[1], m.slice(2).join('/')); if (!key || !claims || claims.role !== 'authenticated') return json(res, 400, { error: 'not_found', message: 'Object not found' });
    if (!(await allowed(tok, 'can_view_evidence', key.split('/')[0]))) return json(res, 400, { error: 'not_found', message: 'Object not found' });
    const exp = Math.floor(Date.now() / 1000) + 300, body = `${m[1]}/${key}|${exp}`;
    return json(res, 200, { signedURL: `/object/sign/${m[1]}/${key}?token=${Buffer.from(body).toString('base64url')}.${createHmac('sha256', SECRET).update(body).digest('base64url')}` });
  }
  if (req.method === 'GET' && m[0] === 'sign') {    // browser fetch of a signed URL
    const [b64, sig] = String(url.searchParams.get('token') ?? '').split('.'); const body = Buffer.from(b64 ?? '', 'base64url').toString();
    const want = createHmac('sha256', SECRET).update(body).digest('base64url'); const [path, exp] = body.split('|');
    if (!sig || sig !== want || Number(exp) < Date.now() / 1000 || path !== `${m[1]}/${safeKey(m[1], m.slice(2).join('/'))}`) return json(res, 400, { error: 'invalid_token' });
    const f = join(STORE, safeKey(m[1], m.slice(2).join('/'))); if (!existsSync(f)) return json(res, 404, { error: 'not_found' });
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' }); return res.end(readFileSync(f));
  }
  if (req.method === 'POST' && m[0]) {              // POST /{bucket}/{path}
    const key = safeKey(m[0], m.slice(1).join('/')); const buf = await rawBody(req);
    if (!key || !claims || claims.role !== 'authenticated' || !(await allowed(tok, 'can_upload_evidence', key.split('/')[0]))) return json(res, 403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
    const f = join(STORE, key); if (existsSync(f)) return json(res, 409, { error: 'Duplicate', message: 'The resource already exists' });
    mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, buf); return json(res, 200, { Key: `${m[0]}/${key}`, Id: key });
  }
  if (req.method === 'DELETE' && m[0]) {            // DELETE /{bucket} {prefixes:[...]}
    const { prefixes = [] } = await readBody(req);
    for (const p of prefixes) { const key = safeKey(m[0], p); if (key && claims && (await allowed(tok, 'can_upload_evidence', key.split('/')[0]))) rmSync(join(STORE, key), { force: true }); }
    return json(res, 200, []);
  }
  return err(res, 404, 'not_found', 'unknown storage route');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x'); const t0 = Date.now();
  const slow = setTimeout(() => console.log(`SLOW(>3s, unfinished) ${req.method} ${url.pathname}`), 3000);
  res.on('close', () => { clearTimeout(slow); const ms = Date.now() - t0; if (ms > 1500) console.log(`slow ${ms}ms ${req.method} ${url.pathname}`); });
  try {
    if (url.pathname.startsWith('/auth/v1/')) return await auth(req, res, url);
    if (url.pathname.startsWith('/storage/v1/object')) return await storage(req, res, url);
    if (url.pathname.startsWith('/rest/v1/')) {
      const up = http.request({ agent: noKeepAlive, timeout: 30000, host: '127.0.0.1', port: 3001, path: url.pathname.replace('/rest/v1', '') + url.search, method: req.method, headers: { ...req.headers, host: '127.0.0.1:3001' } }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
      up.on('error', () => err(res, 502, 'bad_gateway', 'PostgREST unreachable')); return req.pipe(up);
    }
    err(res, 404, 'not_found', 'unknown route');
  } catch (e) { err(res, 500, 'unexpected_failure', String(e.message)); }
});
server.listen(54321, '127.0.0.1', () => console.log('local stack gateway on :54321'));
server.keepAliveTimeout = 65000; server.headersTimeout = 66000;
