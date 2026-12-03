import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import type { Invoice } from 'models/baseModels/Invoice/Invoice';
import type { Payment } from 'models/baseModels/Payment/Payment';
import { parseVoiceCommand } from '../voice/parseCommand';
import {
  createInvoiceDraft,
  createItem,
  createParty,
  createPaymentDraft,
  findPartyByGstin,
  loadVoiceContext,
  voiceDraftToInvoiceInput,
} from '../draft/createDraft';
import { parseEInvoiceQr } from '../billScan/einvoiceQr';
import { billToInvoiceInput, mergeBillSources } from '../billScan/scannedBill';
import { extractBillFields } from '../billScan/extractFields';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

const supplierGstin = '27AAPFU0939F1ZV';

test('create masters', async (t) => {
  await createParty(fyo, { name: 'Sharma Traders', role: 'Customer' });
  t.equal(
    await createParty(fyo, {
      name: 'Sharma Cement Agencies',
      gstin: supplierGstin,
      role: 'Supplier',
    }),
    'Sharma Cement Agencies'
  );
  await createItem(fyo, { name: 'Cement', rate: 360, for: 'Both' });
  // HSN is a text field: a scanned HSN must not fail as a number
  const hsnItem = await createItem(fyo, {
    name: 'Cement OPC 53',
    hsnCode: '25232930',
    for: 'Purchases',
  });
  t.equal(
    await fyo.getValue('Item', hsnItem, 'hsnCode'),
    '25232930',
    'item made with its HSN code'
  );
  t.equal(await findPartyByGstin(fyo, supplierGstin), 'Sharma Cement Agencies');
  t.equal(await findPartyByGstin(fyo, '29AAACR5055K1ZK'), null);
});

test('voice command becomes an unsubmitted sales invoice', async (t) => {
  const context = await loadVoiceContext(fyo, '2026-12-03');
  const draft = parseVoiceCommand(
    'sales invoice to sharma traders 10 bags cement at 350, 18 percent gst',
    context
  );
  t.deepEqual(draft.warnings, []);
  const input = voiceDraftToInvoiceInput(draft);
  t.ok(input, 'draft is complete');
  const { doc, warnings } = await createInvoiceDraft(fyo, input!);
  const invoice = doc as Invoice;
  t.deepEqual(warnings, []);
  t.equal(invoice.schemaName, 'SalesInvoice');
  t.notOk(invoice.submitted, 'left as a draft for the user to check');
  t.equal(invoice.party, 'Sharma Traders');
  t.equal(invoice.items![0].tax, 'GST-18');
  t.equal(invoice.items![0].rate!.float, 350, 'spoken rate beats item rate');
  t.equal(invoice.netTotal!.float, 3500);
  t.equal(invoice.grandTotal!.float, 4130);
  t.equal(
    await fyo.db.count('AccountingLedgerEntry', {
      filters: { referenceName: invoice.name! },
    }),
    0,
    'nothing posted to the ledger'
  );
});

test('rates spoken including tax are converted', async (t) => {
  const { doc } = await createInvoiceDraft(fyo, {
    schemaName: 'SalesInvoice',
    party: 'Sharma Traders',
    date: '2026-12-03',
    lines: [{ item: 'Cement', qty: 2, rate: 118, taxRate: 18 }],
    ratesIncludeTax: true,
    interState: true,
  });
  const invoice = doc as Invoice;
  t.equal(invoice.items![0].tax, 'IGST-18');
  t.equal(invoice.items![0].rate!.float, 100);
  t.equal(invoice.grandTotal!.float, 236);
});

test('scanned e-invoice becomes a draft purchase with matching total', async (t) => {
  const payload = {
    SellerGstin: supplierGstin,
    BuyerGstin: '',
    DocNo: 'SCA/451',
    DocTyp: 'INV',
    DocDt: '25/03/2026',
    TotInvVal: 15930,
    ItemCnt: 1,
    MainHsnCode: '2523',
    Irn: 'f'.repeat(64),
    IrnDt: '2026-03-25 11:02:00',
  };
  const jwt = `e30.${Buffer.from(
    JSON.stringify({ data: JSON.stringify(payload) })
  ).toString('base64url')}.sig`;
  const qr = parseEInvoiceQr(jwt)!;
  const text = extractBillFields(
    'IGST @ 18% 2,430.00\nTaxable Value 13,500.00\nGrand Total 15,930.00'
  );
  const bill = mergeBillSources(qr, text);
  t.equal(bill.taxRate, 18);
  t.equal(bill.interState, true);
  const party = (await findPartyByGstin(fyo, bill.sellerGstin))!;
  const { doc } = await createInvoiceDraft(
    fyo,
    billToInvoiceInput(bill, { party, item: 'Cement', taxRate: bill.taxRate! })
  );
  const invoice = doc as Invoice;
  t.equal(invoice.schemaName, 'PurchaseInvoice');
  t.equal(invoice.grandTotal!.float, 15930, 'draft total equals the bill');
  t.notOk(invoice.submitted);
  const billNo = invoice.get('billNo') ?? invoice.terms;
  t.ok(String(billNo).includes('SCA/451'), 'supplier bill number kept');
});

test('voice payment becomes a draft payment', async (t) => {
  const { doc } = await createPaymentDraft(fyo, {
    paymentType: 'Receive',
    party: 'Sharma Traders',
    amount: 2000,
    date: '2026-12-03',
    mode: 'Cash',
  });
  const payment = doc as Payment;
  t.equal(payment.paymentType, 'Receive');
  t.equal(payment.amount!.float, 2000);
  t.ok(
    payment.account && payment.paymentAccount,
    'accounts filled by formulas'
  );
  t.notOk(payment.submitted);
});

closeTestFyo(fyo, __filename);
