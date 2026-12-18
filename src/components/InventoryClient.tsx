'use client';

import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  PackageCheck,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Truck,
} from 'lucide-react';
import type { InventoryBatchRecord, InventoryNotificationRecord, SupplierRecord } from '@/lib/inventory';
import type { StoreLite } from '@/lib/dashboard';
import { INVENTORY_UNITS, computeInventoryPriority } from '@/lib/inventory';

const PRIORITY_BADGE: Record<string, string> = {
  P1: 'border-coral/50 bg-coral/15 text-coraltext',
  P2: 'border-amber/50 bg-amber/15 text-ambertext',
  P3: 'border-cobalt/45 bg-cobalt/15 text-cobalttext',
  P4: 'border-line bg-elevated text-slate',
};

const ALERT_BADGE: Record<string, string> = {
  expired: 'border-coral/50 bg-coral/15 text-coraltext',
  critical_1d: 'border-coral/50 bg-coral/15 text-coraltext',
  urgent_2d: 'border-amber/50 bg-amber/15 text-ambertext',
  high_3d: 'border-amber/40 bg-amber/10 text-ambertext',
  warning_7d: 'border-cobalt/40 bg-cobalt/10 text-cobalttext',
  resolved: 'border-teal/40 bg-teal/15 text-teal',
  none: 'border-line bg-elevated/60 text-slate',
};

const ALERT_LABEL: Record<string, string> = {
  expired: 'Expired (Sale Blocked)',
  critical_1d: 'Critical · 1 day left',
  urgent_2d: 'Urgent · 2 days left',
  high_3d: 'High · <= 3 days left',
  warning_7d: 'Warning · <= 7 days',
  resolved: 'Resolved',
  none: 'Healthy Stock',
};

