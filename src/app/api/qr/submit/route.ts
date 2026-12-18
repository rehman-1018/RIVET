import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { adminClient, persistBatch } from '@/db';
import { closedLoopEnabled, supabaseConfigured } from '@/lib/env';
import { checkRateLimitDistributed, clientIpFromHeaders } from '@/lib/rate-limit';
import { serverClient } from '@/lib/supabase/server';
import { currentProfile, getAuthUser } from '@/lib/permissions';
import { submitCustomerFeedback } from '@/lib/portal-feedback';
import { resolveQrTarget } from '@/lib/company-qr';
import { CATEGORIES, assessSeverity, type Category } from '@/engine';
import { categoryLabel } from '@/lib/signals';
import { decidePriority, safetyRisk } from '@/lib/priority';
import { EVIDENCE_TYPES, sniffMime, safeFileName, type EvidenceMime } from '@/lib/evidence';
import { verifyEvidenceRelevance } from '@/lib/evidence-relevance';
import { DEFAULT_CONFIG, processFeedback, toBatchPayload, type StoreRef } from '@/pipeline';
import { enqueueWorkloadJobsForUnassigned, processWorkloadQueue } from '@/lib/workload-auto';
import { syncClosedLoopAfterIngest } from '@/lib/closed-loop/service';
import { isMissingColumnError } from '@/lib/schema-probe';
import { allocateUniqueTrackingCode } from '@/lib/customer-tracking';
import { consolidateLiveFeedbackConsensus } from '@/lib/storm-consensus';
import { computeByteSignature } from '@/lib/proof-of-fix';

const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const ALLOWED_PHOTO_MIMES = new Set<EvidenceMime>(['image/jpeg', 'image/png', 'image/webp']);

const QrPhotoSchema = z.object({
  name: z.string().trim().min(1).max(120),
  dataUrl: z.string().trim().min(20).max(8_000_000),
});

const QrSubmitSchema = z.object({
  qrToken: z.string().trim().regex(/^[A-Za-z0-9_-]{3,64}$/, 'Invalid store QR code.'),
  storeCode: z.string().trim().min(2).max(24).optional(),
  customerName: z.string().trim().max(120).optional(),
  mobileNumber: z.string().trim().max(24).optional(),
  contactPhone: z.string().trim().max(24).optional(),
  email: z.string().trim().max(160).optional(),
  issueCategory: z.string().trim().max(48).optional(),
  locationZone: z.string().trim().max(80).optional(),
  skuCode: z.string().trim().max(64).optional(),
  batchCode: z.string().trim().max(80).optional(),
  text: z.string().trim().min(5, 'Describe your feedback in at least 5 characters.').max(4000),
  rating: z.preprocess((v) => (v === '' || v == null ? undefined : v), z.coerce.number().int().min(1).max(5).optional()),
  smsOptIn: z.boolean().optional(),
  photos: z.array(QrPhotoSchema).max(5).optional(),
  idempotencyKey: z.string().trim().min(8).max(120).optional(),
});

function decodePhotoDataUrl(item: { name: string; dataUrl: string }):
  | { ok: true; bytes: Uint8Array; mime: EvidenceMime; fileName: string }
  | { ok: false; error: string } {
  const m = item.dataUrl.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) {
    return { ok: false, error: `${item.name}: Invalid image upload encoding.` };
  }
  const buf = Buffer.from(m[2], 'base64');
  if (buf.length === 0 || buf.length > MAX_PHOTO_BYTES) {
    return { ok: false, error: `${item.name}: Image must be non-empty and under 5 MB.` };
  }
  const bytes = new Uint8Array(buf);
  const sniffed = sniffMime(bytes);
  if (!sniffed || !ALLOWED_PHOTO_MIMES.has(sniffed)) {
    return { ok: false, error: `${item.name}: Only valid JPG, PNG, or WebP photos are allowed.` };
  }
  const cleanName = safeFileName(item.name);
  if (cleanName.includes('.')) {
    const ext = (cleanName.split('.').pop() ?? '').toLowerCase();
    if (!(EVIDENCE_TYPES[sniffed] as readonly string[]).includes(ext)) {
      return { ok: false, error: `${item.name}: File extension .${ext} does not match image content (${sniffed}).` };
    }
  }
  return { ok: true, bytes, mime: sniffed, fileName: cleanName };
}

