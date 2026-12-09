---
title: "VPC: Subnets and Routing, NAT and VPC Endpoints, Security Groups and NACLs, and Peering, Transit Gateway, and PrivateLink"
description: "AWS SAA series Part 2-1: starting from a NAT Gateway bill, this post covers subnets and routing, NAT and VPC endpoints, security groups and network ACLs, and the three ways to connect multiple VPCs: Peering, Transit Gateway, and PrivateLink."
sourceHash: "d07853b74fb0"
---

> **AWS SAA series** Part 2-1 | Previous: [Edge Protection and Threat Detection](/en/post/aws/edge-protection-threat-detection/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [Part 0](/en/post/aws/saa-exam-map/) (Regions and Availability Zones). This post covers how traffic is routed inside a VPC. DNS, CDN, and the dedicated connection back to the on-premises data center come in the next post.

## In brief

The batch job that blurs proof-of-delivery photos in 1-2 finally finished after a week of running under throttling. When the monthly bill arrived, the top line was not compute but an item few people watch: NAT Gateway data processing charges.

```diagram
title: A NAT Gateway bill
actors: T Batch job | N NAT Gateway | S S3 | F Finance | O Architect
T -> N: Bulk photo I/O [danger]
  The batch runs in a private subnet. The private subnet's route table has only two routes: local for traffic inside the VPC, and everything else (0.0.0.0/0) to the NAT Gateway. S3's public endpoint counts as "everything else".
N -> S: Via public endpoint
  The NAT Gateway forwards every packet to S3's public endpoint and charges for every 1 GB it processes. Hundreds of millions of photos, each read once and written once, add up to hundreds of TB through NAT.
note N: Every GB is billed [danger]
F -> O: NAT cost: dozens of x [danger]
  Finance arrives with the bill and asks what was added this month.
O -> N: Check route tables and Flow Logs
  The architect goes through the VPC Flow Logs and the route tables and finds a second problem: the whole VPC has a single NAT Gateway, in AZ C.
note N: Only one, in AZ C [danger]
  Workloads in AZ A and AZ B must cross AZs to get out, paying an extra cross-AZ transfer charge. If AZ C has a problem, the private subnets in all three AZs lose outbound connectivity.
note S: Add S3 gateway endpoint [ok]
  Fix 1: add a gateway endpoint for S3 to the VPC. The private subnets' route table gets one more route, "S3 prefix list to endpoint". A gateway endpoint is free, and traffic to S3 no longer goes through NAT.
T -> S: Direct via endpoint [ok]
note N: One NAT per AZ [ok]
  Fix 2: create one NAT Gateway in each AZ, and point each AZ's private subnets at the NAT in the same AZ. When one AZ has a problem, only that AZ is affected.
```

- **Whether a subnet is public or private depends on its route table**: a subnet is public only if it has a route to an Internet Gateway
- **Private subnets reach the internet through NAT**: a NAT Gateway sits in a public subnet and is scoped to one AZ, so for high availability create one per AZ; it is billed by the hour and by the GB processed
- **Reaching AWS services does not require NAT**: S3 and DynamoDB use the free gateway endpoint; other services use an interface endpoint, billed by the hour and by traffic
- **A security group is stateful and can only allow; a NACL is stateless and can deny**: remember to open the ephemeral ports for responses in a NACL
- **Three ways to connect VPCs**: Peering for two VPCs (not transitive), Transit Gateway for many VPCs plus on-premises, PrivateLink to expose just one service to others
- **Plan CIDRs with the future in mind**: overlapping CIDRs cannot be peered and are hard to attach to a Transit Gateway

## Key ideas

### VPCs, subnets, and route tables

- **A VPC's IPv4 CIDR**: between /16 (65,536 addresses) and /28 (16). Its size cannot be changed after creation, but you can add secondary CIDRs
- **A subnet lives in one AZ**: an AZ can have many subnets, but a subnet cannot span AZs
- **Each subnet reserves 5 addresses**: the network address, the VPC router (+1), DNS (+2), reserved (+3), and the broadcast address (the last one). So a /28 has only 11 usable addresses, and a /24 has 251
- **Route tables**: every VPC has a local route that lets everything inside the VPC talk to each other; any other destination is matched on the most specific prefix

A subnet's type is decided by its route table, not chosen when you create it:

| Type | Route table | What goes there |
|---|---|---|
| Public subnet | Has a route that points directly to an Internet Gateway | ALB, NAT Gateway |
| Private subnet | No route that points directly to an Internet Gateway; internet access goes through NAT | Applications, databases |
| VPN-only subnet | Connects through a virtual private gateway to a Site-to-Site VPN, with no Internet Gateway | Systems that talk only to on-premises |

### Connecting to the internet

| Component | Direction | Key points |
|---|---|---|
| Internet Gateway | Both ways, IPv4 and IPv6 | Scales horizontally, highly available, no charge (data transfer is billed separately); the instance also needs a public IP |
| NAT Gateway (public) | Outbound only, IPv4 | Lives in a public subnet; starts at 5 Gbps, scales automatically to 100 Gbps; billed by the hour and by the GB processed |
| NAT Gateway (private) | Outbound only | Connects to other VPCs or on-premises, not to the internet |
| NAT instance | Outbound only | An EC2 instance you manage; you must disable the source/destination check; AWS recommends using a NAT Gateway instead |
| Egress-only Internet Gateway | Outbound only, IPv6 | The IPv6 counterpart of "NAT"; IPv4 still uses a NAT Gateway |

**A NAT Gateway is an AZ-level resource**: it is redundant within its own AZ, but when the AZ fails, it is gone. AWS recommends one per AZ, with routes that make each resource use the NAT in the same AZ. The newer **regional NAT gateway** scales out to the AZs automatically based on the workload, so you do not create three yourself; however, private NAT does not support this mode.

Another cost that is easy to overlook: **all public IPv4 addresses are charged**, including those in use and Elastic IPs. If a resource can live in a private subnet, do not give it a public IP.

### Security groups and NACLs

| | Security group | NACL |
|---|---|---|
| Applies to | ENIs (instances, ALBs, RDS, and so on) | Subnets |
| State | Stateful: if an inbound connection is allowed, the response is allowed automatically | Stateless: inbound and outbound each need their own rules |
| Rules | Allow only | Allow or deny |
| Evaluation | All rules are evaluated together | Starts from the lowest rule number; the first match decides |
| Default | A new one: no inbound rules, all outbound allowed | Default NACL: allow everything; custom NACL: only the final `*` rule, which denies everything |
| Source | A CIDR, or another security group | A CIDR only |

Two details that the exam likes:

- **A NACL must open ephemeral ports**: when a client connects, it uses an ephemeral port to receive the response. A NACL is stateless, so the server's outbound rule must allow 1024-65535 back to the client (ELB and NAT Gateway use this range); otherwise the response cannot leave
- **A security group can reference a security group**: the database's security group allows 3306 "from the application security group". That is easier to maintain than writing IPs, and new instances created by scaling match automatically

### VPC endpoints: reaching AWS services without the internet

| | Gateway endpoint | Interface endpoint |
|---|---|---|
| Supports | S3, DynamoDB | Most AWS services (S3 too), and PrivateLink services |
| How it works | Adds one route to the route table: "service prefix list to endpoint" | Creates an ENI in your subnet with a private IP; private DNS resolves the service's domain name |
| Cost | Free | Billed by the hour per AZ and by the GB processed |
| Use from on-premises (VPN / Direct Connect) | No | Yes |
| Use from a VPC in another Region | No (a prefix list is limited to its own Region) | Yes, through Peering or Transit Gateway |

For S3 you can use both: traffic inside the VPC takes the free gateway endpoint, and on-premises traffic takes the interface endpoint.

To make a bucket **accessible only from a VPC**, use the `aws:SourceVpce` condition in the bucket policy to deny requests that do not come from the specified endpoint:

```json
{
  "Sid": "DenyOutsideVpcEndpoint",
  "Effect": "Deny",
  "Principal": "*",
  "Action": "s3:*",
  "Resource": [
    "arn:aws:s3:::example-delivery-photos",
    "arn:aws:s3:::example-delivery-photos/*"
  ],
  "Condition": { "StringNotEquals": { "aws:SourceVpce": "vpce-0example1234567890" } }
}
```

A blanket deny like this also blocks administrators working from the console, so in practice you add an exception condition.

### Connecting multiple VPCs

| | VPC Peering | Transit Gateway | PrivateLink |
|---|---|---|---|
| Shape | Point-to-point between two VPCs | A hub within a Region; VPCs, VPN, and Direct Connect all attach to it | The provider exposes one service through an NLB; the consumer creates an interface endpoint |
| Transitive | No: A-B and B-C do not mean A-C; you also cannot borrow the other side's IGW, NAT, or VPN | Yes; Transit Gateway route tables control who can reach whom | Not applicable: you can reach only that one service and cannot see the provider's other resources |
| Overlapping CIDRs | Not allowed | Not allowed (routes would conflict) | Allowed |
| Cross-account, cross-Region | Both are possible | Share across accounts with RAM; across Regions with Transit Gateway peering | Cross-account is possible |
| Cost | Transfer within the same AZ is free; cross-AZ and cross-Region are charged | Per attachment by the hour, plus traffic processed | Interface endpoint hours and traffic |
| Fits | A handful of VPCs | Dozens of VPCs, many accounts, plus on-premises | A SaaS exposed to many customers without opening up the whole network |

The number of Peering connections is n(n-1)/2: connecting 10 VPCs in a full mesh takes 45. Beyond a few VPCs, use Transit Gateway.

Another option is the **RAM-shared subnet** mentioned in 1-1: one account manages the network, and other accounts create their resources directly in the shared subnets, so you do not even need Peering.

Another common use of Transit Gateway is **centralized inspection**: put the Network Firewall from 1-3 in a dedicated inspection VPC, and route traffic between VPCs and to the outside through the Transit Gateway to that VPC first, instead of deploying a firewall in every VPC.

### Observing and troubleshooting

- **VPC Flow Logs**: record IP traffic information to and from ENIs (source, destination, port, accepted or rejected) and send it to CloudWatch Logs, S3, or Data Firehose. They are collected outside the traffic path, so performance is not affected; they do not include packet contents
- **Reachability Analyzer**: analyzes your configuration and tells you whether two resources can reach each other; when they cannot, it points to the component that blocks the path (security group, NACL, route table, and so on)
- **Session Manager**: log in to instances in a private subnet without opening inbound ports, maintaining a bastion host, or managing SSH keys

When an instance cannot reach the internet, check in this order: whether the subnet's route table has a route to an IGW or NAT, whether the instance has a public IP (in a public subnet), the security group's outbound rules, and the NACL's outbound rules and inbound ephemeral ports.

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Instances in a private subnet need to download updates and must not accept inbound connections from outside | A NAT Gateway in a public subnet, with the private subnet's 0.0.0.0/0 pointing to it |
| The previous question, plus high availability | One NAT Gateway per AZ, each with its own route table |
| A private subnet accesses S3 heavily; save money and avoid the internet | S3 gateway endpoint |
| On-premises accesses S3 privately over Direct Connect or VPN | S3 interface endpoint |
| Two VPCs need to communicate | VPC Peering |
| Many VPCs, multiple accounts, plus on-premises, with centralized route management | Transit Gateway |
| Offer a service to many customers' VPCs, CIDRs may overlap, no internet | PrivateLink (endpoint service plus NLB) |
| Block an IP range | A NACL deny rule (a security group cannot deny) |
| Let only the application servers connect to the database | The database's security group references the application's security group |
| IPv6 outbound only | Egress-only Internet Gateway |
| Log in to a private instance without opening a port or using a bastion | Systems Manager Session Manager |
| A bucket accessible only from a VPC | The `aws:SourceVpce` condition in the bucket policy |
| Analyze rejected connections | VPC Flow Logs |

Common traps:

- **Putting the NAT Gateway in a private subnet**: a public NAT Gateway must be in a public subnet so that it can get out itself
- **Opening only the service port in a NACL**: it is stateless and the response uses an ephemeral port; if that is not open, the connection breaks
- **Assuming Peering is transitive**: with A-B and B-C connected, A still cannot reach C
- **Assuming on-premises can use a gateway endpoint**: only resources inside the VPC can; on-premises needs an interface endpoint
- **One NAT Gateway for all AZs**: it is cheap, but when its AZ goes down, every private subnet loses internet access
- **Treating an interface endpoint as free**: it is billed by the hour in every AZ, so with many services it becomes a fixed expense

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Non-overlapping VPC CIDRs across accounts: prod `10.0.0.0/16`, staging `10.1.0.0/16`, later accounts continue in order | When we later use Peering or Transit Gateway, or connect to the on-premises network of the acquired warehousing company, there is no need to readdress | A company-wide CIDR allocation table is required |
| Three AZs, with three subnet tiers in each: public (ALB, NAT), application, and data | Each tier has its own route table and security group; the data tier has no route to the internet at all | Many subnets, and the CIDRs must be planned in advance |
| Gateway endpoints for S3 and DynamoDB | They are free, and bulk traffic such as the photo batch no longer goes through NAT | None |
| One NAT Gateway per AZ | A failure in one AZ affects only that AZ, and cross-AZ transfer charges go away | NAT hourly charges triple; we also evaluated the regional NAT gateway and will switch after validating it together with the Network Firewall routing from 1-3 |
| Interface endpoints for ECR and CloudWatch Logs; other low-traffic services still go through NAT | Image pulls and log shipping are the two largest flows; an interface endpoint has an hourly charge in every AZ, so it is not worth creating one for every service | Two paths, so you must remember which one a new service uses |
| Security groups always reference security groups: ALB to application to database | Auto-scaled instances need no rule changes | None |
| Keep NACLs at the default, and use them only to block an IP range in an emergency | Stateless rules are easy to get wrong; day-to-day control goes to security groups | None |
| No bastion host; use Session Manager, with login records sent to the security account | No open SSH port and no keys to rotate | Instances need the SSM agent and a matching IAM role |
| Flow Logs go to an S3 bucket in the security account | It was Flow Logs that found the cross-AZ traffic this time | Log storage cost |
| prod and staging are not connected; build the Transit Gateway when the warehousing company is acquired and on-premises needs connecting | Today there are only two VPCs, and they do not need to communicate | None |

## Practice questions

### 1. Highly available outbound connectivity (Domain 2)

An application runs in private subnets across three AZs. It needs to download package updates from the internet, but it must not accept inbound connections from the internet. The solution must be highly available with the least operational overhead. What should you do?

- A. Create one NAT Gateway in one public subnet, and point the default route of every private subnet to it
- B. Create a NAT Gateway in the public subnet of each AZ, and point each AZ's private subnet route to the NAT Gateway in the same AZ
- C. Create one NAT instance in each AZ, and use Auto Scaling to maintain the count
- D. Attach an Internet Gateway directly to the private subnets

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A NAT Gateway is an AZ-level resource. Having one per AZ, with routes pointing to the one in the same AZ, keeps a single AZ failure from cutting off every subnet.

- A: when the AZ that holds the single NAT Gateway fails, all private subnets lose internet access
- C: a NAT instance must be managed and patched by you, which is a heavy operational burden
- D: an Internet Gateway attaches to a VPC, not to a subnet; and a subnet with a route to an IGW becomes a public subnet that can accept inbound connections

</details>

### 2. Reducing NAT costs (Domain 4)

A data processing job in a private subnet reads and writes tens of TB of data to and from S3 every day, and all of that traffic goes through a NAT Gateway. The company wants to lower the cost, and the data must not traverse the internet. What is the most cost-effective approach?

- A. Create a gateway endpoint for S3 and add it to the private subnet's route table
- B. Create an interface endpoint for S3
- C. Enable S3 Transfer Acceleration
- D. Move the job to a public subnet and access S3 directly through the Internet Gateway

<details>
<summary>Answer and explanation</summary>

**Answer: A**

The gateway endpoint for S3 is free, and traffic goes from the VPC straight to S3 without passing through NAT.

- B: an interface endpoint also avoids NAT, but it is billed by the hour and by traffic, so it costs more than a gateway endpoint
- C: Transfer Acceleration speeds up long-distance transfers and costs extra
- D: the traffic would traverse the internet, which violates the requirement, and the instances would also need public IPs

</details>

### 3. A NACL blocks the response (Domain 1)

A web server is in a public subnet, and its security group allows inbound 443 from 0.0.0.0/0. The subnet has a custom NACL attached: the inbound rules allow 443 from 0.0.0.0/0, and the outbound rules allow only 443. Users cannot reach the site. How should you fix it?

- A. Add an outbound rule to the security group that allows 443
- B. Add an outbound rule to the NACL that allows 1024-65535 to 0.0.0.0/0
- C. Add an inbound rule to the NACL that allows 1024-65535
- D. Replace the security group with one that allows all traffic

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A NACL is stateless. A user connects from an ephemeral port to 443, so the server's response must go back to the user's ephemeral port. The outbound rules do not allow it, so the response is dropped.

- A: a security group is stateful and automatically allows the response to an allowed inbound connection, so the problem is not here
- C: the inbound ephemeral port is needed only when the server itself initiates outbound connections
- D: the problem is in the NACL, so changing the security group does not help

</details>

### 4. Multiple VPCs and on-premises (Domain 1)

A company has 20 VPCs across 6 accounts, plus a Site-to-Site VPN back to its headquarters. All VPCs must be able to reach headquarters, some VPCs must also reach each other, and the network team wants to manage routes centrally. What should they use?

- A. Create VPC Peering between every two VPCs that need to communicate, and have each VPC build its own VPN
- B. Transit Gateway, shared to the other accounts with RAM, with the VPCs and the VPN attached and the Transit Gateway route tables controlling who can reach whom
- C. Create a PrivateLink endpoint service in every VPC
- D. Merge all VPCs into one

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Transit Gateway is a hub that the VPCs and the VPN all attach to. It supports transitive routing, uses route tables to decide which VPCs can communicate, and can be shared across accounts with RAM.

- A: Peering is not transitive and cannot use the other side's VPN; a mesh of 20 VPCs is hard to manage
- C: PrivateLink exposes a single service, not network connectivity
- D: impractical, and it breaks account isolation

</details>

### 5. Offering a service to customers (Domain 1)

A SaaS company wants hundreds of customers to call its API privately from their own VPCs. Many customers' CIDRs overlap with each other, and with the SaaS company's VPC. Traffic must not traverse the internet, and customers must not be able to reach other resources in the SaaS company's VPC. What should the company do?

- A. Create a VPC Peering connection with each customer's VPC
- B. Create a Transit Gateway and attach all customers' VPCs to it
- C. Put the API behind an NLB, create a PrivateLink endpoint service, and have customers create an interface endpoint in their own VPCs
- D. Put the API behind a public ALB, and use a security group to allow only the customers' IPs

<details>
<summary>Answer and explanation</summary>

**Answer: C**

PrivateLink exposes only one service, and customers reach it through an interface endpoint in their own VPCs. Overlapping CIDRs do not matter, and customers cannot see the provider's other resources.

- A, B: overlapping CIDRs rule out Peering, and Transit Gateway routes would conflict; both would also open up the whole network
- D: the traffic traverses the internet, which violates the requirement

</details>

### 6. Accessing S3 from on-premises (Domain 1)

A company is connected to AWS through Direct Connect. An on-premises application needs to access S3 privately, without traversing the internet. What should the company do?

- A. Create an S3 gateway endpoint in the VPC, and have on-premises use it over Direct Connect
- B. Create an S3 interface endpoint in the VPC, and have on-premises reach the endpoint's private IP over Direct Connect
- C. Run a proxy server in the VPC that accesses S3 through a NAT Gateway
- D. Enable S3 Transfer Acceleration

<details>
<summary>Answer and explanation</summary>

**Answer: B**

An interface endpoint has a private IP inside the VPC, which on-premises can reach over Direct Connect.

- A: a gateway endpoint works through the VPC's route tables, so on-premises cannot use it
- C: going through a NAT Gateway means going over the internet, and it adds a server to maintain
- D: Transfer Acceleration uses the internet and edge locations; it is not a private connection

</details>

### 7. Blocking a malicious IP range (Domain 1)

The security team finds that an IP range keeps scanning the web servers in a public subnet. They need to block that range immediately, with all other traffic unaffected. What should they do?

- A. Add a rule that denies the IP range to the web servers' security group
- B. Add a deny rule to the subnet's NACL with a lower rule number than the allow rules
- C. Move the web servers to a private subnet
- D. Enable GuardDuty

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A NACL can deny, and it evaluates rules starting from the lowest number; the deny rule's number must be lower than the rules that allow HTTP/HTTPS so that it takes effect first.

- A: a security group can only allow, not deny
- C: users could not reach the servers either
- D: GuardDuty only detects; it does not block

</details>

### 8. Operational access with no internet (Domain 1, choose two)

A group of EC2 instances is in private subnets, and the VPC has neither a NAT Gateway nor an Internet Gateway. Operators must be able to log in to these instances, but the security policy forbids opening the SSH port and using a bastion host. Which two things should they do? (Choose two.)

- A. Attach an IAM role (instance profile) with Systems Manager permissions to the instances
- B. Create interface endpoints for Systems Manager (for example `ssm` and `ssmmessages`)
- C. Create a gateway endpoint for Systems Manager
- D. Open port 22 in the security group from the operators' IPs
- E. Assign public IPs to the instances

<details>
<summary>Answer and explanation</summary>

**Answer: A, B**

Session Manager needs no inbound port, but the SSM agent on the instance must be able to reach Systems Manager: it needs IAM permissions and a path. With no NAT, the path is an interface endpoint.

- C: gateway endpoints support only S3 and DynamoDB
- D: violates the "no SSH" policy
- E: with no Internet Gateway, a public IP is useless, and it also goes against the private subnet design

</details>

With the routes inside the VPC laid out, the next question is how the outside finds these services: how domain names resolve, how users around the world connect to the nearest location, and how the acquired warehousing company's on-premises data center plugs in. Next: [DNS, Edge, and Hybrid Connectivity](/en/post/aws/dns-edge-hybrid/).

## References

- Amazon VPC User Guide: [VPC CIDR blocks](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-cidr-blocks.html), [Subnet CIDR blocks](https://docs.aws.amazon.com/vpc/latest/userguide/subnet-sizing.html), [Subnets for your VPC](https://docs.aws.amazon.com/vpc/latest/userguide/configure-subnets.html), [Security groups](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html), [Network ACLs](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-network-acls.html), [Network ACL rules](https://docs.aws.amazon.com/vpc/latest/userguide/nacl-rules.html), [NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-nat-gateway.html), [NAT gateway basics](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateway-basics.html), [Regional NAT gateways](https://docs.aws.amazon.com/vpc/latest/userguide/nat-gateways-regional.html), [NAT instances](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_NAT_Instance.html), [Internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/VPC_Internet_Gateway.html), [Egress-only internet gateways](https://docs.aws.amazon.com/vpc/latest/userguide/egress-only-internet-gateway.html), [IP addressing](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-ip-addressing.html), [VPC Flow Logs](https://docs.aws.amazon.com/vpc/latest/userguide/flow-logs.html)
- AWS PrivateLink Guide: [What is AWS PrivateLink?](https://docs.aws.amazon.com/vpc/latest/privatelink/what-is-privatelink.html), [Gateway endpoints](https://docs.aws.amazon.com/vpc/latest/privatelink/gateway-endpoints.html), [Share your services through AWS PrivateLink](https://docs.aws.amazon.com/vpc/latest/privatelink/privatelink-share-your-services.html)
- Amazon S3 User Guide, [AWS PrivateLink for Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/privatelink-interface-endpoints.html)
- Amazon VPC Peering Guide: [What is VPC peering?](https://docs.aws.amazon.com/vpc/latest/peering/what-is-vpc-peering.html), [VPC peering basics](https://docs.aws.amazon.com/vpc/latest/peering/vpc-peering-basics.html)
- Amazon VPC Transit Gateways: [What is a transit gateway?](https://docs.aws.amazon.com/vpc/latest/tgw/what-is-transit-gateway.html), [How transit gateways work](https://docs.aws.amazon.com/vpc/latest/tgw/how-transit-gateways-work.html)
- [What is Reachability Analyzer?](https://docs.aws.amazon.com/vpc/latest/reachability/what-is-reachability-analyzer.html)
- AWS Systems Manager User Guide, [Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager.html)
