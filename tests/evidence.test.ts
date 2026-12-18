import { describe, it, expect } from 'vitest';
import { validateEvidenceFile, sniffMime, safeFileName, evidencePath, MAX_EVIDENCE_BYTES } from '@/lib/evidence';
const bytes = (...v: number[]) => new Uint8Array(v);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0); const JPG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0); const PDF = new TextEncoder().encode('%PDF-1.7\n...');
const f = (name: string, b: Uint8Array) => validateEvidenceFile({ name, size: b.length, bytes: b });
describe('evidence file validation', () => {
  it('accepts real PNG/JPEG/PDF/text whose extension matches the content', () => {
    expect(f('a.png', PNG)).toMatchObject({ ok: true, mime: 'image/png' }); expect(f('a.JPG', JPG)).toMatchObject({ ok: true, mime: 'image/jpeg' });
    expect(f('r.pdf', PDF)).toMatchObject({ ok: true, mime: 'application/pdf' }); expect(f('note.txt', new TextEncoder().encode('Technician note ✓'))).toMatchObject({ ok: true, mime: 'text/plain' });
  });
  it('rejects a renamed executable and a mismatched extension', () => {
    expect(f('virus.png', bytes(0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 0))).toMatchObject({ ok: false });   // MZ header, binary
    expect(f('photo.pdf', PNG)).toMatchObject({ ok: false, error: expect.stringContaining('does not match') });
    expect(f('noext', PNG)).toMatchObject({ ok: false });
  });
  it('rejects empty and oversize files at the 10 MB boundary', () => {
    expect(f('a.png', new Uint8Array())).toMatchObject({ ok: false });
    const big = new Uint8Array(MAX_EVIDENCE_BYTES + 1); big.set(PNG); expect(f('a.png', big)).toMatchObject({ ok: false, error: expect.stringContaining('10 MB') });
    const ok = new Uint8Array(MAX_EVIDENCE_BYTES); ok.set(PNG); expect(f('a.png', ok).ok).toBe(true);
  });
  it('rejects HTML/SVG/script content disguised as text only if binary; SVG is not an allowed type', () => { expect(sniffMime(new TextEncoder().encode('<svg onload=alert(1)>'))).toBe('text/plain'); expect(f('x.svg', new TextEncoder().encode('<svg/>'))).toMatchObject({ ok: false }); });
  it('sanitises file names and keeps storage paths inside the incident folder', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd'); expect(safeFileName('..\\..\\win.ini')).toBe('win.ini'); expect(safeFileName('my photo (1).png')).toBe('my_photo_1.png');
    expect(safeFileName('.....')).toBe('file');
    const p = evidencePath('11111111-1111-1111-1111-111111111111', 'u', '../x.png'); expect(p).toBe('11111111-1111-1111-1111-111111111111/u-x.png'); expect(p).not.toContain('..');
  });
});
