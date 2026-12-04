---
title: "串流處理與 CDC：基於日誌的訊息代理、變更資料擷取、事件與狀態、時間視窗、串流 join 與容錯"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 5-2：從轉運中心斷網、補送的掃描讓滯留告警誤發三千則說起，說明基於日誌的訊息代理、CDC 與雙寫、事件與狀態、事件時間與 watermark、視窗與串流 join，以及 exactly-once 的真正範圍"
categories: ["DDIA"]
tags: ["DDIA", "Stream Processing", "CDC", "Kafka", "Event Time"]
---

> **DDIA 系列** Part 5-2｜上一篇：[批次處理](/post/ddia/batch-processing/)｜下一篇：[資料整合與拆開資料庫](/post/ddia/data-integration-unbundling/)｜[系列地圖](/post/ddia/data-system-tradeoffs/#系列地圖)
>
> 建議先讀：[2-1 複製](/post/ddia/replication/)（複製日誌）、[4-1 不可靠的網路與時鐘](/post/ddia/unreliable-networks-clocks/)。佇列與 Kafka 的 Java 實作見 System Design 系列的 [Message Queue](/post/systemdesign/message-queue/) 與 [Pub/Sub 與投遞語意](/post/systemdesign/pubsub-delivery-semantics/)。

## 精華

第四年，物流平台把搜尋同步、ClickHouse 與查件快取的更新，都改成讀主資料庫的變更：Debezium 從 WAL 讀出每一筆變更送進 Kafka，各個系統自己消費。第一個建在這條管線上的新功能是**滯留告警**：包裹在轉運中心到站後 6 小時內沒有離站，就通知商家。

```diagram
title: 台中轉運中心斷網的那個上午
actors: HUB 台中掃描器 | K CDC 與 Kafka | AL 滯留告警 | M 商家
HUB -> K: 到站掃描
  清晨 5 點到 6 點，一批包裹在台中轉運中心到站。到站掃描寫進主資料庫，CDC 把這筆變更送進 Kafka，滯留告警開始為每件包裹計時。
pause HUB: 對外網路中斷 [danger]
  10:30 轉運中心的對外網路中斷。掃描器照常掃描，把掃描存在本機（2-1 的決定），等網路恢復再補送。這段時間有 3,000 件包裹已經離站上車。
note AL: 以收到的時間計時 [danger]
  作業以收到事件的時間計時：05:00 到站的包裹，到了 11:00 還沒收到離站事件，就判定滯留。它分不出「沒有離站」和「離站的消息還沒到」。
AL -> M: 3,000 則滯留告警 [danger]
  11:00 到 12:00 之間，商家收到 3,000 則「包裹滯留台中」的通知。客服電話響了一整個下午，其實這些包裹早就上了車。
HUB -> K: 補送一小時的掃描
  網路恢復，掃描器補送。離站事件帶著 10:40 的掃描時間，在 12:05 才進到 Kafka。
note AL: 依掃描時間與進度判斷 [ok]
  修正：以掃描發生的時間為準；作業追蹤每個轉運中心的掃描進度，某個中心的掃描停止進來時，暫停對它的判斷，不把沉默當成滯留；告警送出後收到遲到的離站事件，自動送出更正。
```

這一篇的精華：

- **基於日誌的訊息代理把訊息當成可以重讀的日誌**：分區內有序、消費者自己記位置、可以倒回重播；傳統佇列則是送達確認後就刪除
- **資料庫的變更本身就是一條串流**：CDC 讀出 WAL，讓搜尋、快取、倉儲依提交順序跟上，取代容易出錯的雙寫
- **狀態是事件累積的結果**：保留不可變的事件，就能從同一份日誌推導出好幾種視圖，也能從頭重建
- **串流處理最難的是時間**：事件發生的時間和處理的時間不同，事件還會遲到；你永遠不能確定某個時間點以前的事件都到齊了
- **exactly-once 指的是效果只發生一次**：靠原子提交或冪等做到；對外的副作用（寄信、呼叫 API）要自己處理重複

## 重點

### 兩種訊息代理

| | 傳統佇列 | 基於日誌 |
|---|---|---|
| 例子 | RabbitMQ、JMS 的實作 | Kafka、Amazon Kinesis |
| 訊息處理完之後 | 確認後刪除 | 留在日誌裡，直到超過保留期限 |
| 多個消費者 | 一則訊息給其中一個（分攤工作） | 消費群組內，一個分區只給一個消費者；不同的群組各自讀到全部 |
| 順序 | 重送時會亂 | 同一個分區內有序 |
| 重新處理 | 做不到，訊息已經刪了 | 把位置倒回去就能重播 |
| 適合 | 每則訊息處理成本高、順序不重要的工作分派 | 順序重要、要多方消費、要能重播 |

基於日誌的代理，**消費者的位置（offset）就是一個數字**，和 2-1 複製日誌的位置是同一個概念。消費者處理完一批才提交 offset，重啟後從上次提交的位置繼續，所以已處理但還沒提交的訊息會再處理一次：消費者要冪等。

**消費者跟不上時**，它只是落後，不影響其他消費者，也不會壓垮代理。日誌依保留期限或大小刪除舊的段落，較舊的資料可以移到物件儲存（分層儲存）。要監控的是每個消費群組落後多少（consumer lag）：落後超過保留期限，就會有訊息還沒讀就被刪掉。

**重播**是基於日誌的代理最有價值的性質：讀取不會改變日誌，所以可以用修好的程式從某個位置重新處理，就像重跑批次（5-1）。

### 讓其他系統跟上資料庫

搜尋索引、快取、倉儲，都是資料庫的衍生資料。最直覺的同步方式是**雙寫**：應用程式寫完資料庫，再寫搜尋索引。它有兩個問題：

- **順序**：兩個請求同時更新同一筆資料，資料庫裡 B 在 A 之後，搜尋索引裡可能 A 在 B 之後。結果兩邊永遠不一致，而且沒有任何錯誤
- **部分失敗**：資料庫寫成功、搜尋索引寫失敗（3-2 的雙寫問題）

**變更資料擷取（CDC）**：把資料庫的寫入日誌（PostgreSQL 的 WAL、MySQL 的 binlog）當成一條串流，依提交順序送出每一筆變更。資料庫是唯一的寫入點，其他系統都只是這份日誌的消費者。這其實就是單主複製（2-1），只是追隨者換成了搜尋索引、快取與倉儲。

- **實作**：Debezium 讀 PostgreSQL 的邏輯解碼（透過複製槽）或 MySQL 的 binlog，把變更送進 Kafka。它是非同步的，衍生系統一定會落後一點
- **初始快照**：新加入的系統要先拿到完整的資料，再從快照對應的位置接著讀變更。Debezium 第一次連上資料庫時會先做一致的快照；它的增量快照則能和串流變更同時進行，分批補上
- **日誌壓實**（log compaction）：每個 key 只保留最新的值；值為 null 的紀錄（tombstone）代表刪除，過一段時間（Kafka 預設 1 天）也會被清掉。壓實後的 topic 就是一份完整的資料，新的衍生系統可以從頭讀起，不必再對資料庫做快照
- **代價**：複製槽會讓資料庫保留消費者還沒讀走的 WAL。PostgreSQL 的 `max_slot_wal_keep_size` 預設 -1，也就是沒有上限（複查情境 2）

**CDC 和事件溯源**都把變更記成日誌，但層次不同：

| | CDC | 事件溯源 |
|---|---|---|
| 事件描述 | 「這一列變成這樣」 | 「發生了什麼事」（包裹已送達） |
| 結構跟著 | 資料表 | 業務的語意 |
| 應用程式 | 照常讀寫資料表，不知道有 CDC | 只寫事件，狀態從事件推導 |

把資料表的變更直接公開給其他團隊，資料表就變成了公開的 API，改個欄位都會影響下游。常見的折衷是：內部的衍生系統直接讀資料表的 CDC；對外的事件寫進 outbox 表，用明確的 schema 定義（1-3），再由 CDC 送出。Debezium 有一個專門處理 outbox 表的轉換器（Outbox Event Router）。

### 狀態與不可變的事件

狀態是事件累積的結果；反過來，變更日誌是狀態的變化量。1-2 決定「掃描事件是記錄系統，包裹的狀態欄是投影」，就是這個想法。

保留不可變的事件有幾個好處：

- **稽核**：知道資料怎麼變成現在這樣。錯了就追加一筆更正的事件，而不是改寫，就像會計的分錄
- **一份日誌，多種視圖**：搜尋、報表、快取各自從同一份日誌推導，各自用最適合的格式（CQRS）
- **改視圖不必搬資料**：要換一種新的視圖，就從頭重播建立，和舊的並存一段時間，再切換過去

要注意的地方：

- **視圖是非同步更新的**：寫完立刻讀視圖，可能還讀不到（2-1 的讀己之寫）。同一個實體的事件放在同一個分區，依序處理，至少保證它自己的順序
- **有些資料必須能刪掉**：個資法要求刪除時，不可變的日誌是個問題。做法包括：每位使用者一把金鑰加密，刪除時銷毀金鑰（crypto-shredding）；壓實的 topic 寫入 tombstone；限制保留期限

### 串流處理能做什麼

- **複雜事件處理**：找出事件的模式，例如「到站之後 6 小時內沒有離站」
- **串流分析**：每分鐘的速率、滾動平均、百分位
- **維護具體化視圖**：每收到一筆變更就增量更新結果，而不是像 PostgreSQL 的 `REFRESH MATERIALIZED VIEW` 整個重算。Kafka Streams、Flink，以及 Materialize、RisingWave 這類用 SQL 定義的串流資料庫都做這件事
- **在串流上搜尋**：先把查詢存起來，事件進來時逐一比對（Elasticsearch 的 percolate 查詢）

### 時間

**事件時間與處理時間**：事件發生的時間，和串流處理收到它的時間，可能差很多：網路中斷、消費者重啟、積壓。依處理時間計算會出錯：

- 消費者停了 20 分鐘再一口氣追上，每分鐘的數字會出現假的尖峰
- 重播歷史資料時，所有事件的處理時間都是現在，結果和第一次不同

**遲到的事件**：在事件時間上，你永遠無法確定某個時間點以前的事件已經到齊。**watermark** 是一個宣告：「我認為不會再有時間早於 t 的事件了」。過了 watermark 才到的事件有兩種處理：

- 丟掉，但要計數與監控，數量變多代表 watermark 估得太樂觀
- 發出更正，下游要能處理同一個結果的新版本

watermark 要依來源分別追蹤：開頭的轉運中心斷網時，其他中心的事件照常進來，如果只看整體的進度，就會誤以為台中的事件也到齊了。

**誰的時鐘**：事件時間通常來自裝置，而裝置的時鐘不可信（4-1）。可以記三個時間：事件在裝置上發生的時間、裝置送出的時間、伺服器收到的時間。後兩者的差距大致是裝置時鐘的偏差（忽略網路延遲），拿來修正第一個。

**視窗的種類**：

| 視窗 | 定義 | 例子 |
|---|---|---|
| 滾動 | 固定長度，不重疊 | 每分鐘的掃描數 |
| 跳躍 | 固定長度，互相重疊 | 每分鐘更新一次的「最近 5 分鐘」 |
| 滑動 | 任兩個事件的時間差在某個範圍內 | 同一張卡 10 分鐘內的所有交易 |
| session | 沒有固定長度，閒置一段時間就結束 | 一位使用者一次連續的操作 |

### 串流 join

| 種類 | 做什麼 | 例子 |
|---|---|---|
| 串流與串流 | 在一個時間範圍內配對兩條串流的事件，要保存視窗內的狀態 | 到站事件配對離站事件 |
| 串流與表 | 替事件補上資訊；表的本地副本由 CDC 保持更新 | 掃描事件補上包裹的商家與服務等級 |
| 表與表 | 兩邊都是變更串流，輸出是 join 結果的具體化視圖 | 包裹與商家設定的組合視圖 |

**join 和時間有關**：表會變。一筆事件該 join 的是「事件發生當時」的那一版資料，例如費率在月中調整，月初的交易應該用舊費率。串流即時處理時，這通常自然成立；但重播時，表已經是最新的版本，結果就不同了。需要可重現時，維度資料要保留版本與生效時間，依事件時間 join。

### 容錯

批次作業可以等整個作業完成才提交輸出，串流沒有「完成」的時候。兩種做法：

- **微批次**：把串流切成一秒左右的小批次，每一批像一個小的批次作業（Spark Structured Streaming）
- **checkpoint**：定期對所有運算子的狀態與輸入位置做一致的快照，故障後從快照恢復（Flink）

恢復之後，快照之後的事件會重新處理一次。對 Kafka 內部的狀態沒有問題，但對外的副作用（寄簡訊、寫外部資料庫）會再發生一次。所以 **exactly-once 真正的意思是效果只發生一次**，做法有兩種：

- **原子提交**：輸出、狀態更新與輸入位置一起提交。Kafka 的交易（Kafka Streams 的 `exactly_once_v2`）在 Kafka 內部做到這一點
- **冪等**：寫到外部系統時帶上唯一的 key（事件 ID、或分區加 offset），重複寫入不會有影響

**本機狀態的重建**：串流作業的狀態（視窗內的事件、表的本地副本）放在本機，機器故障後要能恢復：Kafka Streams 把每個狀態存放區的變更寫進一個壓實的 changelog topic，從它重建；Flink 從遠端的 checkpoint 恢復。

## 架構

### 真實系統

| 類別 | 系統 | 值得知道的細節 |
|---|---|---|
| 傳統佇列 | RabbitMQ | 確認後刪除；適合工作分派 |
| 基於日誌 | Kafka | 分區內有序；消費群組；保留期限與壓實；tombstone 預設保留 1 天 |
| CDC | Debezium | PostgreSQL 邏輯解碼、MySQL binlog；第一次連線先做一致快照；有 outbox 專用的轉換器 |
| 串流處理 | Flink | 事件時間與 watermark；滾動、滑動、session 視窗；checkpoint |
| 串流處理 | Kafka Streams | 狀態由壓實的 changelog topic 備份；`exactly_once_v2` |
| 增量視圖 | Materialize、RisingWave | 用 SQL 定義，增量維護 |
| 串流搜尋 | Elasticsearch percolate | 先存查詢，再比對文件 |

### 物流平台的決定

| 問題 | 決定 |
|---|---|
| 衍生系統的同步 | 搜尋、ClickHouse、查件快取的失效都改讀 CDC：每組資料庫（2-2 的 4 組）一個 Debezium connector，以包裹 ID 為 key 送進 Kafka；應用程式不再雙寫 |
| 對外事件 | 保留 outbox 表與 `schema_version`（1-3）；改由 Debezium 讀 WAL 送出，取代 4-2 的輪詢 |
| 複製槽 | 監控每個複製槽保留的 WAL 大小，超過 20 GB 告警；設定 `max_slot_wal_keep_size` 保護主資料庫，超過時寧可讓 CDC 重做快照 |
| 滯留告警 | Flink 作業，以掃描時間為準，用送出與收到的時間修正掃描器的時鐘偏差；watermark 依轉運中心分開追蹤，某個中心沉默超過 5 分鐘就暫停對它的判斷 |
| 告警的通知 | 以（包裹, 到站事件 ID）為冪等鍵送給通知服務；作業恢復後重送不會重複通知；遲到的離站事件觸發更正 |
| 補上包裹資訊 | 作業以 CDC 維護一份包裹資料的本地狀態，掃描事件和它 join（串流與表） |
| 新的衍生系統 | 從壓實的包裹 topic 從頭讀起建立，不再對正式資料庫做全量查詢 |

同一件包裹的變更只會出現在它所在的那組資料庫，也就只會經過同一個 connector、同一個 Kafka 分區，所以每件包裹的順序有保證；跨包裹的順序沒有保證，也不需要。

## 複查情境

### 1. 搜尋到的是舊暱稱（電子錢包）

會員服務更新暱稱時，先寫資料庫，再呼叫搜尋服務更新索引。有位會員在一秒內改了兩次暱稱，資料庫是第二次的值，客服搜尋到的卻一直是第一次的值。

<details>
<summary>參考答案</summary>

雙寫的競爭：兩個請求依序寫進資料庫，但寫搜尋索引時，第二個請求先到、第一個後到，舊值蓋掉了新值。之後沒有新的更新，兩邊就永遠不一致。

修法：應用程式只寫資料庫，搜尋索引改由 CDC 依提交順序更新，同一位會員的變更以會員 ID 為 key，落在同一個分區、依序套用；或寫入索引時帶上資料庫的版本（例如 LSN），索引只接受比現有版本新的寫入。

</details>

### 2. 週一早上的硬碟告警（物流）

週末 Kafka Connect 叢集升級失敗，Debezium 停了兩天，沒有人發現。週一早上，主資料庫的硬碟用量到了 95%。

<details>
<summary>參考答案</summary>

邏輯複製槽會讓資料庫保留消費者還沒確認的 WAL。消費者停了兩天，這兩天所有的 WAL 都留在主資料庫的硬碟上，而 `max_slot_wal_keep_size` 預設沒有上限。

處理：先恢復 Debezium 讓它追上；如果來不及，刪除複製槽保住主資料庫，之後重做快照。預防：監控每個複製槽保留的 WAL 大小與 CDC 的落後；設定 `max_slot_wal_keep_size`，讓失控的複製槽失效，而不是拖垮主資料庫；不再使用的複製槽要刪除。

</details>

### 3. 消費者恢復後的需求尖峰（共享機車）

動態定價依「每分鐘的騎乘開始數」調整。某天消費者部署失敗停了 20 分鐘，恢復後一口氣處理積壓的事件，系統以為需求暴增，把價格調高了兩倍。

<details>
<summary>參考答案</summary>

統計用的是處理時間：20 分鐘的事件在 1 分鐘內被處理，全部算進同一分鐘。

修法：依事件時間（騎乘開始的時間）分視窗，積壓的事件會落回它們原本的那 20 個一分鐘裡；定價邏輯還要知道資料不完整：watermark 落後時，不依最近的視窗調價。

</details>

### 4. 重算出來的回饋不一樣（電子錢包）

上個月的消費回饋算錯了，工程師修好程式後，把上個月的交易事件重播一次。結果有一批商家的回饋和原本差很多，而且不是這次修的那個錯。

<details>
<summary>參考答案</summary>

回饋由交易事件 join 商家的回饋率表計算。即時處理時，join 到的是當時的回饋率；重播時，回饋率表已經是最新的版本，月中調整過回饋率的商家，整個月都用新的回饋率算了一次。

修法：回饋率表保留每一版與生效時間，依交易的事件時間 join 對應的那一版；重播時就能重現當時的結果。

</details>

### 5. 刪不掉的軌跡（共享機車）

一位會員依個資法要求刪除自己的騎乘軌跡。資料庫裡的已經刪了，但 Kafka 的軌跡 topic 保留 90 天，物件儲存裡還有兩年的 Parquet 封存。

<details>
<summary>參考答案</summary>

不可變的日誌與封存，本來就不是設計來刪除單筆資料的。

做法：個人可識別的欄位以每位會員一把的金鑰加密，金鑰存在可刪除的金鑰服務裡，刪除時銷毀金鑰，所有副本裡的這部分資料都無法再解讀；以會員 ID 為 key 的壓實 topic 寫入 tombstone；縮短原始軌跡的保留期限，分析用的資料先去識別化再封存。

</details>

### 6. exactly-once 卻收到兩封簡訊（物流）

送達通知由 Kafka Streams 處理，設定了 `exactly_once_v2`，處理器裡呼叫簡訊服務的 HTTP API。某次重新平衡之後，有些收件人收到兩封簡訊。

<details>
<summary>參考答案</summary>

Kafka Streams 的 exactly-once 保證的是 Kafka 內部「讀取、處理、寫回 Kafka」的原子性。HTTP 呼叫不在這個交易裡：交易中止、重新處理時，簡訊已經送出去了，再處理一次就再送一次。

修法：處理器只把「要送的簡訊」寫進一個 Kafka topic（在交易裡）；另一個消費者讀這個 topic 呼叫簡訊服務，以通知 ID 當冪等鍵，簡訊服務或自己的去重表擋住重複。

</details>

## 設計：電子錢包的即時風控

條件（虛構）：

- 交易寫進依會員分片的帳務資料庫，同一個交易寫 outbox 事件（3-2）
- 風控規則：同一位會員 10 分鐘內在相距 100 公里以上的兩地付款；先有三筆 10 元以下的小額交易，接著一筆 5,000 元以上；同一個商家 1 小時內退款數是平常的 5 倍
- 發現可疑時，凍結會員的付款功能並通知風控人員
- 交易帶有手機的時間與 GPS；手機的時鐘可能不準
- 規則每個月會調整，新規則要能用過去 30 天的資料驗證

題目：哪些規則在付款當下同步檢查、哪些用串流非同步偵測？串流的部分怎麼設計時間、視窗、join 與容錯？

<details>
<summary>參考解</summary>

**同步還是非同步**

- 付款當下只做便宜、確定的檢查：餘額、單筆上限、黑名單。它們在同一個資料庫交易裡完成
- 需要看一段時間行為的規則交給串流，在幾秒內偵測，偵測到就凍結。代價是可疑交易本身可能已經完成，要靠退款與追回處理；這個取捨要和業務確認

**事件來源**

- 交易事件由 outbox 經 CDC 送進 Kafka，以會員 ID 為 key，同一位會員的事件有序
- 商家資料（地點、平常的退款率）由 CDC 維護成本地狀態，供串流與表 join

**時間**

- 以交易在帳務資料庫提交的時間為事件時間（4-1 設計題的決定），不用手機時鐘；手機時間只當參考
- watermark 依分片追蹤；容許 30 秒的遲到，之後到的事件仍會檢查，產生更正或補發的告警

**規則對應的視窗**

- 兩地付款：依會員的 10 分鐘滑動視窗，保存最近的付款地點
- 小額測試：依會員的 session 視窗（閒置 30 分鐘結束），在 session 內比對模式
- 退款異常：依商家的 1 小時跳躍視窗，和商家的平常值比較

**容錯與副作用**

- Flink 的 checkpoint 保存視窗狀態；恢復後會重新處理一段事件
- 凍結以（會員, 規則, 觸發事件 ID）為冪等鍵；凍結本身是設定一個狀態，重複設定沒有影響
- 通知風控人員同樣帶冪等鍵

**驗證新規則**

- Kafka 保留 30 天的交易事件；新規則以新的消費群組從 30 天前重播，輸出寫到另一個 topic，不觸發凍結，比較告警數量與誤判率後才上線
- 重播時商家資料要用當時的版本，所以商家資料保留生效時間

**條件改變時**

- 規則要看 90 天的行為：視窗狀態太大，改成每晚批次算好會員的行為摘要（5-1），串流 join 這份摘要
- 要跨機構共享可疑名單：名單本身變成另一條串流，由各方各自 join

</details>

到這裡，物流平台的資料流向已經很清楚：主資料庫是唯一的記錄系統，搜尋、ClickHouse、快取、告警、帳單都是從它的日誌或封存推導出來的。這些零件怎麼看成一個整體？端到端的正確性要靠誰保證？還有，這些資料系統對它影響到的人負有什麼責任？下一篇：[資料整合與拆開資料庫](/post/ddia/data-integration-unbundling/)，是 Part 5 的最後一篇。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 12 章（延伸閱讀；社群中譯：[第 12 章](https://ddia.vonng.com/ch12/)）
- Confluent 文件：[Log Compaction](https://docs.confluent.io/kafka/design/log_compaction.html)、[Topic configurations（cleanup.policy、delete.retention.ms）](https://docs.confluent.io/platform/current/installation/configuration/topic-configs.html)、[Kafka Streams Architecture](https://docs.confluent.io/platform/current/streams/architecture.html)、[Configuring a Streams Application（processing.guarantee）](https://docs.confluent.io/platform/current/streams/developer-guide/config-streams.html)
- Debezium：[PostgreSQL connector](https://debezium.io/documentation/reference/stable/connectors/postgresql.html)、[Outbox Event Router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html)
- PostgreSQL 文件：[Logical Decoding Concepts](https://www.postgresql.org/docs/current/logicaldecoding-explanation.html)、[Replication（max_slot_wal_keep_size）](https://www.postgresql.org/docs/current/runtime-config-replication.html)、[REFRESH MATERIALIZED VIEW](https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html)
- Apache Flink：[Timely Stream Processing](https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/)、[Windows](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/)
- Elastic，[Percolate query](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-percolate-query)
