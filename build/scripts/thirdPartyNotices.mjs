/**
 * Writes the legal files that go out with the app: LICENSE, NOTICE and
 * THIRD_PARTY_NOTICES.txt (every production and bundled package with its
 * licence text). The build fails on a package without licence text or with a
 * licence that is not on the allow list below.
 *
 * Things npm carries no licence file for are kept by hand in build/licences.
 *
 * Run alone: node build/scripts/thirdPartyNotices.mjs [outDir]
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

/** Licences that may be combined with AGPL-3.0. */
const ALLOWED = [
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'OFL-1.1',
  'CC0-1.0',
  'Unlicense',
  'BlueOak-1.0.0',
  'Python-2.0',
  'Zlib',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  // permissive licences of the libraries compiled into tesseract.js-core
  'IJG',
  'libpng-2.0',
  'libtiff',
];

/**
 * Not runtime dependencies on paper, but parts of them end up in the app:
 * electron-updater in the main process, Tailwind's base styles in the CSS.
 */
const ALSO_SHIPPED = ['electron-updater', 'tailwindcss', 'modern-normalize'];

/** Only these packages' own dependencies are followed for ALSO_SHIPPED. */
const WALK_ALSO = ['electron-updater'];

const LICENCE_FILE = /^(licen[cs]e|copying|ofl)/i;
const NOTICE_FILE = /^(notice|third.?party.?notices)/i;
const CODE_FILE = /\.([cm]?[jt]s|json)$/i;

/** True if an SPDX expression can be satisfied with allowed licences only. */
export function isAllowed(expression, allowed = ALLOWED) {
  const tokens = String(expression).match(/\(|\)|[^\s()]+/g) ?? [];
  let i = 0;
  const any = () => {
    let ok = all();
    while (tokens[i] === 'OR') {
      i++;
      ok = all() || ok;
    }
    return ok;
  };
  const all = () => {
    let ok = one();
    while (tokens[i] === 'AND') {
      i++;
      ok = one() && ok;
    }
    return ok;
  };
  const one = () => {
    const token = tokens[i++];
    if (token !== '(') {
      return allowed.includes(token);
    }
    const ok = any();
    i++; // ")"
    return ok;
  };
  return any() && i === tokens.length;
}

function licenceId(pkg) {
  const value = pkg.license ?? pkg.licenses;
  if (Array.isArray(value)) {
    return value.map((l) => l.type ?? l).join(' OR ');
  }
  return value?.type ?? value;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Node's lookup: the nearest node_modules above `from` that has `name`. */
function findPackage(name, from, root) {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
      return candidate;
    }
    if (dir === root || dir === path.dirname(dir)) {
      return null;
    }
  }
}

/** The package folder of a bundled module, from its file path. */
export function packageDirOf(modulePath) {
  const file = modulePath.replace(/^\0/, '').split('?')[0];
  const match = file.match(
    /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/@.][^\\/]*)[\\/]/
  );
  return match ? path.resolve(match[1]) : null;
}

function collectPackages(root, bundled, problems) {
  const found = new Map();
  const shipped = new Set(bundled);
  const manifest = readJson(path.join(root, 'package.json'));
  const names = Object.keys(manifest.dependencies ?? {});
  const also = ALSO_SHIPPED.filter((n) => findPackage(n, root, root));
  const queue = [
    ...names.map((name) => ({ name, from: root, walk: true })),
    ...also.map((name) => ({
      name,
      from: root,
      walk: WALK_ALSO.includes(name),
    })),
  ];

  const add = (dir, walk) => {
    if (found.has(dir)) {
      return;
    }
    const pkg = readJson(path.join(dir, 'package.json'));
    // Native builds for one OS or CPU are Node-side extras of bundled
    // libraries; they differ per build machine and are not packaged.
    if ((pkg.os || pkg.cpu) && !shipped.has(dir)) {
      return;
    }
    found.set(dir, pkg);
    if (!walk) {
      return;
    }
    for (const name of Object.keys(pkg.dependencies ?? {})) {
      queue.push({ name, from: dir, walk });
    }
    for (const name of Object.keys(pkg.optionalDependencies ?? {})) {
      queue.push({ name, from: dir, walk, optional: true });
    }
  };

  while (queue.length) {
    const { name, from, walk, optional } = queue.shift();
    const dir = findPackage(name, from, root);
    if (dir) {
      add(dir, walk);
    } else if (!optional && !pkgIsOptional(name, from)) {
      problems.push(`${name}: not installed (wanted by ${from})`);
    }
  }

  // Bundled modules list their own imports, so no further walking.
  for (const dir of shipped) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      add(dir, false);
    }
  }

  return found;
}

