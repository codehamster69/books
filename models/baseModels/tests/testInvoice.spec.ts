import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { ModelNameEnum } from 'models/types';
import { SalesInvoice } from '../SalesInvoice/SalesInvoice';
import { Payment } from '../Payment/Payment';
import { PaymentTypeEnum } from '../Payment/types';
import {
  assertDoesNotThrow,
  assertThrows,
} from 'backend/database/tests/helpers';
import { PurchaseInvoice } from '../PurchaseInvoice/PurchaseInvoice';
import { Invoice } from '../Invoice/Invoice';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const itemData = {
  name: 'Pen',
  rate: 100,
  unit: 'Unit',
  for: 'Both',
  trackItem: true,
  hasBatch: true,
  hasSerialNumber: true,
};

const partyData = {
  name: 'John Whoe',
  email: 'john@whoe.com',
};

const batchMap = {
  batchOne: {
    name: 'PN-AB001',
    manufactureDate: '2022-11-03T09:57:04.528',
  },
  batchTwo: {
    name: 'PN-AB002',
    manufactureDate: '2022-10-03T09:57:04.528',
  },
};

test('create test docs', async (t) => {
  await fyo.doc.getNewDoc(ModelNameEnum.Item, itemData).sync();

  t.ok(
    fyo.db.exists(ModelNameEnum.Item, itemData.name),
    `dummy item ${itemData.name}  exists`
  );

  await fyo.doc.getNewDoc(ModelNameEnum.Party, partyData).sync();
  t.ok(
    fyo.db.exists(ModelNameEnum.Party, partyData.name),
    `dummy party ${partyData.name} exists`
  );

  for (const batch of Object.values(batchMap)) {
    await fyo.doc.getNewDoc(ModelNameEnum.Batch, batch).sync(),
      t.ok(
        fyo.db.exists(ModelNameEnum.Batch, batch.name),
        `batch ${batch.name} exists`
      );
  }
});

test('create SINV with batch then create payment against it', async (t) => {
  const sinvDoc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    account: 'Debtors',
    party: partyData.name,
    items: [
      {
        item: itemData.name,
        batch: batchMap.batchOne.name,
        rate: itemData.rate,
        quantity: 2,
      },
    ],
  }) as SalesInvoice;

  await sinvDoc.sync();
  await sinvDoc.runFormulas();

  await sinvDoc.submit();

  t.ok(
    fyo.db.exists(ModelNameEnum.SalesInvoice, sinvDoc.name),
    `${sinvDoc.name} exists`
  );

  const paymentDoc = sinvDoc.getPayment();
  await paymentDoc?.sync();
  await paymentDoc?.submit();

  t.equals(paymentDoc?.name, 'PAY-1001');
  const date = sinvDoc.date!.toISOString();
  t.deepEqual(
    await fyo.db.getTotalOutstanding(ModelNameEnum.SalesInvoice, date, date),
    { total: fyo.pesa(itemData.rate).mul(2).float, outstanding: 0 },
    'outstanding totals reflect payment on a posted voucher'
  );
});

test('create SINV return for one qty', async (t) => {
  const sinvDoc = (await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    'SINV-1001'
  )) as SalesInvoice;

  let returnDoc = (await sinvDoc?.getReturnDoc()) as SalesInvoice;

  returnDoc.items = [];
  returnDoc.append('items', {
    item: itemData.name,
    batch: batchMap.batchOne.name,
    quantity: 1,
    rate: itemData.rate,
  });

  await returnDoc.runFormulas();
  await returnDoc.sync();
  await returnDoc.submit();

  t.ok(
    await fyo.db.exists(ModelNameEnum.SalesInvoice, returnDoc.name),
    'SINV return for one qty created'
  );

  t.equals(
    returnDoc.outstandingAmount?.float,
    itemData.rate,
    'returnDoc outstanding amount matches'
  );

  const returnSinvAles = await fyo.db.getAllRaw(
    ModelNameEnum.AccountingLedgerEntry,
    {
      fields: ['name', 'account', 'credit', 'debit'],
      filters: { referenceName: returnDoc.name! },
    }
  );

  for (const ale of returnSinvAles) {
    if (ale.account === 'Sales') {
      t.equal(
        fyo.pesa(ale.debit as string).float,
        fyo.pesa(itemData.rate).float,
        `return Invoice debited from ${ale.account}`
      );
    }

    if (ale.account === 'Debtors') {
      t.equal(
        fyo.pesa(ale.credit as string).float,
        fyo.pesa(itemData.rate).float,
        `return Invoice credited to ${ale.account}`
      );
    }
  }

  await assertThrows(
    async () => await sinvDoc.cancel(),
    'can not cancel a SINV when a return invoice is created against it'
  );
});

