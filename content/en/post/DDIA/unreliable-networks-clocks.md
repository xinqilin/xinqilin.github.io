---
title: "Unreliable Networks and Clocks: Partial Failure, Timeouts, Two Kinds of Clocks, Process Pauses, and Majority Votes"
description: "DDIA series Part 4-1: a cleanup job pauses for forty seconds and then releases slots from a stale list. This post covers partial failure, unbounded delay and timeouts, time-of-day and monotonic clocks, clock sync error, process pauses, majorities and fencing, and system models."
sourceHash: "e6fe4110f7f8"
---

> **DDIA series** Part 4-1 | Previous: [Distributed Transactions](/en/post/ddia/distributed-transactions/) | Next: [Linearizability and Logical Clocks](/en/post/ddia/linearizability-logical-clocks/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [2-1 Replication](/en/post/ddia/replication/) (failover and split brain). For Java implementations of timeouts, retries, and jitter, see [Timeout, Retry, and Backoff](/en/post/systemdesign/timeout-retry-backoff/) in the System Design series; for distributed locks and fencing tokens, see [Distributed Locks](/en/post/systemdesign/distributed-lock/).

## In brief

The reserved slots from 3-2 have a cleanup job: every minute it finds expired reservations, checks that none has a matching assignment, and releases them. It runs as two copies, and an etcd lease (30 seconds) makes sure only one of them works at a time.

```diagram
title: The two lives of the cleanup job
actors: A Cleaner A | L etcd | B Cleaner B | DS Driver shard
A -> L: Acquire lease
  A gets the lease and becomes the only cleanup job at work.
A -> DS: Read expired reservations
  A reads 12 expired reservations, checks that none has a matching assignment, and prepares to release them.
pause A: Paused for 40 seconds [danger]
  The data center switch is updating its firmware, so the network on A's machine comes and goes. At the same time, A's JVM hits a very long GC. A stops for forty seconds and has no idea.
note L: Lease expires
  etcd receives no renewal from A for 30 seconds and lets the lease expire.
B -> L: Acquire lease
  B gets the lease and becomes the new cleanup job. By now, 3 of those reservations have been confirmed by the dispatch flow.
B -> DS: Clean up, fresh data [ok]
  B reads the latest data and releases only the 9 reservations that are really expired.
A -> DS: Release the old list [danger]
  A wakes up, thinks it still holds the lease, and releases all 12 from its list of forty seconds ago. The 3 confirmed slots are given back, and that night one driver was assigned 43 parcels.
note DS: Check token [ok]
  The fix: the lease carries a number that only increases (a fencing token), sent with every write. The shard accepts only a number not smaller than the last one it has seen. The release also adds a condition: release only if the status is still "reserved".
```

This post in brief:

- **Failures in distributed systems are partial**: some nodes are broken and some are not, and you often cannot tell which
- **Network delay has no upper bound**: no response after a request can mean the request was lost, the other side crashed, the other side is slow, or the response was lost. All you can do is set a timeout, and a timeout is only a guess
- **Clocks are unreliable**: time-of-day clocks jump and move backward, and machines disagree with each other; use a monotonic clock to measure elapsed time
- **A process can pause at any moment**: GC, VM migration, disk I/O, paging by the operating system; after the pause it does not know it paused
- **A node cannot judge the truth by itself**: a majority decides; a node that has been voted out still needs fencing to make its writes fail

## Key ideas

### Partial failure

A single-machine program either works or crashes, and the result is deterministic: the same input gives the same output. A distributed system is different. A request passes through several machines, and if one is broken, slow, or half cut off from the network, the result becomes nondeterministic. Sometimes you do not even know whether the operation succeeded.

This is the most basic premise of distributed system design: **partial failure will happen, and it is often unpredictable**. Fault tolerance is not an extra feature. You have to assume from the start that every component can fail.

### Unreliable networks

In ordinary data centers and clouds, the network is an **asynchronous packet network**: a packet that is sent is not guaranteed to arrive, and not guaranteed to arrive by any particular time. When you send a request and wait for a response, any of these can happen:

1. The request is lost (a cable is cut, a switch drops packets)
2. The request waits in a queue (the network or the other side is overloaded)
3. The other side crashed
4. The other side is paused for a moment (for example, GC) and will handle the request shortly
5. The other side handled it, but the response was lost
6. The other side handled it, and the response is still on its way

From the sender's side, all six look the same: **no response**. So before retrying, remember that the other side may already have processed the request (see the idempotency keys in 1-3 and 3-2).

**TCP does not help much either.** It retransmits, orders, and checks for errors, but it cannot tell you whether the other side's application processed the request. It also gives up slowly: Linux's `tcp_retries2` defaults to 15 retries, which corresponds to a timeout of at least about 924.6 seconds. The application has to set its own timeout.

**Failure detection**: sometimes you get a clear signal (connection refused, the other side's process has exited), but most of the time you can only rely on timeouts. The timeout dilemma:

- **Too long**: when something really fails, it takes a long time to notice, and users keep waiting
- **Too short**: a node that is only briefly slow is declared failed and triggers failover; if it was slow because of high load, the failover shifts that load to other nodes and can cause a cascading failure (2-1, review scenario 2)

**Why delay has no upper bound**: most delay comes from queuing: switch queues, the operating system waiting to assign a CPU, a virtual machine waiting for the physical machine's CPU, TCP flow control. Other tenants on the same physical machine also compete for resources. So a timeout should not be a hard-coded constant; it should adapt to the measured delay distribution. The phi accrual failure detector used by Cassandra and Akka works this way: from the distribution of heartbeat arrival times, it computes "how likely is it that this node has failed". Cassandra declares a node failed only when phi exceeds 8 by default.

The telephone network is a **synchronous network**: a call reserves fixed bandwidth, and delay has an upper bound. Data centers do not do this, because data transfer is bursty and reserving bandwidth would waste most of the capacity. Trading bounded delay for high utilization is a deliberate trade-off.

### Two kinds of clocks

| | Time-of-day clock | Monotonic clock |
|---|---|---|
| The question it answers | What time is it now | How much time has passed |
| Java | `System.currentTimeMillis()`, `Instant.now()` | `System.nanoTime()` |
| Linux | `CLOCK_REALTIME` | `CLOCK_MONOTONIC` |
| Can it jump? | Yes: NTP corrections or manual adjustment can move it forward or backward | No jumps; NTP can only make it run a little faster or slower |
| Comparing across machines | Possible, but with error | Meaningless; each machine has a different starting point |

For measuring timeouts, measuring latency, and computing how much of a lease is left, always use the monotonic clock. When a time-of-day clock is set backward, the elapsed time computed from it can be negative.

### Clock synchronization error

The quartz oscillators in different machines run at different speeds and drift with temperature, so clocks drift and must be corrected regularly against a time server with NTP. But the correction itself has error:

- The time arrives over a network, so the error is at least on the order of the network delay
- When drift is too large, NTP may simply set the clock backward
- If a firewall blocks NTP, the clock silently drifts further and further away, with no error message
- When a virtual machine is paused and resumed, the clock suddenly jumps by a stretch
- A user's device clock cannot be trusted; it may have been set on purpose
- A leap second makes one minute 61 seconds long and breaks quite a few programs that assume time does not repeat. In 2022 the General Conference on Weights and Measures resolved to relax the allowed gap between UTC and astronomical time by 2035, after which leap seconds will no longer need to be inserted so often

The most dangerous case is a **wrong clock that raises no error**: the program runs as usual and the data quietly goes wrong. So monitor the clock offset between each machine and the others, and take a machine out of the cluster when the offset gets too large.

### Where clocks are relied on

**Ordering events by timestamp**: LWW in 2-1 uses timestamps to decide which write wins. If write B really happened after A, but the machine that wrote B has a slow clock, B's timestamp is smaller and B is quietly discarded. Clock error turns directly into data loss.

**A clock reading is really an interval**: the error cannot be removed, so the more honest approach is to have the clock return "the true time lies between the earliest and the latest". Google Spanner's TrueTime is such an API, and it uses GPS and atomic clocks to shrink the error; AWS's ClockBound offers an interface of the same form.

**Using clocks for global snapshots**: Spanner uses TrueTime intervals to assign timestamps to transactions, and before committing it waits out the error interval (commit wait), which makes the order of timestamps match the real order. The smaller the error, the shorter the wait, which is why it invests in atomic clocks.

### Process pauses

A process can stop between any two lines of code, for any length of time:

- Garbage collection (low-latency collectors cut pauses a lot, but not to zero)
- A virtual machine is paused or migrated to another physical machine
- A laptop lid is closed, or the process receives `SIGSTOP`
- Memory runs short and the operating system swaps pages to disk
- Synchronous disk I/O, or a network file system hangs

When the pause ends, the process runs the next line and **does not know it paused**. The most common mistake is:

```java
if (lease.isValid()) {        // valid at the time of the check
    // paused here for 40 seconds
    process(request);          // by now the lease has expired and someone else took over
}
```

There is no guarantee between the check and the action. Guaranteeing response times requires a real-time operating system, libraries, and language runtime working together, which is usually worth it only for systems such as aerospace and automotive. What an ordinary system can do is reduce pauses (tune GC, schedule expected GC for times when the process is not handling requests) and accept that pauses will happen, so that they cannot break correctness.

### The majority decides the truth

A node cannot be sure of its own state: it thinks it is the primary, or thinks it still holds a lock, but the other nodes may have already declared it dead. So decisions in a distributed system are **made by majority**: what the majority agrees on counts. Three nodes tolerate one failure, five tolerate two; any two majorities must overlap, so two contradictory decisions can never both be made.

A node that has been voted out (a zombie) does not know it. Cleanup job A at the start is one: it lost its lease while paused and, on waking up, wrote as usual. The solution is a **fencing token**:

- Every time a lease or lock is granted, attach a number that only increases (an etcd revision, a ZooKeeper zxid, or a Raft term can all serve as this number)
- Send this number with every write
- The side being written to (the database, the storage service) remembers the largest number it has seen and rejects anything smaller

The point is that **the check must happen at the resource**: a check by the holder itself is useless, because it can pause right after checking. When the resource does not support checking numbers (for example, an external HTTP API), the fallback is an idempotency key or a conditional write. For an implementation, see [Distributed Locks](/en/post/systemdesign/distributed-lock/).

### Byzantine faults

So far we have assumed that nodes may be slow or may crash, but do not lie. If a node may send wrong or malicious messages, that is a **Byzantine fault**, and to tolerate it most algorithms need more than two thirds of the nodes to be healthy. Systems inside a data center usually do not handle Byzantine faults, because all the nodes are your own. But you should still guard against weaker forms of "lying": use checksums to detect corrupted data, validate user input, and take the time from several NTP servers and discard outliers.

### System models

When designing and proving distributed algorithms, you must state clearly what is assumed:

| Aspect | Model | Assumption |
|---|---|---|
| Timing | Synchronous | Delay, pauses, and clock error all have upper bounds (unrealistic) |
| Timing | Partially synchronous | Bounded most of the time, occasionally exceeded (closest to reality) |
| Timing | Asynchronous | No reliance on time at all, not even timeouts |
| Nodes | Crash-stop | A node that crashes never comes back |
| Nodes | Crash-recovery | A node comes back; data on disk survives, data in memory does not |
| Nodes | Byzantine | A node may do anything, including lie |

Most practical algorithms use "partially synchronous plus crash-recovery". The properties of an algorithm come in two kinds: **safety** (nothing bad happens, for example the same token is never issued twice) and **liveness** (something good eventually happens, for example a request eventually gets a response). Safety must hold in all circumstances; liveness may have preconditions, such as "after the network recovers".

There is still a gap between the model and reality: data on disk can be corrupted, a node may forget what it promised after a restart, and firmware may have bugs. So besides proofs, you need testing: use a specification language such as TLA+ to check the protocol design, use fault injection (tools like Jepsen) to create network and clock faults on a real cluster, or, as FoundationDB does, run the whole cluster inside a single-threaded deterministic simulation that injects all kinds of faults and can reproduce them.

## Architecture

### How real systems face these problems

| Problem | Approach | Examples |
|---|---|---|
| Deciding a node has failed | Compute the likelihood of failure from the heartbeat distribution instead of a fixed timeout | Phi accrual failure detector in Cassandra and Akka |
| Clock error | Make the error part of the API | Spanner TrueTime, AWS ClockBound |
| Measuring elapsed time | Monotonic clock | Java `System.nanoTime()`, Linux `CLOCK_MONOTONIC` |
| Zombie nodes | A number that only increases, checked at the resource | etcd revision, ZooKeeper zxid, Raft term |
| Testing | Deterministic simulation, fault injection | FoundationDB simulation testing, Jepsen |

### What the logistics platform decided

| Problem | Decision |
|---|---|
| Zombie writes from the cleanup job | The etcd lease revision serves as the fencing token and is written to the `fencing` table in the driver shard; the release `UPDATE` includes `status = 'RESERVED'` and a token check |
| Deciding whether a reservation has expired | Always use the database's time (`now()`), never the clock of an application machine |
| Measuring timeouts and latency | Code scanning: using `System.currentTimeMillis()` to compute elapsed time is forbidden |
| Clock drift | Each machine monitors its offset from the NTP servers; alert above 100 milliseconds, remove from service above 1 second |
| Timeouts to the shard | Adjusted dynamically from the past five minutes of p99, with lower and upper bounds; no more hard-coded 5 seconds |
| Testing | Before each release, run one fault-injection round in the test environment: cut the network at random, freeze processes, set clocks forward |

Why not just run the cleanup job as a single copy: with a single copy, nobody cleans up when it pauses or crashes; two copies plus a lease trade fencing for availability. This is the most common pattern in distributed systems: **do not assume the other side has really stopped; make sure that even if it has not, it cannot write**.

## Review scenarios

### 1. Reservations never expire (logistics)

The cleanup job subtracts the reservation's creation time from `System.currentTimeMillis()` to decide whether more than 10 minutes have passed. One day, NTP on a machine moves the clock back by two minutes in one step. Some reservations created in the next two minutes are still not cleaned up the next day, and another program that measures API latency reports negative latency.

<details>
<summary>Suggested answer</summary>

A time-of-day clock can jump. After it is set back, "now" is earlier than the creation time, so the elapsed time is negative and never exceeds 10 minutes.

The fix: to measure elapsed time on the same machine, use the monotonic clock (`System.nanoTime()`). To judge "how old is this record" across machines, use one time source, for example let the database compare using its own `now()`, rather than subtracting a database-written time from the application machine's clock.

</details>

### 2. A return status quietly overwritten (scooter sharing)

Scooter status is stored in Cassandra, and conflicts use LWW. When a scooter is returned, the gateway writes "available"; a few milliseconds earlier, another gateway wrote a delayed update saying "riding". The result is that the scooter keeps showing "riding" and nobody can rent it. Investigation finds that the gateway that wrote "available" had a clock that was 5 seconds slow.

<details>
<summary>Suggested answer</summary>

LWW decides the winner by the writer's timestamp. The clock that was 5 seconds slow gave the truly later write a smaller timestamp, so it was treated as old data and dropped, with no error.

The fix: monitor the clock offset between machines. For data with an order, like scooter status, do not let the writer's clock decide the order; use a version number owned by a single place (for example, scooter status is updated only by the primary of the partition that owns the scooter, or use a conditional write `IF version = ?`). Or turn the status into events and order them by the sequence number the scooter unit sends.

</details>

### 3. A primary that can send but not receive (e-wallet)

On the machine hosting the wallet primary database, the network card has a problem: it can send packets but cannot receive heartbeats from the other nodes. It keeps thinking it is the primary, while the other nodes declare it failed and elect a new primary.

<details>
<summary>Suggested answer</summary>

Network failures are often asymmetric. The old primary receives no messages from anyone, but it also never receives a notice that "you are no longer the primary", so it keeps accepting writes. Now there are two primaries: split brain (2-1).

The fix: the primary must regularly confirm that it still has the support of a majority of nodes, and if it cannot reach a majority, it steps down on its own and stops accepting writes. Writes carry a term number, and the storage layer rejects writes from an old term. The failover tooling must also be able to fence off the old primary (cut its network or power).

</details>

### 4. The Double 11 false alarm (logistics)

The Dispatch Service has a hard-coded 5-second timeout for the driver shard. On the night of Double 11 (the November 11 online shopping festival), the shard's p99 latency rises to 4 seconds and occasionally exceeds 5 seconds. The Dispatch Service keeps declaring the shard failed, switches to the standby, and switches back again.

<details>
<summary>Suggested answer</summary>

A fixed timeout does not take the latency distribution under load into account. Longer latency under high load is normal. A timeout that is too short mistakes "slow" for "dead", and each switch brings a cold cache and extra load, which makes latency even longer.

The fix: adjust the timeout from the measured latency distribution (for example, a multiple of p99, with lower and upper bounds), or use a detector like phi accrual that judges from the heartbeat distribution. Declaring failure should require several consecutive failures, and switching should have a cooldown to avoid flapping back and forth.

</details>

### 5. Settlement paid twice (e-wallet)

The merchant settlement every morning before dawn is run by a process holding a distributed lock. The lock lasts 60 seconds, and the process renews it every 20 seconds. One day the process hits a long GC pause just before calling the bank transfer API. The lock expires, another process takes over and completes the settlement. The original process wakes up and also sends the transfer.

<details>
<summary>Suggested answer</summary>

The lock expired and the holder did not know. A fencing token cannot help here either, because the bank's API does not check your token.

The fix: make the external system block duplicates itself. Each settlement has a fixed batch ID (merchant, date), which is sent to the bank as the idempotency key of the transfer. In your own database, the settlement record has a unique constraint on (merchant, date), and only the first process to write it successfully may send the transfer. The lock is used only to reduce duplicated work (efficiency); correctness relies on the idempotency key and the unique constraint.

</details>

### 6. A bug that appears only when the network is cut (scooter sharing)

The sync protocol between scooter units and servers never failed in the test environment, but in production two servers occasionally both think they control the same scooter. The problem cannot be reproduced.

<details>
<summary>Suggested answer</summary>

This kind of bug appears only under a specific combination of timing and failure: the network drops exactly between two particular messages, or a process pauses at exactly the wrong moment. Ordinary tests almost never hit it.

The approach: first write down the safety property the protocol must guarantee (only one controller per scooter at a time) and check the protocol design with a tool such as TLA+. At the implementation level, do fault injection: in a test cluster, cut the network at random, freeze processes, and adjust clocks. If the system can be designed to be deterministic (time, randomness, and the network can all be simulated), the bugs found can be reproduced exactly.

</details>

## Design: time and settlement in the e-wallet

Conditions (fictional):

- Every morning, the previous day's merchant transactions are settled, and each merchant can be settled only once a day
- "Which day a transaction belongs to" needs a clear definition, so there is no dispute during reconciliation
- A transaction passes through several services: the payment API, accounting, and points, each deployed on different machines
- The settlement process must be highly available: if one machine fails, another must be able to take over
- The settlement result is sent to the bank, whose API supports idempotency keys

The question: whose clock decides the time of a transaction? How are transactions that cross midnight assigned? How does settlement run exactly once and stay highly available?

<details>
<summary>Suggested solution</summary>

**Transaction time: the system of record decides**

- Which day a transaction belongs to is decided by the time at which the accounting database commits it (the database's `now()`), not the clock of the payment API machine and not the time on the member's phone
- This definition goes into the reconciliation document; timestamps from other services are used only for debugging

**Transactions that cross midnight**

- A transaction that starts at 23:59:59 and commits at 00:00:01 belongs to the day it commits
- Settlement does not start exactly at 00:00 but waits until 00:10, leaving time for in-flight transactions to commit; it settles only transactions whose commit time is before 00:00, and late arrivals automatically fall into the next day

**Settlement runs exactly once**

- Both settlement processes may run, and a lease reduces duplicated work
- Correctness relies on the data: the settlement record has a unique constraint on (merchant, date), and only the process that writes the settlement record first may continue; the transfer is sent to the bank with the settlement ID as the idempotency key
- A process pause, a lease expiry, or another process taking over cannot cause a duplicate transfer

**Clock monitoring**

- All machines monitor clock offset and alert above a threshold; but the design does not depend on application machine clocks being correct

**When conditions change**

- If the accounting database is sharded (2-2): clocks on different shards also differ. Define "which day" using each shard's own commit time and settle per shard; or introduce clocks with an error interval, and let settlement wait out the error before cutting off
- If merchants in multiple time zones must be supported: always store UTC, derive "which day" from the merchant's time zone, and write the conversion rules into the reconciliation document

</details>

The conclusion of this post: a single node cannot trust its own judgment, so it relies on a majority. But how is "a majority agrees" itself achieved? Why can a lease's number only increase? When two clients ask for the same username at the same time, who goes first? Next: [Linearizability and Logical Clocks](/en/post/ddia/linearizability-logical-clocks/), which starts from a seemingly simple question: what does "the latest value" actually mean.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 9 (further reading; the community Chinese translation led by Vonng: [Chapter 9](https://ddia.vonng.com/ch9/))
- Linux kernel, [IP Sysctl (tcp_retries2)](https://docs.kernel.org/networking/ip-sysctl.html)
- Linux man-pages, [clock_gettime(2)](https://man7.org/linux/man-pages/man2/clock_gettime.2.html)
- Java SE 21, [`java.lang.System` (currentTimeMillis, nanoTime)](https://docs.oracle.com/en/java/javase/21/docs/api/java.base/java/lang/System.html)
- Apache Cassandra documentation: [Dynamo (Phi Accrual Failure Detector)](https://cassandra.apache.org/doc/latest/cassandra/architecture/dynamo.html), [cassandra.yaml (phi_convict_threshold)](https://cassandra.apache.org/doc/latest/cassandra/managing/configuration/cass_yaml_file.html)
- James C. Corbett et al., [Spanner: Google's Globally-Distributed Database](https://www.usenix.org/conference/osdi12/technical-sessions/presentation/corbett), OSDI 2012
- AWS, [ClockBound](https://github.com/aws/clock-bound)
- BIPM, [CGPM 2022 Resolution 4 (upper limit of UT1-UTC, before 2035)](https://www.bipm.org/en/cgpm-2022/resolution-4)
- FoundationDB, [Simulation and Testing](https://apple.github.io/foundationdb/testing.html)
- [Jepsen analyses](https://jepsen.io/analyses)
- Peter Bailis and Kyle Kingsbury, [The Network is Reliable](https://queue.acm.org/detail.cfm?id=2655736), ACM Queue, 2014
