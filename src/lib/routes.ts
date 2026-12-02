import { categoryPath, getPosts, getSections, groupByCategory, groupByTag, postPath } from './site';

/** Every HTML page the site renders (except alias redirects), as decoded paths with trailing slash. */
export async function pagePaths() {
  const posts = await getPosts();
  const categories = [...groupByCategory(posts).keys()];
  const en = await getPosts('en');
  return [
    '/', '/posts/', '/post/', '/categories/', '/tags/', '/about/',
    ...(await getSections()).map((s) => `/post/${s.id}/`),
    ...categories.map(categoryPath),
    ...[...groupByTag(posts).keys()].map((slug) => `/tags/${slug}/`),
    ...posts.map(postPath),
    '/en/', '/en/posts/', '/en/categories/', '/en/about/',
    ...(await getSections('en')).filter((s) => s.posts.length > 0).map((s) => `/en/post/${s.id}/`),
    ...[...groupByTag(en).keys()].map((slug) => `/en/tags/${slug}/`),
    ...en.map(postPath),
  ];
}
