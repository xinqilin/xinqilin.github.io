---
title: "Database"
description: "資料存取的實作：JPA／Hibernate 的 N+1、分頁與 Enum 映射，QueryDSL 動態查詢，HikariCP 連線池調校；索引、交易隔離與 Redis 在 System Design 系列"
---

這個分類放資料存取的實作細節；資料庫的原理與取捨（索引、交易、快取、複寫）寫在 System Design 系列。

## JPA 效能的建議閱讀順序

1. [JPA N+1 偵測與解法](/post/database/jpa-n-plus-1/)：先認出 N+1，再依情境選 JOIN FETCH、EntityGraph 或 BatchSize
2. [Spring Data JPA Pageable 分頁](/post/database/jpa-pagination/#offset-分頁效能問題與替代方案)的 OFFSET 一節：深分頁為什麼慢，以及改用 Slice、Keyset 分頁
3. [HikariCP 連線池調校](/post/database/hikaricp-tuning/)：查詢本身沒問題之後，再看連線池大小、逾時與洩漏偵測

## 相關系列文章

- [交易與隔離等級：MVCC、Lost Update、Write Skew 與 Spring 的交易邊界](/post/systemdesign/transaction-isolation/)（System Design 系列 Part 3-4，含 `@Transactional` 的交易邊界）
- [Index 與 B+Tree：從磁碟頁面到複合索引、索引失效與 keyset 分頁](/post/systemdesign/index-btree/)（System Design 系列 Part 3-2，含 MySQL 索引與 keyset 分頁）
- [Cache 深入：命中率的數學、寫入順序的競態、穿透擊穿雪崩與多層快取](/post/systemdesign/caching/)（System Design 系列 Part 2-3，含 Redis 快取模式）
- [Latency、Throughput 與 p99](/post/systemdesign/latency-throughput/)（System Design 系列 Part 1-2，用 Little's Law 估算連線池大小）

## 預計撰寫（尚未排定時間）

- PostgreSQL vs MySQL 選型
