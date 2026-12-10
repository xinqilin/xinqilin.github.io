---
title: "Case Study: Scooter Sharing, from Requirements and Estimates to the Data Architecture and the Principle Behind Each Decision"
description: "DDIA series Part 6-1: assembles the scattered scooter-sharing exercises into one design, from requirements and estimates to cell sharding, reservation and return flows, scooter unit communication, location data, derived data, and personal data retention, then six failures."
sourceHash: "a57be8aa0e34"
---

> **DDIA series** Part 6-1 | Previous: [Data Integration and Unbundling the Database](/en/post/ddia/data-integration-unbundling/) | Next: [Case Study: E-Wallet](/en/post/ddia/e-wallet-design/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> This post introduces no new principles; every decision is tagged with the post it comes from. Read Parts 1 to 5 first, or use this post as a review index.

## In brief

Every earlier post posed a scooter-sharing exercise. The answers are scattered across a dozen places, and some of the conditions conflict: the insurance requirement in 1-1 wants trajectories kept for a year, while the privacy concern in 5-3 wants individual trajectories deleted as early as possible. This post treats scooter sharing as a new project and does a complete design from the requirements, resolving those conflicts along the way.

First, the systems one ride passes through:

```diagram
title: The systems one ride passes through
actors: APP Rider App | CELL Taipei cell | CAR Scooter unit | MEM Member svc | PAY Payments
APP -> CELL: Nearby scooters
  Finding a scooter: the spatial index in the cell answers which scooters are available nearby. It is derived data, so a few seconds of delay is fine (1-1, 4-2).
APP -> CELL: Start ride
  The app generates the ride ID the moment the button is pressed and carries it through every later step, so every step can be retried safely (5-3).
CELL -> MEM: Verify member, pre-auth
  The member service is global and sharded by member ID (2-2); the pre-authorization uses the ride ID as its idempotency key (3-2).
CELL -> CAR: Unlock command
  The cell uses a conditional update to change the scooter from "available" to "in ride", so the same scooter cannot be rented to two people (3-1, 4-2). Commands use Protobuf, and the scooter unit's capability list decides what can be sent (1-3).
CAR --> CELL: Report every 5 s
  Location and battery are append-only and partitioned by day (1-1). Reports from the same scooter are ordered by the unit's sequence number, not by clocks (4-1, 4-2).
APP -> CELL: End ride
  Ending the ride is a local transaction in the cell that also writes the outbox in the same transaction; the app shows the fare immediately (3-2).
CELL -> PAY: Charge
  The charge is the pivot step that cannot be undone. On a timeout, query or retry with the same ride ID instead of starting a new charge (3-2, 5-3).
note CELL: Nightly rebalance, daily reconciliation [ok]
  Changes flow through CDC into Kafka and object storage, and a nightly batch produces the rebalancing plan (5-1, 5-2). Every day the records of the scooter unit, the rides, and the charges are compared three ways (5-3).
```

This post in brief:

- **Cut by city into cells**: things in a city are completed within the city, and a failure in one city does not affect the others; only members, payments, and cross-city queries are global
- **One scooter can be used by only one person at a time**: decided by a conditional update on the cell's single-primary database, not by Redis or an eventually consistent store
- **One ID per ride**: carried from the app all the way to the charge and the points, so every step can be retried, and the three records are reconciled at the end
- **Location is the largest volume of data**: the latest position, the trajectory, and analytics each use a different structure, all derived from the same scooter unit reports
- **Derived data is all derived from logs**: it can be late and it can be recomputed; personal data is retained for a period that depends on its purpose

## Key ideas

### Requirements

- 20,000 scooters across Taipei, Taichung, and Kaohsiung, with one overseas city to be added within two years
- The app finds nearby scooters: about 500 requests per second at peak, p99 under 200 ms
- The fare is shown within 3 seconds after the return; no double charges and no missed charges
- A failure in any one city's system must not affect the other cities
- Insurance and customer complaints need to pull the trajectory of a given scooter in a given time window, retained for one year
- Riders care about privacy; the personal data law requires use according to purpose and deletion when the retention period ends
- Operations needs a battery swap and rebalancing plan before 05:00 every day

### Estimates

```text
Location reports: peak 6,000 rides in progress / 5 s + 14,000 idle scooters / 300 s ≈ 1,250 per second
About 40 million per day, about 80 bytes each → 3.2 GB per day, about 1.2 TB per year (uncompressed)
Rides: average 15 minutes, 6,000 rides in progress at peak → about 7 starts and 7 ends per second
Finding scooters: about 500 per second at peak, reading 20,000 rows of constantly changing latest positions
```

Conclusion: the writes for rides themselves are few, and one PostgreSQL instance is more than enough. The volume is in location reports, but at 1,250 small append writes per second, one PostgreSQL instance per city can still handle it. The reason for sharding is not throughput but **fault isolation and overseas regulation**.

### Data inventory

| Data | System of record or derived | Guarantee needed | Where it lives |
|---|---|---|---|
| Scooter status (available, reserved, in ride) | System of record | Linearizable: one scooter, one person | The cell's PostgreSQL |
| Ride records | System of record | Events of one ride are ordered | The cell's PostgreSQL |
| Trajectories | System of record | Append-only, queried by (scooter, time) | The cell's PostgreSQL, partitioned by day plus BRIN |
| Latest position | Derived | A few seconds late is fine | The cell's Redis GEO |
| Members, phone binding | System of record | Phone number is unique (linearizable) | Global member service, sharded by member ID |
| Wallet balance, payment methods | System of record | Cannot go below zero | Global member service |
| My rides | Derived | A few seconds late is fine | Global index sharded by member ID |
| Hot zones, rebalancing plan | Derived | Recomputed every night | Object storage, published to Redis and PostgreSQL |

Only three kinds of data need linearizability: scooter status, phone binding, and balance. The first stays inside a cell, the other two live in the global service, and their writes are few (the design question in 4-2).

## Architecture

### Components

| Layer | Component | Contents |
|---|---|---|
| City cell | PostgreSQL, one primary and two standbys, `ANY 1` synchronous | Scooter status, reservations, rides, trajectories |
| City cell | Redis | Latest position (GEO), hot zone layer |
| City cell | Scooter unit gateway | Protobuf, capability list, command ID |
| Global | Member service, sharded by member ID | Accounts, phone binding, payment methods, wallet |
| Global | My-rides index | Member → ride ID and city, updated asynchronously from ride events |
| Global | Workflow engine | Durable execution of the return flow |
| Global | etcd, three availability zones | Cell routing table, leader lease for schedulers |
| Data pipeline | Debezium → Kafka | CDC and outbox for each cell's database |
| Data pipeline | Object storage plus Iceberg | Hourly Parquet files, input and output of rebalancing |
| Data pipeline | Spark, Flink | Nightly rebalancing plan, real-time dynamic pricing |

### Main tables

In the city cell (one copy per city):

| Table | Main columns | Constraints and indexes | Principle |
|---|---|---|---|
| `vehicles` | Scooter ID, status, current ride ID, firmware version, capability list | Status changes only through conditional updates | 3-1 |
| `rides` | Ride ID (generated by the app), scooter, member, start and end time, fare, the member's shard | Ride ID is the primary key; partial unique index: a scooter can have only one unfinished ride | 3-1, 5-3 |
| `vehicle_reports` | Scooter, unit sequence number, unit time, received time, position, battery | Partitioned by day, BRIN; unique (scooter, unit sequence number) blocks resends | 1-1, 4-2 |
| `commands` | Command ID, scooter, type, status | Command ID is unique | 1-3 |
| `outbox` | Event ID, type, `schema_version`, payload | Written in the same transaction as the business data and sent out by Debezium | 3-2, 5-2 |

In the global member service (sharded by member ID):

| Table | Main columns | Constraints and indexes | Principle |
|---|---|---|---|
| `members` | Member ID, home region, status (active, in arrears, suspended) | Primary key | 2-2 |
| `phone_bindings` | Phone number, member ID | A separate table sharded by phone number, with the number unique; binding claims the number here first | 4-2 |
| `ledger_entries` | Entry ID, member, amount, ride ID | Balance is the sum of entries and is never overwritten; (ride ID, type) is unique | 1-2, 3-2 |
| `member_rides` | Member, ride ID, city, time | Derived global index, updated asynchronously from ride events | 2-2 |

Two things worth noting:

- The partial unique index on `rides` and the conditional update on `vehicles` are a double safeguard: even if a bug in the code leaves out the condition, the database still blocks a second ride on the same scooter ("trust, but verify" in 5-3)
- `phone_bindings` is sharded by phone number, not by member ID: uniqueness has to be checked in one place, so the table is cut by the value being constrained (the global index in 2-2)

### Decisions and the principles behind them

| Area | Decision | Principle |
|---|---|---|
| Sharding | One cell per city; requests are routed by the city the scooter is in, and the routing table is in etcd | [2-2](/en/post/ddia/sharding/), [4-3](/en/post/ddia/consensus/) |
| Sharding | Members are sharded by a hash of member ID and shared by all cities; the member data of overseas residents lives in the local shard | [2-2](/en/post/ddia/sharding/) |
| Reservation | `UPDATE vehicles SET status = 'RESERVED' ... WHERE id = ? AND status = 'AVAILABLE'`, then check the affected row count; no two-step Redis commands and no Cassandra LWW | [3-1](/en/post/ddia/transactions-isolation/), [4-2](/en/post/ddia/linearizability-logical-clocks/) |
| Scooter unit | Protobuf, field numbers only grow and are never reused; the unit sends its capability list on connect; every command carries an ID and the unit remembers the IDs it has handled | [1-3](/en/post/ddia/encoding-evolution/) |
| Scooter unit | Reports from the same scooter are ordered by unit sequence number; event time uses the unit's clock, corrected for skew with the send and receive times | [4-1](/en/post/ddia/unreliable-networks-clocks/), [5-2](/en/post/ddia/stream-processing-cdc/) |
| Return | Ending the ride is a local transaction plus outbox; the charge, points, and receipt are executed in order by the workflow engine, each step idempotent by ride ID | [3-2](/en/post/ddia/distributed-transactions/) |
| Return | Pre-authorize when the ride starts and charge when it ends; a declined charge does not undo the ride, and the member goes into arrears | [3-2](/en/post/ddia/distributed-transactions/) |
| Location | Latest position in Redis GEO; hot cells get a short-lived cache; before a large event, hot cells are moved to dedicated nodes in advance | [1-1](/en/post/ddia/storage-retrieval/), [2-2](/en/post/ddia/sharding/) |
| Replication | Synchronous standby `ANY 1`; failover is left to the managed service; after a switch, derived data is reconciled against the new primary | [2-1](/en/post/ddia/replication/) |
| Retries | The app and services always use exponential backoff with jitter and cap total retries; the entry point drops requests based on queue length | [Part 0](/en/post/ddia/data-system-tradeoffs/), [4-1](/en/post/ddia/unreliable-networks-clocks/) |
| Scheduling | Schedulers that must run exactly once use an etcd lease with a fencing token, not a Redis lock | [4-1](/en/post/ddia/unreliable-networks-clocks/), [4-3](/en/post/ddia/consensus/) |
| Derived data | Search, the my-rides index, and analytics all read from CDC; Kafka topics for rides and charges do not enable unclean leader election | [5-2](/en/post/ddia/stream-processing-cdc/), [4-3](/en/post/ddia/consensus/) |
| Batch | The nightly rebalancing plan is triggered by dependencies, with versioned output switched over in one step; if unfinished at 03:30, move to regular machines; if still unfinished at 05:00, reuse yesterday's plan | [5-1](/en/post/ddia/batch-processing/) |
| Streaming | Dynamic pricing uses event-time windows; when the watermark falls behind, prices are not adjusted | [5-2](/en/post/ddia/stream-processing-cdc/) |
| Reconciliation | Every day, compare the rides reported by scooter units, the ride records, and the charge details; rides that fail reconciliation are not charged yet | [5-3](/en/post/ddia/data-integration-unbundling/) |

### A conflict between two exercises: how long to keep trajectories

1-1 assumes insurance needs to pull trajectories from the past year; 5-3 requires individual riders' trajectories to be deleted as early as possible. Both requirements can hold at once, because they ask for different things:

- **The scooter's trajectory**: kept for one year by (scooter, time); insurance and accident investigation want to know "where was this scooter at that time"
- **The link between trajectory and rider**: the member ID in the ride record is replaced with a pseudonym after 30 days; to find out who rode a given ride afterward, the only way is through the ride ID stored in the accident case, and access needs a reason and is logged
- **Data for analytics**: aggregated to geohash and hour after 7 days, without members
- Riders can query, download, and request deletion of their own ride data (the rights under Article 3 of the Personal Data Protection Act); personal fields are encrypted with one key per member, and deletion destroys the key, which also invalidates the copies in archives (5-2)

### What we deliberately left out

- **No global distributed database**: all linearizable data fits in one cell or one member shard, so cross-region consensus is not needed
- **No 2PC**: every step of the return flow is a local transaction that can be retried
- **No derived system becoming a system of record**: Redis positions and reservation status can be thrown away and rebuilt
- **No LSM database for trajectories**: PostgreSQL handles 1,250 per second, which saves running one more system; reevaluate when the fleet grows ten times or more (1-1)

## Review scenarios

The six scenarios this time all happen on the design above.

### 1. Primary database failover in the Taipei cell

<details>
<summary>Suggested answer</summary>

- **Confirmed writes are not lost**: with synchronous standby `ANY 1`, a reservation or return that was acknowledged is on at least one standby (2-1)
- **Requests in flight**: the app retries with the same ride ID; commands sent to the scooter unit carry a command ID, so a resend does not unlock twice
- **Derived data**: Redis latest positions are overwritten by the next scooter unit reports and recover within tens of seconds; CDC has to resume from the new primary, which may need reconciliation by position or a fresh snapshot (2-1, 5-2)
- **Scooter status disagrees with the physical scooter**: during those few seconds, some scooters were actually locked while the database still says "in ride". When a scooter unit reconnects, it reports its own lock state, the unit wins and the record is corrected, and the correction goes into reconciliation
- **Other cities**: completely unaffected

</details>

### 2. The member service is down for 10 minutes

<details>
<summary>Suggested answer</summary>

- Rides in progress are not affected: the return is a local transaction in the cell, and the charge and points queue up in the workflow engine and complete in order once the member service recovers
- New rides cannot start, because they need member verification and pre-authorization. A possible degradation: the cell caches members who have ridden recently and have no arrears, and lets them start a ride during the outage on "charge afterward", limited to one ride per person. This loosens the constraint (5-3), at the cost of a small risk of arrears, and it has to be agreed with the business in advance
- New member registration and phone binding are paused, because they need linearizable uniqueness (4-2)

</details>

### 3. Payments is unavailable for half an hour

<details>
<summary>Suggested answer</summary>

- Returns go on as usual and the app shows the fare; the charge step uses the ride ID as its idempotency key, retries with exponential backoff, and catches up once payments recovers
- A request that timed out at payments may actually have succeeded: query with the same ride ID before retrying (3-2)
- Pre-authorization for new rides will also fail, handled with the same degradation as scenario 2
- The daily three-way reconciliation lists every ride in this period, to confirm nothing was missed or charged twice

</details>

### 4. The Taichung cell is disconnected from the global services

<details>
<summary>Suggested answer</summary>

- This is a network partition (4-1, 4-2). The Taichung cell keeps working internally: rides in progress, returns, and scooter unit communication do not need the global services
- Operations that need the global services are affected: new rides need member verification (the degradation from scenario 2), and "my rides" cannot show the latest Taichung rides
- Outbox and CDC events pile up in Taichung and are sent after recovery; downstream deduplicates by ride ID, so nothing is processed twice
- Monitor the WAL retained by the replication slot; a long disconnect can fill the disk of the Taichung primary (5-2)

</details>

### 5. Crowds leaving on New Year's Eve

<details>
<summary>Suggested answer</summary>

- Read hot spots: 100,000 people query the scooters in the same area at once. Add a 1 to 2 second cache for hot cells; move the cells around the venue to dedicated nodes and warm them up in advance (2-2)
- Retry storm: when the API slows down, app retries double the traffic. Use backoff with jitter and cap total retries; the entry point drops requests based on queue length and replies "try again later" (Part 0)
- Reservation itself is not a hot spot: each scooter is a different row, so conditional updates do not conflict with each other
- Dynamic pricing is computed by event time, so a consumer backlog does not cause a wrong read of demand (5-2)

</details>

### 6. The 05:00 rebalancing plan is not out yet

<details>
<summary>Suggested answer</summary>

- First see which step the workflow scheduler is stuck on: the output of every step is persisted, so rerun from the failed step instead of starting over (5-1)
- The 03:30 checkpoint should already have moved the remaining steps to regular machines; if it did not, check whether this degradation is broken
- If it is still unfinished at 05:00, reuse yesterday's plan and notify operations; this is the degradation agreed in advance
- Afterward, check whether the input was larger than usual (a surge of reports from one city) and whether data skew occurred

</details>

## Design: adding a cross-city monthly pass

Conditions (fictional):

- New plan: NT$499 (New Taiwan dollars, about 30 to the US dollar) per month, the first 60 minutes each day are free, usable in all cities
- "Each day" is counted in Taiwan time
- A member has only one ride at a time, but may ride in different cities on the same day
- The fare must be shown within 3 seconds of the return

Question: where are the minutes used each day stored? How is the fare calculated at return? What happens across cities and during disconnections?

<details>
<summary>Suggested solution</summary>

**Minutes used: in the member service**

- They belong to the member, not to a city, so they go in the global member service, keyed by (member, date)
- "Today" is based on the ride's start time, converted to Taiwan time; a ride that crosses midnight belongs to the day it started, and this rule goes into the terms

**Fare at return: use the number the cell already knows**

- When a ride starts, the cell checks the member's eligibility with the member service and also fetches the minutes used today, storing them in the ride record
- At return, the cell computes the fare with this number and shows it within 3 seconds; because only one ride runs at a time, the number fetched at the start cannot be changed by another ride during the ride
- The first step of the charge flow updates the member service's minutes used, with the ride ID as the idempotency key

**Exceptions and corrections**

- If the member service is unreachable when a ride starts: assume 0 minutes used today, then recompute afterward with the member service's number and settle the difference (loosening the constraint, 5-3)
- Nightly reconciliation: recompute each member's minutes used and fares per day from the ride records and compare them with the charges

**When the conditions change**

- Allow one account to ride two scooters at once (a family plan): the number fetched at the start may be stale, so instead "reserve" the free minutes available to this ride with a conditional update in the member service (reserve first, from 3-2)
- An overseas city counts "each day" in local time: the date conversion rule follows the member's city and goes into the plan terms

</details>

Most of the data in scooter sharing can be a few seconds late and can be compensated afterward. Next post: [Case Study: E-Wallet](/en/post/ddia/e-wallet-design/), which uses the same method to design the other extreme, where every cent must be right and regulators will come to audit the books.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026 (further reading; community Chinese translation: [table of contents](https://ddia.vonng.com/toc/))
- The scooter-sharing exercises in each post of this series: [1-1 Location data](/en/post/ddia/storage-retrieval/), [1-3 Scooter unit message format](/en/post/ddia/encoding-evolution/), [2-2 Multi-city sharding](/en/post/ddia/sharding/), [3-2 Return flow](/en/post/ddia/distributed-transactions/), [4-2 Consistency map](/en/post/ddia/linearizability-logical-clocks/), [5-1 Nightly rebalancing plan](/en/post/ddia/batch-processing/), [5-3 End-to-end billing and data responsibility](/en/post/ddia/data-integration-unbundling/)
- National Laws and Regulations Database of the Republic of China, [Personal Data Protection Act](https://law.moj.gov.tw/LawClass/LawAll.aspx?pcode=I0050021) (in Chinese)
