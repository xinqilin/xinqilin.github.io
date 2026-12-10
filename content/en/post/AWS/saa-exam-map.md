---
title: "The SAA-C03 Map: How the Exam Works, How to Read a Question, and Regions, Availability Zones, and the Shared Responsibility Model"
description: "AWS SAA series Part 0: the series map and the logistics platform's AWS starting point. Covers SAA-C03 question types, scoring, and the four domains, finding the answer in a question's constraints, and Regions, Availability Zones, edge locations, and shared responsibility."
sourceHash: "12b2837d4e81"
---

> **AWS SAA series** Part 0 (map) | Next: [Identity and Multiple Accounts](/en/post/aws/iam-multi-account/)

## Series map

This series is a set of study notes for the AWS Certified Solutions Architect – Associate (SAA-C03) exam. It does not introduce services one by one. It follows the choices the exam asks you to make: almost every SAA question is a scenario that asks "in this situation, which approach is the cheapest, needs the least operational effort, or is the most available?" So each post puts the services that get compared with each other side by side, and covers how they differ and what wording in a question hints at the answer.

It divides the work with two other series. The [DDIA series](/en/post/ddia/data-system-tradeoffs/) covers the principles underneath data systems, and the [System Design series](/en/post/systemdesign/system-design-thinking/) covers scenarios and Java implementations. This series covers which AWS service to use for each job and how the exam asks about it. Where the principles were already covered in those two series, this one only links to them.

The story continues the logistics platform from the DDIA series: a startup that does last-mile delivery for e-commerce merchants. Drivers scan parcels and report their location with an app, and recipients and support agents can always see where a parcel is. The DDIA series is about how its data systems grew. This series is about the same company's accounts, networks, and service choices on AWS. You do not need to have read DDIA; each post opens with the background it needs. Question types the platform would not run into on its own, such as Windows file servers and migrating from an on-premises data center, show up after it acquires a traditional warehousing company.

Every post has the same five sections:

1. **In brief**: a step-through diagram and a few key points. If you only have five minutes before the exam, read this section
2. **Key ideas**: the services and mechanisms, with comparison tables of differences, limits, and defaults
3. **How the exam asks**: which answer the keywords in a question usually point to, and the trap options that come up often
4. **Architecture**: what the logistics platform ended up doing, with the reason for each decision and its cost
5. **Practice questions**: 6 to 8 scenario questions with expandable answers; the explanation says what is wrong with each incorrect option

| Part | Topic | Posts |
|---|---|---|
| 0 Introduction | The exam, reading questions, and global infrastructure | This post |
| 1 Security | Identity, encryption, and protection | [1-1 Identity and Multiple Accounts](/en/post/aws/iam-multi-account/), [1-2 Encryption and Secrets](/en/post/aws/kms-encryption-secrets/), [1-3 Edge Protection and Threat Detection](/en/post/aws/edge-protection-threat-detection/) |
| 2 Networking | VPC, DNS, and the edge | [2-1 VPC](/en/post/aws/vpc-networking/), [2-2 DNS, Edge, and Hybrid Connectivity](/en/post/aws/dns-edge-hybrid/) |
| 3 Compute | From virtual machines to serverless | [3-1 EC2, Auto Scaling, and Load Balancing](/en/post/aws/ec2-autoscaling-elb/), [3-2 Containers and Serverless](/en/post/aws/containers-serverless/) |
| 4 Storage | Object, block, and file | [4-1 S3](/en/post/aws/s3-storage/), [4-2 Block and File Storage](/en/post/aws/block-file-storage/) |
| 5 Databases | Relational, NoSQL, and caching | [5-1 Relational Databases](/en/post/aws/relational-databases/), [5-2 DynamoDB and Caching](/en/post/aws/dynamodb-caching/) |
| 6 Decoupling and data | Messaging, streaming, and analytics | [6-1 Messaging and Streaming](/en/post/aws/messaging-streaming/), [6-2 Data Analytics](/en/post/aws/data-analytics/) |
| 7 Operations | Monitoring, recovery, and cost | [7-1 Monitoring and Automation](/en/post/aws/monitoring-automation/), [7-2 Disaster Recovery and Migration](/en/post/aws/disaster-recovery-migration/), [7-3 Cost Optimization](/en/post/aws/cost-optimization/) |
| 8 Final review | Mixed mock exam | [8-1 Final Review](/en/post/aws/saa-final-review/) |

