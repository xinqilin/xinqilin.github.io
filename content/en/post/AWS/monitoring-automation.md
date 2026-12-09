---
title: "Monitoring and Automation: CloudWatch Metrics, Alarms, and Logs, CloudTrail, Config, Systems Manager, and CloudFormation"
description: "AWS SAA series Part 7-1: starting from the night a disk filled up with no alarm, this post covers CloudWatch metrics, alarms, and logs, how CloudTrail and Config divide the work, and how Systems Manager and CloudFormation manage machines and changes."
sourceHash: "9f620371d1a5"
---

> **AWS SAA series** Part 7-1 | Previous: [Data Analytics](/en/post/aws/data-analytics/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [1-1 Identity and Multiple Accounts](/en/post/aws/iam-multi-account/) (the five accounts and SCPs), [3-1 EC2, Auto Scaling, and Load Balancing](/en/post/aws/ec2-autoscaling-elb/) (health checks). For how metrics, logs, and traces work together, see [Observability](/en/post/systemdesign/observability/) in the System Design series; this post covers only the AWS options.

## In brief

The route-planning service from 3-1 runs on EC2 and writes its logs to the local disk. The only alarm is set on CPU utilization at 80%.

```diagram
title: The disk filled up, and no alarm rang
actors: R Route plan EC2 | L ALB | W CloudWatch | D Dispatcher
note R: Logs fill the root disk [danger]
  The log rotation was misconfigured, so old files were never deleted. A week before Double 11 (the November 11 online shopping festival), traffic tripled the logs, and the root disk filled up in the middle of the night.
L -> R: Health check /health
R --> L: 200 OK
  The health check endpoint returns a fixed 200 and never touches the disk. The ALB thinks every machine is healthy and keeps sending requests.
D -> L: Submit dispatch plan
L -> R: Forward request
R --> D: 500 error [danger]
  Route calculation writes a temporary file, so it fails when the disk is full. The morning dispatcher kept retrying and finally called the on-call engineer.
note W: CPU alarm never fires [danger]
  By default, EC2 sends CloudWatch the CPU, network, disk read/write operations, and status checks, but not disk usage or memory. CPU stayed idle, so the alarm was OK the whole time. It took two hours for someone to find the cause.
note W: Alarms follow user impact [ok]
  The fix: install the CloudWatch agent to collect disk and memory usage, send logs to CloudWatch Logs, base alarms on the ALB's 5xx count and latency, and make the health check actually write a temporary file.
```

- **CloudWatch shows how the system performs, CloudTrail shows who did what, and Config shows what the configuration became**: these three are the ones most often confused with each other
- **Memory and disk usage need the CloudWatch agent**: the default EC2 metrics do not include them
- **Alarm on the symptoms users feel**: error rate and latency, not just CPU
- **CloudWatch Logs keeps data forever by default**: set the retention period yourself
- **CloudTrail by default keeps only 90 days of management events**: to keep them longer, or to record data events, create a trail
- **You can manage machines without opening SSH**: Systems Manager Session Manager, Run Command, and Patch Manager
- **Send every production change through CloudFormation**: a change set shows what will change first, and drift detection finds manual modifications

## Key ideas

### How the three services divide the work

| | CloudWatch | CloudTrail | Config |
|---|---|---|---|
| The question it answers | How is the system performing right now? | Who called which API, and when? | What is a resource's configuration now and in the past? Is it compliant? |
| Data | Metrics, logs, alarms | API call records | Configuration items, change history, relationships between resources, rule evaluation results |
| Typical use | Alarms, dashboards, triggering automatic scaling | Auditing, incident investigation | Compliance checks, tracking configuration changes, automatic remediation |

### CloudWatch metrics

- **Basic monitoring for EC2** gives one data point every 5 minutes (status checks every 1 minute); turning on **detailed monitoring** changes it to every 1 minute
- **Default EC2 metrics**: CPU, network, disk read/write for instance store, and status checks; EBS volumes have their own metrics
- **CloudWatch agent**: collects operating-system-level metrics (memory, disk usage) and logs, and can also be installed on on-premises servers
- **Custom metrics**: can be high resolution, down to 1 second
- **Retention**: up to 15 months; older data points are aggregated into coarser granularity, and data points with a period under 60 seconds are kept for only 3 hours

### Alarms

- **States**: OK, ALARM, INSUFFICIENT_DATA; the state must last for the specified number of periods before an action fires
- **Actions**: notify SNS, Auto Scaling actions, EC2 actions (stop, terminate, reboot, recover; recover works only with a failed system status check), create a Systems Manager OpsItem or incident
- **Composite alarm**: builds a rule from the states of several alarms, for example notify only when "error rate and latency are both abnormal", which reduces false alarms; a composite alarm cannot run EC2 or Auto Scaling actions
- Alarm state changes are also sent to EventBridge, which can trigger Lambda or Systems Manager Automation for automatic handling (6-1)

### CloudWatch Logs

- **Retention**: keeps data forever and never expires by default; set the number of retention days yourself
- **Log classes**: Standard and Essentials (formerly Infrequent Access); metric filters support only Standard
- **Metric filter**: finds keywords or patterns in logs, turns them into a metric, and then you set an alarm on it
- **Subscription filter**: sends logs in near real time to Kinesis Data Streams, Firehose, Lambda, or OpenSearch, usually arriving within three minutes
- **Logs Insights**: interactive querying and analysis of logs
- **Export to S3**: can take up to 12 hours to export, so it is not suited to continuous archiving; for continuous delivery to S3, use a subscription filter plus Firehose

### Other observability tools

- **Synthetics canary**: runs a script on a schedule that imitates a user calling endpoints and APIs
- **Container Insights**: collects metrics and logs from containerized applications (ECS, EKS)
- **X-Ray**: collects trace data on a request's path through services, to find which segment is slow
- **Cross-account observability**: within the same Region, view the metrics, logs, and traces of several accounts from one monitoring account
- **AWS Health**: health events for AWS services and your resources, which can be handled automatically through EventBridge

### CloudTrail

- **Event history**: on by default; lets you look up management events from the last 90 days
- **Trail**: delivers events continuously to S3 (and optionally CloudWatch Logs); the first copy of management events carries no CloudTrail charge, and you pay only for S3 storage
- **Management events and data events**: a trail records only management events by default (create, modify, delete resources); data events (S3 object level, Lambda Invoke, DynamoDB item level) must be turned on separately and are billed separately
- **Insights events**: detect unusual API call volume or error rates
- **Organization trail**: created in the management account and records events from all member accounts; member accounts cannot delete it
- **Log file integrity validation**: produces digest files with SHA-256 hashes and digital signatures, proving the logs were not tampered with
- **CloudTrail Lake**: closed to new customers from May 31, 2026; to query trail logs, use Athena on S3 instead (6-2)

### Config

- **Recording**: the configuration and change history of resources, and the relationships between them
- **Rules**: AWS-provided managed rules, or custom rules you write, continuously evaluate whether resources are compliant
- **Conformance pack**: a set of rules and remediation actions, deployed as one unit
- **Remediation**: fixes noncompliant resources with Systems Manager Automation documents, and can be set to remediate automatically
- **Aggregator**: collects configuration and compliance data from multiple accounts and Regions in one place (read-only)
- **Config only detects, it does not block**: to forbid something in advance, use an SCP (1-1)

### Systems Manager

- **Prerequisites**: the machine needs the SSM Agent and an IAM role that allows Systems Manager to manage it (for example `AmazonSSMManagedInstanceCore`); on-premises servers register with a hybrid activation
- **Session Manager**: log in without opening an inbound port, without a bastion, and without SSH keys; session records can be sent to S3 and CloudWatch Logs (2-1)
- **Run Command**: runs commands remotely on a group of machines
- **Patch Manager**: patches the operating system automatically according to a patch baseline
- **Automation**: automates common operational actions with runbooks, such as creating an AMI, cleaning up a disk, or restarting a service
- **Parameter Store**: stores configuration and secrets (1-2)

### CloudFormation

- **Change set**: before updating a stack, previews which resources will change, including which will be deleted or replaced
- **Drift detection**: finds where a resource's actual configuration differs from the template; it only reports and never fixes anything
- **StackSets**: one operation creates, updates, or deletes stacks across multiple accounts and Regions; with Organizations, it can deploy automatically to newly joined accounts
- **DeletionPolicy**: when a stack is deleted, `Retain` keeps the resource, `Snapshot` takes a snapshot before deleting, and `Delete` deletes it outright
- **Stack policy**: limits which resources can be updated, so important resources are not replaced during an update

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Monitor EC2 memory or disk usage | CloudWatch agent |
| Metrics once per minute | Detailed monitoring; for finer, a high-resolution custom metric |
| Alarm when a specific error appears in logs | Metric filter plus an alarm |
| Send logs in near real time to Lambda or another system | Subscription filter |
| Too many alarms, too noisy | Composite alarm |
| Recover EC2 automatically when the system status check fails | CloudWatch alarm recover action |
| Who deleted a resource, who changed a setting | CloudTrail |
| Record reads and deletes of S3 objects | CloudTrail data events |
| Prove audit logs were not tampered with | Log file integrity validation |
| API records of all accounts in one place, member accounts cannot turn it off | Organization trail |
| Change history of resource configuration, compliance checks | Config |
| Fix noncompliant resources automatically | Config rule plus Systems Manager Automation remediation |
| Log in to machines without SSH or a bastion | Session Manager |
| Patch many machines automatically | Patch Manager |
| Deploy the same baseline to all accounts and Regions | CloudFormation StackSets |
| Keep the database when the stack is deleted | DeletionPolicy `Retain` or `Snapshot` |
| Find resources someone changed by hand | Drift detection |
| Know before deployment whether a resource will be replaced | Change set |

Common traps:

- **Using CloudWatch to find out who changed a setting**: that is CloudTrail
- **Using CloudTrail to find out what a resource's past configuration looked like**: that is Config
- **Thinking Config can block a noncompliant action**: it only detects and remediates; to block, use an SCP or IAM
- **Thinking EC2 has a memory metric by default**: you need to install the agent
- **Thinking CloudTrail records S3 object reads by default**: data events must be turned on separately
- **Thinking drift detection will revert the resource**: it only reports

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Install the CloudWatch agent on the route-planning EC2 instances to collect memory and disk usage; send logs to CloudWatch Logs instead of writing them locally | The default metrics cannot see disk or memory | The agent configuration must go into the AMI and launch template |
| Main alarms now watch the ALB's 5xx ratio and p99 latency, with CPU as a reference only | Normal CPU does not mean the service is healthy | Thresholds must be tuned to actual traffic |
| The health check now actually writes a temporary file and reads the road network index once | A broken machine is removed by the ALB and replaced by the ASG | The health check must avoid depending on shared downstream services, or one downstream failure makes the whole fleet unhealthy at once |
| A disk usage alarm above 80% triggers an Automation runbook through EventBridge to clean up old files, and also sends a notification | No one has to be woken up at night | The runbook must be tested in staging first |
| Composite alarm: page the on-call engineer only when 5xx and latency are both abnormal; a single abnormal metric only sends a notification | Fewer false alarms at night | A problem in a single metric may be handled a bit later |
| Set 30-day retention on all log groups; logs needed for audits go to S3 through a subscription filter and Firehose | The default is to keep logs forever, and the cost keeps growing | Logs older than 30 days must be queried in S3 with Athena |
| A Synthetics canary walks through the parcel tracking and dispatch flows every 5 minutes | Finds problems before the dispatcher calls | The canary scripts also need maintenance |
| The organization trail goes to a bucket in the security account with log file validation on; S3 data events are on only for the proof-of-delivery photo and delivery record buckets | Member accounts cannot turn it off, and the records can prove they were not altered; data events cost extra, so turn on only what is needed | Object access in other buckets is not recorded |
| Config is on in all accounts, with the aggregator in the security account; conformance packs check EBS encryption, S3 not public, and security groups not open on port 22, and noncompliant resources are remediated automatically | Deviations from the standard are found and fixed automatically | Automatic remediation may undo someone's deliberate exception, so exceptions must be registered first |
| Each account's baseline (Config, alarms, the IAM role for operations) is deployed with StackSets, and new accounts get it automatically | A new account never misses it | A StackSets error affects every account, so deploy to the sandbox account first |
| Every production change goes through CloudFormation, with a change set reviewed before deployment and drift detection run daily | Manual fixes made in an emergency do not silently stay in the environment | Manual changes must be written back into the template afterward |
| Aurora and S3 buckets get a `DeletionPolicy` in the template (`Snapshot` for Aurora, `Retain` for buckets) | Accidentally deleting the stack does not delete the data | After the stack is deleted, the leftover resources must be cleaned up by hand |
| Patch EC2 operating systems with Patch Manager, with the maintenance window in the early morning, staging first and then production | No need to log in to each machine | Patch in batches to avoid rebooting everything at once |

## Practice questions

### 1. Memory metrics (Domain 3)

A team wants a notification when EC2 memory utilization exceeds 90%, but cannot find a memory metric in CloudWatch. What should they do?

- A. Turn on detailed monitoring for EC2
- B. Install the CloudWatch agent on the instance to collect the memory metric, then create an alarm
- C. Turn on CloudTrail data events
- D. Monitor memory with an AWS Config rule

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Memory is an operating-system-level metric, and the CloudWatch agent has to collect it.

- A: Detailed monitoring only makes the default metrics once per minute; there is still no memory metric
- C: CloudTrail records API calls
- D: Config records resource configuration, not performance metrics

</details>

### 2. Who terminated the instance (Domain 1)

A production EC2 instance was terminated last night, and the team needs to find out who did it, from which IP, and at what time. Where should they look?

- A. CloudWatch metrics
- B. CloudTrail event records
- C. VPC Flow Logs
- D. AWS Config compliance report

<details>
<summary>Answer and explanation</summary>

**Answer: B**

CloudTrail records every API call, including the caller, source IP, and time. `TerminateInstances` is a management event, which is recorded by default with 90 days of history.

- A: You would only see the metrics stop, not who did it
- C: Records network traffic, not API calls
- D: Shows the configuration change when the resource was deleted, but the caller has to come from CloudTrail

</details>

### 3. Fix noncompliant configuration automatically (Domain 1)

Company policy says no security group may open port 22 to 0.0.0.0/0. The security team wants to check all accounts continuously, remove that rule automatically when a violation is found, and keep a compliance history. What should they do?

- A. Check security groups with an AWS Config rule, and set up automatic remediation with Systems Manager Automation
- B. Monitor security groups with a CloudWatch alarm
- C. Scan all security groups with Lambda every week
- D. Detect with CloudTrail Insights

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Config continuously evaluates resource configuration and keeps the compliance history, and the remediation action runs automatically with an Automation document.

- B: CloudWatch alarms look at metrics, not resource configuration
- C: Violations can go unnoticed for up to a week, and you maintain the code and records yourself
- D: Insights finds unusual API call volume, not whether configuration is compliant

</details>

### 4. Log in without SSH (Domain 1)

A company requires that EC2 instances in private subnets have no inbound ports open, no bastion, and no SSH keys issued, but operators must still be able to log in to debug, and every session's activity must be recorded. What should they do?

- A. Build a bastion in a public subnet that allows only the company's IP
- B. Open port 22, but allow only the VPN's CIDR range
- C. Use EC2 Instance Connect to push temporary SSH keys
- D. Use Systems Manager Session Manager, with session records sent to S3 or CloudWatch Logs

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Session Manager connects through the SSM Agent, so it needs no inbound port, no bastion, and no SSH keys, and the session records can be kept.

- A: Violates the no-bastion requirement
- B: Violates the no-inbound-port requirement
- C: Still SSH, so port 22 must be open

</details>

### 5. A baseline for all accounts (Domain 2)

A company manages 80 accounts with AWS Organizations. Every account, in every Region in use, needs the same IAM role and CloudWatch alarms, and newly created accounts must get them automatically. What should they do?

- A. Create a CloudFormation stack manually in each account
- B. Create the IAM role with an SCP
- C. Use CloudFormation StackSets with automatic deployment enabled through Organizations
- D. Create the alarms with an AWS Config conformance pack

<details>
<summary>Answer and explanation</summary>

**Answer: C**

StackSets deploys to multiple accounts and Regions in one operation, and with Organizations it can deploy automatically to newly joined accounts.

- A: Doing it by hand in 80 accounts is error-prone, and new accounts are easy to miss
- B: An SCP only limits permissions and cannot create resources
- D: A conformance pack deploys Config rules and remediation, not IAM roles and alarms

</details>

### 6. Keep data when a stack is deleted (Domain 2)

A CloudFormation stack contains an RDS database. The team worries that someone might delete the stack by mistake and take the database with it. What should they do?

- A. Set `DeletionPolicy: Snapshot` or `Retain` on the RDS resource
- B. Turn on drift detection
- C. Turn on CloudTrail
- D. Use a change set

<details>
<summary>Answer and explanation</summary>

**Answer: A**

`Snapshot` takes a snapshot before deletion, and `Retain` keeps the resource instead of deleting it.

- B: Drift detection only reports configuration differences
- C: It only records who deleted it and does not prevent it
- D: A change set is for updating a stack; deleting the whole stack does not go through it

</details>

### 7. Alarm on logs and handle them in real time (Domain 3, choose two)

An application sends its logs to CloudWatch Logs. The team has two needs: first, raise an alarm when `PaymentFailed` appears more than 10 times per minute; second, hand every `FraudSuspected` log entry to Lambda in near real time. Which two things should they do? (Choose two)

- A. Turn on CloudTrail data events
- B. Create a subscription filter that sends logs matching `FraudSuspected` to Lambda
- C. Export logs to S3 every hour, then process them with Lambda
- D. Create a metric filter that counts `PaymentFailed`, then create an alarm on that metric
- E. Use an AWS Config rule

<details>
<summary>Answer and explanation</summary>

**Answer: B, D**

A metric filter turns logs into a metric so you can set an alarm; a subscription filter sends matching logs to Lambda in near real time.

- A: Data events record API calls, not application logs
- C: An export can take up to 12 hours, so it is not near real time
- E: Config deals with resource configuration

</details>

### 8. Integrity of audit logs (Domain 1)

An auditor requires proof that CloudTrail logs were not modified or deleted after delivery. What should they do?

- A. Turn on Transfer Acceleration for the log bucket
- B. Send the logs to CloudWatch Logs
- C. Turn on CloudTrail Insights
- D. Turn on CloudTrail log file integrity validation

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Integrity validation produces digest files with digital signatures, which can verify whether log files were modified or deleted. Add storing the logs in a bucket in another account with Object Lock turned on (4-1), and even administrators cannot change them.

- A: Transfer Acceleration only speeds up uploads
- B: It adds a copy but cannot prove the original files were not changed
- C: Insights finds unusual API calls

</details>

The platform can now see what is happening, and deviations from the standard are corrected automatically. But what if the whole Tokyo Region has the problem? The acquired warehousing company also still has a full on-premises data center waiting to be moved. Next post: [Disaster Recovery and Migration](/en/post/aws/disaster-recovery-migration/).

## References

- Amazon EC2 User Guide: [Monitor your instances using CloudWatch](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-cloudwatch.html), [Detailed monitoring](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/manage-detailed-monitoring.html), [Instance metrics](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/viewing_metrics_with_cloudwatch.html)
- Amazon CloudWatch User Guide: [Concepts](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/cloudwatch_concepts.html), [Publishing custom metrics](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/publishingMetrics.html), [CloudWatch agent](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Install-CloudWatch-Agent.html), [Using alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/AlarmThatSendsEmail.html), [Composite alarms](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/Create_Composite_Alarm.html), [Alarm actions for EC2](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/UsingAlarmActions.html), [Synthetics canaries](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch_Synthetics_Canaries.html), [Container Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ContainerInsights.html), [Cross-account observability](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/CloudWatch-Unified-Cross-Account.html)
- Amazon CloudWatch Logs User Guide: [What is CloudWatch Logs?](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/WhatIsCloudWatchLogs.html), [Metric filters](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/MonitoringLogData.html), [Subscriptions](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/Subscriptions.html), [Logs Insights](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/AnalyzingLogData.html), [Export to S3](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/S3Export.html)
- [AWS X-Ray](https://docs.aws.amazon.com/xray/latest/devguide/aws-xray.html), [AWS Health](https://docs.aws.amazon.com/health/latest/ug/what-is-aws-health.html)
- AWS CloudTrail User Guide: [What is CloudTrail?](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-user-guide.html), [Event history](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/view-cloudtrail-events.html), [Management events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-management-events-with-cloudtrail.html), [Data events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-data-events-with-cloudtrail.html), [Insights events](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/logging-insights-events-with-cloudtrail.html), [Organization trails](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/creating-trail-organization.html), [Log file integrity validation](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-log-file-validation-intro.html), [CloudTrail Lake](https://docs.aws.amazon.com/awscloudtrail/latest/userguide/cloudtrail-lake.html)
- AWS Config Developer Guide: [What is AWS Config?](https://docs.aws.amazon.com/config/latest/developerguide/WhatIsConfig.html), [Rules](https://docs.aws.amazon.com/config/latest/developerguide/evaluate-config.html), [Conformance packs](https://docs.aws.amazon.com/config/latest/developerguide/conformance-packs.html), [Remediation](https://docs.aws.amazon.com/config/latest/developerguide/remediation.html), [Aggregators](https://docs.aws.amazon.com/config/latest/developerguide/aggregate-data.html)
- AWS Systems Manager User Guide: [What is Systems Manager?](https://docs.aws.amazon.com/systems-manager/latest/userguide/what-is-systems-manager.html), [Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html), [Run Command](https://docs.aws.amazon.com/systems-manager/latest/userguide/run-command.html), [Patch Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/patch-manager.html), [Automation](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-automation.html), [Hybrid and multicloud](https://docs.aws.amazon.com/systems-manager/latest/userguide/systems-manager-hybrid-multicloud.html)
- AWS CloudFormation: [Change sets](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-updating-stacks-changesets.html), [Drift detection](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-cfn-stack-drift.html), [StackSets](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/what-is-cfnstacksets.html), [DeletionPolicy](https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-attribute-deletionpolicy.html), [Stack policies](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/protect-stack-resources.html)
- System Design series: [Observability](/en/post/systemdesign/observability/)
