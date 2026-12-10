---
title: "System Design"
description: "System Design 系列：從一個 request 的旅程與容量估算出發，由淺入深談快取、分片、複製、共識、訊息佇列、可靠性與實戰設計題，閱讀順序見 Part 0 導讀的系列地圖"
---

預備知識：寫過 Spring Boot 的 Web API、用過 MySQL；Redis、訊息佇列這類元件不需要先會。全系列 51 篇，每篇約 8 到 23 分鐘，系列地圖與完整的閱讀建議在 [Part 0 系統設計怎麼想](/post/systemdesign/system-design-thinking/)。

新手路線：Part 0 → Part 1 → Part 2 → Part 3 的前四篇（到 3-4 交易與隔離等級）→ 6-2 Timeout/Retry 與 6-3 Circuit Breaker → Part 9 任選一題，9-1 URL Shortener 最適合入門。只讀單篇時，先看文章開頭「建議先讀」列的文章；沒有這一行的文章，沒有特定的前置文章。

面試路線（準備系統設計面試）：

1. [Part 0 系統設計怎麼想](/post/systemdesign/system-design-thinking/)：思考流程與 Trade-off 框架
2. [1-3 Napkin Math 容量估算](/post/systemdesign/napkin-math/)
3. [2-3 Cache 深入](/post/systemdesign/caching/)
4. [4-2 Sharding](/post/systemdesign/sharding/)
5. [4-3 Consistent Hashing](/post/systemdesign/consistent-hashing/)
6. [5-2 Message Queue](/post/systemdesign/message-queue/)
7. [5-4 冪等性與 Idempotency Key](/post/systemdesign/idempotency-key/)
8. [6-4 Rate Limiting](/post/systemdesign/rate-limiting/)
9. 時間夠再補這幾個常被追問的主題：[3-2 Index 與 B+Tree](/post/systemdesign/index-btree/)、[3-4 交易與隔離等級](/post/systemdesign/transaction-isolation/)、[4-1 Replication Lag](/post/systemdesign/replication-lag/)、[4-5 CAP 與 PACELC](/post/systemdesign/cap-pacelc/)、[4-7 分散式鎖](/post/systemdesign/distributed-lock/)
10. Part 9 的實戰題，從 [9-1 URL Shortener](/post/systemdesign/url-shortener/) 開始

每篇的「方案比較」一節，就是面試時說明取捨的材料。

值班路線（負責 on-call 或維運）：[6-1 備援與故障轉移](/post/systemdesign/redundancy-failover-dr/) → [6-2 Timeout 與 Retry](/post/systemdesign/timeout-retry-backoff/) → [6-3 Circuit Breaker](/post/systemdesign/circuit-breaker-bulkhead/) → [6-4 Rate Limiting](/post/systemdesign/rate-limiting/) → [6-5 Observability](/post/systemdesign/observability/)，再接 Database 分類的 [HikariCP 連線池調校](/post/database/hikaricp-tuning/)。想讓 LLM agent 協助值班，接著讀 Agent 系列的 [5-1 例外處理與復原](/post/agent/exception-recovery/) 與 [6-2 設計 on-call 事故助手](/post/agent/oncall-assistant-design/)。其他值班相關的文章見 [On-call 標籤](/tags/on-call/)。
