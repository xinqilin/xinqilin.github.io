---
title: "災難復原與遷移：RPO 與 RTO、四種 DR 策略、AWS Backup，以及 7R、MGN、DMS、DataSync 與 Transfer Family"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 7-2：從第一次災難演練花了 19 小時說起，整理 RPO 與 RTO、四種 DR 策略、AWS Backup，以及 7R 遷移策略與 MGN、DMS、DataSync、Transfer Family"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Disaster Recovery", "AWS Backup", "AWS DMS"]
---

> **AWS SAA 系列** Part 7-2｜上一篇：[監控與自動化](/post/aws/monitoring-automation/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[2-2 DNS、邊緣與混合連線](/post/aws/dns-edge-hybrid/)（Route 53 failover、專線）、[5-1 關聯式資料庫](/post/aws/relational-databases/)（Aurora Global Database）。備援與故障轉移的原理見 System Design 系列的 [備援、故障轉移與災難復原](/post/systemdesign/redundancy-failover-dr/)；這篇只講 AWS 的選項。

## 精華

5-1 把跨 Region 的災難復原留到了這裡。在決定要花多少錢之前，團隊先做了一次演練：假設東京 Region 整個不能用，目標是 4 小時內在大阪恢復訂單與查件。大家都以為有備份就夠了。

```diagram
title: 第一次災難演練：19 小時才在大阪恢復
actors: O 演練負責人 | B 東京的備份 | K KMS | X 大阪
O -> B: 找最新的 Aurora 快照
  Aurora 每天有快照，4-1 還把照片複寫到了備份帳號。
note B: 快照與 AMI 都只在東京 [danger]
  第一個發現：快照確實複製到了備份帳號，但備份帳號的資源也在東京。AMI 與 ECR 的映像檔同樣只有東京有。
O -> K: 在大阪解密快照
K --> O: 金鑰只在東京 [danger]
  第二個發現：快照用東京的 customer managed key 加密。KMS key 屬於單一 Region，把加密的快照複製到大阪時，必須指定大阪的 key；而這一步只能趁東京還能用的時候做。演練時東京其實還在，才補得回來。
O -> X: 部署 CloudFormation
X --> O: AZ 名稱與 AMI ID 寫死 [danger]
  第三個發現：範本裡寫死了東京的 AZ 名稱與 AMI ID。改範本、重建映像檔、等快照複製完，演練花了 19 小時。
note X: 平時就在大阪準備好 [ok]
  修正：訂單資料庫改用 Aurora Global Database，大阪隨時有一份（pilot light）；AWS Backup 每天把其他資料複製到大阪；映像檔與範本都能在兩個 Region 部署；每季演練一次。
```

- **RPO 是能遺失多少資料，RTO 是能停多久**：先依業務定出這兩個數字，再選策略
- **四種策略的成本與恢復時間互相交換**：backup and restore 最便宜、最慢；pilot light 讓資料一直在另一個 Region；warm standby 跑著一份縮小的完整環境；multi-site active/active 最貴、恢復時間接近零
- **跨 Region 的復原要事先準備**：快照、AMI、映像檔、KMS key、範本，災難發生時才複製就來不及了
- **AWS Backup 集中管理備份**：跨帳號、跨 Region 複製，Vault Lock 讓備份刪不掉
- **遷移先分類**：7R 決定每個系統怎麼搬，再選 MGN、DMS、DataSync、Transfer Family 等工具

## 重點

### RPO 與 RTO

- **RPO（Recovery Point Objective）**：從最後一個復原點到災難發生，最多能接受多久；也就是最多能遺失多少時間的資料
- **RTO（Recovery Time Objective）**：從服務中斷到恢復，最多能接受多久

兩者越小，架構越貴。不是每個系統都需要同樣的等級：訂單可能要求 RPO 1 分鐘，月報表也許一天都無所謂。

### 四種 DR 策略

| 策略 | 另一個 Region 平時有什麼 | 恢復時要做什麼 | 成本 |
|---|---|---|---|
| Backup and restore | 只有備份（快照、S3 複本） | 用備份與 IaC 重建整個環境 | 最低 |
| Pilot light | 資料一直在複寫（資料庫、物件儲存）；應用程式伺服器關著 | 啟動並擴展應用程式，切換流量 | 低 |
| Warm standby | 一份縮小但完整運作的環境 | 擴展容量，切換流量；平時就能接少量流量 | 中 |
| Multi-site active/active | 兩邊都在服務正式流量 | 把流量從故障的 Region 移走 | 最高 |

RPO 與 RTO 依序變小。考題常用的量級是：backup and restore 以小時計，pilot light 數十分鐘，warm standby 數分鐘，active/active 接近零；AWS 的白皮書只給相對的描述，實際的數字要靠演練量出來。Pilot light 與 warm standby 的差別在於：pilot light 不先做一些動作就無法處理請求，warm standby 可以立刻用較小的容量接流量。

各服務的跨 Region 機制：

| 資料或元件 | 跨 Region 的做法 |
|---|---|
| Aurora | Global Database（5-1），promote 次要 Region 不到一分鐘 |
| RDS | 跨 Region 讀取複本、自動備份跨 Region 複寫（5-1） |
| DynamoDB | Global tables（5-2） |
| S3 | Cross-Region Replication（4-1） |
| EBS、AMI | 快照與 AMI 屬於單一 Region，要複製到目的 Region |
| KMS | key 屬於單一 Region；複製加密的快照時指定目的 Region 的 key，或使用 multi-Region key（1-2） |
| 流量切換 | Route 53 failover 路由加健康檢查（2-2） |

另外有 **Elastic Disaster Recovery**：持續把伺服器的區塊層級資料複寫到 AWS 的 staging 子網路，需要時幾分鐘內啟動復原用的執行個體；適合 EC2 或地端的伺服器，採用的是 pilot light 的做法。

### AWS Backup

- **集中備份**：EBS、EC2、RDS、Aurora、DynamoDB、EFS、FSx、S3、Storage Gateway 等用同一個備份計畫管理排程與保留期限
- **跨 Region、跨帳號複製**：可以排在備份計畫裡自動執行；跨帳號要在同一個 Organizations 裡，目的 vault 不能是預設的 vault；複本會用目的 vault 的 key 重新加密
- **Backup policy**：在 Organizations 層級套用備份計畫到所有帳號
- **Vault Lock**：governance 模式有足夠權限的人可以移除；compliance 模式在冷卻期（至少 3 天）之後，任何人包括 AWS 都不能修改或刪除
- **Logically air-gapped vault**：比一般 vault 更隔離的備份存放處，用來防勒索軟體
- **Restore testing**：定期自動測試備份能不能還原

### 7R 遷移策略

| 策略 | 做法 |
|---|---|
| Retire | 停用或封存不再需要的系統 |
| Retain | 暫時留在原地，還不搬 |
| Rehost | 原封不動搬上來（lift and shift） |
| Relocate | 不改應用程式，搬到雲端版本的平台，或換 VPC、Region、帳號 |
| Repurchase | 換成另一個產品，通常是 SaaS（drop and shop） |
| Replatform | 搬上來時做一些最佳化，例如改用託管資料庫（lift, tinker, and shift） |
| Refactor | 改寫架構，充分使用雲端原生的功能 |

### 遷移工具

| 工具 | 搬什麼 | 重點 |
|---|---|---|
| Application Migration Service（MGN） | 伺服器（rehost） | 持續的區塊層級複寫，先啟動測試用的執行個體驗證，再 cutover；文件現在稱為 AWS Transform MGN |
| Database Migration Service（DMS） | 資料庫 | 同引擎或異質引擎；一次搬完，或持續複寫變更讓兩邊同步，縮短停機；異質引擎用 DMS Schema Conversion 或 AWS SCT 轉換 schema |
| DataSync | 檔案與物件 | 線上傳輸，地端的 NFS、SMB、HDFS、物件儲存到 S3、EFS、FSx；自動加密與驗證資料完整性 |
| Transfer Family | 用 SFTP、FTPS、FTP、AS2 傳檔的流程 | 託管的端點，資料存到 S3 或 EFS；合作夥伴的客戶端不必改 |
| Snowball Edge | 離線搬運大量資料 | 實體裝置；已不開放給新客戶，現在的建議是 DataSync（線上）或 Data Transfer Terminal（實體） |
| Storage Gateway | 地端持續使用 AWS 的儲存 | 4-2 |

規劃類的服務也在變：Migration Hub 與 Application Discovery Service 從 2025 年 11 月 7 日起不再開放給新客戶，AWS 建議改用 AWS Transform。考題仍可能出現這些名字。

**要不要用網路傳？** 先算一下：200 TB 經過 1 Gbps 的專線，跑滿也要約 18.5 天（200 × 10¹² × 8 ÷ 10⁹ 秒）；專線白天還有正式流量，只能用一半的頻寬、每晚 10 小時的話，要三個月左右。數字算完再決定是線上慢慢傳、加頻寬，還是走實體搬運（見 System Design 系列的 [Napkin Math](/post/systemdesign/napkin-math/)）。

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| RTO、RPO 以小時計，成本最低 | Backup and restore |
| 資料要一直在另一個 Region，平時成本要低，RTO 數十分鐘 | Pilot light |
| 另一個 Region 要隨時能接一部分流量，RTO 數分鐘 | Warm standby |
| RTO 接近零 | Multi-site active/active |
| Aurora 跨 Region，RPO 以秒計 | Aurora Global Database |
| 集中管理多種服務、多個帳號的備份 | AWS Backup |
| 備份不能被任何人刪除，包括管理員 | AWS Backup Vault Lock（compliance 模式） |
| 加密的快照複製到另一個 Region | 指定目的 Region 的 KMS key |
| 大量伺服器原封不動搬上來 | Application Migration Service |
| 資料庫搬遷，停機要最短 | DMS 全量載入加持續複寫 |
| Oracle、SQL Server 換成 Aurora 或 PostgreSQL | DMS Schema Conversion（或 SCT）加 DMS |
| 地端的檔案定期同步到 S3 或 EFS | DataSync |
| 合作夥伴用 SFTP 上傳，不想改他們的流程 | Transfer Family |
| 幾十 TB 以上、頻寬不夠、要幾週才傳得完 | 考題的答案是 Snowball Edge（現實中已不開放給新客戶） |
| 軟體授權綁實體核心，要搬上來 | EC2 Dedicated Hosts |

常見的陷阱：

- **以為有備份就等於能在另一個 Region 復原**：備份、AMI、key、範本都要在那個 Region
- **把 pilot light 與 warm standby 搞混**：pilot light 的應用程式平常是關著的
- **用 DMS 轉換 schema**：異質引擎的 schema 要先用 Schema Conversion 或 SCT 轉
- **用 DataSync 讓合作夥伴上傳檔案**：外部的 SFTP 用 Transfer Family
- **所有系統都要求 active/active**：先依 RPO、RTO 分級

## 架構

災難復原：

| 決定 | 原因 | 代價 |
|---|---|---|
| 依系統分級：訂單與查件 RPO 1 分鐘、RTO 1 小時；報表與分析 RPO 與 RTO 都是 1 天 | 不是每個系統都值得同樣的花費 | 分級要每年和業務一起檢討 |
| 訂單資料庫用 Aurora Global Database，次要叢集在大阪；API 平常不在大阪跑（pilot light） | 資料隨時在大阪，promote 不到一分鐘 | 大阪多一個資料庫叢集的費用 |
| ECR 映像檔複寫到大阪；範本把 Region、AZ、AMI 改成參數；演練時用 CloudFormation 在大阪啟動 API | 啟動只剩下部署與擴展的時間 | 每次改範本都要確認兩個 Region 都能部署 |
| 簽收照片與簽收紀錄再加一條到大阪的 CRR（4-1 已有到備份帳號的複寫） | 大阪的查件頁要看得到照片 | 儲存與跨 Region 傳輸的費用 |
| 其他資料用 AWS Backup：每天備份，自動複製到備份帳號，並在大阪保留一份；備份帳號的 vault 用 compliance 模式的 Vault Lock | 正式帳號被入侵也刪不掉備份 | 鎖定後不能縮短保留期間 |
| 每一種要在大阪解密的資料，事先在大阪準備好 KMS key，複製時指定它 | 東京不能用的時候，就沒辦法再重新加密 | 多一組 key 要管理 |
| 1-1 的 SCP 允許的 Region 加上大阪 | 原本只允許東京與台北，大阪什麼都建不起來；演練時是用臨時的例外才部署成功 | 多一個 Region 要納入 Config、GuardDuty 與預算的範圍 |
| CloudFront 的來源改成 Route 53 failover 紀錄：主要指向東京的 ALB，次要指向大阪的 ALB | 切換不必改程式，也不必改 CloudFront | 健康檢查要檢查真正的服務，不只是首頁 |
| 每季演練一次；AWS Backup restore testing 每週自動驗證還原 | 這次就是演練才發現問題 | 演練要花人力 |
| 不用 multi-site active/active | 訂單寫入兩邊同時進行要處理衝突，成本也加倍 | RTO 不是零 |

收購的倉儲業者的遷移計畫：

| 系統 | 策略 | 做法 | 原因 |
|---|---|---|---|
| WMS 應用程式伺服器 | Rehost | MGN 複寫到 EC2 Dedicated Hosts | 授權綁實體核心（3-1 留到這裡的問題）；先搬上來再談改寫 |
| WMS 資料庫（SQL Server） | Replatform | DMS 全量載入加持續複寫到 RDS for SQL Server，週日凌晨 30 分鐘停寫切換 | 停機最短；改成 PostgreSQL 要動預存程序，之後再評估 |
| WMS 與掃描槍之間的 ActiveMQ | Replatform | Amazon MQ（6-1） | 不必改 WMS 的程式 |
| 共用資料夾 | Replatform | 已經搬到 FSx（4-2） | |
| 200 TB 的歷史簽單掃描檔 | 資料搬移 | DataSync 經專線在夜間傳到 S3，限制頻寬 | 不急著用；Snowball Edge 已不開放給新客戶 |
| 供應商上傳出貨清單的 FTP 伺服器 | Replatform | Transfer Family 的 SFTP 端點，存到 S3 | 供應商只要換連線位址；順便淘汰明碼的 FTP |
| 自建的郵件伺服器 | Repurchase | 改用 SaaS 郵件 | 沒有人想再維護它 |
| 舊的報表系統 | Retire | 匯出資料後停用 | 6-2 的資料平台已經取代它 |
| 倉庫裡的標籤列印伺服器 | Retain | 留在倉庫 | 要直接連實體印表機，搬上雲沒有好處 |

## 練習題

### 1. 最便宜的 DR（領域 4）

一個內部的文件管理系統，業務可以接受停機 24 小時、遺失最多 12 小時的資料。公司要在另一個 Region 準備災難復原，成本要最低。應該用哪種策略？

- A. Backup and restore
- B. Pilot light
- C. Warm standby
- D. Multi-site active/active

<details>
<summary>答案與解析</summary>

**答案：A**

RPO 與 RTO 都以小時計，只要把備份定期複製到另一個 Region，災難時再用 IaC 重建就夠了。

- B、C、D：平時就有資源在另一個 Region 執行，成本更高，這個情境用不到

</details>

### 2. 資料一直在另一個 Region（領域 2）

一個電商的訂單系統使用 Aurora MySQL。公司要求另一個 Region 的資料延遲不超過幾秒，RTO 30 分鐘以內，但平時不想在另一個 Region 跑應用程式伺服器。應該怎麼做？

- A. 每天把 Aurora 快照複製到另一個 Region
- B. Aurora Global Database 在另一個 Region 建立次要叢集；應用程式的 AMI 與範本準備好，災難時再啟動
- C. 在兩個 Region 都跑完整的應用程式與資料庫，同時接正式流量
- D. 在同一個 Region 開啟 Multi-AZ

<details>
<summary>答案與解析</summary>

**答案：B**

這是 pilot light：資料持續複寫，應用程式伺服器平時關著，災難時啟動。

- A：RPO 是一天，從快照還原也很難在 30 分鐘內完成
- C：active/active，成本遠高於需求
- D：Multi-AZ 擋不住 Region 層級的災難

</details>

### 3. 立刻能接流量（領域 2）

一個金融服務的 API 要求災難時幾分鐘內恢復。公司願意在另一個 Region 持續付費維持一份縮小的完整環境，但不想讓兩個 Region 同時處理全部的正式流量。應該用哪種策略？

- A. Backup and restore
- B. Pilot light
- C. Warm standby
- D. Multi-site active/active

<details>
<summary>答案與解析</summary>

**答案：C**

Warm standby 在另一個 Region 跑著縮小但完整運作的環境，災難時擴展容量、切換流量，幾分鐘內就能服務。

- A：恢復以小時計
- B：應用程式要先啟動，比 warm standby 慢
- D：兩邊同時處理全部流量，超出需求

</details>

### 4. 刪不掉的集中備份（領域 1，選兩個）

一家公司有 30 個帳號，使用 EBS、RDS、DynamoDB 與 EFS。資安團隊要集中管理所有備份，並複製到一個專用的備份帳號；即使攻擊者取得管理員權限，也不能刪除那個帳號裡的備份。應該做哪兩件事？（選兩個）

- A. 用 AWS Backup 建立備份計畫，透過 Organizations 的 backup policy 套用到所有帳號，並自動複製到備份帳號
- B. 在備份帳號的 vault 開啟 compliance 模式的 Vault Lock
- C. 每個服務各自寫 Lambda 函式建立快照
- D. 在備份帳號開啟 CloudTrail
- E. 用 S3 生命週期規則管理快照

<details>
<summary>答案與解析</summary>

**答案：A、B**

AWS Backup 用同一個計畫管理多種服務與多個帳號；compliance 模式的 Vault Lock 在冷卻期之後，任何人都不能刪除備份。

- C：要維護大量的自訂程式，也做不到不可刪除
- D：只記錄誰刪了，不能阻止
- E：EBS 與 RDS 的快照不歸 S3 的生命週期管理

</details>

### 5. 換資料庫引擎（領域 3）

一家公司要把地端的 Oracle 資料庫搬到 Aurora PostgreSQL，停機時間要最短。應該怎麼做？

- A. 用 DMS Schema Conversion（或 AWS SCT）轉換 schema，再用 DMS 全量載入並持續複寫變更，最後切換
- B. 匯出 Oracle 的資料檔，直接匯入 Aurora
- C. 用 Application Migration Service 複寫資料庫伺服器
- D. 用 DataSync 複製資料庫的檔案

<details>
<summary>答案與解析</summary>

**答案：A**

異質引擎要先轉換 schema；DMS 在全量載入之後持續複寫變更，兩邊保持同步，只在最後切換時短暫停寫。

- B：Oracle 的資料檔不能直接給 PostgreSQL 用，匯出匯入期間也要停機
- C：MGN 搬的是整台伺服器，結果還是 Oracle
- D：複製資料檔不會轉換引擎，資料庫運作中的檔案也不一致

</details>

### 6. 大量伺服器搬遷（領域 3）

一家公司的資料中心合約明年到期，要在三個月內把 300 台 VMware 虛擬機搬到 AWS，應用程式不做任何修改，每台的停機要最短。應該用什麼？

- A. AWS Application Migration Service
- B. 每台虛擬機手動匯出映像檔再匯入
- C. AWS DMS
- D. 全部改寫成容器再部署到 ECS

<details>
<summary>答案與解析</summary>

**答案：A**

MGN 持續複寫伺服器的區塊層級資料，可以先啟動測試，再在短暫的切換時間內 cutover，適合大量的 rehost。

- B：300 台手動處理太慢，停機時間也長
- C：DMS 搬的是資料庫，不是整台伺服器
- D：refactor 需要時間，違反不修改與三個月的條件

</details>

### 7. 地端檔案同步到 S3（領域 3）

一家公司地端的 NAS 透過 NFS 提供 80 TB 的檔案，要持續同步到 S3 作為分析的來源。每晚只能使用一部分專線頻寬，傳完要驗證資料完整。應該用什麼？

- A. AWS DataSync，排程在夜間執行並限制頻寬
- B. AWS Transfer Family
- C. 在一台 EC2 上用 rsync 掛載 NAS
- D. S3 Transfer Acceleration

<details>
<summary>答案與解析</summary>

**答案：A**

DataSync 是線上的資料傳輸服務，支援 NFS 等來源，自動加密與驗證完整性，可以排程與限制頻寬。

- B：Transfer Family 提供 SFTP 等端點給別人上傳，不負責同步地端的 NAS
- C：要自己處理平行、重試、驗證與排程
- D：只加速上傳，不負責同步與驗證

</details>

### 8. 合作夥伴的 SFTP（領域 3）

一家物流公司的數百個供應商每天用 SFTP 上傳出貨清單到公司的 SFTP 伺服器。公司要把伺服器搬到 AWS，檔案直接存進 S3，但供應商的客戶端與帳號流程都不能改。應該用什麼？

- A. AWS Transfer Family 的 SFTP 端點，存放在 S3
- B. AWS DataSync
- C. 一台 EC2 跑 SFTP 伺服器，定期把檔案複製到 S3
- D. S3 presigned URL

<details>
<summary>答案與解析</summary>

**答案：A**

Transfer Family 提供託管的 SFTP 端點，檔案直接存進 S3，供應商只要換連線位址。

- B：DataSync 不提供給外部連線的 SFTP 端點
- C：可行，但要自己維運伺服器與高可用
- D：供應商要改成 HTTP 上傳，違反不改客戶端的條件

</details>

能復原、也搬完了，最後剩下一個每個月都會出現的問題：帳單。前面每一篇都在決定表裡寫了「代價」，下一篇把它們放在一起看。下一篇：[成本優化](/post/aws/cost-optimization/)。

## 參考資料

- [Disaster Recovery of Workloads on AWS: Recovery in the Cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html)、[Business continuity plan](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/business-continuity-plan-bcp.html)
- AWS Backup Developer Guide：[What is AWS Backup?](https://docs.aws.amazon.com/aws-backup/latest/devguide/whatisbackup.html)、[Cross-Region backup](https://docs.aws.amazon.com/aws-backup/latest/devguide/cross-region-backup.html)、[Cross-account backup](https://docs.aws.amazon.com/aws-backup/latest/devguide/create-cross-account-backup.html)、[Backup policies](https://docs.aws.amazon.com/aws-backup/latest/devguide/manage-cross-account.html)、[Vault Lock](https://docs.aws.amazon.com/aws-backup/latest/devguide/vault-lock.html)、[Logically air-gapped vault](https://docs.aws.amazon.com/aws-backup/latest/devguide/logicallyairgappedvault.html)、[Restore testing](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing.html)
- [AWS Elastic Disaster Recovery](https://docs.aws.amazon.com/drs/latest/userguide/what-is-drs.html)、[KMS multi-Region keys](https://docs.aws.amazon.com/kms/latest/developerguide/multi-region-keys-overview.html)、[Copying a DB cluster snapshot](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/USER_CopySnapshot.html)、[Copy an AMI](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/CopyingAMIs.html)
- AWS Prescriptive Guidance，[Migration strategies](https://docs.aws.amazon.com/prescriptive-guidance/latest/large-migration-guide/migration-strategies.html)
- [AWS Transform MGN](https://docs.aws.amazon.com/mgn/latest/ug/what-is-application-migration-service.html)、[AWS DMS](https://docs.aws.amazon.com/dms/latest/userguide/Welcome.html)、[AWS DataSync](https://docs.aws.amazon.com/datasync/latest/userguide/what-is-datasync.html)、[AWS Transfer Family](https://docs.aws.amazon.com/transfer/latest/userguide/what-is-aws-transfer-family.html)、[AWS Snowball Edge](https://docs.aws.amazon.com/snowball/latest/developer-guide/whatisedge.html)、[AWS Migration Hub](https://docs.aws.amazon.com/migrationhub/latest/ug/whatishub.html)、[Application Discovery Service availability change](https://docs.aws.amazon.com/application-discovery/latest/userguide/application-discovery-service-availability-change.html)、[AWS Transform](https://docs.aws.amazon.com/transform/latest/userguide/what-is-service.html)
- System Design 系列：[備援、故障轉移與災難復原](/post/systemdesign/redundancy-failover-dr/)、[Napkin Math](/post/systemdesign/napkin-math/)
