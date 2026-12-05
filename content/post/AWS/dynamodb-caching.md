---
title: "DynamoDB 與快取：分區鍵設計、容量模式、索引與 Streams，DAX、ElastiCache 與快取策略"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 5-2：從車輛位置表的熱分區說起，整理 DynamoDB 的分區鍵設計、容量模式、GSI 與 LSI、Streams 與 global tables，以及 DAX、ElastiCache 與快取策略"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon DynamoDB", "Amazon ElastiCache", "DAX"]
---

> **AWS SAA 系列** Part 5-2｜上一篇：[關聯式資料庫](/post/aws/relational-databases/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[5-1 關聯式資料庫](/post/aws/relational-databases/)。分區鍵怎麼切、熱點怎麼來的原理見 DDIA 系列的 [分片](/post/ddia/sharding/)，快取的模式與失效見 System Design 系列的 [Cache 深入](/post/systemdesign/caching/)；這篇只講 AWS 的選項。

## 精華

5-1 之後，車輛位置從訂單資料庫搬到 DynamoDB，讓 Aurora 只處理訂單與帳務。

```diagram
title: 所有車都寫進同一個分區鍵
actors: D 司機 App | A 位置 API | T 位置表 | M 調度地圖
note T: 分區鍵是當天日期
  設計的人想讓「某一天所有車的軌跡」用一次 Query 就查到，於是把當天日期當分區鍵、「車號#時間」當排序鍵。容量用 on-demand，以為不必擔心上限。
D -> A: 每 5 秒上傳位置
  雙 11 加上外包車隊共 4,000 輛車，尖峰時每 5 秒上傳一次，每筆約 2 KB。整張表每秒 800 次寫入，離 on-demand 新表每秒 4,000 次寫入的起始上限還很遠。
A -> T: 全部寫進 2026-11-11 [danger]
note T: 單一分區每秒 1,000 WCU [danger]
  但所有的寫入都擠在同一個分區鍵上，而一個分區每秒最多 1,000 個寫入單位。每秒 800 次寫入、每次 2 個單位，就是 1,600。
T --> A: 節流 [danger]
A --> D: 上傳失敗 [danger]
  App 收到錯誤就重試，寫入反而更多。
M -> T: 查今天所有車
note M: 地圖停在 20 分鐘前 [danger]
  調度地圖每幾秒就 Query 一次同一個分區鍵，讀取也跟著被節流。調度員看到的車輛位置停在 20 分鐘前，只能打電話問司機在哪裡。
note T: 分區鍵改成車號 [ok]
  修正：分區鍵改成車號、排序鍵改成時間，4,000 輛車的寫入分散到 4,000 個分區鍵。「某一天所有車的軌跡」改從匯出到 S3 的資料查（6-2）。
```

- **DynamoDB 的上限在分區，不只在表**：分區鍵要分散，on-demand 也救不了熱分區
- **先決定存取模式，再設計鍵**：DynamoDB 沒有 join，查詢只能靠鍵與索引
- **On-demand 是預設與建議的容量模式**：流量穩定、要壓成本時才用 provisioned
- **GSI 隨時可以加、只有最終一致；LSI 只能建表時定義、可以強一致**
- **Streams 讓資料變更觸發 Lambda，TTL 免費刪除過期資料，global tables 讓多個 Region 都能寫**
- **快取 DynamoDB 用 DAX，快取其他東西用 ElastiCache**：要複製、自動切換、豐富的資料結構選 Valkey 或 Redis OSS，最簡單的多執行緒快取選 Memcached

## 重點

### 什麼時候用 DynamoDB

- **存取模式固定、要任意規模下的穩定低延遲**：用鍵查一筆或一個範圍，例如購物車、session、裝置狀態、遊戲排行
- **不想管伺服器與容量**：無伺服器，靜態加密一律開啟，從 VPC 用 gateway endpoint 存取（2-1）
- **需要 join、臨時的複雜查詢、跨很多表的交易**：用 RDS 或 Aurora（5-1）

### 鍵、分區與容量單位

- **主鍵**：只有分區鍵，或分區鍵加排序鍵。排序鍵讓同一個分區鍵底下的項目可以範圍查詢
- **項目上限 400 KB**，屬性名稱也算在內；大檔案放 S3，DynamoDB 只存 key
- **每個分區的上限**：每秒 3,000 個讀取單位、1,000 個寫入單位。流量集中在少數分區鍵就是熱分區；自適應容量會自動、免費地把容量撥給忙的分區，也會盡量把熱門的項目分開，但最可靠的做法還是讓分區鍵本身分散。**Burst capacity** 保留最多 5 分鐘沒用到的容量，應付短暫的尖峰
- **RCU**：每秒一次 4 KB 以內的強一致讀取，或兩次最終一致讀取
- **WCU**：每秒一次 1 KB 以內的寫入
- **交易**：讀寫都要兩倍的單位；最多 100 個項目、4 MB，只在單一 Region 內

計算的例子：每秒 10 次強一致讀取、每個項目 6 KB。6 KB 進位到 8 KB，每次讀取要 2 個 RCU，共 20 RCU；改成最終一致只要 10 RCU。

**Query 與 Scan**：Query 用鍵找到資料；Scan 讀整張表。Filter expression 是讀完之後才過濾，消耗的容量和沒過濾一樣。

### 容量模式

| | On-demand | Provisioned |
|---|---|---|
| 定位 | 預設與建議 | 流量可預測時 |
| 計費 | 依請求數 | 依配置的容量單位，可以搭配 auto scaling 與 reserved capacity |
| 擴展 | 立即承受前一次高峰的兩倍；30 分鐘內超過兩倍可能節流。新表起始為每秒 4,000 次寫入、12,000 次讀取 | auto scaling 依使用率調整，跟不上突然的尖峰 |
| 防止失控 | 可以設定每張表與每個 GSI 的最大輸送量 | 配置值就是上限 |

儲存費用占大部分的表（例如很少讀的歷史資料），可以改用 **Standard-IA 表類別**。

### 索引

| | GSI | LSI |
|---|---|---|
| 分區鍵 | 可以和表不同 | 和表相同，只換排序鍵 |
| 建立時機 | 隨時，建立期間表仍可使用 | 只能在建表時 |
| 一致性 | 只有最終一致 | 可以強一致 |
| 容量 | 獨立於表；GSI 的寫入容量不夠時，會讓表的寫入也被節流 | 和表共用 |
| 數量（預設配額） | 20 | 5 |
| 其他限制 | | 每個分區鍵值的資料最多 10 GB |

### Streams、TTL、global tables 與備份

- **Streams**：記錄每一次項目的新增、修改、刪除，保留 24 小時；每筆記錄只出現一次，同一個項目的變更有順序。常見用法是觸發 Lambda，做通知、彙總或同步到其他系統
- **TTL**：在項目上設一個到期時間的屬性，過期後幾天內自動刪除，不消耗寫入容量；刪除也會出現在 Streams，標記為服務刪除
- **Global tables**：多個 Region 都能讀寫。預設的多 Region 最終一致（MREC）以最後寫入者為準；多 Region 強一致（MRSC）剛好部署在三個 Region，不支援 LSI、TTL 與交易
- **PITR**：保留 1 到 35 天，可以還原到其中任一秒；還原一定是新的表
- **匯出到 S3**：要先開 PITR，不消耗讀取容量，匯出後用 Athena 查（6-2）
- **細緻的存取控制**：IAM policy 用 `dynamodb:LeadingKeys` 條件，讓每個使用者只能存取分區鍵等於自己 ID 的項目

### DAX

DynamoDB 專用的記憶體快取叢集，部署在 VPC 裡：

- 讓最終一致讀取的延遲降低一個數量級，從毫秒到微秒
- **Item cache** 存 GetItem、BatchGetItem 的結果（預設 TTL 5 分鐘）；**query cache** 存 Query、Scan 的結果
- 強一致讀取直接轉給 DynamoDB，不經過快取
- 寫入是 write-through：先寫 DynamoDB，再更新 DAX
- 用 DAX 的 client 取代 DynamoDB 的 client，應用程式的查詢不必改寫

### ElastiCache

支援 Valkey、Redis OSS、Memcached 三種引擎。**Serverless** 不必規劃容量，一分鐘內就能建好；**node-based** 叢集要自己選節點類型與數量，換來更細的控制。

| | Memcached | Valkey／Redis OSS |
|---|---|---|
| 資料型別 | 簡單的字串 | 複雜：hash、list、set、sorted set、地理位置 |
| 多執行緒 | 是 | 否 |
| 複製與自動切換 | 沒有 | 有；Multi-AZ 時把落後最少的複本升為主節點 |
| 備份與還原 | 只有 serverless | 有 |
| Pub/Sub、sorted set | 沒有 | 有 |
| 適合 | 最簡單的快取，可以接受資料遺失 | session、排行榜、計數器，要高可用的快取 |

Valkey／Redis OSS 的 node-based 叢集：

- **Cluster mode disabled**：一個 shard，最多 5 個複本
- **Cluster mode enabled**：資料分散到最多 500 個 shard，每個 shard 1 到 5 個複本，一定開啟自動切換
- **Global Datastore**：跨 Region 的唯讀複本叢集，用於低延遲讀取與災難復原（只支援 node-based）
- **安全**：傳輸加密、AUTH token（node-based）或 RBAC（serverless 只能用 RBAC）

**MemoryDB** 是另一個服務：相容 Valkey 與 Redis OSS，但用跨 AZ 的交易日誌把資料持久保存，可以當主要資料庫，不只是快取。

### 快取策略

| 策略 | 做法 | 優點 | 缺點 |
|---|---|---|---|
| Lazy loading（cache-aside） | 讀取時先查快取，沒有才查資料庫並寫入快取 | 只快取被讀的資料；快取故障時應用程式仍能運作 | 第一次讀取比較慢；資料可能過時 |
| Write-through | 寫資料庫時同時更新快取 | 快取的資料不會過時 | 大部分寫入的資料從沒被讀，浪費記憶體；新節點一開始是空的 |
| 加上 TTL | 每筆快取都設到期時間 | 結合兩者的優點，限制過時的時間 | 到期前仍可能讀到舊資料 |

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 任意規模下的毫秒延遲、key-value、無伺服器 | DynamoDB |
| 有些分區被節流，表的總容量卻還夠 | 熱分區：換一個分散的分區鍵 |
| 新應用，流量無法預測 | DynamoDB on-demand |
| 流量穩定，要最低成本 | Provisioned 加 auto scaling，或 reserved capacity |
| 現有的表要用另一個屬性查詢 | GSI |
| 同一個分區鍵、不同排序方式，還要強一致 | LSI（只能建表時加） |
| DynamoDB 的讀取要微秒延遲，程式少改 | DAX |
| 資料變更時觸發處理 | DynamoDB Streams 加 Lambda |
| 自動刪除過期的資料，不消耗容量 | TTL |
| 多個 Region 都要低延遲寫入 | Global tables |
| 減輕 RDS 重複查詢的負擔 | ElastiCache，lazy loading 加 TTL |
| Session 要高可用，節點故障不能遺失 | ElastiCache Valkey／Redis OSS，Multi-AZ 自動切換 |
| 簡單、多執行緒、可以遺失的快取 | ElastiCache Memcached |
| 記憶體資料庫要持久化，當主要資料庫 | MemoryDB |
| 排行榜 | Valkey／Redis OSS 的 sorted set |
| 行動 App 的使用者只能存取自己的資料 | Cognito 加 IAM 的 `dynamodb:LeadingKeys` 條件 |

常見的陷阱：

- **以為 on-demand 沒有上限**：分區的上限還在，前一次高峰的兩倍以上也可能節流
- **用低基數的屬性當分區鍵**：狀態、日期、國家這類值很少的屬性會造成熱分區
- **想在既有的表加 LSI**：不行，只能加 GSI
- **以為 GSI 可以強一致讀取**：只有最終一致
- **用 Scan 加 filter 省容量**：過濾是讀完才做的，容量照樣消耗
- **用 ElastiCache 快取 DynamoDB，還要自己寫快取邏輯**：題目要求程式少改時選 DAX
- **用 Memcached 存不能遺失的 session**：沒有複製與自動切換

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 位置表的分區鍵改成車號，排序鍵是時間 | 寫入分散到每一輛車 | 「某天所有車」不能用一次 Query 查到 |
| 「某天所有車的軌跡」改成每天匯出到 S3，用 Athena 查（6-2） | 匯出不消耗讀取容量，不和線上寫入搶分區 | 要開 PITR；資料不是即時的 |
| 最新位置另存一張小表，每輛車一個項目，每次上傳覆寫；調度地圖讀這張表 | 地圖只需要每輛車最新的一點 | 每次上傳寫兩張表 |
| 維持 on-demand，設定最大輸送量 | 雙 11 的流量是平常的數倍，不必預估；上限防止程式錯誤讓費用失控 | 超過上限就被節流 |
| 位置項目設 TTL 90 天 | 刪除不消耗寫入容量 | 刪除可能晚幾天，查詢要自己略過過期的項目 |
| Streams 觸發 Lambda：車輛進入收件地址 1 公里內時推播「司機快到了」 | 不必在位置 API 裡加邏輯 | Lambda 要能承受重試，推播要去重 |
| PITR 開啟，保留 35 天 | 誤刪可以還原；匯出也需要它 | PITR 的費用 |
| 查件 API 的回應放 ElastiCache Serverless（Valkey），lazy loading、TTL 15 秒；訂單狀態改變時刪除該筆快取 | 查件的回應組合了 Aurora 的訂單與 DynamoDB 的位置；serverless 不必為雙 11 規劃節點 | 位置最多晚 15 秒 |
| 不用 DAX | 要快取的是組合後的回應，不是單一的 DynamoDB 項目 | 無 |
| 不用 global tables | 只在東京；跨 Region 留到 7-2 | 無 |
| 不用 MemoryDB | 快取遺失可以從資料庫重建，不需要持久化 | 無 |

## 練習題

### 1. 被節流的表（領域 3）

一個工單系統的 DynamoDB 表用 `status` 當分區鍵，值只有 `OPEN`、`IN_PROGRESS`、`CLOSED` 三種。表的總容量使用率只有 30%，但寫入經常被節流。應該怎麼做？

- A. 把容量模式改成 on-demand
- B. 改用高基數的屬性（例如工單編號）當分區鍵，用 GSI 依狀態查詢
- C. 加上 DAX
- D. 提高表的配置容量

<details>
<summary>答案與解析</summary>

**答案：B**

分區鍵只有三個值，寫入集中在少數分區，碰到單一分區的上限。換成高基數的分區鍵才能分散。

- A：分區的上限還在
- C：DAX 快取讀取，對寫入沒有幫助
- D：總容量本來就夠，問題在分配不均

</details>

### 2. 無法預測的流量（領域 4）

一家新創公司要上線一個手機遊戲的後端，玩家數量可能一夜之間暴增，也可能沒人玩。資料是簡單的 key-value，團隊不想管容量。應該怎麼做？

- A. DynamoDB，provisioned 模式，配置預估的高峰容量
- B. DynamoDB，on-demand 模式
- C. RDS for MySQL，加上讀取複本
- D. ElastiCache Memcached 當主要資料庫

<details>
<summary>答案與解析</summary>

**答案：B**

On-demand 依請求計費，自動應付流量變化，不必規劃容量。

- A：沒人玩時也在付高峰的費用
- C：要管理執行個體，擴展寫入也很困難
- D：Memcached 沒有持久化與複製，不能當主要資料庫

</details>

### 3. 新的查詢方式（領域 3）

一張已經上線的 DynamoDB 表以 `orderId` 為分區鍵。現在要依 `customerId` 查詢某位客戶的所有訂單，表不能停機。應該怎麼做？

- A. 加一個 LSI，排序鍵為 `customerId`
- B. 加一個 GSI，分區鍵為 `customerId`
- C. 每次用 Scan 加 filter expression 找出該客戶的訂單
- D. 重建一張以 `customerId` 為分區鍵的表

<details>
<summary>答案與解析</summary>

**答案：B**

GSI 可以有不同的分區鍵，隨時可以加，建立期間表仍可使用。

- A：LSI 只能在建表時定義，而且分區鍵和表相同
- C：每次都讀整張表，慢又耗容量
- D：可行但要搬資料、改程式，比 GSI 麻煩

</details>

### 4. 微秒延遲的讀取（領域 3）

一個電商網站的商品資料放在 DynamoDB，讀取量很大，回應時間要從毫秒降到微秒。開發團隊希望改動最少，可以接受最終一致的讀取。應該怎麼做？

- A. 加上 DynamoDB Accelerator（DAX），應用程式改用 DAX client
- B. 加上 ElastiCache，在應用程式裡實作 lazy loading
- C. 改成 provisioned 模式並提高讀取容量
- D. 改用強一致讀取

<details>
<summary>答案與解析</summary>

**答案：A**

DAX 是 DynamoDB 專用的快取，把最終一致讀取的延遲降到微秒，應用程式只要換 client。

- B：可行，但要自己寫快取邏輯與失效處理，改動較多
- C：增加容量不會讓單次讀取更快
- D：強一致讀取不會更快，經過 DAX 時也不會被快取

</details>

### 5. 減輕資料庫的重複查詢（領域 3）

一個新聞網站使用 RDS for PostgreSQL，首頁每秒有數千次相同的查詢，資料每幾分鐘才更新一次。公司要降低資料庫負擔，也能接受首頁晚幾十秒更新。應該怎麼做？

- A. 加上 ElastiCache，用 lazy loading 並設定 60 秒的 TTL
- B. 加上 DAX
- C. 把資料庫改成 Multi-AZ
- D. 在資料庫前面放 RDS Proxy

<details>
<summary>答案與解析</summary>

**答案：A**

重複的查詢從快取回應；TTL 讓資料最多晚 60 秒，符合要求。

- B：DAX 只支援 DynamoDB
- C：Multi-AZ 的備用節點不能讀，不會減輕負擔
- D：RDS Proxy 管理連線，不會減少查詢次數

</details>

### 6. 高可用的 session（領域 2）

一個網站把使用者的 session 存在快取裡，讓多台 Web 伺服器共用。公司要求快取節點故障時 session 不遺失，並自動恢復服務。應該用什麼？

- A. ElastiCache Memcached，多個節點
- B. ElastiCache for Valkey，開啟複本與 Multi-AZ 自動切換
- C. 每台 Web 伺服器在本機記憶體保存 session
- D. DAX

<details>
<summary>答案與解析</summary>

**答案：B**

Valkey（或 Redis OSS）支援複製，主節點故障時自動把複本升為主節點。

- A：Memcached 沒有複製，節點故障就遺失該節點上的資料
- C：伺服器之間不能共用，伺服器被終止 session 就沒了
- D：DAX 是 DynamoDB 的讀取快取，不是 session 存放處

</details>

### 7. 多個 Region 寫入（領域 2）

一個全球的協作工具，使用者在東京、法蘭克福、維吉尼亞北部都要低延遲的讀寫；任何一個 Region 故障時，其他 Region 要能繼續運作。資料是 key-value。應該用什麼？

- A. DynamoDB global tables
- B. Aurora Global Database
- C. 每個 Region 一張 DynamoDB 表，用 Lambda 互相同步
- D. ElastiCache Global Datastore

<details>
<summary>答案與解析</summary>

**答案：A**

Global tables 讓每個 Region 都能讀寫，AWS 負責複寫與衝突處理。

- B：只有主要 Region 能寫，其他 Region 的寫入要轉送回去
- C：要自己處理同步、衝突與失敗，維運負擔大
- D：次要叢集唯讀，而且是快取，不是主要資料庫

</details>

### 8. 過期資料與變更通知（領域 3，選兩個）

一個 IoT 平台把裝置的讀數存在 DynamoDB。讀數只需要保存 30 天；每當有讀數超過門檻，要即時通知維修人員。公司不想為刪除資料付出寫入容量，也不想輪詢整張表。應該做哪兩件事？（選兩個）

- A. 在項目上設定 TTL 屬性為 30 天後
- B. 開啟 DynamoDB Streams，由 Lambda 檢查新讀數並發送通知
- C. 每天用 Scan 找出 30 天前的項目並刪除
- D. 加上 DAX
- E. 每分鐘用 Lambda Scan 整張表找出超過門檻的讀數

<details>
<summary>答案與解析</summary>

**答案：A、B**

TTL 自動刪除過期的項目，不消耗寫入容量；Streams 把每一筆新寫入交給 Lambda，不必輪詢。

- C：Scan 與刪除都要消耗容量
- D：快取與刪除、通知都無關
- E：輪詢整張表，又慢又貴

</details>

資料存放的選擇到這裡告一段落。但服務之間還有很多事要互相通知：簽收之後要更新訂單、通知收件人、寫進報表，3-2 那個改送 SQS 的決定也還沒細談。下一篇：[訊息與串流](/post/aws/messaging-streaming/)。

## 參考資料

- Amazon DynamoDB Developer Guide：[Constraints](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html)、[Service quotas](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html)、[Capacity modes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/capacity-mode.html)、[On-demand capacity mode](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html)、[Provisioned capacity mode](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/provisioned-capacity-mode.html)、[Partition key design](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html)、[Burst and adaptive capacity](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/burst-adaptive-capacity.html)、[Global secondary indexes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html)、[Local secondary indexes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/LSI.html)、[Scan](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Scan.html)、[Transactions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html)、[DynamoDB Streams](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html)、[Time to Live](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)、[Global tables](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GlobalTables.html)、[Point-in-time recovery](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/PointInTimeRecovery.html)、[Export to S3](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/S3DataExport.HowItWorks.html)、[Table classes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.TableClasses.html)、[DAX](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DAX.html)、[DAX concepts](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DAX.concepts.html)
- Amazon ElastiCache User Guide：[What is Amazon ElastiCache?](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/WhatIs.html)、[Choosing an engine](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/SelectEngine.html)、[Caching strategies](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html)、[Multi-AZ](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html)、[Replication](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Replication.Redis-RedisCluster.html)、[Global Datastore](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Redis-Global-Datastore.html)、[AUTH](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/auth.html)、[RBAC](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Clusters.RBAC.html)
- Amazon MemoryDB Developer Guide，[What is MemoryDB?](https://docs.aws.amazon.com/memorydb/latest/devguide/what-is-memorydb.html)
- DDIA 系列：[分片](/post/ddia/sharding/)；System Design 系列：[Cache 深入](/post/systemdesign/caching/)