test('create SINV return for balance qty', async (t) => {
  const sinvDoc = (await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    'SINV-1001'
  )) as SalesInvoice;

  const returnDoc = (await sinvDoc?.getReturnDoc()) as SalesInvoice;
  t.equals(
    Object.values(returnDoc.items!)[0].quantity,
    -1,
    'return doc has 1 qty left to return'
  );

  await returnDoc.sync();

  await returnDoc.runFormulas();
  await returnDoc.submit();

  t.ok(
    await fyo.db.exists(ModelNameEnum.SalesInvoice, returnDoc.name),
    'SINV return for one qty created'
  );

  t.equals(
    returnDoc.outstandingAmount?.float,
    itemData.rate,
    'return doc outstanding amount matches'
  );
  t.ok(sinvDoc.isFullyReturned, 'both posted returns cover the full quantity');
});

test('create payment for return invoice', async (t) => {
  const returnDoc = (await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    'SINV-1002'
  )) as SalesInvoice;

  t.equals(returnDoc.returnAgainst, 'SINV-1001');

  const paymentDoc = returnDoc.getPayment() as Payment;
  t.equals(paymentDoc.paymentType, PaymentTypeEnum.Pay, 'payment type is pay');

  t.equals(
    paymentDoc.amount?.float,
    itemData.rate,
    'payment amount for return invoice matches'
  );

  await paymentDoc.sync();
  await paymentDoc.submit();
  await returnDoc.load();
  t.equal(returnDoc.outstandingAmount?.store, fyo.pesa(0).store);
  const postedModified = paymentDoc.modified;
  await paymentDoc.cancel();
  t.deepEqual(
    paymentDoc.modified,
    postedModified,
    'cancellation preserves the posted metadata in the loaded voucher'
  );
  await returnDoc.load();
  t.equal(
    returnDoc.outstandingAmount?.store,
    fyo.pesa(itemData.rate).store,
    'cancelling a refund restores the exact refundable balance'
  );

  t.ok(
    await fyo.db.exists(ModelNameEnum.Payment, paymentDoc.name),
    'payment entry created for return invoice'
  );

  const draftRefund = returnDoc.getPayment()!;
  await draftRefund.sync();
  await assertDoesNotThrow(
    async () => await returnDoc.cancel(),
    'return invoice cancelled'
  );
  await assertThrows(
    () => draftRefund.submit(),
    'a draft refund cannot post against a cancelled invoice'
  );
  t.notOk(draftRefund.submitted, 'rejected payment remains a draft');
  const original = (await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    returnDoc.returnAgainst
  )) as SalesInvoice;
  t.notOk(original.isFullyReturned, 'cancelled return frees its quantity');
  t.ok(original.isReturned, 'the other posted return is still active');
  const otherReturn = await fyo.doc.getDoc(
    ModelNameEnum.SalesInvoice,
    'SINV-1003'
  );
  await otherReturn.cancel();
  await original.cancel();
  t.ok(original.isCancelled, 'retained cancelled returns allow cancellation');
});

