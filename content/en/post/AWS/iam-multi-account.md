---
title: "Identity and Multiple Accounts: IAM Evaluation Logic, Roles and Cross-Account Access, Organizations SCPs, and Identity Center and Cognito"
description: "AWS SAA series Part 1-1: starting from a leaked access key, this post covers IAM policy types and evaluation logic, roles and cross-account access, Organizations SCPs, and IAM Identity Center and Amazon Cognito, with practice questions."
sourceHash: "b58a3eb3a83f"
---

> **AWS SAA series** Part 1-1 | Previous: [The SAA-C03 Map](/en/post/aws/saa-exam-map/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [Part 0 The SAA-C03 Map](/en/post/aws/saa-exam-map/) (the logistics platform's starting point). For the theory behind OAuth, OIDC, and tokens, see [Authentication, Sessions, and OIDC](/en/post/systemdesign/authentication-session-token-oidc/) in the System Design series; this post covers only how they are used on AWS.

## In brief

From day one, the logistics platform had a single AWS account. Production and staging both lived in it, every engineer had an IAM user, and the deployment script used an IAM user called `deploy-bot` with `AdministratorAccess` attached and its access key written into the script. That setup lasted until the year the team grew.

```diagram
title: An access key pushed to GitHub
actors: D Engineer | G GitHub | X Attacker | A AWS account | O On-call eng.
D -> G: Push to side project [danger]
  An engineer pushes a personal side project to a public GitHub repo. It contains a copy of a deployment script, and the script has the access key of deploy-bot in it.
X -> G: Scan new pushes
  Someone is continuously scanning new pushes to public repos, looking for cloud access keys. This key has no expiry date and no conditions attached.
X -> A: Launch many instances [danger]
  With the key in hand, the attacker launches a large number of high-spec instances in several Regions the platform has never used, and creates a new IAM user as a backdoor.
note A: Quarantine policy attached
  AWS also detects the leaked key. It attaches a managed quarantine policy to deploy-bot that restricts some high-risk actions, and opens a support case to notify the account's contacts.
A --> O: Support case notice
O -> A: Disable key, audit [ok]
  The on-call engineer disables the key and uses CloudTrail to check, Region by Region, what the key did. They terminate the instances and delete the backdoor user. The instances had been running for several hours, and the bill has a charge that should not be there.
```

The post-incident review concluded that the problem was not that one engineer. It was that the account's design let a single mistake cause this much damage. Everything in this post revolves around three questions: who can get a credential, what the credential can do, and how far the damage spreads when something goes wrong.

- **Avoid long-term keys wherever possible**: people sign in with IAM Identity Center and get temporary credentials; programs use roles; CI/CD assumes a role through OIDC
- **Only two kinds of policy grant permissions**: identity-based and resource-based. Permissions boundaries, SCPs, RCPs, and session policies only limit the maximum
- **Evaluation order**: an explicit Deny anywhere means deny; no Allow at all also means deny. Within one account, an allow in either the identity-based or the resource-based policy is enough; across accounts, both sides must allow
- **A role is a borrowed identity**: the trust policy decides who can assume it, the permissions policy decides what they can do afterward, and what you get is temporary credentials that expire
- **An account is the strongest isolation**: use Organizations to split environments into separate accounts, and use SCPs to set the maximum permissions of each account
- **Keep employees and customers separate**: employees use Identity Center connected to the company's identity provider; the app's users use Cognito

## Key ideas

### Identities and credentials

| Identity | Credential | Use |
|---|---|---|
| root user | The email and password from when the account was created | Only for the few tasks that must be done by it (closing the account, changing account settings, restoring IAM permissions that were locked out, and so on); locked away normally, with MFA |
| IAM user | Password, long-term access keys | Avoid. Use only when temporary credentials are not possible, and rotate the keys regularly |
| IAM group | No credentials | Policies shared by a set of IAM users. Cannot be nested, and cannot appear in a policy's `Principal` |
| IAM role | Temporary credentials received when assuming it | For programs, AWS services, other accounts, and federated users |
| Identity Center user | Temporary credentials received after sign-in | Employees accessing multiple accounts |

The first two IAM best practices are these: people sign in through federation with an identity provider and use temporary credentials; workloads use IAM roles to get temporary credentials. The incident at the start of this post broke both.

### Policy types

| Type | Attached to | Can it grant permissions? | Example |
|---|---|---|---|
| Identity-based | user, group, role | Yes | The AWS managed `ReadOnlyAccess`, a customer managed policy you write, an inline policy that belongs to one identity only |
| Resource-based | The resource itself | Yes | S3 bucket policy, SQS queue policy, KMS key policy, a role's trust policy |
| Permissions boundary | user or role | No, only sets the maximum | Lets developers create roles, but a new role's permissions cannot exceed the boundary |
| SCP | An Organizations OU or account | No, only sets the maximum | Member accounts cannot use any Region other than the specified ones |
| RCP | An Organizations OU or account | No, only sets the maximum | S3, KMS, and other resources in the organization cannot be accessed by identities outside the organization |
| Session policy | Passed in when assuming a role | No, only sets the maximum | The same role, but this session can only read one bucket |

A policy is made of statements. Each statement has an `Effect` (Allow or Deny), `Action`, and `Resource`, and can add a `Condition`. A resource-based policy also has a `Principal`, which says who may access. Here is a bucket policy:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "AllowReadFromOurOrganization",
      "Effect": "Allow",
      "Principal": "*",
      "Action": "s3:GetObject",
      "Resource": "arn:aws:s3:::example-shipping-labels/*",
      "Condition": {
        "StringEquals": { "aws:PrincipalOrgID": "o-exampleorgid" }
      }
    }
  ]
}
```

`Principal` is `*`, but the condition requires that the identity making the request belongs to this organization (`aws:PrincipalOrgID`). When an account is added to the organization, the bucket policy does not need to change; an account outside the organization cannot read the bucket even if it guesses the bucket name. Note that this is cross-account access: for an identity in another account, its own account also needs an identity-based policy that allows `s3:GetObject`.

### Evaluation logic

When a request comes in, AWS checks in this order:

1. **Explicit Deny**: if any applicable policy has a matching Deny, the request is denied. Deny always wins
2. **RCPs and SCPs**: the maximum set by the organization; if they do not allow the action, it is denied
3. **Resource-based policy** and **identity-based policy**: there must be an Allow
4. **Permissions boundary** and **session policy**: if set, they must allow it too

An action with no Allow at all ends up denied (implicit deny). Step 3 depends on the situation:

| Situation | Allow needed |
|---|---|
| Same account | An allow in the identity-based or the resource-based policy, either one is enough |
| Same account, but the resource is a role's trust policy or a KMS key policy | These two must allow explicitly; an identity-based Allow alone is not enough |
| Cross-account | Both the requester account's identity-based policy **and** the resource account's resource-based policy must allow |

Policies that set a maximum are intersected: if the user's identity-based policy allows S3 and EC2 and the boundary allows only S3, only S3 remains.

### Roles and STS

A role has two policies: the **trust policy** says who can assume it (another account, an AWS service, an identity provider), and the **permissions policy** says what they can do after assuming it. To assume a role, you call STS `AssumeRole` (or the matching federation API) and get back a set of credentials that expire.

| Scenario | Approach |
|---|---|
| A program on EC2 | An instance profile hands the role to the instance, and the SDK gets and refreshes credentials automatically |
| ECS, Lambda | Task role, execution role |
| A person or program in another account | Create a role in the resource account, with the other account in the trust policy |
| A third-party vendor (for example a monitoring SaaS) | A cross-account role with an **external ID**, to prevent the confused deputy problem: other customers cannot trick the vendor into using your role |
| CI/CD (GitHub Actions and so on) | Assume a role through an OIDC identity provider, so CI does not store long-term keys; the trust policy must restrict the repo and branch |
| Servers outside AWS | IAM Roles Anywhere, which exchanges an X.509 certificate signed by your own CA for temporary credentials |

Session length: at least 15 minutes, at most the role's "maximum session duration" setting, which can be 1 to 12 hours and defaults to 1 hour. If you use one role's credentials to assume another role (role chaining), the session is at most 1 hour.

There is also the **service-linked role**: it is created and used by the AWS service itself, its permissions are defined by the service, and SCPs do not apply to it.

### Two ways to access across accounts

| | Assume a role in the other account | The other side's resource-based policy allows you directly |
|---|---|---|
| Your original permissions | You give up your own permissions while assuming; only the role's permissions remain | You keep your own account's permissions |
| Suits | You need to do a lot in the other account | You access only a few of the other side's resources, and need your own account's resources at the same time |
| Supported by | All services | Only services that support resource-based policies (S3, SQS, SNS, KMS, and so on) |

A classic question: a program in account A needs to read a file from a bucket in account B and write it to a bucket in account A. After assuming a role in B, it no longer has A's permissions; if B's bucket policy allows A's role, the program can read B and write A at the same time.

### Organizations, SCPs, and Control Tower

Organizations puts multiple accounts into a tree: at the top is the **management account**, below it **OUs** group the accounts, and below that are the member accounts. It gives you three things:

- **Consolidated billing**: one bill; usage of all accounts is combined, so you share volume discounts and the discounts from Reserved Instances and Savings Plans
- **SCPs and RCPs**: set a maximum on permissions for an OU or an account
- **Central management**: create accounts centrally, remove member accounts' root credentials centrally, configure services such as CloudTrail centrally

The four SCP rules are a must for the exam:

1. **SCPs grant no permissions**; they only decide the most that identities in a member account can do, and IAM policies still have to grant the actual permissions
2. **SCPs do not affect the management account**, so the management account should not hold any workloads
3. **SCPs do apply to the root user of member accounts**
4. **SCPs do not affect service-linked roles**

Below is a simplified SCP that restricts Regions. The APIs of global services do not belong to Tokyo or Taipei, so they must be excluded with `NotAction`, otherwise IAM and Route 53 are blocked. For the complete exclusion list, follow AWS's official examples:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyOutsideAllowedRegions",
      "Effect": "Deny",
      "NotAction": [
        "iam:*",
        "organizations:*",
        "route53:*",
        "cloudfront:*",
        "sts:*",
        "support:*"
      ],
      "Resource": "*",
      "Condition": {
        "StringNotEquals": {
          "aws:RequestedRegion": ["ap-northeast-1", "ap-east-2"]
        }
      }
    }
  ]
}
```

