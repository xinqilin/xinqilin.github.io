---
title: "EC2, Auto Scaling, and Load Balancing: Purchasing Options, Placement Groups, Scaling Policies, Health Checks, and ALB, NLB, and GWLB"
description: "AWS SAA series Part 3-1: starting from a midnight scale-out for the November 11 shopping festival that kept failing, this post covers EC2 purchasing options and placement groups, Auto Scaling scaling policies and health checks, and how to choose between ALB, NLB, and GWLB."
sourceHash: "92beefa1860b"
---

> **AWS SAA series** Part 3-1 | Previous: [DNS, Edge, and Hybrid Connectivity](/en/post/aws/dns-edge-hybrid/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [2-1 VPC](/en/post/aws/vpc-networking/) (subnets, security groups). For the principles of load balancing and autoscaling, see [Load Balancing in Depth](/en/post/systemdesign/load-balancing/) in the System Design series; this post covers only how to choose on AWS.

## In brief

Most of the logistics platform's services run in containers (next post), with one exception: the vehicle dispatch and route planning service. At startup it loads the road network of all Taiwan into memory and uses a lot of CPU and memory, so it runs directly on EC2, managed by one Auto Scaling group with an ALB in front. At midnight on Double 11 (the November 11 online shopping festival), merchants all submit pickup requests at once.

```diagram
title: Double 11 midnight: scaled-out instances keep getting killed
actors: U Merchants | L ALB | G Auto Scaling | N New instance | O On-call eng.
U -> L: Midnight surge [danger]
note L: Existing instances at 95% CPU [danger]
G -> N: Scale out on CPU
  The scaling policy is target tracking: keep average CPU at 50%. As soon as CPU spikes, the Auto Scaling group launches ten more instances.
note N: Loading the road network takes 8 min
  A new instance boots, starts the JVM, and loads several GB of road network into memory. It takes 8 minutes before it can answer requests.
L -> N: Health check fails [danger]
  The ALB health check calls /health, which fails until loading finishes. The Auto Scaling group uses ELB health checks, and the grace period is 3 minutes.
G -> N: Unhealthy, terminate [danger]
  As soon as the grace period ends, the Auto Scaling group marks the instance that is still loading as unhealthy, terminates it, and launches a new one, which is killed again 3 minutes later. Capacity never grows.
U -> L: Retries add load [danger]
O -> G: Grace period to 10 min [ok]
  The fix that night: make the grace period longer than the startup time. The new instances survive loading, and twenty minutes later CPU is back to normal.
O -> G: Scheduled scaling + warm pool [ok]
  The fix afterward: for known peaks (every morning, every shopping-festival midnight), use scheduled scaling to bring capacity up an hour ahead; also add a warm pool of instances that are already initialized and stopped, so scale-out brings them online in a minute.
note N: Ready in one minute [ok]
```

- **Choose the EC2 purchasing option by how stable the usage is**: use Savings Plans for the steady baseline, Spot for work that can be interrupted, and On-Demand for short-term and bursty work; use Dedicated Hosts only when a license is tied to physical cores
- **AWS recommends Savings Plans over Reserved Instances**: Compute Savings Plans are not limited by family or Region, and also cover Fargate and Lambda
- **Target tracking is the default scaling policy**; for predictable peaks use scheduled or predictive scaling, and add a warm pool for services that start slowly
- **The health check grace period must be longer than the startup time**, or Auto Scaling kills instances that are not ready yet
- **ALB sees HTTP, NLB sees TCP/UDP, GWLB chains firewall appliances**: choose NLB for a fixed IP, and ALB for routing by path or host name
- **Cross-zone defaults differ**: always on for ALB; off by default for NLB and GWLB

## Key ideas

### EC2 purchasing options

| Option | Commitment | Discount | Best for |
|---|---|---|---|
| On-Demand | None | None | Short-term, bursty, unpredictable workloads |
| Compute Savings Plans | 1 or 3 years, a dollar amount per hour | Up to 66% | Steady baseline; any family, size, Region, or operating system, and also covers Fargate and Lambda |
| EC2 Instance Savings Plans | 1 or 3 years, one family in one Region | Up to 72% | You are sure to keep using the same family |
| Reserved Instances | 1 or 3 years; Standard or Convertible | Standard is the highest | The older way; AWS recommends switching to Savings Plans |
| Spot | None | Largest (up to about 90%) | Work that can be interrupted: batch, CI, stateless services |
| Dedicated Instances | None | None | Compliance requires hardware not shared with other customers |
| Dedicated Hosts | On-demand or reserved | Up to 70% when reserved | Licenses tied to physical sockets or cores (BYOL), or when you need to control which host an instance is placed on |
| On-Demand Capacity Reservations | No commitment term | None (can be combined with Savings Plans or regional RIs) | Guarantee capacity in a specific AZ, for example for disaster recovery or an event |

A few details:

- **Scope of Reserved Instances**: a regional RI does not reserve capacity, it only gives a discount; a zonal RI reserves capacity in the specified AZ
- **Spot interruption**: when EC2 needs the capacity back, it sends an interruption notice two minutes ahead; a rebalance recommendation may come before that. On interruption the instance can be terminated, stopped, or hibernated. Savings Plans do not cover Spot
- **Spot allocation strategy**: use several instance types and several AZs, and choose price-capacity-optimized (recommended by AWS), which balances price against the chance of interruption
- **Capacity Blocks for ML**: reserve a GPU cluster for a period of time, for machine learning training

### Instance types and placement groups

The family letter roughly indicates the purpose: M (general purpose), T (burstable, CPU usage is normally low), C (compute), R and X (memory), I and D (local storage), P, G, Inf, Trn (accelerators). A `g` in the name means AWS Graviton (ARM), which is usually cheaper than the equivalent x86.

| Placement group | How it places instances | Best for |
|---|---|---|
| Cluster | Close together in one AZ | HPC, or nodes that need low latency and high bandwidth between them; the cost is that they all share the AZ's failure |
| Partition | Split into partitions, each on different racks; at most 7 partitions per AZ | Large systems that replicate data themselves, such as HDFS, Cassandra, and Kafka |
| Spread | Each instance on different hardware; at most 7 instances per AZ | A few critical instances that must not fail together |

Two more common exam topics:

- **IMDSv2**: the second version of the instance metadata service, accessed with a session token. You can require IMDSv2 only, which lowers the risk of SSRF stealing role credentials
- **Hibernate**: saves memory contents to the encrypted EBS root volume and restores them on the next start; suited to applications that start slowly or need warmed-up memory

### Auto Scaling group

- **Launch template**: defines the AMI, instance type, security group, IAM role, and so on. The older launch configurations no longer support new instance types, and accounts created after October 2024 cannot create them at all
- **Capacity**: minimum, desired, maximum; spans multiple AZs and balances across them automatically
- **Mixed instances**: one group can mix On-Demand and Spot, and several instance types

**Scaling policies**:

| Policy | How it works | When to use |
|---|---|---|
| Target tracking | Keeps a metric at a target value, for example average CPU 50% or requests per target | The default choice; strongly recommended by AWS |
| Step | Adds or removes in steps, depending on how far a CloudWatch alarm is breached | When you want different reactions for different degrees of breach |
| Simple | When the alarm fires, adds or removes a fixed number, then waits for the cooldown (default 300 seconds) | The older way |
| Scheduled | Adjusts capacity at specified times | Predictable peaks, such as each workday morning or a shopping festival |
| Predictive | Analyzes historical data to find daily or weekly patterns and scales ahead of time | Load with a regular cycle |

**Health checks and lifecycle**:

- **Health checks**: by default the EC2 status checks; you can add ELB health checks so an instance whose application has died is also replaced
- **Health check grace period**: a new instance is not replaced for failing health checks during the grace period, so set it longer than the application's startup time
- **Instance warmup**: during warmup a new instance is not counted in the metrics, which keeps target tracking from scaling out too much
- **Lifecycle hook**: pauses the launch or termination process (up to one hour by default) so you can run custom actions, such as shipping logs before termination
- **Warm pool**: a set of already initialized instances, in the stopped or running state, that come online faster than booting from scratch during scale-out
- **Instance refresh**: replaces instances in batches with a new launch template, for example to change the AMI

### Elastic Load Balancing

| | ALB | NLB | GWLB | CLB |
|---|---|---|---|---|
| Layer | L7 (HTTP, HTTPS, gRPC) | L4 (TCP, UDP, TLS, QUIC) | L3 (IP packets) | Previous generation |
| Routing | By host name, path, header, method, query string, source IP | By connection | Sends traffic to appliances such as firewalls, then back | Basic |
| Targets | Instances, IPs, Lambda | Instances, IPs, ALB | Appliances (instances, IPs) | Instances |
| Fixed IP | No, use the DNS name | One per AZ, and you can assign an Elastic IP | | No |
| Cross-zone | Always on (can be turned off on the target group) | Off by default | Off by default | |
| Other | Integrates with WAF; can authenticate users with Cognito or OIDC (HTTPS listener) | Very low latency; preserves the client IP | Uses GENEVE (port 6081); across VPCs, use a GWLB endpoint | AWS recommends migrating |

Common details:

- **Deregistration delay**: when a target is removed, wait for in-flight requests to finish; the default is 300 seconds (range 0 to 3600)
- **Sticky sessions**: the ALB uses a cookie to keep the same user on the same target; there are two kinds, duration-based and application-based cookies
- **ALB behind an NLB**: when you need both a fixed IP and L7 routing, register the ALB as a target of the NLB
- **X-Forwarded-For**: the ALB puts the client IP in this header; the source IP the backend sees is the ALB's

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Steady 24-hour operation for 3 years, may change instance family or move to Fargate later | Compute Savings Plans |
| Interruptible, time-flexible batch work at the lowest cost | Spot, with several instance types |
| Software license tied to physical cores or sockets | Dedicated Hosts |
| Hardware must not be shared with other customers, but no need to control the host | Dedicated Instances |
| Guarantee capacity in a specific AZ for a specific period, without a long commitment | On-Demand Capacity Reservations |
| Lowest latency between nodes | Cluster placement group |
| A few critical instances must not fail at the same time | Spread placement group |
| A fixed peak every day at 9 a.m. | Scheduled scaling (or predictive scaling) |
| New instances are terminated while still starting | Lengthen the health check grace period |
| Ship logs before termination, or register with an external system at startup | Lifecycle hook |
| Send to different services by URL path or host name | ALB listener rule |
| Need a fixed IP, TCP/UDP, very low latency | NLB |
| Need a fixed IP and path-based routing | An ALB behind an NLB (or Global Accelerator) |
| Deploy a third-party firewall appliance to inspect traffic | GWLB |
| Users must sign in before accessing the application, with no code changes | ALB authentication action (Cognito or OIDC) |

Common traps:

- **Assuming Reserved Instances always reserve capacity**: only zonal RIs do
- **Choosing Spot for a database that cannot be interrupted**: Spot can be reclaimed at any time
- **Assuming Savings Plans also discount Spot**: they do not cover it
- **Treating a cluster placement group as high availability**: it lives in a single AZ and exists for performance
- **Using simple scaling to answer "least configuration, automatically stay at the target value"**: that is target tracking
- **Assuming an ALB has a fixed IP**: it does not; a fixed IP needs an NLB or Global Accelerator
- **NLB cross-zone is on by default**: it is off by default, and load is uneven when AZs have different numbers of targets

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Route planning grace period of 10 minutes, longer than the longest startup time | Instances that are still loading are no longer killed | A new instance that is truly broken takes longer to be replaced |
| Target tracking on requests per target, not CPU | CPU is also high while the road network loads, so it does not represent load | You must first measure how many requests each instance can handle |
| Scheduled scaling an hour before known peaks; predictive scaling the rest of the time | Capacity is already online before the peak arrives | A wrong forecast costs a little extra |
| Warm pool holds initialized, stopped instances | Scale-out drops from 8 minutes to about 1 minute | Stopped instances still incur EBS charges |
| Compute Savings Plans for the baseline | 3-2 moves some services to Fargate, which Compute Savings Plans also cover | A 1-year commitment; a wrong usage estimate is wasted money |
| Spot for the nightly nationwide route recalculation, mixing 5 instance types, price-capacity-optimized | The work can be rerun in batches, so an interruption loses only one batch | The code must handle the two-minute interruption notice and save its state |
| ALB splits by path: `/dispatch/*` to route planning, the rest to the container services | One ALB serves several backends | The number of listener rules has a limit, and priorities must be managed |
| A partner large e-commerce merchant needs an IP allowlist: put an NLB in front of the ALB, with Elastic IPs | Their firewall accepts only fixed IPs | The cost of one more load balancer |
| Instances accept only IMDSv2 | Lowers the risk of SSRF stealing role credentials | Old SDKs must be upgraded |
| The acquired warehousing company has a WMS with a license tied to physical cores; if moved to AWS, only Dedicated Hosts will work | The license terms require visibility of sockets and core counts | Left to be evaluated during the 7-2 migration |

## Practice questions

### 1. Long-term steady compute (Domain 4)

A company's service runs steadily 24 hours a day and is expected to run for at least 3 more years. It currently runs on the EC2 M family, may switch to Graviton instances next year, and plans to move some services to Fargate. Which purchasing option saves the most money while keeping flexibility?

- A. 3-year Standard Reserved Instances
- B. Spot
- C. 3-year EC2 Instance Savings Plans
- D. 3-year Compute Savings Plans

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Compute Savings Plans are not limited by instance family, size, or Region, and also cover Fargate and Lambda, so the discount continues after a family change or a move to Fargate.

- A: Standard RIs are tied to instance attributes, so changing family loses the discount
- B: Spot can be interrupted, so it does not suit a 24-hour service
- C: EC2 Instance Savings Plans are tied to a family and do not cover Fargate

</details>

### 2. Interruptible batch (Domain 4)

An image processing job handles hundreds of thousands of images a day. It can be split into batches and rerun, and there is no strict completion time. What should you do to get the lowest cost?

- A. On-Demand instances
- B. Dedicated Hosts
- C. Spot, using several instance types and several AZs, with the price-capacity-optimized allocation strategy
- D. 1-year Reserved Instances

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Work that can be interrupted and rerun suits Spot; spreading across several types and AZs with price-capacity-optimized lowers the chance of interruption.

- A: No discount
- B: One of the most expensive options, used for licensing or compliance
- D: For a job that runs only part of each day, a long commitment wastes money

</details>

### 3. A license tied to cores (Domain 4)

A company wants to move a commercial database to EC2. Its license is based on the number of physical sockets and cores, and the company wants to reuse its existing license. Which option should it use?

- A. Dedicated Hosts
- B. On-Demand instances with shared tenancy
- C. Dedicated Instances
- D. Spot

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Dedicated Hosts let you see the physical host's sockets and core count and control which host an instance is placed on, which supports this kind of BYOL license.

- B, D: Shared hardware cannot satisfy a license based on physical cores
- C: Dedicated Instances give you dedicated hardware, but you cannot see the sockets and cores or control placement

</details>

### 4. Network latency for HPC (Domain 3)

A fluid dynamics simulation runs in parallel on dozens of EC2 instances. The nodes constantly exchange data, and network latency is the bottleneck. What should you do?

- A. Put the instances in a spread placement group
- B. Use a partition placement group
- C. Put the instances in a cluster placement group in one AZ, using an instance type that supports high network bandwidth
- D. Spread the instances across three AZs

<details>
<summary>Answer and explanation</summary>

**Answer: C**

A cluster placement group places instances close together in one AZ, giving the lowest latency and the highest bandwidth.

- A: Spread puts each instance on different hardware, which actually raises latency, and allows at most 7 instances per AZ
- B: Partition is for isolating hardware failures, not for latency
- D: Latency across AZs is higher than within one AZ

</details>

### 5. Terminated right after scaling out (Domain 2)

An Auto Scaling group uses ELB health checks. The application takes 7 minutes to start. During scale-out, new instances are terminated and replaced after a few minutes, and capacity never grows. What is the most likely fix?

- A. Raise the maximum capacity
- B. Change the health check to use only EC2 status checks
- C. Change the scaling policy from target tracking to simple scaling
- D. Set the health check grace period longer than 7 minutes

<details>
<summary>Answer and explanation</summary>

**Answer: D**

During the grace period, a failed health check does not cause the instance to be replaced; the grace period must be longer than the application's startup time.

- A: The capacity limit is not the problem; the problem is that new instances do not survive
- B: This keeps instances from being terminated, but they also would not be replaced later when the application really fails
- C: The scaling policy has nothing to do with instances being marked unhealthy

</details>

### 6. A predictable peak (Domain 2)

An internal system has a fixed login peak every workday from 8:50 to 9:10 a.m. Target tracking reacts too slowly, and users complain that the first few minutes are slow. What should you do with the least configuration?

- A. Switch to step scaling
- B. Use scheduled scaling at 8:30 to raise the desired capacity
- C. Shorten the cooldown
- D. Set the minimum capacity permanently to the peak size

<details>
<summary>Answer and explanation</summary>

**Answer: B**

For a predictable peak, use scheduled scaling to have capacity ready before it; predictive scaling can also handle this kind of pattern, but a schedule is the most direct.

- A: It still waits for a metric to breach before reacting, so it is just as slow
- C: The cooldown affects the wait between two simple scaling actions and cannot make the first scale-out happen earlier
- D: It works, but wastes money the rest of the time

</details>

### 7. A fixed IP plus path routing (Domain 1)

A web application sits behind an ALB, which sends requests to different services by path. A large customer's firewall allows only allowlisted fixed IPs. Without changing the path routing, what should you do?

- A. Create an NLB with Elastic IPs and register the ALB as a target of the NLB
- B. Replace the ALB with a Classic Load Balancer
- C. Assign Elastic IPs to the ALB
- D. Create a Gateway Load Balancer

<details>
<summary>Answer and explanation</summary>

**Answer: A**

An NLB has a fixed IP in each AZ and you can assign Elastic IPs to it; registering the ALB as an NLB target gives you both the fixed IP and the ALB's path routing. Global Accelerator is another approach.

- B: CLB is the previous generation and has no fixed IP either
- C: An ALB cannot be assigned Elastic IPs
- D: GWLB is for chaining firewall appliances, not for serving traffic externally

</details>

### 8. Routing and sign-in (Domain 1, choose two)

An application must send `/orders/*` and `/reports/*` to two different groups of EC2 instances, and users must first sign in through the company's OIDC identity provider. The development team does not want to implement sign-in in the application. Which two things should you do? (Choose two.)

- A. Use a Gateway Load Balancer
- B. Add an authenticate-oidc action to the ALB's HTTPS listener
- C. Use an NLB, separating the two EC2 groups by port
- D. Allow only the company's IPs in the security group
- E. Use an ALB, with listener rules that have a path-pattern condition sending to two target groups

<details>
<summary>Answer and explanation</summary>

**Answer: B, E**

The ALB listener rules route by path; the ALB authentication action on the HTTPS listener redirects users to the OIDC identity provider to sign in, so the application does not have to implement it.

- A: GWLB is for chaining network appliances
- C: An NLB cannot see the HTTP path and has no user authentication
- D: Restricting IPs is not the same as user sign-in

</details>

The route planning problem is solved, but what about the other services? They run in containers, and some are small jobs that run only now and then and do not need machines running all the time. Next post: [Containers and Serverless](/en/post/aws/containers-serverless/).

## References

- Amazon EC2 User Guide: [Instance purchasing options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-purchasing-options.html), [Reserved Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-reserved-instances.html), [Spot Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/using-spot-instances.html), [Spot Instance interruptions](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-interruptions.html), [Allocation strategies for Spot Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-fleet-allocation-strategy.html), [Dedicated Hosts](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/dedicated-hosts-overview.html), [Dedicated Instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/dedicated-instance.html), [On-Demand Capacity Reservations](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-capacity-reservations.html), [Placement strategies](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/placement-strategies.html), [Configure the instance metadata options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/configuring-instance-metadata-service.html), [Hibernate your Amazon EC2 instance](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/Hibernate.html)
- Savings Plans User Guide: [What are Savings Plans?](https://docs.aws.amazon.com/savingsplans/latest/userguide/what-is-savings-plans.html), [Savings Plans types](https://docs.aws.amazon.com/savingsplans/latest/userguide/plan-types.html)
- Amazon EC2 Auto Scaling User Guide: [Target tracking scaling policies](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-target-tracking.html), [Step and simple scaling policies](https://docs.aws.amazon.com/autoscaling/ec2/userguide/as-scaling-simple-step.html), [Scheduled scaling](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-scheduled-scaling.html), [Predictive scaling](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-predictive-scaling.html), [Health checks](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-health-checks.html), [Scaling cooldowns](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-scaling-cooldowns.html), [Lifecycle hooks](https://docs.aws.amazon.com/autoscaling/ec2/userguide/lifecycle-hooks.html), [Warm pools](https://docs.aws.amazon.com/autoscaling/ec2/userguide/ec2-auto-scaling-warm-pools.html), [Instance refresh](https://docs.aws.amazon.com/autoscaling/ec2/userguide/asg-instance-refresh.html), [Launch configurations](https://docs.aws.amazon.com/autoscaling/ec2/userguide/launch-configurations.html)
- Elastic Load Balancing: [How Elastic Load Balancing works](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/how-elastic-load-balancing-works.html), [What is Elastic Load Balancing?](https://docs.aws.amazon.com/elasticloadbalancing/latest/userguide/what-is-load-balancing.html), [ALB rule condition types](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/rule-condition-types.html), [ALB target groups](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/load-balancer-target-groups.html), [Authenticate users using an ALB](https://docs.aws.amazon.com/elasticloadbalancing/latest/application/listener-authenticate-users.html), [What is a Network Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/introduction.html), [What is a Gateway Load Balancer?](https://docs.aws.amazon.com/elasticloadbalancing/latest/gateway/introduction.html)
