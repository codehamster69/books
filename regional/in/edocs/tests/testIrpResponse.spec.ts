import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  decodeJwtPayload,
  getEInvoicePrintValues,
  getEInvoiceRecord,
  importIrpResults,
  parseIrpResponse,
} from '../irpResponse';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1Z5';

const base64url = (value: string) =>
  Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** A signed QR shaped like the IRP's: payload.data is a JSON string. */
function signedQr(data: Record<string, unknown>) {
  const payload = { data: JSON.stringify(data), iss: 'NIC' };
  return `${base64url('{"alg":"RS256"}')}.${base64url(
    JSON.stringify(payload)
  )}.signature`;
}

let invoiceName = '';
let otherName = '';

test('setup', async () => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({ gstin: companyGstin });
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Widget', rate: 100, for: 'Both' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, { name: 'Buyer', role: 'Customer' })
    .sync();
  for (const rate of [100, 250]) {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      party: 'Buyer',
      date: '2026-04-15',
      account: 'Debtors',
      items: [{ item: 'Widget', quantity: 1, rate }],
    }) as Invoice;
    await doc.sync();
    await doc.submit();
    if (!invoiceName) {
      invoiceName = doc.name!;
    } else {
      otherName = doc.name!;
    }
  }
});

test('decodeJwtPayload reads the QR data', (t) => {
  const qr = signedQr({ DocNo: 'X-1', TotInvVal: 5 });
  t.deepEqual(decodeJwtPayload(qr), { DocNo: 'X-1', TotInvVal: 5 });
  t.equal(decodeJwtPayload('not a jwt'), null);
  t.equal(decodeJwtPayload('a.%%%.c'), null);
  t.end();
});

test('parseIrpResponse reads API-shaped JSON', (t) => {
  const qr = signedQr({
    SellerGstin: companyGstin,
    DocNo: 'SINV-9',
    TotInvVal: 118,
    Irn: 'abc',
  });
  const [fromQr] = parseIrpResponse(
    JSON.stringify({
      AckNo: 112010036563310,
      AckDt: '2026-04-15 11:05:00',
      Irn: 'abc',
      SignedQRCode: qr,
      Status: 'ACT',
    })
  );
  t.equal(fromQr.docNo, 'SINV-9', 'document number taken from the QR');
  t.equal(fromQr.ackNo, '112010036563310');
  t.equal(fromQr.sellerGstin, companyGstin);
  t.equal(fromQr.totalValue, 118);

  const list = parseIrpResponse(
    JSON.stringify({
      data: [
        { DocDtls: { No: 'A' }, Irn: '1' },
        { docNo: 'B', irn: '2' },
      ],
    })
  );
  t.deepEqual(
    list.map((r) => [r.docNo, r.irn]),
    [
      ['A', '1'],
      ['B', '2'],
    ],
    'wrapped list and nested DocDtls'
  );
  t.end();
});

test('parseIrpResponse reads CSV with quotes and loose headers', (t) => {
  const csv =
    '﻿Invoice No.,IRN,Ack No,Ack Date,"E-Way Bill No",Error Details\r\n' +
    'S-1,irn1,111,2026-04-15,331000,\r\n' +
    '"S,2",,,,,"Duplicate IRN, ""2150"""\r\n';
  const rows = parseIrpResponse(csv);
  t.equal(rows.length, 2);
  t.equal(rows[0].docNo, 'S-1');
  t.equal(rows[0].ewbNo, '331000');
  t.equal(rows[1].docNo, 'S,2');
  t.equal(rows[1].error, 'Duplicate IRN, "2150"');
  t.end();
});

test('parseIrpResponse reads the API error list', (t) => {
  const [row] = parseIrpResponse(
    JSON.stringify({
      DocNo: 'S-3',
      Status: '0',
      ErrorDetails: [
        { ErrorCode: '2150', ErrorMessage: 'Duplicate IRN' },
        { ErrorCode: '2172', ErrorMessage: 'Invalid HSN' },
      ],
    })
  );
  t.equal(row.error, '2150: Duplicate IRN; 2172: Invalid HSN');
  t.end();
});

test('importIrpResults attaches and checks', async (t) => {
  const summary = await importIrpResults(
    fyo,
    parseIrpResponse(
      JSON.stringify([
        {
          AckNo: '1',
          AckDt: '2026-04-15',
          Irn: 'irn-good',
          SignedQRCode: signedQr({
            SellerGstin: companyGstin,
            DocNo: invoiceName,
            TotInvVal: 100,
          }),
        },
        {
          Irn: 'irn-wrong-value',
          SignedQRCode: signedQr({
            SellerGstin: companyGstin,
            DocNo: otherName,
            TotInvVal: 999,
          }),
        },
        {
          Irn: 'irn-wrong-seller',
          SignedQRCode: signedQr({
            SellerGstin: '27ZZZZZ0000Z1Z5',
            DocNo: otherName,
            TotInvVal: 250,
          }),
        },
        { DocNo: 'NOPE-1', Irn: 'x' },
        { DocNo: otherName, ErrorDetails: 'Invalid HSN' },
      ])
    )
  );
  t.deepEqual(summary.attached, [invoiceName]);
  t.deepEqual(
    summary.skipped.map((s) => s.docNo),
    [otherName, otherName, 'NOPE-1', otherName]
  );
  t.ok(summary.skipped[0].reason.includes('999'), 'value mismatch reason');
  t.ok(summary.skipped[1].reason.includes('GSTIN'), 'seller mismatch reason');
  t.equal(summary.skipped[3].reason, 'Invalid HSN', 'portal error passed on');

  const record = await getEInvoiceRecord(fyo, invoiceName);
  t.equal(record?.irn, 'irn-good');
  t.equal(record?.ackNo, '1');
  t.equal(record?.irnStatus, 'ACT');
  t.equal(await getEInvoiceRecord(fyo, otherName), null);
});

test('a later e-way bill file keeps the IRN', async (t) => {
  const summary = await importIrpResults(
    fyo,
    parseIrpResponse(
      `Document Number,IRN,EWB No,Valid Till\n${invoiceName.toLowerCase()},irn-good,441000,2026-04-18\n`
    )
  );
  t.deepEqual(summary.attached, [invoiceName], 'matched ignoring case');
  const record = await getEInvoiceRecord(fyo, invoiceName);
  t.equal(record?.irn, 'irn-good');
  t.equal(record?.ackNo, '1', 'ack kept');
  t.equal(record?.ewbNo, '441000');
  t.equal(record?.ewbValidTill, '2026-04-18');
});

test('print values include the IRN and a QR image', async (t) => {
  const eInvoice = await getEInvoicePrintValues(fyo, invoiceName);
  t.equal(eInvoice?.irn, 'irn-good');
  t.ok(eInvoice?.qr.startsWith('data:image/gif;base64,'), 'QR image made');
  t.equal(await getEInvoicePrintValues(fyo, otherName), null);
});

closeTestFyo(fyo, __filename);
