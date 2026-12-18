export const LIMITS = { maxBytes: 2 * 1024 * 1024, maxRows: 5000 };
export const CHUNK_UPLOAD_LIMITS = { maxBytes: 25 * 1024 * 1024, maxRows: 50_000 };
export const REQUIRED = ['store_code', 'channel', 'text', 'timestamp'] as const;
export const OPTIONAL = ['rating', 'external_id'] as const;
export const CHANNEL_VALUES = ['online_review', 'app_feedback', 'staff_note', 'call_transcript'] as const;
export const TEMPLATE_CSV = [
  'store_code,channel,text,timestamp,rating,external_id',
  'DEL-01,staff_note,"POS down at counter 2, customers left without paying",2026-11-20T10:30:00Z,,SN-1001',
  'BLR-01,online_review,"UPI payment failed twice at checkout",2026-11-20T11:05:00Z,2,REV-2002',
].join('\r\n') + '\r\n';

const HEADER_ALIASES: Record<string, string> = { store: 'store_code', storecode: 'store_code', store_id: 'store_code', message: 'text', comment: 'text', feedback: 'text', original_text: 'text', date: 'timestamp', time: 'timestamp', datetime: 'timestamp', created_at: 'timestamp', source: 'channel', id: 'external_id' };
const CHANNEL_ALIASES: Record<string, string> = { review: 'online_review', online: 'online_review', app: 'app_feedback', in_app: 'app_feedback', staff: 'staff_note', shift_note: 'staff_note', call: 'call_transcript', call_center: 'call_transcript', transcript: 'call_transcript' };
const normHeader = (h: string) => { const k = h.trim().toLowerCase().replace(/[\s-]+/g, '_'); return HEADER_ALIASES[k] ?? k; };
export const normChannel = (c: string) => { const k = c.trim().toLowerCase().replace(/[\s-]+/g, '_'); return CHANNEL_ALIASES[k] ?? k; };

/** RFC 4180 parser: quoted fields, escaped quotes, embedded commas/newlines, CRLF, BOM. `lines[i]` is the 1-based starting line of row i. */
export function parseCsv(input: string): { rows: string[][]; lines: number[] } {
  const text = input.replace(/^\uFEFF/, '');
  const rows: string[][] = [], lines: number[] = [];
  let row: string[] = [], cur = '', q = false, line = 1, start = 1, touched = false;
  const endRow = () => { row.push(cur); cur = ''; if (!(row.length === 1 && row[0].trim() === '')) { rows.push(row); lines.push(start); } row = []; touched = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!touched) { start = line; touched = true; }
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else { if (c === '\n') line++; cur += c; } }
    else if (c === '"' && cur === '') q = true;
    else if (c === ',') { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; line++; endRow(); }
    else cur += c;
  }
  if (q) throw new Error('Unterminated quoted field: the file ends inside a quote.');
  if (touched || cur !== '' || row.length) endRow();
  return { rows, lines };
}

export interface RowError { line: number; reason: string }
export type ParsedUpload =
  | { ok: false; errors: string[] }
  | { ok: true; records: Record<string, string>[]; lines: number[]; structural: RowError[]; ignoredColumns: string[]; totalRows: number };