The **RCP** is the other half, added in November 2024: an SCP limits what an "identity" can do, and an RCP limits who can access a "resource". It supports S3, STS, KMS, SQS, Secrets Manager, and other services. Neither affects the management account.

**Control Tower** builds a landing zone on top of Organizations: a multi-account environment that follows best practices, including a central log account and an audit account. Its controls come in three kinds:

| Kind | Effect | Implemented with |
|---|---|---|
| Preventive | Makes the non-compliant action impossible | SCPs, RCPs |
| Detective | Detects and records it after it happens | AWS Config rules |
| Proactive | Checks before the resource is created | CloudFormation hooks |

To share resources between accounts (for example a subnet of a shared VPC, or a Transit Gateway), use **AWS RAM**, so you do not need to copy the resource.

### Identities of employees and customers

**Employees** use IAM Identity Center (formerly AWS Single Sign-On). Each organization can connect only one identity source:

- Identity Center's own directory
- Active Directory: an on-premises AD, or AWS Managed Microsoft AD
- An external identity provider, such as Okta or Microsoft Entra ID: sign in with SAML 2.0, and sync users and groups automatically with SCIM

Permissions are defined with **permission sets** (for example read-only, developer, administrator) and assigned to "a group in certain accounts". An employee signs in to the portal, picks an account and a role, and gets temporary credentials.

