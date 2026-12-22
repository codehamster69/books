/** Payslips as A4 wide HTML with inline styles, for preview, PDF and print. */
import { t } from 'fyo';
import { formatIndianFigures, getChequeAmountInWords } from './cheque';

export interface PayslipAmount {
  label: string;
  amount: number;
}

export interface Payslip {
  company: string;
  address: string;
  monthLabel: string;
  name: string;
  code: string;
  designation: string;
  department: string;
  joiningDate: string;
  pan: string;
  uan: string;
  esiNumber: string;
  bankAccountNumber: string;
  paidDays: number;
  unpaidDays: number;
  /** Lines of the salary components */
  earnings: PayslipAmount[];
  otherDeductions: PayslipAmount[];
  pf: number;
  esi: number;
  professionalTax: number;
  lwf: number;
  tds: number;
  advance: number;
  gross: number;
  deductions: number;
  net: number;
  pfEmployer: number;
  esiEmployer: number;
  yearGross: number;
  yearTds: number;
  leaveBalance: number;
}

const entities: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escape = (value: unknown) =>
  String(value).replace(/[&<>"']/g, (c) => entities[c]);

const money = (amount: number) =>
  `${amount < 0 ? '-' : ''}${formatIndianFigures(amount)}`;

const cell = (value: unknown, style = '') =>
  `<td style="padding:3px 6px;vertical-align:top;${style}">${escape(
    value
  )}</td>`;

const table = (rows: string[]) =>
  `<table style="width:100%;border-collapse:collapse">${rows
    .map((row) => `<tr>${row}</tr>`)
    .join('')}</table>`;

const rule = 'border-bottom:1px solid #999;';
const right = 'text-align:right;white-space:nowrap;';

function getColumn(
  title: string,
  lines: PayslipAmount[],
  total: PayslipAmount
): string {
  return table([
    cell(title, `font-weight:bold;${rule}`) +
      cell(t`Amount (Rs.)`, `font-weight:bold;${rule}${right}`),
    ...lines
      .filter(({ amount }) => amount)
      .map(({ label, amount }) => cell(label) + cell(money(amount), right)),
    cell(total.label, 'font-weight:bold;border-top:1px solid #999') +
      cell(
        money(total.amount),
        `font-weight:bold;border-top:1px solid #999;${right}`
      ),
  ]);
}

export function getPayslipHtml(slip: Payslip): string {
  const details: [string, string | number][] = [
    [t`Name`, slip.name],
    [t`Employee code`, slip.code],
    [t`Designation`, slip.designation],
    [t`Department`, slip.department],
    [t`Joining date`, slip.joiningDate],
    [t`PAN`, slip.pan],
    [t`UAN`, slip.uan],
    [t`ESI number`, slip.esiNumber],
    [
      t`Bank account`,
      slip.bankAccountNumber ? `XXXX${slip.bankAccountNumber.slice(-4)}` : '',
    ],
    [t`Days paid`, slip.paidDays],
    [t`Days not paid`, slip.unpaidDays],
    [t`Leave balance`, slip.leaveBalance],
  ];
  const detailCells = details.map(
    ([label, value]) =>
      cell(label, 'color:#555;width:18%') +
      cell(value === '' ? '-' : value, 'width:32%')
  );
  const detailRows: string[] = [];
  for (let i = 0; i < detailCells.length; i += 2) {
    detailRows.push(detailCells[i] + (detailCells[i + 1] ?? ''));
  }

  const deductions = [
    ...slip.otherDeductions,
    { label: t`Provident Fund`, amount: slip.pf },
    { label: t`ESI`, amount: slip.esi },
    { label: t`Professional Tax`, amount: slip.professionalTax },
    { label: t`Labour Welfare Fund`, amount: slip.lwf },
    { label: t`Income Tax (TDS)`, amount: slip.tds },
    { label: t`Advance taken back`, amount: slip.advance },
  ];
  const column = 'width:50%;vertical-align:top;padding:0 6px';
  const block = (html: string) => `<div style="margin-top:14px">${html}</div>`;

  return [
    '<div style="width:210mm;box-sizing:border-box;padding:12mm;background:#fff;color:#000;font-family:Arial,sans-serif;font-size:12px;line-height:1.4">',
    `<div style="font-size:18px;font-weight:bold">${escape(
      slip.company
    )}</div>`,
    `<div>${escape(slip.address)}</div>`,
    `<div style="margin-top:8px;padding-bottom:6px;font-size:14px;font-weight:bold;${rule}">${escape(
      t`Payslip for ${slip.monthLabel}`
    )}</div>`,
    block(table(detailRows)),
    block(
      table([
        `<td style="${column}">${getColumn(t`Earnings`, slip.earnings, {
          label: t`Gross pay`,
          amount: slip.gross,
        })}</td><td style="${column}">${getColumn(t`Deductions`, deductions, {
          label: t`Total deductions`,
          amount: slip.deductions,
        })}</td>`,
      ])
    ),
    block(
      `<div style="font-size:15px;font-weight:bold">${escape(
        t`Net pay`
      )}: Rs. ${money(slip.net)}</div><div>${escape(
        getChequeAmountInWords(slip.net)
      )}</div>`
    ),
    block(
      table([
        cell(t`Employer's PF contribution`) +
          cell(money(slip.pfEmployer), right),
        cell(t`Employer's ESI contribution`) +
          cell(money(slip.esiEmployer), right),
        cell(t`Gross pay this tax year`) + cell(money(slip.yearGross), right),
        cell(t`TDS this tax year`) + cell(money(slip.yearTds), right),
      ])
    ),
    '</div>',
  ].join('');
}

/** Several payslips, each starting on a new page. */
export function getPayslipsHtml(slips: Payslip[]): string {
  return slips
    .map(
      (slip, i) =>
        `<div style="${i ? 'break-before:page' : ''}">${getPayslipHtml(
          slip
        )}</div>`
    )
    .join('');
}
