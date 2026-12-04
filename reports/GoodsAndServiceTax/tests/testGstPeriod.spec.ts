import { DateTime } from 'luxon';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import test from 'tape';
import { closeTestFyo, getTestFyo, setupTestFyo } from 'tests/helpers';
import { gstPeriodFilter } from '../BaseGSTR';
import { getGSTR3BData } from '../GSTR3B';

const fyo = getTestFyo();
setupTestFyo(fyo, __filename);

/** A local date and time, stored the way the invoice form stores it. */
const at = (local: string) => DateTime.fromISO(local).toJSDate();

test('gstPeriodFilter covers whole local days', (t) => {
  const [lt, end, ge, start] = gstPeriodFilter('2026-04-01', '2026-04-30');
  t.equal(lt, '<');
  t.equal(end, DateTime.fromISO('2026-05-01T00:00').toUTC().toISO());
  t.equal(ge, '>=');
  t.equal(start, DateTime.fromISO('2026-04-01T00:00').toUTC().toISO());
  t.end();
});

test('GST returns include the last day of the period, by local date', async (t) => {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  await settings.set('gstin', '29AAAAA0000A1Z5');
  await settings.sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Item, { name: 'Widget', rate: 100, tax: 'GST-18' })
    .sync();
  await fyo.doc
    .getNewDoc(ModelNameEnum.Party, {
      name: 'Buyer',
      gstin: '29BBBBB0000B1Z5',
      gstType: 'Registered Regular',
    })
    .sync();

  for (const date of [
    '2026-04-01T00:30', // first minutes of the period
    '2026-04-30T18:00', // evening of the last day
    '2026-05-01T01:00', // just after midnight: next period
    '2026-03-31T23:30', // just before: previous period
  ]) {
    const doc = fyo.doc.getNewDoc(ModelNameEnum.SalesInvoice, {
      party: 'Buyer',
      account: 'Debtors',
      date: at(date),
      items: [{ item: 'Widget', quantity: 1, rate: 100 }],
    }) as Invoice;
    await doc.sync();
    await doc.submit();
  }

  const data = await getGSTR3BData(fyo, '2026-04-01', '2026-04-30');
  t.equal(data.outward.taxable.float, 200, 'April has the two April invoices');
  t.end();
});

closeTestFyo(fyo, __filename);
