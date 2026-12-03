import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { unitsFromDecimal, unitsToDecimal } from 'utils/exactMoney';
import { getBookPurchaseDocuments } from '../bookDocuments';
import {
  BookPurchaseDocument,
  normalizeDocumentNumber,
  reconcileGstr2b,
  summarizeReconciliation,
} from '../matchGstr2b';
import { parseGstr2b, parsePortalDate } from '../parseGstr2b';

const d = (value: string | number) =>
  unitsToDecimal(unitsFromDecimal(String(value)));

const supplierA = '29AABCA1234A1Z5';
const supplierB = '27AABCB5678B1Z3';

// Shape of the JSON the GST portal gives under Returns → GSTR-2B.
const portalFile = {
  chksum: 'x',
  data: {
    gstin: '29AAAAA0000A1Z5',
    rtnprd: '042026',
    version: '1.0',
    gendt: '14-05-2026',
    docdata: {
      b2b: [
        {
          ctin: supplierA,
          trdnm: 'Alpha Traders',
          supprd: '042026',
          supfildt: '11-05-2026',
          inv: [
            {
              inum: 'INV/001',
              typ: 'R',
              dt: '10-04-2026',
              val: 1180,
              pos: '29',
              rev: 'N',
              itcavl: 'Y',
              rsn: '',
              txval: 1000,
              igst: 0,
              cgst: 90,
              sgst: 90,
              cess: 0,
            },
            {
              inum: 'INV/002',
              typ: 'R',
              dt: '12-04-2026',
              val: 590,
              pos: '29',
              rev: 'N',
              itcavl: 'Y',
              items: [
                { num: 1, rt: 18, txval: 300, cgst: 27, sgst: 27 },
                { num: 2, rt: 18, txval: 200, cgst: 18, sgst: 18 },
              ],
            },
            {
              inum: 'INV/003',
              typ: 'R',
              dt: '15-04-2026',
              val: 118,
              pos: '29',
              rev: 'N',
              itcavl: 'N',
              rsn: 'P',
              txval: 100,
              cgst: 9,
              sgst: 9,
            },
          ],
        },
      ],
      b2ba: [
        {
          ctin: supplierB,
          trdnm: 'Beta Industries',
          inv: [
            {
              oinum: 'B-77',
              oidt: '05-04-2026',
              inum: 'B-77A',
              dt: '05-04-2026',
              val: 2360,
              pos: '29',
              rev: 'N',
              itcavl: 'Y',
              txval: 2000,
              igst: 360,
            },
          ],
        },
      ],
      cdnr: [
        {
          ctin: supplierA,
          trdnm: 'Alpha Traders',
          nt: [
            {
              ntnum: 'CN-9',
              typ: 'C',
              suptyp: 'R',
              dt: '20-04-2026',
              val: 118,
              pos: '29',
              rev: 'N',
              itcavl: 'Y',
              txval: 100,
              cgst: 9,
              sgst: 9,
            },
          ],
        },
      ],
    },
  },
};

test('GSTR-2B JSON is read into exact documents', (t) => {
  t.equal(parsePortalDate('05-04-2026'), '2026-04-05');
  t.throws(() => parsePortalDate('2026-04-05'), /DD-MM-YYYY/);
  t.throws(() => parseGstr2b({ foo: 1 }), /not a GSTR-2B file/);

  const file = parseGstr2b(portalFile);
  t.equal(file.period, '042026');
  t.equal(file.documents.length, 5);
  const [first, second, third, amended, note] = file.documents;
  t.deepEqual(
    [first.section, first.docType, first.gstin, first.number, first.date],
    ['B2B', 'Invoice', supplierA, 'INV/001', '2026-04-10']
  );
  t.deepEqual(
    [first.taxable, first.cgst, first.sgst, first.igst],
    [d(1000), d(90), d(90), d(0)]
  );
  t.deepEqual(
    [second.taxable, second.cgst, second.sgst],
    [d(500), d(45), d(45)],
    'item totals are summed when the document has none'
  );
  t.deepEqual([third.itcAvailable, third.itcReason], [false, 'P']);
  t.deepEqual(
    [amended.section, amended.number, amended.originalNumber, amended.igst],
    ['B2BA', 'B-77A', 'B-77', d(360)]
  );
  t.deepEqual(
    [note.section, note.docType, note.number],
    ['CDNR', 'Credit Note', 'CN-9']
  );
  t.end();
});

test('document numbers compare on letters and digits', (t) => {
  t.equal(normalizeDocumentNumber('inv/001'), 'INV1');
  t.equal(normalizeDocumentNumber('INV/2024-25/007'), 'INV2024257');
  t.equal(normalizeDocumentNumber('001'), '1');
  t.equal(normalizeDocumentNumber(' A-12 '), 'A12');
  t.end();
});

function book(
  name: string,
  values: Partial<BookPurchaseDocument>
): BookPurchaseDocument {
  return {
    name,
    party: 'Alpha Traders',
    gstin: supplierA,
    docType: 'Invoice',
    number: name,
    date: '2026-04-10',
    taxable: d(0),
    igst: d(0),
    cgst: d(0),
    sgst: d(0),
    cess: d(0),
    ...values,
  };
}

