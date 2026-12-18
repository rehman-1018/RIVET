import { describe, it, expect, beforeAll } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { parseCsv, parseUpload, TEMPLATE_CSV, LIMITS, jsonToCsv } from '@/lib/csv';
import { previewUpload, commitUpload } from '@/lib/upload';
import { makeDb, pgUploadDeps, q, END } from './helpers/pg';

describe('CSV parsing', () => {
  it('handles quotes, embedded commas/newlines, escaped quotes, CRLF and BOM, with start line numbers', () => {
    const r = parseCsv('\uFEFFa,b\r\n"x, y","he said ""hi"""\r\n"multi\nline",z\r\n\r\nlast,row');
    expect(r.rows).toEqual([['a', 'b'], ['x, y', 'he said "hi"'], ['multi\nline', 'z'], ['last', 'row']]);
    expect(r.lines).toEqual([1, 2, 3, 6]);
  });
  it('rejects an unterminated quote', () => expect(() => parseCsv('a,b\n"oops,1')).toThrow(/Unterminated/));
});

describe('header validation and mapping', () => {
  it('reports missing required columns and duplicates', () => {
    expect(parseUpload('store_code,text\nDEL-01,x')).toMatchObject({ ok: false, errors: [expect.stringContaining('channel, timestamp')] });
    expect(parseUpload('store_code,channel,text,timestamp,text\n')).toMatchObject({ ok: false });
    expect(parseUpload('')).toEqual({ ok: false, errors: ['The file is empty.'] });
    expect(parseUpload('store_code,channel,text,timestamp\n')).toMatchObject({ ok: false, errors: ['The file has a header but no data rows.'] });
  });
  it('accepts header and channel aliases, ignores unknown columns, flags ragged rows by line', () => {
    const p = parseUpload('Store,Source,Message,Date,Notes\nDEL-01,review,"slow, very",2026-11-01T10:00:00Z,x\nDEL-01,call\n');
    expect(p.ok && p.records[0]).toMatchObject({ store_code: 'DEL-01', channel: 'online_review', text: 'slow, very', timestamp: '2026-11-01T10:00:00Z' });
    expect(p.ok && p.ignoredColumns).toEqual(['notes']);
    expect(p.ok && p.structural).toEqual([{ line: 3, reason: 'expected 5 columns, found 2' }]);
  });
  it('enforces size and row limits', () => {
    expect(parseUpload('x'.repeat(LIMITS.maxBytes + 1))).toMatchObject({ ok: false });
    const big = 'store_code,channel,text,timestamp\n' + 'DEL-01,staff_note,a,2026-11-01T10:00:00Z\n'.repeat(LIMITS.maxRows + 1);
    expect(parseUpload(big)).toMatchObject({ ok: false, errors: [expect.stringContaining('Too many rows')] });
  });
});

