// Search over /index.json, or /en/index.json on English pages (category pages first, then posts newest first).
// Every word of the query has to match somewhere, directly or through a synonym. Field weights: title 8,
// tags 4, headings 3, description 2, body 1 (up to 2 when the word repeats), code blocks 0.5. An earlier hit in the title
// scores a little higher, and a query of several words scores extra where they appear together.
// English matches whole words: a word that only starts with the query counts half (4+ letters), and a
// 5+ letter word also matches across separators, so oncall finds on-call. camelCase, kebab-case and
// snake_case are split into words, so connectionTimeout finds connection-timeout. Chinese matches
// substrings; a 4+ character Chinese word also matches with up to two characters between its two-character
// pieces (交易隔離 finds 交易與隔離, at 3/4 of the score), and a 3+ character Chinese word is also tried as
// separate pieces; entries found only that way are listed after every entry that matches the whole word.
// Connectives such as vs and 與 are dropped, and words that form a phrase in the synonym list (named volume)
// are one term. When no entry matches every term, entries matching some of them are listed, most terms first.
// Ties keep index order.
const SEARCH_FIELDS = [['title', 8], ['tags', 4], ['headings', 3], ['description', 2], ['content', 1], ['code', 0.5]];
// Category intros (section: true in the index) list many posts, so they match broad queries; their score
// is discounted so the posts themselves come first.
const SECTION_WEIGHT = 0.3;
const SEARCH_STOP = new Set(['vs', 'vs.', 'versus', 'and', 'or', '和', '與', '跟', '或', '的']);
const SEARCH_SYNONYMS = [
    ['熔斷', '斷路器', 'circuit breaker'],
    ['逾時', '超時', 'timeout'],
    ['限流', 'rate limit', 'rate limiting', 'throttling'],
    ['交易', '事務', 'transaction'],
    ['設計模式', 'design pattern', 'gof'],
    ['快取', '緩存', 'cache'],
    ['冪等', 'idempotency', 'idempotent'],
    ['可觀測性', 'observability'],
    ['負載平衡', '負載均衡', 'load balancing', 'load balancer'],
    ['重試', 'retry'],
    ['連線池', '連接池', 'connection pool'],
    ['值班', 'on call', 'oncall'],
    ['事故', 'incident'],
    ['事故檢討', 'postmortem', 'post mortem'],
    ['故障轉移', 'failover'],
    ['可靠性', 'reliability'],
    ['降級', 'degradation', 'fallback'],
    ['持久化', 'persistence', 'persistent'],
    ['具名 volume', 'named volume'],
    ['提示注入', '提示詞注入', 'prompt injection'],
    ['隔離等級', '隔離級別', 'isolation level'],
    ['一致性雜湊', '一致性哈希', 'consistent hashing'],
    ['分庫分表', '分片', 'sharding'],
    ['訊息佇列', '消息隊列', 'message queue', 'mq'],
    ['布隆過濾器', 'bloom filter'],
    ['面試', 'interview'],
    // GoF patterns: the Chinese names in the Design Pattern titles, common alternatives, and the English name.
    ['抽象工廠模式', '抽象工廠', 'abstract factory'],
    ['工廠方法模式', '工廠方法', 'factory method'],
    ['建造者模式', '建造者', '生成器模式', 'builder'],
    ['原型模式', 'prototype'],
    ['單例模式', '單例', 'singleton'],
    ['轉接器模式', '轉接器', '適配器模式', '適配器', 'adapter'],
    ['橋接模式', '橋接', 'bridge'],
    ['組合模式', 'composite'],
    ['裝飾者模式', '裝飾者', '裝飾器模式', '裝飾器', 'decorator'],
    ['外觀模式', '門面模式', 'facade'],
    ['享元模式', '享元', 'flyweight'],
    ['代理模式', 'proxy'],
    ['責任鏈模式', '責任鏈', '職責鏈', 'chain of responsibility'],
    ['命令模式', 'command'],
    ['直譯器模式', '解釋器模式', 'interpreter'],
    ['迭代器模式', '迭代器', 'iterator'],
    ['中介者模式', '中介者', 'mediator'],
    ['備忘錄模式', '備忘錄', 'memento'],
    ['觀察者模式', '觀察者', 'observer'],
    ['狀態模式', 'state'],
    ['策略模式', 'strategy'],
    ['樣板方法模式', '樣板方法', '模板方法模式', '模板方法', 'template method'],
    ['訪問者模式', '訪問者', 'visitor'],
];
const CJK = /[一-鿿]/;

