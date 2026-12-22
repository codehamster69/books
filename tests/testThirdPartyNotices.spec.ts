import fs from 'fs';
import os from 'os';
import path from 'path';
import test from 'tape';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { generateNotices, isAllowed } =
  require('../build/scripts/thirdPartyNotices.mjs') as {
    generateNotices: (options: { root: string }) => string;
    isAllowed: (expression: string) => boolean;
  };

/** A project with one dependency per entry of `packages`. */
function project(packages: Record<string, Record<string, string>>) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ledra-notices-'));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };

  const dependencies: Record<string, string> = {};
  for (const [name, files] of Object.entries(packages)) {
    dependencies[name] = '1.0.0';
    for (const [file, text] of Object.entries(files)) {
      write(`node_modules/${name}/${file}`, text);
    }
  }
  write('package.json', JSON.stringify({ dependencies }));
  return root;
}

const manifest = (name: string, license: string) =>
  JSON.stringify({ name, version: '1.0.0', license });

test('allow list follows SPDX expressions', (t) => {
  t.ok(isAllowed('MIT'));
  t.ok(isAllowed('(MIT OR GPL-2.0-only)'), 'one allowed choice is enough');
  t.ok(isAllowed('(MIT AND Zlib)'));
  t.notOk(isAllowed('(MIT AND SSPL-1.0)'), 'every part of AND must pass');
  t.notOk(isAllowed('GPL-2.0-only'));
  t.notOk(isAllowed('SEE LICENSE IN LICENSE'));
  t.end();
});

test('notices carry each licence and NOTICE text', (t) => {
  const root = project({
    good: {
      'package.json': manifest('good', 'Apache-2.0'),
      LICENSE: 'the licence words',
      NOTICE: 'the notice words',
    },
  });

  const text = generateNotices({ root });
  t.ok(text.includes('good 1.0.0 (Apache-2.0)'));
  t.ok(text.includes('the licence words'));
  t.ok(text.includes('the notice words'));
  fs.rmSync(root, { recursive: true });
  t.end();
});

test('fails on a missing licence text or a licence not allowed', (t) => {
  const root = project({
    bare: { 'package.json': manifest('bare', 'MIT') },
    closed: {
      'package.json': manifest('closed', 'UNLICENSED'),
      LICENSE: 'all rights reserved',
    },
  });

  t.throws(() => generateNotices({ root }), /bare@1\.0\.0: no licence text/);
  t.throws(() => generateNotices({ root }), /closed@1\.0\.0: licence/);
  fs.rmSync(root, { recursive: true });
  t.end();
});
