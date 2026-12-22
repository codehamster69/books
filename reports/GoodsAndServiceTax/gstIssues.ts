/**
 * Checks a period's GST data for problems that would make a return wrong or
 * make the GST portal reject the upload, so users can find and fix them in
 * Ledra before exporting. Every problem points to the voucher or party that
 * needs fixing. Nothing here calls the portal: it is all local validation.
 */
import { Fyo, t } from 'fyo';
import { DateTime } from 'luxon';
import { Invoice } from 'models/baseModels/Invoice/Invoice';
import { ModelNameEnum } from 'models/types';
import { getStateName, resolveStateName } from 'regional/in/gst-rules';
import { getRcmCategory, isZeroRated } from 'regional/in/gstSupply';
import { BaseGSTR } from './BaseGSTR';
import { GSTR1 } from './GSTR1';
import { GSTR2 } from './GSTR2';
import { getGstr1Lines, loadItems } from './gstr1Json';

export type GstIssueLevel = 'Error' | 'Warning';

export interface GstIssue {
  /** Error: the return or upload will be wrong. Warning: worth a look. */
  level: GstIssueLevel;
  /** The document to open to fix the problem, when there is one */
  schemaName?: string;
  name?: string;
  /** `YYYY-MM-DD` of the voucher */
  date?: string;
  party?: string;
  problem: string;
}

