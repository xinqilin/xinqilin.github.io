---
title: "身分與多帳號：IAM 的評估邏輯、Role 與跨帳號、Organizations 的 SCP，以及 Identity Center 與 Cognito"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 1-1：從外洩的存取金鑰說起，整理 IAM policy 的種類與評估邏輯、Role 與跨帳號存取、Organizations 的 SCP，以及 Identity Center 與 Cognito"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "IAM", "AWS Organizations", "Amazon Cognito"]
---

> **AWS SAA 系列** Part 1-1｜上一篇：[SAA-C03 地圖](/post/aws/saa-exam-map/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[Part 0 SAA-C03 地圖](/post/aws/saa-exam-map/)（物流平台的起點）。OAuth、OIDC 與 token 的原理見 System Design 系列的 [認證、Session 與 OIDC](/post/systemdesign/authentication-session-token-oidc/)，這篇只講 AWS 上怎麼用。

## 精華

物流平台的 AWS 帳號從第一天起只有一個。正式與測試環境都在裡面，每位工程師一個 IAM 使用者，部署腳本用一個叫 `deploy-bot` 的 IAM 使用者，掛著 `AdministratorAccess`，存取金鑰寫在腳本裡。這個安排撐到團隊變大的那一年。

```diagram
title: 一把被推上 GitHub 的存取金鑰
actors: D 工程師 | G GitHub | X 攻擊者 | A AWS 帳號 | O 值班工程師
D -> G: 推上練習專案 [danger]
  一位工程師把個人的練習專案推上公開的 GitHub repo，裡面有一份部署腳本的副本，腳本寫著 deploy-bot 的存取金鑰。
X -> G: 掃描新推送
  有人持續掃描公開 repo 的新推送，專找雲端的存取金鑰。這把金鑰沒有到期日，也沒有任何條件限制。
X -> A: 開大量機器 [danger]
  金鑰到手後，對方在平台從沒用過的幾個 Region 開了大量高規格的執行個體，還建了一個新的 IAM 使用者當後門。
note A: 掛上隔離政策
  AWS 也偵測到這把外洩的金鑰：在 deploy-bot 身上掛了一個隔離用的受管政策，限制部分高風險的動作，並開了支援案件通知帳號的聯絡人。
A --> O: 支援案件通知
O -> A: 停用金鑰、查 CloudTrail [ok]
  值班工程師停用金鑰，用 CloudTrail 一個 Region 一個 Region 查這把金鑰做過的事，終止執行個體、刪掉後門使用者。機器已經跑了幾個小時，帳單上多了一筆不該有的費用。
```

事後檢討的結論是：問題不在那一位工程師，而在這個帳號的設計讓一次失誤就能造成這麼大的損害。這篇的內容都圍繞著三個問題：誰能拿到憑證、憑證能做什麼、出事時影響範圍有多大。

- **盡量沒有長期金鑰**：人用 IAM Identity Center 登入、拿暫時憑證；程式用 role；CI/CD 用 OIDC 扮演 role
- **只有兩種 policy 能給權限**：identity-based 與 resource-based。permissions boundary、SCP、RCP、session policy 只能限制上限
- **評估的順序**：任何地方有明確的 Deny 就拒絕；沒有任何 Allow 也拒絕。同一個帳號裡，identity-based 或 resource-based 任一允許即可；跨帳號時兩邊都要允許
- **Role 是借來的身分**：trust policy 決定誰能扮演，permissions policy 決定扮演後能做什麼，拿到的是會過期的暫時憑證
- **帳號是最強的隔離**：用 Organizations 把環境拆成多個帳號，SCP 設定每個帳號的權限上限
- **員工與客戶分開**：員工用 Identity Center 接公司的身分提供者；App 的使用者用 Cognito

## 重點

### 身分與憑證

| 身分 | 憑證 | 用途 |
|---|---|---|
| root user | 建立帳號時的 email 與密碼 | 只做少數必須由它做的事（關閉帳號、變更帳號設定、還原被鎖住的 IAM 權限等）；平常鎖起來，加上 MFA |
| IAM user | 密碼、長期存取金鑰 | 盡量不用。只有沒辦法用暫時憑證的情況才用，並且定期更換金鑰 |
| IAM group | 沒有憑證 | 一群 IAM user 共用的 policy。不能巢狀，也不能出現在 policy 的 `Principal` 裡 |
| IAM role | 扮演時拿到的暫時憑證 | 給程式、AWS 服務、其他帳號、聯合登入的使用者 |
| Identity Center 使用者 | 登入後拿到的暫時憑證 | 員工存取多個帳號 |

IAM 的最佳實務第一、二條就是：人透過身分提供者聯合登入、用暫時憑證；工作負載用 IAM role 拿暫時憑證。這篇開頭的事故，兩條都違反了。

### Policy 的種類

| 種類 | 掛在哪裡 | 能給權限嗎 | 例子 |
|---|---|---|---|
| Identity-based | user、group、role | 能 | AWS 受管的 `ReadOnlyAccess`、自己寫的 customer managed policy、只屬於一個身分的 inline policy |
| Resource-based | 資源本身 | 能 | S3 bucket policy、SQS queue policy、KMS key policy、role 的 trust policy |
| Permissions boundary | user 或 role | 不能，只設上限 | 允許開發者建立 role，但新 role 的權限不能超過 boundary |
| SCP | Organizations 的 OU 或帳號 | 不能，只設上限 | 成員帳號不能使用指定以外的 Region |
| RCP | Organizations 的 OU 或帳號 | 不能，只設上限 | 組織裡的 S3、KMS 等資源不能被組織外的身分存取 |
| Session policy | 扮演 role 時傳入 | 不能，只設上限 | 同一個 role，這次 session 只能讀某個 bucket |

一份 policy 由幾個 statement 組成，每個 statement 寫 `Effect`（Allow 或 Deny）、`Action`、`Resource`，可以再加 `Condition`。Resource-based policy 還多一個 `Principal`，寫「誰」可以存取。下面是一份 bucket policy：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowReadFromOurOrganization",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::example-shipping-labels/*",
      "Condition": {
        "StringEquals": { "aws:PrincipalOrgID": "o-exampleorgid" }
      }
    }
  ]
}
```

`Principal` 寫 `*`，但條件要求發出請求的身分屬於這個組織（`aws:PrincipalOrgID`）。組織裡新增帳號時不必改 bucket policy；組織外的帳號就算猜到 bucket 名稱也讀不到。注意這是跨帳號存取：其他帳號的身分，自己帳號裡也要有允許 `s3:GetObject` 的 identity-based policy。

### 評估邏輯

一個請求進來，AWS 依序檢查：

1. **明確的 Deny**：所有適用的 policy 裡，只要有一個 Deny 符合，就拒絕。Deny 永遠贏
2. **RCP、SCP**：組織設下的上限，沒有允許這個動作就拒絕
3. **Resource-based policy** 與 **identity-based policy**：要有 Allow
4. **Permissions boundary**、**session policy**：有設定的話，也要允許

都沒有 Allow 的動作，結果就是拒絕（implicit deny）。第 3 步依情況不同：

| 情況 | 需要的 Allow |
|---|---|
| 同一個帳號 | identity-based 或 resource-based，任一允許即可 |
| 同一個帳號，但資源是 role 的 trust policy 或 KMS key policy | 這兩種一定要明確允許，只有 identity-based 的 Allow 不夠 |
| 跨帳號 | 請求方帳號的 identity-based policy **與**資源方帳號的 resource-based policy，兩邊都要允許 |

上限類的 policy 是取交集：使用者的 identity-based policy 允許 S3 與 EC2，boundary 只允許 S3，結果只剩 S3。

### Role 與 STS

Role 有兩份 policy：**trust policy** 寫誰能扮演它（另一個帳號、某個 AWS 服務、某個身分提供者），**permissions policy** 寫扮演後能做什麼。扮演時呼叫 STS 的 `AssumeRole`（或對應的聯合登入 API），拿回一組會過期的憑證。

| 情境 | 做法 |
|---|---|
| EC2 上的程式 | Instance profile 把 role 交給執行個體，SDK 自動取得與更新憑證 |
| ECS、Lambda | Task role、execution role |
| 另一個帳號的人或程式 | 在資源方帳號建 role，trust policy 寫對方帳號 |
| 第三方廠商（例如監控 SaaS） | 跨帳號 role 加上 **external ID**，防止 confused deputy：別的客戶不能騙廠商用你的 role |
| CI/CD（GitHub Actions 等） | 用 OIDC 身分提供者扮演 role，不必在 CI 存放長期金鑰；trust policy 要限定 repo 與分支 |
| AWS 外面的伺服器 | IAM Roles Anywhere，用自己 CA 簽的 X.509 憑證換暫時憑證 |

Session 的長度：最短 15 分鐘，最長是 role 的「最長 session 時間」設定，可以設 1 到 12 小時，預設 1 小時。用一個 role 的憑證再去扮演另一個 role（role chaining），session 最長只有 1 小時。

另外有一種 **service-linked role**：由 AWS 服務自己建立與使用，權限是服務定義好的，SCP 也管不到它。

### 跨帳號存取的兩種方式

| | 扮演對方帳號的 role | 對方資源的 resource-based policy 直接允許你 |
|---|---|---|
| 原本的權限 | 扮演期間放下自己的權限，只剩 role 的權限 | 保留自己帳號的權限 |
| 適合 | 要在對方帳號做很多事 | 只存取對方的少數資源，同時要用自己帳號的資源 |
| 支援 | 所有服務 | 只有支援 resource-based policy 的服務（S3、SQS、SNS、KMS 等） |

經典的題目：帳號 A 的程式要從帳號 B 的 bucket 讀檔、寫到帳號 A 的 bucket。扮演 B 的 role 之後就沒有 A 的權限了；讓 B 的 bucket policy 允許 A 的 role，程式就能同時讀 B、寫 A。

### Organizations、SCP 與 Control Tower

Organizations 把多個帳號放進一棵樹：最上面是 **management account**，底下用 **OU** 分組，再底下是成員帳號。它帶來三件事：

- **整合帳單**：一張帳單；所有帳號的用量合併計算，共享量大的折扣、Reserved Instance 與 Savings Plans 的折扣
- **SCP 與 RCP**：對 OU 或帳號設權限上限
- **集中管理**：集中開帳號、集中移除成員帳號的 root 憑證、集中設定 CloudTrail 等服務

SCP 的四條規則是必考：

1. **SCP 不給任何權限**，只決定成員帳號裡的身分最多能做什麼，實際權限還要 IAM policy 給
2. **SCP 不影響 management account**，所以 management account 不該放任何工作負載
3. **SCP 管得到成員帳號的 root user**
4. **SCP 不影響 service-linked role**

下面是限制 Region 的 SCP 的簡化版。全球服務的 API 不屬於東京或台北，要用 `NotAction` 排除，否則 IAM、Route 53 都會被擋住。完整的排除清單以 AWS 官方的範例為準：

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideAllowedRegions",
      "Effect": "Deny",
      "NotAction": [
        "iam:*",
        "organizations:*",
        "route53:*",
        "cloudfront:*",
        "sts:*",
        "support:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": ["ap-northeast-1", "ap-east-2"]
        }
      }
    }
  ]
}
```

