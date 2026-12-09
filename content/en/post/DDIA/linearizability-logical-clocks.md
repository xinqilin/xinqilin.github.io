---
title: "Linearizability and Logical Clocks: What the Latest Value Means, What It Costs, and Lamport Timestamps and HLC"
description: "DDIA series Part 4-2: starting from a notification service that hears about a delivery before the replica does, this post defines linearizability, contrasts it with serializability, and covers where it is needed, its cost, ID generators, Lamport timestamps, and HLC."
sourceHash: "ce926ca9be1c"
---

> **DDIA series** Part 4-2 | Previous: [Unreliable Networks and Clocks](/en/post/ddia/unreliable-networks-clocks/) | Next: [Consensus](/en/post/ddia/consensus/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [2-1 Replication](/en/post/ddia/replication/), [4-1 Unreliable Networks and Clocks](/en/post/ddia/unreliable-networks-clocks/). For measurements of CAP, PACELC, and quorums, see [CAP and PACELC](/en/post/systemdesign/cap-pacelc/) in the System Design series; for Snowflake, UUIDv7, and the segment pattern, see [Distributed IDs](/en/post/systemdesign/distributed-id/).

## In brief

After a delivery, the recipient gets a text message. The flow: the Scan API writes "delivered" to the primary database, writes an outbox message in the same transaction (3-2), and the message goes to a queue. The notification service receives the message, looks up the parcel's latest status, and composes the text. Like the parcel tracking page, the notification service reads from a replica (the decision in 2-1).

```diagram
title: The text message outruns the replica
actors: API Scan API | P Primary DB | Q Queue | N Notifier | R Replica
API -> P: Write "delivered"
  The driver completes the delivery. The Scan API writes the status to the primary database and commits, writing an outbox message in the same transaction.
P -> Q: Delivery event
  The outbox message reaches the queue within a few milliseconds.
Q -> N: Delivery event
  The notification service receives the message right away and starts composing the text.
N -> R: Look up parcel status
  To reduce the load on the primary database, the notification service queries a replica.
R --> N: Out for delivery [danger]
  The replica is still 80 milliseconds behind and has not applied the delivery. The message traveled faster than replication, so the notification service read the old state.
note N: SMS says "out for delivery" [danger]
  The recipient gets "Your parcel is out for delivery", opens the door, and finds the parcel already there. Some messages also fail to send because the signature photo cannot be found.
note N: Event carries the state [ok]
  Fix: the delivery event itself carries the status, the time, and the photo key, so the notification service does not have to query. For data that must be queried, pass the event's commit position and wait for the replica to catch up before reading.
```

This post in brief:

- **Linearizability means the system looks like it has only one copy of the data.** Once any read has seen the new value, every later read must see the new value (or a newer one)
- **It is not the same as serializability.** Serializability is about the isolation of multiple transactions from each other; linearizability is about the freshness of a single object. Having both is called strict serializability
- **The places that need it are few, but critical:** locks and leader election, uniqueness constraints, and cross-channel timing dependencies like the one above
- **It is expensive.** When the network is partitioned, the disconnected side can only refuse service; even when the network is healthy, the latency of every operation grows with the uncertainty of network latency
- **Ordering does not always need it.** Lamport timestamps and HLC can give an order that respects causality; but a question like "has anyone already taken this name?" cannot be answered by an order alone and needs consensus (4-3)

## Key ideas

### What linearizability is

Think of a piece of data as a register that supports read, write, and compare-and-set. Linearizability requires:

- Every operation appears to take effect at a single instant between its start and its end
- All operations are arranged in one order by those instants, and every read returns the value of the most recent write in that order

In plain words: once a write takes effect, any read that starts afterward can see it; and once one read has seen the new value, no read that starts later may see the old value again, even if the write itself has not yet reported completion.

The incident at the start broke exactly this: the Scan API had already written and committed (the message in the queue even said "delivered"), yet a read that started afterward returned "out for delivery".

### Linearizability versus serializability

| | Serializable | Linearizable |
|---|---|---|
| Subject | Transactions (possibly touching many objects) | Reads and writes of a single object |
| Guarantee | The result of the transactions is the same as some serial execution order | Every read sees the latest value |
| Must that order match real time? | No, as long as some order exists | Yes |

Snapshot isolation is not linearizable: it reads the snapshot taken when the transaction began and deliberately ignores later writes.

Having both is called **strict serializability**. 2PL and truly serial execution (3-1) are usually strictly serializable; SSI is not.

### Where linearizability is needed

- **Locks and leader election:** all nodes must agree on who holds the lock, or there will be two leaders. That is why coordination services such as ZooKeeper and etcd must provide linearizable writes (4-3)
- **Uniqueness constraints:** usernames, seats, inventory, and "balance cannot go below zero" are all essentially compare-and-set: at some instant, everyone must see the same latest value
- **Cross-channel timing dependencies:** two paths carry information at the same time, for example data through replication and notifications through a queue, or an image stored in object storage and the processing command sent through a queue. If the reader is not linearizable, the faster path lets it read stale data

### Which replication methods can provide it

| Replication method | Linearizable? | Why |
|---|---|---|
| Single-leader | Possibly | It works when all reads and writes go through the leader; but reading from a replica does not, asynchronous failover can lose acknowledged writes, and an old leader may still believe it is the leader |
| Consensus algorithms | Yes | That is what they are designed for, for example etcd and ZooKeeper writes |
| Multi-leader | No | Several nodes accept writes at the same time and exchange them asynchronously |
| Leaderless (quorum) | Usually not | It is impossible if LWW is decided by clocks; even with `w + r > n`, while a write is in progress, different reads can still see the new value and the old value (2-1) |

For a linearizable compare-and-set, a leaderless system has to use consensus separately; for example, Cassandra's lightweight transactions use Paxos.

### The cost

**CAP:** when the network splits in two, either the disconnected side refuses requests (staying linearizable) or both sides keep serving (giving up linearizability). CAP describes only one kind of failure, a network partition, and only one guarantee, linearizability, so its scope is narrow; real systems also have to consider latency and other failures, see [CAP and PACELC](/en/post/systemdesign/cap-pacelc/).

**Latency:** even if the network never breaks, a linearizable operation has to wait for coordination between nodes, and in theory its response time is at least proportional to the uncertainty of network latency. The more network latency varies, the slower linearizability gets. So many systems give up linearizability not for fault tolerance but for performance. Even the memory of a multicore CPU is not linearizable by default: a value written by one core is not necessarily visible to another core right away, and you need memory barriers.

### Generating IDs

Distributed systems need IDs everywhere: primary keys, events, transactions. An ideal ID is unique and, preferably, sortable by the order in which it was generated.

| Approach | Unique | Ordered by time | Limits |
|---|---|---|---|
| Counter on a single node | Yes | Yes, and linearizable | That node is a bottleneck and a single point of failure; fetching a block of numbers at a time reduces round trips |
| Timestamp plus node ID (Snowflake, UUIDv7) | Yes | Roughly | Clocks have error, so IDs generated by different nodes are not necessarily in the right order |
| Random (UUIDv4) | Probabilistically | No | Cannot be sorted, and index writes are scattered (1-1) |

To get strict ordering without a single point, TiDB has PD act as a timestamp oracle, whose timestamps only move forward and never go back; Spanner uses TrueTime's error interval plus waiting (4-1).

Note that "ID order" and "commit order" are two different things: a database sequence number is taken at insert time, not at commit time, so a transaction with a smaller ID may commit later (review scenario 1).

### Logical clocks

Order events using a counter instead of a quartz oscillator.

**Lamport timestamp:** each node has a counter, and the timestamp is (counter, node ID).

1. The node increments its counter on every event
2. When sending a message, it attaches its own counter
3. When receiving a message, it sets its counter to the larger of its own value and the message's value, then adds one
4. To compare, compare the counters first, then the node IDs if they are equal

If event A could have influenced event B (B knows about A), A's timestamp is always smaller than B's. So this is a **total order that respects causality**.

**Hybrid logical clock (HLC):** combines physical time with a logical counter. Normally it stays close to calendar time, so the timestamps are readable and can be used for "a snapshot at some point in time"; when it receives a message whose timestamp is larger than its own, it moves forward to match, so it also respects causality; when the clock is set backward, it does not go back. CockroachDB uses HLC.

| | Lamport / HLC | Version vector / vector clock (2-1) |
|---|---|---|
| Size | Fixed, very small | One counter per node, grows with the number of nodes |
| Gives | A total order that respects causality | A partial order: can tell before and after, and can also tell "concurrent" |
| Cannot do | Tell whether two events are causally related or concurrent | Give a total order |

### Guarding a constraint with logical clocks?

Two people register the same username at the same time. Lamport timestamps can tell afterward who was earlier. But at the moment a request is being processed, the node does not know whether another request with a smaller timestamp is on its way, unless it asks every node, and if even one node is unreachable, it cannot decide.

So a total order alone is not enough; you also need to know that "this order is settled and no earlier event will be inserted". That is the problem consensus solves, and it is the topic of the next post.

## Architecture

### Guarantees in real systems

| System | Scope of linearizability | Details worth knowing |
|---|---|---|
| etcd | Reads and writes by default | You can request serializable reads, which are faster but may return stale data |
| ZooKeeper | Writes | Reads may be stale; to get the latest value, call `sync()` first |
| Single-node PostgreSQL | When reading and writing the primary, committed data is visible to all later reads | Reading from an asynchronous replica is not |
| Spanner | Strict serializability | TrueTime plus commit wait |
| CockroachDB | Serializable, close to but not exactly strict serializability | Uses HLC |
| TiDB | Ordered by PD timestamps | Every transaction fetches a timestamp from PD |
| Cassandra | Ordinary reads and writes are not | Lightweight transactions use Paxos for linearizable compare-and-set |
| Amazon S3 | Reads right after an object PUT or DELETE see the result | Strong read-after-write consistency |

### What the logistics platform decided

| Requirement | Guarantee needed | Decision |
|---|---|---|
| Delivery notification | Read the write that triggered it | The event carries the status, time, and photo key, so the notification service no longer queries; other data to be queried is read with the commit position, after the replica catches up |
| Order of the parcel history | Correct order within one parcel | Sort by the commit order of the shard that holds the parcel (single-leader, so each parcel has a total order); the time reported by the device is kept only as a display-only "device time" |
| Merchant-defined order numbers must not repeat | Linearizable uniqueness | A separate table sharded by (merchant, order number) with a unique constraint; claim the number there before creating the parcel (the reserve-first approach from 3-2) |
| Leader of the cleanup job | A linearizable lock | etcd (4-1) |
| Parcel tracking page | Can be a few seconds late | Keep reading replicas, with monotonic reads (2-1) |

Only a few kinds of data need linearizability; the rest is relaxed in exchange for latency and availability. This is the more common approach: **do not make the whole system linearizable; find the few places that really need it**.

## Review scenarios

### 1. The outbox occasionally drops messages (logistics)

The outbox sender runs `SELECT * FROM outbox WHERE id > :lastId ORDER BY id` once a second, where `id` is a database sequence number. A few messages are missed every day and are never resent.

<details>
<summary>Suggested answer</summary>

The sequence number is taken at insert time, not at commit time. Transaction A gets 101 and transaction B gets 102, and B commits first; the sender reads 102 and sets `lastId` to 102. A commits afterward, and 101 is never read. ID order is not commit order.

Fix: give each outbox record its own "sent" status and have the sender query records that have not been sent, instead of records with an ID greater than some value; or switch to CDC reading from the WAL (the WAL is in commit order, Part 5).

</details>

### 2. Compare timestamps to see who was first (scooter sharing)

The scooter platform accepts registrations in two regions independently. An engineer proposes: when a nickname conflicts, compare the Lamport timestamps from both sides, and the person with the smaller timestamp gets the nickname.

<details>
<summary>Suggested answer</summary>

Afterward you can always tell which came first, but at registration time the system must answer immediately, "success" or "already taken". At that moment the node does not know whether the other region has a registration with a smaller timestamp that is still in flight, so it can only wait, and when the regions are disconnected it waits forever. If it answers success first and takes the nickname back later, the user sees "registration successful" and then gets renamed.

Fix: let a linearizable place decide nickname uniqueness, for example a table sharded by nickname, single-leader per shard, with a unique constraint, where registrations from all regions go to claim the name; or accept duplicate nicknames and identify members by a system-generated unique ID.

</details>

### 3. Two schedulers both think they are the leader (e-wallet)

The wallet's scheduler elects a leader with etcd. To reduce latency, an engineer changed the reads to serializable, and before each run the scheduler reads the leader key to confirm it is the leader. After one network partition, two schedulers ran a round at the same time.

<details>
<summary>Suggested answer</summary>

A serializable read only reads the local data of the etcd node it is connected to. That node was on the minority side of the partition, so its data was stale, and the old leader read "I am still the leader".

Fix: the read that decides leadership must be a linearizable read; better still, do not rely on "read, then decide", and use a lease plus a fencing token (4-1) so that the resource side rejects writes from the old leader.

</details>

### 4. Delivered before out for delivery (logistics)

The parcel history in the support portal is sorted by the timestamp on each event, which is filled in by the device that produced the event: the scanner at the hub, the driver's phone, and the support portal's server. For some parcels, the history shows "delivered" before "out for delivery".

<details>
<summary>Suggested answer</summary>

Each device has a different clock. The driver's phone clock may be several minutes slow, so the "out for delivery" it produced is sorted later. Sorting by the calendar clocks of different machines does not necessarily respect causality.

Fix: sort the events of one parcel by the commit order of the shard that holds the parcel, so each parcel has a total order decided by a single leader; keep the device time for display. If events come from several systems with no single ordering point, each system can use HLC and advance its own clock when it receives an event from another system, which at least guarantees causal order.

</details>

### 5. Whether to take payments during a network partition (e-wallet)

The wallet has data centers in Taipei and Taichung. An engineer asks: when the two data centers are disconnected, can users in Taichung still pay?

<details>
<summary>Suggested answer</summary>

"Balance cannot go below zero" is a uniqueness-type constraint and needs a linearizable compare-and-set. During a disconnection, if Taichung can still debit and Taipei can still debit, the same balance could be spent twice. So under CAP, users whose account leader is not in Taichung cannot pay from Taichung during the disconnection.

The design can win back some availability: the offline quota from the 2-1 design exercise splits part of the balance to one side in advance, and that part can still be used during a disconnection because it cannot conflict with anyone else.

</details>

### 6. Sorting ride events by Snowflake ID (scooter sharing)

Ride event IDs use Snowflake, generated by the server that handles the request. The analytics team sorts by ID to reconstruct each ride, and occasionally sees "end ride" sorted before "pause".

<details>
<summary>Suggested answer</summary>

A Snowflake ID starts with the clock of the server that generated it. When two events are handled by different servers whose clocks differ by tens of milliseconds, the order can flip. It guarantees uniqueness and roughly time order, but not order across machines.

Fix: sort each scooter's events by the sequence number sent by the scooter unit (the scooter unit is the only source of that scooter's events, so it naturally has a total order); or have the primary of the scooter's partition number the events. Use the ID for identification and record the order separately.