const gstinChars = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** The 15th GSTIN character, computed from the first 14 (GSTN's mod 36). */
export function getGstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = gstinChars.indexOf(first14[i]) * (i % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return gstinChars[(36 - (sum % 36)) % 36];
}

/** Why a GSTIN is invalid, or null when it is valid. */
export function getGstinProblem(gstin: string): string | null {
  const value = gstin.trim().toUpperCase();
  if (!/^[0-9]{2}[0-9A-Z]{13}$/.test(value)) {
    return t`must be 15 characters: a 2-digit state code then letters and digits`;
  }
  if (!getStateName(value.slice(0, 2))) {
    return t`starts with ${value.slice(0, 2)}, which is not a GST state code`;
  }
  if (getGstinCheckChar(value) !== value[14]) {
    return t`fails the check digit, so it has a typing mistake`;
  }
  return null;
}

/** Why an HSN or SAC code can't be filed, or null when it is fine. */
export function getHsnProblem(hsn: string): string | null {
  if (!hsn) {
    return t`has no HSN/SAC code`;
  }
  if (!/^[0-9]+$/.test(hsn)) {
    return t`has HSN/SAC "${hsn}", which must be digits only`;
  }
  if (![4, 6, 8].includes(hsn.length)) {
    return t`has HSN/SAC "${hsn}", which must have 4, 6 or 8 digits`;
  }
  return null;
}

/** GSTR-1 invoice numbers: at most 16 letters, digits, / and -. */
const invoiceNumberPattern = /^[A-Za-z0-9/-]{1,16}$/;

/** Tax may differ from rate times value by rounding; more than this is flagged. */
const taxTolerance = 1;

/** The place of supply set on the invoice or its address, if any. */
function getStatedPlace(report: BaseGSTR, doc: Invoice): string {
  const place =
    resolveStateName(doc.placeOfSupply) || resolveStateName(doc.pos);
  if (place) {
    return place;
  }
  const party = report._partyMap.get(doc.party!) ?? {};
  const address = (doc.billingAddress || party.address) as string | undefined;
  const values = address ? report._addressMap.get(address) : undefined;
  return resolveStateName(values?.pos) || resolveStateName(values?.state);
}

export interface GstCheckOptions {
  /**
   * Also check what e-invoices need (seller and buyer address, city and PIN)
   * on invoices to registered buyers. Only businesses above the e-invoice
   * turnover limit need this, so it is off by default.
   */
  eInvoice?: boolean;
}

export async function getGstIssues(
  fyo: Fyo,
  fromDate: string,
  toDate: string,
  { eInvoice = false }: GstCheckOptions = {}
): Promise<GstIssue[]> {
  const issues: GstIssue[] = [];
  const gstin = (
    ((await fyo.getValue(ModelNameEnum.AccountingSettings, 'gstin')) as
      | string
      | null) ?? ''
  ).toUpperCase();
  if (!gstin) {
    issues.push({
      level: 'Error',
      problem: t`Your company GSTIN is not set. Set it in Settings.`,
    });
  } else {
    const problem = getGstinProblem(gstin);
    if (problem) {
      issues.push({
        level: 'Error',
        problem: t`Your company GSTIN ${gstin} ${problem}. Fix it in Settings.`,
      });
    }
  }

  const withBillOfEntry = new Set(
    (
      await fyo.db.getAllRaw(ModelNameEnum.BillOfEntry, {
        fields: ['purchaseInvoice'],
        filters: { submitted: true, cancelled: false },
      })
    ).map(({ purchaseInvoice }) => String(purchaseInvoice ?? ''))
  );
  const checkedParties = new Set<string>();
  for (const report of [new GSTR1(fyo), new GSTR2(fyo)]) {
    const isSales = report.gstrType === 'GSTR-1';
    report.fromDate = fromDate;
    report.toDate = toDate;
    const docs = await report.loadInvoiceDocs();
    const items = await loadItems(
      fyo,
      docs.flatMap((doc) => (doc.items ?? []).map((item) => item.item ?? ''))
    );

    for (const doc of docs) {
      const row = report.getGstrRowFromDoc(doc, gstin || null);
      const at = {
        schemaName: doc.schemaName,
        name: doc.name!,
        date: DateTime.fromJSDate(doc.date!).toISODate(),
        party: doc.party!,
      };
      const add = (level: GstIssueLevel, problem: string) =>
        issues.push({ level, ...at, problem });

      if (row.gstin && !checkedParties.has(doc.party!)) {
        checkedParties.add(doc.party!);
        const problem = getGstinProblem(row.gstin);
        if (problem) {
          issues.push({
            level: 'Error',
            schemaName: ModelNameEnum.Party,
            name: doc.party!,
            party: doc.party!,
            problem: t`GSTIN ${row.gstin} ${problem}`,
          });
        }
      }

      if (isSales && !invoiceNumberPattern.test(doc.name!)) {
        add(
          'Error',
          t`Invoice number can't be filed: GSTN allows at most 16 letters, digits, / and -`
        );
      }

      const zeroRated = isZeroRated(row.supplyType);
      const isExport = row.supplyType === 'Export';
      const isRcm = row.reverseCharge === 'Y';
      const statedPlace = getStatedPlace(report, doc);
      if (isSales && !isExport && !statedPlace && !row.gstin) {
        add(
          'Warning',
          t`No place of supply on the invoice or the customer's address, so your own state is assumed`
        );
      }

      if (isSales && row.supplyType !== 'Regular' && !isExport && !row.gstin) {
        add(
          'Error',
          t`Supplies to SEZ and deemed exports need the customer's GSTIN`
        );
      }

      const buyerState = resolveStateName(row.gstin.slice(0, 2));
      if (
        isSales &&
        !isExport &&
        buyerState &&
        row.place &&
        buyerState !== row.place
      ) {
        add(
          'Warning',
          t`Place of supply ${row.place} differs from the buyer's GSTIN state ${buyerState}`
        );
      }

      const lines = await getGstr1Lines(fyo, doc, items);
      const isGoodsLine = (index: number) =>
        !lines[index].hsn.startsWith('99') &&
        !items.get(doc.items?.[index].item ?? '')?.isService;
      const charged = (head: 'igst' | 'cgst' | 'sgst') =>
        lines.some((line) => !line[head].isZero());
      const isAbroad =
        !isSales && report._partyMap.get(doc.party!)?.gstType === 'Overseas';
      if ((zeroRated || isAbroad) && (charged('cgst') || charged('sgst'))) {
        add(
          'Error',
          t`Exports, supplies to SEZ and imports carry IGST, but CGST/SGST was charged`
        );
      } else if (!row.inState && (charged('cgst') || charged('sgst'))) {
        add(
          'Error',
          t`Supply to ${row.place} is inter-state but CGST/SGST was charged instead of IGST`
        );
      } else if (row.inState && charged('igst')) {
        add(
          'Error',
          t`Supply within ${row.place} is intra-state but IGST was charged instead of CGST/SGST`
        );
      }

      (doc.items ?? []).forEach((item, index) => {
        const label = String(item.item ?? '');
        if (!item.tax && !zeroRated && !(isAbroad && isGoodsLine(index))) {
          add(
            'Warning',
            t`Item "${label}" has no GST tax template, so it is reported as nil rated`
          );
        }
        const hsnProblem = isSales ? getHsnProblem(lines[index].hsn) : null;
        if (hsnProblem) {
          add('Error', t`Item "${label}" ${hsnProblem}`);
        }
      });

      const isGoods = lines.some((_, index) => isGoodsLine(index));
      if (
        isExport &&
        !doc.isReturn &&
        isGoods &&
        !(doc.get('shippingBillNo') && doc.get('shippingBillDate'))
      ) {
        add(
          'Warning',
          t`Export of goods without a shipping bill number and date. The refund is held until GSTR-1 has them`
        );
      }

      const category =
        !isSales && !isRcm && !row.gstin && !isAbroad
          ? lines
              .map((line) => getRcmCategory(line.hsn, at.date))
              .find((match) => match)
          : undefined;
      if (category) {
        add(
          'Warning',
          t`Buying ${category.name} from a supplier with no GSTIN may fall under reverse charge. If it does, tick Reverse Charge on the bill`
        );
      }
      if (isAbroad && !isRcm && lines.some((_, index) => !isGoodsLine(index))) {
        add(
          'Warning',
          t`Services from abroad are under reverse charge. Tick Reverse Charge on the bill`
        );
      }

      const zero = fyo.pesa(0);
      const expected = lines.reduce(
        (sum, line) =>
          line.kind === 'taxable'
            ? sum.add(line.taxable.percent(line.rate))
            : sum,
        zero
      );
      const posted = lines.reduce(
        (sum, line) => sum.add(line.igst).add(line.cgst).add(line.sgst),
        zero
      );
      if (posted.sub(expected).abs().gt(taxTolerance)) {
        add(
          'Warning',
          t`Tax charged ${fyo.format(
            posted,
            'Currency'
          )} differs from ${fyo.format(
            expected,
            'Currency'
          )} worked out from the GST rates`
        );
      }

      if (
        isAbroad &&
        isGoods &&
        !doc.isReturn &&
        !withBillOfEntry.has(doc.name!)
      ) {
        add(
          'Warning',
          t`Goods from abroad without a bill of entry. Add it to claim the IGST paid to customs`
        );
      }

      if (
        isRcm &&
        posted.isZero() &&
        !(isAbroad && lines.every((_, index) => isGoodsLine(index)))
      ) {
        add(
          'Error',
          t`Reverse charge is ticked but no GST is worked out. Choose a GST rate on the items`
        );
      }

      if (!isSales && !isRcm && !row.gstin && !posted.isZero()) {
        add(
          'Warning',
          t`GST was charged by a supplier with no GSTIN, so this input tax credit can't be claimed`
        );
      }
    }
  }

  if (eInvoice) {
    issues.push(...(await getEInvoiceIssues(fyo, fromDate, toDate)));
  }

  const rank = (issue: GstIssue) => (issue.level === 'Error' ? 0 : 1);
  return issues.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.date ?? '').localeCompare(b.date ?? '') ||
      (a.name ?? '').localeCompare(b.name ?? '')
  );
}

