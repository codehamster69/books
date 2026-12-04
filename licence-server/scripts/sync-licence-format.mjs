// Copies utils/licence/index.ts into src/licence-format.ts (see that file).
import { readFileSync, writeFileSync } from 'node:fs';

const header = [
  '// GENERATED COPY of utils/licence/index.ts (the format the desktop app checks).',
  '// Do not edit here: edit utils/licence/index.ts, then run `npm run sync`.',
  '// A test fails if the two differ. The copy exists because the Vercel',
  '// Function can only load files inside this ES-module package.',
  '',
  '',
].join('\n');
const source = new URL('../../utils/licence/index.ts', import.meta.url);
const target = new URL('../src/licence-format.ts', import.meta.url);
writeFileSync(target, header + readFileSync(source, 'utf8'));
console.log('src/licence-format.ts updated');
