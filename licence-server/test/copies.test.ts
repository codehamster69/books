import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain .mjs script without types
import { COPIES, header } from '../scripts/sync-copies.mjs';

describe('generated copies', () => {
  for (const [source, target] of COPIES as [string, string][]) {
    it(`${target} matches ${source} (run \`npm run sync\` if not)`, () => {
      const text = readFileSync(
        new URL(`../../${source}`, import.meta.url),
        'utf8'
      );
      const copy = readFileSync(
        new URL(`../${target}`, import.meta.url),
        'utf8'
      );
      expect(copy).toBe(header(source) + text);
    });
  }
});
