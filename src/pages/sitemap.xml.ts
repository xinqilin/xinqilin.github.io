import type { APIRoute } from 'astro';
import { encodePath, formatDate, getPosts, getSections, linkedTagSlugs, postPath } from '../lib/site';
import { pagePaths } from '../lib/routes';

export const GET: APIRoute = async ({ site }) => {
  const lastmod = new Map([...(await getPosts()), ...(await getPosts('en'))].map((p) => [postPath(p), formatDate(p.data.date)]));
  // One-post tag pages stay reachable but are left out, like their links.
  const linked = { zh: await linkedTagSlugs('zh'), en: await linkedTagSlugs('en') };
  const thin = (path: string) => {
    const m = path.match(/^(\/en)?\/tags\/(.+)\/$/);
    return m !== null && !linked[m[1] ? 'en' : 'zh'].has(m[2]);
  };
  // A category without posts yet (an intro and a planned list only) stays out until its first post.
  const empty = new Set((await getSections()).filter((s) => s.posts.length === 0).map((s) => `/post/${s.id}/`));
  const urls = (await pagePaths())
    .filter((path) => !thin(path) && !empty.has(path))
    .map((path) => {
      const date = lastmod.get(path);
      return `<url><loc>${new URL(encodePath(path), site).href}</loc>${date ? `<lastmod>${date}</lastmod>` : ''}</url>`;
    })
    .join('');
  return new Response(`<?xml version="1.0" encoding="utf-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, {
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
};
