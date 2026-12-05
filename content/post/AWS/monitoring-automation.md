---
title: "監控與自動化：CloudWatch 指標、告警與日誌，CloudTrail、Config、Systems Manager 與 CloudFormation"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 7-1：從磁碟寫滿卻沒有告警的那一夜說起，整理 CloudWatch 的指標、告警與日誌，CloudTrail 與 Config 的分工，以及 Systems Manager 與 CloudFormation"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon CloudWatch", "AWS CloudTrail", "AWS Config"]
---

> **AWS SAA 系列** Part 7-1｜上一篇：[資料分析](/post/aws/data-analytics/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[1-1 身分與多帳號](/post/aws/iam-multi-account/)（五個帳號與 SCP）、[3-1 EC2、Auto Scaling 與負載平衡](/post/aws/ec2-autoscaling-elb/)（健康檢查）。指標、日誌、追蹤怎麼搭配，見 System Design 系列的 [可觀測性](/post/systemdesign/observability/)；這篇只講 AWS 的選項。

## 精華

3-1 的路線規劃服務跑在 EC2 上，日誌寫在本機磁碟。唯一的告警設在 CPU 使用率 80%。

```diagram
title: 磁碟寫滿了，告警卻沒響
actors: R 路線規劃 EC2 | L ALB | W CloudWatch | D 調度員
note R: 日誌寫滿根磁碟 [danger]
  日誌輪替的設定寫錯了，舊檔從來沒刪過。雙 11 前一週的流量讓日誌多了三倍，根磁碟在半夜寫滿。
L -> R: 健康檢查 /health
R --> L: 200 OK
  健康檢查的端點只回傳固定的 200，不碰磁碟。ALB 認為每台機器都健康，照常把請求送進來。
D -> L: 送出派車規劃
L -> R: 轉送請求
R --> D: 500 錯誤 [danger]
  路線計算要寫暫存檔，磁碟滿了就失敗。早班的調度員一直重試，最後打電話給值班工程師。
note W: CPU 告警沒有觸發 [danger]
  EC2 預設送到 CloudWatch 的是 CPU、網路、磁碟讀寫次數與狀態檢查，沒有磁碟用量，也沒有記憶體。CPU 一直很閒，告警從頭到尾都是 OK。兩個小時之後才有人找到原因。
note W: 告警看使用者的感受 [ok]
  修正：裝 CloudWatch agent 收集磁碟與記憶體用量，日誌改送 CloudWatch Logs；告警改看 ALB 的 5xx 與延遲；健康檢查真的寫一次暫存檔。
```

- **CloudWatch 看表現，CloudTrail 看誰做了什麼，Config 看設定變成什麼樣**：這三個最常被拿來互相混淆
- **記憶體與磁碟用量要裝 CloudWatch agent**：預設的 EC2 指標沒有
- **告警看使用者感受到的症狀**：錯誤率、延遲，而不只是 CPU
- **CloudWatch Logs 預設永久保留**：要自己設保留期間
- **CloudTrail 預設只有 90 天的管理事件**：要長期保存、要記錄資料事件，就建立 trail
- **不開 SSH 也能管理機器**：Systems Manager 的 Session Manager、Run Command、Patch Manager
- **正式環境的變更都走 CloudFormation**：change set 先看會動到什麼，drift detection 找出手動的修改

## 重點

### 三個服務的分工

| | CloudWatch | CloudTrail | Config |
|---|---|---|---|
| 回答的問題 | 系統現在表現如何？ | 誰在什麼時候呼叫了哪個 API？ | 資源的設定現在與過去是什麼？合不合規？ |
| 資料 | 指標、日誌、告警 | API 呼叫紀錄 | 設定項目、變更歷史、資源之間的關係、規則的評估結果 |
| 典型用途 | 告警、儀表板、觸發自動擴展 | 稽核、事故調查 | 合規檢查、追蹤設定的變化、自動修復 |

### CloudWatch 指標

- **EC2 的基本監控**每 5 分鐘一個資料點（狀態檢查每 1 分鐘）；開啟**詳細監控**改成每 1 分鐘
- **預設的 EC2 指標**：CPU、網路、instance store 的磁碟讀寫、狀態檢查；EBS 磁碟區另有自己的指標
- **CloudWatch agent**：收集作業系統層的指標（記憶體、磁碟用量）與日誌，也能裝在地端伺服器
- **自訂指標**：可以是高解析度，最細到 1 秒
- **保留**：最長 15 個月；越舊的資料點會彙總成越粗的粒度，小於 60 秒的資料點只保留 3 小時

### 告警

- **狀態**：OK、ALARM、INSUFFICIENT_DATA；狀態要持續指定的期數才會觸發動作
- **動作**：通知 SNS、Auto Scaling 動作、EC2 動作（停止、終止、重開機、恢復；恢復只能搭配系統狀態檢查失敗）、建立 Systems Manager 的 OpsItem 或 incident
- **複合告警（composite alarm）**：用多個告警的狀態組成規則，例如「錯誤率與延遲同時異常」才通知，減少誤報；複合告警不能執行 EC2 或 Auto Scaling 動作
- 告警的狀態變化也會送到 EventBridge，可以接 Lambda 或 Systems Manager Automation 自動處理（6-1）

### CloudWatch Logs

- **保留**：預設永久保留、永不過期，要自己設定保留天數
- **日誌類別**：Standard 與 Essentials（原名 Infrequent Access）；metric filter 只支援 Standard
- **Metric filter**：從日誌裡找出關鍵字或模式，轉成指標，再設告警
- **Subscription filter**：把日誌近即時地送到 Kinesis Data Streams、Firehose、Lambda 或 OpenSearch，通常三分鐘內送達
- **Logs Insights**：互動式地查詢與分析日誌
- **匯出到 S3**：最多要等 12 小時才能匯出，不適合持續的封存；持續送到 S3 用 subscription filter 加 Firehose

### 其他觀測工具

- **Synthetics canary**：依排程執行腳本，模擬使用者呼叫端點與 API
- **Container Insights**：收集容器化應用的指標與日誌（ECS、EKS）
- **X-Ray**：收集請求經過各個服務的追蹤資料，找出慢在哪一段
- **跨帳號觀測**：同一個 Region 內，在一個監控帳號看多個帳號的指標、日誌與追蹤
- **AWS Health**：AWS 服務與你的資源的健康事件，可以經 EventBridge 自動處理

### CloudTrail

- **Event history**：預設開啟，可以查最近 90 天的管理事件
- **Trail**：把事件持續送到 S3（也可以送 CloudWatch Logs）；第一份管理事件的副本不收 CloudTrail 的費用，只付 S3 的儲存
- **管理事件與資料事件**：trail 預設只記錄管理事件（建立、修改、刪除資源）；資料事件（S3 物件層級、Lambda Invoke、DynamoDB 項目層級）要另外開啟，另外計費
- **Insights 事件**：找出 API 呼叫量或錯誤率的異常
- **組織 trail**：在管理帳號建立，記錄所有成員帳號的事件；成員帳號刪不掉
- **Log file integrity validation**：用 SHA-256 雜湊與數位簽章產生 digest 檔，證明日誌沒被竄改
- **CloudTrail Lake**：2026 年 5 月 31 日起不再開放給新客戶；查詢 trail 的日誌改用 Athena 查 S3（6-2）

### Config

- **記錄**：資源的設定與變更歷史，以及資源之間的關係
- **規則**：AWS 提供的 managed rule，或自己寫的 custom rule，持續評估資源是否合規
- **Conformance pack**：一組規則與修復動作，當成一個單位部署
- **修復**：用 Systems Manager Automation 文件修正不合規的資源，可以設定成自動修復
- **Aggregator**：把多個帳號、多個 Region 的設定與合規資料集中在一處（唯讀）
- **Config 只偵測，不阻止**：要事先禁止，用 SCP（1-1）

### Systems Manager

- **前提**：機器上要有 SSM Agent，並有允許 Systems Manager 管理的 IAM role（例如 `AmazonSSMManagedInstanceCore`）；地端的伺服器用 hybrid activation 註冊
- **Session Manager**：不必開 inbound port、不必 bastion、不必 SSH 金鑰就能登入，連線紀錄可以送到 S3 與 CloudWatch Logs（2-1）
- **Run Command**：遠端在一批機器上執行指令
- **Patch Manager**：依 patch baseline 自動修補作業系統
- **Automation**：用 runbook 自動化常見的維運動作，例如建立 AMI、清理磁碟、重啟服務
- **Parameter Store**：設定與機密的存放（1-2）

### CloudFormation

- **Change set**：更新堆疊前先預覽會改哪些資源，包括會刪除或取代哪些
- **Drift detection**：找出資源的實際設定和範本不一致的地方；只回報，不會自動修正
- **StackSets**：一次操作，在多個帳號與 Region 建立、更新、刪除堆疊；搭配 Organizations 可以自動部署到新加入的帳號
- **DeletionPolicy**：刪除堆疊時，`Retain` 保留資源，`Snapshot` 先建快照再刪，`Delete` 直接刪除
- **Stack policy**：限制哪些資源可以被更新，避免重要的資源在更新時被取代

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 監控 EC2 的記憶體或磁碟用量 | CloudWatch agent |
| 指標要每分鐘一次 | 詳細監控；更細的用高解析度自訂指標 |
| 日誌出現特定錯誤就告警 | Metric filter 加告警 |
| 日誌要近即時送到 Lambda 或其他系統 | Subscription filter |
| 告警太多、太吵 | 複合告警 |
| 系統狀態檢查失敗時自動恢復 EC2 | CloudWatch 告警的 recover 動作 |
| 誰刪除了資源、誰改了設定 | CloudTrail |
| 記錄 S3 物件的讀取與刪除 | CloudTrail 資料事件 |
| 證明稽核日誌沒被竄改 | Log file integrity validation |
| 所有帳號的 API 紀錄集中，成員帳號不能關 | 組織 trail |
| 資源設定的變更歷史、合規檢查 | Config |
| 不合規的資源自動修正 | Config 規則加 Systems Manager Automation 修復 |
| 不開 SSH、不用 bastion 登入機器 | Session Manager |
| 自動修補大量機器 | Patch Manager |
| 同一套基準部署到所有帳號與 Region | CloudFormation StackSets |
| 刪除堆疊時保留資料庫 | DeletionPolicy `Retain` 或 `Snapshot` |
| 找出有人手動改過的資源 | Drift detection |
| 部署前知道會不會取代資源 | Change set |

常見的陷阱：

- **用 CloudWatch 查誰改了設定**：那是 CloudTrail
- **用 CloudTrail 查資源過去的設定長什麼樣**：那是 Config
- **以為 Config 能阻止違規的操作**：它只偵測與修復，阻止用 SCP 或 IAM
- **以為 EC2 預設就有記憶體指標**：要裝 agent
- **以為 CloudTrail 預設記錄 S3 物件的讀取**：資料事件要另外開
- **以為 drift detection 會把資源改回來**：它只回報

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 路線規劃的 EC2 裝 CloudWatch agent，收集記憶體與磁碟用量；日誌送 CloudWatch Logs，不再寫本機 | 預設的指標看不到磁碟與記憶體 | agent 的設定要放進 AMI 與 launch template |
| 主要告警改看 ALB 的 5xx 比例與 p99 延遲，CPU 只當參考 | CPU 正常不代表服務正常 | 門檻要依實際流量調整 |
| 健康檢查改成真的寫一次暫存檔、讀一次路網的索引 | 壞掉的機器會被 ALB 移出、被 ASG 換掉 | 健康檢查要避免依賴共用的下游，否則下游一掛，整批機器同時被判定不健康 |
| 磁碟用量超過 80% 的告警經 EventBridge 觸發 Automation runbook 清理舊檔，同時發通知 | 半夜不必叫人起床 | runbook 要先在 staging 測過 |
| 複合告警：5xx 與延遲同時異常才呼叫值班，單一指標異常只發通知 | 減少半夜的誤報 | 單一指標的問題可能晚一點才被處理 |
| 所有日誌群組設定保留 30 天；稽核需要的日誌經 subscription filter 與 Firehose 送進 S3 | 預設永久保留，費用會一直增加 | 30 天前的日誌要到 S3 用 Athena 查 |
| Synthetics canary 每 5 分鐘走一次查件與派車的流程 | 在調度員打電話之前發現 | canary 的腳本也要維護 |
| 組織 trail 送到 security 帳號的 bucket，開啟 log file validation；S3 資料事件只對簽收照片與簽收紀錄的 bucket 開啟 | 成員帳號關不掉，紀錄可以證明沒被改；資料事件要額外付費，只開必要的 | 其他 bucket 的物件存取沒有紀錄 |
| 所有帳號開啟 Config，aggregator 放在 security 帳號；conformance pack 檢查 EBS 加密、S3 不公開、安全群組不開 22 port，不合規就自動修復 | 偏離標準時自動發現與修正 | 自動修復可能改掉有人刻意的例外，例外要先登記 |
| 每個帳號的基準（Config、告警、維運用的 IAM role）用 StackSets 部署，新帳號自動套用 | 新帳號不會漏掉 | StackSets 的錯誤會影響所有帳號，要先部署到 sandbox |
| 正式環境的變更都走 CloudFormation，部署前看 change set，每天跑 drift detection | 緊急時的手動修改不會默默留在環境裡 | 手動修改事後要補回範本 |
| Aurora 與 S3 bucket 在範本裡設定 `DeletionPolicy`（Aurora 用 `Snapshot`、bucket 用 `Retain`） | 誤刪堆疊也不會刪掉資料 | 刪除堆疊後要手動清理留下的資源 |
| EC2 的作業系統修補用 Patch Manager，維護時段在凌晨，先 staging 再正式 | 不必登入每台機器 | 修補時要分批，避免同時重開 |

## 練習題

### 1. 記憶體指標（領域 3）

一個團隊要在 EC2 的記憶體使用率超過 90% 時收到通知，但在 CloudWatch 找不到記憶體的指標。應該怎麼做？

- A. 開啟 EC2 的詳細監控
- B. 在執行個體上安裝 CloudWatch agent，收集記憶體指標，再建立告警
- C. 開啟 CloudTrail 資料事件
- D. 用 AWS Config 規則監控記憶體

<details>
<summary>答案與解析</summary>

**答案：B**

記憶體是作業系統層的指標，要由 CloudWatch agent 收集。

- A：詳細監控只是讓預設的指標變成每分鐘一次，仍然沒有記憶體
- C：CloudTrail 記錄 API 呼叫
- D：Config 記錄資源的設定，不是效能指標

</details>

### 2. 誰終止了執行個體（領域 1）

昨晚一台正式環境的 EC2 被終止，團隊要找出是誰、從哪個 IP、在什麼時間做的。應該查哪裡？

- A. CloudWatch 指標
- B. CloudTrail 的事件紀錄
- C. VPC Flow Logs
- D. AWS Config 的合規報告

<details>
<summary>答案與解析</summary>

**答案：B**

CloudTrail 記錄每一次 API 呼叫，包括呼叫者、來源 IP 與時間，`TerminateInstances` 是管理事件，預設就有 90 天的紀錄。

- A：只看得到指標停止，看不到是誰
- C：記錄網路流量，不記錄 API 呼叫
- D：可以看到資源被刪除的設定變化，但呼叫者要看 CloudTrail

</details>

### 3. 自動修正不合規的設定（領域 1）

公司規定所有安全群組都不能對 0.0.0.0/0 開放 22 port。資安團隊要持續檢查所有帳號，發現違規時自動移除那條規則，並保留合規的歷史紀錄。應該怎麼做？

- A. 用 AWS Config 規則檢查安全群組，設定以 Systems Manager Automation 自動修復
- B. 用 CloudWatch 告警監控安全群組
- C. 每週用 Lambda 掃描所有安全群組
- D. 用 CloudTrail Insights 偵測

<details>
<summary>答案與解析</summary>

**答案：A**

Config 持續評估資源的設定並保留合規的歷史，修復動作用 Automation 文件自動執行。

- B：CloudWatch 告警看的是指標，不是資源的設定
- C：最多晚一週才發現，也要自己維護程式與紀錄
- D：Insights 找的是 API 呼叫量的異常，不是設定是否合規

</details>

### 4. 不開 SSH 登入（領域 1）

公司要求私有子網路裡的 EC2 不能開任何 inbound port、不能有 bastion、不能發 SSH 金鑰，但維運人員仍要能登入除錯，並保留每一次連線的操作紀錄。應該怎麼做？

- A. 在公有子網路建立 bastion，只允許公司 IP
- B. 使用 Systems Manager Session Manager，連線紀錄送到 S3 或 CloudWatch Logs
- C. 用 EC2 Instance Connect 推送臨時的 SSH 金鑰
- D. 開啟 22 port，但只允許 VPN 的網段

<details>
<summary>答案與解析</summary>

**答案：B**

Session Manager 經由 SSM Agent 建立連線，不必開 inbound port、不必 bastion 與 SSH 金鑰，連線紀錄可以保存。

- A：違反不能有 bastion 的要求
- C：仍然是 SSH，要開 22 port
- D：違反不開 inbound port 的要求

</details>

### 5. 所有帳號的基準（領域 2）

一家公司用 AWS Organizations 管理 80 個帳號，每個帳號、每個使用中的 Region 都要部署同一套 IAM role 與 CloudWatch 告警，新建立的帳號也要自動套用。應該怎麼做？

- A. 在每個帳號手動建立 CloudFormation 堆疊
- B. 使用 CloudFormation StackSets，搭配 Organizations 啟用自動部署
- C. 用 SCP 建立 IAM role
- D. 用 AWS Config conformance pack 建立告警

<details>
<summary>答案與解析</summary>

**答案：B**

StackSets 一次操作就能部署到多個帳號與 Region，搭配 Organizations 可以自動部署到新加入的帳號。

- A：80 個帳號手動操作，新帳號也容易漏
- C：SCP 只限制權限，不能建立資源
- D：conformance pack 部署的是 Config 規則與修復，不是 IAM role 與告警

</details>

### 6. 刪除堆疊時保留資料（領域 2）

一個 CloudFormation 堆疊包含 RDS 資料庫。團隊擔心有人誤刪堆疊時連資料庫一起刪掉。應該怎麼做？

- A. 在 RDS 資源上設定 `DeletionPolicy: Snapshot` 或 `Retain`
- B. 開啟 drift detection
- C. 開啟 CloudTrail
- D. 使用 change set

<details>
<summary>答案與解析</summary>

**答案：A**

`Snapshot` 在刪除前建立快照，`Retain` 保留資源不刪除。

- B：drift detection 只回報設定的差異
- C：只記錄誰刪了，不會阻止
- D：change set 用在更新堆疊，刪除整個堆疊時不會經過它

</details>

### 7. 從日誌告警與即時處理（領域 3，選兩個）

一個應用程式把日誌送到 CloudWatch Logs。團隊有兩個需求：一、每分鐘出現超過 10 次 `PaymentFailed` 時發出告警；二、每一筆 `FraudSuspected` 日誌要近即時交給 Lambda 處理。應該做哪兩件事？（選兩個）

- A. 建立 metric filter 計算 `PaymentFailed`，再對這個指標建立告警
- B. 建立 subscription filter，把符合 `FraudSuspected` 的日誌送到 Lambda
- C. 每小時把日誌匯出到 S3，再用 Lambda 處理
- D. 開啟 CloudTrail 資料事件
- E. 使用 AWS Config 規則

<details>
<summary>答案與解析</summary>

**答案：A、B**

Metric filter 把日誌轉成指標，再設告警；subscription filter 把符合條件的日誌近即時送到 Lambda。

- C：匯出最多要等 12 小時，不是近即時
- D：資料事件記錄的是 API 呼叫，不是應用程式的日誌
- E：Config 處理的是資源的設定

</details>

### 8. 稽核日誌的完整性（領域 1）

稽核人員要求證明 CloudTrail 的日誌在送達之後沒有被修改或刪除。應該怎麼做？

- A. 開啟 CloudTrail 的 log file integrity validation
- B. 把日誌送到 CloudWatch Logs
- C. 開啟 CloudTrail Insights
- D. 對日誌 bucket 開啟 Transfer Acceleration

<details>
<summary>答案與解析</summary>

**答案：A**

Integrity validation 產生帶數位簽章的 digest 檔，可以驗證日誌檔是否被修改或刪除。再搭配把日誌存到另一個帳號的 bucket、開啟 Object Lock（4-1），連管理員都改不了。

- B：多一份副本，但不能證明原本的檔案沒被改
- C：Insights 找的是 API 呼叫的異常
- D：Transfer Acceleration 只加速上傳

</details>

平台看得見了，偏離標準也會自動修正。但如果出事的是整個東京 Region 呢？收購的倉儲業者也還有一整座地端機房等著搬。下一篇：[災難復原與遷移](/post/aws/disaster-recovery-migration/)。

## 參考資料

- Amazon EC2 User Guide：[Monitor your instances using CloudWatch](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-cloudwatch.html)、[Detailed monitoring](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/manage-detailed-monitoring.html)、[Instance metrics](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/viewing_metrics_with_cloudwatch.html)
- Amazon CloudWatch User Guide：[Concepts](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_concepts.html)、[Publishing custom metrics](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/publishingMetrics.html)、[CloudWatch agent](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Install-CloudWatch-Agent.html)、[Using alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/AlarmThatSendsEmail.html)、[Composite alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Create_Composite_Alarm.html)、[Alarm actions for EC2](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/UsingAlarmActions.html)、[Synthetics canaries](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Synthetics_Canaries.html)、[Container Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ContainerInsights.html)、[Cross-account observability](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Unified-Cross-Account.html)
- Amazon CloudWatch Logs User Guide：[What is CloudWatch Logs?](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/WhatIsCloudWatchLogs.html)、[Metric filters](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/MonitoringLogData.html)、[Subscriptions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Subscriptions.html)、[Logs Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/AnalyzingLogData.html)、[Export to S3](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/S3Export.html)
- [AWS X-Ray](https://docs.aws.amazon.com/xray/latest/devguide/aws-xray.html)、[AWS Health](https://docs.aws.amazon.com/health/latest/ug/what-is-aws-health.html)
- AWS CloudTrail User Guide：[What is CloudTrail?](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-user-guide.html)、[Event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html)、[Management events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-management-events-with-cloudtrail.html)、[Data events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html)、[Insights events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-insights-events-with-cloudtrail.html)、[Organization trails](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/creating-trail-organization.html)、[Log file integrity validation](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-intro.html)、[CloudTrail Lake](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake.html)
- AWS Config Developer Guide：[What is AWS Config?](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html)、[Rules](https://docs.aws.amazon.com/config/latest/developerguide/evaluate-config.html)、[Conformance packs](https://docs.aws.amazon.com/config/latest/developerguide/conformance-packs.html)、[Remediation](https://docs.aws.amazon.com/config/latest/developerguide/remediation.html)、[Aggregators](https://docs.aws.amazon.com/config/latest/developerguide/aggregate-data.html)
- AWS Systems Manager User Guide：[What is Systems Manager?](https://docs.aws.amazon.com/systems-manager/latest/userguide/what-is-systems-manager.html)、[Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html)、[Run Command](https://docs.aws.amazon.com/systems-manager/latest/userguide/run-command.html)、[Patch Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/patch-manager.html)、[Automation](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-automation.html)、[Hybrid and multicloud](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-hybrid-multicloud.html)
- AWS CloudFormation：[Change sets](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html)、[Drift detection](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-stack-drift.html)、[StackSets](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/what-is-cfnstacksets.html)、[DeletionPolicy](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html)、[Stack policies](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/protect-stack-resources.html)
- System Design 系列：[可觀測性](/post/systemdesign/observability/)
