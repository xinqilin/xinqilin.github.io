---
title: "訊息與串流：SQS 的可見性逾時與 DLQ、SNS 扇出、EventBridge、Kinesis，以及 MSK 與 Amazon MQ"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 6-1：從重複送出的簽收通知說起，整理 SQS 的可見性逾時、FIFO 與 DLQ，SNS 扇出、EventBridge、Kinesis 與 Firehose，以及 MSK 與 Amazon MQ"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon SQS", "Amazon SNS", "Amazon Kinesis"]
---

> **AWS SAA 系列** Part 6-1｜上一篇：[DynamoDB 與快取](/post/aws/dynamodb-caching/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[3-2 容器與無伺服器](/post/aws/containers-serverless/)（簽收 Lambda 改送 SQS 的由來）。佇列與 log 兩種訊息模型的原理見 DDIA 系列的 [串流處理與 CDC](/post/ddia/stream-processing-cdc/)，重複訊息怎麼處理見 System Design 系列的 [Idempotency Key](/post/systemdesign/idempotency-key/)；這篇只講 AWS 的選項。

## 精華

3-2 之後，簽收 Lambda 不再直接寫資料庫，改送一則訊息到 SQS。訂單服務從佇列取出訊息，更新訂單狀態，再呼叫電商合作夥伴的 webhook 通知對方。

```diagram
title: 同一則簽收，電商收到三次
actors: L 簽收 Lambda | Q 簽收佇列 | C 訂單服務 | P 電商系統
L -> Q: 送出簽收事件
Q --> C: 取出訊息
note Q: 30 秒內不給別人看
  可見性逾時是預設的 30 秒：訊息被取走後隱藏 30 秒，期間沒被刪除，就會重新出現在佇列裡。
C -> P: 通知已簽收
note P: 回應要 40 秒 [danger]
  雙 11 晚上電商的系統很忙，webhook 每次要 40 秒才回應。訂單服務在等回應，還沒刪除訊息。
note Q: 訊息重新出現 [danger]
Q --> C: 另一個實例又取出 [danger]
C -> P: 再通知一次 [danger]
  第一個實例還在等，訊息已經被另一個實例取走，電商收到第二次、第三次通知，每收到一次就寄一封「確認收貨」信給買家。同一個佇列裡排在後面的簽收也被拖住，訂單狀態晚了半小時才更新。
note C: 一個佇列只做一件事 [ok]
  修正：簽收事件改送 SNS topic，扇出到三個 SQS 佇列（更新訂單、通知收件人、通知電商），各自設定可見性逾時與 DLQ；消費者用事件 ID 去重。
```

- **四種模型**：SQS 是佇列，一則訊息給一個消費者；SNS 是發布訂閱，推給所有訂閱者；EventBridge 是事件匯流排，依規則路由；Kinesis 是串流，多個消費者各自讀、可以重播
- **可見性逾時要比處理時間長**：否則訊息重新出現，被處理兩次
- **標準佇列至少送一次、順序盡力而為**：要嚴格順序與去重，用 FIFO
- **一直失敗的訊息送到 DLQ**：不要讓它無限重試
- **SNS 加 SQS 扇出**：一個事件給多個系統，每個系統用自己的佇列、自己的速度
- **已經在用 Kafka 或 JMS 的應用程式**：搬上來用 MSK 或 Amazon MQ，不必改寫

## 重點

### 四種模型

| | SQS | SNS | EventBridge | Kinesis Data Streams |
|---|---|---|---|---|
| 模型 | 佇列 | 發布訂閱 | 事件匯流排 | 串流（log） |
| 一則訊息給誰 | 一個消費者 | 所有訂閱者 | 所有規則比對成功的目標 | 每個消費者各讀一次 |
| 怎麼拿到 | 消費者輪詢 | 推送 | 推送 | 消費者讀 shard |
| 保留 | 1 分鐘到 14 天 | 不保留，送不出去就重試，最後進 DLQ | 不保留，可以 archive 後 replay | 24 小時到 365 天，可以重播 |
| 順序 | FIFO 佇列在同一個 message group 內 | FIFO topic | 不保證 | 同一個 shard 內 |
| 適合 | 解耦、削峰、分派工作 | 一對多通知、扇出 | AWS 服務事件、SaaS 事件、依內容路由、排程 | 大量即時資料、多個消費者、重播 |

### SQS

| | 標準佇列 | FIFO 佇列 |
|---|---|---|
| 傳遞 | 至少一次，偶爾重複 | 恰好處理一次：5 分鐘的去重間隔內，相同去重 ID 的訊息只收一次 |
| 順序 | 盡力而為 | 同一個 message group 內嚴格依序 |
| 吞吐量 | 幾乎無限 | 每秒 300 次 API 呼叫，批次 3,000 則訊息；高吞吐量模式更高 |
| 名稱 | 任意 | 必須以 `.fifo` 結尾 |

| 設定 | 範圍與預設 |
|---|---|
| 訊息大小 | 最大 1 MiB（考題常見 256 KB）；更大的放 S3，用 Extended Client Library（最大 2 GB） |
| 保留期間 | 1 分鐘到 14 天，預設 4 天 |
| 可見性逾時 | 0 秒到 12 小時，預設 30 秒 |
| 長輪詢 | 最長等 20 秒；減少空回應與請求費用 |
| 延遲佇列 | 0 到 15 分鐘 |

**可見性逾時**：消費者取走訊息後，訊息對其他消費者隱藏一段時間；處理完要明確刪除，否則逾時後訊息重新出現，可能被另一個消費者取走。處理時間不固定時，用 `ChangeMessageVisibility` 在處理中延長。Lambda 讀 SQS 時，AWS 建議佇列的可見性逾時至少是函式逾時的 6 倍。

**DLQ**：訊息被取走的次數超過 `maxReceiveCount` 就移到 DLQ。DLQ 必須和來源佇列在同一個帳號與 Region；保留期間要比來源長，否則訊息可能在 DLQ 裡過期；修好之後可以 redrive 回來源佇列。

**擴展消費者**：EC2 上的消費者用 Auto Scaling 依佇列裡待處理的訊息數擴展（3-1）；Lambda 讀 SQS 時自動擴展，預設一次取 10 則，可以回報部分失敗，只重試失敗的那幾則（3-2）。

通知電商的消費者，長輪詢、處理完才刪除、用事件 ID 去重：

```java
public record PartnerNotifyConsumer(SqsClient sqs, String queueUrl,
                                    ProcessedEvents processed, PartnerWebhook webhook) {

    public void pollOnce() {
        ReceiveMessageRequest receive = ReceiveMessageRequest.builder()
                .queueUrl(queueUrl)
                .maxNumberOfMessages(10)
                .waitTimeSeconds(20)
                .build();

        for (Message message : sqs.receiveMessage(receive).messages()) {
            SignedEvent event = SignedEvent.parse(message.body());
            if (!processed.contains(event.eventId())) {
                webhook.notifySigned(event);      // 失敗就丟出例外，訊息不刪除，之後重試或進 DLQ
                processed.add(event.eventId());
            }
            sqs.deleteMessage(DeleteMessageRequest.builder()
                    .queueUrl(queueUrl)
                    .receiptHandle(message.receiptHandle())
                    .build());
        }
    }
}
```

呼叫 webhook 成功、還沒記錄就當機的話，仍然會重送一次，所以電商那邊也要能去重；這段程式擋掉的是可見性逾時與重試造成的大部分重複。

### SNS

- **訂閱者**：SQS、Lambda、HTTP/HTTPS、Email、SMS、行動推播、Firehose
- **扇出**：一個 topic 訂閱多個 SQS 佇列，每個系統從自己的佇列以自己的速度處理；某個系統當機，訊息留在它的佇列裡
- **Filter policy**：每個訂閱只收符合條件的訊息，條件可以比對 message attributes（預設）或 JSON 的訊息內容
- **FIFO topic**：要順序與去重時使用，訂閱者是 SQS 佇列
- **訊息大小**：預設 256 KiB，可以調到 1 MiB
- **DLQ 設在訂閱上**：送不到的訊息進 SQS 的 DLQ

### EventBridge

- **匯流排**：預設匯流排收 AWS 服務的事件（例如 EC2 狀態變更、GuardDuty 的發現）；自訂匯流排收自己的事件；SaaS 合作夥伴的事件也能直接送進來
- **規則**：用 event pattern（JSON）比對事件內容，每條規則最多 5 個目標
- **Archive 與 replay**：保存事件，之後重新送到匯流排，用來除錯或補處理
- **API destination**：把事件送到外部的 HTTPS 端點，可以限制每秒呼叫次數（預設每秒 300 次），端點必須在 5 秒內回應
- **重試**：預設重試 24 小時、最多 185 次；送不到的放進 DLQ（只能是標準 SQS 佇列）
- **Scheduler**：託管的排程服務，取代自己跑 cron 的機器
- **Pipes**：點對點的整合，把一個來源（例如 SQS、DynamoDB Streams）接到一個目標，中間可以過濾與轉換

### Kinesis 家族

**Kinesis Data Streams**：

- 每個 shard 寫入每秒 1 MB 或 1,000 筆，讀取每秒 2 MB
- 資料依 partition key 分配到 shard，同一個 shard 內有順序；partition key 分不開就會有熱 shard（和 5-2 的熱分區一樣）
- 每筆預設最大 1 MB，可以調到 10 MiB；保留 24 小時到 365 天
- **On-demand** 不必規劃 shard 數；**provisioned** 要自己指定
- **Enhanced fan-out**：每個註冊的消費者每個 shard 都有自己的每秒 2 MB，不和其他消費者搶

**Amazon Data Firehose**（原名 Kinesis Data Firehose）：把串流資料送到 S3、Redshift、OpenSearch、Splunk、Iceberg 或 HTTP 端點；先依大小或時間緩衝再寫入，所以不是即時的；送達前可以轉換資料（例如用 Lambda、轉成 Parquet）。不必寫消費者，但不能重播，也不能自訂多個消費者。

**Managed Service for Apache Flink**（原名 Kinesis Data Analytics）：用 Java、Scala、Python 或 SQL 即時處理串流，例如視窗彙總與異常偵測。

### MSK 與 Amazon MQ

- **Amazon MSK**：託管的 Apache Kafka；MSK Serverless 不必管理叢集容量（只支援 IAM 存取控制）。已經有 Kafka 的應用程式、工具與生態系時選它
- **Amazon MQ**：託管的 ActiveMQ Classic 與 RabbitMQ，支援 JMS、AMQP、MQTT、STOMP 等標準協定；搬移既有的 message broker 不必改寫程式。Active/standby 部署用兩個 AZ 的 broker 組成一對

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 前端與後端解耦，後端處理慢或有尖峰 | SQS |
| 訊息被處理兩次，處理時間比可見性逾時長 | 加長可見性逾時，或處理中延長 |
| 嚴格順序、不能重複 | SQS FIFO（以 message group ID 分組） |
| 一個事件要給多個獨立的系統 | SNS 扇出到多個 SQS 佇列 |
| 只有部分訊息要送到某個訂閱者 | SNS filter policy |
| 一直處理失敗的訊息 | DLQ（`maxReceiveCount`） |
| 減少空的輪詢與費用 | 長輪詢（`WaitTimeSeconds` 最多 20 秒） |
| 訊息超過大小上限 | 內容放 S3，訊息只放參照（Extended Client Library） |
| 消費者依佇列長度擴展 | Auto Scaling 依佇列的訊息數 |
| AWS 服務的事件觸發自動處理 | EventBridge 規則 |
| SaaS 的事件整合 | EventBridge 合作夥伴事件 |
| 排程觸發 Lambda 或其他服務 | EventBridge Scheduler |
| 即時的大量資料、多個消費者、要能重播 | Kinesis Data Streams |
| 串流資料送進 S3 或 Redshift，維運最少 | Amazon Data Firehose |
| 即時的視窗彙總、異常偵測 | Managed Service for Apache Flink |
| 既有的 Kafka 應用程式搬上來 | Amazon MSK |
| 既有的 JMS、AMQP、MQTT 應用程式搬上來，不改程式 | Amazon MQ |

常見的陷阱：

- **用 SNS 保存訊息**：SNS 不保留，訂閱者當機時訊息要靠重試與 DLQ，要可靠的緩衝就在後面接 SQS
- **用 Firehose 做即時處理或重播**：它會緩衝，也不能重播
- **以為標準佇列不會重複**：至少一次，消費者要冪等
- **把 FIFO 用在需要極高吞吐量又不需要順序的情境**：用標準佇列
- **把 Kinesis 當成工作佇列**：沒有可見性逾時與逐則刪除，消費者要自己記錄讀到哪裡
- **既有的 JMS 應用程式改用 SQS**：要改程式，題目說不改程式時選 Amazon MQ

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 簽收事件改送 SNS topic，扇出到三個標準 SQS 佇列：更新訂單、通知收件人、通知電商 | 每個用途有自己的佇列、速度與重試，電商變慢不會拖住訂單更新 | 三個佇列要各自監控 |
| 通知電商的佇列只收電商的訂單：訂閱加上 filter policy | 散客的訂單不必進這個佇列 | 發布時要帶上通路的屬性 |
| 通知電商的佇列可見性逾時設 10 分鐘，webhook 呼叫設 60 秒逾時 | 處理時間一定比可見性逾時短 | 消費者當機時，訊息要等 10 分鐘才重新出現 |
| 每個佇列都有 DLQ，`maxReceiveCount` 為 5，DLQ 保留 14 天，有訊息就告警 | 壞掉的訊息不會無限重試，有時間查原因後再 redrive | 要有人處理 DLQ |
| 消費者以事件 ID 去重 | 標準佇列至少送一次，重複一定會發生 | 多一張去重的表 |
| 用標準佇列，不用 FIFO | 同一件包裹的事件不會同時發生，順序用事件裡的時間判斷 | 消費者要能處理亂序 |
| 不用 EventBridge API destination 通知電商 | 雙 11 時電商的回應超過 API destination 的 5 秒上限 | 自己寫消費者 |
| AWS 服務的事件走 EventBridge（1-3 的 GuardDuty 已經在用）；夜間路線重算（3-1）改由 EventBridge Scheduler 觸發 | 不必維護跑 cron 的機器 | 無 |
| 查件頁的點擊紀錄經 Data Firehose 送進 S3 | 不必寫消費者；資料湖在 6-2 | 緩衝後才寫入，不是即時的 |
| 不用 Kinesis Data Streams | 目前沒有需要重播、多個即時消費者的資料；位置的變更用 DynamoDB Streams（5-2） | 要即時分析多個來源時再評估 |
| 倉儲業者的 WMS 用 ActiveMQ 和掃描槍溝通，搬上 AWS 時（7-2）改用 Amazon MQ 的 active/standby | 不必改 WMS 的程式 | 仍要規劃 broker 的大小 |
| 不用 MSK | 沒有既有的 Kafka 應用程式 | 無 |

## 練習題

### 1. 尖峰時的訂單處理（領域 2）

一個購物網站的 Web 層收到訂單後，同步呼叫後端處理付款與庫存。促銷時後端處理不及，訂單請求逾時而遺失。公司要讓 Web 層與後端解耦，尖峰時訂單不能遺失。應該怎麼做？

- A. Web 層把訂單送到 SQS 佇列，後端從佇列取出處理，並依佇列長度自動擴展
- B. Web 層把訂單發布到 SNS topic，後端訂閱 HTTP 端點
- C. 加大後端的執行個體
- D. Web 層把訂單寫進 Kinesis Data Firehose

<details>
<summary>答案與解析</summary>

**答案：A**

SQS 保留訊息直到被處理，吸收尖峰；後端依佇列長度擴展，處理速度跟上之後佇列就會消化完。

- B：SNS 不保留訊息，後端忙不過來時要靠重試，可靠度不如佇列
- C：仍是同步呼叫，尖峰更高時一樣會逾時
- D：Firehose 是把資料送進儲存，不是讓後端處理訂單

</details>

### 2. 重複處理（領域 2）

一個影片轉檔服務從 SQS 取出工作，每個工作要處理 3 到 8 分鐘。團隊發現同一個影片常被轉檔兩次。佇列使用預設設定。最可能的原因與修正是？

- A. 標準佇列偶爾重複，改成 FIFO 就好
- B. 可見性逾時比處理時間短，訊息在處理完之前重新出現；把可見性逾時設成比最長處理時間更長
- C. 長輪詢造成重複，改成短輪詢
- D. 訊息保留期間太短，延長到 14 天

<details>
<summary>答案與解析</summary>

**答案：B**

預設的可見性逾時是 30 秒，處理要好幾分鐘，訊息在刪除前就重新出現，被另一個消費者取走。

- A：FIFO 的去重是針對送出端的重複，處理超過可見性逾時一樣會被再次取走
- C：輪詢方式與重複無關
- D：保留期間與重複無關

</details>

### 3. 依客戶保持順序（領域 3）

一個銀行系統把每位客戶的交易指令送到佇列，同一位客戶的指令必須依序執行、不能重複；不同客戶之間可以平行處理。應該怎麼做？

- A. 標準佇列，消費者依時間戳排序
- B. FIFO 佇列，以客戶 ID 作為 message group ID
- C. FIFO 佇列，所有訊息用同一個 message group ID
- D. SNS 標準 topic

<details>
<summary>答案與解析</summary>

**答案：B**

FIFO 在同一個 message group 內嚴格依序，不同 group 可以平行處理，去重 ID 防止重複。

- A：標準佇列可能重複，消費者自己排序也擋不住平行處理的亂序
- C：所有訊息都要排隊，失去平行處理
- D：標準 topic 不保證順序

</details>

### 4. 一個事件給多個系統（領域 2，選兩個）

訂單成立時，庫存、出貨、會員點數三個系統都要處理。三個系統的處理速度不同，任何一個當機都不能影響其他兩個，恢復後要能補處理當機期間的訂單。應該做哪兩件事？（選兩個）

- A. 訂單服務把事件發布到一個 SNS topic
- B. 每個系統各建一個 SQS 佇列，訂閱這個 topic
- C. 三個系統輪詢同一個 SQS 佇列
- D. 改用 SQS FIFO 佇列
- E. 訂單服務依序同步呼叫三個系統

<details>
<summary>答案與解析</summary>

**答案：A、B**

SNS 把事件扇出到每個系統自己的 SQS 佇列；某個系統當機時，訊息留在它的佇列裡，恢復後再處理。

- C：一則訊息只會被一個系統取走，其他兩個收不到
- D：FIFO 與一對多無關
- E：任何一個系統當機或變慢都會拖住訂單服務

</details>

### 5. 無法處理的訊息（領域 2）

一個 Lambda 函式處理 SQS 的訊息。有幾則訊息格式錯誤，每次處理都失敗，不斷重新出現，佔用函式的並行數，也讓團隊看不出真正的錯誤率。應該怎麼做？

- A. 把可見性逾時設成 0
- B. 設定 DLQ，`maxReceiveCount` 設為 3，並對 DLQ 的訊息數設告警
- C. 縮短訊息保留期間到 1 分鐘
- D. 改用 SNS

<details>
<summary>答案與解析</summary>

**答案：B**

訊息被取走超過 3 次就移到 DLQ，不再佔用處理資源；告警讓團隊去查原因，修好後可以 redrive。

- A：訊息立刻重新出現，重試更頻繁
- C：正常的訊息也可能在處理前過期
- D：SNS 不解決處理失敗的問題

</details>

### 6. 即時資料與重播（領域 3）

一個遊戲平台每秒收到數十萬筆玩家事件。三個團隊要即時讀取同一份資料：一個做即時排行，一個做作弊偵測，一個寫進資料湖。作弊偵測的模型更新後，要能重新處理過去 7 天的資料。應該用什麼？

- A. SQS 標準佇列
- B. Kinesis Data Streams，保留期間 7 天以上
- C. SNS 扇出到三個 Lambda
- D. Amazon Data Firehose

<details>
<summary>答案與解析</summary>

**答案：B**

Kinesis Data Streams 讓多個消費者各自讀同一份資料，保留期間內可以從任何位置重新讀取。

- A：一則訊息只給一個消費者，處理完就刪除，不能重播
- C：SNS 不保留，不能重播
- D：Firehose 只負責送到目的地，不能重播，也不能給多個自訂消費者讀

</details>

### 7. 串流送進資料倉儲（領域 3）

一個網站要把點擊紀錄送進 Amazon Redshift 做分析，可以接受幾分鐘的延遲。團隊不想寫或維護任何消費者程式。應該用什麼？

- A. Kinesis Data Streams 加上自己寫的消費者
- B. Amazon Data Firehose，目的地設為 Redshift
- C. SQS 加上 EC2 上的消費者
- D. Amazon MSK

<details>
<summary>答案與解析</summary>

**答案：B**

Firehose 是託管的傳送服務，緩衝後寫入 Redshift，不必寫消費者。

- A、C：要自己寫與維護消費者
- D：要管理 Kafka 的主題與消費者，維運負擔較大

</details>

### 8. 搬移既有的 broker（領域 3）

一家公司地端的訂單系統使用 Apache ActiveMQ，應用程式透過 JMS 收送訊息。公司要把它搬到 AWS，減少 broker 的維運，而且不想改應用程式的程式碼。應該用什麼？

- A. Amazon SQS
- B. Amazon MQ
- C. Amazon SNS
- D. Amazon Kinesis Data Streams

<details>
<summary>答案與解析</summary>

**答案：B**

Amazon MQ 是託管的 ActiveMQ 與 RabbitMQ，支援 JMS 等標準協定，應用程式不必改寫。

- A、C、D：都要改寫應用程式的收送邏輯

</details>

服務之間的訊息理順了，資料也一路流進了 S3：簽收照片、位置的每日匯出、點擊紀錄。下一步是讓這些資料能被查詢與分析。下一篇：[資料分析](/post/aws/data-analytics/)。

## 參考資料

- Amazon SQS Developer Guide：[Message quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html)、[Queue quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-queues.html)、[FIFO queue quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-fifo.html)、[Standard queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html)、[FIFO queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fifo-queues.html)、[Exactly-once processing](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-exactly-once-processing.html)、[Visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html)、[Dead-letter queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html)、[Short and long polling](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-short-and-long-polling.html)、[Managing large messages](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-s3-messages.html)
- AWS Lambda Developer Guide，[Using Lambda with Amazon SQS](https://docs.aws.amazon.com/lambda/latest/dg/with-sqs.html)
- Amazon SNS Developer Guide：[Subscribing to a topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-subscribe-endpoint-to-topic.html)、[Message filtering](https://docs.aws.amazon.com/sns/latest/dg/sns-message-filtering.html)、[Dead-letter queues](https://docs.aws.amazon.com/sns/latest/dg/sns-dead-letter-queues.html)、[Fanout to SQS queues](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html)；[Amazon SNS endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/sns.html)
- Amazon EventBridge User Guide：[What is EventBridge?](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html)、[Event buses](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-bus.html)、[Archive and replay](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-archive.html)、[API destinations](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-api-destinations.html)、[Retry policy](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-retry-policy.html)、[Dead-letter queues](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-dlq.html)、[Quotas](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-quota.html)
- Amazon Kinesis Data Streams Developer Guide：[Terminology and concepts](https://docs.aws.amazon.com/streams/latest/dev/key-concepts.html)、[Quotas and limits](https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html)、[Capacity modes](https://docs.aws.amazon.com/streams/latest/dev/how-do-i-size-a-stream.html)、[Enhanced fan-out](https://docs.aws.amazon.com/streams/latest/dev/enhanced-consumers.html)
- [Amazon Data Firehose](https://docs.aws.amazon.com/firehose/latest/dev/what-is-this-service.html)、[Amazon Managed Service for Apache Flink](https://docs.aws.amazon.com/managed-flink/latest/java/what-is.html)、[Amazon MSK](https://docs.aws.amazon.com/msk/latest/developerguide/what-is-msk.html)、[MSK Serverless](https://docs.aws.amazon.com/msk/latest/developerguide/serverless.html)、[Amazon MQ](https://docs.aws.amazon.com/amazon-mq/latest/developer-guide/welcome.html)、[Amazon MQ broker architecture](https://docs.aws.amazon.com/amazon-mq/latest/developer-guide/amazon-mq-broker-architecture.html)
- AWS SDK for Java 2.x Developer Guide，[Working with Amazon SQS messages](https://docs.aws.amazon.com/sdk-for-java/latest/developer-guide/examples-sqs-messages.html)
- DDIA 系列：[串流處理與 CDC](/post/ddia/stream-processing-cdc/)；System Design 系列：[Idempotency Key](/post/systemdesign/idempotency-key/)
