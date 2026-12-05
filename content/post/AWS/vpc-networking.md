---
title: "VPC：子網路與路由、NAT 與 VPC endpoint、security group 與 NACL，以及 Peering、Transit Gateway 與 PrivateLink"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 2-1：從一張 NAT Gateway 帳單說起，整理子網路與路由、NAT 與 VPC endpoint、security group 與 NACL，以及連接多個 VPC 的三種方式"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon VPC", "NAT Gateway", "Transit Gateway"]
---

> **AWS SAA 系列** Part 2-1｜上一篇：[邊界防護與威脅偵測](/post/aws/edge-protection-threat-detection/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[Part 0](/post/aws/saa-exam-map/)（Region 與可用區）。這篇講 VPC 裡面的路怎麼鋪；DNS、CDN 與連回地端的專線在下一篇。

## 精華

1-2 那個模糊化簽收照片的批次，限流之後跑了一週，總算跑完。月底帳單出來，排第一名的不是運算，而是一個很少人注意的項目：NAT Gateway 的資料處理費。

```diagram
title: 一張 NAT Gateway 帳單
actors: T 批次工作 | N NAT Gateway | S S3 | F 財務 | O 架構師
T -> N: 讀寫幾億張照片 [danger]
  批次跑在私有子網路。私有子網路的路由表只有兩條：VPC 內部走 local，其他（0.0.0.0/0）全部走 NAT Gateway。S3 的公開端點也屬於「其他」。
N -> S: 經公開端點存取
  NAT Gateway 把每個封包轉到 S3 的公開端點，每處理 1 GB 都要收費。幾億張照片讀一次、寫一次，就是上百 TB 經過 NAT。
note N: 每 GB 都收處理費 [danger]
F -> O: NAT 費用是平常的幾十倍 [danger]
  財務拿著帳單來問：這個月到底多了什麼？
O -> N: 查路由表與 Flow Logs
  架構師翻 VPC Flow Logs 和路由表，又找到第二個問題：整個 VPC 只有一個 NAT Gateway，放在 AZ C。
note N: 只有一個，在 AZ C [danger]
  AZ A 與 AZ B 的工作都要跨 AZ 才出得去，多付一次跨 AZ 的傳輸費；AZ C 一出事，三個 AZ 的私有子網路全部連不出去。
note S: 加上 S3 gateway endpoint [ok]
  修正一：在 VPC 加一個 S3 的 gateway endpoint，私有子網路的路由表多一條「S3 的前綴清單 → endpoint」。gateway endpoint 不收費，到 S3 的流量也不再經過 NAT。
T -> S: 經 endpoint 直連 [ok]
note N: 每個 AZ 一個 NAT [ok]
  修正二：每個 AZ 各建一個 NAT Gateway，每個 AZ 的私有子網路指向同 AZ 的 NAT。一個 AZ 出事，只影響那個 AZ。
```

- **子網路是公開還是私有，看路由表**：有一條路由指向 Internet Gateway 才是公開子網路
- **私有子網路上網靠 NAT**：NAT Gateway 放在公開子網路，以 AZ 為單位，要高可用就每個 AZ 一個；依時數與處理的 GB 數計費
- **到 AWS 服務不必經過 NAT**：S3 與 DynamoDB 用免費的 gateway endpoint；其他服務用依時數與流量計費的 interface endpoint
- **Security group 有狀態、只能允許；NACL 無狀態、可以拒絕**：NACL 要記得開放回應用的臨時 port
- **連接 VPC 的三種方式**：兩個 VPC 用 Peering（不能遞移），很多 VPC 加地端用 Transit Gateway，只開放一個服務給別人用 PrivateLink
- **規劃 CIDR 時就要想到未來**：重疊的 CIDR 不能 Peering，也很難接上 Transit Gateway

## 重點

### VPC、子網路與路由表

- **VPC 的 IPv4 CIDR**：介於 /16（65,536 個位址）到 /28（16 個）。建立後不能改大小，但可以加次要 CIDR
- **子網路只在一個 AZ**：一個 AZ 可以有很多子網路，一個子網路不能跨 AZ
- **每個子網路保留 5 個位址**：網路位址、VPC router（+1）、DNS（+2）、保留（+3）、廣播位址（最後一個）。所以 /28 只剩 11 個可用，/24 剩 251 個
- **路由表**：每個 VPC 都有一條 local 路由，VPC 內部互通；其他目的地照最精確的前綴比對

子網路的類型由路由表決定，不是建立時選的：

| 類型 | 路由表 | 放什麼 |
|---|---|---|
| 公開子網路 | 有一條路由直接指向 Internet Gateway | ALB、NAT Gateway |
| 私有子網路 | 沒有直接指向 Internet Gateway 的路由；上網要經過 NAT | 應用程式、資料庫 |
| 只有 VPN 的子網路 | 經過 virtual private gateway 連到 Site-to-Site VPN，沒有 Internet Gateway | 只跟地端溝通的系統 |

### 連到網際網路

| 元件 | 方向 | 重點 |
|---|---|---|
| Internet Gateway | 雙向，IPv4 與 IPv6 | 水平擴展、高可用、不收費（資料傳輸另計）；執行個體還要有公開 IP |
| NAT Gateway（公開） | 只出不進，IPv4 | 放在公開子網路；5 Gbps 起、自動擴展到 100 Gbps；依時數與處理的 GB 數計費 |
| NAT Gateway（私有） | 只出不進 | 連到其他 VPC 或地端，不連網際網路 |
| NAT instance | 只出不進 | 自己管的 EC2，要關掉 source/destination check；AWS 建議改用 NAT Gateway |
| Egress-only Internet Gateway | 只出不進，IPv6 | IPv6 版的「NAT」；IPv4 仍然用 NAT Gateway |

**NAT Gateway 是 AZ 層級的資源**：它在所屬的 AZ 裡有備援，但 AZ 故障時就沒了。AWS 的建議是每個 AZ 一個，路由讓資源使用同 AZ 的 NAT。比較新的 **regional NAT gateway** 會依工作負載自動擴展到各個 AZ，不必自己建三個；不過私有 NAT 不支援這個模式。

另一個常被忽略的成本：**所有公開 IPv4 位址都要收費**，包括正在使用中的與 Elastic IP。能放在私有子網路的就不要給公開 IP。

### Security group 與 NACL

| | Security group | NACL |
|---|---|---|
| 套用在 | ENI（執行個體、ALB、RDS 等） | 子網路 |
| 狀態 | 有狀態：允許進來的連線，回應自動放行 | 無狀態：進與出各自要有規則 |
| 規則 | 只能允許 | 可以允許、可以拒絕 |
| 評估 | 所有規則一起看 | 從編號最小的開始，第一條符合的就決定 |
| 預設 | 新建立的：沒有入站規則、允許所有出站 | 預設 NACL：全部允許；自訂的 NACL：只有最後的 `*` 拒絕全部 |
| 來源 | 可以是 CIDR，也可以是另一個 security group | 只能是 CIDR |

兩個常考的細節：

- **NACL 要開臨時 port**：用戶端連線時會用一個臨時 port 接收回應。NACL 無狀態，所以伺服器的出站規則要允許回到 1024-65535（ELB 與 NAT Gateway 用這個範圍），否則回應出不去
- **Security group 參照 security group**：資料庫的 security group 允許「來自應用程式 security group」的 3306，比寫 IP 好維護，擴展出來的新執行個體自動符合

### VPC endpoint：不經網際網路連到 AWS 服務

| | Gateway endpoint | Interface endpoint |
|---|---|---|
| 支援 | S3、DynamoDB | 大部分 AWS 服務（S3 也有），以及 PrivateLink 的服務 |
| 原理 | 路由表加一條「服務的前綴清單 → endpoint」 | 在子網路建立 ENI，有私有 IP；用私有 DNS 解析服務的網域 |
| 費用 | 不收費 | 依每個 AZ 的時數與處理的 GB 數計費 |
| 從地端（VPN／Direct Connect）用 | 不行 | 可以 |
| 從其他 Region 的 VPC 用 | 不行（前綴清單只限本 Region） | 可以，透過 Peering 或 Transit Gateway |

S3 兩種可以並用：VPC 內的流量走免費的 gateway endpoint，地端的流量走 interface endpoint。

要讓 bucket **只能從 VPC 存取**，在 bucket policy 用 `aws:SourceVpce` 條件，拒絕不是從指定 endpoint 來的請求：

```json
{
  "Sid": "DenyOutsideVpcEndpoint",
  "Effect": "Deny",
  "Principal": "*",
  "Action": "s3:*",
  "Resource": [
    "arn:aws:s3:::example-delivery-photos",
    "arn:aws:s3:::example-delivery-photos/*"
  ],
  "Condition": { "StringNotEquals": { "aws:SourceVpce": "vpce-0example1234567890" } }
}
```

這種全面拒絕的 policy 也會擋住從主控台操作的管理員，實務上會再加例外條件。

### 連接多個 VPC

| | VPC Peering | Transit Gateway | PrivateLink |
|---|---|---|---|
| 形狀 | 兩個 VPC 點對點 | 一個 Region 內的中樞，VPC、VPN、Direct Connect 都接上來 | 提供者用 NLB 開放一個服務，使用者建 interface endpoint |
| 遞移 | 不能：A-B、B-C 不代表 A-C；也不能借對方的 IGW、NAT、VPN | 可以，用 Transit Gateway 的路由表控制誰能到誰 | 不適用：只能存取那一個服務，看不到提供者的其他資源 |
| CIDR 重疊 | 不行 | 不行（路由會衝突） | 可以 |
| 跨帳號、跨 Region | 都可以 | 跨帳號用 RAM 分享；跨 Region 用 Transit Gateway peering | 跨帳號可以 |
| 費用 | 同一個 AZ 內的傳輸免費；跨 AZ、跨 Region 計費 | 每個 attachment 依時數，加上處理的流量 | interface endpoint 的時數與流量 |
| 適合 | 少數幾個 VPC | 幾十個 VPC、多帳號、再加上地端 | SaaS 開放給很多客戶、不想打通整個網路 |

Peering 的連線數是 n(n-1)/2：10 個 VPC 全部互連要 45 條。超過幾個 VPC，就該用 Transit Gateway。

另一個方式是 1-1 提到的 **RAM 分享子網路**：網路由一個帳號管理，其他帳號直接把資源建在分享來的子網路裡，連 Peering 都不需要。

Transit Gateway 還有一個常見的用法是**集中檢查**：把 1-3 的 Network Firewall 放在一個專門的檢查 VPC，VPC 之間與對外的流量都先經過 Transit Gateway 繞到那裡，不必在每個 VPC 各部署一套防火牆。

### 觀察與疑難排解

- **VPC Flow Logs**：記錄進出 ENI 的 IP 流量資訊（來源、目的、port、允許或拒絕），送到 CloudWatch Logs、S3 或 Data Firehose。在流量路徑之外收集，不影響效能；不含封包內容
- **Reachability Analyzer**：分析設定，告訴你兩個資源之間通不通；不通時指出擋住的元件（security group、NACL、路由表等）
- **Session Manager**：不必開入站 port、不必維護 bastion host、不必管 SSH 金鑰，就能登入私有子網路的執行個體

執行個體連不上網際網路時，依序檢查：子網路的路由表有沒有到 IGW 或 NAT、執行個體有沒有公開 IP（公開子網路）、security group 的出站、NACL 的出站與臨時 port 的入站。

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 私有子網路的執行個體要下載更新，不能被外部連入 | NAT Gateway 放在公開子網路，私有子網路的 0.0.0.0/0 指向它 |
| 上一題再加上高可用 | 每個 AZ 一個 NAT Gateway，各自的路由表 |
| 私有子網路大量存取 S3，要省錢、不經網際網路 | S3 gateway endpoint |
| 地端經 Direct Connect 或 VPN 私密存取 S3 | S3 interface endpoint |
| 兩個 VPC 互通 | VPC Peering |
| 很多 VPC、多個帳號，再加上地端，要集中管理路由 | Transit Gateway |
| 把服務提供給很多客戶的 VPC，CIDR 可能重疊，不經網際網路 | PrivateLink（endpoint service 加 NLB） |
| 封鎖某個 IP 段 | NACL 的拒絕規則（security group 不能拒絕） |
| 只讓應用程式伺服器連資料庫 | 資料庫的 security group 參照應用程式的 security group |
| IPv6 只出不進 | Egress-only Internet Gateway |
| 登入私有執行個體，不開 port、不用 bastion | Systems Manager Session Manager |
| bucket 只能從 VPC 存取 | bucket policy 的 `aws:SourceVpce` 條件 |
| 分析被拒絕的連線 | VPC Flow Logs |

常見的陷阱：

- **把 NAT Gateway 放在私有子網路**：公開的 NAT Gateway 要放在公開子網路，自己才出得去
- **NACL 只開了服務的 port**：無狀態，回應走臨時 port，沒開就斷線
- **以為 Peering 可以遞移**：A-B、B-C 互連，A 還是到不了 C
- **以為地端能用 gateway endpoint**：只有 VPC 內的資源能用，地端要 interface endpoint
- **一個 NAT Gateway 撐全部 AZ**：便宜，但它所在的 AZ 一掛，所有私有子網路都斷網
- **把 interface endpoint 當成免費的**：每個 AZ 都依時數計費，服務一多就是固定支出

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 各帳號的 VPC CIDR 不重疊：prod `10.0.0.0/16`、staging `10.1.0.0/16`，之後的帳號往下排 | 之後要 Peering 或接 Transit Gateway、或連到收購來的倉儲業者的地端網路時，不用重新編址 | 要有一張全公司的 CIDR 分配表 |
| 三個 AZ，每個 AZ 三層子網路：公開（ALB、NAT）、應用程式、資料 | 每一層有自己的路由表與 security group；資料層沒有任何到網際網路的路由 | 子網路數量多，CIDR 要事先切好 |
| S3 與 DynamoDB 用 gateway endpoint | 免費，照片批次這類大量流量不再經過 NAT | 無 |
| 每個 AZ 一個 NAT Gateway | 一個 AZ 故障只影響那個 AZ，也省掉跨 AZ 的傳輸費 | NAT 的時數費用變成三倍；也評估過 regional NAT gateway，等它和 1-3 的 Network Firewall 路由一起驗證後再換 |
| ECR 與 CloudWatch Logs 用 interface endpoint；其他低流量的服務仍經過 NAT | 拉映像與送日誌是流量最大的兩個；interface endpoint 每個 AZ 都有時數費，不值得每個服務都開 | 兩套路徑，要記得新服務走哪一條 |
| Security group 一律參照 security group：ALB → 應用程式 → 資料庫 | 自動擴展的執行個體不用改規則 | 無 |
| NACL 保持預設，只在要緊急封鎖 IP 段時使用 | 無狀態的規則容易寫錯；平常的控制交給 security group | 無 |
| 不建 bastion host，用 Session Manager；登入紀錄送到 security 帳號 | 沒有開放的 SSH port，也沒有要輪替的金鑰 | 執行個體要有 SSM agent 與對應的 IAM role |
| Flow Logs 送到 security 帳號的 S3 | 這次就是靠 Flow Logs 找到跨 AZ 的流量 | 日誌的儲存費用 |
| prod 與 staging 不互通；Transit Gateway 等收購倉儲業者、要接地端時再建 | 現在只有兩個 VPC，而且不需要互通 | 無 |

## 練習題

### 1. 高可用的對外連線（領域 2）

一個應用程式部署在三個 AZ 的私有子網路，需要從網際網路下載套件更新，但不能接受從網際網路主動連入。要求高可用，維運負擔最小。應該怎麼做？

- A. 在一個公開子網路建一個 NAT Gateway，所有私有子網路的預設路由都指向它
- B. 在每個 AZ 的公開子網路各建一個 NAT Gateway，每個 AZ 的私有子網路路由指向同 AZ 的 NAT Gateway
- C. 在每個 AZ 建一台 NAT instance，用 Auto Scaling 維持數量
- D. 把 Internet Gateway 直接接到私有子網路

<details>
<summary>答案與解析</summary>

**答案：B**

NAT Gateway 是 AZ 層級的資源，每個 AZ 一個、路由指向同 AZ，才不會因為一個 AZ 故障而全部斷線。

- A：單一 NAT Gateway 所在的 AZ 故障時，所有私有子網路都斷網
- C：NAT instance 要自己管理、修補，維運負擔大
- D：Internet Gateway 接在 VPC 上，不接子網路；而且子網路有到 IGW 的路由就變成公開子網路，可以被連入

</details>

### 2. 降低 NAT 費用（領域 4）

一個資料處理工作在私有子網路，每天從 S3 讀寫數十 TB 的資料，流量都經過 NAT Gateway。公司要降低費用，資料不能經過網際網路。最省錢的做法是？

- A. 為 S3 建立 gateway endpoint，加到私有子網路的路由表
- B. 為 S3 建立 interface endpoint
- C. 開啟 S3 Transfer Acceleration
- D. 把工作移到公開子網路，直接透過 Internet Gateway 存取 S3

<details>
<summary>答案與解析</summary>

**答案：A**

S3 的 gateway endpoint 不收費，流量直接從 VPC 到 S3，不經過 NAT。

- B：interface endpoint 也能避開 NAT，但依時數與流量計費，比 gateway endpoint 貴
- C：Transfer Acceleration 加速長距離傳輸，還要另外付費
- D：會經過網際網路，違反要求，也要給執行個體公開 IP

</details>

### 3. NACL 擋住回應（領域 1）

一台 Web 伺服器在公開子網路，security group 允許 0.0.0.0/0 的 443 入站。子網路掛了一個自訂的 NACL：入站規則允許 0.0.0.0/0 的 443，出站規則只允許 443。使用者連不上網站。應該怎麼修正？

- A. 在 security group 加一條出站規則，允許 443
- B. 在 NACL 加一條出站規則，允許到 0.0.0.0/0 的 1024-65535
- C. 在 NACL 加一條入站規則，允許 1024-65535
- D. 把 security group 換成允許所有流量

<details>
<summary>答案與解析</summary>

**答案：B**

NACL 無狀態。使用者從臨時 port 連到 443，伺服器的回應要送回使用者的臨時 port，出站規則沒有允許，回應就被丟掉。

- A：security group 有狀態，允許的入站連線，回應自動放行，問題不在這裡
- C：入站的臨時 port 是伺服器主動對外連線時才需要
- D：問題在 NACL，改 security group 沒用

</details>

### 4. 多 VPC 與地端（領域 1）

公司有 20 個 VPC，分散在 6 個帳號，還有一條連回總部的 Site-to-Site VPN。所有 VPC 都要能和總部互通，部分 VPC 之間也要互通，網路團隊希望集中管理路由。應該用什麼？

- A. 在每兩個需要互通的 VPC 之間建立 VPC Peering，每個 VPC 各自建 VPN
- B. Transit Gateway，用 RAM 分享給其他帳號，VPC 與 VPN 都接上來，用 Transit Gateway 的路由表控制互通
- C. 每個 VPC 都建立 PrivateLink endpoint service
- D. 把所有 VPC 合併成一個

<details>
<summary>答案與解析</summary>

**答案：B**

Transit Gateway 是中樞，VPC 與 VPN 都接到它，支援遞移路由，用路由表決定哪些 VPC 能互通，也能透過 RAM 跨帳號分享。

- A：Peering 不能遞移，也不能借用對方的 VPN；20 個 VPC 的網狀連線難以管理
- C：PrivateLink 開放的是單一服務，不是網路互通
- D：不實際，也破壞帳號隔離

</details>

### 5. 提供服務給客戶（領域 1）

一家 SaaS 公司要讓上百個客戶從自己的 VPC 私密地呼叫它的 API。很多客戶的 CIDR 彼此重疊，也和 SaaS 公司的 VPC 重疊。流量不能經過網際網路，客戶也不能存取 SaaS 公司 VPC 裡的其他資源。應該怎麼做？

- A. 和每個客戶的 VPC 建立 VPC Peering
- B. 建立 Transit Gateway，讓所有客戶的 VPC 接上來
- C. 把 API 放在 NLB 後面，建立 PrivateLink endpoint service，讓客戶在自己的 VPC 建立 interface endpoint
- D. 把 API 放在公開的 ALB 後面，用 security group 只允許客戶的 IP

<details>
<summary>答案與解析</summary>

**答案：C**

PrivateLink 只開放一個服務，客戶透過自己 VPC 裡的 interface endpoint 存取；CIDR 重疊不影響，客戶也看不到提供者的其他資源。

- A、B：CIDR 重疊不能 Peering，Transit Gateway 的路由也會衝突；而且會打通整個網路
- D：經過網際網路，違反要求

</details>

### 6. 地端存取 S3（領域 1）

公司透過 Direct Connect 連到 AWS。地端的應用程式要私密地存取 S3，不能經過網際網路。應該怎麼做？

- A. 在 VPC 建立 S3 gateway endpoint，地端透過 Direct Connect 使用
- B. 在 VPC 建立 S3 interface endpoint，地端透過 Direct Connect 連到 endpoint 的私有 IP
- C. 在 VPC 建一台 proxy 伺服器，透過 NAT Gateway 存取 S3
- D. 開啟 S3 Transfer Acceleration

<details>
<summary>答案與解析</summary>

**答案：B**

Interface endpoint 在 VPC 裡有私有 IP，地端經過 Direct Connect 就能連到。

- A：gateway endpoint 是透過 VPC 的路由表運作，地端無法使用
- C：經過 NAT Gateway 就是走網際網路，還多了一台要維護的伺服器
- D：Transfer Acceleration 走網際網路與邊緣節點，不是私有連線

</details>

### 7. 封鎖惡意的 IP 段（領域 1）

安全團隊發現某個 IP 段持續掃描公開子網路裡的 Web 伺服器，要立刻封鎖這個 IP 段，其他流量照常。應該怎麼做？

- A. 在 Web 伺服器的 security group 加一條拒絕該 IP 段的規則
- B. 在子網路的 NACL 加一條編號比允許規則小的拒絕規則
- C. 把 Web 伺服器移到私有子網路
- D. 開啟 GuardDuty

<details>
<summary>答案與解析</summary>

**答案：B**

NACL 可以拒絕，從編號小的規則開始評估；拒絕規則的編號要比允許 HTTP/HTTPS 的規則小，才會先生效。

- A：security group 只能允許，不能拒絕
- C：使用者也連不到了
- D：GuardDuty 只偵測、不封鎖

</details>

### 8. 沒有網際網路的維運登入（領域 1，選兩個）

一批 EC2 在私有子網路，VPC 沒有 NAT Gateway 也沒有 Internet Gateway。維運人員要能登入這些執行個體，但安全政策禁止開放 SSH port 與使用 bastion host。應該做哪兩件事？（選兩個）

- A. 給執行個體掛上有 Systems Manager 權限的 IAM role（instance profile）
- B. 為 Systems Manager 建立 interface endpoint（例如 `ssm`、`ssmmessages`）
- C. 為 Systems Manager 建立 gateway endpoint
- D. 在 security group 開放來自維運人員 IP 的 22 port
- E. 給執行個體配置公開 IP

<details>
<summary>答案與解析</summary>

**答案：A、B**

Session Manager 不需要入站 port，但執行個體上的 SSM agent 要能連到 Systems Manager：要有 IAM 權限，也要有路可走。沒有 NAT 時，路就是 interface endpoint。

- C：gateway endpoint 只支援 S3 與 DynamoDB
- D：違反「不開放 SSH」的政策
- E：沒有 Internet Gateway，公開 IP 也沒用，而且違反私有子網路的設計

</details>

VPC 裡的路鋪好了，接下來是從外面怎麼找到這些服務：網域怎麼解析、全世界的使用者怎麼就近連線、收購來的倉儲業者的機房怎麼接進來。下一篇：[DNS、邊緣與混合連線](/post/aws/dns-edge-hybrid/)。

## 參考資料

- Amazon VPC User Guide：[VPC CIDR blocks](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-cidr-blocks.html)、[Subnet CIDR blocks](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html)、[Subnets for your VPC](https://docs.aws.amazon.com/vpc/latest/userguide/configure-subnets.html)、[Security groups](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html)、[Network ACLs](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html)、[Network ACL rules](https://docs.aws.amazon.com/vpc/latest/userguide/nacl-rules.html)、[NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html)、[NAT gateway basics](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html)、[Regional NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html)、[NAT instances](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_NAT_Instance.html)、[Internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html)、[Egress-only internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/egress-only-internet-gateway.html)、[IP addressing](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-ip-addressing.html)、[VPC Flow Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html)
- AWS PrivateLink Guide：[What is AWS PrivateLink?](https://docs.aws.amazon.com/vpc/latest/privatelink/what-is-privatelink.html)、[Gateway endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html)、[Share your services through AWS PrivateLink](https://docs.aws.amazon.com/vpc/latest/privatelink/privatelink-share-your-services.html)
- Amazon S3 User Guide，[AWS PrivateLink for Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/privatelink-interface-endpoints.html)
- Amazon VPC Peering Guide：[What is VPC peering?](https://docs.aws.amazon.com/vpc/latest/peering/what-is-vpc-peering.html)、[VPC peering basics](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html)
- Amazon VPC Transit Gateways：[What is a transit gateway?](https://docs.aws.amazon.com/vpc/latest/tgw/what-is-transit-gateway.html)、[How transit gateways work](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html)
- [What is Reachability Analyzer?](https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html)
- AWS Systems Manager User Guide，[Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html)
