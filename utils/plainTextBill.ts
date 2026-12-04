/**
 * Plain-text (dot-matrix) bill. Builds fixed-width lines from the same
 * formatted print values the HTML templates use, so a dot-matrix printer can
 * print it in fast draft mode on plain or pre-printed continuous paper.
 * ASCII only: dot-matrix text mode has no rupee sign, so it prints "Rs.".
 */

type Values = Record<string, unknown>;
type Row = Record<string, string>;

const str = (value: unknown): string =>
  value === undefined || value === null ? '' : String(value);

export type PlainTextOptions = {
  /** 80 columns (A4/letter width) or 136 (wide carriage). */
  width?: number;
  /** Blank lines left at the top for pre-printed stationery. */
  topMargin?: number;
};

export function toAscii(value: unknown): string {
  return String(value ?? '')
    .replace(/₹\s?/g, 'Rs.')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/·/g, '-')
    .replace(/ /g, ' ')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E\n]/g, '');
}

export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of toAscii(text).split('\n')) {
    let line = '';
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      if (word.length > width) {
        if (line) lines.push(line);
        for (let i = 0; i < word.length; i += width) {
          lines.push(word.slice(i, i + width));
        }
        line = '';
        continue;
      }

      if (!line) {
        line = word;
      } else if (line.length + 1 + word.length <= width) {
        line += ` ${word}`;
      } else {
        lines.push(line);
        line = word;
      }
    }

    lines.push(line);
  }

  return lines;
}

function pad(text: string, width: number, align: 'l' | 'r' | 'c' = 'l') {
  const value = toAscii(text).slice(0, width);
  const space = width - value.length;
  if (align === 'r') return ' '.repeat(space) + value;
  if (align === 'c') {
    const left = Math.floor(space / 2);
    return ' '.repeat(left) + value + ' '.repeat(space - left);
  }
  return value + ' '.repeat(space);
}

type Column = { key: string; label: string; width: number; align: 'l' | 'r' };

function getColumns(width: number, showHsn: boolean, showGst: boolean) {
  const columns: Column[] = [
    { key: 'sr', label: '#', width: 3, align: 'r' },
    { key: 'item', label: 'Item', width: 0, align: 'l' },
  ];
  if (showHsn)
    columns.push({ key: 'hsn', label: 'HSN/SAC', width: 8, align: 'l' });
  columns.push({ key: 'qty', label: 'Qty', width: 8, align: 'r' });
  if (width > 100)
    columns.push({ key: 'unit', label: 'Unit', width: 6, align: 'l' });
  columns.push({
    key: 'rate',
    label: 'Rate',
    width: width > 100 ? 14 : 11,
    align: 'r',
  });
  if (showGst) columns.push({ key: 'gst', label: 'GST', width: 4, align: 'r' });
  if (width > 100)
    columns.push({ key: 'taxable', label: 'Taxable', width: 15, align: 'r' });
  columns.push({
    key: 'amount',
    label: 'Amount',
    width: width > 100 ? 15 : 13,
    align: 'r',
  });

  const fixed = columns.reduce((sum, c) => sum + c.width, 0);
  const gaps = columns.length - 1;
  columns[1].width = Math.max(width - fixed - gaps, 10);
  return columns;
}

/** Table cells drop the currency sign to fit; the totals keep it. */
function withoutCurrency(value: string): string {
  return toAscii(value).replace(/^(-?)Rs\.\s?/, '$1');
}

function line(columns: Column[], cells: Record<string, string>) {
  return columns
    .map((c) => pad(withoutCurrency(cells[c.key] ?? ''), c.width, c.align))
    .join(' ');
}

function twoColumn(left: string, right: string, width: number) {
  const l = toAscii(left);
  const r = toAscii(right);
  const space = width - l.length - r.length;
  if (space < 1) {
    return [pad(l, width), pad(r, width, 'r')];
  }
  return [l + ' '.repeat(space) + r];
}

function getTitle(doc: Values, print: Values) {
  if (doc.entryType === 'SalesInvoice') {
    return doc.returnAgainst
      ? 'CREDIT NOTE'
      : String(print.invoiceTitle || 'Tax Invoice').toUpperCase();
  }
  if (doc.entryType === 'PurchaseInvoice') {
    return doc.returnAgainst ? 'DEBIT NOTE' : 'PURCHASE BILL';
  }
  return String(doc.entryLabel ?? '').toUpperCase();
}

