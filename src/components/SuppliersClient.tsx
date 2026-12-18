'use client';

import { useState, useTransition } from 'react';
import { Edit3, Mail, MapPin, Phone, Plus, Save, Truck, User, X } from 'lucide-react';
import type { SupplierRecord } from '@/lib/inventory';

export function SuppliersClient({
  initialSuppliers,
  canManage,
}: {
  initialSuppliers: SupplierRecord[];
  canManage: boolean;
}) {
  const [suppliers, setSuppliers] = useState<SupplierRecord[]>(initialSuppliers);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [categoriesText, setCategoriesText] = useState('');
  const [msg, setMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null);
  const [pending, start] = useTransition();

  function openEdit(s: SupplierRecord) {
    setCreating(false);
    setEditingId(s.id);
    setName(s.name);
    setContactPerson(s.contact_person);
    setEmail(s.email);
    setPhone(s.phone);
    setAddress(s.address ?? '');
    setCategoriesText((s.supported_categories ?? []).join(', '));
    setMsg(null);
  }

  function openCreate() {
    setEditingId(null);
    setCreating(true);
    setName('');
    setContactPerson('');
    setEmail('');
    setPhone('');
    setAddress('');
    setCategoriesText('Pulses & Grains, Packaged FMCG');
    setMsg(null);
  }

  function cancelForm() {
    setEditingId(null);
    setCreating(false);
  }

  function saveSupplier(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    start(async () => {
      const supportedCategories = categoriesText
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const method = editingId ? 'PATCH' : 'POST';
      const body = editingId
        ? { id: editingId, name, contactPerson, email, phone, address, supportedCategories }
        : { name, contactPerson, email, phone, address, supportedCategories };

      const res = await fetch('/api/suppliers', {
        method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const j = await res.json();
      if (!res.ok || !j.ok) {
        setMsg({ tone: 'err', text: j.error ?? 'Could not save supplier.' });
        return;
      }

      const listRes = await fetch('/api/suppliers', { cache: 'no-store' });
      const listJson = await listRes.json();
      if (listRes.ok && listJson.ok) {
        setSuppliers(listJson.suppliers ?? []);
      }
      cancelForm();
      setMsg({ tone: 'ok', text: `Saved supplier ${j.supplier.name} to database.` });
    });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-slate">
          {canManage
            ? 'Authorized managers and company admins can create, edit, and assign verified suppliers to store batches.'
            : 'Read-only supplier directory (Store Manager or Company Admin permission required to edit).'}
        </p>
        {canManage && (
          <button type="button" onClick={openCreate} className="btn-primary inline-flex items-center gap-1.5 text-[12.5px]">
            <Plus className="h-4 w-4" aria-hidden />
            Add Supplier
          </button>
        )}
      </div>

      {msg && (
        <div
          className={`rounded-card border px-4 py-3 text-[13px] font-medium ${
            msg.tone === 'ok'
              ? 'border-teal/40 bg-teal/10 text-teal'
              : 'border-coral/40 bg-coral/10 text-coraltext'
          }`}
        >
          {msg.text}
        </div>
      )}

      {(editingId || creating) && (
        <form onSubmit={saveSupplier} className="panel space-y-3 p-5">
          <div className="flex items-center justify-between">
            <div className="text-[14px] font-bold text-ink">
              {editingId ? 'Edit Supplier Details' : 'Create Company Supplier'}
            </div>
            <button type="button" onClick={cancelForm} className="btn-ghost p-1" aria-label="Cancel">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="eyebrow">Supplier Name</span>
              <input required value={name} onChange={(e) => setName(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Contact Person</span>
              <input required value={contactPerson} onChange={(e) => setContactPerson(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Email</span>
              <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block">
              <span className="eyebrow">Phone Number</span>
              <input required value={phone} onChange={(e) => setPhone(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block sm:col-span-2">
              <span className="eyebrow">Address</span>
              <input value={address} onChange={(e) => setAddress(e.target.value)} className="field mt-1 w-full" />
            </label>
            <label className="block sm:col-span-2">
              <span className="eyebrow">Supported Categories (comma separated)</span>
              <input value={categoriesText} onChange={(e) => setCategoriesText(e.target.value)} className="field mt-1 w-full" />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="submit" disabled={pending} className="btn-primary inline-flex items-center gap-1.5">
              <Save className="h-4 w-4" aria-hidden />
              Save Changes
            </button>
            <button type="button" onClick={cancelForm} className="btn-ghost">Cancel</button>
          </div>
        </form>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {suppliers.map((s) => (
          <div key={s.id} className="panel space-y-2.5 p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <Truck className="h-4 w-4 text-cobalttext" aria-hidden />
                <span className="font-bold text-ink">{s.name}</span>
                {s.is_demo && (
                  <span className="rounded-full border border-line px-2 py-0.5 text-[10px] font-semibold uppercase text-slate">
                    Demo
                  </span>
                )}
              </div>
              {canManage && (
                <button
                  type="button"
                  onClick={() => openEdit(s)}
                  className="btn-ghost inline-flex items-center gap-1 !py-1 text-[12px]"
                >
                  <Edit3 className="h-3.5 w-3.5" aria-hidden />
                  Edit
                </button>
              )}
            </div>
            <div className="space-y-1 text-[12.5px] text-slate">
              <div className="flex items-center gap-1.5"><User className="h-3.5 w-3.5" aria-hidden /> {s.contact_person}</div>
              <div className="flex items-center gap-1.5"><Mail className="h-3.5 w-3.5" aria-hidden /> {s.email}</div>
              <div className="flex items-center gap-1.5"><Phone className="h-3.5 w-3.5" aria-hidden /> {s.phone}</div>
              {s.address && <div className="flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5" aria-hidden /> {s.address}</div>}
            </div>
            <div className="flex flex-wrap gap-1.5 pt-1">
              {(s.supported_categories ?? []).map((cat) => (
                <span key={cat} className="rounded-full border border-line bg-elevated/60 px-2.5 py-0.5 text-[11px] font-medium text-ink">
                  {cat}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
