import { DocValueMap } from 'fyo/core/types';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import {
  buildGstr9cJson,
  emptyInputs,
  getGstr9cData,
  getInputErrors,
  guessExpenseHead,
  loadGstr9cInputs,
  saveGstr9cInputs,
} from '../gstr9c';

/**
 * GSTR-9C from a year of books: 18% and 5% sales, a credit note, exempt
 * goods, an export without tax, other income, a purchase with credit and a
 * freight bill under reverse charge. All figures are worked out by hand.
 */

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const companyGstin = '29AAAAA0000A1Z5';

async function invoice(
  schemaName: ModelNameEnum.SalesInvoice | ModelNameEnum.PurchaseInvoice,
  party: string,
  items: { item: string; quantity: number; rate: number }[],
  values: DocValueMap = {}
) {
  const doc = fyo.doc.getNewDoc(schemaName, {
    party,
    date: '2025-06-15',
    account:
      schemaName === ModelNameEnum.SalesInvoice ? 'Debtors' : 'Creditors',
    items,
    ...values,
  }) as Invoice;
  await doc.sync();
  await doc.submit();
  return doc;
}

test('setup', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.setAndSync('gstin', companyGstin);
  for (const [name, tax, extra] of [
    ['Widget', 'GST-18', { hsnCode: '84713010' }],
    ['Gadget', 'GST-5', { hsnCode: '9503' }],
    ['Milk', 'Exempt-GST-0', { hsnCode: '0401' }],
    ['Handicraft', undefined, { hsnCode: '4420' }],
    [
      'Lorry Freight',
      'GST-5',
      {
        itemType: 'Service',
        hsnCode: '996511',
        expenseAccount: 'Freight and Forwarding Charges',
      },
    ],
  ] as const) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Item, {
        name,
        rate: 100,
        tax,
        for: 'Both',
        ...extra,
      })
      .sync();
  }
  for (const [name, gstin, gstType] of [
    ['Buyer', '29BBBBB0000B1Z5', 'Registered Regular'],
    ['Walk-in', '', 'Unregistered'],
    ['Abroad', '', 'Overseas'],
    ['Supplier', '29CCCCC0000C1Z5', 'Registered Regular'],
    ['Transporter', '', 'Unregistered'],
  ]) {
    await fyo.doc
      .getNewDoc(ModelNameEnum.Party, {
        name,
        gstType,
        ...(gstin ? { gstin } : {}),
      })
      .sync();
  }

  const b2b = await invoice(ModelNameEnum.SalesInvoice, 'Buyer', [
    { item: 'Widget', quantity: 100, rate: 10000 },
  ]);
  await invoice(ModelNameEnum.SalesInvoice, 'Walk-in', [
    { item: 'Gadget', quantity: 200, rate: 100 },
    { item: 'Milk', quantity: 500, rate: 40 },
  ]);
  await invoice(
    ModelNameEnum.SalesInvoice,
    'Abroad',
    [{ item: 'Handicraft', quantity: 1, rate: 300000 }],
    { supplyType: 'Export' }
  );
  const note = (await b2b.getReturnDoc()) as Invoice;
  await note.set('date', '2025-07-01');
  await note.items![0].set('quantity', -1);
  await note.sync();
  await note.submit();
  await invoice(ModelNameEnum.PurchaseInvoice, 'Supplier', [
    { item: 'Widget', quantity: 100, rate: 5000 },
  ]);
  await invoice(
    ModelNameEnum.PurchaseInvoice,
    'Transporter',
    [{ item: 'Lorry Freight', quantity: 10, rate: 1000 }],
    { reverseCharge: true }
  );
  await fyo.doc
    .getNewDoc(ModelNameEnum.Account, {
      name: 'Interest Received',
      rootType: 'Income',
      parentAccount: 'Indirect Income',
      isGroup: false,
    })
    .sync();
  const entry = fyo.doc.getNewDoc(ModelNameEnum.JournalEntry, {
    date: '2025-08-01',
    entryType: 'Journal Entry',
    accounts: [
      { account: 'Cash', debit: fyo.pesa(5000), credit: fyo.pesa(0) },
      {
        account: 'Interest Received',
        debit: fyo.pesa(0),
        credit: fyo.pesa(5000),
      },
    ],
  });
  await entry.sync();
  await entry.submit();
  t.pass();
});

