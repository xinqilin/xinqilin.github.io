// Checks that search still ranks the expected page for a set of queries. Run from the repo root after
// `pnpm build` whenever static/js/search.js or the index (plainText in src/lib/site.ts) changes:
//   node scripts/search-check.mjs
// It runs the ranking code of search.js (the part before the DOM code) on dist/index.json and dist/en/index.json.
import { readFileSync } from 'node:fs';

// [index, query, expected page, the rank it must reach or beat]
const CASES = [
  ['zh', 'system design', '/post/systemdesign/', 1],
  ['zh', 'design pattern', '/post/designpattern/', 1],
  ['zh', '設計模式', '/post/designpattern/', 1],
  ['zh', 'agent', '/post/agent/', 1],
  ['zh', 'spring', '/post/spring/', 1],
  ['zh', '冪等', '/post/systemdesign/idempotency-key/', 1],
  ['zh', '分散式鎖', '/post/systemdesign/distributed-lock/', 1],
  ['zh', 'N+1', '/post/database/jpa-n-plus-1/', 1],
  ['zh', 'exactly-once', '/post/systemdesign/pubsub-delivery-semantics/', 1],
  ['zh', 'HikariCP 連線池大小', '/post/database/hikaricp-tuning/', 1],
  ['zh', '一致性雜湊', '/post/systemdesign/consistent-hashing/', 1],
  ['zh', '熔斷', '/post/systemdesign/circuit-breaker-bulkhead/', 1],
  ['zh', '訊息佇列', '/post/systemdesign/message-queue/', 1],
  ['zh', '負載均衡', '/post/systemdesign/load-balancing/', 1],
  ['zh', '快取穿透', '/post/systemdesign/caching/', 3],
  ['zh', 'workflow', '/post/agent/what-is-an-agent/', 1],
  ['zh', 'TRANSACTION_READ_COMMITTED', '/post/systemdesign/transaction-isolation/', 1],
  ['zh', '登出', '/post/security/jwt-spring-security/', 1],
  ['en', 'system design', '/en/post/systemdesign/', 1],
  ['en', 'agent', '/en/post/agent/', 1],
  ['en', 'idempotency', '/en/post/systemdesign/idempotency-key/', 1],
  ['en', 'circuit breaker', '/en/post/systemdesign/circuit-breaker-bulkhead/', 1],
];

const src = readFileSync('static/js/search.js', 'utf8');
const end = src.indexOf("document.addEventListener('DOMContentLoaded'");
if (end < 0) throw new Error('search.js no longer has the DOMContentLoaded line this script cuts at; update scripts/search-check.mjs');
const { searchRank } = new Function(`${src.slice(0, end)}; return { searchRank };`)();
const index = {
  zh: JSON.parse(readFileSync('dist/index.json', 'utf8')),
  en: JSON.parse(readFileSync('dist/en/index.json', 'utf8')),
};

let failed = 0;
for (const [lang, query, page, top] of CASES) {
  const pages = searchRank(index[lang], query).map((r) => r.permalink);
  const rank = pages.indexOf(page) + 1;
  if (rank >= 1 && rank <= top) continue;
  failed++;
  console.log(`FAIL [${lang}] "${query}": ${page} is ${rank ? `#${rank}` : 'not found'}, expected top ${top}; top 3: ${pages.slice(0, 3).join(' ')}`);
}
console.log(`${CASES.length - failed}/${CASES.length} queries rank as expected`);
process.exit(failed ? 1 : 0);
