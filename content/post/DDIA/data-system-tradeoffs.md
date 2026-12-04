---
title: "資料系統的取捨：DDIA 系列地圖，以及效能、可靠性與擴展性怎麼描述"
date: 2026-12-04
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 0：系列地圖與物流平台設定，整理交易型與分析型、記錄系統與衍生資料、雲端與自建、單機與分散式四組取捨，以及用分位數、容錯與負載描述非功能需求"
categories: ["DDIA"]
tags: ["DDIA", "System Design", "Data Systems", "Latency", "Scalability"]
---

> **DDIA 系列** Part 0（地圖）｜下一篇：[儲存與檢索](/post/ddia/storage-retrieval/)

## 系列地圖

這個系列是《Designing Data-Intensive Applications》（以下簡稱 DDIA）第二版的消化筆記，整理資料系統底下的原理：資料怎麼存、怎麼複製與分片、在併發與故障之下怎麼保持正確，以及怎麼從一份資料衍生出其他系統。

它是 [System Design 系列](/post/systemdesign/system-design-thinking/)的原理層。System Design 回答「這個情境該選什麼」，這裡回答「它底下怎麼運作、保證什麼、不保證什麼、壞掉時長什麼樣」。兩邊都談到的主題，這裡只講機制，應用情境與 Java 實作連回 System Design 對應的文章。

整個系列跟著一家虛構的物流新創走。它替電商做包裹的最後一哩配送：司機用 App 掃描每一件包裹、配送途中回報位置，收件人和客服隨時要查得到包裹在哪裡，月底還要和商家結算。系統從一台資料庫開始，每一篇都從它長大時撞到的一道牆說起。另外兩個領域負責出練習題：每篇的「複查情境」和「設計」會把同一個原理搬到**共享機車**與**電子錢包**，Part 6 再替這兩個領域各做一次完整的設計。

每一篇都是同樣的五段：

1. **精華**：幾句話加一張圖，只有五分鐘就讀這一段
2. **重點**：機制與名詞，每個概念都寫它保證什麼、不保證什麼
3. **架構**：真實系統怎麼實作，以及物流平台最後怎麼做
4. **複查情境**：先看症狀自己想原因，再展開答案
5. **設計**：一題設計題，附參考解，以及條件改變時答案怎麼變

| Part | 主題 | 文章 |
|---|---|---|
| 0 地圖 | 取捨與非功能需求 | 本篇 |
| 1 單機 | 一台機器上的資料 | [1-1 儲存與檢索](/post/ddia/storage-retrieval/)、[1-2 資料模型與查詢](/post/ddia/data-models/)、[1-3 編碼與演化](/post/ddia/encoding-evolution/) |
| 2 多台 | 同一份資料放在很多台 | [2-1 複製](/post/ddia/replication/)、[2-2 分片](/post/ddia/sharding/) |
| 3 併發 | 同時有很多人改資料 | [3-1 交易與隔離等級](/post/ddia/transactions-isolation/)、[3-2 分散式交易](/post/ddia/distributed-transactions/) |
| 4 分散式 | 網路、時鐘與共識 | [4-1 不可靠的網路與時鐘](/post/ddia/unreliable-networks-clocks/)、[4-2 線性一致性與邏輯時鐘](/post/ddia/linearizability-logical-clocks/)、[4-3 共識](/post/ddia/consensus/) |
| 5 衍生資料 | 從記錄系統算出其他系統 | [5-1 批次處理](/post/ddia/batch-processing/)、[5-2 串流處理與 CDC](/post/ddia/stream-processing-cdc/)、[5-3 資料整合與拆開資料庫](/post/ddia/data-integration-unbundling/) |
| 6 實戰 | 換一個領域從頭設計 | [6-1 共享機車](/post/ddia/scooter-sharing-design/)、[6-2 電子錢包](/post/ddia/e-wallet-design/) |

幾個閱讀前要知道的約定：