async function insertNotificationsSafe(admin: ReturnType<typeof adminClient>, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const full = await admin.from('notifications').insert(rows);
  if (!full.error) return;
  if (isMissingColumnError(full.error)) {
    const slim = rows.map((r) => ({
      user_id: r.user_id,
      type: r.type,
      title: r.title,
      body: r.body,
      incident_id: r.incident_id ?? null,
      dedupe_key: r.dedupe_key,
    }));
    await admin.from('notifications').insert(slim);
  }
}

async function notifyScopedTeamOnQr(
  admin: ReturnType<typeof adminClient>,
  opts: {
    store: { id: string; company_id?: string | null; store_code: string; store_name: string; region: string };
    refId: string;
    incidentId: string | null;
    categoryLabelText: string;
    issueTypeId: string;
    ownerFunction: string;
    severity: string;
    priority: string;
    priorityReason: string;
    customerName?: string;
    mobileNumber?: string;
    rating?: number;
    photoCount: number;
    smsOptIn?: boolean;
  },
): Promise<{ adminCount: number; managerCount: number; operatorCount: number; primaryStaffId: string | null }> {
  try {
    let q = admin
      .from('users')
      .select('id,role,company_id,scope_region,store_id,is_active,account_status,account_type')
      .in('role', ['admin', 'manager', 'store_ops'])
      .eq('account_type', 'staff')
      .eq('account_status', 'approved')
      .eq('is_active', true);

    if (opts.store.company_id) {
      q = q.eq('company_id', opts.store.company_id);
    }

    const { data: staffRows } = await q;
    const staff = (staffRows ?? []) as {
      id: string;
      role: string;
      company_id?: string | null;
      scope_region: string | null;
      store_id: string | null;
    }[];

    const admins = staff.filter((u) => u.role === 'admin');
    const managers = staff.filter(
      (u) =>
        u.role === 'manager' &&
        (u.store_id === opts.store.id ||
          (!u.store_id && (!u.scope_region || u.scope_region === opts.store.region))),
    );
    const operators = staff.filter((u) => u.role === 'store_ops' && u.store_id === opts.store.id);

    const contactSummary = [
      opts.customerName ? `Customer: ${opts.customerName}` : null,
      opts.mobileNumber ? `Mobile: ${opts.mobileNumber}` : null,
      opts.rating ? `Rating: ${opts.rating}/5` : null,
      opts.photoCount > 0 ? `Photos: ${opts.photoCount}` : null,
      opts.smsOptIn ? 'SMS opt-in: Yes' : null,
    ]
      .filter(Boolean)
      .join(' · ');

    const rows: Record<string, unknown>[] = [];
    const seenIds = new Set<string>();
    const addTarget = (u: { id: string }, roleTag: 'Company Admin' | 'Branch Manager' | 'Store Operator') => {
      if (seenIds.has(u.id)) return;
      seenIds.add(u.id);
      rows.push({
        user_id: u.id,
        company_id: opts.store.company_id ?? null,
        incident_id: opts.incidentId,
        type:
          opts.priority === 'P1'
            ? 'critical_incident'
            : roleTag === 'Store Operator'
              ? 'task_assigned'
              : 'signal_detected',
        title: `[${opts.priority} · ${roleTag}] ${opts.store.store_code} · ${opts.categoryLabelText} (${opts.issueTypeId})`,
        body: `QR submission at ${opts.store.store_name} routed to ${opts.ownerFunction} (${opts.severity}). ${opts.priorityReason}${contactSummary ? ` — ${contactSummary}` : ''}`,
        emergency: opts.priority === 'P1',
        action_required:
          roleTag === 'Store Operator' ? 'Inspect & resolve customer issue' : 'Review branch QR alert',
        dedupe_key: `qr:${opts.refId}:${u.id}`,
        metadata: {
          source: 'company_qr',
          store_code: opts.store.store_code,
          priority: opts.priority,
          severity: opts.severity,
          role_target: roleTag,
          ref_id: opts.refId,
        },
      });
    };

    admins.slice(0, 6).forEach((u) => addTarget(u, 'Company Admin'));
    managers.slice(0, 8).forEach((u) => addTarget(u, 'Branch Manager'));
    operators.slice(0, 10).forEach((u) => addTarget(u, 'Store Operator'));

    const primaryStaffId = operators[0]?.id ?? managers[0]?.id ?? admins[0]?.id ?? null;
    await insertNotificationsSafe(admin, rows);
    return {
      adminCount: admins.slice(0, 6).length,
      managerCount: managers.slice(0, 8).length,
      operatorCount: operators.slice(0, 10).length,
      primaryStaffId,
    };
  } catch {
    return { adminCount: 0, managerCount: 0, operatorCount: 0, primaryStaffId: null };
  }
}

