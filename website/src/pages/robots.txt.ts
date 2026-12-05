import type { APIRoute } from 'astro';

// Keep in step with privatePages in astro.config.mjs.
export const GET: APIRoute = ({ site }) =>
  new Response(
    `User-agent: *
Disallow: /account
Disallow: /admin
Disallow: /api/
Disallow: /login
Disallow: /reseller$
Disallow: /reseller/
Disallow: /thanks

Sitemap: ${new URL('sitemap-index.xml', site).href}
`,
    { headers: { 'Content-Type': 'text/plain; charset=utf-8' } },
  );
