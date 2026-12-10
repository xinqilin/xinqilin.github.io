---
title: "Trade-offs in Data Systems: The DDIA Series Map, and How to Describe Performance, Reliability, and Scalability"
description: "DDIA series Part 0: the series map and logistics platform setup, four trade-offs (operational vs analytical, system of record vs derived data, cloud vs self-managed, single machine vs distributed), and describing requirements with percentiles and load."
sourceHash: "92d489652b74"
---

> **DDIA series** Part 0 (map) | Next: [Storage and Retrieval](/en/post/ddia/storage-retrieval/)

## Series map

This series is a set of study notes on the second edition of *Designing Data-Intensive Applications* (DDIA below). It covers the principles underneath data systems: how data is stored, how it is replicated and sharded, how it stays correct under concurrency and failures, and how other systems are derived from one copy of data.

It is the principles layer of the [System Design series](/en/post/systemdesign/system-design-thinking/). System Design answers "what should this scenario choose"; this series answers "how does it work underneath, what does it guarantee, what does it not guarantee, and what does it look like when it breaks". Where both series cover a topic, this one explains only the mechanism, and the application scenarios and Java implementations link back to the matching System Design posts.

The whole series follows one fictional logistics startup. It handles last-mile parcel delivery for e-commerce: drivers scan every parcel with an app and report their location during delivery, recipients and support agents need to see where a parcel is at any moment, and at the end of the month the startup settles with merchants. The system starts with one database, and each post begins with the wall it hits as it grows. Two other domains supply the practice questions: the "Review scenarios" and "Design" sections of each post move the same principle to **scooter sharing** and an **e-wallet**, and Part 6 does a full design for each of those two domains.

Every post has the same five sections:

1. **In brief**: a few sentences and one diagram; read only this if you have five minutes
2. **Key ideas**: mechanisms and terms, with what each concept guarantees and what it does not
3. **Architecture**: how real systems implement it, and what the logistics platform finally did
4. **Review scenarios**: look at the symptoms and work out the cause yourself, then expand the answer
5. **Design**: one design problem with a suggested answer, and how the answer changes when the conditions change

| Part | Topic | Posts |
|---|---|---|
| 0 Introduction | Trade-offs and non-functional requirements | This post |
| 1 Single machine | Data on one machine | [1-1 Storage and Retrieval](/en/post/ddia/storage-retrieval/), [1-2 Data Models and Query Languages](/en/post/ddia/data-models/), [1-3 Encoding and Evolution](/en/post/ddia/encoding-evolution/) |
| 2 Multiple machines | One copy of data on many machines | [2-1 Replication](/en/post/ddia/replication/), [2-2 Sharding](/en/post/ddia/sharding/) |
| 3 Concurrency | Many people changing data at the same time | [3-1 Transactions and Isolation Levels](/en/post/ddia/transactions-isolation/), [3-2 Distributed Transactions](/en/post/ddia/distributed-transactions/) |
| 4 Distributed | Networks, clocks, and consensus | [4-1 Unreliable Networks and Clocks](/en/post/ddia/unreliable-networks-clocks/), [4-2 Linearizability and Logical Clocks](/en/post/ddia/linearizability-logical-clocks/), [4-3 Consensus](/en/post/ddia/consensus/) |
| 5 Derived data | Computing other systems from the system of record | [5-1 Batch Processing](/en/post/ddia/batch-processing/), [5-2 Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/), [5-3 Data Integration and Unbundling the Database](/en/post/ddia/data-integration-unbundling/) |
| 6 In practice | Designing from scratch in another domain | [6-1 Case Study: Scooter Sharing](/en/post/ddia/scooter-sharing-design/), [6-2 Case Study: E-Wallet](/en/post/ddia/e-wallet-design/) |

A few conventions to know before reading:

