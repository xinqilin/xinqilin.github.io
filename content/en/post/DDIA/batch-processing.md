---
title: "Batch Processing: Immutable Input, Shuffle and Join, from MapReduce to Dataflow Engines, and How to Publish Output Safely"
description: "DDIA series Part 5-1: a billing batch that queried production row by row and duplicated line items after a rerun, then immutable input, object storage, MapReduce and dataflow engines, shuffle and join, data skew, and safe publishing of output."
sourceHash: "752bd3666cd6"
---

> **DDIA series** Part 5-1 | Previous: [Consensus](/en/post/ddia/consensus/) | Next: [Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [1-1 Storage and Retrieval](/en/post/ddia/storage-retrieval/) (columnar storage and object storage) and [2-2 Sharding](/en/post/ddia/sharding/) (hot spots). For Spring Batch chunk processing, restartability, and idempotency in practice, see [Batch and Stream](/en/post/systemdesign/batch-vs-stream/) in the System Design series.

## In brief

At the end of year three, the logistics platform started billing merchants monthly for shipping fees. The billing batch is a Java program. At 1 a.m. on the first of each month it reads the parcels delivered last month, computes the fee for each one, and writes the result to the `invoices` table, which the merchant portal reads directly. In year one it ran in twenty minutes. Now there are 24,000,000 parcels a month.

```diagram
title: The billing batch at the start of the month
actors: J Billing batch | DB Production DB | T Invoices table | M Merchant portal
J -> DB: Look up each rate
  The batch reads the 24,000,000 parcels delivered last month and queries the production database once per parcel for the merchant's rate and discount.
note DB: Connection pool exhausted [danger]
  The overnight dispatch and hub scans are still running. The batch holds a large share of the connections, and Driver App requests start to time out.
J -> T: Write each invoice row [danger]
  Each computed amount is written to the invoices table one row at a time. In the third hour the batch aborts on a database timeout. After the restart it recomputes from the beginning, and the line items already written are written again.
M -> T: Reads partial data [danger]
  Meanwhile merchants can already log in to the portal: some invoices are only half computed, and some line items are duplicated. Worse, finance changed a rate while the batch was running, so the amounts before and after the change used different rate versions, and nobody can say which row used which version.
note J: Snapshot in, new version out [ok]
  The fix: export the rate table as a snapshot at the start of the month and use it, together with the delivery events, as the batch's input. Write the result as a new version, switch to it in one step after validation, and keep the old version.
```

This post in brief:

- **A batch job's input is bounded and does not change, and its output is derived data**: so it can be rerun. If the program is wrong, fix it and run it again. This is fault tolerance against human error.
- **Move the data next to the computation**: all the data to be joined becomes input to the batch. It is redistributed by key (shuffle) and merged locally, instead of querying the online system row by row.
- **MapReduce writes the result of every step to files; a dataflow engine treats the whole pipeline as a graph**: Spark and Flink keep intermediate results in memory where possible, and recompute or restore from a checkpoint on failure.
- **Retry per task**: retries are safe only when a task's output depends only on its input and has no external side effects.
- **Do not write output directly into online systems**: build the complete new version, validate it, switch in one step, and keep the old version so you can switch back if it is wrong.

## Key ideas

### Where batch processing fits

| | Online service | Batch processing | Stream processing (5-2) |
|---|---|---|---|
| Input | Individual requests | A bounded dataset | Unbounded, continuously arriving events |
| Optimizes for | Latency of each request | Overall throughput | Somewhere in between |
| Time to result | Milliseconds | Minutes to hours | Seconds |

Batch processing has two properties, and every design decision starts from them:

1. **The input does not change**: it reads data as of some point in time, or immutable files.
2. **The output is derived data**: it can be thrown away and recomputed from the input.

So a batch job can be rerun. This gives a very practical kind of fault tolerance: **tolerance of human error**. If the program logic was wrong, as long as the input is still there, you fix it and rerun to get the correct result. Data in an online system that a buggy program has corrupted often cannot be restored. The design principle is to keep irreversible actions to a minimum.

### Starting with one machine

Say you analyze a log on one machine: read it in, extract fields, group, count. There are two ways to group:

- **A hash table in memory**: one counter per key. This is fastest when all the distinct keys (the working set) fit in memory.
- **Sorting**: sort by key first, so equal keys sit together, and then a sequential scan can count them. When the data does not fit, GNU `sort` writes sorted chunks to temporary files and merges them at the end, and it can use multiple cores in parallel.

Sorting can handle data far larger than memory because it reads and writes the disk sequentially, for the same reason as the LSM-tree in 1-1. Distributed batch processing takes these two approaches and scales them out to many machines.

Unix tools have one more habit worth taking away: each step reads input and writes output, and **does not modify its input**. So any step can be rerun on its own, taken apart, or replaced.

### Where the data lives

**A distributed file system** (HDFS): files are split into blocks (128 MB by default in HDFS), and each block is stored on several machines:

- Three replicas: 200% extra space.
- Erasure coding: split the data into blocks and compute parity blocks. A typical configuration needs no more than 50% extra space. The cost is extra computation on writes, and repairing one lost block means reading several others.

The traditional approach is to schedule computation on the machines that hold the data, which reduces network transfer (data locality).

**Object storage** (services like S3) is the more common choice today. A compute cluster is started only when needed, and storage and compute are billed separately. It differs from a file system in a few important ways:

- An object cannot be modified after it is written, only overwritten as a whole.
- There are no real directories. A "directory" is just a key prefix.
- There is no atomic rename: renaming means copying the object and then deleting the original.

The last point has a big impact. The Hadoop-era commit pattern of "write to a temporary directory, then rename when done" is not atomic on object storage. That is why **table formats** such as Iceberg and Delta Lake appeared: a piece of metadata records which files the table currently consists of, and a commit atomically swaps the metadata (1-1). A reader sees either the version before the commit or the version after it, and can also read earlier snapshots (time travel).

### Job orchestration

| Role | Responsible for | Examples |
|---|---|---|
| Resource manager | Allocating CPU and memory to tasks, monitoring machines | YARN, Kubernetes |
| Scheduler | Deciding which task runs first and on which machine | Each engine's own scheduler |
| Workflow scheduler | Dependencies between jobs: one job's output is the next job's input | Airflow, Dagster, Prefect |

A workflow scheduler arranges jobs into a directed acyclic graph (DAG), and each node can have its own retry settings.

**Failures are handled per task**: a job is split into many tasks, and when one task fails or its machine is reclaimed, only that task is rerun. Cloud spot instances are cheap but can be reclaimed at any time (AWS gives only two minutes' notice), so a batch system must expect tasks to be interrupted often. This works on one condition: a task writes its output to its own temporary location first and commits it only on success. The partial output of an interrupted task is simply discarded.

### MapReduce

The first widely used distributed batch model. Its steps are fixed:

1. **Read**: split the input into records.
2. **map**: extract a key and a value from each record.
3. **shuffle**: redistribute and sort by key. Each map task splits its output into N parts by the hash of the key, and the i-th reduce task fetches the i-th part from every map task and merges and sorts them. Shuffle does not mean "randomize". It means getting all the data for the same key to the same place.
4. **reduce**: process all the values for the same key.

Both map and reduce are functions that look only at their input and have no side effects, so on failure the work simply moves to another machine and reruns. The cost is that every job writes its output to the distributed file system, so a multi-step pipeline writes intermediate files many times, which is slow.

### Dataflow engines

Spark and Flink see the whole pipeline as a graph of operators:

- There is no need to force everything into map and reduce, and sorting happens only when needed.
- Adjacent operators can be chained and run in the same task.
- Intermediate results stay in memory or on local disk, not in the distributed file system.

Since intermediate results are not persisted, recovery from failures needs other methods. Spark remembers how each dataset was computed from the input (lineage), and when a partition is lost it recomputes just that part. Flink periodically takes a consistent snapshot of the state of all operators (a checkpoint) and recovers from the snapshot.

Recomputation has a precondition: **the computation is deterministic**. The same input gives the same output every time. If the code uses random numbers, the current time, or the iteration order of a hash table, the recomputed part will disagree with the original, and downstream consumers will see contradictory results (review scenario 6).

### Join and grouping

The most common join in batch processing combines a large number of events (the fact table) with a small amount of entity data (the dimension table), for example delivery events with merchants' rates.

| Approach | How it works | When to use it |
|---|---|---|
| Per-row remote lookup | Each event queries the online database once | Do not use it: slow, overloads the online system, and the data it reads may be changing |
| sort-merge join | Both sides are shuffled and sorted by the join key, so the data for one key lands in one task, and is merged sequentially | Both sides are large |
| broadcast hash join | The whole small side is sent to every task and kept in an in-memory hash table | One side is small enough (Spark uses it automatically below 10 MB by default) |
| Partition-aligned join | Both sides are already split by the same key into the same number of partitions, and corresponding partitions are joined directly | The upstream is already partitioned by key |

The key is to **treat a snapshot of the dimension table as one of the batch's inputs**, instead of querying a live database during the batch. This solves two problems at once: the online system is left alone, and the result is reproducible, because a rerun uses the same snapshot.

GROUP BY uses the same mechanism: shuffle by the grouping key so that each group lands in one task.

**Data skew**: when one key has a lot more data (for example, the largest online retailer), the task that handles it runs the longest, and the whole job waits for it. What to do:

- Split the hot key into several parts (by adding a random suffix), aggregate locally first, and then merge (the hot spot handling in 2-2).
- Use a broadcast join for the small side, which needs no shuffle at all.
- Spark's adaptive query execution (AQE), enabled by default, splits skewed sort-merge join partitions at runtime.

### Query languages and DataFrames

These days people rarely write map and reduce directly:

- **SQL** (Hive, Trino, Spark SQL, Flink SQL): lets the optimizer choose the join order and algorithm.
- **DataFrame** (Spark, pandas): Spark's DataFrame builds a query plan and optimizes it before executing; pandas executes every step immediately.

Batch engines and cloud data warehouses are growing more alike: warehouses can run Python, and batch engines can run SQL and read the table formats that warehouses use.

### Uses and output

- **ETL**: extract from various sources, transform, and load into a warehouse.
- **Analytics**: pre-aggregated reports, or ad hoc queries on a table format.
- **Machine learning**: feature engineering, preparing training data, and batch inference (computing recommendations for all users every night). Graph algorithms also often run as iterated batch jobs.
- **Serving online services**: search indexes, and key-value data that online services read.

When you hand results to an online service:

- **Do not write to the online database row by row from the batch**: the write volume can overwhelm it, retried tasks write duplicates, and a failed job leaves half a result behind.
- **Build the complete new version, then switch in one step**: a new index, a new data file, a new set of data. Point readers at it only after it is complete and validated (an Elasticsearch alias, a bulk import into a key-value store, a version pointer in a database).
- **Keep the old version for a while**: if something is wrong, switch back.
- **Store output separately by date or version**: a rerun replaces a whole unit and never mixes with the old data.

## Architecture

### Real systems

| Layer | System | Details worth knowing |
|---|---|---|
| Storage | HDFS | Blocks of 128 MB by default; three replicas or erasure coding |
| Storage | Object storage such as S3 | Objects cannot be modified; rename is copy then delete |
| Table format | Iceberg, Delta Lake | A commit atomically swaps the metadata; a snapshot can be read |
| Compute | MapReduce | The result of every step is written to files |
| Compute | Spark | Lineage recomputes lost partitions; AQE handles skew; small tables are broadcast automatically |
| Compute | Flink | Checkpoints of operator state; the same engine also does streaming (5-2) |
| Orchestration | Airflow, Dagster, Prefect | DAGs, dependencies, and retries |
| Resources | YARN, Kubernetes | Allocating resources and scheduling tasks |

### What the logistics platform decided

| Question | Decision |
|---|---|
| Input to billing | Delivery events were already exported to Parquet every day (the archive in 1-3). The rate table and merchant data are exported as a snapshot at 00:00 on the first of each month, into the same object storage |
| Computation | Managed Spark: delivery events are joined with the rate snapshot by merchant. The rate table is small, so it automatically uses a broadcast join. The largest online retailer has hundreds of times the average event volume, and AQE handles the skew in grouping |
| Output | Written as a new version (one `run_id` per execution), never overwriting the old one |
| Validation | Compare each merchant's amount with last month, and list those that changed by more than 30% for finance to confirm |
| Publish | After validation, the invoices are imported into the database along with the `run_id`, and in one transaction `current_invoice_run` is changed to the new `run_id`. The merchant portal always reads by this pointer |
| Rerun | When a rate is wrong, fix the snapshot and rerun to produce a new version. Old versions are kept for 6 months |
| Orchestration | A workflow scheduler: export, compute, validate, finance confirmation, publish. Each step can be retried on its own |
| No longer done | Querying the production database from the batch; the batch directly modifying online tables |

The core of these decisions is that an invoice changes from "a table that gets rewritten" into "one version computed from one specific input". Which rate version a given amount used can be found from the snapshot that its `run_id` points to.

## Review scenarios

### 1. One task ran for three hours (logistics)

After the move to Spark, 199 of the billing job's 200 tasks finish within five minutes, and the last one runs for three hours.

<details>
<summary>Suggested answer</summary>

Data skew. When grouping by merchant, all the data for one merchant goes to the same task, and the largest online retailer accounts for 30% of all parcels, so that task handles hundreds of times more data than the others.

Fix: make sure AQE is enabled so it can split the skewed partition. The grouped aggregation can also run in two stages: first sum by (merchant, random suffix), then merge by merchant. Or group by (merchant, date) and total at the end. Also check whether the join's other side is small enough to become a broadcast join and skip the shuffle entirely.

</details>

### 2. Writing results to Redis row by row every night (scooter sharing)

Every night a batch computes tomorrow's demand score for each area, and then `SET`s them one by one into the online Redis. During the half hour the batch runs each night, the latency of the app's nearby-scooter query goes up noticeably. Once the job failed midway, and the next day half of the areas had the new scores and half had the scores from the day before.

<details>
<summary>Suggested answer</summary>

The batch's writes hit the online system directly and compete with user requests. And when a write fails halfway, readers see a mix of old and new data.

Fix: write to a new key prefix (for example one carrying a version number), and after everything is written and validated, change one pointer key to point to the new version. Give the keys of the old version an expiry. Limit the write rate, or choose the lowest-traffic window. If the data volume is larger still, generate a complete data file in the batch and have the online store import it as a whole.

</details>

### 3. Points granted twice after a rerun (e-wallet)

A monthly rewards batch computes the points each member has earned, and then calls the points service's "add points" API row by row. The job failed midway, an engineer reran it, and half of the members received their points twice.

<details>
<summary>Suggested answer</summary>

The batch itself can be rerun, but its external actions are not idempotent. On the rerun, members who had already been credited were credited again.

Fix: the batch only produces a result file of "how many points each member earns this month" and does not modify the online system. A separate step grants points from the result, using (member, month) as the idempotency key for each grant, and the points service rejects duplicate keys (3-2). Then the batch can be rerun freely, and the granting step can be retried freely.

</details>

### 4. Reading half-written data (logistics)

The delivery event export job writes the previous day's Parquet files every day into a directory starting with `dt=`. The billing pre-processing job starts reading at 02:00 every day. One day the export was slow, the billing missed some of the parcels, and there was no error at all.

<details>
<summary>Suggested answer</summary>

Two problems: the downstream starts by time instead of by upstream completion, and object storage has no atomic rename, so a reader can see a half-written directory.

Fix: have the workflow scheduler trigger by dependency, so the downstream starts only after the upstream finishes. Have the upstream commit through a table format (such as Iceberg), so the downstream reads a committed snapshot and never sees partial data. At the very least, use a completion marker file and have the downstream check that the row count is reasonable.

</details>

### 5. Machines that keep getting reclaimed (scooter sharing)

To save money, the nightly dispatch plan runs entirely on spot instances. On some nights machines were reclaimed constantly, the job restarted from the beginning again and again, and when the battery-swap crew started work at 5 a.m. there was no plan.

<details>
<summary>Suggested answer</summary>

The job handled failure by "start over from scratch", so once machines are reclaimed often enough, it never finishes.

Fix: make sure the engine retries per task (both Spark and Flink do), and split the long job into several steps, persisting the output of each step so that a failure continues from the previous step's result. Put the critical driver process on regular machines. Set a deadline, after which the job switches to regular machines. If it still cannot finish in time, reuse the previous day's plan; this degradation has to be agreed in advance.

</details>

### 6. A recomputed result is different (e-wallet)

A monthly sampling audit batch uses random numbers to pick 1% of the transactions and produces two reports: the list of sampled transactions, and sampling statistics by merchant. The auditors find that the two reports do not match: some transactions in the list are not counted in the statistics.

<details>
<summary>Suggested answer</summary>

A machine failed midway through the job, and the engine recomputed the lost partition. On recomputation the random numbers were drawn again and picked different transactions than the first time. One report used the first result, and the other used the recomputed one.

Fix: make the computation deterministic. Decide the sample by a hash of the transaction ID (for example, a transaction is picked when its hash value modulo 100 is 0) instead of by random numbers. When random numbers are needed, fix the seed. Do not read the current time inside the computation. Pass "the reference time of this run" in as a parameter instead.

</details>

## Design: the nightly dispatch plan for scooter sharing

Conditions (fictional):

- Ride events and vehicle reports are exported to Parquet every hour into object storage (1-1), with two years of history.
- Before 05:00 every day, the system must produce: an hourly demand forecast for each area for tomorrow, a work list for battery-swap and dispatch crews, and a hot-area layer for the app.
- The battery-swap crew's app reads from PostgreSQL. The hot-area layer is read by an API from Redis.
- The budget is limited, so computation should use spot instances where possible.
- The demand forecast model is retrained once a week.

The question: How is the input prepared? How is the job split? How are the joins done? How is the output published? How does a rerun work after an error?

<details>
<summary>Suggested solution</summary>

**Input**

- The boundary is "before 24:00 yesterday". The pipeline is triggered only when the last hour's export is complete (by dependency, not by time).
- Vehicle, area, and depot data are each exported as a snapshot and used as input together with the events.
- External data such as weather forecasts is also saved as files first, so a rerun uses the same copy.

**Jobs (DAG)**

1. Prepare: remove duplicates by event ID, broadcast-join the area table by geohash, and tag each event with its area.
2. Features: rides per area per hour, available vehicles, and battery level distribution.
3. Inference: use the latest model to forecast tomorrow's demand per area per hour (batch inference).
4. Planning: from the forecast and the current vehicle distribution, produce the battery-swap and dispatch lists.
5. Hot areas: the demand score for each area.

The output of each step is stored separately by date and step, so any step can be rerun on its own.

**Failures**

- Task-level retries are left to the engine. The output of each step is committed through the table format, so a failure leaves no partial result.
- If the job is not finished by 03:30, the remaining steps switch to regular machines.
- If it is still not finished at 05:00, reuse yesterday's plan and notify operations.

**Publishing**

- The work list is imported into PostgreSQL with a version number, and the "current plan" pointer is switched in one transaction.
- Hot areas are written under a new key prefix. After the write, the pointer key is pointed at the new version, and the keys of the old version expire after two days.

**Rerun**

- If the area table turns out to be wrong: fix the snapshot, rerun the affected dates, and switch after producing a new version.
- The table format keeps snapshots, so any day's plan and the inputs it used can be reproduced.

**When conditions change**

- If hot areas must update every 15 minutes: batch is too slow, so use streaming (5-2). Keep the nightly batch for a full recomputation and corrections.
- If the cities grow from 3 to 30: run each city separately, so bad data in one city does not affect the others (the cell in 2-2).

</details>

A bill can wait a month, but "a parcel has stayed at the hub for more than 6 hours" needs an alert right away. And the search sync service that 1-3 and 2-1 kept mentioning is, in fact, also a process that never ends. Next post: [Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/), which replaces the batch's input with an unbounded stream of events.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 11 (further reading; community Chinese translation led by Vonng: [Chapter 11](https://ddia.vonng.com/ch11/), in Chinese)
- Jeffrey Dean and Sanjay Ghemawat, [MapReduce: Simplified Data Processing on Large Clusters](https://research.google/pubs/mapreduce-simplified-data-processing-on-large-clusters/), OSDI 2004
- GNU Coreutils, [sort invocation](https://www.gnu.org/software/coreutils/manual/html_node/sort-invocation.html)
- Apache Hadoop: [hdfs-default.xml (dfs.blocksize)](https://hadoop.apache.org/docs/stable/hadoop-project-dist/hadoop-hdfs/hdfs-default.xml), [HDFS Erasure Coding](https://hadoop.apache.org/docs/stable/hadoop-project-dist/hadoop-hdfs/HDFSErasureCoding.html)
- AWS: [Copying, moving, and renaming objects (S3)](https://docs.aws.amazon.com/AmazonS3/latest/userguide/copy-object.html), [Spot Instance interruption notices](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-instance-termination-notices.html)
- Apache Spark: [RDD Programming Guide](https://spark.apache.org/docs/latest/rdd-programming-guide.html), [Performance Tuning (broadcast, AQE)](https://spark.apache.org/docs/latest/sql-performance-tuning.html)
- Apache Flink, [Fault Tolerance via State Snapshots](https://nightlies.apache.org/flink/flink-docs-stable/docs/learn-flink/fault_tolerance/)
- Apache Iceberg: [Table Spec](https://iceberg.apache.org/spec/), [Spark Queries (time travel)](https://iceberg.apache.org/docs/latest/spark-queries/)
- Apache Airflow, [Dags](https://airflow.apache.org/docs/apache-airflow/stable/core-concepts/dags.html)