/** yarn repeats optional dependencies under `dependencies` for some packages. */
function pkgIsOptional(name, from) {
  const pkg = readJson(path.join(from, 'package.json'));
  return !!pkg.optionalDependencies?.[name];
}

function readFiles(dir, names) {
  return names.map((name) =>
    fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n').trim()
  );
}

function packageEntry(dir, pkg, extra, licenceDir) {
  const override = extra.packages?.[pkg.name] ?? {};
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((f) => f.isFile() && !CODE_FILE.test(f.name))
    .map((f) => f.name)
    .sort();
  const own = files.filter((f) => LICENCE_FILE.test(f));
  const kept = override.files ?? [];

  return {
    name: pkg.name,
    version: pkg.version,
    licence: override.licence ?? licenceId(pkg),
    note: override.note,
    hasText: own.length + kept.length > 0,
    texts: [
      ...readFiles(dir, own),
      ...readFiles(licenceDir, kept),
      ...readFiles(
        dir,
        files.filter((f) => NOTICE_FILE.test(f))
      ),
    ],
  };
}

/**
 * Returns the text of THIRD_PARTY_NOTICES.txt, or throws listing every
 * package that cannot be shipped as it is.
 *
 * @param {object} options
 * @param {string} options.root folder with package.json and node_modules
 * @param {string} [options.licenceDir] hand-kept entries, with index.json
 * @param {Iterable<string>} [options.bundled] folders of bundled packages
 */
export function generateNotices({
  root,
  licenceDir = path.join(root, 'build', 'licences'),
  bundled = [],
}) {
  const problems = [];
  const index = path.join(licenceDir, 'index.json');
  const extra = fs.existsSync(index) ? readJson(index) : {};

  const entries = [];
  const seen = new Set();
  for (const [dir, pkg] of collectPackages(root, bundled, problems)) {
    const id = `${pkg.name}@${pkg.version}`;
    if (!seen.has(id)) {
      seen.add(id);
      entries.push(packageEntry(dir, pkg, extra, licenceDir));
    }
  }
  for (const asset of extra.assets ?? []) {
    entries.push({
      ...asset,
      hasText: !!asset.files?.length,
      texts: readFiles(licenceDir, asset.files ?? []),
    });
  }

  for (const { name, version, licence, hasText } of entries) {
    const id = version ? `${name}@${version}` : name;
    if (!hasText) {
      problems.push(`${id}: no licence text (add it to build/licences)`);
    }
    if (!licence || !isAllowed(licence)) {
      problems.push(`${id}: licence "${licence}" is not on the allow list`);
    }
  }

  if (problems.length) {
    throw new Error(
      `Third party notices cannot be written:\n  ${problems.join('\n  ')}`
    );
  }

  return render(entries);
}

/** Packages with the same texts share one copy of them. */
function render(entries) {
  const groups = new Map();
  entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  for (const entry of entries) {
    const body = entry.texts.join('\n\n- - -\n\n');
    const title = [entry.name, entry.version, `(${entry.licence})`]
      .filter(Boolean)
      .join(' ');
    const lines = groups.get(body) ?? [];
    lines.push(entry.note ? `${title}\n  ${entry.note}` : title);
    groups.set(body, lines);
  }

  const rule = '='.repeat(72);
  const sections = [...groups].map(
    ([body, titles]) => `${rule}\n${titles.join('\n')}\n${rule}\n\n${body}\n`
  );
  const head = [
    'Third party software in Ledra',
    '',
    'Ledra includes the software, fonts and data listed below, each under its',
    'own licence. The licences of Electron and Chromium are in the files',
    'LICENSE.electron.txt and LICENSES.chromium.html beside the installed app.',
    '',
  ].join('\n');
  return `${head}\n${sections.join('\n')}`;
}

/**
 * Puts LICENSE, NOTICE and THIRD_PARTY_NOTICES.txt in the app folder, and
 * .txt copies in the renderer's folder so the About box can show them.
 */
export function writeLegalFiles({ root, outDir, bundled }) {
  const notices = generateNotices({ root, bundled });
  const legalDir = path.join(outDir, 'src', 'legal');
  fs.mkdirSync(legalDir, { recursive: true });
  for (const name of ['LICENSE', 'NOTICE']) {
    fs.copyFileSync(path.join(root, name), path.join(outDir, name));
    fs.copyFileSync(path.join(root, name), path.join(legalDir, `${name}.txt`));
  }
  for (const dir of [outDir, legalDir]) {
    fs.writeFileSync(path.join(dir, 'THIRD_PARTY_NOTICES.txt'), notices);
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const root = path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..'
  );
  const outDir = process.argv[2] ?? path.join(root, 'dist_electron', 'build');
  writeLegalFiles({ root, outDir });
}
