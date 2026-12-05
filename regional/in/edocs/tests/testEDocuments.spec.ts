import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { getEDocuments } from '../eDocuments';
import { buildEinvoice, buildEinvoiceFile } from '../einvoiceJson';
import {
  buildEwayBill,
  buildEwayBillFile,
  transportProblems,
} from '../ewaybillJson';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1Z5'; // Karnataka

async function address(name: string, values: DocValueMap) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.Address, {
    name,
    country: 'India',
    ...values,
  });
  await doc.sync();
  return doc.name!;
}

async function sale(
  partyName: string,
  items: { item: string; quantity: number; rate: number }[]
) {
  const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    party: partyName,
    date: '2026-04-15',
    account: 'Debtors',
    items,
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

test('setup company, parties and items', async () => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync({ gstin: companyGstin, companyName: 'Acme' });
  const print = await fyo.doc.getDoc(ModelNameEnum.PrintSettings);
  await print.setAndSync({
    address: await address('Office', {
      addressLine1: '1 MG Road',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
    }),
    email: 'acme@example.com',
  });

  for (const [name, rate, tax, hsnCode] of [
    ['Widget', 99.99, 'GST-18', '8471'],
    ['Gadget', 1000, 'IGST-18', '8517'],
    ['Repair', 500, 'GST-18', '998713'],
    ['Unknown', 10, 'GST-18', undefined],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, { name, rate, tax, hsnCode, for: 'Both' })
      .sync();
  }

  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Local buyer',
      gstin: '29BBBBB0000B1Z5',
      gstType: 'Registered Regular',
      address: await address('Mysuru', {
        addressLine1: '5 Palace Rd',
        city: 'Mysuru',
        state: 'Karnataka',
        postalCode: '570001',
      }),
    })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Pune buyer',
      gstin: '27CCCCC0000C1Z5',
      gstType: 'Registered Regular',
      address: await address('Pune', {
        addressLine1: 'FC Road',
        city: 'Pune',
        state: 'Maharashtra',
        postalCode: '411004',
      }),
    })
    .sync();
  await fyo.doc.getNewDoc(ModelNameEnum.Party, { name: 'Walk-in' }).sync();
});

test('e-invoice JSON for intra and inter-state invoices', async (t) => {
  const local = await sale('Local buyer', [
    { item: 'Widget', quantity: 3, rate: 99.99 },
    { item: 'Repair', quantity: 1, rate: 500 },
  ]);
  await sale('Pune buyer', [{ item: 'Gadget', quantity: 2, rate: 1000 }]);
  await sale('Walk-in', [{ item: 'Widget', quantity: 1, rate: 99.99 }]);

  const docs = await getEDocuments(fyo, '2026-04-01', '2026-04-30');
  t.deepEqual(
    docs.map((d) => d.buyer.legalName).sort(),
    ['Local buyer', 'Pune buyer'],
    'only registered buyers need an IRN'
  );
  t.equal(
    (
      await getEDocuments(fyo, '2026-04-01', '2026-04-30', {
        includeUnregistered: true,
      })
    ).length,
    3,
    'unregistered buyers included on request'
  );

  const localDoc = docs.find((d) => d.name === local.name)!;
  t.deepEqual(localDoc.problems, [], 'complete invoice has no problems');
  const json = buildEinvoice(localDoc);
  t.equal(json.DocDtls.Typ, 'INV');
  t.equal(json.DocDtls.Dt, '15/04/2026', 'portal date format');
  t.equal(json.SellerDtls.Stcd, '29');
  t.equal(json.SellerDtls.Pin, 560001);
  const longCity = buildEinvoice({
    ...localDoc,
    seller: { ...localDoc.seller, city: 'x'.repeat(80) },
    buyer: { ...localDoc.buyer, city: 'y'.repeat(80) },
  });
  t.equal(longCity.SellerDtls.Loc.length, 50, 'seller Loc at most 50');
  t.equal(longCity.BuyerDtls.Loc.length, 80, 'buyer Loc up to 100');
  t.equal(json.BuyerDtls.Pos, '29', 'place of supply');
  t.deepEqual(
    json.ItemList.map((i) => [i.HsnCd, i.IsServc, i.AssAmt, i.CgstAmt]),
    [
      ['8471', 'N', 299.97, 27],
      ['998713', 'Y', 500, 45],
    ],
    'item lines with HSN, service flag and tax'
  );
  t.equal(json.ItemList[1].Qty, undefined, 'services carry no quantity');
  const v = json.ValDtls;
  t.equal(v.AssVal, 799.97);
  t.equal(v.IgstVal, 0);
  t.equal(v.CgstVal, v.SgstVal, 'CGST equals SGST');
  t.equal(
    Math.round(
      (v.AssVal +
        v.CgstVal +
        v.SgstVal +
        v.IgstVal -
        v.Discount +
        v.RndOffAmt) *
        100
    ),
    Math.round(v.TotInvVal * 100),
    'value details add up to the invoice total'
  );
  t.equal(
    v.TotInvVal,
    Number(local.grandTotal!.round(2)),
    'total matches the invoice'
  );

  const pune = buildEinvoice(
    docs.find((d) => d.buyer.legalName === 'Pune buyer')!
  );
  t.deepEqual(
    [pune.ValDtls.IgstVal, pune.ValDtls.CgstVal, pune.BuyerDtls.Pos],
    [360, 0, '27'],
    'inter-state invoice carries IGST and the buyer state'
  );

  const file = JSON.parse(buildEinvoiceFile(docs)) as unknown[];
  t.equal(file.length, 2, 'one upload file holds all documents');
});

