// Search over /index.json (category pages first, then posts newest first).
// Every word of the query has to match somewhere, directly or through a synonym. Field weights: title 8,
// tags 4, headings 3, description 2, body 1 (up to 2 when the word repeats). An earlier hit in the title
// scores a little higher, and a query of several words scores extra where they appear together.
// English matches whole words: a word that only starts with the query counts half (4+ letters), and a
// 5+ letter word also matches across separators, so oncall finds on-call. camelCase, kebab-case and
// snake_case are split into words, so connectionTimeout finds connection-timeout. Chinese matches
// substrings, and a 3+ character Chinese word is also tried in two-character pieces; entries found only
// that way are listed after every entry that matches the whole word. Ties keep index order.
const SEARCH_FIELDS = [['title', 8], ['tags', 4], ['headings', 3], ['description', 2], ['content', 1]];
const SEARCH_SYNONYMS = [
    ['熔斷', '斷路器', 'circuit breaker'],
    ['逾時', '超時', 'timeout'],
    ['限流', 'rate limit', 'rate limiting'],
    ['交易', '事務', 'transaction'],
    ['設計模式', 'design pattern', 'gof'],
    ['快取', '緩存', 'cache'],
    ['冪等', 'idempotency', 'idempotent'],
    ['可觀測性', 'observability'],
    ['負載平衡', 'load balancing', 'load balancer'],
    ['重試', 'retry'],
    ['連線池', '連接池', 'connection pool'],
    ['值班', 'on call', 'oncall'],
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
        return { hit: count ? 1 : 0, count, at: field.raw.indexOf(term) };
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
const searchTerms = (query) => query.split(/\s+/).filter(Boolean).map(searchTerm);
const SEARCH_GROUPS = SEARCH_SYNONYMS.map((group) => group.map(searchTerm));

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
    const ranked = (list) => list.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    return [...ranked([...whole]), ...ranked(pieces)].map(([index]) => data[index]);
}

const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// Summary under a result, as HTML: the description when the title or description matches, otherwise
// about 40 characters either side of the first body hit, with the hit marked.
function searchSnippet(item, query) {
    const variants = searchTerms(query).flatMap(searchVariants);
    const inHead = variants.some((v) => searchHit(searchField(item.title), v).hit || searchHit(searchField(item.description), v).hit);
    const content = item.content || '';
    if (inHead || !content) return escapeHtml(item.description || content.substring(0, 80));
    const lower = content.toLowerCase();
    // A phrase may be written with spaces, hyphens or as one camelCase word in the body.
    const spellings = variants.flatMap((v) => [...new Set([v, v.replace(/ /g, '-'), v.replace(/ /g, '')])]);
    const hits = spellings.map((v) => ({ v, at: lower.indexOf(v) })).filter((h) => h.at >= 0).sort((a, b) => a.at - b.at);
    if (!hits.length) return escapeHtml(item.description || content.substring(0, 80));
    const { v, at } = hits[0];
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

    let searchData = null;

    async function loadSearchData() {
        if (!searchData) {
            try {
                const response = await fetch('/index.json');
                searchData = await response.json();
            } catch (error) {
                console.error('Error loading search data:', error);
            }
        }
    }

    function performSearch(query) {
        if (!query.trim() || !searchData) {
            resultsContainer.style.display = 'none';
            return;
        }

        displayResults(searchRank(searchData, query), query, SHOWN);
    }

    function displayResults(results, query, limit) {
        if (results.length === 0) {
            resultsContainer.style.display = 'none';
            return;
        }

        const html = results.slice(0, limit).map(item => `
            <a href="${item.permalink}" class="search-result-link">
                <div class="search-result-title">${escapeHtml(item.title)}</div>
                <p class="search-result-summary">${searchSnippet(item, query)}</p>
            </a>
        `).join('');
        const more = results.length > limit ? `<button type="button" class="search-more">顯示全部 ${results.length} 筆</button>` : '';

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