describe('preview and commit against the real schema', () => {
  let db: PGlite; let deps: ReturnType<typeof pgUploadDeps>;
  beforeAll(async () => { ({ db } = await makeDb()); deps = pgUploadDeps(db); }, 90000);
  const H = (h: number) => new Date(END + h * 36e5).toISOString();
  const csv = (lines: string[]) => 'store_code,channel,text,timestamp,rating,external_id\n' + lines.join('\n') + '\n';

  it('the downloadable template is itself a valid upload', async () => {
    const p: any = await previewUpload(deps, TEMPLATE_CSV);
    expect(p).toMatchObject({ ok: true, totalRows: 2, accepted: 2, rejectedCount: 0, willSave: 2 });
  });
  it('preview reports row-level errors with line numbers and categorises duplicates, without writing', async () => {
    const before = (await q(db, 'select count(*)::int c from feedback'))[0].c;
    const text = csv([
      `NOPE-9,staff_note,POS down,${H(1)},,`, `DEL-01,fax,hello there,${H(2)},,`, `DEL-01,staff_note,   ,${H(3)},,`, `DEL-01,staff_note,ok text,not-a-date,,`, `DEL-01,staff_note,rated,${H(4)},9,`,
      `DEL-01,staff_note,Lift not working again,${H(5)},,`, `DEL-01,staff_note,Lift not working again,${H(5)},,`, `DEL-01,staff_note,Lift not working again!!,${H(6)},,`,
    ]);
    const p: any = await previewUpload(deps, text);
    expect(p.ok).toBe(true);
    expect(p.totalRows).toBe(8);
    expect(p.rejected.map((r: any) => r.line)).toEqual([2, 3, 4, 5, 6]);
    expect(p.rejected[0].reason).toMatch(/unknown store_code/); expect(p.rejected[1].reason).toMatch(/channel/); expect(p.rejected[3].reason).toMatch(/timestamp/);
    expect(p.duplicatesInFile).toBe(1); expect(p.nearDuplicates).toBe(1);
    expect(p.accepted + p.rejectedCount + p.duplicatesInFile).toBe(p.totalRows);   // every row accounted for
    expect((await q(db, 'select count(*)::int c from feedback'))[0].c).toBe(before);
  });
  it('commit saves only new rows, counts correctly, and is idempotent on re-upload', async () => {
    const text = csv([`DEL-01,staff_note,Lift not working again,${H(5)},,UP-1`, `DEL-01,call_transcript,Lift stuck again customers upset,${H(6)},,UP-2`, `NOPE-9,staff_note,bad store,${H(7)},,UP-3`]);
    const before = (await q(db, 'select count(*)::int c from feedback'))[0].c;
    const a: any = await commitUpload(deps, text, { fileName: 'u.csv' });
    expect(a).toMatchObject({ ok: true, saved: 2, alreadyPresent: 0, rejected: 1 });
    expect((await q(db, 'select count(*)::int c from feedback'))[0].c).toBe(before + 2);
    const job = (await q(db, `select * from ingestion_jobs where id=$1`, [a.jobId]))[0];
    expect(job).toMatchObject({ file_name: 'u.csv', source: 'csv', records_processed: 3, records_saved: 2, records_rejected: 1, status: 'completed' });
    expect(job.errors[0]).toMatchObject({ line: 4 });
    const b: any = await commitUpload(deps, text, { fileName: 'u.csv' });
    expect(b).toMatchObject({ ok: true, saved: 0, newIncidents: 0 });
    expect((await q(db, 'select count(*)::int c from feedback'))[0].c).toBe(before + 2);
    const p: any = await previewUpload(deps, text); expect(p.alreadyInDb).toBe(2); expect(p.willSave).toBe(0);
  });
  it('a JSON import and a manual entry go through the same pipeline and record their source', async () => {
    const json = JSON.stringify([{ store_code: 'DEL-01', channel: 'staff_note', text: 'Trolley wheels jammed near entrance json', timestamp: H(60), external_id: 'J-1' }, { store_code: 'NOPE-1', channel: 'staff_note', text: 'unknown store', timestamp: H(61) }]);
    const c: any = jsonToCsv(json); expect(c.ok).toBe(true);
    const a: any = await commitUpload(deps, c.csv, { fileName: 'r.json', source: 'json' });
    expect(a).toMatchObject({ ok: true, saved: 1, rejected: 1 });
    expect((await q(db, 'select source from ingestion_jobs where id=$1', [a.jobId]))[0].source).toBe('json');
    const m: any = jsonToCsv(JSON.stringify([{ store_code: 'DEL-01', channel: 'call_transcript', text: 'Caller reports trolley area blocked manual', timestamp: H(62) }]));
    const b: any = await commitUpload(deps, m.csv, { fileName: 'manual-entry', source: 'manual' });
    expect(b).toMatchObject({ ok: true, saved: 1 });
    expect((await q(db, 'select source from ingestion_jobs where id=$1', [b.jobId]))[0].source).toBe('manual');
    const again: any = await commitUpload(deps, c.csv, { fileName: 'r.json', source: 'json' });
    expect(again).toMatchObject({ ok: true, saved: 0 });   // idempotent, like CSV
  });
  it('uses stored history: three cross-channel reports at a quiet store create a signal incident', async () => {
    const text = csv([
      `AMD-01,staff_note,Freezer 3 not cooling ice cream melted,${H(30)},,N1`, `AMD-01,call_transcript,customer says chiller not cooling dairy warm,${H(33)},,N2`, `AMD-01,online_review,Fridge broken milk spoil here,${H(36)},,N3`,
    ]);
    const out: any = await commitUpload(deps, text, { fileName: 'burst.csv' });
    expect(out).toMatchObject({ ok: true, saved: 3, newIncidents: 1, newSignals: 1 });
    const i = (await q(db, `select i.is_signal, i.severity, i.baseline_source, (select count(*)::int from incident_feedback f where f.incident_id=i.id) links from incidents i join stores s on s.id=i.store_id where s.store_code='AMD-01'`))[0];
    expect(i).toMatchObject({ is_signal: true, severity: 'critical', baseline_source: 'store', links: 3 });
  });
  it('a failed ingest persists nothing (atomic) and a fully invalid file is refused', async () => {
    const before = { f: (await q(db, 'select count(*)::int c from feedback'))[0].c, j: (await q(db, 'select count(*)::int c from ingestion_jobs'))[0].c };
    await expect(commitUpload(pgUploadDeps(db, { failIngest: true }), csv([`DEL-02,staff_note,Another unique complaint about queue,${H(50)},,Z1`]), { fileName: 'f.csv' })).rejects.toThrow('simulated');
    expect(await commitUpload(deps, csv([`NOPE,staff_note,x,${H(1)},,`]), { fileName: 'bad.csv' })).toMatchObject({ ok: false });
    expect(await commitUpload(deps, 'a,b\n1,2', { fileName: 'h.csv' })).toMatchObject({ ok: false });
    expect({ f: (await q(db, 'select count(*)::int c from feedback'))[0].c, j: (await q(db, 'select count(*)::int c from ingestion_jobs'))[0].c }).toEqual(before);
  });
});