The three AWS Directory Service options also show up often:

| Option | What it is | When to use |
|---|---|---|
| AWS Managed Microsoft AD | A real Windows AD managed by AWS | You need a full AD in the cloud, or a trust relationship with an on-premises AD |
| AD Connector | A proxy that forwards requests to the on-premises AD | Accounts stay in the on-premises AD, and no directory data is stored in the cloud |
| Simple AD | An AD-compatible directory built on Samba 4 | Small scale, only basic AD features needed; Identity Center does not support it as an identity source |

**Customers** (the users of apps and websites) use Amazon Cognito, whose two components often appear together:

| Component | What it does |
|---|---|
| User pool | A user directory: sign-up, sign-in, MFA, social sign-in; issues JWTs to your app or API |
| Identity pool | Takes a token from a user pool, social sign-in, or SAML/OIDC and exchanges it for a set of AWS temporary credentials with limited permissions |

An app wants users to upload photos directly to S3: the user pool handles sign-in, and the identity pool exchanges the token for temporary credentials that can write only to the user's own folder.

### Auditing tools

| Tool | What it shows |
|---|---|
| Credential report | The credential status of all IAM users in the account: passwords, access keys, MFA |
| Last accessed information (Access Advisor in the console) | When an identity's permissions were last used, to find permissions that can be removed |
| IAM Access Analyzer | Resources shared outside the organization or account, unused permissions, syntax and best-practice checks for policies; it can also generate a least-privilege policy from CloudTrail records |
| CloudTrail | Who called which API and when (7-1) |

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| A program on EC2 or Lambda needs to access S3 or DynamoDB | An IAM role (instance profile, execution role); do not put keys in the code, environment variables, or user data |
| Another account or a third-party vendor needs access | A cross-account role; add an external ID for a third party |
| Employees sign in to multiple AWS accounts with their company account | IAM Identity Center connected to the company's identity provider, assigned with permission sets |
| All accounts in an OU must not be able to do something, even administrators | SCP |
| Developers can create roles themselves but must not raise their own privileges through them | Permissions boundary |
| Only accounts in the organization can access a bucket | A bucket policy with the `aws:PrincipalOrgID` condition; use an RCP to manage it uniformly at the organization level |
| Mobile app users sign in and then access AWS resources directly | Cognito user pool for sign-in, identity pool to exchange for temporary credentials |
| Accounts in an on-premises AD must sign in to AWS | AD Connector or AWS Managed Microsoft AD, together with Identity Center |
| Find resources shared outside the account | IAM Access Analyzer |
| Quickly set up a multi-account environment with guardrails | Control Tower |
| Share a subnet or a Transit Gateway across accounts | AWS RAM |