- **原書**：Martin Kleppmann、Chris Riccomini《Designing Data-Intensive Applications》第二版（O'Reilly，2026 年 3 月）。每篇都對照原書相應的章節（讀的是 Vonng 主持的社群中譯）確認涵蓋範圍；編排、例子與圖都是原創，事實以論文與官方文件為準。原書第 14 章談倫理，本系列不單獨成篇，隱私問題在故事碰到時討論
- **故事虛構，數字有出處**：物流平台、共享機車、電子錢包的情節與數字都是虛構的示意；引用的研究數據會註明出處
- **不寫可執行的範例**：需要時用 SQL 或設定片段說明，Java 實作在 System Design 系列
- **讀法**：照 Part 順序讀，故事最連貫。只想複習某個主題，讀那篇的精華與複查情境就好

### 和 System Design 系列的對照

| 本系列 | 原書第二版 | System Design 系列的應用篇 |
|---|---|---|
| Part 0 | 第 1、2 章 | [Latency 與 p99](/post/systemdesign/latency-throughput/)、[Napkin Math](/post/systemdesign/napkin-math/)、[垂直與水平擴展](/post/systemdesign/scaling-stateless/) |
| 1-1 儲存與檢索 | 第 4 章 | [B-Tree vs LSM-Tree](/post/systemdesign/btree-vs-lsm/)、[Index 與 B+Tree](/post/systemdesign/index-btree/)、[全文搜尋](/post/systemdesign/full-text-search/)、[Geohash](/post/systemdesign/geohash/) |
| 1-2 資料模型與查詢 | 第 3 章 | [SQL vs NoSQL](/post/systemdesign/sql-vs-nosql/) |
| 1-3 編碼與演化 | 第 5 章 | [REST、gRPC 與 GraphQL](/post/systemdesign/rest-grpc-graphql/) |
| 2-1 複製 | 第 6 章 | [Replication Lag](/post/systemdesign/replication-lag/)、[備援與故障轉移](/post/systemdesign/redundancy-failover-dr/) |
| 2-2 分片 | 第 7 章 | [Sharding](/post/systemdesign/sharding/)、[Consistent Hashing](/post/systemdesign/consistent-hashing/) |
| 3-1 交易與隔離等級 | 第 8 章 | [交易與隔離等級](/post/systemdesign/transaction-isolation/) |
| 3-2 分散式交易 | 第 8 章 | [Saga 與 Outbox](/post/systemdesign/saga-outbox/)、[冪等性](/post/systemdesign/idempotency-key/) |
| 4-1 不可靠的網路與時鐘 | 第 9 章 | [Timeout 與 Retry](/post/systemdesign/timeout-retry-backoff/)、[分散式鎖](/post/systemdesign/distributed-lock/) |
| 4-2 線性一致性與邏輯時鐘 | 第 10 章 | [CAP 與 PACELC](/post/systemdesign/cap-pacelc/)、[分散式 ID](/post/systemdesign/distributed-id/) |
| 4-3 共識 | 第 10 章 | [共識與 Raft](/post/systemdesign/consensus-raft/) |
| 5-1 批次處理 | 第 11 章 | [Batch 與 Stream](/post/systemdesign/batch-vs-stream/) |
| 5-2 串流處理與 CDC | 第 12 章 | [Message Queue](/post/systemdesign/message-queue/)、[Pub/Sub 與投遞語意](/post/systemdesign/pubsub-delivery-semantics/) |
| 5-3 資料整合與拆開資料庫 | 第 13 章 | [Saga 與 Outbox](/post/systemdesign/saga-outbox/)、[Cache 深入](/post/systemdesign/caching/) |

## 精華

物流平台上線第一天的系統很單純：一台雲端託管的 PostgreSQL 當主資料庫，一台 Redis 放查件快取，營運報表直接查主資料庫。跟著一筆「已送達」的掃描走一遍，就能看到這一篇的幾組取捨。

