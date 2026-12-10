---
title: "Relational Databases: RDS Multi-AZ and Read Replicas, Backup and Restore, Aurora Architecture and Global Database"
description: "AWS SAA series Part 5-1: starting from a read replica that fell three minutes behind during the November 11 shopping festival, this post covers RDS Multi-AZ and read replicas, backups and point-in-time restore, RDS Proxy, and Aurora's architecture and Global Database."
sourceHash: "da254819bc7c"
---

> **AWS SAA series** Part 5-1 | Previous: [Block and File Storage](/en/post/aws/block-file-storage/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [3-2 Containers and Serverless](/en/post/aws/containers-serverless/) (where RDS Proxy comes from). For the principles of synchronous and asynchronous replication and failover, see [Replication](/en/post/ddia/replication/) in the DDIA series; for the ways a read can return stale data, see [Replication Lag](/en/post/systemdesign/replication-lag/) in the System Design series. This post covers only the AWS options.

## In brief

The order database is RDS for PostgreSQL in a Multi-AZ deployment: one primary node, plus a standby node in another AZ that is replicated synchronously. A week before Double 11 (the November 11 online shopping festival), read traffic from the tracking page and the Driver App is five times normal, and the primary's CPU reaches 80%.

```diagram
title: On Double 11 night, drivers see three-minute-old data
actors: D Driver App | A Orders API | P Primary | R Read replica | F Finance report
F -> R: Month-long recon
  The team added two read replicas and pointed every read-only API at them. The Multi-AZ standby cannot serve reads, so it takes no load off the primary. At 9 p.m., finance runs a full month of reconciliation queries on one of the replicas.
note R: Replica lag climbs to 3 minutes [danger]
  Read replicas replicate asynchronously. The replica is busy with the big query and cannot keep up replaying the primary's changes, so the CloudWatch ReplicaLag metric climbs to three minutes.
D -> A: Mark delivered
A -> P: Write status [ok]
D -> A: Refresh today's tasks
A -> R: Read task list
R --> D: Still "In transit" [danger]
  The driver has just tapped delivered, but the list still shows in transit. Many drivers think it did not go through and tap again, so recipients get two delivery notifications. The tracking page is stuck on in transit too, and the support phones keep ringing.
note A: Read own writes from primary [ok]
  The fix: data a driver has just written is always read from the primary, the delivery API becomes idempotent, and reports move to a dedicated replica. After Double 11, the order database moves to Aurora PostgreSQL, where replicas share the same storage and lag is usually well under 100 milliseconds.
```

- **Multi-AZ is for high availability; read replicas are for read scaling**: the distinction this post is most often tested on
- **The Multi-AZ standby cannot serve reads**: replication is synchronous and failover is automatic; for a standby that can serve reads, use a Multi-AZ DB cluster or Aurora
- **Read replicas are asynchronous**: they can return stale data, they do not fail over automatically, and after promotion they become standalone databases
- **A restore always creates a new instance**: neither point-in-time restore nor snapshot restore overwrites the original database
- **Aurora storage keeps six copies across three AZs**: replicas share the storage, up to 15 of them, and failover is faster than RDS
- **For a cross-Region relational database, use Aurora Global Database**: replication lag is usually under one second

## Key ideas

### What RDS does for you

RDS supports MySQL, PostgreSQL, MariaDB, Oracle, SQL Server, and Db2; Aurora counts as a separate engine. Managed means:

- **AWS handles**: patching of the hardware, operating system, and database engine (in the maintenance window you specify), automated backups, failure detection and failover for Multi-AZ, and automatic storage scaling
- **You handle**: the schema, queries and indexes, parameter groups, security groups, when to upgrade the major version, and the encryption choice
- **No access to the host**: to reach the operating system, use **RDS Custom** (Oracle and SQL Server only), or install the database yourself on EC2

Multi-AZ maintenance patches the standby first, fails over to it, and then patches the old primary, so there is only one short failover, usually under a minute.

### High availability and read scaling

| | Multi-AZ (instance) | Multi-AZ DB cluster | Read replica | Aurora replica |
|---|---|---|---|---|
| Purpose | High availability | High availability plus read offloading | Read offloading; also disaster recovery when cross-Region | Both |
| Replication | Synchronous | Semisynchronous | Asynchronous | Shared storage, lag usually well under 100 milliseconds |
| Can the standby serve reads | No | Yes, two readers | Yes | Yes |
| Failover | Automatic, DNS points to the new primary | Automatic, usually within 35 seconds | Not automatic; manually promote to a standalone database, irreversible | Automatic, usually within 60 seconds, often within 30 seconds |
| Count | One standby | One writer, two readers, in three AZs | Up to 15 per source | Up to 15 |
| Cross-Region | No | No | Yes | Use Global Database |

Details about read replicas:

- **The source must have automated backups on** (retention period greater than 0) before you can create a read replica
- **A replica can itself be Multi-AZ**
- **The ReplicaLag metric** shows how many seconds the replica is behind; the application must tolerate stale reads, and data just written should be read from the primary
- **Encryption must match**: an unencrypted database cannot have an encrypted replica; a cross-Region replica uses a KMS key in the destination Region

### Backup and restore

| | Automated backup | Manual snapshot |
|---|---|---|
| Retention | 0 to 35 days (0 turns it off; the console default is 7 days) | Until you delete it |
| Restore | Point-in-time restore to any moment within the retention period; transaction logs are uploaded every 5 minutes | Restore to the moment of the snapshot |
| Cross-Region, cross-account | Automated backups can be replicated to another Region | Can be copied to other Regions and shared with other accounts (encrypted ones need a customer managed key, see 1-2) |

**A restore always creates a new instance**, with a new endpoint, so the application's connection settings must change. To manage backups for many services and accounts in one place, use AWS Backup (7-2).

### Connections, authentication, and upgrades

- **RDS Proxy**: maintains a connection pool that applications with many short-lived connections (such as Lambda) share; it cuts failover time of a Multi-AZ instance by up to 66%; it can enforce IAM authentication, and the database password lives in Secrets Manager
- **IAM database authentication**: supported for MariaDB, MySQL, and PostgreSQL; you log in with a token generated from a role, valid for 15 minutes, so the application does not store a password
- **Encryption is decided at creation**: to encrypt an existing unencrypted database, copy a snapshot with encryption on and restore it (1-2)
- **Blue/Green Deployments**: clones the production environment for an upgrade or schema change, then switches over after you validate it; the switchover usually takes under a minute with no data loss; supported for RDS for MariaDB, MySQL, and PostgreSQL
- **Storage autoscaling**: grows the storage automatically when it is running low

### Aurora

**Storage and replicas**:

- Data is spread across three AZs, six copies in all; cluster storage grows automatically, up to 256 TiB depending on the engine version (the figure that often appears in exam questions is 128 TiB)
- Up to 15 Aurora replicas share the same storage as the primary, so a replica does not replay the full data on its own, and lag is usually well under 100 milliseconds
- On failure, a replica is promoted to primary by **promotion tier** (0 is first, 15 is last); with no replica, the primary is rebuilt in the same AZ, usually within 10 minutes

**Endpoints**:

| Endpoint | Connects to | Used for |
|---|---|---|
| Cluster endpoint | The current primary | Writes |
| Reader endpoint | All replicas, with connections spread across them | General reads |
| Custom endpoint | A set of instances you choose | Isolating reports and analytics on specific replicas |
| Instance endpoint | A single instance | Diagnostics |

**Other features**:

- **Aurora Serverless v2**: scales capacity automatically in ACUs (about 2 GiB of memory plus the matching CPU) and can drop to 0 ACU and pause automatically; one cluster can mix serverless and regular instances. Serverless v1 has been retired
- **Global Database**: one primary Region and up to 10 secondary Regions, with replication lag usually under one second; use switchover for a planned switch and failover when the primary Region fails; a secondary Region can enable write forwarding, which sends writes on to the primary Region
- **Aurora Auto Scaling**: adds and removes replicas with load, without affecting the primary
- **Cloning**: copy-on-write, so you get a copy of the database for testing without copying the data, and it takes no extra space at first
- **Backtrack**: rewinds the database to an earlier point in time without a restore; Aurora MySQL only, up to 72 hours, and it must be enabled when the cluster is created
- **I/O-Optimized**: when I/O charges are more than 25% of the total Aurora bill, I/O-Optimized is cheaper

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| The database must fail over automatically when an AZ fails | Multi-AZ |
| Too many reads, the primary cannot keep up | Read replica; point the read queries at the replica |
| Reports or analytics slow down production | Read replica (Aurora: a custom endpoint for a dedicated replica) |
| High availability, and the standby must also take reads | Multi-AZ DB cluster or Aurora |
| Cross-Region disaster recovery with an RPO measured in seconds | Aurora Global Database |
| Cross-Region reads, or cross-Region disaster recovery for RDS | Cross-Region read replica, promoted in a disaster |
| Data deleted by mistake, need to go back a few hours | Point-in-time restore (creates a new instance); Aurora MySQL can use Backtrack |
| A dev/test database used only during working hours | Aurora Serverless v2 (can drop to 0 ACU) |
| Unpredictable load that varies a lot | Aurora Serverless v2 |
| Lambda connections flood the database | RDS Proxy |
| Do not want to store the database password in the application | IAM database authentication, or Secrets Manager |
| Major version upgrade with the shortest downtime | Blue/Green Deployments |
| Need access to the operating system | RDS Custom (Oracle, SQL Server) or EC2 |
| Read load varies and the replica count should adjust automatically | Aurora Auto Scaling |
| Quickly copy production data for testing | Aurora Cloning |

Common traps:

- **Using a read replica for high availability**: it does not fail over automatically, and because it is asynchronous it can lose the last few seconds of writes
- **Sending reads to the Multi-AZ standby**: the standby cannot serve reads
- **Thinking Multi-AZ can span Regions**: it stays within one Region
- **Thinking a restore overwrites the original database**: it is always a new instance with a new endpoint
- **Turning on encryption for an existing database directly**: not possible; go through a snapshot
- **Answering with DynamoDB or Redshift for an online system that needs SQL transactions**: use RDS or Aurora for online transactions; Redshift is for analytics (6-2)

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Data a driver has just written (today's tasks, a just-delivered parcel) is read from the primary; other reads go to replicas | Replicas are asynchronous, and a driver's own writes must be readable | Part of the read load returns to the primary |
| The delivery API becomes idempotent, deduplicating by order number plus event type ([Idempotency Key](/en/post/systemdesign/idempotency-key/)) | Repeated taps and retries never resend a notification | One more deduplication table |
| Alarm when ReplicaLag exceeds 30 seconds (7-1) | This time support agents noticed first | None |
| Move to Aurora PostgreSQL after Double 11: create an Aurora read replica from RDS, and once its lag reaches zero, stop writes and cut over | Replicas share storage, so lag is low and failover is fast; storage grows automatically | Writes must stop for a short time during the cutover; billing works differently and must be re-estimated |
| The Aurora cluster has one writer and two readers across three AZs; writes use the cluster endpoint and reads use the reader endpoint | When any one AZ fails, a reader can take over | The cost of three instances |
| Finance reports use a custom endpoint pointing at one larger reader, with its promotion tier set to the lowest priority | Reports do not slow down online reads; on failure it is not chosen as the primary | One more instance; in the long run the reports still need to move to a data warehouse (6-2) |
| During Double 11, Aurora Auto Scaling runs 2 to 6 replicas, and the minimum is raised by hand before the event | Scaling takes minutes, so adding replicas after the metric rises would be too late | Pay from before the peak |
| Keep RDS Proxy (3-2) | Lambda connections share the pool, and a failover does not wait for every connection to be rebuilt | The cost of the proxy |
| Automated backups kept 35 days; a daily snapshot copied to the backup account (4-1) | An accidental delete can be restored to a point in time; if the production account is compromised, another copy remains | Snapshot storage charges |
| Before a major version upgrade, clone a copy and run tests on it | Production data is available quickly, with no snapshot restore | Data written after the clone is charged for storage |
| Staging uses Aurora Serverless v2 with a minimum of 0 ACU | Nobody uses it at night or on weekends | The first request after a pause waits for resume |
| Start with Aurora Standard and watch the share of I/O charges | I/O-Optimized pays off only when I/O is 25% or more of the cost | The bill must be checked regularly |
| Cross-Region (Osaka) disaster recovery is left to 7-2 | Decide RPO and RTO first, then choose Global Database or cross-Region backup | None |

## Practice questions

### 1. Automatic failover when an AZ fails (Domain 2)

An online shopping site uses a single-instance Amazon RDS for MySQL database. The company requires that the database fail over automatically when an AZ fails, with no loss of committed transactions and the least operational effort. What should it do?

- A. Create a read replica and promote it manually on failure
- B. Take a snapshot every hour and restore it on failure
- C. Convert to a Multi-AZ deployment
- D. Create a cross-Region read replica

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Multi-AZ replicates synchronously to a standby in another AZ and fails over automatically, so committed transactions are not lost.

- A: failover is manual, and asynchronous replication can lose the last writes
- B: up to an hour of data can be lost, and the restore is slow
- D: also asynchronous and manual, and it is meant for cross-Region use

</details>

### 2. Reports slow down production (Domain 3)

An RDS for PostgreSQL database supports an online ordering system. Every afternoon, the sales department runs large report queries that slow the online system. The reports can tolerate data a few minutes old. Cost must be lowest and changes minimal. What should it do?

- A. Create a read replica and point the report queries at the replica's endpoint
- B. Increase the primary's instance class
- C. Convert to Multi-AZ and point the reports at the standby
- D. Move the data to DynamoDB

<details>
<summary>Answer and explanation</summary>

**Answer: A**

A read replica offloads reads, and the reports can tolerate replication lag.

- B: more expensive, and the reports still compete with the online system for resources
- C: the standby of a Multi-AZ (instance) deployment cannot serve reads
- D: a large change, and DynamoDB is not suited to report queries either

</details>

### 3. Cross-Region disaster recovery (Domain 2)

A financial services company runs its trading system on Aurora MySQL in Tokyo. Regulation requires a database in another Region that can take over, with an RPO measured in seconds and an RTO within minutes. What should it do?

- A. Copy a snapshot to Osaka every hour
- B. Add three more Aurora replicas in Tokyo
- C. Create a secondary cluster of an Aurora Global Database in Osaka
- D. Turn on Backtrack

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Global Database replication lag is usually under one second, and when the primary Region fails, the secondary cluster can be failed over to become the primary.

- A: the RPO is one hour, and the restore takes time too
- B: all in the same Region, so a Region-level failure is not covered
- D: Backtrack rewinds time and has nothing to do with cross-Region

</details>

### 4. A database used only during working hours (Domain 4)

An internal tool's database is used only during weekday working hours and sits completely idle at night and on weekends; the daytime load is also hard to predict. The company wants the lowest database cost without writing its own start/stop schedule. What should it use?

- A. Regular Aurora instances with a Reserved Instance purchase
- B. RDS for MySQL with two read replicas
- C. An RDS Multi-AZ DB cluster
- D. Aurora Serverless v2 with the minimum capacity set to 0 ACU

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Serverless v2 adjusts capacity to the load and, when idle, can drop to 0 ACU and pause automatically.

- A: Reserved Instances suit steady, around-the-clock load; you pay for them while idle
- B, C: both are fixed instances that are billed while idle, and they cost more

</details>

### 5. Data deleted by mistake (Domain 2)

At 2 p.m., an engineer mistakenly runs a `DELETE` against a production RDS for PostgreSQL database and removes most of the rows in one table. The database has automated backups on (7-day retention) and Multi-AZ, plus one read replica. How should the data be recovered?

- A. Use point-in-time restore to create a new instance restored to 1:59 p.m., then move that table's data back into the production database
- B. Promote the read replica
- C. Trigger a Multi-AZ failover so the standby takes over
- D. Restore the production database in place to 1:59 p.m.

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Point-in-time restore creates a new instance and can restore to any moment within the retention period; you then move the data back from the new instance.

- B, C: the standby and the replica have both already replicated that `DELETE`
- D: an RDS restore does not overwrite the original instance

</details>

### 6. Isolating analytics queries (Domain 3)

An Aurora PostgreSQL cluster has one writer and four replicas, and the application reads through the reader endpoint. The data team starts running analytics queries on the replicas, and the application's read latency becomes erratic. What should it do?

- A. Point the analytics queries at the cluster endpoint
- B. Create a custom endpoint that includes only two replicas dedicated to analytics; the application switches to another custom endpoint that includes only the other replicas
- C. Replace all the replicas with a larger instance class
- D. Turn on Aurora Global Database

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A custom endpoint limits connections to a chosen set of instances, so analytics and application reads no longer land on the same instance.

- A: the cluster endpoint is the primary, so analytics queries would slow down writes
- C: more expensive, and the two kinds of reads are still mixed together
- D: unrelated to isolating reads

</details>

### 7. A read traffic spike (Domain 3, choose two)

A news site uses Aurora MySQL. During breaking news, read traffic jumps tenfold within minutes, and is low the rest of the time. The company wants to handle the peaks automatically without keeping many instances running all the time. Which two things should it do? (Choose two.)

- A. Configure Aurora Auto Scaling to add and remove replicas based on CPU or connections
- B. Convert to an RDS Multi-AZ (instance) deployment
- C. Switch the application's reads to the cluster endpoint
- D. Change the writer to the largest instance class
- E. Switch the application's reads to the reader endpoint

<details>
<summary>Answer and explanation</summary>

**Answer: A, E**

Auto Scaling adds and removes replicas automatically; the reader endpoint spreads connections across all replicas, and newly added replicas automatically get a share of the traffic.

- B: the standby cannot serve reads, so it does not help with a read spike
- C: the cluster endpoint connects only to the primary, so added replicas would go unused
- D: keeping the largest instance running all the time wastes money in normal periods

</details>

### 8. Major version upgrade (Domain 2)

A company is upgrading RDS for MySQL to a new major version. It wants to validate on a copy of the production data first, with the shortest downtime at cutover and no data loss. What should it do?

- A. Run the major version upgrade directly on the production database
- B. Promote a read replica, then upgrade it
- C. Restore a snapshot, upgrade it, and after validation point the application at it
- D. Use RDS Blue/Green Deployments

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Blue/Green Deployments creates a continuously synchronized copy of the environment, where you upgrade and validate; the switchover usually takes under a minute with no data loss.

- A: downtime during the upgrade, and no way back if something goes wrong
- B: after promotion it no longer synchronizes, so later writes are lost in the same way
- C: writes made after the snapshot are lost and must be backfilled separately

</details>

Orders and billing stay in the relational database, but some data is accessed in a completely different way: a position record every 10 seconds from every vehicle, and tens of thousands of reads per second on the tracking page. Next: [DynamoDB and Caching](/en/post/aws/dynamodb-caching/).

## References

- Amazon RDS User Guide: [Multi-AZ DB instance deployments](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html), [Multi-AZ DB cluster deployments](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/multi-az-db-clusters-concepts.html), [Working with read replicas](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReadRepl.html), [Creating a read replica](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReadRepl.Create.html), [Monitoring read replication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReadRepl.Monitoring.html), [Backup retention period](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_WorkingWithAutomatedBackups.BackupRetention.html), [Restoring to a specified time](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIT.html), [Replicating automated backups to another Region](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ReplicateBackups.html), [Amazon RDS Proxy](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy.html), [IAM database authentication](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.IAMDBAuth.html), [Blue/Green Deployments](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/blue-green-deployments-overview.html), [Encrypting Amazon RDS resources](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.Encryption.html), [Maintaining a DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_UpgradeDBInstance.Maintenance.html), [Amazon RDS Custom](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-custom.html), [Storage autoscaling](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_PIOPS.Autoscaling.html)
- Amazon Aurora User Guide: [Aurora storage and reliability](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Overview.StorageReliability.html), [Replication with Aurora](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Replication.html), [High availability for Aurora](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Concepts.AuroraHighAvailability.html), [Endpoint connections](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Overview.Endpoints.html), [Aurora Serverless v2](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-serverless-v2.html), [Aurora Global Database](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/aurora-global-database.html), [Backtracking](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraMySQL.Managing.Backtrack.html), [Cloning a volume](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Managing.Clone.html), [Migrating to Aurora PostgreSQL](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/AuroraPostgreSQL.Migrating.html), [Aurora Auto Scaling](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/Aurora.Integrating.AutoScaling.html)
- DDIA series: [Replication](/en/post/ddia/replication/); System Design series: [Replication Lag](/en/post/systemdesign/replication-lag/), [Idempotency Key](/en/post/systemdesign/idempotency-key/)