Common traps:

- **Thinking an SCP can grant permissions**: if an SCP allows an action but IAM does not grant it, the action is still not possible
- **Thinking an SCP can restrict the management account**: it cannot, so when the question requires restricting "even the management account", SCP is not the answer
- **Treating an IAM group as a principal**: a group cannot appear in the `Principal` of a resource-based policy
- **Creating an IAM user for each application**: a program running on AWS should use a role
- **Looking only at Allow and forgetting Deny**: an explicit Deny anywhere turns the result into a denial
- **Setting only one side of a cross-account grant**: changing only the bucket policy and forgetting the requester's identity-based policy, or the other way around

## Architecture

After the incident, the logistics platform redesigned its accounts and identities from scratch:

| Decision | Why | Cost |
|---|---|---|
| Split accounts with Organizations: management (only billing and the organization), security (central logs and audit), prod, staging, sandbox | The blast radius is bounded by the account: a key leaked in sandbox cannot touch prod | Cross-account access must be designed; networking and logs must be centralized |
| Employees move to Identity Center, connected to the company's existing identity provider; permission sets for read-only, developer, and administrator | No personal IAM users or long-term keys; when someone leaves, you disable them in the identity provider | Permission sets and assignments must be designed |
| Deployment moves to GitHub Actions assuming a deployment role through OIDC, with the trust policy restricted to the repo and the main branch | There is no key to leak; workflows outside that branch get no permissions | A wrong trust condition makes deployments fail or the scope too wide |
| Services use ECS task roles, one role per service | If one service is compromised, the permissions are limited to that service | The number of roles grows |
| SCP: allow only Tokyo and Taipei (plus global services); forbid disabling CloudTrail and leaving the organization | In the incident, the instances were launched in Regions that had never been used | To use a new Region, change the SCP first |
| Developers can create roles for Lambda in sandbox and staging, but must attach a permissions boundary | Delegates the power to create roles without letting people raise their privileges through it | The boundary itself must be maintained |
| Remove member accounts' root credentials centrally; the management account's root gets MFA and is locked in a vault | Root is not limited by IAM policies, so it is the biggest risk | The few operations that need root must follow a procedure |
| Review Access Analyzer's unused permissions and external access every week | Permissions only ever grow, so someone has to take them back regularly | Someone must be assigned to look |