```diagram
title: 一筆「已送達」掃描的去向
row: DRV 司機 App | API 配送 API | DB PostgreSQL
row: CUS 收件人 | C Redis 快取 | RPT 營運報表
step: 寫進記錄系統
  下午 3:12，司機在收件人門口掃描包裹、按下「已送達」。配送 API 在同一個交易裡更新包裹狀態、新增一筆掃描事件。從這一刻起，PostgreSQL 裡的這兩列就是「這件包裹已送達」的唯一依據。
DRV -> API: 掃描「已送達」
API -> DB: 寫入包裹與掃描 [ok]
step: 衍生出查件快取
  寫入成功後，API 順手更新 Redis 裡的查件結果。收件人打開查件頁時讀的是快取，不碰主資料庫。快取的內容全部算得出來：刪掉它，從 PostgreSQL 重新算一次就回來了。
API -> C: 更新查件結果
CUS -> API: 查件
note C: 衍生資料
step: 衍生出報表
  每天早上，營運報表彙總前一天各站點的送達率。第一年它直接查主資料庫，量小時沒有人在意；下一篇會看到它在月初變成事故。
RPT -> DB: 彙總昨天的掃描
step: 衍生資料可以錯，記錄系統不行
  有一天 Redis 更新失敗，查件頁顯示「配送中」，客服在後台看到的卻是「已送達」。這不是資料遺失：快取是衍生的，以主資料庫為準重算就好。反過來，如果是主資料庫那筆寫入遺失了，就沒有任何地方可以補回來。
note C: 還是「配送中」 [danger]
API -> DB: 以這裡為準 [ok]
```

- **記錄系統與衍生資料**：事實第一次寫下的地方是記錄系統（system of record）；快取、搜尋索引、報表、推薦都是從它算出來的衍生資料。衍生資料壞了可以重算，記錄系統壞了就沒有地方可以補，兩邊的設計標準不同
- **交易型與分析型**：一邊是大量小讀寫、看延遲，一邊是少量大掃描、看吞吐。放在同一台機器上，後者會拖垮前者
- **雲端與自建、單機與分散式都是取捨，不是升級路線**：分散式換到容錯與擴展，付出部分失效與除錯的成本。單機撐得住的時候，單機通常比較好
- **非功能需求要能量化**：效能用分位數描述，可靠性是「出故障時仍能運作」，擴展性要先描述負載，可維護性看維運、簡單與可演化

## 重點

### 交易型與分析型

兩種工作的差別不在於用不用 SQL，而在存取模式：

| 面向 | 交易型（OLTP） | 分析型（OLAP） |
|---|---|---|
| 典型讀取 | 依 key 查少數幾列 | 掃描大量的列，只取少數欄位做彙總 |
| 典型寫入 | 使用者操作產生的單筆寫入 | 批次匯入或事件串流 |
| 誰在用 | 終端使用者，透過應用程式 | 分析師、報表、模型訓練 |
| 資料代表 | 目前的狀態 | 一段時間的歷史 |
| 規模 | GB 到 TB | TB 到 PB |
| 看重 | 每個請求的延遲 | 整體吞吐 |

要分開的理由有兩個。一是資源：掃過整個月資料的查詢，會占滿交易型查詢也需要的磁碟與 CPU（下一篇的事故）。二是格式：交易型適合一列一列存，分析型適合一欄一欄存（列式儲存，下一篇）。

分析資料的去處演變過幾次。**資料倉儲**用 ETL 把各系統的資料整理成固定的 schema；**資料湖**直接把原始檔案（多半是 Parquet）放在物件儲存，誰要用誰自己解讀；**lakehouse** 在資料湖上加一層表格格式（Apache Iceberg、Delta Lake），補回交易與 schema 管理。也有同時處理兩種工作的 HTAP 資料庫，它縮短了「交易發生到可以分析」的時間，但只涵蓋自己這一個系統；要整合多個來源的資料，仍然需要倉儲。

### 記錄系統與衍生資料

