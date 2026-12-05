---
title: "關聯式資料庫：RDS 的 Multi-AZ 與讀取複本、備份與還原、Aurora 的架構與 Global Database"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 5-1：從雙 11 讀取複本的三分鐘延遲說起，整理 RDS 的 Multi-AZ 與讀取複本、備份與時間點還原、RDS Proxy，以及 Aurora 的架構與 Global Database"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon RDS", "Amazon Aurora", "Read Replica"]
---

> **AWS SAA 系列** Part 5-1｜上一篇：[區塊與檔案儲存](/post/aws/block-file-storage/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[3-2 容器與無伺服器](/post/aws/containers-serverless/)（RDS Proxy 的由來）。同步與非同步複製、故障切換的原理見 DDIA 系列的 [複製](/post/ddia/replication/)，讀到舊資料的各種情況見 System Design 系列的 [Replication Lag](/post/systemdesign/replication-lag/)；這篇只講 AWS 的選項。

## 精華

訂單資料庫是 RDS for PostgreSQL，Multi-AZ 部署：一個主節點，另一個 AZ 有一個同步複寫的備用節點。雙 11 前一週，查件頁與司機 App 的讀取量是平常的五倍，主節點的 CPU 到了 80%。

```diagram
title: 雙 11 晚上，司機看到三分鐘前的資料
actors: D 司機 App | A 訂單 API | P 主節點 | R 讀取複本 | F 財務報表
F -> R: 跑整月對帳
  團隊加了兩個讀取複本，所有讀取的 API 都改連複本。Multi-AZ 的備用節點不能讀，分擔不了讀取。晚上九點，財務在其中一個複本上跑整個月的對帳查詢。
note R: 複寫延遲升到 3 分鐘 [danger]
  讀取複本是非同步複寫。複本忙著跑大查詢，重放主節點的變更跟不上，CloudWatch 的 ReplicaLag 一路升到三分鐘。
D -> A: 標記已送達
A -> P: 寫入狀態 [ok]
D -> A: 重新整理今日任務
A -> R: 讀取任務清單
R --> D: 還是「配送中」 [danger]
  司機剛按下送達，清單卻還顯示配送中。很多司機以為沒送出，又按了一次，收件人收到兩則送達通知；查件頁也停在配送中，客服電話一直響。
note A: 自己剛寫的資料讀主節點 [ok]
  修正：司機自己剛寫入的資料一律讀主節點，送達的 API 改成冪等，報表移到專用的複本。雙 11 之後，訂單資料庫搬到 Aurora PostgreSQL：複本共用同一份儲存，延遲通常遠低於 100 毫秒。
```

- **Multi-AZ 是為了高可用，讀取複本是為了讀取擴展**：這是本篇最常考的區別
- **Multi-AZ 的備用節點不能讀**：同步複寫、自動切換；要能讀的備用節點，用 Multi-AZ DB 叢集或 Aurora
- **讀取複本是非同步的**：會讀到舊資料，不會自動切換，promote 之後變成獨立的資料庫
- **還原一定是建立新的執行個體**：時間點還原與快照還原都不會覆蓋原本的資料庫
- **Aurora 的儲存跨三個 AZ 存六份**：複本共用儲存，最多 15 個，切換比 RDS 快
- **跨 Region 的關聯式資料庫用 Aurora Global Database**：複寫延遲通常不到一秒

## 重點

### RDS 替你做什麼

RDS 支援 MySQL、PostgreSQL、MariaDB、Oracle、SQL Server、Db2，Aurora 另外算一種。託管的意思是：

- **AWS 負責**：硬體、作業系統與資料庫引擎的修補（在你指定的維護時段）、自動備份、Multi-AZ 的故障偵測與切換、儲存自動擴充
- **你負責**：schema、查詢與索引、參數群組、安全群組、何時升級大版本、加密的選擇
- **不能登入主機**：要存取作業系統，用 **RDS Custom**（只支援 Oracle 與 SQL Server），或自己在 EC2 上裝資料庫

Multi-AZ 的維護會先修補備用節點、切換過去，再修補原本的主節點，所以只有一次短暫的切換，通常不到一分鐘。

### 高可用與讀取擴展

| | Multi-AZ（執行個體） | Multi-AZ DB 叢集 | 讀取複本 | Aurora 複本 |
|---|---|---|---|---|
| 目的 | 高可用 | 高可用＋分擔讀取 | 分擔讀取；跨 Region 時也能當災難復原 | 兩者 |
| 複寫 | 同步 | 半同步 | 非同步 | 共用儲存，延遲通常遠低於 100 毫秒 |
| 備用節點能不能讀 | 不能 | 可以，兩個 reader | 可以 | 可以 |
| 故障切換 | 自動，DNS 指向新的主節點 | 自動，通常 35 秒內 | 不會自動；手動 promote 成獨立的資料庫，不可逆 | 自動，通常 60 秒內，常常 30 秒內 |
| 數量 | 一個備用 | 一個 writer、兩個 reader，在三個 AZ | 每個來源最多 15 個 | 最多 15 個 |
| 跨 Region | 不行 | 不行 | 可以 | 用 Global Database |

讀取複本的幾個細節：

- **來源要開自動備份**（保留天數大於 0）才能建立讀取複本
- **複本本身也可以是 Multi-AZ**
- **ReplicaLag** 指標顯示落後多少秒；應用程式要能承受讀到舊資料，剛寫入的資料要讀主節點
- **加密要一致**：未加密的資料庫不能有加密的複本；跨 Region 的複本用目的 Region 的 KMS key

### 備份與還原

| | 自動備份 | 手動快照 |
|---|---|---|
| 保留 | 0 到 35 天（0 表示關閉；主控台預設 7 天） | 直到你刪除 |
| 還原 | 時間點還原，可以還原到保留期間內的任一時間點；交易日誌每 5 分鐘上傳一次 | 還原到快照的那一刻 |
| 跨 Region、跨帳號 | 可以設定自動備份複寫到另一個 Region | 可以複製到其他 Region、分享給其他帳號（加密的要用 customer managed key，見 1-2） |

**還原一定建立新的執行個體**，端點也是新的，應用程式要改連線設定。集中管理多個服務、多個帳號的備份，用 AWS Backup（7-2）。

### 連線、驗證與升級

- **RDS Proxy**：維持連線池，讓大量短連線的應用程式（例如 Lambda）共用；Multi-AZ 執行個體的切換時間最多縮短 66%；可以強制用 IAM 驗證，資料庫密碼放 Secrets Manager
- **IAM 資料庫驗證**：MariaDB、MySQL、PostgreSQL 支援；用 role 產生的 token 登入，token 有效 15 分鐘，不必在應用程式存密碼
- **加密只能在建立時決定**：既有的未加密資料庫，要透過快照複製加密再還原（1-2）
- **Blue/Green Deployments**：複製一份正式環境做升級或改 schema，驗證完再切換，切換通常不到一分鐘、不遺失資料；RDS for MariaDB、MySQL、PostgreSQL 支援
- **儲存自動擴充**：快沒空間時自動加大

### Aurora

**儲存與複本**：

- 資料分散存在三個 AZ，共六份；叢集的儲存自動成長，上限依引擎版本最高 256 TiB（考題常見的數字是 128 TiB）
- 最多 15 個 Aurora 複本，和主節點共用同一份儲存，所以複本不必各自重放整份資料，延遲通常遠低於 100 毫秒
- 故障時依 **promotion tier**（0 最優先、15 最後）選一個複本升為主節點；沒有複本時，在同一個 AZ 重建主節點，通常要 10 分鐘內

**端點**：

| 端點 | 連到 | 用途 |
|---|---|---|
| Cluster endpoint | 目前的主節點 | 寫入 |
| Reader endpoint | 所有複本，分散連線 | 一般讀取 |
| Custom endpoint | 你指定的一組執行個體 | 把報表、分析隔離到特定的複本 |
| Instance endpoint | 單一執行個體 | 診斷 |

**其他功能**：

- **Aurora Serverless v2**：以 ACU（約 2 GiB 記憶體加上對應的 CPU）為單位自動調整容量，可以降到 0 ACU 自動暫停；同一個叢集可以混用 serverless 與一般的執行個體。Serverless v1 已經淘汰
- **Global Database**：一個主要 Region，最多 10 個次要 Region，複寫延遲通常不到一秒；計畫中的切換用 switchover，主要 Region 故障用 failover；次要 Region 可以開 write forwarding，把寫入轉給主要 Region
- **Aurora Auto Scaling**：依負載自動增減複本數量，不影響主節點
- **Cloning**：copy-on-write，不必複製資料就能得到一份資料庫給測試用，一開始不佔額外空間
- **Backtrack**：把資料庫倒回過去的某個時間點，不必還原；只有 Aurora MySQL，最長 72 小時，要在建立叢集時開啟
- **I/O-Optimized**：I/O 費用占 Aurora 總費用 25% 以上時，改用 I/O-Optimized 比較便宜

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| AZ 故障時資料庫要自動切換 | Multi-AZ |
| 讀取太多，主節點忙不過來 | 讀取複本，讀取的查詢改連複本 |
| 報表或分析拖慢正式環境 | 讀取複本（Aurora：custom endpoint 指向專用的複本） |
| 要高可用，備用節點也要能分擔讀取 | Multi-AZ DB 叢集或 Aurora |
| 跨 Region 災難復原，RPO 以秒計 | Aurora Global Database |
| 跨 Region 的讀取，或 RDS 的跨 Region 災難復原 | 跨 Region 讀取複本，災難時 promote |
| 誤刪資料，要回到幾小時前 | 時間點還原（建立新的執行個體）；Aurora MySQL 可以 Backtrack |
| 開發測試資料庫只在上班時間用 | Aurora Serverless v2（可以降到 0 ACU） |
| 負載難以預測、變化很大 | Aurora Serverless v2 |
| Lambda 大量連線打爆資料庫 | RDS Proxy |
| 不想在應用程式存資料庫密碼 | IAM 資料庫驗證，或 Secrets Manager |
| 升級大版本，停機要最短 | Blue/Green Deployments |
| 需要存取作業系統 | RDS Custom（Oracle、SQL Server）或 EC2 |
| 讀取量會變，複本數量要自動調整 | Aurora Auto Scaling |
| 快速複製一份正式資料給測試 | Aurora Cloning |

常見的陷阱：

- **用讀取複本當高可用**：不會自動切換，而且非同步，可能遺失最後幾秒的寫入
- **把讀取導到 Multi-AZ 的備用節點**：備用節點不能讀
- **以為 Multi-AZ 可以跨 Region**：只在同一個 Region
- **以為還原會覆蓋原本的資料庫**：一定是新的執行個體、新的端點
- **對既有的資料庫直接開加密**：不行，要透過快照
- **用 DynamoDB 或 Redshift 回答需要 SQL 交易的線上系統**：線上交易用 RDS 或 Aurora；Redshift 是分析用的（6-2）

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 司機自己剛寫入的資料（今日任務、剛送達的件）讀主節點，其他讀取走複本 | 複本是非同步的，自己剛寫的要讀得到 | 主節點的讀取量回升一部分 |
| 送達的 API 改成冪等，以訂單編號加事件類型去重（[Idempotency Key](/post/systemdesign/idempotency-key/)） | 重按、重試都不會重發通知 | 多一張去重的表 |
| ReplicaLag 超過 30 秒就告警（7-1） | 這次是客服先發現的 | 無 |
| 雙 11 之後搬到 Aurora PostgreSQL：先從 RDS 建立 Aurora 讀取複本，延遲歸零後停寫、切換 | 複本共用儲存，延遲低、切換快；儲存自動成長 | 切換時要停寫一小段時間；計費方式不同，要重新估算 |
| Aurora 叢集一個 writer、兩個 reader，分在三個 AZ；寫入用 cluster endpoint，讀取用 reader endpoint | 任何一個 AZ 故障都有 reader 可以接手 | 三台執行個體的費用 |
| 財務報表用 custom endpoint 指向一台較大的 reader，promotion tier 設成最低 | 報表不會拖慢線上讀取；故障時不會選它當主節點 | 多一台執行個體；長期還是要搬到資料倉儲（6-2） |
| 雙 11 期間 Aurora Auto Scaling 的複本數量 2 到 6 台，活動前先手動拉高最小值 | 擴展要幾分鐘，等指標上升再加會來不及 | 尖峰前就開始付費 |
| 保留 RDS Proxy（3-2） | Lambda 的連線共用連線池，切換時也不必等每個連線重建 | Proxy 的費用 |
| 自動備份保留 35 天；每日快照複製到備份帳號（4-1） | 誤刪可以時間點還原；正式帳號被入侵還有一份 | 快照的儲存費 |
| 大版本升級前先 clone 一份跑測試 | 很快就有一份正式資料，不必還原快照 | clone 之後寫入的資料要付儲存費 |
| staging 用 Aurora Serverless v2，最低 0 ACU | 夜間與週末沒有人用 | 暫停後的第一個請求要等恢復 |
| 先用 Aurora Standard，觀察 I/O 費用的占比 | I/O 費用占 25% 以上，I/O-Optimized 才划算 | 要定期檢查帳單 |
| 跨 Region（大阪）的災難復原留到 7-2 | 先決定 RPO 與 RTO，再選 Global Database 或跨 Region 備份 | 無 |

## 練習題

### 1. AZ 故障時自動切換（領域 2）

一個線上購物網站使用 Amazon RDS for MySQL 單一執行個體。公司要求 AZ 故障時資料庫自動切換，不遺失已經確認的交易，維運負擔要最小。應該怎麼做？

- A. 建立一個讀取複本，故障時手動 promote
- B. 改成 Multi-AZ 部署
- C. 每小時建立一次快照，故障時還原
- D. 建立一個跨 Region 讀取複本

<details>
<summary>答案與解析</summary>

**答案：B**

Multi-AZ 同步複寫到另一個 AZ 的備用節點，故障時自動切換，已確認的交易不會遺失。

- A：要手動切換，而且非同步複寫可能遺失最後的寫入
- C：最多遺失一小時的資料，還原也很慢
- D：同樣是非同步、手動切換，而且是為了跨 Region

</details>

### 2. 報表拖慢正式環境（領域 3）

一個 RDS for PostgreSQL 資料庫支援線上訂單系統。每天下午，業務部門執行大型報表查詢，讓線上系統變慢。報表可以接受幾分鐘前的資料。成本要最低、改動要最少。應該怎麼做？

- A. 加大主節點的執行個體類型
- B. 建立一個讀取複本，報表查詢改連複本的端點
- C. 改成 Multi-AZ，讓報表連到備用節點
- D. 把資料搬到 DynamoDB

<details>
<summary>答案與解析</summary>

**答案：B**

讀取複本分擔讀取，報表可以接受複寫延遲。

- A：更貴，而且報表仍和線上系統搶資源
- C：Multi-AZ（執行個體）的備用節點不能讀
- D：改動很大，DynamoDB 也不適合報表查詢

</details>

### 3. 跨 Region 災難復原（領域 2）

一家金融服務公司的交易系統使用 Aurora MySQL，部署在東京。法規要求另一個 Region 要有可以接手的資料庫，RPO 要以秒計，RTO 要在幾分鐘內。應該怎麼做？

- A. 每小時把快照複製到大阪
- B. 在大阪建立 Aurora Global Database 的次要叢集
- C. 在東京加開三個 Aurora 複本
- D. 開啟 Backtrack

<details>
<summary>答案與解析</summary>

**答案：B**

Global Database 的複寫延遲通常不到一秒，主要 Region 故障時可以把次要叢集 failover 成主要叢集。

- A：RPO 是一小時，還原也要時間
- C：都在同一個 Region，擋不住 Region 層級的故障
- D：Backtrack 是倒回時間，與跨 Region 無關

</details>

### 4. 只在上班時間用的資料庫（領域 4）

一個內部工具的資料庫只在平日上班時間被使用，晚上與週末完全閒置，白天的負載也很難預測。公司想把資料庫費用降到最低，又不想自己寫排程開關機。應該用什麼？

- A. Aurora 一般的執行個體，購買 Reserved Instance
- B. Aurora Serverless v2，最低容量設為 0 ACU
- C. RDS Multi-AZ DB 叢集
- D. RDS for MySQL 加上兩個讀取複本

<details>
<summary>答案與解析</summary>

**答案：B**

Serverless v2 依負載自動調整容量，閒置時可以降到 0 ACU 並自動暫停。

- A：Reserved Instance 適合全天候穩定的負載，閒置時也在付費
- C、D：都是固定的執行個體，閒置時照樣計費，而且更貴

</details>

### 5. 誤刪資料（領域 2）

一位工程師在下午兩點對 RDS for PostgreSQL 的正式資料庫誤執行了 `DELETE`，刪掉一張表的大部分資料。資料庫開了自動備份（保留 7 天）與 Multi-AZ，另外有一個讀取複本。應該怎麼救回資料？

- A. 觸發 Multi-AZ 切換，讓備用節點接手
- B. Promote 讀取複本
- C. 用時間點還原，建立一個還原到下午 1:59 的新執行個體，再把那張表的資料搬回正式資料庫
- D. 把正式資料庫直接還原到下午 1:59

<details>
<summary>答案與解析</summary>

**答案：C**

時間點還原會建立新的執行個體，可以還原到保留期間內的任一時間；再從新的執行個體把資料搬回去。

- A、B：備用節點與複本都已經複寫了那個 `DELETE`
- D：RDS 的還原不會覆蓋原本的執行個體

</details>

### 6. 隔離分析查詢（領域 3）

一個 Aurora PostgreSQL 叢集有一個 writer 與四個複本，應用程式的讀取都走 reader endpoint。資料團隊開始在複本上跑分析查詢，應用程式的讀取延遲變得不穩定。應該怎麼做？

- A. 讓分析查詢改連 cluster endpoint
- B. 建立 custom endpoint，只包含兩個專給分析用的複本；應用程式改用另一個只包含其他複本的 custom endpoint
- C. 把所有複本都換成更大的類型
- D. 開啟 Aurora Global Database

<details>
<summary>答案與解析</summary>

**答案：B**

Custom endpoint 把連線限定在指定的一組執行個體，分析與應用程式的讀取就不會落在同一台。

- A：cluster endpoint 是主節點，分析查詢會拖慢寫入
- C：更貴，而且兩種讀取仍然混在一起
- D：與隔離讀取無關

</details>

### 7. 讀取量的高峰（領域 3，選兩個）

一個新聞網站使用 Aurora MySQL，突發新聞時讀取量會在幾分鐘內暴增十倍，其他時間很低。公司要自動應付高峰，又不想一直開著大量的執行個體。應該做哪兩件事？（選兩個）

- A. 設定 Aurora Auto Scaling，依 CPU 或連線數增減複本
- B. 應用程式的讀取改用 reader endpoint
- C. 應用程式的讀取改用 cluster endpoint
- D. 把 writer 換成最大的執行個體類型
- E. 改成 RDS Multi-AZ（執行個體）部署

<details>
<summary>答案與解析</summary>

**答案：A、B**

Auto Scaling 自動增減複本；reader endpoint 把連線分散到所有複本，新加入的複本也會自動分到流量。

- C：cluster endpoint 只連主節點，加了複本也用不到
- D：一直開著最大的執行個體，平時浪費
- E：備用節點不能讀，對讀取高峰沒有幫助

</details>

### 8. 升級大版本（領域 2）

公司要把 RDS for MySQL 升級到新的大版本，希望先在一份和正式環境一樣的資料上驗證，切換時的停機要最短、不能遺失資料。應該怎麼做？

- A. 直接在正式資料庫上執行大版本升級
- B. 使用 RDS Blue/Green Deployments
- C. 還原一份快照升級，驗證後把應用程式改連過去
- D. Promote 一個讀取複本，再升級它

<details>
<summary>答案與解析</summary>

**答案：B**

Blue/Green Deployments 建立一份持續同步的複製環境，在上面升級與驗證，切換通常不到一分鐘、不遺失資料。

- A：升級期間停機，出問題也沒有回頭路
- C：快照之後的寫入會遺失，要另外補
- D：promote 之後就不再同步，同樣會遺失之後的寫入

</details>

訂單與帳務留在關聯式資料庫，但有些資料的存取方式完全不同：每輛車每 10 秒一筆位置、查件頁每秒上萬次的讀取。下一篇：[DynamoDB 與快取](/post/aws/dynamodb-caching/)。

## 參考資料

- Amazon RDS User Guide：[Multi-AZ DB instance deployments](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html)、[Multi-AZ DB cluster deployments](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html)、[Working with read replicas](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReadRepl.html)、[Creating a read replica](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReadRepl.Create.html)、[Monitoring read replication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReadRepl.Monitoring.html)、[Backup retention period](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html)、[Restoring to a specified time](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html)、[Replicating automated backups to another Region](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReplicateBackups.html)、[Amazon RDS Proxy](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy.html)、[IAM database authentication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.html)、[Blue/Green Deployments](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/blue-green-deployments-overview.html)、[Encrypting Amazon RDS resources](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.Encryption.html)、[Maintaining a DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_UpgradeDBInstance.Maintenance.html)、[Amazon RDS Custom](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-custom.html)、[Storage autoscaling](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIOPS.Autoscaling.html)
- Amazon Aurora User Guide：[Aurora storage and reliability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Overview.StorageReliability.html)、[Replication with Aurora](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Replication.html)、[High availability for Aurora](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html)、[Endpoint connections](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Overview.Endpoints.html)、[Aurora Serverless v2](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2.html)、[Aurora Global Database](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html)、[Backtracking](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraMySQL.Managing.Backtrack.html)、[Cloning a volume](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Managing.Clone.html)、[Migrating to Aurora PostgreSQL](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraPostgreSQL.Migrating.html)、[Aurora Auto Scaling](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Integrating.AutoScaling.html)
- DDIA 系列：[複製](/post/ddia/replication/)；System Design 系列：[Replication Lag](/post/systemdesign/replication-lag/)、[Idempotency Key](/post/systemdesign/idempotency-key/)
