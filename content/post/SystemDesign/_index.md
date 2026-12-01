---
title: "System Design"
description: "System Design 系列：從一個 request 的旅程與容量估算出發，由淺入深談快取、分片、複製、共識、訊息佇列、可靠性與實戰設計題，閱讀順序見 Part 0 導讀的系列地圖"
---

預備知識：寫過 Spring Boot 的 Web API、用過 MySQL；Redis、訊息佇列這類元件不需要先會。全系列 51 篇，每篇約 8 到 23 分鐘，系列地圖與完整的閱讀建議在 [Part 0 系統設計怎麼想](/post/systemdesign/system-design-thinking/)。

新手路線：Part 0 → Part 1 → Part 2 → Part 3 的前四篇（到 3-4 交易與隔離等級）→ 6-2 Timeout/Retry 與 6-3 Circuit Breaker → Part 9 任選一題，9-1 URL Shortener 最適合入門。只讀單篇時，先看文章開頭「建議先讀」列的文章；沒有這一行的文章，沒有特定的前置文章。

值班路線（負責 on-call 或維運）：[6-1 備援與故障轉移](/post/systemdesign/redundancy-failover-dr/) → [6-2 Timeout 與 Retry](/post/systemdesign/timeout-retry-backoff/) → [6-3 Circuit Breaker](/post/systemdesign/circuit-breaker-bulkhead/) → [6-4 Rate Limiting](/post/systemdesign/rate-limiting/) → [6-5 Observability](/post/systemdesign/observability/)，再接 Database 分類的 [HikariCP 連線池調校](/post/database/hikaricp-tuning/)。想讓 LLM agent 協助值班，接著讀 Agent 系列的 [5-1 例外處理與復原](/post/agent/exception-recovery/) 與 [6-2 設計 on-call 事故助手](/post/agent/oncall-assistant-design/)。其他值班相關的文章見 [On-call 標籤](/tags/on-call/)。