- **記錄系統**：資料第一次被寫下的地方，有衝突時以它為準，通常正規化，每個事實只存一份
- **衍生資料**：從其他資料轉換或計算出來的結果，例如快取、搜尋索引、materialized view、報表、機器學習特徵。它是刻意的冗餘，用來讓某種讀取變快
- **判斷方式**：刪掉它，能不能從別處算回來？能，就是衍生資料
- **角色看用法，不看產品**：Redis 拿來當查件快取是衍生資料，拿來存使用者的購物車就是記錄系統

這個區分會一路用到 Part 5：衍生資料怎麼從記錄系統同步出去，同步失敗時怎麼重建。

### 雲端與自建

| 面向 | 雲端託管服務 | 自建 |
|---|---|---|
| 起步 | 幾分鐘就有一個資料庫 | 要準備機器、備份與監控 |
| 成本 | 依用量計費，負載起伏大時划算 | 前期投入大，負載穩定時比較可預測 |
| 控制權 | 看不到內部，出事時能做的有限 | 可以一路除錯到原始碼 |
| 維運 | 備份、升級、故障轉移由供應商處理 | 全部自己來 |
| 綁定 | 換供應商的成本高 | 自己決定 |

雲端原生的資料庫還有一個架構上的差別：**儲存與運算分離**。Amazon Aurora 把資料庫的儲存層換成跨可用區複製的分散式儲存，資料庫節點只把 redo log 送下去；Snowflake 把資料放在物件儲存上，運算叢集可以獨立增減。好處是運算可以彈性伸縮、多個租戶共用儲存；代價是原本讀寫本機磁碟的 I/O 變成網路請求。

維運的工作也跟著變：容量規劃有一大部分變成成本最佳化，因為資源隨時買得到，問題變成值不值得。

### 單機與分散式

選擇分散式的理由通常是這幾個：

- **容錯**：一台機器壞了，服務還能繼續
- **擴展**：資料量或流量超過一台機器的上限
- **延遲**：把資料放在靠近使用者的地區
- **法規**：資料必須存放在特定國家或地區

代價是：網路會延遲、會中斷，而且你分不出對方是慢還是死了（Part 4）；一個操作可能在某些節點成功、在某些節點失敗；除錯時要跨好幾台機器拼湊時間線。

單機的能力常被低估。McSherry 等人在 2015 年檢視了幾個在頂尖會議發表的資料平行系統，發現其中一些在報告的所有設定下，都比不過一個單執行緒的實作。這不代表分散式沒有用，而是提醒：分散式換到的東西，必須值得它的成本。

微服務與 serverless 也屬於這一題。每個服務擁有自己的資料庫，等於主動把系統變成分散式，跨服務的一致性要另外處理（3-2 與 Part 5）。

### 描述效能

- **回應時間**是使用者感受到的總時間：服務處理的時間，加上排隊與網路。排隊常是尾端延遲的主因
- **用分位數，不用平均**：p50 代表一般情況，p99 代表最慢那 1% 的使用者。平均值會被少數極端值拉動，也看不出有多少人受影響
- **尾端會放大**：一個請求要等多個下游全部回來時，任何一個慢，整個請求就慢。Dean 與 Barroso 舉的例子是：每台伺服器只有 1% 的請求超過 1 秒，但一個請求要等 100 台時，約 63% 的請求會超過 1 秒（1 − 0.99¹⁰⁰）
- **SLO** 把這些寫成目標，例如「查件 API 的 p99 小於 300 毫秒」

分位數與 Little's Law 的完整說明見 System Design 的 [Latency 與 p99](/post/systemdesign/latency-throughput/)。

過載還有一種特別難纏的狀態：**亞穩態失效**（metastable failure）。觸發的事件（流量尖峰、短暫的網路問題）已經消失，系統卻停在低吞吐的狀態出不來，通常是重試這類回饋迴圈在撐著：請求逾時，用戶端重試，負載更高，逾時更多。對策是讓回饋迴圈斷掉：指數退避加隨機抖動、限制重試的總量、主動丟棄超出能力的請求，細節見 [Timeout 與 Retry](/post/systemdesign/timeout-retry-backoff/)。

### 可靠性

