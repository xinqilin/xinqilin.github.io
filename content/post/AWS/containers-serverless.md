---
title: "容器與無伺服器：ECS、EKS 與 Fargate，Lambda 的並行與限制，以及 API Gateway 與 Step Functions"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 3-2：從 Lambda 打爆資料庫連線說起，整理 ECS、EKS 與 Fargate 怎麼選、Lambda 的並行與限制、RDS Proxy，以及 API Gateway 與 Step Functions"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "AWS Lambda", "Amazon ECS", "Amazon API Gateway"]
---

> **AWS SAA 系列** Part 3-2｜上一篇：[EC2、Auto Scaling 與負載平衡](/post/aws/ec2-autoscaling-elb/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[3-1 EC2、Auto Scaling 與負載平衡](/post/aws/ec2-autoscaling-elb/)。連線池與背壓的原理見 System Design 系列的 [垂直與水平擴展](/post/systemdesign/scaling-stateless/)，這篇只講 AWS 上怎麼選。

## 精華

物流平台的 API 都跑在 ECS 上，用 Fargate，不必管機器。有些小工作不值得一直開著容器，就改成 Lambda。其中一個是：司機上傳簽收照片到 S3 後，觸發一個 Lambda 產生縮圖，並把訂單狀態改成「已簽收」。平常每秒幾十張照片，跑了半年都沒事。

```diagram
title: Lambda 打爆資料庫連線
actors: D 司機 App | S S3 | F Lambda | P PostgreSQL | A 訂單 API
D -> S: 上傳簽收照片
S -> F: 每張照片觸發一次
  雙 11 之後的配送高峰，每秒上千張照片。S3 的事件通知是非同步呼叫，Lambda 每 10 秒可以多開上千個執行環境，很快擴展到幾百個並行。
note F: 並行數衝到 800 [danger]
F -> P: 每個環境各開兩條連線 [danger]
  程式照最佳實務在 handler 外建立連線池，每個執行環境保留兩條連線。800 個執行環境就是 1,600 條，遠超過資料庫的連線上限。
note P: 連線數用完 [danger]
A -> P: 建立連線 [danger]
P --> A: too many connections [danger]
  真正受害的是訂單 API：它也拿不到連線，商家建立訂單、司機更新狀態全部失敗。
note F: 保留並行數 100 [ok]
  止血：在這個函式設定 reserved concurrency 為 100，Lambda 最多同時跑 100 個。超過的事件被節流，非同步呼叫的事件會留在 Lambda 的內部佇列，最長重試 6 小時，照片不會遺失。
F -> P: 經 RDS Proxy 共用連線 [ok]
  之後的修正：Lambda 改連 RDS Proxy。Proxy 維持一個連線池，把大量短暫的用戶端連線匯集成少量的資料庫連線。
```

- **先選誰管機器**：Fargate 與 Lambda 不必管；ECS／EKS on EC2 自己管執行個體，換來更多控制與更低的長期成本
- **ECS 還是 EKS**：沒有 Kubernetes 的需求就用 ECS；團隊已經用 Kubernetes、要跨雲的可攜性才用 EKS
- **Task role 給應用程式，execution role 給 ECS**：容器要讀 S3 用 task role；拉映像、送日誌、讀機密用 execution role
- **Lambda 會擴展得比下游快**：用 reserved concurrency 限制上限，用 RDS Proxy 保護資料庫，或在中間放 SQS（6-1）
- **Lambda 的限制是選型題的線索**：執行時間（考題以 15 分鐘為準）、記憶體 10 GB、同步 payload 6 MB；超過就用容器
- **API Gateway 的 REST API 功能多，HTTP API 便宜**：要 API key、用量方案、快取、WAF，就要 REST API
- **Step Functions 編排多個步驟**：Standard 最長一年、exactly-once；Express 最長 5 分鐘、適合大量短流程

## 重點

### 運算方式怎麼選

| | 誰管機器 | 計費 | 適合 |
|---|---|---|---|
| EC2 | 你 | 執行個體的時數 | 要控制作業系統、特殊硬體、長時間的有狀態服務（3-1） |
| Elastic Beanstalk | AWS 幫你建好 EC2、負載平衡、擴展，你仍看得到 | 底下資源的費用，Beanstalk 本身不收費 | 傳統 Web 應用程式，想快速部署 |
| ECS／EKS on EC2 | 你管執行個體，平台管容器排程 | 執行個體的時數 | 大量長時間的容器，要用 Savings Plans、Spot 壓低成本 |
| ECS／EKS on Fargate | AWS | 每個 task 的 vCPU 與記憶體 | 不想管機器的容器 |
| Lambda | AWS | 請求次數與執行時間（GB-秒） | 事件驅動、短時間、流量起伏大的工作 |

### 容器：ECS、EKS 與 Fargate

**ECS 的名詞**：task definition（容器的規格：映像、CPU、記憶體、port、角色）、task（執行中的一組容器）、service（維持指定數量的 task，可以接 ALB、做自動擴展）、cluster。

**容量的來源**：

- **Fargate**：無伺服器，每個 task 有自己的隔離環境；**Fargate Spot** 用閒置容量，被收回前兩分鐘通知
- **EC2**：自己選執行個體類型與數量，用 capacity provider 連到 Auto Scaling group
- **ECS Managed Instances**：跑在 EC2 上，但由 AWS 管理基礎設施
- **ECS Anywhere**：把地端的伺服器註冊到 ECS 叢集

**網路**：建議用 `awsvpc` 模式，每個 task 有自己的 ENI 與私有 IP，可以直接套 security group。

**兩個角色**：

| | Task role | Task execution role |
|---|---|---|
| 誰用 | 容器裡的應用程式 | ECS 與 Fargate 的代理程式 |
| 用來 | 呼叫 S3、DynamoDB、SQS 等 | 從 ECR 拉映像、用 awslogs 送日誌到 CloudWatch Logs、取出 Secrets Manager 或 Parameter Store 的值注入環境變數 |
| 應用程式拿得到嗎 | 可以 | 不行 |

**EKS**：AWS 管理 Kubernetes 的控制平面（每個叢集收費）；節點可以是 EKS Auto Mode（AWS 連節點也管）、managed node group、自管節點、Fargate，也可以混用。

| | ECS | EKS |
|---|---|---|
| 學習成本 | 低，AWS 原生的概念 | 要懂 Kubernetes |
| 可攜性 | 綁 AWS | 標準 Kubernetes API，可以搬到其他環境 |
| 控制平面費用 | 不收費 | 每個叢集收費 |
| 生態系 | AWS 服務整合 | Kubernetes 的工具與套件（Helm、operator 等） |

映像放在 **ECR**，可以開啟 1-3 的 Inspector 掃描漏洞。

### Lambda 的限制

| 項目 | 限制 |
|---|---|
| 執行時間 | 考題的標準答案是 15 分鐘；2026 年 11 月起，一般事件觸發的函式可以設到 30 分鐘 |
| 記憶體 | 128 MB 到 10,240 MB；CPU 隨記憶體等比例分配 |
| `/tmp` | 512 MB 到 10,240 MB |
| 部署套件 | zip 上傳 50 MB，解壓後含 layer 250 MB；容器映像 10 GB |
| Payload | 同步呼叫的請求與回應各 6 MB；非同步 1 MB |
| 並行數 | 每個 Region 預設 1,000（可申請提高）；每個函式每 10 秒最多多開 1,000 個執行環境 |
| Layer | 最多 5 個 |

超過這些限制的工作（長時間的批次、大量記憶體、需要 GPU），改用 Fargate、EC2 或 AWS Batch。

### Lambda 的呼叫方式與錯誤處理

| 方式 | 例子 | 失敗時 |
|---|---|---|
| 同步 | API Gateway、ALB、SDK 直接呼叫 | Lambda 不自動重試，由呼叫者決定 |
| 非同步 | S3 事件、SNS、EventBridge | Lambda 預設再重試 2 次；被節流或系統錯誤時最長重試 6 小時；最後送到 on-failure destination 或 DLQ |
| Event source mapping | SQS、Kinesis、DynamoDB Streams、Kafka | Lambda 主動輪詢；至少處理一次；串流來源失敗時整批重試 |

On-failure destination 可以送到 SQS、SNS、S3、Lambda、EventBridge，比只能送 SQS 或 SNS 的 DLQ 多帶一些呼叫的資訊。

### Lambda 的並行與冷啟動

- **Reserved concurrency**：這個函式最多能用多少並行，同時保證它一定有這麼多。不另收費。用來**保護下游**，或避免一個函式吃光整個帳號的並行數
- **Provisioned concurrency**：預先初始化好的執行環境，沒有冷啟動；另收費。可以用排程調整數量
- **SnapStart**：在發佈版本時對初始化完成的執行環境拍快照，之後從快照恢復，縮短冷啟動。支援 Java 11 以上、Python 3.12 以上、.NET 8 以上
- **在 handler 外初始化**：SDK client 與資料庫連線放在 handler 外，同一個執行環境的後續呼叫可以重用

### Lambda 與 VPC、資料庫

- **連到 VPC**：Lambda 透過 Hyperplane ENI 存取私有子網路裡的資源（RDS、ElastiCache）
- **VPC 裡的 Lambda 要上網**：放在公開子網路也不會有公開 IP；要上網就放在私有子網路，路由經過 NAT Gateway（2-1）；存取 AWS 服務也可以用 VPC endpoint
- **RDS Proxy**：讓應用程式匯集、共用資料庫連線；容錯移轉時自動連到待命的執行個體並保留應用程式的連線；可以用 IAM 驗證，資料庫帳密放在 Secrets Manager

另外兩個常見的東西：**Lambda@Edge** 在 2-2 講過；**Function URL** 給函式一個專屬的 HTTPS 端點，不經過 API Gateway。

### API Gateway

| | REST API | HTTP API | WebSocket API |
|---|---|---|---|
| 定位 | 功能完整 | 功能精簡、比較便宜 | 雙向即時通訊 |
| API key、用量方案、每個用戶端的限流 | 有 | 沒有 | |
| 快取、請求驗證、body 轉換 | 有 | 沒有 | |
| WAF | 可以掛 | 不行 | |
| 端點類型 | edge-optimized（預設）、regional、private | regional | |
| 授權 | IAM、Cognito user pool、Lambda authorizer、resource policy | IAM、JWT、Lambda authorizer | |

- **端點類型**：edge-optimized 經過最近的 CloudFront 節點；regional 給同 Region 的用戶端（或自己在前面放 CloudFront）；private 只能從 VPC 經 interface endpoint 存取
- **限流**：帳號在每個 Region 預設每秒 10,000 個請求，突發容量 5,000
- **整合逾時**：REST API 預設 29 秒，比這更長的工作改成非同步：先回應「已接受」，再用 Step Functions 或 SQS 處理

### Step Functions

把多個步驟（Lambda、ECS task、DynamoDB、SQS 等）用狀態機串起來，內建重試、錯誤處理、平行與等待。

| | Standard | Express |
|---|---|---|
| 最長執行時間 | 1 年 | 5 分鐘 |
| 語意 | exactly-once | 非同步為 at-least-once；同步為 at-most-once |
| 計費 | 依狀態轉換次數 | 依執行次數、時間與記憶體 |
| 適合 | 訂單流程、要等人工審核、要稽核的長流程 | 大量、短時間的事件處理 |

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 執行容器，不想管理伺服器，維運最少 | ECS on Fargate |
| 已經用 Kubernetes、要可攜性 | EKS |
| 容器裡的應用程式要存取 S3 | ECS task role |
| ECS 拉不到 ECR 的映像、送不出日誌 | Task execution role |
| 容器化的工作可以被中斷，成本最低 | Fargate Spot（或 EC2 Spot） |
| 事件觸發的短工作、流量起伏大 | Lambda |
| 工作超過 Lambda 的時間或記憶體上限 | Fargate、EC2 或 AWS Batch |
| Lambda 連資料庫的連線太多 | RDS Proxy，並設定 reserved concurrency |
| 某個函式不能吃光帳號的並行數，或要保護下游 | Reserved concurrency |
| 固定時段要求零冷啟動 | Provisioned concurrency（可排程） |
| Java 函式冷啟動太慢 | SnapStart |
| VPC 裡的 Lambda 要呼叫外部 API | 放私有子網路，經 NAT Gateway |
| 每個客戶有自己的 API key 與用量上限 | API Gateway REST API 的用量方案 |
| 最便宜的 API 前端、只要 JWT 驗證 | API Gateway HTTP API |
| 只讓 VPC 內部呼叫的 API | API Gateway private API |
| 多步驟流程、要等人工審核數天 | Step Functions Standard |
| 每秒大量、幾秒內結束的流程 | Step Functions Express |

常見的陷阱：

- **把 task role 與 execution role 搞混**：應用程式的權限放 task role
- **以為 Lambda 會自動重試同步呼叫**：不會，非同步才會
- **把 Lambda 放公開子網路來上網**：Lambda 不會拿到公開 IP
- **以為 HTTP API 也能掛 WAF、做快取**：只有 REST API 可以
- **以為 provisioned concurrency 不用錢**：要另外付費；reserved concurrency 才不收費
- **用 Lambda 串接長時間的流程**：用 Step Functions，不要在函式裡等待

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 主要的 API 用 ECS on Fargate，staging 用 Fargate Spot | 不必管執行個體；staging 被中斷可以接受 | Fargate 的單價比自己管 EC2 高，靠 3-1 的 Compute Savings Plans 抵 |
| 用 ECS 不用 EKS | 團隊沒有 Kubernetes 的經驗，也沒有跨雲的需求 | 綁定 AWS |
| 每個服務一個 task role，只給它要用的權限；execution role 只拿得到自己的機密 | 1-1 的最小權限延伸到容器 | role 數量隨服務增加 |
| 簽收照片的 Lambda 設 reserved concurrency 100，改連 RDS Proxy | 函式再怎麼擴展，資料庫的連線也有上限 | 尖峰時照片的處理會延遲；Proxy 依資料庫的 vCPU 計費 |
| 更新訂單狀態改成送訊息到 SQS，由訂單服務自己消化 | 讓 Lambda 不再直接寫訂單的資料表，下游自己控制速度（6-1 詳談） | 狀態更新變成非同步，延遲幾秒 |
| 對外的合作夥伴 API 用 API Gateway REST API：每個合作夥伴一把 API key 與用量方案，掛 1-3 的 WAF | 依合作夥伴限流與計量 | 比 HTTP API 貴 |
| 退貨流程用 Step Functions Standard：建立退貨、等司機取件（最長 7 天）、驗貨、退款 | 每一步的狀態都看得到，失敗自動重試；等待期間不花運算費 | 流程定義要和程式一起維護 |
| 開發用 Java 的 Lambda 開啟 SnapStart | 冷啟動從數秒縮短 | 初始化時產生的唯一值（例如亂數種子）要小心處理 |

## 練習題

### 1. 不想管伺服器的容器（領域 3）

一個團隊把十幾個微服務容器化，沒有 Kubernetes 的經驗，希望不必管理任何伺服器或叢集的容量，維運負擔最小。應該用什麼？

- A. EKS 搭配自管節點
- B. ECS 搭配 Fargate
- C. ECS 搭配 EC2 的 Auto Scaling group
- D. 在 EC2 上自己安裝 Docker

<details>
<summary>答案與解析</summary>

**答案：B**

ECS 的概念比 Kubernetes 簡單，Fargate 讓你不必管理執行個體與容量。

- A：要懂 Kubernetes，還要自己管節點
- C：要管理執行個體與擴展
- D：所有東西都要自己管

</details>

### 2. 容器存取 S3（領域 1）

一個在 Fargate 上的 ECS task 需要讀寫一個 S3 bucket。最安全的做法是？

- A. 把 IAM user 的存取金鑰放在環境變數
- B. 在 task definition 指定一個有 S3 權限的 task role
- C. 在 task execution role 加上 S3 權限
- D. 把 bucket 設成公開

<details>
<summary>答案與解析</summary>

**答案：B**

Task role 的權限提供給容器裡的應用程式，使用短期憑證，不必管理金鑰。

- A：長期金鑰有外洩風險（1-1 的事故）
- C：execution role 是給 ECS 與 Fargate 的代理程式用的，應用程式拿不到
- D：違反所有安全要求

</details>

### 3. Lambda 打爆資料庫（領域 2，選兩個）

一個 Lambda 函式由 SQS 觸發，寫入 Amazon RDS for MySQL。流量尖峰時，資料庫出現 too many connections，其他應用程式也連不上。應該做哪兩件事？（選兩個）

- A. 在 Lambda 與資料庫之間加上 RDS Proxy
- B. 設定這個函式的 reserved concurrency，限制最多的並行數
- C. 提高 Lambda 的記憶體
- D. 開啟 provisioned concurrency
- E. 把資料庫改成更大的執行個體類型

<details>
<summary>答案與解析</summary>

**答案：A、B**

RDS Proxy 匯集與共用連線；reserved concurrency 限制函式的並行數，連線數就有上限。SQS 觸發的情況下，沒處理到的訊息會留在佇列等下一次；也可以直接在 SQS 的 event source mapping 設定最大並行數。

- C：記憶體影響執行速度，不影響連線數
- D：provisioned concurrency 解決冷啟動，反而可能讓更多環境同時連線
- E：可以提高連線上限，但只是延後問題，流量再大一樣會爆

</details>

### 4. 固定時段零冷啟動（領域 3）

一個 API 由 API Gateway 與 Lambda 組成。每個工作日早上 9 點到 10 點流量暴增，產品要求這段時間的回應不能有冷啟動造成的延遲。應該怎麼做？

- A. 設定 reserved concurrency
- B. 設定 provisioned concurrency，並依排程在 9 點前調高
- C. 把函式的記憶體調到最大
- D. 把逾時時間調長

<details>
<summary>答案與解析</summary>

**答案：B**

Provisioned concurrency 預先初始化執行環境，沒有冷啟動；用排程只在尖峰時段調高，控制成本。

- A：reserved concurrency 只保證與限制並行數，不會預先初始化
- C：可能讓初始化快一點，但仍然有冷啟動
- D：與冷啟動無關

</details>

### 5. VPC 裡的 Lambda 要上網（領域 1）

一個 Lambda 函式連到 VPC，以便存取私有子網路裡的 RDS。現在它還要呼叫外部的付款閘道 API，但連線一直逾時。應該怎麼做？

- A. 把 Lambda 改放在公開子網路
- B. Lambda 放在私有子網路，私有子網路的預設路由指向公開子網路裡的 NAT Gateway
- C. 給 Lambda 配置 Elastic IP
- D. 為付款閘道建立 gateway endpoint

<details>
<summary>答案與解析</summary>

**答案：B**

連到 VPC 的 Lambda 不會有公開 IP，要上網必須經過 NAT Gateway。

- A：在公開子網路也沒有公開 IP，還是出不去
- C：Lambda 不能配置 Elastic IP
- D：gateway endpoint 只支援 S3 與 DynamoDB

</details>

### 6. 依客戶限流（領域 1）

一家公司要把資料 API 開放給上百個付費客戶，每個客戶有自己的 API key 與每月的呼叫上限，熱門的查詢結果要快取以降低後端負載。應該用什麼？

- A. API Gateway HTTP API
- B. API Gateway REST API，搭配用量方案與 API 快取
- C. ALB 搭配 Lambda
- D. Lambda Function URL

<details>
<summary>答案與解析</summary>

**答案：B**

REST API 支援 API key、用量方案（限流與配額）與快取。

- A：HTTP API 沒有 API key、用量方案與快取
- C、D：都沒有依客戶的 API key 與用量管理

</details>

### 7. 長時間的流程（領域 2）

一個保險理賠流程：接收申請、自動檢查文件、等待理賠專員審核（可能要幾天）、付款、通知客戶。每一步都要能追蹤，失敗要自動重試，每個申請只能付款一次。應該用什麼編排？

- A. 一個 Lambda 函式依序呼叫每個步驟
- B. Step Functions Standard workflow
- C. Step Functions Express workflow
- D. 一連串的 SQS 佇列

<details>
<summary>答案與解析</summary>

**答案：B**

Standard workflow 最長可以執行一年，exactly-once，每一步的狀態都可以追蹤，等待期間不花運算費。

- A：Lambda 有執行時間上限，不能等幾天
- C：Express 最長 5 分鐘，而且非同步是 at-least-once
- D：可以做，但流程狀態、重試、等待都要自己寫

</details>

### 8. 超過 Lambda 的限制（領域 3）

一個影片轉檔工作每次要處理 1 到 2 小時，需要 16 GB 記憶體，由 S3 上傳事件觸發。目前用 Lambda，常常逾時失敗。維運負擔要小。應該怎麼做？

- A. 把 Lambda 的逾時與記憶體調到最大
- B. 由 S3 事件觸發 EventBridge 規則，啟動 ECS on Fargate 的 task 執行轉檔
- C. 改成 Step Functions Express，把轉檔拆成多個 Lambda
- D. 用 Lambda@Edge

<details>
<summary>答案與解析</summary>

**答案：B**

執行時間與記憶體都超過 Lambda 的上限；Fargate 沒有這些限制，也不必管理伺服器。

- A：記憶體最多 10 GB，執行時間也遠不到 1 小時
- C：Express 最長 5 分鐘，而且轉檔不一定能拆
- D：Lambda@Edge 的限制更嚴格，用途也不同

</details>

運算的部分講完了。接下來是資料：照片、日誌、備份都放在 S3，但每一種的存取頻率、保存期限、法規要求都不一樣。下一篇：[S3](/post/aws/s3-storage/)。

## 參考資料

- Amazon ECS Developer Guide：[What is Amazon ECS?](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html)、[Task IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html)、[Task execution IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html)、[Task networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-networking.html)、[Fargate capacity providers](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-capacity-providers.html)
- Amazon EKS User Guide：[What is Amazon EKS?](https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html)、[Compute](https://docs.aws.amazon.com/eks/latest/userguide/eks-compute.html)
- AWS Elastic Beanstalk Developer Guide，[What is AWS Elastic Beanstalk?](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/Welcome.html)
- AWS Lambda Developer Guide：[Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)、[Understanding Lambda function scaling](https://docs.aws.amazon.com/lambda/latest/dg/lambda-concurrency.html)、[Configuring reserved concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html)、[Configuring provisioned concurrency](https://docs.aws.amazon.com/lambda/latest/dg/provisioned-concurrency.html)、[Asynchronous invocation](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async.html)、[Error handling and automatic retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-retries.html)、[Event source mappings](https://docs.aws.amazon.com/lambda/latest/dg/invocation-eventsourcemapping.html)、[Giving Lambda functions access to resources in a VPC](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html)、[Enable internet access for VPC-connected functions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc-internet.html)、[Lambda SnapStart](https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html)、[Function URLs](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html)、[Best practices](https://docs.aws.amazon.com/lambda/latest/dg/best-practices.html)
- AWS Compute Blog，[Announcing 30-minute timeout for on-demand AWS Lambda event functions](https://aws.amazon.com/blogs/compute/announcing-30-minute-timeout-for-on-demand-aws-lambda-event-functions/)
- Amazon RDS User Guide，[Amazon RDS Proxy](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy.html)
- Amazon API Gateway Developer Guide：[Choose between REST APIs and HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-vs-rest.html)、[API endpoint types](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-api-endpoint-types.html)、[Control and manage access to REST APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-control-access-to-api.html)、[Quotas](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html)
- AWS Step Functions Developer Guide，[Choosing workflow type](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html)
