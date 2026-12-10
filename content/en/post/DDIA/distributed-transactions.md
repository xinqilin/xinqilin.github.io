---
title: "Distributed Transactions: Two-Phase Commit, Coordinator Failure, XA, and Ways to Avoid Them"
description: "DDIA series Part 3-2: a Dispatch Service crashes mid two-phase commit and leaves a driver's quota locked. Covers the two promises of 2PC, coordinator failure, built-in versus XA transactions, and alternatives: reservation, deduplication, Saga."
sourceHash: "ceb4f6e153c7"
---

> **DDIA series** Part 3-2 | Previous: [Transactions and Isolation Levels](/en/post/ddia/transactions-isolation/) | Next: [Unreliable Networks and Clocks](/en/post/ddia/unreliable-networks-clocks/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [3-1 Transactions and Isolation Levels](/en/post/ddia/transactions-isolation/), [2-2 Sharding](/en/post/ddia/sharding/). For Java implementations of Saga, Outbox, and compensation, see [Saga and Outbox](/en/post/systemdesign/saga-outbox/) in the System Design series; for Kafka exactly-once, see [Pub/Sub and Delivery Semantics](/en/post/systemdesign/pubsub-delivery-semantics/).

## In brief

All the rules in 3-1 lived inside one shard, but "a driver gets at most 40 parcels a night" does not. The driver's quota is stored in the driver's shard, and the assignment is stored in the parcel's shard (2-2 shards by parcel ID). The Dispatch Service decides to act as coordinator and uses PostgreSQL's `PREPARE TRANSACTION` for two-phase commit, so that "quota minus one" and "add an assignment" either both succeed or both fail.

```diagram
title: Dispatch Service restarts before the commit
actors: CO Dispatch svc | DS Driver's shard | PS Parcel's shard
CO -> DS: Prepare: quota -1
  Phase one: the coordinator asks each shard to make its change, write it to disk, and then answers the question "do you promise you can commit later?"
DS --> CO: Prepared
CO -> PS: Prepare: assign
PS --> CO: Prepared
  Both shards have made the promise. From this moment they cannot abort on their own; they can only wait for the coordinator's decision.
pause CO: Restarting [danger]
  The Dispatch Service was replaced by a deployment before it wrote down the decision to commit. How far the transaction had got was kept only in memory, and after the restart it is all forgotten.
note DS: Quota row is locked [danger]
  A prepared transaction holds its locks until it is resolved, even across a database restart. Every later transaction that assigns parcels to this driver is stuck on that row.
note PS: Commit or abort? [danger]
  The parcel's shard is waiting too. The two shards do not know each other's state, and even if they did, they would not know whether the coordinator had already decided to commit.
CO -> DS: Manual rollback [ok]
  Forty minutes later, the on-call engineer finds the stuck transaction in pg_prepared_xacts and runs ROLLBACK PREPARED by hand. Afterward the platform team dropped this design and switched to reserving quota (see Architecture).
```

This post in brief:

- **Atomic commit needs every node to decide together**: any node can fail on its own, and a commit cannot be taken back, so a protocol is needed
- **2PC has two points of no return**: once a participant says "prepared," it has given up the right to abort; once the coordinator writes its decision to its log, that is the commit point of the whole transaction
- **When the coordinator fails, participants can only wait**: the locks they hold are stuck with them. This is the biggest cost of 2PC. The coordinator's log is as important as a database
- **A database's built-in distributed transactions and cross-system XA are two different things**: the former can be done very well (Spanner, CockroachDB); the latter can only use the lowest common denominator of all participants
- **Often you do not need a distributed transaction**: keeping the rule inside one shard, reserving before confirming, and deduplicating with a unique ID are simpler and more available than atomic commit

## Key ideas

### Why atomic commit is hard

On a single machine, the commit point of a transaction is the commit record in the WAL: if the machine crashes before it is written, the transaction is rolled back; once it is written, the transaction counts as committed.

That does not work across multiple nodes. If the coordinator simply tells each node "commit," some nodes may commit while others fail: a constraint violation, a crash, a message lost on the network. A node that has already committed cannot take it back, because other transactions may have read its data and made decisions. So you must first make sure that all nodes **can** commit before letting any node commit.

### Two-phase commit

1. The coordinator issues a global transaction ID, and each participant uses it to make its changes locally
2. **Prepare**: the coordinator asks each participant "can you commit?" Before answering "yes," a participant must write its changes to disk and check all constraints, so that it can commit no matter what happens afterward (including a crash and restart). Answering "yes" gives up its right to abort on its own
3. **Decide**: if all answer "yes," the decision is to commit; if any says "no" or times out, the decision is to abort. The coordinator first writes the decision to its own log, and that moment is the **commit point**
4. **Execute**: the coordinator sends the decision to each participant and keeps retrying on failure until every participant has received it

| Point of no return | Who | Obligation afterward |
|---|---|---|
| Answering "prepared" | Participant | Cannot abort on its own; can only wait for the coordinator's decision |
| Writing the decision to the log | Coordinator | The decision cannot change; it must be resent until every participant has received it |

Note that 2PC (two-phase commit) and 2PL (two-phase locking, 3-1) only sound alike; they solve completely different problems.

### Coordinator failure

If the coordinator crashes after a participant has answered "prepared," the participant is in an **in doubt** state:

- It cannot commit on its own, because another participant may have said "no"
- It cannot abort on its own, because the coordinator may have already decided to commit, and other participants may have committed
- It can only wait for the coordinator to come back and read the decision from its log. During that time, none of the locks it holds are released, and every transaction that touches that data is stuck

If the coordinator's log is lost (for example, because it was on a container's ephemeral disk), nobody knows whether to commit or abort. In the end a human has to decide. This is called a **heuristic decision**, and it can break atomicity: Java's Jakarta Transactions even has a dedicated exception, `HeuristicMixedException`, meaning "some parts committed and some were rolled back."

