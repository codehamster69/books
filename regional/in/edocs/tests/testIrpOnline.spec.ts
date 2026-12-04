import type { IrpAction } from '../../../../main/irpApi';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getEDocuments } from '../eDocuments';
import { getEInvoiceRecord } from '../irpResponse';
import {
  cancelIrnOnline,
  einvoicePayload,
  ewbRequest,
  generateEwbsOnline,
  generateIrnsOnline,
  IrpCaller,
} from '../irpOnline';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

let invoiceName = '';
const requests: IrpAction[] = [];
let failNext = '';

const caller: IrpCaller = async (request) => {
  requests.push(request);
  if (failNext) {
    const error = failNext;
    failNext = '';
    return { ok: false, error };
  }
  switch (request.action) {
    case 'generateIrn':
      return {
        ok: true,
        data: {
          Irn:
            'irn-' +
            String((request.invoice as { DocDtls: { No: string } }).DocDtls.No),
          AckNo: 112010036563310,
          AckDt: '2026-04-15 11:05:00',
          SignedQRCode: 'q.r.s',
          Status: 'ACT',
        },
      };
    case 'generateEwb':
      return {
        ok: true,
        data: {
          EwbNo: 141001234567,
          EwbDt: '2026-04-15 12:00:00',
          EwbValidTill: '2026-04-16 23:59:00',
        },
      };
    case 'cancelIrn':
      return {
        ok: true,
        data: { Irn: request.irn, CancelDate: '2026-04-15 13:00:00' },
      };
    default:
      return { ok: false, error: 'unexpected' };
  }
};

test('setup', async () => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({ gstin: '29AAAAA0000A1Z5', companyName: 'Acme' });
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, {
      name: 'Widget',
      rate: 100,
      tax: 'GST-18',
      hsnCode: '8471',
      for: 'Both',
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Buyer',
      role: 'Customer',
      gstin: '29BBBBB0000B1Z5',
      gstType: 'Registered Regular',
    })
    .sync();
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: 'Buyer',
    date: '2026-04-15',
    account: 'Debtors',
    items: [{ item: 'Widget', quantity: 2, rate: 100 }],
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  invoiceName = doc.name!;
});

test('payload drops undefined fields', async (t) => {
  const [doc] = await getEDocuments(fyo, '2026-04-01', '2026-04-30');
  const payload = einvoicePayload(doc);
  t.equal((payload.DocDtls as { No: string }).No, invoiceName);
  t.notOk('Addr2' in (payload.SellerDtls as object), 'no undefined keys');
});

test('a failed IRN is reported and nothing is attached', async (t) => {
  const docs = await getEDocuments(fyo, '2026-04-01', '2026-04-30');
  failNext = '2172 : Seller address is missing';
  const summary = await generateIrnsOnline(fyo, docs, caller);
  t.deepEqual(summary.attached, []);
  t.equal(summary.skipped[0].reason, '2172 : Seller address is missing');
  t.equal(await getEInvoiceRecord(fyo, invoiceName), null);
});

test('IRN generated online is attached for printing', async (t) => {
  const docs = await getEDocuments(fyo, '2026-04-01', '2026-04-30');
  const summary = await generateIrnsOnline(fyo, docs, caller);
  t.deepEqual(summary.attached, [invoiceName]);
  const record = await getEInvoiceRecord(fyo, invoiceName);
  t.equal(record?.irn, `irn-${invoiceName}`);
  t.equal(record?.ackNo, '112010036563310');
  t.equal(record?.signedQrCode, 'q.r.s');
  t.equal(record?.irnStatus, 'ACT');

  const again = await generateIrnsOnline(fyo, docs, caller);
  t.equal(again.skipped[0].reason, 'already has an IRN', 'not sent twice');
});

test('e-way bill by IRN', async (t) => {
  t.deepEqual(
    ewbRequest('irn1', {
      mode: 1,
      distanceKm: 120,
      vehicleNo: 'ka 01-ab 1234',
      transportDocDate: '2026-04-15',
    }),
    {
      Irn: 'irn1',
      Distance: 120,
      TransMode: '1',
      TransId: undefined,
      TransName: undefined,
      TransDocNo: undefined,
      TransDocDt: '15/04/2026',
      VehNo: 'KA01AB1234',
      VehType: 'R',
    }
  );
  const summary = await generateEwbsOnline(
    fyo,
    [invoiceName, 'NOPE-1'],
    { mode: 1, distanceKm: 0, vehicleNo: 'KA01AB1234' },
    caller
  );
  t.deepEqual(summary.attached, [invoiceName]);
  t.equal(summary.skipped[0].docNo, 'NOPE-1');
  const record = await getEInvoiceRecord(fyo, invoiceName);
  t.equal(record?.ewbNo, '141001234567');
  t.equal(record?.irn, `irn-${invoiceName}`, 'IRN kept');
});

test('cancel IRN marks the record cancelled', async (t) => {
  const res = await cancelIrnOnline(fyo, invoiceName, '2', '', caller);
  t.ok(res.ok);
  const cancel = requests.find((r) => r.action === 'cancelIrn');
  t.deepEqual(cancel, {
    action: 'cancelIrn',
    irn: `irn-${invoiceName}`,
    reason: '2',
    remark: 'Cancelled',
  });
  const record = await getEInvoiceRecord(fyo, invoiceName);
  t.equal(record?.irnStatus, 'CNL');
  const none = await cancelIrnOnline(fyo, 'NOPE-1', '2', '', caller);
  t.notOk(none.ok);
});

closeTestFyo(fyo, __filename);
