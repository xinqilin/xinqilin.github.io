---
title: "總複習：SAA-C03 綜合模擬 20 題、關鍵字總表與最常混淆的服務"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 8-1：系列的總複習，用 20 題綜合情境模擬 SAA-C03，整理四大領域的關鍵字總表、最常混淆的服務與常見陷阱，以及物流平台的最終架構"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "AWS Certification", "Well-Architected"]
---

> **AWS SAA 系列** Part 8-1（總複習）｜上一篇：[成本優化](/post/aws/cost-optimization/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 考試的形式、計分與讀題的方法在 [Part 0](/post/aws/saa-exam-map/)。這篇不講新的服務，把前面 17 篇的決定串起來。

## 精華

Part 0 跟著一個查件請求走過 Region、可用區與邊緣節點。一年後，同一個請求走的路沒有變，路上多了這個系列寫過的每一個決定。

```diagram
title: 一年後，同一個查件請求
actors: U 收件人 | E CloudFront | A 查件 API | D 資料層 | O 大阪
U -> E: 打開查件頁
  邊緣多了 WAF，擋掉爬蟲與 SQL injection（1-3）。頁面從 S3 經 OAC 回應，bucket 本身不公開（2-2、4-1）。
E -> A: 回源查包裹狀態
  ALB 只接受 CloudFront 的流量。API 跑在三個 AZ 的 Fargate 上（3-2），用 task role 取得臨時憑證（1-1），資料庫密碼由 RDS 管理、存在 Secrets Manager（1-2）。
A -> D: 先查快取
  回應先查 ElastiCache；沒有才讀 Aurora 的 reader 與 DynamoDB 的最新位置表（5-1、5-2）。
D --> U: 包裹狀態 [ok]
note A: 每一層都有人看著 [ok]
  ALB 的 5xx 與延遲有告警，Synthetics canary 每 5 分鐘走一次查件（7-1）；路上的每個資源都有 team 標籤，費用算得到團隊（7-3）。
note O: 東京出事也接得住 [ok]
  訂單與狀態在大阪有一份 Aurora Global Database，映像檔與範本都能在大阪部署（7-2）。考試的每一題，都是這條路上的某個決定換一個情境再問一次。
```

- **怎麼用這篇**：先跳到練習題，計時 40 分鐘做完 20 題（正式考試平均每題 2 分鐘），再用最後的成績對照表回去讀錯的篇
- **題數照正式的比重**：安全 6 題、韌性 5 題、效能 5 題、成本 4 題，三題複選
- **讀題的順序不變**：先找問句的限制條件，刪掉違反硬性需求的選項，再挑最符合限制條件的那一個
- **錯誤選項大多「可行」**：錯在不夠省、維運太多、可用性不夠，或要改程式
- **容易混淆的服務成對記**：下面的表把它們放在一起

## 重點

### 關鍵字總表

**領域 1：安全**

| 題目的情境 | 答案的方向 | 篇 |
|---|---|---|
| 不用長期金鑰、跨帳號存取 | IAM role 加 STS AssumeRole | [1-1](/post/aws/iam-multi-account/) |
| 所有成員帳號都不能做某件事，包括帳號的管理員 | SCP | [1-1](/post/aws/iam-multi-account/) |
| 讓開發者建立 role，但不能藉此升權 | Permissions boundary | [1-1](/post/aws/iam-multi-account/) |
| 員工用公司帳號登入多個 AWS 帳號 | IAM Identity Center | [1-1](/post/aws/iam-multi-account/) |
| App 的使用者註冊登入；換取 AWS 臨時憑證 | Cognito user pool；identity pool | [1-1](/post/aws/iam-multi-account/) |
| 自己控制金鑰、稽核每次使用 | SSE-KMS 加 customer managed key | [1-2](/post/aws/kms-encryption-secrets/) |
| 資料庫密碼自動輪替 | Secrets Manager | [1-2](/post/aws/kms-encryption-secrets/) |
| SQL injection、單一 IP 大量請求 | WAF（managed rules、rate-based rule） | [1-3](/post/aws/edge-protection-threat-detection/) |
| 偵測入侵；找弱點；找 S3 裡的個資 | GuardDuty；Inspector；Macie | [1-3](/post/aws/edge-protection-threat-detection/) |
| 私有子網路存取 S3，不經網際網路 | Gateway endpoint | [2-1](/post/aws/vpc-networking/) |
| bucket 只允許從某個 VPC endpoint 存取 | Bucket policy 的 `aws:SourceVpce` 條件 | 本篇第 8 題 |
| 不可竄改，連 root 都刪不掉 | S3 Object Lock compliance 模式 | [4-1](/post/aws/s3-storage/) |
| 誰做了什麼；設定變成什麼樣 | CloudTrail；Config | [7-1](/post/aws/monitoring-automation/) |

**領域 2：韌性**

| 題目的情境 | 答案的方向 | 篇 |
|---|---|---|
| 元件解耦、吸收尖峰 | SQS | [6-1](/post/aws/messaging-streaming/) |
| 一個事件給多個獨立的處理者 | SNS 扇出到多個 SQS | [6-1](/post/aws/messaging-streaming/) |
| 嚴格順序、不重複處理 | SQS FIFO | [6-1](/post/aws/messaging-streaming/) |
| 依事件內容路由、接 SaaS 的事件 | EventBridge | [6-1](/post/aws/messaging-streaming/) |
| 多步驟流程、等待、重試與補償 | Step Functions | [3-2](/post/aws/containers-serverless/) |
| AZ 故障時自動切換、不遺失已提交的資料 | RDS Multi-AZ | [5-1](/post/aws/relational-databases/) |
| 跨 Region，RPO 以秒計 | Aurora Global Database | [5-1](/post/aws/relational-databases/) |
| DynamoDB 多個 Region 都要寫入 | Global tables | [5-2](/post/aws/dynamodb-caching/) |
| 擴展時使用者被登出 | session 移到 ElastiCache 或 DynamoDB | 本篇第 10 題 |
| Region 之間主備切換 | Route 53 failover 路由加健康檢查 | [2-2](/post/aws/dns-edge-hybrid/) |
| 依 RPO 與 RTO 選 DR 策略 | Backup and restore、pilot light、warm standby、active/active | [7-2](/post/aws/disaster-recovery-migration/) |
| 備份集中管理、刪不掉 | AWS Backup 加 Vault Lock | [7-2](/post/aws/disaster-recovery-migration/) |

**領域 3：效能**

| 題目的情境 | 答案的方向 | 篇 |
|---|---|---|
| 全球各地上傳大檔到同一個 bucket | S3 Transfer Acceleration（加上分段上傳） | 本篇第 3 題 |
| HTTP 內容加速 | CloudFront | [2-2](/post/aws/dns-edge-hybrid/) |
| TCP／UDP、固定 IP、秒級切換 Region | Global Accelerator | [2-2](/post/aws/dns-edge-hybrid/) |
| 擴展的依據 | Target tracking；SQS 的工作用每台的待處理量 | [3-1](/post/aws/ec2-autoscaling-elb/)、本篇第 2 題 |
| Lambda 的連線打爆資料庫 | RDS Proxy | [3-2](/post/aws/containers-serverless/) |
| 關聯式資料庫讀取量大 | Read replica；Aurora 的 reader 與 custom endpoint | [5-1](/post/aws/relational-databases/) |
| DynamoDB 的讀取要微秒延遲 | DAX | [5-2](/post/aws/dynamodb-caching/) |
| 熱分區、寫入被節流 | 分散的分區鍵 | [5-2](/post/aws/dynamodb-caching/) |
| Linux 共用檔案；Windows SMB；HPC 讀 S3 | EFS；FSx for Windows；FSx for Lustre | [4-2](/post/aws/block-file-storage/) |
| 極高 IOPS；暫存的高速磁碟 | io2 Block Express；instance store | [4-2](/post/aws/block-file-storage/) |
| 即時串流、多個消費者、可以重播 | Kinesis Data Streams | [6-1](/post/aws/messaging-streaming/) |
| 串流資料寫進 S3，不想管理 | Data Firehose | [6-1](/post/aws/messaging-streaming/) |

**領域 4：成本**

| 題目的情境 | 答案的方向 | 篇 |
|---|---|---|
| 穩定的運算用量 | Savings Plans | [3-1](/post/aws/ec2-autoscaling-elb/)、[7-3](/post/aws/cost-optimization/) |
| 可以中斷的工作 | Spot | [3-1](/post/aws/ec2-autoscaling-elb/) |
| 存取模式已知；未知 | 生命週期規則；Intelligent-Tiering | [4-1](/post/aws/s3-storage/) |
| Athena 太貴 | Parquet 加分割區 | [6-2](/post/aws/data-analytics/) |
| NAT 費用高，大量存取 S3 或 DynamoDB | Gateway endpoint | [2-1](/post/aws/vpc-networking/) |
| 不想管容量的資料庫或快取 | Aurora Serverless v2、DynamoDB on-demand、ElastiCache Serverless | [5-1](/post/aws/relational-databases/)、[5-2](/post/aws/dynamodb-caching/) |
| 超過預算之前通知 | Budgets | [7-3](/post/aws/cost-optimization/) |
| 規格開太大 | Compute Optimizer | [7-3](/post/aws/cost-optimization/) |

### 最常混淆的服務

| 一組 | 差別 | 篇 |
|---|---|---|
| CloudWatch、CloudTrail、Config | 表現如何；誰呼叫了哪個 API；資源的設定與合規 | [7-1](/post/aws/monitoring-automation/) |
| SCP、IAM policy、permissions boundary | SCP 限制整個帳號、不給權限；IAM policy 給權限；boundary 限制單一使用者或 role 的上限 | [1-1](/post/aws/iam-multi-account/) |
| Secrets Manager、Parameter Store | 要自動輪替選 Secrets Manager；一般設定值選 Parameter Store | [1-2](/post/aws/kms-encryption-secrets/) |
| Shield、WAF | Shield 擋 DDoS；WAF 依請求內容擋（第 7 層） | [1-3](/post/aws/edge-protection-threat-detection/) |
| Security group、NACL | SG 在網卡、有狀態、只能允許；NACL 在子網路、無狀態、可以拒絕 | [2-1](/post/aws/vpc-networking/) |
| Gateway endpoint、interface endpoint | Gateway 只有 S3 與 DynamoDB、免費、靠路由表；interface 是 ENI、收費、地端也能用 | [2-1](/post/aws/vpc-networking/) |
| CloudFront、Global Accelerator | 快取 HTTP 內容；更好的路、固定 IP、TCP／UDP | [2-2](/post/aws/dns-edge-hybrid/) |
| Multi-AZ、read replica | 高可用、同步、備援不服務讀取；擴展讀取、非同步、要手動升級 | [5-1](/post/aws/relational-databases/) |
| DAX、ElastiCache | DynamoDB 專用、換 client 就好；什麼都能快取、要自己寫快取邏輯 | [5-2](/post/aws/dynamodb-caching/) |
| SQS、SNS、EventBridge、Kinesis | 佇列；推送扇出；依規則路由；可重播的串流 | [6-1](/post/aws/messaging-streaming/) |
| EBS、EFS、FSx | 單一 AZ 的區塊磁碟；Linux 的共用檔案；Windows、Lustre 等專用檔案系統 | [4-2](/post/aws/block-file-storage/) |
| DataSync、Transfer Family、Storage Gateway | 一次或定期搬資料；給外部用 SFTP 上傳；地端持續使用 AWS 的儲存 | [7-2](/post/aws/disaster-recovery-migration/)、[4-2](/post/aws/block-file-storage/) |
| Pilot light、warm standby | 應用程式平時關著；平時就跑著縮小的完整環境 | [7-2](/post/aws/disaster-recovery-migration/) |
| Cost Explorer、Budgets、Cost Anomaly Detection | 分析與預測；設門檻與通知；不必設門檻的異常偵測 | [7-3](/post/aws/cost-optimization/) |

## 考試怎麼問

前面各篇最常出現的陷阱，濃縮成一張清單：

- **選了技術上最好、不是最符合問句的**：問「最省錢」就不要選最快的
- **忘了題目要求不改程式**：refactor、換資料庫引擎、改用另一套 SDK 都算改程式
- **單一 AZ 的答案**：一個 NAT Gateway、一台 EC2、EBS 都是 AZ 層級的
- **把偵測當成阻止**：Config、GuardDuty、CloudTrail 都不會擋下操作；要阻止用 SCP、IAM、WAF
- **把 read replica 當高可用、把 Multi-AZ 的備援當讀取擴展**
- **以為 security group 能拒絕某個 IP**：它只能允許，拒絕用 NACL 或 WAF
- **以為 SCP 會給權限**：它只限制上限，也不影響 management 帳號
- **以為 SQS 的一則訊息能給多個消費者**：要多個消費者用 SNS 扇出，或 Kinesis
- **以為停止 EC2 就不收費、跨 AZ 流量免費**
- **以為快照、AMI、KMS key 可以直接在另一個 Region 用**：都屬於單一 Region，要事先複製或準備

作答的策略：

1. 不確定的題目先選一個答案並標記，最後再回頭看；沒作答算錯，猜錯不倒扣
2. 複選題照題目寫的數量選
3. 兩個選項都對時，回去看問句的限制條件，通常只有一個最符合
4. 選項裡出現自己沒聽過的服務名稱，先不要排除，也不要因為新奇就選它；看它是否滿足限制條件

## 架構

物流平台一年後的樣子：

| 層 | 最後的樣子 | 篇 |
|---|---|---|
| 帳號與身分 | Organizations 拆成 management、security、prod、staging、sandbox，另有備份與分析帳號；員工用 Identity Center；服務用 task role；SCP 限制 Region、禁止停用 CloudTrail | [1-1](/post/aws/iam-multi-account/) |
| 加密與機密 | 依資料類別各一把 customer managed key；資料庫密碼由 RDS 管理、存在 Secrets Manager；ACM 憑證 | [1-2](/post/aws/kms-encryption-secrets/) |
| 邊界與偵測 | WAF 的 rate-based rule 與 Bot Control；GuardDuty、Inspector、Macie 委派給 security 帳號；出站經 Network Firewall | [1-3](/post/aws/edge-protection-threat-detection/) |
| 網路 | 三個 AZ、三層子網路；每個 AZ 一個 NAT；S3 與 DynamoDB 的 gateway endpoint；Transit Gateway；兩條 Direct Connect 加 VPN 備援 | [2-1](/post/aws/vpc-networking/)、[2-2](/post/aws/dns-edge-hybrid/) |
| 邊緣 | CloudFront：靜態檔案從 S3（OAC），API 回源到只接受 CloudFront 的 ALB；簽收照片用 signed URL | [2-2](/post/aws/dns-edge-hybrid/) |
| 運算 | API 在 ECS on Fargate；路線規劃在 EC2 Auto Scaling，夜間重算用 Spot；簽收照片用 Lambda；退貨流程用 Step Functions | [3-1](/post/aws/ec2-autoscaling-elb/)、[3-2](/post/aws/containers-serverless/) |
| 儲存 | 照片的生命週期與版本控制；簽收紀錄用 Object Lock；倉儲的共用資料夾在 FSx for Windows；磁碟用 gp3 | [4-1](/post/aws/s3-storage/)、[4-2](/post/aws/block-file-storage/) |
| 資料庫 | Aurora PostgreSQL 一個 writer、兩個以上 reader；DynamoDB 的位置表；ElastiCache Serverless 快取查件 | [5-1](/post/aws/relational-databases/)、[5-2](/post/aws/dynamodb-caching/) |
| 解耦 | 簽收事件由 SNS 扇出到三個 SQS，各有 DLQ；EventBridge 處理 AWS 的事件與排程；Firehose 收點擊紀錄 | [6-1](/post/aws/messaging-streaming/) |
| 分析 | S3 資料湖（Parquet、分割區）、Athena workgroup、Glue、Lake Formation、Redshift Serverless | [6-2](/post/aws/data-analytics/) |
| 維運 | CloudWatch agent 與以症狀為主的告警；組織 trail；Config 自動修復；StackSets 部署基準 | [7-1](/post/aws/monitoring-automation/) |
| 災難復原 | 依系統分級；Aurora Global Database 到大阪（pilot light）；AWS Backup 加 Vault Lock；每季演練 | [7-2](/post/aws/disaster-recovery-migration/) |
| 成本 | 每個帳號的預算與預測告警；Cost Anomaly Detection；成本分配標籤；先 rightsizing 再承諾 | [7-3](/post/aws/cost-optimization/) |

## 練習題

計時 40 分鐘，做完再對答案。

### 1. 跨帳號讀取（領域 1）

analytics 帳號裡 EC2 上的程式，要讀取 prod 帳號某個 bucket 的物件。資安規定不能使用長期的 access key。應該怎麼做？

- A. 在 prod 帳號建立 IAM user，把 access key 存在 analytics 帳號的 Parameter Store
- B. 把 bucket 設成公開讀取，再限制來源 IP
- C. 在 prod 帳號建立 role，信任 analytics 帳號的執行個體 role；程式用 STS AssumeRole 取得臨時憑證
- D. 每晚用一組 access key 把物件複製到 analytics 帳號

<details>
<summary>答案與解析</summary>

**答案：C**

跨帳號存取用 role 與臨時憑證，不必發放長期金鑰。

- A：仍然是長期金鑰，只是換個地方放
- B：公開 bucket 違反最小權限，IP 也可能變
- D：還是用 access key，資料也多一份要管理

</details>

### 2. 吸收寫入的尖峰（領域 2，選兩個）

一個訂單服務在促銷時每秒收到上萬筆訂單，後端處理每筆要幾百毫秒，經常逾時，而且訂單不能遺失。應該做哪兩件事？（選兩個）

- A. 前端把訂單發到 SNS topic，由 SNS 直接推給後端的 HTTP 端點
- B. 前端把訂單寫進 SQS 佇列，後端從佇列讀取處理
- C. 把後端換成更大的執行個體，不做擴展
- D. 後端的 Auto Scaling group 依「每台執行個體的待處理訊息數」做 target tracking
- E. 把訂單先寫在前端執行個體的本機磁碟

<details>
<summary>答案與解析</summary>

**答案：B、D**

佇列吸收尖峰，訊息在處理成功之前不會消失；依每台的待處理量擴展，讓後端的數量跟著佇列長度調整。

- A：SNS 不會替後端暫存，後端忙不過來時推送會重試，最後可能失敗
- C：容量固定，尖峰時仍然不夠
- E：執行個體被終止時訂單就不見了

</details>

### 3. 全球上傳（領域 3）

一家公司的 bucket 在東京，歐洲與南美的合作夥伴每天上傳數 GB 的檔案，上傳速度很慢。應該怎麼改善，而且合作夥伴仍然直接上傳到這個 bucket？

- A. 在歐洲與南美各建一個 bucket，用 Cross-Region Replication 複寫回東京
- B. 把 bucket 改成 S3 One Zone-IA
- C. 在東京建立更大的 EC2 接收上傳
- D. 開啟 S3 Transfer Acceleration，搭配分段上傳

<details>
<summary>答案與解析</summary>

**答案：D**

Transfer Acceleration 讓上傳先到最近的 CloudFront 邊緣節點，再經過 AWS 的骨幹網路送到 bucket；分段上傳可以平行傳送大檔。

- A：合作夥伴改成上傳到別的 bucket，也多了複寫的費用與延遲
- B：儲存類別不影響上傳速度
- C：瓶頸在長距離的網路，不在接收端

</details>

### 4. 日誌的生命週期（領域 4）

應用程式的日誌存在 S3：前 30 天經常查詢，之後一年內偶爾要立即取得，一年後只為稽核保存、取回可以等 12 小時，7 年後刪除。最省錢的做法是？

- A. 全部放 S3 Standard，7 年後手動刪除
- B. 生命週期規則：30 天後轉 Standard-IA，365 天後轉 Glacier Deep Archive，7 年後刪除
- C. 30 天後轉 One Zone-IA，365 天後轉 Glacier Flexible Retrieval，永久保存
- D. 直接上傳到 Glacier Deep Archive

<details>
<summary>答案與解析</summary>

**答案：B**

存取模式已知，用生命週期依時間轉到更便宜的類別；Deep Archive 的標準取回在 12 小時內完成。

- A：一年後還放在 Standard 太貴，手動刪除也容易忘
- C：違反 7 年後刪除；Flexible Retrieval 比 Deep Archive 貴
- D：前 30 天要經常查詢，每次都要等取回

</details>

### 5. 組織層級的限制（領域 1）

一家公司用 Organizations 管理 40 個帳號。所有成員帳號裡的任何人，包括帳號的管理員，都不能停用 CloudTrail，也只能在兩個指定的 Region 建立資源。應該怎麼做？

- A. 在組織的 root 或 OU 套用 SCP，拒絕停用 CloudTrail 的動作，並限制 Region
- B. 在每個帳號的 IAM policy 裡拒絕這些動作
- C. 對每個帳號的所有使用者與 role 套用 permissions boundary
- D. 用 Config 規則檢查 CloudTrail 的狀態與資源所在的 Region

<details>
<summary>答案與解析</summary>

**答案：A**

SCP 限制成員帳號裡所有使用者與 role 的權限上限，帳號的管理員也改不了。限制 Region 時，實務上要排除 IAM 這類全球服務。

- B：帳號的管理員可以修改自己帳號的 IAM policy
- C：boundary 只作用在掛了它的對象，管理員可以拿掉
- D：Config 只偵測，事情已經發生了

</details>

### 6. AZ 故障不遺失資料（領域 2）

一個 RDS for PostgreSQL 資料庫部署在單一 AZ。公司要求 AZ 故障時自動切換，已提交的交易不能遺失，應用程式的連線字串不改。應該怎麼做？

- A. 在另一個 AZ 建立 read replica，故障時手動升級
- B. 每 5 分鐘建立快照
- C. 改成 Multi-AZ 部署
- D. 換成更大的執行個體

<details>
<summary>答案與解析</summary>

**答案：C**

Multi-AZ 在另一個 AZ 維持同步的備援，故障時自動切換，端點名稱不變。

- A：複寫是非同步的，可能遺失最後的交易；升級要手動，端點也不同
- B：最多遺失 5 分鐘的資料，還原也要時間
- D：擋不住 AZ 故障

</details>

### 7. DynamoDB 的熱門讀取（領域 3）

一個商品目錄存在 DynamoDB，讀取遠多於寫入，熱門商品被反覆讀取。公司要把讀取延遲降到微秒，程式的改動要最少。應該怎麼做？

- A. 在前面加 ElastiCache，自己寫快取邏輯
- B. 加上 DAX，應用程式改用 DAX client
- C. 提高讀取容量
- D. 建立 GSI

<details>
<summary>答案與解析</summary>

**答案：B**

DAX 是 DynamoDB 專用的快取，相容 DynamoDB 的 API，換 client 就能把讀取延遲降到微秒。

- A：可行，但要自己處理快取的讀寫與失效，改動較多
- C：更多容量只解決節流，延遲仍是毫秒
- D：索引是為了不同的查詢方式，不是快取

</details>

### 8. 只允許從 VPC 存取（領域 1，選兩個）

簽收紀錄的 bucket 只能被正式帳號 VPC 裡的應用程式存取，流量不能經過網際網路；即使有人拿到有權限的憑證，從 VPC 外也不能讀。應該做哪兩件事？（選兩個）

- A. 在 VPC 建立 S3 的 gateway endpoint，加到私有子網路的路由表
- B. 讓私有子網路經 NAT Gateway 存取 S3
- C. 在 bucket policy 加上條件：`aws:SourceVpce` 不是這個 endpoint 的請求一律拒絕
- D. 開啟 Macie
- E. 開啟 S3 Block Public Access

<details>
<summary>答案與解析</summary>

**答案：A、C**

Gateway endpoint 讓流量從 VPC 直接到 S3；bucket policy 用 `aws:SourceVpce` 拒絕其他來源，憑證外洩也無法從 VPC 外讀取。

- B：經 NAT 就是走公開的 S3 端點
- D：Macie 找出敏感資料，不限制存取
- E：防止公開存取，但擋不住帶有效憑證、從 VPC 外來的請求

</details>

### 9. 混合的用量（領域 4，選兩個）

一家公司的 API 全年 24 小時跑在 EC2 與 Fargate 上，用量已經穩定兩年；另有每晚的影像轉檔批次，可以中斷重跑。要最省錢，應該做哪兩件事？（選兩個）

- A. 全部改用 Dedicated Hosts
- B. 穩定的基礎量買 Compute Savings Plans
- C. 全部維持 On-Demand，靠 Auto Scaling 省錢
- D. 為批次的尖峰容量買三年的 Reserved Instances
- E. 每晚的批次用 Spot

<details>
<summary>答案與解析</summary>

**答案：B、E**

穩定用量用承諾換折扣，Compute Savings Plans 同時涵蓋 EC2 與 Fargate；可中斷的批次用 Spot。

- A：最貴，用在授權或合規
- C：Auto Scaling 省下的是閒置，不是單價
- D：批次每晚只跑幾個小時，預留整天的容量不划算

</details>

### 10. 擴展時被登出（領域 2）

一個網站在 ALB 後面的 Auto Scaling group，使用者的登入狀態存在每台 EC2 的記憶體。每次縮減，部分使用者就被登出。最可靠的修正是？

- A. 在 ALB 開啟 sticky sessions
- B. 關閉縮減
- C. 換成更大的執行個體
- D. 把 session 移到 ElastiCache（或 DynamoDB），讓每台 EC2 都是無狀態的

<details>
<summary>答案與解析</summary>

**答案：D**

session 存在共用的地方，任何一台都能服務任何使用者，增減執行個體都不影響。

- A：sticky sessions 讓同一位使用者回到同一台，但那台被終止時 session 還是不見
- B：浪費成本，執行個體故障時一樣會掉
- C：不解決狀態綁在單一機器上的問題

</details>

### 11. 自己控制的金鑰（領域 1）

S3 的資料要用公司控制的金鑰加密，要能查到每次使用金鑰的紀錄，必要時能停用金鑰，讓資料無法再被解密，而且維運要最少。應該怎麼做？

- A. SSE-S3
- B. SSE-C
- C. SSE-KMS，使用 customer managed key
- D. 用戶端加密，金鑰寫在應用程式的設定檔

<details>
<summary>答案與解析</summary>

**答案：C**

customer managed key 由公司以 key policy 控制，每次使用都記錄在 CloudTrail，可以停用或排程刪除。

- A：金鑰由 S3 管理，看不到每次使用的紀錄，也不能自己停用
- B：每個請求都要自己提供金鑰，維運負擔大
- D：金鑰放在設定檔不安全，也要自己管理

</details>

### 12. HPC 讀 S3（領域 3）

一個基因定序的工作要讓數百台 EC2 同時讀取 S3 上數百 TB 的資料，需要次毫秒延遲的共用檔案系統，結果要寫回 S3。應該用什麼？

- A. FSx for Lustre，連結到 S3 bucket
- B. Amazon EFS
- C. FSx for Windows File Server
- D. 每台 EC2 各自把資料下載到 EBS

<details>
<summary>答案與解析</summary>

**答案：A**

FSx for Lustre 為 HPC 設計，連結 S3 後把物件當成檔案呈現，提供次毫秒延遲與很高的輸送量，結果可以寫回 S3。

- B：EFS 是一般用途的共用檔案系統，不是為這種輸送量設計，也不連結 S3
- C：給 Windows 與 SMB
- D：數百台各下載一份，又慢又浪費

</details>

### 13. 主備切換（領域 2）

主要的網站在東京，大阪有一份 warm standby。東京故障時，DNS 要自動切到大阪；平時大阪不接流量。應該用哪種 Route 53 路由？

- A. Weighted 路由，兩邊各 50%
- B. Failover 路由，主要記錄掛健康檢查
- C. Simple 路由，一筆記錄放兩個 IP
- D. Geolocation 路由

<details>
<summary>答案與解析</summary>

**答案：B**

Failover 路由在主要記錄健康時只回應主要的，健康檢查失敗才回應次要的。

- A：平時兩邊都接流量
- C：Simple 路由不支援健康檢查，會隨機回應兩個 IP
- D：依使用者的位置分流，不是依健康狀態

</details>

### 14. Athena 的掃描費（領域 4）

Firehose 把 gzip 壓縮的 JSON 寫進 S3，沒有分割。分析團隊的 Athena 查詢大多只看最近 7 天，但每次都掃過全部資料，費用很高。應該怎麼做？

- A. 把舊資料移到 Glacier Deep Archive
- B. 改用佈建的 Redshift 叢集
- C. 改用 S3 Standard-IA
- D. 改成 Parquet 格式，並依日期分割

<details>
<summary>答案與解析</summary>

**答案：D**

Athena 依掃描量計費。欄式格式只讀需要的欄位，依日期分割讓查詢只讀最近 7 天的資料。

- A：Athena 不能直接查 Deep Archive 的物件
- B：多一個要維運的叢集，固定成本更高
- C：降低儲存費，但讀取要多付取回費，掃描量不變

</details>

### 15. 密碼自動輪替（領域 1）

一個 Lambda 連 Aurora 的密碼寫在環境變數裡。資安要求密碼每 30 天自動輪替，而且不必為了換密碼重新部署。應該怎麼做？

- A. 把密碼放在 Parameter Store 的 SecureString 參數
- B. 用 KMS 加密環境變數
- C. 把密碼放在 Secrets Manager，開啟自動輪替，Lambda 執行時讀取
- D. 把密碼加密後寫在程式碼裡

<details>
<summary>答案與解析</summary>

**答案：C**

Secrets Manager 內建自動輪替，也和 RDS 與 Aurora 整合；程式每次執行時讀取，就能拿到新密碼。

- A：Parameter Store 沒有內建的輪替
- B：仍然要手動換密碼並重新部署
- D：換密碼就要改程式碼

</details>

### 16. 報表拖慢交易（領域 3）

一個 Aurora MySQL 叢集只有 writer。月底的報表查詢讓 writer 的 CPU 到 90%，交易變慢。要隔離報表的負載，應該怎麼做？

- A. 開啟 Multi-AZ，報表讀取備援
- B. 加上 Aurora Replica，報表改連 reader endpoint（或專用的 custom endpoint）
- C. 把 writer 換成更大的執行個體
- D. 在報表前面加 ElastiCache

<details>
<summary>答案與解析</summary>

**答案：B**

Aurora Replica 共用同一份儲存，報表在 reader 上執行，不再和交易搶 writer。

- A：Multi-AZ 的備援是為了高可用；RDS 的 Multi-AZ 備援不服務讀取
- C：能撐一陣子，但報表與交易仍然搶同一台
- D：報表的查詢多半每次不同，快取命中率低

</details>

### 17. 各自重試的扇出（領域 2）

一個簽收事件要同時交給三個處理者：更新訂單、通知收件人、通知電商。每個處理者的速度不同，失敗時要各自重試，處理不了的訊息要留下來檢查。應該怎麼做？

- A. 事件送到一個 SQS 佇列，三個處理者都從這個佇列讀取
- B. 事件送到一個 SQS FIFO 佇列
- C. 發送端依序同步呼叫三個處理者
- D. 事件發到 SNS topic，訂閱三個 SQS 佇列，每個佇列各有 DLQ

<details>
<summary>答案與解析</summary>

**答案：D**

SNS 把每個事件複製到三個佇列，各自的消費者依自己的速度處理、各自重試；處理不了的訊息進各自的 DLQ。

- A：一則訊息只會被其中一個處理者收到
- B：FIFO 一樣是每則訊息給一個消費者，還限制了輸送量
- C：一個處理者慢或失敗，就拖累整個發送端

</details>

### 18. 擋下攻擊（領域 1）

公開的查件 API 在 ALB 後面，最近出現 SQL injection 的嘗試，還有單一 IP 在短時間內送出大量請求。應該怎麼做？

- A. 在 ALB 掛 WAF，使用 SQL injection 的 managed rule group 與 rate-based rule
- B. 在 security group 加一條拒絕那個 IP 的規則
- C. 依賴 Shield Standard
- D. 開啟 GuardDuty

<details>
<summary>答案與解析</summary>

**答案：A**

WAF 檢查請求內容，擋下 SQL injection；rate-based rule 限制單一 IP 的請求數。

- B：security group 只能允許，不能拒絕
- C：Shield Standard 防的是網路層與傳輸層的 DDoS，不看請求內容
- D：GuardDuty 偵測威脅，不會擋下請求

</details>

### 19. 多個消費者讀同一串事件（領域 3）

司機的 App 每秒送出數萬筆位置事件。三個應用程式要各自即時讀取同一串事件，其中一個偶爾要重新處理過去 24 小時的資料。應該用什麼？

- A. SQS 標準佇列
- B. SNS
- C. Kinesis Data Streams
- D. Data Firehose 寫進 S3

<details>
<summary>答案與解析</summary>

**答案：C**

Kinesis Data Streams 保留資料一段時間（預設 24 小時），多個消費者可以各自讀取同一串事件，也能從較早的位置重新讀。

- A：一則訊息只給一個消費者，處理完就刪除，不能重播
- B：SNS 不保留訊息
- D：Firehose 負責送到目的地，不提供多個自訂消費者即時讀取與重播

</details>

### 20. NAT 的處理費（領域 4）

私有子網路裡的 Lambda 大量寫入 DynamoDB，同時也要存取 VPC 裡的 Aurora。NAT Gateway 的處理費成了最大的網路費用。最省錢的做法是？

- A. 建立 DynamoDB 的 interface endpoint
- B. 建立 DynamoDB 的 gateway endpoint，加到私有子網路的路由表
- C. 每個 AZ 再多建一個 NAT Gateway
- D. 改用 NAT instance

<details>
<summary>答案與解析</summary>

**答案：B**

Gateway endpoint 不收費，DynamoDB 的流量不再經過 NAT。

- A：也能避開 NAT，但依時數與流量計費，比 gateway endpoint 貴
- C：NAT 的費用只會更多
- D：要自己維運，流量仍然經過它

</details>

### 成績對照

<details>
<summary>答案總表與要重讀的篇</summary>

| 題 | 答案 | 領域 | 重讀 |
|---|---|---|---|
| 1 | C | 安全 | [1-1](/post/aws/iam-multi-account/) |
| 2 | B、D | 韌性 | [6-1](/post/aws/messaging-streaming/)、[3-1](/post/aws/ec2-autoscaling-elb/) |
| 3 | D | 效能 | [4-1](/post/aws/s3-storage/) |
| 4 | B | 成本 | [4-1](/post/aws/s3-storage/) |
| 5 | A | 安全 | [1-1](/post/aws/iam-multi-account/) |
| 6 | C | 韌性 | [5-1](/post/aws/relational-databases/) |
| 7 | B | 效能 | [5-2](/post/aws/dynamodb-caching/) |
| 8 | A、C | 安全 | [2-1](/post/aws/vpc-networking/)、[4-1](/post/aws/s3-storage/) |
| 9 | B、E | 成本 | [3-1](/post/aws/ec2-autoscaling-elb/)、[7-3](/post/aws/cost-optimization/) |
| 10 | D | 韌性 | [3-1](/post/aws/ec2-autoscaling-elb/)、[5-2](/post/aws/dynamodb-caching/) |
| 11 | C | 安全 | [1-2](/post/aws/kms-encryption-secrets/) |
| 12 | A | 效能 | [4-2](/post/aws/block-file-storage/) |
| 13 | B | 韌性 | [2-2](/post/aws/dns-edge-hybrid/)、[7-2](/post/aws/disaster-recovery-migration/) |
| 14 | D | 成本 | [6-2](/post/aws/data-analytics/) |
| 15 | C | 安全 | [1-2](/post/aws/kms-encryption-secrets/) |
| 16 | B | 效能 | [5-1](/post/aws/relational-databases/) |
| 17 | D | 韌性 | [6-1](/post/aws/messaging-streaming/) |
| 18 | A | 安全 | [1-3](/post/aws/edge-protection-threat-detection/) |
| 19 | C | 效能 | [6-1](/post/aws/messaging-streaming/) |
| 20 | B | 成本 | [2-1](/post/aws/vpc-networking/) |

</details>

這個系列從一個查件請求開始，沿路寫了物流平台在 AWS 上的每一個選擇和它的代價。考試問的也是同一件事：在限制條件之下，哪個選擇最合適。祝考試順利。

## 參考資料

- [AWS Certified Solutions Architect – Associate](https://aws.amazon.com/certification/certified-solutions-architect-associate/)、[SAA-C03 exam guide](https://docs.aws.amazon.com/aws-certification/latest/solutions-architect-associate-03/solutions-architect-associate-03.html)
- [AWS Well-Architected Framework](https://docs.aws.amazon.com/wellarchitected/latest/framework/definitions.html)
- 本篇新出現的細節：[S3 Transfer Acceleration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/transfer-acceleration.html)、[Bucket policies for VPC endpoints](https://docs.aws.amazon.com/AmazonS3/latest/userguide/example-bucket-policies-vpc-endpoint.html)、[Scaling based on Amazon SQS](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-using-sqs-queue.html)、[ALB sticky sessions](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/sticky-sessions.html)、[FSx for Lustre](https://docs.aws.amazon.com/fsx/latest/LustreGuide/what-is.html)、[Parameter Store](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-parameter-store.html)、[Secrets Manager rotation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotating-secrets.html)、[RDS Multi-AZ DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html)、[SCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html)、[Archive retrieval options](https://docs.aws.amazon.com/AmazonS3/latest/userguide/restoring-objects-retrieval-options.html)
- 其餘的出處見各篇的參考資料
