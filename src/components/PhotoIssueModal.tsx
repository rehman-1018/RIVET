'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Camera, CheckCircle2, AlertTriangle, Loader2, Sparkles, X } from 'lucide-react';
import { CATEGORIES } from '@/engine';
import { getCategoryLabel } from '@/lib/category-labels';
import { getTranslations, tpl, useRivetLocale } from '@/lib/i18n';
import { localizeStoreName } from '@/lib/i18n/localize-data';

interface StoreOption {
  id: string;
  store_code: string;
  store_name: string;
}

interface AssignableUser {
  id: string;
  name: string;
  role: string;
}

interface RelatedIncident {
  id: string;
  title: string;
  status: string;
  priority: string;
  matchReason: string;
  isRecurrenceRisk: boolean;
}

interface AnalysisPayload {
  visionConfigured: boolean;
  usedFallback: boolean;
  visionProvider: string | null;
  notice: string;
  title: string;
  description: string;
  category: string;
  categoryDisplay: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  proposedSeverityRaw: 'low' | 'medium' | 'high' | 'critical';
  department: 'Store Operations' | 'Supply Chain' | 'Merchandising' | 'Digital' | 'HR';
  priority: 'P1' | 'P2' | 'P3' | 'P4';
  suggestedAction: string;
  requiresHumanReview: boolean;
  reviewNotice: string | null;
  observableDetails: string[];
  limitations: string[];
  relatedIncidents: RelatedIncident[];
}