const inputs = emptyInputs();
inputs.accountsLeftOut = ['Interest Received'];
inputs.amounts = {
  '5B': '1,000',
  '5O': '-2000',
  '9.inter.cgst': '100',
  '11.18.val': '1000',
  '11.18.cgst': '90',
  '11.18.sgst': '90',
  '11.inter.cgst': '10',
  '12B': '1000',
  '12C': '500',
  '16.cgst': '5',
  'V.18.val': '1000',
  'V.18.cgst': '90',
  'V.oth_ecom.cgst': '1',
  'V.INT.cgst': '10',
};
inputs.reasons['6'] = 'Unbilled revenue of last year\n\nRounding, 2025-26';
inputs.reasons['13'] = 'Credit of 500 taken next year';

const tax = (cgst: number, sgst = cgst, igst = 0) => ({
  cgst,
  sgst,
  igst,
  cess: 0,
});

test('GSTR-9C tables worked out from the books', async (t) => {
  const untouched = await getGstr9cData(fyo, 2025, emptyInputs());
  t.equal(untouched.table5['5A'], 1335000, 'every income account counted');

  const data = await getGstr9cData(fyo, 2025, inputs);
  const { table5, table7, table9, table12, table14 } = data;
  t.deepEqual(
    [table5['5A'], table5['5P'], table5['5Q'], table5['5R']],
    [1330000, 1329000, 1330000, 1000],
    'Table 5: interest left out, 5P by formula, 5Q is GSTR-9 5N'
  );
  t.deepEqual(
    ['7B', '7C', '7D', '7E', '7F', '7G'].map((key) => table7[key]),
    [20000, 300000, 0, 1009000, 1010000, 1000],
    'Table 7: exempt, export without tax, 7F = 4N - 4G'
  );
  t.deepEqual(
    table9.rates.map((r) => [r.code, r.val, r.cgst, r.sgst, r.igst]),
    [
      ['5', 20000, 500, 500, 0],
      ['5RC', 10000, 250, 250, 0],
      ['18', 990000, 89100, 89100, 0],
    ],
    'Table 9 rate rows, credit note netted, reverse charge apart'
  );
  t.deepEqual(table9.payable, tax(89950, 89850), '9P with interest');
  t.deepEqual(table9.paid, tax(89850), '9Q from GSTR-9');
  t.deepEqual(table9.difference, tax(-100, 0), '9R = Q - P');
  const declared = await getGstr9cData(fyo, 2025, {
    ...inputs,
    amounts: { ...inputs.amounts, '9Q.more.cgst': '100' },
  });
  t.deepEqual(
    [declared.table9.paid, declared.table9.difference],
    [tax(89950, 89850), tax(0)],
    '9Q takes the interest shown in GSTR-9'
  );
  t.deepEqual(
    ['12A', '12D', '12E', '12F'].map((key) => table12[key]),
    [90500, 91000, 90500, -500],
    'Table 12'
  );
  t.deepEqual(
    table14.rows.map((r) => [r.code, r.val, r.itcAmount, r.itcEligible]),
    [
      ['PURCHS', 500000, 90000, 90000],
      ['FRTCAR', 10000, 500, 500],
    ],
    'Table 14 by expense head'
  );
  t.deepEqual(
    [table14['14R'], table14['14S'], table14['14T']],
    [90500, 90500, 0]
  );
  t.notOk(data.mustFile, '13.3 lakh is below 5 crore');
  const large = await getGstr9cData(fyo, 2025, {
    ...inputs,
    amounts: { '5Q': '60000000', '7D': '500' },
  });
  t.ok(large.mustFile, 'a typed 5Q replaces the figure from GSTR-9');
  t.equal(large.table7['7D'], 500);
});

