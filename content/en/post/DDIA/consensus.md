---
title: "Consensus: Single-Value Consensus, Shared Logs, and Compare-and-Set Are the Same Problem, from Single-Leader Replication to Raft, and Coordination Services"
description: "DDIA series Part 4-3: starts with an etcd cluster that stalled when two nodes lost power together. Covers why the forms of consensus are equivalent, what FLP says, two voting rounds on top of single-leader replication, the costs, and coordination services."
sourceHash: "705cfbf63df3"
---

> **DDIA series** Part 4-3 | Previous: [Linearizability and Logical Clocks](/en/post/ddia/linearizability-logical-clocks/) | Next: [Batch Processing](/en/post/ddia/batch-processing/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [4-2 Linearizability and Logical Clocks](/en/post/ddia/linearizability-logical-clocks/) and [3-2 Distributed Transactions](/en/post/ddia/distributed-transactions/). For Raft's election, log replication, safety, and leader election with etcd in practice, see [Consensus and Raft](/en/post/systemdesign/consensus-raft/) in the System Design series.

## In brief

The cleanup job in 4-1 and the shard map in 2-2 both rely on an etcd cluster the platform runs itself: three machines in two availability zones, two in zone A and one in zone B. The reasoning at the time was "machines in a third zone cost more, and three already tolerate one failure."

```diagram
title: The afternoon zone A lost power
actors: S Cleanup job | E1 etcd 1 (zone A) | E2 etcd 2 (zone A) | E3 etcd 3 (zone B)
S -> E1: Renew
  A normal write: E1 is the Raft leader, and the renewal has to be replicated to a majority (two of three) to count. E1 and E2 share a zone, so latency is low.
E1 -> E2: Majority acks [ok]
note E1: Zone A loses power [danger]
  At 2 p.m., zone A's power system fails, and E1 and E2 go offline together.
note E2: Zone A loses power [danger]
S -> E3: Renew
  The cleanup job runs in zone B, so it switches to E3.
E3 --> S: No majority, rejected [danger]
  E3 is alone: one of three, not a majority. It cannot elect itself leader, because it cannot tell whether zone A lost power or the network just broke and the other two nodes are still writing normally.
pause S: Lease expires, stops work [danger]
  All leases expire together. The cleanup job, the dispatch scheduler, and every service that reads the shard map stall until zone A recovers.
note E3: One node in each of three zones [ok]
  The fix: spread the three nodes across three zones. If any one zone fails, the remaining two are still a majority.
```

E3 refusing to serve is not a bug. It is a deliberate choice of the consensus algorithm: better to stop than to risk making a different decision from the other side. This post in brief:

- **Consensus has several forms, and they are the same problem**: single-value consensus, linearizable compare-and-set, a shared log (total order broadcast), and atomic commit. Given any one of them, you can build the others
- **FLP does not say consensus is impossible**: it says that in a fully asynchronous model with no timeouts, termination cannot be guaranteed. In practice, timeouts detect failures, and safety still does not depend on time
- **Consensus is single-leader replication plus two rounds of voting**: each leader has a term number, and before deciding, it must confirm that a majority has not seen a newer term
- **The price of consensus is the majority**: three nodes tolerate one failure, five tolerate two, and an even number of nodes does not help. When the majority is gone, the whole system stops
- **A coordination service coordinates, it does not store data**: leader election, shard assignment, service discovery, and membership are all small, read-heavy, write-light data

## Key ideas

### The forms of consensus

| Form | What it must achieve | Example |
|---|---|---|
| Single-value consensus | Several nodes each propose a value, and in the end all agree on the same one | Electing exactly one leader |
| Compare-and-set | A linearizable register: "if it is A now, change it to B" | Locks, unique usernames |
| Shared log | All nodes receive the same messages in the same order, append-only | State machine replication, database replication logs |
| Atomic commit | All participants commit together or abort together | The distributed transactions of 3-2 |

Single-value consensus must satisfy four properties:

- **Uniform agreement**: no two nodes decide differently
- **Integrity**: once a node has decided, it does not change its decision
- **Validity**: the decided value was proposed by some node
- **Termination**: every node that does not fail eventually decides

The first three are safety properties, and the last is a liveness property. Without termination, it is easy: appoint one machine to decide. But when that machine fails, everyone waits forever. The value of a consensus algorithm is that as long as a majority of nodes are alive, a decision is always reached.

These forms can be converted into one another:

- Given a **shared log**, you get compare-and-set: write "if it is A, change it to B" into the log, everyone executes in log order, and the first one that holds wins
- Given **compare-and-set**, you get single-value consensus: everyone does "if it is empty, set it to my value" on an empty register, and only one succeeds
- **Atomic commit** is not quite the same as consensus: if any participant says "no," the result must be abort, so it is consensus where everyone votes and each vote can veto; replicating the 2PC coordinator with consensus is the solution mentioned in 3-2
- **Fetch-and-add** is not strong enough: it guarantees that everyone gets a different number, but with more than two nodes it cannot solve consensus

### What FLP means

The FLP result of 1985 proves that in an **asynchronous** system model (no clocks, no timeouts), if even one node may crash, no deterministic consensus algorithm is guaranteed to terminate.

This is often misread as "consensus is impossible." What it really says is that without any reliance on time, an algorithm may wait forever for a node that has actually crashed but only looks slow. In practice there are two ways out:

- Use **timeouts** to suspect node failures (the partially synchronous model, 4-1), so the algorithm terminates when the network behaves
- Or use **randomization**, so the algorithm terminates with probability 1

The key point is that timeouts affect only **liveness**. Even if a timeout is wrong (the node is not actually dead), the algorithm does not make contradictory decisions; it just elects a few more leaders.

### From single-leader replication to consensus

Single-leader replication (2-1) is already very close to consensus: the leader orders all writes, which is a shared log. What is missing is **how to elect a new leader when the leader fails, without ending up with two**. Consensus algorithms add:

1. **Term numbers**: each election produces a number larger than all before it (Raft calls it a term, Paxos a ballot number, Zab an epoch). A term has at most one leader
2. **Elections need a majority of votes**: a candidate needs the agreement of a majority of nodes. Any two majorities intersect, so one term can never elect two leaders
3. **Writes need a majority too**: the leader sends a log entry to everyone, and the entry counts as committed only after a majority confirm they wrote it
4. **What the second round of voting does**: before deciding, the leader must confirm that a majority has not seen a newer term. Because the election majority and the write majority intersect, if a newer leader exists, at least one node will tell it so, and it learns that it has been replaced

So consensus is "single-leader replication plus two rounds of overlapping majority votes." Raft spells out these steps especially clearly, which is why etcd, Consul, CockroachDB, TiDB, and Kafka's KRaft use it; Multi-Paxos, ZooKeeper's Zab, and Viewstamped Replication also provide the same total order broadcast.

### The details of consensus

- **A new leader must have all committed data**: Raft lets only a node with a sufficiently up-to-date log win the election; Paxos has the new leader catch up first before it starts. Entries the old leader wrote but a majority never acknowledged may be overwritten by the new leader. That is allowed, because they were never committed
- **Relaxing for availability**: Kafka's `unclean.leader.election.enable` lets a replica outside the in-sync replica set become leader, trading data loss for availability. It is off by default
- **Reads need confirmation too**: a leader that answers with its local value may already have been replaced without knowing it. A linearizable read must first confirm with a majority that it is still the leader, or rely on a lease with an expiry (etcd's default read is linearizable)
- **Changing membership**: when adding or removing nodes, the majorities of the old and new configurations must intersect, or two leaders could appear, so the change is done in steps
- **Nodes with a flaky network**: a node disconnects and comes back, then starts an election with a larger term number and pulls down a healthy leader. Raft's pre-vote has it first check that it can win before it starts one; etcd 3.5 enables it by default

### The cost of consensus

- **Majority**: tolerating f failures takes 2f + 1 nodes. Three nodes tolerate one, five tolerate two; four tolerate only one, the same as three, but with one more node to wait for, so use an odd number
- **Placement**: a majority must still exist after losing any one failure domain (a machine, a rack, a zone). The etcd cluster at the start has three nodes, yet it can only tolerate failures outside zone A
- **Latency**: every write waits for a majority, so crossing zones adds a cross-zone round trip; for consensus across regions, each write takes tens to over a hundred milliseconds
- **Sensitivity to the network**: leader failure is detected by timeout, so an unstable network causes repeated elections, and writes are impossible during an election
- **Scale**: all writes go through one leader, so throughput has a ceiling. To scale out, shard it, with each shard running its own consensus group (Spanner, CockroachDB, and TiDB all do this)

### Coordination services

ZooKeeper, etcd, and Consul are services that "package consensus for you to use": the data is small, all of it is kept in memory, and writes are linearizable. Every modification gets a number that increases in total order (ZooKeeper's zxid, etcd's revision). They also offer leases (or ZooKeeper's ephemeral nodes, which are deleted automatically when the connection that created them ends) and change notifications (watch). Kubernetes stores the state of the whole cluster in etcd.

| Use | How | Needs linearizability? |
|---|---|---|
| Leader election | Compete for the same key, with a lease; the number serves as the fencing token | Yes |
| Work assignment | The shard map lives in the coordination service, and nodes watch for changes | Yes |
| Service discovery | Services register at startup, and clients query | Usually no; a few seconds late is fine, and DNS can do it too |
| Membership | Which nodes are currently alive and part of the cluster | Only when everyone must see the same thing |

What does not belong in a coordination service: large amounts of data, or data that changes frequently. etcd's default limit for a single request is 1.5 MiB, its default storage limit is 2 GiB, and the recommended maximum is 8 GiB. Its job is to coordinate data systems, not to be one.

## Architecture

### Consensus in real systems

| System | Algorithm | Used for | Worth knowing |
|---|---|---|---|
| etcd | Raft | Coordination service, Kubernetes state store | Reads are linearizable by default; pre-vote is on by default |
| ZooKeeper | Zab | Coordination service | Reads may be stale, so use `sync()`; ephemeral nodes vanish with the connection |
| Kafka (KRaft) | Raft | Cluster metadata | No ZooKeeper needed since 4.0; `unclean.leader.election.enable` is off by default |
| PostgreSQL + Patroni | Borrows a coordination service | Automatic failover | Patroni supports etcd, Consul, ZooKeeper, and Kubernetes as the config store |
| Spanner, CockroachDB, TiDB | Paxos / Raft, one group per shard | Replicating the data itself | Sharding lets consensus scale |
| Cassandra | Paxos, per conditional write | Lightweight transactions | Pays the cost of consensus only when compare-and-set is needed |

### What the logistics platform decided

| Question | Decision |
|---|---|
| etcd placement | Three nodes, one in each of three zones. Not five: the failure to tolerate is one zone, three is enough, and five would only make every write wait longer |
| What goes into etcd | The leases of the cleanup job and the scheduler, and the shard map from 2-2 (services watch for changes); no scans, parcels, or any business data |
| Updating the shard map | When moving a shard, update the map with etcd's compare-and-set (the condition is that the revision is unchanged), so when two move tools act at once only one succeeds; primary database failover stays with the managed service (2-1) |
| Monitoring | etcd's leader change count, write latency, and storage usage; alert when the leader changes several times within an hour |
| When etcd fails | Services keep serving with the last copy of the shard map; only work that needs a lease stops |

The last row was added after the incident: when etcd stalls, work that needs no coordination, such as parcel tracking and scanning, should not stall with it. A coordination service is a critical dependency, so keep the set of things that depend on it as small as possible.

## Review scenarios

### 1. Four nodes are safer (logistics)

Someone proposes growing etcd from three nodes to four: "one more node is always safer."

<details>
<summary>Suggested answer</summary>

The majority of four is three, so it tolerates only one failure, the same as three; but every write must wait for three acknowledgments, more than the two needed with three nodes. Worse, if the four nodes are split evenly across two zones, the failure of either zone loses the majority.

To tolerate two failures, use five nodes; to tolerate a zone failure, spread the nodes across at least three zones so that no single zone holds a majority.

</details>

### 2. Turning on unclean leader election for availability (scooter sharing)

Scooter unit events are written to Kafka. In one broker failure, all in-sync replicas of a partition went offline, and the partition could not be written. An engineer turned on `unclean.leader.election.enable`, and the partition recovered immediately.

<details>
<summary>Suggested answer</summary>

Once it is on, a replica outside the in-sync replica set can be elected leader. That replica was behind, so messages it lacks are lost; when the old leader returns, its extra messages are truncated too. What was gained is availability, and what was paid is acknowledged data.

Scooter unit events can be resent from the scooter unit, so when loss is acceptable the trade-off is reasonable; data that must not be lost, such as charges and ride records, should keep it off and let the partition stay unwritable for a while. This decision should be made per topic according to how important the data is, not turned on everywhere just to end the incident sooner.

</details>

### 3. Putting transaction records in etcd (e-wallet)

For "strong consistency," an engineer proposes storing the wallet's transaction records directly in etcd.

<details>
<summary>Suggested answer</summary>

etcd is designed for small amounts of coordination data: the data lives in memory, the default storage limit is 2 GiB with a recommended maximum of 8 GiB, and all writes go through one leader. Transaction records come to millions a day, which would quickly exceed the limit, and the write throughput would not be enough.

For linearizable transaction data, use a database with one consensus group per shard (CockroachDB, TiDB, Spanner), or a single-leader database with a synchronous standby (2-1). A coordination service holds only data like "who is the leader" and "where is the shard."

</details>

### 4. Elections that never stop (logistics)

For a while, etcd's leader changed every few minutes, writes failed during those periods, and lease renewals occasionally timed out. Investigation showed that the network of one node was flaky.

<details>
<summary>Suggested answer</summary>

When that node was disconnected, it received no heartbeats, assumed the leader was dead, and raised its term to start an election. When it came back, it carried a larger term and made the healthy leader step down, so the cluster had to elect again.

The fix: confirm that pre-vote is on (etcd 3.5 enables it by default), so a node first checks that it can win a majority before really starting an election; repair or remove the node with the bad network; and tune the heartbeat and election timeouts to match the actual network latency.

</details>

### 5. Leader election with Redis (scooter sharing)

The vehicle dispatch service elects a leader with Redis `SET key value NX PX 30000`, and Redis runs as one primary and one replica with asynchronous replication. After a Redis primary failover, both dispatch services believed they were the leader.

<details>
<summary>Suggested answer</summary>

On the old Redis primary, A had acquired the key; the primary failed before that write reached the replica. After the replica was promoted, the key did not exist, and B acquired it too. Failover with asynchronous replication loses acknowledged writes (2-1), so this lock is not linearizable.

For leader election that needs correctness, use a coordination service built on consensus (etcd, ZooKeeper) together with a fencing token; a Redis lock only suits efficiency uses where running something twice now and then does not matter. See [Distributed Locks](/en/post/systemdesign/distributed-lock/).

</details>

### 6. "FLP says consensus is impossible" (e-wallet)

In a design review, someone objected to etcd on the grounds of FLP: "consensus is theoretically impossible, so we cannot depend on it."

<details>
<summary>Suggested answer</summary>

FLP says that in a fully asynchronous model where time cannot be used at all, no deterministic algorithm can **guarantee termination**. It does not say consensus makes wrong decisions. Real consensus algorithms detect failures with timeouts and terminate when the network behaves; when the network misbehaves, the worst case is a temporary stop, and two different decisions never appear.

What is really worth discussing is what happens to the rest of the system while it is stopped (when etcd stalls, which features stall with it), and how many nodes to run and where to put them so that the chance of stopping is low enough.

</details>

## Design: shard failover for the e-wallet

Conditions (fictional):

- The ledger database is split into 16 shards by member, each shard with one primary and two standbys, spread across three zones (2-1, 2-2)
- When a primary fails, it switches over automatically within 30 seconds
- At any moment, a shard can have only one primary accepting writes
- Shards move when capacity grows, and the application must be able to find each shard's current primary
- The operations team does not want to write the failover logic themselves

Question: who decides which node is a shard's primary? How do we make sure the old primary does not keep writing? How does the application find the primary? What happens when the coordination service fails?

<details>
<summary>Suggested solution</summary>

**Who decides the primary: a lease in the coordination service**

- Use a tool like Patroni: each shard's leader information is stored in etcd, and the primary renews it periodically; if renewal fails, it demotes itself to read-only
- Only the node holding the shard's lease can be promoted to primary; on promotion, pick the most up-to-date synchronous standby, so no acknowledged transaction is lost

**The old primary must not keep writing**

- When the old primary fails to renew, it stops accepting writes on its own (self-fencing)
- It cannot rely on that alone: the failover tool must confirm it has really stopped (close its connections, remove it from the load balancer), and until then the new primary does not open for writes
- The application attaches the shard's term number to each write, and the database rejects writes with an old term (fencing from 4-1)

**How the application finds the primary**

- The shard map and each shard's primary location are stored in etcd, and the application watches for changes and caches them
- A write to the old primary returns a "read-only" error, so the application reads again and retries, with an idempotency key on the retry

**When the coordination service fails**

- The three etcd nodes are spread across three zones, tolerating one zone failure
- When etcd is completely unavailable: primaries fail to renew and demote themselves, so the whole shard pauses writes rather than risk two primaries; this is a trade-off to explain to the business in advance
- The application keeps the last shard map, so reads can continue

**When conditions change**

- For cross-region disaster recovery: one etcd cluster per region manages its own shards; cross-region failover is decided by a person and not executed automatically, so that a network break between regions does not promote a primary on both sides
- If shards grow from 16 to thousands: one externally coordinated group per shard becomes heavy, so move to a distributed database with built-in consensus

</details>

Part 4 ends here: networks and clocks are unreliable, so we need majority voting; turn majority voting into consensus, and we can have linearizable locks, uniqueness, and a totally ordered log. The shared log idea will come up again: if every data change in the whole system is one totally ordered log, then search indexes, caches, and reports can all be derived from it. Part 5 starts with the simplest way to derive them. Next: [Batch Processing](/en/post/ddia/batch-processing/), on reports and indexes recomputed every night.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 10 (further reading; community Chinese translation led by Vonng: [Chapter 10](https://ddia.vonng.com/ch10/))
- Michael J. Fischer, Nancy A. Lynch, and Michael S. Paterson, [Impossibility of Distributed Consensus with One Faulty Process](https://dl.acm.org/doi/10.1145/3149.214121), JACM, 1985
- Diego Ongaro and John Ousterhout, [In Search of an Understandable Consensus Algorithm](https://www.usenix.org/conference/atc14/technical-sessions/presentation/ongaro), USENIX ATC 2014
- Maurice Herlihy, [Wait-Free Synchronization](https://dl.acm.org/doi/10.1145/114005.102808), ACM TOPLAS, 1991
- etcd documentation: [FAQ (cluster size)](https://etcd.io/docs/v3.5/faq/), [System limits](https://etcd.io/docs/v3.5/dev-guide/limit/), [Configuration (--pre-vote)](https://etcd.io/docs/v3.5/op-guide/configuration/), [API guarantees](https://etcd.io/docs/v3.5/learning/api_guarantees/)
- Apache ZooKeeper, [Programmer's Guide](https://zookeeper.apache.org/doc/r3.9.3/zookeeperProgrammers.html), [Internals](https://zookeeper.apache.org/doc/r3.9.3/zookeeperInternals.html), [Zab 1.0](https://cwiki.apache.org/confluence/display/ZOOKEEPER/Zab1.0)
- Confluent, [Topic configurations (unclean.leader.election.enable)](https://docs.confluent.io/platform/current/installation/configuration/topic-configs.html)
- Kubernetes, [Operating etcd clusters for Kubernetes](https://kubernetes.io/docs/tasks/administer-cluster/configure-upgrade-etcd/)
- [Patroni documentation](https://patroni.readthedocs.io/en/latest/)
