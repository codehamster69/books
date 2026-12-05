import { defineRouteMiddleware } from '@astrojs/starlight/route-data';
import { ogImagePath } from './og-path.mjs';

// Adds the generated share image to every docs page.
export const onRequest = defineRouteMiddleware((context) => {
  const image = new URL(ogImagePath(context.url.pathname), context.site).href;
  const { head } = context.locals.starlightRoute;
  for (const [key, attr, content] of [
    ['og:image', 'property', image],
    ['og:image:width', 'property', '1200'],
    ['og:image:height', 'property', '630'],
    ['og:image:alt', 'property', context.locals.starlightRoute.entry.data.title],
    ['twitter:image', 'name', image],
  ]) {
    head.push({ tag: 'meta', attrs: { [attr]: key, content } });
  }
});