What they did not do: they did not adopt a third-party privileged access management tool. For a team of six to fifteen people, Identity Center plus SCPs would already have stopped every link in this incident.

## Practice questions

### 1. EC2 access to S3 (Domain 1)

An application running on EC2 needs to read and write an S3 bucket. What is the most secure approach?

- A. Create an IAM user and write the access key in the application's configuration file
- B. Put the access key in the EC2 user data and write it into an environment variable at boot
- C. Create an IAM role, attach it to the instance through an instance profile, with a policy that allows access to only that bucket
- D. Make the bucket publicly readable and writable so the application needs no credentials

<details>
<summary>Answer and explanation</summary>

**Answer: C**

A role gives temporary credentials that refresh automatically, so there is no key in the program; the policy is limited to that bucket, which follows least privilege.

- A, B: a long-term key in a configuration file or user data can be obtained by anyone who can read the file or the metadata, and the key never expires
- D: anyone can read and write, which does not meet the security requirement at all

</details>

### 2. A third-party vendor (Domain 1)

The company wants to let a monitoring SaaS vendor read CloudWatch metrics. The vendor has many customers, all connected the same way. How should it be set up?

- A. Create an IAM user for the vendor and give them the access key
- B. Create a cross-account role whose trust policy allows the vendor's AWS account and requires the external ID provided by the vendor
- C. Create a cross-account role whose trust policy allows all AWS accounts
- D. Give the root user password of the company to the vendor's operations staff

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A cross-account role does not hand out any long-term credentials. The external ID guards against the confused deputy problem: if another customer knew your role ARN, they could trick the vendor into accessing your account for them; once an external ID is required, the vendor includes yours only when acting on your behalf.

- A: a long-term key handed to an outside party cannot be controlled once it leaves
- C: any account could assume the role, which is the same as making it public
- D: root is not limited by any policy and must never be handed out

</details>

### 3. The effect of an SCP (Domain 1)

An OU has only one SCP attached, which allows `s3:*` and `cloudwatch:*` (the default `FullAWSAccess` has been removed). The administrator of a member account in the OU has `AdministratorAccess` attached. What can this administrator do?

- A. All actions, because `AdministratorAccess` allows everything
- B. Only S3 and CloudWatch actions
- C. Nothing, because when an SCP and an IAM policy conflict the result is always deny
- D. Only S3 and CloudWatch actions, and they can do so without any IAM policy

<details>
<summary>Answer and explanation</summary>

**Answer: B**