### Services covered in each post

| Post | Main services | Principles post |
|---|---|---|
| 1-1 | IAM, STS, Organizations, IAM Identity Center, Cognito, Directory Service | [Authentication, Sessions, and OIDC](/en/post/systemdesign/authentication-session-token-oidc/) |
| 1-2 | KMS, CloudHSM, Secrets Manager, Parameter Store, ACM | [Encryption and Secrets Management](/en/post/systemdesign/encryption-secrets/) |
| 1-3 | Shield, WAF, Firewall Manager, Network Firewall, GuardDuty, Inspector, Macie, Security Hub | [Abuse Prevention](/en/post/systemdesign/abuse-prevention/), [Rate Limiting](/en/post/systemdesign/rate-limiting/) |
| 2-1 | VPC, NAT, Security Group, NACL, VPC endpoint, PrivateLink, Transit Gateway | [The Journey of an HTTP Request](/en/post/systemdesign/request-lifecycle/) |
| 2-2 | Route 53, CloudFront, Global Accelerator, Site-to-Site VPN, Direct Connect | [CDNs and HTTP Caching](/en/post/systemdesign/cdn/) |
| 3-1 | EC2, Auto Scaling, ELB (ALB, NLB, GWLB) | [Load Balancing in Depth](/en/post/systemdesign/load-balancing/), [Vertical and Horizontal Scaling](/en/post/systemdesign/scaling-stateless/) |
| 3-2 | Lambda, ECS, EKS, Fargate, API Gateway, Step Functions | [Monolith vs Microservices](/en/post/systemdesign/monolith-vs-microservices/) |
| 4-1 | S3, S3 Glacier | [File and Object Storage](/en/post/systemdesign/object-storage/) |
| 4-2 | EBS, instance store, EFS, FSx, Storage Gateway | DDIA [Storage and Retrieval](/en/post/ddia/storage-retrieval/) |
| 5-1 | RDS, Aurora, RDS Proxy | DDIA [Replication](/en/post/ddia/replication/), [Replication Lag](/en/post/systemdesign/replication-lag/) |
| 5-2 | DynamoDB, DAX, ElastiCache | DDIA [Sharding](/en/post/ddia/sharding/), [Caching in Depth](/en/post/systemdesign/caching/) |
| 6-1 | SQS, SNS, EventBridge, Kinesis, MSK, Amazon MQ | DDIA [Stream Processing and CDC](/en/post/ddia/stream-processing-cdc/), [Message Queues](/en/post/systemdesign/message-queue/) |
| 6-2 | Athena, Glue, Lake Formation, Redshift, EMR, QuickSight, OpenSearch | DDIA [Batch Processing](/en/post/ddia/batch-processing/) |
| 7-1 | CloudWatch, CloudTrail, Config, Systems Manager, CloudFormation | [Observability](/en/post/systemdesign/observability/) |
| 7-2 | AWS Backup, DMS, Application Migration Service, DataSync, Snow Family, Transfer Family | [Redundancy, Failover, and Disaster Recovery](/en/post/systemdesign/redundancy-failover-dr/) |
| 7-3 | Savings Plans, Cost Explorer, Budgets, Compute Optimizer, Trusted Advisor | [Napkin Math](/en/post/systemdesign/napkin-math/) |

A few conventions to know before reading:

- **Exam information follows the official exam guide as of December 2026**: question types, scoring, and scope can all change with a new version, and the references link to the official pages
- **No unit prices**: AWS prices vary by Region and over time, so the posts only describe how things are billed; for amounts, use the official pricing pages
- **The questions are original**: the practice questions are written from the logistics platform's scenarios in the style of the exam, and are not taken from any question bank or course
- **Code only where needed**: the exam often asks you to read IAM policies and bucket policies, so those appear as short JSON; application code uses Java (AWS SDK for Java 2.x); there is no CloudFormation or CLI
- **The story is fictional, the facts have sources**: the logistics platform's plot and numbers are illustrative, and AWS behavior and limits are backed by the official documentation

## In brief

The logistics platform has been on AWS from day one. When it was founded, Taiwan had no AWS Region, so the team chose Tokyo (`ap-northeast-1`), spread the API and the database across three Availability Zones, and put CloudFront in front of the tracking page. Following one parcel-tracking request through shows several of the terms in this post.

