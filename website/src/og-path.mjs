// Where a page's generated share image lives (see scripts/og-images.mjs).
// "/" -> "/og/index.png", "/docs/gst/gstr-1/" -> "/og/docs/gst/gstr-1.png".
export function ogImagePath(pathname) {
  const p = pathname.replace(/^\/+|\/+$/g, '').replace(/\.html$/, '');
  return `/og/${p === '' || p === 'index' ? 'index' : p}.png`;
}
