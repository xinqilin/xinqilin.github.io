---
title: "成本優化：購買方式、資料傳輸費用，以及 Budgets、Cost Anomaly Detection、Cost Explorer、Compute Optimizer 與 Trusted Advisor"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 7-3：從連假過後 sandbox 帳號燒掉一個月預算說起，整理購買方式、資料傳輸費用、Budgets、Cost Explorer、Compute Optimizer 與 Trusted Advisor"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Cost Optimization", "AWS Budgets", "Savings Plans"]
---

> **AWS SAA 系列** Part 7-3｜上一篇：[災難復原與遷移](/post/aws/disaster-recovery-migration/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[1-1 身分與多帳號](/post/aws/iam-multi-account/)（SCP）、[2-1 VPC](/post/aws/vpc-networking/)（NAT 與 gateway endpoint）、[3-1 EC2、Auto Scaling 與負載平衡](/post/aws/ec2-autoscaling-elb/)（購買方式）。估算的方法見 System Design 系列的 [Napkin Math](/post/systemdesign/napkin-math/)；這篇只講 AWS 的選項。

## 精華

前面每一篇的決定表都有一欄「代價」，其中很多是錢。雙 11 前，平台的帳單第一次被財務單獨拿出來檢討，起因是 sandbox 帳號。

```diagram
title: 連假過後，sandbox 帳號燒掉一整個月的預算
actors: E 工程師 | S sandbox 帳號 | B AWS Budgets | F 財務
E -> S: 開 40 台 EC2 壓測
  為了雙 11，一位工程師在 sandbox 帳號用 CloudFormation 開了 40 台大型 EC2，每個 AZ 一個 NAT Gateway，模擬全台司機同時回報位置。
note S: 連假四天沒人關 [danger]
  壓測在週五晚上結束，堆疊沒刪，壓測程式也還在跑。執行個體的時數、跨 AZ 的流量、NAT 的處理費，四天一起累積。
B -> F: 28 號才通知 [danger]
  唯一的預算設在整個組織，條件是「實際花費超過每月預算的 100%」。正式帳號那個月剛好比較省，sandbox 多燒的錢被抵掉，直到 28 號整體超標才寄信。
F -> E: 這是誰開的？
  財務在 Cost Explorer 看得到 EC2 暴增，但資源沒有標籤，看不出是哪個團隊、哪個專案。最後是翻 CloudTrail（7-1）才找到建立堆疊的人。
note B: 每個帳號、看預測值 [ok]
  修正：每個帳號各自的預算，預測會超過就通知負責人；sandbox 超過時自動套用禁止開新機器的 SCP；開啟 Cost Anomaly Detection；建立資源時強制帶標籤，並啟用成本分配標籤。
```

- **省錢的順序**：先關掉不用的，再把規格調對，最後才用 Savings Plans 承諾長期的用量
- **購買方式依穩定度選**：穩定的基礎量用 Savings Plans，能中斷的用 Spot，其餘用 On-Demand
- **資料傳輸是最容易被忽略的費用**：傳出到網際網路、跨 AZ、跨 Region、經過 NAT 都要錢；進入 AWS 不收費
- **停止 EC2 不等於不收費**：EBS 與 Elastic IP 照樣計費
- **Budgets 在超過之前通知**：可以看預測值，也能自動套用 SCP 或停止指定的執行個體
- **費用要能歸屬到團隊**：成本分配標籤要先啟用才會出現在帳單上

## 重點

### 四個槓桿

| 槓桿 | 做法 | 工具 |
|---|---|---|
| 關掉不用的 | 閒置的執行個體、沒刪的堆疊、未使用的 Elastic IP、舊快照；開發環境下班時間停止 | Trusted Advisor、Cost Anomaly Detection、排程 |
| 規格調對（rightsizing） | 依實際用量縮小執行個體、磁碟、Lambda 的記憶體 | Compute Optimizer |
| 用對的購買方式 | 穩定的用量承諾一年或三年；能中斷的用 Spot | Savings Plans、Spot |
| 改架構 | 減少資料傳輸、儲存分層、改用託管或無伺服器服務 | 前面各篇 |

順序很重要：先買了三年的 Savings Plans 才發現執行個體開太大，承諾的金額就收不回來。

### 購買方式總整理

| 方式 | 承諾 | 折扣（AWS 公布的上限） | 涵蓋 |
|---|---|---|---|
| On-Demand | 無 | 無 | 全部 |
| Compute Savings Plans | 1 或 3 年，每小時花費的金額 | 66% | EC2（不限家族、大小、Region、作業系統）、Fargate、Lambda |
| EC2 Instance Savings Plans | 1 或 3 年，某 Region 的某個家族 | 72% | 該家族的 EC2 |
| Database Savings Plans | 1 或 3 年，每小時花費的金額 | 35% | Aurora、RDS、DynamoDB、ElastiCache、DocumentDB 等 |
| SageMaker AI Savings Plans | 1 或 3 年 | 64% | SageMaker AI |
| Reserved Instances | 1 或 3 年 | 依服務而定 | EC2、RDS、ElastiCache、Redshift 等；EC2 的部分 AWS 建議改用 Savings Plans |
| Spot | 無 | 90% | 能被中斷的 EC2 工作；Savings Plans 不涵蓋 Spot |

- **付款方式**：All Upfront、Partial Upfront、No Upfront；預付越多、期間越長，折扣越大
- **Graviton**：AWS 的 ARM 處理器，比同級的 x86 執行個體最多便宜 20%；EC2、Fargate、Lambda、RDS 都能用，但程式與相依套件要支援 ARM
- **合併計費（consolidated billing）**：Organizations 裡所有帳號的用量合併計算，共享量價折扣、Reserved Instances 與 Savings Plans 的折扣；management 帳號可以對個別成員帳號關閉折扣共享

考題裡資料庫的長期用量，常見的答案仍是 RDS Reserved Instances；Database Savings Plans 是比較新的選項。

### 資料傳輸

| 流量 | 計費 |
|---|---|
| 從網際網路進入 AWS | 不收費 |
| 從 AWS 傳出到網際網路 | 收費；每月有 100 GB 的免費額度 |
| 同一個 Region 內跨 AZ | 收費，傳出與傳入兩個方向都算 |
| 同一個 AZ 內用私有 IP | 不收費 |
| 跨 Region | 來源 Region 收傳出的費用，目的 Region 不收 |
| 從 AWS 的來源（S3、ALB 等）到 CloudFront | origin fetch 不收費 |
| 私有子網路經過 NAT Gateway | NAT 依處理的 GB 數另外收費（2-1） |
| 經 gateway endpoint 到 S3、DynamoDB | endpoint 不收費（2-1） |

降低傳輸費的做法：

- **靜態內容與下載放在 CloudFront 後面**：使用者從邊緣取得，來源到 CloudFront 不收費
- **私有子網路存取 S3 與 DynamoDB 用 gateway endpoint**：不經過 NAT
- **大量交換資料的元件放近一點**：但不要為了省跨 AZ 的費用放棄 Multi-AZ
- **S3 Requester Pays**：別的帳號下載你的資料時，傳輸與請求的費用由下載的人付
- **公開 IPv4 位址都要收費**：能放在私有子網路的就不給公開 IP（2-1）

### 儲存與其他

- **S3**：生命週期轉到較便宜的類別、清掉舊版本；存取模式不確定時用 Intelligent-Tiering（4-1）
- **EBS**：gp3 每 GiB 比 gp2 便宜 20%，效能另外買（4-2）；刪掉沒用的磁碟與舊快照
- **日誌**：CloudWatch Logs 預設永久保留，要設保留期間（7-1）
- **DynamoDB**：用不到的資料用 TTL 刪除；容量模式依流量選（5-2）
- **停止的 EC2**：不收執行個體的使用費與傳輸費，但 EBS 磁碟區與 Elastic IP 不論執行個體的狀態都會收費

### 成本工具

| 工具 | 用途 |
|---|---|
| Pricing Calculator | 上雲之前估算費用，免費的網頁工具 |
| Cost Explorer | 查看最多過去 13 個月的花費，預測未來 18 個月；依服務、帳號、標籤分組；提供購買建議 |
| Budgets | 成本、用量、RI 與 Savings Plans 的使用率與涵蓋率；實際或預測超過門檻時通知 email 或 SNS |
| Budget actions | 超過門檻時套用 IAM policy 或 SCP，或停止指定的 EC2、RDS 執行個體（只能是同一個帳號的） |
| Cost Anomaly Detection | 用機器學習找出異常的花費；可以依服務、成員帳號、成本分配標籤或 cost category 監控；個別或彙總通知；用量發生後最多 24 小時偵測到 |
| 成本分配標籤 | AWS 產生的與使用者定義的兩種，都要先啟用才會出現在 Cost Explorer 與報表；出現與啟用各要最多 24 小時 |
| Data Exports（CUR 2.0） | 最細的成本與用量資料，定期送到 S3，再用 Athena 查（6-2） |
| Compute Optimizer | 依 CloudWatch 指標建議 EC2、Auto Scaling group、EBS、Lambda、Fargate 上的 ECS、RDS 與 Aurora 的規格；預設看過去 14 天，付費的增強指標延長到 93 天 |
| Trusted Advisor | 六類檢查：成本優化、效能、安全、容錯、服務上限、卓越營運；Basic 方案只有服務上限的全部檢查與少數安全檢查，完整的檢查要 Business Support+、Enterprise 或 Unified Operations 方案 |

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 穩定用量，橫跨 EC2 不同家族、Fargate、Lambda | Compute Savings Plans |
| 確定三年都用同一個家族、同一個 Region，要最大折扣 | EC2 Instance Savings Plans（或 Standard RI） |
| 能被中斷、可以重試的批次 | Spot |
| 資料庫穩定運作好幾年 | RDS Reserved Instances（或 Database Savings Plans） |
| 授權綁實體核心 | Dedicated Hosts（3-1） |
| 預測會超過預算時通知 | Budgets 的預測值告警 |
| 超過預算時自動限制 | Budget actions（套用 SCP 或 IAM policy） |
| 沒有固定門檻，想抓突然暴增的費用 | Cost Anomaly Detection |
| 分析過去的花費、預測下個月 | Cost Explorer |
| 依團隊或專案分攤費用 | 成本分配標籤（要啟用） |
| 最細的帳單資料，自己分析 | Data Exports（CUR 2.0）到 S3，用 Athena 查 |
| 執行個體開太大，要縮小 | Compute Optimizer |
| 找出閒置資源與未使用的 Elastic IP | Trusted Advisor 的成本檢查 |
| 上雲前估算 | Pricing Calculator |
| 多個帳號共享 Savings Plans 的折扣 | Organizations 合併計費 |
| 私有子網路大量讀寫 S3 | S3 gateway endpoint |
| 全球使用者大量下載 S3 的檔案 | CloudFront |
| 合作夥伴下載你的資料，費用要對方付 | S3 Requester Pays |
| 開發環境晚上與週末沒人用 | 排程停止 |

常見的陷阱：

- **先買 Savings Plans 再 rightsizing**：先把規格調對再承諾
- **以為 Savings Plans 涵蓋 Spot**：不涵蓋
- **以為停止 EC2 就不收費**：EBS 與 Elastic IP 照樣收
- **以為跨 AZ 的流量免費**：同一個 Region 內跨 AZ 也要錢
- **以為 Budgets 會停掉所有資源**：它只能套用 policy，或停止指定的 EC2、RDS 執行個體
- **以為加了標籤就會出現在 Cost Explorer**：要先啟用成本分配標籤
- **把 Cost Explorer 與 Budgets 搞混**：Cost Explorer 看與分析，Budgets 設門檻與通知

## 架構

前面各篇已經做過的成本決定：

| 篇 | 決定 | 省下的是 |
|---|---|---|
| [2-1](/post/aws/vpc-networking/) | S3 與 DynamoDB 用 gateway endpoint | NAT 的處理費 |
| [2-2](/post/aws/dns-edge-hybrid/) | 靜態檔案從 S3 經 CloudFront 回應 | 傳出到網際網路的費用與來源的負載 |
| [3-1](/post/aws/ec2-autoscaling-elb/) | 基礎量買一年的 Compute Savings Plans，每晚的路線重算用 Spot | 運算費用 |
| [3-2](/post/aws/containers-serverless/) | 簽收照片用 Lambda；staging 的 API 用 Fargate Spot | 閒置的容量 |
| [4-1](/post/aws/s3-storage/) | 照片 30 天後轉 Glacier Instant Retrieval、1 年後轉 Deep Archive；非目前版本 30 天後刪除 | 儲存費用 |
| [4-2](/post/aws/block-file-storage/) | gp3 取代 gp2 | 磁碟費用 |
| [5-1](/post/aws/relational-databases/) | Aurora reader 自動擴展；staging 用 Serverless v2 縮到 0 ACU | 離峰時的資料庫費用 |
| [5-2](/post/aws/dynamodb-caching/) | 位置紀錄 90 天 TTL，歷史匯出到 S3 | DynamoDB 的儲存 |
| [6-2](/post/aws/data-analytics/) | Parquet 加分割區，每個團隊一個 workgroup 限制掃描量 | Athena 的掃描費 |
| [7-1](/post/aws/monitoring-automation/) | 日誌保留 30 天 | CloudWatch Logs 的儲存 |

這次新增的決定：

| 決定 | 原因 | 代價 |
|---|---|---|
| 每個帳號各自建立預算，預測會超過 80% 與實際超過 100% 時通知該帳號的負責人 | 組織層級的預算會讓帳號之間互相抵銷 | 預算金額每季要調整 |
| sandbox 的預算超過時，自動套用禁止建立 EC2 與 NAT Gateway 的 SCP | 限制再開新的機器，不必等人處理 | 已經在跑的資源不受影響，要靠通知找人；解除要找平台團隊 |
| 開啟 Cost Anomaly Detection，依成員帳號與 `team` 標籤監控，異常時直接通知 | 不必事先猜門檻，也能抓到這次這種暴增 | 偵測最多晚 24 小時 |
| 建立資源時必須帶 `team`、`service`、`env` 標籤（SCP 檢查請求的標籤），並啟用成本分配標籤 | 費用能歸屬到團隊 | 不支援標籤的資源與共用的費用，要另外分攤 |
| sandbox 的資源加上到期日標籤，每週清理過期的堆疊 | sandbox 的東西不該一直留著 | 清理前要先通知負責人 |
| Data Exports 把 CUR 2.0 送到 management 帳號的 S3，每月用 Athena 產出各團隊的費用報表 | 比 Cost Explorer 細，可以自訂分攤規則 | 多一份報表要維護 |
| 全組織開啟 Compute Optimizer，每月檢討；先依建議縮小規格，再買 Savings Plans | 先砍浪費再承諾 | 縮小規格要先在 staging 壓測 |
| 3-1 的 Compute Savings Plans 到期時，依縮小規格後的最低用量續約，仍然一年、No Upfront | 架構還在變（Graviton 正在評估），一年比較有彈性；超過承諾的部分照 On-Demand 計費 | 折扣比三年、全額預付少 |
| Aurora 的 writer 與兩個常駐 reader 評估 Database Savings Plans | 資料庫是穩定用量裡最大的一塊 | 承諾之後，Aurora 的規格要調整也受影響 |
| 路線規劃服務測試改用 Graviton | 同級執行個體最多便宜 20% | 路網的計算函式庫要重新編譯與驗證 |
| staging 的 EC2 與 ECS 服務用 EventBridge Scheduler（6-1）在晚上與週末停止 | 一週有一半以上的時間沒人用 | 加班與跨時區的測試要先申請延長 |
| 不為了省跨 AZ 的費用把服務集中在單一 AZ | 3-1 與 5-1 的 Multi-AZ 是高可用的前提 | 跨 AZ 的傳輸費持續存在 |

## 練習題

### 1. 混合的運算用量（領域 4）

一家公司的運算用量很穩定，包括多種 EC2 家族、ECS on Fargate 與 Lambda，未來可能換執行個體家族，也可能把部分服務搬到另一個 Region。公司想用承諾換折扣，同時保留彈性。應該買什麼？

- A. Compute Savings Plans
- B. EC2 Instance Savings Plans
- C. Standard Reserved Instances
- D. Spot Instances

<details>
<summary>答案與解析</summary>

**答案：A**

Compute Savings Plans 不限家族、大小、Region 與作業系統，也涵蓋 Fargate 與 Lambda。

- B：綁定某個 Region 的某個家族，也不涵蓋 Fargate 與 Lambda
- C：綁定執行個體的屬性，也不涵蓋 Fargate 與 Lambda
- D：Spot 會被中斷，不是承諾換折扣的方式

</details>

### 2. 可以中斷的批次（領域 4）

一個影像轉檔的批次每晚處理當天的檔案，每個工作只要幾分鐘，失敗了可以重跑，只要隔天早上之前完成就好。最省錢的運算選擇是？

- A. On-Demand
- B. Spot，搭配多種執行個體類型與多個 AZ
- C. Dedicated Hosts
- D. 三年的 EC2 Instance Savings Plans

<details>
<summary>答案與解析</summary>

**答案：B**

可以中斷、可以重跑、時間有彈性，是 Spot 的典型用途；多種類型與多個 AZ 降低被中斷的機率。

- A：可行，但比 Spot 貴很多
- C：用在授權或合規，最貴
- D：每晚只跑幾個小時，承諾一整天的用量不划算

</details>

### 3. 在超過之前攔住（領域 4，選兩個）

一家公司讓開發者在 sandbox 帳號自由實驗。財務要求：預測當月的花費會超過預算時就通知負責人；實際超過時，自動禁止再建立新的 EC2。應該做哪兩件事？（選兩個）

- A. 建立 AWS Budgets 的預算，對預測值設定告警
- B. 設定 budget action，超過時對 sandbox 帳號套用禁止建立 EC2 的 SCP
- C. 每天早上由專人查看 Cost Explorer
- D. 建立 CloudWatch 的帳單告警，觸發時寄信
- E. 開啟 Trusted Advisor

<details>
<summary>答案與解析</summary>

**答案：A、B**

Budgets 可以依預測值告警；budget action 在超過時自動套用 SCP 或 IAM policy。

- C：靠人工，不是自動，也可能晚一天才發現
- D：帳單告警看的是目前的預估費用，不是月底的預測，也不能套用 SCP
- E：Trusted Advisor 找閒置資源，不負責預算

</details>

### 4. 依團隊分攤費用（領域 4）

一家公司的多個團隊共用同一個正式帳號。財務要每個月依團隊分攤費用，資源上已經加了 `team` 標籤，但 Cost Explorer 裡無法依這個標籤分組。原因最可能是？

- A. 這個標籤還沒有啟用為成本分配標籤
- B. Cost Explorer 不支援標籤
- C. 要先開啟 CloudTrail
- D. 每個團隊必須各自有一個 Organizations

<details>
<summary>答案與解析</summary>

**答案：A**

使用者定義的標籤要在帳單主控台啟用為成本分配標籤，之後才會出現在 Cost Explorer 與報表，出現與生效各要最多 24 小時。

- B：Cost Explorer 可以依成本分配標籤分組
- C：CloudTrail 記錄 API 呼叫，和費用歸屬無關
- D：不需要；拆帳號是另一種做法，但不是這題的原因

</details>

### 5. 沒有門檻的異常（領域 4）

一家公司有 60 個帳號，每個帳號的花費差異很大，也會隨季節變動，很難設定固定的預算門檻。財務要在某個服務或帳號的花費突然異常時，盡快收到通知。應該用什麼？

- A. AWS Cost Anomaly Detection
- B. AWS Budgets，每個帳號設定固定門檻
- C. AWS Pricing Calculator
- D. AWS Compute Optimizer

<details>
<summary>答案與解析</summary>

**答案：A**

Cost Anomaly Detection 用機器學習學習平常的花費模式，找出異常，不必自己設定門檻。

- B：固定門檻難以反映季節變動，也要維護 60 份
- C：用在事前估算
- D：給的是規格建議，不是異常通知

</details>

### 6. 執行個體開太大（領域 4）

一個團隊懷疑自己的 EC2 與 Lambda 設定都過大，想依過去的實際用量，取得縮小規格的建議，而且不想自己寫分析程式。應該用什麼？

- A. AWS Compute Optimizer
- B. AWS Cost Explorer 的預測
- C. AWS Budgets
- D. AWS Config

<details>
<summary>答案與解析</summary>

**答案：A**

Compute Optimizer 分析 CloudWatch 指標，對 EC2、Auto Scaling group、EBS、Lambda 等提出規格建議。

- B：預測的是未來的花費，不是規格
- C：管理預算與通知
- D：記錄設定，不分析用量

</details>

### 7. 對方下載，對方付費（領域 4）

一家研究機構在 S3 公開提供數百 TB 的資料集，其他公司的 AWS 帳號會大量下載。機構希望傳輸與請求的費用由下載的帳號支付。應該怎麼做？

- A. 在 bucket 開啟 Requester Pays
- B. 把資料集放到 CloudFront 後面
- C. 改用 S3 Glacier Deep Archive
- D. 為每個下載者建立 IAM user

<details>
<summary>答案與解析</summary>

**答案：A**

開啟 Requester Pays 後，請求者支付請求與傳輸的費用，bucket 擁有者只付儲存。

- B：降低延遲與部分傳輸費，但費用仍由機構支付
- C：取回要等待，也不改變誰付費
- D：增加管理負擔，不改變誰付費

</details>

### 8. 停止之後還在收的費用（領域 4，選兩個）

一個開發團隊在週五晚上停止了所有 EC2 執行個體，週一卻發現週末仍然有相關的費用。哪兩項費用在執行個體停止時仍會產生？（選兩個）

- A. 掛載的 EBS 磁碟區
- B. 配置給執行個體的 Elastic IP
- C. 執行個體的使用時數
- D. 執行個體的資料傳輸費
- E. 執行個體的 vCPU 授權費

<details>
<summary>答案與解析</summary>

**答案：A、B**

EBS 磁碟區與 Elastic IP 不論執行個體是什麼狀態都會收費。

- C、D：停止的執行個體不收使用費與資料傳輸費
- E：作業系統的授權費包含在執行個體的使用費裡，停止時也不收

</details>

從 Part 0 選 Region 到這裡，物流平台在 AWS 上的每個決定都寫成了表。最後一篇不再講新的服務，用 20 題綜合情境把這些決定串起來。下一篇：[總複習](/post/aws/saa-final-review/)。

## 參考資料

- AWS Savings Plans User Guide：[What are Savings Plans?](https://docs.aws.amazon.com/savingsplans/latest/userguide/what-is-savings-plans.html)、[Plan types](https://docs.aws.amazon.com/savingsplans/latest/userguide/plan-types.html)
- [Amazon EC2 Spot Instances](https://aws.amazon.com/ec2/spot/)、[AWS Graviton](https://aws.amazon.com/ec2/graviton/)、[Amazon EC2 On-Demand pricing](https://aws.amazon.com/ec2/pricing/on-demand/)、[EC2 instance lifecycle](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html)、[EBS General Purpose SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html)
- [Understanding data transfer charges](https://docs.aws.amazon.com/cur/latest/userguide/cur-data-transfers-charges.html)、[Amazon CloudFront pay-as-you-go pricing](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/)
- AWS Billing and Cost Management：[Consolidated billing](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/consolidated-billing.html)、[Turning off discount sharing](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/ri-turn-off.html)、[Cost allocation tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/cost-alloc-tags.html)、[Activating user-defined tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html)
- AWS Cost Management User Guide：[Cost Explorer](https://docs.aws.amazon.com/cost-management/latest/userguide/ce-what-is.html)、[Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)、[Budget actions](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-controls.html)、[Cost Anomaly Detection](https://docs.aws.amazon.com/cost-management/latest/userguide/manage-ad.html)
- [AWS Data Exports](https://docs.aws.amazon.com/cur/latest/userguide/what-is-data-exports.html)、[AWS Compute Optimizer](https://docs.aws.amazon.com/compute-optimizer/latest/ug/what-is-compute-optimizer.html)、[AWS Trusted Advisor](https://docs.aws.amazon.com/awssupport/latest/user/trusted-advisor.html)、[Trusted Advisor check reference](https://docs.aws.amazon.com/awssupport/latest/user/trusted-advisor-check-reference.html)、[AWS Pricing Calculator](https://docs.aws.amazon.com/pricing-calculator/latest/userguide/what-is-pricing-calculator.html)
- System Design 系列：[Napkin Math](/post/systemdesign/napkin-math/)