```diagram
title: The infrastructure a tracking request passes through
actors: U Recipient | E Taipei edge | L Tokyo ALB | A AZ A | C AZ C
U -> E: Open tracking page
  The recipient taps the tracking link in an SMS in Taipei. The URL points to CloudFront, and the request lands at the edge location closest to the recipient, which is Taipei.
E --> U: Cached page [ok]
  The page's HTML, JavaScript, and images are cached at the edge location, so the response comes back without leaving the country.
U -> E: Check parcel status
  Parcel status changes all the time and cannot be cached. The edge location sends this request back to the Tokyo Region, which is called an origin fetch.
E -> L: Origin fetch to Tokyo
  This is the longest leg of the whole request. The edge location only caches and forwards; the code and the data are in the Region.
L -> A: Forward to API
A --> U: Parcel status [ok]
note A: Data center loses power [danger]
  One afternoon, the data center behind Availability Zone A loses power. The ALB's health checks fail several times in a row, and it marks the targets in Availability Zone A as unhealthy.
L -> C: Send here instead [ok]
  From then on, requests go to Availability Zone C. The database has a synchronous standby in another Availability Zone, and the managed service handles the switch. The recipient only sees a few requests fail and then succeed on retry. If the whole system ran in one Availability Zone, this afternoon would have been an outage.
C --> U: Parcel status [ok]
```

- **The exam**: 65 questions (50 scored, 15 unscored), 130 minutes, a score from 100 to 1,000, and 720 to pass. There are only two question types: multiple choice (one correct answer out of four) and multiple response (two or more correct answers out of five or more options)
- **Four domains**: security 30%, resilience 26%, high performance 24%, cost 20%. Security has the largest share, but a single question usually tests two or three aspects at once
- **Reading questions**: find the constraint first (most cost-effective, least operational overhead, highest availability, no application changes), then eliminate the options that violate it. The remaining options are usually all "workable"; the difference is which one best fits that constraint
- **Regions and Availability Zones**: a Region is a geographic area independent of other Regions, and an Availability Zone is a group of isolated data centers within a Region. High availability means spanning Availability Zones; spanning Regions is for disaster recovery, regulation, or latency
- **Edge locations**: they only cache and forward; code and data stay in the Region
- **Shared responsibility**: AWS is responsible for the security of the cloud itself, and you are responsible for what you put in the cloud. The more managed the service, the less you are responsible for

## Key ideas

### Exam format

| Item | Details |
|---|---|
| Number of questions | 65: 50 scored, plus 15 unscored pilot questions that you cannot tell apart |
| Time | 130 minutes |
| Question types | Multiple choice: one correct answer and three distractors. Multiple response: two or more correct answers among five or more options, and the question says how many to select |
| Scoring | Converted to a scale of 100 to 1,000; 720 passes. Compensatory scoring: you do not need to pass every domain, only the total |
| Registration | 150 USD, at a Pearson VUE test center or with online proctoring; a Traditional Chinese version is available |
| Validity | 3 years |
| Recommended experience | At least one year of hands-on experience designing cloud architectures on AWS |

Unanswered questions count as wrong and wrong answers are not penalized, so answer every question. A multiple response question says how many to select; select that many.

### The four domains

| Domain | Weight | Tasks | Main posts |
|---|---|---|---|
| 1 Design Secure Architectures | 30% | Secure access to AWS resources; secure workloads and applications; data security controls | Part 1, 2-1, 4-1 |
| 2 Design Resilient Architectures | 26% | Scalable, loosely coupled architectures; highly available and fault-tolerant architectures | Part 3, 5, 6-1, 7-2 |
| 3 Design High-Performing Architectures | 24% | High-performing solutions for storage, compute, databases, networking, and data ingestion and transformation | Parts 2 to 6 |
| 4 Design Cost-Optimized Architectures | 20% | Cost optimization for storage, compute, databases, and networking | 7-3, and the cost section in each post |

The official exam guide also attaches a list of in-scope services (not exhaustive, and subject to change). What stands out is how broad it is: migration services (DMS, DataSync, Snow Family, Transfer Family, Application Migration Service) and security detection services (GuardDuty, Inspector, Macie, Security Hub) are all in scope, and these are the parts that are easiest to miss if you only read service introductions.