**RCP** 是 2024 年 11 月加入的另一半：SCP 限制「身分」能做什麼，RCP 限制「資源」能被誰存取，支援 S3、STS、KMS、SQS、Secrets Manager 等服務。兩者都不影響 management account。

**Control Tower** 在 Organizations 上面幫你建好一個 landing zone：符合最佳實務的多帳號環境，包含集中的日誌帳號與稽核帳號。它的 controls 分三種：

| 種類 | 作用 | 實作方式 |
|---|---|---|
| Preventive | 讓違規的動作無法發生 | SCP、RCP |
| Detective | 發生後偵測並記錄 | AWS Config rules |
| Proactive | 資源建立之前先檢查 | CloudFormation hooks |

帳號之間要共用資源（例如共用一個 VPC 的子網路、一個 Transit Gateway），用 **AWS RAM**，不必把資源複製一份。

### 員工與客戶的身分

**員工**用 IAM Identity Center（以前叫 AWS Single Sign-On）。每個組織只能接一個身分來源：

- Identity Center 自己的目錄
- Active Directory：地端的 AD，或 AWS Managed Microsoft AD
- 外部身分提供者，例如 Okta、Microsoft Entra ID：用 SAML 2.0 登入，用 SCIM 自動同步使用者與群組

權限用 **permission set** 定義（例如唯讀、開發者、管理員），指派給「某個群組在某些帳號」。員工登入入口網站後選帳號與角色，拿到的是暫時憑證。

