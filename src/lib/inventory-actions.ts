import type { SupabaseClient } from '@supabase/supabase-js';
import type { CurrentUser } from './permissions';
import {
  evaluateBatchExpiryTier,
  InventoryActionSchema,
  RegisterBatchSchema,
  runInventoryExpiryMonitor,
  SupplierEditSchema,
} from './inventory';

export interface InventoryOpResult<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

function canAccessStore(user: CurrentUser, companyId: string, storeId: string): boolean {
  if (!user.company_id || user.company_id !== companyId) return false;
  if (user.role === 'admin') return true;
  if (user.store_id) return user.store_id === storeId;
  return true;
}

export async function registerInventoryBatchOp(
  admin: SupabaseClient,
  user: CurrentUser,
  input: unknown,
): Promise<InventoryOpResult> {
  if (!user.company_id) return { ok: false, status: 403, error: 'Company assignment required.' };
  if (!['admin', 'manager', 'store_ops'].includes(user.role)) {
    return { ok: false, status: 403, error: 'Not permitted to register inventory stock.' };
  }
  const parsed = RegisterBatchSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  const d = parsed.data;
  if (!canAccessStore(user, user.company_id, d.storeId)) {
    return { ok: false, status: 403, error: 'Selected store is outside your authorized scope.' };
  }

  const [{ data: storeRow }, { data: supRow }] = await Promise.all([
    admin.from('stores').select('id,company_id,store_name').eq('id', d.storeId).maybeSingle(),
    admin.from('suppliers').select('id,company_id,name').eq('id', d.supplierId).maybeSingle(),
  ]);

  if (!storeRow || (storeRow as any).company_id !== user.company_id) {
    return { ok: false, status: 403, error: 'Store not found in your company.' };
  }
  if (!supRow || (supRow as any).company_id !== user.company_id) {
    return { ok: false, status: 403, error: 'Supplier not found in your company.' };
  }

  const ev = evaluateBatchExpiryTier({
    expiryDate: d.expiryDate,
    alertThresholdDays: d.alertThresholdDays,
    urgentThresholdDays: d.urgentThresholdDays,
  });

  const avail = d.availableQuantity ?? d.quantityReceived;
  const { data: created, error: insErr } = await admin
    .from('inventory_batches')
    .insert({
      company_id: user.company_id,
      store_id: d.storeId,
      supplier_id: d.supplierId,
      product_name: d.productName,
      product_category: d.productCategory,
      sku: d.sku.toUpperCase(),
      batch_number: d.batchNumber.toUpperCase(),
      quantity_received: d.quantityReceived,
      available_quantity: avail,
      unit: d.unit,
      manufacturing_date: d.manufacturingDate ?? null,
      expiry_date: d.expiryDate,
      received_date: d.receivedDate ?? new Date().toISOString().slice(0, 10),
      stock_status: ev.stockStatus,
      sale_blocked: ev.saleBlocked,
      alert_threshold_days: d.alertThresholdDays,
      urgent_threshold_days: d.urgentThresholdDays,
      alert_status: ev.level,
      is_demo: false,
      created_by: user.id,
      updated_by: user.id,
    })
    .select('id,batch_number,sku,expiry_date,stock_status,alert_status')
    .single();

  if (insErr || !created) {
    const dup = /unique|duplicate/i.test(insErr?.message ?? '');
    return {
      ok: false,
      status: dup ? 409 : 400,
      error: dup
        ? `Batch ${d.batchNumber} for SKU ${d.sku} already exists at this store.`
        : insErr?.message ?? 'Could not register batch.',
    };
  }

  await admin.from('inventory_audit_log').insert({
    company_id: user.company_id,
    store_id: d.storeId,
    batch_id: (created as any).id,
    supplier_id: d.supplierId,
    action_type: 'batch_registered',
    actor_id: user.id,
    note: `Registered ${d.productName} (${d.batchNumber}), qty ${d.quantityReceived} ${d.unit}, expires ${d.expiryDate}`,
    metadata: { sku: d.sku.toUpperCase(), batchNumber: d.batchNumber.toUpperCase() },
  });

  await runInventoryExpiryMonitor(admin, {
    companyId: user.company_id,
    storeId: d.storeId,
    externalDeliveryConfigured: false,
  });

  return { ok: true, status: 201, data: created };
}