export function PhotoIssueModal({
  stores = [],
  compactLabel,
  initialOpen = false,
}: {
  stores?: StoreOption[];
  compactLabel?: string;
  initialOpen?: boolean;
}) {
  const router = useRouter();
  const locale = useRivetLocale();
  const tr = getTranslations(locale);
  const btnLabel = compactLabel ?? tr.incidents.photo.buttonLabel;
  const headingId = useId();
  const [open, setOpen] = useState(initialOpen);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [notes, setNotes] = useState('');
  const [storeId, setStoreId] = useState(stores[0]?.id ?? '');
  const [availableStores, setAvailableStores] = useState<StoreOption[]>(stores);
  const [assignableUsers, setAssignableUsers] = useState<AssignableUser[]>([]);
  const [canManage, setCanManage] = useState(false);

  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AnalysisPayload | null>(null);

  const [title, setTitle] = useState('');
  const [category, setCategory] = useState('facilities');
  const [severity, setSeverity] = useState<'low' | 'medium' | 'high' | 'critical'>('medium');
  const [department, setDepartment] = useState<'Store Operations' | 'Supply Chain' | 'Merchandising' | 'Digital' | 'HR'>('Store Operations');
  const [priority, setPriority] = useState<'P1' | 'P2' | 'P3' | 'P4'>('P3');
  const [description, setDescription] = useState('');
  const [suggestedAction, setSuggestedAction] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [linkedIncidentId, setLinkedIncidentId] = useState('');
  const [humanConfirmed, setHumanConfirmed] = useState(false);
  const [confirmedCriticalRisk, setConfirmedCriticalRisk] = useState(false);

  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      trigger?.focus();
    };
  }, [open]);

  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  const onFileSelect = (next: File | null) => {
    setError(null);
    setAnalysis(null);
    setHumanConfirmed(false);
    setConfirmedCriticalRisk(false);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (!next) {
      setFile(null);
      setPreviewUrl(null);
      return;
    }
    if (next.size > 5 * 1024 * 1024) {
      setError('Image is larger than 5 MB. Choose a smaller JPG, PNG, or WebP photo.');
      setFile(null);
      setPreviewUrl(null);
      return;
    }
    setFile(next);
    setPreviewUrl(URL.createObjectURL(next));
  };

  const runAnalysis = async () => {
    if (!file) {
      setError('Choose a JPG, PNG, or WebP store photo first.');
      return;
    }
    setAnalyzing(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set('file', file);
      if (storeId) fd.set('storeId', storeId);
      if (notes.trim()) fd.set('notes', notes.trim());
      const res = await fetch('/api/incidents/analyze-image', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'Could not analyze photo.');
        return;
      }
      const a = data.analysis as AnalysisPayload;
      setAnalysis(a);
      if (Array.isArray(data.stores) && data.stores.length) setAvailableStores(data.stores);
      if (data.selectedStoreId && !storeId) setStoreId(data.selectedStoreId);
      if (Array.isArray(data.assignableUsers)) setAssignableUsers(data.assignableUsers);
      setCanManage(Boolean(data.canManage));
      setTitle(a.title);
      setCategory(a.category);
      setSeverity(a.severity);
      setDepartment(a.department);
      setPriority(a.priority);
      setDescription(a.description);
      setSuggestedAction(a.suggestedAction);
      setLinkedIncidentId('');
      setHumanConfirmed(false);
      setConfirmedCriticalRisk(false);
    } catch {
      setError('Network error while analyzing photo. Check connection and try again.');
    } finally {
      setAnalyzing(false);
    }
  };

  const createIncident = async () => {
    if (!file || !storeId) {
      setError('Select a store and upload a photo.');
      return;
    }
    if (!humanConfirmed) {
      setError('Please confirm that you reviewed the suggested category and description.');
      return;
    }
    if ((severity === 'critical' || priority === 'P1') && !confirmedCriticalRisk) {
      setError('Explicitly confirm critical/safety review before creating an Urgent (P1) incident.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set('file', file);
      fd.set('storeId', storeId);
      fd.set('title', title);
      fd.set('category', category);
      fd.set('severity', severity);
      fd.set('department', department);
      fd.set('priority', priority);
      fd.set('description', description);
      fd.set('suggestedAction', suggestedAction);
      if (assigneeId) fd.set('assigneeId', assigneeId);
      if (linkedIncidentId) fd.set('linkedIncidentId', linkedIncidentId);
      if (analysis?.visionProvider) fd.set('visionProvider', analysis.visionProvider);
      fd.set('usedFallback', String(Boolean(analysis?.usedFallback ?? true)));
      fd.set('humanConfirmed', 'true');
      fd.set('confirmedCriticalRisk', String(confirmedCriticalRisk));

      const res = await fetch('/api/incidents/create-from-analysis', { method: 'POST', body: fd });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'Could not create incident from photo.');
        return;
      }
      setOpen(false);
      router.push(`/incidents/${data.incidentId}`);
      router.refresh();
    } catch {
      setError('Network error while saving incident.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen(true)}
        className="btn-ghost !py-1.5 !text-[12.5px]"
      >
        <Camera className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
        {btnLabel}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 backdrop-blur-xs"
          role="dialog"
          aria-modal="true"
          aria-labelledby={headingId}
        >
          <div className="panel max-h-[90vh] w-full max-w-2xl overflow-y-auto p-5 shadow-lift">
            <div className="flex items-start justify-between gap-3 border-b border-line pb-3">
              <div>
                <div className="eyebrow flex items-center gap-1.5 text-cobalttext">
                  <Camera className="h-3.5 w-3.5" aria-hidden />
                  {tr.incidents.photo.assistantTitle}
                </div>
                <h2 id={headingId} className="panel-title mt-0.5">
                  {tr.incidents.photo.assistantSub}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label={tr.incidents.photo.closeAria}
                className="btn-ghost !min-h-[32px] !p-1.5"
              >
                <X className="h-4 w-4" aria-hidden />
              </button>
            </div>

            {error && (
              <div className="mt-3 flex items-start gap-2 rounded-lg border border-coral/45 bg-coral/15 px-3 py-2 text-[12.5px] font-semibold text-coraltext" role="alert">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                <span>{error}</span>
              </div>
            )}

            <div className="mt-4 space-y-4 text-[13px]">
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="eyebrow mb-1 block" htmlFor="photo-store">{tr.incidents.photo.storeField}</label>
                  <select
                    id="photo-store"
                    value={storeId}
                    onChange={(e) => setStoreId(e.target.value)}
                    className="field w-full"
                  >
                    {availableStores.length === 0 && <option value="">{tr.incidents.photo.defaultAuthorizedStore}</option>}
                    {availableStores.map((s) => (
                      <option key={s.id} value={s.id}>
                        {localizeStoreName(s.store_name, locale)} ({s.store_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="eyebrow mb-1 block" htmlFor="photo-file">{tr.incidents.photo.photoLabel}</label>
                  <input
                    id="photo-file"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
                    onChange={(e) => onFileSelect(e.target.files?.[0] ?? null)}
                    className="field w-full"
                  />
                </div>
              </div>

              {previewUrl && (
                <div className="rounded-lg border border-line bg-elevated/45 p-2.5">
                  {/* eslint-disable-next-line @next/next/no-img-element -- local ObjectURL photo preview before upload */}
                  <img src={previewUrl} alt={tr.incidents.photo.photoLabel} className="max-h-44 w-full rounded object-contain" />
                </div>
              )}

              <div>
                <label className="eyebrow mb-1 block" htmlFor="photo-notes">{tr.incidents.photo.noteLabel}</label>
                <textarea
                  id="photo-notes"
                  rows={2}
                  maxLength={1000}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={tr.incidents.photo.notePlaceholder}
                  className="field w-full"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={runAnalysis}
                  disabled={analyzing || !file}
                  className="btn"
                >
                  {analyzing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Sparkles className="h-4 w-4" aria-hidden />}
                  {analyzing ? tr.incidents.photo.analyzingBtn : analysis ? tr.incidents.photo.reanalyzeBtn : tr.incidents.photo.analyzeBtn}
                </button>
                <span className="text-[11.5px] text-slate">{tr.incidents.photo.nothingSavedNote}</span>
              </div>

              {analysis && (
                <div className="space-y-3 rounded-xl border border-line bg-elevated/35 p-4">
                  <div className={`rounded-lg border px-3 py-2 text-[12px] ${
                    analysis.visionConfigured
                      ? 'border-cobalt/40 bg-cobalt/10 text-ink'
                      : 'border-amber/40 bg-amber/15 text-ambertext'
                  }`}>
                    <b>{analysis.visionConfigured ? `${tr.incidents.photo.visionSuggestion} ` : `${tr.incidents.photo.ruleFallback} `}</b>
                    {analysis.notice}
                  </div>

                  {analysis.reviewNotice && (
                    <div className="rounded-lg border border-line bg-surface px-3 py-2 text-[12px] text-slate">
                      <b className="text-ink">{tr.incidents.photo.safetyCheck} </b>
                      {analysis.reviewNotice}
                    </div>
                  )}

                  {analysis.relatedIncidents.length > 0 && (
                    <div className="rounded-lg border border-amber/40 bg-amber/10 p-3 text-[12px]">
                      <div className="font-bold text-ambertext">{tr.incidents.photo.relatedIssuesFound} ({analysis.relatedIncidents.length})</div>
                      <select
                        aria-label={tr.incidents.photo.relatedIssuesFound}
                        value={linkedIncidentId}
                        onChange={(e) => setLinkedIncidentId(e.target.value)}
                        className="field mt-2 w-full"
                      >
                        <option value="">{tr.incidents.photo.createNewIncident}</option>
                        {analysis.relatedIncidents.map((rel) => (
                          <option key={rel.id} value={rel.id}>
                            {tpl(tr.incidents.photo.attachToExisting, { title: rel.title })} ({tr.enums.status[rel.status as keyof typeof tr.enums.status] ?? rel.status} · {rel.priority})
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <label className="eyebrow mb-1 block" htmlFor="photo-title">{tr.incidents.photo.issueTitle}</label>
                      <input id="photo-title" value={title} onChange={(e) => setTitle(e.target.value)} className="field w-full" maxLength={160} />
                    </div>
                    <div>
                      <label className="eyebrow mb-1 block" htmlFor="photo-cat">{tr.incidents.photo.problemType}</label>
                      <select id="photo-cat" value={category} onChange={(e) => setCategory(e.target.value)} className="field w-full">
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>{getCategoryLabel(c, locale)}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="eyebrow mb-1 block" htmlFor="photo-dept">{tr.common.departmentLabel}</label>
                      <select
                        id="photo-dept"
                        value={department}
                        onChange={(e) => setDepartment(e.target.value as typeof department)}
                        className="field w-full"
                      >
                        {(['Store Operations', 'Supply Chain', 'Merchandising', 'Digital', 'HR'] as const).map((d) => (
                          <option key={d} value={d}>{tr.enums.department[d] ?? d}</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="eyebrow mb-1 block" htmlFor="photo-sev">{tr.common.severityLabel}</label>
                      <select
                        id="photo-sev"
                        value={severity}
                        onChange={(e) => setSeverity(e.target.value as typeof severity)}
                        className="field w-full"
                      >
                        <option value="low">{tr.enums.severity.low}</option>
                        <option value="medium">{tr.enums.severity.medium}</option>
                        <option value="high">{tr.enums.severity.high}</option>
                        {canManage && <option value="critical">{tr.enums.severity.critical}</option>}
                      </select>
                    </div>
                    <div>
                      <label className="eyebrow mb-1 block" htmlFor="photo-pri">{tr.incidents.cols.priority}</label>
                      <select
                        id="photo-pri"
                        value={priority}
                        onChange={(e) => setPriority(e.target.value as typeof priority)}
                        className="field w-full"
                      >
                        {canManage && <option value="P1">P1 — {tr.enums.priority.P1}</option>}
                        <option value="P2">P2 — {tr.enums.priority.P2}</option>
                        <option value="P3">P3 — {tr.enums.priority.P3}</option>
                        <option value="P4">P4 — {tr.enums.priority.P4}</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="eyebrow mb-1 block" htmlFor="photo-desc">{tr.incidents.photo.observedDesc}</label>
                      <textarea id="photo-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} className="field w-full" maxLength={2000} />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="eyebrow mb-1 block" htmlFor="photo-action">{tr.incidents.photo.firstFixTask}</label>
                      <input id="photo-action" value={suggestedAction} onChange={(e) => setSuggestedAction(e.target.value)} className="field w-full" maxLength={400} />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="eyebrow mb-1 block" htmlFor="photo-owner">{tr.common.ownerLabel} ({tr.common.optional})</label>
                      <select id="photo-owner" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className="field w-full">
                        <option value="">{tr.common.unassigned}</option>
                        {assignableUsers.map((u) => (
                          <option key={u.id} value={u.id}>{u.name} ({tr.enums.role[u.role as keyof typeof tr.enums.role] ?? u.role})</option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-line pt-3 text-[12px]">
                    <label className="flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        checked={humanConfirmed}
                        onChange={(e) => setHumanConfirmed(e.target.checked)}
                        className="mt-0.5"
                      />
                      <span>{tr.incidents.photo.safetyCheck}</span>
                    </label>
                    {(severity === 'critical' || priority === 'P1') && (
                      <label className="flex cursor-pointer items-start gap-2 font-semibold text-coraltext">
                        <input
                          type="checkbox"
                          checked={confirmedCriticalRisk}
                          onChange={(e) => setConfirmedCriticalRisk(e.target.checked)}
                          className="mt-0.5"
                        />
                        <span>{tr.incidents.photo.safetyCheck} (P1)</span>
                      </label>
                    )}
                  </div>

                  <div className="flex justify-end gap-2 pt-1">
                    <button type="button" onClick={() => setOpen(false)} className="btn-ghost">
                      {tr.common.cancel}
                    </button>
                    <button type="button" onClick={createIncident} disabled={saving || !humanConfirmed} className="btn">
                      {saving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
                      {saving ? tr.common.saving : linkedIncidentId ? tr.incidents.photo.confirmAttach : tr.incidents.photo.confirmCreate}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