test('Audit Log has read-only document actions', async (t) => {
  const [entry] = await fyo.db.getAll('AuditLog', {
    fields: ['name'],
    filters: { schemaName: ModelNameEnum.SalesInvoice },
    limit: 1,
  });
  const doc = await fyo.doc.getDoc('AuditLog', entry.name as string);
  t.equal(doc.schemaName, 'AuditLog');
  t.equal(doc.get('schemaName'), ModelNameEnum.SalesInvoice);
  t.equal(doc.getValidDict().schemaName, ModelNameEnum.SalesInvoice);
  doc._setDirty(true);
  t.notOk(doc.canEdit);
  t.notOk(doc.canSave);
  t.notOk(doc.canDelete);
});

test('creating PINV return when invoice is not paid', async (t) => {
  const pinvDoc = fyo.doc.getNewDoc(
    ModelNameEnum.PurchaseInvoice
  ) as PurchaseInvoice;

  await pinvDoc.set({
    party: partyData.name,
    account: 'Creditors',
    items: [
      {
        item: itemData.name,
        batch: batchMap.batchOne.name,
        quantity: 2,
        rate: itemData.rate,
      },
    ],
  });
  await pinvDoc.sync();
  await pinvDoc.submit();

  t.equals(pinvDoc.name, 'PINV-1001', `${pinvDoc.name} is submitted`);

  const returnDoc = (await pinvDoc.getReturnDoc()) as PurchaseInvoice;
  await returnDoc.sync();
  await returnDoc.submit();

  t.equals(
    returnDoc?.returnAgainst,
    pinvDoc.name,
    `return pinv created against ${pinvDoc.name}`
  );
  t.equals(
    Object.values(returnDoc.items!)[0].quantity,
    -2,
    'pinv returned qty matches'
  );

  const returnSinvAles = await fyo.db.getAllRaw(
    ModelNameEnum.AccountingLedgerEntry,
    {
      fields: ['name', 'account', 'credit', 'debit'],
      filters: { referenceName: returnDoc.name! },
    }
  );

  for (const ale of returnSinvAles) {
    if (ale.account === 'Creditors') {
      t.equal(
        0,
        returnDoc.outstandingAmount!.float,
        `return Invoice debited from ${ale.account}`
      );
    }

    if (ale.account === 'Cost of Goods Sold') {
      t.equal(
        fyo.pesa(ale.credit as string).float,
        returnDoc.outstandingAmount!.float,
        `return Invoice credited to ${ale.account}`
      );
    }
  }
});

const withholdingTaxData = {
  name: 'Withholding-3',
  details: [{ account: 'TDS', rate: -3 }],
};

test('create withholding tax template with negative rate', async (t) => {
  await fyo.doc.getNewDoc(ModelNameEnum.Tax, withholdingTaxData).sync();

  t.ok(
    await fyo.db.exists(ModelNameEnum.Tax, withholdingTaxData.name),
    `tax template ${withholdingTaxData.name} exists`
  );
});

const nonBatchItemData = {
  name: 'Service',
  rate: 1000,
  unit: 'Unit',
  for: 'Both',
  trackItem: false,
};

test('create non-batch item for tax test', async (t) => {
  await fyo.doc.getNewDoc(ModelNameEnum.Item, nonBatchItemData).sync();

  t.ok(
    await fyo.db.exists(ModelNameEnum.Item, nonBatchItemData.name),
    `item ${nonBatchItemData.name} exists`
  );
});

test('negative tax rate reduces grand total', async (t) => {
  const sinvDoc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    account: 'Debtors',
    party: partyData.name,
    items: [
      {
        item: nonBatchItemData.name,
        rate: nonBatchItemData.rate,
        quantity: 1,
        tax: withholdingTaxData.name,
      },
    ],
  }) as SalesInvoice;

  await sinvDoc.runFormulas();

  t.equals(sinvDoc.netTotal?.float, 1000, 'net total is 1000');

  const taxes = sinvDoc.taxes ?? [];
  t.equals(taxes.length, 1, 'one tax summary row');
  t.equals(
    (taxes[0] as any).amount?.float,
    -30,
    'tax amount is -30 (negative 3% of 1000)'
  );

  t.equals(
    sinvDoc.grandTotal?.float,
    970,
    'grand total is 970 (1000 - 30), not 1030'
  );
});

