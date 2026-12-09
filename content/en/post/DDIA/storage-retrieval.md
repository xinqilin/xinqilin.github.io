---
title: "Storage and Retrieval: LSM vs B-tree, Columnar Storage, and Multidimensional, Full-Text, and Vector Indexes"
description: "DDIA series Part 1-1: starting from a month-start report that slowed parcel tracking, it compares log-structured and page-oriented storage engines, explains why columnar storage suits analytics, and shows which query multidimensional, full-text, and vector indexes each solve."
sourceHash: "5deb5b48b23c"
---

> **DDIA series** Part 1-1 | Previous: [Trade-offs in Data Systems](/en/post/ddia/data-system-tradeoffs/) | Next: [Data Models and Query Languages](/en/post/ddia/data-models/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [Part 0 Trade-offs in Data Systems](/en/post/ddia/data-system-tradeoffs/). For the amplification math of B-tree and LSM, see [B-Tree vs LSM-Tree](/en/post/systemdesign/btree-vs-lsm/) in the System Design series; this post goes only as far as comparing the two.

## In brief

At the end of Part 0, the logistics platform left its operational reports on the primary database. Half a year after launch, that debt came due on the morning of the first of the month.

```diagram
title: A month-start report slows parcel tracking
row: DRV Driver App | API Delivery API | DB PostgreSQL
row: CS Support/users | COL Columnar DB | RPT Ops report
step: An ordinary day
  Half a year after launch, scan events have grown to over 200 million rows and driver positions to nearly 800 million. Parcel tracking reads only a few rows, the hot data pages are in memory, and p99 is about 120 ms.
DRV => API: Location, scans
API => DB: About 150/s
CS -> API: Parcel tracking
step: Month-start report
  At nine in the morning, operations runs last month's on-time delivery rate per depot. The deliveries table has no index on the date column. It holds 27 million rows from half a year, each with over thirty columns, and all of it must be read and then aggregated by depot.
RPT -> DB: Scan whole table [danger]
note DB: Disk and CPU saturated [danger]
step: Parcel tracking slows down
  If even one data page that parcel tracking needs is missing from memory, it has to queue behind the report for the disk. The p99 of parcel tracking climbs to 2.5 seconds, and the support phones start ringing.
CS -> API: Tracking 2.5 s [danger]
API -> DB: Waiting on disk [danger]
step: Separate the two workloads
  They did not buy a bigger machine. They moved the analytics out: every hour, new delivery records are exported to a columnar database, and the report queries that instead. The primary database serves only operational reads and writes.
DB -> COL: Hourly export
RPT -> COL: Query here now [ok]
CS -> API: Parcel tracking [ok]
```

In the post-incident review, the platform team found that the problem was not an undersized machine. One storage format was being asked to do two opposite jobs. This post in brief, in four sentences:

- **Storage engines come in two kinds**: a log-structured engine (LSM) only appends and merges in the background, so writes are cheap, and reads and space have to be recovered with Bloom filters and compaction; a page-oriented engine (B-tree) updates fixed-size pages in place, so reads are steady, but every write modifies a page and must write the WAL first
- **Analytics needs columnar storage**: analytical queries scan many rows and read only a few columns. Storing each column together means reading only the columns needed, compressing them very small, and processing a whole batch of values at once
- **An index is data pre-sorted for one kind of query**: single-column, multidimensional, full-text, and vector indexes each have their own structure, and every extra index adds a cost to every write
- **Choose an engine from the access pattern**: read/write ratio, point lookups or range scans, how long the data lives, and not the product name

## Key ideas

### Log-structured: append, then merge

The simplest database is an append-only file: a write adds a line at the end, and a read finds the last occurrence of the key. Writes could not be faster, but reads scan the whole file. Keep a hash table in memory that remembers where each key sits in the file, and reads become fast; the cost is that all keys must fit in memory, and range queries are impossible.

LSM keeps the keys in the file **sorted**:

1. **memtable**: a write first goes into a sorted structure in memory (a skip list or a balanced tree) and is also appended to the WAL, which is used to rebuild the memtable after a crash
2. **SSTable**: when the memtable reaches a certain size, it is written out in one batch as a file sorted by key and never modified afterward. Because it is sorted, the file needs only one index entry every so often (a sparse index) to locate a key
3. **Read**: check the memtable first, then each SSTable from newest to oldest, and stop when the key is found
4. **Bloom filter**: each SSTable carries a Bloom filter, which can say for certain that "this key is not in this file", so a lookup skips most files. The RocksDB documentation states that at about 10 bits per key, the false positive rate is about 1%
5. **compaction**: in the background, several SSTables are merged into new ones, and overwritten old values are dropped. A delete writes a tombstone, and the space is truly freed only when compaction removes the tombstone together with the old values

| Guaranteed | Not guaranteed |
|---|---|
| Writes are sequential and can sustain a very high write volume | Steady read latency: when compaction falls behind, more files have to be checked |
| A file is never modified once written; after a crash, discard the half-written file and redo from the WAL | A delete frees space immediately |

Compaction has two families of strategy: leveled (RocksDB's default) and size-tiered. The former is more economical in reads and space, the latter in writes. The calculation of the three amplifications is in [B-Tree vs LSM-Tree](/en/post/systemdesign/btree-vs-lsm/).

### Page-oriented: B-tree

A B-tree cuts data into fixed-size pages (PostgreSQL defaults to 8 kB, InnoDB to 16 KB), and the pages form a tree: upper pages hold key ranges and the locations of child pages, all the way down to leaf nodes that hold the data (or the data's location). Each page can point to hundreds of children, so even a table with hundreds of millions of rows usually has only three or four levels, and looking up a key reads only three or four pages.

Updates are **in place**: find the page the key lives on, modify it, and write it back; when a page is full it splits into two, and the parent is updated. The risk of in-place rewriting is that a crash leaves a page half written, so every modification is first written to the **WAL** and replayed on restart. PostgreSQL goes a step further: the first time a page is modified after a checkpoint, it writes the whole page into the WAL (`full_page_writes`) to guard against a half-written page on disk.

| Guaranteed | Not guaranteed |
|---|---|
| Each key lives in exactly one place, so the cost of point and range queries is predictable | Cheap writes: every write modifies a page, writes the WAL, and may split a page |
| Easy to lock on key ranges, which suits transactions | Compact space: splits and deletes leave pages that are not full |

The structure of B+Trees, clustered indexes, and composite indexes is covered in [Indexes and B+Trees](/en/post/systemdesign/index-btree/).

### Comparing the two engines

| Aspect | LSM | B-tree |
|---|---|---|
| Writes | Sequential appends, batch merging in the background | In-place page updates, more random writes |
| Point lookups | May check several files, skipping them with Bloom filters | A fixed three to four levels |
| Range queries | Must merge results from several files | Leaf nodes are adjacent, read sequentially |
| Space | Old values and tombstones wait for compaction | Pages have unused space |
| Source of latency jitter | Compaction competes with foreground requests for I/O | Page splits, checkpoints |
| Examples | RocksDB, Cassandra, ScyllaDB, HBase | PostgreSQL, MySQL InnoDB, SQLite |

SSDs make random writes less costly than on traditional hard disks, but they do not make the difference disappear: an SSD erases in very large blocks internally, so scattered small writes keep the SSD's own garbage collection busier and wear it out faster.

### What an index stores

Once an index finds the key, there are three ways to decide where the data itself lives:

- **Heap file**: rows are kept in an unsorted heap file, and every index points to the row's location. PostgreSQL works this way
- **Clustered index**: the row sits directly in the leaf node of the primary key index, and secondary indexes store the primary key. MySQL InnoDB works this way, so looking up data through a secondary index means walking the primary key index once more
- **Covering index**: put a few extra columns in the index, so that when a query needs only those columns, it does not have to go back and read the row

Every extra index is one more structure to maintain on every write. An index trades write cost for read speed; it is not a free speedup.

### Keeping everything in memory

Redis, Memcached, and some in-memory databases keep all data in memory. They are fast mainly not because they skip disk reads, since the hot data of a disk-based database is already in memory; what they save is the cost of encoding data into a disk format and managing buffers. Harizopoulos et al. took apart the transaction processing of a traditional database engine and measured it: most of the time goes to buffer management, logging, locks, and latches, not to processing the data itself.

An in-memory database that must be durable still has to write a log, take periodic snapshots, or replicate to other machines; the difference is that reads never touch the disk.

### Columnar storage

This is the shape of the report the platform team was moving out. `deliveries` has one row per parcel and over thirty columns (recipient, address, size, weight, COD amount, signature photo URL, and so on), and this query uses only four of them:

```sql
SELECT station_id,
       avg(CASE WHEN delivered_at <= promised_at THEN 1 ELSE 0 END) AS on_time_rate
FROM deliveries
WHERE delivered_on BETWEEN DATE '2026-05-01' AND DATE '2026-05-31'
GROUP BY station_id;
```

In a table stored row by row, reading these four columns also pulls the other thirty-odd columns up from disk. How columnar storage works:

- **Each column stored separately**: one file (or one segment) per column, with all columns in the same row order, so the Nth value of every column belongs to the Nth row. A query reads only the columns it needs
- **Compression**: values in one column are similar. There are only 40 depots, so dictionary encoding replaces each value with a small integer; after sorting, equal values sit together, and run-length encoding stores them as "depot 7, 3,800 times in a row"
- **Sorting**: pick one sort key for the whole table. Put the most commonly filtered column first: filters can then skip large stretches of data, and compression is best there. Later columns are ordered only within runs where the earlier values are equal
- **Writes**: inserting a row into the middle of sorted column files is expensive, so a columnar database writes much like an LSM: accumulate a batch in memory, sort it, write it as a new immutable file, and merge in the background
- **Vectorized execution**: the query engine processes a whole batch of values at once (say, a thousand depot codes) instead of one row at a time, with a tight loop that can use the CPU cache and SIMD instructions. The other approach is to compile the query to machine code. Both aim to cut the per-row overhead

Wide-column databases such as Cassandra and HBase have "column" in the name, but they store data by row, not in columnar storage.

There is an even more direct approach: **materialized views and data cubes**, which precompute the commonly used aggregates and store them, so queries read the result directly. The cost is flexibility: they can answer only the questions that were computed in advance, and they must be maintained as data is written.

### Cloud warehouses and object storage

Analytical systems today often keep data on object storage: the data is a pile of columnar files such as Parquet, and a table format on top (Iceberg, Delta Lake) records which files belong to which table and which version, so different query engines (Spark, Trino, DuckDB, cloud warehouses) read the same data. Storage is cheap and nearly unlimited, and compute is started only when needed.

### Multidimensional indexes

"Find the drivers within 3 km of this coordinate" needs a range query on longitude and latitude at the same time. A composite index on (lat, lng) does not help: the index can narrow the range only with its first column, and within the strip of matching latitudes, longitude still has to be filtered row by row.

Two common approaches:

- **Space-filling curves**: convert a two-dimensional coordinate to a one-dimensional value (geohash, Z-order, Hilbert curve). Nearby points mostly get similar values, so an ordinary B-tree or LSM can store them. The cost is that points on opposite sides of a cell boundary may have very different values, so a query has to look at a few more cells
- **R-tree**: group nearby points and build a tree of the rectangles that enclose them; a query walks only the rectangles that overlap the query range. PostGIS's spatial index is an R-tree implemented on GiST

Multidimensional is not only for geography: queries that filter on ranges of two columns at once, such as (date, temperature) or (price, rating), work the same way. For how geohash actually behaves, see [Geohash and Geospatial Indexes](/en/post/systemdesign/geohash/).

### Full-text indexes

Keyword search uses an **inverted index**: split each document into terms, and for each term record which documents it appears in (a posting list). Searching for "Taichung Nantun" intersects the posting lists of the two terms. Lucene (the library underneath Elasticsearch) stores the index as immutable segments and merges them in the background, which is the same idea as LSM. Chinese tokenization and relevance ranking are covered in [Full-Text Search and Inverted Indexes](/en/post/systemdesign/full-text-search/).

### Vector indexes

A full-text index matches the literal text. "The same meaning, written differently" needs vectors:

- **embedding**: a model turns a piece of text (or an image) into a vector of hundreds to thousands of dimensions; content with similar meaning gets similar vectors, usually measured by cosine similarity or inner product
- **Exact search**: compare the query vector with every vector one by one, which is too slow once the data grows
- **IVF**: first divide the vectors into clusters, each with a center; at query time, search only the few clusters closest to the query. How many clusters to search is the knob between speed and accuracy
- **HNSW**: connect the vectors into a multi-layer proximity graph, sparse at the top and dense at the bottom. A query starts at the top layer, at each step moves to the neighbor closest to the target, then descends layer by layer. pgvector uses `hnsw.ef_search` (default 40) to control how many candidates to keep during search

| Guaranteed | Not guaranteed |
|---|---|
| Quickly finds a batch of "roughly the nearest" | That what it finds really are the nearest few (this is approximate search) |
| Can live in the same database as ordinary columns | That a WHERE clause still returns enough rows: in pgvector, filtering happens after the index scan |

## Architecture

### Structures used by real systems

| System | Structure | Detail worth knowing |
|---|---|---|
| PostgreSQL | Heap file plus B-tree, with GIN, GiST, BRIN, and other indexes | 8 kB pages by default; space reclaimed by `VACUUM` stays with the same table for reuse and is not returned to the operating system |
| MySQL InnoDB | Clustered B+Tree | 16 KB pages by default; secondary indexes store the primary key |
| RocksDB | LSM | Leveled compaction by default; the underlying store for many systems, such as MyRocks, TiKV, and Kafka Streams state stores |
| Cassandra, ScyllaDB | LSM | Spread across nodes by partition key, sorted by clustering key within a partition |
| ClickHouse | Columnar (MergeTree) | Each part is sorted by the sort key; one sparse index entry per 8,192 rows; parts are merged in the background |
| Parquet | Columnar file format | A file is split into row groups; each row group has one column chunk per column, split into pages; supports dictionary and RLE encoding |
| Lucene, Elasticsearch | Inverted index | Immutable segments, merged in the background |
| pgvector | HNSW, IVFFlat | Approximate search; since 0.8.0 you can enable iterative index scan to make up the rows missing after filtering |

### What the logistics platform decided

After the incident, the platform team wrote down the access pattern of each kind of data, then decided where it should live:

| Data | Access pattern | Decision |
|---|---|---|
| Parcels, scan events | Point lookups and a few range queries, written inside transactions | Stay in PostgreSQL (B-tree) |
| Latest driver position | One row per driver, overwritten every 10 seconds, searched by position when dispatching | Add a table with only 1,200 rows and build a PostGIS spatial index |
| Driver position history | Append-only, queried by time range, not needed after 90 days | A table partitioned by day, with a BRIN index on `recorded_at`; when data expires, drop the whole partition |
| Operational reports | Scan a whole month, read only a few columns | Export hourly to ClickHouse, with the sort key chosen from the most common filter |
| Recipient address matching | Different spellings of the same address | Store address embeddings in pgvector, find candidates with HNSW, then confirm with rules |

BRIN stores one summary per range of consecutive data pages (such as the minimum and maximum values), so the index is very small. When data is appended in time order, the values of the time column match the physical location of the data, which is exactly the case BRIN is good at.

```mermaid
flowchart LR
  APP["Driver App"] --> API["Delivery API"]
  API --> PG[("PostgreSQL<br/>parcels, scans, latest position, position history")]
  API --> R[("Redis<br/>parcel tracking cache")]
  PG -->|hourly export| CH[("ClickHouse<br/>operational reports")]
  PG -->|sync| ES[("Elasticsearch<br/>support search")]
```

In a meeting someone proposed moving the position history to Cassandra, on the grounds of "high write volume". They did the arithmetic: a peak of a few hundred writes per second at about 200 bytes each is under 0.1 MB per second. Switching engines brings a new set of operations, backups, and failure modes, and buys write capacity they do not need today. They wrote down the conditions for revisiting: write volume growing tenfold or more, or a need for writes in several regions at once.

## Review scenarios

### 1. The position history table gets slower and slower (logistics)

When the position history table was first created, it used UUIDv4 as the primary key. Once the data reached several hundred million rows, write latency crept up, and the WAL volume was several times larger than the data being written.

<details>
<summary>Suggested answer</summary>

UUIDv4 is random, so every new row lands on an arbitrary leaf page of the primary key B-tree. The pages to modify are scattered across the whole tree, and when memory cannot hold them, they must be read from disk; and since PostgreSQL writes the whole page to the WAL the first time it modifies a page after a checkpoint, random inserts touch many pages and therefore produce many full-page images.

Switch to a time-increasing key (UUIDv7 or a sequence), and new data lands on a few pages at the far right. Then take one more step: this table is queried only by time range, so it does not need a primary key index at all, and BRIN is enough. For UUIDv7, see [Distributed IDs](/en/post/systemdesign/distributed-id/).

</details>

### 2. Data was deleted, but the disk did not shrink (logistics)

Before the position history was partitioned, a nightly job ran `DELETE FROM driver_locations WHERE recorded_at < now() - interval '90 days'`. A month later, disk usage had not dropped, and writes during the delete window even got slower.

<details>
<summary>Suggested answer</summary>

PostgreSQL's `DELETE` only marks rows as dead. After `VACUUM`, the space is kept for reuse by the same table and is not returned to the operating system (unless whole pages at the end of the table are empty); `VACUUM FULL` rewrites the whole table and holds an `ACCESS EXCLUSIVE` lock while it does. A large delete also generates a large amount of WAL, and index cleanup afterward.

Once the table is partitioned by time, expiring data means dropping one partition, at almost no cost. The corresponding problem in an LSM engine is the tombstone: a delete first writes a tombstone, and the space is freed only after compaction, so with a lot of expired data you need to pick a suitable compaction strategy.

</details>

### 3. Finding nearby vehicles is slow (scooter sharing)

Vehicle positions are stored in Cassandra with `vehicle_id` as the partition key. Looking up the latest position of one vehicle is fast, but the app's "vehicles within 500 meters" has to scan many partitions, and the more vehicles there are, the slower it gets.

<details>
<summary>Suggested answer</summary>

An LSM engine sorts data by key, which gives only one dimension; data partitioned by vehicle cannot answer a query by location. Nearby vehicles is a different access pattern and needs a different structure: the latest positions are only tens of thousands of rows that change constantly, which suits an in-memory spatial index (for example Redis GEO, which interleaves latitude and longitude into a geohash-style integer stored in a sorted set) or PostGIS; the position history stays in Cassandra, queried by vehicle.

Storing the same data twice for two kinds of queries makes one of the copies derived data.

</details>

### 4. Switching to a read replica is still slow (e-wallet)

After analysts were barred from running the merchant month-end settlement on the primary database, they moved it to a read replica. The primary is no longer affected, but the query itself takes forty minutes.

<details>
<summary>Suggested answer</summary>

The replica uses the same format as the primary, storing data row by row. A transaction record has dozens of columns and the settlement uses only three (merchant, amount, time), yet whole rows are read up, and there is no per-column compression.

Switch to columnar storage: periodically export the transactions to a columnar database or Parquet files, read only the three columns, with far less data after compression and aggregation that can run vectorized. A long-running query on a replica can also interfere with replication, which 2-1 covers.

</details>

### 5. ClickHouse is slow when filtering by depot (logistics)

When the reports moved to ClickHouse, the sort key was set to `(delivered_at, station_id)`. "On-time rate across all depots last month" finishes in a few seconds, but "the trend for one depot over the past year" takes a long time to scan.

<details>
<summary>Suggested answer</summary>

`delivered_at` is a time precise to the second, and almost every row has a different value. The second sort column is ordered only within runs where the first column is equal, so `station_id` is almost random across the whole table; the sparse index cannot skip data, and the query has to read a full year of the `station_id` column. The ClickHouse documentation also recommends ordering the sort key columns from low to high cardinality: the lower the cardinality of the earlier column, the more effective the filter on the later one.

Change it to `(station_id, delivered_on)`: there are only 40 depots, so they go first, and the date replaces the exact time. Filters by depot and by date can both skip large stretches of data. If the two kinds of queries differ more, store a second copy for the other sort order (a ClickHouse projection or materialized view).

</details>

### 6. After adding a depot condition, similar addresses disappear (logistics)

The address matching query is `ORDER BY embedding <=> $1 LIMIT 10`. After adding `WHERE station_id = 12`, it often returns only two or three rows, and sometimes none.

<details>
<summary>Suggested answer</summary>

HNSW is approximate search: the index scan walks out only `ef_search` candidates (default 40), and the filter is applied after that. There are 40 depots across Taiwan, so on average only about one of the candidates belongs to depot 12.

Fixes: since pgvector 0.8.0 you can enable iterative index scan, which keeps scanning when there are not enough candidates; or raise `hnsw.ef_search`; or, when the filter is fixed and has few values, build a partial index per depot or partition by depot. The "approximate" in an approximate index includes this case too.

</details>

## Design: location data for scooter sharing

Conditions (fictional):

- 20,000 vehicles. While being ridden, each reports position and battery every 5 seconds; while idle, every 5 minutes
- At peak about 6,000 vehicles are being ridden at once, about 2,000 on average
- The app looks for nearby available vehicles: hundreds of times per second at peak, p99 under 200 ms
- Support and insurance need to pull up one vehicle's track over a time window, and tracks are kept for one year
- Operations looks at riding hotspots and battery distribution by area every week

Estimate first:

```text
Peak writes: 6,000 vehicles / 5 s + 14,000 vehicles / 300 s ≈ 1,250 per second
Per day: 2,000 vehicles x 17,280 records + 18,000 vehicles x 288 records ≈ 40 million records
Data volume: about 80 bytes each, about 3.2 GB per day, about 1.2 TB per year (uncompressed)
```

Question: what storage structure for each kind of query? How does data flow between them?

<details>
<summary>Suggested solution</summary>

| Query | Access pattern | Structure |
|---|---|---|
| Nearby available vehicles | 20,000 rows, constantly overwritten, queried by position range | An in-memory spatial index: Redis GEO, or a PostGIS GiST index |
| One vehicle's track over a time window | Append-only, queried by (vehicle, time) range, expires after one year | An LSM table such as Cassandra, with partition key (vehicle, date), clustering key time, and a TTL; or PostgreSQL partitioned by day with BRIN |
| Hotspots and battery distribution by area | Scan one week, read only a few columns | Write the tracks as Parquet every hour, partitioned by date and area on object storage, and query with DuckDB or a cloud warehouse |

Data flow: a vehicle's report is first written to the track table (the system of record), and at the same time updates the latest position (derived), and every hour it is exported as Parquet (derived).

**Why LSM is worth considering here while the logistics platform does not use it**: at 1,250 small append writes per second, a single PostgreSQL machine can usually still cope, so both options are listed. The advantage of LSM is cheap TTL expiry and horizontal scaling when needed; the advantage of PostgreSQL is one less system to run. Once it is certain the fleet will grow tenfold or more, lean toward LSM.

**When the conditions change**

- A live heat map updated every minute: switch to stream processing (5-2) instead of an hourly export
- Insurance requires tracks to be tamper-proof: storage that cannot be modified after writing, such as S3 with Object Lock enabled
- The fleet grows to 200,000 vehicles: writes grow tenfold, so the track table must be sharded (2-2), and nearby vehicles must be split by city

</details>

The storage format problem is solved. In the second year, delivery expands across Taiwan, parcels begin to be transferred and reassigned between hubs, and the shape of the data changes from individual tables into a road network. Next: [Data Models and Query Languages](/en/post/ddia/data-models/).

## References

- Martin Kleppmann, Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 4 (further reading; community Chinese translation: [Chapter 4](https://ddia.vonng.com/ch4/))
- Patrick O'Neil et al., [The Log-Structured Merge-Tree (LSM-Tree)](https://www.cs.umb.edu/~poneil/lsmtree.pdf), Acta Informatica, 1996
- Fay Chang et al., [Bigtable: A Distributed Storage System for Structured Data](https://research.google/pubs/bigtable-a-distributed-storage-system-for-structured-data/), OSDI 2006
- Douglas Comer, [The Ubiquitous B-Tree](https://dl.acm.org/doi/10.1145/356770.356776), ACM Computing Surveys, 1979
- RocksDB Wiki: [RocksDB Bloom Filter](https://github.com/facebook/rocksdb/wiki/RocksDB-Bloom-Filter), [Compaction](https://github.com/facebook/rocksdb/wiki/Compaction)
- PostgreSQL documentation: [Database Page Layout](https://www.postgresql.org/docs/current/storage-page-layout.html), [Write Ahead Log settings](https://www.postgresql.org/docs/current/runtime-config-wal.html), [Routine Vacuuming](https://www.postgresql.org/docs/current/routine-vacuuming.html), [VACUUM](https://www.postgresql.org/docs/current/sql-vacuum.html), [BRIN Indexes](https://www.postgresql.org/docs/current/brin.html)
- MySQL 8.4 Reference Manual: [InnoDB Startup Options and System Variables](https://dev.mysql.com/doc/refman/8.4/en/innodb-parameters.html) (`innodb_page_size`)
- Stavros Harizopoulos et al., [OLTP Through the Looking Glass, and What We Found There](https://dl.acm.org/doi/10.1145/1376616.1376713), SIGMOD 2008
- Mike Stonebraker et al., [C-Store: A Column-oriented DBMS](https://www.vldb.org/archives/website/2005/program/paper/thu/p553-stonebraker.pdf), VLDB 2005
- Peter Boncz et al., [MonetDB/X100: Hyper-Pipelining Query Execution](https://www.cidrdb.org/cidr2005/papers/P19.pdf), CIDR 2005
- Apache Parquet: [File Format](https://parquet.apache.org/docs/file-format/), [Encodings](https://parquet.apache.org/docs/file-format/data-pages/encodings/)
- ClickHouse documentation: [MergeTree](https://clickhouse.com/docs/engines/table-engines/mergetree-family/mergetree), [A Practical Introduction to Primary Indexes](https://clickhouse.com/docs/guides/best-practices/sparse-primary-indexes)
- Antonin Guttman, [R-Trees: A Dynamic Index Structure for Spatial Searching](https://dl.acm.org/doi/10.1145/602259.602266), SIGMOD 1984
- PostGIS: [Spatial Indexing](https://postgis.net/workshops/postgis-intro/indexing.html)
- Redis documentation: [GEOADD](https://redis.io/docs/latest/commands/geoadd/)
- Yu. A. Malkov, D. A. Yashunin, [Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs](https://arxiv.org/abs/1603.09320)
- [pgvector](https://github.com/pgvector/pgvector) (README: index types, `hnsw.ef_search`, filtering, and iterative index scan)
