// Copies shared source files from outside this package into src/ (see
// COPIES). The Vercel Function can only load files inside this ES-module
// package, so these are kept as generated copies; a test fails if a copy
// drifts from its source.
import { readFileSync, writeFileSync } from 'node:fs';

export const COPIES = [
  ['utils/licence/index.ts', 'src/licence-format.ts'],
  ['assist/common/gstin.ts', 'src/gstin-format.ts'],
];

export function header(source) {
  return [
    `// GENERATED COPY of ${source}.`,
    `// Do not edit here: edit ${source}, then run \`npm run sync\`.`,
    '// A test fails if the two differ. The copy exists because the Vercel',
    '// Function can only load files inside this ES-module package.',
    '',
    '',
  ].join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [source, target] of COPIES) {
    const text = readFileSync(
      new URL(`../../${source}`, import.meta.url),
      'utf8'
    );
    writeFileSync(
      new URL(`../${target}`, import.meta.url),
      header(source) + text
    );
    console.log(`${target} updated`);
  }
}