AWS Directory Service 的三個選項也常出現：

| 選項 | 是什麼 | 何時用 |
|---|---|---|
| AWS Managed Microsoft AD | 由 AWS 代管的真正 Windows AD | 雲上需要完整的 AD，或要和地端 AD 建立信任關係 |
| AD Connector | 把請求轉給地端 AD 的代理 | 帳號留在地端 AD，雲上不存任何目錄資料 |
| Simple AD | 以 Samba 4 實作、相容 AD 的目錄 | 小規模、只需要基本 AD 功能；Identity Center 不支援它當身分來源 |

**客戶**（App 與網站的使用者）用 Amazon Cognito，兩個元件常一起出現：

| 元件 | 做什麼 |
|---|---|
| User pool | 使用者目錄：註冊、登入、MFA、社群登入，發 JWT 給你的 App 或 API |
| Identity pool | 拿 user pool、社群登入或 SAML／OIDC 的 token，換一組權限受限的 AWS 暫時憑證 |

App 要讓使用者直接把照片上傳到 S3：user pool 負責登入，identity pool 換到只能寫自己資料夾的暫時憑證。

### 稽核工具

| 工具 | 看什麼 |
|---|---|
| Credential report | 帳號裡所有 IAM user 的憑證狀態：密碼、存取金鑰、MFA |
| Last accessed information（主控台的 Access Advisor） | 某個身分的權限最後一次被使用的時間，找出可以拿掉的權限 |
| IAM Access Analyzer | 被分享到組織或帳號外的資源、沒用到的權限、policy 的語法與最佳實務檢查；也能依 CloudTrail 紀錄產生最小權限的 policy |
| CloudTrail | 誰在什麼時候呼叫了哪個 API（7-1） |

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| EC2 或 Lambda 上的程式要存取 S3、DynamoDB | IAM role（instance profile、execution role）；不要把金鑰放進程式、環境變數或 user data |
| 另一個帳號或第三方廠商要存取 | 跨帳號 role；第三方加 external ID |
| 員工用公司帳號登入多個 AWS 帳號 | IAM Identity Center 接公司的身分提供者，用 permission set 指派 |
| 某個 OU 的所有帳號都不能做某件事，連管理員也不行 | SCP |
| 開發者可以自己建 role，但不能藉此提高權限 | Permissions boundary |
| 只有組織內的帳號能存取某個 bucket | bucket policy 加 `aws:PrincipalOrgID` 條件；組織層級要統一管就用 RCP |
| 手機 App 使用者登入後直接存取 AWS 資源 | Cognito user pool 登入，identity pool 換暫時憑證 |
| 地端 AD 的帳號要登入 AWS | AD Connector 或 AWS Managed Microsoft AD，搭配 Identity Center |
| 找出被分享到帳號外的資源 | IAM Access Analyzer |
| 快速建立有防護措施的多帳號環境 | Control Tower |
| 跨帳號共用子網路或 Transit Gateway | AWS RAM |

