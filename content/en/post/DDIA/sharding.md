---
title: "Sharding: Splitting Data by Range or Hash, Hot Spots, Rebalancing, Request Routing, and Secondary Indexes"
description: "DDIA series Part 2-2: starting from a November 11 shopping-festival night when sharding by merchant overloaded one shard, compares range and hash sharding, then covers a fixed number of shards, hot spots, rebalancing, request routing, local versus global secondary indexes, and multitenancy."
sourceHash: "6bc973285b98"
---

> **DDIA series** Part 2-2 | Previous: [Replication](/en/post/ddia/replication/) | Next: [Transactions and Isolation Levels](/en/post/ddia/transactions-isolation/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [2-1 Replication](/en/post/ddia/replication/). For choosing a shard key, the resharding procedure, and a Java routing implementation, see [Sharding](/en/post/systemdesign/sharding/) in the System Design series; for hands-on results with hash rings and virtual nodes, see [Consistent Hashing](/en/post/systemdesign/consistent-hashing/).

## In brief

In its third year, the logistics platform handles 800,000 parcels a day, and the scan event table has grown to billions of rows. The week of Double 11 (the November 11 online shopping festival) brings five times the usual volume. The largest machine size is already in use, so the platform team decides to split the database into four shards before Double 11. Each shard is still one primary plus a synchronous standby (2-1).

```diagram
title: The night of Double 11
row: MER Merchant | API Intake API | A Shard A
row: . | IDX Merchant idx | B Other shards
step: Shard by merchant
  Every merchant API query carries the merchant ID, so the platform team shards by merchant ID, and all of one merchant's data sits in one shard. On the night of Double 11, the largest e-commerce merchant alone accounts for 40% of the volume, and all of it lands on shard A.
MER => API: Double 11 load
API => A: Top merchant [danger]
note A: CPU maxed out [danger]
note B: Nearly idle
step: Switch to hashing by parcel ID
  One merchant per shard means the big merchant alone exceeds the capacity of one shard, and a dedicated machine would not be enough. Afterward the team switches to sharding by the hash of the parcel ID, which spreads writes evenly across the shards.
API => A: One quarter [ok]
API => B: Three quarters [ok]
step: Merchant queries become broadcasts
  The cost shows up on reads: "all of this merchant's parcels today" no longer hits one shard. It must ask every shard and wait for the slowest one to answer.
MER -> API: Today's parcels
API -> A: Query
API -> B: Query
note API: Wait for slowest shard [danger]
step: A global index sharded by merchant
  The team adds an index sharded by merchant ID that records which parcels each merchant has. It is updated asynchronously, so it lags by a few seconds. A merchant query first reads the index to get parcel IDs, then fetches the data from the shards that hold the parcels.
MER -> API: Today's parcels
API -> IDX: Lookup [ok]
A -> IDX: Async
```

This post in brief:

- **Sharding addresses write volume and data volume**: replication can only share the read load. Sharding is usually combined with replication, and each shard has its own replicas
- **The shard key decides everything**: range sharding keeps the sort order and supports range queries, but is prone to hot spots; hash sharding distributes evenly, but loses range queries
- **Never take the hash modulo the number of nodes**: first split the data into a fixed number of shards, and move whole shards when rebalancing
- **Sharding cannot always fix a hot spot**: a single hot key always lives on exactly one shard
- **Secondary indexes can be split two ways**: a local index is cheap to write and has to ask every shard on read; a global index reads from one place but writes across shards, and is usually updated asynchronously

## Key ideas

### Sharding and replication

Sharding splits data into many pieces and puts each piece on a different node, so that both write volume and data volume can scale horizontally. Different systems use different names: partition, region (HBase), tablet (Bigtable), vnode (Cassandra), shard (MongoDB, Elasticsearch). PostgreSQL partitioning (the daily split in 1-1) cuts one table into many pieces but does not place them on different machines, so it is not the same as sharding here.

Sharding is almost always combined with replication: each shard has a primary and a few replicas, and one node is the primary for some shards and a replica for others.

The cost of sharding: queries across shards must be broadcast, transactions across shards need distributed transactions (3-2), and both unique constraints and secondary indexes become more complicated. So first confirm that one machine really is not enough: a larger machine, read replicas, and moving analytics elsewhere (1-1) are all simpler than sharding.

### Sharding by key range

Sort the keys and cut them into contiguous ranges, one shard per range, like an encyclopedia split into volumes by letter.

- **Advantage**: a range query only asks a few shards, and the data within a shard is sorted
- **Hot spots**: when the key is an increasing value such as a timestamp, all new writes land on the last shard. A common fix is to put another field in front, for example (driver ID, time), so writes spread across drivers while a query for one driver's track is still a single range
- **Choosing boundaries**: specify them by hand, or let the system split and merge automatically by size. An HBase region splits in two once it exceeds 10 GB by default; a new empty table has only one shard, so you can split it in advance (pre-splitting) to keep all writes from crowding onto one machine at the start

Systems that use range sharding: HBase, Bigtable, CockroachDB, TiDB, MongoDB (optional).

### Sharding by hash

Compute a hash of the key first, then choose the shard from the hash value, and the distribution evens out. The hash function does not need to be cryptographic, but it must produce the same result in every process and on every run, which Java's `Object.hashCode()` does not guarantee; Cassandra uses Murmur3 by default.

**Do not take the hash modulo the number of nodes.** With `hash(key) % N`, going from N = 4 to N = 5 changes the location of almost every record. There are three common approaches:

| Approach | How it works | When a node is added | Examples |
|---|---|---|---|
| Fixed number of shards | Split into far more shards than nodes at the start (for example 256), and each node owns several | Move some whole shards to the new node; the mapping from key to shard does not change | Citus (32 shards by default), Elasticsearch, Couchbase |
| By hash range | Cut the range of hash values into shards, which can split automatically | Split a hot range and move half of it away | DynamoDB, YugabyteDB, MongoDB hashed sharding |
| Consistent hashing | Nodes and keys are both mapped onto a ring, and a key belongs to the first node clockwise from it | Move only the segment the new node takes over | Cassandra (16 tokens per node by default), ScyllaDB |

A fixed number of shards is the simplest, and the hard part is that you must decide the number at the start: too few, and the shards become too large to move later; too many, and the fixed overhead of each shard adds up. The number of primary shards in Elasticsearch can only be set when the index is created; to change it later you have to split or rebuild the index.

Sharding by hash loses range queries. The compromise is a **compound key**: the first field decides the shard (hashed), and the remaining fields are sorted within the shard. Cassandra's partition key plus clustering columns work this way: (scooter ID, date) decides the shard, and one scooter's records for one day are sorted by time within the shard (the design exercise in 1-1).

### Hot spots

Hashing spreads keys evenly, but if one key is especially hot, it still lives on a single shard: a celebrity's post, the big merchant on Double 11, one area when a concert lets out.

- **Hot reads**: add replicas and caches to spread the reads
- **Hot writes**: append a random suffix to the key (for example 00 to 99), so one key becomes 100 keys and the writes spread across shards; the cost is that a read must fetch all 100 keys and merge them, and you must remember which keys have been split
- **Load changes**: a hot spot is often hot for only a few hours. Some systems detect and move hot shards automatically. For example, DynamoDB allows at most 3,000 read units and 1,000 write units per second per partition, and its adaptive capacity moves hot items into different partitions

### Rebalancing

When nodes are added or removed, or some shards grow especially large, shards must be moved to other nodes. The goals are an even load after the move, normal service during the move, and moving only the data that has to move.

Whether to make the move fully automatic is a trade-off. Automation saves effort, but the move itself is expensive: it copies a lot of data and uses network and disk. If it is also tied to automatic failure detection, a node that is merely slow gets declared failed, the system starts moving its shards away, the move traffic slows the other nodes, and the problem can cascade. Many systems compute a move plan automatically and run it only after a human confirms it.

### Request routing

With shards moving around, how does a client know which node holds a given key right now? There are three approaches:

| Approach | How it works | Examples |
|---|---|---|
| Any node can accept | The client connects to any node, and a node that does not own the key forwards the request to the right one | Cassandra (nodes exchange shard information by gossip) |
| Routing tier | The client connects to a routing tier, which forwards the request | MongoDB `mongos` (shard information is stored on the config servers) |
| The client knows | The client gets the shard map and connects directly to the right node | Sharding libraries inside the application |

Either way, one place must hold the authoritative version of "which node owns which shard", and everyone must agree on it. Many systems hand this to a coordination service such as ZooKeeper or etcd; newer systems tend to build in a consensus algorithm, for example Kafka no longer needs ZooKeeper at all from 4.0. At the moment of a move, a request still in flight may reach the old node, which must be able to reject it and tell the client where to go.

### Secondary indexes

Once data is sharded by primary key, querying by another field (by merchant, by depot) gets hard. There are two approaches:

| | Local index | Global index |
|---|---|---|
| How it is split | Each shard indexes only its own data | The index itself is sharded by the indexed field |
| Writes | Touch only one shard | The data and the index may be on different shards, so the write crosses shards |
| Reads | Must ask every shard (scatter-gather) | Ask only the shard that holds the index entry |
| Consistency | In sync with the data | Usually updated asynchronously, so it lags |
| Examples | MongoDB, Cassandra, Elasticsearch | DynamoDB global secondary index, CockroachDB, TiDB |

A read on a local index waits for the slowest shard. Part 0 pointed out that if a request asks 100 nodes at once and each node has a 1% chance of being slow, the request has a 63% chance of being slow. The more shards, the more expensive the broadcast. A global index that must be updated in sync with the data needs a distributed transaction; when that is not needed, it is updated asynchronously. For example, a DynamoDB global secondary index is updated asynchronously, so a read may return stale data.

### Multitenancy

B2B systems often shard by tenant: each tenant's data is in one shard, or one large tenant gets a shard to itself. The benefits go beyond scaling:

- **Isolation**: one tenant's bulk import does not slow down the others; if one shard has a problem, only the tenants on it are affected
- **Management**: you can back up, restore, or delete a single tenant, and you can place some tenants' data in a specific region to meet regulations
- **Gradual change**: a schema change can roll out one tenant at a time

Going further is **cell-based architecture**: copy the whole service (application plus database) into several independent cells, each tenant belongs to one cell, and a thin routing layer in front sends each request to the right cell. When one cell has a problem, the blast radius is only the tenants of that cell.

Sharding by tenant assumes that **every tenant is smaller than one shard**. The incident at the start broke exactly this assumption.

## Architecture

### How real systems shard

| System | Sharding method | Routing | Secondary index |
|---|---|---|---|
| Cassandra / ScyllaDB | Consistent hashing, Murmur3; partition key hashed, clustering columns sorted | Any node can accept, gossip | Local |
| MongoDB | Range or hash, optional | `mongos` plus config servers | Local |
| DynamoDB | By hash range, automatic splitting | Server side | Local (LSI) and global (GSI, asynchronous) |
| Elasticsearch | Fixed number of primary shards | Any node can accept | Local |
| HBase / Bigtable | By range, automatic splitting | Client caches region locations | None built in |
| Citus | Hash of the distribution column, fixed number of shards | Coordinator node | Local |
| CockroachDB / TiDB | By range, automatic splitting, Raft replication | Any node can accept | Global, transactional updates |

### What the logistics platform decided

| Data | Decision | Why |
|---|---|---|
| Parcels and scan events | Hashed by parcel ID into 256 logical shards, currently on 4 database groups | Even writes; a parcel's state and its scans are in the same shard, so transactions stay within one shard |
| Merchant queries | A global index sharded by merchant ID, updated asynchronously from scan events | Merchant query volume is high and broadcasting is too expensive; the merchant API docs state that "a newly created parcel may take a few seconds to show up in queries" |
| Depot dispatch queue | A local index on each shard; a query asks all 4 shards | Dispatch needs fresh data and cannot lag; with only 4 groups, the cost of broadcasting is acceptable |
| Routing | The shard map is stored in the configuration service, and each API instance caches a copy; during a move the old shard answers "moved", and the API reloads the map | Query patterns are simple and almost all carry a parcel ID |
| Location history | Not sharded; keep the daily partitioning from 1-1 | Only 90 days are kept, and the volume has not grown beyond what one machine holds |

The depot list uses a local index and merchant queries use a global index. The deciding factors are two questions: can it tolerate lag, and how many shards must be asked?

Why not switch straight to distributed SQL: almost every query carries a parcel ID, there are almost no cross-shard transactions, and each shard is still the PostgreSQL the team knows. The cost is that the global index, the move procedure, and cross-shard queries all have to be built by hand; if cross-shard needs keep growing, evaluate Citus or distributed SQL then.

## Review scenarios

### 1. Location data sharded by time (logistics)

Someone proposes sharding location data by timestamp range, because "a query for a time window only touches one shard". After launch, only one shard is writing at any moment and the rest sit idle.

<details>
<summary>Suggested answer</summary>

Time is an increasing key, so every new write lands in the latest range, which means only one machine is working.

Fix: use (driver ID, time) as the key, decide the shard by driver ID, and sort by time within the shard. Writes spread across the shards, and a query for one driver's track in a time window is still a contiguous range. The cost is that "the positions of all drivers in a time window" must ask every shard, and that kind of query belongs in the analytics system.

</details>

### 2. A concert lets out (scooter sharing)

The nearby-scooters query is sharded by geographic cell. When a concert lets out, 30,000 people query the same cell at once, the CPU of that shard is maxed out, and queries for neighboring cells slow down with it.

<details>
<summary>Suggested answer</summary>

This is a read hot spot, and a predictable one. When a single key is hot, more shards do not help.

Fix: add caches or replicas for reads of the hot cell, and absorb repeated queries with a short-lived cache, since it does not matter if scooter positions are a few seconds late; split the cells smaller so one hot spot spreads over several cells. The time a big event lets out is known in advance, so you can move the hot cells to dedicated nodes and warm the cache beforehand.

</details>

### 3. Going from 4 to 5 machines (e-wallet)

Wallets are assigned to four databases by `hash(member ID) % 4`. When adding a fifth, the engineers estimate that almost every record has to move, and that writes must stop during the move.

<details>
<summary>Suggested answer</summary>

Taking the hash modulo the number of nodes changes the location of most keys whenever N changes: going from 4 to 5, only about one fifth of the keys stay where they are.

Fix: first split into a fixed number of logical shards (for example `hash(member ID) % 1024`), then keep a mapping table that records which machine holds each logical shard. When adding a machine, move only some of the logical shards, and move each as a whole; the mapping from key to logical shard never changes. For each move, copy first, catch up on the increments, then pause writes briefly and switch the mapping table, so the whole system does not need downtime.

</details>

### 4. A new parcel cannot be found (logistics)

A merchant calls the create-order API successfully, immediately queries "today's parcels" by merchant, and does not find the parcel just created. It shows up a few seconds later.

<details>
<summary>Suggested answer</summary>

Merchant queries go through the asynchronously updated global index, and the new parcel has not been written to the index yet. This is read-your-writes (2-1) in a sharded system.

Fix: return the parcel ID in the create-order response, and when looking up a single parcel, query its shard directly by ID without going through the index; have the merchant portal keep the just-created parcel on screen without waiting for the index; state the list-query delay clearly in the API docs. We do not recommend making the index update synchronous: that needs a cross-shard transaction, and every order creation would become slower.

</details>

### 5. One company's month-end settlement slows everyone down (e-wallet)

The wallet starts issuing employee benefit points for companies, and all companies share the same set of shards. One large company issues points to 100,000 employees at once at the end of each month, and during that time payments for all members slow down.

<details>
<summary>Suggested answer</summary>

All tenants share resources, so one tenant's peak affects everyone.

Fix: rate-limit the large tenant's batch jobs or schedule them in off-peak hours; put large tenants on dedicated shards or cells, and let small tenants share; have the routing layer record which cell each tenant belongs to. Cells also shrink the blast radius of failures. But remember: routing to the right cell does not mean you have permission to read that data, so every query must still carry a tenant condition.

</details>

### 6. Automatic rebalancing triggers a cascade (logistics)

The shard management tool is switched to fully automatic mode: a node that does not respond for 30 seconds is considered failed, and its shards are automatically moved to other nodes. One day a node responds slowly because its disk is slow, then three more nodes are declared failed one after another, and in the end the whole cluster is busy moving data.

<details>
<summary>Suggested answer</summary>

The slow node is declared failed and its shards start to move. The move itself copies a lot of data and saturates the disks and network of the other nodes, which also slow down, get declared failed, and trigger more moves.

Fix: separate failure detection from rebalancing. When a failure is detected, first fail over to an existing replica (2-1) and do not move data right away; have a human confirm the move plan before it runs, rate-limit it, and move only a few shards at a time.

</details>

## Design: multi-city sharding for scooter sharing

Conditions (fictional):

- Expanding from Taipei to Taichung and Kaohsiung, with one overseas city to be added within two years
- Scooter, ride, and depot operations data all belong to one city; scooters do not move between cities
- A member can ride in any city; the member's account, payment methods, and ride history must be queryable across cities
- Regulations in the overseas city require local residents' personal data to be stored locally
- A system failure in any one city must not affect the other cities

The question: what do you shard by? Should member data and ride data be stored together? How do you query "my rides"? How do you handle the overseas city?

<details>
<summary>Suggested solution</summary>

**A city is a cell**

- One cell per city: scooter state, rides, operations data, and nearby-scooter queries all stay inside the cell, so one city's failure does not affect the others
- Within a city, shard further by the hash of the scooter ID (if one cell's volume exceeds one database)
- A routing layer in front: it sends each request to the right cell based on the city where the scooter is

**Members are a global service**

- Member accounts and payment methods are sharded by the hash of the member ID and shared by all cities
- When a ride starts, the cell checks identity and payment method with the member service; if the member service has a brief outage, rides already in progress are not affected

**My rides: a global index**

- Rides are recorded in the city's cell; in addition, keep an index sharded by member ID (member to ride IDs and cities), updated asynchronously from ride events
- "My rides" queries the index first, then fetches details from each city; a ride that just ended may appear a few seconds late

**The overseas city**

- The overseas cell is deployed locally; local residents' member data is stored in the local member service shards, and routing is decided by the member's place of residence
- Cross-region queries (a Taiwan member riding overseas) pass only the necessary fields, and personal data does not leave the country

**When conditions change**

- If scooters can cross cities (for example, two adjacent cities): change the cell boundary to an operating area, and a ride that crosses areas belongs to the area where it started
- If the member count is small enough for one database: the member service does not need sharding, only replication

</details>

Once data is spread across many machines, the next problem is concurrency. On the night of Double 11, two support agents reassign the same parcel to different drivers at the same time. Both transactions succeed, yet the parcel appears on both drivers' lists. Part 3 turns to concurrency and starts from this incident. Next: [Transactions and Isolation Levels](/en/post/ddia/transactions-isolation/).

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 7 (further reading; community Chinese translation led by Vonng: [Chapter 7](https://ddia.vonng.com/ch7/))
- Apache Cassandra documentation: [cassandra.yaml (partitioner, num_tokens)](https://cassandra.apache.org/doc/latest/cassandra/managing/configuration/cass_yaml_file.html)
- Apache HBase, [Reference Guide (hbase.hregion.max.filesize)](https://hbase.apache.org/book.html)
- AWS documentation: [DynamoDB global secondary indexes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html), [Burst and adaptive capacity](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/burst-adaptive-capacity.html)
- AWS Well-Architected, [Reducing the Scope of Impact with Cell-Based Architecture](https://docs.aws.amazon.com/wellarchitected/latest/reducing-scope-of-impact-with-cell-based-architecture/reducing-scope-of-impact-with-cell-based-architecture.html)
- Elasticsearch, [Index settings (index.number_of_shards)](https://www.elastic.co/docs/reference/elasticsearch/index-settings/index-modules)
- MongoDB documentation: [Sharding](https://www.mongodb.com/docs/manual/sharding/), [Hashed Sharding](https://www.mongodb.com/docs/manual/core/hashed-sharding/)
- Citus documentation: [Concepts](https://docs.citusdata.com/en/stable/get_started/concepts.html), [Configuration (citus.shard_count)](https://docs.citusdata.com/en/stable/develop/api_guc.html)
- Apache Kafka, [Apache Kafka 4.0.0 Release Announcement](https://kafka.apache.org/blog/2025/03/18/apache-kafka-4.0.0-release-announcement/)
- PostgreSQL documentation: [Table Partitioning](https://www.postgresql.org/docs/current/ddl-partitioning.html)
- David Karger et al., [Consistent Hashing and Random Trees](https://dl.acm.org/doi/10.1145/258533.258660), STOC 1997
- John Lamping and Eric Veach, [A Fast, Minimal Memory, Consistent Hash Algorithm](https://arxiv.org/abs/1406.2294), 2014
