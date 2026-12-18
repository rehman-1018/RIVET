import type { Metadata } from 'next';
import { Wordmark } from '@/components/Logo';
import { ConfigNotice } from '@/components/ui';
import { LoginForm } from '@/components/LoginForm';
import { ThemeToggle } from '@/components/ThemeToggle';
import { LanguageToggle } from '@/components/LanguageToggle';
import { missingEnv, googleOAuthUiEnabled } from '@/lib/env';
import { isDemoMode, DEMO_ACCOUNTS, demoPublicPassword } from '@/lib/demo-mode';
import { getServerTranslations } from '@/lib/i18n-server';
import { ShieldCheck, Activity, Sparkles, Compass } from 'lucide-react';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Sign In',
  description: 'Sign in or register for a store-scoped RIVET Retail Incident Intelligence workspace.',
  openGraph: {
    title: 'Sign In · RIVET',
    description: 'Store-scoped operational workspace sign-in and account setup.',
  },
};

export default async function LoginPage(props: { searchParams: Promise<{ error?: string; invite?: string }> }) {
  const searchParams = await props.searchParams;
  const missing = missingEnv();
  const { locale, t } = await getServerTranslations();

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.15fr_1fr]">
      {/* Left Midnight Intelligence Brand Showcase */}
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[#070D19] p-12 text-[#F1F6FF] lg:flex">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            background:
              'radial-gradient(circle at 20% 20%, rgba(101,181,255,0.14), transparent 48%), radial-gradient(circle at 82% 78%, rgba(57,121,216,0.28), transparent 52%)',
          }}
        />

        <div className="relative flex items-center justify-between">
          <Wordmark dark />
          <span className="inline-flex items-center gap-1.5 rounded-full border border-[#293B56] bg-[#101B30] px-3 py-1 text-[11px] font-bold uppercase tracking-[0.12em] text-[#B7C7E0]">
            <Compass className="h-3.5 w-3.5 text-[#65B5FF]" aria-hidden />
            {t.auth.heroEyebrow}
          </span>
        </div>

        <div className="relative fade-in max-w-lg">
          <div aria-hidden className="mb-6 flex gap-[0.06em] text-[88px] font-extrabold leading-none" data-testid="login-wordmark">
            {['R', 'I', 'V', 'E', 'T'].map((l, i) => (
              <span
                key={i}
                className="rv-letter"
                style={{ backgroundImage: 'linear-gradient(180deg, #F1F6FF 0%, #C8DCFA 42%, #8EB3E6 70%, #65B5FF 100%)' }}
              >
                {l}
              </span>
            ))}
          </div>
          <div className="eyebrow !text-[#65B5FF]">{t.auth.heroTitle}</div>
          <h1 className="mt-3 text-[42px] font-extrabold leading-[1.12] tracking-tight text-[#F1F6FF]">
            {t.auth.heroTagline}
          </h1>
          <p className="mt-5 text-[15px] leading-relaxed text-[#B7C7E0]">{t.auth.heroDesc}</p>

          <div className="mt-8 grid grid-cols-3 gap-3 border-t border-[#293B56] pt-6">
            {t.auth.heroFeatures.map((feat, idx) => (
              <div key={idx} className="rounded-xl border border-[#293B56] bg-[#101B30]/95 p-3.5">
                {idx === 0 ? (
                  <Activity className="h-4 w-4 text-[#65B5FF]" aria-hidden />
                ) : idx === 1 ? (
                  <ShieldCheck className="h-4 w-4 text-[#A9C9FF]" aria-hidden />
                ) : (
                  <Sparkles className="h-4 w-4 text-[#65B5FF]" aria-hidden />
                )}
                <div className="mt-2 text-[12.5px] font-bold text-[#F1F6FF]">{feat.title}</div>
                <div className="mt-0.5 text-[11.5px] text-[#B7C7E0]">{feat.body}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="relative flex items-center justify-between text-[11.5px] text-[#B7C7E0]">
          <span>RIVET · {t.common.brandSubtitle}</span>
          <span>{t.auth.heroFooter}</span>
        </div>
      </section>

      {/* Right Authentication & Registration Form */}
      <section className="flex min-w-0 flex-col bg-canvas p-5 sm:p-10">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          <div className="lg:hidden">
            <Wordmark adaptive />
          </div>
          <div className="ml-auto flex max-w-full flex-wrap items-center gap-2">
            <LanguageToggle initialLocale={locale} />
            <ThemeToggle segmented />
          </div>
        </div>
        <div className="mx-auto my-auto w-full min-w-0 max-w-md py-6">
          <div className="panel fade-in min-w-0 p-5 sm:p-8">
            <div className="eyebrow text-cobalttext">{t.auth.accessTitle}</div>
            <h2 className="mb-2 mt-1 text-[26px] font-extrabold tracking-tight text-ink">{t.auth.accessHeading}</h2>
            <p className="mb-5 text-[13.5px] text-slate">{t.auth.accessSub}</p>
            {missing.length > 0 ? (
              <ConfigNotice missing={missing} />
            ) : (
              <LoginForm
                error={searchParams.error}
                inviteToken={searchParams.invite}
                googleEnabled={googleOAuthUiEnabled()}
                initialLocale={locale}
              />
            )}
          </div>

          {isDemoMode() && missing.length === 0 && (
            <div
              className="mt-5 rounded-card border border-cobalt/30 bg-surface p-4 text-[12.5px] shadow-card"
              data-testid="demo-panel"
            >
              <div className="flex items-center justify-between">
                <div className="eyebrow text-cobalttext">{t.auth.demoBannerTitle}</div>
                <span className="rounded-full border border-violetaccent/35 bg-violetaccent/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-violettext">
                  {t.auth.demoBannerTag}
                </span>
              </div>
              <p className="mt-2 text-ink">
                {t.auth.demoBannerBody}{' '}
                <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-[11.5px] text-cobalttext">
                  {demoPublicPassword()}
                </code>
              </p>
              <ul className="mt-2.5 space-y-1.5 text-[12px]">
                {DEMO_ACCOUNTS.map((a) => (
                  <li key={a.email} className="flex flex-wrap items-baseline gap-1">
                    <b className="text-ink">{a.email}</b>
                    <span className="text-slate">
                      ({t.enums.role[a.role as keyof typeof t.enums.role] ?? a.role}) — {a.note}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