async function getLedgerEntries(invoice: Invoice) {
  const rows = await fyo.db.getAllRaw(ModelNameEnum.AccountingLedgerEntry, {
    fields: ['account', 'debit', 'credit'],
    filters: {
      referenceType: invoice.schemaName,
      referenceName: invoice.name!,
    },
  });
  return rows
    .map(({ account, debit, credit }) => ({
      account: account as string,
      debit: fyo.pesa(debit as string).float,
      credit: fyo.pesa(credit as string).float,
    }))
    .sort((a, b) => a.account.localeCompare(b.account));
}

function getTaxAmounts(invoice: Invoice) {
  return Object.fromEntries(
    (invoice.taxes ?? []).map(({ account, amount }) => [account, amount?.float])
  );
}

test('after-tax invoice discounts preserve GST and reverse on return', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('enableDiscounting', true);
  await settings.sync();

  for (const discountAfterTax of [false, true]) {
    const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      account: 'Debtors',
      party: partyData.name,
      discountAfterTax,
      discountPercent: 10,
      items: [
        {
          item: nonBatchItemData.name,
          rate: 1000,
          quantity: 1,
          tax: 'GST-18',
        },
      ],
    }) as SalesInvoice;
    await invoice.sync();
    await invoice.submit();

    t.deepEqual(getTaxAmounts(invoice), { CGST: 90, SGST: 90 });
    const grandTotal = discountAfterTax ? 1062 : 1080;
    const discount = discountAfterTax ? 118 : 100;
    t.equal(invoice.grandTotal?.float, grandTotal);
    t.equal(invoice.getInvoiceDiscountAmount().float, discount);

    const entries = await getLedgerEntries(invoice);
    t.equal(
      entries.reduce((sum, row) => sum + row.debit - row.credit, 0),
      0
    );
    t.deepEqual(
      entries.filter(({ account }) => account === 'CGST' || account === 'SGST'),
      [
        { account: 'CGST', debit: 0, credit: 90 },
        { account: 'SGST', debit: 0, credit: 90 },
      ]
    );

    if (discountAfterTax) {
      const returned = (await invoice.getReturnDoc())!;
      await returned.sync();
      await returned.submit();
      t.deepEqual(getTaxAmounts(returned), { CGST: -90, SGST: -90 });
      t.equal(returned.grandTotal?.float, -1062);
      t.same(
        await getLedgerEntries(returned),
        entries.map(({ account, debit, credit }) => ({
          account,
          debit: credit,
          credit: debit,
        })),
        'return reverses every ledger entry, including the discount'
      );
    }
  }
});

