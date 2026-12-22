/**
 * Layout of barcode label sheets: pure, so the preview, the print and the
 * tests all use the same HTML. Sizes are in millimetres.
 */
import { code128Svg, code128Width } from './code128';

export type LabelPreset = {
  id: string;
  pageWidth: number;
  pageHeight: number;
  columns: number;
  rows: number;
  width: number;
  height: number;
  left: number;
  top: number;
  gapX: number;
  gapY: number;
};

const roll = (id: string, width: number, columns: number): LabelPreset => ({
  id,
  pageWidth: columns * width + (columns - 1) * 2,
  pageHeight: 25,
  columns,
  rows: 1,
  width,
  height: 25,
  left: 0,
  top: 0,
  gapX: 2,
  gapY: 0,
});

export const labelPresets: LabelPreset[] = [
  // A4 sheets with the common 65 and 24 label die cuts.
  {
    id: 'a4-65',
    pageWidth: 210,
    pageHeight: 297,
    columns: 5,
    rows: 13,
    width: 38.1,
    height: 21.2,
    left: 4.75,
    top: 10.7,
    gapX: 2.5,
    gapY: 0,
  },
  {
    id: 'a4-24',
    pageWidth: 210,
    pageHeight: 297,
    columns: 3,
    rows: 8,
    width: 63.5,
    height: 33.9,
    left: 7.25,
    top: 12.9,
    gapX: 2.5,
    gapY: 0,
  },
  roll('roll-50x25', 50, 1),
  roll('roll-38x25', 38, 2),
];

export type Label = { barcode: string; name: string; price: string };

export type LabelLines = {
  company: boolean;
  name: boolean;
  price: boolean;
  code: boolean;
};

export const MAX_LABELS = 2000;

/**
 * Width of one bar module: a whole number of 203 dpi printer dots (0.125mm),
 * as wide as the label allows, up to 0.375mm.
 */
export function getModuleWidth(barcode: string, labelWidth: number): number {
  const dots = Math.floor((labelWidth - 2) / code128Width(barcode) / 0.125);
  if (dots < 2) {
    throw new Error(`Barcode "${barcode}" is too long for this label`);
  }

  return Math.min(dots, 3) * 0.125;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function getLabelHtml(
  label: Label,
  preset: LabelPreset,
  lines: LabelLines,
  company: string,
  left: number,
  top: number
): string {
  const text = (value: string, style = '') =>
    `<div style="width:100%;height:2.7mm;line-height:2.7mm;white-space:nowrap;` +
    `overflow:hidden;text-overflow:ellipsis;${style}">${escapeHtml(
      value
    )}</div>`;

  const count = Object.values(lines).filter(Boolean).length;
  const barHeight = Math.min(preset.height - 2 - count * 2.7, 15);
  const barWidth =
    code128Width(label.barcode) * getModuleWidth(label.barcode, preset.width);

  return (
    `<div class="barcode-label" style="position:absolute;left:${left}mm;top:${top}mm;` +
    `width:${preset.width}mm;height:${preset.height}mm;padding:1mm 0;overflow:hidden;` +
    `display:flex;flex-direction:column;align-items:center;justify-content:center;` +
    `text-align:center;font-size:6.5pt">` +
    (lines.company ? text(company, 'font-weight:700') : '') +
    (lines.name ? text(label.name) : '') +
    code128Svg(label.barcode, `${barWidth}mm`, `${barHeight}mm`) +
    (lines.code ? text(label.barcode, 'letter-spacing:0.3mm') : '') +
    (lines.price ? text(label.price, 'font-weight:700') : '') +
    `</div>`
  );
}

/**
 * One HTML string per sheet (or roll row). `skip` leaves that many places
 * blank at the start of the first sheet, for a part-used sheet.
 */
export function getLabelPages(
  labels: Label[],
  preset: LabelPreset,
  lines: LabelLines,
  company = '',
  skip = 0
): string[] {
  if (!labels.length) {
    return [];
  }

  const perPage = preset.columns * preset.rows;
  const offset = Math.min(Math.max(Math.trunc(skip) || 0, 0), perPage - 1);
  const pageCount = Math.ceil((offset + labels.length) / perPage);

  return Array.from({ length: pageCount }, (_, page) => {
    let cells = '';
    for (let slot = 0; slot < perPage; slot++) {
      const label = labels[page * perPage + slot - offset];
      if (!label) {
        continue;
      }

      const column = slot % preset.columns;
      const row = Math.floor(slot / preset.columns);
      cells += getLabelHtml(
        label,
        preset,
        lines,
        company,
        preset.left + column * (preset.width + preset.gapX),
        preset.top + row * (preset.height + preset.gapY)
      );
    }

    // A hair short of the paper, so rounding cannot add a blank page.
    const breakAfter = page < pageCount - 1 ? 'page' : 'auto';
    return (
      `<div style="position:relative;width:${preset.pageWidth}mm;` +
      `height:${preset.pageHeight - 0.2}mm;overflow:hidden;background:#fff;` +
      `color:#000;font-family:Arial,sans-serif;break-after:${breakAfter}">${cells}</div>`
    );
  });
}

/** A new 12 digit barcode in the in-store range (starting with 2). */
export function getInternalBarcode(
  taken: Set<string>,
  random: () => number = Math.random
): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    let code = '2';
    while (code.length < 12) {
      code += Math.floor(random() * 10);
    }

    if (!taken.has(code)) {
      return code;
    }
  }

  throw new Error('Could not make an unused barcode');
}

/** Labels needed per item for the lines of a purchase, one per unit. */
export function getQuantitiesByItem(
  rows: { item?: string; quantity?: number }[]
): { item: string; count: number }[] {
  const totals = new Map<string, number>();
  for (const { item, quantity } of rows) {
    if (item) {
      totals.set(item, (totals.get(item) ?? 0) + (quantity ?? 0));
    }
  }

  return [...totals]
    .map(([item, total]) => ({ item, count: Math.ceil(total - 1e-9) }))
    .filter(({ count }) => count > 0);
}