常見的陷阱：

- **以為 SCP 可以給權限**：SCP 允許了某個動作，IAM 沒有給，還是不能做
- **以為 SCP 能限制 management account**：不能，所以題目要求「連 management account 也限制」時，SCP 不是答案
- **把 IAM group 當成 principal**：group 不能出現在 resource-based policy 的 `Principal`
- **每個應用程式建一個 IAM user**：跑在 AWS 上的程式應該用 role
- **只看 Allow 忘了 Deny**：任何地方的明確 Deny 都會讓結果變成拒絕
- **跨帳號只設一邊**：只改 bucket policy、忘了請求方的 identity-based policy，或反過來

## 架構

事故後，物流平台把帳號與身分整個重新設計：

| 決定 | 原因 | 代價 |
|---|---|---|
| 用 Organizations 拆帳號：management（只管帳單與組織）、security（集中日誌與稽核）、prod、staging、sandbox | 爆炸半徑以帳號為界：sandbox 的金鑰外洩碰不到 prod | 跨帳號存取要設計；網路與日誌要集中 |
| 員工改用 Identity Center，接公司既有的身分提供者；permission set 分唯讀、開發者、管理員 | 沒有個人的 IAM user 與長期金鑰；離職時在身分提供者停用就好 | 要設計 permission set 與指派 |
| 部署改用 GitHub Actions 的 OIDC 扮演部署 role，trust policy 限定 repo 與 main 分支 | 沒有金鑰可以外洩；分支以外的 workflow 拿不到權限 | trust 條件寫錯會讓部署失敗或範圍過大 |
| 服務用 ECS task role，一個服務一個 role | 一個服務出事，權限範圍只限於它自己 | role 的數量變多 |
| SCP：只允許東京與台北（加上全球服務）；禁止停用 CloudTrail、離開組織 | 事故中的機器開在從沒用過的 Region | 要用新 Region 時先改 SCP |
| 開發者能在 sandbox 與 staging 建 role 給 Lambda，但必須掛 permissions boundary | 委派建 role 的權力，又不讓人藉此升權 | boundary 本身要維護 |
| 集中移除成員帳號的 root 憑證；management account 的 root 加 MFA，鎖進保管箱 | root 不受 IAM policy 限制，是最大的風險 | 需要 root 的少數操作要走流程 |
| 每週看 Access Analyzer 的未使用權限與外部存取 | 權限只會越給越多，要有人定期收回 | 要排人看 |

