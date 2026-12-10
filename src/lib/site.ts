import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { getCollection, type CollectionEntry } from 'astro:content';
import { prefix, UI, type Lang } from './i18n';

type ZhPost = CollectionEntry<'post'>;
/** A post in one language. An English post is its translation entry carrying the Chinese post's date, category and tags. */
export type Post = ZhPost | (Omit<CollectionEntry<'postEn'>, 'data'> & { data: ZhPost['data'] });
/** Active item in the header navigation. */
export type Nav = 'home' | 'me' | 'posts' | 'categories';

export const SITE = {
  title: "Bill.Lin's Notes",
  author: 'Bill Lin',
};

export const langOf = (p: Post): Lang => (p.collection === 'postEn' ? 'en' : 'zh');

export interface Series {
  category: string;
  /** Post id of the series map (Part 0), whose table lists every part. */
  mapId: string;
  title: Record<Lang, string>;
}

export const SERIES: Series[] = [
  { category: 'SystemDesign', mapId: 'systemdesign/system-design-thinking', title: { zh: 'System Design 系列', en: 'System Design series' } },
  { category: 'Agent', mapId: 'agent/what-is-an-agent', title: { zh: 'Agent 系列', en: 'Agent series' } },
  { category: 'DDIA', mapId: 'ddia/data-system-tradeoffs', title: { zh: 'DDIA 系列', en: 'DDIA series' } },
  { category: 'AWS', mapId: 'aws/saa-exam-map', title: { zh: 'AWS SAA 系列', en: 'AWS SAA series' } },
];

export const seriesOf = (category: string) => SERIES.find((s) => s.category === category);

const cache = new Map<Lang, Post[]>();
/** English posts whose Chinese file changed after the translation (its sourceHash no longer matches). */
const stale = new Set<string>();

const sourceHash = (p: ZhPost) => createHash('sha256').update(readFileSync(p.filePath!)).digest('hex').slice(0, 12);

/**
 * Published posts in one language, newest first. Fails the build when a post's category does not match its
 * directory, or when an English post has no published Chinese post with the same path.
 */
export async function getPosts(lang: Lang = 'zh'): Promise<Post[]> {
  const hit = cache.get(lang);
  if (hit) return hit;
  let posts: Post[];
  if (lang === 'zh') {
    posts = await getCollection('post', ({ data }) => !data.draft);
    for (const p of posts) {
      const dir = p.id.split('/')[0];
      if (categoryOf(p).toLowerCase() !== dir) {
        throw new Error(`${p.id}: categories ["${categoryOf(p)}"] does not match directory "${dir}"`);
      }
      for (const t of p.data.tags) {
        if (mergedInto.has(t)) throw new Error(`${p.id}: tag "${t}" was merged into "${mergedInto.get(t)}"`);
      }
    }
  } else {
    const zh = new Map((await getPosts('zh')).map((p) => [p.id, p as ZhPost]));
    posts = (await getCollection('postEn')).map((en) => {
      const original = zh.get(en.id);
      if (!original) throw new Error(`content/en/post: ${en.id} has no published Chinese post at the same path`);
      if (en.data.sourceHash !== sourceHash(original)) {
        stale.add(en.id);
        console.warn(`[i18n] en/${en.id} was translated from an older version of ${original.filePath}`);
      }
      return { ...en, data: { ...original.data, title: en.data.title, description: en.data.description } };
    });
    await checkEnglishLinks(new Set(posts.map((p) => p.id)), posts);
  }
  posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
  cache.set(lang, posts);
  return posts;
}

/**
 * English pages link to /en/post/... where a translation exists and to the Chinese /post/... otherwise. A link to a
 * missing translation fails the build; a Chinese link whose post has since been translated is reported.
 */
async function checkEnglishLinks(translated: Set<string>, posts: Post[]) {
  const link = /\]\((\/en)?\/post\/([a-z0-9-]+\/[a-z0-9-]+)\/[)#]/g;
  for (const entry of [...posts, ...(await getCollection('sectionEn'))]) {
    for (const [, en, id] of (entry.body ?? '').matchAll(link)) {
      if (en && !translated.has(id)) throw new Error(`content/en/post: ${entry.id} links to /en/post/${id}/, which has no English version`);
      if (!en && translated.has(id)) console.warn(`[i18n] ${entry.id} links to the Chinese /post/${id}/; link /en/post/${id}/ instead`);
    }
  }
}