test('after-tax purchase invoice discounts use item-discounted GST bases', async (t) => {
  const secondItem = 'Other Service';
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { ...nonBatchItemData, name: secondItem })
    .sync();
  const invoice = fyo.doc.getNewDoc(ModelNameEnum.PurchaseInvoice, {
    account: 'Creditors',
    party: partyData.name,
    discountAfterTax: true,
    discountPercent: 10,
    items: [
      {
        item: nonBatchItemData.name,
        rate: 1000,
        quantity: 2,
        tax: 'GST-18',
        setItemDiscountAmount: true,
        itemDiscountAmount: 100,
      },
      {
        item: secondItem,
        rate: 1000,
        quantity: 1,
        tax: 'GST-18',
        itemDiscountPercent: 10,
      },
    ],
  }) as PurchaseInvoice;
  await invoice.sync();
  await invoice.submit();

  t.deepEqual(
    invoice.items?.map((item) => item.itemDiscountedTotal?.float),
    [1800, 900]
  );
  t.deepEqual(
    invoice.items?.map((item) => item.itemTaxedTotal?.float),
    [2124, 1062]
  );
  t.deepEqual(getTaxAmounts(invoice), { CGST: 243, SGST: 243 });
  t.equal(invoice.getInvoiceDiscountAmount().float, 318.6);
  t.equal(invoice.grandTotal?.float, 2867.4);

  const entries = await getLedgerEntries(invoice);
  const discountAccount = fyo.singles.AccountingSettings?.discountAccount;
  t.same(
    entries.filter(({ account }) =>
      ['CGST', 'SGST', 'Creditors', discountAccount].includes(account)
    ),
    [
      { account: 'CGST', debit: 243, credit: 0 },
      { account: 'Creditors', debit: 0, credit: 2867.4 },
      { account: discountAccount, debit: 0, credit: 618.6 },
      { account: 'SGST', debit: 243, credit: 0 },
    ]
  );
  t.notOk(
    entries.some(
      ({ account }) =>
        account === fyo.singles.AccountingSettings?.roundOffAccount
    ),
    'no round-off entry needed to balance the posting'
  );

  const returned = (await invoice.getReturnDoc())!;
  await returned.set({ setDiscountAmount: true, discountAmount: 318.6 });
  await returned.sync();
  await returned.submit();
  t.deepEqual(getTaxAmounts(returned), { CGST: -243, SGST: -243 });
  t.equal(returned.getTotalDiscount().float, -618.6);
  t.equal(returned.grandTotal?.float, -2867.4);
  t.same(
    await getLedgerEntries(returned),
    entries.map(({ account, debit, credit }) => ({
      account,
      debit: credit,
      credit: debit,
    }))
  );
});

test('a return refunds only the amount paid on its invoice', async (t) => {
  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    account: 'Debtors',
    party: partyData.name,
    items: [
      {
        item: itemData.name,
        batch: batchMap.batchOne.name,
        rate: itemData.rate,
        quantity: 1,
      },
    ],
  }) as SalesInvoice;
  await invoice.sync();
  await invoice.submit();

  const settings = fyo.singles.AccountingSettings!;
  const previousPartialPayment = settings.enablePartialPayment;
  settings.enablePartialPayment = true;
  try {
    const payment = invoice.getPayment()!;
    await payment.set('amount', fyo.pesa(40));
    await payment.sync();
    await payment.submit();

    const returned = (await invoice.getReturnDoc())!;
    await returned.sync();
    await returned.submit();
    t.equal(returned.outstandingAmount?.float, 40);
    await invoice.load();
    t.ok(
      invoice.outstandingAmount?.isZero(),
      'the unpaid part of the invoice is settled by the return'
    );

    const refund = returned.getPayment()!;
    t.equal(refund.for?.[0].amount?.float, 40);
    await refund.sync();
    await refund.submit();
    t.ok(returned.outstandingAmount?.isZero());
  } finally {
    settings.enablePartialPayment = previousPartialPayment;
  }
});

test('a partial return of an unpaid invoice reduces what is due', async (t) => {
  const invoice = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
    account: 'Debtors',
    party: partyData.name,
    items: [
      {
        item: itemData.name,
        batch: batchMap.batchOne.name,
        rate: itemData.rate,
        quantity: 2,
      },
    ],
  }) as SalesInvoice;
  await invoice.sync();
  await invoice.submit();
  const total = invoice.baseGrandTotal!;

  const returned = (await invoice.getReturnDoc())!;
  await returned.items![0].set('quantity', -1);
  await returned.sync();
  await returned.submit();
  await invoice.load();

  const half = returned.baseGrandTotal!.abs();
  t.ok(returned.settledAmount?.eq(half), 'the whole return settles the bill');
  t.ok(returned.outstandingAmount?.isZero(), 'nothing is due back');
  t.ok(
    invoice.outstandingAmount?.eq(total.sub(half)),
    'the invoice is left with the unreturned part'
  );
  t.equal(returned.getPayment(), null, 'no refund is suggested');

  await returned.cancel();
  await invoice.load();
  t.ok(
    invoice.outstandingAmount?.eq(total),
    'cancelling the return reopens the full amount'
  );
});

closeTestFyo(fyo, __filename);
