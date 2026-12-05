---
title: "SAA-C03 地圖：考試怎麼考、題目怎麼讀，以及 Region、可用區與共同責任"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 0：系列地圖與物流平台的 AWS 起點，整理 SAA-C03 的題型、計分與四大領域，怎麼從題目的限制條件找答案，以及 Region、可用區、邊緣節點與共同責任模型"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "AWS Certification", "Availability Zone", "Well-Architected"]
---

> **AWS SAA 系列** Part 0（地圖）｜下一篇：[身分與多帳號](/post/aws/iam-multi-account/)

## 系列地圖

這個系列是 AWS Certified Solutions Architect – Associate（SAA-C03）的準備筆記。它不照服務一個一個介紹，而是照考試要你做的選擇編排：SAA 的題目幾乎都是情境題，問的是「這個情況下，哪個做法最省錢、維運最少、可用性最高」。所以每一篇把會被拿來比較的服務放在一起，寫它們差在哪裡、題目用什麼字眼暗示答案。

它和另外兩個系列分工：[DDIA 系列](/post/ddia/data-system-tradeoffs/)講資料系統底下的原理，[System Design 系列](/post/systemdesign/system-design-thinking/)講情境與 Java 實作，這裡講 AWS 上具體用哪個服務、考試怎麼問。原理已經在那兩個系列講過的，這裡只連過去。

故事沿用 DDIA 系列的物流平台：一家替電商做最後一哩配送的新創，司機用 App 掃描包裹、回報位置，收件人與客服隨時查得到包裹在哪裡。DDIA 系列寫它的資料系統怎麼長大，這個系列寫同一家公司在 AWS 上的帳號、網路與服務選擇。沒讀過 DDIA 也不影響，每篇開頭會交代需要的背景。物流平台自己碰不到的題型，例如 Windows 檔案伺服器與地端機房的遷移，會在它收購一家傳統倉儲業者之後出現。

每一篇都是同樣的五段：

1. **精華**：一張逐步圖解加幾個重點，考前只有五分鐘就讀這段
2. **重點**：服務與機制，用比較表整理差異、限制與預設值
3. **考試怎麼問**：題目裡的關鍵字通常指向哪個答案，以及常見的陷阱選項
4. **架構**：物流平台最後怎麼做，每個決定的原因與代價
5. **練習題**：6 到 8 題情境題，展開看答案；解析會說明每個錯誤選項錯在哪裡

| Part | 主題 | 文章 |
|---|---|---|
| 0 地圖 | 考試、讀題與全球基礎設施 | 本篇 |
| 1 安全 | 身分、加密與防護 | [1-1 身分與多帳號](/post/aws/iam-multi-account/)、[1-2 加密與機密](/post/aws/kms-encryption-secrets/)、[1-3 邊界防護與威脅偵測](/post/aws/edge-protection-threat-detection/) |
| 2 網路 | VPC、DNS 與邊緣 | [2-1 VPC](/post/aws/vpc-networking/)、[2-2 DNS、邊緣與混合連線](/post/aws/dns-edge-hybrid/) |
| 3 運算 | 從虛擬機器到無伺服器 | [3-1 EC2、Auto Scaling 與負載平衡](/post/aws/ec2-autoscaling-elb/)、[3-2 容器與無伺服器](/post/aws/containers-serverless/) |
| 4 儲存 | 物件、區塊與檔案 | [4-1 S3](/post/aws/s3-storage/)、[4-2 區塊與檔案儲存](/post/aws/block-file-storage/) |
| 5 資料庫 | 關聯式、NoSQL 與快取 | [5-1 關聯式資料庫](/post/aws/relational-databases/)、[5-2 DynamoDB 與快取](/post/aws/dynamodb-caching/) |
| 6 解耦與資料 | 訊息、串流與分析 | [6-1 訊息與串流](/post/aws/messaging-streaming/)、[6-2 資料分析](/post/aws/data-analytics/) |
| 7 維運 | 監控、復原與成本 | [7-1 監控與自動化](/post/aws/monitoring-automation/)、[7-2 災難復原與遷移](/post/aws/disaster-recovery-migration/)、[7-3 成本優化](/post/aws/cost-optimization/) |
| 8 總複習 | 綜合模擬 | [8-1 總複習](/post/aws/saa-final-review/) |

### 各篇涵蓋的服務

