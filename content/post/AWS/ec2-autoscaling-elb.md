---
title: "EC2、Auto Scaling 與負載平衡：購買方式、placement group、擴展政策與健康檢查，以及 ALB、NLB 與 GWLB"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 3-1：從雙 11 零點擴展失敗說起，整理 EC2 的購買方式與 placement group、Auto Scaling 的擴展政策與健康檢查，以及 ALB、NLB、GWLB 怎麼選"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon EC2", "EC2 Auto Scaling", "Elastic Load Balancing"]
---

> **AWS SAA 系列** Part 3-1｜上一篇：[DNS、邊緣與混合連線](/post/aws/dns-edge-hybrid/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[2-1 VPC](/post/aws/vpc-networking/)（子網路、security group）。負載平衡與自動擴展的原理見 System Design 系列的 [負載平衡](/post/systemdesign/load-balancing/)，這篇只講 AWS 上怎麼選。

## 精華

物流平台大部分的服務跑在容器裡（下一篇），只有一個例外：派車與路線規劃服務。它開機時要把全台灣的路網載入記憶體，吃大量 CPU 與記憶體，所以直接跑在 EC2 上，用一個 Auto Scaling group 管理，前面是 ALB。雙 11 零點，商家一起送出取件需求。

```diagram
title: 雙 11 零點，擴展出來的機器一直被砍掉
actors: U 商家 | L ALB | G Auto Scaling | N 新執行個體 | O 值班工程師
U -> L: 零點湧入的派車請求 [danger]
note L: 既有執行個體 CPU 95% [danger]
G -> N: 依 CPU 目標追蹤擴展
  擴展政策是 target tracking：平均 CPU 維持在 50%。CPU 一衝高，Auto Scaling group 立刻多開十台。
note N: 載入路網要 8 分鐘
  新的執行個體開機、啟動 JVM、把幾 GB 的路網載入記憶體，要 8 分鐘才能回應請求。
L -> N: 健康檢查失敗 [danger]
  ALB 的健康檢查打 /health，載入完成前一律失敗。Auto Scaling group 設定了使用 ELB 健康檢查，寬限期是 3 分鐘。
G -> N: 判定不健康，終止 [danger]
  寬限期一過，Auto Scaling group 把還在載入的執行個體判定為不健康，終止後再開一台新的，新的又在 3 分鐘後被砍。容量一直沒有增加。
U -> L: 逾時重試，流量更大 [danger]
O -> G: 寬限期改成 10 分鐘 [ok]
  當晚的止血：寬限期改成比啟動時間長。新的執行個體撐過載入，二十分鐘後 CPU 回到正常。
O -> G: 排程擴展加暖池 [ok]
  之後的修正：已知的高峰（每天早上、每個購物節零點）前一小時用排程擴展預先開好容量；再加一個暖池，放已經初始化好、處於停止狀態的執行個體，擴展時一分鐘就能上線。
note N: 一分鐘就緒 [ok]
```

- **EC2 的購買方式依「穩定度」選**：長期穩定的基礎量用 Savings Plans，能被中斷的用 Spot，短期與突發用 On-Demand；授權綁實體核心才用 Dedicated Hosts
- **AWS 建議 Savings Plans 優先於 Reserved Instances**：Compute Savings Plans 不限家族、Region，也涵蓋 Fargate 與 Lambda
- **Target tracking 是預設的擴展政策**；可預期的高峰用排程或預測擴展，啟動慢的服務加暖池
- **健康檢查的寬限期要長於啟動時間**，否則 Auto Scaling 會砍掉還沒準備好的執行個體
- **ALB 看 HTTP，NLB 看 TCP／UDP，GWLB 串接防火牆設備**：要固定 IP 選 NLB，要依路徑、主機名稱路由選 ALB
- **Cross-zone 的預設不同**：ALB 一律開啟；NLB 與 GWLB 預設關閉

## 重點

### EC2 的購買方式

| 方式 | 承諾 | 折扣 | 適合 |
|---|---|---|---|
| On-Demand | 無 | 無 | 短期、突發、無法預測的工作負載 |
| Compute Savings Plans | 1 或 3 年，每小時花費多少錢 | 最多 66% | 穩定的基礎量；不限家族、大小、Region、作業系統，也涵蓋 Fargate 與 Lambda |
| EC2 Instance Savings Plans | 1 或 3 年，某 Region 的某個家族 | 最多 72% | 確定長期使用同一個家族 |
| Reserved Instances | 1 或 3 年；Standard 或 Convertible | Standard 最高 | 舊的方式；AWS 建議改用 Savings Plans |
| Spot | 無 | 最大（最多約 90%） | 能被中斷的工作：批次、CI、無狀態的服務 |
| Dedicated Instances | 無 | 無 | 合規要求硬體不與其他客戶共用 |
| Dedicated Hosts | 可隨需或預留 | 預留最多 70% | 授權綁實體 socket 或核心（BYOL）、要控制執行個體放在哪台主機 |
| On-Demand Capacity Reservations | 不需要承諾期 | 無（可搭配 Savings Plans 或 regional RI） | 確保某個 AZ 一定有容量，例如災難復原、活動期間 |

幾個細節：

- **Reserved Instances 的範圍**：regional RI 不保留容量，只給折扣；zonal RI 在指定的 AZ 保留容量
- **Spot 的中斷**：EC2 要收回容量時，提前兩分鐘發出中斷通知；在那之前可能先發出 rebalance 建議。中斷時可以終止、停止或休眠。Savings Plans 不涵蓋 Spot
- **Spot 的配置策略**：用多種執行個體類型、多個 AZ，配置策略選 price-capacity-optimized（AWS 建議），兼顧價格與被中斷的機率
- **Capacity Blocks for ML**：預約一段時間的 GPU 叢集，給機器學習訓練用

### 執行個體類型與 placement group

家族的字母大致代表用途：M（通用）、T（可突發，CPU 用量平時低）、C（運算）、R 與 X（記憶體）、I 與 D（本機儲存）、P、G、Inf、Trn（加速器）。名稱裡的 `g` 代表 AWS 的 Graviton（ARM），通常比同級的 x86 便宜。

| Placement group | 放法 | 適合 |
|---|---|---|
| Cluster | 同一個 AZ 裡靠得很近 | HPC、節點之間要低延遲高頻寬；代價是一起受 AZ 故障影響 |
| Partition | 分成多個分區，每個分區在不同的機架；每個 AZ 最多 7 個分區 | HDFS、Cassandra、Kafka 這類自己會複製資料的大型系統 |
| Spread | 每台執行個體在不同的硬體上；每個 AZ 最多 7 台 | 少數關鍵的執行個體，不能一起故障 |

另外兩個常見的考點：

- **IMDSv2**：執行個體中繼資料服務的第二版，用 session token 存取，可以設定成只接受 IMDSv2，降低 SSRF 偷取 role 憑證的風險
- **休眠（hibernate）**：把記憶體內容存到加密的 EBS 根磁碟區，下次啟動直接恢復，適合啟動很慢、要預熱記憶體的應用程式

### Auto Scaling group

- **Launch template**：定義 AMI、執行個體類型、security group、IAM role 等。舊的 launch configuration 已經不支援新的執行個體類型，2024 年 10 月之後建立的帳號完全不能再建立
- **容量**：最小、期望、最大；跨多個 AZ，會自動在 AZ 之間平衡
- **混合執行個體**：一個 group 可以混用 On-Demand 與 Spot、多種執行個體類型

**擴展政策**：

| 政策 | 怎麼運作 | 何時用 |
|---|---|---|
| Target tracking | 維持某個指標在目標值，例如平均 CPU 50%、每個目標的請求數 | 預設選擇，AWS 強烈建議 |
| Step | 依 CloudWatch 警報超過的幅度，分段加減 | 要依超標程度做不同反應 |
| Simple | 警報觸發就加減固定數量，之後等待冷卻時間（預設 300 秒） | 舊的方式 |
| Scheduled | 在指定時間調整容量 | 可預期的高峰，例如每天上班時間、購物節 |
| Predictive | 分析歷史資料找出每天或每週的模式，提前擴展 | 有規律的週期性負載 |

**健康檢查與生命週期**：

- **健康檢查**：預設用 EC2 的狀態檢查；可以加上 ELB 的健康檢查，應用程式掛了也能被替換
- **寬限期**：新執行個體在寬限期內不會因健康檢查失敗被替換，要設得比應用程式的啟動時間長
- **Instance warmup**：新執行個體在暖機期間不計入指標，避免 target tracking 過度擴展
- **Lifecycle hook**：在啟動或終止的過程中暫停（預設最多一小時），讓你執行自訂動作，例如終止前把日誌送出
- **Warm pool**：一批已經初始化好的執行個體，可以處於停止或執行中的狀態，擴展時比從頭開機快
- **Instance refresh**：用新的 launch template 逐批替換執行個體，例如換 AMI

### Elastic Load Balancing

| | ALB | NLB | GWLB | CLB |
|---|---|---|---|---|
| 層級 | L7（HTTP、HTTPS、gRPC） | L4（TCP、UDP、TLS、QUIC） | L3（IP 封包） | 上一代 |
| 路由 | 依主機名稱、路徑、header、方法、查詢字串、來源 IP | 依連線 | 把流量送到防火牆等設備，再送回來 | 基本 |
| 目標 | 執行個體、IP、Lambda | 執行個體、IP、ALB | 設備（執行個體、IP） | 執行個體 |
| 固定 IP | 沒有，用 DNS 名稱 | 每個 AZ 一個，可以指定 Elastic IP | | 沒有 |
| Cross-zone | 一律開啟（可在 target group 關閉） | 預設關閉 | 預設關閉 | |
| 其他 | 整合 WAF；可以用 Cognito 或 OIDC 驗證使用者（HTTPS listener） | 極低延遲；保留用戶端 IP | 用 GENEVE（port 6081）；跨 VPC 用 GWLB endpoint | AWS 建議遷移 |

常見的細節：

- **Deregistration delay**：目標被移除時，等進行中的請求完成，預設 300 秒（範圍 0 到 3600）
- **Sticky session**：ALB 用 cookie 讓同一個使用者連到同一個目標，有依時間與依應用程式 cookie 兩種
- **NLB 後面接 ALB**：同時要固定 IP 與 L7 路由時，把 ALB 註冊成 NLB 的目標
- **X-Forwarded-For**：ALB 會把用戶端的 IP 放在這個 header，後端看到的來源 IP 是 ALB

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 24 小時穩定運作 3 年，之後可能換執行個體家族或改用 Fargate | Compute Savings Plans |
| 可以中斷、時間彈性的批次工作，成本最低 | Spot，用多種執行個體類型 |
| 軟體授權綁實體核心或 socket | Dedicated Hosts |
| 硬體不能和其他客戶共用，但不需要控制主機 | Dedicated Instances |
| 確保某個 AZ 在特定期間一定有容量，不想長期承諾 | On-Demand Capacity Reservations |
| 節點之間要最低延遲 | Cluster placement group |
| 幾台關鍵執行個體不能同時故障 | Spread placement group |
| 每天早上 9 點固定的高峰 | 排程擴展（或預測擴展） |
| 新執行個體在啟動中就被終止 | 延長健康檢查的寬限期 |
| 終止前要把日誌送出、或啟動時要先註冊到外部系統 | Lifecycle hook |
| 依 URL 路徑或主機名稱送到不同的服務 | ALB 的 listener rule |
| 要固定 IP、TCP／UDP、極低延遲 | NLB |
| 要固定 IP 又要依路徑路由 | NLB 後面接 ALB（或 Global Accelerator） |
| 部署第三方防火牆設備檢查流量 | GWLB |
| 讓使用者登入後才能存取應用程式，不改程式 | ALB 的驗證動作（Cognito 或 OIDC） |

常見的陷阱：

- **以為 Reserved Instances 一定會保留容量**：只有 zonal RI 會
- **選 Spot 跑不能中斷的資料庫**：Spot 隨時可能被收回
- **以為 Savings Plans 也打折 Spot**：不涵蓋
- **把 cluster placement group 當成高可用**：它在單一 AZ，是為了效能
- **用 simple scaling 回答「最少設定、自動維持在目標值」**：那是 target tracking
- **以為 ALB 有固定 IP**：沒有，固定 IP 要 NLB 或 Global Accelerator
- **NLB 的 cross-zone 預設開啟**：預設關閉，各 AZ 的目標數量不一致時會不平均

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 路線規劃服務的寬限期 10 分鐘，大於最長的啟動時間 | 不再砍掉還在載入的執行個體 | 真的壞掉的新執行個體要更久才被替換 |
| Target tracking 用「每個目標的請求數」，不用 CPU | 路網載入時 CPU 也很高，CPU 不代表負載 | 要先量出每台能承受的請求數 |
| 已知的高峰前一小時用排程擴展；平常加上預測擴展 | 尖峰來之前容量已經在線上 | 預測錯誤時多付一點錢 |
| 暖池放已初始化、停止狀態的執行個體 | 擴展從 8 分鐘縮短到約 1 分鐘 | 停止狀態的執行個體仍要付 EBS 的費用 |
| 基礎量買 Compute Savings Plans | 3-2 會把部分服務搬到 Fargate，Compute Savings Plans 也涵蓋 | 1 年承諾；用量估錯就浪費 |
| 每晚的全台路線重算用 Spot，混用 5 種執行個體類型、price-capacity-optimized | 工作可以分批重跑，被中斷只損失一批 | 程式要能處理兩分鐘的中斷通知並存檔 |
| ALB 依路徑分流：`/dispatch/*` 到路線規劃，其他到容器服務 | 一個 ALB 服務多個後端 | listener rule 的數量有上限，要管理優先順序 |
| 合作的大型電商要白名單 IP：在 ALB 前面加 NLB，配置 Elastic IP | 對方的防火牆只認固定 IP | 多一層負載平衡器的費用 |
| 執行個體只接受 IMDSv2 | 降低 SSRF 偷取 role 憑證的風險 | 舊的 SDK 要升級 |
| 收購來的倉儲業者有一套授權綁實體核心的 WMS，若搬上 AWS 只能用 Dedicated Hosts | 授權條款要求看得到 socket 與核心數 | 留到 7-2 遷移時評估 |

## 練習題

### 1. 長期穩定的運算（領域 4）

一家公司的服務 24 小時穩定運作，預計至少再跑 3 年。目前在 EC2 的 M 家族，明年可能改用 Graviton 的執行個體，部分服務也計畫搬到 Fargate。哪個購買方式最省錢，又保有彈性？

- A. 3 年期的 Standard Reserved Instances
- B. 3 年期的 Compute Savings Plans
- C. 3 年期的 EC2 Instance Savings Plans
- D. Spot

<details>
<summary>答案與解析</summary>

**答案：B**

Compute Savings Plans 不限執行個體家族、大小、Region，也涵蓋 Fargate 與 Lambda，換家族或搬到 Fargate 都繼續享有折扣。

- A：Standard RI 綁定執行個體屬性，換家族就失去折扣
- C：EC2 Instance Savings Plans 綁定家族，也不涵蓋 Fargate
- D：Spot 會被中斷，不適合 24 小時的服務

</details>

### 2. 能中斷的批次（領域 4）

一個影像處理工作每天要處理數十萬張圖片，可以分批、可以重跑，完成時間沒有嚴格要求。要讓成本最低，應該怎麼做？

- A. On-Demand 執行個體
- B. Spot，使用多種執行個體類型與多個 AZ，配置策略選 price-capacity-optimized
- C. Dedicated Hosts
- D. 1 年期的 Reserved Instances

<details>
<summary>答案與解析</summary>

**答案：B**

可中斷、可重跑的工作適合 Spot；分散在多種類型與 AZ，搭配 price-capacity-optimized，降低被中斷的機率。

- A：沒有折扣
- C：最貴的選項之一，用於授權或合規
- D：每天只跑一段時間的工作，長期承諾會浪費

</details>

### 3. 綁核心的授權（領域 4）

公司要把一套商業資料庫搬到 EC2。它的授權依實體 socket 與核心數計算，公司想沿用既有的授權。應該用哪種方式？

- A. Dedicated Instances
- B. Dedicated Hosts
- C. On-Demand 的共用租用執行個體
- D. Spot

<details>
<summary>答案與解析</summary>

**答案：B**

Dedicated Hosts 讓你看得到實體主機的 socket 與核心數，並控制執行個體放在哪台主機，支援這類 BYOL 授權。

- A：Dedicated Instances 的硬體專屬於你，但看不到 socket 與核心，也不能控制放置
- C、D：共用的硬體，無法滿足依實體核心計算的授權

</details>

### 4. HPC 的網路延遲（領域 3）

一個流體力學模擬在數十台 EC2 上平行運算，節點之間不停交換資料，網路延遲是瓶頸。應該怎麼做？

- A. 把執行個體放在 spread placement group
- B. 把執行個體放在同一個 AZ 的 cluster placement group，使用支援高網路頻寬的執行個體類型
- C. 把執行個體分散到三個 AZ
- D. 使用 partition placement group

<details>
<summary>答案與解析</summary>

**答案：B**

Cluster placement group 把執行個體放在同一個 AZ 裡靠近的位置，提供最低的延遲與最高的頻寬。

- A：spread 把每台放在不同硬體，延遲反而高，而且每個 AZ 最多 7 台
- C：跨 AZ 的延遲比同一個 AZ 高
- D：partition 是為了隔離硬體故障，不是為了延遲

</details>

### 5. 擴展出來就被終止（領域 2）

一個 Auto Scaling group 使用 ELB 健康檢查。應用程式啟動要 7 分鐘。擴展時，新的執行個體在幾分鐘後就被終止並替換，容量始終增加不了。最可能的修正是？

- A. 把健康檢查改成只用 EC2 狀態檢查
- B. 把健康檢查的寬限期設成比 7 分鐘長
- C. 把擴展政策從 target tracking 改成 simple scaling
- D. 把最大容量調高

<details>
<summary>答案與解析</summary>

**答案：B**

寬限期內，健康檢查失敗不會讓執行個體被替換；寬限期要長於應用程式的啟動時間。

- A：可以讓執行個體不被終止，但之後應用程式真的掛掉時也不會被替換
- C：擴展政策與執行個體被判定不健康無關
- D：容量上限不是問題，問題是新的執行個體活不下來

</details>

### 6. 可預期的高峰（領域 2）

一個內部系統每個工作日早上 8 點 50 分到 9 點 10 分有固定的登入高峰，target tracking 反應不夠快，使用者抱怨前幾分鐘很慢。用最少的設定解決，應該怎麼做？

- A. 在 8 點 30 分用排程擴展調高期望容量
- B. 改用 step scaling
- C. 把冷卻時間縮短
- D. 把最小容量永遠設成高峰時的數量

<details>
<summary>答案與解析</summary>

**答案：A**

可預期的高峰用排程擴展，在高峰前把容量準備好；預測擴展也能處理這種規律，但排程最直接。

- B：還是等指標超標才反應，一樣慢
- C：冷卻時間影響的是兩次 simple scaling 之間的等待，不能讓第一次擴展更早
- D：可以解決，但其他時間都在浪費錢

</details>

### 7. 固定 IP 加上路徑路由（領域 1）

一個 Web 應用程式在 ALB 後面，依路徑把請求送到不同的服務。一個大客戶的防火牆只允許白名單上的固定 IP。在不改變路徑路由的前提下，應該怎麼做？

- A. 給 ALB 配置 Elastic IP
- B. 建立 NLB 並配置 Elastic IP，把 ALB 註冊成 NLB 的目標
- C. 把 ALB 換成 Classic Load Balancer
- D. 建立 Gateway Load Balancer

<details>
<summary>答案與解析</summary>

**答案：B**

NLB 每個 AZ 有固定 IP，可以指定 Elastic IP；把 ALB 註冊成 NLB 的目標，就同時有固定 IP 與 ALB 的路徑路由。Global Accelerator 也是一種做法。

- A：ALB 不能配置 Elastic IP
- C：CLB 是上一代，也沒有固定 IP
- D：GWLB 用來串接防火牆設備，不是對外提供服務

</details>

### 8. 路由與登入（領域 1，選兩個）

一個應用程式要讓 `/orders/*` 與 `/reports/*` 分別送到兩組不同的 EC2，而且使用者必須先透過公司的 OIDC 身分提供者登入才能存取，開發團隊不想在應用程式裡實作登入。應該做哪兩件事？（選兩個）

- A. 使用 ALB，用 path-pattern 條件的 listener rule 送到兩個 target group
- B. 在 ALB 的 HTTPS listener 加上 authenticate-oidc 動作
- C. 使用 NLB，依 port 區分兩組 EC2
- D. 在 security group 只允許公司的 IP
- E. 使用 Gateway Load Balancer

<details>
<summary>答案與解析</summary>

**答案：A、B**

ALB 的 listener rule 依路徑路由；ALB 的驗證動作在 HTTPS listener 上把使用者導到 OIDC 身分提供者登入，應用程式不必實作。

- C：NLB 看不到 HTTP 路徑，也沒有使用者驗證
- D：限制 IP 不等於使用者登入
- E：GWLB 用於串接網路設備

</details>

路線規劃服務的問題解決了，但其他服務呢？它們跑在容器裡，有些只是偶爾被觸發的小工作，不需要一直開著機器。下一篇：[容器與無伺服器](/post/aws/containers-serverless/)。

## 參考資料

- Amazon EC2 User Guide：[Instance purchasing options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-purchasing-options.html)、[Reserved Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-reserved-instances.html)、[Spot Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-spot-instances.html)、[Spot Instance interruptions](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-interruptions.html)、[Allocation strategies for Spot Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-fleet-allocation-strategy.html)、[Dedicated Hosts](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/dedicated-hosts-overview.html)、[Dedicated Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/dedicated-instance.html)、[On-Demand Capacity Reservations](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-capacity-reservations.html)、[Placement strategies](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/placement-strategies.html)、[Configure the instance metadata options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html)、[Hibernate your Amazon EC2 instance](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Hibernate.html)
- Savings Plans User Guide：[What are Savings Plans?](https://docs.aws.amazon.com/savingsplans/latest/userguide/what-is-savings-plans.html)、[Savings Plans types](https://docs.aws.amazon.com/savingsplans/latest/userguide/plan-types.html)
- Amazon EC2 Auto Scaling User Guide：[Target tracking scaling policies](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html)、[Step and simple scaling policies](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-simple-step.html)、[Scheduled scaling](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-scheduled-scaling.html)、[Predictive scaling](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-predictive-scaling.html)、[Health checks](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-health-checks.html)、[Scaling cooldowns](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-scaling-cooldowns.html)、[Lifecycle hooks](https://docs.aws.amazon.com/autoscaling/ec2/userguide/lifecycle-hooks.html)、[Warm pools](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-warm-pools.html)、[Instance refresh](https://docs.aws.amazon.com/autoscaling/ec2/userguide/asg-instance-refresh.html)、[Launch configurations](https://docs.aws.amazon.com/autoscaling/ec2/userguide/launch-configurations.html)
- Elastic Load Balancing：[How Elastic Load Balancing works](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html)、[What is Elastic Load Balancing?](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/what-is-load-balancing.html)、[ALB rule condition types](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/rule-condition-types.html)、[ALB target groups](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html)、[Authenticate users using an ALB](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html)、[What is a Network Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/introduction.html)、[What is a Gateway Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/gateway/introduction.html)
