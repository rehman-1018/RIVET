import { serverClient } from '@/lib/supabase/server';
import { currentUser } from '@/lib/permissions';
import type { SupplierRecord } from '@/lib/inventory';
import { PageHeader, ErrorPanel } from '@/components/ui';
import { SuppliersClient } from '@/components/SuppliersClient';

export const dynamic = 'force-dynamic';

export default async function SuppliersPage() {
  const sb = await serverClient();
  const me = await currentUser(sb);
  if (!me) {
    return <ErrorPanel message="Sign in to view authorized store suppliers." />;
  }

  const { data: suppliers } = await sb.from('suppliers').select('*').order('name', { ascending: true }).limit(200);
  const canManage = me.role === 'admin' || me.role === 'manager';

  return (
    <>
      <PageHeader
        eyebrow="Inventory & Supply"
        title="Supplier Management"
        description="Manage authorized distributors, contact details, supported product categories, and batch supplier assignments."
      />
      <SuppliersClient initialSuppliers={(suppliers ?? []) as SupplierRecord[]} canManage={canManage} />
    </>
  );
}