### How to read a question

An SAA question is usually a scenario followed by a question. The constraint in the question decides the answer. Below are common wordings and the direction they usually point to. These are tendencies, not rules; in the end you still have to read the scenario:

| Wording in the question | Meaning | Usually points to |
|---|---|---|
| MOST cost-effective | The cheapest option that meets the requirements | Pay-per-use billing, Spot, storage tiering; do not pick over-engineered options |
| LEAST operational overhead | The least you have to operate | Managed or serverless services; do not pick managing your own EC2 |
| highly available | Still serves when a single component or Availability Zone fails | Multiple Availability Zones, load balancing, Auto Scaling |
| fault tolerant | No interruption at all when something fails | Stricter than highly available; usually requires spare capacity |
| durable | Data must not be lost | S3, cross-AZ replication, backups |
| decouple | Components should not depend on each other directly | SQS, SNS, EventBridge |
| minimal changes to the application | No change to code or architecture | Managed services with the same engine, lift-and-shift migration tools |
| without traversing the public internet | Traffic must not cross the internet | VPC endpoint, PrivateLink, Direct Connect |
| temporary credentials | No long-term keys | IAM role, STS, Identity Center |

The order to read a question in:

1. **Read the final question first** to find the constraint and how many answers to select
2. **Then read the scenario** and note the hard requirements: data volume, latency, regulation, and existing technology (for example "already uses Kafka" or "the application depends on SMB file shares")
3. **Eliminate the options that violate a hard requirement**: those that cannot do it, need code changes, or run in a single Availability Zone
4. **Among the remaining options, pick the one that best fits the constraint**. The most common mistake in this step is choosing the "technically best" option instead of the one that best fits the question

### Global infrastructure

| Unit | What it is | What the exam cares about |
|---|---|---|
| Region | A geographic area, such as Tokyo `ap-northeast-1` or Taipei `ap-east-2` | Independent of each other; most services are scoped to a Region; available services and prices differ by Region; newer Regions must be enabled (opt-in) in the account first |
| Availability Zone (AZ) | A group of isolated data centers in a Region; each Region has at least three | Up to about 100 km apart, close enough for synchronous replication with single-digit millisecond latency; the basic unit of high availability |
| Local Zone | Extends some of a Region's services to a metropolitan area | For workloads that need low latency; for example, the Taipei Local Zone belongs to the Tokyo Region |
| Edge location | The sites where CloudFront keeps its cache (points of presence), spread worldwide | Only caches and forwards; the static IP addresses of Global Accelerator are also announced from the edge network |
| Outposts | An AWS rack installed in your own data center | When data must stay in your own data center but you want AWS services and APIs |

Two details that come up often:

- **An Availability Zone name does not necessarily mean the same data center**: for accounts created before November 2025, in the earliest few Regions, a name like `us-east-1a` is mapped to a physical Availability Zone separately for each account. To put resources from two accounts in the same physical Availability Zone, use the AZ ID (for example `apne1-az1`), which points to the same location in every account
- **A few services are global**: IAM, Organizations, Route 53, and CloudFront do not belong to any one Region. An IAM role created in Tokyo works just the same on a machine in the Taipei Region

**How to choose a Region**: AWS recommends considering four things, and the order matters:

1. **Regulation**: if the data has a residency requirement, you can only choose a Region that complies, and this overrides every other factor
2. **Latency**: measure the actual latency from users to each candidate Region
3. **Cost**: the same service is priced differently in different Regions, and cross-Region data transfer is billed separately
4. **Services and features**: new services and features usually launch in some Regions first, and a new Region's service list is also shorter

### The six Well-Architected pillars

AWS uses the Well-Architected Framework to describe a good architecture, divided into six pillars. The four exam domains map roughly to four of them:

| Pillar | The question it asks | Matching domain |
|---|---|---|
| Security | Are data and systems protected | Domain 1 |
| Reliability | Can the workload recover from failures and handle changes in load | Domain 2 |
| Performance efficiency | Are resources used where they should be, and can they keep up when demand changes | Domain 3 |
| Cost optimization | Are you paying for things you do not use | Domain 4 |
| Operational excellence | Can you deploy, monitor, and improve reliably | Spread across the domains |
| Sustainability | Are you reducing waste of resources and energy | Rarely asked directly |