export function getPlainTextBill(
  values: { doc: Values; print: Values },
  options: PlainTextOptions = {}
): string {
  const width = options.width && options.width > 100 ? 136 : 80;
  const { doc, print } = values;
  const out: string[] = [];
  const rule = (ch: string) => out.push(ch.repeat(width));
  const center = (text: string) =>
    wrap(text, width).forEach((l) => out.push(pad(l, width, 'c').trimEnd()));

  for (let i = 0; i < (options.topMargin ?? 0); i++) out.push('');

  if (
    print.headerStyle !== 'Pre-printed' &&
    print.headerStyle !== 'Letterhead Image'
  ) {
    center(String(print.companyName ?? '').toUpperCase());
    const links = print.links as Values | undefined;
    const address = (links?.address as Values | undefined)?.addressDisplay;
    if (address) center(String(address));
    const ids = [
      print.gstin ? `GSTIN: ${str(print.gstin)}` : '',
      print.companyState
        ? `State: ${str(print.companyState)} (${str(print.companyStateCode)})`
        : '',
    ].filter(Boolean);
    if (ids.length) center(ids.join('  '));
    const contact = [print.phone, print.email].filter(Boolean).join('  ');
    if (contact) center(String(contact));
  }

  rule('=');
  center(getTitle(doc, print));
  rule('=');

  const party = (doc.links as Values | undefined)?.party as Values | undefined;
  const partyAddress = (
    (party?.links as Values | undefined)?.address as Values | undefined
  )?.addressDisplay;
  const partyLabel = String(doc.entryType ?? '').startsWith('Purchase')
    ? 'Supplier'
    : 'Bill To';
  const left = [
    `${str(partyLabel)}: ${str(doc.party)}`,
    ...(partyAddress
      ? wrap(String(partyAddress), Math.floor(width * 0.6))
      : []),
    ...(party?.gstin ? [`GSTIN: ${str(party.gstin)}`] : []),
  ];
  const right = [
    `No.: ${str(doc.name)}`,
    `Date: ${str(doc.date)}`,
    ...(doc.returnAgainst ? [`Against: ${str(doc.returnAgainst)}`] : []),
    ...(print.showPlaceOfSupply && doc.placeOfSupply
      ? [`Place of Supply: ${str(doc.placeOfSupply)}`]
      : []),
  ];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    out.push(...twoColumn(left[i] ?? '', right[i] ?? '', width));
  }

  const items = (doc.items as Row[] | undefined) ?? [];
  const gstLines = (doc.gstLines as Row[] | undefined) ?? [];
  const showHsn = !!print.showColHsn && items.some((r) => r.hsnCode);
  const showGst = !!print.showColGstRate && gstLines.length > 0;
  const columns = getColumns(width, showHsn, showGst);
  const itemWidth = columns[1].width;

  rule('-');
  out.push(
    line(columns, Object.fromEntries(columns.map((c) => [c.key, c.label])))
  );
  rule('-');
  items.forEach((row, i) => {
    const names = wrap(String(row.item ?? ''), itemWidth);
    out.push(
      line(columns, {
        sr: String(i + 1),
        item: names[0] ?? '',
        hsn: row.hsnCode ?? '',
        qty: row.qty ?? '',
        unit: row.unit ?? '',
        rate: row.rate ?? '',
        gst: gstLines[i]?.gstRate ?? '',
        taxable: gstLines[i]?.taxable ?? '',
        amount: row.amount ?? '',
      }).trimEnd()
    );
    for (const extra of names.slice(1)) {
      out.push(line(columns, { item: extra }).trimEnd());
    }
  });
  rule('-');

  const totalWidth = Math.min(44, width);
  const total = (label: string, value: unknown) =>
    value
      ? out.push(
          pad(
            `${label}${pad(String(value), totalWidth - label.length, 'r')}`,
            width,
            'r'
          )
        )
      : 0;
  total('Subtotal', doc.netTotal);
  if (doc.totalDiscount) total('Discount', `-${str(doc.totalDiscount)}`);
  for (const tax of (doc.taxes as Row[] | undefined) ?? [])
    total(String(tax.account), tax.amount);
  if (doc.tcsCollected) total(str(doc.tcsLabel), doc.tcsCollected);
  out.push(pad('-'.repeat(totalWidth), width, 'r'));
  total('GRAND TOTAL', doc.grandTotal);
  out.push(...wrap(`Amount in words: ${str(doc.grandTotalInWords)}`, width));

  const hsn = (doc.hsnSummary as Row[] | undefined) ?? [];
  if (print.showHsnSummary && hsn.length) {
    rule('-');
    const hc: Column[] = [
      { key: 'hsnCode', label: 'HSN/SAC', width: 10, align: 'l' },
      { key: 'gstRate', label: 'Rate', width: 5, align: 'r' },
      { key: 'taxable', label: 'Taxable', width: 15, align: 'r' },
      ...(doc.hasCgst
        ? ([
            { key: 'cgst', label: 'CGST', width: 13, align: 'r' },
            { key: 'sgst', label: 'SGST', width: 13, align: 'r' },
          ] as Column[])
        : []),
      ...(doc.hasIgst
        ? ([{ key: 'igst', label: 'IGST', width: 13, align: 'r' }] as Column[])
        : []),
      { key: 'totalTax', label: 'Total Tax', width: 14, align: 'r' },
    ];
    out.push(
      line(hc, Object.fromEntries(hc.map((c) => [c.key, c.label]))).trimEnd()
    );
    for (const row of hsn) out.push(line(hc, row).trimEnd());
    out.push(
      line(hc, {
        ...(doc.hsnTotal as Row),
        hsnCode: 'Total',
        gstRate: '',
      }).trimEnd()
    );
  }

  rule('-');
  for (const bank of (print.bankLines as
    | { label: string; value: string }[]
    | undefined) ?? []) {
    out.push(`${bank.label}: ${toAscii(bank.value)}`);
  }
  if (print.upiId) out.push(`UPI: ${toAscii(print.upiId)}`);
  if (doc.terms) out.push(...wrap(`Notes: ${str(doc.terms)}`, width));
  if (print.declaration && doc.entryType === 'SalesInvoice') {
    out.push(...wrap(`Declaration: ${str(print.declaration)}`, width));
  }

  out.push('');
  out.push(pad(`For ${str(print.companyName)}`, width, 'r'));
  out.push('', '');
  out.push(
    pad(String(print.signatoryLabel || 'Authorised Signatory'), width, 'r')
  );

  return out.map((l) => l.trimEnd()).join('\n') + '\n';
}
