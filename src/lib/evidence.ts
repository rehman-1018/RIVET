/** Evidence upload rules. Validated on the server before anything touches storage; the database and the private bucket repeat the type/size limits. */
export const EVIDENCE_KINDS = ['before_photo', 'after_photo', 'inspection_photo', 'maintenance_report', 'repair_document', 'staff_note', 'work_order', 'other'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];
export const EVIDENCE_KIND_LABEL: Record<EvidenceKind, string> = { before_photo: 'Before photo', after_photo: 'After photo', inspection_photo: 'Inspection photo', maintenance_report: 'Maintenance report', repair_document: 'Repair document', staff_note: 'Staff verification note', work_order: 'Invoice / work-order reference', other: 'Other supporting file' };
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_TYPES = { 'image/jpeg': ['jpg', 'jpeg'], 'image/png': ['png'], 'image/webp': ['webp'], 'application/pdf': ['pdf'], 'text/plain': ['txt'] } as const;
export type EvidenceMime = keyof typeof EVIDENCE_TYPES;

/** Magic-byte check so a renamed executable cannot pass as a photo. text/plain must be valid UTF-8 without NUL bytes. */
export function sniffMime(b: Uint8Array): EvidenceMime | null {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  if (b.length >= 5 && at(0, 0x25, 0x50, 0x44, 0x46, 0x2d)) return 'application/pdf';
  if (b.length > 0 && !b.slice(0, 8192).includes(0)) { try { new TextDecoder('utf-8', { fatal: true }).decode(b.slice(0, 8192)); return 'text/plain'; } catch { /* not text */ } }
  return null;
}
export const safeFileName = (name: string) => {
  const base = name.split(/[\\/]/).pop() ?? 'file'; const cleaned = base.normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').replace(/^\.+/, '').slice(-80);
  return cleaned || 'file';
};
export type EvidenceCheck = { ok: true; mime: EvidenceMime; fileName: string } | { ok: false; error: string };
export function validateEvidenceFile(f: { name: string; size: number; bytes: Uint8Array }): EvidenceCheck {
  if (!f.size || f.bytes.length === 0) return { ok: false, error: 'The file is empty.' };
  if (f.size > MAX_EVIDENCE_BYTES || f.bytes.length > MAX_EVIDENCE_BYTES) return { ok: false, error: 'The file is larger than 10 MB.' };
  const mime = sniffMime(f.bytes);
  if (!mime) return { ok: false, error: 'Unsupported file. Use a JPG, PNG, WebP, PDF or plain-text file.' };
  const ext = (f.name.split('.').pop() ?? '').toLowerCase();
  if (!(EVIDENCE_TYPES[mime] as readonly string[]).includes(ext)) return { ok: false, error: `The file extension .${ext || '(none)'} does not match its content (${mime}).` };
  return { ok: true, mime, fileName: safeFileName(f.name) };
}
export const evidencePath = (incidentId: string, uuid: string, fileName: string) => `${incidentId}/${uuid}-${safeFileName(fileName)}`;