export function parseUpload(text: string): ParsedUpload {
  if (new TextEncoder().encode(text).length > LIMITS.maxBytes) return { ok: false, errors: [`File is larger than ${LIMITS.maxBytes / 1024 / 1024} MB.`] };
  let parsed; try { parsed = parseCsv(text); } catch (e) { return { ok: false, errors: [(e as Error).message] }; }
  if (!parsed.rows.length) return { ok: false, errors: ['The file is empty.'] };
  const header = parsed.rows[0].map(normHeader);
  const errors: string[] = [];
  const dup = header.filter((h, i) => h && header.indexOf(h) !== i);
  if (dup.length) errors.push(`Duplicate column(s): ${[...new Set(dup)].join(', ')}.`);
  const missing = REQUIRED.filter((r) => !header.includes(r));
  if (missing.length) errors.push(`Missing required column(s): ${missing.join(', ')}. Expected: ${[...REQUIRED, ...OPTIONAL].join(', ')}.`);
  const body = parsed.rows.slice(1);
  if (!body.length) errors.push('The file has a header but no data rows.');
  if (body.length > LIMITS.maxRows) errors.push(`Too many rows: ${body.length} (limit ${LIMITS.maxRows}). Split the file.`);
  if (errors.length) return { ok: false, errors };
  const known = new Set<string>([...REQUIRED, ...OPTIONAL]);
  const records: Record<string, string>[] = [], lines: number[] = [], structural: RowError[] = [];
  body.forEach((r, i) => {
    const line = parsed.lines[i + 1];
    if (r.length !== header.length) { structural.push({ line, reason: `expected ${header.length} columns, found ${r.length}` }); return; }
    const rec: Record<string, string> = {};
    header.forEach((h, k) => { if (known.has(h)) rec[h] = r[k].trim(); });
    rec.channel = normChannel(rec.channel ?? '');
    for (const k of OPTIONAL) if (rec[k] === '') delete rec[k];   // blank optional cells mean "not provided"
    records.push(rec); lines.push(line);
  });
  return { ok: true, records, lines, structural, ignoredColumns: [...new Set(header.filter((h) => h && !known.has(h)))], totalRows: body.length };
}

/** Splits a validated CSV string (preserving exact quoted/multiline rows and header) into chunked CSV strings. */
export function splitCsvIntoChunks(input: string, chunkSize = 500): { header: string; totalDataRows: number; chunks: { chunkIndex: number; startRowNumber: number; csv: string }[] } {
  const parsed = parseCsv(input);
  if (parsed.rows.length <= 1) return { header: '', totalDataRows: 0, chunks: [] };
  const headerCells = parsed.rows[0];
  const headerLine = headerCells.map(csvCell).join(',');
  const body = parsed.rows.slice(1);
  const chunks: { chunkIndex: number; startRowNumber: number; csv: string }[] = [];
  const step = Math.max(1, Math.min(2000, chunkSize));
  for (let i = 0; i < body.length; i += step) {
    const slice = body.slice(i, i + step);
    const bodyText = slice.map((r) => r.map(csvCell).join(',')).join('\n');
    chunks.push({
      chunkIndex: chunks.length,
      startRowNumber: i + 1,
      csv: `${headerLine}\n${bodyText}\n`,
    });
  }
  return { header: headerLine, totalDataRows: body.length, chunks };
}

const csvCell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
/** JSON and manual entry reuse the CSV pipeline: records are converted to CSV text, so every limit and validation rule is identical. */
export function jsonToCsv(text: string): { ok: true; csv: string } | { ok: false; errors: string[] } {
  if (new TextEncoder().encode(text).length > LIMITS.maxBytes) return { ok: false, errors: [`File is larger than ${LIMITS.maxBytes / 1024 / 1024} MB.`] };
  let data: unknown; try { data = JSON.parse(text); } catch { return { ok: false, errors: ['The file is not valid JSON.'] }; }
  const list = Array.isArray(data) ? data : data && typeof data === 'object' && Array.isArray((data as any).records) ? (data as any).records : null;
  if (!list) return { ok: false, errors: ['Expected a JSON array of records, or an object with a "records" array.'] };
  if (!list.length) return { ok: false, errors: ['The file has no records.'] };
  if (list.length > LIMITS.maxRows) return { ok: false, errors: [`Too many rows: ${list.length} (limit ${LIMITS.maxRows}). Split the file.`] };
  const bad = list.findIndex((r: unknown) => !r || typeof r !== 'object' || Array.isArray(r) || Object.values(r as object).some((v) => v !== null && typeof v !== 'string' && typeof v !== 'number'));
  if (bad >= 0) return { ok: false, errors: [`Record ${bad + 1} must be an object whose values are text or numbers.`] };
  const header = [...new Set<string>([...REQUIRED, ...OPTIONAL, ...list.flatMap((r: object) => Object.keys(r).map(normHeader))])].filter(Boolean);
  const rows = list.map((r: Record<string, unknown>) => { const m = new Map(Object.entries(r).map(([k, v]) => [normHeader(k), v])); return header.map((h) => csvCell(String(m.get(h) ?? ''))).join(','); });
  return { ok: true, csv: [header.join(','), ...rows].join('\n') + '\n' };
}
