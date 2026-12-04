# Ledra website and docs

Astro + Starlight, static output. Marketing pages are in `src/pages/`, user docs in `src/content/docs/docs/` (served under `/docs/`).

```
npm install
npm run dev       # local dev server
npm run build     # static site in dist/ (also builds the docs search index)
npm run preview   # serve dist/
```

`SITE_URL` sets the site URL (default `https://ledra.in`, a placeholder).

## Add a Hall of Fame entry

Edit `src/data/hall-of-fame.json` (a list, shown alphabetically):

```json
{ "name": "A. Person", "contribution": "Hindi translation review", "city": "Pune",
  "contact": { "email": "a@example.com", "website": "https://example.com" } }
```

`city` and `contact` are optional; each contact field (`email`, `phone`, `website`, `linkedin`) is the person's own choice.

## Notes

- `/api/*`, `/account`, `/reseller`, `/admin`, `/buy`, `/login` are owned by the portal, not this site.
- Screenshots live in `public/screenshots/` (webp, 1440x900).
- TODOs for the owner are marked `TODO(Rohan)` in `src/pages/pricing.astro`, `refunds.astro` and `support.astro`.