export function InventoryClient({
  initialBatches,
  initialNotifications,
  initialSuppliers,
  initialError = null,
  stores,
  canManage,
  userRole,
}: {
  initialBatches: InventoryBatchRecord[];
  initialNotifications: InventoryNotificationRecord[];
  initialSuppliers: SupplierRecord[];
  initialError?: string | null;
  stores: StoreLite[];
  canManage: boolean;
  userRole: string;
}) {
  const router = useRouter();
  const [batches, setBatches] = useState<InventoryBatchRecord[]>(initialBatches);
  const [notifications, setNotifications] = useState<InventoryNotificationRecord[]>(initialNotifications);
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>(initialSuppliers);
  const [showRegister, setShowRegister] = useState(false);
  const [filterAlert, setFilterAlert] = useState<string>('all');
  const [selectedBatch, setSelectedBatch] = useState<InventoryBatchRecord | null>(initialBatches[0] ?? null);
  const [qtyInput, setQtyInput] = useState('');
  const [nextSupplierId, setNextSupplierId] = useState('');
  const [actionNote, setActionNote] = useState('');
  const [statusMsg, setStatusMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(
    initialError ? { tone: 'err', text: `Inventory load failed: ${initialError}` } : null,
  );
  const [pending, start] = useTransition();

  // Registration state
  const [regStoreId, setRegStoreId] = useState(stores[0]?.id ?? '');
  const [regSupplierId, setRegSupplierId] = useState(initialSuppliers[0]?.id ?? '');
  const [regName, setRegName] = useState('');
  const [regCategory, setRegCategory] = useState('Pulses & Grains');
  const [regSku, setRegSku] = useState('');
  const [regBatchNo, setRegBatchNo] = useState('');
  const [regQty, setRegQty] = useState('100');
  const [regUnit, setRegUnit] = useState<string>('kg');
  const [regExpiry, setRegExpiry] = useState('');

  async function refreshInventory() {
    const res = await fetch('/api/inventory', { cache: 'no-store' });
    const j = await res.json();
    if (!res.ok || !j.ok) {
      setStatusMsg({ tone: 'err', text: j.error ?? 'Failed to refresh inventory records.' });
      return false;
    }
    const nextBatches = (j.batches ?? []) as InventoryBatchRecord[];
    const nextSuppliers = (j.suppliers ?? []) as SupplierRecord[];
    setBatches(nextBatches);
    setNotifications(j.notifications ?? []);
    if (nextSuppliers.length > 0) {
      setSuppliers(nextSuppliers);
      if (!regSupplierId) setRegSupplierId(nextSuppliers[0].id);
    }
    if (selectedBatch) {
      const refreshed = nextBatches.find((b) => b.id === selectedBatch.id);
      setSelectedBatch(refreshed ?? nextBatches[0] ?? null);
    } else if (nextBatches[0]) {
      setSelectedBatch(nextBatches[0]);
    }
    return true;
  }

  function runMonitor() {
    setStatusMsg(null);
    start(async () => {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'monitor' }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setStatusMsg({ tone: 'err', text: j.error ?? 'Could not run expiry monitor.' });
        return;
      }
      const ok = await refreshInventory();
      router.refresh();
      if (ok) {
        setStatusMsg({
          tone: 'ok',
          text: `Evaluated ${j.summary.evaluated} batch(es): ${j.summary.nearExpiryCount} near expiry, ${j.summary.expiredCount} expired, ${j.summary.notificationsCreated} new notification(s).`,
        });
      }
    });
  }

  function seedDemoData() {
    setStatusMsg(null);
    start(async () => {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'seed_demo' }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setStatusMsg({ tone: 'err', text: j.error ?? 'Could not load demo inventory data.' });
        return;
      }
      const nextBatches = (j.batches ?? []) as InventoryBatchRecord[];
      const nextNotifs = (j.notifications ?? []) as InventoryNotificationRecord[];
      const nextSups = (j.suppliers ?? []) as SupplierRecord[];
      if (nextBatches.length > 0 || nextSups.length > 0) {
        setBatches(nextBatches);
        setNotifications(nextNotifs);
        if (nextSups.length > 0) {
          setSuppliers(nextSups);
          if (!regSupplierId) setRegSupplierId(nextSups[0].id);
        }
        if (nextBatches[0]) setSelectedBatch(nextBatches[0]);
      } else {
        await refreshInventory();
      }
      router.refresh();
      setStatusMsg({
        tone: nextBatches.length > 0 ? 'ok' : 'err',
        text:
          nextBatches.length > 0
            ? `Loaded ${nextBatches.length} inventory batch(es) across ${nextSups.length || j.seeded?.suppliers || 0} supplier(s) with ${nextNotifs.length} alert notification(s).`
            : 'Demo seed finished but returned 0 readable batches. Verify migration 20261218000001_inventory_expiry_and_ai_ownership.sql and store assignment.',
      });
    });
  }

  function submitRegister(e: React.FormEvent) {
    e.preventDefault();
    setStatusMsg(null);
    start(async () => {
      const res = await fetch('/api/inventory', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          storeId: regStoreId,
          supplierId: regSupplierId,
          productName: regName,
          productCategory: regCategory,
          sku: regSku,
          batchNumber: regBatchNo,
          quantityReceived: Number(regQty),
          unit: regUnit,
          expiryDate: regExpiry,
        }),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setStatusMsg({ tone: 'err', text: j.error ?? 'Registration failed.' });
        return;
      }
      setShowRegister(false);
      setRegName('');
      setRegSku('');
      setRegBatchNo('');
      await refreshInventory();
      setStatusMsg({ tone: 'ok', text: `Registered batch ${j.batch.batch_number} cleanly.` });
    });
  }

  function dispatchAction(
    action:
      | 'review'
      | 'request_replenishment'
      | 'request_replacement'
      | 'record_removal'
      | 'update_quantity'
      | 'change_supplier'
      | 'resolve_alert',
  ) {
    if (!selectedBatch) return;
    setStatusMsg(null);
    start(async () => {
      const payload: Record<string, unknown> = {
        action,
        batchId: selectedBatch.id,
        note: actionNote,
      };
      if (action === 'update_quantity') payload.availableQuantity = Number(qtyInput || selectedBatch.available_quantity);
      if (action === 'change_supplier') payload.supplierId = nextSupplierId || selectedBatch.supplier_id;

      const res = await fetch('/api/inventory', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setStatusMsg({ tone: 'err', text: j.error ?? 'Inventory action failed.' });
        return;
      }
      setActionNote('');
      await refreshInventory();
      setStatusMsg({ tone: 'ok', text: `Updated batch ${selectedBatch.batch_number} (${action.replace(/_/g, ' ')}).` });
    });
  }

  const visibleBatches = batches.filter((b) => {
    if (filterAlert === 'expiring') return ['warning_7d', 'high_3d', 'urgent_2d', 'critical_1d'].includes(b.alert_status);
    if (filterAlert === 'expired') return b.alert_status === 'expired' || b.stock_status === 'expired';
    if (filterAlert === 'resolved') return b.alert_status === 'resolved';
    return true;
  });

  const expiringCount = batches.filter((b) => ['warning_7d', 'high_3d', 'urgent_2d', 'critical_1d'].includes(b.alert_status)).length;
  const expiredCount = batches.filter((b) => b.alert_status === 'expired' || b.stock_status === 'expired').length;
  const managerNotifCount = notifications.filter((n) => n.recipient_type === 'manager' && !n.acknowledged_at).length;
  const supplierNotifCount = notifications.filter((n) => n.recipient_type === 'supplier').length;

  return (
    <div className="space-y-5">
      <div className="rounded-card border border-line bg-elevated/60 px-4 py-2.5 text-[12.5px] text-slate">
        <strong className="text-ink">Separate Inventory Domain:</strong> Stock expiry batches, supplier records, and replenishment alerts are strictly isolated from Voice-of-Store customer feedback and incidents.
      </div>

      {statusMsg && (
        <div
          className={`rounded-card border px-4 py-3 text-[13px] font-medium ${
            statusMsg.tone === 'ok'
              ? 'border-teal/40 bg-teal/10 text-teal'
              : 'border-coral/40 bg-coral/10 text-coraltext'
          }`}
        >
          {statusMsg.text}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="panel border-t-2 border-t-amber p-4">
          <div className="eyebrow">Approaching Expiry</div>
          <div className="stat mt-1.5 text-ambertext">{expiringCount}</div>
        </div>
        <div className="panel border-t-2 border-t-coral p-4">
          <div className="eyebrow">Expired (Sale Blocked)</div>
          <div className="stat mt-1.5 text-coraltext">{expiredCount}</div>
        </div>
        <div className="panel border-t-2 border-t-cobalt p-4">
          <div className="eyebrow">Manager Alerts</div>
          <div className="stat mt-1.5 text-cobalttext">{managerNotifCount}</div>
        </div>
        <div className="panel border-t-2 border-t-teal p-4">
          <div className="eyebrow">Supplier Notices</div>
          <div className="stat mt-1.5 text-teal">{supplierNotifCount}</div>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ['all', `All Batches (${batches.length})`],
              ['expiring', `Near Expiry (${expiringCount})`],
              ['expired', `Expired (${expiredCount})`],
              ['resolved', 'Resolved'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilterAlert(k)}
              className={`rounded-full border px-3 py-1 text-[12px] font-semibold transition ${
                filterAlert === k ? 'border-cobalt bg-cobalt/15 text-cobalttext' : 'border-line bg-surface text-slate hover:text-ink'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Link href="/suppliers" className="btn-ghost inline-flex items-center gap-1.5 text-[12.5px]">
            <Truck className="h-4 w-4" aria-hidden />
            Supplier Management
          </Link>
          {['admin', 'manager', 'store_ops'].includes(userRole) && (
            <button
              type="button"
              onClick={() => setShowRegister((v) => !v)}
              className="btn-primary inline-flex items-center gap-1.5 text-[12.5px]"
            >
              <Plus className="h-4 w-4" aria-hidden />
              Register Stock Batch
            </button>
          )}
          {canManage && (
            <>
              <button
                type="button"
                onClick={runMonitor}
                disabled={pending}
                className="btn inline-flex items-center gap-1.5 text-[12.5px]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${pending ? 'animate-spin' : ''}`} aria-hidden />
                Run Expiry Monitor
              </button>
              <button
                type="button"
                onClick={seedDemoData}
                disabled={pending}
                className="btn-ghost inline-flex items-center gap-1.5 text-[12.5px]"
              >
                <Sparkles className="h-3.5 w-3.5" aria-hidden />
                Load Demo Stock
              </button>
            </>
          )}
        </div>
      </div>

      {showRegister && (
        <form onSubmit={submitRegister} className="panel space-y-3 p-5">
          <div className="text-[14px] font-bold text-ink">Register Store Inventory Batch</div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="block">
              <span className="eyebrow">Store</span>
              <select value={regStoreId} onChange={(e) => setRegStoreId(e.target.value)} className="field mt-1 w-full">
                {stores.map((s) => (
                  <option key={s.id ?? s.store_code} value={s.id ?? ''}>
                    {s.store_code} · {s.store_name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="eyebrow">Supplier</span>
              <select value={regSupplierId} onChange={(e) => setRegSupplierId(e.target.value)} className="field mt-1 w-full">
                {suppliers.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="eyebrow">Product Name</span>
              <input required value={regName} onChange={(e) => setRegName(e.target.value)} placeholder="Dal" className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Product Category</span>
              <input required value={regCategory} onChange={(e) => setRegCategory(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">SKU</span>
              <input required value={regSku} onChange={(e) => setRegSku(e.target.value)} placeholder="DAL-001" className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Batch Number</span>
              <input required value={regBatchNo} onChange={(e) => setRegBatchNo(e.target.value)} placeholder="DAL-BATCH-1001" className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Quantity Received</span>
              <input required type="number" step="0.01" min="0.01" value={regQty} onChange={(e) => setRegQty(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Unit</span>
              <select value={regUnit} onChange={(e) => setRegUnit(e.target.value)} className="field mt-1 w-full">
                {INVENTORY_UNITS.map((u) => (
                  <option key={u} value={u}>{u}</option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="eyebrow">Expiry Date</span>
              <input required type="date" value={regExpiry} onChange={(e) => setRegExpiry(e.target.value)} className="field mt-1 w-full" />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={pending} className="btn-primary">Save Batch</button>
            <button type="button" onClick={() => setShowRegister(false)} className="btn-ghost">Cancel</button>
          </div>
        </form>
      )}

      <div className="grid gap-5 lg:grid-cols-[1.45fr_1fr]">
        <div className="panel overflow-hidden">
          <div className="border-b border-line px-4 py-3 text-[13px] font-bold text-ink">
            Tracked Inventory Batches ({visibleBatches.length})
          </div>
          <div className="divide-y divide-line">
            {visibleBatches.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-slate">
                No inventory batches recorded yet. Click <strong className="text-ink">Load Demo Stock</strong> or <strong className="text-ink">Register Stock Batch</strong>.
              </div>
            ) : (
              visibleBatches.map((b) => {
                const aiPrio = computeInventoryPriority(b.alert_status);
                return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => {
                    setSelectedBatch(b);
                    setQtyInput(String(b.available_quantity));
                    setNextSupplierId(b.supplier_id);
                  }}
                  className={`flex w-full items-start justify-between gap-3 px-4 py-3.5 text-left transition hover:bg-elevated/55 ${
                    selectedBatch?.id === b.id ? 'bg-elevated/75' : ''
                  }`}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-extrabold ${PRIORITY_BADGE[aiPrio.priority]}`}>
                        {aiPrio.priority}
                      </span>
                      <span className="font-bold text-ink">{b.product_name}</span>
                      <span className="rounded bg-elevated px-2 py-0.5 font-mono text-[11px] text-slate">
                        {b.sku} · {b.batch_number}
                      </span>
                      {b.is_demo && (
                        <span className="rounded-full border border-line px-2 py-0.5 text-[10px] font-semibold uppercase text-slate">
                          Demo
                        </span>
                      )}
                    </div>
                    <div className="text-[12px] text-slate">
                      {b.stores?.store_name ?? 'Store'} · Supplier: <strong className="text-ink">{b.suppliers?.name ?? 'Unknown'}</strong> · Qty: {b.available_quantity}/{b.quantity_received} {b.unit}
                    </div>
                    <div className="text-[11px] text-slate">{aiPrio.aiRecommendation}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <span className={`inline-block rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${ALERT_BADGE[b.alert_status] ?? ALERT_BADGE.none}`}>
                      {ALERT_LABEL[b.alert_status] ?? b.alert_status}
                    </span>
                    <div className="mt-1 font-mono text-[11px] text-slate">Exp: {b.expiry_date}</div>
                  </div>
                </button>
                );
              })
            )}
          </div>
        </div>

        <div className="space-y-4">
          {selectedBatch && (
            <div className="panel space-y-3 p-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-bold text-ink">
                  <PackageCheck className="h-4 w-4 text-cobalttext" aria-hidden />
                  Batch Actions · {selectedBatch.batch_number}
                </div>
                {selectedBatch.sale_blocked && (
                  <span className="inline-flex items-center gap-1 rounded bg-coral/15 px-2 py-0.5 text-[11px] font-bold text-coraltext">
                    <ShieldAlert className="h-3 w-3" aria-hidden />
                    Sale Blocked
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 text-[12px] text-slate">
                <div>Available: <strong className="text-ink">{selectedBatch.available_quantity} {selectedBatch.unit}</strong></div>
                <div>Expiry: <strong className="text-ink">{selectedBatch.expiry_date}</strong></div>
                <div className="col-span-2">Supplier: <strong className="text-ink">{selectedBatch.suppliers?.name}</strong> ({selectedBatch.suppliers?.email})</div>
              </div>

              <input
                value={actionNote}
                onChange={(e) => setActionNote(e.target.value)}
                placeholder="Action note / batch verification remarks"
                className="field w-full text-[12.5px]"
              />

              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={qtyInput}
                  onChange={(e) => setQtyInput(e.target.value)}
                  placeholder="New available qty"
                  className="field w-32 text-[12.5px]"
                />
                <button type="button" disabled={pending} onClick={() => dispatchAction('update_quantity')} className="btn text-[12px]">
                  Update Quantity
                </button>
              </div>

              {canManage && (
                <>
                  <div className="flex items-center gap-2">
                    <select
                      value={nextSupplierId}
                      onChange={(e) => setNextSupplierId(e.target.value)}
                      className="field flex-1 text-[12.5px]"
                    >
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>{s.name}</option>
                      ))}
                    </select>
                    <button type="button" disabled={pending} onClick={() => dispatchAction('change_supplier')} className="btn text-[12px]">
                      Change Supplier
                    </button>
                  </div>

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button type="button" disabled={pending} onClick={() => dispatchAction('review')} className="btn-ghost text-[12px]">
                      Mark Reviewed
                    </button>
                    <button type="button" disabled={pending} onClick={() => dispatchAction('request_replenishment')} className="btn text-[12px]">
                      Request Replenishment
                    </button>
                    <button type="button" disabled={pending} onClick={() => dispatchAction('request_replacement')} className="btn-ghost text-[12px]">
                      Request Supplier Replacement
                    </button>
                    <button type="button" disabled={pending} onClick={() => dispatchAction('record_removal')} className="btn-ghost text-[12px] text-coraltext">
                      Record Removal
                    </button>
                    <button type="button" disabled={pending} onClick={() => dispatchAction('resolve_alert')} className="btn-primary inline-flex items-center gap-1 text-[12px]">
                      <CheckCircle2 className="h-3.5 w-3.5" aria-hidden />
                      Resolve Expiry Alert
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          <div className="panel overflow-hidden">
            <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-[13px] font-bold text-ink">
              <Bell className="h-4 w-4 text-ambertext" aria-hidden />
              Manager & Supplier Expiry Notifications ({notifications.length})
            </div>
            <div className="max-h-[380px] divide-y divide-line overflow-y-auto">
              {notifications.length === 0 ? (
                <div className="p-5 text-[12.5px] text-slate">No inventory expiry notifications yet.</div>
              ) : (
                notifications.map((n) => (
                  <div key={n.id} className="space-y-1 px-4 py-3 text-[12.5px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1 font-bold text-ink">
                        <AlertTriangle className="h-3.5 w-3.5 text-ambertext" aria-hidden />
                        [{n.recipient_type.toUpperCase()}] {n.title}
                      </span>
                      <span className="rounded bg-elevated px-2 py-0.5 text-[10.5px] font-medium text-slate">
                        {n.delivery_mode === 'demo_notification' ? 'Demo notification' : 'Delivery not configured'}
                      </span>
                    </div>
                    <p className="text-slate">{n.body}</p>
                    <div className="text-[11px] text-slate/85">Recipient: {n.recipient_label}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
