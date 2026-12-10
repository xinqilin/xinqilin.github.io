---
title: "Containers and Serverless: ECS, EKS, and Fargate, Lambda Concurrency and Limits, and API Gateway and Step Functions"
description: "AWS SAA series Part 3-2: starting from a Lambda function that exhausted the database connections, this post covers how to choose between ECS, EKS, and Fargate, Lambda concurrency and limits, RDS Proxy, and API Gateway and Step Functions."
sourceHash: "2205a43737e4"
---

> **AWS SAA series** Part 3-2 | Previous: [EC2, Auto Scaling, and Load Balancing](/en/post/aws/ec2-autoscaling-elb/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [3-1 EC2, Auto Scaling, and Load Balancing](/en/post/aws/ec2-autoscaling-elb/). For the principles behind connection pools and backpressure, see [Vertical Scaling, Horizontal Scaling, and Stateless Services](/en/post/systemdesign/scaling-stateless/) in the System Design series; this post only covers the choices on AWS.

## In brief

The logistics platform's APIs all run on ECS with Fargate, so nobody manages machines. Some small jobs are not worth keeping a container running all the time, so they became Lambda functions. One of them: after a driver uploads a proof-of-delivery photo to S3, a Lambda function generates a thumbnail and sets the order status to "delivered". It handles a few dozen photos a second and ran for half a year without trouble.

```diagram
title: Lambda exhausts the database connections
actors: D Driver App | S S3 | F Lambda | P PostgreSQL | A Orders API
D -> S: Upload POD photo
S -> F: One trigger per photo
  After the delivery peak of Double 11 (the November 11 online shopping festival), there are thousands of photos a second. S3 event notifications invoke Lambda asynchronously, and Lambda can add thousands of execution environments every 10 seconds, so it quickly scales to several hundred concurrent executions.
note F: Concurrency hits 800 [danger]
F -> P: 2 connections each [danger]
  Following best practice, the code creates a connection pool outside the handler, so each execution environment holds two connections. 800 execution environments mean 1,600 connections, far above the database's connection limit.
note P: Connections exhausted [danger]
A -> P: Open connection [danger]
P --> A: too many connections [danger]
  The real victim is the orders API: it cannot get a connection either, so every order a merchant creates and every status update from a driver fails.
note F: Reserved concurrency 100 [ok]
  The stopgap: set reserved concurrency to 100 on this function, so Lambda runs at most 100 at a time. Events beyond that are throttled; asynchronous events stay in Lambda's internal queue and are retried for up to 6 hours, so no photo is lost.
F -> P: Via RDS Proxy [ok]
  The later fix: Lambda connects to RDS Proxy instead. The proxy keeps a connection pool and funnels many short-lived client connections into a small number of database connections.
```

- **Decide who manages the machines first**: with Fargate and Lambda you do not; ECS/EKS on EC2 means you manage the instances, in exchange for more control and a lower long-term cost
- **ECS or EKS**: use ECS unless you need Kubernetes; use EKS only when the team already uses Kubernetes or needs portability across clouds
- **Task role for the application, execution role for ECS**: use the task role when the container reads S3; use the execution role to pull the image, ship logs, and read secrets
- **Lambda scales faster than what it calls**: cap it with reserved concurrency, protect the database with RDS Proxy, or put SQS in between (6-1)
- **Lambda's limits are clues in service-selection questions**: execution time (the exam answer is 15 minutes), memory of 10 GB, a synchronous payload of 6 MB; beyond these, use containers
- **API Gateway REST APIs have more features, HTTP APIs are cheaper**: if you need API keys, usage plans, caching, or WAF, you need a REST API
- **Step Functions orchestrates multiple steps**: Standard runs for up to one year with exactly-once semantics; Express runs for up to 5 minutes and suits high volumes of short workflows

## Key ideas

### How to choose a compute option

| | Who manages the machines | Billing | Good for |
|---|---|---|---|
| EC2 | You | Instance hours | Control over the operating system, special hardware, long-running stateful services (3-1) |
| Elastic Beanstalk | AWS builds the EC2 instances, load balancing, and scaling for you, and you can still see them | The cost of the underlying resources; Beanstalk itself is free | Traditional web applications that need quick deployment |
| ECS/EKS on EC2 | You manage the instances; the platform schedules the containers | Instance hours | Large numbers of long-running containers, with Savings Plans and Spot to keep costs down |
| ECS/EKS on Fargate | AWS | vCPU and memory per task | Containers when you do not want to manage machines |
| Lambda | AWS | Number of requests and execution time (GB-seconds) | Event-driven, short-lived work with fluctuating traffic |

### Containers: ECS, EKS, and Fargate

**ECS terms**: task definition (the container specification: image, CPU, memory, ports, roles), task (a running set of containers), service (keeps a set number of tasks running, can attach to an ALB and auto scale), cluster.

**Where the capacity comes from**:

- **Fargate**: serverless, and each task has its own isolated environment; **Fargate Spot** uses spare capacity and gives a two-minute warning before reclaiming it
- **EC2**: you choose the instance type and count, and connect them with a capacity provider to an Auto Scaling group
- **ECS Managed Instances**: runs on EC2, but AWS manages the infrastructure
- **ECS Anywhere**: registers on-premises servers to an ECS cluster

**Networking**: use `awsvpc` mode, where each task has its own ENI and private IP and you can apply security groups to it directly.

**Two roles**:

| | Task role | Task execution role |
|---|---|---|
| Who uses it | The application inside the container | The ECS and Fargate agents |
| Used for | Calling S3, DynamoDB, SQS, and so on | Pulling images from ECR, sending logs to CloudWatch Logs with awslogs, and fetching values from Secrets Manager or Parameter Store to inject as environment variables |
| Can the application get it? | Yes | No |

**EKS**: AWS manages the Kubernetes control plane (billed per cluster); nodes can be EKS Auto Mode (AWS manages the nodes too), managed node groups, self-managed nodes, Fargate, or a mix.

| | ECS | EKS |
|---|---|---|
| Learning curve | Low, AWS-native concepts | You need to know Kubernetes |
| Portability | Tied to AWS | Standard Kubernetes API, so you can move to other environments |
| Control plane cost | Free | Billed per cluster |
| Ecosystem | Integration with AWS services | Kubernetes tools and packages (Helm, operators, and so on) |

Images live in **ECR**, where you can turn on the Inspector vulnerability scanning from 1-3.

### Lambda limits

| Item | Limit |
|---|---|
| Execution time | The standard exam answer is 15 minutes; since November 2026, a function triggered by ordinary events can be set to 30 minutes |
| Memory | 128 MB to 10,240 MB; CPU is allocated in proportion to memory |
| `/tmp` | 512 MB to 10,240 MB |
| Deployment package | 50 MB zipped upload, 250 MB unzipped including layers; 10 GB for a container image |
| Payload | 6 MB each for the request and response of a synchronous invocation; 1 MB for asynchronous |
| Concurrency | 1,000 per Region by default (can be raised on request); each function can add at most 1,000 execution environments every 10 seconds |
| Layers | At most 5 |

For work beyond these limits (long batch jobs, large amounts of memory, a need for GPUs), use Fargate, EC2, or AWS Batch.

### Lambda invocation types and error handling

| Type | Examples | On failure |
|---|---|---|
| Synchronous | API Gateway, ALB, a direct SDK call | Lambda does not retry automatically; the caller decides |
| Asynchronous | S3 events, SNS, EventBridge | Lambda retries 2 more times by default; on throttling or system errors it retries for up to 6 hours; finally it sends the event to an on-failure destination or a DLQ |
| Event source mapping | SQS, Kinesis, DynamoDB Streams, Kafka | Lambda polls the source; at-least-once processing; for stream sources, the whole batch is retried on failure |

An on-failure destination can be SQS, SNS, S3, Lambda, or EventBridge, and carries more information about the invocation than a DLQ, which can only be SQS or SNS.

### Lambda concurrency and cold starts

- **Reserved concurrency**: the most concurrency this function can use, and a guarantee that it always has that much. No extra charge. Use it to **protect downstream systems**, or to keep one function from consuming the whole account's concurrency
- **Provisioned concurrency**: execution environments that are initialized in advance, with no cold start; charged separately. You can adjust the amount on a schedule
- **SnapStart**: when you publish a version, Lambda takes a snapshot of the initialized execution environment and later resumes from the snapshot, which shortens cold starts. Supported on Java 11 and later, Python 3.12 and later, and .NET 8 and later
- **Initialize outside the handler**: keep SDK clients and database connections outside the handler, so later invocations in the same execution environment can reuse them

### Lambda with a VPC and databases

- **Connecting to a VPC**: Lambda reaches resources in private subnets (RDS, ElastiCache) through a Hyperplane ENI
- **A Lambda function in a VPC that needs the internet**: placing it in a public subnet does not give it a public IP; to reach the internet, put it in a private subnet whose route goes through a NAT gateway (2-1); for AWS services you can also use a VPC endpoint
- **RDS Proxy**: lets the application pool and share database connections; on failover it connects to the standby instance automatically and preserves the application's connections; it can use IAM authentication, with the database credentials stored in Secrets Manager

Two other things you will see often: **Lambda@Edge** was covered in 2-2; a **Function URL** gives a function its own dedicated HTTPS endpoint without going through API Gateway.

### API Gateway

| | REST API | HTTP API | WebSocket API |
|---|---|---|---|
| Positioning | Full-featured | Lean and cheaper | Two-way real-time communication |
| API keys, usage plans, per-client throttling | Yes | No | |
| Caching, request validation, body transformation | Yes | No | |
| WAF | Can attach | Cannot | |
| Endpoint types | edge-optimized (default), regional, private | regional | |
| Authorization | IAM, Cognito user pool, Lambda authorizer, resource policy | IAM, JWT, Lambda authorizer | |

- **Endpoint types**: edge-optimized goes through the nearest CloudFront edge location; regional is for clients in the same Region (or you put your own CloudFront in front); private can only be reached from a VPC through an interface endpoint
- **Throttling**: by default, an account gets 10,000 requests per second in each Region, with a burst capacity of 5,000
- **Integration timeout**: the REST API default is 29 seconds; for work that takes longer, make it asynchronous: respond "accepted" first, then process it with Step Functions or SQS

### Step Functions

Chains multiple steps (Lambda, ECS tasks, DynamoDB, SQS, and so on) into a state machine, with built-in retries, error handling, parallelism, and waiting.

| | Standard | Express |
|---|---|---|
| Maximum execution time | 1 year | 5 minutes |
| Semantics | exactly-once | At-least-once for asynchronous; at-most-once for synchronous |
| Billing | By number of state transitions | By number of executions, duration, and memory |
| Good for | Order flows, workflows that wait for human review, long workflows that need auditing | High-volume, short-lived event processing |

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Run containers, no server management, least operational effort | ECS on Fargate |
| Already using Kubernetes, needs portability | EKS |
| The application in a container needs to access S3 | ECS task role |
| ECS cannot pull the image from ECR or ship logs | Task execution role |
| A containerized job can be interrupted, lowest cost | Fargate Spot (or EC2 Spot) |
| A short event-triggered job with fluctuating traffic | Lambda |
| The job exceeds Lambda's time or memory limit | Fargate, EC2, or AWS Batch |
| Lambda opens too many database connections | RDS Proxy, plus reserved concurrency |
| One function must not use up the account's concurrency, or must protect a downstream system | Reserved concurrency |
| Zero cold starts required during fixed hours | Provisioned concurrency (can be scheduled) |
| A Java function has slow cold starts | SnapStart |
| A Lambda function in a VPC needs to call an external API | Put it in a private subnet and route through a NAT gateway |
| Each customer has its own API key and usage limit | API Gateway REST API usage plans |
| The cheapest API front end, only JWT authentication needed | API Gateway HTTP API |
| An API that only callers inside the VPC can reach | API Gateway private API |
| A multi-step workflow that waits days for human review | Step Functions Standard |
| A workflow that runs at high volume per second and finishes within seconds | Step Functions Express |

Common traps:

- **Mixing up the task role and the execution role**: put the application's permissions in the task role
- **Assuming Lambda retries synchronous invocations automatically**: it does not; only asynchronous ones
- **Putting Lambda in a public subnet to reach the internet**: Lambda does not get a public IP
- **Assuming an HTTP API can also attach WAF and cache**: only REST APIs can
- **Assuming provisioned concurrency is free**: it is charged separately; reserved concurrency is the one with no charge
- **Chaining a long workflow with Lambda**: use Step Functions, and do not wait inside a function

## Architecture

| Decision | Why | Cost |
|---|---|---|
| The main APIs run on ECS on Fargate, and staging uses Fargate Spot | No instances to manage; staging can tolerate interruption | Fargate costs more per unit than managing your own EC2, offset by the Compute Savings Plans from 3-1 |
| Use ECS, not EKS | The team has no Kubernetes experience and no need for multi-cloud | Tied to AWS |
| One task role per service with only the permissions it needs; each execution role can only get its own secrets | The least privilege from 1-1, extended to containers | The number of roles grows with the number of services |
| The proof-of-delivery photo Lambda gets reserved concurrency of 100 and connects to RDS Proxy | However far the function scales, the database has a connection limit | Photo processing is delayed at peak; the proxy is billed by the database's vCPUs |
| Order status updates become messages to SQS, consumed by the order service at its own pace | Lambda no longer writes the order table directly, and the downstream system controls its own speed (6-1 covers this) | Status updates become asynchronous, with a delay of a few seconds |
| The partner-facing API uses API Gateway REST API: one API key and usage plan per partner, with the WAF from 1-3 attached | Throttling and metering per partner | More expensive than an HTTP API |
| The return flow uses Step Functions Standard: create the return, wait for the driver to pick it up (up to 7 days), inspect, refund | The state of every step is visible and failures retry automatically; no compute cost while waiting | The workflow definition has to be maintained along with the code |
| Turn on SnapStart for the Java Lambda functions in development | Cold starts drop from several seconds | Unique values generated during initialization (such as random seeds) need careful handling |

## Practice questions

### 1. Containers without managing servers (Domain 3)

A team has containerized a dozen microservices. It has no Kubernetes experience and wants to manage no servers or cluster capacity, with the least operational burden. What should it use?

- A. ECS with Fargate
- B. EKS with self-managed nodes
- C. ECS with an EC2 Auto Scaling group
- D. Install Docker on EC2 by hand

<details>
<summary>Answer and explanation</summary>

**Answer: A**

ECS concepts are simpler than Kubernetes, and Fargate frees you from managing instances and capacity.

- B: You need to know Kubernetes and manage the nodes yourself
- C: You have to manage the instances and scaling
- D: You manage everything yourself

</details>

### 2. A container accessing S3 (Domain 1)

An ECS task on Fargate needs to read and write an S3 bucket. What is the most secure approach?

- A. Put an IAM user's access keys in environment variables
- B. Add S3 permissions to the task execution role
- C. Specify a task role with S3 permissions in the task definition
- D. Make the bucket public

<details>
<summary>Answer and explanation</summary>

**Answer: C**

A task role's permissions go to the application inside the container, using short-term credentials, so there are no keys to manage.

- A: Long-term keys can leak (the incident in 1-1)
- B: The execution role is for the ECS and Fargate agents; the application cannot get it
- D: Violates every security requirement

</details>

### 3. Lambda exhausts the database (Domain 2, choose two)

A Lambda function triggered by SQS writes to Amazon RDS for MySQL. At traffic peaks, the database reports too many connections, and other applications cannot connect either. Which two things should you do? (Choose two.)

- A. Change the database to a larger instance type
- B. Set reserved concurrency on the function to limit its maximum concurrency
- C. Increase the Lambda memory
- D. Turn on provisioned concurrency
- E. Add RDS Proxy between Lambda and the database

<details>
<summary>Answer and explanation</summary>

**Answer: B, E**

RDS Proxy pools and shares connections; reserved concurrency limits the function's concurrency, so the number of connections has an upper bound. With an SQS trigger, messages that are not processed stay in the queue for the next attempt; you can also set the maximum concurrency directly in the SQS event source mapping.

- A: It can raise the connection limit, but it only postpones the problem; with more traffic it will fail the same way
- C: Memory affects execution speed, not the number of connections
- D: Provisioned concurrency solves cold starts and may even put more environments online connected at once

</details>

### 4. Zero cold starts at fixed hours (Domain 3)

An API is built from API Gateway and Lambda. Every weekday from 9 a.m. to 10 a.m. traffic surges, and product requires that responses during this window have no delay caused by cold starts. What should you do?

- A. Set reserved concurrency
- B. Set provisioned concurrency, and raise it on a schedule before 9 a.m.
- C. Set the function's memory to the maximum
- D. Increase the timeout

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Provisioned concurrency initializes execution environments in advance, so there are no cold starts; raising it on a schedule only during the peak keeps the cost down.

- A: Reserved concurrency only guarantees and limits concurrency; it does not initialize anything in advance
- C: It may make initialization a bit faster, but cold starts still happen
- D: It has nothing to do with cold starts

</details>

### 5. A Lambda function in a VPC needs the internet (Domain 1)

A Lambda function is connected to a VPC so that it can reach an RDS database in a private subnet. Now it also has to call an external payment gateway API, but the connection keeps timing out. What should you do?

- A. Keep Lambda in the private subnet, and point the private subnet's default route to a NAT gateway in a public subnet
- B. Assign an Elastic IP to Lambda
- C. Move the Lambda function to a public subnet
- D. Create a gateway endpoint for the payment gateway

<details>
<summary>Answer and explanation</summary>

**Answer: A**

A Lambda function connected to a VPC has no public IP, so to reach the internet it must go through a NAT gateway.

- B: You cannot assign an Elastic IP to Lambda
- C: In a public subnet it still has no public IP, so it still cannot get out
- D: A gateway endpoint supports only S3 and DynamoDB

</details>

### 6. Throttling per customer (Domain 1)

A company wants to open its data API to hundreds of paying customers. Each customer has its own API key and a monthly call limit, and the results of popular queries should be cached to reduce the backend load. What should it use?

- A. API Gateway HTTP API
- B. API Gateway REST API, with usage plans and API caching
- C. ALB with Lambda
- D. Lambda Function URL

<details>
<summary>Answer and explanation</summary>

**Answer: B**

REST APIs support API keys, usage plans (throttling and quotas), and caching.

- A: HTTP APIs have no API keys, usage plans, or caching
- C, D: Neither manages usage by customer API key

</details>

### 7. A long-running workflow (Domain 2)

An insurance claim workflow: receive the application, check the documents automatically, wait for a claims specialist to review (which may take days), pay, and notify the customer. Every step must be traceable, failures must retry automatically, and each claim must be paid only once. What should orchestrate it?

- A. One Lambda function that calls each step in order
- B. A chain of SQS queues
- C. A Step Functions Express workflow
- D. A Step Functions Standard workflow

<details>
<summary>Answer and explanation</summary>

**Answer: D**

A Standard workflow can run for up to one year, is exactly-once, lets you trace the state of every step, and costs no compute while waiting.

- A: Lambda has an execution time limit, so it cannot wait for days
- B: It can be done, but you would write the workflow state, retries, and waiting yourself
- C: Express runs for at most 5 minutes, and for asynchronous it is at-least-once

</details>

### 8. Beyond Lambda's limits (Domain 3)

A video transcoding job takes 1 to 2 hours each time, needs 16 GB of memory, and is triggered by S3 upload events. It currently runs on Lambda and often fails with timeouts. The operational burden must be small. What should you do?

- A. Set the Lambda timeout and memory to the maximum
- B. Switch to Step Functions Express and split the transcoding across multiple Lambda functions
- C. Use Lambda@Edge
- D. Have the S3 event trigger an EventBridge rule that starts an ECS on Fargate task to run the transcoding

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Both the execution time and the memory exceed Lambda's limits; Fargate has no such limits and needs no server management.

- A: Memory tops out at 10 GB, and the execution time is nowhere near 1 hour
- B: Express runs for at most 5 minutes, and transcoding cannot always be split up
- C: Lambda@Edge has stricter limits and a different purpose

</details>

Compute is covered. Next is data: photos, logs, and backups all go into S3, but each has a different access frequency, retention period, and regulatory requirement. Next post: [S3](/en/post/aws/s3-storage/).

## References

- Amazon ECS Developer Guide: [What is Amazon ECS?](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/Welcome.html), [Task IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-iam-roles.html), [Task execution IAM role](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task_execution_IAM_role.html), [Task networking](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/task-networking.html), [Fargate capacity providers](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/fargate-capacity-providers.html)
- Amazon EKS User Guide: [What is Amazon EKS?](https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html), [Compute](https://docs.aws.amazon.com/eks/latest/userguide/eks-compute.html)
- AWS Elastic Beanstalk Developer Guide, [What is AWS Elastic Beanstalk?](https://docs.aws.amazon.com/elasticbeanstalk/latest/dg/Welcome.html)
- AWS Lambda Developer Guide: [Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html), [Understanding Lambda function scaling](https://docs.aws.amazon.com/lambda/latest/dg/lambda-concurrency.html), [Configuring reserved concurrency](https://docs.aws.amazon.com/lambda/latest/dg/configuration-concurrency.html), [Configuring provisioned concurrency](https://docs.aws.amazon.com/lambda/latest/dg/provisioned-concurrency.html), [Asynchronous invocation](https://docs.aws.amazon.com/lambda/latest/dg/invocation-async.html), [Error handling and automatic retries](https://docs.aws.amazon.com/lambda/latest/dg/invocation-retries.html), [Event source mappings](https://docs.aws.amazon.com/lambda/latest/dg/invocation-eventsourcemapping.html), [Giving Lambda functions access to resources in a VPC](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc.html), [Enable internet access for VPC-connected functions](https://docs.aws.amazon.com/lambda/latest/dg/configuration-vpc-internet.html), [Lambda SnapStart](https://docs.aws.amazon.com/lambda/latest/dg/snapstart.html), [Function URLs](https://docs.aws.amazon.com/lambda/latest/dg/urls-configuration.html), [Best practices](https://docs.aws.amazon.com/lambda/latest/dg/best-practices.html)
- AWS Compute Blog, [Announcing 30-minute timeout for on-demand AWS Lambda event functions](https://aws.amazon.com/blogs/compute/announcing-30-minute-timeout-for-on-demand-aws-lambda-event-functions/)
- Amazon RDS User Guide, [Amazon RDS Proxy](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-proxy.html)
- Amazon API Gateway Developer Guide: [Choose between REST APIs and HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-vs-rest.html), [API endpoint types](https://docs.aws.amazon.com/apigateway/latest/developerguide/api-gateway-api-endpoint-types.html), [Control and manage access to REST APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/apigateway-control-access-to-api.html), [Quotas](https://docs.aws.amazon.com/apigateway/latest/developerguide/limits.html)
- AWS Step Functions Developer Guide, [Choosing workflow type](https://docs.aws.amazon.com/step-functions/latest/dg/choosing-workflow-type.html)
