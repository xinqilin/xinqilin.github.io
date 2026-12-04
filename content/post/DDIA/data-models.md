---
title: "資料模型與查詢：關聯、文件、圖與事件，模型決定哪些問題好問"
date: 2026-12-04
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 1-2：從轉運中心停擺時查不出受影響的包裹說起，比較關聯、文件、圖與事件溯源四種資料模型，說明正規化的取捨、schema 放在讀或寫、遞迴與圖查詢，以及分析用的星型模型"
categories: ["DDIA"]
tags: ["DDIA", "Data Modeling", "Graph Database", "Event Sourcing", "PostgreSQL"]
---

> **DDIA 系列** Part 1-2｜上一篇：[儲存與檢索](/post/ddia/storage-retrieval/)｜下一篇：[編碼與演化](/post/ddia/encoding-evolution/)｜[系列地圖](/post/ddia/data-system-tradeoffs/#系列地圖)
>
> 建議先讀：[1-1 儲存與檢索](/post/ddia/storage-retrieval/)。各種資料庫怎麼選見 System Design 系列的 [SQL vs NoSQL](/post/systemdesign/sql-vs-nosql/)；CQRS 與 Event Sourcing 的 Spring 實作見 [CQRS](/post/architecture/cqrs/)。

## 精華

第二年，物流平台把配送範圍擴到全台，在桃園、台中、高雄設了三個轉運中心。包裹不再從站點直送，而是「站點 → 轉運中心 → 幹線 → 轉運中心 → 站點」，遇到天候或爆量還會改走別的轉運中心。路線變長之後，資料的形狀也變了。

```diagram
title: 台中轉運中心停擺的那個晚上
row: OPS 營運值班 | RT 路線服務 | DB PostgreSQL
row: HUB 台中轉運中心 | . | CS 客服
step: 分揀機故障
  晚上十點，台中轉運中心的分揀機故障，預估停擺八小時。值班要在一小時內回答：今晚有哪些包裹會經過台中，好先改道。
note HUB: 停擺八小時 [danger]
OPS -> RT: 哪些包裹經過台中
step: 一站一站往下找
  路線沒有逐件存，而是一張路由表：每個轉運中心，對每個目的地區域的下一站。要知道包裹會不會經過台中，得從它目前的位置照著路由表一站一站往下走。路線服務在程式裡寫了迴圈，每走一站查一次，三十萬件包裹發出一百多萬次查詢，跑了四十分鐘。
RT -> DB: 每一站查一次 [danger]
step: 狀態也對不上
  同一時間客服接到電話：查件頁說包裹「已到台中」，掃描紀錄卻停在新竹。後台有一個「手動更新狀態」的功能，只改包裹表的狀態欄，不寫掃描事件。兩份資料各說各話，沒有人知道該信哪一份。
CS -> RT: 這件到底在哪
note DB: 狀態與掃描不一致 [danger]
step: 換成適合的模型
  事後，路線查詢改成一條遞迴 SQL，讓資料庫自己沿著路由表走完，四十分鐘變成兩秒。包裹狀態改成只能由掃描事件推導，手動更正也要寫成一筆更正事件。
RT -> DB: 一條遞迴查詢 [ok]
RT --> OPS: 兩秒列出名單 [ok]
```

兩個問題的根源一樣：資料的形狀變了，模型沒有跟著變。這一篇的精華：

- **模型決定哪些問題好問**：一次讀完的樹狀資料適合文件；有多對一、多對多關係的適合關聯；關係本身就是重點、要走不定長度路徑的適合圖；要保留每一次變化的適合事件
- **正規化與反正規化是讀寫成本的交換**：反正規化產生的副本就是衍生資料，要有人負責同步
- **schema 不會消失**：不是在寫入時檢查（schema-on-write），就是在讀取時解讀（schema-on-read）
- **宣告式查詢把「怎麼做」交給資料庫**：遞迴 CTE、Cypher、SPARQL、Datalog 都是。在程式裡寫迴圈一筆一筆查，等於拿走了資料庫最佳化的機會

## 重點

### 關聯與文件

物件與資料表之間有一層落差（impedance mismatch）：程式裡的一張訂單是一個物件，裡面有包裹清單，每件包裹又有品項；存進關聯式資料庫要拆成三張表，讀出來再組回去。ORM 幫你做這件事，但也很容易一不小心發出 N+1 次查詢（見 [JPA N+1](/post/database/jpa-n-plus-1/)）。

**一對多的樹，適合文件**。訂單、包裹、品項是一棵樹，而且通常整棵一起讀。存成一份 JSON 文件，一次讀取就拿到全部，不必 join。

**多對一、多對多，適合關聯**。每件包裹都屬於某個站點、某個商家、某位司機。如果在每件包裹的文件裡直接寫站點名稱，站點改名時就要改幾百萬份文件；存站點的 ID、名稱只存一份，這就是正規化。文件資料庫也能做 join（MongoDB 的 `$lookup` 是 left outer join，限同一個資料庫），但它不是這類資料庫的強項，很多時候 join 會被搬到應用程式裡做。

| 做法 | 寫入 | 讀取 | 代價 |
|---|---|---|---|
| 正規化：存 ID，資料只有一份 | 改一個地方 | 需要 join | 讀取時要組合 |
| 反正規化：把常讀的值複製一份 | 要改所有副本 | 一次讀到 | 副本是衍生資料，同步失敗就不一致 |

**schema 放在寫入或讀取**。關聯式資料庫在寫入時檢查 schema；文件資料庫常被說成「沒有 schema」，其實是把 schema 放到讀取的程式裡：舊文件少了某個欄位，讀的人要自己處理。兩者的差別在改 schema 的時候最明顯：

- PostgreSQL 新增欄位時，如果預設值是常數這類不會變的值，只會記在表的中繼資料裡，不必重寫既有的列；MySQL 8.4 新增欄位預設也是 `INSTANT`，只改中繼資料
- 改欄位型別、或預設值每次都不一樣（例如 `clock_timestamp()`），就要重寫整張表
- schema-on-read 不需要遷移，但每一段讀資料的程式都要知道所有版本的格式

**資料局部性**。文件是整份存在一起的，整份讀時很快；但只改一個小欄位也要重寫整份，文件一直長大會越來越慢（MongoDB 單一文件上限是 16 MiB）。關聯式資料庫也有局部性的做法，例如 Spanner 的 interleaved table，把子表的列實體上存在父列旁邊。

**兩種模型在靠攏**。PostgreSQL 的 `jsonb` 欄位可以建 GIN 索引，支援 `@>` 這類包含查詢；MySQL 也有 JSON 型別；文件資料庫則補上了 join 與交易。現在的問題通常不是選哪一種資料庫，而是在同一個資料庫裡，哪些資料用哪種形狀存。

### 分析用的模型：星型與寬表

分析資料常整理成**星型模型**：中間一張**事實表**，每一列是一個發生過的事件（一次配送），旁邊是**維度表**（站點、商家、司機、日期），事實表用 ID 參照它們。維度表再正規化下去就是雪花模型。列式資料庫（1-1）掃描很快，join 相對昂貴，所以也常見把維度直接展開成一張寬表（one big table）：一件包裹一列，站點名稱、所屬區域、商家類別都是欄位。代價和反正規化一樣：維度一改，整張寬表要重算。

### 圖模型

**屬性圖**由頂點與邊組成，兩者都有標籤與屬性；任何頂點都能和任何頂點相連，而且可以雙向走訪。圖其實可以用兩張表存：一張頂點、一張邊，邊表在起點與終點上各建索引。難的不是存，而是查**不定長度的路徑**：「從這裡出發，走幾步都可以，會不會經過台中？」

關聯式資料庫用**遞迴 CTE** 回答這種問題，這是 SQL:1999 加進標準的。平台事後改寫的路線查詢長這樣：

```sql
WITH RECURSIVE path(package_id, hub, dest_region, hops) AS (
    SELECT p.id, p.current_hub, p.dest_region, 0
    FROM packages p
    WHERE p.status = 'IN_TRANSIT'
  UNION ALL
    SELECT path.package_id, r.next_hub, path.dest_region, path.hops + 1
    FROM path
    JOIN routes r ON r.hub = path.hub AND r.dest_region = path.dest_region
    WHERE path.hops < 10          -- 路由表設錯形成環時，避免無限遞迴
)
SELECT DISTINCT package_id FROM path WHERE hub = 'TXG';
```

到了目的地的轉運中心，路由表沒有下一站，遞迴就停了。圖查詢語言把同樣的事寫得更直接，例如 Cypher 用 `-[:LINE*1..4]->` 表示「沿著 LINE 邊走 1 到 4 步」：

```cypher
MATCH route = (:Hub {code: 'HSZ'})-[:LINE*1..4]->(:Hub {code: 'KHH'})
RETURN route
```

幾個相關的標準與語言：

- **Cypher**：Neo4j 發展的宣告式圖查詢語言，透過 openCypher 開放規格
- **GQL**：ISO/IEC 39075，2024 年 4 月發布的圖查詢語言國際標準
- **SQL/PGQ**：SQL:2023 新增的第 16 部分，讓 SQL 裡可以直接寫圖的模式比對
- **RDF 與 SPARQL**：另一種圖模型，所有資料都是「主詞、述詞、受詞」三元組，用 URI 命名，適合跨組織共用的知識圖；SPARQL 1.1 在 2013 年成為 W3C 推薦標準
- **Datalog**：用事實與規則描述資料，規則可以遞迴定義，例如「A 能到 C，如果 A 能到 B 而 B 能到 C」

**GraphQL 不是圖資料庫**。它是用戶端向伺服器要資料的查詢語言：用戶端描述想要的回應形狀，回應只包含用戶端要的內容。它不支援遞迴，也不是拿來任意搜尋的；伺服器要自己限制查詢深度與成本、逐欄位檢查權限。見 [REST、gRPC 與 GraphQL](/post/systemdesign/rest-grpc-graphql/)。

### 事件溯源與 CQRS

狀態對不上的那一晚，問題出在同一件事有兩個寫入的地方。**事件溯源**（event sourcing）的做法是只留一個：

- **事件是記錄系統**：每一筆都是已經發生的事實，用過去式命名（包裹已到站、已改派、地址已更正），只追加，不修改
- **目前狀態是投影**：把事件依序套用，就得到包裹現在的狀態。狀態可以整個丟掉，從事件重新算出來
- **CQRS**：寫入走事件，讀取走投影；同一串事件可以投影出好幾種讀取模型（查件頁、客服後台、報表），各自針對自己的查詢最佳化
- **命令與事件不同**：「改派到高雄」是命令，可能被拒絕；「已改派到高雄」是事件，已經發生了

| 保證 | 不保證 |
|---|---|
| 完整的歷程：任何時間點的狀態都能重建，稽核與除錯都靠它 | 讀取立刻看到最新狀態：投影非同步更新時會落後 |
| 事後可以加新的投影，用舊事件回填 | 事件格式可以隨便改：舊事件永遠要讀得懂（1-3） |
| 寫入只有一個地方 | 刪除容易：要刪個資時，不可修改的事件是個難題 |

事件累積很多之後，重播會變慢，常見做法是定期存一份快照，從快照之後的事件開始套用。

### 資料框、矩陣與陣列

資料分析與機器學習常用另一種形狀。**資料框**（pandas、Spark 的 DataFrame）看起來像表，但操作更像矩陣：整欄運算、轉置、樞紐。機器學習要的是**矩陣**，所以分類欄位要先轉成數字，例如 one-hot 編碼：40 個站點變成 40 個 0 或 1 的欄位。氣象、衛星影像這類多維網格資料，則有專門的**陣列資料庫**。

## 架構

### 真實系統用的模型

| 模型 | 代表 | 查詢方式 | 值得知道的細節 |
|---|---|---|---|
| 關聯 | PostgreSQL、MySQL | SQL，含遞迴 CTE | `jsonb` 與 JSON 欄位讓它也能存文件 |
| 文件 | MongoDB | 聚合管線（`$match`、`$group`、`$lookup`） | 單一文件上限 16 MiB；`$lookup` 只能 join 同一個資料庫 |
| 屬性圖 | Neo4j、Amazon Neptune、Apache AGE（PostgreSQL 擴充） | Cypher、GQL | 擅長不定長度的路徑與模式比對 |
| 三元組 | Amazon Neptune、Apache Jena | SPARQL | 用 URI 命名，適合跨組織的知識圖 |
| 事件 | Kafka，或一般資料庫裡只追加的表 | 依投影而定 | 事件格式要能演化 |
| 分析 | ClickHouse、雲端倉儲 | SQL | 星型模型或寬表 |

### 物流平台的決定

那一晚之後，平台組把每一種資料的形狀列出來：

| 資料 | 形狀 | 決定 |
|---|---|---|
| 包裹、站點、司機、商家 | 多對一 | 關聯表，彼此用 ID 參照 |
| 商家送來的原始訂單 | 每家格式不同的樹 | 原文存在 `jsonb` 欄位（schema-on-read）；配送需要的收件人、地址、尺寸抽出來存成一般欄位（schema-on-write） |
| 轉運路網 | 幾十個節點、幾百條邊的圖 | 留在 PostgreSQL：路由表加遞迴 CTE |
| 包裹狀態 | 一連串的變化 | 掃描事件是記錄系統；包裹表的狀態欄是投影，只能在寫入事件的同一個交易裡更新；手動更正寫成更正事件 |
| 報表 | 分析 | ClickHouse 寬表，一件包裹一列 |

```mermaid
flowchart LR
  SCAN["掃描與更正事件<br/>（記錄系統）"] -->|同一個交易| STATUS["包裹狀態欄<br/>（投影）"]
  SCAN -->|每小時匯出| WIDE["ClickHouse 寬表<br/>（投影）"]
  SCAN -->|同步| ES["客服搜尋<br/>（投影）"]
```

為什麼不買一套圖資料庫：路網只有幾十個轉運中心與站點群組，遞迴 CTE 兩秒就跑完，多一套系統的維運成本換不到東西。他們記下重新評估的條件：路網大到上萬個節點，或開始需要任意的模式比對（例如找出共用地址的可疑收件人群），或圖查詢變成主要的工作負載。

狀態欄沒有拿掉，因為查件與派件每秒要讀幾百次，每次都從事件重算太浪費。它留下來當投影，但寫入規則變了：不經過事件，就改不了狀態。

## 複查情境

### 1. 帳戶文件越來越大（電子錢包）

錢包用文件資料庫，每個帳戶一份文件，所有交易紀錄存在文件裡的陣列。兩年後，重度使用者的付款越來越慢，偶爾還會寫入失敗。

<details>
<summary>參考答案</summary>

沒有上限的一對多不該嵌進文件。每付一次款，整份文件就變大一點，寫入時要重寫整份；文件越大，讀寫越慢，最後撞上 MongoDB 單一文件 16 MiB 的上限。

交易紀錄改成獨立的集合（或表），以（帳戶, 時間）查詢；帳戶文件只放有上限的資料，例如最近十筆交易的摘要。判斷要不要嵌入，先問「這個陣列會不會一直長大」。

</details>

### 2. 站點改名之後（物流）

「新竹東門站」改名為「新竹站前站」。包裹表裡存的是站點 ID，所以司機 App 馬上就顯示新名稱；但客服搜尋、報表和查件快取有的顯示新名稱、有的還是舊名稱，持續了好幾天。

<details>
<summary>參考答案</summary>

記錄系統是正規化的，但衍生資料把站點名稱複製了好幾份：Elasticsearch 的文件、ClickHouse 寬表的每一列、Redis 的查件結果。反正規化讓讀取變快，代價是改名時要更新每一份副本，而沒有人負責這件事。

做法：記錄系統只存 ID；每一份副本都要有明確的更新路徑，例如站點表的變更也同步到搜尋與快取，寬表的維度欄位重算，或改成查詢時再 join 一張小的維度表。這是 Part 5 的主題：衍生資料怎麼跟著記錄系統更新。

</details>

### 3. 找出盜刷集團（共享機車）

風控想找出「共用同一張信用卡或同一支手機的帳號群」。工程師用關聯式寫了五層 self-join，結果還是漏掉一些：有的集團要繞六、七層才連得起來。

<details>
<summary>參考答案</summary>

這是一個不定長度的圖問題：帳號、卡片、裝置是頂點，「用過」是邊，要找的是連通的群組。固定層數的 join 只能走固定步數，層數不夠就漏，層數多了又會爆量。

做法：把帳號、卡片、裝置的關係整理成邊表，用遞迴 CTE（記得處理環）或圖資料庫做走訪；更常見的是定期用批次計算連通群組，把每個帳號所屬的群組 ID 存起來給線上查詢用。這張圖是從註冊與付款事件衍生出來的資料。

</details>

### 4. 加一個欄位要不要停機（物流）

商家要求加上「指定送達時段」。包裹表已經有兩億多列，團隊擔心 `ALTER TABLE` 會鎖表好幾個小時。

<details>
<summary>參考答案</summary>

PostgreSQL 加欄位時，如果預設值是常數（或不加預設值），只會改中繼資料，不重寫既有的列，幾乎瞬間完成；改型別、或預設值每次都不一樣，才會重寫整張表。MySQL 8.4 加欄位的預設演算法也是 `INSTANT`。

真正要小心的是鎖：`ALTER TABLE` 仍要短暫取得最強的表鎖，如果前面有一個跑很久的交易，它會一直排隊，後面所有讀寫又排在它後面。做法是先設 `lock_timeout`，拿不到鎖就放棄重試，不要讓整張表卡住。

另外，原始訂單的 `jsonb` 欄位是 schema-on-read：舊訂單沒有這個欄位，讀取的程式要能處理。

</details>

### 5. 會員要求刪除個資（電子錢包）

錢包採用事件溯源，「會員已註冊」「手機已變更」這些事件裡有姓名與手機號碼。一位會員依法要求刪除個資，但事件是不可修改的。

<details>
<summary>參考答案</summary>

兩種常見做法：

- **個資不進事件**：事件只放會員 ID，姓名、手機存在另一個可以修改與刪除的地方，投影時再查
- **加密後丟掉金鑰**：每位會員一把金鑰，事件裡的個資用它加密；要刪除時刪掉金鑰，那些密文就再也讀不出來

不管哪一種，從事件衍生出去的副本也要處理：投影、搜尋索引、報表、備份。設計事件格式時就要先想到刪除，事後補很難。

</details>

### 6. 商家的 GraphQL 拖垮資料庫（物流）

商家 API 改成 GraphQL 之後，一家大商家送來一個查詢：最近一千筆訂單、每筆的包裹、每件包裹的所有掃描、每筆掃描的司機。資料庫的連線瞬間被吃光。

<details>
<summary>參考答案</summary>

GraphQL 讓用戶端決定回應的形狀，但每一層巢狀的欄位，背後都可能是一批資料庫查詢：一千筆訂單、幾千件包裹、幾萬筆掃描，每層都可能是 N+1。

伺服器要自己設限制：查詢深度與成本上限、列表強制分頁、用批次載入把同一層的查詢合併（Spring for GraphQL 的 `@BatchMapping`、DataLoader）。權限也要逐個物件檢查，確保商家只拿得到自己的包裹。

</details>

## 設計：電子錢包的資料模型

條件（虛構）：

- 會員可以有台幣與點數兩種帳戶，可以付款、轉帳、退款
- 每一筆帳務都要可以稽核，要能回答「某個時間點的餘額是多少」
- 會員資料依身分驗證等級不同而不同：等級越高，要的資料越多
- 風控要找出共用裝置或卡片的帳號群
- 商家每月要看銷售報表

題目：帳務、會員資料、風控、報表各用什麼模型？哪些是記錄系統、哪些是投影？

<details>
<summary>參考解</summary>

**帳務：複式記帳的分錄**

- `transactions` 一筆交易一列，`entries` 每筆交易至少兩列（從哪個帳戶扣、加到哪個帳戶），同一筆交易的分錄金額加總為零
- 分錄只追加、不修改；更正是再寫一筆反向分錄。這就是會計版的事件溯源
- 餘額是投影：存在帳戶表裡，和分錄在同一個交易裡更新，扣款時才能即時檢查
- 「某個時間點的餘額」：從分錄加總到那個時間點；分錄很多時，搭配每日的餘額快照

**會員資料：關聯加 JSON**

- 會員 ID、手機、狀態、驗證等級這些每個人都有的欄位，用一般欄位
- 各等級才有的驗證資料存在 JSON 欄位，由應用程式依等級檢查格式
- 個資和其他資料分開存，刪除時才不用動到帳務

**風控：從事件衍生的圖**

- 會員與裝置、會員與卡片的關係整理成邊表，定期計算連通群組
- 需要線上即時走訪、或模式越來越複雜時，再換成圖資料庫

**報表：星型模型**

- 事實表是付款，維度是商家、會員分群、日期，放在分析型儲存

**條件改變時**

- 支援多種貨幣：每筆分錄記幣別，換匯本身也是一筆交易，有自己的分錄
- 付款當下就要做風控（幾十毫秒內）：群組 ID 與風險特徵要事先算好，放在讀取很快的地方
- 稽核要求證明分錄沒被竄改：每筆分錄帶上前一筆的雜湊值，串成一條鏈

</details>

資料模型定下來之後，下一個問題來自司機 App：新版 App 送出的掃描事件多了兩個欄位，但總有一部分司機還沒更新，新舊格式會同時存在好幾週。下一篇：[編碼與演化](/post/ddia/encoding-evolution/)，談資料比程式活得久這件事。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 3 章（延伸閱讀；社群中譯：[第 3 章](https://ddia.vonng.com/ch3/)）
- E. F. Codd，[A Relational Model of Data for Large Shared Data Banks](https://dl.acm.org/doi/10.1145/362384.362685)，Communications of the ACM，1970
- Ralph Kimball、Margy Ross，*The Data Warehouse Toolkit*, 3rd ed.，Wiley，2013
- PostgreSQL 文件：[WITH Queries（遞迴查詢）](https://www.postgresql.org/docs/current/queries-with.html)、[ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html)、[JSON Types](https://www.postgresql.org/docs/current/datatype-json.html)
- MySQL 8.4 Reference Manual：[Online DDL Operations](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html)
- MongoDB 文件：[MongoDB Limits and Thresholds](https://www.mongodb.com/docs/manual/reference/limits/)、[$lookup](https://www.mongodb.com/docs/manual/reference/operator/aggregation/lookup/)
- Google Cloud：[Spanner schema and data model](https://docs.cloud.google.com/spanner/docs/schema-and-data-model)（interleaved table）
- [openCypher](https://opencypher.org/)；ISO/IEC 39075:2024 [Information technology — Database languages — GQL](https://www.iso.org/standard/76120.html)；ISO/IEC 9075-16:2023 [SQL Property Graph Queries (SQL/PGQ)](https://www.iso.org/standard/79473.html)
- W3C，[SPARQL 1.1 Query Language](https://www.w3.org/TR/sparql11-query/)，2013
- Martin Fowler，[Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html)、[CQRS](https://martinfowler.com/bliki/CQRS.html)
- [GraphQL Specification](https://spec.graphql.org/)