The pillars involve trade-offs: for example, redundancy in an extra Availability Zone improves reliability and also raises cost. AWS's position is that security and operational excellence are usually not traded off against the other pillars.

### Shared responsibility model

AWS is responsible for security "of the cloud": data centers, hardware, networking, the virtualization layer, and the software under managed services. You are responsible for security "in the cloud": your data, who can access it, network rules, and encryption settings. The dividing line moves depending on the service:

| Service | AWS is responsible for | You are responsible for |
|---|---|---|
| EC2 | The physical hosts, the network, and virtualization | Operating system patching, installed software, Security Groups, data and encryption, IAM |
| RDS | All of the above, plus patching of the operating system and database engine, the backup mechanism, and failover | Database accounts and permissions, network access, whether to encrypt, parameter settings, the maintenance window |
| S3, DynamoDB, Lambda | The infrastructure, the platform, and the runtime environment | Data, access policies, encryption settings; for Lambda, also your code and its dependencies |

A common way to ask this is "after moving X from EC2 to a managed service, which tasks no longer need to be done".

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| The service must not be interrupted when a single Availability Zone fails | Span at least two Availability Zones (Multi-AZ); spanning Regions is not needed |
| Regulation requires the data to stay in a certain country | Choose a Region in that country; CloudFront and Global Accelerator only speed up access, and the data stays in its original Region |
| Users in one metropolitan area need extremely low-latency compute | Local Zone; if you only need to cache static content, use CloudFront |
| Data must stay in your own data center, but you want to use AWS services | Outposts |
| Resources in two accounts must land in the same physical Availability Zone | Align them by AZ ID, not by Availability Zone name |
| Which responsibilities go away after moving from EC2 to a managed service | Patching of the operating system and engine, and the underlying high-availability mechanism |

Common traps:

- **Treating cross-Region as the answer to high availability**: when the question only requires "no interruption when an Availability Zone fails", spanning Regions is over-engineering, with high cost and complexity
- **Treating the edge location as a place to run applications**: CloudFront only caches and forwards; a question will say so explicitly when it means edge compute (CloudFront Functions, Lambda@Edge)
- **Thinking IAM or Route 53 must be set up separately in each Region**: they are global services
- **Getting shared responsibility backwards**: for RDS, operating system patching is AWS's job, while for EC2 it is yours; but for any service, the data and the access permissions are yours

## Architecture

The logistics platform's starting point on AWS:

| Decision | Why | Cost |
|---|---|---|
| Tokyo as the main Region | Taiwan had no Region when it was founded; Tokyo has a full set of services, and the latency to Taiwan is acceptable for both parcel tracking and scanning | Every dynamic request has an extra round trip across the sea; the data is stored abroad (the platform has no residency requirement) |
| API, database, and cache all span three Availability Zones | Service continues when one Availability Zone fails, which is the precondition for the synchronous standby in DDIA 2-1 | Cross-AZ data transfer is billed; spare capacity has to be provisioned |
| The tracking page sits behind CloudFront | Static content is served from the edge location in Taipei, which also absorbs part of the traffic | Cache invalidation has to be handled after each redesign |
| Only one AWS account at the start | A team of six, whose first goal is to get live | Production and staging are mixed together, permissions are hard to separate, and the next post is where it goes wrong |

**After the Taipei Region opened**: in June 2025, AWS opened the Taipei Region (`ap-east-2`, with three Availability Zones). The team evaluated whether to move using the four factors:

- **Regulation**: the logistics data has no residency requirement, so this is not a reason
- **Latency**: the Driver App's scanning and the tracking API would be a bit faster, but the current latency is not causing problems
- **Cost**: the move itself takes engineering time, and the dual-running period means paying for two copies
- **Services and features**: the new Region's service list is shorter, and every service in use has to be checked one by one

The conclusion was not to move the main system for now. New services that are latency-sensitive will be evaluated for Taipei later, and where to put cross-Region standby is left to 7-2, when disaster recovery is discussed. The Taipei Region must be enabled in the account settings before it can be used.

## Practice questions

### 1. Data residency (Domain 1)

A fintech company in Taiwan is launching a new service on AWS. The regulator requires customers' personal data to be stored within Taiwan, and all of the service's users are in Taiwan. Which approach meets the requirement?

