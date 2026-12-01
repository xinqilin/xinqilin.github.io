import type { APIRoute } from 'astro';
import { getPosts, getSections, headingsOf, plainText, postPath, sectionPath } from '../lib/site';

// Client-side search index read by static/js/search.js. Relative permalinks so local preview stays local.
// Category pages come first, so a query that names a category ties in favour of its overview. A category
// with no posts yet (it is not on /categories/ either) stays out.
export const GET: APIRoute = async () => {
  const sections = (await getSections())
    .filter((s) => s.section && s.posts.length)
    .map((s) => ({
      title: s.section!.data.title,
      tags: [s.name],
      headings: headingsOf(s.section!.body),
      description: s.section!.data.description ?? '',
      content: plainText(s.section!.body),
      permalink: sectionPath(s.name),
    }));
  const posts = (await getPosts()).map((p) => ({
    title: p.data.title,
    tags: p.data.tags,
    headings: headingsOf(p.body),
    description: p.data.description,
    content: plainText(p.body),
    permalink: postPath(p),
  }));
  return new Response(JSON.stringify([...sections, ...posts]), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
};
