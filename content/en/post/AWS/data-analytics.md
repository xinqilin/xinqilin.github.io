---
title: "Data Analytics: Choosing Among Athena and Glue, Lake Formation, Redshift, EMR, QuickSight, and OpenSearch"
description: "AWS SAA series Part 6-2: starting from a dashboard that scans every click record every 15 minutes, this post covers the data lake with Athena and Glue, Lake Formation permissions, Redshift, EMR, QuickSight, and OpenSearch, and how the exam asks about each."
sourceHash: "980733124d73"
---

> **AWS SAA series** Part 6-2 | Previous: [Messaging and Streaming](/en/post/aws/messaging-streaming/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [6-1 Messaging and Streaming](/en/post/aws/messaging-streaming/) (Firehose) and [4-1 S3](/en/post/aws/s3-storage/). For why columnar storage makes analytical queries cheap, see [Storage and Retrieval](/en/post/ddia/storage-retrieval/#columnar-storage) in the DDIA series; for how batch processing works, see [Batch Processing](/en/post/ddia/batch-processing/). This post covers only the AWS options.

## In brief

After 6-1, the tracking page's click records flow through Firehose into S3. To launch quickly, nobody turned on format conversion or compression, so every object is a batch of raw JSON.

```diagram
title: Scanning every click record every 15 minutes
actors: F Firehose | S S3 click logs | A Athena | D Dashboard
F -> S: Write raw JSON
D -> A: Query every 15 min
  The marketing team built a "parcel tracking views per city over the last 7 days" dashboard. It queries Athena directly and refreshes every 15 minutes.
A -> S: Read all objects [danger]
  The table has no partitions. The WHERE clause asks for only the last 7 days, but Athena still has to read every object to find out which ones fall in that window. JSON is stored row by row, so reading two fields still means reading whole rows.
note A: Billed per byte scanned [danger]
  Athena bills by the amount of data each query scans. The click records have piled up for half a year, every query scans all of it, 96 times a day. On the month-end bill, Athena is the biggest line item of the data platform.
note S: Parquet, partitioned by date [ok]
  The fix: turn on format conversion in Firehose to write Parquet partitioned by date; use partition projection in Athena so queries read only the needed dates and columns; set a per-query scan limit on the workgroup; and have the dashboard load results into SPICE once an hour.
```

- **S3 is the data lake, and Athena queries it directly with SQL**: it is serverless and billed by data scanned, so the goal is to make it scan less
- **Three ways to scan less**: a columnar format (Parquet, ORC), compression, and partitioning
- **Glue manages table definitions and ETL**: the Data Catalog lets Athena, Redshift Spectrum, and EMR see the same tables
- **When many teams share a data lake, hand permissions to Lake Formation**: column, row, and cell level
- **Use Redshift for fixed reports and large volumes of complex queries**; use EMR for existing Spark or Hadoop jobs
- **Use QuickSight for dashboards that people look at**, and OpenSearch for full-text search and log analytics

## Key ideas

### Who does what

| Service | What it is | When to use it |
|---|---|---|
| Athena | Queries S3 directly with standard SQL, serverless | Ad hoc queries, exploration, occasional reports |
| Glue | Data Catalog, crawlers, serverless Spark ETL | Defining tables, converting formats, cleaning, scheduled ETL |
| Lake Formation | Central governance and permissions for a data lake | Many teams or accounts share one data lake |
| Redshift | Petabyte-scale data warehouse with columnar storage | Fixed reports, complex joins, many concurrent users |
| EMR | Managed Hadoop, Spark, and other big data frameworks | Existing Spark/Hadoop jobs, or custom frameworks |
| QuickSight | BI dashboards | Charts for non-engineers |
| OpenSearch | Search and analytics engine | Full-text search, log analytics |
| Firehose, Kinesis | Streaming into the data lake (6-1) | Real-time or near-real-time data arriving |

### Athena

- **Pricing**: by bytes scanned per query, rounded up to the nearest MB, with a 10 MB minimum per query; a canceled query still pays for the part already scanned
- **Columnar formats**: Parquet and ORC read only the columns you need, compress each column with a suitable algorithm, and can skip blocks that do not match the filter
- **Partitioning**: put data under different prefixes by date, region, and so on, so a query reads only the matching partitions. When there are many partitions or they follow a regular pattern, use **partition projection** so Athena computes partition locations itself and you do not have to maintain a partition list
- **Converting formats**: use CTAS (`CREATE TABLE AS SELECT`) to write query results as Parquet, or use Glue ETL or Firehose format conversion
- **Workgroups**: separate the queries of different teams, and set a scan limit per query and for the whole workgroup; queries over the limit are canceled
- **Federated query**: query data sources other than S3, such as RDS and DynamoDB, through connectors (Lambda)

### Glue

- **Data Catalog**: the central store of table definitions (columns, format, location, partitions), shared by Athena, Redshift Spectrum, and EMR
- **Crawler**: scans S3 and other data sources, infers the schema, and creates or updates tables
- **ETL job**: serverless Spark, used to convert formats, clean, and merge data
- **Job bookmark**: records how far processing got, so a scheduled rerun handles only new data

### Lake Formation

Manages centrally who can see what in a data lake:

- **Fine-grained permissions**: column, row, and cell level; a data filter combines column and row restrictions
- **LF-Tags**: attach tags to databases, tables, and columns and grant permissions by tag; easier to manage than granting table by table when there are many tables
- **Cross-account sharing**: share data between accounts inside and outside the organization

### Redshift

- **A data warehouse with columnar storage**: analytical queries usually read few columns but many rows, and columnar storage makes them much faster (OLAP); online transactions (OLTP) still belong on RDS or Aurora
- **Provisioned and Serverless**: with provisioned, you pick the nodes; Serverless has no cluster to manage and charges only while in use
- **Redshift Spectrum**: queries data on S3 directly, with no need to load it first
- **Concurrency scaling**: automatically adds extra capacity when more users query at the same time
- **Zero-ETL integration**: automatically replicates from sources such as Aurora MySQL, Aurora PostgreSQL, RDS (MySQL, PostgreSQL, Oracle), and DynamoDB into Redshift, with no ETL of your own
- **Data sharing**: share live data across clusters and accounts without copying it
- **Availability**: automated snapshots are on by default and can be copied to another Region; an RA3 provisioned cluster can be deployed as Multi-AZ (SLA 99.99%, versus 99.9% for Single-AZ)

### EMR

- **Managed Hadoop, Spark, and other big data frameworks**, suited to moving existing jobs over
- **Node types**: the primary node manages the cluster; core nodes run HDFS and store data; task nodes only compute and store no data, so they often use Spot (3-1)
- **EMR Serverless**: no cluster to manage; you just submit jobs

### QuickSight

- **BI dashboards**, now Quick Sight within AWS Quick
- **SPICE**: an in-memory calculation engine; once data is imported, dashboards do not query the data source every time
- **Row-level security**: on the same dashboard, each person sees only the rows they are allowed to see (Enterprise edition)

### OpenSearch

- **A search and analytics engine**: full-text search and log analytics, with OpenSearch Dashboards built in
- **OpenSearch Serverless**: scales automatically on demand, with no cluster to manage
- **OpenSearch Ingestion**: a managed data collection pipeline; Firehose can also deliver data to OpenSearch

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Query data on S3 with SQL, no servers to manage | Athena |
| Athena is too expensive or too slow | Convert to Parquet/ORC, compress, partition |
| Limit each team's Athena usage | Workgroup scan limits |
| Automatically create table definitions for S3 data | Glue crawler; the table lives in the Data Catalog |
| Serverless ETL | Glue ETL job |
| A scheduled ETL must not reprocess old data | Glue job bookmark |
| Column- or row-level permissions on a data lake, cross-account sharing | Lake Formation |
| Petabyte-scale data warehouse, complex queries, BI reports | Redshift |
| Redshift must query historical data on S3 without loading it | Redshift Spectrum |
| Operational database data must reach the warehouse in near real time, with no ETL | Zero-ETL integration |
| Many concurrent Redshift users cause queuing | Concurrency scaling |
| Move existing Spark or Hadoop jobs | EMR (task nodes on Spot to save money) |
| Dashboards for the business side | QuickSight |
| Full-text search, log analytics and visualization | OpenSearch |
| Streaming data converted to Parquet and written to S3 | Firehose format conversion |

Common traps:

- **Using Redshift as an online transaction database**: it is built for analytics
- **Using Athena for frequent, fixed, heavy reports**: every query is billed by data scanned, so put fixed heavy reports on Redshift, or load the results into SPICE first
- **Assuming a WHERE clause reduces what Athena scans**: without partitions and a columnar format, it still reads everything
- **Managing column permissions for dozens of teams with IAM and bucket policies**: hand that to Lake Formation
- **Thinking you must run a Hadoop cluster yourself to run Spark**: Glue and EMR Serverless both need no cluster management

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Firehose format conversion on, writing Parquet partitioned by date | Queries read only the needed dates and columns | Conversion needs a table schema in the Glue Data Catalog; the old half year of data must be rewritten once with CTAS |
| Partition projection on the click-record table | One partition per day, very regular, so there is no need to run a crawler or add partitions every day | Changing the partition scheme means changing the table settings |
| One Athena workgroup per team, with a 1 TB scan limit per query | A badly written query is canceled before it burns money | A team that truly needs a large query has to ask separately |
| The marketing dashboard moves to QuickSight, loading into SPICE once an hour | Viewing the dashboard no longer triggers Athena queries | Data can be up to an hour old |
| Row-level security on the depot managers' dashboard | Each manager sees only their own depot | The permission mapping table must be updated when people change roles |
| The location data exported daily in 5-2 is converted to Parquet by a Glue ETL job with job bookmarks on | The export format is poor for querying; the bookmark makes each day process only the new export | One more scheduled job to monitor |
| Data lake permissions go to Lake Formation: only the support supervisor can see the recipient phone number column, and an e-commerce partner's analytics account sees only its own orders (row level) | Macie in 1-3 already found full phone numbers in debug logs; permissions live in one place | A new permission model to learn |
| Finance reconciliation moves to Redshift Serverless, replicated from Aurora PostgreSQL with zero-ETL | The reconciliation queries from 5-1 no longer run on a replica of the production database; Serverless is used heavily only at month end | A usage limit must be set so queries cannot run away |
| No EMR | There are no existing Spark or Hadoop jobs, and Glue is enough | None |
| No OpenSearch | Support looks up parcels by tracking number and the last three digits of the phone number; log analytics uses CloudWatch Logs Insights (7-1) | None |

## Practice questions

### 1. Ad hoc log queries (Domain 3)

A team occasionally needs to query ALB access logs stored in S3 with SQL to troubleshoot problems, only a few times a month. They do not want to build or manage any servers, and cost must be as low as possible. What should they use?

- A. Amazon Athena
- B. An Amazon Redshift provisioned cluster
- C. An Amazon EMR cluster
- D. Load the logs into RDS and query them there

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Athena queries S3 directly with SQL, is serverless, and charges only for the queries you actually run.

- B, C: a cluster costs money even when no queries are running
- D: it requires moving the data, and a database is a poor place to store large volumes of logs

</details>

### 2. Reducing Athena costs (Domain 4, choose two)

A company uses Athena to query CSV files on S3. Almost every query looks only at the last few days of data and uses only a few of the 50 columns. Athena costs keep rising. Which two things should they do? (Choose two.)

- A. Add `LIMIT 100` to the queries
- B. Partition by date
- C. Move the data to S3 Glacier Flexible Retrieval
- D. Switch to a larger Athena workgroup
- E. Convert the data to Parquet

<details>
<summary>Answer and explanation</summary>

**Answer: B, E**

Parquet reads only the needed columns, and partitioning lets queries read only the needed dates. Both directly reduce the amount scanned.

- A: `LIMIT` only restricts the number of rows returned; without partitions and a columnar format, a query may still scan a large amount of data
- C: Athena cannot query objects in Glacier Flexible Retrieval directly
- D: workgroups are not priced by size and do not reduce the amount scanned

</details>

### 3. An enterprise reporting platform (Domain 3)

A retail company wants to build a data warehouse holding hundreds of TB of sales data. Hundreds of analysts run complex multi-table join queries every day, and a BI tool connects to it. What should they use?

- A. Amazon Athena
- B. Amazon Redshift
- C. Amazon RDS for PostgreSQL
- D. Amazon DynamoDB

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Redshift is a columnar data warehouse designed for large analytical queries, and suits fixed reports, complex joins, and many concurrent queries.

- A: suited to ad hoc queries; for large, fixed, heavy queries it is billed by data scanned, and both cost and performance fall short of a data warehouse
- C: an online transaction database, not suited to analytics over hundreds of TB
- D: a key-value database that does not support complex joins

</details>

### 4. Permissions on sensitive columns (Domain 1)

A data lake holds customer data that dozens of teams query with Athena. Only the compliance team may see the national ID number and phone number columns, while other teams can query the other columns of the same table. The company wants to manage these permissions centrally. What should they do?

- A. Each team builds a copy of the data without the sensitive columns
- B. Use Lake Formation to set column-level permissions
- C. Deny access by column in the bucket policy
- D. Use KMS to create a different key for the sensitive columns

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Lake Formation can centrally grant column-, row-, and cell-level permissions, so the same table shows different columns to different teams.

- A: copies are hard to keep in sync, and storage costs double
- C: a bucket policy governs objects and does not know about the columns inside a file
- D: S3 encryption works per object and cannot encrypt only some columns inside a file

</details>

### 5. Moving Spark jobs (Domain 4)

A company has an on-premises Hadoop cluster that runs dozens of Spark jobs every night, each taking a few hours. It wants to move to AWS with the fewest code changes and low cost, and interrupted jobs can be rerun. What should it do?

- A. Run them on EMR, with On-Demand core nodes and Spot task nodes
- B. Rewrite everything as Lambda functions
- C. Run them on Redshift
- D. Install Hadoop on EC2 yourself and use On-Demand for everything

<details>
<summary>Answer and explanation</summary>

**Answer: A**

EMR runs existing Spark jobs with almost no changes; task nodes hold no HDFS data, so a Spot interruption affects only computation, which makes Spot a good way to save money.

- B: everything must be rewritten, and Lambda has an execution time limit
- C: Redshift is a data warehouse and does not run Spark jobs
- D: you operate the cluster yourself, and all On-Demand costs more

</details>

### 6. Search and logs (Domain 3)

An e-commerce site needs full-text search on its product pages, with fuzzy matching and relevance ranking. The operations team also needs to analyze application logs in real time and present them as charts. What should they use?

- A. Amazon Athena
- B. Amazon DynamoDB
- C. Amazon Redshift
- D. Amazon OpenSearch Service

<details>
<summary>Answer and explanation</summary>

**Answer: D**

OpenSearch is a search and analytics engine that provides full-text search, relevance ranking, and log analytics, with Dashboards built in.

- A: suited to SQL queries on S3, not a search engine
- B: can only look up by key
- C: a data warehouse; it does not provide full-text search or relevance ranking

</details>

### 7. Adding historical data to the warehouse (Domain 4)

A company's Redshift cluster holds the most recent year of data. Historical data older than three years is stored in S3 as Parquet and is rarely queried. Analysts occasionally need to query this year's data together with the historical data. Cost must be as low as possible. What should they do?

- A. Load all the historical data into Redshift
- B. Use Glue to copy the historical data into Redshift each time it is needed, and delete it after the query
- C. Use Redshift Spectrum to query the historical data on S3 directly
- D. Export this year's data to S3 as well and switch entirely to Athena

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Spectrum lets Redshift queries read data on S3 directly, so the historical data does not need to be loaded and does not take up cluster storage.

- A: rarely queried data takes up cluster storage, which costs more
- B: moving data every time is slow and tedious
- D: this year's reports still need the performance of a data warehouse

</details>

### 8. Operational data into the warehouse (Domain 3)

An Aurora MySQL database supports an online order system. The business team wants to analyze near-real-time order data in Redshift, but the development team does not want to build or maintain any ETL pipeline. What should they do?

- A. Write a Lambda function that queries Aurora every minute and writes to Redshift
- B. Export an Aurora snapshot to S3 every hour, then load it with COPY
- C. Have the business team query the Aurora read replica directly
- D. Create a zero-ETL integration from Aurora to Redshift

<details>
<summary>Answer and explanation</summary>

**Answer: D**

A zero-ETL integration automatically replicates Aurora data to Redshift, so there is no pipeline to write or maintain.

- A: you write and maintain the sync logic yourself, and it can easily miss data
- B: not real time, and the export and load process must be maintained
- C: workable, but it is not Redshift, and complex analytics would also slow down the replica

</details>

Now the data can be analyzed. Next is making the whole platform visible and automatically managed: which service has slowed down, who changed which setting, and whether a configuration has drifted from the standard. Next post: [Monitoring and Automation](/en/post/aws/monitoring-automation/).

## References

- Amazon Athena User Guide: [What is Amazon Athena?](https://docs.aws.amazon.com/athena/latest/ug/what-is.html), [Columnar storage formats](https://docs.aws.amazon.com/athena/latest/ug/columnar-storage.html), [Partitioning data](https://docs.aws.amazon.com/athena/latest/ug/partitions.html), [Partition projection](https://docs.aws.amazon.com/athena/latest/ug/partition-projection.html), [CTAS](https://docs.aws.amazon.com/athena/latest/ug/ctas.html), [Workgroup data usage controls](https://docs.aws.amazon.com/athena/latest/ug/workgroups-manage-queries-control-costs.html), [Data source connectors](https://docs.aws.amazon.com/athena/latest/ug/connect-to-a-data-source.html); [Amazon Athena pricing](https://aws.amazon.com/athena/pricing/)
- AWS Glue Developer Guide: [What is AWS Glue?](https://docs.aws.amazon.com/glue/latest/dg/what-is-glue.html), [Components](https://docs.aws.amazon.com/glue/latest/dg/components-overview.html), [Job bookmarks](https://docs.aws.amazon.com/glue/latest/dg/monitor-continuations.html)
- AWS Lake Formation Developer Guide: [What is AWS Lake Formation?](https://docs.aws.amazon.com/lake-formation/latest/dg/what-is-lake-formation.html)
- Amazon Data Firehose Developer Guide: [Record format conversion](https://docs.aws.amazon.com/firehose/latest/dev/record-format-conversion.html), [Dynamic partitioning](https://docs.aws.amazon.com/firehose/latest/dev/dynamic-partitioning.html), [Data transformation](https://docs.aws.amazon.com/firehose/latest/dev/data-transformation.html)
- Amazon Redshift: [What is Amazon Redshift?](https://docs.aws.amazon.com/redshift/latest/mgmt/welcome.html), [Columnar storage](https://docs.aws.amazon.com/redshift/latest/dg/c_columnar_storage_disk_mem_mgmnt.html), [Redshift Serverless](https://docs.aws.amazon.com/redshift/latest/mgmt/serverless-whatis.html), [Redshift Spectrum](https://docs.aws.amazon.com/redshift/latest/dg/c-using-spectrum.html), [Concurrency scaling](https://docs.aws.amazon.com/redshift/latest/dg/concurrency-scaling.html), [Zero-ETL integrations](https://docs.aws.amazon.com/redshift/latest/mgmt/zero-etl-using.html), [Data sharing](https://docs.aws.amazon.com/redshift/latest/dg/datashare-overview.html), [Snapshots](https://docs.aws.amazon.com/redshift/latest/mgmt/working-with-snapshots.html), [Multi-AZ deployments](https://docs.aws.amazon.com/redshift/latest/mgmt/managing-cluster-multi-az.html)
- Amazon EMR: [What is Amazon EMR?](https://docs.aws.amazon.com/emr/latest/ManagementGuide/emr-what-is-emr.html), [Node types](https://docs.aws.amazon.com/emr/latest/ManagementGuide/emr-master-core-task-nodes.html), [EMR Serverless](https://docs.aws.amazon.com/emr/latest/EMR-Serverless-UserGuide/emr-serverless.html)
- AWS Quick: [What is AWS Quick?](https://docs.aws.amazon.com/quicksight/latest/user/welcome.html), [SPICE](https://docs.aws.amazon.com/quicksight/latest/user/spice.html), [Row-level security](https://docs.aws.amazon.com/quicksight/latest/user/restrict-access-to-a-data-set-using-row-level-security.html)
- Amazon OpenSearch Service: [What is OpenSearch Service?](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/what-is.html), [OpenSearch Serverless](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/serverless.html), [OpenSearch Ingestion](https://docs.aws.amazon.com/opensearch-service/latest/developerguide/ingestion.html)
- DDIA series: [Storage and Retrieval](/en/post/ddia/storage-retrieval/), [Batch Processing](/en/post/ddia/batch-processing/)
