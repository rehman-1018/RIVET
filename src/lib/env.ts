/** Public Supabase config only. The service-role key is never read in app code (only in scripts / server-only admin tasks). */
export function missingEnv(env: Record<string, string | undefined> = process.env): string[] {
  return ['NEXT_PUBLIC_SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_ANON_KEY'].filter((k) => !env[k]);
}
export const supabaseConfigured = (env: Record<string, string | undefined> = process.env) => missingEnv(env).length === 0;

/** Canonical origin for auth/OAuth/email redirect URLs without leaking server secrets. */
export function appBaseUrl(originFallback?: string): string {
  const raw = process.env.APP_BASE_URL || process.env.NEXT_PUBLIC_APP_URL || originFallback || 'http://localhost:3000';
  return raw.replace(/\/+$/, '');
}

/** True only when outbound transactional SMTP credentials are configured on the server. */
export function smtpConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS);
}

/** Public toggle indicating whether Google OAuth button is displayed (provider itself must also be enabled in Supabase Auth). */
export function googleOAuthUiEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED === 'true';
}

/** Server-side Closed-Loop Intelligence gate. Explicitly disabled until Stage 10 is enabled. */
export function closedLoopEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.RIVET_CLOSED_LOOP_ENABLED === 'true';
}

/** True only when a real server-side SMS transport (Twilio or signed webhook gateway) is configured. */
export function smsConfigured(env: Record<string, string | undefined> = process.env): boolean {
  const hasTwilio = Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER);
  const hasWebhook = Boolean(env.SMS_WEBHOOK_URL && env.SMS_API_KEY);
  return hasTwilio || hasWebhook;
}
