import type { APIRoute, GetStaticPaths } from 'astro';
import { getPosts, groupByTag, rss, SITE, tagRedirects, tagSlug, type Post } from '../../../lib/site';

// A merged tag's old feed URL serves the merged tag's feed, since a feed reader does not follow a meta refresh.
export const getStaticPaths = (async () => {
  const tags = groupByTag(await getPosts());
  const feeds = [...tags].map(([slug, t]) => ({ params: { tag: slug }, props: { slug, name: t.name, posts: t.posts } }));
  const redirects = [...tagRedirects()].map(([old, tag]) => {
    const t = tags.get(tagSlug(tag))!;
    return { params: { tag: old }, props: { slug: tagSlug(tag), name: t.name, posts: t.posts } };
  });
  return [...feeds, ...redirects];
}) satisfies GetStaticPaths;

export const GET: APIRoute = ({ site, props }) => {
  const { slug, name, posts } = props as { slug: string; name: string; posts: Post[] };
  return rss(site!, `${name} on ${SITE.title}`, `/tags/${slug}/`, posts);
};