test('credit notes refer to the original invoice', async (t) => {
  const original = await sale('Pune buyer', [
    { item: 'Gadget', quantity: 1, rate: 1000 },
  ]);
  const credit = (await original.getReturnDoc())!;
  await credit.set('date', '2026-04-20');
  await credit.sync();
  await credit.submit();

  const docs = await getEDocuments(fyo, '2026-04-01', '2026-04-30');
  const doc = docs.find((d) => d.name === credit.name)!;
  const json = buildEinvoice(doc);
  t.equal(json.DocDtls.Typ, 'CRN');
  t.deepEqual(json.RefDtls?.PrecDocDtls, [
    { InvNo: original.name, InvDt: '15/04/2026' },
  ]);
  t.equal(json.ValDtls.TotInvVal, 1180, 'amounts are positive');

  const eway = JSON.parse(
    buildEwayBillFile(docs, { mode: 1, distanceKm: 0, vehicleNo: 'KA01AB1234' })
  ) as {
    billLists: { docNo: string }[];
  };
  t.notOk(
    eway.billLists.some((b) => b.docNo === credit.name),
    'credit notes get no outward e-way bill'
  );
});

test('problems are reported, not hidden', async (t) => {
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Sparse buyer',
      gstin: '29DDDDD0000D1Z5',
      gstType: 'Registered Regular',
    })
    .sync();
  const doc = await sale('Sparse buyer', [
    { item: 'Unknown', quantity: 1, rate: 10 },
  ]);
  const [found] = (await getEDocuments(fyo, '2026-04-01', '2026-04-30')).filter(
    (d) => d.name === doc.name
  );
  t.ok(found.problems.includes('Buyer address line 1 is missing'));
  t.ok(found.problems.some((p) => p.startsWith('Buyer PIN code')));
  t.ok(found.problems.includes('Item "Unknown" has no valid HSN/SAC code'));
});

test('e-way bill totals and transport checks', async (t) => {
  const docs = await getEDocuments(fyo, '2026-04-01', '2026-04-30');
  const doc = docs.find(
    (d) =>
      d.buyer.legalName === 'Pune buyer' &&
      d.docType === 'INV' &&
      d.total.float === 2360
  )!;
  const bill = buildEwayBill(doc, {
    mode: 1,
    distanceKm: 840,
    vehicleNo: 'ka-01 ab 1234',
  });
  t.equal(bill.vehicleNo, 'KA01AB1234', 'vehicle number normalised');
  t.deepEqual(
    [bill.fromStateCode, bill.toStateCode, bill.totalValue, bill.igstValue],
    [29, 27, 2000, 360]
  );
  t.deepEqual(
    [bill.actualFromStateCode, bill.actualToStateCode],
    [29, 27],
    'bulk-file names for the actual states'
  );
  t.notOk('actFromStateCode' in bill, 'not the API name');
  t.equal(
    Math.round(
      (bill.totalValue +
        bill.igstValue +
        bill.cgstValue +
        bill.sgstValue +
        bill.OthValue) *
        100
    ),
    Math.round(bill.totInvValue * 100),
    'parts add up to the invoice value'
  );
  t.equal(bill.mainHsnCode, 8517);
  t.equal(bill.itemList[0].igstRate, 18);

  t.deepEqual(
    transportProblems({ mode: 1, distanceKm: 10, vehicleNo: 'KA01AB1234' }),
    []
  );
  t.equal(
    transportProblems({ mode: 1, distanceKm: 1.5 }).length,
    2,
    'fractional distance and no vehicle'
  );
  t.equal(
    transportProblems({ mode: 1, distanceKm: 5, vehicleNo: '12' }).length,
    1,
    'bad vehicle number'
  );
  t.ok(
    transportProblems({
      mode: 2,
      distanceKm: 5,
      transporterId: '29AAAAA0000A1Z5',
    }).some((p) => p.includes('transport document')),
    'rail needs a receipt number'
  );
});

closeTestFyo(fyo, __filename);
