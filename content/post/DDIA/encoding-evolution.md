---
title: "編碼與演化：向前與向後相容，JSON、Protobuf、Avro 與資料流經的四條路"
date: 2026-12-04
draft: false
author: Bill.Lin
description: "DDIA 系列 Part 1-3：從司機 App 改版時新舊格式互相讀不懂說起，說明向前與向後相容、JSON 的陷阱、Protobuf 與 Avro 的演化規則，以及資料經過資料庫、服務、工作流程與訊息時各要哪種相容"
categories: ["DDIA"]
tags: ["DDIA", "Schema Evolution", "Protocol Buffers", "Avro", "JSON"]
---

> **DDIA 系列** Part 1-3｜上一篇：[資料模型與查詢](/post/ddia/data-models/)｜下一篇：[複製](/post/ddia/replication/)｜[系列地圖](/post/ddia/data-system-tradeoffs/#系列地圖)
>
> 建議先讀：[1-2 資料模型與查詢](/post/ddia/data-models/)。Protobuf 與 API 版本的實作見 System Design 系列的 [REST、gRPC 與 GraphQL](/post/systemdesign/rest-grpc-graphql/)；schema registry 的相容性檢查見 [大規模測試](/post/systemdesign/testing-at-scale/)；資料表的 expand–contract 見 [CI/CD 與部署](/post/systemdesign/cicd-deployment/)。

## 精華

第二年下半，物流平台的司機 App 推出新版，送達時要拍簽收照片。App 商店的更新要好幾週才會普及，有些司機的手機根本不會自動更新；後端則是滾動部署，每次都有一段時間新舊版本同時在跑。

```diagram
title: 司機 App 改版的那兩週
actors: OLD 舊版 App | NEW 新版 App | API 掃描 API | DB PostgreSQL | SYN 搜尋同步
NEW -> API: 送達，附簽收照片
  新版 App 在送達掃描裡多帶兩個欄位：簽收照片的檔案 key 與定位精度。掃描 API 先換成新版，認得這兩個欄位。
API -> DB: 寫入新格式事件
  掃描事件的內容以 JSON 存在事件表裡（1-2 定下的記錄系統）。
OLD -> API: 送達，沒有照片
  還沒更新的司機照舊送出沒有照片的掃描。
API --> OLD: 400 缺少照片 [danger]
  新版 API 把照片設成必填，舊版 App 的送達全部被拒。App 把失敗的掃描存在手機裡重送，越積越多。這是新程式讀不懂舊資料：向後相容出了問題。
DB -> SYN: 讀到新格式事件
  把事件同步到客服搜尋的服務還是舊版。它用 Jackson 2 的預設設定解析事件，遇到不認得的欄位就丟例外。
pause SYN: 卡在同一筆事件 [danger]
  它在同一筆事件上不斷重試，後面的事件全部停住，客服搜尋到的狀態停在兩小時前。這是舊程式讀不懂新資料：向前相容出了問題。
API --> OLD: 照片改成選填 [ok]
  修正：照片改成選填，沒有照片的送達另外標記，由站點補拍。
SYN -> DB: 略過不認得的欄位 [ok]
  同步服務改成略過不認得的欄位。事後平台組定下規則：新程式要讀得懂舊資料，舊程式也要讀得懂新資料，因為兩種版本一定會同時在線上。
```

這一篇的精華：

- **新舊版本一定會並存**：滾動部署、行動 App 的更新、回退、還有幾年前寫進資料庫的資料。所以相容要兩個方向：**向後相容**是新程式讀得懂舊資料，**向前相容**是舊程式讀得懂新資料
- **向前相容的關鍵是看不懂的欄位**：不能因此壞掉，也不能在寫回時把它弄丟
- **格式決定演化的規則**：JSON 靠讀寫雙方的默契；Protobuf 靠欄位編號；Avro 靠讀取時拿到寫入者的 schema。Java 內建的序列化只適合留在同一個程序裡
- **資料流經哪條路，決定要哪個方向的相容**：資料庫、服務呼叫、工作流程、訊息，各自有不同的寫入者、讀取者與時間差

## 重點

### 兩個方向的相容

| | 向後相容 | 向前相容 |
|---|---|---|
| 意思 | 新程式讀舊資料 | 舊程式讀新資料 |
| 什麼時候發生 | 新版上線後，讀到舊版寫的資料、舊版 App 送來的請求 | 滾動部署時舊節點還在跑、部署後回退、舊版 App 收到新版伺服器的回應 |
| 通常怎麼做 | 新欄位要有預設值，讀到沒有這個欄位的舊資料時用 | 忽略不認得的欄位，寫回時保留它們；要刪的欄位，舊程式得能處理它不見 |
| 比較難的是 | 量大：要能讀所有還存在的舊格式 | 要事先寫好：舊程式已經部署了，不能再改 |

向後相容比較容易，因為寫新程式的人知道舊格式長什麼樣；向前相容要靠舊程式**事先**就寫成「看不懂也沒關係」。

### 語言內建的序列化

Java 的 `Serializable`、Python 的 pickle 用起來最省事，但問題很多：

- **綁死語言**：別的語言讀不了，系統之間就被綁在同一種語言上
- **資安**：反序列化時會依資料內容建立任意的類別，讀到攻擊者控制的資料就可能被執行任意程式碼（CWE-502：Deserialization of Untrusted Data）
- **版本**：class 改了，`serialVersionUID` 對不上，反序列化就丟 `InvalidClassException`；沒有新舊版本互讀的規則
- **效能與大小**：都不是設計目標

原則：只留在同一個程序、同一個版本裡用。存進快取、資料庫、送到網路上的資料，都用有明確格式的編碼。

### JSON、XML、CSV

文字格式人看得懂，各語言都能讀，是系統之間交換資料最常見的格式。它們的問題在細節：

- **數字**：JSON 不區分整數與浮點數，也沒規定精度。RFC 8259 指出，只有 ±(2⁵³−1) 以內的整數能確定在各實作之間一致；JavaScript 的 `Number` 就是雙精度浮點數，超過 `Number.MAX_SAFE_INTEGER`（9,007,199,254,740,991）的整數會被悄悄改掉。64 位元的 ID 要用字串傳，Protobuf 的 JSON 對應也把 `int64` 編成字串
- **二進位資料**：只能用 Base64 包起來，每 3 個位元組變成 4 個字元，大了三分之一
- **schema 是選用的**：JSON Schema 可以描述格式，但預設是**開放的**：沒有列出的欄位也允許（`additionalProperties` 預設允許）。開放對向前相容是好事；設成 `false` 的封閉 schema，舊程式一看到新欄位就拒絕
- **CSV 沒有 schema**：欄位的意義全靠順序與默契，逗號與換行的跳脫各家不一

MessagePack、CBOR、BSON 這類二進位 JSON 比較小、解析比較快，但每一筆資料仍然帶著所有欄位名稱，省得有限。

### Protocol Buffers：欄位編號就是身分

Protobuf 先用 `.proto` 定義 schema，再產生各語言的程式碼。編碼後的資料裡**沒有欄位名稱**，只有欄位編號、型別與值。演化規則全部圍繞著編號：

- **新增欄位**：用新的編號。舊程式讀到不認得的編號就跳過；proto3 解析時會保留未知欄位，序列化時再寫出去，所以經過舊程式轉手也不會弄丟
- **刪除欄位**：把編號與名稱標記成 `reserved`，**永遠不能重用**。重用會讓新舊程式把同一段資料解讀成不同的意義，而且不會報錯
- **改名**：二進位格式不受影響，因為資料裡只有編號；但 Protobuf 的 JSON 格式用的是欄位名稱，改名就不相容
- **改型別**：`int32`、`int64`、`uint32`、`uint64`、`bool` 之間互相相容，但數值放不下時會像 C++ 轉型一樣被截斷
- **沒有必填**：proto3 讀不到的欄位就是預設值（0、空字串），分不出「沒送」和「送了 0」；要分辨就宣告成 `optional`

編號 1 到 15 的欄位標頭只佔一個位元組，留給最常出現的欄位；編號上限是 536,870,911，其中 19,000 到 19,999 保留給 Protobuf 自己。

### Avro：用寫入者的 schema 解讀

Avro 的資料裡連欄位編號都沒有，只有依 schema 順序排好的值，所以**一定要拿到寫入時用的 schema 才能解碼**。讀取的一方可以有自己的 schema，兩者不必相同；讀取時做 schema resolution：

- 欄位**依名稱比對**，順序可以不同
- 寫入者有、讀取者沒有的欄位：忽略
- 讀取者有、寫入者沒有的欄位：用讀取者 schema 裡的預設值；沒有預設值就是錯誤
- 改名：讀取者用別名（aliases）對應舊名稱

所以 Avro 的規則是：**只新增或刪除有預設值的欄位**。寫入者的 schema 從哪裡來，依情境而定：

- **大檔案**：object container file 的檔頭存一份 schema，之後幾百萬筆都用它
- **資料庫裡的紀錄**：每筆帶一個 schema 版本號，版本對應的 schema 另外存
- **Kafka 訊息**：Confluent 的格式是一個位元組的 0，接著 4 個位元組的 schema ID，讀取者用 ID 向 schema registry 拿 schema
- **網路連線**：建立連線時雙方交換 schema

Avro 的強項是 **schema 可以由程式產生**：把資料庫的表結構直接轉成 Avro schema，欄位依名稱對應，不必像 Protobuf 那樣有人手動分配編號。

### 格式比較

| 格式 | 資料裡帶什麼 | 新增欄位 | 刪除欄位 | 改名 | 常見事故 |
|---|---|---|---|---|---|
| Java 序列化 | class 名稱與欄位 | 看 `serialVersionUID` | 看 `serialVersionUID` | 不行 | 部署後讀不了舊資料；反序列化漏洞 |
| JSON | 欄位名稱與值 | 讀取者要忽略不認得的欄位 | 讀取者要能處理缺少 | 等於刪除再新增 | 大整數被改掉；寫回時丟掉新欄位 |
| Protobuf | 欄位編號、型別與值 | 用新的編號 | `reserved`，不能重用 | 二進位沒影響 | 重用編號 |
| Avro | 只有值 | 要有預設值 | 要有預設值 | 讀取者用別名 | 找不到寫入者的 schema |

有 schema 的二進位格式還有幾個好處：資料比較小；schema 本身就是文件，而且永遠和程式一致；部署前就能自動檢查新 schema 和舊的相不相容。Schema registry 預設的相容模式是 `BACKWARD`：新 schema 讀得懂上一版寫的資料，所以要**先升級消費者**，再讓生產者寫新格式；`FORWARD` 則反過來先升級生產者。

### 資料流經的四條路

誰寫、誰讀、相差多久，決定了要哪個方向的相容。

**1. 經過資料庫**

寫進資料庫，等於寫一封信給未來的自己。資料比程式活得久：五年前寫的紀錄，今天的程式還要讀得懂。

- **滾動部署時**：新版寫進去的資料，可能馬上被還沒更新的舊版讀到，所以資料庫裡的資料也要向前相容
- **讀出、修改、寫回**：舊程式把一筆資料讀成舊版的物件，改一個欄位再整筆寫回，新版加的欄位就不見了。這是最常見、也最不容易察覺的向前相容事故
- **不必全部改寫**：加欄位時讓舊資料讀成 null 或預設值（1-2 的複查情境 4），讀到舊格式時再補；真的要重寫幾億筆資料，成本很高
- **封存**：備份與匯出到資料倉儲時，可以一次全部用最新的 schema 編碼。Avro 的 container file 與 Parquet 都把 schema 存在檔案裡，幾年後還讀得懂

**2. 經過服務呼叫**

REST 與 RPC 讓遠端呼叫看起來像本地函式，但網路呼叫和本地呼叫本質上不同：

- 本地呼叫不是成功就是失敗；網路呼叫還可能**逾時**，而且不知道對方到底做了沒有
- 重試可能讓同一個動作做兩次，所以要有冪等性（見 [冪等性與 Idempotency Key](/post/systemdesign/idempotency-key/)、[Timeout、Retry 與 Backoff](/post/systemdesign/timeout-retry-backoff/)）
- 延遲不固定；參數要先編碼成位元組；兩端可能是不同的語言，型別要對得上

相容性上，通常伺服器先升級，用戶端後升級：**請求要向後相容**（新伺服器讀舊用戶端的請求），**回應要向前相容**（舊用戶端讀新伺服器的回應）。對外的 API 無法強迫用戶端升級，往往要同時維護好幾個版本：版本可以放在網址、header，或在伺服器端記住每個帳號用哪一版。服務怎麼找到彼此、流量怎麼分配，見 [服務發現](/post/systemdesign/service-discovery/) 與 [負載平衡](/post/systemdesign/load-balancing/)。

**3. 經過工作流程**

一個流程有好幾步（扣款、出貨、通知），中途任何一台機器都可能當掉。**持久化執行**（durable execution，例如 Temporal、Restate）的做法是：引擎記下每一步的結果；機器當掉後，換一台重新執行流程的程式碼，已經完成的步驟直接從紀錄拿結果，不再呼叫一次。

- **流程的程式碼必須是確定性的**：重新執行時要走出一模一樣的路徑，所以不能直接用亂數、目前時間，也不能在流程裡直接呼叫外部系統
- **改流程的程式碼要分版本**：進行中的流程是用舊程式碼記錄的，新程式碼重新執行時走出不同的路徑就會失敗。Temporal 的 Java SDK 用 `Workflow.getVersion` 讓新舊路徑並存
- **步驟仍可能執行兩次**：步驟做完了、結果還沒記下來就當機，就會再做一次，所以呼叫外部系統要帶冪等鍵

跨服務的長流程與補償見 [Saga 與 Outbox](/post/systemdesign/saga-outbox/)。

**4. 經過訊息**

訊息代理（message broker）在生產者與消費者之間：可以緩衝、重送、一對多廣播，雙方各自部署、互不等待。

- 生產者與消費者各自升級，所以新舊格式的訊息一定會混在一起
- Kafka 會保留訊息，消費者重新讀取時，可能讀到好幾個月前的舊格式
- 消費者讀了訊息、加工後再發出去，要保留它不認得的欄位，否則下游會收不到
- Actor 框架（Akka、Orleans、Erlang/OTP）的訊息在節點之間傳遞，滾動升級時也有同樣的問題

投遞語意與重複消費見 [Pub/Sub 與投遞語意](/post/systemdesign/pubsub-delivery-semantics/)。

## 架構

### 真實系統怎麼處理演化

| 系統 | schema 在哪裡 | 演化規則 | 值得知道的細節 |
|---|---|---|---|
| Protobuf / gRPC | `.proto` 檔，編譯進程式 | 依欄位編號 | proto3 會保留未知欄位；JSON 格式依欄位名稱 |
| Avro + Confluent Schema Registry | registry，訊息帶 4 位元組的 schema ID | 依名稱比對，靠預設值 | 預設 `BACKWARD`，先升級消費者 |
| JSON + OpenAPI / JSON Schema | API 文件或 schema 檔 | 靠讀寫雙方的規則 | JSON Schema 預設允許額外欄位 |
| Parquet | 檔案的 footer | 依讀取的引擎而定 | 封存幾年後仍讀得懂 |
| Temporal | 流程的程式碼與事件歷史 | 確定性重新執行 | 改流程用 `Workflow.getVersion` |
| Jackson | Java 類別 | 依欄位名稱 | `FAIL_ON_UNKNOWN_PROPERTIES` 在 Jackson 2 預設開啟，Jackson 3 起預設關閉 |

最後一列就是這次事故的一半原因：搜尋同步服務還在用 Jackson 2 的預設設定。

### 物流平台的決定

| 資料流 | 寫入與讀取 | 決定 |
|---|---|---|
| 司機 App → 掃描 API | App 版本會落後幾週到幾個月 | 維持 JSON。新欄位一律選填；App 每個請求帶版本號，API 記錄各版本的流量；最舊支援的版本由 API 決定，低於它就要求更新 |
| 掃描事件（資料庫） | 寫一次，讀很多年 | 事件帶 `schema_version`；讀取的程式能處理所有還存在的版本；新格式的部署順序是先讀取者、再寫入者 |
| 內部服務之間 | 各團隊各自部署 | gRPC + Protobuf；CI 檢查欄位編號沒有被刪除或重用 |
| 商家 API | 無法強迫商家升級 | REST + OpenAPI；只加選填欄位不升版，不相容的變更才開新版本；ID 一律用字串 |
| 封存與分析 | 幾年後才讀 | 匯出成 Parquet，schema 跟著檔案走 |

為什麼不把司機 App 也換成 Protobuf？這次的事故不是格式造成的：照片設成必填、遇到未知欄位就失敗，換成 Protobuf 一樣會犯。App 與 API 之間的流量不大，JSON 除錯方便，先把規則訂清楚、加上相容性測試，比換格式划算。

## 複查情境

### 1. 查件頁的包裹 ID 對不上（物流）

平台把包裹 ID 換成 64 位元的分散式 ID（見 [分散式 ID](/post/systemdesign/distributed-id/)）。上線後，查件網頁偶爾顯示別人的包裹，或查不到；同一個 API 用 Postman 呼叫卻完全正確。

<details>
<summary>參考答案</summary>

API 回傳的 JSON 裡，ID 是一個數字。瀏覽器的 `JSON.parse` 把它解析成 JavaScript 的 `Number`，也就是雙精度浮點數，超過 2⁵³ 的整數會被捨入成最接近的可表示值，前端拿這個被改掉的 ID 去查，就查到別的包裹或查不到。Postman 顯示的是原始文字，所以看起來沒問題。

修法：對外的 JSON 一律把 64 位元 ID 編成字串。Protobuf 的 JSON 對應也是這樣處理 `int64` 的。

</details>

### 2. 部署之後快取全部讀不出來（電子錢包）

錢包把會員資料用 Java 內建序列化存進 Redis。某次替會員類別加了一個欄位，部署時大量出現 `InvalidClassException`，資料庫的讀取量瞬間翻了幾倍。

<details>
<summary>參考答案</summary>

類別沒有明確宣告 `serialVersionUID`，改了欄位後自動計算的值就變了，新版程式讀不了舊版寫的快取；滾動部署期間，舊版程式也讀不了新版寫的。每一次讀取都失敗、改查資料庫，就是一次快取雪崩。

修法：快取用 JSON 或 Protobuf 這類有明確規則的格式，新欄位可以缺少、未知欄位可以忽略；格式不相容的變更，就把版本號放進 key，讓新舊版本各讀各的。另外，Redis 被入侵時，Java 反序列化也是一條執行任意程式碼的路（CWE-502）。

</details>

### 3. 客服改了地址，指定時段不見了（物流）

商家 API 加了「指定送達時段」，存在商家原始訂單的 `jsonb` 裡（1-2）。之後陸續有收件人抱怨：明明指定了晚上送，卻在白天送來。查下來，這些訂單都被客服改過地址。

<details>
<summary>參考答案</summary>

客服後台是舊版程式：它把訂單 JSON 讀成舊的 Java 類別，改了地址，再把整個物件序列化寫回去。舊類別沒有「指定送達時段」這個欄位，讀的時候被忽略，寫的時候就不見了。忽略未知欄位讓它不會壞掉，但還不夠，寫回時要保留：

```java
public class MerchantOrder {
    private String address;
    private final Map<String, Object> unknownFields = new LinkedHashMap<>();

    @JsonAnySetter
    public void putUnknownField(String name, Object value) {
        unknownFields.put(name, value);
    }

    @JsonAnyGetter
    public Map<String, Object> getUnknownFields() {
        return unknownFields;
    }

    // address 的 getter / setter 省略
}
```

更直接的做法是只更新要改的欄位，例如 PostgreSQL 的 `jsonb_set`，不要整份寫回。Protobuf 的 proto3 預設就會保留未知欄位。

</details>

### 4. 機車突然一直回報過熱（共享機車）

車機回報用 Protobuf。半年前，工程師刪掉了不再使用的欄位 7（定位精度）；這次新增電池溫度，又用了編號 7。新韌體推送的第二天，營運發現上千台還沒更新的車被判定電池過熱、自動停用。

<details>
<summary>參考答案</summary>

舊韌體還在用欄位 7 送定位精度。新的伺服器把這個數值解讀成電池溫度，兩者型別相同，解碼不會報錯，只是意義完全錯了。

刪除欄位時要把編號與名稱保留下來，讓編譯器擋住重用：

```proto
message Telemetry {
  reserved 7;
  reserved "gps_accuracy";
  float battery_temp = 12;
}
```

再在 CI 加上相容性檢查，比對新舊 `.proto`，編號被刪除或重用就不讓合併。

</details>

### 5. Schema registry 拒絕了新 schema（共享機車）

騎乘事件用 Avro 送進 Kafka，registry 用預設的相容模式。工程師在騎乘事件加了一個必要的欄位 `promo_code`，註冊新 schema 時被拒絕。工程師想把相容模式改成 `NONE` 先上線。

<details>
<summary>參考答案</summary>

預設的 `BACKWARD` 要求新 schema 讀得懂上一版寫的資料。舊事件沒有 `promo_code`，新 schema 又沒給預設值，讀舊資料時就會失敗，所以 registry 拒絕。改成 `NONE` 等於把錯誤留到正式環境，消費者重新讀取舊事件時就會爆。

修法：給 `promo_code` 預設值（例如宣告成 `["null", "string"]` 的 union，預設 `null`）。部署順序也照 `BACKWARD` 的要求：先升級消費者，再讓生產者寫新格式。

</details>

### 6. 進行中的退款流程全部失敗（電子錢包）

退款用 Temporal 的流程執行。為了防詐，工程師在流程最前面加了一個風控檢查的步驟，部署後，所有部署前就開始的退款流程都卡住，錯誤是 nondeterminism。

<details>
<summary>參考答案</summary>

進行中的流程被重新執行時，新的程式碼第一步要做風控檢查，事件歷史裡記錄的第一步卻是舊的步驟，兩者對不上，引擎就判定為非確定性錯誤。

修法：用版本讓新舊路徑並存，舊流程照舊路徑走完，新流程才做風控：

```java
int version = Workflow.getVersion("fraud-check", Workflow.DEFAULT_VERSION, 1);
if (version >= 1) {
    activities.checkFraud(refundId);
}
activities.refund(refundId);
```

等舊的流程都結束了，再移除舊路徑。另外，`refund` 這類呼叫外部系統的步驟可能執行不只一次，要帶冪等鍵。

</details>

## 設計：共享機車的車機通訊格式

條件（虛構）：

- 2 萬輛車，車機透過行動網路連線，流量按量計費
- 韌體用 OTA 分批更新，從第一台到最後一台要六週；訊號差的車可能落後好幾個版本
- 車機往伺服器送位置、電量與事件；伺服器往車機送解鎖、上鎖、響鈴、限速等指令
- 新車款多了安全帽鎖，舊車沒有
- 解鎖要和扣款綁在一起：先預授權，再解鎖；解鎖失敗要取消預授權

題目：選什麼編碼？兩個方向各需要哪種相容？新指令怎麼送到舊韌體？解鎖流程怎麼做才不會扣了錢卻沒解鎖？

<details>
<summary>參考解</summary>

**編碼：Protobuf**

- 流量要錢，Protobuf 比 JSON 小很多；有 schema，演化規則明確
- 欄位編號的規則寫進 CI：只新增、刪除就 `reserved`、絕不重用

**車機到伺服器：向後相容**

- 伺服器要讀得懂路上所有還在跑的韌體版本，所以伺服器一定先部署，韌體後推
- 車機連線時先送一則握手訊息：韌體版本與**能力清單**（有沒有安全帽鎖、支援哪些指令）
- 伺服器記錄每個韌體版本的車輛數；低於最舊支援版本的車下架，由維修人員更新

**伺服器到車機：向前相容**

- 舊韌體會收到新版伺服器送來的訊息，所以要忽略不認得的欄位
- 新指令不靠舊韌體「忽略」：伺服器依能力清單決定能不能送，不支援就不送。指令用 `oneof`，舊韌體收到不認得的指令時，回覆「不支援」，而不是默默不做
- 判斷依據是能力清單，不是版本號：同一個韌體版本可能裝在不同的硬體上

**解鎖流程：持久化執行**

- 流程：預授權 → 送解鎖指令 → 等車機確認（設逾時）→ 成功就開始計費，失敗或逾時就取消預授權
- 每個指令帶唯一 ID，車機記住最近處理過的 ID，重送時不會解鎖兩次；預授權與取消也都帶冪等鍵
- 改流程時用版本讓進行中的流程走完舊路徑

**條件改變時**

- 車隊只有幾百台、流量不計費：JSON 就夠了，除錯比較方便
- 同時採購好幾家的車機：定義一份平台自己的 schema，每家車機一個轉接層，各家的格式不進核心系統
- 法規要求保存原始回報好幾年：原始訊息連同 schema 版本一起封存，幾年後還能解碼

</details>

格式能演化之後，下一個問題來自硬體：主資料庫的機器在一個週日凌晨當機，一主一備的備援機接手了，但最後幾秒的掃描不見了。Part 2 進入多台機器，下一篇：[複製](/post/ddia/replication/)，從這次故障切換說起。

## 參考資料

- Martin Kleppmann、Chris Riccomini，[*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/)，O'Reilly，2026，第 5 章（延伸閱讀；社群中譯：[第 5 章](https://ddia.vonng.com/ch5/)）
- IETF，[RFC 8259: The JavaScript Object Notation (JSON) Data Interchange Format](https://www.rfc-editor.org/rfc/rfc8259#section-6)，第 6 節（數字）
- MDN，[Number.MAX_SAFE_INTEGER](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Number/MAX_SAFE_INTEGER)
- JSON Schema，[Understanding JSON Schema: object（additionalProperties）](https://json-schema.org/understanding-json-schema/reference/object#additionalproperties)
- Protocol Buffers，[Language Guide (proto 3)](https://protobuf.dev/programming-guides/proto3/)、[ProtoJSON Format](https://protobuf.dev/programming-guides/json/)
- Apache Avro，[Specification 1.12.0](https://avro.apache.org/docs/1.12.0/specification/)（Schema Resolution、Aliases、Object Container Files）
- Confluent，[Schema Evolution and Compatibility](https://docs.confluent.io/platform/current/schema-registry/fundamentals/schema-evolution.html)、[Formats, Serializers, and Deserializers（wire format）](https://docs.confluent.io/platform/current/schema-registry/fundamentals/serdes-develop/index.html)
- MITRE，[CWE-502: Deserialization of Untrusted Data](https://cwe.mitre.org/data/definitions/502.html)
- Java SE 21，[`java.io.Serializable`](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/io/Serializable.html)
- Jackson，[Jackson Release 3.0](https://github.com/FasterXML/jackson/wiki/Jackson-Release-3.0)（預設值的變更）
- Temporal，[Workflow Definition: Deterministic constraints](https://docs.temporal.io/workflow-definition#deterministic-constraints)、[Versioning (Java SDK)](https://docs.temporal.io/develop/java/versioning)