The actual permissions are the intersection of the SCP and the IAM policy: the SCP allows only S3 and CloudWatch, `AdministratorAccess` allows everything, and the intersection is S3 and CloudWatch.

- A: an SCP sets the maximum, and no matter how much IAM grants, it cannot exceed it
- C: the two do not conflict; the result is their intersection
- D: an SCP grants no permissions, so without an IAM policy nothing can be done

</details>

### 4. Delegating role creation (Domain 1)

The development team needs to create Lambda execution roles by itself. The security team does not want to review each one, but must guarantee that developers cannot gain more permissions than they have through newly created roles. What should be used?

- A. SCP
- B. A permissions boundary, and require that newly created roles must have it attached
- C. IAM Access Analyzer
- D. Give developers `IAMFullAccess` and audit afterward with CloudTrail

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A permissions boundary sets the maximum permissions of a role. If roles created by developers must carry the specified boundary, the new roles' permissions cannot exceed the boundary, and developers cannot raise their privileges through them.

- A: an SCP applies to the whole account and cannot distinguish "roles created by developers" from other roles
- C: Access Analyzer can find problems but cannot prevent them in advance
- D: auditing afterward does not stop privilege escalation, and `IAMFullAccess` is far more than needed

</details>

### 5. A mobile app uploads photos (Domain 1, choose two)

A mobile app lets users sign up and sign in with an email or a social account, and after signing in, upload photos directly to a personal folder in S3 without going through the company's servers. Which two components should be used? (Choose two.)

- A. An Amazon Cognito user pool, to handle sign-up and sign-in
- B. An Amazon Cognito identity pool, to exchange the sign-in token for AWS temporary credentials that can write only to the personal folder
- C. Create an IAM user for each app user
- D. Embed one set of access keys in the app
- E. Make the bucket publicly writable

<details>
<summary>Answer and explanation</summary>

**Answer: A, B**

The user pool is the user directory that handles sign-up and sign-in and issues tokens; the identity pool exchanges the token for AWS temporary credentials with limited permissions, and the policy can use the user's identity ID to restrict writes to their own path.

- C: IAM users are not meant for large numbers of end users, and there is also a limit on their number
- D: an app can be decompiled, so an embedded key is effectively public
- E: anyone could write, which is not acceptable

</details>

### 6. Employees signing in to multiple accounts (Domain 1)

The company has 30 AWS accounts, and the employee accounts are all in Okta. The company wants employees to access their assigned accounts by signing in with Okta, with automatic sync when people change roles, and no more IAM users. What is the best approach?

- A. Create IAM users in every account and sync them with Okta using a script
- B. IAM Identity Center with Okta as the external identity provider, sync users and groups with SCIM, and assign accounts and permissions with permission sets
- C. An Amazon Cognito user pool connected to Okta
- D. Configure a SAML identity provider and roles separately in every account

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Identity Center is the standard way for employees to access multiple accounts: connect Okta once, SCIM syncs people automatically, and permission sets define permissions centrally and assign them to accounts.

- A: it breaks the "no IAM users" requirement, and the sync script is extra operational work
- C: Cognito is for the app's end users, not for employees accessing AWS accounts
- D: feasible, but configuring it separately in 30 accounts is a far larger operational burden than B

</details>

### 7. Copying files across accounts (Domain 1)

A Lambda function in account A must read files from an S3 bucket in account B every day, process them, and write the results to a bucket in account A. What is the simplest and secure permission design?

- A. Lambda assumes a role in account B to read the files, then uses the same credentials to write to the bucket in account A
- B. Account B's bucket policy allows the Lambda execution role of account A to read; the Lambda execution role allows reading B's bucket and writing A's bucket
- C. Create an IAM user in account B and put the key in the Lambda environment variables
- D. Make account B's bucket publicly readable

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Using a resource-based policy across accounts, Lambda keeps its own account's permissions, and one set of credentials can read B and write A. For cross-account access both sides must allow: B's bucket policy and A's execution role are both required.

