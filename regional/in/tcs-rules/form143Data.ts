/**
 * Gathers a quarter's Form 143 statement from the books: company and person
 * responsible from settings, one challan record per TCS challan that paid
 * the quarter's collections, and one collectee record per sales bill, net
 * of returns made against it in the same challan.
 */
import type { Fyo } from 'fyo';
import { getTcsChallanByBill } from 'models/regionalModels/in/TcsChallan';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import type {
  Form140Challan,
  Form140Deductee,
  Form140Problem,
} from '../tds-rules/form140';
import { getQuarterDates } from '../tds-rules/form140';
import { loadForm140 } from '../tds-rules/form140Data';
import { getPanFromGstin } from '../tds-rules/index';
import type { Form143Statement } from './form143';
import { getTcsSection } from './index';

const text = (value: unknown) =>
  value === null || value === undefined ? '' : String(value).trim();
const day = (value: unknown) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : text(value).slice(0, 10);
const round = (value: number) => Math.round(value * 100) / 100 || 0;

function nextDay(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export async function loadForm143(
  fyo: Fyo,
  options: {
    taxYear: number;
    quarter: 1 | 2 | 3 | 4;
    previousToken?: string;
    /** `YYYY-MM-DD`, defaults to today */
    created?: string;
  }
): Promise<{ statement: Form143Statement; problems: Form140Problem[] }> {
  // Company, person responsible and token are the same as for Form 140;
  // its own challans and problems are ignored here.
  const base = await loadForm140(fyo, options);
  const problems: Form140Problem[] = [];

  const { from, to } = getQuarterDates(options.taxYear, options.quarter);
  const rows = await fyo.db.getAllRaw(ModelNameEnum.SalesInvoice, {
    fields: [
      'name',
      'party',
      'date',
      'returnAgainst',
      'tcsSection',
      'tcsBase',
      'tcsRate',
      'tcsAmount',
    ],
    filters: { submitted: true, cancelled: false, date: ['>=', from] },
    orderBy: 'date',
    order: 'asc',
  });
  const bills = rows.filter(
    (row) =>
      day(row.date) < nextDay(to) &&
      !fyo.pesa(text(row.tcsAmount) || 0).isZero()
  );

  const parties = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'pan', 'gstin'],
    filters: { name: ['in', [...new Set(bills.map((b) => text(b.party)))]] },
  });
  const panByParty = new Map(
    parties.map((row) => [
      text(row.name),
      text(row.pan).toUpperCase() || getPanFromGstin(text(row.gstin)),
    ])
  );

  const challanByBill = await getTcsChallanByBill(fyo);
  const challans = new Map<string, Form140Challan>();
  const recordByBill = new Map<string, Form140Deductee>();
  const getChallan = async (bill: string) => {
    const details = challanByBill.get(bill);
    if (!details) {
      problems.push({
        message: `Bill ${bill}: TCS is not deposited yet. Record the TCS challan first.`,
        schemaName: ModelNameEnum.SalesInvoice,
        name: bill,
      });
      return null;
    }
    let challan = challans.get(details.challan);
    if (!challan) {
      const doc = await fyo.doc.getDoc(
        ModelNameEnum.TcsChallan,
        details.challan
      );
      const rupees = (field: string) =>
        (doc.get(field) as Money | undefined)?.float ?? 0;
      challan = {
        name: details.challan,
        date: details.date,
        bsrCode: details.bsrCode,
        challanNumber: details.challanNumber,
        tax: rupees('tcsAmount'),
        interest: rupees('interest'),
        fee: rupees('fee'),
        deductees: [],
      };
      challans.set(details.challan, challan);
    }
    return challan;
  };

  // Sales first, then returns, so a return can be netted against its bill.
  const sorted = [
    ...bills.filter((row) => !text(row.returnAgainst)),
    ...bills.filter((row) => !!text(row.returnAgainst)),
  ];
  for (const bill of sorted) {
    const name = text(bill.name);
    const original = text(bill.returnAgainst);
    const challan = await getChallan(name);
    if (!challan) {
      continue;
    }
    const value = fyo.pesa(text(bill.tcsBase) || 0).float;
    const tax = fyo.pesa(text(bill.tcsAmount) || 0).float;

    if (original) {
      const record = recordByBill.get(original);
      if (!record || challanByBill.get(original)?.challan !== challan.name) {
        problems.push({
          message: `Return ${name} reduces TCS on bill ${original}, which is in another quarter or challan. Ledra cannot file that correction yet; ask your CA.`,
          schemaName: ModelNameEnum.SalesInvoice,
          name,
        });
        continue;
      }
      record.amountPaid = round(record.amountPaid + value);
      record.tax = round(record.tax + tax);
      continue;
    }

    const date = day(bill.date);
    const section = getTcsSection(text(bill.tcsSection), date);
    const record: Form140Deductee = {
      bill: name,
      pan: panByParty.get(text(bill.party)) ?? '',
      name: text(bill.party),
      sectionCode: section?.collectionCode ?? '',
      date,
      amountPaid: value,
      tax,
      rate: Number(bill.tcsRate) || 0,
    };
    recordByBill.set(name, record);
    challan.deductees.push(record);
  }

  // A bill returned in full leaves nothing to report.
  for (const challan of challans.values()) {
    challan.deductees = challan.deductees.filter(
      (record) => record.amountPaid > 0 && record.tax > 0
    );
  }

  const statement: Form143Statement = {
    ...base.statement,
    challans: [...challans.values()].sort((a, b) =>
      a.date === b.date
        ? a.name.localeCompare(b.name)
        : a.date < b.date
        ? -1
        : 1
    ),
  };
  return { statement, problems };
}
