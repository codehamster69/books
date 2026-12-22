import test from 'tape';
import {
  getInternalBarcode,
  getLabelPages,
  getModuleWidth,
  getQuantitiesByItem,
  labelPresets,
} from '../barcodeLabels';
import {
  CODE128_PATTERNS,
  code128Svg,
  code128Values,
  code128Width,
  QUIET_ZONE,
} from '../code128';
import { joinPrintPages } from '../printPages';

/** Reads an SVG back the way a scanner does: from bar and space widths. */
function decode(svg: string): string {
  const bars = [...svg.matchAll(/<rect x="(\d+)" y="0" width="(\d+)"/g)].map(
    (m) => [Number(m[1]), Number(m[2])]
  );
  let widths = '';
  bars.forEach(([x, width], i) => {
    widths += width;
    if (bars[i + 1]) {
      widths += bars[i + 1][0] - x - width;
    }
  });

  const values: number[] = [];
  for (let i = 0; i < widths.length - 7; i += 6) {
    values.push(CODE128_PATTERNS.indexOf(widths.slice(i, i + 6)));
  }

  const [start, ...rest] = values;
  const check = rest.pop();
  const sum = rest.reduce((s, v, i) => s + v * (i + 1), start);
  if (widths.slice(-7) !== CODE128_PATTERNS[106] || sum % 103 !== check) {
    throw new Error('unreadable');
  }

  return rest
    .map((v) =>
      start === 105 ? String(v).padStart(2, '0') : String.fromCharCode(v + 32)
    )
    .join('');
}

test('code 128 symbol table is well formed', (t) => {
  t.equal(CODE128_PATTERNS.length, 107);
  t.equal(new Set(CODE128_PATTERNS).size, 107, 'all different');
  const bad = CODE128_PATTERNS.filter((pattern, value) => {
    const widths = [...pattern].map(Number);
    const sum = widths.reduce((a, b) => a + b, 0);
    const bars = widths.filter((_, i) => i % 2 === 0);
    // 11 modules with an even number of bar modules; the stop has 13.
    return value === 106
      ? sum !== 13
      : sum !== 11 || bars.reduce((a, b) => a + b, 0) % 2 !== 0;
  });
  t.deepEqual(bad, []);
  t.end();
});

test('code 128 check digit matches known vectors', (t) => {
  // "Wikipedia" in subset B has check value 88.
  t.equal(code128Values('Wikipedia').at(-2), 88);
  t.equal(code128Values('PJJ123C').at(-2), 55);
  // Start C (105) + 12 + 34x2 + 56x3 = 353; 353 % 103 = 44.
  t.deepEqual(code128Values('123456'), [105, 12, 34, 56, 44, 106]);
  t.equal(code128Values('12345')[0], 104, 'odd number of digits uses B');
  t.throws(() => code128Values(''));
  t.throws(() => code128Values('₹5'));
  t.end();
});

test('code 128 output decodes back to the text', (t) => {
  for (const text of [
    '200000000000',
    '299999999999',
    '012345678905',
    'ABC-123 x',
    '7',
  ]) {
    const svg = code128Svg(text, '30mm', '10mm');
    t.equal(decode(svg), text, text);
    t.ok(svg.includes(`viewBox="0 0 ${code128Width(text)} 1"`), 'width');
    t.ok(svg.includes(`<rect x="${QUIET_ZONE}" `), 'quiet zone');
  }
  t.end();
});

const lines = { company: true, name: true, price: true, code: true };
const label = (barcode: string) => ({
  barcode,
  name: '<b>Tea & Co</b>',
  price: 'Price: 10',
});

test('label sheets: paging, skipping and escaping', (t) => {
  const [a4, , roll50, roll38] = labelPresets;
  const count = (page: string) =>
    page.split('class="barcode-label"').length - 1;
  const labels = Array(70).fill(label('200000000001'));

  t.deepEqual(getLabelPages(labels, a4, lines).map(count), [65, 5]);
  t.deepEqual(getLabelPages(labels, a4, lines, '', 63).map(count), [2, 65, 3]);
  t.deepEqual(getLabelPages([], a4, lines, '', 3), [], 'nothing to print');
  t.equal(getLabelPages(labels.slice(0, 3), roll38, lines, '', 1).length, 2);
  t.equal(getLabelPages(labels.slice(0, 3), roll50, lines, '', 5).length, 3);

  const [page] = getLabelPages([label('200000000001')], a4, lines, 'My "Shop"');
  t.notOk(page.includes('<b>'), 'item name is escaped');
  t.ok(page.includes('My &#34;Shop&#34;'));
  const bare = getLabelPages([label('200000000001')], a4, {
    company: false,
    name: false,
    price: false,
    code: false,
  })[0];
  t.notOk(bare.includes('Price: 10') || bare.includes('>200000000001<'));
  t.end();
});

test('every sheet fits its paper and bars fit the label', (t) => {
  for (const p of labelPresets) {
    const right = p.left + p.columns * p.width + (p.columns - 1) * p.gapX;
    const bottom = p.top + p.rows * p.height + (p.rows - 1) * p.gapY;
    t.ok(right <= p.pageWidth && bottom <= p.pageHeight, p.id);
    const module = getModuleWidth('200000000001', p.width);
    t.ok(module * code128Width('200000000001') <= p.width - 2, `${p.id} bars`);
  }
  t.throws(() => getModuleWidth('A'.repeat(30), 38.1), 'too long for label');
  t.end();
});

test('internal barcodes are unused 12 digit numbers starting with 2', (t) => {
  t.ok(/^2\d{11}$/.test(getInternalBarcode(new Set())));
  let calls = 0;
  // The first attempt gives all zeros, which is taken.
  const code = getInternalBarcode(new Set(['200000000000']), () =>
    calls++ < 11 ? 0 : 0.5
  );
  t.equal(code, '255555555555');
  t.throws(() => getInternalBarcode(new Set(['200000000000']), () => 0));
  t.end();
});

test('labels from a purchase: one per unit, per item', (t) => {
  t.deepEqual(
    getQuantitiesByItem([
      { item: 'Tea', quantity: 2 },
      { item: 'Rice', quantity: 2.5 },
      { item: 'Tea', quantity: 3 },
      { item: 'Oil', quantity: 0 },
      { item: 'Salt', quantity: -1 },
      {},
    ]),
    [
      { item: 'Tea', count: 5 },
      { item: 'Rice', count: 3 },
    ]
  );
  t.end();
});

test('print all: each document but the last ends its page', (t) => {
  const html = joinPrintPages(['A', 'B', 'C']);
  t.equal(html.split('break-after:page').length - 1, 2);
  t.ok(html.endsWith('break-after:auto">C</div>'));
  t.equal(joinPrintPages([]), '');
  t.end();
});