/** The same post in the other language, if there is one. */
export async function counterpart(p: Post) {
  return (await getPosts(langOf(p) === 'en' ? 'zh' : 'en')).find((q) => q.id === p.id);
}

/** True for an English post whose Chinese original changed after it was translated. */
export async function isStale(p: Post) {
  await getPosts('en');
  return langOf(p) === 'en' && stale.has(p.id);
}

export const categoryOf = (p: Post) => p.data.categories[0];

const sectionEntries = (lang: Lang) => getCollection(lang === 'en' ? 'sectionEn' : 'section');

const labels = new Map<Lang, Map<string, string>>();
/**
 * Display name of a category: the title of its _index.md (e.g. "System Design"); the directory name is only for URLs.
 * A category without an English _index.md keeps its Chinese title.
 */
export async function categoryLabel(category: string, lang: Lang = 'zh'): Promise<string> {
  if (!labels.has(lang)) labels.set(lang, new Map((await sectionEntries(lang)).map((s) => [s.id, s.data.title])));
  return labels.get(lang)!.get(category.toLowerCase()) ?? (lang === 'en' ? categoryLabel(category) : category);
}
export const postPath = (p: Post) => `${prefix(langOf(p))}/post/${p.id}/`;
export const categoryPath = (category: string) => `/categories/${category.toLowerCase()}/`;
export const sectionPath = (category: string, lang: Lang = 'zh') => `${prefix(lang)}/post/${category.toLowerCase()}/`;

/**
 * Synonym tags merged into one spelling. Posts must use the key (the build fails on an old spelling);
 * each old spelling keeps its URL, /tags/<old>/ and its feed, as a redirect to the merged tag.
 */
export const MERGED_TAGS: Record<string, string[]> = {
  'Algorithm': ['Algorithms'],
  'Union-Find': ['Union Find', 'UnionFind', 'DisjointSet'],
  'Design Pattern': ['Design Patterns', 'DesignPattern'],
  'Spring Boot': ['SpringBoot', 'Spring-Boot'],
  'File Transfer': ['FileTransfer'],
  'Cache': ['Caching'],
  'Graph': ['Graph Theory'],
  'Recursion': ['遞歸'],
  'CLI': ['Command Line'],
  'Container': ['Containerization'],
  'Regex': ['Regular Expression'],
  'UML': ['Unified Modeling Language'],
  'SOLID': ['SOLID Principles'],
  'CQRS': ['Command Query Responsibility Segregation'],
  'DDD': ['Domain-Driven Design'],
  'Outbox': ['Outbox Pattern'],
  'Event-Driven': ['Event-Driven Architecture'],
  'Dynamic Programming': ['DP'],
  'Dependency Injection': ['DI'],
  'A2A': ['Agent2Agent'],
  'MCP': ['Model Context Protocol'],
  'REST': ['REST API'],
  'Distributed Systems': ['分散式系統'],
  'Microservices': ['微服務'],
  'High Concurrency': ['高併發'],
  'Idempotency': ['Idempotency-Key'],
  'Software Architecture': ['架構設計'],
  'Distributed ID': ['ID生成'],
  'Best Practices': ['Best-Practices'],
  'Shell': ['shell'],
  'macOS': ['macos'],
  'Environment': ['environment'],
  'Chain of Responsibility': ['ChainOfResponsibility'],
  'Factory Method': ['FactoryMethod'],
  'Template Method': ['TemplateMethod'],
  'Topological Sort': ['TopologicalSort'],
  // Redis sorted set, not java.util.SortedSet (which keeps the tag SortedSet).
  'Redis Sorted Set': ['Sorted Set'],
};
const mergedInto = new Map(Object.entries(MERGED_TAGS).flatMap(([tag, olds]) => olds.map((o) => [o, tag])));

/** Old tag slug -> merged tag, for every old spelling whose URL differs from the merged tag's. */
export const tagRedirects = () =>
  new Map([...mergedInto].map(([old, tag]) => [tagSlug(old), tag]).filter(([slug, tag]) => slug !== tagSlug(tag)));

