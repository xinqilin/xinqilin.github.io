---
title: "Case Study: E-Wallet, from Requirements and Estimates to Ledger Architecture, and the Principle Behind Every Decision"
description: "DDIA series Part 6-2: combines the e-wallet exercises from earlier posts into one design: requirements and estimates, double-entry ledger, constraints, sharding by member, cross-shard transfers, replication, settlement, risk control, and six failure drills."
sourceHash: "4568a1ffeb3a"
---

> **DDIA series** Part 6-2 | Previous: [Case Study: Scooter Sharing](/en/post/ddia/scooter-sharing-design/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> This post has no new principles; every decision is marked with the post it comes from. Most scooter-sharing data can arrive a few seconds late and be fixed up afterward. The e-wallet is the opposite, so reading the two side by side makes the trade-offs clearer.

## In brief

In Part 0 the e-wallet was one PostgreSQL with one synchronous standby. Each later post's exercise made it grow a little: double-entry ledger, offline allowance, sharding by member, cross-shard transfers, settlement time, real-time risk control. This post assembles them into one design and resolves the places where the exercises contradict each other.

The hardest part of a wallet is the cross-shard transfer:

```diagram
title: A sends NT$500 to B on another shard
actors: APP Member App | API Payment API | SA A's shard | K Kafka | SB B's shard
APP -> API: Transfer NT$500
  (NT$ is New Taiwan dollars, about 30 to the US dollar.) The app generates a request ID the moment the member taps confirm, and every retry carries the same one (5-3).
API -> SA: Debit and entries
  One local transaction on A's shard: a conditional balance update (deduct only if the balance is at least 500), the debit entry, the transfer record (status "debited"), and an outbox row (1-2, 3-1, 3-2).
API --> APP: Processing
  The app shows "Transfer in progress". A's money is already deducted and cannot be spent a second time.
SA -> K: Transfer event
  The outbox is shipped to Kafka through CDC, keyed by transfer ID (5-2).
K -> SB: Credit
  B's shard deduplicates by transfer ID, writes the credit entry, and adds to the balance (3-2).
note SB: B's account is frozen [danger]
  If risk control has just frozen B (5-2), the credit fails.
SB -> K: Credit failed
K -> SA: Refund NT$500 [ok]
  Compensation: A's shard writes a reversing entry to return the money, sets the transfer to "refunded", and notifies A. At every moment in between, the sum of all accounts plus the "in transit" account stays the same.
note K: Daily reconciliation [ok]
  Every day we check that each "debited" transfer ends up "credited" or "refunded", and that the entries for each currency sum to zero (5-3).
```

This post in brief:

- **The core of a wallet is an append-only ledger**: entries are the system of record, and the balance is a projection updated in the same transaction as the entries; a correction is another entry, not a rewrite
- **Every rule becomes a database constraint or a conditional update on the same row**: it depends neither on the isolation level nor on the application remembering to check
- **Shard by member**: all of a member's accounts are on one shard, so most operations are local transactions; a cross-shard transfer debits first, credits second, and refunds on failure, with no 2PC
- **Confirmed transactions must not be lost**: synchronous standby; the last few seconds lost in a regional failure are recovered by reconciling against external records
- **Time, IDs, and reconciliation are all defined explicitly**: which day a transaction belongs to, who generates the request ID, and which numbers must match every day are all written down

## Key ideas

### Requirements

- 3 million members, 800 payments and transfers per second at peak, growing 3x per year
- Payment API p99 under 500 ms (excluding the external payment gateway)
- A transaction that has been acknowledged as successful must not be lost; a single availability zone failure recovers within 5 minutes
- A whole-region failure recovers within 1 hour; the last few seconds may be lost, but must be recoverable
- Transaction records are kept for 7 years; auditors must be able to ask for "the balance at a given point in time" and prove the records were not tampered with
- Underground locations such as metro stations must support small offline payments
- Merchants settle daily, and each merchant settles only once per day
- Suspicious transactions must be frozen within seconds
- Data stays in the country

### Estimates

```text
Payments and transfers: 800 per second at peak
Writes per transaction: 1 transaction row, 2 entry rows, 1 balance row, 1 idempotency key row, 1 outbox row ≈ 6 rows
→ about 5,000 rows per second at peak; growing 3x per year, about 45,000 rows per second in two years
About 8 million transactions per day → about 16 million entry rows per day, about 5.8 billion per year (at the current volume)
```

Two conclusions:

- **Writes**: one PostgreSQL handles this today, but in two years it will be beyond the comfortable range of a single machine. Fix the shard key on day one (member ID) and split when needed
- **Retention**: 7 years of entries should not all stay in the online database. Keep 13 months online, and archive older months as read-only files, stored together with their hashes

### Data inventory

| Data | System of record or derived | Guarantee needed | Where it lives |
|---|---|---|---|
| Entries, transactions | System of record, append-only | Debits equal credits, never lost | PostgreSQL sharded by member |
| Balance | Projection, but checked in real time on deduction | Never below zero (linearizable) | Same shard and same transaction as the entries |
| Idempotency keys, coupon redemptions | System of record | Unique | Same shard, unique constraint |
| Transfer workflow state | System of record | Every transfer must eventually finish | The payer's shard |
| Merchant settlement | System of record | Once per merchant per day | The merchant's shard, unique constraint |
| Transaction history queries | Derived | A member sees their own payment right after paying | Replica, read-your-writes |
| Risk features, reports | Derived | Seconds to a day | Flink state, analytical storage |
| Archived entries | Derived (exported from the system of record) | Tamper-proof | Object storage with Object Lock enabled |

## Architecture

### Components

| Layer | Component | Contents |
|---|---|---|
| Ledger | PostgreSQL, 64 logical shards on 4 database groups, each with one primary and two standbys, `ANY 1` synchronous | Members, accounts, entries, idempotency keys, transfers, settlements |
| Ledger | Asynchronous cross-region replica | Promoted on a regional failure |
| Routing | Shard map in etcd, across three availability zones | Member ID → logical shard → database |
| Services | Payment API, transfer processor, settlement job | Stateless; settlement uses a lease to reduce duplicate work |
| Data pipeline | Debezium → Kafka | CDC and outbox for each database group |
| Risk control | Synchronous checks at payment time; asynchronous rules in Flink | The design exercise in 5-2 |
| Analytics and audit | Object storage (Parquet, Object Lock), analytical storage | Reports, archives, audit recomputation |

### Main tables

| Table | Main columns | Constraints and indexes | Principle |
|---|---|---|---|
| `accounts` | account ID, member, currency, balance | `CHECK (balance >= 0)`; deductions use a conditional update | 3-1 |
| `transactions` | transaction ID, type, request ID, commit time | request ID unique | 3-1, 5-3 |
| `entries` | entry ID, transaction ID, account, amount, currency, hash of the previous entry | partitioned by month; entries of one transaction sum to zero per currency | 1-2 |
| `daily_limits` | account, date, amount used | primary key (account, date), conditional update `used + :amt <= 30000` | 3-1 |
| `transfers` | transfer ID, payer, payee, amount, status | status can only move forward in order | 3-2 |
| `settlements` | merchant, date, amount, bank idempotency key | (merchant, date) unique | 4-1 |
| `offline_allowances` | device, member, reserved amount, expiry time | each device has only one active allowance at a time | 2-1 |
| `outbox` | event ID, type, `schema_version`, payload | written in the same transaction as the ledger change | 1-3, 3-2 |

### Decisions and the principles behind them

| Area | Decision | Principle |
|---|---|---|
| Ledger model | Double-entry, append-only; the balance is a projection updated in the same transaction; balance at a point in time = daily snapshot plus the entries after it | [1-2](/en/post/ddia/data-models/) |
| Rules | Balance, daily limit, coupons, and idempotency are all written as constraints or conditional updates; stay on READ COMMITTED | [3-1](/en/post/ddia/transactions-isolation/) |
| Rules | Rules too complex to express as constraints (a limit that depends on tier and 30-day behavior) use SERIALIZABLE; retries wrap only the transaction, and side effects such as SMS go after the commit | [3-1](/en/post/ddia/transactions-isolation/) |
| Sharding | Hash member ID into 64 logical shards; when scaling out, move logical shards instead of rehashing | [2-2](/en/post/ddia/sharding/) |
| Sharding | Split a large merchant's receiving account into several sub-accounts and aggregate them periodically, to avoid a single hot row | [2-2](/en/post/ddia/sharding/), [3-1](/en/post/ddia/transactions-isolation/) |
| Cross-shard | A transfer is a chain of local transactions plus an outbox; "in transit" is an account; failures are compensated with reversing entries | [3-2](/en/post/ddia/distributed-transactions/) |
| Replication | One primary and two standbys per group with `ANY 1` synchronous; failover is left to the managed service; writes carry the shard's term, and writes from an old primary are rejected | [2-1](/en/post/ddia/replication/), [4-3](/en/post/ddia/consensus/) |
| Reads | Transaction history reads from replicas; a payment returns its LSN, and a replica that has not caught up either waits or the read goes to the primary database | [2-1](/en/post/ddia/replication/) |
| Offline | Reserve an offline allowance first and issue it to the device; offline, only money within the allowance can be spent; settle after coming back online | [2-1](/en/post/ddia/replication/), [4-2](/en/post/ddia/linearizability-logical-clocks/) |
| Time | The day a transaction belongs to is decided by the ledger database's commit time; settlement starts at 00:10 and counts only what was committed before 00:00 | [4-1](/en/post/ddia/unreliable-networks-clocks/) |
| Settlement | Two settlement processes use a lease to reduce duplication; correctness rests on the (merchant, date) unique constraint and the bank's idempotency key | [4-1](/en/post/ddia/unreliable-networks-clocks/) |
| Risk control | Balance, per-transaction limit, and blocklist are checked synchronously inside the payment transaction; behavior-based rules go to Flink, and freezes are executed with idempotency keys | [5-2](/en/post/ddia/stream-processing-cdc/) |
| Evolution | Events carry `schema_version`; a consumer that meets an unknown event type sends it to a dead-letter queue and alerts, never skips it silently; workflow changes use versions so in-flight workflows finish | [1-3](/en/post/ddia/encoding-evolution/), [5-3](/en/post/ddia/data-integration-unbundling/) |
| Batch | Batches such as points rewards only produce result files, and issuing is idempotent per (member, month); sampling uses a hash, not random numbers | [5-1](/en/post/ddia/batch-processing/) |
| Audit | Daily reconciliation: entries balance, transfers all finish, settlement equals that day's transactions; monthly, recompute balances from the entries and compare; archives carry a hash chain | [5-3](/en/post/ddia/data-integration-unbundling/) |

### Contradictions between the exercises

- **Part 0 says do not distribute, yet from 2-1 on we shard**: both are right, at different stages. In Part 0 the volume is far from the single-machine limit; here the growth rate leaves a single machine only two years. What should be done from day one is **choosing the shard key**: every table carries the member ID and every query can be routed by member ID, so splitting into shards later does not require rewriting the code
- **4-3 uses Patroni, here we use a managed service**: the two exercises have different conditions. The point is the same: leave failover to a mature tool instead of writing your own, and make writes carry a term so an old primary cannot write
- **3-2's transfer has compensation, 5-3's does not**: 5-3 assumes the checks are finished in the payer's partition, but the payee's account may be frozen or closed, so we keep compensation here

### What we deliberately left out

- **No multi-primary**: two regions can each legitimately deduct, and after merging the balance can go negative; this conflict cannot be merged automatically (2-1)
- **No cross-shard 2PC**: if the coordinator fails, the rows of popular accounts stay locked (3-2)
- **No ledger in etcd or any coordination service**: they are designed for small amounts of coordination data (4-3)
- **No distributed SQL for now**: reconsider when regulation demands that not a single transaction is lost even in a regional failure, or when there are so many cross-shard rules that the workflows become hard to maintain (2-1, 3-2)

## Review scenarios

The six scenarios this time all happen on the design above.

### 1. A member taps pay again during a failover

<details>
<summary>Suggested answer</summary>

- During the switchover the Payment API gets connection errors; the app shows "Processing" and resends with the same request ID
- If the first attempt had actually committed: the synchronous standby is guaranteed to have it, and the idempotency key on the new primary database blocks the retry and returns the original result
- If the first attempt had not committed: the retry runs normally, once
- If the old primary database is still alive and still accepting writes: writes carry the shard's term, so they are rejected (4-1, 4-3)

</details>

### 2. During the anniversary sale, one merchant's receiving account becomes a hot spot

<details>
<summary>Suggested answer</summary>

- Every payment updates the balance of the same merchant account, so the lock on that row becomes the bottleneck and slows down other members on the same shard
- Split the merchant account into several sub-accounts (for example 16); each payment hashes its payment ID to pick one sub-account to credit; balance queries and settlement aggregate them
- A merchant account only receives and never pays, so it needs no real-time balance check and splitting does not affect the rules; member accounts, which do need real-time checks, are not split

</details>

### 3. Scaling from 4 database groups to 8

<details>
<summary>Suggested answer</summary>

- What moves is logical shards, not a rehash: of the 64 logical shards, pick 32 to move to the new 4 groups (2-2)
- To move one logical shard: take a snapshot and catch up on changes with logical replication; at cutover, briefly stop writes to that shard, confirm it has caught up, update the shard map in etcd, and new writes carry the new term
- The application watches the map; a request written to the old location gets a "moved" error, re-reads the map, and retries with the same request ID
- Move one at a time, and run a reconciliation after each move

</details>

### 4. A whole-region failure

<details>
<summary>Suggested answer</summary>

- Promote the asynchronous replica in the other region and restore service within 1 hour
- The last few seconds of transactions are lost: these transactions have records at the partner banks, at merchants, and in members' apps. Match them by transaction ID and re-enter them one by one
- While re-entering, the balances of affected members may be inaccurate. First block large payments on accounts that had transactions in that window, and lift the block once re-entry is complete
- When the original region comes back, it cannot simply be reconnected: it may hold some transactions that were never replicated out, so compare them first, re-enter them on the new primary database, and only then rebuild it as a replica

</details>

### 5. An auditor asks you to prove the balance on a day three years ago

<details>
<summary>Suggested answer</summary>

- Entries from three years ago are already in the archive: take the latest daily balance snapshot before that day, and add the entries from the snapshot up to that day
- To prove nothing was tampered with: each entry carries the hash of the previous entry, and the hashes of the archive files are recorded separately in Object Lock storage; recompute the hash chain and compare it with the recorded values
- To prove the calculation is correct: the calculation is deterministic code, and the auditor can rerun it on the same archive (5-3's "designing for audit")

</details>

### 6. After adding "partial refund", the points do not add up

<details>
<summary>Suggested answer</summary>

- The ledger added a new event type, but the points service is still on the old version. If it silently skips events it does not recognize, we get the situation from 5-3: every layer says it is fine, yet the books do not match
- In this design, an unrecognized event type goes to the dead-letter queue with an alert, so the problem is found within minutes; the fix is to deploy a consumer that handles the new event first, then replay from the dead-letter queue
- Deployment order: the new event type starts being produced only after all consumers can handle it (1-3's forward compatibility)

</details>

## Design: adding a yen wallet and currency exchange

Conditions (fictional):

- A member can hold both TWD and JPY
- Exchange uses the current rate, which updates every minute; a quote shown in the app is valid for 30 seconds
- When paying in Japan, JPY is deducted first, and if it is not enough, the shortfall is automatically exchanged from TWD
- Merchants in Japan settle every day by Japan time

Questions: How is an exchange recorded in the ledger? How do we decide that a quote has expired? Should the automatic exchange and the payment be in the same transaction? How is "every day" computed for Japanese merchants?

<details>
<summary>Suggested solution</summary>

**In the ledger: an exchange is one transaction with four entries**

- The member's TWD account is debited and the platform exchange account's TWD increases; the platform exchange account's JPY decreases and the member's JPY account is credited
- Each currency sums to zero on its own; the rate is recorded on the transaction
- The platform exchange account is a hot account, so split it into sub-accounts as in review scenario 2

**Quotes**

- A quote is a record: quote ID, rate, creation time, expiry time
- Executing an exchange uses the quote ID as the idempotency key; whether it has expired is decided by the ledger database's clock (`now() < expires_at`), not the phone's or the API server's clock (4-1)

**Automatic exchange and payment: the same local transaction**

- The member's TWD and JPY accounts are on the same shard (the benefit of sharding by member ID), so exchange and payment can go in one transaction: if JPY is not enough, exchange, then deduct, and if any step fails they are all rolled back together
- This is the payoff of sharding by member: most multi-account operations do not cross shards

**"Every day" for Japanese merchants**

- Transaction times are always stored in UTC; "which day" is converted using the merchant's time zone, and the conversion rule goes into the reconciliation document
- The settlement job for Japanese merchants starts after midnight Japan time, scheduled separately from Taiwanese merchants

**Rate history**

- The rate table keeps every version with its effective time; reports and recomputation use the rate at the time of the transaction, not the current rate (5-2's time-dependent join)

**When conditions change**

- If regulators require Japanese members' data to be stored in Japan: Japanese members go on shards in Japan, cross-border transfers become cross-region workflows, and both latency and reconciliation must be redesigned
- If rates move fast and the platform bears the exchange-rate risk: limit each member's daily exchange amount (yet another daily limit, 3-1's materializing conflicts)

</details>

The series ends here. Looking back, the 16 posts have been answering the same set of questions: where the system of record is, how the other data is derived from it, how strong a guarantee each piece of data needs, and how to detect and repair errors. Change the domain and the numbers, and the same questions still apply. When you need to review a topic, go back to the matching post from the [series map](/en/post/ddia/data-system-tradeoffs/#series-map).

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026 (further reading; community Chinese translation: [table of contents](https://ddia.vonng.com/toc/), in Chinese)
- The e-wallet exercises in this series: [Part 0 first-version data architecture](/en/post/ddia/data-system-tradeoffs/), [1-2 data models](/en/post/ddia/data-models/), [2-1 replication](/en/post/ddia/replication/), [3-1 transaction rules](/en/post/ddia/transactions-isolation/), [4-1 time and settlement](/en/post/ddia/unreliable-networks-clocks/), [4-3 shard failover](/en/post/ddia/consensus/), [5-2 real-time risk control](/en/post/ddia/stream-processing-cdc/)
- System Design series: [Idempotency and Idempotency Keys](/en/post/systemdesign/idempotency-key/), [Saga and Outbox](/en/post/systemdesign/saga-outbox/)
