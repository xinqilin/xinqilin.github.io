---
title: "Database"
description: "資料存取的實作：JPA／Hibernate 的 N+1、分頁與 Enum 映射，QueryDSL 動態查詢，HikariCP 連線池調校；索引、交易隔離與 Redis 在 System Design 系列"
---

這個分類放資料存取的實作細節；資料庫的原理與取捨（索引、交易、快取、複寫）寫在 System Design 系列。

## 相關系列文章

- [交易與隔離等級：MVCC、Lost Update、Write Skew 與 Spring 的交易邊界](/post/systemdesign/transaction-isolation/)（System Design 系列 Part 3-4，含 `@Transactional` 的交易邊界）
- [Index 與 B+Tree：從磁碟頁面到複合索引、索引失效與 keyset 分頁](/post/systemdesign/index-btree/)（System Design 系列 Part 3-2，含 MySQL 索引與 keyset 分頁）
- [Cache 深入：命中率的數學、寫入順序的競態、穿透擊穿雪崩與多層快取](/post/systemdesign/caching/)（System Design 系列 Part 2-3，含 Redis 快取模式）
- [Latency、Throughput 與 p99](/post/systemdesign/latency-throughput/)（System Design 系列 Part 1-2，用 Little's Law 估算連線池大小）

## 即將推出

- PostgreSQL vs MySQL 選型指南
