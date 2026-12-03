import test from 'tape';
import { nameSimilarity } from '../common/fuzzy';
import { parseVoiceCommand, VoiceContext } from '../voice/parseCommand';

const context: VoiceContext = {
  today: '2026-12-03',
  parties: [
    { name: 'Sharma Traders', role: 'Customer' },
    { name: 'Shah Brothers', role: 'Customer' },
    { name: 'Gupta Steel Suppliers', role: 'Supplier' },
    { name: 'Verma & Sons Pvt Ltd', role: 'Both' },
  ],
  items: [
    { name: 'Cement', unit: 'Bag', rate: 360 },
    { name: 'TMT Bar 12mm', unit: 'Kg' },
    { name: 'River Sand', unit: 'Tonne' },
    { name: 'Salt and Pepper Mix', unit: 'Unit' },
  ],
};

test('fuzzy names tolerate speech spellings', (t) => {
  t.ok(nameSimilarity('sharmaa trader', 'Sharma Traders') > 0.9);
  t.ok(nameSimilarity('verma and sons', 'Verma & Sons Pvt Ltd') > 0.9);
  t.ok(nameSimilarity('shah brothers', 'Sharma Traders') < 0.87);
  t.end();
});

test('sales invoice with items and GST', (t) => {
  const draft = parseVoiceCommand(
    'Sales invoice to Sharma Traders, 10 bags cement at 350, 18% GST',
    context
  );
  t.equal(draft.type, 'SalesInvoice');
  t.equal(draft.party.name, 'Sharma Traders');
  t.equal(draft.taxRate, 18);
  t.equal(draft.date, '2026-12-03');
  t.deepEqual(
    draft.lines.map((l) => [l.item, l.qty, l.rate, l.unit]),
    [['Cement', 10, 350, 'Bag']]
  );
  t.deepEqual(draft.warnings, []);
  t.end();
});

test('Whisper style punctuation', (t) => {
  const draft = parseVoiceCommand(
    'Sales invoice to Sharma Traders. 10 bags of cement at ₹350 each. 18% GST.',
    context
  );
  t.deepEqual(
    [draft.type, draft.party.name, draft.taxRate],
    ['SalesInvoice', 'Sharma Traders', 18]
  );
  t.deepEqual(
    draft.lines.map((l) => [l.item, l.qty, l.rate]),
    [['Cement', 10, 350]]
  );
  t.deepEqual(draft.warnings, []);
  t.end();
});

test('spoken numbers, several items, and a misheard party', (t) => {
  const draft = parseVoiceCommand(
    'make a bill for sharmaa trader ten bags of cement at three hundred fifty and two tons river sand at rupees 1800 per ton, gst 5 percent, yesterday',
    context
  );
  t.equal(draft.type, 'SalesInvoice', 'customer role decides when no keyword');
  t.equal(draft.party.name, 'Sharma Traders');
  t.equal(draft.taxRate, 5);
  t.equal(draft.date, '2026-12-02');
  t.deepEqual(
    draft.lines.map((l) => [l.item, l.qty, l.rate]),
    [
      ['Cement', 10, 350],
      ['River Sand', 2, 1800],
    ]
  );
  t.end();
});

test('purchase with IGST, a date and an inclusive rate', (t) => {
  const draft = parseVoiceCommand(
    'Purchase from Gupta Steel, 500 kg TMT bar 12 mm @ ₹62 including GST, IGST 18%, on 28th November',
    context
  );
  t.equal(draft.type, 'PurchaseInvoice');
  t.equal(draft.party.name, 'Gupta Steel Suppliers');
  t.equal(draft.interState, true);
  t.equal(draft.ratesIncludeTax, true);
  t.equal(draft.taxRate, 18);
  t.equal(draft.date, '2026-11-28');
  t.deepEqual(
    draft.lines.map((l) => [l.item, l.qty, l.rate, l.unit]),
    [['TMT Bar 12mm', 500, 62, 'Kg']]
  );
  t.end();
});

test('item names containing "and" stay whole', (t) => {
  const draft = parseVoiceCommand(
    'sale to Verma and Sons, 4 salt and pepper mix at 120',
    context
  );
  t.equal(draft.party.name, 'Verma & Sons Pvt Ltd');
  t.deepEqual(
    draft.lines.map((l) => [l.item, l.qty, l.rate]),
    [['Salt and Pepper Mix', 4, 120]]
  );
  t.end();
});

test('Hinglish purchase', (t) => {
  const draft = parseVoiceCommand(
    'Gupta Steel se 20 bori cement kharida 340 ka bhav, without GST',
    context
  );
  t.equal(draft.type, 'PurchaseInvoice');
  t.equal(draft.party.name, 'Gupta Steel Suppliers');
  t.equal(draft.taxRate, 0);
  t.deepEqual(
    draft.lines.map((l) => [l.item, l.qty, l.rate, l.unit]),
    [['Cement', 20, 340, 'Bag']]
  );
  t.end();
});

test('payments received and made', (t) => {
  const receipt = parseVoiceCommand(
    'received 25,000 from Shah Brothers by UPI',
    context
  );
  t.deepEqual(
    [receipt.type, receipt.party.name, receipt.amount, receipt.paymentMode],
    ['PaymentReceive', 'Shah Brothers', 25000, 'Bank']
  );
  const paid = parseVoiceCommand(
    'paid Gupta Steel five thousand in cash',
    context
  );
  t.deepEqual(
    [paid.type, paid.party.name, paid.amount, paid.paymentMode],
    ['PaymentPay', 'Gupta Steel Suppliers', 5000, 'Cash']
  );
  t.end();
});

test('unknown names and missing rates become warnings, not guesses', (t) => {
  const draft = parseVoiceCommand(
    'sales invoice to Kapoor Electricals, 3 ceiling fans',
    context
  );
  t.equal(draft.party.name, null);
  t.equal(draft.party.heard, 'kapoor electricals');
  t.equal(draft.lines[0].item, null);
  t.equal(draft.lines[0].qty, 3);
  t.ok(
    draft.warnings.some((w) => w.includes('Kapoor') || w.includes('kapoor'))
  );
  t.ok(draft.warnings.some((w) => w.includes('No rate')));
  t.end();
});

test('a short party name does not swallow a longer spoken name', (t) => {
  const withShortNames: VoiceContext = {
    ...context,
    parties: [
      { name: 'Sara', role: 'Supplier' },
      { name: 'Mary', role: 'Customer' },
    ],
  };
  const draft = parseVoiceCommand(
    'Purchase from Sharma Traders, 10 bags cement at 350 Rs 18% GST.',
    withShortNames
  );
  t.equal(draft.party.name, null, 'Sara is not picked for Sharma Traders');
  t.equal(draft.party.heard, 'sharma traders');

  const exact = parseVoiceCommand('purchase from Sara, 2 bags cement', {
    ...withShortNames,
  });
  t.equal(exact.party.name, 'Sara', 'the short name still matches itself');
  t.end();
});