| 篇 | 主要服務 | 原理篇 |
|---|---|---|
| 1-1 | IAM、STS、Organizations、IAM Identity Center、Cognito、Directory Service | [認證、Session 與 OIDC](/post/systemdesign/authentication-session-token-oidc/) |
| 1-2 | KMS、CloudHSM、Secrets Manager、Parameter Store、ACM | [加密與機密管理](/post/systemdesign/encryption-secrets/) |
| 1-3 | Shield、WAF、Firewall Manager、Network Firewall、GuardDuty、Inspector、Macie、Security Hub | [濫用防護](/post/systemdesign/abuse-prevention/)、[Rate Limiting](/post/systemdesign/rate-limiting/) |
| 2-1 | VPC、NAT、Security Group、NACL、VPC endpoint、PrivateLink、Transit Gateway | [一個請求的旅程](/post/systemdesign/request-lifecycle/) |
| 2-2 | Route 53、CloudFront、Global Accelerator、Site-to-Site VPN、Direct Connect | [CDN](/post/systemdesign/cdn/) |
| 3-1 | EC2、Auto Scaling、ELB（ALB、NLB、GWLB） | [負載平衡](/post/systemdesign/load-balancing/)、[垂直與水平擴展](/post/systemdesign/scaling-stateless/) |
| 3-2 | Lambda、ECS、EKS、Fargate、API Gateway、Step Functions | [單體與微服務](/post/systemdesign/monolith-vs-microservices/) |
| 4-1 | S3、S3 Glacier | [物件儲存](/post/systemdesign/object-storage/) |
| 4-2 | EBS、instance store、EFS、FSx、Storage Gateway | DDIA [儲存與檢索](/post/ddia/storage-retrieval/) |
| 5-1 | RDS、Aurora、RDS Proxy | DDIA [複製](/post/ddia/replication/)、[Replication Lag](/post/systemdesign/replication-lag/) |
| 5-2 | DynamoDB、DAX、ElastiCache | DDIA [分片](/post/ddia/sharding/)、[Cache 深入](/post/systemdesign/caching/) |
| 6-1 | SQS、SNS、EventBridge、Kinesis、MSK、Amazon MQ | DDIA [串流處理與 CDC](/post/ddia/stream-processing-cdc/)、[Message Queue](/post/systemdesign/message-queue/) |
| 6-2 | Athena、Glue、Lake Formation、Redshift、EMR、QuickSight、OpenSearch | DDIA [批次處理](/post/ddia/batch-processing/) |
| 7-1 | CloudWatch、CloudTrail、Config、Systems Manager、CloudFormation | [可觀測性](/post/systemdesign/observability/) |
| 7-2 | AWS Backup、DMS、Application Migration Service、DataSync、Snow Family、Transfer Family | [備援、故障轉移與災難復原](/post/systemdesign/redundancy-failover-dr/) |
| 7-3 | Savings Plans、Cost Explorer、Budgets、Compute Optimizer、Trusted Advisor | [Napkin Math](/post/systemdesign/napkin-math/) |

幾個閱讀前要知道的約定：

- **考試資訊以 2026 年 12 月的官方 exam guide 為準**：題型、計分與範圍都可能改版，參考資料附官方連結
- **不寫單價**：AWS 的價格依 Region 與時間變動，文章只寫計費方式，金額以官方定價頁為準
- **題目是原創的**：練習題從物流平台的情境寫成，風格模仿考試，不取自任何題庫或課程
- **程式只放必要的部分**：考試常要你讀 IAM policy 與 bucket policy，這些放短的 JSON；應用程式碼用 Java（AWS SDK for Java 2.x）；CloudFormation 與 CLI 不放
- **故事虛構，事實有出處**：物流平台的情節與數字是示意，AWS 的行為與限制都附官方文件

## 精華

物流平台從第一天就在 AWS 上。成立那年台灣還沒有 AWS Region，團隊選了東京（`ap-northeast-1`），API 與資料庫都分散在三個可用區，查件頁前面放 CloudFront。跟著一個查件請求走一遍，就能看到這一篇的幾個名詞。

