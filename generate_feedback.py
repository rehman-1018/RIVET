#!/usr/bin/env python3
"""Generates synthetic retail feedback for RIVET. Usage: python3 generate_feedback.py [rows]  (default 40000)"""
import csv, random, sys
from datetime import datetime, timedelta, timezone

N = int(sys.argv[1]) if len(sys.argv) > 1 else 40000
random.seed(42)
CITIES = {'BLR': 'Bengaluru', 'HYD': 'Hyderabad', 'CHE': 'Chennai', 'MUM': 'Mumbai', 'PUN': 'Pune', 'DEL': 'Delhi', 'KOL': 'Kolkata', 'AHM': 'Ahmedabad'}
STORES = [f'{c}-{n:02d}' for c in CITIES for n in range(1, 6)]   # 40 stores

# (category, weight, [templates])
T = [
 ('billing', 14, ["UPI payment failed twice at the counter", "Billing machine hang ho gaya, bahut der lagi", "Charged twice for the same bill, please refund",
                  "POS not working at counter {n}, customers leaving", "Card machine declined my card but money got deducted"]),
 ('queue', 12, ["Very long queue at checkout, only one counter open", "Checkout me 30 minute lag gaye", "Waited 25 minutes to pay, staff are slow", "Need more billing counters on weekends"]),
 ('stock', 12, ["Milk and curd out of stock again today", "Aata aur dal available nahi tha", "Shelves empty in the vegetable section", "Item I came for is never in stock"]),
 ('quality', 9, ["Bought vegetables that were rotten", "Packet was expired, check your dates", "Fruits quality bahut kharab thi", "Bread was stale when I opened it"]),
 ('staff', 9, ["Staff was rude when I asked for help", "Billing staff ne properly baat nahi ki", "Helpful and polite staff at the counter", "Nobody available on the floor to guide"]),
 ('cleanliness', 7, ["Floor was dirty and wet near entrance", "Washroom very unclean", "Store clean and well organised today"]),
 ('ac', 5, ["AC is not working, store is very hot", "Itni garmi hai store me, AC band hai", "Store temperature too cold"]),
 ('fridge', 5, ["Freezer not cooling, ice cream melted", "Dairy fridge is warm, milk is not cold", "Refrigerator display broken since morning"]),
 ('pricing', 6, ["Shelf price and billing price are different", "MRP se zyada charge kiya billing me", "Offer price not applied at checkout"]),
 ('delivery', 6, ["Home delivery arrived 2 hours late", "Order delivered with missing items", "Delivery boy cancelled without informing"]),
 ('app', 5, ["App crashed while placing the order", "App me payment fail ho raha hai", "Cannot apply coupon in the app"]),
 ('praise', 10, ["Great store, everything available", "Quick checkout and friendly staff", "Good offers this week, happy with shopping", "Bahut accha experience raha"]),
]
CH = [('online_review', 38), ('app_feedback', 24), ('staff_note', 22), ('call_transcript', 16)]
cats, w = [t[0] for t in T], [t[1] for t in T]
end = datetime(2026, 12, 1, 20, 0, tzinfo=timezone.utc); days = 60
# planted problems: (store, category, start_day_offset_from_end, length, extra rows)
PLANTED = [('BLR-02', 'billing', 6, 4, 150), ('CHE-03', 'fridge', 9, 5, 120), ('PUN-02', 'ac', 5, 4, 110), ('MUM-04', 'stock', 4, 3, 100)]

def make(store, cat, ts):
    tpl = random.choice(next(t[2] for t in T if t[0] == cat)).format(n=random.randint(1, 6))
    ch = random.choices([c for c, _ in CH], [x for _, x in CH])[0]
    rating = ''
    if ch in ('online_review', 'app_feedback'):
        rating = str(random.choice([5, 4, 5]) if cat == 'praise' else random.choice([1, 2, 2, 3]))
    return [store, ch, tpl, ts.strftime('%Y-%m-%dT%H:%M:%SZ'), rating]

rows = []
base = N - sum(p[4] for p in PLANTED)
for _ in range(base):
    ts = end - timedelta(seconds=random.randint(0, days * 86400))
    rows.append(make(random.choice(STORES), random.choices(cats, w)[0], ts))
for store, cat, off, length, extra in PLANTED:
    for _ in range(extra):
        ts = end - timedelta(days=off) + timedelta(seconds=random.randint(0, length * 86400))
        rows.append(make(store, cat, ts))
random.shuffle(rows)
for i, r in enumerate(rows, 1): r.append(f'SYN-{i:06d}')   # unique external_id
with open('feedback_40000.csv', 'w', newline='', encoding='utf-8') as f:
    wr = csv.writer(f); wr.writerow(['store_code', 'channel', 'text', 'timestamp', 'rating', 'external_id']); wr.writerows(rows)
print(f'Wrote feedback_40000.csv with {len(rows)} rows across {len(STORES)} stores')