**Three-phase commit** (3PC) tries to keep participants from waiting indefinitely, but it assumes that network delay has an upper bound and that node failure can be detected accurately. Real networks cannot do that (4-1), so it is almost never used in practice. The real fix is to make sure the coordinator itself does not lose its decision: replicate the coordinator's log to multiple machines with a consensus algorithm (4-3).

### Two kinds of distributed transactions

| | Database-internal | Cross-system (XA) |
|---|---|---|
| Participants | Different nodes of the same database | Different databases and message brokers |
| Who coordinates | The database itself, usually replicated by consensus | Usually a library inside the application |
| Optimizations possible | Many: the protocol, locks, and deadlock detection can all be integrated | Only what all participants support |
| Examples | Spanner, CockroachDB, TiDB, YugabyteDB; Kafka transactions | Java JTA with MySQL, PostgreSQL, JMS |

**Database-internal** transactions can be done very well. Spanner's read-write transactions across shards use standard two-phase commit, but each participant is itself a group of nodes replicated with Paxos, so the coordinator does not disappear when one machine crashes. CockroachDB stores transaction state in a transaction record that is replicated like data; its parallel commits cut commit latency from two rounds of consensus to one.

**XA** is the standard for cross-system two-phase commit, called from Java through JTA. The problems are:

- The coordinator is often a library inside the application process, and its log sits on the application's machine. That machine becomes the most important single point of failure in the system
- Participants do not exchange information with each other, so they cannot detect cross-system deadlocks, and they cannot work with isolation methods like SSI that need to track read-write conflicts
- Availability multiplies: if any participant fails, the transaction cannot complete
- HTTP APIs, external payment gateways, and most message brokers do not support XA at all

### Exactly-once message processing

"Processing a message" usually involves two things: writing the result to a database, and acknowledging to the message broker that the message has been processed. If the two are not atomic, a crash causes the work to be skipped or done twice.

- **With XA**: put the database write and the message acknowledgment into the same distributed transaction. This requires both sides to support XA
- **With deduplication**: in one local transaction, write the result and record that "this message ID has been processed"; a redelivered message is skipped when its ID is found. The message broker only needs to provide at-least-once delivery, and the overall effect is exactly-once

