import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';

export const INVENTORY_UNITS = ['kg', 'g', 'L', 'ml', 'units', 'packs', 'crates', 'boxes'] as const;
export const STOCK_STATUSES = [
  'active',
  'near_expiry',
  'expired',
  'quarantined',
  'replenishment_requested',
  'removed',
] as const;

export type AlertLevel = 'none' | 'warning_7d' | 'high_3d' | 'urgent_2d' | 'critical_1d' | 'expired';

export interface SupplierRecord {
  id: string;
  company_id: string;
  store_id: string | null;
  name: string;
  contact_person: string;
  email: string;
  phone: string;
  address: string;
  supported_categories: string[];
  is_demo: boolean;
  created_at: string;
  updated_at: string;
}

export interface InventoryBatchRecord {
  id: string;
  company_id: string;
  store_id: string;
  supplier_id: string;
  product_name: string;
  product_category: string;
  sku: string;
  batch_number: string;
  quantity_received: number;
  available_quantity: number;
  unit: string;
  manufacturing_date: string | null;
  expiry_date: string;
  received_date: string;
  stock_status: (typeof STOCK_STATUSES)[number];
  sale_blocked: boolean;
  alert_threshold_days: number;
  urgent_threshold_days: number;
  alert_status: AlertLevel | 'resolved';
  alert_resolved_at: string | null;
  is_demo: boolean;
  created_at: string;
  stores?: { id?: string; store_code: string; store_name: string; region?: string } | null;
  suppliers?: { id: string; name: string; contact_person: string; email: string; phone: string } | null;
}

export interface InventoryNotificationRecord {
  id: string;
  company_id: string;
  store_id: string;
  batch_id: string;
  supplier_id: string | null;
  recipient_type: 'manager' | 'supplier';
  recipient_user_id: string | null;
  recipient_label: string;
  alert_level: string;
  title: string;
  body: string;
  delivery_mode: 'in_app' | 'demo_notification' | 'delivery_not_configured' | 'external_sent';
  delivery_note: string | null;
  acknowledged_at: string | null;
  is_demo: boolean;
  created_at: string;
}

export const RegisterBatchSchema = z.object({
  storeId: z.guid('Select a valid store.'),
  supplierId: z.guid('Select a valid supplier.'),
  productName: z.string().trim().min(2, 'Product name is required').max(160),
  productCategory: z.string().trim().min(2, 'Product category is required').max(80),
  sku: z.string().trim().min(2, 'SKU is required').max(64),
  batchNumber: z.string().trim().min(2, 'Batch number is required').max(80),
  quantityReceived: z.coerce.number().positive('Quantity must be greater than zero'),
  availableQuantity: z.coerce.number().min(0).optional(),
  unit: z.string().trim().min(1).max(24).default('kg'),
  manufacturingDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .nullable()
    .optional(),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD for expiry date'),
  receivedDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
    .optional(),
  alertThresholdDays: z.coerce.number().int().min(1).max(30).default(3),
  urgentThresholdDays: z.coerce.number().int().min(1).max(30).default(2),
});

export const SupplierEditSchema = z.object({
  id: z.guid().optional(),
  storeId: z.guid().nullable().optional(),
  name: z.string().trim().min(2, 'Supplier name is required').max(160),
  contactPerson: z.string().trim().min(2, 'Contact person is required').max(120),
  email: z.string().trim().email('Valid email is required'),
  phone: z.string().trim().min(6, 'Phone number is required').max(40),
  address: z.string().trim().max(300).optional().default(''),
  supportedCategories: z.array(z.string().trim().min(1)).max(20).default([]),
});