- A. Deploy in the Taipei Region
- B. Deploy in the Tokyo Region, with CloudFront in front, so that users in Taiwan access it from edge locations
- C. Deploy in the Singapore Region, with Global Accelerator to reduce latency
- D. Deploy in the Tokyo and Osaka Regions as standbys for each other

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Regulation is the condition that takes priority over other factors when choosing a Region: if the data must be in Taiwan, you can only choose a Region in Taiwan.

- B: CloudFront only caches and forwards content, and the data itself is still stored in Tokyo
- C: Global Accelerator improves the network path, and the data is still in Singapore
- D: Both Regions are in Japan, so no matter how good the standby is, it does not meet the residency requirement

</details>

### 2. Availability Zone failure (Domain 2)

A web application runs on two EC2 instances in a single Availability Zone. The company requires that the service not be interrupted when a single Availability Zone fails, and wants the cost to stay as low as possible. What should change?

- A. Deploy another copy in a different Region, and use Route 53 for failover
- B. Use an Auto Scaling group to spread the instances across two or more Availability Zones, with an Application Load Balancer in front
- C. Switch to larger instances and create snapshots every day
- D. Add two more EC2 instances in the same Availability Zone

<details>
<summary>Answer and explanation</summary>

**Answer: B**

The Availability Zone is the basic unit of high availability. With an Auto Scaling group that spans Availability Zones plus a load balancer, when one Availability Zone fails, traffic shifts to the instances in the other Availability Zones, and Auto Scaling also replaces the lost capacity.

- A: This can work, but a whole extra Region's worth of cost and complexity goes beyond the requirement
- C: It is still in a single Availability Zone, and snapshots only restore after the fact; they cannot keep the service running
- D: No matter how many instances, they are all in the same Availability Zone and fail together

</details>

### 3. Aligning Availability Zones across two accounts (Domain 3)

A company has two AWS accounts, and services in account A call services in account B frequently. To reduce latency and cross-AZ transfer charges, the team decides to put the instances on both sides in `us-east-1a`. After going live, they find that cross-AZ traffic has not decreased. What is the most likely cause and fix?

- A. Cross-account traffic always goes over the internet, so they should move to a single account
- B. `us-east-1a` ran out of capacity and AWS automatically placed the instances in other Availability Zones, so they should switch to a Dedicated Host
- C. The `us-east-1a` in the two accounts may map to different physical Availability Zones, so they should align them by AZ ID instead
- D. VPC Flow Logs must be enabled for traffic to take the shortest path

<details>
<summary>Answer and explanation</summary>

**Answer: C**

In older Regions and older accounts, Availability Zone names are mapped separately for each account, so `us-east-1a` in the two accounts is not necessarily the same data center. An AZ ID points to the same physical location in every account, so use it to align them.

- A: Cross-account traffic does not have to go over the internet; it can use a private network through VPC peering or Transit Gateway
- B: An instance is created in the Availability Zone you specify; when capacity runs out, the launch fails, and the instance is not moved elsewhere
- D: Flow Logs only record traffic and do not affect routing

</details>

### 4. Moving from EC2 to RDS (Domain 1, choose two)

A company moves a MySQL database it installed on EC2 to Amazon RDS for MySQL. After the move, which two tasks become AWS's responsibility? (Choose two.)

- A. The Security Group rules that allow which sources can connect to the database
- B. Database user accounts and permissions
- C. Patching of the database engine
- D. Security patching of the operating system
- E. Deciding whether to encrypt the data

<details>
<summary>Answer and explanation</summary>

**Answer: C, D**

RDS is a managed service. AWS patches the operating system and the database engine underneath, and you only choose the maintenance window.

- A: Network access rules are a setting "in the cloud", and you are responsible for them
- B: The accounts and permissions inside the database are your data, and you still manage them
- E: AWS provides the encryption feature, but whether to turn it on and which key to use are your decisions

</details>

### 5. Low-latency compute in a metropolitan area (Domain 3)

An online gaming company's main system is in the Tokyo Region. It wants players in Taipei to connect to match servers with extremely low latency, while keeping the existing VPC and management approach of the Tokyo Region. Which approach fits best?

