# Security notes (not a certification)

## Dependency audit (`npm audit`)
Before: 6 advisories (1 critical, 4 high, 1 moderate), all rooted in `next@14.2.35` and `eslint-config-next@14`.

| Package | Scope | Risk to RIVET | Remediation |
|---|---|---|---|
| next 14.2.35 (advisories incl. Image Optimization, server-action DoS, cache poisoning, SSRF/rewrites) | production runtime, internet-facing | Server-action and RSC DoS/cache issues apply to Next.js runtime; image-optimizer RCE applies if `/_next/image` is enabled | Upgraded to `next@15.5.29` with React 19 and async request APIs |
| postcss <8.5.23 (bundled inside next) | build-time only | Processes local CSS only | `overrides: { next: { postcss: "$postcss" } }` -> `8.5.33` |
| eslint-config-next 14 -> glob, minimatch | development only | Lint tooling, not shipped | Upgraded to `eslint-config-next@15.5.29` |

Re-run `npm audit --omit=dev` in a networked environment regularly as new advisories appear.

## HTTP Security Headers & CSP Trade-offs (`next.config.mjs`)
All responses (`/:path*`) emit `SECURITY_HEADERS` in `next.config.mjs`:
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-Frame-Options: DENY`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `Content-Security-Policy` with `default-src 'self'`, `base-uri 'self'`, `object-src 'none'`, `frame-ancestors 'none'`, `form-action 'self'`, `img-src 'self' data: blob: https://server.arcgisonline.com https://tile.openstreetmap.org`, `connect-src 'self' https://*.supabase.co wss://*.supabase.co`.

### Documented CSP Trade-offs
- **`script-src 'self' 'unsafe-inline'` (and dev-only `'unsafe-eval'`):** `'unsafe-eval'` is restricted strictly to `NODE_ENV !== 'production'` (for Next.js dev HMR/React refresh) and is omitted in production builds (`next build` / `next start`). `'unsafe-inline'` remains present because `src/app/layout.tsx` executes small pre-hydration inline theme/locale/intro bootstrap scripts alongside Next.js inline hydration scripts without per-request cryptographic nonces. Moving to strict nonce-based CSP in `src/middleware.ts` is recommended before multi-tenant public Internet launch.
- **`style-src 'self' 'unsafe-inline'`:** Needed for Tailwind runtime styles and Recharts inline SVG styling attributes.
- **Compensating Controls:** Clickjacking is blocked doubly via `frame-ancestors 'none'` and `X-Frame-Options: DENY`; plugins/embeds via `object-src 'none'`; all browser-shipped bundles (`.next/static` and `public/`) are scanned after every `next build` by `npm run check:bundle` (`scripts/check-bundle-secrets.mjs`) to verify zero `SUPABASE_SERVICE_ROLE_KEY` or `SERVICE_ROLE` leaks.

## Other Controls
- **Service-role key (`src/db.ts`):** Server-only; static tests (`tests/security.test.ts`) and `npm run check:bundle` fail if `SERVICE_ROLE` reaches client components or browser assets.
- **Authorization & Isolation:** UI checks (convenience only) -> Next.js middleware (`src/middleware.ts`) -> Server Action / Route Handler capability & scope validation (`authorize()`, `validateRequestedScope()`) -> PostgreSQL RLS scoped by `company_id` + `store_id` and `SECURITY DEFINER` RPCs (`resolve_incident`, `apply_workload_assignment`, `register_evidence`), with separation of duties (`worker !== verifier`).
- **Rate Limiting (`src/lib/rate-limit.ts`):** Auth, OTP, ingestion, tracking, and QR endpoints enforce sliding-window rate limits. Supports distributed Upstash Redis REST (`checkRateLimitDistributed` via `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) and falls back to bounded in-memory per-process limiting when unset.
- **Demo Accounts (`src/demo.ts`):** Hardcoded demo password fallback removed; `demoPassword()` requires `DEMO_PASSWORD` to be configured explicitly in environment variables.
- **Uploads (`src/lib/evidence.ts`, `src/lib/vision/triage.ts`, `src/app/api/qr/submit/route.ts`):** Enforces byte-size caps, magic-byte MIME inspection (`sniffMime`), filename sanitization (`safeFileName`), and MIME-to-extension matching before touching storage.

## Remaining Gaps
- Real hosted Supabase Auth behavior, live Twilio SMS delivery, SMTP email dispatch, and Playwright end-to-end specs remain gated on external credentials/hosted database setup (`docs/HOSTED_SUPABASE_CHECKLIST.md`).
- Visual CAPTCHA is not configured on public portal/QR endpoints (protected via schema validation, idempotency, and rate limiting).
