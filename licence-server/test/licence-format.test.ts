import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('licence format copy', () => {
  it('matches utils/licence/index.ts exactly (run `npm run sync` if not)', () => {
    const source = readFileSync(
      new URL('../../utils/licence/index.ts', import.meta.url),
      'utf8'
    );
    const copy = readFileSync(
      new URL('../src/licence-format.ts', import.meta.url),
      'utf8'
    );
    expect(copy.slice(copy.indexOf('\n\n') + 2)).toBe(source);
  });
});