The second approach needs no distributed transaction. It only needs the message to carry a unique ID, and the result and the deduplication record to be in the same database. Kafka's transactions make "read, process, write back" atomic inside Kafka; see [Pub/Sub and Delivery Semantics](/en/post/systemdesign/pubsub-delivery-semantics/).

### Ways to avoid distributed transactions

| Approach | How | Cost |
|---|---|---|
| Put the data together | Pick a new shard key so the data a rule involves lands in one shard | Not always possible; other queries may become cross-shard |
| Reserve, then confirm | First reserve the resource on one side with a conditional update, then do the other side; release on failure | The resource is temporarily held; lost reservations must be handled |
| Saga | A series of local transactions, each with a compensation | No isolation, so intermediate states are visible; compensations must be executable |
| Asynchronous plus reconciliation | Do the main write first; other systems update from events and are corrected by periodic reconciliation | Inconsistent for a while (Part 5) |

These approaches give up "all changes take effect at the same instant" and get in return that one failed node does not block everyone. The key is to tell which rules must hold **always** (quota must not exceed 40) and which only need to hold **eventually** (the numbers in a report). The former must be guaranteed through ordering (reserve first); the latter can rely on reconciliation.

## Architecture

### Distributed transactions in real systems

| System | Approach | Details worth knowing |
|---|---|---|
| PostgreSQL | `PREPARE TRANSACTION`, `COMMIT PREPARED` | Off by default (`max_prepared_transactions = 0`); the documentation says it is meant for external transaction managers, not for applications; prepared transactions hold locks and also hold back `VACUUM` |
| MySQL | `XA START` ... `XA PREPARE`, `XA COMMIT` | `XA RECOVER` lists transactions in the prepared state |
| Spanner | 2PC across shards, with Paxos groups as participants | Read-write transactions are externally consistent |
| CockroachDB | Transaction record plus parallel commits | Transactions across ranges are atomic |
| Java JTA | The Java interface to XA | The coordinator's log must be kept somewhere durable and backed up |

### What the logistics platform decided

| Requirement | Decision |
|---|---|
| Driver quota does not exceed 40 | Reserve first: in the driver's shard, run a conditional update `reserved + 1 <= 40` and write a reservation record with an ID; then add the assignment (carrying the reservation ID) in the parcel's shard; if the assignment fails, release the reservation |
| Stuck reservations | A reservation that is not confirmed within 10 minutes expires. Before the cleanup job releases it, it checks the parcel's shard for a matching assignment; if there is one, it confirms the reservation instead |
| State of the dispatch flow | Stored in the database, not in memory; after a restart it resumes from the database (it can also be handed to the durable execution from 1-3) |
| Nightly reconciliation | Compare two kinds of records, "reservation without assignment" and "assignment without reservation"; release the former, and for the latter add the reservation and raise an alert |

The order is the point: reserve first, then assign, and the quota never exceeds 40; in the worst case a few slots are temporarily unused. If you assign first and then deduct the quota, the quota can be exceeded in between.

Why not pick a mature XA transaction manager: locks would be held across two network round trips, and the peak of Double 11 (the November 11 online shopping festival) would amplify lock contention; the coordinator's log must sit on durable disk with backups, which amounts to running one more database; and only one rule actually needs cross-shard atomicity. If more cross-shard rules appear later, evaluate moving to a database with built-in distributed transactions (2-2).

## Review scenarios

### 1. Cross-shard transfer (e-wallet)

The open question from the 3-1 design exercise: member A is in shard 1, member B is in shard 2, and A transfers NT$500 (New Taiwan dollars, about 30 to the US dollar) to B. An engineer proposes using XA to wrap the two shards in one transaction.

<details>
<summary>Suggested answer</summary>

XA can do it, but when the coordinator fails, the rows of both accounts are locked, and hot accounts (merchants) make lock contention worse.

The more common approach is a series of local transactions:

1. Shard 1: deduct A's balance (conditional update), and in the same transaction write a transfer record (status "debited") and an outbox message
2. Shard 2: receive the message, deduplicate by transfer ID, add to B's balance, and reply that it is done
3. Shard 1: change the transfer record to "completed"