/**
 * Address problems that would make the e-invoice portal reject an invoice.
 * GSTIN and document number problems are left out: the checks above already
 * report them.
 */
async function getEInvoiceIssues(
  fyo: Fyo,
  fromDate: string,
  toDate: string
): Promise<GstIssue[]> {
  const {
    getEDocuments,
    getSelfInvoiceDocuments,
    RCM_EINVOICE_MANDATORY_FROM,
  } = await import('regional/in/edocs/eDocuments');
  const documents = [
    ...(await getEDocuments(fyo, fromDate, toDate)),
    ...(await getSelfInvoiceDocuments(fyo, fromDate, toDate)).filter(
      ({ date }) => date >= RCM_EINVOICE_MANDATORY_FROM
    ),
  ];
  const issues: GstIssue[] = [];
  const sellerProblems = new Set<string>();
  for (const document of documents) {
    const isSales = document.schemaName === ModelNameEnum.SalesInvoice;
    for (const problem of document.problems) {
      if (!/address|city|PIN/.test(problem)) {
        continue;
      }
      // The seller is the company: report its address once, not per invoice.
      if (problem.startsWith(isSales ? 'Seller' : 'Buyer')) {
        sellerProblems.add(problem.replace(/^Buyer/, 'Seller'));
        continue;
      }
      issues.push({
        level: 'Error',
        schemaName: document.schemaName,
        name: document.name,
        date: document.date,
        party: (isSales ? document.buyer : document.seller).legalName,
        problem: t`E-invoice: ${problem}`,
      });
    }
  }
  for (const problem of sellerProblems) {
    issues.push({
      level: 'Error',
      problem: t`E-invoice: ${problem}. Set your address in Print Settings.`,
    });
  }
  return issues;
}
