// Post-build: render a 1200x630 share image for every built page into dist/og/.
// Title and description come from each page's own <title> and meta description,
// so new pages and docs get an image with no extra work.
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import satori from 'satori';
import { Resvg } from '@resvg/resvg-js';
import { ogImagePath } from '../src/og-path.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const require = createRequire(import.meta.url);
const font = (name, family = 'inter') => readFile(require.resolve(`@fontsource/${family}/files/${name}`));

const fonts = [
  { name: 'Inter', weight: 400, data: await font('inter-latin-400-normal.woff') },
  { name: 'Inter', weight: 700, data: await font('inter-latin-700-normal.woff') },
  { name: 'Inter', weight: 400, data: await font('inter-latin-ext-400-normal.woff') },
  { name: 'Inter', weight: 700, data: await font('inter-latin-ext-700-normal.woff') },
  // Fallback for the rupee sign (and any Devanagari), which Inter does not have.
  { name: 'Noto', weight: 400, data: await font('noto-sans-devanagari-devanagari-400-normal.woff', 'noto-sans-devanagari') },
  { name: 'Noto', weight: 700, data: await font('noto-sans-devanagari-devanagari-700-normal.woff', 'noto-sans-devanagari') },
];
const icon = `data:image/svg+xml;base64,${(await readFile(join(root, 'public/app-icon.svg'))).toString('base64')}`;

const decode = (s) =>
  s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'");

async function* htmlFiles(dir) {
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!['_astro', 'pagefind', 'og'].includes(e.name)) yield* htmlFiles(p);
    } else if (e.name === 'index.html') yield p;
  }
}

const h = (type, style, children) => ({ type, props: { style, children } });

function card({ title, description, section }) {
  const size = title.length > 60 ? 50 : title.length > 34 ? 58 : 72;
  return h('div', { width: 1200, height: 630, boxSizing: 'border-box', display: 'flex', flexDirection: 'column', justifyContent: 'space-between', padding: '56px 72px 48px', background: '#fbfbf9', borderTop: '14px solid #0e7c66', fontFamily: 'Inter', color: '#1e293b' }, [
    h('div', { display: 'flex', alignItems: 'center', gap: 20 }, [
      { type: 'img', props: { src: icon, width: 64, height: 64 } },
      h('div', { fontSize: 38, fontWeight: 700, color: '#0a5a4a' }, 'Ledra'),
      section ? h('div', { marginLeft: 8, fontSize: 24, color: '#526071', border: '2px solid #d9ddd8', borderRadius: 10, padding: '4px 14px' }, section) : null,
    ].filter(Boolean)),
    h('div', { display: 'flex', flexDirection: 'column', gap: 20, width: 1056 }, [
      h('div', { display: 'flex', width: 1056, fontSize: size, fontWeight: 700, lineHeight: 1.1, letterSpacing: '-0.02em' }, title),
      description ? h('div', { display: 'flex', width: 1056, fontSize: 30, lineHeight: 1.4, color: '#526071', maxHeight: 84, overflow: 'hidden' }, description) : null,
    ].filter(Boolean)),
    h('div', { display: 'flex', width: 1056, justifyContent: 'space-between', fontSize: 24, color: '#526071', borderTop: '2px solid #d9ddd8', paddingTop: 22 }, [
      h('div', {}, 'Accounting software for Indian businesses'),
      h('div', { color: '#0e7c66', fontWeight: 700 }, new URL(process.env.SITE_URL || 'https://ledra.hokora.xyz').host),
    ]),
  ]);
}

let count = 0;
for await (const file of htmlFiles(dist)) {
  const html = await readFile(file, 'utf8');
  const route = '/' + relative(dist, dirname(file)).split(sep).join('/');
  const rawTitle = decode(html.match(/<title>([^<]*)<\/title>/)?.[1] ?? 'Ledra');
  const description = decode(html.match(/<meta name="description" content="([^"]*)"/)?.[1] ?? '');
  const isDocs = route.startsWith('/docs');
  let title = rawTitle.replace(/ \| Ledra( Docs)?$/, '');
  // The home page's <title> is just the brand, so use its headline instead.
  if (route === '/') title = decode(html.match(/<h1[^>]*>([^<]*)<\/h1>/)?.[1] ?? title);
  const svg = await satori(card({ title, description: description.length > 120 ? description.slice(0, 118).replace(/\s+\S*$/, '').replace(/[,.;:]$/, '') + '…' : description, section: isDocs ? 'Docs' : null }), { width: 1200, height: 630, fonts });
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: 1200 } }).render().asPng();
  const out = join(dist, ogImagePath(route));
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, png);
  count++;
}
console.log(`og-images: wrote ${count} share images to dist/og/`);