- A: after assuming B's role only the role's permissions remain, so it cannot write unless A's bucket also allows that role
- C: a long-term key, and in an environment variable at that
- D: public read does not meet the security requirement

</details>

### 8. Find resources shared externally (Domain 1)

A security audit requires listing all S3 buckets, KMS keys, and IAM roles that are shared with parties outside the organization. Which tool should be used?

- A. IAM credential report
- B. IAM Access Analyzer
- C. CloudTrail
- D. Access Advisor in the console

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Access Analyzer's external access analyzer analyzes resource-based policies and finds resources shared outside the organization or account.

- A: the credential report lists only the credential status of IAM users
- C: CloudTrail records API calls and does not analyze who "can" access
- D: Access Advisor shows when permissions were last used, which is for taking back unused permissions

</details>

With accounts and identities sorted out, the next question is the data itself: how data in S3 and databases is encrypted, who manages the keys, and where the database passwords are kept. Next: [Encryption and Secrets](/en/post/aws/kms-encryption-secrets/).

## References

- AWS IAM User Guide: [Security best practices in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html), [Policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html), [Cross-account policy evaluation logic](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic-cross-account.html), [Cross account resource access in IAM](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies-cross-account-resource-access.html)
- AWS IAM User Guide: [Methods to assume a role](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_use.html), [Access to AWS accounts owned by third parties (external ID)](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_common-scenarios_third-party.html), [IAM user groups](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_groups.html), [Tasks that require root user credentials](https://docs.aws.amazon.com/IAM/latest/UserGuide/root-user-tasks.html), [AWS account root user](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html)
- AWS IAM User Guide: [AWS global condition context keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html), [What is IAM Access Analyzer?](https://docs.aws.amazon.com/IAM/latest/UserGuide/what-is-access-analyzer.html), [Credential reports](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_credentials_getting-report.html), [Last accessed information](https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_last-accessed.html)
- AWS Organizations User Guide: [Service control policies](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html), [Resource control policies](https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_rcps.html); [SCP examples repo](https://github.com/aws-samples/service-control-policy-examples)
- AWS Billing User Guide, [Consolidated billing](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/consolidated-billing.html)
- AWS Control Tower User Guide: [What is AWS Control Tower?](https://docs.aws.amazon.com/controltower/latest/userguide/what-is-control-tower.html), [How controls work](https://docs.aws.amazon.com/controltower/latest/userguide/how-controls-work.html)
- IAM Identity Center User Guide: [What is IAM Identity Center?](https://docs.aws.amazon.com/singlesignon/latest/userguide/what-is.html), [Manage your identity source](https://docs.aws.amazon.com/singlesignon/latest/userguide/manage-your-identity-source.html), [Automatic provisioning (SCIM)](https://docs.aws.amazon.com/singlesignon/latest/userguide/provision-automatically.html)
- AWS Directory Service, [What is AWS Directory Service?](https://docs.aws.amazon.com/directoryservice/latest/admin-guide/what_is.html)
- Amazon Cognito Developer Guide, [What is Amazon Cognito?](https://docs.aws.amazon.com/cognito/latest/developerguide/what-is-amazon-cognito.html)
- IAM Roles Anywhere, [What is IAM Roles Anywhere?](https://docs.aws.amazon.com/rolesanywhere/latest/userguide/introduction.html)
- AWS RAM, [What is AWS Resource Access Manager?](https://docs.aws.amazon.com/ram/latest/userguide/what-is.html)
- AWS Managed Policy Reference, [AWSCompromisedKeyQuarantineV3](https://docs.aws.amazon.com/aws-managed-policy/latest/reference/AWSCompromisedKeyQuarantineV3.html)
- GitHub Docs, [Configuring OpenID Connect in Amazon Web Services](https://docs.github.com/en/actions/security-for-github-actions/security-hardening-your-deployments/configuring-openid-connect-in-amazon-web-services)
