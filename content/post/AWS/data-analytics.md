---
title: "資料分析：Athena 與 Glue、Lake Formation、Redshift、EMR、QuickSight 與 OpenSearch 怎麼選"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 6-2：從每 15 分鐘掃一次全部點擊紀錄的儀表板說起，整理 Athena 與 Glue 的資料湖、Lake Formation 權限、Redshift、EMR、QuickSight 與 OpenSearch"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon Athena", "AWS Glue", "Amazon Redshift"]
---

> **AWS SAA 系列** Part 6-2｜上一篇：[訊息與串流](/post/aws/messaging-streaming/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[6-1 訊息與串流](/post/aws/messaging-streaming/)（Firehose）、[4-1 S3](/post/aws/s3-storage/)。列式儲存為什麼讓分析查詢便宜，見 DDIA 系列的 [儲存與檢索](/post/ddia/storage-retrieval/#列式儲存)；批次處理的原理見 [批次處理](/post/ddia/batch-processing/)。這篇只講 AWS 的選項。

## 精華

6-1 之後，查件頁的點擊紀錄經 Firehose 送進 S3。為了快點上線，沒有開格式轉換，也沒有壓縮，每個物件就是一批原始的 JSON。

```diagram
title: 每 15 分鐘掃一次全部的點擊紀錄
actors: F Firehose | S S3 點擊紀錄 | A Athena | D 行銷儀表板
F -> S: 寫入原始 JSON
D -> A: 每 15 分鐘查一次
  行銷團隊做了一個「各縣市最近 7 天的查件量」儀表板，直接查 Athena，每 15 分鐘重新整理一次。
A -> S: 讀取全部物件 [danger]
  表沒有分區，WHERE 雖然只要最近 7 天，Athena 還是得讀完所有物件才知道哪些在 7 天內。JSON 是一列一列存的，只要兩個欄位也得讀整列。
note A: 依掃描量計費 [danger]
  Athena 依每次查詢掃描的資料量計費。點擊紀錄累積了半年，每次查詢都掃描全部，一天 96 次。月底的帳單上，Athena 成了資料平台最大的一筆。
note S: 轉成 Parquet、依日期分區 [ok]
  修正：Firehose 開啟格式轉換，寫成 Parquet 並依日期分區；Athena 用 partition projection，查詢只讀需要的日期與欄位；工作群組設定每次查詢的掃描上限；儀表板改成每小時把結果匯入 SPICE 一次。
```

- **S3 是資料湖，Athena 直接用 SQL 查**：無伺服器，依掃描量計費，所以要讓它少掃
- **少掃的三個方法**：列式格式（Parquet、ORC）、壓縮、分區
- **Glue 管表的定義與 ETL**：Data Catalog 讓 Athena、Redshift Spectrum、EMR 看到同一份表
- **很多團隊共用資料湖時，權限交給 Lake Formation**：欄、列、儲存格層級
- **固定報表、大量複雜查詢用 Redshift**；已經有 Spark 或 Hadoop 的工作用 EMR
- **給人看的儀表板用 QuickSight**，全文搜尋與日誌分析用 OpenSearch

## 重點

### 分工

| 服務 | 是什麼 | 什麼時候用 |
|---|---|---|
| Athena | 用標準 SQL 直接查 S3，無伺服器 | 臨時查詢、探索、偶爾跑的報表 |
| Glue | Data Catalog、crawler、無伺服器的 Spark ETL | 建立表的定義、轉格式、清理、排程的 ETL |
| Lake Formation | 資料湖的集中治理與權限 | 很多團隊或帳號共用一個資料湖 |
| Redshift | PB 等級、列式儲存的資料倉儲 | 固定報表、複雜的 join、很多人同時查 |
| EMR | 託管的 Hadoop、Spark 等大數據框架 | 已有 Spark／Hadoop 的工作，或要自訂框架 |
| QuickSight | BI 儀表板 | 給非工程人員看的圖表 |
| OpenSearch | 搜尋與分析引擎 | 全文搜尋、日誌分析 |
| Firehose、Kinesis | 串流進資料湖（6-1） | 即時或接近即時的資料進來 |

### Athena

- **計費**：依每次查詢掃描的位元組數，進位到 MB，每次查詢最少算 10 MB；取消的查詢也要付已經掃描的部分
- **列式格式**：Parquet、ORC 只讀需要的欄位，每個欄位用適合的演算法壓縮，還能依條件跳過不需要的區塊
- **分區**：把資料依日期、地區等放在不同的前綴，查詢只讀符合條件的分區。分區很多或很規律時，用 **partition projection** 讓 Athena 直接算出分區的位置，不必維護分區清單
- **轉格式**：用 CTAS（`CREATE TABLE AS SELECT`）把查詢結果寫成 Parquet，或用 Glue ETL、Firehose 的格式轉換
- **工作群組**：分開不同團隊的查詢，設定每次查詢與整個工作群組的掃描上限，超過就取消
- **Federated query**：透過連接器（Lambda）查 S3 以外的資料來源，例如 RDS、DynamoDB

### Glue

- **Data Catalog**：表的定義（欄位、格式、位置、分區）的中央存放處，Athena、Redshift Spectrum、EMR 共用
- **Crawler**：掃描 S3 等資料來源，推斷結構，建立或更新表
- **ETL job**：無伺服器的 Spark，用來轉格式、清理、合併
- **Job bookmark**：記錄處理到哪裡，排程重跑時只處理新的資料

### Lake Formation

在資料湖上集中管理誰能看什麼：

- **細緻的權限**：欄、列、儲存格層級；data filter 組合欄與列的限制
- **LF-Tags**：在資料庫、表、欄位上貼標籤，依標籤授權，表很多時比逐一授權好管
- **跨帳號分享**：在組織內外的帳號之間分享資料

### Redshift

- **列式儲存的資料倉儲**：分析查詢通常只讀少數欄位、但讀很多列，列式儲存讓這類查詢快很多（OLAP）；線上交易（OLTP）仍然用 RDS 或 Aurora
- **Provisioned 與 Serverless**：provisioned 自己選節點；Serverless 不必管叢集，只在使用時付費
- **Redshift Spectrum**：直接查 S3 上的資料，不必先載入
- **Concurrency scaling**：同時查詢的人變多時，自動加上額外的容量
- **Zero-ETL 整合**：從 Aurora MySQL、Aurora PostgreSQL、RDS（MySQL、PostgreSQL、Oracle）、DynamoDB 等來源自動同步到 Redshift，不必自己寫 ETL
- **Data sharing**：在叢集與帳號之間分享即時的資料，不必複製
- **可用性**：自動快照預設開啟，可以複製到其他 Region；RA3 的 provisioned 叢集可以部署成 Multi-AZ（SLA 99.99%，Single-AZ 是 99.9%）

### EMR

- **託管的 Hadoop、Spark 等大數據框架**，適合把既有的工作搬上來
- **節點類型**：primary 節點管理叢集；core 節點跑 HDFS 存資料；task 節點只運算、不存資料，所以常用 Spot（3-1）
- **EMR Serverless**：不必管叢集，提交工作就好

### QuickSight

- **BI 儀表板**，現在是 AWS Quick 裡的 Quick Sight
- **SPICE**：記憶體內的計算引擎，把資料匯入後，儀表板不必每次都查資料來源
- **Row-level security**：同一個儀表板，不同的人只看到自己能看的列（Enterprise 版）

### OpenSearch

- **搜尋與分析引擎**：全文搜尋、日誌分析，內建 OpenSearch Dashboards
- **OpenSearch Serverless**：依需求自動擴展，不必管理叢集
- **OpenSearch Ingestion**：託管的資料收集管線；Firehose 也能把資料送進 OpenSearch

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 用 SQL 查 S3 上的資料，不想管伺服器 | Athena |
| Athena 太貴或太慢 | 轉成 Parquet／ORC、壓縮、分區 |
| 限制每個團隊的 Athena 用量 | 工作群組的掃描上限 |
| 自動建立 S3 資料的表定義 | Glue crawler，表存在 Data Catalog |
| 無伺服器的 ETL | Glue ETL job |
| 排程的 ETL 不要重複處理舊資料 | Glue job bookmark |
| 資料湖的欄位或列層級權限、跨帳號分享 | Lake Formation |
| PB 等級的資料倉儲、複雜查詢、BI 報表 | Redshift |
| Redshift 要查 S3 上的歷史資料，不想載入 | Redshift Spectrum |
| 營運資料庫的資料要近即時進資料倉儲，不寫 ETL | Zero-ETL 整合 |
| 很多人同時查 Redshift 造成排隊 | Concurrency scaling |
| 既有的 Spark、Hadoop 工作搬上來 | EMR（task 節點用 Spot 省錢） |
| 給業務看的儀表板 | QuickSight |
| 全文搜尋、日誌分析與視覺化 | OpenSearch |
| 串流資料轉成 Parquet 寫進 S3 | Firehose 的格式轉換 |

常見的陷阱：

- **用 Redshift 當線上交易的資料庫**：它是給分析用的
- **用 Athena 做高頻、固定的大量報表**：每次查詢都依掃描量計費，固定的重度報表放 Redshift，或先把結果匯入 SPICE
- **以為 WHERE 條件會減少 Athena 的掃描量**：沒有分區與列式格式時，還是會讀全部
- **用 IAM 與 bucket policy 管理幾十個團隊的欄位權限**：交給 Lake Formation
- **要自己管 Hadoop 叢集才能跑 Spark**：Glue 或 EMR Serverless 都不必管叢集

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| Firehose 開啟格式轉換，寫成 Parquet，依日期分區 | 查詢只讀需要的日期與欄位 | 轉換需要 Glue Data Catalog 裡的表結構；舊的半年資料要用 CTAS 重寫一次 |
| 點擊紀錄的表用 partition projection | 每天一個分區，很規律，不必每天跑 crawler 或加分區 | 分區規則改變時要改表的設定 |
| 每個團隊一個 Athena 工作群組，每次查詢的掃描上限 1 TB | 寫錯的查詢在燒錢之前就被取消 | 真的需要大查詢時要另外申請 |
| 行銷儀表板改用 QuickSight，每小時匯入一次 SPICE | 儀表板的瀏覽不再觸發 Athena 查詢 | 資料最多晚一小時 |
| 站點主管的儀表板設定 row-level security | 每位主管只看到自己的站點 | 權限對應表要隨人事異動更新 |
| 5-2 每天匯出的位置資料，用 Glue ETL job 轉成 Parquet，開啟 job bookmark | 匯出的格式不適合查詢；bookmark 讓每天只處理新的匯出 | 多一個排程工作要監控 |
| 資料湖的權限交給 Lake Formation：收件人電話的欄位只有客服主管能看，電商合作夥伴的分析帳號只看到自己的訂單（列層級） | 1-3 的 Macie 已經發現過除錯日誌裡有完整電話；權限集中在一處 | 要學一套新的權限模型 |
| 財務對帳搬到 Redshift Serverless，用 zero-ETL 從 Aurora PostgreSQL 同步 | 5-1 的對帳查詢不再跑在線上資料庫的複本上；Serverless 只在月結時用得多 | 要設定使用上限，避免查詢失控 |
| 不用 EMR | 沒有既有的 Spark、Hadoop 工作，Glue 就夠 | 無 |
| 不用 OpenSearch | 客服查件用追蹤碼與電話末三碼就夠；日誌分析用 CloudWatch Logs Insights（7-1） | 無 |

## 練習題

### 1. 臨時查詢日誌（領域 3）

一個團隊偶爾需要用 SQL 查詢存放在 S3 的 ALB 存取日誌，排查問題，一個月只查幾次。他們不想建立或管理任何伺服器，成本要最低。應該用什麼？

- A. Amazon Athena
- B. Amazon Redshift provisioned 叢集
- C. Amazon EMR 叢集
- D. 把日誌載入 RDS 再查詢

<details>
<summary>答案與解析</summary>

**答案：A**

Athena 直接用 SQL 查 S3，無伺服器，只為實際執行的查詢付費。

- B、C：叢集在沒有查詢時也要付費
- D：要搬資料，資料庫也不適合存放大量日誌

</details>

### 2. 降低 Athena 的費用（領域 4，選兩個）

一家公司用 Athena 查詢 S3 上的 CSV 檔，幾乎所有查詢都只看最近幾天的資料，而且只用到 50 個欄位中的幾個。Athena 的費用越來越高。應該做哪兩件事？（選兩個）

- A. 把資料轉成 Parquet
- B. 依日期分區
- C. 把資料移到 S3 Glacier Flexible Retrieval
- D. 改用更大的 Athena 工作群組
- E. 在查詢裡加上 `LIMIT 100`

<details>
<summary>答案與解析</summary>

**答案：A、B**

Parquet 只讀需要的欄位，分區讓查詢只讀需要的日期，兩者都直接減少掃描量。

- C：Athena 不能直接查 Glacier Flexible Retrieval 的物件
- D：工作群組不是用大小計費的，也不會減少掃描量
- E：`LIMIT` 只限制回傳的列數，沒有分區與列式格式時仍可能掃描大量資料

</details>

### 3. 企業的報表平台（領域 3）

一家零售公司要建立資料倉儲，存放數百 TB 的銷售資料，每天有數百位分析師執行包含多表 join 的複雜查詢，並接上 BI 工具。應該用什麼？

- A. Amazon Athena
- B. Amazon Redshift
- C. Amazon RDS for PostgreSQL
- D. Amazon DynamoDB

<details>
<summary>答案與解析</summary>

**答案：B**

Redshift 是為大量分析查詢設計的列式資料倉儲，適合固定報表、複雜 join 與大量同時查詢。

- A：適合臨時查詢；大量、固定的重度查詢依掃描量計費，成本與效能都不如資料倉儲
- C：線上交易的資料庫，不適合數百 TB 的分析
- D：key-value 資料庫，不支援複雜的 join

</details>

### 4. 敏感欄位的權限（領域 1）

一個資料湖存放客戶資料，供數十個團隊用 Athena 查詢。只有合規團隊可以看到身分證字號與電話欄位，其他團隊可以查同一張表的其他欄位。公司希望集中管理這些權限。應該怎麼做？

- A. 每個團隊建立一份不含敏感欄位的資料副本
- B. 用 Lake Formation 設定欄位層級的權限
- C. 在 bucket policy 中依欄位拒絕存取
- D. 用 KMS 為敏感欄位建立不同的 key

<details>
<summary>答案與解析</summary>

**答案：B**

Lake Formation 可以集中授予欄、列、儲存格層級的權限，同一張表對不同團隊呈現不同的欄位。

- A：副本難以同步，儲存費加倍
- C：bucket policy 管的是物件，不認得檔案裡的欄位
- D：S3 的加密以物件為單位，不能只加密檔案裡的某些欄位

</details>

### 5. 搬移 Spark 工作（領域 4）

一家公司地端有一個 Hadoop 叢集，每晚執行數十個 Spark 工作，執行幾個小時。公司想搬到 AWS，程式改動要最少，成本要低，中斷的工作可以重跑。應該怎麼做？

- A. 用 EMR 執行，core 節點用 On-Demand，task 節點用 Spot
- B. 全部改寫成 Lambda 函式
- C. 用 Redshift 執行
- D. 在 EC2 上自己安裝 Hadoop，全部用 On-Demand

<details>
<summary>答案與解析</summary>

**答案：A**

EMR 執行既有的 Spark 工作幾乎不必改；task 節點不存 HDFS 資料，被 Spot 中斷只影響運算，適合用 Spot 省錢。

- B：要全部改寫，Lambda 也有執行時間上限
- C：Redshift 是資料倉儲，不執行 Spark 工作
- D：要自己維運叢集，全部 On-Demand 也比較貴

</details>

### 6. 搜尋與日誌（領域 3）

一個電商網站要在商品頁提供全文搜尋，支援模糊比對與相關性排序；運維團隊也要即時分析應用程式日誌，並用圖表呈現。應該用什麼？

- A. Amazon Athena
- B. Amazon OpenSearch Service
- C. Amazon Redshift
- D. Amazon DynamoDB

<details>
<summary>答案與解析</summary>

**答案：B**

OpenSearch 是搜尋與分析引擎，提供全文搜尋、相關性排序與日誌分析，內建 Dashboards。

- A：適合 SQL 查詢 S3，不是搜尋引擎
- C：資料倉儲，不提供全文搜尋與相關性排序
- D：只能用鍵查詢

</details>

### 7. 資料倉儲加上歷史資料（領域 4）

一家公司的 Redshift 存放最近一年的資料，三年以上的歷史資料以 Parquet 存在 S3，很少被查詢。分析師偶爾要把今年的資料和歷史資料一起查。成本要最低。應該怎麼做？

- A. 把歷史資料全部載入 Redshift
- B. 用 Redshift Spectrum 直接查 S3 上的歷史資料
- C. 每次需要時用 Glue 把歷史資料複製進 Redshift，查完再刪除
- D. 把今年的資料也匯出到 S3，全部改用 Athena

<details>
<summary>答案與解析</summary>

**答案：B**

Spectrum 讓 Redshift 的查詢直接讀 S3 上的資料，歷史資料不必載入，不佔叢集的儲存。

- A：很少查詢的資料佔用叢集的儲存，比較貴
- C：每次都要搬資料，又慢又麻煩
- D：今年的報表仍需要資料倉儲的效能

</details>

### 8. 營運資料進資料倉儲（領域 3）

一個 Aurora MySQL 資料庫支援線上訂單系統。業務團隊希望在 Redshift 上分析幾乎即時的訂單資料，但開發團隊不想建立與維護任何 ETL 管線。應該怎麼做？

- A. 建立 Aurora 到 Redshift 的 zero-ETL 整合
- B. 每小時匯出 Aurora 快照到 S3，再用 COPY 載入
- C. 讓業務團隊直接查 Aurora 的讀取複本
- D. 寫一個 Lambda，每分鐘查詢 Aurora 並寫入 Redshift

<details>
<summary>答案與解析</summary>

**答案：A**

Zero-ETL 整合自動把 Aurora 的資料同步到 Redshift，不必自己寫或維護管線。

- B：不是即時，還要維護匯出與載入的流程
- C：可行，但不是 Redshift，複雜分析也會拖累複本
- D：要自己寫與維護同步邏輯，也容易漏資料

</details>

資料能分析了，接下來是讓整個平台可以被看見、被自動管理：哪個服務變慢了、誰改了什麼設定、設定有沒有偏離標準。下一篇：[監控與自動化](/post/aws/monitoring-automation/)。

## 參考資料

- Amazon Athena User Guide：[What is Amazon Athena?](https://docs.aws.amazon.com/athena/latest/ug/what-is.html)、[Columnar storage formats](https://docs.aws.amazon.com/athena/latest/ug/columnar-storage.html)、[Partitioning data](https://docs.aws.amazon.com/athena/latest/ug/partitions.html)、[Partition projection](https://docs.aws.amazon.com/athena/latest/ug/partition-projection.html)、[CTAS](https://docs.aws.amazon.com/athena/latest/ug/ctas.html)、[Workgroup data usage controls](https://docs.aws.amazon.com/athena/latest/ug/workgroups-manage-queries-control-costs.html)、[Data source connectors](https://docs.aws.amazon.com/athena/latest/ug/connect-to-a-data-source.html)；[Amazon Athena pricing](https://aws.amazon.com/athena/pricing/)
- AWS Glue Developer Guide：[What is AWS Glue?](https://docs.aws.amazon.com/glue/latest/dg/what-is-glue.html)、[Components](https://docs.aws.amazon.com/glue/latest/dg/components-overview.html)、[Job bookmarks](https://docs.aws.amazon.com/glue/latest/dg/monitor-continuations.html)
- AWS Lake Formation Developer Guide，[What is AWS Lake Formation?](https://docs.aws.amazon.com/lake-formation/latest/dg/what-is-lake-formation.html)
- Amazon Data Firehose Developer Guide：[Record format conversion](https://docs.aws.amazon.com/firehose/latest/dev/record-format-conversion.html)、[Dynamic partitioning](https://docs.aws.amazon.com/firehose/latest/dev/dynamic-partitioning.html)、[Data transformation](https://docs.aws.amazon.com/firehose/latest/dev/data-transformation.html)
- Amazon Redshift：[What is Amazon Redshift?](https://docs.aws.amazon.com/redshift/latest/mgmt/welcome.html)、[Columnar storage](https://docs.aws.amazon.com/redshift/latest/dg/c_columnar_storage_disk_mem_mgmnt.html)、[Redshift Serverless](https://docs.aws.amazon.com/redshift/latest/mgmt/serverless-whatis.html)、[Redshift Spectrum](https://docs.aws.amazon.com/redshift/latest/dg/c-using-spectrum.html)、[Concurrency scaling](https://docs.aws.amazon.com/redshift/latest/dg/concurrency-scaling.html)、[Zero-ETL integrations](https://docs.aws.amazon.com/redshift/latest/mgmt/zero-etl-using.html)、[Data sharing](https://docs.aws.amazon.com/redshift/latest/dg/datashare-overview.html)、[Snapshots](https://docs.aws.amazon.com/redshift/latest/mgmt/working-with-snapshots.html)、[Multi-AZ deployments](https://docs.aws.amazon.com/redshift/latest/mgmt/managing-cluster-multi-az.html)
- Amazon EMR：[What is Amazon EMR?](https://docs.aws.amazon.com/emr/latest/ManagementGuide/emr-what-is-emr.html)、[Node types](https://docs.aws.amazon.com/emr/latest/ManagementGuide/emr-master-core-task-nodes.html)、[EMR Serverless](https://docs.aws.amazon.com/emr/latest/EMR-Serverless-UserGuide/emr-serverless.html)
- AWS Quick：[What is AWS Quick?](https://docs.aws.amazon.com/quicksight/latest/user/welcome.html)、[SPICE](https://docs.aws.amazon.com/quicksight/latest/user/spice.html)、[Row-level security](https://docs.aws.amazon.com/quicksight/latest/user/restrict-access-to-a-data-set-using-row-level-security.html)
- Amazon OpenSearch Service：[What is OpenSearch Service?](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/what-is.html)、[OpenSearch Serverless](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/serverless.html)、[OpenSearch Ingestion](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/ingestion.html)
- DDIA 系列：[儲存與檢索](/post/ddia/storage-retrieval/)、[批次處理](/post/ddia/batch-processing/)