</details>

## Design: a consistency map for scooter sharing

Conditions (fictional):

- The data: the member's phone number (one number can be bound to only one account), a scooter's reservation status, a scooter's live location, ride records, the member's wallet balance, and the nearby scooters on the app home screen
- The platform has three regions, north, central, and south, and a city is a cell (2-2)
- The network between regions is occasionally disconnected

Question: which guarantee does each kind of data need (linearizable, causal, eventual)? Where should it live? What happens during a disconnection?

<details>
<summary>Suggested solution</summary>

| Data | Guarantee needed | Where it lives | During a disconnection |
|---|---|---|---|
| Phone number binding | Linearizable (uniqueness) | A global member service, sharded by number, single-leader with a unique constraint | Regions that cannot reach the member service pause new registrations; registered members are unaffected |
| Scooter reservation | Linearizable (one scooter cannot be reserved by two people) | The database of the city cell that owns the scooter, single-leader, conditional update | The scooter and the reservation are in the same cell, so a regional disconnection does not affect it |
| Wallet balance | Linearizable (cannot go below zero) | The shard that owns the member | Members whose leader is not in this region can use only the offline quota during a disconnection |
| Ride records | Causal (events of one ride in the correct order) | City cell, sorted by scooter unit sequence number | Each cell keeps working; cross-region queries are a bit late |
| Live location | Eventual, a few seconds late is fine | Redis GEO in the city cell (1-1) | Unaffected |
| Nearby scooters | Eventual | Same as above, plus a short-lived cache | Unaffected |