export async function executeInventoryBatchActionOp(
  admin: SupabaseClient,
  user: CurrentUser,
  input: unknown,
): Promise<InventoryOpResult> {
  if (!user.company_id) return { ok: false, status: 403, error: 'Company assignment required.' };
  const parsed = InventoryActionSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  const act = parsed.data;

  const { data: batchRow, error: bErr } = await admin
    .from('inventory_batches')
    .select('*')
    .eq('id', act.batchId)
    .maybeSingle();

  if (bErr || !batchRow) {
    return { ok: false, status: 404, error: 'Inventory batch not found.' };
  }
  const [{ data: storeRow }, { data: supRow }] = await Promise.all([
    admin.from('stores').select('id,store_name').eq('id', batchRow.store_id).maybeSingle(),
    admin.from('suppliers').select('id,name,email').eq('id', batchRow.supplier_id).maybeSingle(),
  ]);
  const batch = {
    ...(batchRow as any),
    stores: storeRow ?? null,
    suppliers: supRow ?? null,
  };
  if (!canAccessStore(user, batch.company_id, batch.store_id)) {
    return { ok: false, status: 403, error: 'Not authorized for this store batch.' };
  }

  // Only managers/admins may resolve alerts, request supplier actions, change supplier, or remove stock
  if (act.action !== 'update_quantity' && !['admin', 'manager'].includes(user.role)) {
    return { ok: false, status: 403, error: 'Store Manager or Company Admin permission required for this action.' };
  }

  const nowIso = new Date().toISOString();
  const patch: Record<string, unknown> = { updated_by: user.id, updated_at: nowIso };
  let auditAction = 'stock_reviewed';
  let note = act.note;

  if (act.action === 'review') {
    patch.reviewed_at = nowIso;
    patch.reviewed_by = user.id;
    auditAction = 'stock_reviewed';
    note = note || `Stock reviewed for batch ${batch.batch_number}`;
  } else if (act.action === 'request_replenishment') {
    patch.stock_status = batch.stock_status === 'expired' ? 'expired' : 'replenishment_requested';
    auditAction = 'replenishment_requested';
    note = note || `Replenishment requested from ${batch.suppliers?.name ?? 'supplier'}`;
    await admin.from('inventory_notifications').upsert(
      {
        company_id: batch.company_id,
        store_id: batch.store_id,
        batch_id: batch.id,
        supplier_id: batch.supplier_id,
        recipient_type: 'supplier',
        recipient_user_id: null,
        recipient_label: `${batch.suppliers?.name ?? 'Supplier'} (${batch.suppliers?.email ?? 'contact'})`,
        alert_level: 'replenishment_requested',
        title: `Replenishment requested: ${batch.product_name} (${batch.batch_number})`,
        body: `Store ${batch.stores?.store_name ?? ''} requested replenishment review for ${batch.product_name} batch ${batch.batch_number}. ${act.note || ''}`.trim(),
        delivery_mode: batch.is_demo ? 'demo_notification' : 'delivery_not_configured',
        delivery_note: batch.is_demo ? 'Demo notification' : 'Delivery not configured — logged in supplier feed',
        dedupe_key: `inv:${batch.id}:replenish:${nowIso.slice(0, 13)}`,
        is_demo: Boolean(batch.is_demo),
      },
      { onConflict: 'dedupe_key', ignoreDuplicates: true },
    );
  } else if (act.action === 'request_replacement') {
    patch.stock_status = batch.stock_status === 'expired' ? 'expired' : 'replenishment_requested';
    auditAction = 'replacement_requested';
    note = note || `Replacement review requested from ${batch.suppliers?.name ?? 'supplier'}`;
    await admin.from('inventory_notifications').upsert(
      {
        company_id: batch.company_id,
        store_id: batch.store_id,
        batch_id: batch.id,
        supplier_id: batch.supplier_id,
        recipient_type: 'supplier',
        recipient_user_id: null,
        recipient_label: `${batch.suppliers?.name ?? 'Supplier'} (${batch.suppliers?.email ?? 'contact'})`,
        alert_level: 'replacement_requested',
        title: `Replacement review requested: ${batch.product_name} (${batch.batch_number})`,
        body: `Replacement/replenishment required — please review batch ${batch.batch_number} at ${batch.stores?.store_name ?? 'store'}. ${act.note || ''}`.trim(),
        delivery_mode: batch.is_demo ? 'demo_notification' : 'delivery_not_configured',
        delivery_note: batch.is_demo ? 'Demo notification' : 'Delivery not configured — logged in supplier feed',
        dedupe_key: `inv:${batch.id}:replace:${nowIso.slice(0, 13)}`,
        is_demo: Boolean(batch.is_demo),
      },
      { onConflict: 'dedupe_key', ignoreDuplicates: true },
    );
  } else if (act.action === 'record_removal') {
    patch.stock_status = 'removed';
    patch.sale_blocked = true;
    patch.available_quantity = 0;
    patch.alert_status = 'resolved';
    patch.alert_resolved_at = nowIso;
    patch.alert_resolved_by = user.id;
    auditAction = 'stock_removed';
    note = note || `Removed expired/quarantined batch ${batch.batch_number}`;
  } else if (act.action === 'update_quantity') {
    patch.available_quantity = act.availableQuantity;
    auditAction = 'quantity_updated';
    note = note || `Updated available quantity to ${act.availableQuantity} ${batch.unit}`;
  } else if (act.action === 'change_supplier') {
    const { data: nextSup } = await admin
      .from('suppliers')
      .select('id,company_id,name')
      .eq('id', act.supplierId)
      .maybeSingle();
    if (!nextSup || (nextSup as any).company_id !== batch.company_id) {
      return { ok: false, status: 403, error: 'Target supplier is outside your company.' };
    }
    patch.supplier_id = act.supplierId;
    auditAction = 'supplier_changed';
    note = note || `Changed supplier to ${(nextSup as any).name}`;
  } else if (act.action === 'resolve_alert') {
    patch.alert_status = 'resolved';
    patch.alert_resolved_at = nowIso;
    patch.alert_resolved_by = user.id;
    auditAction = 'alert_resolved';
    note = note || `Resolved expiry alert for batch ${batch.batch_number}`;
    await admin
      .from('inventory_notifications')
      .update({ acknowledged_at: nowIso, acknowledged_by: user.id })
      .eq('batch_id', batch.id)
      .is('acknowledged_at', null);
  }

  const { data: updated, error: upErr } = await admin
    .from('inventory_batches')
    .update(patch)
    .eq('id', batch.id)
    .select('*')
    .single();

  if (upErr || !updated) {
    return { ok: false, status: 400, error: upErr?.message ?? 'Failed to update inventory batch.' };
  }

  await admin.from('inventory_audit_log').insert({
    company_id: batch.company_id,
    store_id: batch.store_id,
    batch_id: batch.id,
    supplier_id: (updated as any).supplier_id,
    action_type: auditAction,
    actor_id: user.id,
    note,
    metadata: { action: act.action },
  });

  return { ok: true, status: 200, data: updated };
}