```diagram
title: 一個查件請求走過的基礎設施
actors: U 收件人 | E 台北邊緣節點 | L 東京的 ALB | A 可用區 A | C 可用區 C
U -> E: 打開查件頁
  收件人在台北點開簡訊裡的查件連結。網址指向 CloudFront，請求落在離收件人最近的邊緣節點，也就是台北。
E --> U: 快取的頁面 [ok]
  頁面的 HTML、JavaScript 與圖片在邊緣節點都有快取，不必出國就回來了。
U -> E: 查包裹狀態
  包裹狀態隨時在變，不能快取。邊緣節點把這個請求送回東京 Region，這叫回源。
E -> L: 回源到東京
  這是整個請求最遠的一段。邊緣節點只負責快取與轉送，程式與資料都在 Region 裡。
L -> A: 轉給 API
A --> U: 包裹狀態 [ok]
note A: 機房斷電 [danger]
  某個下午，可用區 A 的機房斷電。ALB 的健康檢查連續失敗，把可用區 A 的目標標成不健康。
L -> C: 改送這裡 [ok]
  之後的請求都送到可用區 C。資料庫在另一個可用區有同步備援，切換由託管服務完成。收件人只看到幾個請求失敗後重試成功；如果整個系統只放在一個可用區，這個下午就是整段停機。
C --> U: 包裹狀態 [ok]
```

- **考試**：65 題（50 題計分、15 題不計分），130 分鐘，分數 100 到 1,000，720 分及格。題型只有單選（四選一）與複選（五個以上選項選兩個以上）
- **四大領域**：安全 30%、韌性 26%、高效能 24%、成本 20%。安全占最多，但每一題通常同時考兩、三個面向
- **讀題**：先找限制條件（最省錢、維運最少、可用性最高、不能改程式），再刪掉違反條件的選項。剩下的選項通常都「可行」，差別在是否最符合那個條件
- **Region 與可用區**：Region 是彼此獨立的地理區域，可用區是同一個 Region 裡彼此隔開的機房群。高可用要跨可用區，跨 Region 是災難復原、法規或延遲的需求
- **邊緣節點**：只做快取與轉送，程式與資料留在 Region
- **共同責任**：AWS 負責雲端本身的安全，你負責放在雲端裡的東西。服務越託管，你要負責的越少

## 重點

### 考試形式

| 項目 | 內容 |
|---|---|
| 題數 | 65 題：50 題計分，15 題是不計分的試驗題，看不出是哪幾題 |
| 時間 | 130 分鐘 |
| 題型 | 單選：一個正確答案、三個干擾選項。複選：五個以上的選項裡有兩個以上正確答案，題目會寫要選幾個 |
| 計分 | 換算成 100 到 1,000 分，720 分及格。補償式計分：不必每個領域都及格，總分過就好 |
| 報名 | 150 美元，Pearson VUE 考場或線上監考，有繁體中文版 |
| 效期 | 3 年 |
| 建議經驗 | 至少一年用 AWS 設計雲端架構的實務經驗 |

沒作答的題目算錯，猜錯不倒扣，所以每一題都要作答。複選題會寫明要選幾個，照數量選。

### 四大領域

| 領域 | 比重 | 任務 | 主要篇章 |
|---|---|---|---|
| 1 設計安全的架構 | 30% | 安全存取 AWS 資源；安全的工作負載與應用程式；資料安全控制 | Part 1、2-1、4-1 |
| 2 設計有韌性的架構 | 26% | 可擴展、鬆耦合的架構；高可用與容錯的架構 | Part 3、5、6-1、7-2 |
| 3 設計高效能的架構 | 24% | 儲存、運算、資料庫、網路、資料匯入與轉換各自的高效能方案 | Part 2 到 6 |
| 4 設計成本最佳化的架構 | 20% | 儲存、運算、資料庫、網路各自的成本最佳化 | 7-3，以及各篇的成本段落 |

官方的 exam guide 還附了一份範圍內服務的清單（非完整，會變動）。值得注意的是它的廣度：遷移類（DMS、DataSync、Snow Family、Transfer Family、Application Migration Service）、安全偵測類（GuardDuty、Inspector、Macie、Security Hub）都在範圍內，這些是只讀服務介紹最容易漏掉的部分。

### 題目怎麼讀

SAA 的題目通常是一段情境加一個問句。問句裡的限制條件決定答案，下面是常見的字眼與它們通常指向的方向。這是傾向，不是規則，最後還是要看情境：

