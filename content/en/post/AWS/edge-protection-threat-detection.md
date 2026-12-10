---
title: "Edge Protection and Threat Detection: Shield, WAF, Firewall Manager, and Network Firewall, Plus GuardDuty, Inspector, Macie, and Security Hub"
description: "AWS SAA series Part 1-3: starting from a parcel-tracking scraper before the November 11 shopping festival, this post covers how Shield and WAF block attacks, what Network Firewall controls, and what GuardDuty, Inspector, and Macie detect, plus Firewall Manager and Security Hub."
sourceHash: "dbe228023ab5"
---

> **AWS SAA series** Part 1-3 | Previous: [Encryption and Secrets](/en/post/aws/kms-encryption-secrets/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [1-1 Identity and Multiple Accounts](/en/post/aws/iam-multi-account/) (Organizations and the security account). For the principles behind rate limiting and bot protection, see [Rate Limiting](/en/post/systemdesign/rate-limiting/) and [Abuse Prevention](/en/post/systemdesign/abuse-prevention/) in the System Design series; this post only covers which AWS service to use.

## In brief

The logistics platform's tracking page is public: enter a tracking number and you see the delivery progress, plus the recipient's masked name and city and district. In the early hours of the week before Double 11 (the November 11 online shopping festival), the request rate on the tracking API jumps from a few hundred per second to tens of thousands.

```diagram
title: The tracking scraper before Double 11
actors: B Scrapers | C CloudFront | W WAF | A Tracking API | O On-call eng
B -> C: Sequential guessing [danger]
  Tracking numbers are sequential. The attacker starts from some number and guesses downward, and every request is a complete, valid HTTPS request.
note C: Shield Standard stops only L3/L4
  Shield Standard automatically protects every AWS account, but it stops floods at the network and transport layers. These are application-layer requests, and each one looks normal on its own.
C -> W: Inspect request
W --> C: Looks normal, allow
  A WAF was already attached to CloudFront with only the AWS core rule group on, which blocks obviously malicious input such as SQL injection and XSS. Requests that guess tracking numbers carry no malicious input.
C -> A: Not cacheable, forward to origin
A --> B: Masked names and addresses [danger]
  One masked record is harmless. A few million of them together make a list of who lives in which district and recently bought something.
note A: CPU maxed out, normal lookups time out [danger]
O -> W: Rate limit per IP
  The on-call engineer added a rate-based rule: block an IP that sends more than 300 requests in 5 minutes. The first wave of traffic dropped within minutes.
B -> C: 10,000+ home IPs [danger]
  Half an hour later the traffic came back. The attacker had switched to tens of thousands of residential proxy IPs, each querying slowly, and none of them crossed the threshold.
O -> W: Bot Control and CAPTCHA [ok]
  The second move was Bot Control managed rules, plus a CAPTCHA for suspicious requests on the tracking path. A real person clicks once more; a script gets stuck.
W --> C: Challenge required [ok]
C --> B: Return CAPTCHA page [ok]
note A: Details need last 3 phone digits [ok]
  The real fix is in the application: new tracking numbers are generated randomly, and viewing recipient details requires the last three digits of the phone number. WAF stops volume; data that can be guessed is the actual vulnerability.
```

- **Shield stops the volume of DDoS attacks**: Standard is free and automatic and stops L3/L4; Advanced is paid and adds application-layer mitigation, the SRT, and cost protection
- **WAF stops the content and rate of HTTP requests**: it attaches to CloudFront, ALB, API Gateway REST API, and others, and uses rules to allow, block, count, or require verification
- **Firewall Manager manages rules across accounts**: it applies WAF, Shield Advanced, security group, and Network Firewall policies across Organizations, and new accounts get them automatically
- **Network Firewall manages traffic in and out of a VPC**: it is stateful, can filter by domain, can act as an IPS, and must sit in dedicated subnets with route changes
- **Each detection service looks at one thing**: GuardDuty looks at abnormal behavior in accounts and networks, Inspector at software vulnerabilities, Macie at sensitive data in S3, Detective helps with investigation, and Security Hub gathers the findings in one place
- **WAF stops volume, not design flaws**: enumerable IDs and responses that return too much data must be fixed in the application

## Key ideas

### Shield: DDoS protection

| | Shield Standard | Shield Advanced |
|---|---|---|
| Cost | No additional charge | Subscription with a fixed monthly fee; one subscription per organization, billed to the payer account |
| Activation | Automatic for all AWS customers | You subscribe and choose the resources to protect |
| Protection level | Common network- and transport-layer (L3/L4) attacks, such as SYN floods and reflection attacks | Larger, more complex attacks; with a WAF web ACL it can mitigate at the application layer (L7) automatically |
| Protected resources | Every AWS customer gets it automatically; protection is most complete on CloudFront, Route 53, and Global Accelerator | CloudFront, Route 53 hosted zone, Global Accelerator, ELB, Elastic IP (EC2, or an NLB through its EIP) |
| Expert support | None | The Shield Response Team (SRT) helps analyze and mitigate |
| Cost protection | None | You can request a credit for scaling charges that a protected resource incurred because of an attack |
| Health-based detection | None | Associate a Route 53 health check, and the application's health decides whether it is under attack |
| WAF charges | Billed separately | Standard WAF charges for protected resources are included in the subscription (Bot Control, CAPTCHA, and so on are billed separately) |

One key point: the first step in DDoS protection is not subscribing to Shield Advanced but **letting traffic hit the edge first**. CloudFront, Route 53, and Global Accelerator all run on AWS's global edge network, so an attack is absorbed far from its source; the backend then uses Auto Scaling to absorb the remaining spikes.

### WAF: rules at the HTTP layer

The unit of WAF configuration is the **web ACL**: a set of rules evaluated in priority order, plus a default action for when no rule matches.

**Where it can attach**: CloudFront, ALB, API Gateway REST API, AppSync GraphQL API, Cognito user pool, App Runner, Verified Access, Amplify, and others. It **cannot attach to an NLB**, and it does not support API Gateway HTTP API. A web ACL for CloudFront must be created in US East (`us-east-1`), the same as the ACM certificate in 1-2.

**Rule actions**:

| Action | Effect |
|---|---|
| Allow | Allows the request and stops evaluation |
| Block | Blocks the request, returning 403 by default |
| Count | Only counts and keeps evaluating; use Count first on a new rule to watch for false blocks |
| CAPTCHA | Asks the user to solve a puzzle (billed separately) |
| Challenge | Verifies in the background that the client is a browser, invisible to the user (billed separately) |

**Common rules**:

- **Managed rule groups**: rules maintained by AWS, such as the core rule set (common OWASP attacks), known bad inputs, SQL database, IP reputation lists, and anonymous IP lists (VPN, Tor, proxies). Bot Control, account takeover prevention (ATP), and account creation fraud prevention (ACFP) are billed separately
- **Rate-based rule**: applies its action when requests exceed a threshold (minimum 10) within a window of 1, 2, 5, or 10 minutes (5 minutes by default). It counts by source IP by default, and can also count by the IP in a header (`X-Forwarded-For`), by ASN, or by a custom combination (URI path, header, cookie, query parameter, and so on)
- **Geo match**: matches by country or region. CloudFront has its own geo restriction, but it blocks the whole distribution at once; to block only one path, use WAF geo match with a path condition
- **IP set**: a custom list of IPs to allow or block

Each rule consumes web ACL capacity units (WCU). A web ACL has at most 5,000 WCU, and the part above 1,500 WCU is billed extra.

### Firewall Manager: one policy across accounts

After 1-1 split the logistics platform into five accounts, each account has its own ALBs and CloudFront distributions. Making sure every one of them has the same WAF rules attached will miss some if it depends on people.

Firewall Manager lets one administrator account apply policies across the whole Organizations:

- **Prerequisites**: join Organizations, designate a Firewall Manager administrator account, and enable AWS Config in every account
- **Policies it can manage**: WAF, Shield Advanced, security group and NACL, Network Firewall, Route 53 Resolver DNS Firewall, and third-party firewalls
- **Automatic application**: accounts that join the organization and resources that are newly created get the policy applied automatically

### Network Firewall: a network firewall for the VPC

Security groups and NACLs (covered in 2-1) look only at IP, port, and protocol. To filter outbound traffic by domain, or to do intrusion detection and prevention (IDS/IPS), use Network Firewall:

- A stateful managed firewall whose rules are compatible with the open-source Suricata
- It can filter by domain, for example allowing outbound traffic only to the domains of AWS services and the payment gateway
- Deployment: create a dedicated firewall subnet in each AZ to hold the endpoint, and change the VPC route tables so traffic goes through the firewall first
- Multiple VPCs can use Transit Gateway to send traffic to one inspection VPC (covered in 2-1)

| | Where | What it looks at | Typical use |
|---|---|---|---|
| Security group | ENI (instance) | IP, port; stateful, allow only | Access control for each service |
| NACL | Subnet | IP, port; stateless, allow or deny | Blocking a specific IP range |
| WAF | CloudFront, ALB, API Gateway, and others | Content and rate of HTTP requests | SQL injection, scrapers, rate limiting |
| Network Firewall | The routing path of a VPC | Packet content, domains, IPS signatures | Outbound domain filtering, intrusion prevention |
| Shield | The edge and protected resources | Traffic pattern and volume | DDoS |

### Detection services

| Service | What it looks at | What you must prepare | Typical finding |
|---|---|---|---|
| GuardDuty | CloudTrail management events, VPC Flow Logs, DNS query logs; you can add S3, EKS, runtime monitoring, malware scanning, RDS, Lambda, and other protections | Nothing: turn it on and it analyzes automatically, with no need to enable Flow Logs yourself | An instance connecting to a mining pool, credentials used from an unusual location, a large number of S3 list calls |
| Inspector | EC2, ECR container images, Lambda functions | Once enabled it finds resources and scans them continuously | Package CVEs, ports open to the internet |
| Macie | Objects in S3 | Turn on automated discovery, or create a scan job | A bucket containing national ID numbers, credit card numbers, addresses |
| Detective | CloudTrail, VPC Flow Logs, and GuardDuty findings, built into a behavior graph | Just enable it; it can query about a year of history | Helps investigation: what else did this credential do before |
| Security Hub | Gathers findings from the services above and from partners; checks configuration against standards such as FSBP, CIS, and PCI DSS | Compliance checks need AWS Config | One view of the security status of all accounts |

A few details:

- **GuardDuty findings go to EventBridge**, which can trigger Lambda for automatic handling, such as isolating an instance or disabling an access key
- **With multiple accounts, designate a delegated administrator**: GuardDuty, Inspector, Macie, and Security Hub can all hand organization management to one account, and the logistics platform uses the security account created in 1-1
- **Security Hub split in two in 2025**: the original one that checks configuration against standards was renamed Security Hub CSPM; the new Security Hub correlates findings from GuardDuty, Inspector, and CSPM and ranks risks by priority. On the exam, Security Hub always means "central view and compliance checks"
- **AWS Artifact** detects nothing: it is where auditors download AWS's own compliance reports (SOC, PCI, and so on)

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Web attacks such as SQL injection and XSS | WAF (managed rule groups), attached to CloudFront, ALB, or API Gateway |
| Many requests from one IP in a short time, brute-force login | WAF rate-based rule |
| Block specific countries (whole site) | CloudFront geo restriction or WAF geo match; to block only some paths, use WAF |
| Large DDoS, 24-hour expert support and cost protection | Shield Advanced |
| Basic DDoS protection, no extra spending | Shield Standard (already on automatically), plus CloudFront and Route 53 |
| DDoS protection for a non-HTTP service on an NLB or EC2 | Shield Advanced protecting an Elastic IP (WAF does not support NLB) |
| Every account in the organization, including new ones, must get the same WAF rules | Firewall Manager |
| Filter a VPC's outbound traffic by domain, intrusion prevention | Network Firewall |
| Detect a compromised account or an instance talking to a malicious IP, without managing agents or logs | GuardDuty |
| Scan EC2, container images, and Lambda for software vulnerabilities | Inspector |
| Find personal data in S3 | Macie |
| Investigate the root cause of a security event | Detective |
| Central view of security findings across accounts, checks against the CIS standard | Security Hub |
| Handle a threat automatically after it is found | GuardDuty → EventBridge → Lambda |
| Let only CloudFront reach the ALB | The ALB's security group allows only the CloudFront managed prefix list, then verify the custom header CloudFront adds |

Common traps:

- **Thinking Shield Standard stops application-layer attacks**: it stops L3/L4; L7 needs WAF
- **Attaching WAF to an NLB**: not supported; for DDoS protection of services behind an NLB, use Shield Advanced
- **Creating CloudFront's web ACL in another Region**: CloudFront can only use a web ACL in `us-east-1` (Global)
- **Using a security group to block a specific IP**: a security group can only allow, not deny; block with a NACL or WAF
- **Confusing GuardDuty with Inspector**: GuardDuty looks at behavior (someone is doing something bad), Inspector looks at weaknesses (something bad could be done)
- **Thinking Macie scans databases**: it looks at S3
- **Thinking GuardDuty needs VPC Flow Logs enabled first**: it does not; it gets them itself

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Web ACL for the tracking API: core rules, IP reputation and anonymous IP lists, a rate-based rule of 300 requests per IP per 5 minutes, and Bot Control and CAPTCHA on the tracking path | Blocks most scrapers and obvious attacks | Bot Control and CAPTCHA are billed separately; a few real people must verify one more time |
| New rules run in Count for a week before switching to Block | Avoids blocking the Driver App and partner systems by mistake | New rules take a week longer to take effect |
| New tracking numbers are generated randomly, and details need the last 3 phone digits | Makes the data non-enumerable, which is the real fix | Old sequential tracking numbers retire only as their deliveries complete; support must change its process |
| The ALB accepts only CloudFront traffic (managed prefix list plus custom header) | If an attacker bypasses CloudFront and hits the ALB directly, the edge protection of WAF and Shield is useless | The custom header value must be rotated regularly |
| Do not subscribe to Shield Advanced; reassess in three months | The current attacks are all L7 and WAF is enough; the monthly fee of Shield Advanced is high for the current scale | No SRT or cost protection in a large DDoS |
| Use Firewall Manager to apply a baseline web ACL in every account | New accounts and new ALBs are protected automatically | Every account must enable AWS Config |
| Turn on GuardDuty, Inspector, and Macie in all accounts, delegated to the security account; view them centrally in Security Hub | GuardDuty was turned on only while investigating this incident, and that same day it found an EC2 instance from an old AMI in the sandbox account querying a mining-pool domain; Inspector would have flagged its CVEs and open ports long ago. Macie found a debug log bucket in staging holding full recipient phone numbers copied from production | Every service is billed by usage; someone must read the findings every day |
| High-severity GuardDuty findings trigger Lambda through EventBridge: move the instance to an isolation security group and notify the on-call engineer | Bleeding can be stopped in the middle of the night | Automatic isolation can kill by mistake, so enable it only for high-severity finding types |
| Production VPC outbound traffic goes through Network Firewall, allowing only the domains of AWS services, the payment gateway, and the SMS service | A compromised instance still cannot reach a mining pool or the attacker's server | The cost of one firewall endpoint per AZ; adding an external service means updating the allow list first |

## Practice questions

### 1. Brute-force login (Domain 1)

A website's login API sits behind an ALB. Monitoring shows a few IPs trying thousands of logins per minute. The company wants to block these IPs automatically with the least operational overhead. What should it do?

- A. Add a rule to the ALB's security group that denies these IPs
- B. Attach a WAF web ACL to the ALB and add a rate-based rule on the login path, keyed on source IP
- C. Subscribe to Shield Advanced
- D. Turn on GuardDuty

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A rate-based rule counts each IP's requests in the time window automatically and blocks above the threshold, so there is no list to maintain when IPs change; a scope-down condition can limit the count to the login path.

- A: A security group can only allow, not deny; and the IPs would have to be maintained by hand
- C: Shield Advanced deals with DDoS, and small-volume brute force like this is not its target
- D: GuardDuty detects abnormal behavior in accounts and networks; it does not block HTTP requests

</details>

### 2. Country restriction for one path only (Domain 1)

A website is served through CloudFront. Legal requires that the admin path `/admin/*` be reachable only from Taiwan, while all other pages must be viewable worldwide. What should it do?

- A. Turn on CloudFront geo restriction and allow only Taiwan
- B. Use Route 53 geolocation routing to send non-Taiwanese users to an error page
- C. Allow only Taiwanese IPs in the origin ALB's security group
- D. Add a rule to the CloudFront web ACL: block when the path matches `/admin/` and the source country is not Taiwan

<details>
<summary>Answer and explanation</summary>

**Answer: D**

WAF geo match can be combined with a path condition so that it applies only to `/admin/*`.

- A: CloudFront geo restriction applies to the whole distribution, so other pages would be blocked too
- B: DNS routing is not access control; users can change their DNS resolver or connect directly
- C: The origin sees CloudFront's IPs, not the users' IPs; and a security group has no country-based rule

</details>

### 3. Large DDoS and cost (Domain 1)

An online game company's login service uses Route 53, CloudFront, and an ALB. In a large DDoS last year, Auto Scaling scaled out and produced a large bill, and the team did not know how to respond. The company requires that during an attack it can get help from AWS experts, and that it gets compensated for the scaling cost the attack causes. Which should it choose?

- A. Shield Standard
- B. Shield Advanced
- C. WAF with a rate-based rule
- D. GuardDuty with EventBridge

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Shield Advanced provides help from the Shield Response Team and cost protection: you can request a credit for scaling charges that protected resources incurred because of a DDoS.

- A: Standard is already on automatically, but it has no expert support or cost protection
- C: WAF can block some L7 attacks, but it has no expert team and no cost compensation
- D: GuardDuty is threat detection and does not handle DDoS

</details>

### 4. Organization-wide WAF (Domain 1)

A company manages 40 accounts with Organizations, and new accounts join every month. The security team requires that every ALB and CloudFront distribution in all accounts, including ones created later, must have the same WAF rules attached. Which approach fits best?

- A. Create a WAF policy with Firewall Manager and apply it to the whole organization
- B. Use an SCP to forbid creating an ALB without a web ACL
- C. Deploy a web ACL in each account with CloudFormation StackSets
- D. Check weekly with an AWS Config rule, then fix by hand

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Firewall Manager applies a WAF policy across the organization, and new accounts and new resources get it automatically, with no per-account handling. The prerequisites are Organizations and AWS Config in every account.

- B: An SCP condition cannot tell whether an ALB has a web ACL attached
- C: StackSets can deploy a web ACL, but it does not associate it with newly created ALBs automatically
- D: It only finds problems after the fact, and fixing by hand carries a heavy operational burden

</details>

### 5. Detection and vulnerabilities (Domain 1, choose two)

A company runs services on EC2 and ECR. The security team has two needs: first, detect suspicious behavior in the account, such as an instance communicating with a known malicious IP or credentials being used from an unusual location; second, continuously scan EC2 and container images for software vulnerabilities. Which two services should it turn on? (Choose two.)

- A. Amazon GuardDuty
- B. Amazon Macie
- C. Amazon Inspector
- D. Amazon Detective
- E. AWS Shield Advanced

<details>
<summary>Answer and explanation</summary>

**Answer: A, C**

GuardDuty analyzes CloudTrail, VPC Flow Logs, and DNS logs to find abnormal behavior; Inspector continuously scans EC2, ECR images, and Lambda for software vulnerabilities.

- B: Macie finds sensitive data in S3
- D: Detective is used for investigation after a finding; it does not do detection
- E: Shield Advanced is DDoS protection

</details>

### 6. Personal data in S3 (Domain 1)

An audit finds that the company has hundreds of S3 buckets and nobody knows which ones store customers' national ID numbers and credit card numbers. The company wants to find the buckets that contain sensitive data automatically and keep monitoring them. Which service should it use?

- A. AWS Config
- B. Amazon Inspector
- C. Amazon Macie
- D. Amazon Athena, querying all objects periodically

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Macie uses machine learning and pattern matching to find sensitive data in S3, and automated discovery continuously samples and evaluates all buckets.

- A: Config records resource configuration, such as whether a bucket is public; it does not look at object content
- B: Inspector scans for software vulnerabilities
- D: You would write the matching SQL yourself, objects such as images and PDFs cannot be queried, and the operational burden is heavy

</details>

### 7. Outbound domain filtering (Domain 1)

In a financial company's VPC, instances may connect only to the API domains of a few partners, and all other outbound connections must be blocked; it also needs to detect known attack traffic with IPS signatures. What should it do?

- A. Configure the security group to allow only the partners' domains
- B. Use a NACL to allow only the partners' API IPs
- C. Deploy AWS Network Firewall with a domain allow list and Suricata-compatible rules, and change the route tables so traffic goes through the firewall
- D. Attach WAF in front of the NAT Gateway

<details>
<summary>Answer and explanation</summary>

**Answer: C**

Network Firewall can filter outbound traffic by domain and use Suricata-compatible rules for intrusion prevention; you deploy a firewall endpoint in each AZ and then route traffic through it.

- A: A security group recognizes only IPs and ports, not domains
- B: The partners' IPs may change; and a NACL has no IPS capability
- D: WAF cannot attach to a NAT Gateway, and it only looks at incoming HTTP requests

</details>

### 8. A central view of security status (Domain 1)

A company has 30 accounts, with GuardDuty, Inspector, and Macie all turned on. The chief security officer wants to see the security findings of all accounts in one place and check each account's configuration against the CIS benchmark. What should it use?

- A. AWS Security Hub, with a delegated administrator account and the CIS standard enabled
- B. An Amazon CloudWatch dashboard
- C. AWS Trusted Advisor
- D. Amazon Detective

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Security Hub gathers findings from GuardDuty, Inspector, Macie, and other services, and checks configuration against standards such as CIS and FSBP; designating a delegated administrator lets you see the whole organization.

- B: You would collect and organize the data yourself; it is not a ready-made security view
- C: Trusted Advisor gives recommendations on cost, performance, security, and more; it does not gather the findings of these services
- D: Detective is for investigating the background of a single event; it does no compliance checks

</details>

Identity, encryption, and protection are now in place. Next comes the road the traffic itself takes: which subnet a service should sit in, how it reaches the internet, and how it reaches other VPCs. Next post: [VPC](/en/post/aws/vpc-networking/).

## References

- AWS WAF, AWS Firewall Manager, and AWS Shield Advanced Developer Guide: [AWS Shield Standard overview](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-standard-summary.html), [AWS Shield Advanced overview](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-advanced-summary.html), [Shield Advanced protected resources](https://docs.aws.amazon.com/waf/latest/developerguide/ddos-advanced-summary-protected-resources.html), [Resources that you can protect with AWS WAF](https://docs.aws.amazon.com/waf/latest/developerguide/how-aws-waf-works-resources.html), [Rule actions](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-action.html), [Rate-based rule statement](https://docs.aws.amazon.com/waf/latest/developerguide/waf-rule-statement-type-rate-based.html), [AWS Managed Rules rule groups list](https://docs.aws.amazon.com/waf/latest/developerguide/aws-managed-rule-groups-list.html), [Web ACL capacity units](https://docs.aws.amazon.com/waf/latest/developerguide/aws-waf-capacity-units.html), [Firewall Manager prerequisites](https://docs.aws.amazon.com/waf/latest/developerguide/fms-prereq.html)
- AWS Network Firewall Developer Guide, [What is AWS Network Firewall?](https://docs.aws.amazon.com/network-firewall/latest/developerguide/what-is-aws-network-firewall.html)
- Amazon GuardDuty User Guide: [What is Amazon GuardDuty?](https://docs.aws.amazon.com/guardduty/latest/ug/what-is-guardduty.html), [Foundational data sources](https://docs.aws.amazon.com/guardduty/latest/ug/guardduty_data-sources.html), [Processing findings with EventBridge](https://docs.aws.amazon.com/guardduty/latest/ug/guardduty_findings_cloudwatch.html)
- Amazon Inspector User Guide, [What is Amazon Inspector?](https://docs.aws.amazon.com/inspector/latest/user/what-is-inspector.html)
- Amazon Macie User Guide, [What is Amazon Macie?](https://docs.aws.amazon.com/macie/latest/user/what-is-macie.html)
- Amazon Detective User Guide, [What is Amazon Detective?](https://docs.aws.amazon.com/detective/latest/userguide/what-is-detective.html)
- AWS Security Hub User Guide: [Introduction to AWS Security Hub CSPM](https://docs.aws.amazon.com/securityhub/latest/userguide/what-is-securityhub.html), [Enabling AWS Config](https://docs.aws.amazon.com/securityhub/latest/userguide/securityhub-prereq-config.html)
- AWS News Blog, [AWS Security Hub now generally available with near real-time analytics and risk prioritization](https://aws.amazon.com/blogs/aws/aws-security-hub-now-generally-available-with-near-real-time-analytics-and-risk-prioritization/)
- AWS Certification, [SAA-C03 in-scope AWS services](https://docs.aws.amazon.com/aws-certification/latest/solutions-architect-associate-03/saa-03-in-scope-services.html)
