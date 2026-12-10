---
title: "DynamoDB and Caching: Partition Key Design, Capacity Modes, Indexes, Streams, DAX, ElastiCache, and Caching Strategies"
description: "AWS SAA series Part 5-2: starting from a hot partition in the vehicle position table, this post covers DynamoDB partition key design, capacity modes, GSIs and LSIs, Streams and global tables, plus DAX, ElastiCache, and caching strategies."
sourceHash: "79cb71041399"
---

> **AWS SAA series** Part 5-2 | Previous: [Relational Databases](/en/post/aws/relational-databases/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [5-1 Relational Databases](/en/post/aws/relational-databases/). For how partition keys split data and how hot spots arise, see [Sharding](/en/post/ddia/sharding/) in the DDIA series; for caching patterns and invalidation, see [Caching in Depth](/en/post/systemdesign/caching/) in the System Design series. This post covers only the AWS options.

## In brief

After 5-1, vehicle positions moved from the order database to DynamoDB, so Aurora handles only orders and billing.

```diagram
title: Every vehicle writes to the same partition key
actors: D Driver App | A Location API | T Location table | M Dispatch map
note T: Partition key is today's date
  The designer wanted one Query to return every vehicle's track for a given day, so the date became the partition key and "vehicle ID#time" the sort key. Capacity mode is on-demand, on the assumption that limits are no concern.
D -> A: Upload every 5 s
  On Double 11 (the November 11 online shopping festival), with the contracted fleet, there are 4,000 vehicles. At peak each uploads every 5 seconds, about 2 KB per record. That is 800 writes per second for the whole table, far below the initial limit of 4,000 writes per second for a new on-demand table.
A -> T: All to 2026-11-11 [danger]
note T: 1,000 WCU/s per partition [danger]
  But every write lands on one partition key, and a partition accepts at most 1,000 write units per second. 800 writes per second at 2 units each is 1,600.
T --> A: Throttled [danger]
A --> D: Upload failed [danger]
  The app retries on errors, which makes the writes even heavier.
M -> T: Query all vehicles
note M: Map is 20 min behind [danger]
  The dispatch map queries the same partition key every few seconds, so reads are throttled too. Dispatchers see vehicle positions that are 20 minutes old and have to phone drivers to ask where they are.
note T: Partition key is vehicle ID [ok]
  The fix: the partition key becomes the vehicle ID and the sort key becomes the time, so the writes of 4,000 vehicles spread across 4,000 partition keys. "All vehicle tracks for one day" is now queried from data exported to S3 (6-2).
```

- **DynamoDB's limit is the partition, not only the table**: spread the partition keys; on-demand does not save you from a hot partition
- **Decide the access patterns first, then design the keys**: DynamoDB has no joins, so queries rely on keys and indexes alone
- **On-demand is the default and recommended capacity mode**: use provisioned only when traffic is steady and you want to cut cost
- **A GSI can be added at any time and is eventually consistent only; an LSI can only be defined at table creation and can be strongly consistent**
- **Streams let data changes trigger Lambda, TTL deletes expired data for free, and global tables make multiple Regions writable**
- **Cache DynamoDB with DAX and cache everything else with ElastiCache**: for replication, automatic failover, and rich data structures choose Valkey or Redis OSS; for the simplest multithreaded cache choose Memcached

## Key ideas

### When to use DynamoDB

- **Fixed access patterns, and steady low latency at any scale**: look up one item or one range by key, for example shopping carts, sessions, device state, or game leaderboards
- **You do not want to manage servers or capacity**: it is serverless, encryption at rest is always on, and from a VPC you reach it through a gateway endpoint (2-1)
- **You need joins, ad hoc complex queries, or transactions across many tables**: use RDS or Aurora (5-1)

### Keys, partitions, and capacity units

- **Primary key**: a partition key alone, or a partition key plus a sort key. The sort key lets you run range queries over the items under one partition key
- **Item size limit is 400 KB**, attribute names included; put large files in S3 and store only the key in DynamoDB
- **Limits per partition**: 3,000 read units and 1,000 write units per second. Traffic concentrated on a few partition keys is a hot partition. Adaptive capacity automatically and at no charge shifts capacity to busy partitions and tries to split hot items apart, but the most reliable approach is still a partition key that is well distributed. **Burst capacity** retains up to 5 minutes of unused capacity to absorb short spikes
- **RCU**: one strongly consistent read per second of up to 4 KB, or two eventually consistent reads
- **WCU**: one write per second of up to 1 KB
- **Transactions**: both reads and writes cost double the units; at most 100 items and 4 MB, and only within a single Region

A worked example: 10 strongly consistent reads per second, 6 KB per item. 6 KB rounds up to 8 KB, so each read takes 2 RCU, 20 RCU in total; with eventually consistent reads it is only 10 RCU.

**Query and Scan**: Query uses the key to find data; Scan reads the whole table. A filter expression is applied after the read, so it consumes the same capacity as no filter.

### Capacity modes

| | On-demand | Provisioned |
|---|---|---|
| Positioning | Default and recommended | When traffic is predictable |
| Billing | Per request | Per provisioned capacity unit; can be combined with auto scaling and reserved capacity |
| Scaling | Instantly accommodates double the previous peak; going beyond double within 30 minutes can be throttled. A new table starts at 4,000 writes and 12,000 reads per second | Auto scaling adjusts to utilization and cannot keep up with sudden spikes |
| Preventing runaway cost | You can set a maximum throughput per table and per GSI | The provisioned value is the cap |

For tables where storage cost dominates (for example, rarely read historical data), you can switch to the **Standard-IA table class**.

### Indexes

| | GSI | LSI |
|---|---|---|
| Partition key | Can differ from the table's | Same as the table's; only the sort key changes |
| When it can be created | Any time; the table stays available during creation | Only at table creation |
| Consistency | Eventually consistent only | Can be strongly consistent |
| Capacity | Independent of the table; if a GSI's write capacity is insufficient, writes to the table are throttled too | Shared with the table |
| Count (default quota) | 20 | 5 |
| Other limits | | At most 10 GB of data per partition key value |

### Streams, TTL, global tables, and backups

- **Streams**: records every item insert, update, and delete and keeps them for 24 hours; each record appears exactly once, and changes to the same item are in order. A common use is triggering Lambda for notifications, aggregation, or syncing to other systems
- **TTL**: set an attribute on the item holding its expiration time; expired items are deleted automatically within a few days, without consuming write capacity. The deletion also appears in Streams, marked as a service deletion
- **Global tables**: multiple Regions can read and write. The default multi-Region eventual consistency (MREC) is last-writer-wins; multi-Region strong consistency (MRSC) deploys in exactly three Regions and does not support LSIs, TTL, or transactions
- **PITR**: retains 1 to 35 days and can restore to any second within that window; a restore always creates a new table
- **Export to S3**: PITR must be on first; it consumes no read capacity, and afterwards you query the export with Athena (6-2)
- **Fine-grained access control**: an IAM policy uses the `dynamodb:LeadingKeys` condition so that each user can access only the items whose partition key equals their own ID

### DAX

An in-memory cache cluster built for DynamoDB, deployed in your VPC:

- Cuts the latency of eventually consistent reads by an order of magnitude, from milliseconds to microseconds
- The **item cache** stores the results of GetItem and BatchGetItem (default TTL 5 minutes); the **query cache** stores the results of Query and Scan
- Strongly consistent reads are passed straight to DynamoDB and bypass the cache
- Writes are write-through: DynamoDB is written first, then DAX is updated
- Use the DAX client in place of the DynamoDB client, and the application's queries need no rewriting

### ElastiCache

Supports three engines: Valkey, Redis OSS, and Memcached. **Serverless** needs no capacity planning and can be created in under a minute; **node-based** clusters make you choose the node type and count, in exchange for finer control.

| | Memcached | Valkey/Redis OSS |
|---|---|---|
| Data types | Simple strings | Complex: hash, list, set, sorted set, geospatial |
| Multithreaded | Yes | No |
| Replication and automatic failover | None | Yes; with Multi-AZ, the replica with the least lag is promoted to primary |
| Backup and restore | Serverless only | Yes |
| Pub/Sub, sorted set | None | Yes |
| Good for | The simplest cache, where data loss is acceptable | Sessions, leaderboards, counters, and caches that need high availability |

Node-based Valkey/Redis OSS clusters:

- **Cluster mode disabled**: one shard, up to 5 replicas
- **Cluster mode enabled**: data is spread across up to 500 shards, each with 1 to 5 replicas, and automatic failover is always on
- **Global Datastore**: a cross-Region read-only replica cluster, for low-latency reads and disaster recovery (node-based only)
- **Security**: encryption in transit, an AUTH token (node-based) or RBAC (serverless supports RBAC only)

**MemoryDB** is a separate service: compatible with Valkey and Redis OSS, but it keeps data durable with a multi-AZ transaction log, so it can serve as a primary database and not only as a cache.

### Caching strategies

| Strategy | How it works | Pros | Cons |
|---|---|---|---|
| Lazy loading (cache-aside) | On a read, check the cache first; if the item is missing, query the database and write it to the cache | Caches only data that is read; the application still works if the cache fails | The first read is slower; data can be stale |
| Write-through | Update the cache whenever the database is written | Cached data is never stale | Most written data is never read, which wastes memory; a new node starts empty |
| Adding a TTL | Every cache entry gets an expiration time | Combines the benefits of both and bounds staleness | Stale data can still be read before expiry |

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Millisecond latency at any scale, key-value, serverless | DynamoDB |
| Some partitions are throttled while the table's total capacity is sufficient | Hot partition: switch to a well-distributed partition key |
| A new application with unpredictable traffic | DynamoDB on-demand |
| Steady traffic, lowest cost | Provisioned with auto scaling, or reserved capacity |
| An existing table must be queried by another attribute | GSI |
| Same partition key, a different sort order, and strong consistency | LSI (can only be added at table creation) |
| DynamoDB reads need microsecond latency with minimal code changes | DAX |
| Trigger processing when data changes | DynamoDB Streams plus Lambda |
| Delete expired data automatically without consuming capacity | TTL |
| Low-latency writes in several Regions | Global tables |
| Reduce the load of repeated RDS queries | ElastiCache, lazy loading plus TTL |
| Sessions must be highly available and survive a node failure | ElastiCache Valkey/Redis OSS, Multi-AZ automatic failover |
| A simple, multithreaded cache where loss is acceptable | ElastiCache Memcached |
| An in-memory database with durability as a primary database | MemoryDB |
| Leaderboard | Valkey/Redis OSS sorted set |
| Mobile app users may access only their own data | Cognito plus the IAM `dynamodb:LeadingKeys` condition |

Common traps:

- **Believing on-demand has no limit**: partition limits still apply, and traffic above double the previous peak can also be throttled
- **Using a low-cardinality attribute as the partition key**: attributes with few values, such as status, date, or country, cause hot partitions
- **Trying to add an LSI to an existing table**: you cannot; you can only add a GSI
- **Believing a GSI can do strongly consistent reads**: it is eventually consistent only
- **Using Scan with a filter to save capacity**: filtering happens after the read, so the capacity is consumed anyway
- **Caching DynamoDB with ElastiCache and writing the cache logic yourself**: when the question asks for minimal code changes, choose DAX
- **Using Memcached for sessions that must not be lost**: it has no replication or automatic failover

## Architecture

| Decision | Why | Cost |
|---|---|---|
| The location table's partition key becomes the vehicle ID, with time as the sort key | Writes spread across every vehicle | "All vehicles for one day" can no longer be fetched with a single Query |
| "All vehicle tracks for one day" is exported to S3 daily and queried with Athena (6-2) | The export consumes no read capacity and does not compete with online writes for a partition | PITR must be on; the data is not real time |
| The latest position is kept in a separate small table, one item per vehicle, overwritten on each upload; the dispatch map reads this table | The map needs only the latest point of each vehicle | Each upload writes two tables |
| Stay on on-demand and set a maximum throughput | Double 11 traffic is several times normal, so no forecasting is needed; the cap keeps a code bug from running up the bill | Requests beyond the cap are throttled |
| Location items get a 90-day TTL | Deletion consumes no write capacity | Deletion can lag by a few days, so queries must skip expired items themselves |
| Streams trigger Lambda: when a vehicle comes within 1 km of the delivery address, push "the driver is almost there" | No logic needs to be added to the location API | The Lambda must tolerate retries, and the push must be deduplicated |
| PITR on, 35-day retention | Accidental deletes can be restored; the export needs it too | PITR charges |
| The parcel tracking API response goes into ElastiCache Serverless (Valkey), lazy loading with a 15-second TTL; when an order's status changes, delete that cache entry | The tracking response combines orders from Aurora with positions from DynamoDB; serverless avoids planning nodes for Double 11 | Positions can be up to 15 seconds late |
| No DAX | What needs caching is the combined response, not a single DynamoDB item | None |
| No global tables | Tokyo only; cross-Region is left to 7-2 | None |
| No MemoryDB | A lost cache can be rebuilt from the databases, so durability is not needed | None |

## Practice questions

### 1. The throttled table (Domain 3)

A ticketing system's DynamoDB table uses `status` as the partition key, which has only three values: `OPEN`, `IN_PROGRESS`, and `CLOSED`. The table's total capacity utilization is only 30%, but writes are frequently throttled. What should you do?

- A. Use a high-cardinality attribute (for example, the ticket number) as the partition key, and query by status with a GSI
- B. Change the capacity mode to on-demand
- C. Add DAX
- D. Increase the table's provisioned capacity

<details>
<summary>Answer and explanation</summary>

**Answer: A**

With only three partition key values, writes concentrate on a few partitions and hit the per-partition limit. Only a high-cardinality partition key spreads them.

- B: The partition limit still applies
- C: DAX caches reads and does nothing for writes
- D: Total capacity is already enough; the problem is uneven distribution

</details>

### 2. Unpredictable traffic (Domain 4)

A startup is launching the backend for a mobile game. The player count could explode overnight, or nobody might play. The data is simple key-value, and the team does not want to manage capacity. What should you do?

- A. DynamoDB in on-demand mode
- B. DynamoDB in provisioned mode, with the estimated peak capacity
- C. RDS for MySQL with read replicas
- D. ElastiCache Memcached as the primary database

<details>
<summary>Answer and explanation</summary>

**Answer: A**

On-demand bills per request and handles traffic changes automatically, with no capacity planning.

- B: You pay for peak capacity even when nobody is playing
- C: You must manage instances, and scaling writes is hard
- D: Memcached has no persistence or replication, so it cannot be a primary database

</details>

### 3. A new way to query (Domain 3)

A live DynamoDB table has `orderId` as its partition key. You now need to query all orders for a given customer by `customerId`, and the table cannot go down. What should you do?

- A. Add an LSI with `customerId` as the sort key
- B. Use Scan with a filter expression each time to find that customer's orders
- C. Rebuild the table with `customerId` as the partition key
- D. Add a GSI with `customerId` as the partition key

<details>
<summary>Answer and explanation</summary>

**Answer: D**

A GSI can have a different partition key, can be added at any time, and the table stays available while it is built.

- A: An LSI can only be defined at table creation, and it has the same partition key as the table
- B: It reads the whole table every time, which is slow and consumes capacity
- C: Feasible, but it means moving data and changing code, which is more work than a GSI

</details>

### 4. Microsecond reads (Domain 3)

An e-commerce site keeps its product data in DynamoDB. Read volume is high, and response time must drop from milliseconds to microseconds. The development team wants the fewest changes and can accept eventually consistent reads. What should you do?

- A. Add ElastiCache and implement lazy loading in the application
- B. Add DynamoDB Accelerator (DAX) and have the application use the DAX client
- C. Switch to provisioned mode and raise the read capacity
- D. Switch to strongly consistent reads

<details>
<summary>Answer and explanation</summary>

**Answer: B**

DAX is a cache built for DynamoDB. It cuts the latency of eventually consistent reads to microseconds, and the application only has to swap the client.

- A: Feasible, but you write the cache logic and invalidation yourself, which means more changes
- C: More capacity does not make a single read faster
- D: Strongly consistent reads are not faster, and DAX does not cache them

</details>

### 5. Reducing repeated database queries (Domain 3)

A news site uses RDS for PostgreSQL. The home page issues thousands of identical queries per second, and the data changes only every few minutes. The company wants to reduce the database load and can accept the home page being tens of seconds out of date. What should you do?

- A. Put RDS Proxy in front of the database
- B. Add DAX
- C. Make the database Multi-AZ
- D. Add ElastiCache with lazy loading and a 60-second TTL

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Repeated queries are answered from the cache; the TTL limits staleness to 60 seconds, which meets the requirement.

- A: RDS Proxy manages connections and does not reduce the number of queries
- B: DAX supports only DynamoDB
- C: The Multi-AZ standby cannot serve reads, so it does not reduce the load

</details>

### 6. Highly available sessions (Domain 2)

A website stores user sessions in a cache shared by several web servers. The company requires that sessions survive a cache node failure and that service recover automatically. What should you use?

- A. ElastiCache Memcached with multiple nodes
- B. DAX
- C. ElastiCache for Valkey with replicas and Multi-AZ automatic failover
- D. Each web server keeps sessions in its local memory

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Valkey (or Redis OSS) supports replication, and when the primary fails a replica is promoted to primary automatically.

- A: Memcached has no replication, so a node failure loses the data on that node
- B: DAX is a read cache for DynamoDB, not a session store
- D: Servers cannot share sessions, and when a server is terminated its sessions are gone

</details>

### 7. Writes in multiple Regions (Domain 2)

A global collaboration tool needs low-latency reads and writes in Tokyo, Frankfurt, and N. Virginia. If any one Region fails, the others must keep working. The data is key-value. What should you use?

- A. ElastiCache Global Datastore
- B. Aurora Global Database
- C. DynamoDB global tables
- D. One DynamoDB table per Region, synchronized with Lambda

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Global tables make every Region readable and writable, and AWS handles replication and conflict resolution.

- A: The secondary clusters are read-only, and it is a cache, not a primary database
- B: Only the primary Region accepts writes; writes in other Regions are forwarded back to it
- D: You handle synchronization, conflicts, and failures yourself, a heavy operational burden

</details>

### 8. Expiring data and change notifications (Domain 3, choose two)

An IoT platform stores device readings in DynamoDB. Readings need to be kept for only 30 days, and whenever a reading exceeds a threshold, maintenance staff must be notified immediately. The company does not want to pay write capacity for deleting data and does not want to poll the whole table. Which two things should you do? (Choose two.)

- A. Add DAX
- B. Turn on DynamoDB Streams, and have Lambda check new readings and send notifications
- C. Scan daily for items older than 30 days and delete them
- D. Set a TTL attribute on the items to 30 days from now
- E. Have Lambda Scan the whole table every minute to find readings over the threshold

<details>
<summary>Answer and explanation</summary>

**Answer: B, D**

TTL deletes expired items automatically without consuming write capacity; Streams hands every new write to Lambda, so no polling is needed.

- A: A cache has nothing to do with deletion or notification
- C: Both the Scan and the deletes consume capacity
- E: Polling the whole table is slow and expensive

</details>

That settles where the data lives. But services still have plenty to tell each other: after a proof of delivery, the order must be updated, the recipient notified, and the report written, and the decision in 3-2 to switch to SQS has not been discussed in detail yet. Next post: [Messaging and Streaming](/en/post/aws/messaging-streaming/).

## References

- Amazon DynamoDB Developer Guide: [Constraints](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html), [Service quotas](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html), [Capacity modes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/capacity-mode.html), [On-demand capacity mode](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html), [Provisioned capacity mode](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/provisioned-capacity-mode.html), [Partition key design](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/bp-partition-key-design.html), [Burst and adaptive capacity](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/burst-adaptive-capacity.html), [Global secondary indexes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html), [Local secondary indexes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/LSI.html), [Scan](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Scan.html), [Transactions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html), [DynamoDB Streams](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html), [Time to Live](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html), [Global tables](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GlobalTables.html), [Point-in-time recovery](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/PointInTimeRecovery.html), [Export to S3](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/S3DataExport.HowItWorks.html), [Table classes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.TableClasses.html), [DAX](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DAX.html), [DAX concepts](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DAX.concepts.html)
- Amazon ElastiCache User Guide: [What is Amazon ElastiCache?](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/WhatIs.html), [Choosing an engine](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/SelectEngine.html), [Caching strategies](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Strategies.html), [Multi-AZ](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html), [Replication](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Replication.Redis-RedisCluster.html), [Global Datastore](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Redis-Global-Datastore.html), [AUTH](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/auth.html), [RBAC](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/Clusters.RBAC.html)
- Amazon MemoryDB Developer Guide, [What is MemoryDB?](https://docs.aws.amazon.com/memorydb/latest/devguide/what-is-memorydb.html)
- DDIA series: [Sharding](/en/post/ddia/sharding/); System Design series: [Caching in Depth](/en/post/systemdesign/caching/)
