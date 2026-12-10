// Two languages: Chinese at the root (the URLs from the Hugo site), English under /en/.
export type Lang = 'zh' | 'en';

export const HTML_LANG: Record<Lang, string> = { zh: 'zh-TW', en: 'en' };
export const prefix = (lang: Lang) => (lang === 'en' ? '/en' : '');

export const UI = {
  zh: {
    siteDescription: 'Java 後端工程師的技術筆記：System Design、DDIA、AWS SAA 與 LLM Agent 系列，以及 Spring、資料庫與架構的實作筆記',
    nav: { home: '首頁', me: '關於我', posts: '文章', categories: '分類' },
    openMenu: '開啟選單',
    siteNav: '網站導覽',
    search: '搜尋',
    searchPosts: '搜尋文章',
    language: '語言',
    switchMissing: 'No English version yet / 這頁還沒有英文版',
    profile: '個人資料',
    aboutMe: '關於我',
    social: '社群連結',
    latest: '六個分類的最新文章',
    allPosts: '全部文章',
    categories: '分類',
    allCategories: '全部分類',
    tag: '標籤',
    toc: '本篇目錄',
    prev: '上一篇',
    next: '下一篇',
    prevNext: '上一篇與下一篇',
    comments: '留言',
    /** Last column of the series map row that is the map itself. */
    thisPost: '本篇',
    posts: (n: number) => `${n} 篇`,
    parts: (n: number) => `${n} 個部分`,
    categoryCount: (n: number) => `${n} 個分類`,
    newestFirst: (n: number) => `${n} 篇文章，依日期由新到舊`,
    tagPosts: (n: number) => `${n} 篇文章`,
    reading: (min: number) => `約 ${min} 分鐘閱讀`,
    sideFlat: (title: string, n: number) => `${title} 分類的文章（共 ${n} 篇）`,
    sideSeries: (title: string, part: string, i: number, n: number) => `${title} · ${part}（第 ${i} 篇，共 ${n} 篇）`,
  },
  en: {
    siteDescription: 'Notes by a Java backend engineer: System Design, DDIA, AWS SAA and LLM Agent series, plus hands-on notes on Spring, databases and architecture',
    nav: { home: 'Home', me: 'About', posts: 'Posts', categories: 'Categories' },
    openMenu: 'Open menu',
    siteNav: 'Site navigation',
    search: 'Search',
    searchPosts: 'Search posts',
    language: 'Language',
    switchMissing: '',
    profile: 'Profile',
    aboutMe: 'About me',
    social: 'Social links',
    latest: 'Latest from six categories',
    allPosts: 'All posts',
    categories: 'Categories',
    allCategories: 'All categories',
    tag: 'Tag',
    toc: 'On this page',
    prev: 'Previous',
    next: 'Next',
    prevNext: 'Previous and next post',
    comments: 'Comments',
    thisPost: 'This post',
    posts: (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}`,
    parts: (n: number) => `${n} parts`,
    categoryCount: (n: number) => `${n} ${n === 1 ? 'category' : 'categories'}`,
    newestFirst: (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}, newest first`,
    tagPosts: (n: number) => `${n} ${n === 1 ? 'post' : 'posts'}`,
    reading: (min: number) => `${min} min read`,
    sideFlat: (title: string, n: number) => `Posts in ${title} (${n})`,
    sideSeries: (title: string, part: string, i: number, n: number) => `${title} · ${part} (${i} of ${n})`,
  },
} satisfies Record<Lang, unknown>;

/**
 * Markdown is rendered once, without knowing its language, so code-frame.mjs and diagram.mjs write
 * Chinese button labels into every post. English pages swap them for these.
 */
const RENDERED_EN: [string, string][] = [
  ['aria-label="複製程式碼">複製</button>', 'aria-label="Copy code">Copy</button>'],
  ['data-act="prev">上一步</button>', 'data-act="prev">Back</button>'],
  ['data-act="next">下一步</button>', 'data-act="next">Next</button>'],
  ['data-act="play">播放</button>', 'data-act="play">Play</button>'],
];
export const englishLabels = (html: string) => RENDERED_EN.reduce((s, [zh, en]) => s.replaceAll(zh, en), html);
