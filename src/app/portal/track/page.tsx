import type { Metadata } from 'next';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { getServerTranslations } from '@/lib/i18n-server';
import { lookupPublicTrackingByCode, normalizeTrackingCode } from '@/lib/customer-tracking';
import { CustomerTrackingClient } from '@/components/CustomerTrackingClient';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = {
  title: 'Track Your Feedback',
  description: 'Check live store issue resolution updates using your RVT tracking ID without signing in.',
  openGraph: {
    title: 'Track Your Feedback · RIVET',
    description: 'Instant zero-login complaint resolution tracking.',
  },
};

export default async function CustomerTrackPage(props: {
  searchParams: Promise<{ id?: string; code?: string }>;
}) {
  const [searchParams, { locale }] = await Promise.all([props.searchParams, getServerTranslations()]);
  const initialCode = normalizeTrackingCode(searchParams.id ?? searchParams.code ?? '');

  let initialTracking = null;
  let initialError: string | null = null;

  if (initialCode && supabaseConfigured()) {
    try {
      const res = await lookupPublicTrackingByCode(adminClient(), initialCode);
      if (res.ok) {
        initialTracking = res.tracking;
      } else {
        initialError = res.error;
      }
    } catch {
      initialError = 'Tracking service is temporarily unavailable.';
    }
  }

  return (
    <CustomerTrackingClient
      initialCode={initialCode}
      initialTracking={initialTracking}
      initialError={initialError}
      initialLocale={locale}
    />
  );
}