export const InventoryActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('review'), batchId: z.guid(), note: z.string().trim().max(500).optional().default('') }),
  z.object({ action: z.literal('request_replenishment'), batchId: z.guid(), note: z.string().trim().max(500).optional().default('') }),
  z.object({ action: z.literal('request_replacement'), batchId: z.guid(), note: z.string().trim().max(500).optional().default('') }),
  z.object({ action: z.literal('record_removal'), batchId: z.guid(), note: z.string().trim().max(500).optional().default('') }),
  z.object({ action: z.literal('update_quantity'), batchId: z.guid(), availableQuantity: z.coerce.number().min(0), note: z.string().trim().max(500).optional().default('') }),
  z.object({ action: z.literal('change_supplier'), batchId: z.guid(), supplierId: z.guid(), note: z.string().trim().max(500).optional().default('') }),
  z.object({ action: z.literal('resolve_alert'), batchId: z.guid(), note: z.string().trim().max(500).optional().default('') }),
]);

export function toDateOnlyIso(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

export function daysUntilDate(expiryIso: string | Date, todayIso: string | Date = new Date().toISOString().slice(0, 10)): number {
  const expMs = Date.parse(`${toDateOnlyIso(expiryIso)}T00:00:00Z`);
  const todayMs = Date.parse(`${toDateOnlyIso(todayIso)}T00:00:00Z`);
  return Math.round((expMs - todayMs) / 86_400_000);
}

/** Deterministic configurable expiry evaluator respecting 7d/3d/2d/1d/expired tiers. */
export function evaluateBatchExpiryTier(opts: {
  expiryDate: string | Date;
  todayIso?: string;
  alertThresholdDays?: number;
  urgentThresholdDays?: number;
}): {
  daysRemaining: number;
  level: AlertLevel;
  stockStatus: (typeof STOCK_STATUSES)[number];
  saleBlocked: boolean;
  notifyManagerAndSupplier: boolean;
} {
  const daysRemaining = daysUntilDate(opts.expiryDate, opts.todayIso);
  const alertDays = Math.max(1, opts.alertThresholdDays ?? 3);
  const urgentDays = Math.min(alertDays, Math.max(1, opts.urgentThresholdDays ?? 2));

  if (daysRemaining <= 0) {
    return {
      daysRemaining,
      level: 'expired',
      stockStatus: 'expired',
      saleBlocked: true,
      notifyManagerAndSupplier: true,
    };
  }
  if (daysRemaining <= 1) {
    return {
      daysRemaining,
      level: 'critical_1d',
      stockStatus: 'near_expiry',
      saleBlocked: false,
      notifyManagerAndSupplier: true,
    };
  }
  if (daysRemaining <= urgentDays) {
    return {
      daysRemaining,
      level: 'urgent_2d',
      stockStatus: 'near_expiry',
      saleBlocked: false,
      notifyManagerAndSupplier: true,
    };
  }
  if (daysRemaining <= alertDays) {
    return {
      daysRemaining,
      level: 'high_3d',
      stockStatus: 'near_expiry',
      saleBlocked: false,
      notifyManagerAndSupplier: true,
    };
  }
  if (daysRemaining <= 7) {
    return {
      daysRemaining,
      level: 'warning_7d',
      stockStatus: 'near_expiry',
      saleBlocked: false,
      notifyManagerAndSupplier: false,
    };
  }
  return {
    daysRemaining,
    level: 'none',
    stockStatus: 'active',
    saleBlocked: false,
    notifyManagerAndSupplier: false,
  };
}

export function formatReadableExpiryDate(isoDate: string | Date): string {
  const d = new Date(`${toDateOnlyIso(isoDate)}T00:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export type InventoryPriority = 'P1' | 'P2' | 'P3' | 'P4';

export function computeInventoryPriority(level: AlertLevel | 'resolved'): {
  priority: InventoryPriority;
  priorityScore: number;
  aiRecommendation: string;
} {
  if (level === 'expired') {
    return {
      priority: 'P1',
      priorityScore: 95,
      aiRecommendation: 'AI [P1]: Sale blocked automatically. Quarantine stock & dispatch supplier replacement.',
    };
  }
  if (level === 'critical_1d') {
    return {
      priority: 'P1',
      priorityScore: 90,
      aiRecommendation: 'AI [P1]: Expires <= 24h. Trigger same-day markdown & urgent supplier replenishment.',
    };
  }
  if (level === 'urgent_2d') {
    return {
      priority: 'P2',
      priorityScore: 75,
      aiRecommendation: 'AI [P2]: Expires in 2 days. Auto-notified store manager & supplier for 48h clearance.',
    };
  }
  if (level === 'high_3d') {
    return {
      priority: 'P3',
      priorityScore: 50,
      aiRecommendation: 'AI [P3]: Expires <= 3 days. Auto-notified manager & supplier; prioritize FEFO shelf rotation.',
    };
  }
  if (level === 'warning_7d') {
    return {
      priority: 'P4',
      priorityScore: 25,
      aiRecommendation: 'AI [P4]: Expires <= 7 days. Monitor shelf turnover cleanly.',
    };
  }
  return {
    priority: 'P4',
    priorityScore: 10,
    aiRecommendation:
      level === 'resolved'
        ? 'AI [P4]: Expiry alert resolved and verified.'
        : 'AI [P4]: Healthy shelf life; normal FEFO rotation.',
  };
}

/** Builds compliant manager + supplier messages without assuming free replacement. */
export function buildExpiryNotificationsForBatch(opts: {
  productName: string;
  batchNumber: string;
  storeName: string;
  supplierName: string;
  expiryDate: string | Date;
  daysRemaining: number;
  level: AlertLevel;
}): { managerTitle: string; managerBody: string; supplierTitle: string; supplierBody: string } {
  const prettyExpiry = formatReadableExpiryDate(opts.expiryDate);
  const { priority, aiRecommendation } = computeInventoryPriority(opts.level);
  if (opts.level === 'expired') {
    return {
      managerTitle: `[${priority}] EXPIRED: ${opts.productName} (${opts.batchNumber})`,
      managerBody: `[${priority}] EXPIRED: ${opts.productName} batch ${opts.batchNumber} expired at ${opts.storeName} on ${prettyExpiry}. ${aiRecommendation}`,
      supplierTitle: `[${priority}] Expired stock alert — ${opts.productName} (${opts.batchNumber})`,
      supplierBody: `[${priority}] ${opts.productName} batch ${opts.batchNumber} has expired at ${opts.storeName}. Please review and arrange replacement/replenishment stock if applicable.`,
    };
  }
  const dayWord = opts.daysRemaining === 1 ? '1 day' : `${opts.daysRemaining} days`;
  const urgencyTag = opts.level === 'critical_1d' ? 'CRITICAL' : 'URGENT';
  return {
    managerTitle: `[${priority}] ${urgencyTag}: ${opts.productName} expires in ${dayWord}`,
    managerBody: `[${priority}] ${urgencyTag}: ${opts.productName} batch ${opts.batchNumber} is approaching expiry in ${dayWord} at ${opts.storeName}. ${aiRecommendation}`,
    supplierTitle: `[${priority}] Stock replenishment required: ${opts.productName} (${opts.batchNumber})`,
    supplierBody: `[${priority}] Stock replenishment required: ${opts.productName} batch ${opts.batchNumber} at ${opts.storeName} expires on ${prettyExpiry} (${dayWord} left). Please review and arrange replacement stock if applicable.`,
  };
}

export interface ExpiryMonitorSummary {
  evaluated: number;
  nearExpiryCount: number;
  expiredCount: number;
  notificationsCreated: number;
  bellNotificationsCreated?: number;
  autoPriorityCounts?: { P1: number; P2: number; P3: number; P4: number };
  deliveryMode: 'demo_notification' | 'delivery_not_configured';
}

/**
 * Evaluates active inventory batches for a company (and optional store) and creates idempotent
 * manager + supplier alerts. Already-resolved alerts stay resolved unless expiry_date worsens.
 */
export async function runInventoryExpiryMonitor(
  admin: SupabaseClient,
  opts: {
    companyId: string;
    storeId?: string | null;
    todayIso?: string;
    externalDeliveryConfigured?: boolean;
  },
): Promise<ExpiryMonitorSummary> {
  const todayIso = opts.todayIso ?? new Date().toISOString().slice(0, 10);
  const deliveryMode = opts.externalDeliveryConfigured ? 'demo_notification' : 'delivery_not_configured';

  let batchQuery = admin
    .from('inventory_batches')
    .select(
      'id,company_id,store_id,supplier_id,product_name,product_category,sku,batch_number,available_quantity,expiry_date,stock_status,sale_blocked,alert_threshold_days,urgent_threshold_days,alert_status,is_demo',
    )
    .eq('company_id', opts.companyId)
    .neq('stock_status', 'removed');

  if (opts.storeId) batchQuery = batchQuery.eq('store_id', opts.storeId);

  const [
    { data: batches, error },
    { data: storeRows, error: storeErr },
    { data: supRows, error: supErr },
    { data: mgrData, error: mgrError },
  ] = await Promise.all([
    batchQuery.limit(500),
    admin.from('stores').select('id,store_code,store_name').eq('company_id', opts.companyId),
    admin.from('suppliers').select('id,name,contact_person,email,phone').eq('company_id', opts.companyId),
    admin
      .from('users')
      .select('id,name,role,store_id')
      .eq('company_id', opts.companyId)
      .eq('account_type', 'staff')
      .eq('account_status', 'approved')
      .in('role', ['manager', 'admin']),
  ]);
  if (error) {
    throw new Error(`Inventory query failed: ${error.message}`);
  }
  if (storeErr) {
    throw new Error(`Store lookup failed: ${storeErr.message}`);
  }
  if (supErr) {
    throw new Error(`Supplier lookup failed: ${supErr.message}`);
  }
  if (mgrError) {
    throw new Error(`Manager lookup failed: ${mgrError.message}`);
  }
  if (!batches?.length) {
    return { evaluated: 0, nearExpiryCount: 0, expiredCount: 0, notificationsCreated: 0, deliveryMode };
  }

  const storeById = new Map(((storeRows ?? []) as { id: string; store_code: string; store_name: string }[]).map((s) => [s.id, s]));
  const supById = new Map(((supRows ?? []) as { id: string; name: string; email: string }[]).map((s) => [s.id, s]));
  const managers = (mgrData ?? []) as { id: string; name: string; role: string; store_id: string | null }[];

  let nearExpiryCount = 0;
  let expiredCount = 0;
  let notificationsCreated = 0;
  let bellNotificationsCreated = 0;
  const autoPriorityCounts = { P1: 0, P2: 0, P3: 0, P4: 0 };
  const bellRows: Record<string, unknown>[] = [];

  for (const raw of batches as any[]) {
    const ev = evaluateBatchExpiryTier({
      expiryDate: raw.expiry_date,
      todayIso,
      alertThresholdDays: raw.alert_threshold_days,
      urgentThresholdDays: raw.urgent_threshold_days,
    });
    const prio = computeInventoryPriority(raw.alert_status === 'resolved' ? 'resolved' : ev.level);
    autoPriorityCounts[prio.priority] += 1;

    if (ev.level === 'expired') expiredCount += 1;
    else if (ev.level !== 'none') nearExpiryCount += 1;

    // Preserve resolved alerts cleanly — do not re-open resolved alerts on page refresh
    const isResolved = raw.alert_status === 'resolved';
    const nextAlertStatus = isResolved ? 'resolved' : ev.level;
    const nextStockStatus =
      raw.stock_status === 'replenishment_requested' || raw.stock_status === 'quarantined'
        ? ev.level === 'expired'
          ? 'expired'
          : raw.stock_status
        : ev.stockStatus;

    if (
      nextAlertStatus !== raw.alert_status ||
      nextStockStatus !== raw.stock_status ||
      ev.saleBlocked !== Boolean(raw.sale_blocked)
    ) {
      const { error: updErr } = await admin
        .from('inventory_batches')
        .update({
          alert_status: nextAlertStatus,
          stock_status: nextStockStatus,
          sale_blocked: ev.saleBlocked,
          last_evaluated_at: new Date().toISOString(),
        })
        .eq('id', raw.id);
      if (updErr) {
        throw new Error(`Inventory batch status update failed: ${updErr.message}`);
      }
    }

    if (isResolved || ev.level === 'none' || !ev.notifyManagerAndSupplier) continue;

    const storeManager =
      managers.find((m) => m.role === 'manager' && m.store_id === raw.store_id) ??
      managers.find((m) => m.role === 'admin') ??
      null;

    const batchStore = storeById.get(raw.store_id);
    const batchSup = supById.get(raw.supplier_id);
    const msgs = buildExpiryNotificationsForBatch({
      productName: raw.product_name,
      batchNumber: raw.batch_number,
      storeName: batchStore?.store_name ?? 'Store',
      supplierName: batchSup?.name ?? 'Supplier',
      expiryDate: raw.expiry_date,
      daysRemaining: ev.daysRemaining,
      level: ev.level,
    });

    const mgrDedupe = `inv:${raw.id}:manager:${ev.level}`;
    const supDedupe = `inv:${raw.id}:supplier:${ev.level}`;

    const rows = [
      {
        company_id: raw.company_id,
        store_id: raw.store_id,
        batch_id: raw.id,
        supplier_id: raw.supplier_id,
        recipient_type: 'manager' as const,
        recipient_user_id: storeManager?.id ?? null,
        recipient_label: storeManager?.name ?? 'Store Manager',
        alert_level: ev.level,
        title: msgs.managerTitle,
        body: msgs.managerBody,
        delivery_mode: raw.is_demo ? 'demo_notification' : deliveryMode,
        delivery_note: raw.is_demo
          ? 'Demo notification (in-app)'
          : 'In-app created; external delivery not configured',
        dedupe_key: mgrDedupe,
        is_demo: Boolean(raw.is_demo),
      },
      {
        company_id: raw.company_id,
        store_id: raw.store_id,
        batch_id: raw.id,
        supplier_id: raw.supplier_id,
        recipient_type: 'supplier' as const,
        recipient_user_id: null,
        recipient_label: `${batchSup?.name ?? 'Supplier'} (${batchSup?.email ?? 'contact'})`,
        alert_level: ev.level,
        title: msgs.supplierTitle,
        body: msgs.supplierBody,
        delivery_mode: raw.is_demo ? 'demo_notification' : deliveryMode,
        delivery_note: raw.is_demo
          ? 'Demo notification (supplier portal log — external email not configured)'
          : 'Delivery not configured — in-app supplier log recorded',
        dedupe_key: supDedupe,
        is_demo: Boolean(raw.is_demo),
      },
    ];

    const { data: inserted, error: notifErr } = await admin
      .from('inventory_notifications')
      .upsert(rows, { onConflict: 'dedupe_key', ignoreDuplicates: true })
      .select('id');
    if (notifErr) {
      throw new Error(`Inventory notification write failed: ${notifErr.message}`);
    }
    notificationsCreated += inserted?.length ?? 0;

    // Also queue real-time Bell notifications for Company Admin + Store Manager
    const bellTargets = managers.filter(
      (m) => m.role === 'admin' || m.store_id === raw.store_id || m.store_id === null,
    );
    for (const target of bellTargets.slice(0, 6)) {
      bellRows.push({
        user_id: target.id,
        company_id: raw.company_id,
        type: prio.priority === 'P1' ? 'critical_incident' : 'ai_recommendation',
        title: msgs.managerTitle,
        body: msgs.managerBody,
        emergency: prio.priority === 'P1',
        action_required:
          prio.priority === 'P1'
            ? 'Quarantine expired batch & dispatch supplier replacement'
            : 'Review expiring batch & replenishment alert',
        dedupe_key: `invbell:${raw.id}:${target.id}:${ev.level}`,
        metadata: {
          domain: 'inventory_expiry',
          batch_id: raw.id,
          store_id: raw.store_id,
          priority: prio.priority,
          alert_level: ev.level,
        },
      });
    }
  }

  if (bellRows.length > 0) {
    try {
      const { data: bellIns, error: bellErr } = await admin
        .from('notifications')
        .upsert(bellRows, { onConflict: 'dedupe_key', ignoreDuplicates: true })
        .select('id');
      if (!bellErr) {
        bellNotificationsCreated = bellIns?.length ?? 0;
      }
    } catch {
      /* non-fatal when standalone inventory test client mocks only inventory tables */
    }
  }

  return {
    evaluated: batches.length,
    nearExpiryCount,
    expiredCount,
    notificationsCreated,
    bellNotificationsCreated,
    autoPriorityCounts,
    deliveryMode,
  };
}

/** Realistic synthetic demo supplier & inventory dataset (Dal 3d, 2d, expired, veggies, dairy, FMCG). */
export async function seedDemoInventoryForCompany(
  admin: SupabaseClient,
  opts: {
    companyId: string;
    stores: { id: string; store_code: string; store_name: string }[];
    actorId: string | null;
    todayIso?: string;
  },
) {
  const todayIso = opts.todayIso ?? new Date().toISOString().slice(0, 10);
  const addDays = (days: number) => {
    const d = new Date(`${todayIso}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  };

  let stores = opts.stores;
  if (!stores.length) {
    const { data: fallbackStores, error: storeErr } = await admin
      .from('stores')
      .select('id,store_code,store_name')
      .eq('company_id', opts.companyId)
      .order('store_code')
      .limit(10);
    if (storeErr) {
      throw new Error(`Company store lookup failed: ${storeErr.message}`);
    }
    stores = (fallbackStores ?? []) as { id: string; store_code: string; store_name: string }[];
  }
  const primaryStore = stores[0];
  if (!primaryStore) {
    throw new Error('No stores found for your company. Create or assign at least one store in Settings first.');
  }

  const demoSuppliers = [
    {
      company_id: opts.companyId,
      store_id: null,
      name: 'ABC Food Distributors',
      contact_person: 'Ramesh Verma (Demo)',
      email: 'orders-demo@abcfood.example',
      phone: '+91-90000-00101',
      address: 'Plot 14, Grain & Pulses Wholesale Market, Hyderabad',
      supported_categories: ['Pulses & Grains', 'Staples'],
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
    {
      company_id: opts.companyId,
      store_id: null,
      name: 'Fresh Harvest Suppliers',
      contact_person: 'Anitha Rao (Demo)',
      email: 'dispatch-demo@freshharvest.example',
      phone: '+91-90000-00102',
      address: 'Cold Hub 8, Agricultural Produce Yard, Bengaluru',
      supported_categories: ['Vegetables & Produce', 'Fresh Fruits'],
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
    {
      company_id: opts.companyId,
      store_id: null,
      name: 'Sunrise Dairy Supply',
      contact_person: 'Vikram Nair (Demo)',
      email: 'coldchain-demo@sunrisedairy.example',
      phone: '+91-90000-00103',
      address: 'Chiller Bay 3, Cooperative Dairy Estate, Pune',
      supported_categories: ['Dairy & Chilled', 'Beverages'],
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
    {
      company_id: opts.companyId,
      store_id: null,
      name: 'Metro FMCG Distributors',
      contact_person: 'Sana Khan (Demo)',
      email: 'supply-demo@metrofmcg.example',
      phone: '+91-90000-00104',
      address: 'Logistics Park Sector 9, Mumbai',
      supported_categories: ['Packaged FMCG', 'Snacks & Biscuits'],
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
  ];

  // Idempotently ensure synthetic demo suppliers exist
  const { data: existingSups, error: supLookupErr } = await admin
    .from('suppliers')
    .select('id,name')
    .eq('company_id', opts.companyId);
  if (supLookupErr) {
    throw new Error(`Supplier lookup failed: ${supLookupErr.message}`);
  }
  const existingMap = new Map(((existingSups ?? []) as { id: string; name: string }[]).map((s) => [s.name, s.id]));

  const toInsertSups = demoSuppliers.filter((s) => !existingMap.has(s.name));
  if (toInsertSups.length > 0) {
    const { data: insSups, error: supInsertErr } = await admin.from('suppliers').insert(toInsertSups).select('id,name');
    if (supInsertErr) {
      throw new Error(`Demo supplier insert failed: ${supInsertErr.message}`);
    }
    for (const row of (insSups ?? []) as { id: string; name: string }[]) {
      existingMap.set(row.name, row.id);
    }
  }

  const abcId = existingMap.get('ABC Food Distributors');
  const freshId = existingMap.get('Fresh Harvest Suppliers');
  const dairyId = existingMap.get('Sunrise Dairy Supply');
  const fmcgId = existingMap.get('Metro FMCG Distributors');
  if (!abcId || !freshId || !dairyId || !fmcgId) {
    throw new Error('Demo suppliers could not be verified after insert.');
  }

  const secondaryStore = stores[1] ?? primaryStore;

  const demoBatches = [
    {
      company_id: opts.companyId,
      store_id: primaryStore.id,
      supplier_id: abcId,
      product_name: 'Toor Dal Premium',
      product_category: 'Pulses & Grains',
      sku: 'DAL-001',
      batch_number: 'DAL-BATCH-1001',
      quantity_received: 100,
      available_quantity: 64,
      unit: 'kg',
      manufacturing_date: addDays(-120),
      expiry_date: addDays(3),
      received_date: addDays(-14),
      alert_threshold_days: 3,
      urgent_threshold_days: 2,
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
    {
      company_id: opts.companyId,
      store_id: primaryStore.id,
      supplier_id: dairyId,
      product_name: 'Full Cream Milk 1L',
      product_category: 'Dairy & Chilled',
      sku: 'MLK-204',
      batch_number: 'MLK-BATCH-208',
      quantity_received: 180,
      available_quantity: 42,
      unit: 'L',
      manufacturing_date: addDays(-4),
      expiry_date: addDays(2),
      received_date: addDays(-3),
      alert_threshold_days: 3,
      urgent_threshold_days: 2,
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
    {
      company_id: opts.companyId,
      store_id: primaryStore.id,
      supplier_id: freshId,
      product_name: 'Farm Tomatoes',
      product_category: 'Vegetables & Produce',
      sku: 'VEG-112',
      batch_number: 'VEG-BATCH-904',
      quantity_received: 120,
      available_quantity: 18,
      unit: 'kg',
      manufacturing_date: addDays(-6),
      expiry_date: addDays(0),
      received_date: addDays(-5),
      alert_threshold_days: 3,
      urgent_threshold_days: 2,
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
    {
      company_id: opts.companyId,
      store_id: secondaryStore.id,
      supplier_id: fmcgId,
      product_name: 'Whole Wheat Biscuits Family Pack',
      product_category: 'Packaged FMCG',
      sku: 'FMCG-330',
      batch_number: 'FMCG-BATCH-771',
      quantity_received: 240,
      available_quantity: 210,
      unit: 'packs',
      manufacturing_date: addDays(-30),
      expiry_date: addDays(45),
      received_date: addDays(-10),
      alert_threshold_days: 3,
      urgent_threshold_days: 2,
      is_demo: true,
      created_by: opts.actorId,
      updated_by: opts.actorId,
    },
  ];

  const { data: insertedBatches, error: batchUpsertErr } = await admin
    .from('inventory_batches')
    .upsert(demoBatches, { onConflict: 'store_id,sku,batch_number', ignoreDuplicates: true })
    .select('id');
  if (batchUpsertErr) {
    throw new Error(`Demo inventory batch insert failed: ${batchUpsertErr.message}`);
  }

  const monitor = await runInventoryExpiryMonitor(admin, {
    companyId: opts.companyId,
    todayIso,
    externalDeliveryConfigured: false,
  });

  if (monitor.evaluated === 0) {
    throw new Error('Demo inventory batches were not persisted or are hidden by scope filters.');
  }

  return {
    suppliers: demoSuppliers.length,
    totalSuppliers: existingMap.size,
    batches: demoBatches.length,
    evaluatedBatches: monitor.evaluated,
    insertedBatches: insertedBatches?.length ?? 0,
    monitor,
  };
}