| 題目的字眼 | 意思 | 通常指向 |
|---|---|---|
| MOST cost-effective | 滿足需求的前提下最便宜 | 依用量計費、Spot、儲存分層，不選過度設計 |
| LEAST operational overhead | 你要維運的東西最少 | 託管或無伺服器服務，不選自己管 EC2 |
| highly available | 單一元件或可用區故障時仍能服務 | 跨多個可用區、負載平衡、自動擴展 |
| fault tolerant | 故障時完全不中斷 | 比高可用更嚴格，通常要預留多餘容量 |
| durable | 資料不能遺失 | S3、跨可用區複寫、備份 |
| decouple | 元件之間不要直接相依 | SQS、SNS、EventBridge |
| minimal changes to the application | 不改程式或架構 | 同引擎的託管服務、lift-and-shift 類的遷移工具 |
| without traversing the public internet | 流量不經過網際網路 | VPC endpoint、PrivateLink、Direct Connect |
| temporary credentials | 不用長期金鑰 | IAM role、STS、Identity Center |

讀題的順序：

1. **先讀最後的問句**，找出限制條件與要選幾個
2. **再讀情境**，記下硬性需求：資料量、延遲、法規、既有技術（例如「已經在用 Kafka」「應用程式依賴 SMB 檔案分享」）
3. **刪掉違反硬性需求的選項**：做不到的、需要改程式的、單一可用區的
4. **在剩下的選項裡，挑最符合限制條件的**。這一步最常犯的錯，是選了「技術上最好」而不是「最符合問句」的那個

### 全球基礎設施

| 單位 | 是什麼 | 考試在意的地方 |
|---|---|---|
| Region | 一個地理區域，例如東京 `ap-northeast-1`、台北 `ap-east-2` | 彼此獨立；大部分服務以 Region 為範圍；可用的服務與價格依 Region 不同；較新的 Region 要先在帳號裡啟用（opt-in） |
| 可用區（AZ） | Region 裡彼此隔開的機房群，每個 Region 至少三個 | 距離最遠約 100 公里，近到可以同步複寫、延遲在個位數毫秒；高可用的基本單位 |
| Local Zone | 把 Region 的部分服務延伸到某個都會區 | 給需要低延遲的工作負載；例如台北的 Local Zone 隸屬東京 Region |
| 邊緣節點 | CloudFront 放快取的據點（points of presence），遍布全球 | 只做快取與轉送；Global Accelerator 的固定 IP 也從邊緣網路廣播 |
| Outposts | 放在你自己機房裡的 AWS 機櫃 | 資料必須留在自己機房、又想用 AWS 的服務與 API 時 |

兩個常考的細節：

- **可用區的名稱不一定代表同一個機房**：2025 年 11 月以前建立的帳號，在最早的幾個 Region 裡，`us-east-1a` 這種名稱是每個帳號各自對應到實體可用區的。要讓兩個帳號的資源落在同一個實體可用區，看的是 AZ ID（例如 `apne1-az1`），它在每個帳號都指同一個位置
- **少數服務是全球的**：IAM、Organizations、Route 53、CloudFront 不屬於任何一個 Region。在東京建立的 IAM role，在台北 Region 的機器上一樣能用

**怎麼選 Region**：AWS 建議看四件事，順序有意義：

1. **法規**：資料有落地要求，就只能選符合規定的 Region，這一條凌駕其他所有因素
2. **延遲**：實際量測使用者到各個候選 Region 的延遲
3. **成本**：同一個服務在不同 Region 價格不同，跨 Region 的資料傳輸要另外計費
4. **服務與功能**：新服務與新功能通常先在部分 Region 推出，新的 Region 服務清單也比較短

### Well-Architected 的六個支柱

AWS 用 Well-Architected Framework 描述好的架構，分成六個支柱。考試的四大領域大致對應其中四個：

| 支柱 | 問的問題 | 對應的領域 |
|---|---|---|
| 安全（Security） | 資料與系統有沒有被保護 | 領域 1 |
| 可靠性（Reliability） | 故障時能不能恢復、能不能承受負載變化 | 領域 2 |
| 效能效率（Performance efficiency） | 資源有沒有用在對的地方、需求變了能不能跟上 | 領域 3 |
| 成本最佳化（Cost optimization） | 有沒有為用不到的東西付錢 | 領域 4 |
| 卓越營運（Operational excellence） | 能不能可靠地部署、監控與改進 | 散在各領域 |
| 永續性（Sustainability） | 有沒有減少資源與能源的浪費 | 較少直接出題 |