沒做的事：不導入第三方的特權存取管理工具。六到十五人的團隊，Identity Center 加上 SCP 已經擋掉這次事故的每一個環節。

## 練習題

### 1. EC2 存取 S3（領域 1）

一個跑在 EC2 上的應用程式要讀寫某個 S3 bucket。最安全的做法是？

- A. 建立一個 IAM user，把存取金鑰寫在應用程式的設定檔
- B. 把存取金鑰放進 EC2 的 user data，開機時寫入環境變數
- C. 建立 IAM role，透過 instance profile 掛到執行個體，policy 只允許存取那個 bucket
- D. 把 bucket 設成公開讀寫，應用程式不需要憑證

<details>
<summary>答案與解析</summary>

**答案：C**

Role 給的是會自動更新的暫時憑證，程式裡沒有任何金鑰；policy 只限那個 bucket，符合最小權限。

- A、B：長期金鑰放在設定檔或 user data，任何能讀到檔案或 metadata 的人都拿得到，而且金鑰不會過期
- D：任何人都能讀寫，完全不符合安全要求

</details>

### 2. 第三方廠商（領域 1）

公司要讓一家監控 SaaS 廠商讀取 CloudWatch 指標。廠商有許多客戶，都用同樣的方式接入。應該怎麼設定？

- A. 建立 IAM user 給廠商，把存取金鑰交給對方
- B. 建立跨帳號 role，trust policy 允許廠商的 AWS 帳號，並要求廠商提供的 external ID
- C. 建立跨帳號 role，trust policy 允許所有 AWS 帳號
- D. 把公司的 root user 密碼交給廠商的維運人員

<details>
<summary>答案與解析</summary>

**答案：B**

跨帳號 role 不用交出任何長期憑證。external ID 防的是 confused deputy：另一個客戶如果知道你的 role ARN，可能騙廠商替他存取你的帳號；要求 external ID 後，廠商只有在代表你時才會帶上你的那一個。

- A：長期金鑰交給外部，無法控制它的流向
- C：任何帳號都能扮演，等於公開
- D：root 不受任何 policy 限制，絕對不能交出去

</details>

### 3. SCP 的效果（領域 1）

某個 OU 只掛了一個 SCP，內容是允許 `s3:*` 與 `cloudwatch:*`（預設的 `FullAWSAccess` 已移除）。OU 裡某個成員帳號的管理員掛著 `AdministratorAccess`。這位管理員能做什麼？

