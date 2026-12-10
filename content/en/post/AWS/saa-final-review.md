---
title: "Final Review: 20 Mixed SAA-C03 Practice Questions, a Keyword Table, and the Most Confused Services"
description: "AWS SAA series Part 8-1: the series review. It simulates SAA-C03 with 20 mixed-scenario questions and collects a keyword table for the four exam domains, the services most often confused, the common traps, and the logistics platform's final architecture."
sourceHash: "6d97cb282fa8"
---

> **AWS SAA series** Part 8-1 (final review) | Previous: [Cost Optimization](/en/post/aws/cost-optimization/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> The exam format, scoring, and how to read questions are in [Part 0](/en/post/aws/saa-exam-map/). This post covers no new services; it ties together the decisions of the previous 17 posts.

## In brief

In Part 0, a parcel tracking request walked through Regions, Availability Zones, and edge locations. A year later, the request takes the same path, and along it sits every decision this series has covered.

```diagram
title: One year later, the same tracking request
actors: U Recipient | E CloudFront | A Tracking API | D Data layer | O Osaka
U -> E: Open tracking page
  The edge now has WAF, which blocks crawlers and SQL injection (1-3). The page is served from S3 through OAC, and the bucket itself is not public (2-2, 4-1).
E -> A: Fetch parcel status
  The ALB accepts only CloudFront traffic. The API runs on Fargate across three AZs (3-2), gets temporary credentials from a task role (1-1), and its database password is managed by RDS and stored in Secrets Manager (1-2).
A -> D: Check the cache first
  The response checks ElastiCache first; only on a miss does it read an Aurora reader and the latest-position table in DynamoDB (5-1, 5-2).
D --> U: Parcel status [ok]
note A: Every layer is watched [ok]
  The ALB's 5xx errors and latency have alarms, and a Synthetics canary runs a parcel tracking check every 5 minutes (7-1). Every resource on the path has a team tag, so cost can be traced to teams (7-3).
note O: Tokyo can fail and Osaka picks up [ok]
  Orders and status have a copy in Aurora Global Database in Osaka, and images and templates can be deployed in Osaka (7-2). Every exam question is one of the decisions on this path, asked again in a different scenario.
```

This post in brief:

- **How to use this post**: jump to the practice questions, do all 20 in 40 minutes (the real exam averages 2 minutes per question), then use the score table at the end to go back and reread the posts for the ones you missed
- **The question count follows the real weighting**: 6 security, 5 resilience, 5 performance, and 4 cost questions, with three of them multiple-response
- **The reading order does not change**: find the constraint in the question, eliminate options that violate a hard requirement, then pick the one that fits the constraint best
- **Most wrong options are "workable"**: they are wrong because they cost too much, need too much operation, are not available enough, or require code changes
- **Remember confusable services in pairs**: the tables below put them side by side

## Key ideas

### Keyword table

**Domain 1: Security**

| What the question describes | Where the answer points | Post |
|---|---|---|
| No long-term keys, cross-account access | IAM role plus STS AssumeRole | [1-1](/en/post/aws/iam-multi-account/) |
| No member account may do something, including the account's administrators | SCP | [1-1](/en/post/aws/iam-multi-account/) |
| Let developers create roles, but not use them to escalate privileges | Permissions boundary | [1-1](/en/post/aws/iam-multi-account/) |
| Employees sign in to several AWS accounts with their company account | IAM Identity Center | [1-1](/en/post/aws/iam-multi-account/) |
| App user sign-up and sign-in; exchanging that for temporary AWS credentials | Cognito user pool; identity pool | [1-1](/en/post/aws/iam-multi-account/) |
| Control the key yourself, audit every use | SSE-KMS with a customer managed key | [1-2](/en/post/aws/kms-encryption-secrets/) |
| Automatic database password rotation | Secrets Manager | [1-2](/en/post/aws/kms-encryption-secrets/) |
| SQL injection, a flood of requests from a single IP | WAF (managed rules, rate-based rule) | [1-3](/en/post/aws/edge-protection-threat-detection/) |
| Detect intrusion; find vulnerabilities; find personal data in S3 | GuardDuty; Inspector; Macie | [1-3](/en/post/aws/edge-protection-threat-detection/) |
| Private subnet reaches S3 without the internet | Gateway endpoint | [2-1](/en/post/aws/vpc-networking/) |
| A bucket may be accessed only through a specific VPC endpoint | Bucket policy with an `aws:SourceVpce` condition | Question 8 in this post |
| Tamper-proof, even root cannot delete | S3 Object Lock compliance mode | [4-1](/en/post/aws/s3-storage/) |
| Who did what; what a configuration became | CloudTrail; Config | [7-1](/en/post/aws/monitoring-automation/) |

**Domain 2: Resilience**

| What the question describes | Where the answer points | Post |
|---|---|---|
| Decouple components, absorb spikes | SQS | [6-1](/en/post/aws/messaging-streaming/) |
| One event for several independent handlers | SNS fanout to multiple SQS queues | [6-1](/en/post/aws/messaging-streaming/) |
| Strict ordering, no duplicate processing | SQS FIFO | [6-1](/en/post/aws/messaging-streaming/) |
| Route by event content, receive SaaS events | EventBridge | [6-1](/en/post/aws/messaging-streaming/) |
| Multi-step flow, waiting, retries, and compensation | Step Functions | [3-2](/en/post/aws/containers-serverless/) |
| Automatic switchover on AZ failure, no loss of committed data | RDS Multi-AZ | [5-1](/en/post/aws/relational-databases/) |
| Cross-Region, RPO measured in seconds | Aurora Global Database | [5-1](/en/post/aws/relational-databases/) |
| DynamoDB needs writes in several Regions | Global tables | [5-2](/en/post/aws/dynamodb-caching/) |
| Users are logged out when the group scales | Move sessions to ElastiCache or DynamoDB | Question 10 in this post |
| Primary-standby switchover between Regions | Route 53 failover routing with health checks | [2-2](/en/post/aws/dns-edge-hybrid/) |
| Pick a DR strategy by RPO and RTO | Backup and restore, pilot light, warm standby, active/active | [7-2](/en/post/aws/disaster-recovery-migration/) |
| Centrally managed backups that cannot be deleted | AWS Backup with Vault Lock | [7-2](/en/post/aws/disaster-recovery-migration/) |

**Domain 3: Performance**

| What the question describes | Where the answer points | Post |
|---|---|---|
| Large uploads from around the world to one bucket | S3 Transfer Acceleration (plus multipart upload) | Question 3 in this post |
| Speed up HTTP content | CloudFront | [2-2](/en/post/aws/dns-edge-hybrid/) |
| TCP/UDP, fixed IPs, Region switchover in seconds | Global Accelerator | [2-2](/en/post/aws/dns-edge-hybrid/) |
| What to scale on | Target tracking; for SQS work, the backlog per instance | [3-1](/en/post/aws/ec2-autoscaling-elb/), Question 2 in this post |
| Lambda connections overwhelm the database | RDS Proxy | [3-2](/en/post/aws/containers-serverless/) |
| Heavy reads on a relational database | Read replica; Aurora readers and custom endpoints | [5-1](/en/post/aws/relational-databases/) |
| DynamoDB reads need microsecond latency | DAX | [5-2](/en/post/aws/dynamodb-caching/) |
| Hot partition, throttled writes | A well-distributed partition key | [5-2](/en/post/aws/dynamodb-caching/) |
| Shared Linux files; Windows SMB; HPC reading S3 | EFS; FSx for Windows; FSx for Lustre | [4-2](/en/post/aws/block-file-storage/) |
| Very high IOPS; fast temporary disk | io2 Block Express; instance store | [4-2](/en/post/aws/block-file-storage/) |
| Real-time streaming, multiple consumers, replayable | Kinesis Data Streams | [6-1](/en/post/aws/messaging-streaming/) |
| Streaming data into S3 without managing anything | Data Firehose | [6-1](/en/post/aws/messaging-streaming/) |

**Domain 4: Cost**

| What the question describes | Where the answer points | Post |
|---|---|---|
| Steady compute usage | Savings Plans | [3-1](/en/post/aws/ec2-autoscaling-elb/), [7-3](/en/post/aws/cost-optimization/) |
| Work that can be interrupted | Spot | [3-1](/en/post/aws/ec2-autoscaling-elb/) |
| Known access pattern; unknown access pattern | Lifecycle rule; Intelligent-Tiering | [4-1](/en/post/aws/s3-storage/) |
| Athena is too expensive | Parquet plus partitions | [6-2](/en/post/aws/data-analytics/) |
| High NAT cost, heavy access to S3 or DynamoDB | Gateway endpoint | [2-1](/en/post/aws/vpc-networking/) |
| A database or cache without capacity management | Aurora Serverless v2, DynamoDB on-demand, ElastiCache Serverless | [5-1](/en/post/aws/relational-databases/), [5-2](/en/post/aws/dynamodb-caching/) |
| Notify before the budget is exceeded | Budgets | [7-3](/en/post/aws/cost-optimization/) |
| Instances are oversized | Compute Optimizer | [7-3](/en/post/aws/cost-optimization/) |

### Services most often confused

| Group | Difference | Post |
|---|---|---|
| CloudWatch, CloudTrail, Config | How it is performing; who called which API; resource configuration and compliance | [7-1](/en/post/aws/monitoring-automation/) |
| SCP, IAM policy, permissions boundary | SCP limits a whole account and grants nothing; IAM policy grants permissions; a boundary caps what a single user or role can have | [1-1](/en/post/aws/iam-multi-account/) |
| Secrets Manager, Parameter Store | Choose Secrets Manager for automatic rotation; Parameter Store for ordinary configuration values | [1-2](/en/post/aws/kms-encryption-secrets/) |
| Shield, WAF | Shield stops DDoS; WAF filters by request content (layer 7) | [1-3](/en/post/aws/edge-protection-threat-detection/) |
| Security group, NACL | SG is on the network interface, stateful, allow-only; NACL is on the subnet, stateless, and can deny | [2-1](/en/post/aws/vpc-networking/) |
| Gateway endpoint, interface endpoint | Gateway: S3 and DynamoDB only, free, works through route tables; interface: an ENI, charged, usable from on-premises | [2-1](/en/post/aws/vpc-networking/) |
| CloudFront, Global Accelerator | Caches HTTP content; a better path, fixed IPs, TCP/UDP | [2-2](/en/post/aws/dns-edge-hybrid/) |
| Multi-AZ, read replica | High availability, synchronous, the standby serves no reads; scales reads, asynchronous, promoted manually | [5-1](/en/post/aws/relational-databases/) |
| DAX, ElastiCache | DynamoDB only, just swap the client; caches anything, you write the caching logic | [5-2](/en/post/aws/dynamodb-caching/) |
| SQS, SNS, EventBridge, Kinesis | A queue; push fanout; rule-based routing; a replayable stream | [6-1](/en/post/aws/messaging-streaming/) |
| EBS, EFS, FSx | A single-AZ block disk; shared Linux files; specialized file systems such as Windows and Lustre | [4-2](/en/post/aws/block-file-storage/) |
| DataSync, Transfer Family, Storage Gateway | Move data once or on a schedule; SFTP uploads for outside parties; on-premises systems keep using AWS storage | [7-2](/en/post/aws/disaster-recovery-migration/), [4-2](/en/post/aws/block-file-storage/) |
| Pilot light, warm standby | The application is switched off most of the time; a scaled-down full environment runs all the time | [7-2](/en/post/aws/disaster-recovery-migration/) |
| Cost Explorer, Budgets, Cost Anomaly Detection | Analysis and forecasting; thresholds and notifications; anomaly detection without thresholds | [7-3](/en/post/aws/cost-optimization/) |

## How the exam asks

The most common traps from the earlier posts, condensed into one list:

- **Choosing the technically best answer, not the one that fits the question**: if the question says "most cost-effective", do not pick the fastest
- **Forgetting that the question requires no code changes**: refactoring, switching database engines, and moving to a different SDK all count as code changes
- **A single-AZ answer**: one NAT Gateway, one EC2 instance, and EBS are all AZ-level
- **Treating detection as prevention**: Config, GuardDuty, and CloudTrail do not block operations; to block, use SCP, IAM, or WAF
- **Treating a read replica as high availability, or a Multi-AZ standby as read scaling**
- **Thinking a security group can deny an IP**: it can only allow; to deny, use a NACL or WAF
- **Thinking an SCP grants permissions**: it only limits the ceiling, and it does not affect the management account
- **Thinking one SQS message can go to multiple consumers**: for multiple consumers, use SNS fanout or Kinesis
- **Thinking a stopped EC2 instance costs nothing, or that cross-AZ traffic is free**
- **Thinking snapshots, AMIs, and KMS keys can be used directly in another Region**: they all belong to a single Region and must be copied or prepared in advance

Strategy for answering:

1. For a question you are unsure about, pick an answer, flag it, and come back at the end; an unanswered question counts as wrong, and a wrong guess is not penalized
2. For multiple-response questions, choose exactly the number the question states
3. When two options are both correct, go back to the constraint in the question; usually only one fits best
4. If an option contains a service name you have never heard of, do not rule it out, and do not pick it just because it is new; check whether it meets the constraint

## Architecture

The logistics platform a year later:

| Layer | Final state | Post |
|---|---|---|
| Accounts and identity | Organizations split into management, security, prod, staging, and sandbox, plus backup and analytics accounts; employees use Identity Center; services use task roles; SCPs restrict Regions and prohibit disabling CloudTrail | [1-1](/en/post/aws/iam-multi-account/) |
| Encryption and secrets | One customer managed key per data class; the database password is managed by RDS and stored in Secrets Manager; ACM certificates | [1-2](/en/post/aws/kms-encryption-secrets/) |
| Perimeter and detection | WAF rate-based rules and Bot Control; GuardDuty, Inspector, and Macie delegated to the security account; outbound traffic through Network Firewall | [1-3](/en/post/aws/edge-protection-threat-detection/) |
| Network | Three AZs, three subnet tiers; one NAT per AZ; gateway endpoints for S3 and DynamoDB; Transit Gateway; two Direct Connect connections with a VPN as backup | [2-1](/en/post/aws/vpc-networking/), [2-2](/en/post/aws/dns-edge-hybrid/) |
| Edge | CloudFront: static files from S3 (OAC), the API origin is an ALB that accepts only CloudFront; signed URLs for proof-of-delivery photos | [2-2](/en/post/aws/dns-edge-hybrid/) |
| Compute | The API on ECS on Fargate; route planning on EC2 Auto Scaling, with Spot for the nightly recalculation; proof-of-delivery photos handled by Lambda; the return flow on Step Functions | [3-1](/en/post/aws/ec2-autoscaling-elb/), [3-2](/en/post/aws/containers-serverless/) |
| Storage | Lifecycle and versioning for photos; Object Lock for delivery records; the warehouses' shared folders on FSx for Windows; gp3 for disks | [4-1](/en/post/aws/s3-storage/), [4-2](/en/post/aws/block-file-storage/) |
| Databases | Aurora PostgreSQL with one writer and at least two readers; a DynamoDB position table; ElastiCache Serverless caching parcel tracking | [5-1](/en/post/aws/relational-databases/), [5-2](/en/post/aws/dynamodb-caching/) |
| Decoupling | Delivery events fan out from SNS to three SQS queues, each with a DLQ; EventBridge handles AWS events and schedules; Firehose receives click logs | [6-1](/en/post/aws/messaging-streaming/) |
| Analytics | An S3 data lake (Parquet, partitions), Athena workgroups, Glue, Lake Formation, Redshift Serverless | [6-2](/en/post/aws/data-analytics/) |
| Operations | CloudWatch agent and symptom-based alarms; an organization trail; Config auto-remediation; StackSets to deploy the baseline | [7-1](/en/post/aws/monitoring-automation/) |
| Disaster recovery | Tiered by system; Aurora Global Database to Osaka (pilot light); AWS Backup with Vault Lock; a drill every quarter | [7-2](/en/post/aws/disaster-recovery-migration/) |
| Cost | A budget and forecast alert per account; Cost Anomaly Detection; cost allocation tags; rightsizing before commitments | [7-3](/en/post/aws/cost-optimization/) |

## Practice questions

Set a 40-minute timer, and check the answers when you are done.

### 1. Cross-account read (Domain 1)

A program on EC2 in the analytics account needs to read objects from a bucket in the prod account. Security policy forbids long-term access keys. What should you do?

- A. Create an IAM user in the prod account and store its access key in Parameter Store in the analytics account
- B. Make the bucket publicly readable and restrict the source IP
- C. Copy the objects to the analytics account every night using an access key
- D. Create a role in the prod account that trusts the instance role in the analytics account; the program uses STS AssumeRole to get temporary credentials

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Cross-account access uses a role and temporary credentials, with no long-term keys to hand out.

- A: still a long-term key, just stored somewhere else
- B: a public bucket violates least privilege, and the IP can change
- C: still uses an access key, and the data now has a second copy to manage

</details>

### 2. Absorbing a write spike (Domain 2, choose two)

An order service receives tens of thousands of orders per second during promotions. The backend takes a few hundred milliseconds per order, requests often time out, and orders must not be lost. Which two things should you do? (Choose two)

- A. The front end writes orders to an SQS queue, and the backend reads and processes them from the queue
- B. The front end publishes orders to an SNS topic, and SNS pushes them directly to the backend's HTTP endpoint
- C. Replace the backend with a larger instance and do not scale
- D. Write orders to the local disk of the front-end instance first
- E. The backend Auto Scaling group uses target tracking on "messages in the queue per instance"

<details>
<summary>Answer and explanation</summary>

**Answer: A, E**

A queue absorbs the spike, and a message does not disappear until it is processed successfully; scaling on the backlog per instance makes the number of backend instances follow the queue length.

- B: SNS does not buffer for the backend; when the backend is overwhelmed, deliveries are retried and may eventually fail
- C: the capacity is fixed, so it is still not enough at the peak
- D: when the instance is terminated, the orders are gone

</details>

### 3. Global uploads (Domain 3)

A company's bucket is in Tokyo. Partners in Europe and South America upload several GB of files every day, and uploads are slow. How can you improve this while the partners still upload directly to this bucket?

- A. Enable S3 Transfer Acceleration and use multipart upload
- B. Change the bucket to S3 One Zone-IA
- C. Set up a larger EC2 instance in Tokyo to receive the uploads
- D. Create a bucket in each of Europe and South America and replicate back to Tokyo with Cross-Region Replication

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Transfer Acceleration sends uploads to the nearest CloudFront edge location first and then over the AWS backbone network to the bucket; multipart upload sends large files in parallel.

- B: the storage class does not affect upload speed
- C: the bottleneck is the long-distance network, not the receiving end
- D: the partners would upload to a different bucket, and replication adds cost and delay

</details>

### 4. Log lifecycle (Domain 4)

Application logs are stored in S3. For the first 30 days they are queried often; for the following year they occasionally need to be available immediately; after a year they are kept only for audit and a 12-hour retrieval is acceptable; after 7 years they are deleted. What is the most cost-effective approach?

- A. Keep everything in S3 Standard and delete manually after 7 years
- B. Move to One Zone-IA after 30 days, to Glacier Flexible Retrieval after 365 days, and keep forever
- C. A lifecycle rule: move to Standard-IA after 30 days, to Glacier Deep Archive after 365 days, and delete after 7 years
- D. Upload directly to Glacier Deep Archive

<details>
<summary>Answer and explanation</summary>

**Answer: C**

The access pattern is known, so a lifecycle rule moves objects to cheaper classes over time; a Deep Archive standard retrieval completes within 12 hours.

- A: leaving data in Standard after a year is too expensive, and manual deletion is easy to forget
- B: violates deletion after 7 years; Flexible Retrieval costs more than Deep Archive
- D: the first 30 days need frequent queries, and each one would wait for a retrieval

</details>

### 5. An organization-wide restriction (Domain 1)

A company uses Organizations to manage 40 accounts. No one in any member account, including the account's administrators, may disable CloudTrail, and resources may be created only in two designated Regions. What should you do?

- A. Use Config rules to check the state of CloudTrail and the Region of resources
- B. Deny these actions in the IAM policies of every account
- C. Apply a permissions boundary to all users and roles in every account
- D. Apply an SCP at the organization root or an OU that denies the actions that disable CloudTrail and restricts Regions

<details>
<summary>Answer and explanation</summary>

**Answer: D**

An SCP sets the permission ceiling for all users and roles in member accounts, and the account's administrators cannot change it. When restricting Regions, in practice you need to exclude global services such as IAM.

- A: Config only detects; by then it has already happened
- B: an account's administrators can edit the IAM policies in their own account
- C: a boundary applies only to the principals it is attached to, and administrators can remove it

</details>

### 6. No data loss on AZ failure (Domain 2)

An RDS for PostgreSQL database is deployed in a single AZ. The company requires automatic failover on AZ failure, no loss of committed transactions, and no change to the application's connection string. What should you do?

- A. Create a read replica in another AZ and promote it manually on failure
- B. Take a snapshot every 5 minutes
- C. Switch to a larger instance
- D. Convert to a Multi-AZ deployment

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Multi-AZ keeps a synchronous standby in another AZ and fails over automatically, with the endpoint name unchanged.

- A: replication is asynchronous, so the last transactions can be lost; promotion is manual, and the endpoint is different
- B: up to 5 minutes of data can be lost, and restoring takes time
- C: does not protect against an AZ failure

</details>

### 7. Hot reads on DynamoDB (Domain 3)

A product catalog is stored in DynamoDB. Reads far outnumber writes, and popular products are read repeatedly. The company wants read latency in microseconds with the fewest code changes. What should you do?

- A. Add DAX, and have the application use the DAX client
- B. Put ElastiCache in front and write the caching logic yourself
- C. Increase read capacity
- D. Create a GSI

<details>
<summary>Answer and explanation</summary>

**Answer: A**

DAX is a cache built for DynamoDB and is compatible with the DynamoDB API; swapping the client brings read latency down to microseconds.

- B: workable, but you must handle cache reads, writes, and invalidation yourself, which means more changes
- C: more capacity only fixes throttling; latency stays in milliseconds
- D: an index is for different query patterns, not caching

</details>

### 8. Access only from the VPC (Domain 1, choose two)

The bucket for delivery records must be accessible only from applications inside the production account's VPC, with no traffic over the internet; even if someone obtains credentials that have permission, they must not be able to read from outside the VPC. Which two things should you do? (Choose two)

- A. Turn on Macie
- B. Let the private subnets reach S3 through a NAT Gateway
- C. Turn on S3 Block Public Access
- D. Create an S3 gateway endpoint in the VPC and add it to the private subnets' route table
- E. Add a condition to the bucket policy: deny every request where `aws:SourceVpce` is not this endpoint

<details>
<summary>Answer and explanation</summary>

**Answer: D, E**

A gateway endpoint sends traffic from the VPC straight to S3; the bucket policy denies other sources with `aws:SourceVpce`, so leaked credentials cannot read from outside the VPC.

- A: Macie finds sensitive data; it does not restrict access
- B: going through NAT means using the public S3 endpoint
- C: prevents public access, but does not stop requests that carry valid credentials from outside the VPC

</details>

### 9. Mixed usage (Domain 4, choose two)

A company's API runs 24 hours a day all year on EC2 and Fargate, and usage has been steady for two years; there is also a nightly image transcoding batch that can be interrupted and rerun. To save the most, which two things should you do? (Choose two)

- A. Move everything to Dedicated Hosts
- B. Buy Compute Savings Plans for the steady baseline
- C. Run the nightly batch on Spot
- D. Buy three-year Reserved Instances for the batch's peak capacity
- E. Keep everything On-Demand and save with Auto Scaling

<details>
<summary>Answer and explanation</summary>

**Answer: B, C**

Steady usage trades a commitment for a discount, and Compute Savings Plans cover both EC2 and Fargate; an interruptible batch uses Spot.

- A: the most expensive, used for licensing or compliance
- D: the batch runs only a few hours a night, so reserving capacity for the whole day is not worth it
- E: Auto Scaling saves idle capacity, not the unit price

</details>

### 10. Logged out when scaling (Domain 2)

A website runs in an Auto Scaling group behind an ALB, and users' login state is kept in the memory of each EC2 instance. Every time the group scales in, some users are logged out. What is the most reliable fix?

- A. Move sessions to ElastiCache (or DynamoDB) so that every EC2 instance is stateless
- B. Turn off scale-in
- C. Switch to larger instances
- D. Turn on sticky sessions on the ALB

<details>
<summary>Answer and explanation</summary>

**Answer: A**

When sessions live in a shared place, any instance can serve any user, and adding or removing instances has no effect.

- B: wastes money, and sessions are lost anyway when an instance fails
- C: does not fix state being tied to a single machine
- D: sticky sessions send the same user back to the same instance, but when that instance is terminated the session is still lost

</details>

### 11. A key you control (Domain 1)

Data in S3 must be encrypted with a key the company controls. The company must be able to see a record of every use of the key and, when necessary, disable the key so the data can no longer be decrypted, with the least operational effort. What should you do?

- A. SSE-S3
- B. SSE-KMS with a customer managed key
- C. SSE-C
- D. Client-side encryption with the key in the application's configuration file

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A customer managed key is controlled by the company through its key policy, every use is logged in CloudTrail, and the key can be disabled or scheduled for deletion.

- A: S3 manages the key, so there is no record of each use and you cannot disable it yourself
- C: you must supply the key with every request, which is a heavy operational burden
- D: a key in a configuration file is not secure, and you must manage it yourself

</details>

### 12. HPC reading S3 (Domain 3)

A genome sequencing job needs hundreds of EC2 instances to read hundreds of TB of data in S3 at the same time. It needs a shared file system with sub-millisecond latency, and the results must be written back to S3. What should you use?

- A. FSx for Windows File Server
- B. Amazon EFS
- C. FSx for Lustre linked to the S3 bucket
- D. Each EC2 instance downloads the data to its own EBS volume

<details>
<summary>Answer and explanation</summary>

**Answer: C**

FSx for Lustre is built for HPC. When linked to S3 it presents the objects as files, provides sub-millisecond latency and very high throughput, and the results can be written back to S3.

- A: for Windows and SMB
- B: EFS is a general-purpose shared file system, not designed for this throughput, and it does not link to S3
- D: hundreds of instances each downloading a copy is slow and wasteful

</details>

### 13. Primary-standby switchover (Domain 2)

The main website is in Tokyo, with a warm standby in Osaka. When Tokyo fails, DNS must switch to Osaka automatically; Osaka takes no traffic in normal operation. Which Route 53 routing policy should you use?

- A. Weighted routing, 50% to each side
- B. Failover routing, with a health check on the primary record
- C. Simple routing, one record with two IPs
- D. Geolocation routing

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Failover routing answers with the primary record while it is healthy and answers with the secondary only when the health check fails.

- A: both sides take traffic all the time
- C: simple routing does not support health checks and returns the two IPs in random order
- D: splits traffic by the user's location, not by health

</details>

### 14. Athena scan cost (Domain 4)

Firehose writes gzip-compressed JSON to S3 with no partitioning. The analytics team's Athena queries mostly look only at the last 7 days, but every query scans all the data, and the cost is high. What should you do?

- A. Move old data to Glacier Deep Archive
- B. Switch to a provisioned Redshift cluster
- C. Convert to Parquet and partition by date
- D. Switch to S3 Standard-IA

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Athena charges by the amount of data scanned. A columnar format reads only the columns needed, and partitioning by date lets a query read only the last 7 days.

- A: Athena cannot query objects in Deep Archive directly
- B: one more cluster to operate, with a higher fixed cost
- D: lowers the storage cost, but reads incur a retrieval fee, and the amount scanned stays the same

</details>

### 15. Automatic password rotation (Domain 1)

The password a Lambda function uses to connect to Aurora is in an environment variable. Security requires the password to rotate automatically every 30 days, without redeploying to change it. What should you do?

- A. Put the password in a Parameter Store SecureString parameter
- B. Encrypt the environment variable with KMS
- C. Encrypt the password and write it in the code
- D. Put the password in Secrets Manager, turn on automatic rotation, and have Lambda read it at run time

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Secrets Manager has built-in automatic rotation and integrates with RDS and Aurora; if the program reads the secret on each run, it gets the new password.

- A: Parameter Store has no built-in rotation
- B: you still have to change the password by hand and redeploy
- C: changing the password means changing the code

</details>

### 16. Reports slowing transactions (Domain 3)

An Aurora MySQL cluster has only a writer. Month-end report queries push the writer's CPU to 90%, and transactions slow down. How do you isolate the report load?

- A. Turn on Multi-AZ and have reports read from the standby
- B. Add an Aurora Replica and point reports at the reader endpoint (or a dedicated custom endpoint)
- C. Switch the writer to a larger instance
- D. Put ElastiCache in front of the reports

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Aurora Replicas share the same storage; reports run on a reader and no longer compete with transactions for the writer.

- A: the Multi-AZ standby is for high availability; an RDS Multi-AZ standby does not serve reads
- C: it buys some time, but reports and transactions still compete for the same instance
- D: report queries are mostly different each time, so the cache hit rate is low

</details>

### 17. Fanout with independent retries (Domain 2)

A delivery event must go to three handlers at once: update the order, notify the recipient, and notify the e-commerce merchant. Each handler runs at a different speed, each must retry on its own when it fails, and messages that cannot be processed must be kept for inspection. What should you do?

- A. Publish the event to an SNS topic with three SQS queues subscribed, each queue with its own DLQ
- B. Send the event to one SQS FIFO queue
- C. The sender calls the three handlers synchronously in order
- D. Send the event to one SQS queue that all three handlers read from

<details>
<summary>Answer and explanation</summary>

**Answer: A**

SNS copies each event to the three queues; each consumer works at its own speed and retries on its own, and messages that cannot be processed go to their own DLQ.

- B: FIFO also gives each message to one consumer, and it limits throughput
- C: one slow or failing handler drags down the whole sender
- D: a message is received by only one of the handlers

</details>

### 18. Blocking an attack (Domain 1)

A public parcel tracking API sits behind an ALB. Recently there have been SQL injection attempts, and a single IP has sent a large number of requests in a short time. What should you do?

- A. Add a rule to the security group that denies that IP
- B. Attach WAF to the ALB, using the SQL injection managed rule group and a rate-based rule
- C. Rely on Shield Standard
- D. Turn on GuardDuty

<details>
<summary>Answer and explanation</summary>

**Answer: B**

WAF inspects request content and blocks SQL injection; a rate-based rule limits the number of requests from a single IP.

- A: a security group can only allow, not deny
- C: Shield Standard protects against network-layer and transport-layer DDoS and does not look at request content
- D: GuardDuty detects threats; it does not block requests

</details>

### 19. Multiple consumers of the same events (Domain 3)

The Driver App sends tens of thousands of location events per second. Three applications each need to read the same stream of events in real time, and one of them occasionally needs to reprocess the past 24 hours of data. What should you use?

- A. An SQS standard queue
- B. SNS
- C. Kinesis Data Streams
- D. Data Firehose writing to S3

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Kinesis Data Streams retains data for a period (24 hours by default), several consumers can each read the same events, and a consumer can read again from an earlier position.

- A: a message goes to only one consumer and is deleted once processed, so it cannot be replayed
- B: SNS does not retain messages
- D: Firehose delivers to a destination; it does not offer real-time reads or replay for multiple custom consumers

</details>

### 20. NAT processing fees (Domain 4)

A Lambda function in a private subnet writes heavily to DynamoDB and also has to reach Aurora inside the VPC. NAT Gateway processing fees have become the largest networking cost. What is the most cost-effective approach?

- A. Create an interface endpoint for DynamoDB
- B. Add one more NAT Gateway in each AZ
- C. Create a gateway endpoint for DynamoDB and add it to the private subnets' route table
- D. Switch to a NAT instance

<details>
<summary>Answer and explanation</summary>

**Answer: C**

A gateway endpoint has no charge, and DynamoDB traffic no longer goes through NAT.

- A: also avoids NAT, but it is charged by the hour and by traffic, so it costs more than a gateway endpoint
- B: the NAT cost only goes up
- D: you operate it yourself, and the traffic still goes through it

</details>

### Score table

<details>
<summary>Answer table and posts to reread</summary>

| Question | Answer | Domain | Reread |
|---|---|---|---|
| 1 | C | Security | [1-1](/en/post/aws/iam-multi-account/) |
| 2 | B, D | Resilience | [6-1](/en/post/aws/messaging-streaming/), [3-1](/en/post/aws/ec2-autoscaling-elb/) |
| 3 | D | Performance | [4-1](/en/post/aws/s3-storage/) |
| 4 | B | Cost | [4-1](/en/post/aws/s3-storage/) |
| 5 | A | Security | [1-1](/en/post/aws/iam-multi-account/) |
| 6 | C | Resilience | [5-1](/en/post/aws/relational-databases/) |
| 7 | B | Performance | [5-2](/en/post/aws/dynamodb-caching/) |
| 8 | A, C | Security | [2-1](/en/post/aws/vpc-networking/), [4-1](/en/post/aws/s3-storage/) |
| 9 | B, E | Cost | [3-1](/en/post/aws/ec2-autoscaling-elb/), [7-3](/en/post/aws/cost-optimization/) |
| 10 | D | Resilience | [3-1](/en/post/aws/ec2-autoscaling-elb/), [5-2](/en/post/aws/dynamodb-caching/) |
| 11 | C | Security | [1-2](/en/post/aws/kms-encryption-secrets/) |
| 12 | A | Performance | [4-2](/en/post/aws/block-file-storage/) |
| 13 | B | Resilience | [2-2](/en/post/aws/dns-edge-hybrid/), [7-2](/en/post/aws/disaster-recovery-migration/) |
| 14 | D | Cost | [6-2](/en/post/aws/data-analytics/) |
| 15 | C | Security | [1-2](/en/post/aws/kms-encryption-secrets/) |
| 16 | B | Performance | [5-1](/en/post/aws/relational-databases/) |
| 17 | D | Resilience | [6-1](/en/post/aws/messaging-streaming/) |
| 18 | A | Security | [1-3](/en/post/aws/edge-protection-threat-detection/) |
| 19 | C | Performance | [6-1](/en/post/aws/messaging-streaming/) |
| 20 | B | Cost | [2-1](/en/post/aws/vpc-networking/) |

</details>

This series started with one parcel tracking request and wrote down every choice the logistics platform made on AWS, along with its cost. The exam asks about the same thing: given the constraints, which choice fits best. Good luck on the exam.

## References

- [AWS Certified Solutions Architect – Associate](https://aws.amazon.com/certification/certified-solutions-architect-associate/), [SAA-C03 exam guide](https://docs.aws.amazon.com/aws-certification/latest/solutions-architect-associate-03/solutions-architect-associate-03.html)
- [AWS Well-Architected Framework](https://docs.aws.amazon.com/wellarchitected/latest/framework/definitions.html)
- New details in this post: [S3 Transfer Acceleration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/transfer-acceleration.html), [Bucket policies for VPC endpoints](https://docs.aws.amazon.com/AmazonS3/latest/userguide/example-bucket-policies-vpc-endpoint.html), [Scaling based on Amazon SQS](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-using-sqs-queue.html), [ALB sticky sessions](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/sticky-sessions.html), [FSx for Lustre](https://docs.aws.amazon.com/fsx/latest/LustreGuide/what-is.html), [Parameter Store](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-parameter-store.html), [Secrets Manager rotation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotating-secrets.html), [RDS Multi-AZ DB instance](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Concepts.MultiAZSingleStandby.html), [SCPs](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html), [Archive retrieval options](https://docs.aws.amazon.com/AmazonS3/latest/userguide/restoring-objects-retrieval-options.html)
- For other sources, see the References section of each post