const searchWords = (s) => (s || '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .replace(/[-_]/g, ' ');

// One field of one entry, prepared once: raw lower-case text, the same split into words, and without separators.
function searchField(s) {
    const raw = (s || '').toLowerCase();
    return { raw, words: raw.replace(/[-_]/g, ' ') + '\n' + searchWords(s), compact: raw.replace(/[\s\-_]/g, '') };
}

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// How well one term (a word or a phrase) hits a field: 0, 0.5 or 1, and how often it appears.
function searchHit(field, term) {
    if (CJK.test(term)) {
        const count = field.raw.split(term).length - 1;
        if (count || !/^[一-鿿]{4,}$/.test(term)) return { hit: count ? 1 : 0, count, at: field.raw.indexOf(term) };
        const loose = new RegExp(term.match(/.{1,2}/gu).join('.{0,2}'), 'g');
        const near = (field.raw.match(loose) || []).length;
        return { hit: near ? 0.75 : 0, count: near, at: field.raw.search(loose) };
    }
    const whole = new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}(?![a-z0-9])`, 'g');
    const count = (field.words.match(whole) || []).length;
    if (count) return { hit: 1, count, at: field.words.search(whole) };
    if (term.length >= 4) {
        const at = field.words.search(new RegExp(`(?<![a-z0-9])${escapeRegExp(term)}`));
        if (at >= 0) return { hit: 0.5, count: 1, at };
    }
    const joined = term.replace(/ /g, '');
    if (joined.length >= 5 && field.compact.includes(joined)) return { hit: 0.5, count: 1, at: -1 };
    return { hit: 0, count: 0, at: -1 };
}

// A query word normalised the same way as the text: connectionTimeout and connection-timeout both become "connection timeout".
const searchTerm = (word) => (CJK.test(word) ? word.toLowerCase() : searchWords(word).trim());
const SEARCH_GROUPS = SEARCH_SYNONYMS.map((group) => group.map(searchTerm));
const SEARCH_PHRASES = new Set(SEARCH_GROUPS.flat().filter((v) => v.includes(' ')));

// The query as terms: connectives dropped (unless nothing else is left), and neighbouring words that
// form a known phrase joined into one term.
function searchTerms(query) {
    const all = query.split(/\s+/).filter(Boolean).map(searchTerm);
    const words = all.filter((w) => !SEARCH_STOP.has(w));
    const terms = [];
    for (let i = 0, list = words.length ? words : all; i < list.length; i++) {
        let j = list.length;
        while (j > i + 1 && !SEARCH_PHRASES.has(list.slice(i, j).join(' '))) j--;
        terms.push(list.slice(i, j).join(' '));
        i = j - 1;
    }
    return terms;
}

// A normalised query word and its synonyms.
const searchVariants = (term) => SEARCH_GROUPS.find((g) => g.includes(term)) || [term];

let searchPrepared = { data: null, entries: [] };

function searchRank(data, query) {
    if (searchPrepared.data !== data) {
        searchPrepared = {
            data,
            entries: data.map((item) => ({
                title: searchField(item.title),
                tags: searchField((item.tags || []).join(', ')),
                headings: searchField((item.headings || []).join(' / ')),
                description: searchField(item.description),
                content: searchField(item.content),
                code: searchField(item.code),
            })),
        };
    }
    const { entries } = searchPrepared;
    // Score of one term (with its variants) on one entry, or 0 when nothing hits.
    const termScore = (entry, variants) => Math.max(...variants.map((term) => SEARCH_FIELDS.reduce((sum, [name, weight]) => {
        const { hit, count, at } = searchHit(entry[name], term);
        if (!hit) return sum;
        if (name === 'content') return sum + hit * (1 + Math.min(count - 1, 9) / 9);
        if (name === 'title' && at >= 0) return sum + hit * weight + 1 - at / Math.max(entry.title.raw.length, 1);
        return sum + hit * weight;
    }, 0)));
    // Every term must hit; terms are [variants, weight] pairs.
    const scores = (terms) => {
        const found = new Map();
        entries.forEach((entry, index) => {
            let total = 0;
            for (const [variants, weight] of terms) {
                const s = termScore(entry, variants);
                if (s === 0) return;
                total += s * weight;
            }
            found.set(index, total);
        });
        return found;
    };
    const split = (word) => (/^[一-鿿]{3,}$/.test(word) ? word.match(/.{1,2}/gu) : [word]);

    const words = searchTerms(query);
    const whole = scores(words.map((w) => [searchVariants(w), split(w).length]));
    // Words that appear together as a phrase score again, once per word.
    if (words.length > 1) {
        const phrase = [words.join(' ')];
        for (const [index, score] of whole) whole.set(index, score + termScore(entries[index], phrase) * words.length);
    }
    // Entries that only match the two-character pieces of a long Chinese word come after every whole match:
    // a title with 設計 and 模式 far apart says less than a post tagged Design Pattern.
    const pieces = words.some((w) => split(w).length > 1)
        ? [...scores(words.flatMap(split).map((p) => [searchVariants(p), 1]))].filter(([index]) => !whole.has(index))
        : [];
    // A category intro keeps its full score when its title holds every query word (a search for the category itself).
    const namesCategory = (index) => words.every((w) => searchVariants(w).some((v) => searchHit(entries[index].title, v).hit));
    // A query that is exactly a category's name (agent, spring) puts that category first.
    const typed = query.toLowerCase().replace(/[\s\-_]/g, '');
    const weigh = (index, score) => {
        if (!data[index].section) return score;
        if (entries[index].title.compact === typed) return Infinity;
        return namesCategory(index) ? score : score * SECTION_WEIGHT;
    };
    const ranked = (list) => list
        .map(([index, score]) => [index, weigh(index, score)])
        .sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    if (whole.size || pieces.length || words.length < 2) return [...ranked([...whole]), ...ranked(pieces)].map(([index]) => data[index]);

    // Nothing matches every term: list entries that match some, most terms first, and say which terms
    // appear nowhere on the site.
    const hits = entries.map((entry) => words.map((w) => termScore(entry, searchVariants(w))));
    const results = hits
        .map((s, index) => [index, s.filter(Boolean).length, s.reduce((a, b) => a + b, 0)])
        .filter(([, n]) => n > 0)
        .sort((a, b) => b[1] - a[1] || b[2] - a[2] || a[0] - b[0])
        .map(([index]) => data[index]);
    results.partial = true;
    results.missing = words.filter((w, i) => hits.every((s) => !s[i]));
    return results;
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Summary under a result, as HTML: the description when the title, tags or description match, otherwise
// about 40 characters either side of the first body hit (of the whole query as a phrase, if it appears),
// with the hit marked.
function searchSnippet(item, query) {
    const terms = searchTerms(query);
    const variants = terms.flatMap(searchVariants);
    const head = [item.title, (item.tags || []).join(', '), item.description].map(searchField);
    const inHead = variants.some((v) => head.some((field) => searchHit(field, v).hit));
    const content = item.content || '';
    if (inHead || !content) return escapeHtml(item.description || content.substring(0, 80));
    const lower = content.toLowerCase();
    // A phrase may be written with spaces, hyphens or as one camelCase word in the body.
    const first = (list) => list
        .flatMap((v) => [...new Set([v, v.replace(/ /g, '-'), v.replace(/ /g, '')])])
        .map((v) => ({ v, at: lower.indexOf(v) }))
        .filter((h) => h.at >= 0)
        .sort((a, b) => a.at - b.at)[0];
    const hit = (terms.length > 1 && first([terms.join(' ')])) || first(variants);
    if (!hit) return escapeHtml(item.description || content.substring(0, 80));
    const { v, at } = hit;
    const start = Math.max(0, at - 40);
    const end = Math.min(content.length, at + v.length + 40);
    return (start > 0 ? '…' : '') + escapeHtml(content.slice(start, at)) + '<mark>' + escapeHtml(content.slice(at, at + v.length)) + '</mark>'
        + escapeHtml(content.slice(at + v.length, end)) + (end < content.length ? '…' : '');
}

document.addEventListener('DOMContentLoaded', function () {
    const searchContainer = document.getElementById('search-container');
    const searchInput = document.getElementById('search-input');
    const searchTrigger = document.getElementById('search-trigger');
    const resultsContainer = document.getElementById('search-results-container');
    const SHOWN = 10;
    // English pages (<html lang="en">) search the English index.
    const TEXT = document.documentElement.lang === 'en' ? {
        index: '/en/index.json',
        none: (q) => `No posts found for "${q}". Try other keywords, or browse the <a href="/en/categories/">categories</a>.`,
        partial: (missing) => (missing.length ? `Nothing on the site matches "${missing.join('", "')}". ` : '')
            + 'No post matches every keyword; these posts match some of them.',
        more: (n) => `Show all ${n} results`,
        loading: 'Loading the search index...',
        failed: 'The search index failed to load. Reload the page and try again.',
    } : {
        index: '/index.json',
        none: (q) => `找不到「${q}」相關的文章。試試其他關鍵字，或到<a href="/categories/">分類</a>瀏覽。`,
        partial: (missing) => (missing.length ? `全站找不到「${missing.join('、')}」，` : '')
            + '沒有文章同時符合所有關鍵字，以下是符合部分關鍵字的結果。',
        more: (n) => `顯示全部 ${n} 筆`,
        loading: '載入搜尋索引中…',
        failed: '搜尋索引載入失敗，請重新整理頁面再試一次。',
    };

    let searchData = null;
    let loading = null;

    // One request at a time; a failed load can be retried by the next search.
    function loadSearchData() {
        if (!loading) {
            loading = fetch(TEXT.index)
                .then((response) => response.json())
                .then((data) => { searchData = data; })
                .catch((error) => {
                    loading = null;
                    console.error('Error loading search data:', error);
                });
        }
        return loading;
    }

    function showNote(text) {
        resultsContainer.innerHTML = `<p class="search-note">${text}</p>`;
        resultsContainer.style.display = 'block';
    }

    function performSearch(query) {
        if (!query.trim()) {
            resultsContainer.style.display = 'none';
            return;
        }
        // Typed before the index arrived: say so, then search for whatever is in the box once it loads.
        if (!searchData) {
            showNote(TEXT.loading);
            loadSearchData().then(() => {
                if (searchData) performSearch(searchInput.value);
                else showNote(TEXT.failed);
            });
            return;
        }

        displayResults(searchRank(searchData, query), query, SHOWN);
    }

    function displayResults(results, query, limit) {
        if (results.length === 0) {
            resultsContainer.innerHTML = `<p class="search-note">${TEXT.none(escapeHtml(query.trim()))}</p>`;
            resultsContainer.style.display = 'block';
            return;
        }

        const note = results.partial ? `<p class="search-note">${TEXT.partial((results.missing || []).map(escapeHtml))}</p>` : '';
        const html = note + results.slice(0, limit).map(item => `
            <a href="${item.permalink}" class="search-result-link">
                <div class="search-result-title">${escapeHtml(item.title)}</div>
                <p class="search-result-summary">${searchSnippet(item, query)}</p>
            </a>
        `).join('');
        const more = results.length > limit ? `<button type="button" class="search-more">${TEXT.more(results.length)}</button>` : '';

        resultsContainer.innerHTML = html + more;
        resultsContainer.style.display = 'block';
        const button = resultsContainer.querySelector('.search-more');
        if (button) button.addEventListener('click', (e) => { e.stopPropagation(); displayResults(results, query, results.length); });
    }

    searchTrigger.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        searchContainer.classList.add('search-active');
        searchInput.focus();
        loadSearchData();
    });

    searchInput.addEventListener('input', function () {
        performSearch(this.value);
    });

    document.addEventListener('click', function (e) {
        if (!searchContainer.contains(e.target)) {
            searchContainer.classList.remove('search-active');
            resultsContainer.style.display = 'none';
        }
    });

    searchInput.addEventListener('click', function(e) {
        e.stopPropagation();
    });
});
