---
title: "Disaster Recovery and Migration: RPO and RTO, Four DR Strategies, AWS Backup, and the 7 Rs with MGN, DMS, DataSync, and Transfer Family"
description: "AWS SAA series Part 7-2: starting from a first disaster drill that took 19 hours, this post covers RPO and RTO, the four DR strategies, AWS Backup, the 7 Rs migration strategies, and the tools MGN, DMS, DataSync, and Transfer Family."
sourceHash: "713fdd2fe2c2"
---

> **AWS SAA series** Part 7-2 | Previous: [Monitoring and Automation](/en/post/aws/monitoring-automation/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [2-2 DNS, Edge, and Hybrid Connectivity](/en/post/aws/dns-edge-hybrid/) (Route 53 failover, dedicated connections) and [5-1 Relational Databases](/en/post/aws/relational-databases/) (Aurora Global Database). For the principles of redundancy and failover, see [Redundancy, Failover, and Disaster Recovery](/en/post/systemdesign/redundancy-failover-dr/) in the System Design series; this post covers only the AWS options.

## In brief

Post 5-1 left cross-Region disaster recovery for this post. Before deciding how much to spend, the team ran a drill: assume the whole Tokyo Region is unavailable, and restore orders and parcel tracking in Osaka within 4 hours. Everyone assumed that having backups was enough.

```diagram
title: The first disaster drill: 19 hours to recover in Osaka
actors: O Drill lead | B Tokyo backups | K KMS | X Osaka
O -> B: Find latest snapshot
  Aurora has a daily snapshot, and 4-1 also replicated the photos to the backup account.
note B: Snapshots and AMIs only in Tokyo [danger]
  First finding: the snapshots were indeed copied to the backup account, but the backup account's resources are also in Tokyo. The AMIs and the ECR images exist only in Tokyo as well.
O -> K: Decrypt snapshot in Osaka
K --> O: Key only in Tokyo [danger]
  Second finding: the snapshots are encrypted with a customer managed key in Tokyo. A KMS key belongs to a single Region, so copying an encrypted snapshot to Osaka requires naming a key in Osaka, and that step can only be done while Tokyo still works. The drill could make up for it only because Tokyo was in fact still up.
O -> X: Deploy CloudFormation
X --> O: AZ names and AMI IDs hardcoded [danger]
  Third finding: the template hardcodes Tokyo's AZ names and AMI IDs. Fixing the template, rebuilding the images, and waiting for the snapshot copy took the drill 19 hours.
note X: Prepared in Osaka ahead of time [ok]
  The fix: the order database moves to Aurora Global Database, so Osaka always has a copy (pilot light); AWS Backup copies the other data to Osaka every day; images and templates can be deployed in both Regions; and a drill runs every quarter.
```

- **RPO is how much data you can lose, RTO is how long you can be down**: set both numbers from the business first, then pick a strategy
- **The four strategies trade cost against recovery time**: backup and restore is the cheapest and slowest; pilot light keeps data in the other Region all the time; warm standby runs a scaled-down but complete environment; multi-site active/active is the most expensive, with recovery time close to zero
- **Cross-Region recovery must be prepared in advance**: snapshots, AMIs, images, KMS keys, and templates are too late to copy once the disaster has happened
- **AWS Backup manages backups centrally**: it copies across accounts and Regions, and Vault Lock makes backups undeletable
- **Classify before migrating**: the 7 Rs decide how each system moves, then pick tools such as MGN, DMS, DataSync, or Transfer Family

## Key ideas

### RPO and RTO

- **RPO (Recovery Point Objective)**: the longest acceptable time from the last recovery point to the disaster; in other words, the most data, measured in time, that you can lose
- **RTO (Recovery Time Objective)**: the longest acceptable time from the service interruption to recovery

The smaller the two numbers, the more expensive the architecture. Not every system needs the same level: orders may require an RPO of 1 minute, while a monthly report may tolerate a whole day.

### The four DR strategies

| Strategy | What the other Region has day to day | What recovery requires | Cost |
|---|---|---|---|
| Backup and restore | Only backups (snapshots, S3 copies) | Rebuild the whole environment from backups and IaC | Lowest |
| Pilot light | Data is continuously replicated (database, object storage); application servers are off | Start and scale out the application, switch traffic | Low |
| Warm standby | A scaled-down but fully working environment | Scale out capacity, switch traffic; it can take a little traffic even day to day | Medium |
| Multi-site active/active | Both sides serve production traffic | Move traffic away from the failed Region | Highest |

RPO and RTO shrink in this order. The orders of magnitude exam questions commonly use are: hours for backup and restore, tens of minutes for pilot light, minutes for warm standby, and close to zero for active/active; the AWS whitepaper gives only relative descriptions, and the real numbers have to be measured in drills. The difference between pilot light and warm standby is that pilot light cannot handle requests until some actions are taken, while warm standby can take traffic immediately at a smaller capacity.

Cross-Region mechanisms by service:

| Data or component | How it crosses Regions |
|---|---|
| Aurora | Global Database (5-1); promoting the secondary Region takes under a minute |
| RDS | Cross-Region read replicas, cross-Region replication of automated backups (5-1) |
| DynamoDB | Global tables (5-2) |
| S3 | Cross-Region Replication (4-1) |
| EBS, AMI | Snapshots and AMIs belong to a single Region; copy them to the destination Region |
| KMS | A key belongs to a single Region; when copying an encrypted snapshot, name a key in the destination Region, or use a multi-Region key (1-2) |
| Traffic switching | Route 53 failover routing with health checks (2-2) |

There is also **Elastic Disaster Recovery**: it continuously replicates a server's block-level data to a staging subnet in AWS, and can launch recovery instances within minutes when needed; it suits EC2 or on-premises servers and takes the pilot light approach.

### AWS Backup

- **Central backup**: EBS, EC2, RDS, Aurora, DynamoDB, EFS, FSx, S3, Storage Gateway, and others share one backup plan for schedule and retention
- **Cross-Region and cross-account copy**: it can be scheduled in the backup plan and runs automatically; cross-account copy requires the accounts to be in the same Organizations, and the destination vault cannot be the default vault; the copy is re-encrypted with the destination vault's key
- **Backup policy**: applies a backup plan to all accounts at the Organizations level
- **Vault Lock**: in governance mode, someone with enough permissions can remove it; in compliance mode, after the cooling-off period (at least 3 days), no one, AWS included, can modify or delete it
- **Logically air-gapped vault**: a more isolated place to store backups than a regular vault, used to defend against ransomware
- **Restore testing**: regularly and automatically tests whether backups can be restored

### The 7 Rs migration strategies

| Strategy | What it means |
|---|---|
| Retire | Decommission or archive systems that are no longer needed |
| Retain | Leave it where it is for now; do not move yet |
| Rehost | Move it as is (lift and shift) |
| Relocate | Move to the cloud version of the platform without changing the application, or change VPC, Region, or account |
| Repurchase | Replace it with another product, usually SaaS (drop and shop) |
| Replatform | Optimize a little while moving, for example switching to a managed database (lift, tinker, and shift) |
| Refactor | Rewrite the architecture to make full use of cloud-native features |

### Migration tools

| Tool | What it moves | Key ideas |
|---|---|---|
| Application Migration Service (MGN) | Servers (rehost) | Continuous block-level replication; launch test instances to validate first, then cut over; the documentation now calls it AWS Transform MGN |
| Database Migration Service (DMS) | Databases | Same engine or heterogeneous engines; migrate all at once, or keep replicating changes so both sides stay in sync and downtime is shorter; for heterogeneous engines, convert the schema with DMS Schema Conversion or AWS SCT |
| DataSync | Files and objects | Online transfer from on-premises NFS, SMB, HDFS, and object storage to S3, EFS, and FSx; encrypts automatically and verifies data integrity |
| Transfer Family | Workflows that transfer files over SFTP, FTPS, FTP, and AS2 | Managed endpoints that store data in S3 or EFS; partners' clients do not need to change |
| Snowball Edge | Moving large amounts of data offline | A physical device; no longer open to new customers, and the current recommendation is DataSync (online) or Data Transfer Terminal (physical) |
| Storage Gateway | On-premises use of AWS storage on an ongoing basis | 4-2 |

The planning services are changing too: Migration Hub and Application Discovery Service are no longer open to new customers from November 7, 2025, and AWS recommends AWS Transform instead. Exam questions may still use these names.

**Should you transfer over the network?** Do the arithmetic first: 200 TB over a 1 Gbps dedicated connection takes about 18.5 days even at full speed (200 × 10¹² × 8 ÷ 10⁹ seconds); the connection also carries production traffic during the day, so if only half the bandwidth is usable for 10 hours each night, it takes about three months. Once the numbers are in, decide between a slow online transfer, more bandwidth, or physical transport (see [Napkin Math](/en/post/systemdesign/napkin-math/) in the System Design series).

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| RTO and RPO in hours, lowest cost | Backup and restore |
| Data must always be in another Region, low day-to-day cost, RTO of tens of minutes | Pilot light |
| The other Region must be able to take part of the traffic at any time, RTO of minutes | Warm standby |
| RTO close to zero | Multi-site active/active |
| Aurora across Regions, RPO in seconds | Aurora Global Database |
| Manage backups of many services and many accounts centrally | AWS Backup |
| Backups must not be deletable by anyone, administrators included | AWS Backup Vault Lock (compliance mode) |
| Copy an encrypted snapshot to another Region | Name a KMS key in the destination Region |
| Move a large number of servers as is | Application Migration Service |
| Database migration with the shortest downtime | DMS full load plus ongoing replication |
| Oracle or SQL Server to Aurora or PostgreSQL | DMS Schema Conversion (or SCT) plus DMS |
| Regularly sync on-premises files to S3 or EFS | DataSync |
| Partners upload over SFTP and you do not want to change their workflow | Transfer Family |
| Tens of TB or more, not enough bandwidth, transfer would take weeks | The exam answer is Snowball Edge (in practice, no longer open to new customers) |
| Software licenses tied to physical cores, must move to AWS | EC2 Dedicated Hosts |

Common traps:

- **Assuming backups mean you can recover in another Region**: the backups, AMIs, keys, and templates all have to be in that Region
- **Confusing pilot light with warm standby**: in pilot light, the application is normally off
- **Using DMS to convert the schema**: for heterogeneous engines, convert the schema first with Schema Conversion or SCT
- **Using DataSync to let partners upload files**: for an external SFTP, use Transfer Family
- **Requiring active/active for every system**: tier systems by RPO and RTO first

## Architecture

Disaster recovery:

| Decision | Why | Cost |
|---|---|---|
| Tier by system: orders and parcel tracking get RPO 1 minute and RTO 1 hour; reports and analytics get RPO and RTO of 1 day each | Not every system is worth the same spend | The tiers need a yearly review with the business |
| The order database uses Aurora Global Database with the secondary cluster in Osaka; the API does not run in Osaka day to day (pilot light) | The data is always in Osaka, and promotion takes under a minute | The cost of an extra database cluster in Osaka |
| ECR images are replicated to Osaka; the template takes Region, AZ, and AMI as parameters; in drills, CloudFormation launches the API in Osaka | Startup is down to deployment and scale-out time | Every template change must be checked to deploy in both Regions |
| Add a CRR rule to Osaka for proof-of-delivery photos and delivery records (4-1 already replicates to the backup account) | The tracking page in Osaka needs to show the photos | Storage and cross-Region transfer costs |
| Other data uses AWS Backup: a daily backup, copied automatically to the backup account, with one more copy kept in Osaka; the backup account's vault uses Vault Lock in compliance mode | Backups cannot be deleted even if the production account is compromised | The retention period cannot be shortened after locking |
| For every kind of data that must be decrypted in Osaka, prepare a KMS key in Osaka in advance and name it when copying | When Tokyo is down, there is no way to re-encrypt | One more set of keys to manage |
| Add Osaka to the Regions allowed by the SCP from 1-1 | It originally allowed only Tokyo and Taipei, so nothing could be created in Osaka; the drill deployed only through a temporary exception | One more Region to bring into the scope of Config, GuardDuty, and budgets |
| The CloudFront origin becomes a Route 53 failover record: primary points to the ALB in Tokyo, secondary to the ALB in Osaka | Switching needs no code change and no CloudFront change | The health check must check the real service, not just the home page |
| Drill every quarter; AWS Backup restore testing validates restores automatically every week | This problem was found only because of the drill | Drills take people's time |
| No multi-site active/active | Order writes on both sides at once need conflict handling, and cost doubles | RTO is not zero |

Migration plan for the acquired warehousing company:

| System | Strategy | How | Why |
|---|---|---|---|
| WMS application servers | Rehost | MGN replicates to EC2 Dedicated Hosts | The license is tied to physical cores (the question 3-1 left for this post); move first, talk about rewriting later |
| WMS database (SQL Server) | Replatform | DMS full load plus ongoing replication to RDS for SQL Server, with a 30-minute write freeze for the cutover early on Sunday | Shortest downtime; moving to PostgreSQL would mean changing stored procedures, to be evaluated later |
| ActiveMQ between the WMS and the scanners | Replatform | Amazon MQ (6-1) | No need to change the WMS code |
| Shared folders | Replatform | Already moved to FSx (4-2) | |
| 200 TB of historical scanned delivery slips | Data transfer | DataSync over the dedicated connection at night to S3, with a bandwidth limit | Not needed urgently; Snowball Edge is no longer open to new customers |
| The FTP server where suppliers upload shipment lists | Replatform | A Transfer Family SFTP endpoint, storing to S3 | Suppliers only change the connection address; plaintext FTP is retired along the way |
| Self-hosted mail server | Repurchase | Switch to SaaS mail | No one wants to maintain it anymore |
| The old reporting system | Retire | Export the data, then decommission | The data platform from 6-2 has already replaced it |
| Label-printing server in the warehouse | Retain | Stay in the warehouse | It connects directly to physical printers, so moving to the cloud gains nothing |

## Practice questions

### 1. The cheapest DR (Domain 4)

An internal document management system can tolerate 24 hours of downtime and the loss of up to 12 hours of data. The company wants disaster recovery in another Region at the lowest cost. Which strategy should it use?

- A. Backup and restore
- B. Pilot light
- C. Warm standby
- D. Multi-site active/active

<details>
<summary>Answer and explanation</summary>

**Answer: A**

RPO and RTO are both in hours, so copying backups to another Region on a schedule and rebuilding with IaC after a disaster is enough.

- B, C, D: resources run in the other Region all the time, which costs more and is not needed in this scenario

</details>

### 2. Data always in another Region (Domain 2)

An e-commerce order system uses Aurora MySQL. The company requires data lag in the other Region of no more than a few seconds and an RTO within 30 minutes, but does not want to run application servers in the other Region day to day. What should it do?

- A. Copy the Aurora snapshot to another Region every day
- B. Create a secondary cluster in another Region with Aurora Global Database; keep the application's AMIs and templates ready, and launch them in a disaster
- C. Run the full application and database in both Regions, both taking production traffic
- D. Enable Multi-AZ in the same Region

<details>
<summary>Answer and explanation</summary>

**Answer: B**

This is pilot light: data is replicated continuously, application servers are off day to day, and they are started in a disaster.

- A: the RPO is one day, and restoring from a snapshot would be hard to finish within 30 minutes
- C: active/active costs far more than the requirement calls for
- D: Multi-AZ cannot protect against a Region-level disaster

</details>

### 3. Ready to take traffic immediately (Domain 2)

A financial services API requires recovery within minutes of a disaster. The company is willing to keep paying for a scaled-down but complete environment in another Region, but does not want both Regions to handle all production traffic at once. Which strategy should it use?

- A. Backup and restore
- B. Pilot light
- C. Warm standby
- D. Multi-site active/active

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Warm standby runs a scaled-down but fully working environment in another Region; in a disaster it scales out capacity and switches traffic, and can serve within minutes.

- A: recovery takes hours
- B: the application must be started first, which is slower than warm standby
- D: both sides handle all traffic at once, which goes beyond the requirement

</details>

### 4. Centralized backups that cannot be deleted (Domain 1, choose two)

A company has 30 accounts using EBS, RDS, DynamoDB, and EFS. The security team wants to manage all backups centrally and copy them to a dedicated backup account; even if an attacker obtains administrator permissions, the backups in that account must not be deletable. Which two things should it do? (Choose two.)

- A. Create a backup plan with AWS Backup, apply it to all accounts through an Organizations backup policy, and copy automatically to the backup account
- B. Enable Vault Lock in compliance mode on the vault in the backup account
- C. Write a Lambda function for each service to create snapshots
- D. Enable CloudTrail in the backup account
- E. Manage the snapshots with S3 lifecycle rules

<details>
<summary>Answer and explanation</summary>

**Answer: A, B**

AWS Backup manages many services and many accounts with one plan; Vault Lock in compliance mode means that, after the cooling-off period, no one can delete the backups.

- C: it needs a lot of custom code to maintain, and it cannot make backups undeletable
- D: it only records who deleted something and cannot prevent it
- E: EBS and RDS snapshots are not managed by S3 lifecycle rules

</details>

### 5. Changing the database engine (Domain 3)

A company wants to move an on-premises Oracle database to Aurora PostgreSQL with the shortest downtime. What should it do?

- A. Convert the schema with DMS Schema Conversion (or AWS SCT), then use DMS for a full load and ongoing replication of changes, and cut over at the end
- B. Export Oracle's data files and import them directly into Aurora
- C. Replicate the database server with Application Migration Service
- D. Copy the database's files with DataSync

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Heterogeneous engines need the schema converted first; after the full load, DMS keeps replicating changes so both sides stay in sync, and writes are paused only briefly at the final cutover.

- B: PostgreSQL cannot use Oracle's data files directly, and export and import also mean downtime
- C: MGN moves the whole server, so the result is still Oracle
- D: copying data files does not convert the engine, and files of a running database are inconsistent

</details>

### 6. Moving many servers (Domain 3)

A company's data center contract expires next year, and it must move 300 VMware virtual machines to AWS within three months, with no application changes and the shortest possible downtime per machine. What should it use?

- A. AWS Application Migration Service
- B. Manually export an image of each virtual machine and import it
- C. AWS DMS
- D. Rewrite everything as containers and deploy to ECS

<details>
<summary>Answer and explanation</summary>

**Answer: A**

MGN continuously replicates the servers' block-level data; you can launch tests first, then cut over within a short switch window, which suits a large rehost.

- B: handling 300 machines by hand is too slow, and the downtime is long
- C: DMS moves databases, not whole servers
- D: refactoring takes time, which violates the no-changes and three-month conditions

</details>

### 7. On-premises files to S3 (Domain 3)

A company's on-premises NAS serves 80 TB of files over NFS, and they must be synced continuously to S3 as a source for analytics. Only part of the dedicated connection's bandwidth is available each night, and the data must be verified as intact after the transfer. What should it use?

- A. AWS DataSync, scheduled at night with a bandwidth limit
- B. AWS Transfer Family
- C. rsync on an EC2 instance that mounts the NAS
- D. S3 Transfer Acceleration

<details>
<summary>Answer and explanation</summary>

**Answer: A**

DataSync is an online data transfer service that supports sources such as NFS, encrypts and verifies integrity automatically, and can be scheduled and bandwidth-limited.

- B: Transfer Family provides SFTP and similar endpoints for others to upload to; it does not sync an on-premises NAS
- C: you would handle parallelism, retries, verification, and scheduling yourself
- D: it only speeds up uploads and does not handle sync or verification

</details>

### 8. A partner's SFTP (Domain 3)

Hundreds of suppliers of a logistics company upload shipment lists to the company's SFTP server every day. The company wants to move the server to AWS and store the files directly in S3, but the suppliers' clients and account workflow must not change. What should it use?

- A. An AWS Transfer Family SFTP endpoint, storing in S3
- B. AWS DataSync
- C. An EC2 instance running an SFTP server, periodically copying files to S3
- D. S3 presigned URLs

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Transfer Family provides a managed SFTP endpoint that stores files directly in S3, and suppliers only change the connection address.

- B: DataSync does not provide an SFTP endpoint for external connections
- C: workable, but you operate the server and its high availability yourself
- D: suppliers would have to switch to HTTP uploads, which violates the no-client-changes condition

</details>

With recovery in place and the move done, one problem remains that comes back every month: the bill. Every earlier post wrote a "Cost" in its decision table, and the next post looks at them together. Next: [Cost Optimization](/en/post/aws/cost-optimization/).

## References

- [Disaster Recovery of Workloads on AWS: Recovery in the Cloud](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/disaster-recovery-options-in-the-cloud.html), [Business continuity plan](https://docs.aws.amazon.com/whitepapers/latest/disaster-recovery-workloads-on-aws/business-continuity-plan-bcp.html)
- AWS Backup Developer Guide: [What is AWS Backup?](https://docs.aws.amazon.com/aws-backup/latest/devguide/whatisbackup.html), [Cross-Region backup](https://docs.aws.amazon.com/aws-backup/latest/devguide/cross-region-backup.html), [Cross-account backup](https://docs.aws.amazon.com/aws-backup/latest/devguide/create-cross-account-backup.html), [Backup policies](https://docs.aws.amazon.com/aws-backup/latest/devguide/manage-cross-account.html), [Vault Lock](https://docs.aws.amazon.com/aws-backup/latest/devguide/vault-lock.html), [Logically air-gapped vault](https://docs.aws.amazon.com/aws-backup/latest/devguide/logicallyairgappedvault.html), [Restore testing](https://docs.aws.amazon.com/aws-backup/latest/devguide/restore-testing.html)
- [AWS Elastic Disaster Recovery](https://docs.aws.amazon.com/drs/latest/userguide/what-is-drs.html), [KMS multi-Region keys](https://docs.aws.amazon.com/kms/latest/developerguide/multi-region-keys-overview.html), [Copying a DB cluster snapshot](https://docs.aws.amazon.com/AmazonRDS/latest/AuroraUserGuide/USER_CopySnapshot.html), [Copy an AMI](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/CopyingAMIs.html)
- AWS Prescriptive Guidance, [Migration strategies](https://docs.aws.amazon.com/prescriptive-guidance/latest/large-migration-guide/migration-strategies.html)
- [AWS Transform MGN](https://docs.aws.amazon.com/mgn/latest/ug/what-is-application-migration-service.html), [AWS DMS](https://docs.aws.amazon.com/dms/latest/userguide/Welcome.html), [AWS DataSync](https://docs.aws.amazon.com/datasync/latest/userguide/what-is-datasync.html), [AWS Transfer Family](https://docs.aws.amazon.com/transfer/latest/userguide/what-is-aws-transfer-family.html), [AWS Snowball Edge](https://docs.aws.amazon.com/snowball/latest/developer-guide/whatisedge.html), [AWS Migration Hub](https://docs.aws.amazon.com/migrationhub/latest/ug/whatishub.html), [Application Discovery Service availability change](https://docs.aws.amazon.com/application-discovery/latest/userguide/application-discovery-service-availability-change.html), [AWS Transform](https://docs.aws.amazon.com/transform/latest/userguide/what-is-service.html)
- System Design series: [Redundancy, Failover, and Disaster Recovery](/en/post/systemdesign/redundancy-failover-dr/), [Napkin Math](/en/post/systemdesign/napkin-math/)