- A. Use CloudFront to cache game assets
- B. Create EC2 instances for the match servers in the Taipei Local Zone
- C. Install AWS Outposts in the company's data center
- D. Use Global Accelerator to route Taipei traffic to Tokyo

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A Local Zone extends some of a Region's services to a metropolitan area. The Taipei Local Zone belongs to the Tokyo Region, so you can extend a subnet of the Tokyo VPC into it, and the compute runs in Taipei.

- A: CloudFront can only cache content; the match servers' compute cannot run there
- C: Outposts could do it, but it has to be placed in your own data center and you are responsible for the physical environment; the question has no such requirement, and the cost is much higher
- D: Global Accelerator improves the network path, but the compute is still in Tokyo, so the latency of that distance is not saved

</details>

### 6. Least operational overhead (Domain 4)

A data-cleanup program that takes about 5 minutes has to run every day in the early morning, and there is no other work the rest of the time. The question requires the least operational overhead. Which approach should you choose?

- A. A Lambda function, triggered on a schedule by EventBridge Scheduler
- B. Run it with cron on a server in the company's data center, then upload the results
- C. An ECS cluster running on self-managed EC2 instances, using a scheduled task
- D. One always-on EC2 instance, scheduled with cron

<details>
<summary>Answer and explanation</summary>

**Answer: A**

"Least operational overhead" points to managed or serverless services. Five minutes is within Lambda's maximum execution time (15 minutes), the schedule is handled by EventBridge Scheduler, there are no machines to manage, and you are billed only while it runs.

- B: This has the most operational overhead, plus an extra upload step
- C: You have to manage the EC2 instances under the cluster, which is more work than A
- D: You have to patch and monitor a machine that sits idle all day

</details>

### 7. Global services (Domain 1)

An administrator created an IAM role in the Tokyo Region console that lets EC2 read S3. Later the company launches new EC2 instances in the Taipei Region that need the same permissions. What is the simplest approach?

- A. Create a role with the same name again in the Taipei Region
- B. Configure access keys on the EC2 instances in Taipei
- C. Use AWS RAM to share the role to the Taipei Region
- D. Attach the same role directly to the EC2 instances in Taipei

<details>
<summary>Answer and explanation</summary>

**Answer: D**

IAM is a global service. A role does not belong to any Region, and it can be used from any Region in the same account.

- A: Not needed, and you cannot create a role with the same name in the same account anyway
- B: Putting long-term keys on machines is something to avoid, as the next post covers
- C: RAM is for sharing resources across accounts, not across Regions, and a role is not tied to a Region to begin with

</details>

Part 0 ends here. The logistics platform's first AWS account has everything in one place, six people share a few access keys, and the deployment script holds one too. Next: [Identity and Multiple Accounts](/en/post/aws/iam-multi-account/), starting with a key that got pushed to GitHub.

## References

- AWS Certification, [AWS Certified Solutions Architect – Associate (SAA-C03) Exam Guide](https://docs.aws.amazon.com/aws-certification/latest/solutions-architect-associate-03/solutions-architect-associate-03.html)
- AWS, [AWS Certified Solutions Architect – Associate](https://aws.amazon.com/certification/certified-solutions-architect-associate/) (exam duration, fee, languages, validity)
- AWS documentation: [AWS Regions](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-regions.html), [AWS Availability Zones](https://docs.aws.amazon.com/global-infrastructure/latest/regions/aws-availability-zones.html), [Document history (Taipei Region launch)](https://docs.aws.amazon.com/global-infrastructure/latest/regions/doc-history.html)
- AWS Whitepaper, [AWS Fault Isolation Boundaries: Availability Zones](https://docs.aws.amazon.com/whitepapers/latest/aws-fault-isolation-boundaries/availability-zones.html)
- AWS, [Local Zones locations](https://aws.amazon.com/about-aws/global-infrastructure/localzones/locations/)
- AWS Architecture Blog, [What to consider when selecting a Region for your workloads](https://aws.amazon.com/blogs/architecture/what-to-consider-when-selecting-a-region-for-your-workloads/)
- AWS Well-Architected Framework, [Definitions](https://docs.aws.amazon.com/wellarchitected/latest/framework/definitions.html)
- AWS, [Shared Responsibility Model](https://aws.amazon.com/compliance/shared-responsibility-model/)
- Amazon CloudFront Developer Guide, [What is Amazon CloudFront?](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Introduction.html)