- A. 所有動作，因為 `AdministratorAccess` 允許全部
- B. 只能做 S3 與 CloudWatch 的動作
- C. 什麼都不能做，因為 SCP 和 IAM policy 衝突時一律拒絕
- D. 只能做 S3 與 CloudWatch 的動作，而且不需要 IAM policy 也能做

<details>
<summary>答案與解析</summary>

**答案：B**

實際權限是 SCP 與 IAM policy 的交集：SCP 只允許 S3 與 CloudWatch，`AdministratorAccess` 允許全部，交集是 S3 與 CloudWatch。

- A：SCP 設的是上限，IAM 給再多也超不過它
- C：兩者沒有衝突，取交集
- D：SCP 不給權限，沒有 IAM policy 就什麼都不能做

</details>

### 4. 委派建立 role（領域 1）

開發團隊要能自己建立 Lambda 的執行 role，資安團隊不想每次審核，但必須保證開發者無法透過新建的 role 取得超過自己的權限。應該用什麼？

- A. SCP
- B. Permissions boundary，並要求新建的 role 必須掛上它
- C. IAM Access Analyzer
- D. 給開發者 `IAMFullAccess`，事後用 CloudTrail 稽核

<details>
<summary>答案與解析</summary>

**答案：B**

Permissions boundary 設定 role 的權限上限。要求開發者建立的 role 一定要掛指定的 boundary，新 role 的權限就不會超過 boundary，開發者無法藉此升權。

- A：SCP 作用在整個帳號，無法區分「開發者建的 role」與其他 role
- C：Access Analyzer 能找出問題，但不能事先防止
- D：事後稽核擋不住升權，`IAMFullAccess` 也遠超過需要

</details>

### 5. 手機 App 上傳照片（領域 1，選兩個）

一個手機 App 讓使用者用 email 或社群帳號註冊登入，登入後把照片直接上傳到 S3 的個人資料夾，不經過公司的伺服器。應該用哪兩個元件？（選兩個）

- A. Amazon Cognito user pool，處理註冊與登入
- B. Amazon Cognito identity pool，用登入的 token 換取只能寫入個人資料夾的 AWS 暫時憑證
- C. 每位 App 使用者建立一個 IAM user
- D. 把一組存取金鑰內嵌在 App 裡
- E. 把 bucket 設成公開寫入

<details>
<summary>答案與解析</summary>

**答案：A、B**

User pool 是使用者目錄，負責註冊、登入並發 token；identity pool 把 token 換成權限受限的 AWS 暫時憑證，policy 可以用使用者的 identity ID 限定只能寫自己的路徑。

- C：IAM user 不是給大量終端使用者用的，也有數量上限
- D：App 可以被反組譯，內嵌的金鑰等於公開
- E：任何人都能寫入，不能接受

</details>

### 6. 員工登入多個帳號（領域 1）

公司有 30 個 AWS 帳號，員工帳號都在 Okta。公司希望員工用 Okta 登入就能存取被指派的帳號，人員異動時自動同步，並且不再建立 IAM user。最適合的做法是？

- A. 在每個帳號建立 IAM user，用腳本和 Okta 同步
- B. IAM Identity Center 以 Okta 為外部身分提供者，用 SCIM 同步使用者與群組，用 permission set 指派帳號與權限
- C. Amazon Cognito user pool 接 Okta
- D. 在每個帳號各自設定 SAML 身分提供者與 role

<details>
<summary>答案與解析</summary>

**答案：B**

Identity Center 是員工存取多個帳號的標準做法：接一次 Okta，SCIM 自動同步人員，permission set 集中定義權限並指派到各帳號。

- A：違反「不建 IAM user」的要求，同步腳本也是額外的維運
- C：Cognito 是給 App 終端使用者的，不是員工存取 AWS 帳號
- D：可行，但 30 個帳號各設一次，維運負擔遠大於 B

</details>

### 7. 跨帳號複製檔案（領域 1）

帳號 A 的 Lambda 每天要從帳號 B 的 S3 bucket 讀取檔案，處理後寫到帳號 A 自己的 bucket。最簡單又安全的權限設計是？

