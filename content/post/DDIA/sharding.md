---
title: "分片：依範圍或雜湊切資料、熱點、再平衡、請求路由與二級索引"
date: 2026-12-04
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 2-2：從雙十一依商家分片壓垮單一分片說起，比較依範圍與依雜湊分片，說明固定數量的分片、熱點的緩解、再平衡、請求路由，以及本地與全域二級索引的取捨與多租戶分片"
categories: ["DDIA"]
tags: ["DDIA", "Sharding", "Partitioning", "Secondary Index", "Multitenancy"]
---

> **DDIA 系列** Part 2-2｜上一篇：[複製](/post/ddia/replication/)｜下一篇：[交易與隔離等級](/post/ddia/transactions-isolation/)｜[系列地圖](/post/ddia/data-system-tradeoffs/#系列地圖)
>
> 建議先讀：[2-1 複製](/post/ddia/replication/)。shard key 的選擇、重新分片的流程與 Java 路由實作見 System Design 系列的 [Sharding](/post/systemdesign/sharding/)；hash ring 與虛擬節點的實測見 [Consistent Hashing](/post/systemdesign/consistent-hashing/)。

## 精華

第三年，物流平台每天 80 萬件包裹，掃描事件表累積到幾十億列；雙十一那一週的量是平常的五倍。最大的主機規格已經用上，平台組決定在雙十一前把資料庫拆成四個分片，每個分片仍是一主加同步備援（2-1）。

```diagram
title: 雙十一的那個晚上
row: MER 商家 | API 收件 API | A 分片 A
row: . | IDX 商家索引 | B 其他分片
step: 依商家分片
  商家 API 的查詢都帶商家 ID，所以平台組依商家 ID 分片，一家商家的資料剛好都在同一個分片。雙十一當晚，最大的那家電商一家就佔了四成的量，全部落在分片 A。
MER => API: 雙十一的訂單
API => A: 最大的電商 [danger]
note A: CPU 滿載 [danger]
note B: 幾乎閒置
step: 改成依包裹 ID 雜湊
  一個商家對一個分片，大商家本身就超過一個分片的容量，給它專屬的機器也不夠。事後改成依包裹 ID 的雜湊分片，寫入平均分散到每個分片。
API => A: 四分之一 [ok]
API => B: 四分之三 [ok]
step: 商家查詢變成廣播
  代價出現在讀取：「這家商家今天的所有包裹」不再只查一個分片，而要問每一個分片，再等最慢的那個回來。
MER -> API: 今天所有包裹
API -> A: 查詢
API -> B: 查詢
note API: 等最慢的分片 [danger]
step: 依商家分片的全域索引
  再加一份依商家 ID 分片的索引，記錄每家商家有哪些包裹，非同步更新，會落後幾秒。商家查詢先查索引拿到包裹 ID，再到包裹所在的分片取資料。
MER -> API: 今天所有包裹
API -> IDX: 查商家索引 [ok]
A -> IDX: 非同步更新
```

這一篇的精華：

- **分片解決的是寫入量與資料量**：複製只能分擔讀取。分片通常和複製一起用，每個分片各有自己的副本
- **分片鍵決定一切**：依範圍分片保留排序，可以做範圍查詢，但容易有熱點；依雜湊分片分布平均，但失去範圍查詢
- **雜湊不能對節點數取餘數**：先切成固定數量的分片，搬移時以整個分片為單位
- **熱點不一定能靠分片解決**：一個 key 很熱，它永遠只在一個分片上
- **二級索引有兩種分法**：本地索引寫入便宜、讀取要問每個分片；全域索引讀取只問一處，寫入卻要跨分片，通常非同步更新

## 重點

### 分片與複製

分片（sharding）把資料拆成很多份，每份放在不同的節點上，讓寫入量與資料量都能水平擴展。不同系統的叫法不一樣：partition、region（HBase）、tablet（Bigtable）、vnode（Cassandra）、shard（MongoDB、Elasticsearch）。PostgreSQL 的 partitioning（1-1 的依天分割）是把一張表切成很多塊，但沒有把它們分到不同的機器上，和這裡的分片不同。

分片幾乎都和複製一起用：每個分片有一個主節點與幾個副本，一個節點同時是某些分片的主節點、另一些分片的副本。

分片的代價：跨分片的查詢要廣播、跨分片的交易要分散式交易（3-2）、唯一約束與二級索引都變複雜。所以先確定一台機器真的不夠：更大的機器、讀取副本、把分析搬走（1-1），都比分片簡單。

### 依範圍分片

把 key 排序，切成連續的範圍，每個範圍一個分片，就像百科全書依字母分冊。

- **優點**：範圍查詢只要問少數分片，而且分片內是排好序的
- **熱點**：key 是時間戳記這類遞增的值時，所有新寫入都落在最後一個分片。常見的解法是在前面加上別的欄位，例如（司機 ID, 時間），寫入分散到各司機，查某位司機的軌跡仍是一段範圍
- **邊界怎麼定**：手動指定，或讓系統依大小自動切分（split）與合併。HBase 的 region 預設超過 10 GB 就一分為二；新的空表只有一個分片，可以事先切好（pre-splitting），免得一開始所有寫入都擠在一台

用範圍分片的系統：HBase、Bigtable、CockroachDB、TiDB、MongoDB（可選）。

### 依雜湊分片

先算 key 的雜湊值，再依雜湊值決定分片，分布就平均了。雜湊函數不需要密碼學等級，但必須在每個程序、每次執行都算出一樣的結果，Java 的 `Object.hashCode()` 就不行；Cassandra 預設用 Murmur3。

**不要對節點數取餘數**。`hash(key) % N`，N 從 4 變成 5，幾乎每一筆資料的位置都變了。三種常見的做法：

| 做法 | 怎麼運作 | 加節點時 | 例子 |
|---|---|---|---|
| 固定數量的分片 | 一開始就切成遠多於節點數的分片（例如 256 個），每個節點負責好幾個 | 把一部分分片整個搬到新節點，key 與分片的對應不變 | Citus（預設 32 個分片）、Elasticsearch、Couchbase |
| 依雜湊範圍 | 把雜湊值的範圍切成分片，可以自動切分 | 切分熱的範圍，搬走一半 | DynamoDB、YugabyteDB、MongoDB 的 hashed sharding |
| 一致性雜湊 | 節點與 key 都映射到一個環上，key 歸順時針遇到的第一個節點 | 只搬新節點接手的那一段 | Cassandra（每個節點預設 16 個 token）、ScyllaDB |

固定數量的分片最簡單，難處是一開始就要決定數量：太少，以後分片太大不好搬；太多，每個分片的固定開銷累積起來。Elasticsearch 的主分片數只能在建立索引時設定，之後要改就得切分或重建索引。

依雜湊分片會失去範圍查詢。折衷是**複合鍵**：第一個欄位決定分片（雜湊），其餘欄位在分片內排序。Cassandra 的 partition key 加 clustering column 就是這樣：（機車 ID, 日期）決定分片，同一台車同一天的紀錄在分片內依時間排序（1-1 的設計題）。

### 熱點

雜湊讓 key 分布平均，但如果某一個 key 特別熱，它還是只在一個分片上：明星的貼文、雙十一的大商家、演唱會散場時的某一個區域。

- **讀取的熱點**：加副本、加快取，分散讀取
- **寫入的熱點**：在 key 後面加一個隨機的後綴（例如 00 到 99），一個 key 變成 100 個 key，寫入分散到各分片；代價是讀取要把 100 個 key 都讀出來合併，還要記住哪些 key 被拆開了
- **負載會變**：熱點常常只熱幾個小時。有些系統會自動偵測並搬移熱的分片，例如 DynamoDB 每個分區最多每秒 3,000 個讀取單位與 1,000 個寫入單位，它的 adaptive capacity 會把熱的項目分到不同的分區

### 再平衡

節點增加、減少，或某些分片長得特別大時，要把分片搬到別的節點上。目標是搬完之後負載平均、搬的過程中照常服務，而且只搬必要的資料。

搬移要不要全自動，是一個取捨。自動化省人力，但搬移本身很耗資源：要複製大量資料，還會占用網路與磁碟。如果它又和自動故障偵測串在一起，一個節點只是變慢，被判定為故障，系統開始把它的分片搬走，搬移的流量又讓其他節點變慢，就可能一路連鎖下去。很多系統的做法是：自動算出搬移計畫，由人確認後才執行。

### 請求路由

分片搬來搬去，用戶端怎麼知道某個 key 現在在哪個節點？三種做法：

| 做法 | 怎麼運作 | 例子 |
|---|---|---|
| 任何節點都能接 | 用戶端連任何一個節點，不是它的就轉給正確的節點 | Cassandra（節點之間用 gossip 交換分片資訊） |
| 路由層 | 用戶端連一個路由層，由它轉送 | MongoDB 的 `mongos`（分片資訊存在 config server） |
| 用戶端自己知道 | 用戶端拿到分片對照表，直接連正確的節點 | 應用程式內的分片函式庫 |

不管哪一種，都要有一個地方保存「分片在哪個節點」的權威版本，而且所有人都同意。很多系統交給 ZooKeeper 或 etcd 這類協調服務；新的系統則傾向內建共識演算法，例如 Kafka 4.0 起完全不需要 ZooKeeper。搬移的那一刻，還在路上的請求可能送到舊的節點，舊節點要能拒絕並告訴用戶端去哪裡。

### 二級索引

依主鍵分片之後，依別的欄位查詢（依商家、依站點）就麻煩了。兩種做法：

| | 本地索引 | 全域索引 |
|---|---|---|
| 怎麼分 | 每個分片只索引自己的資料 | 索引本身依索引的欄位分片 |
| 寫入 | 只動一個分片 | 資料與索引可能在不同分片，要跨分片寫入 |
| 讀取 | 要問每一個分片（scatter-gather） | 只問索引所在的分片 |
| 一致性 | 和資料同步 | 通常非同步更新，會落後 |
| 例子 | MongoDB、Cassandra、Elasticsearch | DynamoDB 的 global secondary index、CockroachDB、TiDB |

本地索引的讀取要等最慢的分片：Part 0 說過，一個請求同時問 100 個節點，只要每個節點有 1% 的機率很慢，這個請求就有 63% 的機率很慢。分片越多，廣播越貴。全域索引如果要和資料同步更新，就需要分散式交易；不需要時就非同步更新，例如 DynamoDB 的 global secondary index 是非同步更新的，讀到的可能是舊的。

### 多租戶

B2B 的系統常常依租戶分片：每個租戶的資料在同一個分片，或一個大租戶獨占一個分片。好處不只是擴展：

- **隔離**：一個租戶的大量匯入不會拖慢別人；一個分片出事，只影響上面的租戶
- **管理**：可以單獨備份、還原、刪除某個租戶，也可以依法規把某些租戶的資料放在特定的地區
- **漸進的變更**：schema 變更可以一個租戶一個租戶地上線

更進一步是 **cell-based architecture**：整套服務（應用程式加資料庫）複製成好幾個獨立的 cell，每個租戶屬於一個 cell，前面一層很薄的路由把請求送到對的 cell。一個 cell 出事，影響範圍就只有那個 cell 的租戶。

依租戶分片的前提是：**每個租戶都小於一個分片**。開頭的事故就是違反了這一點。

## 架構

### 真實系統怎麼分片

| 系統 | 分片方式 | 路由 | 二級索引 |
|---|---|---|---|
| Cassandra / ScyllaDB | 一致性雜湊，Murmur3；partition key 雜湊、clustering column 排序 | 任何節點都能接，gossip | 本地 |
| MongoDB | 範圍或雜湊，可選 | `mongos` 加 config server | 本地 |
| DynamoDB | 依雜湊範圍，自動切分 | 服務端 | 本地（LSI）與全域（GSI，非同步） |
| Elasticsearch | 固定數量的主分片 | 任何節點都能接 | 本地 |
| HBase / Bigtable | 依範圍，自動切分 | 用戶端快取 region 位置 | 無內建 |
| Citus | 依分布欄位的雜湊，固定數量的分片 | 協調節點 | 本地 |
| CockroachDB / TiDB | 依範圍，自動切分，Raft 複製 | 任何節點都能接 | 全域，交易性更新 |

### 物流平台的決定

| 資料 | 決定 | 為什麼 |
|---|---|---|
| 包裹與掃描事件 | 依包裹 ID 雜湊到 256 個邏輯分片，目前放在 4 組資料庫上 | 寫入平均；一件包裹的狀態與它的掃描在同一個分片，交易留在單一分片內 |
| 商家查詢 | 依商家 ID 分片的全域索引，從掃描事件非同步更新 | 商家查詢量大，廣播太貴；商家 API 文件寫明「新建立的包裹最多落後幾秒才查得到」 |
| 站點的待派件清單 | 每個分片的本地索引，查詢時問 4 個分片 | 派件需要即時的資料，不能落後；分片只有 4 組，廣播的成本可以接受 |
| 路由 | 分片對照表存在設定服務，每台 API 快取一份；搬移時舊分片回應「已搬走」，API 重新讀取對照表 | 查詢模式單純，幾乎都帶包裹 ID |
| 位置歷史 | 不分片，維持 1-1 的依天分割 | 只保留 90 天，量沒有成長到一台裝不下 |

站點清單選本地索引、商家查詢選全域索引，判斷依據是兩個問題：能不能接受落後？要問幾個分片？

為什麼不直接換成分散式 SQL：查詢幾乎都帶包裹 ID，跨分片的交易幾乎沒有，每個分片仍是團隊熟悉的 PostgreSQL。代價是全域索引、搬移流程、跨分片查詢都要自己做；如果跨分片的需求越來越多，再評估 Citus 或分散式 SQL。

## 複查情境

### 1. 依時間分片的位置資料（物流）

有人提議：位置資料依時間戳記的範圍分片，「查某個時段的軌跡只要查一個分片」。上線後，每個時刻都只有一個分片在寫入，其他分片閒著。

<details>
<summary>參考答案</summary>

時間是遞增的 key，所有新寫入都落在最新的那個範圍，等於只有一台機器在工作。

修法：用（司機 ID, 時間）當 key，依司機 ID 決定分片、分片內依時間排序。寫入分散到各分片，查某位司機某個時段的軌跡仍是一段連續的範圍。代價是「某個時段所有司機的位置」要問每一個分片，這種查詢該去分析系統做。

</details>

### 2. 演唱會散場（共享機車）

附近車輛的查詢依地理格子分片。演唱會散場時，三萬人同時查同一個格子，那個分片的 CPU 滿載，鄰近格子的查詢也一起變慢。

<details>
<summary>參考答案</summary>

這是讀取的熱點，而且是可以預期的。單一個 key 很熱時，再多分片也沒用。

修法：熱格子的讀取加快取或副本，用短時間的快取吸收重複的查詢，車輛位置晚幾秒更新沒關係；把格子切細，讓一個熱點分散到好幾個格子。大型活動的散場時間事先知道，可以先把熱格子搬到獨立的節點、預熱快取。

</details>

### 3. 從 4 台加到 5 台（電子錢包）

錢包依 `hash(會員 ID) % 4` 分到四台資料庫。加第五台時，工程師估算幾乎每一筆資料都要搬，搬移期間還得停止寫入。

<details>
<summary>參考答案</summary>

對節點數取餘數，N 一改，大部分 key 的位置都會變：4 變 5 時，只有約五分之一的 key 留在原地。

修法：先切成固定數量的邏輯分片（例如 `hash(會員 ID) % 1024`），再用一張對照表記錄每個邏輯分片在哪一台。加機器時，只搬一部分邏輯分片，而且是整個分片一起搬；key 與邏輯分片的對應永遠不變。搬移時，先複製、追上增量，再短暫停寫並切換對照表，不必整個系統停機。

</details>

### 4. 剛建立的包裹查不到（物流）

商家呼叫建單 API 成功，馬上依商家查「今天的包裹」，卻找不到剛建的那一件，幾秒後才出現。

<details>
<summary>參考答案</summary>

商家查詢走的是非同步更新的全域索引，剛建立的包裹還沒寫進索引。這是讀己之寫（2-1）在分片系統裡的版本。

修法：建單回應裡就帶包裹 ID，查單一包裹時直接依 ID 到它的分片查，不經過索引；商家後台的畫面把剛建立的包裹先留在畫面上，不必等索引；API 文件寫清楚列表查詢的延遲。不建議改成同步更新索引：那需要跨分片交易，每一次建單都會變慢。

</details>

### 5. 一家企業的月底結算拖慢大家（電子錢包）

錢包開始替企業發員工福利點數，所有企業共用同一組分片。一家大企業每月底一次發放十萬名員工的點數，那段時間所有會員的付款都變慢。

<details>
<summary>參考答案</summary>

所有租戶共用資源，一個租戶的尖峰影響所有人。

修法：大租戶的批次作業限速，或排在離峰時段；大租戶放在專屬的分片或 cell，小租戶共用；路由層記錄每個租戶屬於哪個 cell。cell 也讓故障的影響範圍變小。但要記得：路由到正確的 cell，不代表有權限讀那些資料，每個查詢仍然要帶租戶條件。

</details>

### 6. 自動再平衡引發連鎖（物流）

分片的管理工具開啟了全自動模式：節點 30 秒沒回應就視為故障，自動把它的分片搬到其他節點。某天一個節點因為磁碟變慢而回應遲緩，接著三個節點陸續被判定故障，最後整個叢集都在搬資料。

<details>
<summary>參考答案</summary>

慢節點被判定故障，開始搬它的分片；搬移本身要複製大量資料，占滿其他節點的磁碟與網路，它們也開始變慢、被判定故障，再觸發更多搬移。

修法：故障偵測與再平衡分開。偵測到故障時先切換到既有的副本（2-1），不要立刻搬資料；搬移計畫由人確認後執行，而且限速；同一時間只搬少數分片。

</details>

## 設計：共享機車的多城市分片

條件（虛構）：

- 從台北擴展到台中、高雄，兩年內要進一個海外城市
- 車輛、騎乘、站點營運的資料都屬於某個城市；車不會跨城市移動
- 會員可以在任何城市騎車；會員的帳號、付款方式、騎乘紀錄要跨城市查得到
- 海外城市的法規要求當地居民的個資存在當地
- 任何一個城市的系統故障，不能影響其他城市

題目：依什麼分片？會員資料與騎乘資料要放在一起嗎？「我的騎乘紀錄」怎麼查？海外城市怎麼處理？

<details>
<summary>參考解</summary>

**城市就是 cell**

- 每個城市一個 cell：車輛狀態、騎乘、營運資料、附近車輛的查詢都在 cell 內，一個城市故障不影響其他城市
- 城市內再依車輛 ID 雜湊分片（如果一個 cell 的量超過一台資料庫）
- 前面一層路由：依車輛所在的城市把請求送到對的 cell

**會員是全域服務**

- 會員帳號與付款方式依會員 ID 雜湊分片，所有城市共用
- 開始騎乘時，cell 向會員服務確認身分與付款方式；會員服務短暫故障時，已在騎乘中的行程不受影響

**我的騎乘紀錄：全域索引**

- 騎乘記錄在城市的 cell 裡；另外維護一份依會員 ID 分片的索引（會員 → 騎乘 ID 與城市），從騎乘事件非同步更新
- 「我的騎乘紀錄」先查索引，再到各城市取詳細資料；剛結束的騎乘可能晚幾秒出現

**海外城市**

- 海外 cell 部署在當地；當地居民的會員資料存在當地的會員服務分片，路由依會員的居住地決定
- 跨區域的查詢（台灣會員在海外騎車）只傳必要的欄位，個資不出境

**條件改變時**

- 車可以跨城市（例如兩個城市相鄰）：cell 的邊界改成營運區域，跨區的騎乘歸屬開始的區域
- 會員數小到一台資料庫裝得下：會員服務不必分片，只要複製

</details>

資料拆到很多台之後，下一個問題是並發：雙十一當晚，兩位客服同時把同一件包裹改派給不同的司機，兩個交易都成功了，包裹卻同時出現在兩位司機的清單上。Part 3 進入併發，下一篇：[交易與隔離等級](/post/ddia/transactions-isolation/)，從這件事說起。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 7 章（延伸閱讀；社群中譯：[第 7 章](https://ddia.vonng.com/ch7/)）
- Apache Cassandra 文件：[cassandra.yaml（partitioner、num_tokens）](https://cassandra.apache.org/doc/latest/cassandra/managing/configuration/cass_yaml_file.html)
- Apache HBase，[Reference Guide（hbase.hregion.max.filesize）](https://hbase.apache.org/book.html)
- AWS 文件：[DynamoDB global secondary indexes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html)、[Burst and adaptive capacity](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/burst-adaptive-capacity.html)
- AWS Well-Architected，[Reducing the Scope of Impact with Cell-Based Architecture](https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/reducing-scope-of-impact-with-cell-based-architecture.html)
- Elasticsearch，[Index settings（index.number_of_shards）](https://www.elastic.co/docs/reference/elasticsearch/index-settings/index-modules)
- MongoDB 文件：[Sharding](https://www.mongodb.com/docs/manual/sharding/)、[Hashed Sharding](https://www.mongodb.com/docs/manual/core/hashed-sharding/)
- Citus 文件：[Concepts](https://docs.citusdata.com/en/stable/get_started/concepts.html)、[Configuration（citus.shard_count）](https://docs.citusdata.com/en/stable/develop/api_guc.html)
- Apache Kafka，[Apache Kafka 4.0.0 Release Announcement](https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/)
- PostgreSQL 文件：[Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html)
- David Karger 等，[Consistent Hashing and Random Trees](https://dl.acm.org/doi/10.1145/258533.258660)，STOC 1997
- John Lamping、Eric Veach，[A Fast, Minimal Memory, Consistent Hash Algorithm](https://arxiv.org/abs/1406.2294)，2014