Principles:

- Keep data that needs linearizability in the same cell or the same shard as the requests that use it, to avoid cross-region coordination
- The only data that needs cross-region linearizability is phone number binding, and its writes are rare; pausing new registrations during a disconnection is an acceptable cost
- Relax everything else, so most features keep working when regions are disconnected

**When the conditions change**

- Members can reserve a scooter in another city: the reservation is still decided by the cell where the scooter is, and the request is sent across regions, so cross-region reservations are impossible during a disconnection
- The wallet must support family sharing: a shared account has only one leader, and when family members are spread across regions, some members' payments must cross regions

</details>

Lamport timestamps give an order, but they cannot establish at the moment of a request that "no earlier event will arrive". How does etcd provide linearizable writes? Why do its lease numbers only increase? Next: [Consensus](/en/post/ddia/consensus/), on how several nodes agree on one thing, and why it is really the same problem as a totally ordered log, compare-and-set, and atomic commit.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 10 (further reading; community Chinese translation led by Vonng: [Chapter 10](https://ddia.vonng.com/ch10/))
- Maurice Herlihy and Jeannette Wing, [Linearizability: A Correctness Condition for Concurrent Objects](https://dl.acm.org/doi/10.1145/78969.78972), ACM TOPLAS, 1990
- Leslie Lamport, [Time, Clocks, and the Ordering of Events in a Distributed System](https://dl.acm.org/doi/10.1145/359545.359563), CACM, 1978
- etcd, [API guarantees](https://etcd.io/docs/v3.5/learning/api_guarantees/)
- Apache ZooKeeper, [Programmer's Guide (Consistency Guarantees, zxid)](https://zookeeper.apache.org/doc/r3.9.3/zookeeperProgrammers.html)
- PingCAP, [TimeStamp Oracle (TSO) in TiDB](https://docs.pingcap.com/tidb/stable/tso)
- Cockroach Labs, [Transaction Layer (HLC)](https://www.cockroachlabs.com/docs/stable/architecture/transaction-layer), [The CockroachDB consistency model](https://www.cockroachlabs.com/blog/consistency-model/)
- IETF, [RFC 9562 (UUID version 7)](https://www.rfc-editor.org/rfc/rfc9562#name-uuid-version-7)
- PostgreSQL docs: [Sequence Manipulation Functions](https://www.postgresql.org/docs/current/functions-sequence.html)
- AWS, [Amazon S3 data consistency model](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html#ConsistencyModel)