export async function POST(req: NextRequest) {
  if (!supabaseConfigured()) {
    return NextResponse.json({ ok: false, error: 'Supabase is not configured.' }, { status: 503 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = QrSubmitSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { ok: false, error: parsed.error.issues[0]?.message ?? 'Invalid QR feedback payload.' },
      { status: 400 },
    );
  }
  const d = parsed.data;
  const phone = d.mobileNumber || d.contactPhone || undefined;
  if (phone) {
    const digits = phone.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      return NextResponse.json({ ok: false, error: 'Enter a valid mobile number (7–15 digits).' }, { status: 400 });
    }
  }

  const ip = clientIpFromHeaders(req.headers);
  const rl = await checkRateLimitDistributed(`qr:${ip}:${d.qrToken}`, { limit: 15, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    return NextResponse.json(
      { ok: false, error: `Please wait ${rl.retryAfterSec}s before sending another QR submission.` },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfterSec) } },
    );
  }

  let admin;
  try {
    admin = adminClient();
  } catch {
    return NextResponse.json({ ok: false, error: 'Server processing credentials are unavailable.' }, { status: 503 });
  }

  const resolved = await resolveQrTarget(admin, d.qrToken);
  if (resolved?.schemaMissing) {
    return NextResponse.json(
      { ok: false, error: 'QR feedback database columns are not initialized on this project yet.' },
      { status: 503 },
    );
  }
  if (!resolved || resolved.stores.length === 0) {
    return NextResponse.json({ ok: false, error: 'Invalid or unrecognized company/store QR code.' }, { status: 404 });
  }

  const requestedStoreCode = d.storeCode?.toUpperCase() || resolved.preselectedStoreCode || resolved.stores[0].store_code;
  const store = resolved.stores.find((s) => s.store_code.toUpperCase() === requestedStoreCode);
  if (!store || !store.id) {
    return NextResponse.json({ ok: false, error: 'Selected branch was not found in this company network.' }, { status: 400 });
  }

  // Decode & verify uploaded evidence photos first before any persistence
  const decodedPhotos: { bytes: Uint8Array; mime: EvidenceMime; fileName: string }[] = [];
  if (d.photos?.length) {
    for (const rawPhoto of d.photos) {
      const dec = decodePhotoDataUrl(rawPhoto);
      if (!dec.ok) {
        return NextResponse.json({ ok: false, error: dec.error }, { status: 400 });
      }
      decodedPhotos.push({ bytes: dec.bytes, mime: dec.mime, fileName: dec.fileName });
    }
  }

  // Authenticated verified customer submission path (if logged into customer portal in browser)
  try {
    const sb = await serverClient();
    const [{ data: auth }, profile] = await Promise.all([getAuthUser(sb), currentProfile(sb)]);
    if (auth?.user && profile && profile.account_type === 'customer' && profile.account_status === 'approved' && profile.is_active) {
      const custRes = await admin.from('customers').select('phone_e164,phone_verified').eq('user_id', profile.id).maybeSingle();
      const phoneVerified = Boolean((custRes.data as any)?.phone_verified);
      const verified = profile.email_verified || phoneVerified;
      if (verified) {
        const out = await submitCustomerFeedback(
          admin,
          {
            id: profile.id,
            name: d.customerName || profile.name,
            email: d.email || profile.email || '',
            city: store.city,
            phoneE164: phoneVerified ? ((custRes.data as any)?.phone_e164 ?? null) : null,
          },
          {
            storeId: store.id,
            text: d.text,
            rating: d.rating,
            contactInfo: phone,
            idempotencyKey: d.idempotencyKey ?? `qr:${profile.id}:${randomUUID()}`,
            sourceChannel: 'qr_feedback',
          },
        );
        if (!out.ok) return NextResponse.json({ ok: false, error: out.error }, { status: 400 });
        const authPreview = processFeedback(
          [
            {
              external_id: out.submissionId ?? `QR-${store.store_code}`,
              store_code: store.store_code,
              channel: 'qr_feedback',
              text: d.text,
              rating: d.rating,
              timestamp: new Date().toISOString(),
            },
          ],
          [{ store_code: store.store_code, store_name: store.store_name, region: store.region }],
          DEFAULT_CONFIG,
        ).items[0];
        const authCat: Category =
          d.issueCategory && d.issueCategory !== 'auto' && (CATEGORIES as readonly string[]).includes(d.issueCategory)
            ? (d.issueCategory as Category)
            : authPreview?.category ?? 'other';
        const authSev = assessSeverity(d.text, authCat);
        const authPrio = decidePriority({
          category: authCat,
          baseSeverity: authSev,
          safety: safetyRisk(d.text),
          observed: 1,
          channels: 1,
          spanHours: 0,
          anomalyScore: 0,
          isSignal: false,
          confidence: authPreview?.confidence ?? 0.8,
          actionability: authPreview?.actionable ?? 'actionable',
        });
        const authCatLabel = categoryLabel(authCat);
        const notifiedAuth = await notifyScopedTeamOnQr(admin, {
          store: {
            id: store.id,
            company_id: store.company_id ?? resolved.company.id,
            store_code: store.store_code,
            store_name: store.store_name,
            region: store.region,
          },
          refId: out.submissionId ?? `qr-${Date.now()}`,
          incidentId: null,
          categoryLabelText: authCatLabel,
          issueTypeId: authPreview?.issue_type_id ?? 'IT01',
          ownerFunction: authPreview?.owner_function ?? 'Store Ops',
          severity: authPrio.severity,
          priority: authPrio.priority,
          priorityReason: authPrio.reason,
          customerName: d.customerName || profile.name,
          mobileNumber: phone,
          rating: d.rating,
          photoCount: decodedPhotos.length,
          smsOptIn: d.smsOptIn,
        });
        return NextResponse.json({
          ok: true,
          channel: 'qr_feedback',
          storeName: store.store_name,
          submissionId: out.submissionId,
          trackingCode: out.trackingCode,
          classifiedAs: `${authCatLabel} · ${authPreview?.issue_type_id ?? 'IT01'} (${authPreview?.owner_function ?? 'Store Ops'})`,
          priority: authPrio.priority,
          priorityReason: authPrio.reason,
          notified: notifiedAuth,
          duplicateOfExisting: out.duplicateOfExisting ?? false,
          message: out.trackingCode
            ? `Thank you! Your tracking ID is ${out.trackingCode} (${authPrio.priority} priority).`
            : `Thank you! Your QR store feedback was classified with ${authPrio.priority} priority and routed to the store team.`,
        });
      }
    }
  } catch {
    /* Fall through safely to anonymous QR ingestion path if no session */
  }

  const extId = d.idempotencyKey ? `QR-${store.store_code}-${d.idempotencyKey.slice(0, 36)}` : `QR-${randomUUID().slice(0, 12).toUpperCase()}`;
  if (d.idempotencyKey) {
    const existingFbRes = await admin
      .from('feedback')
      .select('id,issue_type_id,tracking_code')
      .eq('external_id', extId)
      .maybeSingle();
    const existingFb = existingFbRes.data as { id?: string; issue_type_id?: string | null; tracking_code?: string | null } | null;
    if (existingFb) {
      return NextResponse.json({
        ok: true,
        channel: 'qr_feedback',
        storeName: store.store_name,
        referenceId: existingFb.tracking_code ?? extId,
        trackingCode: existingFb.tracking_code ?? undefined,
        duplicateOfExisting: true,
        message: existingFb.tracking_code
          ? `Your feedback for ${store.store_name} was already recorded (Tracking ID: ${existingFb.tracking_code}).`
          : `Your feedback for ${store.store_name} was already recorded (Ref: ${extId}).`,
      });
    }
  }

  const [{ data: allStores }, { data: histRows }] = await Promise.all([
    admin.from('stores').select('store_code,store_name,region'),
    admin
      .from('feedback')
      .select('external_id,channel,original_text,rating,timestamp,stores!feedback_store_id_fkey(store_code)')
      .gte('timestamp', new Date(Date.now() - 45 * 864e5).toISOString())
      .order('timestamp', { ascending: false })
      .limit(4000),
  ]);

  const stores = (allStores ?? []) as StoreRef[];
  const history = (histRows ?? [])
    .filter((f: any) => f.stores?.store_code)
    .map((f: any) => ({
      external_id: f.external_id ?? undefined,
      store_code: f.stores.store_code,
      channel: f.channel,
      text: f.original_text,
      rating: f.rating,
      timestamp: f.timestamp,
    }));

  const qrRow = {
    external_id: extId,
    store_code: store.store_code,
    channel: 'qr_feedback',
    text: d.text,
    rating: d.rating,
    timestamp: new Date().toISOString(),
  };

  const single = processFeedback([qrRow], stores, DEFAULT_CONFIG);
  if (!single.items.length) {
    return NextResponse.json({ ok: false, error: single.rejected[0]?.reason ?? 'Invalid feedback text.' }, { status: 400 });
  }
  const item = single.items[0];
  const explicitCategory =
    d.issueCategory && d.issueCategory !== 'auto' && (CATEGORIES as readonly string[]).includes(d.issueCategory)
      ? (d.issueCategory as Category)
      : null;
  const effectiveCategory: Category = explicitCategory ?? item.category;
  const effectiveSeverity = assessSeverity(d.text, effectiveCategory);
  const effectiveCatLabel = categoryLabel(effectiveCategory);

  // Check photo evidence relevance against target category before committing
  for (const photo of decodedPhotos) {
    const relevance = await verifyEvidenceRelevance({
      bytes: photo.bytes,
      mime: photo.mime,
      fileName: photo.fileName,
      incidentCategory: effectiveCategory,
      incidentTitle: `${effectiveCatLabel} — ${store.store_name}`,
      description: d.text,
    });
    if (!relevance.ok) {
      return NextResponse.json({ ok: false, error: relevance.error }, { status: 400 });
    }
  }

  const combined = processFeedback([...history, qrRow], stores, DEFAULT_CONFIG);
  const payload = toBatchPayload(combined, {
    file_name: `qr-${store.store_code}`,
    source: 'qr_feedback',
    is_demo: false,
    data_source: 'qr',
    is_synthetic: false,
  });
  payload.feedback = payload.feedback
    .filter((f) => f.content_hash === item.content_hash)
    .map((f) => ({
      ...f,
      category: effectiveCategory,
      severity: effectiveSeverity,
      source_channel: 'qr_feedback',
    }));

  const persisted = await persistBatch(admin, payload);

  // Assign a unique cryptographic tracking ID onto the persisted feedback row (fails cleanly if schema lacks tracking_code)
  let trackingCode: string | undefined;
  let feedbackId: string | null = null;
  try {
    const candidateCode = await allocateUniqueTrackingCode(admin);
    const fbTarget = await admin
      .from('feedback')
      .select('id,tracking_code')
      .or(`external_id.eq.${extId},content_hash.eq.${item.content_hash}`)
      .limit(1)
      .maybeSingle();
    const fbRec = fbTarget.data as { id?: string; tracking_code?: string | null } | null;
    feedbackId = fbRec?.id ?? null;
    if (fbRec?.tracking_code) {
      trackingCode = fbRec.tracking_code;
    } else if (fbRec?.id) {
      const updRes = await admin.from('feedback').update({ tracking_code: candidateCode }).eq('id', fbRec.id);
      if (!updRes.error) {
        trackingCode = candidateCode;
      }
    }
  } catch {
    /* keep QR submission non-blocking if tracking schema migration is pending */
  }

  const computedPriority = decidePriority({
    category: effectiveCategory,
    baseSeverity: effectiveSeverity,
    safety: safetyRisk(d.text),
    observed: 1,
    channels: 1,
    spanHours: 0,
    anomalyScore: 0,
    isSignal: false,
    confidence: item.confidence,
    actionability: item.actionable,
  });

  // Storm-to-Story Consensus: consolidate corroborating complaints in sliding window, or open one canonical incident
  let consensusResult: Awaited<ReturnType<typeof consolidateLiveFeedbackConsensus>> | null = null;
  if (feedbackId) {
    try {
      consensusResult = await consolidateLiveFeedbackConsensus(admin, {
        feedbackId,
        storeId: store.id,
        storeName: store.store_name,
        region: store.region,
        category: effectiveCategory,
        severity: computedPriority.severity,
        department: item.department,
        priority: computedPriority.priority,
        priorityReason: computedPriority.reason,
        text: d.text,
        timestampIso: qrRow.timestamp,
        trackingCode,
        locationZone: d.locationZone,
        skuCode: d.skuCode,
        batchCode: d.batchCode,
        createIncidentOnSingleReport: item.actionable_flag === 1,
      });
    } catch {
      /* gracefully fall back to standard incident lookup if Migration 19 isn't applied yet */
    }
  }

  // Resolve target canonical incident (from consensus or fallback query)
  const targetIncId = consensusResult?.incidentId ?? null;
  const incMatchRes = targetIncId
    ? await admin
        .from('incidents')
        .select('id,priority,priority_reason,observed_count,anomaly_score,is_signal,assigned_to')
        .eq('id', targetIncId)
        .maybeSingle()
    : await admin
        .from('incidents')
        .select('id,priority,priority_reason,observed_count,anomaly_score,is_signal,assigned_to')
        .eq('store_id', store.id)
        .eq('category', effectiveCategory)
        .neq('status', 'resolved')
        .order('last_observed_at', { ascending: false })
        .limit(1)
        .maybeSingle();

  const matchedInc = (incMatchRes.data as {
    id: string;
    priority: string;
    priority_reason: string;
    observed_count: number;
    anomaly_score: number;
    is_signal: boolean;
    assigned_to?: string | null;
  } | null) ?? null;

  const consolidatedIntoExisting = Boolean(consensusResult && !consensusResult.createdNew && consensusResult.incidentId);
  const priority = matchedInc?.priority || computedPriority.priority;
  const priorityReason = matchedInc?.priority_reason || computedPriority.reason;

  // Send immediate SEPARATE notifications ONLY on initial canonical incident creation (avoid alert fatigue on consolidated reports)
  const notified = !consolidatedIntoExisting
    ? await notifyScopedTeamOnQr(admin, {
        store: {
          id: store.id,
          company_id: store.company_id ?? resolved.company.id,
          store_code: store.store_code,
          store_name: store.store_name,
          region: store.region,
        },
        refId: extId,
        incidentId: matchedInc?.id ?? null,
        categoryLabelText: effectiveCatLabel,
        issueTypeId: item.issue_type_id,
        ownerFunction: item.owner_function,
        severity: computedPriority.severity,
        priority,
        priorityReason,
        customerName: d.customerName,
        mobileNumber: phone,
        rating: d.rating,
        photoCount: decodedPhotos.length,
        smsOptIn: d.smsOptIn,
      })
    : { adminCount: 0, managerCount: 0, operatorCount: 0, primaryStaffId: matchedInc?.assigned_to ?? null };

  // Store verified photos in private evidence bucket if an incident row and staff uploader exist (best-effort)
  if (decodedPhotos.length > 0 && matchedInc?.id && (notified.primaryStaffId || matchedInc.assigned_to)) {
    const uploaderId = notified.primaryStaffId ?? matchedInc.assigned_to;
    for (const photo of decodedPhotos) {
      try {
        const storagePath = `qr/${store.store_code}/${matchedInc.id}/${Date.now()}-${photo.fileName}`;
        const up = await admin.storage.from('evidence').upload(storagePath, photo.bytes, { contentType: photo.mime });
        if (!up.error && uploaderId) {
          await admin.from('evidence').insert({
            incident_id: matchedInc.id,
            uploaded_by: uploaderId,
            kind: 'before_photo',
            description: `Customer QR photo evidence (${effectiveCatLabel})`,
            storage_path: storagePath,
            file_name: photo.fileName,
            mime_type: photo.mime,
            size_bytes: photo.bytes.byteLength,
            measurements: { byte_signature: computeByteSignature(photo.bytes) },
          });
        }
      } catch {
        /* non-fatal photo upload best-effort */
      }
    }
  }

  // Trigger AI workload routing ONLY when a new unassigned canonical incident was created (never re-assign existing owner)
  if (item.actionable_flag === 1 && !consolidatedIntoExisting && !matchedInc?.assigned_to && (persisted.new_incidents > 0 || consensusResult?.createdNew)) {
    try {
      await enqueueWorkloadJobsForUnassigned(admin, 'qr_feedback', new Date(Date.now() - 120_000).toISOString());
      await processWorkloadQueue(admin, { limit: 10 });
    } catch {
      /* queue remains durable for worker retry */
    }
  }
  if (closedLoopEnabled()) {
    try {
      await syncClosedLoopAfterIngest(admin);
    } catch {
      /* best-effort Stage 10 sync never fails QR ingestion */
    }
  }

  return NextResponse.json({
    ok: true,
    channel: 'qr_feedback',
    storeName: store.store_name,
    referenceId: trackingCode ?? extId,
    trackingCode,
    classifiedAs: `${effectiveCatLabel} · ${item.issue_type_id} (${item.owner_function})`,
    priority,
    priorityReason,
    consolidatedIntoExisting,
    consensus: consensusResult?.evaluation
      ? {
          decision: consensusResult.evaluation.decision,
          score: consensusResult.evaluation.score,
          confidence: consensusResult.evaluation.confidence,
          basis: consensusResult.evaluation.basis,
          independentCount: consensusResult.evaluation.independentCount,
        }
      : undefined,
    notified,
    message: trackingCode
      ? `Thank you! Feedback for ${store.store_name} was logged with ${priority} priority (Tracking ID: ${trackingCode}).`
      : `Thank you! Feedback for ${store.store_name} was logged with ${priority} priority (Ref: ${extId}).`,
  });
}
