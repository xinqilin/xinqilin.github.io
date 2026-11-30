// Every word of the query has to appear in the post. A hit in the title counts most, then the tags,
// the description and the body; ties keep the index order (newest first). A Chinese word is also
// tried in two-character pieces, so 交易隔離 finds 交易與隔離等級; a post that has the whole word
// scores at least as high as one that only has its pieces.
const SEARCH_FIELDS = [['title', 8], ['tags', 4], ['description', 2], ['content', 1]];

function searchRank(data, query) {
    const texts = data.map((item) => ({
        title: (item.title || '').toLowerCase(),
        tags: (item.tags || []).join(' ').toLowerCase(),
        description: (item.description || '').toLowerCase(),
        content: (item.content || '').toLowerCase(),
    }));
    // [term, weight] pairs; every term must hit somewhere, and a post's score is the weighted sum.
    const scores = (terms) => {
        const found = new Map();
        texts.forEach((text, index) => {
            let total = 0;
            for (const [term, weight] of terms) {
                const hit = SEARCH_FIELDS.reduce((sum, [field, w]) => sum + (text[field].includes(term) ? w : 0), 0);
                if (hit === 0) return;
                total += hit * weight;
            }
            found.set(index, total);
        });
        return found;
    };
    const split = (word) => (/^[一-鿿]{3,}$/.test(word) ? word.match(/.{1,2}/gu) : [word]);

    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const best = scores(words.map((w) => [w, split(w).length]));
    if (words.some((w) => split(w).length > 1)) {
        for (const [index, score] of scores(words.flatMap(split).map((p) => [p, 1]))) {
            best.set(index, Math.max(best.get(index) || 0, score));
        }
    }
    return [...best].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([index]) => data[index]);
}

document.addEventListener('DOMContentLoaded', function () {
    const searchContainer = document.getElementById('search-container');
    const searchInput = document.getElementById('search-input');
    const searchTrigger = document.getElementById('search-trigger');
    const resultsContainer = document.getElementById('search-results-container');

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

        displayResults(searchRank(searchData, query));
    }

    function displayResults(results) {
        if (results.length === 0) {
            resultsContainer.style.display = 'none';
            return;
        }

        const html = results.slice(0, 10).map(item => `
            <a href="${item.permalink}" class="search-result-link">
                <div class="search-result-title">${item.title}</div>
                <p class="search-result-summary">${item.description || item.content.substring(0, 80) + '...'}</p>
            </a>
        `).join('');

        resultsContainer.innerHTML = html;
        resultsContainer.style.display = 'block';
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