The intermediate state is visible: A has been debited and B has not yet received the money. In the books, treat "in transit" as an account of its own, so that the total of all accounts plus the in-transit amount never changes, and reconciliation can check it. When B's account is frozen and cannot accept the deposit, the compensation is to refund A.

</details>

### 2. Write to the database, then send a message (logistics)

After a delivery scan is written to the database, the scan API sends a message straight to Kafka to notify the merchant. Occasionally a merchant does not get the notification; once, a merchant got the notification but the database had no such scan.

<details>
<summary>Suggested answer</summary>

This is a dual write: committing to the database and sending a message are two independent actions. Commit first and then send, and a crash before sending loses the message; send first and then commit, and a failed commit leaves an event for something that does not exist.

The fix: write only to the database. Write the message to an outbox table in the same transaction, and have another process (or CDC, Part 5) read it out and send it to Kafka; consumers deduplicate by event ID. This way, consistency between the database and the message relies on a local transaction, and no distributed transaction is needed.

</details>

### 3. Putting a payment API inside the transaction (scooter sharing)

An engineer wants to make "end the ride" and "charge the credit card" one transaction: if the charge fails, the end of the ride is rolled back. The charge is a call to an external payment gateway's HTTP API.

<details>
<summary>Suggested answer</summary>

An external HTTP API does not support XA and has no "prepare" phase: once the call goes out, the money is charged. Also, the end of the ride is a fact that has already happened: the scooter is parked and locked, and it cannot be "rolled back" because a charge failed.

The fix: treat it as a Saga. Ending the ride commits locally first; the charge is the step that cannot be undone (the pivot), called with an idempotency key (the ride ID), and on timeout it retries with the same key or queries the result. A failed charge does not roll back the ride. Instead, the ride enters an "amount owed" state, the member's next rental is restricted, and the member is notified to update the payment method.

</details>

### 4. Where the coordinator's log lives (logistics)

Another team uses a JTA transaction manager for cross-database transactions, deployed on Kubernetes. After a node failure, the Pod was rescheduled onto another machine and restarted, and a few transactions in each of the two databases stayed stuck in the prepared state.

<details>
<summary>Suggested answer</summary>

The transaction manager's log was written to the container's ephemeral disk. When the Pod moved to another machine, the log was gone, so the coordinator did not know the decisions for those transactions, and the participants could only keep waiting.

The fix: keep the coordinator's log on durable, reliable storage (a persistent disk with backups, or in a database), and allow only one coordinator instance to read and write it at a time. This means the coordinator itself is a database that must be highly available. Until that is sorted out, have monitoring check `pg_prepared_xacts` and `XA RECOVER` every day and raise an alert when it finds stuck transactions.

</details>

### 5. Points granted twice (e-wallet)

After a payment succeeds, the points service receives a "payment completed" event from a message queue and adds points to the member. One day a consumer restarted, and a batch of members had their points added twice.

<details>
<summary>Suggested answer</summary>

The message queue delivers at least once: if the consumer restarts after adding the points but before acknowledging the message, that batch of messages is delivered again.

The fix: in the same transaction that adds the points, also write an "event ID processed" record, with a unique constraint on the event ID. A redelivered event violates uniqueness when inserting this record, the whole transaction is rolled back, and the points are not added twice. Keep the deduplication records longer than the longest time a message could be redelivered.

</details>

### 6. Abort automatically if prepared for too long (scooter sharing)

To keep transactions from getting stuck in the prepared state, an engineer proposes: if a participant has not received a decision 30 seconds after preparing, it aborts on its own.

<details>
<summary>Suggested answer</summary>

This breaks atomicity. A participant waiting 30 seconds does not mean the coordinator has not decided: the coordinator may already have decided to commit and other participants may already have committed, and only the message to this participant was delayed. If it aborts on its own, the result is half committed and half aborted.

The meaning of "prepared" is giving up the right to decide for yourself. To shorten the wait, make the coordinator's decision impossible to lose and quick to recover: replicate the coordinator's log with consensus so another machine can take over immediately, or avoid distributed transactions altogether.

</details>

## Design: the scooter-sharing return flow

Conditions (fictional):