- **故障（fault）與失效（failure）**：故障是某個元件出問題，失效是整個系統停止提供服務。可靠性的目標是不讓故障變成失效，而不是讓故障不發生
- **硬體故障多半互相獨立**：一顆硬碟壞掉，通常不會讓另一顆也壞，所以靠冗餘（RAID、多台機器、多個可用區）就能應付
- **軟體故障常常是相關的**：同一個 bug 會在每一台機器上同時觸發，冗餘救不了。對策是隔離（逐步部署、把使用者分成互不影響的 cell）、監控與快速回滾
- **人是最大的故障來源之一**：Oppenheimer 等人分析三個大型網路服務的故障紀錄，其中兩個服務最大的單一故障原因是操作人員的錯誤。對策不是叫人小心，而是讓錯誤容易發現、容易回滾：漸進式部署、設定變更也走審核、清楚的監控
- **刻意注入故障**（chaos engineering）可以驗證容錯機制真的有效，而不是只在設計文件裡有效

### 擴展性

擴展性不是一個系統「有」或「沒有」的屬性，而是一個問題：**負載變成現在的 N 倍時，怎麼維持效能？** 回答之前要先描述負載：每秒寫入幾筆、讀寫比例、一個請求扇出到多少下游、資料量多大、資料多快過期。

| 架構 | 做法 | 限制 |
|---|---|---|
| 共享記憶體 | 換更大的機器（垂直擴展） | 成本非線性成長，有上限，而且仍是一台 |
| 共享磁碟 | 多台機器存取同一份儲存 | 鎖與快取一致性的協調成本 |
| 無共享 | 每台機器有自己的 CPU、記憶體與磁碟（水平擴展） | 資料要分散，跨節點的操作變複雜 |

雲端原生資料庫的儲存與運算分離，可以看成共享磁碟的新版本：被共享的儲存層本身就是一個分散式系統。

### 可維護性

系統的成本大多花在上線之後，三個面向：

- **可維運**：容易監控、容易自動化、行為可預測，出事時有手冊可以照著做
- **簡單**：去掉意外的複雜度，也就是由實作方式帶來、而不是問題本身就有的複雜度；用好的抽象把細節藏起來
- **可演化**：需求改變時改得動。資料比程式活得久，所以 schema 與編碼格式的演化（1-3）是其中最難的部分

## 架構

上線前，平台組（後端六個人，沒有專職 DBA）先把負載寫成數字：

```text
規模（第一年）：40 個站點、1,200 名司機、每天 15 萬件包裹
掃描事件：15 萬件 × 平均 8 次掃描 = 每天 120 萬筆
司機位置：1,200 人 × 每 10 秒 1 筆 × 配送 10 小時 = 每天 432 萬筆
寫入集中在配送的 10 小時：552 萬筆 ÷ 36,000 秒 ≈ 每秒 150 筆，尖峰抓 3 倍約 460 筆
資料量：每筆約 200 bytes，加上索引約 2 到 3 倍，每天 2 到 3 GB
查件：每天約 50 萬次，p99 目標 300 毫秒
```

再依這些數字做決定：

| 決定 | 選擇 | 理由 |
|---|---|---|
| 雲端或自建 | 雲端託管的 PostgreSQL | 六個人沒有 DBA，備份與故障轉移交給供應商 |
| 單機或分散式 | 一個主資料庫，加一台不同可用區的備援 | 尖峰每秒幾百筆寫入，一台撐得住；備援換到的是容錯，不是擴展 |
| 記錄系統 | 包裹、掃描事件、司機位置都在 PostgreSQL | 只有一個地方說了算 |
| 衍生資料 | 查件結果放 Redis | 查件量大、讀多寫少；壞了可以重算 |
| 分析 | 報表直接查主資料庫 | 第一年資料量小，先不多養一套系統 |

最後一列是刻意欠下的債。他們知道交易型與分析型放在一起遲早會出事，只是不知道是什麼時候。

## 複查情境

先自己想原因，再展開答案。

