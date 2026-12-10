---
title: "Data Models and Query Languages: Relational, Document, Graph, and Event Models, and How the Model Decides Which Questions Are Easy to Ask"
description: "DDIA series Part 1-2: starting from a hub outage where nobody could list the affected parcels, this post compares relational, document, graph, and event models, covering normalization, schema-on-read versus schema-on-write, recursive queries, and star schemas."
sourceHash: "f31d10719452"
---

> **DDIA series** Part 1-2 | Previous: [Storage and Retrieval](/en/post/ddia/storage-retrieval/) | Next: [Encoding and Evolution](/en/post/ddia/encoding-evolution/) | [Series map](/en/post/ddia/data-system-tradeoffs/#series-map)
>
> Read first: [1-1 Storage and Retrieval](/en/post/ddia/storage-retrieval/). For choosing among databases, see [SQL vs NoSQL](/en/post/systemdesign/sql-vs-nosql/) in the System Design series; for a Spring implementation of CQRS and Event Sourcing, see [CQRS](/en/post/architecture/cqrs/).

## In brief

In its second year, the logistics platform extended delivery across Taiwan and set up three hubs in Taoyuan, Taichung, and Kaohsiung. Parcels no longer went straight from depot to depot. They now traveled "depot → hub → trunk line → hub → depot", and in bad weather or a volume spike they were rerouted through other hubs. As routes got longer, the shape of the data changed too.

```diagram
title: The night the Taichung hub went down
row: OPS On-call | RT Route svc | DB PostgreSQL
row: HUB Taichung hub | . | CS Support
step: The sorting machine breaks
  At 10 p.m., the sorting machine at the Taichung hub breaks down, and it is expected to stay down for eight hours. The on-call engineer has one hour to answer: which parcels will pass through Taichung tonight, so they can be rerouted.
note HUB: Down for 8 hours [danger]
OPS -> RT: Via Taichung?
step: Looking hop by hop
  Routes are not stored per parcel. They live in a routing table: for each hub, the next hop toward each destination region. To know whether a parcel will pass through Taichung, you start at its current location and follow the routing table one hop at a time. The Route Service did this with a loop in code, one query per hop. For 300,000 parcels that meant over 1,000,000 queries and 40 minutes.
RT -> DB: Query per hop [danger]
step: The status does not match either
  At the same time, support took a call: the tracking page said the parcel had "arrived in Taichung", but the scan log stopped at Hsinchu. The portal has a "manual status update" feature that changes only the status column on the parcels table and writes no scan event. The two sources disagreed, and nobody knew which to trust.
CS -> RT: Where is it?
note DB: Status and scans differ [danger]
step: Switching to a fitting model
  Afterward, the route query became one recursive SQL statement that lets the database walk the routing table itself, and 40 minutes became two seconds. Parcel status can now only be derived from scan events, and a manual correction must be written as a correction event.
RT -> DB: Recursive query [ok]
RT --> OPS: List in 2 s [ok]
```

Both problems had the same root: the shape of the data had changed, and the model had not changed with it. This post in brief:

- **The model decides which questions are easy to ask**: tree-shaped data that is read in one go suits documents; data with many-to-one and many-to-many relationships suits relational; data where the relationships are the point and you need to walk paths of unknown length suits graphs; data where you need to keep every change suits events
- **Normalization and denormalization trade read cost against write cost**: a copy created by denormalization is derived data, and someone has to keep it in sync
- **The schema does not go away**: it is either checked at write time (schema-on-write) or interpreted at read time (schema-on-read)
- **Declarative queries hand "how" to the database**: recursive CTEs, Cypher, SPARQL, and Datalog all do. Writing a loop in application code and querying row by row gives up the database's chance to optimize

## Key ideas

### Relational and document

There is a gap between objects and tables (the impedance mismatch). In code, an order is one object that contains a list of parcels, and each parcel has items. Stored in a relational database, it is split into three tables and put back together on read. An ORM does this for you, but it is also easy to slip into N+1 queries (see [JPA N+1](/en/post/database/jpa-n-plus-1/)).

**A one-to-many tree suits documents.** An order, its parcels, and its items form a tree that is usually read as a whole. Stored as one JSON document, a single read returns everything, with no join.

**Many-to-one and many-to-many suit relational.** Every parcel belongs to a depot, a merchant, and a driver. If you write the depot name into each parcel's document, a rename means updating millions of documents. Storing the depot ID, with the name stored once, is normalization. Document databases can also join (MongoDB's `$lookup` is a left outer join, limited to one database), but it is not their strength, and often the join ends up in the application.

