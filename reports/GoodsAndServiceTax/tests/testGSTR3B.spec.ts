import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getGSTR3BData, getGSTR3BJson } from '../GSTR3B';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1Z5'; // Karnataka
const registeredGstin = '29BBBBB0000B1Z5';

async function party(name: string, values: DocValueMap = {}) {
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name, ...values }).sync();
}

async function invoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  partyName: string,
  items: { item: string; quantity: number; rate: number }[],
  values: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party: partyName,
    date: '2026-04-15',
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    items,
    ...values,
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

test('GSTR-3B sums outward supplies, nil rated, 3.2 and ITC exactly', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', companyGstin);
  await settings.sync();

  for (const [name, rate, tax] of [
    ['Local item', 100, 'GST-18'],
    ['Export item', 1000, 'IGST-18'],
    ['Nil item', 50, undefined],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { name, rate, tax, for: 'Both' })
      .sync();
  }

  const maharashtra = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name: 'Pune address',
    addressLine1: 'MG Road',
    city: 'Pune',
    state: 'Maharashtra',
    country: 'India',
  });
  await maharashtra.sync();

  await party('Registered buyer', {
    gstin: registeredGstin,
    gstType: 'Registered Regular',
  });
  await party('Pune consumer', { address: maharashtra.name });
  await party('Walk-in', {});
  await party('Registered supplier', {
    gstin: '29CCCCC0000C1Z5',
    gstType: 'Registered Regular',
  });
  await party('Unregistered supplier', {});

  // 200 + 18 CGST + 18 SGST
  await invoice(ModelNameEnum.SalesInvoice, 'Registered buyer', [
    { item: 'Local item', quantity: 2, rate: 100 },
  ]);
  // Inter-state to an unregistered person: 1000 + 180 IGST, in 3.2
  await invoice(ModelNameEnum.SalesInvoice, 'Pune consumer', [
    { item: 'Export item', quantity: 1, rate: 1000 },
  ]);
  // No GST on the invoice: nil rated
  await invoice(ModelNameEnum.SalesInvoice, 'Walk-in', [
    { item: 'Nil item', quantity: 1, rate: 50 },
  ]);
  // A sale returned in full nets to zero
  const returned = await invoice(
    ModelNameEnum.SalesInvoice,
    'Registered buyer',
    [{ item: 'Local item', quantity: 2, rate: 100 }]
  );
  const creditNote = await returned.getReturnDoc();
  if (!creditNote) {
    t.fail('no return document');
    return;
  }
  await creditNote.set('date', '2026-04-20');
  await creditNote.sync();
  await creditNote.submit();

  // ITC 27 CGST + 27 SGST from a registered supplier
  await invoice(ModelNameEnum.PurchaseInvoice, 'Registered supplier', [
    { item: 'Local item', quantity: 3, rate: 100 },
  ]);
  // Tax charged by an unregistered supplier gives no credit
  await invoice(ModelNameEnum.PurchaseInvoice, 'Unregistered supplier', [
    { item: 'Local item', quantity: 1, rate: 100 },
  ]);

  const data = await getGSTR3BData(fyo, '2026-04-01', '2026-04-30');
  const s = (m: { float: number }) => m.float.toFixed(2);

  t.deepEqual(
    [
      data.outward.taxable,
      data.outward.igst,
      data.outward.cgst,
      data.outward.sgst,
    ].map(s),
    ['1200.00', '180.00', '18.00', '18.00'],
    '3.1(a) outward taxable value and tax, with the credit note netted'
  );
  t.equal(s(data.nilExempt), '50.00', '3.1(c) nil rated');
  t.equal(s(data.nonGst), '0.00', '3.1(e) non-GST');
  t.deepEqual(
    data.interStateUnregistered.map((r) => [r.place, s(r.taxable), s(r.igst)]),
    [['Maharashtra', '1000.00', '180.00']],
    '3.2 inter-state supplies to unregistered persons by place'
  );
  t.deepEqual(
    [data.itc.igst, data.itc.cgst, data.itc.sgst].map(s),
    ['0.00', '27.00', '27.00'],
    '4(A)(5) ITC only from the registered supplier'
  );
  t.deepEqual(
    [data.net.igst, data.net.cgst, data.net.sgst].map(s),
    ['180.00', '-9.00', '-9.00'],
    'net tax per head before set-off'
  );

  const json = JSON.parse(getGSTR3BJson(data, companyGstin, '2026-04-30'));
  t.equal(json.ret_period, '042026', 'return period');
  t.deepEqual(
    json.sup_details.osup_det,
    { txval: 1200, iamt: 180, camt: 18, samt: 18, csamt: 0 },
    'JSON outward details'
  );
  t.deepEqual(
    json.inter_sup.unreg_details,
    [{ pos: '27', txval: 1000, iamt: 180 }],
    'JSON uses the state code for place of supply'
  );
  t.deepEqual(
    json.itc_elg.itc_avl[0],
    { ty: 'OTH', iamt: 0, camt: 27, samt: 27, csamt: 0 },
    'JSON ITC'
  );
});

closeTestFyo(fyo, __filename);