describe('JSON and manual input reuse the CSV rules', () => {
  const rec = { store_code: 'BLR-02', channel: 'Staff Note', text: 'POS, "terminal" down\nagain', timestamp: '2026-11-20T10:30:00Z', rating: 2, extra: 'x' };
  it('converts arrays and {records} to CSV that parses back identically (quotes, commas, newlines, aliases)', () => {
    for (const input of [JSON.stringify([rec]), JSON.stringify({ records: [rec] })]) {
      const c = jsonToCsv(input); expect(c.ok).toBe(true);
      const p = parseUpload((c as any).csv); expect(p.ok).toBe(true);
      expect((p as any).records[0]).toMatchObject({ store_code: 'BLR-02', channel: 'staff_note', text: 'POS, "terminal" down\nagain', rating: '2' });
      expect((p as any).ignoredColumns).toEqual(['extra']);
    }
  });
  it('rejects malformed JSON, wrong shapes, nested values, empty and oversized input', () => {
    expect(jsonToCsv('{nope')).toMatchObject({ ok: false });
    expect(jsonToCsv('{"a":1}')).toMatchObject({ ok: false });
    expect(jsonToCsv('[]')).toMatchObject({ ok: false });
    expect(jsonToCsv('[{"text":{"x":1}}]')).toMatchObject({ ok: false, errors: [expect.stringContaining('Record 1')] });
    expect(jsonToCsv('[1]')).toMatchObject({ ok: false });
    expect(jsonToCsv(JSON.stringify(Array(5001).fill(rec)))).toMatchObject({ ok: false, errors: [expect.stringContaining('Too many rows')] });
  });
});
