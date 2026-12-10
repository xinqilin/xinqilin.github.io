---
title: "Transactions and Isolation Levels: Snapshot Isolation, Lost Update, Write Skew, and Three Ways to Implement Serializability"
description: "DDIA series Part 3-1: starting from two support agents reassigning the same parcel, what each letter of ACID guarantees, MVCC visibility rules, the confusion over isolation level names, lost update and write skew, and the trade-offs of serial execution, 2PL, and SSI."
sourceHash: "c39207774f14"
---

> **DDIA series** Part 3-1 | Previous: [Sharding](/en/post/ddia/sharding/) | Next: [Distributed Transactions](/en/post/ddia/distributed-transactions/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [1-1 Storage and Retrieval](/en/post/ddia/storage-retrieval/) (WAL and B-trees). For measured isolation behavior in each database, conditional `UPDATE`, optimistic locking, and Spring transaction boundaries, see [Transactions and Isolation Levels](/en/post/systemdesign/transaction-isolation/) in the System Design series.

## In brief

On the night of Double 11 (the November 11 online shopping festival), the support phones ring one call after another. Parcel assignments are stored in the `assignments` table: a parcel can have many assignment records, and the one whose `ended_at` is empty is the driver currently responsible. A reassign transaction looks up the current assignment, ends it, and inserts a new one. Since 2-2 sharded by parcel ID, all assignments of one parcel live in the same shard, so this is an ordinary local transaction.

```diagram
title: The same parcel reassigned twice
actors: C1 Support A | DB Shard | C2 Support B
C1 -> DB: Query current driver
  Support A takes a call from the recipient and wants to reassign the parcel to driver B. The transaction first looks up the active assignment: driver A.
DB --> C1: Driver A
C2 -> DB: Query current driver
  At the same time, Support B handles a merchant request to reassign the same parcel to driver C, and also finds driver A. The database is PostgreSQL's default, READ COMMITTED.
DB --> C2: Driver A
C1 -> DB: End A, insert B
  Support A's transaction updates A's row by ID, inserts B's assignment, and commits.
C2 -> DB: End A, insert C
  Support B's transaction updates the same row and first waits for Support A to commit. Then PostgreSQL re-checks the WHERE condition against the latest version of the row: the row found by ID is still the same row, the condition holds, the update succeeds, and C's assignment is inserted.
DB --> C2: Success [danger]
  Both transactions succeeded. The parcel has two active assignments and appears on both driver B's and driver C's lists, so both drivers go to pick it up.
note DB: Two active assignments [danger]
  Both transactions made their decision based on "the current driver is A", but that premise was no longer true when one of them committed.
note DB: Unique index blocks the 2nd [ok]
  The fix: create a partial unique index so a parcel can have only one assignment with an empty ended_at. The second transaction fails on insert with a uniqueness violation, Support B sees an "already reassigned" message, and queries again.
```

This post in brief:

- **The core of a transaction is that it can be aborted**: on error, everything is undone, and the application just retries without cleaning up a half-finished change
- **Isolation level names are unreliable**: PostgreSQL's REPEATABLE READ is snapshot isolation, MySQL's is weaker, and Oracle's SERIALIZABLE is really snapshot isolation
- **The two most common bugs are both "read, decide, then write"**: writing the same row is a lost update, writing different rows is write skew. Common isolation levels cannot stop write skew
- **There are three ways to get serializability**: really run one transaction at a time, two-phase locking (2PL), and serializable snapshot isolation (SSI). The first two are pessimistic, SSI is optimistic, and all of them need retries
- **The most reliable defense is to let the database check for you**: unique constraints, conditional updates, and atomic operations are more reliable than checking in application code

## Key ideas

### What each letter of ACID guarantees

- **Atomicity**: all of a transaction's changes take effect, or all are undone. The word is easily confused with "atomic" in multithreading; its real point is **abortability**: when something fails midway, the database undoes the changes and the application just retries
- **Consistency**: the data satisfies the application's invariants (a balance cannot go below zero). This is the application's responsibility; the database can only help enforce the constraints that were declared. "Consistency" has several unrelated meanings in DDIA (replica consistency, the C in CAP, consistent hashing)
- **Isolation**: concurrent transactions do not interfere with each other. The ideal is **serializability**: the result is the same as running them one after another. But most databases default to a weaker level
- **Durability**: after a commit, the data is not lost. It relies on writing the WAL to disk and replicating to other machines. But no durability is absolute: bad disk sectors, SSD firmware bugs, or a failure of machines from the same batch can all make committed data disappear

**Multi-object transactions**: whenever one change touches several pieces of data, you need a transaction: both sides of a foreign key, denormalized copies, secondary indexes. Many databases offer single-object atomic operations (increment, compare-and-set), but those are not transactions.

**Retrying is not a cure-all**:

- The transaction actually committed and only the response was lost on the network; a retry performs it a second time, so you need an idempotency key
- The failure is caused by overload, and retrying only makes it worse; you need backoff and a retry limit
- Side effects outside the transaction (sending email, calling an external API) are not undone; do them after the commit
- The error is permanent (a constraint violation), so retrying is pointless

### READ COMMITTED

The most basic isolation level, and the default in PostgreSQL and Oracle. It gives two guarantees:

- **No dirty reads**: you cannot read data that someone else has not committed
- **No dirty writes**: you do not overwrite someone else's uncommitted write

In implementation, a write locks the row and holds the lock until the transaction ends; a read takes no lock and instead reads the last committed version of the row. What it cannot stop: reading twice within one transaction while someone else commits in between, so the two reads see different data.

### Snapshot isolation and MVCC

**Read skew**: a transaction reads several times and each time sees data from a different point in time. For example, a reconciliation reads account A and then account B, and a transfer from A to B commits in between, so the total is short by one transfer. Backups, reports, and integrity checks all run into this.

**Snapshot isolation** lets the whole transaction read a snapshot from one point in time. It is implemented with **MVCC** (multi-version concurrency control): each row keeps several versions, and each version records which transaction created it and which transaction deleted it (an update deletes the old version and creates a new one). When a transaction starts, it gets a list of the transactions that are still in progress, and on each read it uses these rules to decide which version is visible:

- The transaction that created this version had already committed before I started: visible
- The transaction that created this version is still in progress, was aborted, or started after me: not visible
- The transaction that deleted this version had already committed before I started: not visible (it is already deleted)

Reads do not block writes and writes do not block reads, so a long-running report query locks nobody. The cost is that old versions must be reclaimed: PostgreSQL relies on `VACUUM`. A long-running transaction prevents any old version created after it started from being reclaimed, and the table keeps growing. PostgreSQL's transaction IDs are only 32 bits and wrap around after about 4 billion, and `VACUUM` is also responsible for freezing old rows so that a version is not misread after the wraparound.

### Isolation level names

When the SQL standard defined isolation levels, snapshot isolation did not exist yet, so each database mapped it to a different name:

| Database | Name | What it actually is |
|---|---|---|
| PostgreSQL | REPEATABLE READ | Snapshot isolation, and it detects lost updates |
| PostgreSQL | SERIALIZABLE | SSI, truly serializable |
| MySQL InnoDB | REPEATABLE READ (default) | A plain `SELECT` reads the snapshot, but `UPDATE` and locking reads read the latest data; it does not detect lost updates |
| MySQL InnoDB | SERIALIZABLE | A plain `SELECT` also takes a shared lock, close to 2PL |
| Oracle | SERIALIZABLE | Snapshot isolation: if the data you want to modify was changed by someone else after your transaction started, it raises `ORA-08177` |

When you see "REPEATABLE READ" or "SERIALIZABLE", find out what that database actually guarantees; do not go by the name.

### Lost update

Two transactions both "read, modify, write back" the same piece of data, and the later write overwrites the earlier one. The reassignment at the start has this shape. The fixes, in order of preference:

- **Atomic operation**: `UPDATE counters SET n = n + 1`, where the read and the write happen together inside the database
- **Conditional write** (compare-and-set): `UPDATE ... SET driver = 'B' WHERE id = ? AND driver = 'A'`, then check the affected row count; 0 means someone got there first. Note that under MVCC the condition must see the latest value, not just the snapshot
- **Explicit locking**: `SELECT ... FOR UPDATE` locks the rows to be changed first, and other transactions queue up
- **Let the database detect it**: when PostgreSQL's REPEATABLE READ finds that a row to be modified was changed and committed by someone else after the transaction started, it fails the transaction (SQLSTATE `40001`), and on retry it reads the new value. MySQL's REPEATABLE READ does not detect this

With multi-leader or leaderless replication (2-1), locks and conditional writes do not work, because two writes can each succeed on different nodes; you can only rely on commutative operations, merging, or avoiding conflicts.

### Write skew and phantoms

The shape is the same, "read, decide, then write", but the two transactions write **different rows**:

1. Query some condition (is any doctor still on call tonight, is anyone booked for this slot, does the driver have more than 40 parcels)
2. Decide from the result whether to write
3. Write, and that write changes the result of the query in step 1

Both transactions finish step 1 at the same time and both see "OK". Each writes a different row, and together they break the rule. No same row was written, so there is no lock conflict, and snapshot isolation cannot detect it.

If step 1 queries for "a row that does not exist" (no booking for this slot), even `SELECT ... FOR UPDATE` has nothing to lock. When one transaction's write changes another transaction's query result, it is called a **phantom**.

Fixes:

- **Unique constraint**: if the rule can be written as "this set of columns must not repeat", use it; the partial unique index at the start is one
- **Serializable isolation**: leave the detection to the database
- **Materializing conflicts**: create a "meeting room x time slot" table in advance, where each row represents one bookable slot, and lock that row before booking, so the phantom becomes an ordinary row lock conflict. This is the last resort, because it leaks concurrency control details into the data model

### Three ways to implement serializability

| | Really serial execution | Two-phase locking (2PL) | Serializable snapshot isolation (SSI) |
|---|---|---|---|
| Idea | Run one transaction at a time, so there are naturally no concurrency problems | Reads take shared locks and writes take exclusive locks, all held until the transaction ends | Run on snapshots as usual, and check at commit time whether serializability was violated |
| Pessimistic or optimistic | Pessimistic (no concurrency at all) | Pessimistic (lock first, then work) | Optimistic (work first, then check) |
| Prerequisite | Transactions are short, the data fits in memory, and the whole transaction is sent to the database in one go | None | None |
| Cost | Throughput is limited to a single CPU core, and one slow transaction blocks everyone | Readers and writers block each other, latency is unstable, and deadlocks are common | Under heavy conflict, many transactions are aborted and retried |
| Examples | VoltDB, Redis Lua scripts | MySQL SERIALIZABLE, SQL Server | PostgreSQL SERIALIZABLE, CockroachDB |

**Really serial execution**: a transaction cannot go back and forth with a user; it must be packaged whole as a stored procedure (or a Redis Lua script) and sent to the database in one go. To scale, shard, with one thread per shard; a cross-shard transaction must coordinate all the shards involved and is much slower.

The "two phases" in **2PL** mean that locks are only acquired while the transaction runs and are released all at once on commit or abort; it has nothing to do with two-phase commit (2PC, 3-2). To prevent phantoms, the "query condition" itself must also be locked: a predicate lock locks all rows matching the condition, including ones that do not exist yet; in practice it is approximated with index-range locks (next-key locks), which lock a range on the index; the range may be larger than needed but never misses anything. The database detects deadlocks and aborts one of the transactions: PostgreSQL checks for a deadlock only after waiting for a lock longer than `deadlock_timeout` (default 1 second); InnoDB by default detects one as soon as it happens and tends to abort the transaction that changed fewer rows.

**SSI** blocks no reads or writes. It tracks two situations to decide whether a transaction acted on an outdated premise:

- When it read, it ignored someone else's uncommitted write, and that write was later committed
- After it read, someone else wrote data that changes the read result

A transaction that matches is aborted at commit time. PostgreSQL records the ranges that were read with the non-blocking `SIReadLock`. A read-only report can be declared `SERIALIZABLE READ ONLY DEFERRABLE`: it may wait a moment at the start, and once it gets a safe snapshot it is never aborted by a serialization failure.

## Architecture

### Transactions in real systems

| Database | Default | Strongest level | Details worth knowing |
|---|---|---|---|
| PostgreSQL | READ COMMITTED | SERIALIZABLE (SSI) | In READ COMMITTED, an `UPDATE` waits for the previous transaction to commit, then re-checks the `WHERE` against the latest version |
| MySQL InnoDB | REPEATABLE READ | SERIALIZABLE (shared locks) | REPEATABLE READ does not detect lost updates |
| Oracle | READ COMMITTED | SERIALIZABLE (snapshot isolation) | Cannot stop write skew |
| Redis | Single-threaded | Lua scripts, `MULTI`/`EXEC` | While a script runs, the whole server does only that, so scripts must be short |
| Cassandra | No multi-row transactions | Lightweight transaction (`IF` condition) | Only guarantees conditional writes within a single partition |

### What the logistics platform decided

| Rule | How it is enforced |
|---|---|
| A parcel has only one responsible driver at a time | Partial unique index: `CREATE UNIQUE INDEX ON assignments (package_id) WHERE ended_at IS NULL` |
| A reassign works from the latest state | Conditional update: `UPDATE assignments SET ended_at = now() WHERE id = ? AND ended_at IS NULL`; if it affects 0 rows, report "already reassigned" |
| A depot's parcel count for today | Atomic operation `n = n + 1`, no read-then-write |
| Nightly reconciliation report | Read from a replica; the report transaction uses REPEATABLE READ so the whole report sees one snapshot; set a transaction time limit so it does not hold back `VACUUM` |
| Isolation level for ordinary transactions | Stay on READ COMMITTED; a rule that can be written as a constraint is written as a constraint |

Why not switch everything to SERIALIZABLE: scan writes are the largest volume and almost never conflict with each other, so switching would not prevent any error, yet we would pay the cost of tracking reads and retrying; the rules that really need guarding belong to a few kinds of operations, and constraints and conditional updates guard them precisely. If more rules appear later and become harder to write as constraints (for example, conditions across several tables), then switch those transactions to SERIALIZABLE and add retries.

## Review scenarios

### 1. A coupon used twice (scooter sharing)

The scooter platform uses MySQL. The redeem code reads the coupon's remaining uses inside a REPEATABLE READ transaction, and if it is greater than 0, subtracts 1 and writes it back. In a load test, a coupon that can be used only once was used twice. The engineer says: "Isn't REPEATABLE READ supposed to prevent that?"

<details>
<summary>Suggested answer</summary>

MySQL's REPEATABLE READ does not detect lost updates: both transactions read 1 remaining use from the snapshot, each writes back 0, the later write overwrites the earlier one, and both redemptions succeed. Under PostgreSQL's REPEATABLE READ, the later transaction would get a serialization error; same name, different behavior.

Fix: a conditional update `UPDATE coupons SET remaining = remaining - 1 WHERE id = ? AND remaining > 0` and check the affected row count; or insert one record per redemption and use a unique constraint (coupon ID, member ID) to block duplicates.

</details>

### 2. The daily limit on a shared family wallet (e-wallet)

A family account can spend at most NT$5,000 (New Taiwan dollars, about 30 to the US dollar) a day. Before charging, the code sums today's spending and inserts a spending record if it is under the limit. Two family members pay at the same time, each sees NT$4,000 already spent today, and both NT$800 payments succeed.

<details>
<summary>Suggested answer</summary>

This is write skew: each transaction inserts a different spending record, no same row is written, and neither READ COMMITTED nor snapshot isolation can stop it.

There are two fixes:

- **Materialize the conflict**: create a daily quota table keyed by (family account, date), and when charging, first `SELECT ... FOR UPDATE` to lock that day's row, or directly use a conditional update `used = used + 800 WHERE used + 800 <= 5000`. The two transactions now compete for the same row
- **SERIALIZABLE**: PostgreSQL's SSI detects the read-write dependency between the two transactions and fails one of them, and on retry the application sees NT$4,800

The former has a clear scope and needs no retry; the latter needs no change to the data model, but all related transactions must use SERIALIZABLE and handle retries.

</details>

### 3. The reconciliation report totals do not match (logistics)

The nightly reconciliation report queries "parcels created today" and then "parcels by status today", and the two numbers occasionally do not add up. Also, during the two hours the report runs, several large tables on the primary database keep growing.

<details>
<summary>Suggested answer</summary>

The report runs under READ COMMITTED, so each query sees the latest committed data on its own; if new scans commit between the two queries, the numbers do not match. This is read skew. The whole report must run in one transaction under REPEATABLE READ and see one snapshot.

But a snapshot transaction that runs for two hours prevents every old version from those two hours from being reclaimed by `VACUUM`, so the tables bloat. So the report should move to a replica or an analytical system (the ClickHouse from 1-1), and the primary database should not run long transactions.

</details>

### 4. Reserving scooters with Redis (scooter sharing)

To cut latency, reservations moved to Redis: check that the scooter's status is "available", then set it to "reserved" and record the member ID. The two commands are sent separately, and occasionally one scooter is still reserved by two people.

<details>
<summary>Suggested answer</summary>

Between the two commands, another client can slip in, so it is again "read, decide, then write".

Fix: put the check and the set in a single Lua script. While Redis runs the script it handles no other commands, which is effectively serial execution. Keep the script short, because the whole Redis server waits while it runs; pass every key it uses as a parameter, and in Redis Cluster use a hash tag (such as `{scooter:123}`) so they land on the same node. For a conditional set on a single key, an atomic command such as `SET key value NX` is enough.

Also, if the reservation state lives only in Redis, it can be lost when Redis fails or fails over (2-1); the system of record for reservations still has to be in the database.

</details>

### 5. After switching to SERIALIZABLE, members get two text messages (e-wallet)

To protect the transfer rules, the wallet switched its transfer transaction to SERIALIZABLE. The engineer added a retry around the entire HTTP handler: on a serialization error, run it again from the start. Afterward, a member complained about getting two notification text messages for one transfer.

<details>
<summary>Suggested answer</summary>

The retry scope is too large: the handler sent the text message inside the transaction, and after the transaction failed and was rolled back, the retry sent it again. The database's rollback only covers what is inside the database.

Fix: wrap only the database transaction in the retry; do side effects such as text messages and push notifications only after the commit succeeds, preferably sent asynchronously through an outbox (see [Saga and Outbox](/en/post/systemdesign/saga-outbox/)) with an idempotency key, so even "committed but the response was lost" does not send twice.

</details>

### 6. Deadlock in a batch reassign (logistics)

In bad weather, a depot reassigns a batch of parcels to other drivers at once. Two supervisors operate on two overlapping batches at the same time, and occasionally one batch fails with a deadlock error.

<details>
<summary>Suggested answer</summary>

The two transactions lock the parcels in different orders: A locks parcel 1 and then wants 2, B locks parcel 2 and then wants 1, and they wait for each other. The database detects the deadlock and aborts one of them.

Fix: acquire locks in a fixed order, for example sort by parcel ID ascending before updating, so the two transactions only queue and never wait for each other; the aborted transaction must be retryable. The larger the batch, the longer the locks are held and the higher the chance of conflict, so split it into small batches.

</details>

## Design: the e-wallet's transaction rules

Conditions (fictional):

- An account balance cannot go below zero; a transfer must debit one side and credit the other (the double-entry bookkeeping from 1-2)
- A coupon can be used only once; the same payment request cannot be charged twice
- Each account has a daily transfer-out limit of NT$30,000
- A member can operate from the phone and the web at the same time
- The database is PostgreSQL, accounts are sharded by member ID (2-2), and all of a member's data is in one shard

The question: what mechanism enforces each rule? How should the isolation level be chosen? What should you watch for when two members transfer to each other?

<details>
<summary>Suggested solution</summary>

**One mechanism per rule**

| Rule | Mechanism |
|---|---|
| Balance not below zero | Conditional update: `UPDATE accounts SET balance = balance - :amt WHERE id = :id AND balance >= :amt`; affecting 0 rows means insufficient balance; add `CHECK (balance >= 0)` as the last line of defense |
| Ledger entries balance | Entries and balances are written in the same transaction; reconcile periodically to check the sum is zero |
| A coupon can be used once | Unique constraint on the redemption record (coupon ID) |
| No duplicate payments | Unique constraint on the idempotency key (2-1, [Idempotency and Idempotency Keys](/en/post/systemdesign/idempotency-key/)) |
| Daily transfer-out limit | Materialized conflict: a quota row per (account, date), with the conditional update `used + :amt <= 30000` |

**Isolation level**

- Stay on READ COMMITTED: every rule has already become a database constraint or a conditional update on one row, so none depends on the isolation level
- Accounting reports run on a replica under REPEATABLE READ and see one snapshot

**Transfers between each other**

- Transfers within one shard: update the two accounts in ascending account ID order, to avoid a deadlock when A transfers to B and B transfers to A at the same time
- Transfers across shards: a local transaction cannot do it; use the approach in [3-2](/en/post/ddia/distributed-transactions/)

**When conditions change**

- The rule becomes "the limit depends on member tier, merchant category, and behavior over the past 30 days", which is hard to write as a constraint: switch these transactions to SERIALIZABLE, with a retry that wraps only the transaction
- Transfer volume concentrates on a few hot accounts (for example, merchant collection): lock contention on the hot row becomes the bottleneck; split the merchant's incoming credits across several sub-accounts and aggregate them periodically

</details>

The rules inside one shard are now enforced, but some rules naturally span shards: a driver can carry at most 40 parcels a night, and the parcels in this driver's hands are spread across four shards by parcel ID. Next: [Distributed Transactions](/en/post/ddia/distributed-transactions/), on atomic commit across nodes and why it is so hard.

## References

- Martin Kleppmann, Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 8 (further reading; the community Chinese translation led by Vonng: [Chapter 8](https://ddia.vonng.com/ch8/))
- PostgreSQL documentation: [Transaction Isolation](https://www.postgresql.org/docs/current/transaction-iso.html), [SET TRANSACTION](https://www.postgresql.org/docs/current/sql-set-transaction.html), [Partial Indexes](https://www.postgresql.org/docs/current/indexes-partial.html), [Routine Vacuuming (transaction ID wraparound)](https://www.postgresql.org/docs/current/routine-vacuuming.html), [Lock Management (deadlock_timeout)](https://www.postgresql.org/docs/current/runtime-config-locks.html)
- MySQL 8.4 Reference Manual: [Transaction Isolation Levels](https://dev.mysql.com/doc/refman/8.4/en/innodb-transaction-isolation-levels.html), [Deadlock Detection](https://dev.mysql.com/doc/refman/8.4/en/innodb-deadlock-detection.html)
- Oracle, [Data Concurrency and Consistency](https://docs.oracle.com/en/database/oracle/oracle-database/23/cncpt/data-concurrency-and-consistency.html)
- Redis, [Scripting with Lua](https://redis.io/docs/latest/develop/programmability/eval-intro/)
- Hal Berenson et al., [A Critique of ANSI SQL Isolation Levels](https://dl.acm.org/doi/10.1145/223784.223785), SIGMOD 1995
- Michael J. Cahill, Uwe Röhm, Alan Fekete, [Serializable Isolation for Snapshot Databases](https://dl.acm.org/doi/10.1145/1376616.1376690), SIGMOD 2008