- **The book**: Martin Kleppmann and Chris Riccomini, *Designing Data-Intensive Applications*, 2nd edition (O'Reilly, March 2026). For each post I checked the coverage against the matching chapters of the book (I read the community Chinese translation led by Vonng). The structure, examples, and diagrams are original, and facts are based on papers and official documentation. Chapter 14 of the book is about ethics; this series does not give it a post of its own, and privacy is discussed where the story runs into it
- **The story is fictional, the numbers have sources**: the plots and numbers for the logistics platform, scooter sharing, and the e-wallet are made up for illustration; research figures that are quoted come with a source
- **No runnable examples**: where needed, SQL or configuration snippets illustrate a point; the Java implementations are in the System Design series
- **How to read**: in Part order, the story is most coherent. If you only want to review one topic, read that post's "In brief" and "Review scenarios"

### How this series maps to the System Design series

| This series | The book, 2nd edition | Application posts in the System Design series |
|---|---|---|
| Part 0 | Chapters 1, 2 | [Latency, Throughput, and p99](/en/post/systemdesign/latency-throughput/), [Napkin Math for Capacity Estimates](/en/post/systemdesign/napkin-math/), [Vertical Scaling, Horizontal Scaling, and Stateless Services](/en/post/systemdesign/scaling-stateless/) |
| 1-1 Storage and Retrieval | Chapter 4 | [B-Tree vs LSM-Tree](/en/post/systemdesign/btree-vs-lsm/), [Indexes and B+Trees](/en/post/systemdesign/index-btree/), [Full-Text Search and Inverted Indexes](/en/post/systemdesign/full-text-search/), [Geohash and Geospatial Indexes](/en/post/systemdesign/geohash/) |
| 1-2 Data Models and Query Languages | Chapter 3 | [SQL vs NoSQL](/en/post/systemdesign/sql-vs-nosql/) |
| 1-3 Encoding and Evolution | Chapter 5 | [REST, gRPC, and GraphQL](/en/post/systemdesign/rest-grpc-graphql/) |
| 2-1 Replication | Chapter 6 | [Replication and Replication Lag](/en/post/systemdesign/replication-lag/), [Redundancy, Failover, and DR](/en/post/systemdesign/redundancy-failover-dr/) |
| 2-2 Sharding | Chapter 7 | [Sharding](/en/post/systemdesign/sharding/), [Consistent Hashing](/en/post/systemdesign/consistent-hashing/) |
| 3-1 Transactions and Isolation Levels | Chapter 8 | [Transactions and Isolation Levels](/en/post/systemdesign/transaction-isolation/) |
| 3-2 Distributed Transactions | Chapter 8 | [Sagas and the Outbox Pattern](/en/post/systemdesign/saga-outbox/), [Idempotency and Idempotency Keys](/en/post/systemdesign/idempotency-key/) |
| 4-1 Unreliable Networks and Clocks | Chapter 9 | [Timeouts, Retries, Backoff, and Jitter](/en/post/systemdesign/timeout-retry-backoff/), [Distributed Locks and Fencing Tokens](/en/post/systemdesign/distributed-lock/) |
| 4-2 Linearizability and Logical Clocks | Chapter 10 | [CAP and PACELC](/en/post/systemdesign/cap-pacelc/), [Distributed IDs](/en/post/systemdesign/distributed-id/) |
| 4-3 Consensus | Chapter 10 | [Consensus and Raft](/en/post/systemdesign/consensus-raft/) |
| 5-1 Batch Processing | Chapter 11 | [Batch and Stream Processing](/en/post/systemdesign/batch-vs-stream/) |
| 5-2 Stream Processing and CDC | Chapter 12 | [Message Queues](/en/post/systemdesign/message-queue/), [Pub/Sub and Delivery Semantics](/en/post/systemdesign/pubsub-delivery-semantics/) |
| 5-3 Data Integration and Unbundling the Database | Chapter 13 | [Sagas and the Outbox Pattern](/en/post/systemdesign/saga-outbox/), [Caching in Depth](/en/post/systemdesign/caching/) |

## In brief

On launch day the logistics platform is simple: one cloud-managed PostgreSQL as the primary database, one Redis for the parcel-tracking cache, and operations reports that query the primary database directly. Following one "delivered" scan through the system shows the trade-offs in this post.

```diagram
title: Where one "delivered" scan goes
row: DRV Driver App | API Delivery API | DB PostgreSQL
row: CUS Recipient | C Redis cache | RPT Ops report
step: Written to the system of record
  At 3:12 p.m., the driver scans the parcel at the recipient's door and taps "Delivered". In one transaction, the Delivery API updates the parcel status and inserts a scan event. From this moment, those two rows in PostgreSQL are the only basis for "this parcel was delivered".
DRV -> API: Scan: delivered
API -> DB: Write scan data [ok]
step: Deriving the tracking cache
  After the write succeeds, the API also updates the tracking result in Redis. When the recipient opens the tracking page, it reads the cache and does not touch the primary database. Everything in the cache can be recomputed: delete it, and recomputing from PostgreSQL brings it back.
API -> C: Update tracking
CUS -> API: Track parcel
note C: Derived data
step: Deriving the report
  Every morning, the operations report aggregates yesterday's delivery rate for each depot. In the first year it queries the primary database directly; with small data nobody minds. The next post shows it turning into an incident at the start of a month.
RPT -> DB: Aggregate scans
step: Derived data can be wrong, the system of record cannot
  One day the Redis update fails. The tracking page shows "In transit" while support sees "Delivered" in the portal. This is not data loss: the cache is derived, and recomputing from the primary database fixes it. The other way around, if that write to the primary database were lost, there would be nowhere to restore it from.
note C: Still "In transit" [danger]
API -> DB: Source of truth [ok]
```

- **System of record and derived data**: the place where a fact is first written is the system of record; caches, search indexes, reports, and recommendations are derived data computed from it. Derived data can be recomputed when it breaks; when the system of record breaks, there is nowhere to restore it from, so the two have different design standards
- **Operational versus analytical**: one side is many small reads and writes where latency matters, the other is a few large scans where throughput matters. On the same machine, the latter drags down the former
- **Cloud versus self-managed, and single machine versus distributed, are trade-offs, not an upgrade path**: distributed buys fault tolerance and scale and pays with partial failures and harder debugging. When one machine is enough, one machine is usually better
- **Non-functional requirements need numbers**: describe performance with percentiles; reliability means "still working when faults happen"; for scalability, describe the load first; maintainability is operability, simplicity, and evolvability

## Key ideas

### Operational versus analytical

The difference between the two kinds of work is not whether they use SQL but the access pattern:

| Aspect | Operational (OLTP) | Analytical (OLAP) |
|---|---|---|
| Typical read | Look up a few rows by key | Scan many rows, read a few columns to aggregate |
| Typical write | Single writes produced by user actions | Batch imports or event streams |
| Who uses it | End users, through applications | Analysts, reports, model training |
| What the data represents | Current state | History over a period of time |
| Scale | GB to TB | TB to PB |
| What matters | Latency of each request | Overall throughput |

There are two reasons to separate them. One is resources: a query that scans a whole month of data takes the disk and CPU that operational queries also need (the incident in the next post). The other is format: operational data suits row-by-row storage, analytical data suits column-by-column storage (columnar storage, next post).

Where analytical data lives has changed a few times. A **data warehouse** uses ETL to organize data from different systems into a fixed schema; a **data lake** puts raw files (mostly Parquet) in object storage and leaves each user to interpret them; a **lakehouse** adds a table format on top of the data lake (Apache Iceberg, Delta Lake) to bring back transactions and schema management. There are also HTAP databases that handle both kinds of work. They shorten the time from "a transaction happens" to "it can be analyzed", but only for their own system; integrating data from multiple sources still needs a warehouse.

### System of record and derived data

- **System of record**: the place where data is first written; when there is a conflict, it wins. It is usually normalized, with each fact stored once
- **Derived data**: the result of transforming or computing from other data, such as caches, search indexes, materialized views, reports, and machine learning features. It is deliberate redundancy that makes some kind of read faster
- **How to tell**: if you delete it, can you compute it back from somewhere else? If yes, it is derived data
- **The role depends on usage, not on the product**: Redis used as a parcel-tracking cache is derived data; Redis storing users' shopping carts is a system of record

This distinction is used all the way through Part 5: how derived data is synchronized out of the system of record, and how it is rebuilt when synchronization fails.

### Cloud versus self-managed

| Aspect | Cloud-managed service | Self-managed |
|---|---|---|
| Getting started | A database in a few minutes | You need to prepare machines, backups, and monitoring |
| Cost | Pay per use; good value when load fluctuates a lot | Large up-front investment; more predictable when load is steady |
| Control | You cannot see the internals; little you can do when something breaks | You can debug all the way down to the source code |
| Operations | The provider handles backups, upgrades, and failover | You do all of it yourself |
| Lock-in | High cost of switching providers | Your own decision |

Cloud-native databases have one more architectural difference: **separation of storage and compute**. Amazon Aurora replaces the database's storage layer with distributed storage replicated across availability zones, and the database node sends only the redo log down to it; Snowflake keeps data in object storage, and compute clusters can scale independently. The benefit is that compute can scale elastically and multiple tenants can share storage; the cost is that I/O that used to hit a local disk becomes a network request.

The operations work changes too: much of capacity planning becomes cost optimization, because resources can be bought at any time and the question becomes whether they are worth it.

### Single machine versus distributed

The usual reasons to choose distributed are:

- **Fault tolerance**: when one machine fails, the service continues
- **Scale**: the data volume or traffic exceeds the limit of one machine
- **Latency**: put data in a region close to the users
- **Regulation**: data must be stored in a specific country or region

The cost is that the network can delay and can break, and you cannot tell whether the other side is slow or dead (Part 4); an operation may succeed on some nodes and fail on others; and debugging means piecing together a timeline across several machines.

The capability of a single machine is often underestimated. In 2015, McSherry et al. examined several data-parallel systems published at top conferences and found that some of them could not beat a single-threaded implementation in any of the reported configurations. This does not mean distributed systems are useless; it is a reminder that what distribution buys must be worth its cost.

Microservices and serverless belong to this question too. When every service owns its own database, you have deliberately turned the system into a distributed one, and consistency across services has to be handled separately (3-2 and Part 5).

### Describing performance

- **Response time** is the total time the user perceives: the time the service spends processing, plus queueing and the network. Queueing is often the main cause of tail latency
- **Use percentiles, not the average**: p50 represents the typical case, and p99 represents the slowest 1% of users. The average is pulled by a few extreme values and does not show how many people are affected
- **Tails get amplified**: when a request waits for several downstream calls to all return, any one being slow makes the whole request slow. Dean and Barroso give this example: each server has only 1% of requests taking longer than 1 second, but when a request has to wait for 100 servers, about 63% of requests take longer than 1 second (1 − 0.99¹⁰⁰)
- **An SLO** writes these down as a target, for example "p99 of the parcel-tracking API is under 300 milliseconds"

For a full explanation of percentiles and Little's Law, see [Latency, Throughput, and p99](/en/post/systemdesign/latency-throughput/) in System Design.

Overload has one especially stubborn state: **metastable failure**. The triggering event (a traffic spike, a brief network problem) has already gone, but the system stays stuck at low throughput, usually held there by a feedback loop such as retries: requests time out, clients retry, the load goes up, and more requests time out. The countermeasure is to break the feedback loop: exponential backoff with random jitter, a cap on the total amount of retries, and actively dropping requests beyond capacity. For details see [Timeouts, Retries, Backoff, and Jitter](/en/post/systemdesign/timeout-retry-backoff/).

### Reliability

- **Fault and failure**: a fault is one component misbehaving; a failure is the whole system ceasing to provide service. The goal of reliability is to keep faults from turning into failures, not to keep faults from happening
- **Hardware faults are mostly independent**: one disk failing usually does not make another one fail, so redundancy (RAID, multiple machines, multiple availability zones) can handle them
- **Software faults are often correlated**: the same bug triggers on every machine at the same time, and redundancy cannot save you. The countermeasures are isolation (gradual rollouts, splitting users into cells that do not affect each other), monitoring, and fast rollback
- **People are one of the biggest sources of faults**: Oppenheimer et al. analyzed the failure records of three large Internet services, and for two of them the largest single cause of failure was operator error. The countermeasure is not to tell people to be careful but to make mistakes easy to notice and easy to roll back: progressive rollouts, review for configuration changes too, and clear monitoring
- **Deliberately injecting faults** (chaos engineering) verifies that fault tolerance really works, instead of working only in the design document

### Scalability

Scalability is not a property a system either "has" or "does not have". It is a question: **when the load becomes N times what it is now, how do we keep performance?** Before answering, describe the load: how many writes per second, the read/write ratio, how many downstream calls one request fans out to, how large the data is, and how fast the data expires.

| Architecture | Approach | Limit |
|---|---|---|
| Shared memory | Buy a bigger machine (vertical scaling) | Cost grows non-linearly, there is a ceiling, and it is still one machine |
| Shared disk | Several machines access the same storage | Coordination cost of locks and cache consistency |
| Shared nothing | Each machine has its own CPU, memory, and disk (horizontal scaling) | Data has to be spread out, and operations across nodes get complicated |

Separation of storage and compute in cloud-native databases can be seen as a new version of shared disk: the shared storage layer is itself a distributed system.

### Maintainability

Most of a system's cost is spent after it goes live. Three aspects:

- **Operability**: easy to monitor, easy to automate, predictable behavior, and a runbook to follow when something breaks
- **Simplicity**: remove accidental complexity, that is, complexity that comes from how something is implemented and not from the problem itself; use good abstractions to hide the details
- **Evolvability**: can be changed when requirements change. Data outlives code, so the evolution of schemas and encoding formats (1-3) is the hardest part of this

## Architecture

Before launch, the platform team (six backend engineers, no dedicated DBA) first wrote the load down as numbers:

```text
Scale (year one): 40 depots, 1,200 drivers, 150,000 parcels per day
Scan events: 150,000 parcels × 8 scans on average = 1,200,000 per day
Driver location: 1,200 drivers × 1 per 10 seconds × 10 delivery hours = 4,320,000 per day
Writes cluster in the 10 delivery hours: 5,520,000 ÷ 36,000 seconds ≈ 150 per second, about 460 at a 3x peak
Data size: about 200 bytes per row, 2 to 3 times that with indexes, 2 to 3 GB per day
Parcel tracking: about 500,000 lookups per day, p99 target 300 milliseconds
```

Then they made decisions based on these numbers:

| Decision | Choice | Reason |
|---|---|---|
| Cloud or self-managed | Cloud-managed PostgreSQL | Six people and no DBA; leave backups and failover to the provider |
| Single machine or distributed | One primary database plus one standby in a different availability zone | A few hundred writes per second at peak is fine for one machine; the standby buys fault tolerance, not scale |
| System of record | Parcels, scan events, and driver locations all in PostgreSQL | Only one place has the final say |
| Derived data | Tracking results in Redis | High tracking volume, read-heavy and write-light; if it breaks it can be recomputed |
| Analytics | Reports query the primary database directly | Data is small in the first year, so don't run one more system yet |

The last row is a debt taken on deliberately. They knew that putting operational and analytical work together would cause trouble sooner or later; they just did not know when.

## Review scenarios

Work out the cause yourself first, then expand the answer.

### 1. The average is fast, yet support gets complaints (logistics)

The average response time of the parcel-tracking API is 80 milliseconds, and the dashboard is all green. Yet support says people report every day that the tracking page "keeps spinning". The page calls five internal services at the same time: parcels, scan records, driver location, estimated delivery time, and proof-of-delivery photo, and shows nothing until all of them return.

<details>
<summary>Suggested answer</summary>

The average does not show the tail, and fan-out amplifies the tail. Suppose each of the five services has 1% of requests taking more than 1 second; the share of pages taking more than 1 second is about 1 − 0.99⁵ ≈ 4.9%, which with 500,000 lookups a day is more than 20,000 spinning pages.

What to look at is the p99 of the whole page, and the p99 of each downstream service. Ways to improve: set a timeout for each downstream call and allow degradation (the proof-of-delivery photo loads later), or send a hedged request to a slow downstream and take whichever result comes back first.

</details>

### 2. Treating the search index as the primary data (logistics)

Parcel search in the support portal runs on Elasticsearch, which is much nicer than PostgreSQL. Someone proposes: when a recipient's address is corrected, just change it in Elasticsearch, since support only looks there.

<details>
<summary>Suggested answer</summary>

This gives the same fact two systems of record. PostgreSQL still has the old address, and the Driver App reads PostgreSQL too; the day the search index is rebuilt, every correction made directly in Elasticsearch disappears.

The rule is that writes go only to the system of record, and derived systems are synchronized from it (CDC in Part 5). To decide whether a system is derived data, ask whether it can be rebuilt after deleting it.

</details>

### 3. "We are on the cloud, so we don't need to think about availability" (e-wallet)

The wallet team put the database on a cloud-managed service in a single availability zone, with the reason "the provider has an SLA".

<details>
<summary>Suggested answer</summary>

An SLA is a compensation clause for when the provider fails to deliver, not a guarantee that the service stays available. A managed database in a single availability zone goes down just the same when that zone has a problem.

Availability also multiplies: a payment goes through three layers, the API, the database, and the payment gateway; if each is 99.9%, the chain is about 99.7%, which can mean more than two hours of downtime a month. What a managed service handles for you is the implementation of backups and failover; whether to use multiple availability zones and how much downtime is acceptable are still your decisions.

</details>

### 4. The rain stopped, but the system will not come back (scooter sharing)

On a Friday night it rains heavily, everyone opens the app to find a scooter at the same time, and the API slows down. The app is configured with a 3-second timeout and retries immediately three times. Half an hour later the rain has stopped and traffic is back to normal, but the API is still saturated, with a success rate under 20%.

<details>
<summary>Suggested answer</summary>

This is a metastable failure: the trigger (the traffic spike) is gone, and the retries keep the system in the overloaded state. Each timed-out request becomes four requests, and the servers are busy with requests the clients gave up on long ago, so very little real work gets done.

First get the system to recover: drop requests beyond capacity at the entry point, and temporarily turn off retries or drain the queue. Then fix the feedback loop: exponential backoff with random jitter, a cap on the total amount of retries (a retry budget), and servers that reject requests proactively based on queue length.

</details>

### 5. "Start with a distributed database so we never have to rewrite" (e-wallet)

The wallet team expects at most 50 transactions per second in the first year, but someone argues for using a distributed SQL database right away, so that nothing has to be rewritten later.

<details>
<summary>Suggested answer</summary>

First ask what distribution would buy. 50 per second is far below what one machine can do, so it is not for scale; if it is for fault tolerance, one machine with a synchronous standby can already deliver "a confirmed transaction is not lost". Every write in a distributed SQL database has to reach consensus across nodes, so latency is higher than on a single machine, and operations and debugging are more complicated.

Distribution is worth it when writes exceed one machine, when several regions need to accept writes at the same time, or when data must not be lost even if a whole region fails. Until then, the better investment is evolvability: data access concentrated in one layer and a fixed process for schema changes, so that sharding or changing the database later is still feasible.

</details>

## Design: the first data architecture for an e-wallet

Conditions (fictional):

- 500,000 members, 300,000 payments and transfers per day, with lunch and dinner peaks of about 50 per second
- Every transaction must not be charged twice or recorded short, and transaction records must be kept for at least 7 years for audits
- A team of 8, no dedicated DBA
- Operations needs daily reconciliation and merchant reports
- Assume the regulator requires data to stay in the country

Questions:

1. Write the non-functional requirements as numbers that can be verified
2. Decide between cloud and self-managed, and between single machine and distributed
3. List the system of record and the derived data

<details>
<summary>Suggested solution</summary>

**Non-functional requirements**

| Requirement | Target |
|---|---|
| Performance | p99 of the payment API under 500 milliseconds (excluding the external payment gateway) |
| Availability | 99.95% per month, about 22 minutes of allowed downtime |
| Data loss | A transaction that was reported successful must not be lost (RPO = 0) |
| Recovery time | Writes restored within 5 minutes after the primary database fails |
| Load | Peak of 50 writes per second, read/write ratio about 5 to 1, expected to triple every year |

**Deployment**: cloud-managed PostgreSQL in a domestic region, with one primary database and one **synchronous** standby in a different availability zone. Synchronous replication means a confirmed transaction exists in at least two availability zones, at the cost of one extra cross-zone round trip on every commit. No distribution: the load is far from the limit of one machine, and distribution would buy nothing.

**System of record and derived data**

- System of record: members, accounts, and transaction ledger entries (append-only, never modified)
- Balance: it can be summed from the ledger entries, but the check at the time of a debit has to be immediate, so it is updated in the same transaction as the ledger entries and belongs to the system of record together with them
- Derived data: reconciliation reports, merchant reports, and risk-control features, sent to a separate analytical store and not run on the primary database

**When the conditions change**

- Transaction volume grows beyond what one machine can write: shard by member (2-2); a transfer across shards becomes a distributed transaction (3-2)
- Operating in several countries with low-latency writes everywhere: deploy across regions; this is when distributed SQL or sharding by region becomes worthwhile
- Reports get heavy and start affecting payment latency: an analytical store and a columnar format (1-1)

</details>

The logistics platform went live following the plan above. Half a year later, on the morning of the first day of a month, operations ran last month's depot on-time-rate report, and the p99 of parcel tracking jumped from 120 milliseconds to 2.5 seconds. The next post starts from there: [Storage and Retrieval](/en/post/ddia/storage-retrieval/).

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapters 1 and 2 (further reading; community Chinese translation: [Chapter 1](https://ddia.vonng.com/ch1/) (in Chinese), [Chapter 2](https://ddia.vonng.com/ch2/) (in Chinese))
- Jeffrey Dean and Luiz André Barroso, [The Tail at Scale](https://research.google/pubs/the-tail-at-scale/), Communications of the ACM, 2013
- Frank McSherry, Michael Isard, and Derek G. Murray, [Scalability! But at what COST?](https://www.usenix.org/conference/hotos15/workshop-program/presentation/mcsherry), HotOS 2015
- David Oppenheimer, Archana Ganapathi, and David A. Patterson, [Why do Internet services fail, and what can be done about it?](https://www.usenix.org/conference/usits-03/why-do-internet-services-fail-and-what-can-be-done-about-it), USITS 2003
- Nathan Bronson et al., [Metastable Failures in Distributed Systems](https://sigops.org/s/conferences/hotos/2021/papers/hotos21-s11-bronson.pdf), HotOS 2021
- Alexandre Verbitski et al., [Amazon Aurora: Design Considerations for High Throughput Cloud-Native Relational Databases](https://www.amazon.science/publications/amazon-aurora-design-considerations-for-high-throughput-cloud-native-relational-databases), SIGMOD 2017
- Midhul Vuppalapati et al., [Building An Elastic Query Engine on Disaggregated Storage](https://www.usenix.org/conference/nsdi20/presentation/vuppalapati), NSDI 2020
- Michael Armbrust et al., [Lakehouse: A New Generation of Open Platforms that Unify Data Warehousing and Advanced Analytics](https://www.cidrdb.org/cidr2021/papers/cidr2021_paper17.pdf), CIDR 2021
