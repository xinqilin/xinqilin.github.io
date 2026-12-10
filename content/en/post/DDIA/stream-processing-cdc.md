---
title: "Stream Processing and CDC: Log-Based Brokers, Change Data Capture, Events and State, Time Windows, Stream Joins, and Fault Tolerance"
description: "DDIA series Part 5-2: starting from a hub outage that made backfilled scans trigger 3,000 false dwell alerts, this post covers log-based brokers, CDC versus dual writes, events and state, event time and watermarks, windows, stream joins, and the real scope of exactly-once."
sourceHash: "ca4dee0e3cd2"
---

> **DDIA series** Part 5-2 | Previous: [Batch Processing](/en/post/ddia/batch-processing/) | Next: [Data Integration and Unbundling the Database](/en/post/ddia/data-integration-unbundling/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [2-1 Replication](/en/post/ddia/replication/) (the replication log) and [4-1 Unreliable Networks and Clocks](/en/post/ddia/unreliable-networks-clocks/). For Java implementations of queues and Kafka, see [Message Queue](/en/post/systemdesign/message-queue/) and [Pub/Sub and Delivery Semantics](/en/post/systemdesign/pubsub-delivery-semantics/) in the System Design series.

## In brief

In year four, the logistics platform switched search sync, ClickHouse, and parcel-tracking cache updates to read changes from the primary database: Debezium reads every change from the WAL and sends it into Kafka, and each system consumes it on its own. The first new feature built on this pipeline is the **dwell alert**: if a parcel has not left a hub within 6 hours of arriving, notify the merchant.

```diagram
title: The morning the Taichung hub lost its network
actors: HUB Hub scanner | K CDC and Kafka | AL Dwell alert | M Merchant
HUB -> K: Arrival scan
  Between 5:00 and 6:00 in the morning, a batch of parcels arrives at the Taichung hub. The arrival scan is written to the primary database, CDC sends the change into Kafka, and the dwell alert starts a timer for each parcel.
pause HUB: Uplink down [danger]
  At 10:30 the hub's uplink goes down. Scanners keep scanning, store the scans locally (the decision in 2-1), and upload them when the network returns. During this time, 3,000 parcels have already left the hub on trucks.
note AL: Timer uses arrival time [danger]
  The job times by the moment it receives an event: a parcel that arrived at 05:00 and has no departure event by 11:00 is declared stuck. It cannot tell "did not leave" from "the news of leaving has not arrived."
AL -> M: 3,000 dwell alerts [danger]
  Between 11:00 and 12:00, merchants receive 3,000 "parcel stuck at Taichung" notifications. The support phones ring all afternoon, though these parcels were on trucks long ago.
HUB -> K: Backfill scans
  The network comes back and the scanners upload. The departure events carry a scan time of 10:40 but only reach Kafka at 12:05.
note AL: Uses scan time and progress [ok]
  The fix: use the time the scan happened. The job tracks scan progress per hub; when a hub's scans stop arriving, it pauses judgment for that hub instead of treating silence as dwell. If a late departure event arrives after an alert was sent, a correction goes out automatically.
```

This post in brief:

- **A log-based message broker treats messages as a log that can be reread**: ordered within a partition, with each consumer tracking its own position and able to rewind and replay; a traditional queue deletes a message once it is acknowledged
- **A database's changes are themselves a stream**: CDC reads the WAL so that search, cache, and the warehouse follow in commit order, replacing error-prone dual writes
- **State is the result of accumulated events**: keep immutable events and you can derive several views from one log, and rebuild any of them from scratch
- **The hardest part of stream processing is time**: the time an event happened differs from the time it is processed, and events arrive late; you can never be sure that all events before a given time have arrived
- **Exactly-once means the effect happens once**: achieved through atomic commit or idempotence; external side effects (sending email, calling an API) need their own duplicate handling

## Key ideas

### Two kinds of message brokers

| | Traditional queue | Log-based |
|---|---|---|
| Examples | RabbitMQ, JMS implementations | Kafka, Amazon Kinesis |
| After a message is processed | Deleted once acknowledged | Stays in the log until the retention period passes |
| Multiple consumers | Each message goes to one of them (sharing the work) | Within a consumer group, a partition goes to one consumer; different groups each read everything |
| Ordering | Lost on redelivery | Ordered within a partition |
| Reprocessing | Not possible; the messages are deleted | Rewind the position and replay |
| Fits | Dispatching work where each message is expensive and order does not matter | Order matters, many readers, replay needed |

In a log-based broker, **a consumer's position (offset) is just a number**, the same idea as the position in the replication log in 2-1. A consumer commits its offset after processing a batch and resumes from the last committed position after a restart, so messages that were processed but not yet committed get processed again: consumers must be idempotent.

**When a consumer cannot keep up**, it just falls behind; other consumers are unaffected and the broker is not overwhelmed. The log deletes old segments by retention time or size, and older data can move to object storage (tiered storage). What to monitor is how far each consumer group is behind (consumer lag): if the lag exceeds the retention period, messages get deleted before they are read.

**Replay** is the most valuable property of a log-based broker: reading does not change the log, so you can reprocess from some position with fixed code, like rerunning a batch job (5-1).

### Keeping other systems in step with the database

Search indexes, caches, and warehouses are all derived data of the database. The most intuitive way to sync them is a **dual write**: the application writes the database, then writes the search index. It has two problems:

- **Ordering**: when two requests update the same record at the same time, the database may end up with B after A while the search index has A after B. The two sides stay inconsistent forever, with no error anywhere
- **Partial failure**: the database write succeeds and the search index write fails (the dual-write problem from 3-2)

**Change data capture (CDC)**: treat the database's write log (PostgreSQL's WAL, MySQL's binlog) as a stream and emit every change in commit order. The database is the only write point, and every other system is just a consumer of this log. This is really single-leader replication (2-1), except the followers are now a search index, a cache, and a warehouse.

- **Implementation**: Debezium reads PostgreSQL logical decoding (through a replication slot) or the MySQL binlog and sends changes into Kafka. It is asynchronous, so derived systems always lag a little
- **Initial snapshot**: a new system first needs the complete data, then reads changes from the position that matches the snapshot. When Debezium first connects to a database it takes a consistent snapshot; its incremental snapshot can run alongside the streaming changes and fill in the data in chunks
- **Log compaction**: keep only the latest value for each key; a record with a null value (a tombstone) means delete, and it is also removed after a while (Kafka's default is 1 day). A compacted topic is a complete copy of the data, so a new derived system can read it from the beginning without snapshotting the database again
- **Cost**: a replication slot makes the database retain WAL that the consumer has not read yet. PostgreSQL's `max_slot_wal_keep_size` defaults to -1, meaning no limit (review scenario 2)

**CDC and event sourcing** both record changes as a log, but at different levels:

| | CDC | Event sourcing |
|---|---|---|
| What an event describes | "This row became this" | "What happened" (the parcel was delivered) |
| Structure follows | The tables | The business meaning |
| Application | Reads and writes tables as usual, unaware of CDC | Writes only events; state is derived from events |

If you expose table changes directly to other teams, the tables become a public API, and changing one column affects downstream. A common compromise: internal derived systems read the tables' CDC directly; events for the outside go into an outbox table with an explicit schema definition (1-3) and are then sent out through CDC. Debezium has a transformer built for outbox tables (the Outbox Event Router).

### State and immutable events

State is the result of accumulated events; conversely, the change log is the delta of state. The decision in 1-2 that "scan events are the system of record and the parcel's status column is a projection" is this idea.

Keeping immutable events has several benefits:

- **Auditing**: you know how the data became what it is. A mistake is fixed by appending a correcting event rather than rewriting, like an accounting journal entry
- **One log, many views**: search, reports, and caches each derive from the same log, each in the format that suits it best (CQRS)
- **Changing a view does not mean moving data**: to switch to a new kind of view, build it by replaying from the beginning, run it alongside the old one for a while, then cut over

Things to watch:

- **Views update asynchronously**: reading a view right after a write may not show the write yet (read-your-writes from 2-1). Put events for the same entity in the same partition and process them in order, which at least guarantees its own ordering
- **Some data must be deletable**: when privacy law requires deletion, an immutable log is a problem. Approaches include encrypting with one key per user and destroying the key on deletion (crypto-shredding), writing a tombstone into a compacted topic, and limiting the retention period

### What stream processing can do

- **Complex event processing**: find patterns in events, such as "no departure within 6 hours after arrival"
- **Stream analytics**: per-minute rates, rolling averages, percentiles
- **Maintaining materialized views**: update the result incrementally on every change, instead of recomputing everything like PostgreSQL's `REFRESH MATERIALIZED VIEW`. Kafka Streams, Flink, and streaming databases defined in SQL, such as Materialize and RisingWave, all do this
- **Search on streams**: store the queries first and match each incoming event against them (Elasticsearch's percolate query)

### Time

**Event time and processing time**: the time an event happened and the time the stream processor receives it can differ a lot: network outages, consumer restarts, backlogs. Computing by processing time goes wrong:

- If a consumer stops for 20 minutes and then catches up all at once, the per-minute numbers show a false spike
- When historical data is replayed, every event's processing time is now, so the result differs from the first run

**Late events**: in event time, you can never be sure that all events before a given time have arrived. A **watermark** is a declaration: "I believe no more events with a time earlier than t will arrive." Events that arrive after the watermark have passed can be handled in two ways:

- Drop them, but count and monitor the drops; a growing count means the watermark was estimated too optimistically
- Emit a correction, and downstream must be able to handle a new version of the same result

Watermarks must be tracked per source: when the hub at the start of this post lost its network, events from the other hubs kept arriving, and looking only at overall progress would wrongly suggest that Taichung's events had all arrived too.

**Whose clock**: event time usually comes from a device, and device clocks cannot be trusted (4-1). You can record three times: when the event happened on the device, when the device sent it, and when the server received it. The gap between the last two is roughly the device clock's offset (ignoring network latency), and you use it to correct the first.

**Kinds of windows**:

| Window | Definition | Example |
|---|---|---|
| Tumbling | Fixed length, no overlap | Scans per minute |
| Hopping | Fixed length, overlapping | "Last 5 minutes," updated every minute |
| Sliding | Any two events whose time difference is within a range | All transactions on one card within 10 minutes |
| Session | No fixed length; ends after a period of inactivity | One continuous stretch of a user's actions |

### Stream joins

| Kind | What it does | Example |
|---|---|---|
| Stream-stream | Match events from two streams within a time range; keeps state for the window | Match an arrival event to a departure event |
| Stream-table | Enrich events with information; the local copy of the table is kept up to date by CDC | Add the parcel's merchant and service level to a scan event |
| Table-table | Both sides are change streams; the output is a materialized view of the join result | A combined view of parcels and merchant settings |

**Joins depend on time**: tables change. An event should join with the version of the data as it was "when the event happened"; for example, if a rate changes mid-month, early-month transactions should use the old rate. When a stream is processed live, this usually holds naturally, but on replay the table is already at its latest version, so the result differs. When you need reproducibility, dimension data must keep versions and effective times, and the join is done by event time.

### Fault tolerance

A batch job can wait until the whole job finishes to commit its output; a stream never "finishes." There are two approaches:

- **Micro-batching**: cut the stream into small batches of about a second, each processed like a small batch job (Spark Structured Streaming)
- **Checkpointing**: periodically take a consistent snapshot of all operators' state and input positions, and recover from the snapshot after a failure (Flink)

After recovery, events after the snapshot are processed again. That is fine for state inside Kafka, but external side effects (sending an SMS, writing to an external database) happen again. So **exactly-once really means the effect happens once**, and there are two ways to get it:

- **Atomic commit**: commit the output, the state update, and the input position together. Kafka transactions (`exactly_once_v2` in Kafka Streams) do this inside Kafka
- **Idempotence**: when writing to an external system, include a unique key (an event ID, or partition plus offset) so that duplicate writes have no effect

**Rebuilding local state**: a stream job's state (events in a window, local copies of tables) lives on the local machine and must be recoverable after a machine failure: Kafka Streams writes every change of each state store into a compacted changelog topic and rebuilds from it; Flink recovers from a remote checkpoint.

## Architecture

### Real systems

| Category | System | Details worth knowing |
|---|---|---|
| Traditional queue | RabbitMQ | Deleted after acknowledgment; suited to work dispatch |
| Log-based | Kafka | Ordered within a partition; consumer groups; retention and compaction; tombstones kept 1 day by default |
| CDC | Debezium | PostgreSQL logical decoding, MySQL binlog; consistent snapshot on first connect; a dedicated outbox transformer |
| Stream processing | Flink | Event time and watermarks; tumbling, sliding, and session windows; checkpoints |
| Stream processing | Kafka Streams | State backed up by a compacted changelog topic; `exactly_once_v2` |
| Incremental views | Materialize, RisingWave | Defined in SQL, maintained incrementally |
| Stream search | Elasticsearch percolate | Store the queries first, then match documents |

### What the logistics platform decided

| Question | Decision |
|---|---|
| Syncing derived systems | Search, ClickHouse, and parcel-tracking cache invalidation all read CDC: one Debezium connector per database group (the 4 groups from 2-2), sending to Kafka keyed by parcel ID; the application no longer dual-writes |
| Events for the outside | Keep the outbox table and `schema_version` (1-3); Debezium now reads the WAL and sends them, replacing the polling from 4-2 |
| Replication slots | Monitor the WAL retained by each slot and alert above 20 GB; set `max_slot_wal_keep_size` to protect the primary database, and when it is exceeded, prefer making CDC redo its snapshot |
| Dwell alert | A Flink job that uses scan time and corrects scanner clock offset using the sent and received times; watermarks are tracked per hub, and when a hub is silent for more than 5 minutes, judgment for that hub is paused |
| Alert notifications | Send to the notification service with (parcel, arrival event ID) as the idempotency key; resending after the job recovers does not duplicate notifications; a late departure event triggers a correction |
| Enriching with parcel data | The job keeps a local copy of parcel data maintained by CDC, and scan events join with it (stream-table) |
| New derived systems | Build them by reading the compacted parcel topic from the beginning, with no more full queries against the production database |

Changes to one parcel only appear in the database group that holds it, so they go through the same connector and the same Kafka partition. Ordering is therefore guaranteed per parcel; ordering across parcels is not guaranteed, and not needed.

## Review scenarios

### 1. Search returns an old nickname (e-wallet)

When the member service updates a nickname, it writes the database first and then calls the search service to update the index. A member changed their nickname twice within one second. The database holds the second value, but support agents searching always see the first one.

<details>
<summary>Suggested answer</summary>

A dual-write race: the two requests wrote to the database in order, but when writing the search index, the second request arrived first and the first arrived later, so the old value overwrote the new one. With no further updates, the two sides stay inconsistent forever.

Fix: the application writes only the database, and the search index is updated by CDC in commit order, with each member's changes keyed by member ID so they land in the same partition and are applied in order. Or include the database version (for example the LSN) when writing to the index, and have the index accept only writes newer than its current version.

</details>

### 2. The disk alert on Monday morning (logistics)

Over the weekend a Kafka Connect cluster upgrade failed, Debezium stopped for two days, and nobody noticed. On Monday morning, the primary database's disk usage hit 95%.

<details>
<summary>Suggested answer</summary>

A logical replication slot makes the database retain WAL that the consumer has not acknowledged. The consumer was stopped for two days, so two days of WAL stayed on the primary's disk, and `max_slot_wal_keep_size` defaults to no limit.

Handling: first bring Debezium back so it catches up; if there is no time, drop the replication slot to save the primary database and redo the snapshot later. Prevention: monitor the WAL retained by each slot and the CDC lag; set `max_slot_wal_keep_size` so a runaway slot is invalidated instead of taking down the primary database; drop slots that are no longer used.

</details>

### 3. The demand spike after the consumer recovered (scooter sharing)

Dynamic pricing adjusts on "ride starts per minute." One day a consumer deployment failed and the consumer stopped for 20 minutes. After it recovered, it processed the backlog at once, the system thought demand had exploded, and it doubled the price.

<details>
<summary>Suggested answer</summary>

The statistics used processing time: 20 minutes of events were processed within 1 minute, and all counted toward the same minute.

Fix: window by event time (the time the ride started), so the backlogged events fall back into the 20 one-minute windows they belong to. The pricing logic must also know the data is incomplete: while the watermark is lagging, do not adjust prices based on the latest windows.

</details>

### 4. The recomputed cashback is different (e-wallet)

Last month's spending cashback was calculated wrongly. After engineers fixed the code, they replayed last month's transaction events. A batch of merchants ended up with cashback very different from the original, and it was not the error they had just fixed.

<details>
<summary>Suggested answer</summary>

Cashback is computed by joining transaction events with the merchants' cashback-rate table. In live processing, the join used the rate at that time; on replay, the rate table was already at its latest version, so for merchants whose rate changed mid-month, the whole month was computed with the new rate.

Fix: the rate table keeps every version with its effective time, and the join picks the version by the transaction's event time; on replay, the results at that time can be reproduced.

</details>

### 5. The trail that cannot be deleted (scooter sharing)

A member asked, under privacy law, to delete their ride trails. The database copy was deleted, but the Kafka trail topic retains data for 90 days, and object storage still holds two years of Parquet archives.

<details>
<summary>Suggested answer</summary>

Immutable logs and archives were never designed for deleting individual records.

Approach: encrypt personally identifiable fields with one key per member, store the keys in a key service that supports deletion, and destroy the key on deletion, so that part of the data in every copy can no longer be read. Write a tombstone into the compacted topic keyed by member ID. Shorten the retention of the raw trails, and de-identify analytical data before archiving it.

</details>

### 6. Exactly-once, yet two SMS messages (logistics)

Delivery notifications are processed by Kafka Streams, configured with `exactly_once_v2`, and the processor calls the SMS service's HTTP API. After one rebalance, some recipients received two SMS messages.

<details>
<summary>Suggested answer</summary>

Kafka Streams' exactly-once guarantees atomicity of "read, process, write back to Kafka" inside Kafka. The HTTP call is not part of that transaction: when the transaction aborts and the records are reprocessed, the SMS has already been sent, and processing again sends it again.

Fix: the processor only writes "the SMS to send" into a Kafka topic (inside the transaction); another consumer reads that topic and calls the SMS service, using the notification ID as the idempotency key, and the SMS service or its own dedup table blocks duplicates.

</details>

## Design: real-time risk control for an e-wallet

Conditions (fictional):

- Transactions are written to a ledger database sharded by member, and each transaction also writes an outbox event (3-2)
- Risk rules: a member pays in two places 100 km or more apart within 10 minutes; three small transactions of NT$10 (New Taiwan dollars, about 30 to the US dollar) or less, followed by one of NT$5,000 or more; a merchant's refunds in 1 hour reach 5 times the normal level
- When something looks suspicious, freeze the member's payments and notify risk analysts
- Transactions carry the phone's time and GPS; the phone's clock may be inaccurate
- The rules are adjusted every month, and new rules must be verifiable against the past 30 days of data

Question: which rules are checked synchronously at payment time, and which are detected asynchronously with a stream? For the stream part, how do you design time, windows, joins, and fault tolerance?

<details>
<summary>Suggested solution</summary>

**Synchronous or asynchronous**

- At payment time, do only cheap, deterministic checks: balance, per-transaction limit, blocklist. They finish inside the same database transaction
- Rules that need to look at behavior over a period go to the stream, detected within seconds, and a detection freezes the member. The cost is that the suspicious transaction itself may already be complete, so refunds and recovery must handle it; confirm this trade-off with the business

**Event source**

- Transaction events go from the outbox through CDC into Kafka, keyed by member ID, so one member's events are ordered
- Merchant data (location, normal refund rate) is maintained as local state by CDC, for the stream-table join

**Time**

- Use the time the transaction committed in the ledger database as the event time (the decision in the 4-1 design question), not the phone's clock; the phone's time is only a reference
- Watermarks are tracked per shard; tolerate 30 seconds of lateness, and events arriving after that are still checked, producing corrections or follow-up alerts

**Windows for each rule**

- Two-place payments: a 10-minute sliding window per member, keeping the most recent payment locations
- Small test transactions: a session window per member (ends after 30 minutes of inactivity), matching the pattern within the session
- Refund anomalies: a 1-hour hopping window per merchant, compared against the merchant's normal level

**Fault tolerance and side effects**

- Flink checkpoints store the window state; after recovery, a span of events is processed again
- A freeze uses (member, rule, triggering event ID) as the idempotency key; a freeze just sets a state, so setting it twice has no effect
- Notifying risk analysts also carries an idempotency key

**Validating new rules**

- Kafka retains 30 days of transaction events; a new rule replays from 30 days ago with a new consumer group, writes its output to a separate topic without triggering freezes, and goes live only after comparing alert counts and false-positive rates
- On replay, merchant data must be the version in effect at the time, so merchant data keeps effective times

**When the conditions change**

- If a rule needs 90 days of behavior: the window state becomes too large, so compute a per-member behavior summary in a nightly batch job (5-1) and join the stream with that summary
- If suspicious lists must be shared across institutions: the list itself becomes another stream, and each party joins it on its own

</details>

At this point the logistics platform's data flow is clear: the primary database is the only system of record, and search, ClickHouse, the cache, alerts, and billing are all derived from its log or archives. How do you see these parts as a whole? Who guarantees end-to-end correctness? And what responsibility do these data systems have toward the people they affect? Next: [Data Integration and Unbundling the Database](/en/post/ddia/data-integration-unbundling/), the last post in Part 5.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 12 (further reading; community Chinese translation led by Vonng: [Chapter 12](https://ddia.vonng.com/ch12/))
- Confluent docs: [Log Compaction](https://docs.confluent.io/kafka/design/log_compaction.html), [Topic configurations (cleanup.policy, delete.retention.ms)](https://docs.confluent.io/platform/current/installation/configuration/topic-configs.html), [Kafka Streams Architecture](https://docs.confluent.io/platform/current/streams/architecture.html), [Configuring a Streams Application (processing.guarantee)](https://docs.confluent.io/platform/current/streams/developer-guide/config-streams.html)
- Debezium: [PostgreSQL connector](https://debezium.io/documentation/reference/stable/connectors/postgresql.html), [Outbox Event Router](https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html)
- PostgreSQL docs: [Logical Decoding Concepts](https://www.postgresql.org/docs/current/logicaldecoding-explanation.html), [Replication (max_slot_wal_keep_size)](https://www.postgresql.org/docs/current/runtime-config-replication.html), [REFRESH MATERIALIZED VIEW](https://www.postgresql.org/docs/current/sql-refreshmaterializedview.html)
- Apache Flink: [Timely Stream Processing](https://nightlies.apache.org/flink/flink-docs-stable/docs/concepts/time/), [Windows](https://nightlies.apache.org/flink/flink-docs-stable/docs/dev/datastream/operators/windows/)
- Elastic, [Percolate query](https://www.elastic.co/docs/reference/query-languages/query-dsl/query-dsl-percolate-query)
