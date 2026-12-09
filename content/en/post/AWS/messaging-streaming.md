---
title: "Messaging and Streaming: SQS Visibility Timeout and DLQ, SNS Fan-out, EventBridge, Kinesis, and MSK and Amazon MQ"
description: "AWS SAA series Part 6-1: starting from a delivery notification sent three times, this post covers the SQS visibility timeout, FIFO queues, and DLQ, SNS fan-out, EventBridge, Kinesis and Firehose, and MSK and Amazon MQ for existing Kafka and JMS applications."
sourceHash: "5a1254c0d213"
---

> **AWS SAA series** Part 6-1 | Previous: [DynamoDB and Caching](/en/post/aws/dynamodb-caching/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [3-2 Containers and Serverless](/en/post/aws/containers-serverless/) (why the proof-of-delivery Lambda now sends to SQS). The principles behind the queue and log message models are in the DDIA series, [Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/); handling duplicate messages is in the System Design series, [Idempotency and Idempotency Keys](/en/post/systemdesign/idempotency-key/). This post covers only the AWS options.

## In brief

After 3-2, the proof-of-delivery Lambda no longer writes to the database directly. It sends a message to SQS. The order service takes the message from the queue, updates the order status, and then calls the e-commerce partner's webhook to notify them.

```diagram
title: One delivery, three notifications
actors: L Delivery Lambda | Q Delivery queue | C Order service | P Merchant system
L -> Q: Send delivery event
Q --> C: Receive message
note Q: Hidden for 30 s
  The visibility timeout is the default 30 seconds: once a message is received, it is hidden for 30 seconds. If it is not deleted in that time, it reappears in the queue.
C -> P: Notify: delivered
note P: Takes 40 s to reply [danger]
  On the evening of Double 11 (the November 11 online shopping festival), the merchant's system is busy, and each webhook call takes 40 seconds to respond. The order service is waiting for the response and has not deleted the message.
note Q: Message reappears [danger]
Q --> C: Other instance polls [danger]
C -> P: Notify again [danger]
  The first instance is still waiting, and another instance has already received the message. The merchant gets a second and a third notification, and each one sends the buyer a "delivery confirmed" email. Deliveries queued behind it in the same queue are held up too, and order statuses are updated half an hour late.
note C: One queue, one job [ok]
  The fix: delivery events now go to an SNS topic, which fans out to three SQS queues (update order, notify recipient, notify merchant). Each has its own visibility timeout and DLQ, and consumers deduplicate by event ID.
```

- **Four models**: SQS is a queue, and one message goes to one consumer. SNS is publish/subscribe, and pushes to every subscriber. EventBridge is an event bus that routes by rule. Kinesis is a stream, where each consumer reads on its own and can replay
- **The visibility timeout must be longer than the processing time**: otherwise the message reappears and is processed twice
- **A standard queue delivers at least once and orders on a best-effort basis**: for strict ordering and deduplication, use FIFO
- **Messages that keep failing go to a DLQ**: do not let them retry forever
- **SNS plus SQS fan-out**: one event for several systems, each with its own queue and its own pace
- **Applications already using Kafka or JMS**: move them over with MSK or Amazon MQ, no rewrite needed

## Key ideas

### The four models

| | SQS | SNS | EventBridge | Kinesis Data Streams |
|---|---|---|---|---|
| Model | Queue | Publish/subscribe | Event bus | Stream (log) |
| Who gets a message | One consumer | All subscribers | Every target whose rule matches | Each consumer reads it once |
| How it is received | Consumers poll | Push | Push | Consumers read a shard |
| Retention | 1 minute to 14 days | None; undeliverable messages are retried, then go to a DLQ | None; can archive and then replay | 24 hours to 365 days; can replay |
| Ordering | FIFO queue within a message group | FIFO topic | Not guaranteed | Within a shard |
| Fits | Decoupling, smoothing peaks, distributing work | One-to-many notification, fan-out | AWS service events, SaaS events, content-based routing, schedules | High-volume real-time data, multiple consumers, replay |

### SQS

| | Standard queue | FIFO queue |
|---|---|---|
| Delivery | At least once, occasional duplicates | Exactly-once processing: within the 5-minute deduplication interval, messages with the same deduplication ID are accepted only once |
| Ordering | Best effort | Strict order within a message group |
| Throughput | Nearly unlimited | 300 API calls per second, or 3,000 messages with batching; higher in high-throughput mode |
| Name | Any | Must end with `.fifo` |

| Setting | Range and default |
|---|---|
| Message size | Up to 1 MiB (exam questions often say 256 KB); put larger payloads in S3 and use the Extended Client Library (up to 2 GB) |
| Retention period | 1 minute to 14 days, default 4 days |
| Visibility timeout | 0 seconds to 12 hours, default 30 seconds |
| Long polling | Waits up to 20 seconds; fewer empty responses and lower request cost |
| Delay queue | 0 to 15 minutes |

**Visibility timeout**: after a consumer receives a message, the message is hidden from other consumers for a period. The consumer must delete it explicitly when done; otherwise it reappears after the timeout and another consumer may receive it. When processing time varies, extend the timeout during processing with `ChangeMessageVisibility`. When Lambda reads from SQS, AWS recommends a queue visibility timeout of at least 6 times the function timeout.

**DLQ**: when a message has been received more than `maxReceiveCount` times, it moves to the DLQ. The DLQ must be in the same account and Region as the source queue. Its retention period must be longer than the source's, or messages can expire in the DLQ. After you fix the problem, you can redrive messages back to the source queue.

**Scaling consumers**: consumers on EC2 scale with Auto Scaling based on the number of messages waiting in the queue (3-1). Lambda scales automatically when it reads from SQS, takes 10 messages at a time by default, and can report partial failures so that only the failed messages are retried (3-2).

The consumer that notifies the merchant uses long polling, deletes a message only after processing it, and deduplicates by event ID:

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
                webhook.notifySigned(event);      // on failure, throw: the message is not deleted, and is retried later or goes to the DLQ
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

If the webhook call succeeds and the process crashes before the event is recorded, the notification is still sent once more, so the merchant side must deduplicate too. This code blocks most of the duplicates caused by the visibility timeout and by retries.

### SNS

- **Subscribers**: SQS, Lambda, HTTP/HTTPS, email, SMS, mobile push, Firehose
- **Fan-out**: one topic with several SQS queues subscribed; each system processes from its own queue at its own pace; if one system goes down, its messages stay in its queue
- **Filter policy**: each subscription receives only the messages that match its conditions; the conditions can match message attributes (the default) or the JSON message body
- **FIFO topic**: use it when you need ordering and deduplication; the subscribers are SQS queues
- **Message size**: 256 KiB by default, adjustable up to 1 MiB
- **The DLQ is set on the subscription**: messages that cannot be delivered go to an SQS DLQ

### EventBridge

- **Buses**: the default bus receives events from AWS services (for example EC2 state changes and GuardDuty findings); custom buses receive your own events; events from SaaS partners can also be sent in directly
- **Rules**: match event content with an event pattern (JSON); each rule has up to 5 targets
- **Archive and replay**: stores events so they can be sent to the bus again later, for debugging or catching up on processing
- **API destination**: sends events to an external HTTPS endpoint; you can cap the invocation rate (default 300 per second), and the endpoint must respond within 5 seconds
- **Retries**: by default retries for 24 hours, up to 185 times; undeliverable events go to a DLQ (which must be a standard SQS queue)
- **Scheduler**: a managed scheduling service that replaces machines running cron
- **Pipes**: point-to-point integration that connects one source (for example SQS or DynamoDB Streams) to one target, with optional filtering and transformation in between

### The Kinesis family

**Kinesis Data Streams**:

- Each shard accepts writes of 1 MB or 1,000 records per second, and serves reads of 2 MB per second
- Data is assigned to shards by partition key and is ordered within a shard; a partition key that does not spread out creates a hot shard (like the hot partition in 5-2)
- Each record is up to 1 MB by default, adjustable to 10 MiB; retention is 24 hours to 365 days
- **On-demand** mode needs no shard planning; **provisioned** mode requires you to set the shard count
- **Enhanced fan-out**: each registered consumer gets its own 2 MB per second per shard, without competing with other consumers

**Amazon Data Firehose** (formerly Kinesis Data Firehose): delivers streaming data to S3, Redshift, OpenSearch, Splunk, Iceberg, or an HTTP endpoint. It buffers by size or time before writing, so it is not real time. It can transform data before delivery (for example with Lambda, or into Parquet). You write no consumer, but it cannot replay, and you cannot add your own multiple consumers.

**Managed Service for Apache Flink** (formerly Kinesis Data Analytics): processes streams in real time with Java, Scala, Python, or SQL, for example windowed aggregation and anomaly detection.

### MSK and Amazon MQ

- **Amazon MSK**: managed Apache Kafka. MSK Serverless needs no cluster capacity management (it supports IAM access control only). Choose it when applications, tools, and an ecosystem around Kafka already exist
- **Amazon MQ**: managed ActiveMQ Classic and RabbitMQ, supporting standard protocols such as JMS, AMQP, MQTT, and STOMP. You can move an existing message broker without rewriting code. An active/standby deployment pairs brokers in two AZs

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Decouple the front end from the back end; the back end is slow or has spikes | SQS |
| Messages are processed twice; processing takes longer than the visibility timeout | Increase the visibility timeout, or extend it during processing |
| Strict ordering, no duplicates | SQS FIFO (grouped by message group ID) |
| One event for several independent systems | SNS fan-out to several SQS queues |
| Only some messages should reach a given subscriber | SNS filter policy |
| Messages that keep failing | DLQ (`maxReceiveCount`) |
| Reduce empty polls and cost | Long polling (`WaitTimeSeconds` up to 20 seconds) |
| Message exceeds the size limit | Put the payload in S3 and keep only a reference in the message (Extended Client Library) |
| Consumers scale with queue length | Auto Scaling on the number of messages in the queue |
| An AWS service event triggers automated processing | EventBridge rule |
| SaaS event integration | EventBridge partner events |
| A schedule triggers Lambda or another service | EventBridge Scheduler |
| Real-time high-volume data, multiple consumers, replay needed | Kinesis Data Streams |
| Streaming data into S3 or Redshift with the least operations | Amazon Data Firehose |
| Real-time windowed aggregation, anomaly detection | Managed Service for Apache Flink |
| Move an existing Kafka application | Amazon MSK |
| Move an existing JMS, AMQP, or MQTT application with no code changes | Amazon MQ |

Common traps:

- **Using SNS to store messages**: SNS does not retain messages; when a subscriber is down, delivery depends on retries and the DLQ. For a reliable buffer, put SQS behind it
- **Using Firehose for real-time processing or replay**: it buffers, and it cannot replay
- **Assuming a standard queue never duplicates**: it delivers at least once, so consumers must be idempotent
- **Using FIFO where you need very high throughput and no ordering**: use a standard queue
- **Treating Kinesis as a work queue**: it has no visibility timeout and no per-message deletion; consumers must track how far they have read
- **Moving an existing JMS application to SQS**: that requires code changes; when the question says no code changes, choose Amazon MQ

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Delivery events go to an SNS topic that fans out to three standard SQS queues: update order, notify recipient, notify merchant | Each purpose has its own queue, pace, and retries; a slow merchant does not hold up order updates | Three queues to monitor separately |
| The merchant-notification queue receives only merchants' orders: the subscription has a filter policy | Orders from individual customers do not need to enter this queue | Publishers must include the channel attribute |
| The merchant-notification queue has a 10-minute visibility timeout, and the webhook call has a 60-second timeout | Processing time is always shorter than the visibility timeout | If a consumer crashes, the message takes 10 minutes to reappear |
| Every queue has a DLQ with `maxReceiveCount` of 5 and 14-day retention, and an alarm fires when it has messages | Broken messages do not retry forever, and there is time to find the cause and then redrive | Someone has to handle the DLQ |
| Consumers deduplicate by event ID | A standard queue delivers at least once, so duplicates will happen | One more table for deduplication |
| Standard queues, not FIFO | Events for the same parcel do not happen at the same time, and order is judged by the time in the event | Consumers must handle out-of-order events |
| No EventBridge API destination for merchant notifications | On Double 11 the merchant's response time exceeds the 5-second limit of an API destination | We write our own consumer |
| AWS service events go through EventBridge (GuardDuty from 1-3 already does); the nightly route recalculation (3-1) is now triggered by EventBridge Scheduler | No machine to maintain for cron | None |
| Tracking page click records go to S3 through Data Firehose | No consumer to write; the data lake is in 6-2 | Written after buffering, so not real time |
| No Kinesis Data Streams | There is currently no data that needs replay or multiple real-time consumers; location changes use DynamoDB Streams (5-2) | Reevaluate when we need real-time analysis across several sources |
| The acquired warehousing company's WMS talks to scanners over ActiveMQ; when it moves to AWS (7-2), use Amazon MQ active/standby | No changes to the WMS code | We still have to plan the broker size |
| No MSK | There is no existing Kafka application | None |

## Practice questions

### 1. Order processing at peak (Domain 2)

A shopping site's web tier receives an order and synchronously calls the back end to process payment and inventory. During promotions the back end cannot keep up, and order requests time out and are lost. The company wants to decouple the web tier from the back end so that no orders are lost at peak. What should it do?

- A. The web tier sends orders to an SQS queue, and the back end takes them from the queue and processes them, scaling automatically with queue length
- B. The web tier publishes orders to an SNS topic, and the back end subscribes with an HTTP endpoint
- C. Use larger back-end instances
- D. The web tier writes orders to Kinesis Data Firehose

<details>
<summary>Answer and explanation</summary>

**Answer: A**

SQS keeps messages until they are processed and absorbs the peak. The back end scales with queue length, and once processing catches up the queue drains.

- B: SNS does not retain messages. When the back end is overloaded it depends on retries, which is less reliable than a queue
- C: Calls are still synchronous, so a higher peak times out all the same
- D: Firehose delivers data into storage; it does not let the back end process orders

</details>

### 2. Duplicate processing (Domain 2)

A video transcoding service takes jobs from SQS, and each job takes 3 to 8 minutes. The team finds that the same video is often transcoded twice. The queue uses default settings. What is the most likely cause and fix?

- A. Standard queues occasionally duplicate; switching to FIFO is enough
- B. The visibility timeout is shorter than the processing time, so the message reappears before processing finishes; set the visibility timeout longer than the longest processing time
- C. Long polling causes duplicates; switch to short polling
- D. The message retention period is too short; extend it to 14 days

<details>
<summary>Answer and explanation</summary>

**Answer: B**

The default visibility timeout is 30 seconds and processing takes several minutes, so the message reappears before it is deleted and another consumer receives it.

- A: FIFO deduplication covers duplicates from the sender; if processing exceeds the visibility timeout, the message is still received again
- C: The polling method has nothing to do with duplicates
- D: The retention period has nothing to do with duplicates

</details>

### 3. Ordering per customer (Domain 3)

A bank system sends each customer's transaction instructions to a queue. The instructions of one customer must run in order and without duplicates; different customers can be processed in parallel. What should it do?

- A. A standard queue, with consumers sorting by timestamp
- B. A FIFO queue, with the customer ID as the message group ID
- C. A FIFO queue, with the same message group ID for all messages
- D. A standard SNS topic

<details>
<summary>Answer and explanation</summary>

**Answer: B**

FIFO keeps strict order within a message group, different groups can be processed in parallel, and the deduplication ID prevents duplicates.

- A: A standard queue can duplicate, and sorting in the consumer cannot stop out-of-order results from parallel processing
- C: All messages wait in one line, so parallel processing is lost
- D: A standard topic does not guarantee ordering

</details>

### 4. One event for several systems (Domain 2, choose two)

When an order is placed, the inventory, shipping, and loyalty points systems must all process it. The three systems work at different speeds, none of them may affect the other two if it goes down, and after recovery each must be able to catch up on the orders from while it was down. Which two things should be done? (Choose two.)

- A. The order service publishes the event to an SNS topic
- B. The three systems poll the same SQS queue
- C. Each system gets its own SQS queue that subscribes to the topic
- D. Use an SQS FIFO queue instead
- E. The order service calls the three systems synchronously, one after another

<details>
<summary>Answer and explanation</summary>

**Answer: A, C**

SNS fans the event out to each system's own SQS queue. When a system is down, its messages stay in its queue and are processed after it recovers.

- B: A message is received by only one system, so the other two never get it
- D: FIFO has nothing to do with one-to-many
- E: If any one system goes down or slows, the order service is held up

</details>

### 5. Messages that cannot be processed (Domain 2)

A Lambda function processes SQS messages. A few messages are malformed, fail every time, and keep reappearing. They use up the function's concurrency and hide the real error rate from the team. What should it do?

- A. Set the visibility timeout to 0
- B. Shorten the message retention period to 1 minute
- C. Configure a DLQ with `maxReceiveCount` set to 3, and set an alarm on the DLQ message count
- D. Switch to SNS

<details>
<summary>Answer and explanation</summary>

**Answer: C**

A message received more than 3 times moves to the DLQ and stops using processing resources. The alarm sends the team to find the cause, and after the fix the messages can be redriven.

- A: The message reappears immediately, so retries become more frequent
- B: Good messages might also expire before they are processed
- D: SNS does not solve processing failures

</details>

### 6. Real-time data and replay (Domain 3)

A gaming platform receives hundreds of thousands of player events per second. Three teams need to read the same data in real time: one builds a live leaderboard, one does cheat detection, and one writes to a data lake. After the cheat detection model is updated, it must be able to reprocess the past 7 days of data. What should it use?

- A. An SQS standard queue
- B. Amazon Data Firehose
- C. SNS fan-out to three Lambda functions
- D. Kinesis Data Streams with a retention period of 7 days or more

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Kinesis Data Streams lets multiple consumers each read the same data, and within the retention period any of them can read again from any position.

- A: A message goes to only one consumer and is deleted after processing, so it cannot be replayed
- B: Firehose only delivers to a destination; it cannot replay, and it cannot serve multiple custom consumers
- C: SNS does not retain messages, so it cannot replay

</details>

### 7. Streaming into a data warehouse (Domain 3)

A website wants to send click records into Amazon Redshift for analysis, and a delay of a few minutes is acceptable. The team does not want to write or maintain any consumer code. What should it use?

- A. Kinesis Data Streams with a consumer the team writes
- B. SQS with a consumer on EC2
- C. Amazon Data Firehose with Redshift as the destination
- D. Amazon MSK

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Firehose is a managed delivery service. It buffers and then writes to Redshift, with no consumer to write.

- A, B: You must write and maintain the consumer yourself
- D: You must manage Kafka topics and consumers, which is a heavier operational burden

</details>

### 8. Moving an existing broker (Domain 3)

A company's on-premises order system uses Apache ActiveMQ, and the application sends and receives messages over JMS. The company wants to move it to AWS, reduce broker operations, and not change the application's code. What should it use?

- A. Amazon MQ
- B. Amazon SQS
- C. Amazon SNS
- D. Amazon Kinesis Data Streams

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Amazon MQ is managed ActiveMQ and RabbitMQ, and it supports standard protocols such as JMS, so the application does not need to be rewritten.

- B, C, D: All of them require rewriting the application's send and receive logic

</details>

Messaging between services is in order, and data now flows all the way into S3: proof-of-delivery photos, the daily location export, and click records. The next step is to make that data queryable and analyzable. Next: [Data Analytics](/en/post/aws/data-analytics/).

## References

- Amazon SQS Developer Guide: [Message quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html), [Queue quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-queues.html), [FIFO queue quotas](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-fifo.html), [Standard queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html), [FIFO queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-fifo-queues.html), [Exactly-once processing](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-exactly-once-processing.html), [Visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html), [Dead-letter queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html), [Short and long polling](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-short-and-long-polling.html), [Managing large messages](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-s3-messages.html)
- AWS Lambda Developer Guide, [Using Lambda with Amazon SQS](https://docs.aws.amazon.com/lambda/latest/dg/with-sqs.html)
- Amazon SNS Developer Guide: [Subscribing to a topic](https://docs.aws.amazon.com/sns/latest/dg/sns-create-subscribe-endpoint-to-topic.html), [Message filtering](https://docs.aws.amazon.com/sns/latest/dg/sns-message-filtering.html), [Dead-letter queues](https://docs.aws.amazon.com/sns/latest/dg/sns-dead-letter-queues.html), [Fanout to SQS queues](https://docs.aws.amazon.com/sns/latest/dg/sns-sqs-as-subscriber.html); [Amazon SNS endpoints and quotas](https://docs.aws.amazon.com/general/latest/gr/sns.html)
- Amazon EventBridge User Guide: [What is EventBridge?](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html), [Event buses](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-event-bus.html), [Archive and replay](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-archive.html), [API destinations](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-api-destinations.html), [Retry policy](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-retry-policy.html), [Dead-letter queues](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-rule-dlq.html), [Quotas](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-quota.html)
- Amazon Kinesis Data Streams Developer Guide: [Terminology and concepts](https://docs.aws.amazon.com/streams/latest/dev/key-concepts.html), [Quotas and limits](https://docs.aws.amazon.com/streams/latest/dev/service-sizes-and-limits.html), [Capacity modes](https://docs.aws.amazon.com/streams/latest/dev/how-do-i-size-a-stream.html), [Enhanced fan-out](https://docs.aws.amazon.com/streams/latest/dev/enhanced-consumers.html)
- [Amazon Data Firehose](https://docs.aws.amazon.com/firehose/latest/dev/what-is-this-service.html), [Amazon Managed Service for Apache Flink](https://docs.aws.amazon.com/managed-flink/latest/java/what-is.html), [Amazon MSK](https://docs.aws.amazon.com/msk/latest/developerguide/what-is-msk.html), [MSK Serverless](https://docs.aws.amazon.com/msk/latest/developerguide/serverless.html), [Amazon MQ](https://docs.aws.amazon.com/amazon-mq/latest/developer-guide/welcome.html), [Amazon MQ broker architecture](https://docs.aws.amazon.com/amazon-mq/latest/developer-guide/amazon-mq-broker-architecture.html)
- AWS SDK for Java 2.x Developer Guide, [Working with Amazon SQS messages](https://docs.aws.amazon.com/sdk-for-java/latest/developer-guide/examples-sqs-messages.html)
- DDIA series: [Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/); System Design series: [Idempotency and Idempotency Keys](/en/post/systemdesign/idempotency-key/)