test('GSTR-9C JSON in the layout of the offline tool', async (t) => {
  const data = await getGstr9cData(fyo, 2025, inputs);
  const json = JSON.parse(buildGstr9cJson(data, inputs, companyGstin));
  t.deepEqual(json, {
    gstr9cdata: {
      audited_data: {
        gstin: companyGstin,
        fp: '032026',
        act_name: '',
        table5: {
          turnovr: 1330000,
          unbil_rev_beg: 1000,
          unadj_adv_end: 0,
          dmd_sup: 0,
          crd_nts_issued: 0,
          trd_dis: 0,
          turnovr_apr_jun: 0,
          unbil_rev_end: 0,
          unadj_adv_beg: 0,
          crd_note_acc: 0,
          adj_dta: 0,
          turnovr_comp: 0,
          adj_turn_sec: 0,
          adj_turn_fef: 0,
          adj_turn_othrsn: -2000,
          annul_turn_adj: 1329000,
          annul_turn_decl: 1330000,
          unrec_turnovr: 1000,
        },
        table6: {
          rsn: [
            { number: 'RSN1', desc: 'Unbilled revenue of last year' },
            { number: 'RSN2', desc: 'Rounding, 2025-26' },
          ],
        },
        table7: {
          annul_turn_adj: 1329000,
          othr_turnovr: 20000,
          zero_sup: 300000,
          rev_sup: 0,
          rev_sup_ecom: 0,
          tax_turn_adj: 1009000,
          tax_turn_annul: 1010000,
          unrec_tax_turn: 1000,
        },
        table9: {
          rate: [
            { tax_val: 20000, ...tax(500), desc: '5' },
            { tax_val: 10000, ...tax(250), desc: '5RC' },
            { tax_val: 990000, ...tax(89100), desc: '18' },
          ],
          inter: tax(100, 0),
          tot_amt_payable: tax(89950, 89850),
          tot_amt_paid: tax(89850),
          unrec_amt: tax(-100, 0),
        },
        table11: {
          rate: [{ tax_val: 1000, ...tax(90), desc: '18' }],
          inter: tax(10, 0),
        },
        table12: {
          itc_avail: 90500,
          itc_book_earl: 1000,
          itc_book_curr: 500,
          itc_avail_audited: 91000,
          itc_claim: 90500,
          unrec_itc: -500,
        },
        table13: {
          rsn: [{ number: 'RSN1', desc: 'Credit of 500 taken next year' }],
        },
        table14: {
          items: [
            { val: 500000, itc_amt: 90000, itc_avail: 90000, desc: 'PURCHS' },
            { val: 10000, itc_amt: 500, itc_avail: 500, desc: 'FRTCAR' },
          ],
          tot_elig_itc: { itc_avail: 90500 },
          itc_claim: { itc_avail: 90500 },
          unrec_itc: { itc_avail: 0 },
        },
        table16: { cgst: 5, sgst: 0, igst: 0, cess: 0, inter: 0, pen: 0 },
        add_liab: {
          tax_pay: [
            { val: 1000, ...tax(90, 0), desc: '18' },
            { ...tax(1, 0), desc: 'oth_ecom' },
            { val: 0, ...tax(10, 0), desc: 'INT' },
          ],
        },
      },
    },
  });

  const blank = emptyInputs();
  const bare = JSON.parse(
    buildGstr9cJson(await getGstr9cData(fyo, 2025, blank), blank, companyGstin)
  ).gstr9cdata.audited_data;
  t.deepEqual(
    Object.keys(bare),
    [
      'gstin',
      'fp',
      'act_name',
      'table5',
      'table7',
      'table9',
      'table12',
      'table14',
      'add_liab',
    ],
    'tables with nothing typed are left out'
  );
  t.deepEqual(bare.add_liab, {});
});

test('what the user typed is kept, and bad entries refused', async (t) => {
  await saveGstr9cInputs(fyo, 2025, inputs);
  await saveGstr9cInputs(fyo, 2025, inputs);
  t.deepEqual(await loadGstr9cInputs(fyo, 2025), inputs);
  t.deepEqual(await loadGstr9cInputs(fyo, 2024), emptyInputs());

  t.deepEqual(getInputErrors(inputs), []);
  const bad = emptyInputs();
  bad.amounts = { '5B': '1.234' };
  bad.reasons['8'] = '50% discount';
  t.equal(getInputErrors(bad).length, 2);
  t.equal(guessExpenseHead('Office Rent', undefined), 'RNTEXP');
  t.equal(guessExpenseHead('Current Charges', undefined), 'OTRMIS');
});

closeTestFyo(fyo, __filename);
