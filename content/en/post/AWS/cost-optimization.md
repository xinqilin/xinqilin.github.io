---
title: "Cost Optimization: Purchase Options, Data Transfer Charges, and Budgets, Cost Anomaly Detection, Cost Explorer, Compute Optimizer, and Trusted Advisor"
description: "AWS SAA series Part 7-3: starting from a sandbox account that burned a month of budget over a long weekend, this post covers purchase options, data transfer charges, Budgets, Cost Explorer, Compute Optimizer, and Trusted Advisor."
sourceHash: "1d7993b9fd55"
---

> **AWS SAA series** Part 7-3 | Previous: [Disaster Recovery and Migration](/en/post/aws/disaster-recovery-migration/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [1-1 Identity and Multiple Accounts](/en/post/aws/iam-multi-account/) (SCPs), [2-1 VPC](/en/post/aws/vpc-networking/) (NAT and gateway endpoints), and [3-1 EC2, Auto Scaling, and Load Balancing](/en/post/aws/ec2-autoscaling-elb/) (purchase options). For how to estimate, see [Napkin Math](/en/post/systemdesign/napkin-math/) in the System Design series; this post covers only the AWS options.

## In brief

Every decision table in the earlier posts has a "cost" column, and in many rows the cost is money. Before Double 11 (the November 11 online shopping festival), the platform's bill was reviewed on its own by finance for the first time, and the cause was the sandbox account.

```diagram
title: After a long weekend, the sandbox account burned a month of budget
actors: E Engineer | S Sandbox account | B AWS Budgets | F Finance
E -> S: Launch 40 EC2s
  For Double 11, an engineer used CloudFormation to launch 40 large EC2 instances in the sandbox account, with one NAT Gateway per AZ, to simulate every driver in the country reporting location at the same time.
note S: Nobody stops it for four days [danger]
  The load test ended on Friday night, but the stack was not deleted and the load generator was still running. Instance hours, cross-AZ traffic, and NAT processing charges accumulated together for four days.
B -> F: Notified on the 28th [danger]
  The only budget was set on the whole organization, with the condition "actual spend exceeds 100% of the monthly budget". The production accounts happened to spend less that month, which offset the extra sandbox spend, so no email went out until the total went over on the 28th.
F -> E: Who launched this?
  Finance could see the EC2 spike in Cost Explorer, but the resources had no tags, so there was no way to tell which team or project they belonged to. In the end, someone dug through CloudTrail (7-1) to find who created the stack.
note B: Per account, on forecast [ok]
  The fix: a separate budget for each account that notifies the owner when the forecast says it will be exceeded; when the sandbox goes over, automatically apply an SCP that blocks launching new machines; turn on Cost Anomaly Detection; and require tags when resources are created and activate cost allocation tags.
```

- **Order of saving**: first turn off what is not used, then right-size, and only then commit to long-term usage with Savings Plans
- **Choose the purchase option by how stable the usage is**: Savings Plans for the steady baseline, Spot for work that can be interrupted, On-Demand for the rest
- **Data transfer is the charge most easily overlooked**: transfer out to the internet, across AZs, across Regions, and through a NAT all cost money; data into AWS is free
- **Stopping an EC2 instance does not stop the charges**: EBS and Elastic IPs are still billed
- **Budgets notify you before the limit is crossed**: they can use the forecast, and can also apply an SCP automatically or stop specified instances
- **Costs must be attributable to a team**: cost allocation tags must be activated before they show up in the bill

## Key ideas

### Four levers

| Lever | What to do | Tools |
|---|---|---|
| Turn off what is not used | Idle instances, undeleted stacks, unused Elastic IPs, old snapshots; stop development environments outside working hours | Trusted Advisor, Cost Anomaly Detection, schedules |
| Right-size | Shrink instances, disks, and Lambda memory to match actual usage | Compute Optimizer |
| Use the right purchase option | Commit to steady usage for one or three years; use Spot for work that can be interrupted | Savings Plans, Spot |
| Change the architecture | Reduce data transfer, tier storage, move to managed or serverless services | The earlier posts |

The order matters: if you buy three-year Savings Plans and only then find the instances were too large, you cannot get the committed amount back.

### Purchase options at a glance

| Option | Commitment | Discount (maximum published by AWS) | Covers |
|---|---|---|---|
| On-Demand | None | None | Everything |
| Compute Savings Plans | 1 or 3 years, a dollar amount per hour | 66% | EC2 (any family, size, Region, or operating system), Fargate, Lambda |
| EC2 Instance Savings Plans | 1 or 3 years, one family in one Region | 72% | EC2 in that family |
| Database Savings Plans | 1 or 3 years, a dollar amount per hour | 35% | Aurora, RDS, DynamoDB, ElastiCache, DocumentDB, and others |
| SageMaker AI Savings Plans | 1 or 3 years | 64% | SageMaker AI |
| Reserved Instances | 1 or 3 years | Depends on the service | EC2, RDS, ElastiCache, Redshift, and others; for EC2, AWS recommends Savings Plans instead |
| Spot | None | 90% | EC2 work that can be interrupted; Savings Plans do not cover Spot |

- **Payment options**: All Upfront, Partial Upfront, No Upfront; the more you pay upfront and the longer the term, the bigger the discount
- **Graviton**: AWS's ARM processors, up to 20% cheaper than comparable x86 instances; usable with EC2, Fargate, Lambda, and RDS, but your code and its dependencies must support ARM
- **Consolidated billing**: usage from all accounts in Organizations is combined, so they share volume pricing discounts and the discounts from Reserved Instances and Savings Plans; the management account can turn off discount sharing for individual member accounts

For long-term database usage in exam questions, the common answer is still RDS Reserved Instances; Database Savings Plans is the newer option.

### Data transfer

| Traffic | Charge |
|---|---|
| From the internet into AWS | Free |
| From AWS out to the internet | Charged; the first 100 GB each month is free |
| Across AZs within the same Region | Charged, counted in both directions (out and in) |
| Within the same AZ using private IPs | Free |
| Across Regions | The source Region charges for transfer out; the destination Region does not charge |
| From an AWS origin (S3, ALB, and so on) to CloudFront | No charge for origin fetch |
| Private subnet through a NAT Gateway | The NAT charges separately per GB processed (2-1) |
| To S3 or DynamoDB through a gateway endpoint | The endpoint is free (2-1) |

Ways to lower transfer charges:

- **Put static content and downloads behind CloudFront**: users get them from the edge, and the origin to CloudFront transfer is free
- **Use a gateway endpoint for S3 and DynamoDB from private subnets**: the traffic does not go through the NAT
- **Place components that exchange a lot of data close together**: but do not give up Multi-AZ to save on cross-AZ charges
- **S3 Requester Pays**: when another account downloads your data, the downloader pays for the transfer and the requests
- **Every public IPv4 address is charged**: do not give a public IP to anything that can sit in a private subnet (2-1)

### Storage and other costs

- **S3**: use lifecycle rules to move data to cheaper classes and clear out old versions; use Intelligent-Tiering when the access pattern is unknown (4-1)
- **EBS**: gp3 costs 20% less per GiB than gp2, and you buy performance separately (4-2); delete unused volumes and old snapshots
- **Logs**: CloudWatch Logs keeps data forever by default, so set a retention period (7-1)
- **DynamoDB**: delete data you no longer need with TTL; choose the capacity mode by traffic (5-2)
- **Stopped EC2**: no instance usage charge and no transfer charge, but EBS volumes and Elastic IPs are charged regardless of the instance's state

### Cost tools

| Tool | Purpose |
|---|---|
| Pricing Calculator | Estimate costs before moving to the cloud; a free web tool |
| Cost Explorer | View up to the past 13 months of spend and forecast the next 18 months; group by service, account, or tag; gives purchase recommendations |
| Budgets | Cost, usage, and the utilization and coverage of RIs and Savings Plans; notifies by email or SNS when actual or forecast spend crosses a threshold |
| Budget actions | When a threshold is crossed, apply an IAM policy or SCP, or stop specified EC2 or RDS instances (in the same account only) |
| Cost Anomaly Detection | Finds abnormal spend using machine learning; can monitor by service, member account, cost allocation tag, or cost category; individual or aggregated notifications; detects up to 24 hours after the usage occurs |
| Cost allocation tags | Two kinds, AWS-generated and user-defined; both must be activated before they appear in Cost Explorer and reports; appearing and activating each take up to 24 hours |
| Data Exports (CUR 2.0) | The most detailed cost and usage data, delivered to S3 on a schedule and queried with Athena (6-2) |
| Compute Optimizer | Recommends sizes for EC2, Auto Scaling groups, EBS, Lambda, ECS on Fargate, RDS, and Aurora based on CloudWatch metrics; looks at the past 14 days by default, extended to 93 days with paid enhanced metrics |
| Trusted Advisor | Six categories of checks: cost optimization, performance, security, fault tolerance, service limits, and operational excellence; the Basic plan has all the service limits checks and a few security checks, and the full set of checks requires Business Support+, Enterprise, or Unified Operations |

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Steady usage across different EC2 families, Fargate, and Lambda | Compute Savings Plans |
| Certain to use the same family in the same Region for three years, and wants the biggest discount | EC2 Instance Savings Plans (or Standard RI) |
| A batch job that can be interrupted and retried | Spot |
| A database that runs steadily for several years | RDS Reserved Instances (or Database Savings Plans) |
| Licenses tied to physical cores | Dedicated Hosts (3-1) |
| Notify when spend is forecast to exceed the budget | A Budgets forecast alert |
| Automatically restrict when the budget is exceeded | Budget actions (apply an SCP or IAM policy) |
| No fixed threshold, but want to catch a sudden jump in spend | Cost Anomaly Detection |
| Analyze past spend and forecast next month | Cost Explorer |
| Split costs by team or project | Cost allocation tags (must be activated) |
| The most detailed billing data, to analyze yourself | Data Exports (CUR 2.0) to S3, queried with Athena |
| Instances are too large and need to shrink | Compute Optimizer |
| Find idle resources and unused Elastic IPs | Trusted Advisor cost checks |
| Estimate before moving to the cloud | Pricing Calculator |
| Multiple accounts sharing Savings Plans discounts | Organizations consolidated billing |
| A private subnet reads and writes a lot of S3 | S3 gateway endpoint |
| Global users download a lot of files from S3 | CloudFront |
| A partner downloads your data and should pay for it | S3 Requester Pays |
| A development environment is unused at night and on weekends | Scheduled stop |

Traps:

- **Buying Savings Plans before right-sizing**: get the sizes right before committing
- **Thinking Savings Plans cover Spot**: they do not
- **Thinking a stopped EC2 instance costs nothing**: EBS and Elastic IPs are still charged
- **Thinking cross-AZ traffic is free**: cross-AZ traffic within a Region costs money too
- **Thinking Budgets stops all resources**: it can only apply a policy, or stop specified EC2 or RDS instances
- **Thinking a tag will appear in Cost Explorer once added**: the cost allocation tag must be activated first
- **Mixing up Cost Explorer and Budgets**: Cost Explorer is for viewing and analysis; Budgets sets thresholds and notifications

## Architecture

Cost decisions already made in earlier posts:

| Post | Decision | What it saves |
|---|---|---|
| [2-1](/en/post/aws/vpc-networking/) | Gateway endpoints for S3 and DynamoDB | NAT processing charges |
| [2-2](/en/post/aws/dns-edge-hybrid/) | Static files served from S3 through CloudFront | Transfer-out charges and load on the origin |
| [3-1](/en/post/aws/ec2-autoscaling-elb/) | One-year Compute Savings Plans for the baseline, Spot for the nightly route recalculation | Compute charges |
| [3-2](/en/post/aws/containers-serverless/) | Lambda for proof-of-delivery photos; Fargate Spot for the staging API | Idle capacity |
| [4-1](/en/post/aws/s3-storage/) | Photos move to Glacier Instant Retrieval after 30 days and to Deep Archive after 1 year; noncurrent versions are deleted after 30 days | Storage charges |
| [4-2](/en/post/aws/block-file-storage/) | gp3 instead of gp2 | Disk charges |
| [5-1](/en/post/aws/relational-databases/) | Aurora readers scale automatically; staging uses Serverless v2 scaled down to 0 ACU | Database charges off-peak |
| [5-2](/en/post/aws/dynamodb-caching/) | 90-day TTL on location records, history exported to S3 | DynamoDB storage |
| [6-2](/en/post/aws/data-analytics/) | Parquet with partitions, one workgroup per team to limit scanned data | Athena scan charges |
| [7-1](/en/post/aws/monitoring-automation/) | Logs kept for 30 days | CloudWatch Logs storage |

New decisions in this post:

| Decision | Why | Cost |
|---|---|---|
| Each account gets its own budget, notifying that account's owner when the forecast exceeds 80% and when actual spend exceeds 100% | An organization-level budget lets accounts offset each other | The budget amounts need adjusting every quarter |
| When the sandbox budget is exceeded, automatically apply an SCP that blocks creating EC2 and NAT Gateways | Stops new machines from being launched, without waiting for a person | Resources already running are unaffected, so you rely on the notification to find someone; lifting the SCP requires the platform team |
| Turn on Cost Anomaly Detection, monitoring by member account and by the `team` tag, with direct notification on an anomaly | No need to guess thresholds in advance, and it would have caught this spike | Detection can lag by up to 24 hours |
| Resources must be created with `team`, `service`, and `env` tags (an SCP checks the tags in the request), and cost allocation tags are activated | Costs can be attributed to teams | Resources that do not support tags and shared costs have to be split separately |
| Sandbox resources get an expiry-date tag, and expired stacks are cleaned up weekly | Sandbox resources should not stay forever | The owner must be notified before cleanup |
| Data Exports sends CUR 2.0 to an S3 bucket in the management account, and Athena produces a monthly cost report per team | More detailed than Cost Explorer, and allocation rules can be customized | One more report to maintain |
| Turn on Compute Optimizer across the organization and review it monthly; right-size first, then buy Savings Plans | Cut the waste before committing | Smaller sizes must be load-tested in staging first |
| When the 3-1 Compute Savings Plans expires, renew at the lowest usage after right-sizing, still one year and No Upfront | The architecture is still changing (Graviton is being evaluated), so one year is more flexible; usage above the commitment is billed at On-Demand rates | A smaller discount than three years with All Upfront |
| Evaluate Database Savings Plans for the Aurora writer and the two always-on readers | The database is the biggest piece of steady usage | After committing, changing Aurora sizes is also affected |
| Test the route planning service on Graviton | Up to 20% cheaper than comparable instances | The route network calculation library has to be recompiled and verified |
| Staging EC2 and ECS services are stopped at night and on weekends with EventBridge Scheduler (6-1) | More than half of the week nobody uses them | Overtime and cross-time-zone testing must request an extension first |
| Do not consolidate services into one AZ to save cross-AZ charges | The Multi-AZ setups in 3-1 and 5-1 are the basis of high availability | Cross-AZ transfer charges continue |

## Practice questions

### 1. Mixed compute usage (Domain 4)

A company has very steady compute usage, including several EC2 families, ECS on Fargate, and Lambda. It may change instance families in the future, and may move some services to another Region. The company wants a discount in exchange for a commitment while keeping flexibility. What should it buy?

- A. Spot Instances
- B. EC2 Instance Savings Plans
- C. Standard Reserved Instances
- D. Compute Savings Plans

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Compute Savings Plans apply to any family, size, Region, and operating system, and also cover Fargate and Lambda.

- A: Spot can be interrupted, and it is not a way to trade a commitment for a discount
- B: Tied to one family in one Region, and does not cover Fargate or Lambda
- C: Tied to instance attributes, and does not cover Fargate or Lambda

</details>

### 2. An interruptible batch job (Domain 4)

A video transcoding batch job processes that day's files every night. Each job takes only a few minutes and can be rerun if it fails, as long as everything is done by the next morning. What is the cheapest compute choice?

- A. On-Demand
- B. Spot, with multiple instance types and multiple AZs
- C. Dedicated Hosts
- D. Three-year EC2 Instance Savings Plans

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Work that can be interrupted, can be rerun, and has flexible timing is the classic use of Spot; multiple types and multiple AZs lower the chance of interruption.

- A: Works, but costs far more than Spot
- C: Used for licensing or compliance, and the most expensive
- D: The job runs only a few hours each night, so committing to a full day of usage is not worthwhile

</details>

### 3. Stop it before the limit is crossed (Domain 4, choose two)

A company lets developers experiment freely in a sandbox account. Finance requires that the owner be notified when the month's spend is forecast to exceed the budget, and that creating new EC2 instances be blocked automatically once actual spend exceeds it. Which two things should the company do? (Choose two.)

- A. Have someone check Cost Explorer every morning
- B. Create a CloudWatch billing alarm that sends an email when triggered
- C. Create an AWS Budgets budget with an alert on the forecasted amount
- D. Configure a budget action that applies an SCP blocking EC2 creation to the sandbox account when the budget is exceeded
- E. Turn on Trusted Advisor

<details>
<summary>Answer and explanation</summary>

**Answer: C, D**

Budgets can alert on the forecast; a budget action automatically applies an SCP or IAM policy when the budget is exceeded.

- A: Manual, not automatic, and the problem might be noticed a day late
- B: A billing alarm looks at the current estimated charges, not the month-end forecast, and it cannot apply an SCP
- E: Trusted Advisor finds idle resources; it does not manage budgets

</details>

### 4. Splitting costs by team (Domain 4)

Several teams at a company share one production account. Finance wants to split costs by team every month. The resources already have a `team` tag, but Cost Explorer cannot group by that tag. What is the most likely cause?

- A. The tag has not been activated as a cost allocation tag
- B. Cost Explorer does not support tags
- C. CloudTrail must be turned on first
- D. Each team must have its own organization in AWS Organizations

<details>
<summary>Answer and explanation</summary>

**Answer: A**

A user-defined tag must be activated as a cost allocation tag in the Billing console before it appears in Cost Explorer and reports; appearing and taking effect each take up to 24 hours.

- B: Cost Explorer can group by cost allocation tags
- C: CloudTrail records API calls and has nothing to do with cost attribution
- D: Not needed; splitting into accounts is another approach, but it is not the cause here

</details>

### 5. Anomalies with no threshold (Domain 4)

A company has 60 accounts. Each account's spend varies widely and also changes with the seasons, so it is hard to set a fixed budget threshold. Finance wants to be notified as soon as the spend of a service or account suddenly becomes abnormal. What should it use?

- A. AWS Compute Optimizer
- B. AWS Budgets, with a fixed threshold per account
- C. AWS Cost Anomaly Detection
- D. AWS Pricing Calculator

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Cost Anomaly Detection uses machine learning to learn the usual spending pattern and finds anomalies, so you do not set thresholds yourself.

- A: Gives size recommendations, not anomaly notifications
- B: A fixed threshold reflects seasonal changes poorly, and you would have to maintain 60 of them
- D: Used for estimating beforehand

</details>

### 6. Instances that are too large (Domain 4)

A team suspects that its EC2 and Lambda configurations are all oversized. It wants recommendations for smaller sizes based on past actual usage, without writing its own analysis code. What should it use?

- A. AWS Budgets
- B. The AWS Cost Explorer forecast
- C. AWS Compute Optimizer
- D. AWS Config

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Compute Optimizer analyzes CloudWatch metrics and recommends sizes for EC2, Auto Scaling groups, EBS, Lambda, and more.

- A: Manages budgets and notifications
- B: Forecasts future spend, not sizes
- D: Records configuration and does not analyze usage

</details>

### 7. The downloader pays (Domain 4)

A research institute publishes a dataset of several hundred TB in S3, and AWS accounts of other companies will download it in large volumes. The institute wants the downloading account to pay for the transfer and the requests. What should it do?

- A. Enable Requester Pays on the bucket
- B. Put the dataset behind CloudFront
- C. Switch to S3 Glacier Deep Archive
- D. Create an IAM user for each downloader

<details>
<summary>Answer and explanation</summary>

**Answer: A**

With Requester Pays enabled, the requester pays for requests and transfer, and the bucket owner pays only for storage.

- B: Lowers latency and part of the transfer cost, but the institute still pays
- C: Retrieval involves waiting, and it does not change who pays
- D: Adds management work and does not change who pays

</details>

### 8. Charges that continue after stopping (Domain 4, choose two)

A development team stopped all its EC2 instances on Friday night and found on Monday that there were still related charges over the weekend. Which two charges still accrue while an instance is stopped? (Choose two.)

- A. The attached EBS volumes
- B. The instance's data transfer charges
- C. The instance's usage hours
- D. The Elastic IP allocated to the instance
- E. The instance's vCPU license fees

<details>
<summary>Answer and explanation</summary>

**Answer: A, D**

EBS volumes and Elastic IPs are charged regardless of the instance's state.

- B, C: A stopped instance has no usage charge and no data transfer charge
- E: The operating system license fee is part of the instance usage charge, so it is not charged while stopped either

</details>

Counting from choosing the Region in Part 0 to here, every decision the logistics platform has made on AWS has been written down in a table. The last post covers no new services; it ties these decisions together with 20 scenario questions. Next: [Final Review](/en/post/aws/saa-final-review/).

## References

- AWS Savings Plans User Guide: [What are Savings Plans?](https://docs.aws.amazon.com/savingsplans/latest/userguide/what-is-savings-plans.html), [Plan types](https://docs.aws.amazon.com/savingsplans/latest/userguide/plan-types.html)
- [Amazon EC2 Spot Instances](https://aws.amazon.com/ec2/spot/), [AWS Graviton](https://aws.amazon.com/ec2/graviton/), [Amazon EC2 On-Demand pricing](https://aws.amazon.com/ec2/pricing/on-demand/), [EC2 instance lifecycle](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-instance-lifecycle.html), [EBS General Purpose SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html)
- [Understanding data transfer charges](https://docs.aws.amazon.com/cur/latest/userguide/cur-data-transfers-charges.html), [Amazon CloudFront pay-as-you-go pricing](https://aws.amazon.com/cloudfront/pricing/pay-as-you-go/)
- AWS Billing and Cost Management: [Consolidated billing](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/consolidated-billing.html), [Turning off discount sharing](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/ri-turn-off.html), [Cost allocation tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/cost-alloc-tags.html), [Activating user-defined tags](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/activating-tags.html)
- AWS Cost Management User Guide: [Cost Explorer](https://docs.aws.amazon.com/cost-management/latest/userguide/ce-what-is.html), [Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html), [Budget actions](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-controls.html), [Cost Anomaly Detection](https://docs.aws.amazon.com/cost-management/latest/userguide/manage-ad.html)
- [AWS Data Exports](https://docs.aws.amazon.com/cur/latest/userguide/what-is-data-exports.html), [AWS Compute Optimizer](https://docs.aws.amazon.com/compute-optimizer/latest/ug/what-is-compute-optimizer.html), [AWS Trusted Advisor](https://docs.aws.amazon.com/awssupport/latest/user/trusted-advisor.html), [Trusted Advisor check reference](https://docs.aws.amazon.com/awssupport/latest/user/trusted-advisor-check-reference.html), [AWS Pricing Calculator](https://docs.aws.amazon.com/pricing-calculator/latest/userguide/what-is-pricing-calculator.html)
- System Design series: [Napkin Math](/en/post/systemdesign/napkin-math/)
