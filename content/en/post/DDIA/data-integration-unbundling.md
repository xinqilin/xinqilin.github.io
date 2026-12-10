---
title: "Data Integration and Unbundling the Database: Composing Systems with Logs, Write and Read Paths, the End-to-End Principle, Integrity and Auditing, and Responsibility to People"
description: "DDIA series Part 5-3: from a COD payment collected once and paid out twice, covers deriving data from logs, unbundling the database, write and read paths, the end-to-end principle, timeliness versus integrity, continuous verification, and responsibility to people."
sourceHash: "794c29a271bf"
---

> **DDIA series** Part 5-3 | Previous: [Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/) | Next: [Case Study: Scooter Sharing](/en/post/ddia/scooter-sharing-design/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [3-2 Distributed Transactions](/en/post/ddia/distributed-transactions/), [5-2 Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/). For a Java implementation of idempotency keys, see [Idempotency](/en/post/systemdesign/idempotency-key/) in the System Design series; for the trade-offs of caches and materialized views, see [Caching in Depth](/en/post/systemdesign/caching/).

## In brief

In its fourth year, the logistics platform starts offering cash on delivery (COD): the driver collects cash from the recipient, and the platform pays the merchant every week. Every layer of the collection flow is rigorous. The COD service writes with an idempotency key, the ledger is updated inside a database transaction, and the payout is processed by Kafka with exactly-once semantics. At the end of the month, one merchant reports on their own: "You paid me too much."

```diagram
title: Collected once, paid out twice
actors: APP Driver App | GW API gateway | PAY COD service | MR Merchant payout
APP -> GW: Collect 1,200
  At 9 p.m., a driver completes a cash-on-delivery parcel in the mountains and collects NT$1,200 (New Taiwan dollars, about 30 to the US dollar) in cash. The app sends the collection record.
GW -> PAY: Request ID r-81
  The API gateway generates a request ID for every incoming HTTP request. The COD service uses it as the idempotency key, and the write succeeds.
GW --> APP: Timeout [danger]
  The response is lost on the mobile network in the mountains. The app waits 10 seconds with no response and retries automatically.
APP -> GW: Retry collection
GW -> PAY: Request ID r-95 [danger]
  The gateway treats the retry as a new request and generates a new ID. The COD service's idempotency check sees two different requests and writes two collection records.
PAY -> MR: Pay out 2,400 [danger]
  The weekly payout is computed from the collection records, so the merchant gets double. The database transaction, the idempotency key, and exactly-once all worked correctly at every layer. The duplicate was created at the very top of the flow, and no layer downstream could see it.
note APP: ID generated at source [ok]
  The fix: the app generates the ID at the moment the driver taps "Complete collection" and stores it on the phone. A retry carries the same ID, which travels all the way to the payout. Every day, compare the cash the drivers turned in, the collection records, and the payouts, instead of waiting for a merchant to report.
```

This post in brief:

- **No single system does everything**: a data system is composed of parts, a system of record plus derived systems computed from its log. Connect them with a log, not with a distributed transaction
- **This amounts to unbundling the database**: the replication log, indexes, and materialized views become separate systems, and application code is a function that derives output from input
- **How much to precompute versus compute at query time is a boundary you can move**: pushed to the extreme, even the user's screen is a derived view that subscribes to changes
- **The end-to-end principle**: guarantees at lower layers (TCP, transactions, exactly-once) cannot eliminate duplicates at the application level. The only way is to generate an ID at the very source and carry it to the end
- **Timeliness can be relaxed, integrity cannot**: and do not blindly trust the guarantees of any layer; keep verifying
- **Data systems affect real people**: prediction, tracking, and retention are design decisions

## Key ideas

### Composing systems from derived data

First write down the **data flow**: for each piece of data, where it is written, whether it is a system of record or derived data, and what it is derived from. As long as each piece of data has a single write point, and other systems derive from its log in the same order, they stay consistent (the CDC of 5-2).

| | Distributed transaction (3-2) | Deriving data from a log |
|---|---|---|
| Atomicity | Atomic commit | Deterministic replay and idempotence |
| Reading the latest | Locks; visible right after commit | Asynchronous; derived systems lag behind |
| Failure | One participant has a problem and everyone is stuck | Contained in one consumer, which just has to catch up |

**The limits of total order**: a log gives a total order, but a total order has a cost:

- A single log has a throughput ceiling, and once you shard it, order holds only within a shard
- Across regions, across microservices that each have their own database, and with offline clients, there is no single total order
- Total order broadcast is equivalent to consensus (4-3), so a global total order means paying the price of consensus

Without a total order, **causality** can get lost along the way. For example, a support agent first marks a parcel as "recipient refused" and then cancels the delivery. The two events travel through different systems, so the Dispatch Service may receive the cancellation first and the refusal second. The fix is to have an event carry the state it is based on. For example, the "cancel delivery" event carries the parcel version it saw, so downstream can tell which came first.

### Unifying batch and stream

Batch and stream both derive output from input. The only difference is whether the input has a boundary.

**Reprocessing lets a system evolve**: to switch to a different view, replay from the beginning to build a new view, run it alongside the old one for a while, and move reads over a piece at a time, with the option to go back at any moment. This is much safer than migrating in place.

- **Lambda architecture**: the same logic written twice, once for batch and once for stream, with results merged at query time. Keeping two codebases consistent is exhausting
- **Kappa**: stream only. To reprocess, start a second stream job that replays quickly from the start of the log, then switch over once it catches up. The name comes from a 2014 article by Jay Kreps
- Modern engines let the same program handle bounded and unbounded data. For example, the Apache Beam model can run on Flink, Spark, and Google Cloud Dataflow

### Unbundling the database

These functions already exist inside a database. Unbundled, each becomes a separate system:

| Inside the database | After unbundling |
|---|---|
| WAL, replication log | A CDC stream into Kafka |
| Secondary index | A search index, a table sharded by another key |
| Materialized view | A view maintained by a stream processor, a cache |
| Trigger | A consumer |
| Building an index: read a snapshot, then catch up on the changes made meanwhile | A new derived system: an initial snapshot, then keep reading CDC (5-2) |

The last row is very similar. In PostgreSQL, a plain `CREATE INDEX` blocks writes while it builds. `CONCURRENTLY` builds the index and catches up on the changes made meanwhile, which is the same thing as creating a new derived system.

**Unbundled or integrated**: an integrated database is easy to operate and gives good performance for a single query. An unbundled combination covers more kinds of workloads, but every additional system adds operational work. Unbundle only when no single product really meets the need. If one PostgreSQL can do it, do not unbundle yet.

### Designing applications around dataflow

- **Application code is a derivation function**: it derives indexes, views, features, and caches from the system of record. Like a spreadsheet, when an input changes, the cells that depend on it are recomputed automatically
- **Separate code from state**: the service itself is stateless, and state lives in databases and logs
- **Subscribe instead of query**: a shipping-fee estimate needs rates. Rather than calling the rate service on every request, subscribe to rate changes and keep a local copy (the stream-table join of 5-2). That removes one synchronous call and one point of failure. The cost is dealing with the copy's lag and time dependence

### Write path and read path

- **Write path**: precompute as data comes in, for example indexes, views, and caches
- **Read path**: compute at query time

The boundary between them can move. With no index, all the work happens at read time. Building an index moves some of the work to write time. Caching the results of common queries moves it one more step toward the write side.

Pushed to the extreme, **the client is also derived state**:

- An offline-first app keeps state locally and syncs when connected (the Driver App does this)
- The server pushes changes to the client (SSE, WebSocket), and the client, like a consumer, remembers where it has read up to and resumes from there on reconnect
- From a database change all the way to the user's screen, it is an end-to-end event stream

**Reads can be events too**: if you record read requests in a log as well, you can trace "what the user saw before making a decision." The cost is storage and I/O, so it is usually done only where auditing is needed.

### The end-to-end principle

Each layer's guarantee holds only within that layer:

- TCP removes duplicate packets, but only within one connection. If the connection drops and reconnects, it starts over
- A database transaction guarantees atomicity, but if `COMMIT` is sent and then times out, and the client retries, the transaction has run twice
- Exactly-once in stream processing holds only within its own scope (5-2)

The **end-to-end argument** of Saltzer, Reed, and Clark in 1984 says exactly this: some functions can be implemented completely and correctly only at the endpoints of the communication, and lower-level mechanisms can serve only as performance enhancements.

The approach: generate a unique request ID at the very source (the user's action), carry it to every write, and make it a unique constraint on each write. The request ID table is itself an event log, which you can use for auditing.

### Constraints

**Uniqueness requires consensus**: at any point in time, exactly one party must decide "who gets this name." The simplest approach is a single leader sharded by key (4-2, 4-3).

**Uniqueness with a log**: requests are written to a partitioned log by key. Each partition has one single-threaded consumer that decides in order: the first request succeeds, and the rest are rejected. The result is written to another log, and the requester waits for it. Different keys do not affect each other, so it scales.

**Cross-shard requests do not need atomic commit**: take a money transfer as an example:

1. The transfer request carries a request ID and is written to the partitioned log by payer A's account
2. This partition's processor checks A's balance in order, and once it passes, emits two events, "debit A" and "credit B," to the two shards where the accounts live
3. Each shard deduplicates by request ID and then applies the event

Once the request is in the log, both sides will eventually apply it. At-least-once delivery, deterministic processing, and deduplication add up to an effect of exactly once. Compared with the Saga of 3-2, no compensation is needed here: all of A's requests are checked in order in one partition, and once the check passes, both sides are guaranteed to apply it.

### Timeliness and integrity

| | Timeliness | Integrity |
|---|---|---|
| Meaning | Reading the latest state | No lost data, no contradictions, no wrong data |
| When violated | Temporary; wait a moment | Permanent; someone has to fix it |
| Example | The parcel tracking page updates a few seconds late | The books do not balance, a payout made twice |

Most of the time, **integrity matters far more than timeliness**: a credit card statement that shows up a day late is fine, but a wrong amount is not. Transactions give both at once. Log-based systems separate the two: integrity comes from deterministic derivation, idempotence, and request IDs, while timeliness depends on how far behind the system is.

**Interpreting constraints loosely**: many businesses already accept "violate first, compensate later": apologizing and compensating for overselling, airline overbooking, overdraft fees. If the cost of compensation is acceptable, you can write first and check afterward, instead of coordinating before every write.

**Avoiding coordination**: most operations do not need coordination across regions or shards. What truly needs serializability is usually a very small scope.

### Trust, but verify

System models assume that some things do not happen: disks do not silently corrupt data, and databases have no bugs. In reality these things are merely unlikely, not impossible. Jepsen's tests have found isolation-level violations and lost data in quite a few mature databases.

- **Continuous self-checking**: a distributed file system rereads data in the background and compares checksums, finding corruption before you need the data
- **A backup only counts once it has been restored**: rehearse restores regularly
- **Design for auditing**: keep the event log and derive data with deterministic code, and you can recompute it at any time and compare it with the current result
- **Verifiable logs**: Certificate Transparency uses a Merkle tree to make a log append-only, so anyone can verify that a given record really is in the log and that the log has not been rewritten

### Responsibility to people

**Predictive analytics**: using data to decide whether someone gets a loan, gets admitted, or receives a service. When a prediction is wrong, the person being predicted bears the cost.

- **Bias**: models learn from historical data, and the bias in that history gets amplified. Removing sensitive fields is not enough, because fields such as postal code or IP address can be proxies for them
- **Accountability**: a person rejected by an algorithm must be able to learn the reason, file an appeal, and have a human review it
- **Feedback loops**: a low score means fewer opportunities, which leads to an even lower score

**Privacy and tracking**:

- Users think they are using a service, but their behavior is also becoming data that is collected
- Consent is often not truly free: if you do not agree, you cannot use the service, and the terms are hard to understand
- Data is both an asset and a liability: it can leak, be misused, or be demanded. Do not collect data you do not need, and do not keep data you are done with
- Taiwan's Personal Data Protection Act requires that collection, processing, and use not exceed the scope necessary for a specific purpose (Article 5), and that data be deleted or its use stopped when the specific purpose no longer exists or the retention period expires (Article 11, with exceptions)

These are design decisions, not just a legal matter. The people who write the code know best what the system collects, how long it keeps it, and what it is used for.

## Architecture

### The logistics platform is really an unbundled database

| Role in a database | Platform component | Appears in |
|---|---|---|
| System of record | PostgreSQL, 4 shards | 1-2, 2-1, 2-2 |
| Replication log | WAL → Debezium → Kafka | 5-2 |
| Secondary index | Elasticsearch for support agent search | 1-3, 2-1 |
| Columnar index | ClickHouse for reports | 1-1 |
| Cache | Redis parcel tracking cache | 1-1 |
| Materialized view | Flink's stalled-parcel alert state | 5-2 |
| Batch derivation | Spark billing, Parquet archive | 1-3, 5-1 |
| Coordination | etcd | 4-1, 4-3 |

### What the logistics platform decided

| Problem | Decision |
|---|---|
| Duplicate collection | The request ID is generated when the app's "Complete collection" button is tapped and stored on the phone; a retry carries the same one. The collection record uses it as a unique constraint; the payout uses (merchant, week) as the idempotency key |
| Reconciliation | Every day, compare three sources: the cash the drivers turned in, the collection records, and the payout details. Every week, recompute the report from the event log and compare it with ClickHouse |
| Timeliness versus integrity | Parcel tracking and reports can be a few seconds late; collection and billing must be complete. If reconciliation fails, delay the payout: better a late payout than a wrong one |
| Parcel tracking page | Switched to subscription: parcel changes are pushed to the tracking page through CDC (SSE), with no more polling |
| Driver scoring | On-time rate alone does not decide dispatch or bonuses. The baseline is adjusted by region (mountains, outlying islands), and drivers can appeal, with a human reviewing |
| Personal data | Recipient phone numbers are masked 90 days after delivery; GPS traces keep only aggregates after 180 days; signature photos are visible only to that merchant and support agents; recipient data is not used for marketing |

## Review scenarios

### 1. Each promo code can be used only once (scooter sharing)

A New Year campaign issues 100,000 promo codes. Each can be used only once, and they can be redeemed in all three regions: north, central, and south. An engineer proposes that each region check on its own whether a code has been used, then sync to the other regions asynchronously.

<details>
<summary>Suggested answer</summary>

If each region checks on its own and syncs later, then during a disconnection or sync delay the same code can be used once in each of the three regions. Uniqueness has to be decided in one place.

The approach: redemption requests are written to a partitioned log by promo code. Each partition has one consumer that processes in order: the first request succeeds and the rest are rejected. The result is written back, and the app waits for it before displaying anything. Different codes go to different partitions, so it scales. Another option is to interpret the constraint loosely: allow a small number of duplicate redemptions and deduct them afterward from the books, provided the campaign can afford the loss.

</details>

### 2. The 41st parcel on Double 11 (logistics)

The reservation in 3-2 keeps a driver's quota strictly at no more than 40 parcels. On the night of Double 11 (the November 11 online shopping festival), the conditional update of the reservation becomes a hot spot, dispatch slows down, and a large number of parcels get stuck waiting for dispatch. Operations asks: does it really have to be this strict?

<details>
<summary>Suggested answer</summary>

Going over 40 parcels violates a constraint that can be compensated for: the extra one or two parcels can be reassigned to another driver the next morning. Unlike money, this is not an integrity problem.

The approach: during the campaign, switch to a loose interpretation. Each dispatch node dispatches based on the numbers it sees, allowing up to 5% over. Every 5 minutes, check, and automatically reassign the excess parcels and notify the drivers. The rest of the time, keep the strict reservation. Confirm the compensation method and the limit with operations first.

</details>

### 3. Every layer says it is fine (e-wallet)

Month-end reconciliation finds that the ledger database has 12 refunds, but the points service did not deduct the corresponding points. The ledger database's transactions all succeeded, Kafka monitoring shows no lag, and the points service's logs show no errors.

<details>
<summary>Suggested answer</summary>

Each layer sees only itself, so each layer is fine. Tracing it down, the points service's consumer, on encountering an event type it did not recognize (the newly added "partial refund"), simply skipped it and committed the offset, with no alert.

The fix: when a consumer meets an event it does not recognize, it should send it to a dead letter queue and raise an alert, not skip it silently (the compatibility rule of 1-3: an unknown field can be skipped, but an unknown event type cannot). More important is an end-to-end check: every day, recompute from the ledger's events the points each member should have, compare with the points service's result, and alert on any mismatch.

</details>

### 4. A new way to query (logistics)

Support agents want to look up parcel histories by the recipient's administrative district. The current search index does not have that field, and 800,000 parcels a day are being written.

<details>
<summary>Suggested answer</summary>

Do not change the mapping in place on the existing index and backfill while writes continue. Instead, build a new index and read from the start of the compacted parcel topic (5-2). Once it catches up, update it alongside the old index. In the support portal, let a subset of agents query the new index first, switch everyone over when there are no problems, and keep the old one for a while before deleting it.

This is the ability to evolve that reprocessing provides: the old and new views coexist, and you can go back at any time.

</details>

### 5. A dangerous-driving score (scooter sharing)

The platform computes a rider's "dangerous-driving score" from the number of hard brakes, and suspends the account when the score is too high. Six months later, support agents notice that most suspended riders live in areas with many hillsides.

<details>
<summary>Suggested answer</summary>

The number of hard brakes correlates with terrain height, so the score is in effect penalizing people who live in the mountains, not only people who ride dangerously. Region has become a proxy variable here. Suspended riders ride less and so have less data, which makes it hard for their scores to recover. This is a feedback loop.

The approach: adjust the baseline by terrain and road segment, and compare riders on the same segment. Warn before suspending, and explain which trips and which segments caused it. Provide an appeal that a human reviews. Regularly check the suspension rate by region.

</details>

### 6. Using recipient data for marketing (logistics)

The sales team wants to compile recipients' addresses and phone numbers into a list and sell it to merchants for ad targeting: "The data is all here with us anyway."

<details>
<summary>Suggested answer</summary>

This data was collected for delivery. Using it for marketing goes beyond the specific purpose of collection (Personal Data Protection Act, Article 5), and the recipients never consented. Moreover, recipients are not the platform's customers; they may not even know the platform exists.

The approach: refuse this use. Keep the data only for as long as delivery and after-sales need it, and delete or mask it when the period ends (Article 11). Restrict access by purpose and keep access logs. If the business truly needs it, the right way is for the merchant to obtain consent from their own customers, not for the logistics platform to supply the data.

</details>

## Design: end-to-end billing and data responsibility for scooter sharing

Conditions (fictional):

- A ride passes through the scooter unit, the gateway, the Ride Service, the ledger, and payment, each in a different system
- Both the scooter unit and the app can disconnect and resend
- At month end, you must be able to answer: which ride and which scooter-unit reports each charge corresponds to, and whether the total charged matches the ride records
- Ride traces can be used to improve fleet distribution, but riders care about privacy
- The platform wants to compute a "rider credit score" from the traces to decide whether a deposit is needed

The question: how do you make a ride be charged exactly once, from start to charge? How do you verify it? How should traces be used and retained? How should the credit score be designed, or should it be built at all?

<details>
<summary>Suggested solution</summary>

**End-to-end ID**

- The ride ID is generated when the app's "Start ride" button is tapped. Each report from the scooter unit carries the unit's own sequence number
- The ride ID is carried through to the ride record, the ledger entry, and the payment request, and each of them uses it as a unique constraint
- The payment request is sent to the payment provider with (ride ID, charge type) as the idempotency key

**Verification**

- Every day, compare three sources: the rides reported by scooter units (by sequence number), the ride records, and the charge details. List any rows where the three disagree and handle them
- Ledger entries can be recomputed deterministically from ride events. Recompute once a week and compare
- Rides that fail reconciliation are not charged yet: better a late charge than a duplicate one

**Traces**

- Fleet distribution needs only area-level demand: after 7 days, traces are aggregated to geohash and hour, and individual traces are deleted
- Complaints and accident investigations need the raw traces: keep them for 30 days, with a stated reason required for access and an access log
- Riders can view, download, and request deletion of their own traces (the right under Article 3 of the Personal Data Protection Act)

**Credit score**

- First ask whether to build it: a deposit decides whether a person can use the service at all. Deriving credit from traces easily turns where someone lives and what hours they work into proxy variables
- If it must be built, use only data directly related to repayment (past records of unpaid amounts), not traces. Tell the rider the reason for the deposit, provide an appeal, and regularly check the results by region and group

**When the conditions change**

- Operating across countries: personal data rules differ by country, so retention periods and uses are set per country, and data stays in the local cell (2-2)
- A partner insurance company wants riders' driving data: it requires each rider's individual, explicit consent, and refusing must not affect the basic service

</details>

Part 5 ends here, and so does the principles section: storage and encoding on one machine, replication and sharding across machines, concurrency and transactions, the unreliability of networks and clocks, consensus, and finally the dataflow that composes them all. Part 6 reviews in a different way: take a new domain and design it completely once, starting from requirements. Next: [Case Study: Scooter Sharing](/en/post/ddia/scooter-sharing-design/), starting with scooter sharing.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapters 13 and 14 (further reading; community Chinese translation led by Vonng: [Chapter 13](https://ddia.vonng.com/ch13/), [Chapter 14](https://ddia.vonng.com/ch14/))
- J. H. Saltzer, D. P. Reed, and D. D. Clark, [End-to-End Arguments in System Design](https://dl.acm.org/doi/10.1145/357401.357402), ACM TOCS, 1984
- Jay Kreps, [Questioning the Lambda Architecture](https://www.oreilly.com/radar/questioning-the-lambda-architecture/), O'Reilly Radar, 2014
- Apache Beam, [Beam Overview](https://beam.apache.org/get-started/beam-overview/)
- PostgreSQL documentation: [CREATE INDEX (CONCURRENTLY)](https://www.postgresql.org/docs/current/sql-createindex.html)
- IETF, [RFC 9162: Certificate Transparency Version 2.0](https://www.rfc-editor.org/rfc/rfc9162)
- [Jepsen analyses](https://jepsen.io/analyses)
- National Laws and Regulations Database of the Republic of China (Taiwan), [Personal Data Protection Act](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=I0050021) (in Chinese)
- ACM, [Code of Ethics and Professional Conduct](https://www.acm.org/code-of-ethics)