| Approach | Write | Read | Cost |
|---|---|---|---|
| Normalized: store the ID, one copy of the data | Change one place | Needs a join | Must combine at read time |
| Denormalized: copy the frequently read value | Change every copy | One read | Copies are derived data; if syncing fails, they become inconsistent |

**Schema on write or on read.** A relational database checks the schema at write time. Document databases are often described as "schemaless", but really they move the schema into the reading code: if an old document lacks a field, the reader has to handle it. The difference is clearest when you change the schema:

- When PostgreSQL adds a column whose default is a constant, or another value that does not vary, it records the default in the table's metadata and does not rewrite existing rows; MySQL 8.4 also defaults to `INSTANT` for adding a column, which changes only metadata
- Changing a column's type, or adding a default that differs per row (for example `clock_timestamp()`), rewrites the whole table
- Schema-on-read needs no migration, but every piece of code that reads the data has to know every version of the format

**Data locality.** A document is stored together as one unit, so reading all of it is fast. But changing one small field still rewrites the whole document, and a document that keeps growing gets slower (MongoDB's limit for one document is 16 MiB). Relational databases have locality techniques too, such as Spanner's interleaved tables, which physically store child rows next to their parent row.

**The two models are converging.** PostgreSQL's `jsonb` columns can have a GIN index and support containment queries such as `@>`; MySQL also has a JSON type; document databases have added joins and transactions. Today the question is usually not which database to pick, but which data takes which shape within the same database.

### Models for analytics: star schemas and wide tables

Analytical data is often organized as a **star schema**: a central **fact table** where each row is an event that happened (one delivery), surrounded by **dimension tables** (depot, merchant, driver, date) that the fact table references by ID. Normalizing the dimension tables further gives a snowflake schema. Columnar databases (1-1) scan fast and joins are relatively expensive, so it is also common to flatten the dimensions into one wide table (one big table): one row per parcel, with the depot name, its region, and the merchant category as columns. The cost is the same as denormalization: when a dimension changes, the whole wide table must be recomputed.

### The graph model

A **property graph** is made of vertices and edges, both with labels and properties; any vertex can connect to any other, and you can traverse in both directions. A graph can in fact be stored in two tables: one for vertices and one for edges, with the edge table indexed on both the start and end vertex. Storing it is not the hard part. The hard part is querying **paths of unknown length**: "starting here, taking any number of hops, will it pass through Taichung?"

Relational databases answer this with a **recursive CTE**, added to the standard in SQL:1999. This is the route query the platform rewrote after the outage:

```sql
WITH RECURSIVE path(package_id, hub, dest_region, hops) AS (
    SELECT p.id, p.current_hub, p.dest_region, 0
    FROM packages p
    WHERE p.status = 'IN_TRANSIT'
  UNION ALL
    SELECT path.package_id, r.next_hub, path.dest_region, path.hops + 1
    FROM path
    JOIN routes r ON r.hub = path.hub AND r.dest_region = path.dest_region
    WHERE path.hops < 10          -- avoid infinite recursion if a misconfigured routing table forms a cycle
)
SELECT DISTINCT package_id FROM path WHERE hub = 'TXG';
```

When a parcel reaches its destination hub, the routing table has no next hop and the recursion stops. Graph query languages say the same thing more directly. For example, Cypher uses `-[:LINE*1..4]->` to mean "follow LINE edges for 1 to 4 hops":

```cypher
MATCH route = (:Hub {code: 'HSZ'})-[:LINE*1..4]->(:Hub {code: 'KHH'})
RETURN route
```

Some related standards and languages:

- **Cypher**: a declarative graph query language developed by Neo4j, with an open specification through openCypher
- **GQL**: ISO/IEC 39075, the international standard for graph query languages, published in April 2024
- **SQL/PGQ**: Part 16, added in SQL:2023, which lets you write graph pattern matching directly in SQL
- **RDF and SPARQL**: another graph model, in which all data is a "subject, predicate, object" triple named with URIs, suited to knowledge graphs shared across organizations; SPARQL 1.1 became a W3C Recommendation in 2013
- **Datalog**: describes data with facts and rules, and rules can be defined recursively, for example "A can reach C if A can reach B and B can reach C"

**GraphQL is not a graph database.** It is a query language for a client to request data from a server: the client describes the shape of the response it wants, and the response contains only what the client asked for. It does not support recursion and is not meant for arbitrary search; the server has to limit query depth and cost itself, and check permissions field by field. See [REST, gRPC, and GraphQL](/en/post/systemdesign/rest-grpc-graphql/).

### Event sourcing and CQRS

On the night the status did not match, the problem was that one fact had two places to write it. **Event sourcing** keeps only one:

- **Events are the system of record**: each one is a fact that has already happened, named in the past tense (parcel arrived at depot, reassigned, address corrected), append-only and never modified
- **Current state is a projection**: apply the events in order and you get the parcel's current state. The state can be thrown away entirely and recomputed from the events
- **CQRS**: writes go through events and reads go through projections; the same stream of events can be projected into several read models (tracking page, support portal, reports), each optimized for its own queries
- **Commands differ from events**: "reassign to Kaohsiung" is a command and may be rejected; "reassigned to Kaohsiung" is an event and has already happened

| Guarantees | Does not guarantee |
|---|---|
| A full history: the state at any point in time can be rebuilt, which audits and debugging rely on | Reads that immediately see the latest state: when projections update asynchronously, they lag |
| New projections can be added later and backfilled from old events | That the event format can change freely: old events must always remain readable (1-3) |
| Writes happen in only one place | Easy deletion: when personal data must be deleted, immutable events are a problem |

Once many events have accumulated, replay gets slow. A common approach is to save a snapshot periodically and apply only the events after the snapshot.

### Data frames, matrices, and arrays

Data analysis and machine learning often use another shape. A **data frame** (the DataFrame in pandas and Spark) looks like a table but behaves more like a matrix: whole-column operations, transposes, pivots. Machine learning wants **matrices**, so categorical columns first have to be turned into numbers, for example with one-hot encoding: 40 depots become 40 columns of 0 or 1. Multidimensional grid data such as weather and satellite imagery has its own **array databases**.

## Architecture

### Models in real systems

| Model | Examples | Query style | Details worth knowing |
|---|---|---|---|
| Relational | PostgreSQL, MySQL | SQL, including recursive CTEs | `jsonb` and JSON columns let it store documents too |
| Document | MongoDB | Aggregation pipeline (`$match`, `$group`, `$lookup`) | 16 MiB limit per document; `$lookup` can only join within one database |
| Property graph | Neo4j, Amazon Neptune, Apache AGE (a PostgreSQL extension) | Cypher, GQL | Good at paths of unknown length and pattern matching |
| Triple | Amazon Neptune, Apache Jena | SPARQL | Named with URIs, suited to knowledge graphs shared across organizations |
| Event | Kafka, or an append-only table in a regular database | Depends on the projection | The event format must be able to evolve |
| Analytical | ClickHouse, cloud warehouses | SQL | Star schema or wide table |

### What the logistics platform decided

After that night, the platform team listed the shape of each kind of data:

| Data | Shape | Decision |
|---|---|---|
| Parcels, depots, drivers, merchants | Many-to-one | Relational tables that reference each other by ID |
| Raw orders from merchants | Trees whose format differs per merchant | Keep the original in a `jsonb` column (schema-on-read); extract the recipient, address, and size that delivery needs into ordinary columns (schema-on-write) |
| Hub network | A graph of a few dozen nodes and a few hundred edges | Stay in PostgreSQL: routing table plus recursive CTE |
| Parcel status | A sequence of changes | Scan events are the system of record; the status column on the parcels table is a projection and may only be updated in the same transaction that writes the event; manual corrections are written as correction events |
| Reports | Analytical | ClickHouse wide table, one row per parcel |

```mermaid
flowchart LR
  SCAN["Scan and correction events<br/>(system of record)"] -->|same transaction| STATUS["Parcel status column<br/>(projection)"]
  SCAN -->|hourly export| WIDE["ClickHouse wide table<br/>(projection)"]
  SCAN -->|sync| ES["Support search<br/>(projection)"]
```

Why they did not buy a graph database: the network has only a few dozen hubs and depot groups, the recursive CTE finishes in two seconds, and the operating cost of one more system buys nothing. They wrote down the conditions for reconsidering: the network grows to more than 10,000 nodes, or arbitrary pattern matching becomes necessary (for example, finding groups of suspicious recipients who share an address), or graph queries become the main workload.

The status column was not removed, because parcel tracking and dispatch read it hundreds of times per second, and recomputing from events on every read would be wasteful. It stays as a projection, but the write rule changed: without going through an event, the status cannot be changed.

## Review scenarios

### 1. The account document keeps growing (e-wallet)

The wallet uses a document database, with one document per account and all transaction records stored in an array inside the document. After two years, payments for heavy users get slower and slower, and sometimes writes fail.

<details>
<summary>Suggested answer</summary>

An unbounded one-to-many relationship should not be embedded in a document. Every payment makes the document a little larger, and each write rewrites the whole document; the larger it gets, the slower reads and writes become, until it hits MongoDB's 16 MiB limit per document.

Move the transaction records into a separate collection (or table) and query by (account, time); keep only bounded data in the account document, such as a summary of the last ten transactions. To decide whether to embed, first ask "will this array keep growing?"

</details>

### 2. After a depot is renamed (logistics)

"Hsinchu Dongmen Depot" is renamed "Hsinchu Station Front Depot". The parcels table stores the depot ID, so the Driver App shows the new name immediately. But support search, reports, and the tracking cache show the new name in some places and the old name in others, and this lasted for several days.

<details>
<summary>Suggested answer</summary>

The system of record is normalized, but the derived data copies the depot name in several places: documents in Elasticsearch, every row of the ClickHouse wide table, and tracking results in Redis. Denormalization makes reads faster, and the price is that a rename has to update every copy, with nobody responsible for doing it.

The fix: the system of record stores only the ID; every copy needs a clear update path, for example changes to the depot table are also synced to search and the cache, the wide table's dimension columns are recomputed, or the query joins a small dimension table at read time. This is the subject of Part 5: how derived data follows the system of record.

</details>

### 3. Finding a card-fraud ring (scooter sharing)

Risk control wants to find "groups of accounts that share the same credit card or the same phone". An engineer wrote a five-level self-join in relational SQL, and it still misses some: some rings need six or seven hops to connect.

<details>
<summary>Suggested answer</summary>

This is a graph problem with paths of unknown length: accounts, cards, and devices are vertices, "used" is an edge, and what you want is the connected groups. A join with a fixed number of levels can only walk a fixed number of steps; too few levels miss rings, and too many blow up the row count.

The fix: organize the relationships between accounts, cards, and devices into an edge table and traverse with a recursive CTE (remember to handle cycles) or a graph database. More commonly, compute the connected groups periodically in a batch job and store each account's group ID for online queries. This graph is data derived from registration and payment events.

</details>

### 4. Does adding a column require downtime (logistics)

A merchant asks for a "preferred delivery window". The parcels table already has over 200 million rows, and the team worries that `ALTER TABLE` will lock the table for hours.

<details>
<summary>Suggested answer</summary>

When PostgreSQL adds a column whose default is a constant (or has no default), it changes only metadata and does not rewrite existing rows, so it finishes almost instantly; changing a type, or adding a default that differs per row, is what rewrites the whole table. The default algorithm for adding a column in MySQL 8.4 is also `INSTANT`.

What to watch for is the lock: `ALTER TABLE` still needs the strongest table lock briefly, and if a long-running transaction is ahead of it, it waits in the queue, and all later reads and writes queue behind it. The fix is to set `lock_timeout` first, so that if it cannot get the lock it gives up and retries instead of stalling the whole table.

Also, the `jsonb` column for raw orders is schema-on-read: old orders do not have this field, and the code that reads them has to handle that.

</details>

### 5. A member asks for their personal data to be deleted (e-wallet)

The wallet uses event sourcing, and events such as "member registered" and "phone changed" contain names and phone numbers. A member legally requests deletion of their personal data, but events are immutable.

<details>
<summary>Suggested answer</summary>

There are two common approaches:

- **Keep personal data out of events**: events carry only the member ID; the name and phone are stored somewhere else that can be modified and deleted, and are looked up during projection
- **Encrypt, then discard the key**: one key per member, and the personal data in events is encrypted with it; to delete, delete the key, and the ciphertext can never be read again

Either way, copies derived from the events must be handled too: projections, search indexes, reports, and backups. Think about deletion when designing the event format; adding it afterward is hard.

</details>

### 6. A merchant's GraphQL query takes down the database (logistics)

After the merchant API moved to GraphQL, a large merchant sent one query: the latest 1,000 orders, the parcels of each order, all scans of each parcel, and the driver of each scan. The database's connections were exhausted instantly.

<details>
<summary>Suggested answer</summary>

GraphQL lets the client decide the shape of the response, but behind every level of nested fields there can be a batch of database queries: 1,000 orders, thousands of parcels, tens of thousands of scans, and every level can be an N+1.

The server has to set its own limits: a cap on query depth and cost, mandatory pagination for lists, and batch loading to merge the queries of the same level (`@BatchMapping` in Spring for GraphQL, DataLoader). Permissions must also be checked per object, to make sure a merchant can only get its own parcels.

</details>

## Design: the e-wallet data model

Conditions (fictional):

- A member can have two kinds of accounts, NT$ (New Taiwan dollars, about 30 to the US dollar) and points, and can pay, transfer, and refund
- Every ledger entry must be auditable, and the system must be able to answer "what was the balance at a given point in time?"
- Member data varies by identity-verification level: the higher the level, the more data is required
- Risk control wants to find groups of accounts that share a device or card
- Merchants want a monthly sales report

Question: which model should the ledger, the member data, risk control, and reports each use? Which are systems of record and which are projections?

<details>
<summary>Suggested solution</summary>

**Ledger: double-entry bookkeeping entries**

- `transactions` has one row per transaction, and `entries` has at least two rows per transaction (which account is debited, which is credited); the entry amounts of one transaction sum to zero
- Entries are append-only and never modified; a correction is another entry in the opposite direction. This is the accounting version of event sourcing
- The balance is a projection: it is stored in the accounts table and updated in the same transaction as the entries, so a debit can be checked immediately
- "The balance at a point in time": sum the entries up to that time; when there are many entries, combine this with daily balance snapshots

**Member data: relational plus JSON**

- Fields that everyone has, such as member ID, phone, status, and verification level, use ordinary columns
- Verification data that exists only at certain levels goes in a JSON column, and the application checks its format by level
- Store personal data separately from other data, so that deletion does not have to touch the ledger

**Risk control: a graph derived from events**

- Organize the member-to-device and member-to-card relationships into an edge table and compute the connected groups periodically
- Switch to a graph database when you need live traversal online, or when the patterns keep getting more complex

**Reports: star schema**

- The fact table is payments, the dimensions are merchant, member segment, and date, in analytical storage

**When the conditions change**

- Supporting multiple currencies: record the currency on each entry; a currency exchange is itself a transaction with its own entries
- Risk control at payment time (within tens of milliseconds): group IDs and risk features must be precomputed and kept somewhere with very fast reads
- Audit requires proof that entries have not been tampered with: each entry carries the hash of the previous one, forming a chain

</details>

With the data model settled, the next question comes from the Driver App: the new version sends scan events with two extra fields, but some drivers will not have updated yet, so old and new formats will coexist for weeks. Next: [Encoding and Evolution](/en/post/ddia/encoding-evolution/), on data outliving code.

## References

- Martin Kleppmann and Chris Riccomini, [*Designing Data-Intensive Applications*, 2nd ed.](https://www.oreilly.com/library/view/designing-data-intensive-applications/9781098119058/), O'Reilly, 2026, Chapter 3 (further reading; community Chinese translation: [Chapter 3](https://ddia.vonng.com/ch3/))
- E. F. Codd, [A Relational Model of Data for Large Shared Data Banks](https://dl.acm.org/doi/10.1145/362384.362685), Communications of the ACM, 1970
- Ralph Kimball and Margy Ross, *The Data Warehouse Toolkit*, 3rd ed., Wiley, 2013
- PostgreSQL documentation: [WITH Queries (recursive queries)](https://www.postgresql.org/docs/current/queries-with.html), [ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html), [JSON Types](https://www.postgresql.org/docs/current/datatype-json.html)
- MySQL 8.4 Reference Manual: [Online DDL Operations](https://dev.mysql.com/doc/refman/8.4/en/innodb-online-ddl-operations.html)
- MongoDB documentation: [MongoDB Limits and Thresholds](https://www.mongodb.com/docs/manual/reference/limits/), [$lookup](https://www.mongodb.com/docs/manual/reference/operator/aggregation/lookup/)
- Google Cloud: [Spanner schema and data model](https://docs.cloud.google.com/spanner/docs/schema-and-data-model) (interleaved tables)
- [openCypher](https://opencypher.org/); ISO/IEC 39075:2024 [Information technology — Database languages — GQL](https://www.iso.org/standard/76120.html); ISO/IEC 9075-16:2023 [SQL Property Graph Queries (SQL/PGQ)](https://www.iso.org/standard/79473.html)
- W3C, [SPARQL 1.1 Query Language](https://www.w3.org/TR/sparql11-query/), 2013
- Martin Fowler, [Event Sourcing](https://martinfowler.com/eaaDev/EventSourcing.html), [CQRS](https://martinfowler.com/bliki/CQRS.html)
- [GraphQL Specification](https://spec.graphql.org/)