- Returning a scooter involves five things: end the ride (in the city cell's database), calculate the fare, charge the external payment gateway, add member points (in the global member service), and send a receipt
- The payment API occasionally times out, and a request that timed out may actually have charged successfully
- After the member taps return, the app must show a result within 3 seconds
- No overcharging and no missed charges; points must not be duplicated

Question: which steps must be atomic? How is the flow ordered? How is each kind of failure handled?

<details>
<summary>Suggested solution</summary>

**No step needs to commit atomically with any other step**

- Ending the ride is a fact that has already happened, and a failure in other steps does not undo it
- Every step uses the ride ID as an idempotency key, so redoing it produces no extra effect

**Flow**

1. End the ride: a local transaction in the city cell that locks the scooter and writes the end time and fare; in the same transaction, write an outbox event "ride ended." The app can show "Scooter returned, fare NT$35" at this point
2. Charge (the pivot): call the payment gateway with the ride ID. On timeout, query or retry with the same key; do not start a new charge
3. After the charge succeeds: add points (deduplicated by ride ID) and send the receipt
4. Hand the whole flow to durable execution (1-3); the result of each step is recorded, and after a service restart the flow resumes where it stopped

**Failure handling**

| Case | Handling |
|---|---|
| Payment timeout | Query with the same ride ID; if no result is found, retry the charge; the gateway will not charge twice because of the idempotency key |
| Charge declined | Do not roll back the ride; enter the amount-owed state, restrict the next rental, and notify the member |
| Adding points fails | Retry; points arriving a few minutes late is acceptable |
| Flow gets stuck | Daily reconciliation: compare three sources, the ended rides, the gateway's charges, and the points records |

**When conditions change**

- Switch to pre-authorization (hold the credit limit when the ride starts): at return it becomes a "capture," and if the amount does not exceed the pre-authorization it will not be declined, so amounts owed drop sharply
- A regulation requires marking the ride record as disputed when the charge fails: add a status field to the ride instead of rolling it back

</details>

All of these designs depend on timeouts: how long the coordinator is silent before it counts as failed, how long a reservation lasts before it expires, how long the payment gateway is silent before the result must be queried again. But a timeout can only be a guess. One night, the network between the driver's shard and the Dispatch Service flaps; the Dispatch Service decides the shard has failed, but the shard is actually alive and still accepting writes. Part 4 enters the reality of distributed systems, and the next post, [Unreliable Networks and Clocks](/en/post/ddia/unreliable-networks-clocks/), starts from this.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 8 (further reading; the community Chinese translation led by Vonng: [Chapter 8](https://ddia.vonng.com/ch8/))
- PostgreSQL documentation: [PREPARE TRANSACTION](https://www.postgresql.org/docs/current/sql-prepare-transaction.html), [max_prepared_transactions](https://www.postgresql.org/docs/current/runtime-config-resource.html), [pg_prepared_xacts](https://www.postgresql.org/docs/current/view-pg-prepared-xacts.html)
- MySQL 8.4 Reference Manual: [XA Transaction SQL Statements](https://dev.mysql.com/doc/refman/8.4/en/xa-statements.html)
- Google Cloud: [Spanner transactions](https://docs.cloud.google.com/spanner/docs/transactions), [Life of Spanner reads and writes](https://docs.cloud.google.com/spanner/docs/whitepapers/life-of-reads-and-writes)
- Cockroach Labs, [Transaction Layer](https://www.cockroachlabs.com/docs/stable/architecture/transaction-layer)
- Jakarta EE, [Jakarta Transactions 2.0 API (HeuristicMixedException)](https://jakarta.ee/specifications/transactions/2.0/apidocs/jakarta/transaction/package-summary.html)
- Microsoft Azure Architecture Center, [Saga design pattern](https://learn.microsoft.com/en-us/azure/architecture/patterns/saga)
- Jim Gray and Leslie Lamport, [Consensus on Transaction Commit](https://dl.acm.org/doi/10.1145/1132863.1132867), ACM TODS, 2006
- Hector Garcia-Molina and Kenneth Salem, [Sagas](https://dl.acm.org/doi/10.1145/38713.38742), SIGMOD 1987
