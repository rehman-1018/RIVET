import Link from 'next/link';
import { serverClient } from '@/lib/supabase/server';
import { adminClient } from '@/db';
import { supabaseConfigured } from '@/lib/env';
import { currentUser } from '@/lib/permissions';
import { loadStores } from '@/lib/dashboard';
import {
  runInventoryExpiryMonitor,
  type InventoryBatchRecord,
  type InventoryNotificationRecord,
  type SupplierRecord,
} from '@/lib/inventory';
import { PageHeader, ErrorPanel } from '@/components/ui';
import { InventoryClient } from '@/components/InventoryClient';
import { ArrowRight } from 'lucide-react';

export const dynamic = 'force-dynamic';

export default async function InventoryPage() {
  const sb = await serverClient();
  const me = await currentUser(sb);
  if (!me) {
    return <ErrorPanel message="Sign in to view store inventory and expiry alerts." />;
  }

  // Automatically evaluate expired/expiring batches and dispatch Manager + Supplier notices on load
  if (me.company_id && supabaseConfigured()) {
    try {
      await runInventoryExpiryMonitor(adminClient(), {
        companyId: me.company_id,
        storeId: me.role === 'admin' ? null : me.store_id ?? null,
      });
    } catch {
      /* Non-fatal if inventory tables or admin key are not initialized yet */
    }
  }

  const [stores, batchesRes, notifRes, supRes] = await Promise.all([
    loadStores(sb).catch(() => []),
    sb.from('inventory_batches').select('*').order('expiry_date', { ascending: true }).limit(200),
    sb.from('inventory_notifications').select('*').order('created_at', { ascending: false }).limit(100),
    sb.from('suppliers').select('*').order('name', { ascending: true }).limit(200),
  ]);

  const storeById = new Map(stores.filter((s) => s.id).map((s) => [s.id!, s]));
  const typedSuppliers = (supRes.data ?? []) as SupplierRecord[];
  const supById = new Map(typedSuppliers.map((sup) => [sup.id, sup]));
  const hydratedBatches: InventoryBatchRecord[] = ((batchesRes.data ?? []) as InventoryBatchRecord[]).map((b) => {
    const st = storeById.get(b.store_id);
    const sup = b.supplier_id ? supById.get(b.supplier_id) : undefined;
    return {
      ...b,
      stores: st ? { store_code: st.store_code, store_name: st.store_name, region: st.region } : null,
      suppliers: sup ? { id: sup.id, name: sup.name, contact_person: sup.contact_person, email: sup.email, phone: sup.phone } : null,
    };
  });

  const initialError = batchesRes.error?.message ?? notifRes.error?.message ?? supRes.error?.message ?? null;
  const canManage = me.role === 'admin' || me.role === 'manager';

  return (
    <>
      <PageHeader
        eyebrow="Inventory & Supply"
        title="Inventory & Expiry"
        description="Track store product batches independently from customer feedback, monitor expiry thresholds, and dispatch replenishment requests."
      >
        <Link href="/intelligence" className="btn-ghost">
          Stockout &amp; Markdown Radar
          <ArrowRight className="h-4 w-4 text-cobalttext" aria-hidden />
        </Link>
      </PageHeader>
      <InventoryClient
        initialBatches={hydratedBatches}
        initialNotifications={(notifRes.data ?? []) as InventoryNotificationRecord[]}
        initialSuppliers={typedSuppliers}
        initialError={initialError}
        stores={stores}
        canManage={canManage}
        userRole={me.role}
      />
    </>
  );
}
