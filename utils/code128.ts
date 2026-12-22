/**
 * Code 128 barcodes (subsets B and C) as SVG, with no dependency. Scanners
 * read back exactly the encoded text, which is what the POS looks up.
 */

/** Bar and space widths of each symbol value; 106 is the stop pattern. */
export const CODE128_PATTERNS = [
  '212222,222122,222221,121223,121322,131222,122213,122312,132212,221213',
  '221312,231212,112232,122132,122231,113222,123122,123221,223211,221132',
  '221231,213212,223112,312131,311222,321122,321221,312212,322112,322211',
  '212123,212321,232121,111323,131123,131321,112313,132113,132311,211313',
  '231113,231311,112133,112331,132131,113123,113321,133121,313121,211331',
  '231131,213113,213311,213131,311123,311321,331121,312113,312311,332111',
  '314111,221411,431111,111224,111422,121124,121421,141122,141221,112214',
  '112412,122114,122411,142112,142211,241211,221114,413111,241112,134111',
  '111242,121142,121241,114212,124112,124211,411212,421112,421211,212141',
  '214121,412121,111143,111341,131141,114113,114311,411113,411311,113141',
  '114131,311141,411131,211412,211214,211232,2331112',
]
  .join(',')
  .split(',');

const START_B = 104;
const START_C = 105;
const STOP = 106;

/** Blank modules required on each side of the bars. */
export const QUIET_ZONE = 10;

/**
 * Symbol values: start, data, check digit, stop. All-digit text of even
 * length uses subset C (two digits a symbol), anything else subset B.
 */
export function code128Values(text: string): number[] {
  if (!/^[ -~]+$/.test(text)) {
    throw new Error(`Cannot make a barcode of "${text}"`);
  }

  const useC = /^(\d\d)+$/.test(text);
  const data = useC
    ? text.match(/\d\d/g)!.map(Number)
    : [...text].map((c) => c.charCodeAt(0) - 32);

  const start = useC ? START_C : START_B;
  const check = data.reduce((sum, v, i) => sum + v * (i + 1), start) % 103;

  return [start, ...data, check, STOP];
}

/** Total width in modules, quiet zones included. */
export function code128Width(text: string): number {
  // Every symbol is 11 modules wide, the stop pattern 13.
  return code128Values(text).length * 11 + 2 + 2 * QUIET_ZONE;
}

/** An SVG stretched to the given size; `width` and `height` are CSS lengths. */
export function code128Svg(
  text: string,
  width: string,
  height: string
): string {
  let x = QUIET_ZONE;
  let bars = '';
  for (const value of code128Values(text)) {
    [...CODE128_PATTERNS[value]].forEach((w, i) => {
      // Patterns alternate bar, space, bar, ...
      if (i % 2 === 0) {
        bars += `<rect x="${x}" y="0" width="${w}" height="1"/>`;
      }
      x += Number(w);
    });
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${
      x + QUIET_ZONE
    } 1" preserveAspectRatio="none" shape-rendering="crispEdges" fill="#000" ` +
    `style="display:block;width:${width};height:${height}">${bars}</svg>`
  );
}