/** Same rule as Hugo's urlize, verified against all 433 existing tags. */
export const tagSlug = (tag: string) =>
  tag.trim().toLowerCase().replace(/ /g, '-').replace(/[^\p{L}\p{N}_./+\-#~]/gu, '');
export const tagPath = (tag: string, lang: Lang = 'zh') => encodePath(`${prefix(lang)}/tags/${tagSlug(tag)}/`);

export function groupByCategory(posts: Post[]) {
  const map = new Map<string, Post[]>();
  for (const p of posts) map.set(categoryOf(p), [...(map.get(categoryOf(p)) ?? []), p]);
  return map;
}

/**
 * Slugs of tags shared by at least two posts. Only these are linked from posts and the tag list and go in the
 * sitemap: a one-post tag page only leads back to the post. The pages themselves still exist (old URLs keep working).
 */
export async function linkedTagSlugs(lang: Lang = 'zh') {
  return new Set([...groupByTag(await getPosts(lang))].filter(([, t]) => t.posts.length > 1).map(([slug]) => slug));
}

/** Tags grouped by URL slug; the first spelling seen becomes the display name. */
export function groupByTag(posts: Post[]) {
  const map = new Map<string, { name: string; posts: Post[] }>();
  for (const p of posts) {
    for (const t of p.data.tags) {
      const slug = tagSlug(t);
      const entry = map.get(slug) ?? { name: t, posts: [] };
      if (!entry.posts.includes(p)) entry.posts.push(p);
      map.set(slug, entry);
    }
  }
  return map;
}

const dateFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' });
export const formatDate = (d: Date) => dateFormat.format(d);

/** Chinese at ~400 characters a minute plus English words at ~200 a minute. */
export function readingMinutes(body = '') {
  const cjk = (body.match(/[一-鿿]/g) ?? []).length;
  const words = (body.match(/[A-Za-z]+/g) ?? []).length;
  return Math.max(1, Math.round(cjk / 400 + words / 200));
}

/** H2 and H3 texts outside code blocks, for the search index. */
export const headingsOf = (body = '') =>
  [...body.replace(/^```[\s\S]*?^```$/gm, '').matchAll(/^#{2,3} (.+)$/gm)].map((m) => plainText(m[1]));

/**
 * Rough plain text for the search index. Code blocks keep every character, so TRANSACTION_READ_COMMITTED or `jq '.[]' | grep` read as written.
 * part picks the prose, the code blocks, or both; search weighs code below prose.
 */
export function plainText(body = '', part: 'all' | 'prose' | 'code' = 'all') {
  const prose = (s: string) => s
    .replace(/^\s*```[^\n]*$/gm, '')   // fences the split below leaves (indented inside a list item)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/^[#>\-*|\s]+/gm, '')
    .replace(/[*`]/g, '')
    .replace(/\|/g, ' ');
  return body
    // The series nav line (prev / next) and the "read first" line name other posts; indexing them makes searches hit the neighbours.
    .replace(/^> \*\*[^*\n]*(?:系列|series)\*\* Part [^\n]*$/gm, '')
    .replace(/^> (?:建議先讀：|Read first:)[^\n]*$/gm, '')
    // So does a line linking three or more posts, or a table row linking two (a series map row, a reading list): it names neighbours, not this post's topic.
    .replace(/^.*$/gm, (line) => ((line.match(/\]\((?:\/en)?\/post\//g) ?? []).length >= (line.startsWith('|') ? 2 : 3) ? '' : line))
    // A diagram keeps its title, step labels and narration; its layout syntax is not prose.
    .replace(/^```diagram\n([\s\S]*?)^```$/gm, (_, src: string) =>
      src
        .split('\n')
        .filter((l) => /^(\s|title:|step:)/.test(l))
        .map((l) => l.replace(/^(title|step):/, ''))
        .join('\n'),
    )
    // Odd pieces are the contents of code blocks.
    .split(/^```[^\n]*\n([\s\S]*?)^```$/m)
    .map((piece, i) => (i % 2 ? (part === 'prose' ? '' : piece) : part === 'code' ? '' : prose(piece)))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface SeriesPart {
  label: string;
  posts: Post[];
}

/**
 * Parts of a series, parsed from the table in its series map. Only linked posts count, so a
 * planned post written as plain text stays out until it is published; parts with no published
 * post are left out.
 */
export async function getSeries(series: Series, lang: Lang = 'zh'): Promise<SeriesPart[]> {
  const posts = await getPosts(lang);
  const map = posts.find((p) => p.id === series.mapId);
  if (!map) {
    if (lang === 'en') return []; // series not translated yet
    throw new Error(`series map ${series.mapId} not found`);
  }
  const dir = series.category.toLowerCase();
  const link = new RegExp(`\\]\\(${prefix(lang)}/post/${dir}/([a-z0-9-]+)/\\)`, 'g');
  const byId = new Map(posts.map((p) => [p.id, p]));
  const parts: SeriesPart[] = [];
  for (const line of (map.body ?? '').split('\n')) {
    const row = line.match(/^\|\s*(\d+)\s+(.+?)\s*\|[^|]*\|(.*)\|\s*$/);
    if (!row) continue;
    const ids = row[3].trim() === UI[lang].thisPost
      ? [series.mapId]
      : [...row[3].matchAll(link)].map((m) => `${dir}/${m[1]}`);
    const posts = ids.map((id) => byId.get(id)).filter((p): p is Post => Boolean(p));
    if (posts.length) parts.push({ label: `Part ${row[1]} ${row[2]}`, posts });
  }
  return parts;
}

export interface SideGroup {
  label: string;
  posts: Post[];
  open: boolean;
}

/** Left column of the article page: the series the post belongs to, otherwise the same category. */
export async function sidebarFor(post: Post): Promise<{ title: string; groups: SideGroup[]; order: Post[] }> {
  const lang = langOf(post);
  const series = seriesOf(categoryOf(post));
  if (series) {
    const parts = await getSeries(series, lang);
    if (parts.some((part) => part.posts.includes(post))) {
      return {
        title: series.title[lang],
        groups: parts.map((part) => ({ ...part, open: part.posts.includes(post) })),
        order: parts.flatMap((part) => part.posts),
      };
    }
  }
  // Newest first, the same order as the category page.
  const same = (await getPosts(lang)).filter((p) => categoryOf(p) === categoryOf(post));
  const label = await categoryLabel(categoryOf(post), lang);
  return { title: label, groups: [{ label, posts: same, open: true }], order: same };
}

/** href for a path whose segments may contain characters such as '#' or '+'. */
export const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

const xml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&#39;', '"': '&quot;' })[c] as string);

/** RSS 2.0 feed for a list page at `path` (with trailing slash). */
export function rss(site: URL, title: string, path: string, posts: Post[], lang: Lang = 'zh') {
  const abs = (p: string) => new URL(encodePath(p), site).href;
  const items = posts
    .map((p) => {
      const link = abs(postPath(p));
      return `<item><title>${xml(p.data.title)}</title><link>${link}</link><pubDate>${p.data.date.toUTCString()}</pubDate><guid>${link}</guid><description>${xml(p.data.description)}</description></item>`;
    })
    .join('');
  const body =
    `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>` +
    `<title>${xml(title)}</title><link>${abs(path)}</link><description>${xml(`Recent content in ${title}`)}</description><language>${lang === 'en' ? 'en' : 'zh-tw'}</language>` +
    (posts[0] ? `<lastBuildDate>${posts[0].data.date.toUTCString()}</lastBuildDate>` : '') +
    `<atom:link href="${abs(`${path}index.xml`)}" rel="self" type="application/rss+xml"/>${items}</channel></rss>`;
  return new Response(body, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}

/**
 * Client-side search index read by static/js/search.js (/index.json, /en/index.json). Relative permalinks so local
 * preview stays local. Category pages come first, so a query that names a category ties in favour of its overview.
 * A category with no posts yet (it is not on /categories/ either) stays out.
 */
export async function searchIndex(lang: Lang) {
  const sections = (await getSections(lang))
    .filter((s) => s.section && s.posts.length)
    .map((s) => ({
      title: s.section!.data.title,
      tags: [s.name],
      headings: headingsOf(s.section!.body),
      description: s.section!.data.description ?? '',
      content: plainText(s.section!.body, 'prose'),
      code: plainText(s.section!.body, 'code'),
      permalink: sectionPath(s.name, lang),
      section: true,
    }));
  const posts = (await getPosts(lang)).map((p) => ({
    title: p.data.title,
    tags: p.data.tags,
    headings: headingsOf(p.body),
    description: p.data.description,
    content: plainText(p.body, 'prose'),
    code: plainText(p.body, 'code'),
    permalink: postPath(p),
  }));
  return new Response(JSON.stringify([...sections, ...posts]), { headers: { 'Content-Type': 'application/json; charset=utf-8' } });
}

/** Section pages /post/<category>/: every category with posts, plus sections that only have an _index.md so far. */
export async function getSections(lang: Lang = 'zh') {
  const sections = await sectionEntries(lang);
  const byCategory = groupByCategory(await getPosts(lang));
  const names = new Map([...byCategory.keys()].map((n) => [n.toLowerCase(), n]));
  for (const s of sections) if (!names.has(s.id)) names.set(s.id, s.data.title);
  return [...names].map(([id, name]) => ({
    id,
    name,
    posts: byCategory.get(name) ?? [],
    section: sections.find((s) => s.id === id),
  }));
}