- A. Lambda 扮演帳號 B 的 role 讀檔，再用同一組憑證寫到帳號 A 的 bucket
- B. 帳號 B 的 bucket policy 允許帳號 A 的 Lambda 執行 role 讀取；Lambda 的執行 role 同時允許讀 B 的 bucket、寫 A 的 bucket
- C. 在帳號 B 建立 IAM user，把金鑰放進 Lambda 的環境變數
- D. 把帳號 B 的 bucket 設成公開讀取

<details>
<summary>答案與解析</summary>

**答案：B**

用 resource-based policy 跨帳號，Lambda 保留自己帳號的權限，一組憑證就能讀 B、寫 A。跨帳號時兩邊都要允許：B 的 bucket policy 與 A 的執行 role 缺一不可。

- A：扮演 B 的 role 之後只剩 role 的權限，除非 A 的 bucket 也允許那個 role，否則寫不進去
- C：長期金鑰，而且放在環境變數
- D：公開讀取不符合安全要求

</details>

### 8. 找出對外分享的資源（領域 1）

資安稽核要求列出所有被分享給組織外部的 S3 bucket、KMS 金鑰與 IAM role。應該用哪個工具？

- A. IAM credential report
- B. IAM Access Analyzer
- C. CloudTrail
- D. 主控台的 Access Advisor

<details>
<summary>答案與解析</summary>

**答案：B**

Access Analyzer 的外部存取分析器會分析 resource-based policy，找出分享給組織或帳號外部的資源。

- A：credential report 只列出 IAM user 的憑證狀態
- C：CloudTrail 記錄 API 呼叫，不分析誰「可以」存取
- D：Access Advisor 看的是權限最後使用時間，用來收回沒用到的權限

</details>

帳號與身分整理好了，下一個問題是資料本身：存放在 S3 與資料庫的資料怎麼加密、金鑰由誰管、資料庫密碼放在哪裡。下一篇：[加密與機密](/post/aws/kms-encryption-secrets/)。

## 參考資料

- AWS IAM User Guide：[Security best practices in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)、[Policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html)、[Cross-account policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html)、[Cross account resource access in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies-cross-account-resource-access.html)
- AWS IAM User Guide：[Methods to assume a role](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use.html)、[Access to AWS accounts owned by third parties（external ID）](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html)、[IAM user groups](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_groups.html)、[Tasks that require root user credentials](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-tasks.html)、[AWS account root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html)
- AWS IAM User Guide：[AWS global condition context keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html)、[What is IAM Access Analyzer?](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html)、[Credential reports](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_getting-report.html)、[Last accessed information](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_last-accessed.html)
- AWS Organizations User Guide：[Service control policies](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html)、[Resource control policies](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html)；[SCP 範例 repo](https://github.com/aws-samples/service-control-policy-examples)
- AWS Billing User Guide，[Consolidated billing](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/consolidated-billing.html)
- AWS Control Tower User Guide：[What is AWS Control Tower?](https://docs.aws.amazon.com/controltower/latest/userguide/what-is-control-tower.html)、[How controls work](https://docs.aws.amazon.com/controltower/latest/userguide/how-controls-work.html)
- IAM Identity Center User Guide：[What is IAM Identity Center?](https://docs.aws.amazon.com/singlesignon/latest/userguide/what-is.html)、[Manage your identity source](https://docs.aws.amazon.com/singlesignon/latest/userguide/manage-your-identity-source.html)、[Automatic provisioning（SCIM）](https://docs.aws.amazon.com/singlesignon/latest/userguide/provision-automatically.html)
- AWS Directory Service，[What is AWS Directory Service?](https://docs.aws.amazon.com/directoryservice/latest/admin-guide/what_is.html)
- Amazon Cognito Developer Guide，[What is Amazon Cognito?](https://docs.aws.amazon.com/cognito/latest/developerguide/what-is-amazon-cognito.html)
- IAM Roles Anywhere，[What is IAM Roles Anywhere?](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)
- AWS RAM，[What is AWS Resource Access Manager?](https://docs.aws.amazon.com/ram/latest/userguide/what-is.html)
- AWS Managed Policy Reference，[AWSCompromisedKeyQuarantineV3](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AWSCompromisedKeyQuarantineV3.html)
- GitHub Docs，[Configuring OpenID Connect in Amazon Web Services](https://docs.github.com/en/actions/security-for-github-actions/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services)
