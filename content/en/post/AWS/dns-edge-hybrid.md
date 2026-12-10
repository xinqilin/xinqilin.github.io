---
title: "DNS, Edge, and Hybrid Connectivity: Route 53 Routing Policies, CloudFront and Global Accelerator, Site-to-Site VPN and Direct Connect"
description: "AWS SAA series Part 2-2: starting from an acquired warehousing company that could not reach the platform, this post covers Route 53 alias records and routing policies, hybrid DNS with VPC Resolver, CloudFront and Global Accelerator, and Site-to-Site VPN versus Direct Connect."
sourceHash: "26f40b473222"
---

> **AWS SAA series** Part 2-2 | Previous: [VPC](/en/post/aws/vpc-networking/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [2-1 VPC](/en/post/aws/vpc-networking/) (private subnets, Transit Gateway). For how DNS and CDNs work, see [The Journey of an HTTP Request](/en/post/systemdesign/request-lifecycle/) in the System Design series; this post only covers how to choose on AWS.

## In brief

The logistics platform acquired a traditional warehousing company with three warehouses in Taoyuan and its own on-premises data center. The warehouse management system (WMS) runs in that data center, and every inbound and outbound record has to sync to the platform in Tokyo. For the first month, the two sides are connected by a single Site-to-Site VPN.

```diagram
title: The acquired warehouses cannot reach the platform
actors: W Warehouse sys | D On-prem DNS | R VPC Resolver | A Platform API | O Network eng
W -> D: Look up api.internal
  The platform's internal API has a name only in the private hosted zone internal.example.com, and only the associated VPCs can resolve it.
D --> W: Name not found [danger]
note W: Hardcode the ALB's IP [danger]
  The warehousing company's engineers are in a hurry to go live, so they write the ALB's current private IP straight into the config file.
W -> A: Sync over VPN
  The VPN runs over the internet, and each tunnel carries at most about 1.25 Gbps. On Double 11 (the November 11 online shopping festival), outbound volume fills the tunnel, and latency swings up and down.
note A: The ALB's IP changed [danger]
  A few weeks later the ALB scales out and its nodes get new IPs. An ALB's IPs were never fixed, which is why AWS gives it only a DNS name.
A --> W: Connection fails, sync stops [danger]
  Outbound records stopped for six hours before anyone noticed. When drivers arrived at the warehouse to pick up parcels, the system could not find the parcels they were supposed to collect.
O -> R: Create inbound endpoint [ok]
  Fix 1: create a VPC Resolver inbound endpoint in the VPC, and have the on-premises DNS forward queries for internal.example.com to it.
D -> R: Forward queries [ok]
R --> D: Return current IP [ok]
note O: Two Direct Connect + VPN backup [ok]
  Fix 2: order two Direct Connect connections at different locations as the primary link, and keep the original VPN as the backup. Direct Connect takes weeks to install, so until then, move the VPN onto a Transit Gateway and spread the traffic across two tunnels.
```

- **Alias records are an AWS specialty**: they can sit at the zone apex (`example.com`) and point to an ALB, CloudFront, an S3 website, and so on, with no charge for queries; a CNAME cannot sit at the apex
- **Routing policies solve different problems**: failover for active-passive, latency to pick the fastest Region, geolocation by the user's location, weighted for traffic splitting, multivalue answer to return several healthy addresses
- **Hybrid DNS uses VPC Resolver endpoints**: an inbound endpoint lets on-premises look up AWS names; an outbound endpoint with forwarding rules lets the VPC look up on-premises names
- **CloudFront is a cache, Global Accelerator is a better path**: use CloudFront for HTTP content; use Global Accelerator for TCP/UDP, fixed IPs, or Region switchover within seconds
- **Lock an S3 origin with OAC**: the bucket is readable only by CloudFront; to restrict specific users, use signed URLs or signed cookies
- **VPN is fast, cheap, and goes over the internet; Direct Connect is stable but slow to set up**: the usual pattern is to start with VPN, add Direct Connect later, and keep the VPN as the backup

## Key ideas

### Route 53: records and alias

There are two kinds of **hosted zone**: a public one answers queries from the internet; a private one answers only queries from its associated VPCs, and those VPCs must have `enableDnsHostnames` and `enableDnsSupport` turned on.

| | Alias | CNAME |
|---|---|---|
| At the zone apex (`example.com`) | Yes | No |
| Points to | ALB/NLB/CLB, CloudFront, API Gateway, S3 website endpoint, Global Accelerator, VPC interface endpoint, other records in the same zone, and so on | Any domain name |
| Query charges | Queries to AWS resources are free | Charged |
| TTL | Cannot be set; uses the target's TTL | You set it |
| Health check | Can "evaluate target health", so no separate health check is needed | You create one |

An EC2 public DNS name is not in the list of alias targets. To point to EC2, use an A record with an Elastic IP, or put it behind an ALB.

### Route 53: routing policies

| Policy | Based on | Typical use |
|---|---|---|
| Simple | Nothing | A single resource; can return multiple values, but has no health checks |
| Weighted | Weight ratio; weight 0 sends no traffic | Blue/green deployments, canary releases |
| Latency | Latency from the user to each Region | Multiple Regions, sending users to the fastest one |
| Failover | Return the primary if it is healthy, the secondary if not | Active-passive disaster recovery |
| Geolocation | The user's country or continent | Regulation, language, content licensing; when no location matches, the default record is used, and with no default the answer is "no answer" |
| Geoproximity | Geographic distance between the user and the resource, with a bias to expand or shrink the area | Growing or shrinking the area a Region serves |
| IP-based | Which CIDR the user's IP belongs to | Routing by ISP or corporate network range; cannot be used in a private zone |
| Multivalue answer | Returns up to 8 healthy records | Simple client-side load spreading; not a replacement for a load balancer |

There are several kinds of **health check**: endpoint checks (HTTP, HTTPS, TCP), calculated (combining other health checks), and CloudWatch alarm-based. Route 53 health checkers sit outside the VPC, so private resources used to be judged only indirectly through a CloudWatch alarm; you can now also create a health check source inside the VPC to check private endpoints directly.

### Hybrid DNS: VPC Resolver

Every VPC has a built-in DNS resolver (the VPC CIDR's +2 address). It used to be called Route 53 Resolver and is now called **VPC Resolver**. By default it serves only the inside of the VPC; to resolve names in both directions with on-premises, you create endpoints:

| | Direction | How to set it up |
|---|---|---|
| Inbound endpoint | On-premises looks up AWS names (private zone) | Create an endpoint in the VPC (one IP per AZ), and set the on-premises DNS to conditionally forward to those IPs |
| Outbound endpoint | The VPC looks up on-premises names | Create an endpoint in the VPC and add a forwarding rule: send a given domain to the on-premises DNS |

Both need a VPN or Direct Connect to connect the networks.

### CloudFront

- **Cache behavior**: set different origins and cache rules by path, for example `/static/*` from S3 with long caching, and `/api/*` to an ALB with no caching. When no cache policy is used, the default TTL is 24 hours
- **Origin Access Control (OAC)**: makes an S3 bucket accept requests only from CloudFront. It replaces the old OAI and supports SSE-KMS encrypted objects, all Regions (including opt-in Regions launched after late 2022), and `PUT` and `DELETE`
- **Private content**:

| | Signed URL | Signed cookie |
|---|---|---|
| Fits | A single file, such as one download link; or clients that do not support cookies | A set of files, such as all the segments of one HLS video; when you do not want to change the existing URLs |

- **Origin failover**: an origin group has a primary and a secondary origin; when the primary returns specified error codes (such as 500, 502, 503, 504), requests go to the secondary. It applies only to `GET`, `HEAD`, and `OPTIONS`
- **VPC origin**: CloudFront connects directly to an ALB, NLB, or EC2 instance in a private subnet, so the origin needs no public IP
- **Geographic restrictions**, **price classes** (use only edge locations in cheaper areas), and the **flat-rate plans** with no overage charges, introduced in 2025

**Edge compute**:

| | CloudFront Functions | Lambda@Edge |
|---|---|---|
| Language | JavaScript | Node.js, Python |
| Trigger points | viewer request/response | viewer and origin request/response |
| Execution time | Under 1 millisecond | Up to 30 seconds |
| Network, request body | Almost none | Yes |
| Fits | Changing headers, redirects, simple URL rewrites, validating tokens | Calling external services, generating responses from content, image processing |

### Global Accelerator

It gives you **two fixed anycast IPv4 addresses**, advertised from the AWS edge network; users connect to the nearest edge location, and from there traffic travels over the AWS backbone to the nearest healthy endpoint (ALB, NLB, EC2, Elastic IP).

| | CloudFront | Global Accelerator |
|---|---|---|
| What it does | Caches content and responds at the edge | Does not cache; only brings connections onto the AWS backbone |
| Protocols | HTTP/HTTPS (including WebSocket) | TCP, UDP |
| IP | Changes; use the DNS name | Two fixed IPs that customers can allowlist |
| Cross-Region switchover | Origin failover or Route 53 | Built-in health checks, unaffected by DNS caching |
| Typical use | Websites, APIs, video | Games, IoT, VoIP, APIs that need fixed IPs |

### Connecting back to on-premises: VPN and Direct Connect

| | Site-to-Site VPN | Direct Connect |
|---|---|---|
| Path | IPsec tunnels over the internet | A physical dedicated line that enters AWS through a Direct Connect location |
| Setup time | Minutes to hours | Usually weeks, with a carrier or partner running the line |
| Bandwidth | Up to 1.25 Gbps per tunnel (with Transit Gateway, you can use 5 Gbps large-bandwidth tunnels, or combine several with ECMP) | Dedicated connections of 1, 10, 100, and 400 Gbps; partner hosted connections from 50 Mbps to 25 Gbps |
| Latency | Varies with the internet | Stable |
| Encryption | IPsec encryption | Not encrypted by default; use MACsec, or run a VPN over the line |
| Redundancy | Each VPN connection has two tunnels built in | You buy multiple connections yourself; AWS's recommended model: two connections at each of two locations reaches a 99.99% SLA |
| AWS side | Virtual private gateway or Transit Gateway | Private VIF to a virtual private gateway or Direct Connect gateway; transit VIF to a Transit Gateway |

- **Direct Connect gateway**: one dedicated line reaches VPCs in multiple Regions and multiple accounts
- **Accelerated VPN**: the VPN first enters the nearest AWS edge location and then travels over the backbone, which reduces the internet's instability
- **Client VPN**: individual users (laptops) connect into the VPC; it is not site-to-site

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| The zone apex `example.com` points to an ALB or CloudFront | Route 53 alias record |
| Automatically switch to a standby Region when the primary Region fails | Failover routing with a health check (for an alias, evaluate target health) |
| Global users connect to the Region with the lowest latency | Latency routing |
| Users in one country can see only that country's content | Geolocation routing (remember the default record) |
| Send 10% of traffic to a new version | Weighted routing |
| On-premises must resolve a private domain in the VPC | VPC Resolver inbound endpoint |
| The VPC must resolve an on-premises domain | VPC Resolver outbound endpoint with a forwarding rule |
| S3 content may be reached only through CloudFront | OAC with a bucket policy |
| Only paying members can watch a video (many segment files) | Signed cookie |
| Global UDP game, fixed IPs, fast Region switchover | Global Accelerator |
| On-premises to AWS needs stable high bandwidth and low latency | Direct Connect |
| Need connectivity right now, at low cost | Site-to-Site VPN |
| Backup for Direct Connect at the lowest cost | Site-to-Site VPN |
| Traffic over Direct Connect must be encrypted | MACsec, or run a VPN over Direct Connect |
| One dedicated line to VPCs in multiple Regions | Direct Connect gateway |

Common traps:

- **Using a CNAME at the zone apex**: DNS does not allow it; use an alias
- **Using geolocation to answer "lowest latency"**: geographically closest is not the same as lowest latency; use latency routing
- **Thinking multivalue can replace a load balancer**: it only returns multiple IPs and the client picks one
- **Thinking Direct Connect encrypts**: it does not by default
- **Thinking Direct Connect can be ready in a day**: it takes weeks; when the question is in a hurry to go live, the answer is VPN first
- **Thinking CloudFront can accelerate UDP**: it supports only the HTTP family; use Global Accelerator for UDP
- **Mixing up OAC and signed URLs**: OAC limits who can read the bucket (only CloudFront); a signed URL limits which user can read through CloudFront

## Architecture

| Decision | Why | Cost |
|---|---|---|
| All internal services go in the private zone `internal.example.com`, and no config contains an IP | Managed services such as an ALB change IPs; the DNS name is the stable interface | On-premises must be able to resolve this zone |
| A VPC Resolver inbound endpoint (two AZs) for on-premises to look up the platform; an outbound endpoint with forwarding rules for the platform to look up the warehouse systems' domain | Each side keeps its existing DNS and forwards only the other side's domains | Endpoints are billed by the hour |
| The Transit Gateway deferred in 2-1 is created now: the prod VPC and the warehousing company's VPN both attach to it | No rewiring when more warehouses and VPCs are added later | Attachments are billed by the hour and by traffic |
| Two 1 Gbps Direct Connect connections at two different locations; the Site-to-Site VPN is kept as the backup | Inbound/outbound sync needs stable latency; losing a whole location does not cut the link | Monthly fees for the lines; a wait of weeks before the first one is installed |
| No extra encryption on the dedicated lines; rely on the applications' own TLS | All sync traffic is HTTPS, and adding a VPN layer would limit it to the VPN's bandwidth | Non-TLS traffic on the lines is plaintext, so it must be prohibited |
| `example.com` and `www` use an alias to CloudFront | The apex can use an alias, and queries are free | None |
| CloudFront: `/static/*` from S3 (OAC), `/api/*` to the ALB with no caching, and the WAF from 1-3 on the tracking page | Static files are served from the edge, and API traffic also travels over the AWS backbone | Cache rules must be maintained along with the paths |
| Recipients view proof-of-delivery photos with signed URLs valid for 10 minutes | The photo bucket is not public, and each photo's link goes only to the matching recipient | The signing key must be rotated |
| No Global Accelerator and no latency routing | There is only one Region, Tokyo, and all traffic is HTTP; multiple Regions wait for the disaster recovery discussion in 7-2 | None |

## Practice questions

### 1. The zone apex (Domain 1)

A company's website `example.com` (no `www`) must point to an ALB. DNS is managed by Route 53. Which record should be created?

- A. A CNAME record whose value is the ALB's DNS name
- B. An A record whose value is the ALB's current IP
- C. An alias record (type A) whose target is the ALB
- D. An MX record whose value is the ALB's DNS name

<details>
<summary>Answer and explanation</summary>

**Answer: C**

An alias record can sit at the zone apex. When it points to an ALB, Route 53 returns the current IPs automatically, and queries are free.

- A: The DNS specification does not allow a CNAME at the zone apex
- B: An ALB's IPs change, so a hardcoded address will eventually stop working
- D: MX is a record for mail servers

</details>

### 2. Active-passive failover (Domain 2)

An application runs in the Tokyo Region, with a standby environment in the Singapore Region. When the Tokyo ALB is unhealthy, users must be sent to Singapore automatically. How should Route 53 be configured?

- A. Weighted routing, Tokyo 50 and Singapore 50
- B. Failover routing: Tokyo as primary and Singapore as secondary, with the alias record set to evaluate target health
- C. Latency routing
- D. Multivalue answer routing, listing both ALBs

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Failover routing is built for active-passive: it returns only the primary record while it is healthy, and the secondary when it is not. An alias record that points to an ALB can evaluate the target's health directly.

- A: Half of the users reach Singapore even in normal operation, so it is not active-passive
- C: Latency sends some users to Singapore in normal operation, so it is not active-passive
- D: Multivalue returns both addresses at once, so users may reach Singapore in normal operation

</details>

### 3. Content by country (Domain 1)

A video company's licensing terms say that users in Germany may connect only to the Frankfurt site, and users in all other countries connect to the Tokyo site. Which routing policy should be used?

- A. Latency routing
- B. Geoproximity routing
- C. Geolocation routing: Germany points to Frankfurt, and the default record points to Tokyo
- D. Weighted routing

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Geolocation decides the answer by the user's location, which fits licensing and regulation; set a default record so that all other countries get an answer.

- A: Lowest latency does not guarantee that German users reach Frankfurt, or that users elsewhere never reach Frankfurt
- B: Geoproximity depends on distance and bias, so which side a country near the boundary lands on is unclear, which does not suit a regulatory requirement
- D: Weights have nothing to do with the user's location

</details>

### 4. S3 only through CloudFront (Domain 1)

A website's images are in S3 with CloudFront in front. The security team finds that someone is bypassing CloudFront and reading the S3 objects directly. The bucket's objects are encrypted with SSE-KMS. What should be done?

- A. Make the bucket public and rely on the CloudFront cache to reduce direct reads
- B. Enable Transfer Acceleration on S3
- C. Create an Origin Access Identity
- D. Create an Origin Access Control and set it on the CloudFront origin; have the bucket policy allow only this distribution, and allow CloudFront in the KMS key policy

<details>
<summary>Answer and explanation</summary>

**Answer: D**

OAC makes the bucket accept requests only from the specified CloudFront distribution, and it supports SSE-KMS; when KMS is used, the key policy must also allow CloudFront to decrypt.

- A: A public bucket is exactly what lets people bypass CloudFront
- B: Transfer Acceleration speeds up uploads and has nothing to do with access control
- C: OAI is the old approach and does not support SSE-KMS (it needs extra workarounds)

</details>

### 5. Games and fixed IPs (Domain 3)

A multiplayer game uses UDP, with servers behind NLBs in Tokyo and Frankfurt. Many enterprise customers have firewalls that allow only allowlisted IPs, and when one Region fails, traffic must switch within seconds. What should be used?

- A. Global Accelerator, with the NLBs in both Regions as endpoints
- B. Route 53 latency routing
- C. CloudFront
- D. Give each NLB an Elastic IP and have customers allowlist all of them

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Global Accelerator provides two fixed anycast IPs, supports UDP, has built-in health checks, and switches over without being affected by DNS caching.

- B: DNS switchover is affected by client and resolver caching, so it cannot reach seconds; it also has no fixed IPs
- C: CloudFront handles only HTTP-family protocols
- D: The number of IPs grows with every Region, and switching still depends on DNS

</details>

### 6. On-premises resolving a private domain (Domain 1)

A company is connected to AWS through Direct Connect. The services in the VPC are registered in the Route 53 private hosted zone `corp.internal`. On-premises servers must be able to resolve these names, and on-premises must keep its own DNS servers. What should be done?

- A. Add each service's IP to the on-premises hosts file
- B. Change `corp.internal` to a public hosted zone
- C. Create an outbound endpoint in the VPC
- D. Create a VPC Resolver inbound endpoint in the VPC, and have the on-premises DNS forward queries for `corp.internal` to the endpoint's IPs

<details>
<summary>Answer and explanation</summary>

**Answer: D**

An inbound endpoint lets DNS queries from outside the VPC (on-premises) reach the VPC's resolver, so the private zone can be resolved.

- A: IPs change, and every server would need to be maintained
- B: Internal names would be exposed on the internet
- C: Outbound runs in the opposite direction; it lets the VPC look up on-premises names

</details>

### 7. Membership limits on video (Domain 1)

An online course platform serves HLS video through CloudFront, and each video consists of hundreds of segment files. Only paying members may watch, and the platform does not want to change the existing video URLs on its website. What should be used?

- A. Generate a signed URL for each segment file
- B. Signed cookies
- C. Make the S3 bucket private and do nothing else
- D. CloudFront geographic restrictions

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A signed cookie authorizes a set of files at once without changing the URLs, which fits HLS video made of many segments.

- A: It needs a signed URL for each of hundreds of segments, and the player would have to switch to those URLs
- C: It only stops everyone from reading S3 directly and does not tell members apart
- D: Geographic restrictions work by country, not by membership

</details>

### 8. Connect first, then stabilize (Domain 2, choose two)

A company must connect its headquarters data center to AWS: connectivity within one week; stable bandwidth and latency over the long term; a backup when the primary connection fails, at low cost. Which two things should be done? (Choose two.)

- A. Set up a Site-to-Site VPN first, and keep it as the backup afterward
- B. Use VPC peering to connect to headquarters
- C. Order two dedicated lines at the same Direct Connect location, replacing the VPN
- D. Set up Client VPN for every employee
- E. Order Direct Connect as the long-term primary connection

<details>
<summary>Answer and explanation</summary>

**Answer: A, E**

A VPN can be up in a few hours, which meets the one-week deadline; Direct Connect provides stable bandwidth over the long term; once the dedicated line is installed, the VPN stays as the backup, which costs less than a second dedicated line.

- B: VPC peering connects only VPCs, not on-premises
- C: Two dedicated lines cost more than a VPN, and at the same location they fail together when the location fails, which does not meet "backup, low cost"
- D: Client VPN is for individual users, not for a data center to AWS

</details>

That wraps up the networking part. Next comes the compute that runs in these subnets: how to buy EC2 most cheaply, how Auto Scaling scales, and how to choose a load balancer. Next post: [EC2, Auto Scaling, and Load Balancing](/en/post/aws/ec2-autoscaling-elb/).

## References

- Amazon Route 53 Developer Guide: [Choosing a routing policy](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/routing-policy.html), [Choosing between alias and non-alias records](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resource-record-sets-choosing-alias-non-alias.html), [Types of health checks](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/health-checks-types.html), [Active-active and active-passive failover](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/dns-failover-types.html), [Working with private hosted zones](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/hosted-zones-private.html), [What is Route 53 VPC Resolver?](https://docs.aws.amazon.com/Route53/latest/DeveloperGuide/resolver.html)
- Amazon CloudFront Developer Guide: [Restrict access to an Amazon S3 origin](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html), [Decide to use signed URLs or signed cookies](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-choosing-signed-urls-cookies.html), [Optimize high availability with origin failover](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/high_availability_origin_failover.html), [Differences between CloudFront Functions and Lambda@Edge](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/edge-functions-choosing.html), [Restrict access with VPC origins](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-vpc-origins.html), [Manage how long content stays in the cache](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Expiration.html), [Flat-rate pricing plans](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/flat-rate-pricing-plan.html)
- AWS Global Accelerator Developer Guide: [What is AWS Global Accelerator?](https://docs.aws.amazon.com/global-accelerator/latest/dg/what-is-global-accelerator.html), [How AWS Global Accelerator works](https://docs.aws.amazon.com/global-accelerator/latest/dg/introduction-how-it-works.html)
- AWS Site-to-Site VPN User Guide: [What is AWS Site-to-Site VPN?](https://docs.aws.amazon.com/vpn/latest/s2svpn/VPC_VPN.html), [Site-to-Site VPN quotas](https://docs.aws.amazon.com/vpn/latest/s2svpn/vpn-limits.html)
- AWS Direct Connect User Guide: [What is Direct Connect?](https://docs.aws.amazon.com/directconnect/latest/UserGuide/Welcome.html), [Dedicated connections](https://docs.aws.amazon.com/directconnect/latest/UserGuide/dedicated_connection.html), [Hosted connections](https://docs.aws.amazon.com/directconnect/latest/UserGuide/hosted_connection.html), [Resiliency Toolkit](https://docs.aws.amazon.com/directconnect/latest/UserGuide/resiliency_toolkit.html)
