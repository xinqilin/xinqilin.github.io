---
title: "System Design"
description: "The System Design series starts from the journey of a request and capacity estimates, then works up through caching, sharding, replication, consensus, message queues, reliability, and full design problems. The reading order is in the series map in Part 0."
---

Prerequisites: you have built a web API with Spring Boot and used MySQL; you do not need to know Redis or message queues yet. The series has 51 posts of about 11 to 28 minutes each. The series map and the full reading guide are in [Part 0 How to Think About System Design](/en/post/systemdesign/system-design-thinking/).

Beginner path: Part 0 → Part 1 → Part 2 → the first four posts of Part 3 (up to 3-4 Transactions and Isolation Levels) → 6-2 Timeouts and Retries and 6-3 Circuit Breakers → any problem from Part 9, of which 9-1 URL Shortener is the easiest start. When you read a single post, first read the posts in its "Read first" line at the top; a post without that line has no particular prerequisite.

Interview path (preparing for system design interviews):

1. [Part 0 How to Think About System Design](/en/post/systemdesign/system-design-thinking/): the thinking process and the trade-off framework
2. [1-3 Napkin Math](/en/post/systemdesign/napkin-math/)
3. [2-3 Caching in Depth](/en/post/systemdesign/caching/)
4. [4-2 Sharding](/en/post/systemdesign/sharding/)
5. [4-3 Consistent Hashing](/en/post/systemdesign/consistent-hashing/)
6. [5-2 Message Queues](/en/post/systemdesign/message-queue/)
7. [5-4 Idempotency Keys](/en/post/systemdesign/idempotency-key/)
8. [6-4 Rate Limiting](/en/post/systemdesign/rate-limiting/)
9. With more time, these follow-up topics come up often: [3-2 Indexes and B+Trees](/en/post/systemdesign/index-btree/), [3-4 Transactions and Isolation Levels](/en/post/systemdesign/transaction-isolation/), [4-1 Replication Lag](/en/post/systemdesign/replication-lag/), [4-5 CAP and PACELC](/en/post/systemdesign/cap-pacelc/), and [4-7 Distributed Locks](/en/post/systemdesign/distributed-lock/)
10. The practice problems in Part 9, starting with [9-1 URL Shortener](/en/post/systemdesign/url-shortener/)

The "Comparing options" section of each post is your material for explaining trade-offs in an interview.

On-call path (if you are on call or run production systems): [6-1 Redundancy and Failover](/en/post/systemdesign/redundancy-failover-dr/) → [6-2 Timeouts and Retries](/en/post/systemdesign/timeout-retry-backoff/) → [6-3 Circuit Breakers](/en/post/systemdesign/circuit-breaker-bulkhead/) → [6-4 Rate Limiting](/en/post/systemdesign/rate-limiting/) → [6-5 Observability](/en/post/systemdesign/observability/), then [HikariCP connection pool tuning](/en/post/database/hikaricp-tuning/) in the Database category. To have an LLM agent help with on-call, continue with [5-1 Exception Handling and Recovery](/en/post/agent/exception-recovery/) and [6-2 Designing an On-Call Incident Assistant](/en/post/agent/oncall-assistant-design/) from the Agent series. More on-call posts are under the [On-call tag](/en/tags/on-call/).
