---
title: "DNS、邊緣與混合連線：Route 53 路由政策、CloudFront 與 Global Accelerator，以及 Site-to-Site VPN 與 Direct Connect"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 2-2：從收購的倉儲業者連不上說起，整理 Route 53 alias 與路由政策、混合 DNS、CloudFront 與 Global Accelerator，以及 VPN 與 Direct Connect"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon Route 53", "Amazon CloudFront", "AWS Direct Connect"]
---

> **AWS SAA 系列** Part 2-2｜上一篇：[VPC](/post/aws/vpc-networking/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[2-1 VPC](/post/aws/vpc-networking/)（私有子網路、Transit Gateway）。DNS 與 CDN 的原理見 System Design 系列的 [一個請求的旅程](/post/systemdesign/request-lifecycle/)，這篇只講 AWS 上怎麼選。

## 精華

物流平台收購了一家傳統倉儲業者，在桃園有三座倉庫和一間自己的機房。倉儲管理系統（WMS）跑在機房裡，每一筆入庫、出庫都要同步到東京的物流平台。第一個月，兩邊用一條 Site-to-Site VPN 接起來。

```diagram
title: 收購來的倉庫連不上平台
actors: W 倉儲系統 | D 地端 DNS | R VPC Resolver | A 平台 API | O 網路工程師
W -> D: 查 api.internal 的位址
  平台的內部 API 只在私有託管區域 internal.example.com 有名字，這個區域只有關聯的 VPC 查得到。
D --> W: 查無此名 [danger]
note W: 改寫死 ALB 的 IP [danger]
  倉儲業者的工程師急著上線，把 ALB 當時的私有 IP 直接寫進設定檔。
W -> A: 經 VPN 同步出入庫
  VPN 跑在網際網路上，每條通道最多約 1.25 Gbps。雙 11 的出庫量讓通道塞滿，延遲忽高忽低。
note A: ALB 換了 IP [danger]
  幾週後 ALB 擴展，節點的 IP 換了。ALB 的 IP 本來就不固定，所以 AWS 只給它 DNS 名稱。
A --> W: 連線失敗，同步中斷 [danger]
  出庫紀錄停了六個小時才被發現，司機到倉庫取貨時，系統裡查不到要取的包裹。
O -> R: 建立 inbound endpoint [ok]
  修正一：在 VPC 建立 VPC Resolver 的 inbound endpoint，地端 DNS 把 internal.example.com 的查詢轉送過來。
D -> R: 轉送 internal 的查詢 [ok]
R --> D: 回傳目前的位址 [ok]
note O: 兩條專線加 VPN 備援 [ok]
  修正二：申請兩條在不同地點的 Direct Connect 作為主要連線，原本的 VPN 留著當備援。專線要幾週才能拉好，在那之前先把 VPN 改接到 Transit Gateway，用兩條通道分擔流量。
```

- **Alias 記錄是 AWS 的特產**：可以放在網域的頂點（`example.com`），指向 ALB、CloudFront、S3 網站等，查詢不收費；CNAME 不能放在頂點
- **路由政策解決不同的問題**：failover 做主備、latency 選最快的 Region、geolocation 依使用者的位置、weighted 分流、multivalue 回傳多個健康的位址
- **混合 DNS 用 VPC Resolver 的 endpoint**：inbound 讓地端查 AWS 的名字，outbound 加轉送規則讓 VPC 查地端的名字
- **CloudFront 是快取，Global Accelerator 是更好的路**：HTTP 內容用 CloudFront；TCP／UDP、要固定 IP、要秒級切換 Region 用 Global Accelerator
- **S3 的來源用 OAC 鎖住**：bucket 只讓 CloudFront 讀；要限制特定使用者，用 signed URL 或 signed cookie
- **VPN 快、便宜、走網際網路；Direct Connect 穩、慢、要等**：常見的組合是先用 VPN，再拉專線，VPN 留著當備援

## 重點

### Route 53：記錄與 alias

**Hosted zone** 分兩種：公開的回答網際網路上的查詢；私有的只回答關聯的 VPC 裡的查詢，VPC 要開啟 `enableDnsHostnames` 與 `enableDnsSupport`。

| | Alias | CNAME |
|---|---|---|
| 放在網域頂點（`example.com`） | 可以 | 不行 |
| 指向 | ALB／NLB／CLB、CloudFront、API Gateway、S3 網站端點、Global Accelerator、VPC interface endpoint、同一個 zone 的其他記錄等 | 任何網域名稱 |
| 查詢費用 | 指向 AWS 資源的查詢不收費 | 收費 |
| TTL | 不能設定，用目標的 TTL | 自己設定 |
| 健康檢查 | 可以「評估目標健康狀態」，不必另建健康檢查 | 要自己建 |

EC2 的公開 DNS 名稱不在 alias 的目標清單裡，要指向 EC2 就用 A 記錄加 Elastic IP，或放在 ALB 後面。

### Route 53：路由政策

| 政策 | 依據 | 典型用途 |
|---|---|---|
| Simple | 無 | 單一資源；可以回傳多個值，但沒有健康檢查 |
| Weighted | 權重比例；權重 0 就不分流量 | 藍綠部署、金絲雀發佈 |
| Latency | 使用者到各 Region 的延遲 | 多 Region，讓使用者連到最快的 |
| Failover | 主要的健康就回主要，不健康回次要 | 主備式災難復原 |
| Geolocation | 使用者所在的國家或洲 | 法規、語言、內容授權；沒有符合的位置時用預設記錄，沒設預設就回「無答案」 |
| Geoproximity | 使用者與資源的地理距離，加上偏移值（bias）擴大或縮小範圍 | 把某個 Region 負責的範圍調大或調小 |
| IP-based | 使用者的 IP 屬於哪個 CIDR | 依 ISP 或企業網段導流；不能用在私有 zone |
| Multivalue answer | 最多回傳 8 個健康的記錄 | 簡單的用戶端負載分散，不能取代負載平衡器 |

**健康檢查**有幾種：檢查端點（HTTP、HTTPS、TCP）、計算型（組合其他健康檢查）、依 CloudWatch 警報。Route 53 的健康檢查器在 VPC 之外，私有資源以前只能用 CloudWatch 警報間接判斷；現在也可以在 VPC 裡建立健康檢查來源，直接檢查私有端點。

### 混合 DNS：VPC Resolver

每個 VPC 內建一個 DNS 解析器（VPC 網段的 +2 位址），以前叫 Route 53 Resolver，現在改名為 **VPC Resolver**。它預設只服務 VPC 內部，要跟地端互相解析，就要建立 endpoint：

| | 方向 | 怎麼設定 |
|---|---|---|
| Inbound endpoint | 地端查 AWS 的名字（私有 zone） | 在 VPC 建 endpoint（各 AZ 一個 IP），地端 DNS 設條件式轉送到這些 IP |
| Outbound endpoint | VPC 查地端的名字 | 在 VPC 建 endpoint，加一條轉送規則：某個網域轉送到地端的 DNS |

兩者都需要 VPN 或 Direct Connect 把網路接通。

### CloudFront

- **Cache behavior**：依路徑設定不同的來源與快取規則，例如 `/static/*` 從 S3、長時間快取；`/api/*` 到 ALB、不快取。沒有使用 cache policy 時，預設 TTL 是 24 小時
- **Origin Access Control（OAC）**：讓 S3 bucket 只接受來自 CloudFront 的請求。取代舊的 OAI，支援 SSE-KMS 加密的物件、所有 Region（包括 2022 年底之後開的 opt-in Region）、`PUT` 與 `DELETE`
- **私有內容**：

| | Signed URL | Signed cookie |
|---|---|---|
| 適合 | 單一檔案，例如一個下載連結；或用戶端不支援 cookie | 一組檔案，例如一部 HLS 影片的所有片段；不想改原本的 URL |

- **Origin failover**：origin group 有主要與次要來源；主要來源回傳指定的錯誤碼（如 500、502、503、504）時改打次要來源。只對 `GET`、`HEAD`、`OPTIONS` 生效
- **VPC origin**：CloudFront 直接連到私有子網路裡的 ALB、NLB 或 EC2，來源不必有公開 IP
- **地理限制**、**價格等級**（只用較便宜地區的邊緣節點），以及 2025 年推出、沒有超量費用的**固定月費方案**

**邊緣運算**：

| | CloudFront Functions | Lambda@Edge |
|---|---|---|
| 語言 | JavaScript | Node.js、Python |
| 觸發點 | viewer request／response | viewer 與 origin 的 request／response |
| 執行時間 | 不到 1 毫秒 | 最長 30 秒 |
| 網路、請求 body | 幾乎不行 | 可以 |
| 適合 | 改 header、重新導向、簡單的 URL 改寫、驗證 token | 呼叫外部服務、依內容產生回應、圖片處理 |

### Global Accelerator

給你**兩個固定的 anycast IPv4 位址**，從 AWS 的邊緣網路廣播；使用者連到最近的邊緣節點，之後走 AWS 的骨幹網路到最近的健康端點（ALB、NLB、EC2、Elastic IP）。

| | CloudFront | Global Accelerator |
|---|---|---|
| 做什麼 | 快取內容，在邊緣回應 | 不快取，只把連線帶到 AWS 骨幹網路 |
| 協定 | HTTP／HTTPS（含 WebSocket） | TCP、UDP |
| IP | 會變，用 DNS 名稱 | 兩個固定 IP，可以給客戶加白名單 |
| 跨 Region 切換 | 靠 origin failover 或 Route 53 | 內建健康檢查，不受 DNS 快取影響 |
| 典型用途 | 網站、API、影片 | 遊戲、IoT、VoIP、需要固定 IP 的 API |

### 連回地端：VPN 與 Direct Connect

| | Site-to-Site VPN | Direct Connect |
|---|---|---|
| 路徑 | 網際網路上的 IPsec 通道 | 實體專線，經過 Direct Connect 地點進入 AWS |
| 建置時間 | 幾分鐘到幾小時 | 通常要幾週，要和電信業者或合作夥伴拉線 |
| 頻寬 | 每條通道最多 1.25 Gbps（接 Transit Gateway 可用 5 Gbps 的大頻寬通道，或用 ECMP 合併多條） | 專用連線 1、10、100、400 Gbps；合作夥伴的託管連線 50 Mbps 到 25 Gbps |
| 延遲 | 隨網際網路變動 | 穩定 |
| 加密 | IPsec 加密 | 預設不加密；用 MACsec，或在專線上再跑 VPN |
| 備援 | 每條 VPN 連線內建兩條通道 | 要自己買多條；AWS 的建議模型：兩個地點各兩條連線可達 99.99% SLA |
| AWS 端 | virtual private gateway 或 Transit Gateway | private VIF 接 virtual private gateway 或 Direct Connect gateway；transit VIF 接 Transit Gateway |

- **Direct Connect gateway**：一條專線連到多個 Region、多個帳號的 VPC
- **Accelerated VPN**：VPN 先進最近的 AWS 邊緣節點，再走骨幹網路，減少網際網路的不穩定
- **Client VPN**：個別使用者（筆電）連進 VPC，不是站對站

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 網域頂點 `example.com` 指向 ALB 或 CloudFront | Route 53 alias 記錄 |
| 主要 Region 故障時自動切換到備援 Region | Failover 路由加健康檢查（alias 用評估目標健康狀態） |
| 全球使用者連到延遲最低的 Region | Latency 路由 |
| 某國的使用者只能看到該國的內容 | Geolocation 路由（記得預設記錄） |
| 把 10% 流量導到新版本 | Weighted 路由 |
| 地端要解析 VPC 裡的私有網域 | VPC Resolver inbound endpoint |
| VPC 要解析地端的網域 | VPC Resolver outbound endpoint 加轉送規則 |
| S3 的內容只能透過 CloudFront 存取 | OAC 加 bucket policy |
| 只有付費會員能看影片（很多個片段檔） | Signed cookie |
| 全球的 UDP 遊戲、要固定 IP、快速切換 Region | Global Accelerator |
| 地端到 AWS 要穩定的大頻寬、低延遲 | Direct Connect |
| 要馬上連通、成本低 | Site-to-Site VPN |
| Direct Connect 的備援，成本最低 | Site-to-Site VPN |
| Direct Connect 上的流量要加密 | MACsec，或在 Direct Connect 上跑 VPN |
| 一條專線連到多個 Region 的 VPC | Direct Connect gateway |

常見的陷阱：

- **在網域頂點用 CNAME**：DNS 不允許，用 alias
- **用 geolocation 回答「延遲最低」**：地理上最近不等於延遲最低，要用 latency 路由
- **以為 multivalue 能取代負載平衡器**：它只回傳多個 IP，由用戶端選
- **以為 Direct Connect 會加密**：預設不加密
- **以為 Direct Connect 一天就能好**：要幾週；急著上線的題目答案是先用 VPN
- **以為 CloudFront 能加速 UDP**：只支援 HTTP 系列，UDP 用 Global Accelerator
- **把 OAC 和 signed URL 搞混**：OAC 限制「誰能讀 bucket」（只有 CloudFront），signed URL 限制「哪個使用者能透過 CloudFront 讀」

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 內部服務都放在私有 zone `internal.example.com`，任何設定都不寫 IP | ALB 等託管服務的 IP 會變，DNS 名稱才是穩定的介面 | 地端要能解析這個 zone |
| VPC Resolver 的 inbound endpoint（兩個 AZ）給地端查平台；outbound endpoint 加轉送規則給平台查倉儲系統的網域 | 兩邊各自保留原本的 DNS，只轉送對方的網域 | endpoint 依時數計費 |
| 2-1 延後的 Transit Gateway 現在建立：prod VPC 與倉儲業者的 VPN 都接上 | 之後要接更多倉庫、更多 VPC 時不用重拉 | attachment 依時數與流量計費 |
| 兩條 1 Gbps 的 Direct Connect，在兩個不同的地點；Site-to-Site VPN 保留當備援 | 出入庫同步要穩定的延遲；一個地點整個故障也不會斷線 | 專線的月費；第一條拉好前要等幾週 |
| 專線上不另外加密，依賴應用程式本身的 TLS | 所有同步都是 HTTPS，再加一層 VPN 會受限於 VPN 的頻寬 | 專線上的非 TLS 流量是明文，要禁止 |
| `example.com` 與 `www` 用 alias 指向 CloudFront | 頂點可以用 alias，查詢不收費 | 無 |
| CloudFront：`/static/*` 從 S3（OAC），`/api/*` 到 ALB 不快取，查件頁掛 1-3 的 WAF | 靜態檔案由邊緣回應，API 也走 AWS 的骨幹網路 | 快取規則要跟著路徑維護 |
| 收件人查看簽收照片用有效期 10 分鐘的 signed URL | 照片 bucket 不公開，每張照片的連結只給對應的收件人 | 簽章用的金鑰要輪替 |
| 不用 Global Accelerator、不用 latency 路由 | 只有東京一個 Region，流量都是 HTTP；多 Region 等 7-2 的災難復原再談 | 無 |

## 練習題

### 1. 網域頂點（領域 1）

公司的網站 `example.com`（沒有 `www`）要指向一個 ALB。DNS 由 Route 53 管理。應該建立哪種記錄？

- A. CNAME 記錄，值是 ALB 的 DNS 名稱
- B. A 記錄，值是 ALB 目前的 IP
- C. Alias 記錄（類型 A），目標是 ALB
- D. MX 記錄，值是 ALB 的 DNS 名稱

<details>
<summary>答案與解析</summary>

**答案：C**

Alias 記錄可以放在網域頂點，指向 ALB 時 Route 53 自動回傳目前的 IP，查詢也不收費。

- A：DNS 規範不允許在網域頂點放 CNAME
- B：ALB 的 IP 會變，寫死的位址遲早失效
- D：MX 是郵件伺服器的記錄

</details>

### 2. 主備切換（領域 2）

一個應用程式在東京 Region 運作，新加坡 Region 有一套待命的環境。東京的 ALB 不健康時，使用者要自動被導到新加坡。應該怎麼設定 Route 53？

- A. Weighted 路由，東京 50、新加坡 50
- B. Failover 路由：東京為主要、新加坡為次要，alias 記錄開啟評估目標健康狀態
- C. Latency 路由
- D. Multivalue answer 路由，兩個 ALB 都列出

<details>
<summary>答案與解析</summary>

**答案：B**

Failover 路由專門做主備：主要記錄健康時只回主要，不健康時回次要。指向 ALB 的 alias 記錄可以直接評估目標的健康狀態。

- A：平常就有一半的使用者連到新加坡，不是主備
- C：Latency 會讓一部分使用者平常就連到新加坡，不是主備
- D：Multivalue 會同時回傳兩邊的位址，使用者平常就可能連到新加坡

</details>

### 3. 依國家提供內容（領域 1）

一家影音公司的授權規定：德國使用者只能連到法蘭克福的站台，其他國家的使用者連到東京的站台。應該用哪個路由政策？

- A. Latency 路由
- B. Geolocation 路由：德國指向法蘭克福，預設記錄指向東京
- C. Geoproximity 路由
- D. Weighted 路由

<details>
<summary>答案與解析</summary>

**答案：B**

Geolocation 依使用者的位置決定答案，適合授權與法規；設定預設記錄，其他國家才會有答案。

- A：延遲最低不保證德國使用者一定到法蘭克福，也不保證其他國家的人不會到法蘭克福
- C：Geoproximity 依距離與偏移值，邊界附近的國家會被分到哪邊不明確，不適合法規需求
- D：權重與使用者的位置無關

</details>

### 4. S3 只能透過 CloudFront 存取（領域 1）

網站的圖片放在 S3，前面有 CloudFront。安全團隊發現有人繞過 CloudFront 直接讀 S3 的物件。bucket 的物件用 SSE-KMS 加密。應該怎麼做？

- A. 把 bucket 設成公開，靠 CloudFront 的快取減少直接讀取
- B. 建立 Origin Access Control，設定到 CloudFront 的來源；bucket policy 只允許這個 distribution，並在 KMS key policy 允許 CloudFront 使用
- C. 建立 Origin Access Identity
- D. 在 S3 開啟 Transfer Acceleration

<details>
<summary>答案與解析</summary>

**答案：B**

OAC 讓 bucket 只接受來自指定 CloudFront distribution 的請求，而且支援 SSE-KMS；使用 KMS 時，key policy 也要允許 CloudFront 解密。

- A：公開 bucket 正好讓人繞過 CloudFront
- C：OAI 是舊的做法，不支援 SSE-KMS（要額外的變通）
- D：Transfer Acceleration 加速上傳，與存取控制無關

</details>

### 5. 遊戲與固定 IP（領域 3）

一款多人連線遊戲使用 UDP，伺服器在東京與法蘭克福的 NLB 後面。很多企業客戶的防火牆只允許白名單上的 IP，而且一個 Region 故障時要在幾秒內切換。應該用什麼？

- A. CloudFront
- B. Route 53 latency 路由
- C. Global Accelerator，兩個 Region 的 NLB 都設為端點
- D. 給每個 NLB 一個 Elastic IP，讓客戶全部加入白名單

<details>
<summary>答案與解析</summary>

**答案：C**

Global Accelerator 提供兩個固定的 anycast IP，支援 UDP，內建健康檢查，切換不受 DNS 快取影響。

- A：CloudFront 只處理 HTTP 系列的協定
- B：DNS 切換受到用戶端與解析器的快取影響，做不到幾秒；也沒有固定 IP
- D：IP 隨 Region 增加而變多，切換還是要靠 DNS

</details>

### 6. 地端解析私有網域（領域 1）

公司透過 Direct Connect 連到 AWS。VPC 裡的服務都註冊在 Route 53 的私有 hosted zone `corp.internal`。地端的伺服器要能解析這些名字，地端也要保留自己的 DNS 伺服器。應該怎麼做？

- A. 把 `corp.internal` 改成公開的 hosted zone
- B. 在 VPC 建立 VPC Resolver 的 inbound endpoint，地端 DNS 把 `corp.internal` 的查詢轉送到 endpoint 的 IP
- C. 在 VPC 建立 outbound endpoint
- D. 在地端的 hosts 檔加上每個服務的 IP

<details>
<summary>答案與解析</summary>

**答案：B**

Inbound endpoint 讓 VPC 外部（地端）的 DNS 查詢進到 VPC 的解析器，就能查到私有 zone。

- A：內部名稱會暴露在網際網路上
- C：outbound 方向相反，是讓 VPC 查地端的名字
- D：IP 會變，而且每台伺服器都要維護

</details>

### 7. 影片的會員限制（領域 1）

一個線上課程平台用 CloudFront 提供 HLS 影片，每部影片由數百個片段檔組成。只有付費會員能觀看，平台不想改動網站上既有的影片 URL。應該用什麼？

- A. 對每個片段檔產生 signed URL
- B. Signed cookie
- C. 把 S3 bucket 設為私有，不做其他設定
- D. CloudFront 的地理限制

<details>
<summary>答案與解析</summary>

**答案：B**

Signed cookie 一次授權一組檔案，而且不必改變 URL，正好適合 HLS 這種由很多片段組成的影片。

- A：要對數百個片段各簽一個 URL，播放器也要改用這些 URL
- C：只阻止了所有人直接讀 S3，沒有區分會員
- D：地理限制依國家，不依會員身分

</details>

### 8. 先連通，再穩定（領域 2，選兩個）

一家公司要把總部的資料中心接到 AWS：一週內就要連通；長期需要穩定的頻寬與延遲；主要連線故障時要有備援，成本要低。應該做哪兩件事？（選兩個）

- A. 先建立 Site-to-Site VPN，之後保留作為備援
- B. 申請 Direct Connect 作為長期的主要連線
- C. 在同一個 Direct Connect 地點申請兩條專線，取代 VPN
- D. 為每位員工設定 Client VPN
- E. 用 VPC Peering 連到總部

<details>
<summary>答案與解析</summary>

**答案：A、B**

VPN 幾小時就能建好，滿足一週內連通；Direct Connect 提供長期的穩定頻寬；專線拉好後 VPN 保留當備援，成本比第二組專線低。

- C：兩條專線比 VPN 貴；而且在同一個地點，地點故障時一起斷，不符合「備援、成本低」
- D：Client VPN 是個人連線，不是資料中心對 AWS
- E：VPC Peering 只能連 VPC，不能連地端

</details>

網路的部分到此告一段落。接下來是跑在這些子網路裡的運算：EC2 怎麼買最省、Auto Scaling 怎麼擴、負載平衡器怎麼選。下一篇：[EC2、Auto Scaling 與負載平衡](/post/aws/ec2-autoscaling-elb/)。

## 參考資料

- Amazon Route 53 Developer Guide：[Choosing a routing policy](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy.html)、[Choosing between alias and non-alias records](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resource-record-sets-choosing-alias-non-alias.html)、[Types of health checks](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/health-checks-types.html)、[Active-active and active-passive failover](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover-types.html)、[Working with private hosted zones](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zones-private.html)、[What is Route 53 VPC Resolver?](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resolver.html)
- Amazon CloudFront Developer Guide：[Restrict access to an Amazon S3 origin](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html)、[Decide to use signed URLs or signed cookies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-choosing-signed-urls-cookies.html)、[Optimize high availability with origin failover](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/high_availability_origin_failover.html)、[Differences between CloudFront Functions and Lambda@Edge](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-functions-choosing.html)、[Restrict access with VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html)、[Manage how long content stays in the cache](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html)、[Flat-rate pricing plans](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
- AWS Global Accelerator Developer Guide：[What is AWS Global Accelerator?](https://docs.aws.amazon.com/global-accelerator/latest/dg/what-is-global-accelerator.html)、[How AWS Global Accelerator works](https://docs.aws.amazon.com/global-accelerator/latest/dg/introduction-how-it-works.html)
- AWS Site-to-Site VPN User Guide：[What is AWS Site-to-Site VPN?](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPC_VPN.html)、[Site-to-Site VPN quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html)
- AWS Direct Connect User Guide：[What is Direct Connect?](https://docs.aws.amazon.com/directconnect/latest/UserGuide/Welcome.html)、[Dedicated connections](https://docs.aws.amazon.com/directconnect/latest/UserGuide/dedicated_connection.html)、[Hosted connections](https://docs.aws.amazon.com/directconnect/latest/UserGuide/hosted_connection.html)、[Resiliency Toolkit](https://docs.aws.amazon.com/directconnect/latest/UserGuide/resiliency_toolkit.html)
