import { getCollection, getEntry, type CollectionEntry } from 'astro:content';

export type Post = CollectionEntry<'post'>;
/** Active item in the header navigation. */
export type Nav = 'home' | 'me' | 'posts' | 'categories';

export const SITE = {
  title: "Bill.Lin's Notes",
  description: '技術筆記與開發心得分享',
  author: 'Bill Lin',
};

export interface Series {
  category: string;
  /** Post id of the series map (Part 0), whose table lists every part. */
  mapId: string;
  title: string;
}

export const SERIES: Series[] = [
  { category: 'SystemDesign', mapId: 'systemdesign/system-design-thinking', title: 'System Design 系列' },
  { category: 'Agent', mapId: 'agent/what-is-an-agent', title: 'Agent 系列' },
];

export const seriesOf = (category: string) => SERIES.find((s) => s.category === category);

let cache: Post[] | undefined;

/** Published posts, newest first. Fails the build when a post's category does not match its directory. */
export async function getPosts(): Promise<Post[]> {
  if (cache) return cache;
  const posts = await getCollection('post', ({ data }) => !data.draft);
  for (const p of posts) {
    const dir = p.id.split('/')[0];
    if (categoryOf(p).toLowerCase() !== dir) {
      throw new Error(`${p.id}: categories ["${categoryOf(p)}"] does not match directory "${dir}"`);
    }
    for (const t of p.data.tags) {
      if (mergedInto.has(t)) throw new Error(`${p.id}: tag "${t}" was merged into "${mergedInto.get(t)}"`);
    }
  }
  cache = posts.sort((a, b) => b.data.date.valueOf() - a.data.date.valueOf());
  return cache;
}

export const categoryOf = (p: Post) => p.data.categories[0];

let labels: Map<string, string> | undefined;
/** Display name of a category: the title of its _index.md (e.g. "System Design"); the directory name is only for URLs. */
export async function categoryLabel(category: string) {
  labels ??= new Map((await getCollection('section')).map((s) => [s.id, s.data.title]));
  return labels.get(category.toLowerCase()) ?? category;
}
export const postPath = (p: Post) => `/post/${p.id}/`;
export const categoryPath = (category: string) => `/categories/${category.toLowerCase()}/`;
export const sectionPath = (category: string) => `/post/${category.toLowerCase()}/`;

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
export const tagPath = (tag: string) => encodePath(`/tags/${tagSlug(tag)}/`);

export function groupByCategory(posts: Post[]) {
  const map = new Map<string, Post[]>();
  for (const p of posts) map.set(categoryOf(p), [...(map.get(categoryOf(p)) ?? []), p]);
  return map;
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

/** Rough plain text for the search index. Code blocks keep every character, so TRANSACTION_READ_COMMITTED or `jq '.[]' | grep` read as written. */
export function plainText(body = '') {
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
    .replace(/^> \*\*[^*\n]*系列\*\* Part [^\n]*$/gm, '')
    .replace(/^> 建議先讀：[^\n]*$/gm, '')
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
    .map((piece, i) => (i % 2 ? piece : prose(piece)))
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
export async function getSeries(series: Series): Promise<SeriesPart[]> {
  const map = await getEntry('post', series.mapId);
  if (!map) throw new Error(`series map ${series.mapId} not found`);
  const dir = series.category.toLowerCase();
  const link = new RegExp(`\\]\\(/post/${dir}/([a-z0-9-]+)/\\)`, 'g');
  const byId = new Map((await getPosts()).map((p) => [p.id, p]));
  const parts: SeriesPart[] = [];
  for (const line of (map.body ?? '').split('\n')) {
    const row = line.match(/^\|\s*(\d+)\s+(.+?)\s*\|[^|]*\|(.*)\|\s*$/);
    if (!row) continue;
    const ids = row[3].trim() === '本篇'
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
  const series = seriesOf(categoryOf(post));
  if (series) {
    const parts = await getSeries(series);
    if (parts.some((part) => part.posts.includes(post))) {
      return {
        title: series.title,
        groups: parts.map((part) => ({ ...part, open: part.posts.includes(post) })),
        order: parts.flatMap((part) => part.posts),
      };
    }
  }
  // Newest first, the same order as the category page.
  const same = (await getPosts()).filter((p) => categoryOf(p) === categoryOf(post));
  const label = await categoryLabel(categoryOf(post));
  return { title: label, groups: [{ label, posts: same, open: true }], order: same };
}

/** href for a path whose segments may contain characters such as '#' or '+'. */
export const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');

const xml = (s: string) =>
  s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&#39;', '"': '&quot;' })[c] as string);

/** RSS 2.0 feed for a list page at `path` (with trailing slash). */
export function rss(site: URL, title: string, path: string, posts: Post[]) {
  const abs = (p: string) => new URL(encodePath(p), site).href;
  const items = posts
    .map((p) => {
      const link = abs(postPath(p));
      return `<item><title>${xml(p.data.title)}</title><link>${link}</link><pubDate>${p.data.date.toUTCString()}</pubDate><guid>${link}</guid><description>${xml(p.data.description)}</description></item>`;
    })
    .join('');
  const body =
    `<?xml version="1.0" encoding="utf-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>` +
    `<title>${xml(title)}</title><link>${abs(path)}</link><description>${xml(`Recent content in ${title}`)}</description><language>zh-tw</language>` +
    (posts[0] ? `<lastBuildDate>${posts[0].data.date.toUTCString()}</lastBuildDate>` : '') +
    `<atom:link href="${abs(`${path}index.xml`)}" rel="self" type="application/rss+xml"/>${items}</channel></rss>`;
  return new Response(body, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8' } });
}

/** Section pages /post/<category>/: every category with posts, plus sections that only have an _index.md so far. */
export async function getSections() {
  const sections = await getCollection('section');
  const byCategory = groupByCategory(await getPosts());
  const names = new Map([...byCategory.keys()].map((n) => [n.toLowerCase(), n]));
  for (const s of sections) if (!names.has(s.id)) names.set(s.id, s.data.title);
  return [...names].map(([id, name]) => ({
    id,
    name,
    posts: byCategory.get(name) ?? [],
    section: sections.find((s) => s.id === id),
  }));
}