支柱之間要取捨，例如多一個可用區的備援提高可靠性、也提高成本。AWS 的說法是安全與卓越營運通常不拿來交換其他支柱。

### 共同責任模型

AWS 負責「雲端本身」的安全：機房、硬體、網路、虛擬化層，以及託管服務底下的軟體。你負責「雲端裡面」的安全：你的資料、誰能存取、網路規則、加密設定。分界線依服務而移動：

| 服務 | AWS 負責 | 你負責 |
|---|---|---|
| EC2 | 實體主機、網路、虛擬化 | 作業系統修補、安裝的軟體、Security Group、資料與加密、IAM |
| RDS | 以上，加上作業系統與資料庫引擎的修補、備份機制、故障切換 | 資料庫帳號與權限、網路存取、是否加密、參數設定、維護時段 |
| S3、DynamoDB、Lambda | 基礎設施、平台與執行環境 | 資料、存取政策、加密設定；Lambda 還有你的程式碼與相依套件 |

題目常見的問法是「把 X 從 EC2 搬到託管服務之後，哪些工作不用再做」。

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 單一可用區故障時服務不能中斷 | 跨至少兩個可用區（Multi-AZ），不需要跨 Region |
| 法規要求資料留在某個國家 | 選該國的 Region；CloudFront、Global Accelerator 只加速存取，資料仍在原來的 Region |
| 某個都會區的使用者需要極低延遲的運算 | Local Zone；只需要快取靜態內容就用 CloudFront |
| 資料必須留在自己機房，但想用 AWS 的服務 | Outposts |
| 兩個帳號的資源要落在同一個實體可用區 | 用 AZ ID 對齊，不看可用區名稱 |
| 從 EC2 搬到託管服務後少了哪些責任 | 作業系統與引擎的修補、底層的高可用機制 |

常見的陷阱：

- **把跨 Region 當成高可用的答案**：題目只要求「可用區故障不中斷」時，跨 Region 是過度設計，成本與複雜度都高
- **把邊緣節點當成可以放應用程式的地方**：CloudFront 只快取與轉送，邊緣運算（CloudFront Functions、Lambda@Edge）題目會明講
- **以為 IAM 或 Route 53 要每個 Region 各設一份**：它們是全球服務
- **共同責任搞反**：RDS 的作業系統修補是 AWS 的，EC2 的是你的；但不論哪個服務，資料與存取權限都是你的

## 架構

物流平台在 AWS 上的起點：

| 決定 | 原因 | 代價 |
|---|---|---|
| 主要 Region 選東京 | 成立時台灣沒有 Region；東京服務齊全，到台灣的延遲對查件與掃描都可以接受 | 每個動態請求多一段跨海往返；資料放在國外（平台沒有落地要求） |
| API、資料庫、快取都跨三個可用區 | 一個可用區故障時服務繼續，這是 DDIA 2-1 同步備援的前提 | 跨可用區的資料傳輸要付費；要多準備一份容量 |
| 查件頁放在 CloudFront 後面 | 靜態內容在台北的邊緣節點回應，也擋掉一部分流量 | 改版後要處理快取失效 |
| 一開始只有一個 AWS 帳號 | 六個人的團隊，先求能上線 | 正式環境與測試環境混在一起，權限難切，下一篇會出事 |

**台北 Region 開放之後**：2025 年 6 月，AWS 開了台北 Region（`ap-east-2`，三個可用區）。團隊照四個因素評估過要不要搬：

- **法規**：物流資料沒有落地要求，這一條不構成理由
- **延遲**：司機 App 的掃描與查件 API 會快一些，但現在的延遲沒有造成問題
- **成本**：搬遷本身要花人力，雙邊並行期間還要付兩份
- **服務與功能**：新 Region 的服務清單比較短，用到的每個服務都要逐一確認

結論是主系統先不搬，之後新的、對延遲敏感的服務再評估放在台北；跨 Region 的備援放在哪裡，留到 7-2 談災難復原時決定。台北 Region 要先在帳號設定裡啟用才能使用。

## 練習題

### 1. 資料落地（領域 1）

一家台灣的金融科技公司要在 AWS 上推出新服務。主管機關要求客戶的個人資料必須存放在台灣境內，服務的使用者也都在台灣。下列哪個做法符合需求？

