/**
 * Gathers a quarter's Form 140 statement from the books: company and person
 * responsible from settings, one challan record per TDS challan that paid
 * the quarter's deductions, and one deductee record per bill.
 */
import type { Fyo } from 'fyo';
import { getChallanByBill } from 'models/regionalModels/in/TdsChallan';
import { ModelNameEnum } from 'models/types';
import type { Money } from 'pesa';
import type {
  Form140Address,
  Form140Challan,
  Form140Deductor,
  Form140Problem,
  Form140Statement,
} from './form140';
import { getQuarterDates } from './form140';
import {
  getPanFromGstin,
  getPayeeKind,
  getTdsSection,
  isValidPan,
} from './index';

const text = (value: unknown) =>
  value === null || value === undefined ? '' : String(value).trim();
const day = (value: unknown) =>
  value instanceof Date
    ? value.toISOString().slice(0, 10)
    : text(value).slice(0, 10);

function nextDay(date: string) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

async function getAddress(fyo: Fyo, name: string): Promise<Form140Address> {
  if (!name || !(await fyo.db.exists(ModelNameEnum.Address, name))) {
    return { lines: [], city: '', state: '', pincode: '' };
  }
  const [row] = await fyo.db.getAllRaw(ModelNameEnum.Address, {
    fields: ['addressLine1', 'addressLine2', 'city', 'state', 'postalCode'],
    filters: { name },
  });
  return {
    lines: [text(row.addressLine1), text(row.addressLine2)].filter(Boolean),
    city: text(row.city),
    state: text(row.state),
    pincode: text(row.postalCode),
  };
}

/** The company and the person responsible, as set up in the books. */
export async function getDeductor(fyo: Fyo): Promise<Form140Deductor> {
  const settings = await fyo.doc.getDoc(ModelNameEnum.AccountingSettings);
  const print = await fyo.doc.getDoc(ModelNameEnum.PrintSettings);
  const gstin = text(settings.gstin).toUpperCase();
  const address = await getAddress(fyo, text(print.address));
  const email = text(print.email) || text(settings.email);
  const phone = text(print.phone);
  const companyPan =
    text(settings.companyPan).toUpperCase() || getPanFromGstin(gstin);

  const company = {
    name: text(print.companyName) || text(settings.companyName),
    pan: companyPan,
    address,
    email,
    phone,
  };
  return {
    ...company,
    tan: text(settings.tan).toUpperCase(),
    gstin,
    deductorType: text(settings.deductorType),
    responsible: {
      ...company,
      name: text(settings.responsiblePerson),
      designation: text(settings.responsibleDesignation),
      pan: text(settings.responsiblePan).toUpperCase(),
    },
  };
}

export async function loadForm140(
  fyo: Fyo,
  options: {
    taxYear: number;
    quarter: 1 | 2 | 3 | 4;
    previousToken?: string;
    /** `YYYY-MM-DD`, defaults to today */
    created?: string;
  }
): Promise<{ statement: Form140Statement; problems: Form140Problem[] }> {
  const problems: Form140Problem[] = [];
  const { from, to } = getQuarterDates(options.taxYear, options.quarter);
  const bills = await fyo.db.getAllRaw(ModelNameEnum.PurchaseInvoice, {
    fields: [
      'name',
      'party',
      'date',
      'tdsSection',
      'tdsBillValue',
      'tdsRate',
      'tdsAmount',
    ],
    filters: {
      submitted: true,
      cancelled: false,
      date: ['>=', from],
    },
    orderBy: 'date',
    order: 'asc',
  });
  const quarterBills = bills.filter(
    (bill) =>
      day(bill.date) < nextDay(to) && fyo.pesa(text(bill.tdsAmount) || 0).gt(0)
  );

  const parties = await fyo.db.getAllRaw(ModelNameEnum.Party, {
    fields: ['name', 'pan', 'gstin'],
    filters: {
      name: ['in', [...new Set(quarterBills.map((b) => text(b.party)))]],
    },
  });
  const panByParty = new Map(
    parties.map((row) => [
      text(row.name),
      text(row.pan).toUpperCase() || getPanFromGstin(text(row.gstin)),
    ])
  );

  const challanByBill = await getChallanByBill(fyo);
  const challans = new Map<string, Form140Challan>();
  for (const bill of quarterBills) {
    const name = text(bill.name);
    const details = challanByBill.get(name);
    if (!details) {
      problems.push({
        message: `Bill ${name}: TDS is not deposited yet. Record the TDS challan first.`,
        schemaName: ModelNameEnum.PurchaseInvoice,
        name,
      });
      continue;
    }
    let challan = challans.get(details.challan);
    if (!challan) {
      const doc = await fyo.doc.getDoc(
        ModelNameEnum.TdsChallan,
        details.challan
      );
      const rupees = (field: string) =>
        (doc.get(field) as Money | undefined)?.float ?? 0;
      challan = {
        name: details.challan,
        date: details.date,
        bsrCode: details.bsrCode,
        challanNumber: details.challanNumber,
        tax: rupees('tdsAmount'),
        interest: rupees('interest'),
        fee: rupees('fee'),
        deductees: [],
      };
      challans.set(details.challan, challan);
    }

    const date = day(bill.date);
    const pan = panByParty.get(text(bill.party)) ?? '';
    const section = getTdsSection(text(bill.tdsSection), date);
    const kind = isValidPan(pan) ? getPayeeKind(pan) : 'other';
    challan.deductees.push({
      bill: name,
      pan,
      name: text(bill.party),
      sectionCode: section?.paymentCodes[kind] ?? '',
      date,
      amountPaid: fyo.pesa(text(bill.tdsBillValue) || 0).float,
      tax: fyo.pesa(text(bill.tdsAmount) || 0).float,
      rate: Number(bill.tdsRate) || 0,
    });
  }

  const statement: Form140Statement = {
    taxYear: options.taxYear,
    quarter: options.quarter,
    created: options.created ?? new Date().toISOString().slice(0, 10),
    previousToken: text(options.previousToken),
    deductor: await getDeductor(fyo),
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