### 1. 平均很快，客服卻接到抱怨（物流）

查件 API 的平均回應時間是 80 毫秒，看板上一片綠。客服卻說每天都有人反映查件頁「一直轉圈」。查件頁背後同時呼叫五個內部服務：包裹、掃描紀錄、司機位置、預計送達時間、簽收照片，全部回來才顯示。

<details>
<summary>參考答案</summary>

平均值看不到尾端，而扇出會把尾端放大。假設五個服務各有 1% 的請求超過 1 秒，整頁超過 1 秒的比例約 1 − 0.99⁵ ≈ 4.9%，每天 50 萬次查件就有兩萬多次在轉圈。

要看的是整頁的 p99，以及每個下游各自的 p99。改善方向：替每個下游設逾時並允許降級（簽收照片晚點載入），或對慢的下游送出備援請求（hedged request），取先回來的結果。

</details>

### 2. 把搜尋索引當成主資料（物流）

客服後台的包裹搜尋放在 Elasticsearch，比 PostgreSQL 好用很多。有人提議：收件地址更正時，直接改 Elasticsearch 就好，反正客服只看那邊。

<details>
<summary>參考答案</summary>

這會讓同一個事實有兩個記錄系統。PostgreSQL 裡還是舊地址，司機 App 讀的也是 PostgreSQL；哪天要重建搜尋索引，所有直接在 Elasticsearch 上做的更正都會消失。

規則是寫入只進記錄系統，衍生系統從記錄系統同步過去（Part 5 的 CDC）。判斷一個系統是不是衍生資料，就問刪掉它能不能重建。

</details>

### 3. 「上雲就不用管可用性了」（電子錢包）

錢包團隊把資料庫放在雲端託管服務上，只開在一個可用區，理由是「供應商有 SLA」。

<details>
<summary>參考答案</summary>

SLA 是供應商沒做到時的補償條款，不是服務一直可用的保證。只開在一個可用區的託管資料庫，在那個可用區出事時一樣會停。

可用性還會相乘：付款要經過 API、資料庫、金流閘道三層，假設各是 99.9%，串起來約 99.7%，一個月可能停兩個多小時。託管服務替你處理的是備份與故障轉移的實作；要不要開多可用區、能接受停多久，仍然是你的決定。

</details>

### 4. 雨停了，系統還是起不來（共享機車）

週五晚上下大雨，大家同時打開 App 找車，API 變慢。App 的設定是 3 秒逾時、立刻重試三次。半小時後雨停了，流量回到平常的水準，API 卻還是全滿，成功率不到兩成。

<details>
<summary>參考答案</summary>

這是亞穩態失效：觸發的原因（尖峰流量）已經消失，重試把系統留在過載狀態。每個逾時的請求會變成四個請求，伺服器忙著處理早就被用戶端放棄的請求，真正完成的工作很少。

先讓系統恢復：在入口丟棄超出能力的請求，暫時關掉重試或清空佇列。再修正回饋迴圈：指數退避加隨機抖動、限制重試的總量（retry budget）、伺服器依佇列長度主動拒絕。

</details>

### 5. 「先上分散式資料庫，以後就不用重寫」（電子錢包）

錢包團隊預估第一年每秒最多 50 筆交易，但有人主張直接用分散式 SQL 資料庫，免得以後重寫。

<details>
<summary>參考答案</summary>

先問分散式要換到什麼。每秒 50 筆遠低於單機的能力，所以不是為了擴展；如果是為了容錯，單機加上同步備援就能做到「已確認的交易不遺失」。分散式 SQL 的每次寫入都要跨節點達成共識，延遲比單機高，維運與除錯也更複雜。

值得用分散式的條件是：寫入量超過單機、需要多個地區同時寫入，或要求整個地區故障時也不遺失資料。在那之前，比較值得投資的是可演化性：資料存取集中在一層、schema 變更有固定的流程，日後要分片或換資料庫時才改得動。

</details>

## 設計：電子錢包的第一版資料架構

條件（虛構）：