- A. 部署在東京 Region，前面放 CloudFront，讓台灣的使用者從邊緣節點存取
- B. 部署在台北 Region
- C. 部署在新加坡 Region，搭配 Global Accelerator 縮短延遲
- D. 部署在東京與大阪兩個 Region，互為備援

<details>
<summary>答案與解析</summary>

**答案：B**

法規是選 Region 時優先於其他因素的條件：資料必須在台灣，就只能選台灣的 Region。

- A：CloudFront 只快取與轉送內容，資料本身仍存放在東京
- C：Global Accelerator 改善的是網路路徑，資料仍在新加坡
- D：兩個 Region 都在日本，備援做得再好也不符合落地要求

</details>

### 2. 可用區故障（領域 2）

一個 Web 應用跑在單一可用區的兩台 EC2 上。公司要求單一可用區故障時服務不能中斷，並且成本盡量低。應該怎麼改？

- A. 在另一個 Region 再部署一套，用 Route 53 做故障切換
- B. 用 Auto Scaling group 把執行個體分散到兩個以上的可用區，前面放 Application Load Balancer
- C. 換成更大的執行個體，並且每天建立快照
- D. 在同一個可用區再加兩台 EC2

<details>
<summary>答案與解析</summary>

**答案：B**

可用區是高可用的基本單位。跨可用區的 Auto Scaling group 加上負載平衡器，一個可用區故障時，流量會轉到其他可用區的執行個體，Auto Scaling 也會補回容量。

- A：可以達成，但多一整套 Region 的成本與複雜度，超出需求
- C：仍然在單一可用區，快照只能事後還原，不能讓服務不中斷
- D：台數再多，都在同一個可用區，一起故障

</details>

### 3. 兩個帳號對齊可用區（領域 3）

公司有兩個 AWS 帳號，帳號 A 的服務要頻繁呼叫帳號 B 的服務。為了降低延遲與跨可用區的傳輸費用，團隊決定把兩邊的執行個體都放在 `us-east-1a`。上線後發現跨可用區流量沒有減少。最可能的原因與修正是？

- A. 兩個帳號的 `us-east-1a` 可能對應到不同的實體可用區，應該改用 AZ ID 對齊
- B. `us-east-1a` 容量不足，AWS 自動把執行個體放到其他可用區，應該改用 Dedicated Host
- C. 跨帳號的流量一律經過網際網路，應該改成同一個帳號
- D. 需要開啟 VPC Flow Logs 才會改走最短路徑

<details>
<summary>答案與解析</summary>

**答案：A**

在較早的 Region、較舊的帳號，可用區名稱是每個帳號各自對應的，兩個帳號的 `us-east-1a` 不一定是同一個機房。AZ ID 在所有帳號都指同一個實體位置，要對齊就用它。

- B：執行個體會建立在你指定的可用區，容量不足時是建立失敗，不會被搬走
- C：跨帳號的流量不必經過網際網路，可以用 VPC peering 或 Transit Gateway 走私有網路
- D：Flow Logs 只記錄流量，不影響路由

</details>

### 4. 從 EC2 搬到 RDS（領域 1，選兩個）

公司把自己裝在 EC2 上的 MySQL 搬到 Amazon RDS for MySQL。搬完之後，哪兩項工作改由 AWS 負責？（選兩個）

- A. 作業系統的安全性修補
- B. 資料庫使用者的帳號與權限
- C. 資料庫引擎的修補
- D. 允許哪些來源連到資料庫的 Security Group 規則
- E. 決定資料要不要加密

<details>
<summary>答案與解析</summary>

**答案：A、C**

RDS 是託管服務，底下的作業系統與資料庫引擎由 AWS 修補，你只決定維護時段。

- B：資料庫裡的帳號與權限是你的資料，仍由你管理
- D：網路存取規則是「雲端裡面」的設定，由你負責
- E：AWS 提供加密功能，但要不要開、用哪把金鑰是你的決定

</details>

### 5. 都會區的低延遲運算（領域 3）

一家線上遊戲公司的主要系統在東京 Region。它想讓台北的玩家連到延遲極低的對戰伺服器，並且沿用東京 Region 既有的 VPC 與管理方式。哪個做法最適合？

