import { notFound } from 'next/navigation';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { resolveQrTarget } from '@/lib/company-qr';
import { QrFeedbackClient } from '@/components/QrFeedbackClient';
import { getServerTranslations } from '@/lib/i18n-server';

export const dynamic = 'force-dynamic';
const VALID_QR_TOKEN = /^[A-Za-z0-9_-]{3,64}$/;

export default async function QrStoreFeedbackPage(props: { params: Promise<{ token: string }> }) {
  const [{ token }, { locale, t }] = await Promise.all([props.params, getServerTranslations()]);
  if (!VALID_QR_TOKEN.test(token)) notFound();

  if (!supabaseConfigured()) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
        <div className="panel max-w-md p-6 text-center text-[13.5px] text-slate">
          {t.common.supabaseMissingHint}
        </div>
      </div>
    );
  }

  let resolved = null;
  try {
    resolved = await resolveQrTarget(adminClient(), token);
  } catch {
    resolved = null;
  }

  if (resolved?.schemaMissing) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-6">
        <div className="panel max-w-md p-6 text-center text-[13.5px] text-slate">
          Store QR feedback schema is not initialized on this database yet. Apply migration{' '}
          <code className="text-ink">20261216000001_r5_voice_of_store_integration.sql</code> first.
        </div>
      </div>
    );
  }

  if (!resolved || resolved.stores.length === 0) notFound();

  return (
    <QrFeedbackClient
      company={resolved.company}
      stores={resolved.stores}
      initialStoreCode={resolved.preselectedStoreCode ?? resolved.stores[0].store_code}
      qrToken={token}
      initialLocale={locale}
    />
  );
}
