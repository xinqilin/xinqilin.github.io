---
title: "加密與機密：KMS 與信封加密、S3／EBS／RDS 的加密、Secrets Manager 與 Parameter Store，以及 ACM 和 CloudHSM"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 1-2：從用光 KMS 配額的批次工作說起，整理信封加密與 key policy、S3／EBS／RDS 加密，以及 Secrets Manager、Parameter Store、ACM 與 CloudHSM"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "AWS KMS", "Encryption", "Secrets Manager"]
---

> **AWS SAA 系列** Part 1-2｜上一篇：[身分與多帳號](/post/aws/iam-multi-account/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[1-1 身分與多帳號](/post/aws/iam-multi-account/)（policy 的評估邏輯）。對稱與非對稱加密、金鑰輪替的原理見 System Design 系列的 [加密與機密管理](/post/systemdesign/encryption-secrets/)，這篇只講 AWS 上怎麼做。

## 精華

1-1 之後，物流平台把簽收照片的 bucket 改成 SSE-KMS，用一把自己管理的 KMS key：只有指定的 role 能解密，每一次解密都留在 CloudTrail。半年後，法務要求 90 天以前的簽收照片要把門牌與人臉模糊化。資料團隊寫了一個批次工作，準備一個週末處理完幾億張照片。

```diagram
title: 批次工作用光 KMS 的配額
actors: J 照片批次 | S S3 | K KMS | A 上傳 API | D 司機 App
J -> S: 平行讀取舊照片
  批次開了幾百個 worker 平行讀照片。每處理一張，就讀一個物件、寫回一個模糊化後的物件。
S -> K: 每個物件解密一次 [danger]
  SSE-KMS 替每個物件產生一把資料金鑰，加密後跟物件存在一起。S3 每讀一個物件，就要請 KMS 解開那把資料金鑰；每寫一個物件，又要請 KMS 產生一把新的。
note K: 共用配額用完 [danger]
  KMS 的請求配額是同一個帳號、同一個 Region 裡所有呼叫者共用的。東京 Region 對稱金鑰的加解密是每秒 20,000 次，這個批次一個就吃光了。
D -> A: 上傳簽收照片
  同一時間，司機在收件人門口拍簽收照片。
A -> S: 寫入照片
S -> K: 要一把資料金鑰
K --> S: 請求被節流 [danger]
  上傳 API 和批次用的是同一個帳號、同一把 KMS key。請求被節流，照片寫不進去，司機無法完成配送，客服電話開始響。
S --> A: 上傳失敗 [danger]
note S: 開啟 Bucket Key [ok]
  值班工程師先停掉批次。之後的修正是在 bucket 開啟 S3 Bucket Key：S3 向 KMS 要一把短期的 bucket 層級金鑰暫存起來，用它在 S3 端產生每個物件的資料金鑰，對 KMS 的請求最多可少 99%。
```

- **信封加密**：服務替每份資料產生一把資料金鑰加密資料，再用 KMS key 加密資料金鑰。KMS key 從不離開 KMS，大量資料也不必送進 KMS
- **三種 KMS key**：AWS owned、AWS managed、customer managed。要自己控制 key policy、跨帳號分享、調整輪替或刪除，就要用 customer managed key
- **Key policy 是第一道門**：key policy 沒有允許，IAM policy 給了也沒用
- **S3**：新物件預設就用 SSE-S3 加密；要控制誰能解密、留下稽核紀錄，用 SSE-KMS，量大時加 Bucket Key
- **既有的未加密資源不能直接加密**：EBS 磁碟區與 RDS 執行個體都要透過快照建立加密的副本
- **機密**：要自動輪替的密碼放 Secrets Manager；一般設定值與不需輪替的機密放 Parameter Store
- **憑證與 HSM**：公開憑證用 ACM，免費且自動續約；法規要求單租戶、自己掌控的 HSM 時才用 CloudHSM

## 重點

### 信封加密

KMS key 不直接加密你的資料。實際的流程是：

1. 服務呼叫 KMS 的 `GenerateDataKey`，拿回一把資料金鑰的明文與它被 KMS key 加密後的副本
2. 用明文的資料金鑰在本地加密資料，加密完立刻丟掉明文
3. 把加密過的資料金鑰跟資料存在一起
4. 要解密時，把加密過的資料金鑰送給 KMS 解開，再用它解密資料

好處是 KMS key 永遠不離開 KMS 的 HSM，而大量的資料也不必送進 KMS。代價是每次產生或解開資料金鑰都是一次 KMS 請求，這就是開頭事故的來源。KMS 的 HSM 經 FIPS 140-3 Security Level 3 驗證。

### KMS key 的種類

| 種類 | 誰建立、誰管理 | Key policy | 輪替 | 何時用 |
|---|---|---|---|---|
| AWS owned key | AWS 服務在自己的帳號裡 | 看不到、改不了 | 服務決定 | 你不在乎金鑰、也不需要稽核，例如 SSE-S3 |
| AWS managed key | AWS 服務在你的帳號裡建立，別名像 `aws/s3`、`aws/rds` | 看得到、改不了 | 每年自動，不能關 | 想要 KMS 的稽核紀錄，但不想管金鑰 |
| Customer managed key | 你 | 完全由你控制 | 可選，預設每 365 天，可自訂週期或隨時手動輪替 | 要控制誰能用、跨帳號分享、自訂輪替、可以停用或刪除 |

金鑰材料也有幾種來源：由 KMS 產生（預設）、你匯入的金鑰材料（BYOK）、放在你自己的 CloudHSM 叢集（CloudHSM key store），或放在 AWS 之外的金鑰管理系統（external key store）。

### Key policy 與授權

每把 KMS key 都有 key policy，這是 1-1 提到的例外：**除非 key policy 明確允許，否則 IAM policy 不能授予 KMS key 的存取權**。預設的 key policy 會允許帳號用 IAM policy 管理這把 key，所以平常看起來 IAM 就夠了；一旦 key policy 被改成只列出特定的 role，其他人的 IAM policy 給再多也沒用。

照片 bucket 那把 key 的其中一段：只有 `photo-reader` 這個 role 能解密，而且只能透過東京的 S3 使用。

```json
{
  "Sid": "AllowPhotoReadersViaS3",
  "Effect": "Allow",
  "Principal": { "AWS": "arn:aws:iam::111122223333:role/photo-reader" },
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {
    "StringEquals": { "kms:ViaService": "s3.ap-northeast-1.amazonaws.com" }
  }
}
```

### 輪替、刪除與多 Region

- **輪替不重新加密資料**：輪替只換 KMS key 的金鑰材料，key ID 不變；舊的材料保留，用來解密以前加密的資料。它也不會換掉已經產生的資料金鑰
- **刪除要等待**：排定刪除後要等 7 到 30 天（預設 30 天）才真的刪除，期間可以取消。刪除後，用它加密的資料就再也解不開，所以不確定時先停用
- **Multi-Region key**：一組在不同 Region、key ID 與金鑰材料都相同的 KMS key。在東京加密的資料，可以在另一個 Region 用對應的 key 直接解密，不必跨 Region 呼叫 KMS。key policy 與別名仍然各 Region 各自設定

### 請求配額

KMS 的請求配額以「帳號 + Region」計算，所有服務、所有 key 共用。東京 Region 對稱金鑰的加解密是每秒 20,000 次，超過就被節流。會大量呼叫 KMS 的情況：

- S3 的 SSE-KMS：每個物件的讀寫都可能呼叫一次。解法是 **S3 Bucket Key**，只對開啟之後寫入的物件生效；既有物件要用 CopyObject 或 S3 Batch Operations 重寫一次。Bucket Key 不支援 DSSE-KMS
- 應用程式自己用 KMS 加解密大量的小資料：在程式端快取資料金鑰（AWS Encryption SDK 支援）

真的需要更高的配額，也可以申請提高。

### S3 的加密選項

| 選項 | 金鑰在哪裡 | 適合 |
|---|---|---|
| SSE-S3 | S3 管理，你看不到 | 預設值。2023 年 1 月 5 日起所有新物件都自動加密 |
| SSE-KMS | KMS key（AWS managed 或 customer managed） | 要控制誰能解密、要 CloudTrail 稽核紀錄 |
| DSSE-KMS | KMS key，兩層加密 | 法規要求兩層加密 |
| SSE-C | 你在每個請求帶上自己的金鑰，S3 不保存 | 金鑰必須完全由自己保管；2026 年 4 月起新的 bucket 預設停用，要用得自己開啟 |
| 用戶端加密 | 你自己加密後才上傳 | 連 AWS 都不能看到明文 |

**傳輸中的加密**用 bucket policy 強制：拒絕所有不是 HTTPS 的請求。

```json
{
  "Sid": "DenyInsecureTransport",
  "Effect": "Deny",
  "Principal": "*",
  "Action": "s3:*",
  "Resource": [
    "arn:aws:s3:::example-delivery-photos",
    "arn:aws:s3:::example-delivery-photos/*"
  ],
  "Condition": { "Bool": { "aws:SecureTransport": "false" } }
}
```

### EBS 與 RDS 的加密

| | EBS | RDS |
|---|---|---|
| 預設加密 | 每個 Region 的帳號設定，開啟後新的磁碟區都加密；不影響既有的磁碟區 | 建立時選擇 |
| 既有的未加密資源 | 不能直接加密：建快照，用快照建立加密的新磁碟區 | 不能直接加密：建快照、複製成加密的快照，再從它還原（或用 blue/green deployment） |
| 跨帳號分享加密的快照 | 只能分享用 customer managed key 加密的快照，key 也要分享給對方 | 用預設的 AWS managed key（`aws/rds`）加密的快照不能分享 |
| 跨 Region 複製 | 複製時指定目的 Region 的 KMS key | 跨 Region 的唯讀副本與快照複製，用目的 Region 的 KMS key |

AWS managed key 的 key policy 改不了，所以沒辦法讓其他帳號使用。這是「一開始就用 customer managed key」最常見的理由。

### 機密：Secrets Manager 與 Parameter Store

| | Secrets Manager | Parameter Store |
|---|---|---|
| 放什麼 | 資料庫密碼、API 金鑰等要輪替的機密 | 設定值；不需輪替的機密用 SecureString（KMS 加密） |
| 自動輪替 | 有：RDS、Aurora、Redshift、DocumentDB 等有託管輪替；其他用 Lambda 輪替函式；最短每 4 小時一次 | 沒有，要自己做 |
| 跨 Region | 可以把機密複製到其他 Region，輪替後的新值會同步過去 | 沒有內建 |
| 費用 | 依機密數量與 API 呼叫計費 | 標準參數不另收費；進階參數收費 |
| 容量 | | 標準：每個帳號與 Region 1 萬個、每個 4 KB；進階：10 萬個、每個 8 KB，支援到期等參數政策 |

RDS 還可以直接替你管理主帳號密碼：RDS 產生密碼存進 Secrets Manager，預設每 7 天輪替一次，你不必寫任何輪替程式。

### 憑證：ACM

- **公開憑證免費**，用在 ELB、CloudFront、API Gateway 等整合的服務上，ACM 自動續約
- **CloudFront 用的憑證必須在美東（維吉尼亞北部，`us-east-1`）申請或匯入**，不論你的來源在哪個 Region。這是常考的細節
- **ACM 的憑證原本不能匯出**，只能掛在整合的服務上；2025 年起可以申請「可匯出的公開憑證」，裝到 EC2 等自己管理的伺服器，但要另外付費，效期 198 天
- 內部服務之間的 TLS 用 AWS Private CA 發私有憑證

### CloudHSM 與 KMS

| | KMS | CloudHSM |
|---|---|---|
| 租用 | 多租戶的託管服務 | 單租戶的 HSM，放在你的 VPC 裡 |
| 誰管金鑰與使用者 | AWS 管服務，你用 IAM 與 key policy 控制存取 | 你自己管理 HSM 的使用者與金鑰，不經過 IAM |
| 和 AWS 服務整合 | 原生整合 S3、EBS、RDS 等 | 要透過 KMS 的 CloudHSM key store 才能整合 |
| 何時用 | 大部分情況 | 法規要求單租戶、金鑰只有自己能掌控，或要用標準的 HSM API（PKCS#11、JCE） |

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 要控制誰能解密、要稽核金鑰的使用 | SSE-KMS 搭配 customer managed key |
| SSE-KMS 的請求量大、KMS 被節流或費用高 | S3 Bucket Key |
| 要把加密的 EBS 快照、AMI 或 RDS 快照分享給其他帳號 | 用 customer managed key 加密，在 key policy 允許對方帳號 |
| 把既有的未加密 EBS 或 RDS 改成加密 | 快照、複製成加密的快照、再建立或還原 |
| 資料庫密碼要自動輪替，維運最少 | Secrets Manager（RDS 可讓 RDS 直接管理主密碼） |
| 存放設定值、成本最低 | Parameter Store 標準參數 |
| 金鑰必須在單租戶、只有公司能管理的 HSM | CloudHSM；還要和 S3、EBS 原生加密整合，就用 KMS 的 CloudHSM key store |
| 金鑰必須完全由公司保管，AWS 不能保存 | SSE-C 或用戶端加密 |
| 加密的資料要在另一個 Region 解密（災難復原） | Multi-Region key |
| CloudFront 自訂網域的 HTTPS 憑證 | ACM，申請在 `us-east-1` |
| 強制只能用 HTTPS 存取 bucket | bucket policy 拒絕 `aws:SecureTransport` 為 false 的請求 |

常見的陷阱：

- **以為輪替會重新加密資料**：輪替只換金鑰材料，舊資料仍用舊材料解密
- **以為 AWS managed key 可以跨帳號分享**：它的 key policy 改不了，分享要用 customer managed key
- **只改 IAM policy，忘了 key policy**：key policy 不允許時，IAM 給的權限無效
- **以為可以「修改設定」直接加密既有的 RDS 或 EBS**：一定要透過快照
- **在其他 Region 申請 CloudFront 的憑證**：CloudFront 只認 `us-east-1` 的 ACM 憑證
- **用 Parameter Store 做密碼輪替**：它沒有內建輪替，題目要求自動輪替就是 Secrets Manager

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 照片 bucket 開啟 S3 Bucket Key，舊照片在批次處理時順便重寫 | KMS 請求大幅減少，批次與線上上傳不再互搶配額 | CloudTrail 裡的解密紀錄從「每個物件」變成「每把 bucket 層級金鑰」，稽核的粒度變粗 |
| 批次工作限制並行數，被節流時指數退避 | 配額是共用的，任何大量工作都可能影響線上服務 | 批次跑得比較久，從一個週末變成一週 |
| 依資料類別各用一把 customer managed key：照片、資料庫、備份、日誌 | 各自的 key policy 只列出需要的 role；一把 key 出問題不影響其他資料 | key 的數量與 key policy 要維護 |
| 第一年用 `aws/rds` 建立的資料庫：快照複製成 customer managed key 加密的版本，再分享給分析帳號 | AWS managed key 加密的快照不能分享 | 每次分享前多一步複製 |
| 資料庫主密碼交給 RDS 管理（存在 Secrets Manager，每 7 天輪替）；簡訊服務等第三方的 API 金鑰也放 Secrets Manager | 不再有寫在 task definition 裡的密碼；離職或外洩時不必改程式 | 應用程式要能在密碼輪替時重新取得 |
| 一般設定值放 Parameter Store 標準參數 | 不需輪替，不另收費 | 兩個地方放設定，要約定哪些放哪裡 |
| ALB 與 CloudFront 都用 ACM 憑證，CloudFront 的申請在 `us-east-1` | 自動續約，不會再有憑證過期的事故 | 無 |
| 不用 CloudHSM | 沒有單租戶 HSM 的法規要求 | 無 |

## 練習題

### 1. KMS 被節流（領域 3）

一個應用程式每秒寫入大量小物件到 S3，bucket 使用 SSE-KMS 與 customer managed key。尖峰時寫入開始失敗，CloudWatch 顯示 KMS 請求被節流。哪個做法最能從根本解決，同時降低成本？

- A. 改用 SSE-C
- B. 在 bucket 開啟 S3 Bucket Key
- C. 每個物件改用不同的 customer managed key
- D. 提高應用程式的重試次數

<details>
<summary>答案與解析</summary>

**答案：B**

Bucket Key 讓 S3 用一把短期的 bucket 層級金鑰在本地產生資料金鑰，對 KMS 的請求最多可少 99%，同時降低 KMS 的請求費用。

- A：SSE-C 要應用程式自己保管與傳送金鑰，改變了安全模型，也不是題目要的
- C：配額以帳號與 Region 計算，所有 key 共用，多幾把 key 沒有幫助
- D：重試只會讓請求更多，節流更嚴重

</details>

### 2. 加密既有的 RDS（領域 1）

一個未加密的 RDS for PostgreSQL 執行個體，現在因為稽核要求必須加密靜態資料。應該怎麼做？

- A. 修改執行個體，開啟加密選項，在下次維護時段生效
- B. 建立快照，把快照複製成加密的快照，再從加密的快照還原成新的執行個體
- C. 建立一個加密的唯讀副本，再把它提升為主執行個體
- D. 在作業系統層使用磁碟加密

<details>
<summary>答案與解析</summary>

**答案：B**

RDS 只能在建立時開啟加密。既有的執行個體要透過快照：複製時指定加密與 KMS key，再還原成新的執行個體，最後切換應用程式的連線。

- A：沒有這個選項
- C：未加密的執行個體不能建立加密的唯讀副本
- D：RDS 是託管服務，你碰不到它的作業系統

</details>

### 3. 分享加密的 AMI（領域 1）

公司要把一個 AMI 分享給合作夥伴的 AWS 帳號，AMI 的 EBS 快照用帳號預設的 `aws/ebs` 加密。對方啟動執行個體時失敗。應該怎麼修正？

- A. 把 `aws/ebs` 的 key policy 加上對方帳號
- B. 用 customer managed key 重新加密快照（複製 AMI 時指定），在 key policy 允許對方帳號使用，再分享 AMI
- C. 把快照改成不加密再分享
- D. 叫對方在自己的帳號建立同名的 `aws/ebs` 金鑰

<details>
<summary>答案與解析</summary>

**答案：B**

用 AWS managed key 加密的快照不能分享，因為它的 key policy 改不了。要用 customer managed key 重新加密，並在 key policy 允許對方帳號使用這把 key。

- A：AWS managed key 的 key policy 不能修改
- C：加密的快照不能直接變成不加密，而且違反安全要求
- D：每個帳號的 `aws/ebs` 都是不同的 key，名稱相同沒有意義

</details>

### 4. 資料庫密碼輪替（領域 1）

應用程式連線到 Amazon Aurora MySQL。公司要求資料庫密碼每 30 天自動更換，應用程式不能把密碼寫在程式或設定檔裡，維運負擔要最小。應該選哪個做法？

- A. 存在 Parameter Store 的 SecureString，每 30 天由工程師手動更新
- B. 存在 Secrets Manager，開啟託管輪替，應用程式在連線時從 Secrets Manager 取得密碼
- C. 存在 S3 的加密物件，寫一個 Lambda 每 30 天更新
- D. 用 IAM user 的存取金鑰連線資料庫

<details>
<summary>答案與解析</summary>

**答案：B**

Secrets Manager 對 Aurora 有託管輪替，不用自己寫輪替函式；應用程式每次從 Secrets Manager 讀取，密碼換了也不用改程式。

- A：Parameter Store 沒有自動輪替，手動更新不符合維運最少
- C：要自己寫輪替與同步資料庫密碼的邏輯，維運負擔大
- D：存取金鑰不是資料庫密碼；Aurora 支援 IAM 資料庫驗證，但要用 role 產生的暫時 token，不是長期金鑰

</details>

### 5. 單租戶 HSM（領域 1）

一家金融機構的法規要求：加密金鑰必須存放在單租戶、只有公司能管理的硬體安全模組裡。同時，公司希望 S3 與 EBS 能繼續使用原生的伺服器端加密。最適合的做法是？

- A. 使用 KMS 的 AWS managed key
- B. 使用 KMS 的 customer managed key，金鑰材料存放在公司自己的 CloudHSM 叢集（CloudHSM key store）
- C. 直接在應用程式呼叫 CloudHSM 加密每個物件，再上傳到 S3
- D. 使用 SSE-S3

<details>
<summary>答案與解析</summary>

**答案：B**

CloudHSM key store 讓 KMS key 的金鑰材料放在你自己管理的單租戶 CloudHSM 叢集，同時保有 KMS 和 S3、EBS 的原生整合。

- A、D：金鑰在多租戶的 KMS 或由 S3 管理，不符合單租戶的要求
- C：可以符合法規，但失去原生整合，每個應用程式都要自己處理加密，不符合「繼續使用原生加密」

</details>

### 6. CloudFront 的憑證（領域 1）

網站的來源是東京 Region 的 ALB，前面放 CloudFront，要用自訂網域 `www.example.com` 提供 HTTPS。團隊在東京 Region 的 ACM 申請了憑證，卻在 CloudFront 的設定中找不到它。應該怎麼做？

- A. 在美東（維吉尼亞北部）的 ACM 申請同一個網域的憑證，給 CloudFront 使用
- B. 把東京的 ACM 憑證匯出，再匯入 CloudFront
- C. 改用 IAM 的伺服器憑證儲存區上傳自簽憑證
- D. 把 ALB 搬到美東 Region

<details>
<summary>答案與解析</summary>

**答案：A**

CloudFront 只能使用美東（`us-east-1`）的 ACM 憑證。ALB 的憑證仍然放在東京的 ACM，兩邊各一張。

- B：一般的 ACM 公開憑證不能匯出
- C：自簽憑證不被瀏覽器信任
- D：憑證的位置與來源的位置無關，不需要搬

</details>

### 7. 跨 Region 解密（領域 2）

公司在東京與新加坡各有一套系統。應用程式在東京用 KMS 對資料做用戶端加密後，把密文複製到新加坡，新加坡的系統要能直接解密，而且不希望每次解密都跨 Region 呼叫東京的 KMS。應該用什麼？

- A. 兩個 Region 各建立一把 customer managed key
- B. Multi-Region key
- C. 把東京的 KMS key 匯出到新加坡
- D. 改用 SSE-S3

<details>
<summary>答案與解析</summary>

**答案：B**

Multi-Region key 在不同 Region 有相同的 key ID 與金鑰材料，在一個 Region 加密的資料可以在另一個 Region 用對應的 key 解密。

- A：兩把獨立的 key 金鑰材料不同，新加坡解不開東京加密的資料
- C：KMS key 的金鑰材料不能匯出
- D：SSE-S3 是 S3 端的加密，不適用於應用程式自己做的用戶端加密

</details>

### 8. 靜態與傳輸中的加密（領域 1，選兩個）

一個存放報表的 S3 bucket 要符合稽核要求：所有物件都必須用公司的 KMS key 加密，而且只能透過 HTTPS 存取。應該做哪兩件事？（選兩個）

- A. 把 bucket 的預設加密設成 SSE-KMS，指定公司的 customer managed key
- B. 在 bucket policy 拒絕 `aws:SecureTransport` 為 false 的請求
- C. 開啟版本控制
- D. 開啟 S3 Transfer Acceleration
- E. 開啟 Amazon Macie

<details>
<summary>答案與解析</summary>

**答案：A、B**

預設加密確保新物件用指定的 KMS key 加密；bucket policy 的 `aws:SecureTransport` 條件拒絕所有非 HTTPS 的請求。

- C：版本控制保護的是誤刪與覆寫，跟加密無關
- D：Transfer Acceleration 加速長距離上傳，不強制加密
- E：Macie 找出敏感資料，不負責加密

</details>

資料加密了、密碼也有地方放，但照片批次那個週末還留下一個問題：如果有人刻意大量呼叫上傳 API，或在查件頁上跑爬蟲呢？下一篇：[邊界防護與威脅偵測](/post/aws/edge-protection-threat-detection/)。

## 參考資料

- AWS KMS Developer Guide：[AWS KMS concepts](https://docs.aws.amazon.com/kms/latest/developerguide/concepts.html)、[Data keys](https://docs.aws.amazon.com/kms/latest/developerguide/data-keys.html)、[Key policies](https://docs.aws.amazon.com/kms/latest/developerguide/key-policies.html)、[Rotate keys](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html)、[Delete keys](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html)、[Multi-Region keys](https://docs.aws.amazon.com/kms/latest/developerguide/multi-region-keys-overview.html)、[Request quotas](https://docs.aws.amazon.com/kms/latest/developerguide/requests-per-second.html)、[AWS CloudHSM key stores](https://docs.aws.amazon.com/kms/latest/developerguide/keystore-cloudhsm.html)
- AWS，[AWS KMS features](https://aws.amazon.com/kms/features/)（FIPS 140-3 驗證）
- Amazon S3 User Guide：[Protecting data with server-side encryption](https://docs.aws.amazon.com/AmazonS3/latest/userguide/serv-side-encryption.html)、[Reducing the cost of SSE-KMS with Amazon S3 Bucket Keys](https://docs.aws.amazon.com/AmazonS3/latest/userguide/bucket-key.html)、[Configuring an S3 Bucket Key for new objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/configuring-bucket-key.html)、[Security best practices](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html)
- Amazon EBS User Guide：[Amazon EBS encryption](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-encryption.html)、[Encryption by default](https://docs.aws.amazon.com/ebs/latest/userguide/encryption-by-default.html)、[Share an Amazon EBS snapshot](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-modifying-snapshot-permissions.html)
- Amazon RDS User Guide：[Encrypting Amazon RDS resources](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.Encryption.html)、[Sharing a DB snapshot](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ShareSnapshot.html)、[Password management with Secrets Manager](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html)
- AWS Secrets Manager User Guide：[Rotate secrets](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotating-secrets.html)、[Managed rotation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotate-secrets_managed.html)、[Replicate secrets across Regions](https://docs.aws.amazon.com/secretsmanager/latest/userguide/create-manage-multi-region-secrets.html)、[Use Secrets Manager secrets in Parameter Store](https://docs.aws.amazon.com/secretsmanager/latest/userguide/integrating_parameterstore.html)
- AWS Systems Manager User Guide，[Managing parameter tiers](https://docs.aws.amazon.com/systems-manager/latest/userguide/parameter-store-advanced-parameters.html)
- AWS Certificate Manager User Guide：[What is ACM?](https://docs.aws.amazon.com/acm/latest/userguide/acm-overview.html)、[Services integrated with ACM](https://docs.aws.amazon.com/acm/latest/userguide/acm-services.html)、[Exportable public certificates](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html)
- AWS CloudHSM User Guide，[What is AWS CloudHSM?](https://docs.aws.amazon.com/cloudhsm/latest/userguide/introduction.html)
