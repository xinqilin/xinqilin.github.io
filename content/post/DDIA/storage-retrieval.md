---
title: "儲存與檢索：LSM 與 B-tree、列式儲存，以及多維、全文與向量索引"
date: 2026-12-04
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 1-1：從月初報表拖垮查件說起，比較 log 結構與頁面導向兩類儲存引擎，說明列式儲存為何適合分析，以及多維、全文與向量索引各自解決哪一種查詢"
categories: ["DDIA"]
tags: ["DDIA", "Storage Engine", "LSM-Tree", "Columnar Storage", "PostgreSQL"]
---

> **DDIA 系列** Part 1-1｜上一篇：[資料系統的取捨](/post/ddia/data-system-tradeoffs/)｜下一篇：[資料模型與查詢](/post/ddia/data-models/)｜[系列地圖](/post/ddia/data-system-tradeoffs/#系列地圖)
>
> 建議先讀：[Part 0 資料系統的取捨](/post/ddia/data-system-tradeoffs/)。B-tree 與 LSM 的放大計算見 System Design 系列的 [B-Tree vs LSM-Tree](/post/systemdesign/btree-vs-lsm/)，這篇只講到能比較兩者為止。

## 精華

Part 0 的最後，物流平台把營運報表留在主資料庫上。上線半年後，這筆債在一個月初的早上到期。

```diagram
title: 月初報表拖垮查件
row: DRV 司機 App | API 配送 API | DB PostgreSQL
row: CS 客服與收件人 | COL 列式資料庫 | RPT 營運報表
step: 平常的一天
  上線半年，掃描事件累積到兩億多筆，司機位置將近八億筆。查件只讀幾列，常用的資料頁都在記憶體裡，p99 約 120 毫秒。
DRV => API: 位置與掃描
API => DB: 每秒約 150 筆
CS -> API: 查件
step: 月初跑報表
  早上九點，營運跑上個月各站點的準時送達率。配送紀錄表在日期欄位上沒有索引，半年來兩千七百萬列、每列三十幾個欄位，全部要讀一遍，再依站點彙總。
RPT -> DB: 掃整張表 [danger]
note DB: 磁碟與 CPU 被占滿 [danger]
step: 查件跟著變慢
  查件需要的資料頁只要有一頁不在記憶體裡，就得排在報表後面等磁碟。查件的 p99 升到 2.5 秒，客服電話開始響。
CS -> API: 查件 2.5 秒 [danger]
API -> DB: 等磁碟 [danger]
step: 把兩種工作分開
  他們沒有換一台更大的機器，而是把分析搬走：每小時把新的配送紀錄匯出到列式資料庫，報表改查那邊。主資料庫只服務交易型的讀寫。
DB -> COL: 每小時匯出
RPT -> COL: 改查這裡 [ok]
CS -> API: 查件 [ok]
```

事後檢討時，平台組發現問題不在機器不夠大，而在同一種儲存格式被要求做兩種相反的事。這一篇的精華是四句話：

- **儲存引擎分兩類**：log 結構的引擎（LSM）只追加、在背景合併，寫入便宜，讀取與空間要靠 Bloom filter 和 compaction 補回來；頁面導向的引擎（B-tree）原地更新固定大小的頁，讀取穩定，每次寫入都要改頁面並先寫 WAL
- **分析要用列式儲存**：分析查詢掃很多列、只讀幾個欄位。把同一欄存在一起，就能只讀需要的欄、壓縮得很小、一次處理一整批值
- **索引是為某一種查詢預先排好的資料**：單欄、多維、全文、向量各有各的結構，每多一個索引，每次寫入就多付一次
- **選引擎從存取模式出發**：讀寫比例、點查詢還是範圍掃描、資料多久過期，而不是產品名稱

## 重點

### Log 結構：只追加，再合併

最簡單的資料庫是一個只追加的檔案：寫入就是在檔尾加一行，讀取就是找最後一次出現的 key。寫入快到不能再快，讀取卻要掃整個檔案。在記憶體裡放一個雜湊表，記住每個 key 在檔案裡的位置，讀取就快了；代價是 key 必須全部放得進記憶體，而且做不了範圍查詢。

LSM 的做法是讓檔案裡的 key **排好序**：

1. **memtable**：寫入先進記憶體裡一個有序的結構（跳躍串列或平衡樹），同時追加到 WAL，當機後用它重建 memtable
2. **SSTable**：memtable 到一定大小，就整批寫成一個依 key 排序、之後不再修改的檔案。因為有序，檔案只要每隔一段放一個索引項（稀疏索引）就能定位
3. **讀取**：先查 memtable，再由新到舊查各個 SSTable，找到就停
4. **Bloom filter**：每個 SSTable 附一個 Bloom filter，它能確定「這個 key 不在這個檔案裡」，讓查詢跳過大部分檔案。RocksDB 的文件指出，每個 key 約 10 bits 時，誤判率約 1%
5. **compaction**：背景把多個 SSTable 合併成新的，丟掉被覆蓋的舊值。刪除寫的是一筆墓碑（tombstone），要等 compaction 把它和舊值一起清掉，空間才真的釋放

| 保證 | 不保證 |
|---|---|
| 寫入是循序的，可以承受很高的寫入量 | 讀取延遲穩定：compaction 跟不上時，要查的檔案變多 |
| 檔案寫完就不再修改，當機時寫到一半的檔案丟掉、用 WAL 重來即可 | 刪除立刻釋放空間 |

compaction 有分層（leveled，RocksDB 的預設）與依大小分批（size-tiered）兩類策略，前者讀取與空間比較省，後者寫入比較省。三種放大的計算見 [B-Tree vs LSM-Tree](/post/systemdesign/btree-vs-lsm/)。

### 頁面導向：B-tree

B-tree 把資料切成固定大小的頁（PostgreSQL 預設 8 kB，InnoDB 預設 16 KB），頁與頁組成一棵樹：上層的頁放著 key 的範圍與子頁的位置，一路往下到存放資料（或資料位置）的葉節點。每一頁可以指向幾百個子頁，所以就算是數億列的表，通常也只有三到四層，查一個 key 只要讀三四頁。

更新是**原地**的：找到 key 所在的頁，改完寫回去；頁滿了就分裂成兩頁，再更新上層。原地改寫的風險是當機時一頁只寫了一半，所以所有修改都先寫進 **WAL**，重啟時重放。PostgreSQL 更進一步：checkpoint 之後第一次修改某一頁時，把整頁內容寫進 WAL（`full_page_writes`），以防磁碟上那一頁只寫了一半。

| 保證 | 不保證 |
|---|---|
| 每個 key 只在一個位置，點查詢與範圍查詢的成本可以預測 | 寫入便宜：每次寫入都要改頁、寫 WAL，還可能分裂頁面 |
| 容易在 key 的範圍上加鎖，適合交易 | 空間緊湊：分裂與刪除會留下沒用滿的頁 |

B+Tree 的結構、聚簇索引與複合索引見 [Index 與 B+Tree](/post/systemdesign/index-btree/)。

### 兩類引擎比較

| 面向 | LSM | B-tree |
|---|---|---|
| 寫入 | 循序追加，背景批次合併 | 原地改頁，比較多隨機寫 |
| 點查詢 | 可能要查好幾個檔案，靠 Bloom filter 跳過 | 固定三到四層 |
| 範圍查詢 | 要合併多個檔案的結果 | 葉節點相鄰，循序讀 |
| 空間 | 舊值與墓碑等 compaction 清掉 | 頁面有沒用滿的空間 |
| 延遲抖動的來源 | compaction 和前景請求搶 I/O | 頁分裂、checkpoint |
| 代表 | RocksDB、Cassandra、ScyllaDB、HBase | PostgreSQL、MySQL InnoDB、SQLite |

SSD 讓隨機寫入不像在傳統硬碟上那麼貴，但沒有讓差異消失：SSD 內部以很大的區塊為單位抹除，零散的小寫入會讓 SSD 自己的垃圾回收更忙、磨損更快。

### 索引裡放什麼

索引找到 key 之後，資料本身放在哪裡，有三種做法：

- **heap 檔**：資料列放在沒有排序的堆積檔裡，每個索引都指向資料列的位置。PostgreSQL 是這種
- **聚簇索引**：資料列直接放在主鍵索引的葉節點，次要索引存的是主鍵。MySQL InnoDB 是這種，所以透過次要索引查資料，要再走一次主鍵索引
- **覆蓋索引**：在索引裡多放幾個欄位，查詢只需要這些欄位時，就不必回頭讀資料列

每多一個索引，每次寫入就多維護一個結構。索引是用寫入成本換讀取速度，不是免費的加速。

### 全部放進記憶體

Redis、Memcached 與一些記憶體資料庫把資料全放在記憶體裡。它們快，主要不是因為不用讀磁碟，磁碟型資料庫的熱資料本來就在記憶體裡；省下的是把資料編碼成磁碟格式、管理緩衝區的成本。Harizopoulos 等人把一個傳統資料庫引擎的交易處理拆開來量，大部分時間花在緩衝區管理、日誌、鎖與 latch 上，而不是處理資料本身。

記憶體資料庫要持久，一樣要寫日誌、定期做快照或複製到其他機器；差別在讀取永遠不碰磁碟。

### 列式儲存

平台組要搬走的報表長這樣。`deliveries` 每件包裹一列，有三十幾個欄位（收件人、地址、尺寸、重量、代收金額、簽收照片網址……），這個查詢只用到其中四個：

```sql
SELECT station_id,
       avg(CASE WHEN delivered_at <= promised_at THEN 1 ELSE 0 END) AS on_time_rate
FROM deliveries
WHERE delivered_on BETWEEN DATE '2026-05-01' AND DATE '2026-05-31'
GROUP BY station_id;
```

一列一列存的表，讀這四個欄位時，其他三十幾個欄位也得跟著從磁碟讀上來。列式儲存的做法：

- **每欄分開存**：每個欄位一個檔案（或一段），所有欄位都依同樣的列順序排列，第 N 個值都屬於第 N 列。查詢只讀它需要的那幾欄
- **壓縮**：同一欄的值很相似。站點只有 40 種，用字典編碼把每個值換成一個小整數；排序後相同的值連在一起，再用 run-length 編碼存成「站點 7，連續 3,800 次」
- **排序**：整張表選一組排序鍵。最常用來篩選的欄位放前面，篩選時能跳過大段資料，壓縮效果也最好；後面的欄位只在前面的值相同時才有序
- **寫入**：在有序的欄位檔中間插入一列很貴，所以列式資料庫的寫法跟 LSM 很像：先在記憶體累積一批，排序後寫成新的不可變檔案，背景再合併
- **向量化執行**：查詢引擎一次處理一整批值（例如一千個站點代碼），而不是一次一列，迴圈緊湊，CPU 快取與 SIMD 指令都用得上。另一條路是把查詢編譯成機器碼。兩者都是為了降低每一列的額外成本

Cassandra、HBase 這類「寬欄」（wide-column）資料庫，名字裡有 column，但資料是依列存放的，不是列式儲存。

還有一種更直接的做法：**materialized view 與資料立方體**，把常用的彙總先算好存起來，查詢直接讀結果。代價是彈性，只能回答事先算好的問題，資料寫入時還要跟著維護。

### 雲端倉儲與物件儲存

現在的分析系統常把資料放在物件儲存上：資料是一堆 Parquet 這類列式檔案，上面用表格格式（Iceberg、Delta Lake）記錄哪些檔案屬於哪張表、哪個版本，不同的查詢引擎（Spark、Trino、DuckDB、雲端倉儲）讀同一份資料。儲存便宜、幾乎沒有上限，運算用的時候才開。

### 多維索引

「找出這個座標 3 公里內的司機」要同時對經度與緯度做範圍查詢。在 (lat, lng) 上建複合索引沒有用：索引只能用第一個欄位縮小範圍，緯度符合的那一長條裡，經度還得一筆一筆過濾。

兩種常見做法：

- **空間填充曲線**：把二維座標轉成一維的值（geohash、Z-order、Hilbert 曲線），附近的點大多得到相近的值，一般的 B-tree 或 LSM 就能存。代價是格子邊界兩側的點，值可能差很遠，查詢要多看幾格
- **R-tree**：把附近的點分組，用包住它們的矩形建成一棵樹，查詢時只走和查詢範圍重疊的矩形。PostGIS 的空間索引就是在 GiST 上實作的 R-tree

多維不只用在地理：(日期, 溫度)、(價格, 評分) 這類要同時對兩個欄位做範圍篩選的查詢也一樣。geohash 的實際行為見 [Geohash 與地理索引](/post/systemdesign/geohash/)。

### 全文索引

關鍵字搜尋用的是**倒排索引**：把每份文件拆成詞，對每個詞記下它出現在哪些文件裡（posting list）。查「台中 南屯」就是取兩個詞的 posting list 做交集。Lucene（Elasticsearch 底下的程式庫）把索引存成不可變的 segment、在背景合併，跟 LSM 是同一個想法。中文斷詞與相關性排序見 [全文搜尋與倒排索引](/post/systemdesign/full-text-search/)。

### 向量索引

全文索引比對的是字面。「同一個意思、不同寫法」要靠向量：

- **embedding**：用模型把一段文字（或一張圖）轉成幾百到上千維的向量，意思相近的內容，向量也相近，通常用餘弦相似度或內積衡量
- **精確搜尋**：把查詢向量和每一個向量逐一比較，資料量一大就太慢
- **IVF**：先把向量分成若干群，每群有一個中心；查詢時只搜尋離查詢最近的幾群。搜幾群是速度與準確度之間的旋鈕
- **HNSW**：把向量連成多層的鄰近圖，上層稀疏、下層密集。查詢從最上層開始，每一步都走向更接近目標的鄰居，再一層一層往下。pgvector 用 `hnsw.ef_search`（預設 40）控制搜尋時保留多少候選

| 保證 | 不保證 |
|---|---|
| 很快找到「大概最相近」的一批 | 找到的就是真正最近的那幾個（這是近似搜尋） |
| 可以和一般欄位放在同一個資料庫裡 | 加上 WHERE 條件後仍回傳足夠的筆數：pgvector 的過濾發生在索引掃描之後 |

## 架構

### 真實系統用的結構

| 系統 | 結構 | 值得知道的細節 |
|---|---|---|
| PostgreSQL | heap 檔加 B-tree，另有 GIN、GiST、BRIN 等索引 | 預設 8 kB 頁；`VACUUM` 回收的空間留給同一張表重用，不還給作業系統 |
| MySQL InnoDB | 聚簇 B+Tree | 預設 16 KB 頁；次要索引存主鍵 |
| RocksDB | LSM | 預設分層 compaction；是許多系統的底層儲存，例如 MyRocks、TiKV、Kafka Streams 的狀態儲存 |
| Cassandra、ScyllaDB | LSM | 依 partition key 分散到節點，partition 內依 clustering key 排序 |
| ClickHouse | 列式（MergeTree） | 每個 part 依排序鍵排好；每 8,192 列一個稀疏索引項；背景合併 part |
| Parquet | 列式檔案格式 | 檔案分成 row group，每個 row group 裡每欄一個 column chunk，再分成 page；支援字典與 RLE 編碼 |
| Lucene、Elasticsearch | 倒排索引 | 不可變的 segment，背景合併 |
| pgvector | HNSW、IVFFlat | 近似搜尋；0.8.0 起可以開啟 iterative index scan，補足過濾後不夠的筆數 |

### 物流平台的決定

事故之後，平台組把每一種資料的存取模式寫下來，再決定它放哪裡：

| 資料 | 存取模式 | 決定 |
|---|---|---|
| 包裹、掃描事件 | 點查詢與少量範圍查詢，在交易裡寫入 | 留在 PostgreSQL（B-tree） |
| 司機最新位置 | 每位司機一列、每 10 秒覆寫一次、派件時依位置找人 | 新增一張只有 1,200 列的表，建 PostGIS 空間索引 |
| 司機位置歷史 | 只追加、依時間範圍查、90 天後不要了 | 依天分割的表，`recorded_at` 用 BRIN 索引，過期時整個分割刪掉 |
| 營運報表 | 掃一整個月、只讀幾個欄位 | 每小時匯出到 ClickHouse，排序鍵依最常用的篩選條件決定 |
| 收件地址比對 | 同一個地址的不同寫法 | 地址的 embedding 存進 pgvector，用 HNSW 找候選，再用規則確認 |

BRIN 對每一段連續的資料頁只存一份摘要（例如最小值與最大值），索引非常小。資料依時間追加時，時間欄位的值和資料的實體位置一致，正好是它擅長的情況。

```mermaid
flowchart LR
  APP["司機 App"] --> API["配送 API"]
  API --> PG[("PostgreSQL<br/>包裹、掃描、最新位置、位置歷史")]
  API --> R[("Redis<br/>查件快取")]
  PG -->|每小時匯出| CH[("ClickHouse<br/>營運報表")]
  PG -->|同步| ES[("Elasticsearch<br/>客服搜尋")]
```

會議上有人提議把位置歷史搬到 Cassandra，理由是「寫入量大」。實際算一下：尖峰每秒幾百筆、每筆約 200 bytes，還不到每秒 0.1 MB。換引擎帶來的是一套新的維運、備份與故障模式，換到的寫入能力現在用不到。他們記下重新評估的條件：寫入量成長十倍以上，或需要多個地區同時寫入。

## 複查情境

### 1. 位置歷史表越寫越慢（物流）

位置歷史表剛建立時，用 UUIDv4 當主鍵。資料到了幾億列，寫入延遲慢慢升高，WAL 的量還比寫進去的資料大好幾倍。

<details>
<summary>參考答案</summary>

UUIDv4 是隨機的，每一筆新資料都落在主鍵 B-tree 的任意一個葉頁。要修改的頁散在整棵樹上，記憶體放不下時就得讀磁碟；而 PostgreSQL 在 checkpoint 之後第一次修改某一頁時會把整頁寫進 WAL，隨機插入碰到的頁很多，整頁的映像也就很多。

改用依時間遞增的 key（UUIDv7 或自增序號），新資料都落在最右邊的少數幾頁。再想一步：這張表只依時間範圍查，其實不需要主鍵索引，BRIN 就夠了。UUIDv7 見 [分散式 ID](/post/systemdesign/distributed-id/)。

</details>

### 2. 刪了資料，磁碟卻沒有變小（物流）

位置歷史還沒分割之前，每晚跑一次 `DELETE FROM driver_locations WHERE recorded_at < now() - interval '90 days'`。一個月後磁碟用量沒有下降，刪除那段時間的寫入還會變慢。

<details>
<summary>參考答案</summary>

PostgreSQL 的 `DELETE` 只是把列標記為過期，`VACUUM` 之後空間留給同一張表重用，不還給作業系統（除非表尾整頁都空了）；`VACUUM FULL` 會重寫整張表，期間持有 `ACCESS EXCLUSIVE` 鎖。大量刪除本身也會產生大量的 WAL，以及之後的索引清理。

依時間分割之後，過期資料就是刪掉一個分割，幾乎沒有成本。LSM 引擎的對應問題是墓碑：刪除先寫墓碑，空間要等 compaction 才釋放，有大量過期資料時要挑適合的 compaction 策略。

</details>

### 3. 找附近的車很慢（共享機車）

車輛位置存在 Cassandra，partition key 是 `vehicle_id`。查某一台車最近的位置很快，但 App 的「附近 500 公尺內的車」要掃很多 partition，車越多越慢。

<details>
<summary>參考答案</summary>

LSM 引擎的資料依 key 排序，只有一個維度；依車輛分區的資料，回答不了依位置的查詢。附近的車是另一種存取模式，需要另一種結構：最新位置只有幾萬列、一直在變，適合放進記憶體裡的空間索引（例如 Redis GEO，它把經緯度交錯編碼成 geohash 式的整數，存在 sorted set 裡）或 PostGIS；歷史軌跡留在 Cassandra 依車輛查。

同一份資料為了兩種查詢存兩份，其中一份就是衍生資料。

</details>

### 4. 換到唯讀副本還是很慢（電子錢包）

分析師不能在主資料庫跑商家月結之後，改到唯讀副本上跑。主資料庫不受影響了，但查詢本身要跑四十分鐘。

<details>
<summary>參考答案</summary>

副本用的是和主資料庫一樣的格式，一列一列存。一筆交易紀錄有幾十個欄位，月結只用到商家、金額、時間三個，卻要把整列讀上來，也沒有依欄位的壓縮。

換成列式儲存：定期把交易匯出到列式資料庫或 Parquet 檔，只讀三個欄位，壓縮後的資料量小很多，彙總也能向量化執行。副本上長時間的查詢還可能和複寫互相干擾，2-1 會談到。

</details>

### 5. ClickHouse 依站點篩選很慢（物流）

報表搬到 ClickHouse 時，排序鍵設成 `(delivered_at, station_id)`。「上個月全站的準時率」幾秒就跑完，但「某個站點過去一年的趨勢」反而要掃很久。

<details>
<summary>參考答案</summary>

`delivered_at` 是精確到秒的時間，幾乎每一列都不一樣。第二個排序欄位只在第一個欄位相同時才有序，所以 `station_id` 在整張表裡幾乎是亂的，稀疏索引沒辦法跳過資料，只能讀完一整年的 `station_id` 欄。ClickHouse 的文件也建議排序鍵的欄位依基數由低到高排，前一個欄位的基數越低，後一個欄位的篩選才越有效。

改成 `(station_id, delivered_on)`：站點只有 40 種，放在前面；日期取代精確時間。依站點和依日期的篩選都能跳過大段資料。如果兩種查詢差異更大，就為另一種排序另外存一份（ClickHouse 的 projection 或 materialized view）。

</details>

### 6. 加上站點條件後，相似地址不見了（物流）

地址比對的查詢是 `ORDER BY embedding <=> $1 LIMIT 10`。加上 `WHERE station_id = 12` 之後，常常只回來兩三筆，有時一筆都沒有。

<details>
<summary>參考答案</summary>

HNSW 是近似搜尋，索引掃描只會走出 `ef_search` 個候選（預設 40），過濾在那之後才套用。全台有 40 個站點，候選裡屬於站點 12 的平均只有一筆左右。

解法：pgvector 0.8.0 起可以開啟 iterative index scan，候選不夠時繼續掃；或調大 `hnsw.ef_search`；過濾條件固定而且種類少時，替每個站點建一個 partial index，或依站點分割。近似索引的「近似」也包括這種情況。

</details>

## 設計：共享機車的位置資料

條件（虛構）：

- 2 萬輛車。騎乘中每 5 秒回報一次位置與電量，閒置時每 5 分鐘一次
- 尖峰約 6,000 輛同時在騎，平均約 2,000 輛
- App 要找附近可用的車：尖峰每秒數百次，p99 小於 200 毫秒
- 客服與保險要調出某台車某個時段的軌跡，軌跡保留一年
- 營運每週看各區的騎乘熱點與電量分布

先估算：

```text
尖峰寫入：6,000 輛 ÷ 5 秒 + 14,000 輛 ÷ 300 秒 ≈ 每秒 1,250 筆
每天：2,000 輛 × 17,280 筆 + 18,000 輛 × 288 筆 ≈ 4,000 萬筆
資料量：每筆約 80 bytes，每天約 3.2 GB，一年約 1.2 TB（未壓縮）
```

題目：每一種查詢用什麼儲存結構？資料怎麼在它們之間流動？

<details>
<summary>參考解</summary>

| 查詢 | 存取模式 | 結構 |
|---|---|---|
| 附近可用的車 | 2 萬列，一直被覆寫，依位置範圍查 | 記憶體裡的空間索引：Redis GEO，或 PostGIS 的 GiST 索引 |
| 某台車某時段的軌跡 | 只追加，依（車, 時間）範圍查，一年後過期 | LSM 表，例如 Cassandra，partition key 是（車, 日期）、clustering key 是時間，加上 TTL；或 PostgreSQL 依天分割加 BRIN |
| 各區熱點與電量分布 | 掃一週，只讀幾個欄位 | 每小時把軌跡寫成 Parquet，依日期與區域分區放在物件儲存，用 DuckDB 或雲端倉儲查 |

資料流向：車輛回報先寫進軌跡表（記錄系統），同時更新最新位置（衍生），每小時再匯出成 Parquet（衍生）。

**為什麼這裡可以考慮 LSM，物流平台卻不用**：每秒 1,250 筆小型追加寫入，單機 PostgreSQL 通常還應付得來，所以兩個選項都列出來。LSM 的好處是 TTL 過期便宜、需要時可以水平擴展；PostgreSQL 的好處是少養一套系統。確定車隊會成長到十倍以上，再傾向 LSM。

**條件改變時**

- 要即時的熱力圖，每分鐘更新：改用串流處理（5-2），不是每小時匯出
- 保險要求軌跡不可竄改：寫入後不能修改的儲存，例如開啟 Object Lock 的 S3
- 車隊擴大到 20 萬輛：寫入成長十倍，軌跡表要分片（2-2），附近的車也要依城市拆開

</details>

儲存格式的問題解決了。第二年，配送範圍擴到全台，包裹開始在轉運中心之間轉送、改派，資料的形狀從一張張的表變成一張路網。下一篇：[資料模型與查詢](/post/ddia/data-models/)。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 4 章（延伸閱讀；社群中譯：[第 4 章](https://ddia.vonng.com/ch4/)）
- Patrick O'Neil 等，[The Log-Structured Merge-Tree (LSM-Tree)](https://www.cs.umb.edu/~poneil/lsmtree.pdf)，Acta Informatica，1996
- Fay Chang 等，[Bigtable: A Distributed Storage System for Structured Data](https://research.google/pubs/bigtable-a-distributed-storage-system-for-structured-data/)，OSDI 2006
- Douglas Comer，[The Ubiquitous B-Tree](https://dl.acm.org/doi/10.1145/356770.356776)，ACM Computing Surveys，1979
- RocksDB Wiki：[RocksDB Bloom Filter](https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter)、[Compaction](https://github.com/facebook/rocksdb/wiki/Compaction)
- PostgreSQL 文件：[Database Page Layout](https://www.postgresql.org/docs/current/storage-page-layout.html)、[Write Ahead Log 設定](https://www.postgresql.org/docs/current/runtime-config-wal.html)、[Routine Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html)、[VACUUM](https://www.postgresql.org/docs/current/sql-vacuum.html)、[BRIN Indexes](https://www.postgresql.org/docs/current/brin.html)
- MySQL 8.4 Reference Manual：[InnoDB Startup Options and System Variables](https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html)（`innodb_page_size`）
- Stavros Harizopoulos 等，[OLTP Through the Looking Glass, and What We Found There](https://dl.acm.org/doi/10.1145/1376616.1376713)，SIGMOD 2008
- Mike Stonebraker 等，[C-Store: A Column-oriented DBMS](https://www.vldb.org/archives/website/2005/program/paper/thu/p553-stonebraker.pdf)，VLDB 2005
- Peter Boncz 等，[MonetDB/X100: Hyper-Pipelining Query Execution](https://www.cidrdb.org/cidr2005/papers/P19.pdf)，CIDR 2005
- Apache Parquet：[File Format](https://parquet.apache.org/docs/file-format/)、[Encodings](https://parquet.apache.org/docs/file-format/data-pages/encodings/)
- ClickHouse 文件：[MergeTree](https://clickhouse.com/docs/engines/table-engines/mergetree-family/mergetree)、[A Practical Introduction to Primary Indexes](https://clickhouse.com/docs/guides/best-practices/sparse-primary-indexes)
- Antonin Guttman，[R-Trees: A Dynamic Index Structure for Spatial Searching](https://dl.acm.org/doi/10.1145/602259.602266)，SIGMOD 1984
- PostGIS：[Spatial Indexing](https://postgis.net/workshops/postgis-intro/indexing.html)
- Redis 文件：[GEOADD](https://redis.io/docs/latest/commands/geoadd/)
- Yu. A. Malkov、D. A. Yashunin，[Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs](https://arxiv.org/abs/1603.09320)
- [pgvector](https://github.com/pgvector/pgvector)（README：索引類型、`hnsw.ef_search`、過濾與 iterative index scan）
