import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

// SITE_URL is a placeholder until the domain is bought.
const site = process.env.SITE_URL || 'https://ledra.hokora.xyz';

export default defineConfig({
  site,
  output: 'static',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  // Never inline scripts: the portal pages run under a CSP without 'unsafe-inline'.
  vite: { build: { assetsInlineLimit: 0 } },
  integrations: [
    starlight({
      title: 'Ledra Docs',
      description:
        'User guide for Ledra, desktop accounting software for Indian businesses: GST, TDS, banking, billing and reports.',
      logo: { src: './src/assets/logo.svg', alt: 'Ledra' },
      favicon: '/favicon.svg',
      customCss: ['./src/styles/tokens.css', './src/styles/docs.css'],
      disable404Route: true,
      pagefind: true,
      lastUpdated: false,
      editLink: { baseUrl: 'https://github.com/codehamster69/books/edit/master/website/' },
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/codehamster69/books' },
      ],
      sidebar: [
        { label: 'Ledra website', link: '/' },
        { label: 'Start here', link: '/docs/' },
        { label: 'Getting started', items: [{ autogenerate: { directory: 'docs/getting-started' } }] },
        { label: 'Moving to Ledra', items: [{ autogenerate: { directory: 'docs/moving' } }] },
        { label: 'Daily work', items: [{ autogenerate: { directory: 'docs/daily' } }] },
        { label: 'GST', items: [{ autogenerate: { directory: 'docs/gst' } }] },
        { label: 'TDS and TCS', items: [{ autogenerate: { directory: 'docs/tds' } }] },
        { label: 'Reports', items: [{ autogenerate: { directory: 'docs/reports' } }] },
        { label: 'Multi-user and security', items: [{ autogenerate: { directory: 'docs/security' } }] },
        { label: 'Account and licences', items: [{ autogenerate: { directory: 'docs/account' } }] },
        { label: 'Help', items: [{ autogenerate: { directory: 'docs/help' } }] },
      ],
    }),
  ],
});