- A. 用 CloudFront 快取遊戲素材
- B. 在台北的 Local Zone 建立對戰伺服器的 EC2 執行個體
- C. 在公司機房裝設 AWS Outposts
- D. 用 Global Accelerator 把台北的流量導到東京

<details>
<summary>答案與解析</summary>

**答案：B**

Local Zone 把 Region 的部分服務延伸到都會區，台北的 Local Zone 隸屬東京 Region，可以把東京 VPC 的子網路延伸過去，運算就在台北。

- A：CloudFront 只能快取內容，對戰伺服器的運算放不上去
- C：Outposts 可以做到，但要放在自己的機房、自己負責實體環境，題目沒有這個需求，成本也高得多
- D：Global Accelerator 改善網路路徑，但運算仍在東京，延遲省不掉那段距離

</details>

### 6. 維運負擔最小（領域 4）

每天凌晨要執行一段約 5 分鐘的資料整理程式，其他時間沒有任何工作。題目要求維運負擔最小。應該選哪個做法？

- A. 一台常駐的 EC2，用 cron 排程
- B. Lambda 函式，由 EventBridge Scheduler 定時觸發
- C. ECS 叢集跑在自己管理的 EC2 上，用排程任務執行
- D. 在公司機房的伺服器上用 cron 執行，再把結果上傳

<details>
<summary>答案與解析</summary>

**答案：B**

「維運負擔最小」指向託管或無伺服器的服務。5 分鐘在 Lambda 的執行時間上限（15 分鐘）以內，排程交給 EventBridge Scheduler，不用管任何機器，也只在執行時計費。

- A：要自己修補與監控一台整天閒置的機器
- C：要管理叢集底下的 EC2，比 A 還多事
- D：維運負擔最大，還多了上傳的步驟

</details>

### 7. 全球服務（領域 1）

管理員在東京 Region 的主控台建立了一個 IAM role，給 EC2 讀取 S3。之後公司在台北 Region 開了新的 EC2，要用同樣的權限。最簡單的做法是？

- A. 在台北 Region 重新建立一個同名的 role
- B. 直接把同一個 role 掛到台北的 EC2 上
- C. 用 AWS RAM 把 role 分享到台北 Region
- D. 在台北的 EC2 上設定存取金鑰

<details>
<summary>答案與解析</summary>

**答案：B**

IAM 是全球服務，role 不屬於任何 Region，同一個帳號裡的任何 Region 都能用。

- A：不需要，也無法在同一個帳號建立同名的 role
- C：RAM 用來跨帳號分享資源，不是跨 Region，而且 role 本來就不分 Region
- D：把長期金鑰放在機器上是要避免的做法，下一篇會談

</details>

Part 0 到這裡結束。物流平台的第一個 AWS 帳號什麼都放在一起，六個人共用幾把存取金鑰，部署腳本裡也有一把。下一篇：[身分與多帳號](/post/aws/iam-multi-account/)，從一把被推上 GitHub 的金鑰說起。

## 參考資料

- AWS Certification，[AWS Certified Solutions Architect – Associate (SAA-C03) Exam Guide](https://docs.aws.amazon.com/aws-certification/latest/solutions-architect-associate-03/solutions-architect-associate-03.html)
- AWS，[AWS Certified Solutions Architect – Associate](https://aws.amazon.com/certification/certified-solutions-architect-associate/)（考試時間、費用、語言、效期）
- AWS 文件：[AWS Regions](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html)、[AWS Availability Zones](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-availability-zones.html)、[Document history（台北 Region 上線）](https://docs.aws.amazon.com/global-infrastructure/latest/regions/doc-history.html)
- AWS Whitepaper，[AWS Fault Isolation Boundaries：Availability Zones](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/availability-zones.html)
- AWS，[Local Zones locations](https://aws.amazon.com/about-aws/global-infrastructure/localzones/locations/)
- AWS Architecture Blog，[What to consider when selecting a Region for your workloads](https://aws.amazon.com/blogs/architecture/what-to-consider-when-selecting-a-region-for-your-workloads/)
- AWS Well-Architected Framework，[Definitions](https://docs.aws.amazon.com/wellarchitected/latest/framework/definitions.html)
- AWS，[Shared Responsibility Model](https://aws.amazon.com/compliance/shared-responsibility-model/)
- Amazon CloudFront Developer Guide，[What is Amazon CloudFront?](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Introduction.html)
