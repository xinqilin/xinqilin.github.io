---
title: "交易與隔離等級：快照隔離、lost update、write skew 與三種可序列化的實作"
date: 2026-12-04
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 3-1：從兩位客服同時改派同一件包裹說起，說明 ACID 各自保證什麼、MVCC 的可見性規則、隔離等級名稱的混亂、lost update 與 write skew，以及循序執行、2PL、SSI 三種可序列化的取捨"
categories: ["DDIA"]
tags: ["DDIA", "Transaction", "Isolation Level", "MVCC", "PostgreSQL"]
---

> **DDIA 系列** Part 3-1｜上一篇：[分片](/post/ddia/sharding/)｜下一篇：[分散式交易](/post/ddia/distributed-transactions/)｜[系列地圖](/post/ddia/data-system-tradeoffs/#系列地圖)
>
> 建議先讀：[1-1 儲存與檢索](/post/ddia/storage-retrieval/)（WAL 與 B-tree）。各資料庫隔離等級的實測、條件式 `UPDATE`、樂觀鎖與 Spring 的交易邊界見 System Design 系列的 [交易與隔離等級](/post/systemdesign/transaction-isolation/)。

## 精華

雙十一當晚，客服電話一通接一通。包裹的指派記錄在 `assignments` 表：一件包裹可以有很多筆指派紀錄，`ended_at` 是空的那一筆就是目前負責的司機。改派的交易先查出目前的指派、把它結束，再新增一筆。2-2 依包裹 ID 分片之後，一件包裹的所有指派都在同一個分片，這是一個普通的本地交易。

```diagram
title: 同一件包裹被改派兩次
actors: C1 客服甲 | DB 分片 | C2 客服乙
C1 -> DB: 查目前的司機
  客服甲接到收件人的電話，要把包裹改派給司機 B。交易先查出目前有效的指派：司機 A。
DB --> C1: 司機 A
C2 -> DB: 查目前的司機
  同一時間，客服乙處理商家的要求，要把同一件包裹改派給司機 C，也查到司機 A。資料庫是 PostgreSQL 預設的 READ COMMITTED。
DB --> C2: 司機 A
C1 -> DB: 結束 A，新增 B
  客服甲的交易依 ID 更新 A 那一列，新增 B 的指派，提交。
C2 -> DB: 結束 A，新增 C
  客服乙的交易更新同一列，先等客服甲提交。之後 PostgreSQL 用 WHERE 條件重新檢查最新版本的列：依 ID 找到的還是那一列，條件成立，更新成功，接著新增 C 的指派。
DB --> C2: 成功 [danger]
  兩個交易都成功了。包裹有兩筆有效的指派，同時出現在司機 B 與 C 的清單上，兩人都跑去取件。
note DB: 兩筆有效的指派 [danger]
  兩個交易都根據「目前是司機 A」做決定，但這個前提在其中一個提交時已經不成立了。
note DB: 唯一索引擋下第二筆 [ok]
  修正：建一個部分唯一索引，同一件包裹只能有一筆 ended_at 為空的指派。第二個交易新增時違反唯一性而失敗，客服乙看到「已被改派」的提示，重新查詢。
```

這一篇的精華：

- **交易的核心是可以放棄**：出錯時整個撤銷，應用程式只要重試，不必收拾半套的修改
- **隔離等級的名稱不可靠**：同樣叫 REPEATABLE READ，PostgreSQL 是快照隔離，MySQL 比它弱；Oracle 的 SERIALIZABLE 其實是快照隔離
- **兩種最常見的錯誤都是「讀了、判斷、再寫」**：寫同一列是 lost update，寫不同列是 write skew。一般的隔離等級擋不住 write skew
- **可序列化有三種做法**：真的一次只跑一個交易、兩階段鎖定（2PL）、可序列化快照隔離（SSI）。前兩種是悲觀的，SSI 是樂觀的，都要準備重試
- **最可靠的防線是讓資料庫幫你檢查**：唯一約束、條件式更新、原子操作，比在程式裡判斷可靠

## 重點

### ACID 各自保證什麼

- **原子性（atomicity）**：一個交易的修改要嘛全部生效，要嘛全部撤銷。這個詞容易和多執行緒的「原子」混淆，它的重點其實是**可放棄**（abortability）：中途出錯時，資料庫負責撤銷，應用程式重試就好
- **一致性（consistency）**：資料符合應用程式的不變條件（餘額不能小於零）。這是應用程式的責任，資料庫只能幫忙守住宣告出來的約束。「一致性」這個詞在 DDIA 裡有好幾種意思（副本的一致、CAP 的 C、一致性雜湊），彼此無關
- **隔離性（isolation）**：並行的交易彼此不干擾。理想是**可序列化**：結果和一個接一個執行一樣。但多數資料庫預設用比較弱的等級
- **持久性（durability）**：提交之後資料不會遺失。靠 WAL 寫進磁碟、複製到別台機器。但沒有絕對的持久性：磁碟壞軌、SSD 韌體錯誤、同一批機器同時故障，都可能讓已提交的資料消失

**多物件的交易**：只要一次修改好幾筆資料，就需要交易：外鍵兩端、反正規化的副本、二級索引。單一物件的原子操作（遞增、比較並設定）很多資料庫都有，但它們不是交易。

**重試不是萬能的**：

- 交易其實已經提交，只是回應在網路上遺失了；重試會做第二次，所以要有冪等鍵
- 失敗的原因是負載過高，重試只會更糟；要有退避與次數上限
- 交易外的副作用（寄信、呼叫外部 API）不會跟著撤銷；要放到提交之後
- 錯誤是永久的（違反約束），重試沒有意義

### READ COMMITTED

最基本的隔離等級，也是 PostgreSQL、Oracle 的預設。兩個保證：

- **沒有髒讀**：讀不到別人還沒提交的資料
- **沒有髒寫**：不會覆蓋別人還沒提交的寫入

實作上，寫入時對列加鎖，一直持有到交易結束；讀取時不加鎖，而是讀那一列最後提交的版本。它擋不住的是：同一個交易裡讀兩次，中間別人提交了，兩次看到的不一樣。

### 快照隔離與 MVCC

**讀取偏差**（read skew）：一個交易讀了好幾次，每次看到的是不同時間點的資料。例如對帳時先讀 A 帳戶、再讀 B 帳戶，中間剛好有一筆從 A 轉到 B 的轉帳提交了，總額就少了一筆。備份、報表、資料完整性檢查都會遇到。

**快照隔離**讓整個交易讀同一個時間點的快照，用 **MVCC**（multi-version concurrency control）實作：每一列保留好幾個版本，每個版本記下是哪個交易建立的、哪個交易刪除的（更新就是刪除舊版本、新增新版本）。交易開始時拿到一份「目前還在進行中的交易」清單，讀取時依這個規則決定看得見哪個版本：

- 建立這個版本的交易，在我開始前就已經提交：看得見
- 建立這個版本的交易還在進行、已經放棄，或比我晚開始：看不見
- 刪除這個版本的交易，在我開始前就已經提交：看不見（它已經被刪了）

讀不擋寫、寫不擋讀，長時間的報表查詢也不會鎖住任何人。代價是舊版本要回收：PostgreSQL 靠 `VACUUM`。一個跑很久的交易，會讓它開始之後產生的舊版本都不能回收，表就越來越大。PostgreSQL 的交易 ID 只有 32 位元，約 40 億個就會繞回來，`VACUUM` 也負責凍結舊的列，避免繞回後看錯版本。

### 隔離等級的名稱

SQL 標準定義隔離等級時，還沒有快照隔離，所以各家資料庫把它對到不同的名稱：

| 資料庫 | 名稱 | 實際上是 |
|---|---|---|
| PostgreSQL | REPEATABLE READ | 快照隔離，而且會偵測 lost update |
| PostgreSQL | SERIALIZABLE | SSI，真正的可序列化 |
| MySQL InnoDB | REPEATABLE READ（預設） | 一般 `SELECT` 讀快照，但 `UPDATE` 與鎖定讀取讀最新的資料；不偵測 lost update |
| MySQL InnoDB | SERIALIZABLE | 一般 `SELECT` 也加共享鎖，接近 2PL |
| Oracle | SERIALIZABLE | 快照隔離：要修改的資料在交易開始後被別人改過，就丟 `ORA-08177` |

看到「REPEATABLE READ」或「SERIALIZABLE」，要查清楚那個資料庫實際保證什麼，不能看名字。

### Lost update

兩個交易都「讀出、修改、寫回」同一筆資料，後寫的蓋掉先寫的。開頭的改派就是這個形狀。解法依偏好的順序：

- **原子操作**：`UPDATE counters SET n = n + 1`，讀和寫在資料庫裡一次完成
- **條件式寫入**（compare-and-set）：`UPDATE ... SET driver = 'B' WHERE id = ? AND driver = 'A'`，再檢查影響的列數；為 0 就表示被別人搶先了。注意在 MVCC 下，條件要能看到最新的值，不能只看快照
- **明確加鎖**：`SELECT ... FOR UPDATE` 先鎖住要改的列，其他交易排隊
- **讓資料庫偵測**：PostgreSQL 的 REPEATABLE READ 發現要修改的列在交易開始後被別人改過並提交，就讓交易失敗（SQLSTATE `40001`），重試時會讀到新值。MySQL 的 REPEATABLE READ 不會偵測

在多主或無主複製（2-1）裡，鎖與條件式寫入都不管用，因為兩個寫入可能在不同的節點上各自成功；只能靠可交換的操作、合併，或避免衝突。

### Write skew 與幻讀

形狀一樣是「讀了、判斷、再寫」，但兩個交易寫的是**不同的列**：

1. 查詢某個條件（今晚還有沒有醫師值班、這個時段有沒有人預約、司機手上的包裹有沒有超過 40 件）
2. 依結果決定要不要寫入
3. 寫入，而這個寫入會讓第一步的查詢結果改變

兩個交易同時做完第一步，看到的都是「可以」，各自寫入不同的列，合起來就違反了規則。沒有寫到同一列，所以沒有鎖衝突，快照隔離也偵測不到。

如果第一步查的是「不存在的列」（這個時段沒有預約），連 `SELECT ... FOR UPDATE` 都沒東西可鎖。一個交易的寫入改變了另一個交易的查詢結果，這叫**幻讀**（phantom）。

解法：

- **唯一約束**：能把規則寫成「某組欄位不能重複」就用它，開頭的部分唯一索引就是
- **可序列化隔離**：交給資料庫偵測
- **把衝突實體化**（materializing conflicts）：事先建一張「會議室 × 時段」的表，每一列代表一個可預約的時段，預約前先鎖住那一列，幻讀就變成一般的列鎖衝突。這是最後的手段，因為它把並行控制的細節滲進了資料模型

### 可序列化的三種實作

| | 真的循序執行 | 兩階段鎖定（2PL） | 可序列化快照隔離（SSI） |
|---|---|---|---|
| 想法 | 一次只跑一個交易，自然沒有並行問題 | 讀取加共享鎖、寫入加獨占鎖，都持有到交易結束 | 照常跑在快照上，提交時檢查有沒有違反可序列化 |
| 悲觀或樂觀 | 悲觀（完全不並行） | 悲觀（先鎖再做） | 樂觀（先做再檢查） |
| 前提 | 交易很短、資料放得進記憶體，整個交易一次送進資料庫 | 無 | 無 |
| 代價 | 吞吐量受限於單一 CPU 核心，一個慢交易擋住所有人 | 讀寫互相阻塞，延遲不穩定，死結多 | 衝突多時大量交易被放棄、重試 |
| 例子 | VoltDB、Redis 的 Lua 腳本 | MySQL 的 SERIALIZABLE、SQL Server | PostgreSQL 的 SERIALIZABLE、CockroachDB |

**真的循序執行**：交易不能和使用者來回互動，要整個打包成預存程序（或 Redis 的 Lua 腳本）一次送進資料庫。要擴展就分片，每個分片一個執行緒；跨分片的交易要協調所有相關的分片，會慢很多。

**2PL** 的「兩階段」是指交易執行期間只取得鎖、提交或放棄時才一次釋放，和兩階段提交（2PC，3-2）無關。要防止幻讀，還要鎖住「查詢條件」本身：謂詞鎖（predicate lock）鎖住符合條件的所有列，包括還不存在的；實務上用索引範圍鎖（next-key lock）近似，鎖住索引上的一段範圍，範圍可能比需要的大，但不會漏。死結由資料庫偵測並放棄其中一個交易：PostgreSQL 等一個鎖超過 `deadlock_timeout`（預設 1 秒）才檢查死結；InnoDB 預設一發生就偵測，傾向放棄改動列數少的交易。

**SSI** 不擋任何讀寫，而是追蹤兩種情況，判斷交易是不是根據過時的前提做決定：

- 讀的時候，忽略了別人還沒提交的寫入，而那個寫入後來提交了
- 讀完之後，別人寫入了會改變讀取結果的資料

符合條件的交易在提交時被放棄。PostgreSQL 用不會阻塞的 `SIReadLock` 記錄讀過的範圍。唯讀的報表可以宣告成 `SERIALIZABLE READ ONLY DEFERRABLE`：開始時可能要等一下，拿到安全的快照之後就不會因為序列化錯誤被放棄。

## 架構

### 真實系統的交易

| 資料庫 | 預設 | 最強的等級 | 值得知道的細節 |
|---|---|---|---|
| PostgreSQL | READ COMMITTED | SERIALIZABLE（SSI） | READ COMMITTED 的 `UPDATE` 等前一個交易提交後，用最新版本重新檢查 `WHERE` |
| MySQL InnoDB | REPEATABLE READ | SERIALIZABLE（加共享鎖） | REPEATABLE READ 不偵測 lost update |
| Oracle | READ COMMITTED | SERIALIZABLE（快照隔離） | 擋不住 write skew |
| Redis | 單執行緒 | Lua 腳本、`MULTI`/`EXEC` | 腳本執行期間整台伺服器只做這件事，腳本要短 |
| Cassandra | 無多列交易 | lightweight transaction（`IF` 條件） | 只保證單一 partition 內的條件寫入 |

### 物流平台的決定

| 規則 | 怎麼守住 |
|---|---|
| 一件包裹同時只有一位負責的司機 | 部分唯一索引：`CREATE UNIQUE INDEX ON assignments (package_id) WHERE ended_at IS NULL` |
| 改派時以最新狀態為準 | 條件式更新：`UPDATE assignments SET ended_at = now() WHERE id = ? AND ended_at IS NULL`，影響 0 列就回報「已被改派」 |
| 站點的今日件數 | 原子操作 `n = n + 1`，不先讀再寫 |
| 每晚的對帳報表 | 讀副本，報表交易用 REPEATABLE READ，整份報表看同一個快照；設定交易的時間上限，避免拖住 `VACUUM` |
| 一般交易的隔離等級 | 維持 READ COMMITTED；規則能寫成約束的就寫成約束 |

為什麼不全面改成 SERIALIZABLE：掃描寫入是最大的量，彼此幾乎不衝突，改了也不會出錯，卻要付出追蹤讀取與重試的成本；真正有規則要守的是少數幾種操作，用約束和條件式更新就能精準守住。如果之後的規則越來越多、越來越難寫成約束（例如跨好幾張表的條件），再把那幾種交易改成 SERIALIZABLE 並加上重試。

## 複查情境

### 1. 優惠券用了兩次（共享機車）

機車平台用 MySQL。兌換優惠的程式在 REPEATABLE READ 交易裡先讀優惠券的剩餘次數，大於 0 就扣 1 寫回。壓力測試時，一張只能用一次的券被用了兩次。工程師說：「REPEATABLE READ 不是應該擋住嗎？」

<details>
<summary>參考答案</summary>

MySQL 的 REPEATABLE READ 不偵測 lost update：兩個交易都從快照讀到剩 1 次，各自寫回 0，後寫的蓋掉先寫的，兩次兌換都成功。在 PostgreSQL 的 REPEATABLE READ 下，後寫的交易會收到序列化錯誤；名稱一樣，行為不同。

修法：條件式更新 `UPDATE coupons SET remaining = remaining - 1 WHERE id = ? AND remaining > 0`，檢查影響的列數；或每次兌換新增一筆紀錄，用唯一約束（券 ID、會員 ID）擋重複。

</details>

### 2. 家庭共用錢包的每日上限（電子錢包）

家庭帳戶每天最多花 5,000 元，扣款前先加總今天的消費，未超過才新增一筆消費紀錄。兩位家人同時付款，各自看到今天已花 4,000 元，兩筆 800 元都成功了。

<details>
<summary>參考答案</summary>

這是 write skew：兩個交易各自新增一筆不同的消費紀錄，沒有寫到同一列，READ COMMITTED 與快照隔離都擋不住。

修法有兩種：

- **實體化衝突**：建一張（家庭帳戶, 日期）的每日額度表，扣款時先 `SELECT ... FOR UPDATE` 鎖住當天那一列，或直接條件式更新 `used = used + 800 WHERE used + 800 <= 5000`。兩個交易變成搶同一列
- **SERIALIZABLE**：PostgreSQL 的 SSI 會偵測到兩個交易的讀寫相依，讓其中一個失敗，應用程式重試時就會看到 4,800 元

前者守住的範圍明確、不需要重試；後者不用改資料模型，但所有相關的交易都要用 SERIALIZABLE，而且要處理重試。

</details>

### 3. 對帳報表的總數對不上（物流）

每晚的對帳報表依序查「今天建立的包裹數」「今天各狀態的包裹數」，兩個數字偶爾加不起來。另外，報表跑的那兩個小時，主資料庫的幾張大表越長越大。

<details>
<summary>參考答案</summary>

報表在 READ COMMITTED 下執行，每一句查詢各自看最新提交的資料，兩句之間有新的掃描提交，數字就對不上，這是讀取偏差。整份報表要在同一個交易裡用 REPEATABLE READ 執行，看同一個快照。

但一個跑兩小時的快照交易，會讓這兩小時內的舊版本都不能被 `VACUUM` 回收，表就膨脹了。所以報表要搬到副本或分析系統（1-1 的 ClickHouse）上跑，主資料庫不跑長交易。

</details>

### 4. 用 Redis 預約車輛（共享機車）

為了降低延遲，預約改用 Redis：檢查車輛狀態是「可用」，就設成「已預約」並記下會員 ID。兩個指令分開送，偶爾還是有一台車被兩個人預約。

<details>
<summary>參考答案</summary>

兩個指令之間，別的用戶端可以插進來，又是「讀了、判斷、再寫」。

修法：把檢查和設定放進同一個 Lua 腳本，Redis 執行腳本期間不處理其他指令，等於循序執行。腳本要短，因為它執行時整台 Redis 都在等它；用到的 key 都要以參數傳入，在 Redis Cluster 裡用 hash tag（例如 `{scooter:123}`）讓它們落在同一個節點。只是單一 key 的條件設定，`SET key value NX` 這類原子指令就夠了。

另外，預約狀態只放在 Redis，Redis 故障或切換時可能遺失（2-1）；預約的記錄系統仍要在資料庫裡。

</details>

### 5. 改成 SERIALIZABLE 之後，會員收到兩封簡訊（電子錢包）

為了守住轉帳的規則，錢包把轉帳交易改成 SERIALIZABLE。工程師在整個 HTTP 處理函式外面加了重試：遇到序列化錯誤就從頭再跑一次。之後，有會員抱怨一筆轉帳收到兩封通知簡訊。

<details>
<summary>參考答案</summary>

重試的範圍太大：處理函式在交易裡就送出了簡訊，交易失敗、撤銷之後重試，簡訊又送了一次。資料庫的撤銷只管資料庫裡的東西。

修法：重試只包住資料庫交易本身；簡訊、推播這類副作用等提交成功後才做，最好透過 outbox（見 [Saga 與 Outbox](/post/systemdesign/saga-outbox/)）非同步送出，並帶冪等鍵，讓「提交成功但回應遺失」的情況也不會送兩次。

</details>

### 6. 批次改派的死結（物流）

天候不佳時，站點一次把一批包裹改派給別的司機。兩位主管同時對重疊的兩批包裹操作，偶爾其中一批失敗，錯誤訊息是死結。

<details>
<summary>參考答案</summary>

兩個交易依不同的順序鎖住包裹：甲先鎖 1 號再要 2 號，乙先鎖 2 號再要 1 號，互相等待。資料庫偵測到死結，放棄其中一個。

修法：依固定的順序取得鎖，例如包裹 ID 由小到大排序後再更新，兩個交易就只會排隊、不會互等；被放棄的交易要能重試。批次越大，持鎖時間越長，衝突機率越高，可以切成小批。

</details>

## 設計：電子錢包的交易規則

條件（虛構）：

- 帳戶餘額不能小於零；轉帳要同時扣一邊、加一邊（1-2 的複式分錄）
- 一張優惠券只能用一次；同一筆付款請求不能扣兩次
- 每個帳戶每天的轉出上限 3 萬元
- 會員可以同時在手機與網頁操作
- 資料庫是 PostgreSQL，帳戶依會員 ID 分片（2-2），一個會員的資料都在同一個分片

題目：每條規則用什麼機制守住？隔離等級怎麼選？兩位會員互相轉帳時要注意什麼？

<details>
<summary>參考解</summary>

**每條規則對應一個機制**

| 規則 | 機制 |
|---|---|
| 餘額不小於零 | 條件式更新：`UPDATE accounts SET balance = balance - :amt WHERE id = :id AND balance >= :amt`，影響 0 列就是餘額不足；再加 `CHECK (balance >= 0)` 當最後防線 |
| 分錄借貸平衡 | 分錄與餘額在同一個交易裡寫入；定期對帳檢查加總為零 |
| 優惠券只能用一次 | 兌換紀錄的唯一約束（券 ID） |
| 付款不重複 | 冪等鍵的唯一約束（2-1、[冪等性與 Idempotency Key](/post/systemdesign/idempotency-key/)） |
| 每日轉出上限 | 實體化衝突：（帳戶, 日期）的額度列，條件式更新 `used + :amt <= 30000` |

**隔離等級**

- 維持 READ COMMITTED：每條規則都已經變成資料庫的約束或同一列上的條件式更新，不依賴隔離等級
- 帳務報表在副本上用 REPEATABLE READ 跑，看同一個快照

**互相轉帳**

- 同一個分片內的轉帳：兩個帳戶的更新依帳戶 ID 由小到大進行，避免 A 轉 B、B 轉 A 同時發生時死結
- 不同分片的轉帳：一個本地交易做不到，要用 [3-2](/post/ddia/distributed-transactions/) 的做法

**條件改變時**

- 規則變成「依會員等級、商家類別、過去 30 天的行為決定上限」，很難寫成約束：這類交易改用 SERIALIZABLE，加上只包住交易的重試
- 轉帳量集中在少數熱門帳戶（例如商家收款）：熱門列的鎖競爭成為瓶頸，把商家的入帳拆成多個子帳戶，定期彙總

</details>

一個分片之內的規則守住了，但有些規則天生跨分片：一位司機一晚最多 40 件包裹，而這位司機手上的包裹依包裹 ID 散在四個分片。下一篇：[分散式交易](/post/ddia/distributed-transactions/)，談跨節點的原子提交，以及它為什麼這麼難。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 8 章（延伸閱讀；社群中譯：[第 8 章](https://ddia.vonng.com/ch8/)）
- PostgreSQL 文件：[Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html)、[SET TRANSACTION](https://www.postgresql.org/docs/current/sql-set-transaction.html)、[Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html)、[Routine Vacuuming（交易 ID 繞回）](https://www.postgresql.org/docs/current/routine-vacuuming.html)、[Lock Management（deadlock_timeout）](https://www.postgresql.org/docs/current/runtime-config-locks.html)
- MySQL 8.4 Reference Manual：[Transaction Isolation Levels](https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html)、[Deadlock Detection](https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlock-detection.html)
- Oracle，[Data Concurrency and Consistency](https://docs.oracle.com/en/database/oracle/oracle-database/23/cncpt/data-concurrency-and-consistency.html)
- Redis，[Scripting with Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- Hal Berenson 等，[A Critique of ANSI SQL Isolation Levels](https://dl.acm.org/doi/10.1145/223784.223785)，SIGMOD 1995
- Michael J. Cahill、Uwe Röhm、Alan Fekete，[Serializable Isolation for Snapshot Databases](https://dl.acm.org/doi/10.1145/1376616.1376690)，SIGMOD 2008
