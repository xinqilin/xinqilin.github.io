---
title: "Database"
description: "Hands-on data access in English: N+1, pagination, and enum mapping in JPA and Hibernate, and HikariCP pool tuning; indexes, transaction isolation, and Redis are in the System Design series. More notes are in Chinese."
---

This category holds the implementation details of data access; database principles and trade-offs (indexes, transactions, caching, replication) are in the System Design series.

## Suggested reading order for JPA performance

1. [Detecting and fixing JPA N+1](/en/post/database/jpa-n-plus-1/): first recognize N+1, then choose JOIN FETCH, EntityGraph, or BatchSize for the situation
2. The OFFSET section of [Spring Data JPA Pageable pagination](/en/post/database/jpa-pagination/#offset-pagination-performance-and-alternatives): why deep pagination is slow, and switching to Slice or keyset pagination
3. [HikariCP Connection Pool Tuning](/en/post/database/hikaricp-tuning/): once the queries themselves are fine, look at pool size, timeouts, and leak detection

## Related series posts

- [Transactions and Isolation Levels: MVCC, Lost Updates, Write Skew, and Spring Transaction Boundaries](/en/post/systemdesign/transaction-isolation/) (System Design series Part 3-4, including the transaction boundaries of `@Transactional`)
- [Indexes and B+Trees: From Disk Pages to Composite Indexes, Index-Defeating Queries, and Keyset Pagination](/en/post/systemdesign/index-btree/) (System Design series Part 3-2, including MySQL indexes and keyset pagination)
- [Caching in Depth: Hit Ratio Math, Write-Order Races, Penetration, Breakdown, Avalanche, and Multi-Level Caches](/en/post/systemdesign/caching/) (System Design series Part 2-3, including Redis caching patterns)
- [Latency, Throughput, and p99](/en/post/systemdesign/latency-throughput/) (System Design series Part 1-2, sizing the connection pool with Little's Law)

## Planned (not yet scheduled)

- Choosing between PostgreSQL and MySQL