export async function upsertSupplierOp(
  admin: SupabaseClient,
  user: CurrentUser,
  input: unknown,
): Promise<InventoryOpResult> {
  if (!user.company_id) return { ok: false, status: 403, error: 'Company assignment required.' };
  if (!['admin', 'manager'].includes(user.role)) {
    return { ok: false, status: 403, error: 'Only Company Admins or Store Managers may edit suppliers.' };
  }

  const parsed = SupplierEditSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, status: 400, error: parsed.error.issues.map((i) => i.message).join('; ') };
  }
  const d = parsed.data;

  if (d.storeId && !canAccessStore(user, user.company_id, d.storeId)) {
    return { ok: false, status: 403, error: 'Selected store is outside your authorized scope.' };
  }

  if (d.id) {
    const { data: existing } = await admin
      .from('suppliers')
      .select('id,company_id,store_id')
      .eq('id', d.id)
      .maybeSingle();
    if (!existing || (existing as any).company_id !== user.company_id) {
      return { ok: false, status: 404, error: 'Supplier not found in your company.' };
    }
    if ((existing as any).store_id && !canAccessStore(user, user.company_id, (existing as any).store_id)) {
      return { ok: false, status: 403, error: 'You cannot edit another store supplier.' };
    }

    const { data: updated, error: upErr } = await admin
      .from('suppliers')
      .update({
        name: d.name,
        contact_person: d.contactPerson,
        email: d.email,
        phone: d.phone,
        address: d.address,
        supported_categories: d.supportedCategories,
        store_id: d.storeId !== undefined ? d.storeId : (existing as any).store_id,
        updated_by: user.id,
        updated_at: new Date().toISOString(),
      })
      .eq('id', d.id)
      .select('*')
      .single();

    if (upErr || !updated) {
      return { ok: false, status: 400, error: upErr?.message ?? 'Could not save supplier changes.' };
    }

    await admin.from('inventory_audit_log').insert({
      company_id: user.company_id,
      store_id: (updated as any).store_id ?? null,
      supplier_id: (updated as any).id,
      action_type: 'supplier_edited',
      actor_id: user.id,
      note: `Updated supplier ${d.name} (${d.contactPerson}, ${d.email})`,
    });

    return { ok: true, status: 200, data: updated };
  }

  const targetStoreId = d.storeId ?? (user.role === 'manager' && user.store_id ? user.store_id : null);
  const { data: created, error: insErr } = await admin
    .from('suppliers')
    .insert({
      company_id: user.company_id,
      store_id: targetStoreId,
      name: d.name,
      contact_person: d.contactPerson,
      email: d.email,
      phone: d.phone,
      address: d.address,
      supported_categories: d.supportedCategories,
      is_demo: false,
      created_by: user.id,
      updated_by: user.id,
    })
    .select('*')
    .single();

  if (insErr || !created) {
    return { ok: false, status: 400, error: insErr?.message ?? 'Could not create supplier.' };
  }

  await admin.from('inventory_audit_log').insert({
    company_id: user.company_id,
    store_id: targetStoreId,
    supplier_id: (created as any).id,
    action_type: 'supplier_created',
    actor_id: user.id,
    note: `Created supplier ${d.name}`,
  });

  return { ok: true, status: 201, data: created };
}