- 50 萬名會員，每天 30 萬筆付款與轉帳，午餐與晚餐時段的尖峰約每秒 50 筆
- 每一筆都不能多扣或少記，交易紀錄要保留至少 7 年供稽核
- 團隊 8 個人，沒有專職 DBA
- 營運要看每日對帳與商家報表
- 假設監理要求資料存放在國內

題目：

1. 把非功能需求寫成可以驗證的數字
2. 決定雲端或自建、單機或分散式
3. 列出記錄系統與衍生資料

<details>
<summary>參考解</summary>

**非功能需求**

| 需求 | 目標 |
|---|---|
| 效能 | 付款 API 的 p99 小於 500 毫秒（不含外部金流） |
| 可用性 | 每月 99.95%，約可停機 22 分鐘 |
| 資料遺失 | 已回覆成功的交易不可遺失（RPO = 0） |
| 復原時間 | 主資料庫故障後 5 分鐘內恢復寫入 |
| 負載 | 尖峰每秒 50 筆寫入、讀寫比約 5 比 1，預估每年成長 3 倍 |

**部署**：國內地區的雲端託管 PostgreSQL，一個主資料庫加一台不同可用區的**同步**備援。同步複製讓已確認的交易至少存在兩個可用區，代價是每次提交多一趟跨可用區的往返。不用分散式：負載離單機上限很遠，分散式換不到東西。

**記錄系統與衍生資料**

- 記錄系統：會員、帳戶、交易分錄（只追加，不修改）
- 餘額：可以從分錄加總出來，但扣款時要即時檢查，所以和分錄在同一個交易裡更新，跟分錄一起屬於記錄系統
- 衍生資料：對帳報表、商家報表、風控特徵，送到獨立的分析型儲存，不在主資料庫上跑

**條件改變時**

- 交易量成長到單機寫不下：依會員分片（2-2），跨分片的轉帳變成分散式交易（3-2）
- 要在多個國家營運、各地都要低延遲寫入：多地區部署，這時分散式 SQL 或依地區分片才值得
- 報表變重、開始影響付款延遲：分析型儲存與列式格式（1-1）

</details>

物流平台照前面的規劃上線了。半年後的一個月初早上，營運跑起上個月的站點準時率報表，查件的 p99 從 120 毫秒跳到 2.5 秒。下一篇從這裡開始：[儲存與檢索](/post/ddia/storage-retrieval/)。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 1、2 章（延伸閱讀；社群中譯：[第 1 章](https://ddia.vonng.com/ch1/)、[第 2 章](https://ddia.vonng.com/ch2/)）
- Jeffrey Dean、Luiz André Barroso，[The Tail at Scale](https://research.google/pubs/the-tail-at-scale/)，Communications of the ACM，2013
- Frank McSherry、Michael Isard、Derek G. Murray，[Scalability! But at what COST?](https://www.usenix.org/conference/hotos15/workshop-program/presentation/mcsherry)，HotOS 2015
- David Oppenheimer、Archana Ganapathi、David A. Patterson，[Why do Internet services fail, and what can be done about it?](https://www.usenix.org/conference/usits-03/why-do-internet-services-fail-and-what-can-be-done-about-it)，USITS 2003
- Nathan Bronson 等，[Metastable Failures in Distributed Systems](https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf)，HotOS 2021
- Alexandre Verbitski 等，[Amazon Aurora: Design Considerations for High Throughput Cloud-Native Relational Databases](https://www.amazon.science/publications/amazon-aurora-design-considerations-for-high-throughput-cloud-native-relational-databases)，SIGMOD 2017
- Midhul Vuppalapati 等，[Building An Elastic Query Engine on Disaggregated Storage](https://www.usenix.org/conference/nsdi20/presentation/vuppalapati)，NSDI 2020
- Michael Armbrust 等，[Lakehouse: A New Generation of Open Platforms that Unify Data Warehousing and Advanced Analytics](https://www.cidrdb.org/cidr2021/papers/cidr2021_paper17.pdf)，CIDR 2021
