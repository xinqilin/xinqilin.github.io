---
title: "邊界防護與威脅偵測：Shield、WAF、Firewall Manager 與 Network Firewall，以及 GuardDuty、Inspector、Macie 與 Security Hub"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 1-3：從雙 11 前的查件爬蟲說起，整理 Shield 與 WAF 怎麼擋攻擊、Network Firewall 管什麼，以及 GuardDuty、Inspector、Macie 各偵測什麼"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "AWS WAF", "AWS Shield", "Amazon GuardDuty"]
---

> **AWS SAA 系列** Part 1-3｜上一篇：[加密與機密](/post/aws/kms-encryption-secrets/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[1-1 身分與多帳號](/post/aws/iam-multi-account/)（Organizations 與 security 帳號）。限流與機器人防護的原理見 System Design 系列的 [Rate Limiting](/post/systemdesign/rate-limiting/) 與 [濫用防護](/post/systemdesign/abuse-prevention/)，這篇只講 AWS 上用哪個服務。

## 精華

物流平台的查件頁是公開的：輸入追蹤碼，就看得到配送進度，以及遮罩過的收件人姓名與縣市區。雙 11 前一週的凌晨，查件 API 的請求量從平常的每秒幾百次跳到幾萬次。

```diagram
title: 雙 11 前的查件爬蟲
actors: B 爬蟲群 | C CloudFront | W WAF | A 查件 API | O 值班工程師
B -> C: 連號猜追蹤碼 [danger]
  追蹤碼是連號的。對方從某個號碼開始一路往下猜，每個請求都是完整、合法的 HTTPS 請求。
note C: Shield Standard 只擋 L3/L4
  Shield Standard 自動保護每個 AWS 帳號，但它擋的是網路層與傳輸層的洪水。這是應用層的請求，一個一個看都很正常。
C -> W: 檢查請求
W --> C: 看起來正常，放行
  CloudFront 上早就掛了 WAF，只開了 AWS 的核心規則群組，擋 SQL injection、XSS 這類明顯的惡意輸入。猜追蹤碼的請求不帶任何惡意輸入。
C -> A: 查件結果不能快取，轉送到來源
A --> B: 遮罩後的姓名與地址 [danger]
  一筆遮罩過的資料無害；幾百萬筆連起來，就是一份「誰、住在哪一區、最近買了東西」的名單。
note A: CPU 滿載，正常查件逾時 [danger]
O -> W: 每個 IP 限速
  值班工程師加了 rate-based rule：同一個 IP 5 分鐘內超過 300 次就封鎖。第一波流量在幾分鐘內掉下來。
B -> C: 換成上萬個住宅 IP [danger]
  半小時後流量又回來了。對方改用上萬個住宅代理 IP，每個 IP 都查得很慢，誰都沒超過門檻。
O -> W: Bot Control 與 CAPTCHA [ok]
  第二招是 Bot Control 的託管規則，加上對查件路徑可疑的請求要求 CAPTCHA。真人多點一次，腳本卡住。
W --> C: 要求驗證 [ok]
C --> B: 回傳 CAPTCHA 頁面 [ok]
note A: 詳細資料要手機末三碼 [ok]
  根本的修正在應用程式：新的追蹤碼改成隨機產生，看收件人資料要輸入手機末三碼。WAF 擋的是量，猜得到的資料本身才是漏洞。
```

- **Shield 擋 DDoS 的量**：Standard 免費、自動，擋 L3/L4；Advanced 付費，多了應用層緩解、SRT、成本保護
- **WAF 擋 HTTP 請求的內容與頻率**：掛在 CloudFront、ALB、API Gateway REST API 等，用規則決定放行、封鎖、計數或要求驗證
- **Firewall Manager 管多帳號的規則**：在 Organizations 裡統一套用 WAF、Shield Advanced、security group、Network Firewall 的政策，新帳號自動套用
- **Network Firewall 管 VPC 進出的流量**：有狀態、可依網域過濾、可當 IPS，要放在獨立的子網路並改路由
- **偵測類服務各看一件事**：GuardDuty 看帳號與網路的異常行為，Inspector 看軟體漏洞，Macie 看 S3 裡的敏感資料，Detective 協助調查，Security Hub 把發現集中起來
- **WAF 擋的是量，不是設計上的漏洞**：可列舉的 ID、回傳太多資料，要在應用程式修

## 重點

### Shield：DDoS 防護

| | Shield Standard | Shield Advanced |
|---|---|---|
| 費用 | 不另收費 | 訂閱制，有固定月費；一個組織一份訂閱，記在 payer 帳號 |
| 啟用 | 所有 AWS 客戶自動啟用 | 要訂閱，並指定要保護的資源 |
| 防護層級 | 常見的網路層與傳輸層（L3/L4）攻擊，例如 SYN flood、反射攻擊 | 更大、更複雜的攻擊；搭配 WAF web ACL 可自動做應用層（L7）緩解 |
| 保護的資源 | 所有 AWS 客戶自動享有；CloudFront、Route 53、Global Accelerator 上的防護最完整 | CloudFront、Route 53 hosted zone、Global Accelerator、ELB、Elastic IP（EC2，或透過 EIP 的 NLB） |
| 專家支援 | 無 | Shield Response Team（SRT）協助分析與緩解 |
| 成本保護 | 無 | 受保護資源因攻擊而擴展的費用，可以申請抵免 |
| 健康狀態偵測 | 無 | 關聯 Route 53 health check，用應用程式的健康狀態判斷是否受攻擊 |
| WAF 費用 | 另計 | 受保護資源的標準 WAF 費用包含在訂閱內（Bot Control、CAPTCHA 等另計） |

一個重點：DDoS 防護的第一步不是訂閱 Shield Advanced，而是**讓流量先打到邊緣**。CloudFront、Route 53、Global Accelerator 都在 AWS 的全球邊緣網路上，攻擊在離來源很遠的地方就被吸收；後端再用 Auto Scaling 吸收剩下的尖峰。

### WAF：HTTP 層的規則

WAF 的設定單位是 **web ACL**：一組依優先順序評估的規則，加上沒有規則符合時的預設動作。

**能掛在哪裡**：CloudFront、ALB、API Gateway 的 REST API、AppSync GraphQL API、Cognito user pool、App Runner、Verified Access、Amplify 等。**不能掛在 NLB**，也不支援 API Gateway 的 HTTP API。給 CloudFront 用的 web ACL 必須建在美東（`us-east-1`），和 1-2 的 ACM 憑證一樣。

**規則的動作**：

| 動作 | 效果 |
|---|---|
| Allow | 放行，停止評估 |
| Block | 封鎖，預設回 403 |
| Count | 只計數，繼續評估；新規則先用 Count 觀察誤擋 |
| CAPTCHA | 要求使用者解謎題（另收費） |
| Challenge | 在背景驗證是不是瀏覽器，使用者看不到（另收費） |

**常用的規則**：

- **託管規則群組**：AWS 維護的規則，例如核心規則集（OWASP 常見攻擊）、已知的惡意輸入、SQL 資料庫、IP 信譽清單、匿名 IP（VPN、Tor、代理）。Bot Control、帳號接管防護（ATP）、帳號註冊詐欺防護（ACFP）另收費
- **Rate-based rule**：在 1、2、5 或 10 分鐘的視窗內（預設 5 分鐘），超過門檻（最低 10）就套用動作。預設依來源 IP 計算，也可以依 header 裡的 IP（`X-Forwarded-For`）、ASN，或自訂的組合（URI 路徑、header、cookie、查詢參數等）
- **Geo match**：依國家或地區比對。CloudFront 本身也有地理限制，但只能整個 distribution 一起擋；要只擋某個路徑，用 WAF 的 geo match 加上路徑條件
- **IP set**：自訂的 IP 清單，放行或封鎖

每條規則消耗 web ACL 容量單位（WCU），一個 web ACL 最多 5,000 WCU，超過 1,500 WCU 的部分另收費。

### Firewall Manager：多帳號的統一政策

1-1 把物流平台拆成五個帳號之後，每個帳號都有自己的 ALB 與 CloudFront。要確保每一個都掛上同一套 WAF 規則，靠人工一定會漏。

Firewall Manager 讓一個管理員帳號在整個 Organizations 套用政策：

- **前提**：加入 Organizations、指定 Firewall Manager 管理員帳號、每個帳號開啟 AWS Config
- **能管的政策**：WAF、Shield Advanced、security group 與 NACL、Network Firewall、Route 53 Resolver DNS Firewall，以及第三方防火牆
- **自動套用**：新加入組織的帳號、新建立的資源，自動套上政策

### Network Firewall：VPC 的網路防火牆

Security group 與 NACL（2-1 詳談）只看 IP、port、協定。要依網域過濾出站流量、或做入侵偵測與防禦（IDS/IPS），就是 Network Firewall：

- 有狀態的託管防火牆，規則相容於開源的 Suricata
- 可以依網域過濾，例如出站只允許 AWS 服務與付款閘道的網域
- 部署方式：在每個 AZ 建一個專用的防火牆子網路放端點，修改 VPC 的路由表，讓流量先經過防火牆
- 多個 VPC 可以用 Transit Gateway 把流量集中到一個檢查用的 VPC（2-1 詳談）

| | 位置 | 看什麼 | 典型用途 |
|---|---|---|---|
| Security group | ENI（執行個體） | IP、port；有狀態，只能允許 | 每個服務的存取控制 |
| NACL | 子網路 | IP、port；無狀態，可允許可拒絕 | 封鎖特定 IP 段 |
| WAF | CloudFront、ALB、API Gateway 等 | HTTP 請求的內容與頻率 | SQL injection、爬蟲、限速 |
| Network Firewall | VPC 的路由路徑 | 封包內容、網域、IPS 簽章 | 出站網域過濾、入侵防禦 |
| Shield | 邊緣與受保護的資源 | 流量的模式與量 | DDoS |

### 偵測類服務

| 服務 | 看什麼 | 要自己準備什麼 | 典型的發現 |
|---|---|---|---|
| GuardDuty | CloudTrail 管理事件、VPC Flow Logs、DNS 查詢紀錄；可加開 S3、EKS、執行期監控、惡意軟體掃描、RDS、Lambda 等保護 | 不用：開啟就自動分析，不必自己開 Flow Logs | 執行個體連到挖礦池、從不尋常的地點使用憑證、大量列出 S3 |
| Inspector | EC2、ECR 的容器映像、Lambda 函式 | 開啟後自動找出資源並持續掃描 | 套件的 CVE、對網際網路開放的 port |
| Macie | S3 裡的物件 | 開啟自動探索，或建立掃描工作 | bucket 裡有身分證號、信用卡號、地址 |
| Detective | CloudTrail、VPC Flow Logs、GuardDuty 的發現，建成行為圖 | 開啟即可，可查約一年的歷史 | 協助調查：這個憑證之前還做了什麼 |
| Security Hub | 集中上面各服務與合作夥伴的發現；依 FSBP、CIS、PCI DSS 等標準檢查設定 | 合規檢查需要 AWS Config | 一個畫面看所有帳號的安全狀態 |

幾個細節：

- **GuardDuty 的發現會送到 EventBridge**，可以接 Lambda 自動處理，例如隔離執行個體、停用存取金鑰
- **多帳號時指定委派管理員**：GuardDuty、Inspector、Macie、Security Hub 都可以把組織的管理交給一個帳號，物流平台用 1-1 建立的 security 帳號
- **Security Hub 在 2025 年分成兩個**：原本依標準檢查設定的那個改名為 Security Hub CSPM；新的 Security Hub 把 GuardDuty、Inspector、CSPM 的發現關聯起來，排出風險的優先順序。考題的 Security Hub 指的都是「集中檢視、合規檢查」
- **AWS Artifact** 不偵測任何東西：它是下載 AWS 自己的合規報告（SOC、PCI 等）給稽核人員的地方

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| SQL injection、XSS 等 Web 攻擊 | WAF（託管規則群組），掛在 CloudFront、ALB 或 API Gateway |
| 同一個 IP 短時間大量請求、暴力破解登入 | WAF rate-based rule |
| 封鎖特定國家（整個網站） | CloudFront 地理限制或 WAF geo match；只擋某些路徑用 WAF |
| 大型 DDoS、要 24 小時專家支援與費用保護 | Shield Advanced |
| 基本的 DDoS 防護、不想多花錢 | Shield Standard（已自動啟用），加上 CloudFront 與 Route 53 |
| NLB 或 EC2 上的非 HTTP 服務要防 DDoS | Shield Advanced 保護 Elastic IP（WAF 不支援 NLB） |
| 組織裡所有帳號、包括新帳號，都要套用同一套 WAF 規則 | Firewall Manager |
| 依網域過濾 VPC 的出站流量、入侵防禦 | Network Firewall |
| 偵測帳號被入侵、執行個體連到惡意 IP，不想管理代理程式或日誌 | GuardDuty |
| 掃描 EC2、容器映像、Lambda 的軟體漏洞 | Inspector |
| 找出 S3 裡的個資 | Macie |
| 調查安全事件的根本原因 | Detective |
| 集中檢視多帳號的安全發現、依 CIS 標準檢查 | Security Hub |
| 發現威脅後自動處理 | GuardDuty → EventBridge → Lambda |
| 只讓 CloudFront 存取 ALB | ALB 的 security group 只允許 CloudFront 的託管前綴清單，再驗證 CloudFront 加上的自訂 header |

常見的陷阱：

- **以為 Shield Standard 會擋應用層攻擊**：它擋 L3/L4；L7 要 WAF
- **把 WAF 掛在 NLB**：不支援；NLB 後面的服務防 DDoS 用 Shield Advanced
- **把 CloudFront 的 web ACL 建在其他 Region**：CloudFront 只能用 `us-east-1`（Global）的 web ACL
- **用 security group 擋特定 IP**：security group 只能允許、不能拒絕，封鎖用 NACL 或 WAF
- **混淆 GuardDuty 與 Inspector**：GuardDuty 看行為（有人正在做壞事），Inspector 看弱點（可能被做壞事）
- **以為 Macie 掃描資料庫**：它看的是 S3
- **以為 GuardDuty 要先開 VPC Flow Logs**：不用，它自己取得

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 查件 API 的 web ACL：核心規則、IP 信譽與匿名 IP 清單、每個 IP 5 分鐘 300 次的 rate-based rule、查件路徑開 Bot Control 與 CAPTCHA | 擋掉大部分的爬蟲與明顯的攻擊 | Bot Control 與 CAPTCHA 另收費；少數真人要多點一次驗證 |
| 新規則先用 Count 跑一週再改成 Block | 避免誤擋司機 App 與合作夥伴的系統 | 新規則生效慢一週 |
| 新的追蹤碼改成隨機產生，詳細資料要手機末三碼 | 讓資料不可列舉，這才是根本的修正 | 舊的連號追蹤碼要等配送完成自然淘汰；客服要改流程 |
| ALB 只接受 CloudFront 的流量（託管前綴清單加自訂 header） | 攻擊者繞過 CloudFront 直打 ALB，WAF 與 Shield 的邊緣防護就沒用了 | 自訂 header 的值要定期更換 |
| 不訂閱 Shield Advanced，三個月後重新評估 | 目前的攻擊都是 L7，WAF 夠用；Shield Advanced 的月費對現在的規模偏高 | 遇到大型 DDoS 時沒有 SRT 與成本保護 |
| 用 Firewall Manager 在所有帳號套用基準 web ACL | 新帳號、新的 ALB 自動有保護 | 每個帳號都要開 AWS Config |
| 所有帳號開 GuardDuty、Inspector、Macie，委派給 security 帳號；Security Hub 集中檢視 | 調查這次事件時才開 GuardDuty，當天就發現 sandbox 帳號有一台舊 AMI 的 EC2 在查詢挖礦池的網域；Inspector 早就會標出它的 CVE 與開放的 port。Macie 則找到 staging 有一個除錯 log bucket 存著從正式環境複製的完整收件人電話 | 每個服務都依用量計費；發現要有人每天看 |
| GuardDuty 的高嚴重性發現經 EventBridge 觸發 Lambda：把執行個體換到隔離用的 security group，並通知值班 | 半夜也能先止血 | 自動隔離可能誤殺，只對高嚴重性的類型開啟 |
| 正式環境的 VPC 出站經過 Network Firewall，只允許 AWS 服務、付款閘道與簡訊服務的網域 | 執行個體被入侵也連不到挖礦池或攻擊者的伺服器 | 每個 AZ 一個防火牆端點的費用；新增外部服務要先改允許清單 |

## 練習題

### 1. 暴力破解登入（領域 1）

一個網站的登入 API 在 ALB 後面。監控顯示少數 IP 每分鐘嘗試上千次登入。公司要自動封鎖這些 IP，維運負擔最小。應該怎麼做？

- A. 在 ALB 的 security group 加上拒絕這些 IP 的規則
- B. 在 ALB 掛上 WAF web ACL，加一條針對登入路徑、依來源 IP 的 rate-based rule
- C. 訂閱 Shield Advanced
- D. 開啟 GuardDuty

<details>
<summary>答案與解析</summary>

**答案：B**

Rate-based rule 會自動計算每個 IP 在時間視窗內的請求數，超過門檻就封鎖，IP 換了也不用手動維護清單；可以用 scope-down 條件只算登入路徑。

- A：security group 只能允許、不能拒絕；而且要手動維護 IP
- C：Shield Advanced 處理 DDoS，這種小量的暴力破解不是它的目標
- D：GuardDuty 偵測帳號與網路的異常行為，不會封鎖 HTTP 請求

</details>

### 2. 只擋特定路徑的國家（領域 1）

網站透過 CloudFront 提供服務。法務要求：後台管理路徑 `/admin/*` 只能從台灣存取，其他頁面全世界都要能看。應該怎麼做？

- A. 開啟 CloudFront 的地理限制，只允許台灣
- B. 在 CloudFront 的 web ACL 加一條規則：路徑符合 `/admin/` 且來源國家不是台灣時封鎖
- C. 在來源 ALB 的 security group 只允許台灣的 IP
- D. 用 Route 53 的地理位置路由，把非台灣的使用者導到錯誤頁

<details>
<summary>答案與解析</summary>

**答案：B**

WAF 的 geo match 可以和路徑條件組合，只對 `/admin/*` 生效。

- A：CloudFront 的地理限制套用在整個 distribution，其他頁面也會被擋
- C：來源看到的是 CloudFront 的 IP，不是使用者的 IP；security group 也沒有依國家的規則
- D：DNS 路由不是存取控制，使用者可以換 DNS 解析器或直接連線

</details>

### 3. 大型 DDoS 與費用（領域 1）

一家線上遊戲公司的登入服務用 Route 53、CloudFront 與 ALB。去年遭受大型 DDoS 時，Auto Scaling 擴展產生大量費用，而且團隊不知道怎麼應對。公司要求：攻擊期間能找 AWS 的專家協助，攻擊造成的擴展費用能獲得補償。應該選哪個？

- A. Shield Standard
- B. Shield Advanced
- C. WAF 搭配 rate-based rule
- D. GuardDuty 搭配 EventBridge

<details>
<summary>答案與解析</summary>

**答案：B**

Shield Advanced 提供 Shield Response Team 的協助，以及成本保護：受保護資源因 DDoS 擴展的費用可以申請抵免。

- A：Standard 已經自動啟用，但沒有專家支援與成本保護
- C：WAF 可以擋部分 L7 攻擊，但沒有專家團隊與費用補償
- D：GuardDuty 是威脅偵測，不處理 DDoS

</details>

### 4. 組織層級的 WAF（領域 1）

公司用 Organizations 管理 40 個帳號，每個月都有新帳號加入。安全團隊要求：所有帳號裡的每一個 ALB 與 CloudFront，包括之後新建立的，都必須掛上同一套 WAF 規則。哪個做法最適合？

- A. 在每個帳號用 CloudFormation StackSets 部署 web ACL
- B. 用 Firewall Manager 建立 WAF 政策，套用到整個組織
- C. 用 SCP 禁止建立沒有 web ACL 的 ALB
- D. 每週用 AWS Config 規則檢查，再手動補上

<details>
<summary>答案與解析</summary>

**答案：B**

Firewall Manager 在整個組織套用 WAF 政策，新帳號與新資源自動套上，不必逐一處理。前提是 Organizations 與每個帳號的 AWS Config。

- A：StackSets 能部署 web ACL，但不會自動把新建立的 ALB 關聯上去
- C：SCP 的條件無法判斷 ALB 有沒有掛 web ACL
- D：只能事後發現，還要手動修，維運負擔大

</details>

### 5. 偵測與弱點（領域 1，選兩個）

公司在 EC2 與 ECR 上執行服務。安全團隊有兩個需求：一、偵測帳號裡的可疑行為，例如執行個體與已知的惡意 IP 通訊、憑證在不尋常的地點被使用；二、持續掃描 EC2 與容器映像的軟體漏洞。應該開啟哪兩個服務？（選兩個）

- A. Amazon GuardDuty
- B. Amazon Inspector
- C. Amazon Macie
- D. Amazon Detective
- E. AWS Shield Advanced

<details>
<summary>答案與解析</summary>

**答案：A、B**

GuardDuty 分析 CloudTrail、VPC Flow Logs 與 DNS 紀錄找出異常行為；Inspector 持續掃描 EC2、ECR 映像與 Lambda 的軟體漏洞。

- C：Macie 找 S3 裡的敏感資料
- D：Detective 用在發現之後的調查，不負責偵測
- E：Shield Advanced 是 DDoS 防護

</details>

### 6. S3 裡的個資（領域 1）

稽核發現公司有數百個 S3 bucket，沒人知道哪些存放了客戶的身分證號與信用卡號。公司要自動找出含有敏感資料的 bucket，並持續監控。應該用哪個服務？

- A. Amazon Inspector
- B. Amazon Macie
- C. AWS Config
- D. Amazon Athena 定期查詢所有物件

<details>
<summary>答案與解析</summary>

**答案：B**

Macie 用機器學習與模式比對找出 S3 裡的敏感資料，自動探索會持續抽樣評估所有 bucket。

- A：Inspector 掃描的是軟體漏洞
- C：Config 記錄資源的設定，例如 bucket 是否公開，不看物件內容
- D：要自己寫比對的 SQL，圖片、PDF 這類物件也查不了，維運負擔大

</details>

### 7. 出站網域過濾（領域 1）

一家金融公司的 VPC 裡，執行個體只能連到幾個合作夥伴的 API 網域，其他出站連線一律封鎖；同時要能用 IPS 簽章偵測已知的攻擊流量。應該怎麼做？

- A. 在 security group 設定只允許合作夥伴的網域
- B. 用 NACL 只允許合作夥伴 API 的 IP
- C. 部署 AWS Network Firewall，用網域允許清單與 Suricata 相容的規則，並修改路由表讓流量經過防火牆
- D. 在 NAT Gateway 前掛 WAF

<details>
<summary>答案與解析</summary>

**答案：C**

Network Firewall 可以依網域過濾出站流量，並用 Suricata 相容的規則做入侵防禦；要在每個 AZ 部署防火牆端點，再讓流量經過它。

- A：security group 只認 IP 與 port，不認網域
- B：合作夥伴的 IP 可能變動；NACL 也沒有 IPS 能力
- D：WAF 不能掛在 NAT Gateway，也只看進來的 HTTP 請求

</details>

### 8. 集中檢視安全狀態（領域 1）

公司有 30 個帳號，GuardDuty、Inspector 與 Macie 都已開啟。安全長希望在一個地方看到所有帳號的安全發現，並依 CIS 基準檢查每個帳號的設定。應該用什麼？

- A. Amazon Detective
- B. AWS Security Hub，指定委派管理員帳號，開啟 CIS 標準
- C. AWS Trusted Advisor
- D. Amazon CloudWatch 儀表板

<details>
<summary>答案與解析</summary>

**答案：B**

Security Hub 彙整 GuardDuty、Inspector、Macie 等服務的發現，並依 CIS、FSBP 等標準檢查設定；指定委派管理員就能看整個組織。

- A：Detective 用來調查單一事件的來龍去脈，不做合規檢查
- C：Trusted Advisor 提供成本、效能、安全等建議，不彙整這些服務的發現
- D：要自己收集與整理資料，不是現成的安全檢視

</details>

身分、加密、防護都有了，接下來輪到流量本身走的路：服務該放在哪個子網路、怎麼連到網際網路、怎麼連到其他 VPC。下一篇：[VPC](/post/aws/vpc-networking/)。

## 參考資料

- AWS WAF, AWS Firewall Manager, and AWS Shield Advanced Developer Guide：[AWS Shield Standard overview](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-standard-summary.html)、[AWS Shield Advanced overview](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-advanced-summary.html)、[Shield Advanced protected resources](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-advanced-summary-protected-resources.html)、[Resources that you can protect with AWS WAF](https://docs.aws.amazon.com/waf/latest/developerguide/how-aws-waf-works-resources.html)、[Rule actions](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-action.html)、[Rate-based rule statement](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html)、[AWS Managed Rules rule groups list](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html)、[Web ACL capacity units](https://docs.aws.amazon.com/waf/latest/developerguide/aws-waf-capacity-units.html)、[Firewall Manager prerequisites](https://docs.aws.amazon.com/waf/latest/developerguide/fms-prereq.html)
- AWS Network Firewall Developer Guide，[What is AWS Network Firewall?](https://docs.aws.amazon.com/network-firewall/latest/developerguide/what-is-aws-network-firewall.html)
- Amazon GuardDuty User Guide：[What is Amazon GuardDuty?](https://docs.aws.amazon.com/guardduty/latest/ug/what-is-guardduty.html)、[Foundational data sources](https://docs.aws.amazon.com/guardduty/latest/ug/guardduty_data-sources.html)、[Processing findings with EventBridge](https://docs.aws.amazon.com/guardduty/latest/ug/guardduty_findings_cloudwatch.html)
- Amazon Inspector User Guide，[What is Amazon Inspector?](https://docs.aws.amazon.com/inspector/latest/user/what-is-inspector.html)
- Amazon Macie User Guide，[What is Amazon Macie?](https://docs.aws.amazon.com/macie/latest/user/what-is-macie.html)
- Amazon Detective User Guide，[What is Amazon Detective?](https://docs.aws.amazon.com/detective/latest/userguide/what-is-detective.html)
- AWS Security Hub User Guide：[Introduction to AWS Security Hub CSPM](https://docs.aws.amazon.com/securityhub/latest/userguide/what-is-securityhub.html)、[Enabling AWS Config](https://docs.aws.amazon.com/securityhub/latest/userguide/securityhub-prereq-config.html)
- AWS News Blog，[AWS Security Hub now generally available with near real-time analytics and risk prioritization](https://aws.amazon.com/blogs/aws/aws-security-hub-now-generally-available-with-near-real-time-analytics-and-risk-prioritization/)
- AWS Certification，[SAA-C03 in-scope AWS services](https://docs.aws.amazon.com/aws-certification/latest/solutions-architect-associate-03/saa-03-in-scope-services.html)
