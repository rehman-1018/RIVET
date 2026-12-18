#!/usr/bin/env python3
"""
Prepare a big feedback CSV for RIVET.

Usage:  python3 prepare_dataset.py my_40000_feedbacks.csv

Creates a folder  rivet_import/  containing:
  - part_01.csv, part_02.csv ...  (each < 900 KB and <= 4000 rows, so the app accepts them)
  - stores.sql                    (INSERT statements for every store_code found in your data)
  - report.txt                    (what was read / skipped)
Required columns (names are auto-matched): store_code, channel, text, timestamp. Optional: rating, external_id.
"""
import csv, io, os, sys, re
from datetime import datetime, timezone

MAX_ROWS, MAX_BYTES = 4000, 900 * 1024
ALIASES = {'store': 'store_code', 'storecode': 'store_code', 'store_id': 'store_code', 'message': 'text', 'comment': 'text',
           'feedback': 'text', 'original_text': 'text', 'date': 'timestamp', 'time': 'timestamp', 'datetime': 'timestamp',
           'created_at': 'timestamp', 'source': 'channel', 'id': 'external_id'}
CHANNELS = {'review': 'online_review', 'online': 'online_review', 'app': 'app_feedback', 'in_app': 'app_feedback',
            'staff': 'staff_note', 'shift_note': 'staff_note', 'call': 'call_transcript', 'call_center': 'call_transcript',
            'transcript': 'call_transcript'}
VALID = {'online_review', 'app_feedback', 'staff_note', 'call_transcript'}
OUT_COLS = ['store_code', 'channel', 'text', 'timestamp', 'rating', 'external_id']

def norm(h): k = re.sub(r'[\s-]+', '_', h.strip().lower()); return ALIASES.get(k, k)

def to_iso(v):
    v = v.strip()
    if not v: return None
    try:
        d = datetime.fromisoformat(v.replace('Z', '+00:00'))
    except ValueError:
        for f in ('%d-%m-%Y %H:%M', '%d/%m/%Y %H:%M', '%d-%m-%Y', '%d/%m/%Y', '%m/%d/%Y %H:%M', '%Y/%m/%d %H:%M:%S'):
            try: d = datetime.strptime(v, f); break
            except ValueError: d = None
        if d is None: return None
    if d.tzinfo is None: d = d.replace(tzinfo=timezone.utc)
    return d.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def main(path):
    with open(path, newline='', encoding='utf-8-sig') as f:
        rd = csv.reader(f); header = [norm(h) for h in next(rd)]
        missing = [c for c in ('store_code', 'channel', 'text', 'timestamp') if c not in header]
        if missing: sys.exit(f'Missing required column(s): {missing}. Found: {header}')
        idx = {c: header.index(c) for c in OUT_COLS if c in header}
        rows, skipped, stores = [], [], set()
        for n, r in enumerate(rd, start=2):
            if len(r) != len(header): skipped.append((n, 'wrong column count')); continue
            g = lambda c: r[idx[c]].strip() if c in idx else ''
            ch = re.sub(r'[\s-]+', '_', g('channel').lower()); ch = CHANNELS.get(ch, ch)
            ts, text, sc = to_iso(g('timestamp')), g('text')[:2000], g('store_code')
            if not sc: skipped.append((n, 'empty store_code')); continue
            if ch not in VALID: skipped.append((n, f'bad channel {ch!r}')); continue
            if not text: skipped.append((n, 'empty text')); continue
            if not ts: skipped.append((n, 'unreadable timestamp')); continue
            rating = g('rating')
            if rating and not rating.isdigit(): rating = ''
            rows.append([sc, ch, text, ts, rating, g('external_id')]); stores.add(sc)
    rows.sort(key=lambda x: x[3])  # oldest first, so pattern detection sees history in order
    out = 'rivet_import'; os.makedirs(out, exist_ok=True)
    parts, cur, size = [], [], 0
    for r in rows:
        b = len((','.join('"' + c.replace('"', '""') + '"' for c in r) + '\r\n').encode())
        if cur and (len(cur) >= MAX_ROWS or size + b > MAX_BYTES): parts.append(cur); cur, size = [], 0
        cur.append(r); size += b
    if cur: parts.append(cur)
    for i, p in enumerate(parts, 1):
        with open(f'{out}/part_{i:02d}.csv', 'w', newline='', encoding='utf-8') as f:
            w = csv.writer(f); w.writerow(OUT_COLS); w.writerows(p)
    q = lambda s: "'" + s.replace("'", "''") + "'"
    with open(f'{out}/stores.sql', 'w', encoding='utf-8') as f:
        f.write('-- Edit store_name / region / city if you like, then run in Supabase SQL Editor BEFORE importing.\n')
        f.write('insert into public.stores (store_code, store_name, region, city, is_demo) values\n')
        f.write(',\n'.join(f"  ({q(s)}, {q(s)}, 'Unknown', 'Unknown', false)" for s in sorted(stores)))
        f.write('\non conflict (store_code) do nothing;\n')
    with open(f'{out}/report.txt', 'w') as f:
        f.write(f'Valid rows: {len(rows)}\nSkipped: {len(skipped)}\nStores: {len(stores)}\nFiles: {len(parts)}\n\n')
        f.writelines(f'line {n}: {why}\n' for n, why in skipped[:500])
    print(f'Valid rows: {len(rows)} | skipped: {len(skipped)} | stores: {len(stores)} | files: {len(parts)}\nOutput in ./{out}/')

if __name__ == '__main__':
    if len(sys.argv) != 2: sys.exit(__doc__)
    main(sys.argv[1])