---
title: "S3：儲存類別與生命週期、版本控制與 Object Lock、複寫，以及存取控制與效能"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 4-1：從一條沒設前綴的生命週期規則說起，整理 S3 的儲存類別與生命週期、版本控制與 Object Lock、複寫、presigned URL 與存取控制，以及效能"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon S3", "S3 Lifecycle", "S3 Object Lock"]
---

> **AWS SAA 系列** Part 4-1｜上一篇：[容器與無伺服器](/post/aws/containers-serverless/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[1-2 加密與機密](/post/aws/kms-encryption-secrets/)（S3 的加密選項在那篇）。物件儲存的原理見 System Design 系列的 [檔案與物件儲存](/post/systemdesign/object-storage/)，這篇只講 S3 的選項。

## 精華

簽收照片的 bucket 已經累積了幾億張照片。一位工程師想清掉上傳失敗留下的暫存檔（都在 `tmp/` 前綴底下），加了一條「30 天後到期」的生命週期規則。

```diagram
title: 一條沒設前綴的生命週期規則
actors: E 工程師 | L 生命週期規則 | B 照片 bucket | C 客服 | O 值班工程師
E -> L: 新增 30 天到期的規則
  規則的篩選條件本來要填 tmp/，他在主控台漏填了。沒有篩選條件的規則，套用到整個 bucket。
L -> B: 套用到整個 bucket [danger]
note B: 30 天前的照片陸續到期 [danger]
  生命週期是非同步執行的。規則生效後一兩天內，三十天前的簽收照片陸續被處理，前後幾億個物件。
C -> O: 收件人看不到簽收照片 [danger]
  先發現的是客服：收件人說包裹沒收到，想看簽收照片，系統顯示照片不存在。
O -> B: 查物件的版本
  bucket 半年前為了稽核開了版本控制。在開了版本控制的 bucket，到期動作不會真的刪除物件，只會加上一個刪除標記，原本的物件變成「非目前版本」，還在。
note B: 只是加上刪除標記 [ok]
O -> B: 停用規則，移除刪除標記 [ok]
  值班工程師先停用錯誤的規則，再用程式列出所有在那兩天產生的刪除標記並刪除。刪除標記一移除，前一個版本就恢復成目前版本，照片全部回來。
note B: 簽收紀錄改用 Object Lock [ok]
  要是 bucket 沒開版本控制，這些照片就永遠消失了。之後的修正：法律上要保存的簽收紀錄放到開啟 Object Lock 的 bucket，再複寫一份到另一個帳號。
```

- **儲存類別依存取頻率與取回時間選**：常用的用 Standard；不常用但要立即取得用 Standard-IA 或 Glacier Instant Retrieval；能等幾分鐘到幾小時用 Glacier Flexible Retrieval；能等半天用 Deep Archive；不知道存取模式用 Intelligent-Tiering
- **低頻類別有最低保存天數與最小計費大小**：太早刪、太小的物件反而更貴
- **版本控制是防誤刪的第一道防線**：刪除只是加上刪除標記；配合生命週期清掉舊版本控制成本
- **Object Lock 是 WORM**：compliance 模式連 root 都刪不掉
- **複寫只複寫開啟之後的新物件**：既有的物件用 Batch Replication；刪除標記預設不複寫
- **不給 AWS 憑證也能上傳下載**：presigned URL
- **新的 bucket 預設就不公開**：Block Public Access 開啟、ACL 停用

## 重點

### 基本特性

- **強一致性**：PUT 與 DELETE 之後立刻讀得到最新的結果，所有 Region 都是如此
- **物件大小**：單次 PUT 最多 5 GB；100 MB 以上建議用 multipart upload。單一物件的上限，考題常見的數字是 5 TB，目前文件寫的是 50 TB
- **Bucket 名稱全球唯一**，但 bucket 屬於某個 Region

### 儲存類別

| 類別 | AZ | 最低保存天數 | 最小計費大小 | 取回 | 適合 |
|---|---|---|---|---|---|
| Standard | 3 個以上 | 無 | 無 | 毫秒，不收取回費 | 經常存取 |
| Intelligent-Tiering | 3 個以上 | 無 | 無 | 毫秒（封存層除外），不收取回費；每個物件收監控費 | 存取模式未知或會變 |
| Standard-IA | 3 個以上 | 30 天 | 128 KB | 毫秒，收取回費 | 不常用，但要立即取得 |
| One Zone-IA | 1 個 | 30 天 | 128 KB | 毫秒，收取回費 | 不常用、可以重建的資料；AZ 毀損就沒了 |
| Glacier Instant Retrieval | 3 個以上 | 90 天 | 128 KB | 毫秒，收取回費 | 一季存取一次左右的封存資料 |
| Glacier Flexible Retrieval | 3 個以上 | 90 天 | | 要先還原：Expedited 1-5 分鐘、Standard 3-5 小時、Bulk 5-12 小時 | 備份、偶爾要取回的封存 |
| Glacier Deep Archive | 3 個以上 | 180 天 | | 要先還原：Standard 12 小時內、Bulk 48 小時內 | 法規保存、幾乎不取回 |
| Express One Zone | 1 個 | 無 | 無 | 個位數毫秒，用 directory bucket | 對延遲最敏感的分析與機器學習 |

所有類別的設計耐久性都是 11 個 9；可用性從 Standard 的 99.99% 到 One Zone-IA 的 99.5%。

**Intelligent-Tiering** 依存取紀錄自動搬移：30 天沒存取到 Infrequent Access 層、90 天到 Archive Instant Access 層；另外可以選擇開啟 Archive Access 與 Deep Archive Access 層（這兩層取回要等）。小於 128 KB 的物件不監控，永遠留在 Frequent Access 層。

### 生命週期

- **轉換**：依「瀑布」方向往下搬，例如 Standard → Standard-IA → Glacier Instant Retrieval → Glacier Flexible Retrieval → Deep Archive，不能反向
- **到期**：沒開版本控制時永久刪除；開了版本控制時加上刪除標記，舊版本要用 `NoncurrentVersionExpiration` 才會永久刪除，刪了就救不回來
- **篩選條件**：可以依前綴、標籤、物件大小篩選；沒有篩選條件就套用整個 bucket
- **小物件**：小於 128 KB 的物件預設不轉換，因為每個物件都要收一次轉換請求費，搬了反而虧
- **清掉未完成的 multipart upload**：上傳中斷的分段會一直計費，用生命週期規則清掉
- **非同步**：規則生效到實際執行之間會有延遲

### 版本控制、MFA Delete 與 Object Lock

**版本控制**有三種狀態：未開啟（預設）、開啟、暫停。開啟之後就回不到未開啟，只能暫停。沒指定版本的刪除只會加上刪除標記；指定版本 ID 的刪除才會永久刪除那個版本。

**MFA Delete**：永久刪除版本或變更版本控制狀態時要 MFA。只有 bucket 擁有者的 root 能開啟，而且只能透過 CLI 或 API。

**Object Lock** 用 WORM（寫一次、讀多次）模式保存物件，需要版本控制：

| | Governance 模式 | Compliance 模式 | Legal hold |
|---|---|---|---|
| 誰能刪除或改設定 | 有 `s3:BypassGovernanceRetention` 權限並明確要求的人 | 保存期間內任何人都不行，包括 root | 移除 legal hold 之前都不能刪 |
| 期限 | 保存期間 | 保存期間 | 沒有期限，直到被移除 |
| 適合 | 防止誤刪，但保留管理員的例外 | 法規要求的不可竄改紀錄 | 訴訟或調查期間 |

開啟 Object Lock 之後，就不能關掉它，也不能暫停版本控制。

### 複寫

- **CRR 與 SRR**：跨 Region 或同 Region；來源與目的都要開版本控制；可以跨帳號，並把複本的擁有者改成目的帳號
- **只複寫新物件**：設定之前就存在的物件，要用 S3 Batch Replication
- **刪除不一定複寫**：刪除標記預設不複寫（可以開啟）；指定版本的永久刪除不會複寫。這正好讓複本可以當作防誤刪的備份
- **Replication Time Control（RTC）**：有 SLA，大部分新物件在 15 分鐘內複寫完成，適合有 RPO 要求的情況

### 存取控制

- **Block Public Access**：四個設定，可以在組織、帳號、bucket 與 access point 層級開啟。新的 bucket 預設不允許公開存取
- **Object Ownership**：預設為「bucket owner enforced」，ACL 停用，bucket 擁有者擁有所有物件；權限一律用 policy 管理
- **Access point**：替不同的應用程式或團隊建立各自的存取入口與 policy，避免一個 bucket policy 寫到無法維護
- **Requester Pays**：請求與下載的費用由請求者付，適合分享大型資料集
- **Presigned URL**：用你的權限簽一個有期限的 URL，讓沒有 AWS 憑證的人上傳或下載。IAM user 簽的最長 7 天；用 role 簽的，role 的 session 到期 URL 就失效

司機 App 上傳簽收照片，就是向訂單 API 要一個 presigned URL，再直接 PUT 到 S3，照片不經過 API 伺服器：

```java
public class PhotoUploadUrlService {

    private final S3Presigner presigner;
    private final String bucket;

    public PhotoUploadUrlService(S3Presigner presigner, String bucket) {
        this.presigner = presigner;
        this.bucket = bucket;
    }

    public URL issueUploadUrl(String orderId) {
        PutObjectRequest put = PutObjectRequest.builder()
                .bucket(bucket)
                .key("photos/" + orderId + "/" + UUID.randomUUID() + ".jpg")
                .contentType("image/jpeg")
                .build();

        PutObjectPresignRequest presign = PutObjectPresignRequest.builder()
                .signatureDuration(Duration.ofMinutes(10))
                .putObjectRequest(put)
                .build();

        return presigner.presignPutObject(presign).url();
    }
}
```

### 效能與其他功能

- **請求速率**：每個前綴每秒至少 3,500 個寫入（PUT、COPY、POST、DELETE）；讀取（GET、HEAD）的數字，考題常見 5,500，目前文件寫 11,000。超過時回應 503 Slow Down，把物件分散到多個前綴
- **Multipart upload**：大檔案平行上傳、失敗只重傳那一段
- **Transfer Acceleration**：經過 CloudFront 的邊緣節點上傳，加速遠距離的傳輸；bucket 名稱不能有 `.`
- **Byte-range fetch**：平行下載同一個物件的不同區段
- **事件通知**：送到 SNS、SQS、Lambda 或 EventBridge；至少送一次，通常幾秒內，偶爾超過一分鐘。觸發的函式不要寫回同一個 bucket 的同一個前綴，否則會無限循環
- **S3 Batch Operations**：對一份物件清單執行同一個動作，例如複製、改加密、加標籤、從 Glacier 還原、呼叫 Lambda
- **Storage Lens**：整個組織的儲存用量與活動分析
- **靜態網站**：S3 的網站端點不支援 HTTPS，要 HTTPS 就在前面放 CloudFront（2-2）

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 經常存取 | Standard |
| 存取模式未知、會變 | Intelligent-Tiering |
| 不常用，但要立即取得，要高可用 | Standard-IA |
| 不常用、可以重建、最便宜的即時存取 | One Zone-IA |
| 一季存取一次左右、要毫秒取回 | Glacier Instant Retrieval |
| 備份封存，可以等幾分鐘到幾小時 | Glacier Flexible Retrieval |
| 保存 7 到 10 年、幾乎不取回、最便宜 | Glacier Deep Archive |
| 防止誤刪與覆寫、要能復原 | 版本控制（加上 MFA Delete） |
| 法規要求任何人都不能刪改 | Object Lock compliance 模式 |
| 一般人不能刪，但管理員要能處理例外 | Object Lock governance 模式 |
| 另一個 Region 要有一份 | CRR |
| 複寫設定之前的物件也要複寫 | S3 Batch Replication |
| 複寫要有時間保證 | Replication Time Control |
| 沒有 AWS 憑證的使用者上傳或下載 | Presigned URL |
| 全球使用者上傳大檔案很慢 | Transfer Acceleration 加 multipart upload |
| 大量請求出現 503 | 把物件分散到多個前綴 |
| 下載費用由使用資料的一方付 | Requester Pays |
| 很多團隊共用一個 bucket，policy 太複雜 | Access point |

常見的陷阱：

- **把小檔案轉到 IA 或 Glacier**：最小計費 128 KB，加上每個物件的轉換費，可能更貴
- **剛上傳就轉到 Standard-IA**：未滿 30 天的物件不能轉，太早刪也會收滿 30 天
- **以為生命週期到期在版本控制的 bucket 會真的刪除**：只加刪除標記，舊版本還在計費
- **以為複寫會帶走既有的物件**：只複寫新物件
- **以為 governance 模式一定刪不掉**：有權限的人可以繞過，要絕對不可刪用 compliance
- **用 One Zone-IA 存唯一的一份重要資料**：AZ 毀損就沒了
- **S3 網站端點直接提供 HTTPS**：不支援，前面要 CloudFront

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 所有生命週期規則都要有前綴或標籤篩選，規則的變更走程式碼審查，先在 staging 套用 | 這次就是主控台漏填篩選條件 | 改規則變慢 |
| 照片 bucket 保留版本控制；非目前版本 30 天後永久刪除 | 誤刪有 30 天可以救；舊版本不會無限累積 | 30 天內的舊版本要付儲存費 |
| 照片：30 天後轉 Glacier Instant Retrieval，1 年後轉 Deep Archive，5 年後到期 | 收件人只在頭幾天看照片；糾紛偶爾要調一年內的照片；合約要求保存 5 年 | 一年內調照片要付取回費；Deep Archive 的照片要等 12 小時 |
| 縮圖（約 20 KB）放在獨立前綴，不做轉換 | 小於 128 KB，搬到低頻類別更貴 | 縮圖一直在 Standard |
| 簽收紀錄（JSON 與簽名）放在另一個 bucket，Object Lock compliance 模式保存 5 年 | 法律上要不可竄改；連 root 被盜也刪不掉 | 寫錯的資料也刪不掉，只能另寫更正紀錄 |
| 照片與簽收紀錄都複寫到備份帳號的 bucket，複本擁有者改成備份帳號，刪除標記不複寫 | 正式帳號被入侵或誤刪，備份帳號還有一份 | 儲存費加倍；既有物件要跑一次 Batch Replication |
| 組織層級開啟 Block Public Access，ACL 一律停用 | 不會有人把 bucket 誤設成公開 | 真的要公開的內容一律經過 CloudFront |
| 司機用 presigned URL 直接上傳，有效期 10 分鐘 | 照片不經過 API 伺服器，省頻寬也省運算 | URL 外洩的 10 分鐘內，別人也能用它上傳 |
| 照片 key 以訂單編號開頭 | 自然分散到很多前綴，不會集中在一個熱點 | 依日期找照片要靠另外的索引 |
| 資料湖的 bucket 用 Intelligent-Tiering | 分析的存取模式還不穩定（6-2） | 每個物件的監控費 |

## 練習題

### 1. 偶爾存取的封存（領域 4）

一家醫院的影像檔案要保存 10 年。上傳後的第一個月經常被調閱，之後大約一年被調閱一兩次，被調閱時醫師要立刻看到。成本要最低。應該怎麼做？

- A. 全部放在 Standard
- B. 上傳到 Standard，30 天後用生命週期轉到 Glacier Instant Retrieval
- C. 上傳到 Standard，30 天後轉到 Glacier Deep Archive
- D. 直接上傳到 One Zone-IA

<details>
<summary>答案與解析</summary>

**答案：B**

Glacier Instant Retrieval 是很少存取、但要毫秒取回的封存類別，儲存費比 Standard 與 Standard-IA 低。

- A：最貴
- C：Deep Archive 要等 12 小時，醫師不能立刻看到
- D：單一 AZ，醫療影像不能接受 AZ 毀損就消失

</details>

### 2. 存取模式不明（領域 4）

一個資料湖存放各部門上傳的檔案，有些檔案每天被讀，有些上傳後就沒人碰，而且沒人知道哪些是哪些。公司想自動降低成本，又不想讓需要的檔案取回變慢或付取回費。應該用什麼？

- A. Standard-IA
- B. Intelligent-Tiering
- C. 生命週期規則：90 天後全部轉 Glacier Flexible Retrieval
- D. One Zone-IA

<details>
<summary>答案與解析</summary>

**答案：B**

Intelligent-Tiering 依每個物件的存取紀錄自動在層之間搬移，沒有取回費，常用的物件留在 Frequent Access 層。

- A：每天被讀的檔案會付很多取回費
- C：90 天後要取回得等幾分鐘到幾小時
- D：單一 AZ，而且一樣有取回費

</details>

### 3. 不可竄改的紀錄（領域 1）

一家證券公司的交易紀錄依法要保存 7 年，期間內任何人都不能修改或刪除，包括系統管理員與 AWS 帳號的 root。應該怎麼做？

- A. 開啟版本控制與 MFA Delete
- B. 開啟 Object Lock，使用 compliance 模式，保存期間 7 年
- C. 開啟 Object Lock，使用 governance 模式
- D. 在 bucket policy 拒絕所有的 `s3:DeleteObject`

<details>
<summary>答案與解析</summary>

**答案：B**

Compliance 模式在保存期間內，任何人都不能覆寫或刪除，包括 root。

- A：root 可以用 MFA 刪除
- C：有 `s3:BypassGovernanceRetention` 權限的人可以繞過
- D：管理員可以改掉 bucket policy

</details>

### 4. 既有的物件沒有複寫（領域 2）

公司在東京的 bucket 設定了到大阪的跨 Region 複寫，兩邊都開了版本控制。新上傳的物件都出現在大阪，但設定之前就存在的幾千萬個物件沒有。應該怎麼做？

- A. 重新建立複寫規則
- B. 用 S3 Batch Replication 複寫既有的物件
- C. 開啟 Replication Time Control
- D. 開啟刪除標記複寫

<details>
<summary>答案與解析</summary>

**答案：B**

複寫只處理設定之後的新物件，既有的物件要用 Batch Replication。

- A：重建規則一樣只處理新物件
- C：RTC 是新物件複寫的時間保證
- D：與既有物件無關

</details>

### 5. 沒有憑證的上傳（領域 1）

一個手機 App 讓使用者上傳大頭照到 S3。App 不能內建任何 AWS 憑證，上傳的權限要有時間限制，照片也不要經過後端伺服器。應該怎麼做？

- A. 把 bucket 設成公開寫入
- B. 後端驗證使用者後，產生一個 PUT 的 presigned URL 給 App，App 直接上傳到 S3
- C. 在 App 裡放一組只有 `s3:PutObject` 權限的 IAM user 金鑰
- D. App 把照片傳給後端，後端再上傳

<details>
<summary>答案與解析</summary>

**答案：B**

Presigned URL 用後端的權限簽名，有期限，App 拿到後直接上傳到 S3。

- A：任何人都能寫入
- C：App 裡的金鑰會被拆出來，而且是長期憑證
- D：可行，但照片經過後端，違反要求

</details>

### 6. 全球上傳大檔案（領域 3，選兩個）

一家影音公司的 bucket 在東京，世界各地的合作夥伴要上傳數 GB 的影片檔，歐洲與美洲的上傳很慢，而且常常中斷後要整個重傳。應該做哪兩件事？（選兩個）

- A. 開啟 S3 Transfer Acceleration
- B. 使用 multipart upload
- C. 在每個大洲建立一個 bucket，再用 CRR 複寫回東京
- D. 改用 One Zone-IA
- E. 在 bucket 前面放 CloudFront 並開啟快取

<details>
<summary>答案與解析</summary>

**答案：A、B**

Transfer Acceleration 讓上傳先進到最近的邊緣節點，再走 AWS 的骨幹網路；multipart upload 讓大檔案平行上傳，中斷時只重傳失敗的分段。

- C：可行但複雜，多了儲存與複寫費用
- D：儲存類別與上傳速度無關
- E：快取是給下載用的

</details>

### 7. 防誤刪（領域 2）

一個 bucket 存放公司的設計文件，常有人不小心覆寫或刪掉檔案。公司要能還原到之前的內容，同時控制儲存成本。應該怎麼做？

- A. 開啟版本控制，並用生命週期規則在 90 天後刪除非目前版本
- B. 每天用 Lambda 複製整個 bucket 到另一個 bucket
- C. 開啟 Object Lock compliance 模式
- D. 開啟 S3 Transfer Acceleration

<details>
<summary>答案與解析</summary>

**答案：A**

版本控制讓覆寫與刪除都能還原；生命週期清掉 90 天前的舊版本，避免成本無限增加。

- B：最多只能還原到一天前，而且每天複製整個 bucket 很貴
- C：compliance 模式讓文件在保存期間內不能更新與刪除，不符合日常使用
- D：與誤刪無關

</details>

### 8. 503 Slow Down（領域 3）

一個分析工作每秒從 S3 讀取數萬個小物件，所有物件都放在 `logs/` 這一個前綴下。工作常收到 503 Slow Down。應該怎麼做？

- A. 改用 Glacier Instant Retrieval
- B. 把物件分散到多個前綴，例如依日期與服務名稱
- C. 開啟 Transfer Acceleration
- D. 開啟版本控制

<details>
<summary>答案與解析</summary>

**答案：B**

S3 的請求速率以前綴計算，分散到多個前綴，總吞吐量就能倍數增加。

- A：儲存類別與請求速率上限無關，還多了取回費
- C：加速的是遠距離傳輸
- D：與請求速率無關

</details>

照片與紀錄都放進 S3 了，但不是所有資料都適合物件儲存：資料庫要低延遲的區塊儲存，收購來的倉儲業者還有一台 Windows 檔案伺服器。下一篇：[區塊與檔案儲存](/post/aws/block-file-storage/)。

## 參考資料

- Amazon S3 User Guide：[What is Amazon S3?](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html)、[Understanding and managing storage classes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html)、[How S3 Intelligent-Tiering works](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intelligent-tiering-overview.html)、[Understanding archive retrieval options](https://docs.aws.amazon.com/AmazonS3/latest/userguide/restoring-objects-retrieval-options.html)、[Transitioning objects using S3 Lifecycle](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-transition-general-considerations.html)、[Expiring objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html)、[Uploading objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html)、[Multipart upload](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html)、[Retaining multiple versions of objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html)、[Configuring MFA delete](https://docs.aws.amazon.com/AmazonS3/latest/userguide/MultiFactorAuthenticationDelete.html)、[Locking objects with Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html)、[Replicating objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication.html)、[What does Amazon S3 replicate?](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication-what-is-isnot-replicated.html)、[Blocking public access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html)、[Controlling ownership of objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html)、[Sharing objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html)、[Optimizing performance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html)、[Transfer Acceleration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/transfer-acceleration.html)、[Event notifications](https://docs.aws.amazon.com/AmazonS3/latest/userguide/EventNotifications.html)、[S3 Batch Operations](https://docs.aws.amazon.com/AmazonS3/latest/userguide/batch-ops.html)、[S3 Express One Zone](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-express-one-zone.html)、[Website endpoints](https://docs.aws.amazon.com/AmazonS3/latest/userguide/WebsiteEndpoints.html)
- AWS SDK for Java 2.x Developer Guide，[Work with Amazon S3 pre-signed URLs](https://docs.aws.amazon.com/sdk-for-java/latest/developer-guide/examples-s3-presign.html)