test('reconciliation sorts every document into one status', (t) => {
  const file = parseGstr2b(portalFile);
  const books = [
    // Same bill typed differently; amounts within the ₹1 tolerance.
    book('PINV-1', {
      number: 'inv-1',
      taxable: d('1000.40'),
      cgst: d(90),
      sgst: d(90),
    }),
    // CGST differs by more than the tolerance.
    book('PINV-2', {
      number: 'INV/002',
      date: '2026-04-12',
      taxable: d(500),
      cgst: d(40),
      sgst: d(45),
    }),
    // Amended in GSTR-2B; the books still use the original number.
    book('PINV-3', {
      party: 'Beta Industries',
      gstin: supplierB,
      number: 'B-77',
      date: '2026-04-05',
      taxable: d(2000),
      igst: d(360),
    }),
    // Purchase return = supplier credit note, stored negative in the books;
    // number left blank so the Ledra name is used: probable match.
    book('PINV-4', {
      docType: 'Credit Note',
      number: 'PINV-4',
      date: '2026-04-21',
      taxable: d(-100),
      cgst: d(-9),
      sgst: d(-9),
    }),
    // Not filed by the supplier.
    book('PINV-5', {
      number: 'INV/999',
      taxable: d(50),
      cgst: d('4.50'),
      sgst: d('4.50'),
    }),
  ];

  const rows = reconcileGstr2b(file.documents, books);
  const view = rows.map((row) => [
    row.status,
    row.portal?.number ?? null,
    row.book?.name ?? null,
  ]);
  t.deepEqual(view, [
    ['Matched', 'B-77A', 'PINV-3'],
    ['Matched', 'INV/001', 'PINV-1'],
    ['Mismatch', 'INV/002', 'PINV-2'],
    ['Probable', 'CN-9', 'PINV-4'],
    ['Missing in books', 'INV/003', null],
    ['Missing in GSTR-2B', null, 'PINV-5'],
  ]);
  t.deepEqual(rows[2].differences, ['CGST: GSTR-2B 45.00, books 40.00']);
  t.deepEqual(rows[3].differences, [
    'Number: GSTR-2B CN-9, books PINV-4',
    'Date: GSTR-2B 2026-04-20, books 2026-04-21',
  ]);

  const strict = reconcileGstr2b(file.documents, books, { tolerance: '0' });
  t.equal(
    strict.find((row) => row.book?.name === 'PINV-1')?.status,
    'Mismatch',
    'a zero tolerance catches the 0.40 difference in taxable value'
  );

  const summary = summarizeReconciliation(rows);
  t.deepEqual(
    summary.map(({ status, count, portalTax, bookTax }) => [
      status,
      count,
      portalTax,
      bookTax,
    ]),
    [
      ['Matched', 2, d(540), d(540)],
      ['Mismatch', 1, d(90), d(85)],
      ['Probable', 1, d(18), d(18)],
      ['Missing in books', 1, d(18), d(0)],
      ['Missing in GSTR-2B', 1, d(0), d(9)],
    ]
  );
  t.end();
});

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

test('posted purchase invoices and returns are read from the books', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'GST item',
      rate: 100,
      tax: 'GST-18',
      for: 'Both',
    })
    .sync();
  for (const [name, gstin] of [
    ['Alpha Traders', supplierA],
    ['Local Kirana', ''],
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, {
        name,
        role: 'Supplier',
        gstin,
        gstType: gstin ? 'Registered Regular' : 'Unregistered',
      })
      .sync();
  }

  const purchase = async (party: string, values: DocValueMap) => {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
      party,
      account: 'Creditors',
      date: new Date('2026-04-10T10:00:00'),
      items: [{ item: 'GST item', quantity: 2, rate: 100 }],
      ...values,
    }) as Invoice;
    await doc.sync();
    await doc.submit();
    return doc;
  };

  const billed = await purchase('Alpha Traders', {
    billNo: 'INV/001',
    billDate: new Date('2026-04-09T00:00:00'),
  });
  await purchase('Local Kirana', {});
  const cancelled = await purchase('Alpha Traders', { billNo: 'INV/XX' });
  await cancelled.cancel();
  await purchase('Alpha Traders', {
    date: new Date('2026-05-02T10:00:00'),
  });
  const returnDoc = (await billed.getReturnDoc())!;
  await returnDoc.set('date', new Date('2026-04-20T10:00:00'));
  await returnDoc.sync();
  await returnDoc.submit();

  const docs = await getBookPurchaseDocuments(fyo, '2026-04-01', '2026-04-30');
  t.deepEqual(
    docs.map(({ name, docType, number, date, taxable, cgst, sgst, igst }) => [
      name === billed.name
        ? 'billed'
        : name === returnDoc.name
        ? 'return'
        : name,
      docType,
      number === returnDoc.name ? 'return' : number,
      date,
      taxable,
      cgst,
      sgst,
      igst,
    ]),
    [
      [
        'billed',
        'Invoice',
        'INV/001',
        '2026-04-09',
        d(200),
        d(18),
        d(18),
        d(0),
      ],
      [
        'return',
        'Credit Note',
        'return',
        '2026-04-20',
        d(-200),
        d(-18),
        d(-18),
        d(0),
      ],
    ],
    'only registered suppliers, live documents and the chosen dates; supplier bill number and date are used when given'
  );
  t.end();
});

closeTestFyo(fyo, __filename);
