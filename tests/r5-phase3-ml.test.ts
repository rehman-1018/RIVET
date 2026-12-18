import { describe, it, expect } from 'vitest';
import { classifyR5Feedback, R5_MODEL_VERSION } from '@/lib/r5-classifier';
import { processFeedback, toBatchPayload } from '@/pipeline';

const STORES = [
  { store_code: 'ST-NWRDO', store_name: 'Saffron Hyper Kothrud', region: 'West' },
  { store_code: 'ST-EVSEI', store_name: 'Saffron Express Vashi', region: 'West' },
  { store_code: 'ST-D69EG', store_name: 'Saffron Market Kankarbagh', region: 'East' },
];

describe('Phase 3 — Automatic R5 33-Class ML, Policy Severity Floors & Actionability', () => {
  it('routes all 33 official R5 categories including code-mixed Hinglish, Tamil, Marathi & retail terms', () => {
    const samples: [string, string, string][] = [
      ['IT01', 'Waited 40 min at billing counter, only 2 counters open', 'Store Ops'],
      ['IT02', 'Understaffed produce section, nobody in fruits section to weigh', 'HR'],
      ['IT03', 'Asked for ragi flour, staff just shrugged and ignored customer', 'HR'],
      ['IT04', 'Billing staff shouted and used abusive language at counter 2', 'HR'],
      ['IT05', 'Salary not credited yet and weekly off cancelled for 2 staff', 'HR'],
      ['IT06', 'Cockroach near bakery counter and foul smell near washroom', 'Store Ops'],
      ['IT07', 'Cartons lying in aisle 4, store untidy and cluttered shelves', 'Store Ops'],
      ['IT08', 'Wet floor near entrance with exposed wire and no caution board', 'Store Ops'],
      ['IT09', 'Water dripping from ceiling roof leak onto atta shelf', 'Store Ops'],
      ['IT10', 'Ice cream frzr not cooling, curd sour and dairy warm', 'Store Ops'],
      ['IT11', 'AC not working in main aisle and weighing scale showing error', 'Store Ops'],
      ['IT12', 'Charged Rs 15 for carry bag without asking during packing', 'Store Ops'],
      ['IT13', 'Parking full and store closed at 9:30 before store timing', 'Store Ops'],
      ['IT14', 'Milk oos by 9 am again, empty shelves in Kothrud', 'Supply Chain'],
      ['IT15', 'F&V wastage adhigam, guavas azhugudhu and tomatoes rotten', 'Supply Chain'],
      ['IT16', 'Bread past expiry on shelf, FEFO stock rotation missed', 'Store Ops'],
      ['IT17', 'Found small stone and lohe ka tukda inside rice packet', 'Merchandising'],
      ['IT18', 'Green veg dot on eggless cake label with undeclared sesame allergen', 'Merchandising'],
      ['IT19', 'Shelf price tag said Rs 99 but billed Rs 120 MRP mismatch', 'Merchandising'],
      ['IT20', 'Buy 1 get 1 shampoo offer not applied at billing', 'Merchandising'],
      ['IT21', 'Saffron Select atta quality poor, hard rotis from own brand packet', 'Merchandising'],
      ['IT22', 'Please keep Jain products and sugar-free range in assortment', 'Merchandising'],
      ['IT23', 'Ordered for 7-9 pm slot, delivery came next morning delayed', 'Supply Chain'],
      ['IT24', '2 items missing from online order and got toned instead of full cream milk', 'Supply Chain'],
      ['IT25', 'Oil pouch leaked all over delivery bag and 4 eggs broken', 'Supply Chain'],
      ['IT26', 'App crashes at checkout and OTP not coming [inaudible]', 'Digital'],
      ['IT27', 'Money debited Rs 1930 via UPI but order failed', 'Digital'],
      ['IT28', 'Refund pending for 12 days after returning damaged item', 'Digital'],
      ['IT29', 'Saffron Rewards points missing from last 3 bills and coupon failed', 'Digital'],
      ['IT30', 'Milk scanned twice at counter and billed wrong weight 2 kg onions', 'Store Ops'],
      ['NI01', 'Great store, friendly staff helped mummy, very accha experience!', 'None (not actionable)'],
      ['NI02', 'When will you open a branch in Wakad? Handover done, all ok.', 'None (not actionable)'],
      ['NI03', 'Earn 5000 daily from home click link on telegram', 'None (not actionable)'],
    ];

    for (const [expectedId, text, expectedOwner] of samples) {
      const pred = classifyR5Feedback({ text, storeCode: 'ST-NWRDO', stores: STORES });
      expect(pred.issue_type_id, text).toBe(expectedId);
      expect(pred.owner_function, text).toBe(expectedOwner);
      expect(pred.model_version).toBe(R5_MODEL_VERSION);
    }
  });

  it('enforces official severity floors and critical harm escalation rules', () => {
    const it27 = classifyR5Feedback({ text: 'UPI failed and money debited Rs 500 at checkout', storeCode: 'ST-NWRDO', stores: STORES });
    expect(['medium', 'high']).toContain(it27.severity);

    const it18High = classifyR5Feedback({ text: 'Wrong veg dot mark and undeclared allergen on label', storeCode: 'ST-NWRDO', stores: STORES });
    expect(it18High.severity).toBe('high');

    const it16Crit = classifyR5Feedback({
      text: 'Agent: namaste Customer: expired cornflakes khane se beemar pad gaya hospital jana pada [inaudible]',
      channel: 'call_centre_ticket',
      storeCode: 'ST-EVSEI',
      stores: STORES,
    });
    expect(it16Crit.issue_type_id).toBe('IT16');
    expect(it16Crit.severity).toBe('critical');
    expect(it16Crit.actionable_flag).toBe(1);
  });

  it('enforces all 3 official actionability criteria (non-NI, specificity, routability)', () => {
    // 1. Non-issue -> 0
    const ni = classifyR5Feedback({ text: 'Great store and fresh veggies today!', storeCode: 'ST-NWRDO', stores: STORES });
    expect(ni.actionable_flag).toBe(0);

    // 2. Generic rant without concrete details -> 0 even with store_id
    const rant = classifyR5Feedback({ text: 'app is useless', storeCode: 'ST-NWRDO', stores: STORES });
    expect(rant.issue_type_id).toBe('IT26');
    expect(rant.actionable_flag).toBe(0);

    // 3a. Physical issue with missing store_id and no locality -> 0 (not routable)
    const unroutable = classifyR5Feedback({ text: 'Toor dal out of stock for a week at aisle 3', storeCode: '', stores: STORES });
    expect(unroutable.issue_type_id).toBe('IT14');
    expect(unroutable.actionable_flag).toBe(0);

    // 3b. Physical issue with missing store_id BUT locality named in text -> 1
    const locRoutable = classifyR5Feedback({ text: 'Toor dal out of stock at Saffron Market Kankarbagh', storeCode: '', stores: STORES });
    expect(locRoutable.issue_type_id).toBe('IT14');
    expect(locRoutable.inferred_store_code).toBe('ST-D69EG');
    expect(locRoutable.actionable_flag).toBe(1);

    // 3c. Digital/delivery issue IT23..IT29 routable even with empty store_id
    const digital = classifyR5Feedback({ text: 'Money debited Rs 1200 via UPI but order failed on checkout', storeCode: '', stores: STORES });
    expect(digital.issue_type_id).toBe('IT27');
    expect(digital.actionable_flag).toBe(1);
  });

  it('runs R5 classification automatically inside processFeedback and populates batch payload', () => {
    const res = processFeedback(
      [
        {
          external_id: 'R5-AUTO-1',
          store_code: 'ST-EVSEI',
          channel: 'staff_shift_note',
          text: 'Ice cream frzr not cooling, curd sour since GRN morning check',
          timestamp: '2026-04-02T10:00:00Z',
        },
      ],
      STORES,
    );
    expect(res.items).toHaveLength(1);
    expect(res.items[0].issue_type_id).toBe('IT10');
    expect(res.items[0].owner_function).toBe('Store Ops');
    expect(res.items[0].actionable_flag).toBe(1);
    expect(res.items[0].model_version).toBe(R5_MODEL_VERSION);

    const payload = toBatchPayload(res, { file_name: 'auto.csv', source: 'api', is_demo: false });
    expect(payload.feedback[0].issue_type_id).toBe('IT10');
    expect(payload.feedback[0].actionable_flag).toBe(1);
    expect(payload.feedback[0].model_version).toBe(R5_MODEL_VERSION);
  });
});
