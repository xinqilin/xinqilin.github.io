---
title: "Encryption and Secrets: KMS and Envelope Encryption, S3, EBS, and RDS Encryption, Secrets Manager and Parameter Store, and ACM and CloudHSM"
description: "AWS SAA series Part 1-2: starting from a batch job that used up the KMS request quota, this post covers envelope encryption and key policies, S3, EBS, and RDS encryption, Secrets Manager versus Parameter Store, and ACM versus CloudHSM."
sourceHash: "e59724fbfb44"
---

> **AWS SAA series** Part 1-2 | Previous: [Identity and Multiple Accounts](/en/post/aws/iam-multi-account/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [1-1 Identity and Multiple Accounts](/en/post/aws/iam-multi-account/) (how policies are evaluated). For the principles of symmetric and asymmetric encryption and key rotation, see [Encryption in Transit and at Rest, and Secrets Management](/en/post/systemdesign/encryption-secrets/) in the System Design series; this post covers only how to do it on AWS.

## In brief

After 1-1, the logistics platform switched the proof-of-delivery photo bucket to SSE-KMS with a KMS key it manages itself: only designated roles can decrypt, and every decryption is recorded in CloudTrail. Six months later, legal required that proof-of-delivery photos older than 90 days have house numbers and faces blurred. The data team wrote a batch job to process several hundred million photos in one weekend.

```diagram
title: A batch job uses up the KMS quota
actors: J Photo batch | S S3 | K KMS | A Upload API | D Driver App
J -> S: Parallel reads
  The batch starts several hundred workers that read photos in parallel. For each photo, it reads one object and writes back one blurred object.
S -> K: Decrypt per object [danger]
  SSE-KMS generates a data key for each object, encrypts it, and stores it with the object. Every time S3 reads an object, it asks KMS to decrypt that data key; every time it writes an object, it asks KMS to generate a new one.
note K: Shared quota exhausted [danger]
  The KMS request quota is shared by all callers in the same account and Region. For symmetric keys in the Tokyo Region, encrypt and decrypt requests are limited to 20,000 per second, and this one batch job used all of it.
D -> A: Upload photo
  At the same time, a driver is photographing proof of delivery at the recipient's door.
A -> S: Write photo
S -> K: Request a data key
K --> S: Request throttled [danger]
  The upload API and the batch job use the same account and the same KMS key. The request is throttled, the photo cannot be written, the driver cannot complete the delivery, and the support phones start ringing.
S --> A: Upload failed [danger]
note S: Enable Bucket Key [ok]
  The on-call engineer stops the batch first. The later fix is to enable S3 Bucket Key on the bucket: S3 asks KMS for a short-lived bucket-level key and caches it, uses it to generate each object's data key on the S3 side, and cuts requests to KMS by up to 99%.
```

- **Envelope encryption**: the service generates a data key for each piece of data to encrypt it, then encrypts the data key with a KMS key. The KMS key never leaves KMS, and large amounts of data never have to be sent to KMS
- **Three kinds of KMS keys**: AWS owned, AWS managed, customer managed. To control the key policy, share across accounts, or adjust rotation or deletion, use a customer managed key
- **The key policy is the first gate**: if the key policy does not allow it, an IAM policy that grants it makes no difference
- **S3**: new objects are encrypted with SSE-S3 by default; to control who can decrypt and keep an audit trail, use SSE-KMS, and add a Bucket Key at high volume
- **Existing unencrypted resources cannot be encrypted in place**: EBS volumes and RDS instances both need an encrypted copy made through a snapshot
- **Secrets**: passwords that need automatic rotation go in Secrets Manager; ordinary configuration values and secrets that need no rotation go in Parameter Store
- **Certificates and HSMs**: use ACM for public certificates, which are free and renew automatically; use CloudHSM only when regulation requires a single-tenant HSM that you control

## Key ideas

### Envelope encryption

A KMS key does not encrypt your data directly. The actual flow is:

1. The service calls KMS `GenerateDataKey` and gets back a plaintext data key and a copy of it encrypted by the KMS key
2. It encrypts the data locally with the plaintext data key, then discards the plaintext immediately
3. It stores the encrypted data key together with the data
4. To decrypt, it sends the encrypted data key to KMS to be decrypted, then uses it to decrypt the data

The benefit is that the KMS key never leaves the KMS HSM, and large amounts of data never have to be sent to KMS. The cost is that every time a data key is generated or decrypted, that is one KMS request, which is the source of the incident at the start. KMS HSMs are validated under FIPS 140-3 Security Level 3.

### Types of KMS keys

| Type | Who creates and manages it | Key policy | Rotation | When to use |
|---|---|---|---|---|
| AWS owned key | An AWS service, in its own account | Cannot see or change it | Decided by the service | You do not care about the key and need no audit trail, for example SSE-S3 |
| AWS managed key | An AWS service creates it in your account, with an alias such as `aws/s3` or `aws/rds` | Can see it, cannot change it | Automatic every year, cannot be turned off | You want KMS audit records but do not want to manage keys |
| Customer managed key | You | Fully controlled by you | Optional; every 365 days by default, with a custom period or manual rotation at any time | You need to control who can use it, share across accounts, set custom rotation, or be able to disable or delete it |

Key material also has several possible origins: generated by KMS (the default), key material you import (BYOK), kept in your own CloudHSM cluster (CloudHSM key store), or kept in a key management system outside AWS (external key store).

### Key policies and authorization

Every KMS key has a key policy, and this is the exception mentioned in 1-1: **an IAM policy cannot grant access to a KMS key unless the key policy explicitly allows it**. The default key policy allows the account to manage the key with IAM policies, so normally IAM looks sufficient; once the key policy is changed to list only specific roles, no amount of IAM permissions for anyone else helps.

One statement from the key for the photo bucket: only the `photo-reader` role can decrypt, and only through S3 in Tokyo.

```json
{
  "Sid": "AllowPhotoReadersViaS3",
  "Effect": "Allow",
  "Principal": { "AWS": "arn:aws:iam::111122223333:role/photo-reader" },
  "Action": "kms:Decrypt",
  "Resource": "*",
  "Condition": {
    "StringEquals": { "kms:ViaService": "s3.ap-northeast-1.amazonaws.com" }
  }
}
```

### Rotation, deletion, and multi-Region

- **Rotation does not re-encrypt data**: rotation only replaces the key material of the KMS key, and the key ID does not change; the old material is kept to decrypt data encrypted earlier. It also does not replace data keys that were already generated
- **Deletion has a waiting period**: after you schedule deletion, it takes 7 to 30 days (30 by default) before the key is actually deleted, and you can cancel during that time. Once deleted, data encrypted with it can never be decrypted, so disable the key first when you are unsure
- **Multi-Region key**: a set of KMS keys in different Regions that share the same key ID and key material. Data encrypted in Tokyo can be decrypted directly in another Region with the corresponding key, without a cross-Region call to KMS. The key policy and aliases are still set separately in each Region

### Request quotas

KMS request quotas are counted per account and Region, shared by all services and all keys. For symmetric keys in the Tokyo Region, encrypt and decrypt requests are limited to 20,000 per second, and anything above that is throttled. Situations that call KMS heavily:

- SSE-KMS on S3: every object read or write may call KMS once. The fix is **S3 Bucket Key**, which only applies to objects written after it is enabled; to cover existing objects, rewrite them once with CopyObject or S3 Batch Operations. Bucket Key does not support DSSE-KMS
- An application that uses KMS directly to encrypt and decrypt many small pieces of data: cache data keys in the application (supported by the AWS Encryption SDK)

If you really need a higher quota, you can also request an increase.

### S3 encryption options

| Option | Where the key is | Good for |
|---|---|---|
| SSE-S3 | Managed by S3, you cannot see it | The default. Since January 5, 2023, all new objects are encrypted automatically |
| SSE-KMS | A KMS key (AWS managed or customer managed) | You need to control who can decrypt and want CloudTrail audit records |
| DSSE-KMS | A KMS key, two layers of encryption | Regulation requires two layers of encryption |
| SSE-C | You supply your own key with every request, and S3 does not store it | The key must be kept entirely by you; since April 2026, new buckets disable it by default, and you must enable it yourself to use it |
| Client-side encryption | You encrypt before uploading | Even AWS must not see the plaintext |

**Encryption in transit** is enforced with a bucket policy: deny every request that is not HTTPS.

```json
{
  "Sid": "DenyInsecureTransport",
  "Effect": "Deny",
  "Principal": "*",
  "Action": "s3:*",
  "Resource": [
    "arn:aws:s3:::example-delivery-photos",
    "arn:aws:s3:::example-delivery-photos/*"
  ],
  "Condition": { "Bool": { "aws:SecureTransport": "false" } }
}
```

### EBS and RDS encryption

| | EBS | RDS |
|---|---|---|
| Default encryption | An account setting per Region; once on, all new volumes are encrypted; existing volumes are not affected | Chosen at creation |
| Existing unencrypted resources | Cannot be encrypted in place: take a snapshot and create a new encrypted volume from it | Cannot be encrypted in place: take a snapshot, copy it as an encrypted snapshot, then restore from it (or use a blue/green deployment) |
| Sharing encrypted snapshots across accounts | Only snapshots encrypted with a customer managed key can be shared, and the key must be shared with the other account too | Snapshots encrypted with the default AWS managed key (`aws/rds`) cannot be shared |
| Cross-Region copy | Specify a KMS key in the destination Region when copying | Cross-Region read replicas and snapshot copies use a KMS key in the destination Region |

The key policy of an AWS managed key cannot be changed, so no other account can be given access to it. This is the most common reason to use a customer managed key from the start.

### Secrets: Secrets Manager and Parameter Store

| | Secrets Manager | Parameter Store |
|---|---|---|
| What it holds | Secrets that need rotation, such as database passwords and API keys | Configuration values; secrets that need no rotation go in SecureString (encrypted with KMS) |
| Automatic rotation | Yes: managed rotation for RDS, Aurora, Redshift, DocumentDB, and others; other secrets use a Lambda rotation function; as often as every 4 hours | None, you build it yourself |
| Cross-Region | A secret can be replicated to other Regions, and the new value after rotation is synced to them | Not built in |
| Cost | Charged by number of secrets and API calls | Standard parameters have no extra charge; advanced parameters are charged |
| Capacity | | Standard: 10,000 per account and Region, 4 KB each; advanced: 100,000, 8 KB each, with parameter policies such as expiration |

RDS can also manage the primary user password for you: RDS generates the password and stores it in Secrets Manager, rotating it every 7 days by default, and you write no rotation code at all.

### Certificates: ACM

- **Public certificates are free**, for integrated services such as ELB, CloudFront, and API Gateway, and ACM renews them automatically
- **A certificate for CloudFront must be requested or imported in US East (N. Virginia, `us-east-1`)**, wherever your origin is. This is a frequently tested detail
- **ACM certificates originally could not be exported**, only attached to integrated services; since 2025 you can request an "exportable public certificate" and install it on a server you manage yourself, such as EC2, but it costs extra and is valid for 198 days
- For TLS between internal services, use AWS Private CA to issue private certificates

### CloudHSM and KMS

| | KMS | CloudHSM |
|---|---|---|
| Tenancy | A multi-tenant managed service | A single-tenant HSM, placed in your VPC |
| Who manages keys and users | AWS manages the service, and you control access with IAM and key policies | You manage the HSM's users and keys yourself, without going through IAM |
| Integration with AWS services | Native integration with S3, EBS, RDS, and others | Integration only through the KMS CloudHSM key store |
| When to use | Most cases | Regulation requires single-tenancy, keys that only you control, or a standard HSM API (PKCS#11, JCE) |

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| You need to control who can decrypt and audit key usage | SSE-KMS with a customer managed key |
| SSE-KMS has a high request volume, and KMS is throttled or costly | S3 Bucket Key |
| Share an encrypted EBS snapshot, AMI, or RDS snapshot with another account | Encrypt with a customer managed key and allow the other account in the key policy |
| Convert an existing unencrypted EBS volume or RDS instance to encrypted | Snapshot, copy as an encrypted snapshot, then create or restore |
| A database password must rotate automatically with the least operational effort | Secrets Manager (for RDS, let RDS manage the primary password) |
| Store configuration values at the lowest cost | Parameter Store standard parameters |
| Keys must be in a single-tenant HSM that only the company manages | CloudHSM; if you also need native encryption integration with S3 and EBS, use the KMS CloudHSM key store |
| Keys must be kept entirely by the company, and AWS must not store them | SSE-C or client-side encryption |
| Encrypted data must be decrypted in another Region (disaster recovery) | Multi-Region key |
| HTTPS certificate for a CloudFront custom domain | ACM, requested in `us-east-1` |
| Force HTTPS-only access to a bucket | A bucket policy that denies requests where `aws:SecureTransport` is false |

Common traps:

- **Thinking rotation re-encrypts the data**: rotation only replaces the key material, and old data is still decrypted with the old material
- **Thinking an AWS managed key can be shared across accounts**: its key policy cannot be changed, so sharing needs a customer managed key
- **Changing only the IAM policy and forgetting the key policy**: when the key policy does not allow it, the permissions granted by IAM have no effect
- **Thinking you can "modify the settings" to encrypt an existing RDS instance or EBS volume in place**: it must go through a snapshot
- **Requesting the CloudFront certificate in another Region**: CloudFront only recognizes ACM certificates in `us-east-1`
- **Using Parameter Store for password rotation**: it has no built-in rotation, so a question that requires automatic rotation means Secrets Manager

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Enable S3 Bucket Key on the photo bucket, and rewrite old photos as the batch job processes them | KMS requests drop sharply, and the batch job and online uploads no longer fight over the quota | Decryption records in CloudTrail change from one per object to one per bucket-level key, so audit granularity gets coarser |
| Limit the batch job's concurrency and back off exponentially when throttled | The quota is shared, so any large job can affect the online service | The batch runs longer, from one weekend to one week |
| One customer managed key per data category: photos, databases, backups, logs | Each key policy lists only the roles that need it; a problem with one key does not affect other data | The number of keys and key policies to maintain |
| For the database created in year one with `aws/rds`: copy the snapshot to a version encrypted with a customer managed key, then share it with the analytics account | Snapshots encrypted with an AWS managed key cannot be shared | One extra copy step before each share |
| Let RDS manage the database primary password (stored in Secrets Manager, rotated every 7 days); put third-party API keys, such as the SMS service's, in Secrets Manager too | No more passwords written in task definitions; no code change when someone leaves or a secret leaks | The application must be able to fetch the password again when it rotates |
| Put ordinary configuration values in Parameter Store standard parameters | No rotation needed, and no extra charge | Configuration lives in two places, so we must agree on what goes where |
| ALB and CloudFront both use ACM certificates, with the CloudFront one requested in `us-east-1` | Automatic renewal, so no more expired-certificate incidents | None |
| Do not use CloudHSM | There is no regulatory requirement for a single-tenant HSM | None |

## Practice questions

### 1. KMS throttling (Domain 3)

An application writes many small objects to S3 every second, and the bucket uses SSE-KMS with a customer managed key. At peak, writes start failing, and CloudWatch shows KMS requests being throttled. Which approach most fundamentally fixes this while also lowering cost?

- A. Switch to SSE-C
- B. Enable S3 Bucket Key on the bucket
- C. Use a different customer managed key for each object
- D. Increase the application's retry count

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Bucket Key lets S3 generate data keys locally with a short-lived bucket-level key, cutting requests to KMS by up to 99% and lowering KMS request charges at the same time.

- A: SSE-C makes the application store and send the keys itself, which changes the security model and is not what the question asks for
- C: The quota is counted per account and Region and shared by all keys, so more keys do not help
- D: Retries only add more requests and make the throttling worse

</details>

### 2. Encrypting an existing RDS instance (Domain 1)

An unencrypted RDS for PostgreSQL instance now has to encrypt data at rest because of an audit requirement. What should you do?

- A. Modify the instance, turn on the encryption option, and apply it in the next maintenance window
- B. Create a snapshot, copy it as an encrypted snapshot, then restore a new instance from the encrypted snapshot
- C. Create an encrypted read replica, then promote it to the primary instance
- D. Use disk encryption at the operating system level

<details>
<summary>Answer and explanation</summary>

**Answer: B**

RDS can only turn on encryption at creation. An existing instance has to go through a snapshot: specify encryption and the KMS key when copying, restore a new instance, and finally switch the application's connections over.

- A: There is no such option
- C: An unencrypted instance cannot have an encrypted read replica
- D: RDS is a managed service, and you cannot reach its operating system

</details>

### 3. Sharing an encrypted AMI (Domain 1)

A company wants to share an AMI with a partner's AWS account. The AMI's EBS snapshot is encrypted with the account's default `aws/ebs` key. The partner's instance launch fails. How should this be fixed?

- A. Add the partner's account to the `aws/ebs` key policy
- B. Change the snapshot to unencrypted and then share it
- C. Re-encrypt the snapshot with a customer managed key (specified when copying the AMI), allow the partner's account to use it in the key policy, then share the AMI
- D. Ask the partner to create a key with the same `aws/ebs` name in their own account

<details>
<summary>Answer and explanation</summary>

**Answer: C**

A snapshot encrypted with an AWS managed key cannot be shared, because its key policy cannot be changed. Re-encrypt it with a customer managed key and allow the partner's account to use that key in the key policy.

- A: The key policy of an AWS managed key cannot be modified
- B: An encrypted snapshot cannot be turned into an unencrypted one directly, and doing so would violate the security requirement
- D: Each account's `aws/ebs` is a different key, so a matching name means nothing

</details>

### 4. Database password rotation (Domain 1)

An application connects to Amazon Aurora MySQL. The company requires the database password to change automatically every 30 days, the application must not hold the password in code or configuration files, and the operational burden must be minimal. Which approach should you choose?

- A. Store it in a Parameter Store SecureString, and have an engineer update it manually every 30 days
- B. Connect to the database with an IAM user's access keys
- C. Store it in an encrypted S3 object, and write a Lambda function to update it every 30 days
- D. Store it in Secrets Manager with managed rotation turned on, and have the application fetch the password from Secrets Manager when it connects

<details>
<summary>Answer and explanation</summary>

**Answer: D**

Secrets Manager has managed rotation for Aurora, so you do not write a rotation function; the application reads from Secrets Manager every time, so a changed password needs no code change.

- A: Parameter Store has no automatic rotation, and manual updates do not meet the least-operations requirement
- B: An access key is not a database password; Aurora supports IAM database authentication, but it uses a temporary token generated by a role, not a long-term key
- C: You would have to write the rotation and database password sync logic yourself, which is a heavy operational burden

</details>

### 5. Single-tenant HSM (Domain 1)

A financial institution is required by regulation to keep its encryption keys in a single-tenant hardware security module that only the company manages. The company also wants S3 and EBS to keep using native server-side encryption. What is the most suitable approach?

- A. Use a KMS customer managed key whose key material is stored in the company's own CloudHSM cluster (CloudHSM key store)
- B. Use a KMS AWS managed key
- C. Call CloudHSM directly in the application to encrypt each object, then upload it to S3
- D. Use SSE-S3

<details>
<summary>Answer and explanation</summary>

**Answer: A**

A CloudHSM key store puts the KMS key's key material in a single-tenant CloudHSM cluster that you manage, while keeping KMS's native integration with S3 and EBS.

- B, D: The keys are in multi-tenant KMS or managed by S3, which does not meet the single-tenant requirement
- C: It can meet the regulation, but it loses the native integration, and every application has to handle encryption itself, which does not meet "keep using native encryption"

</details>

### 6. The CloudFront certificate (Domain 1)

A website's origin is an ALB in the Tokyo Region, with CloudFront in front, and it needs to serve HTTPS on the custom domain `www.example.com`. The team requested a certificate in ACM in the Tokyo Region but cannot find it in the CloudFront settings. What should they do?

- A. Request a certificate for the same domain in ACM in US East (N. Virginia) for CloudFront to use
- B. Export the Tokyo ACM certificate and import it into CloudFront
- C. Upload a self-signed certificate to the IAM server certificate store instead
- D. Move the ALB to the US East Region

<details>
<summary>Answer and explanation</summary>

**Answer: A**

CloudFront can only use ACM certificates in US East (`us-east-1`). The ALB's certificate stays in ACM in Tokyo, one on each side.

- B: A regular ACM public certificate cannot be exported
- C: Browsers do not trust self-signed certificates
- D: The certificate's location has nothing to do with the origin's location, so there is no need to move

</details>

### 7. Cross-Region decryption (Domain 2)

A company has a system in each of Tokyo and Singapore. The application in Tokyo uses KMS to client-side encrypt data, then copies the ciphertext to Singapore, where the system must be able to decrypt it directly, without a cross-Region call to KMS in Tokyo on every decryption. What should it use?

- A. One customer managed key in each Region
- B. Switch to SSE-S3
- C. Export the Tokyo KMS key to Singapore
- D. A Multi-Region key

<details>
<summary>Answer and explanation</summary>

**Answer: D**

A Multi-Region key has the same key ID and key material in different Regions, so data encrypted in one Region can be decrypted in another Region with the corresponding key.

- A: Two independent keys have different key material, so Singapore cannot decrypt data encrypted in Tokyo
- B: SSE-S3 is encryption on the S3 side, and does not apply to client-side encryption done by the application itself
- C: The key material of a KMS key cannot be exported

</details>

### 8. Encryption at rest and in transit (Domain 1, choose two)

An S3 bucket that stores reports must meet an audit requirement: all objects must be encrypted with the company's KMS key, and the bucket must be accessible only over HTTPS. Which two things should you do? (Choose two.)

- A. Turn on S3 Transfer Acceleration
- B. Turn on Amazon Macie
- C. Turn on versioning
- D. Set the bucket's default encryption to SSE-KMS and specify the company's customer managed key
- E. In the bucket policy, deny requests where `aws:SecureTransport` is false

<details>
<summary>Answer and explanation</summary>

**Answer: D, E**

Default encryption makes sure new objects are encrypted with the specified KMS key; the `aws:SecureTransport` condition in the bucket policy denies every non-HTTPS request.

- A: Transfer Acceleration speeds up long-distance uploads and does not enforce encryption
- B: Macie finds sensitive data and does not do the encrypting
- C: Versioning protects against accidental deletion and overwrites, and has nothing to do with encryption

</details>

The data is encrypted and the passwords have a place to live, but the photo batch weekend left one more question: what if someone deliberately floods the upload API, or runs a crawler against the tracking page? Next: [Edge Protection and Threat Detection](/en/post/aws/edge-protection-threat-detection/).

## References

- AWS KMS Developer Guide: [AWS KMS concepts](https://docs.aws.amazon.com/kms/latest/developerguide/concepts.html), [Data keys](https://docs.aws.amazon.com/kms/latest/developerguide/data-keys.html), [Key policies](https://docs.aws.amazon.com/kms/latest/developerguide/key-policies.html), [Rotate keys](https://docs.aws.amazon.com/kms/latest/developerguide/rotate-keys.html), [Delete keys](https://docs.aws.amazon.com/kms/latest/developerguide/deleting-keys.html), [Multi-Region keys](https://docs.aws.amazon.com/kms/latest/developerguide/multi-region-keys-overview.html), [Request quotas](https://docs.aws.amazon.com/kms/latest/developerguide/requests-per-second.html), [AWS CloudHSM key stores](https://docs.aws.amazon.com/kms/latest/developerguide/keystore-cloudhsm.html)
- AWS, [AWS KMS features](https://aws.amazon.com/kms/features/) (FIPS 140-3 validation)
- Amazon S3 User Guide: [Protecting data with server-side encryption](https://docs.aws.amazon.com/AmazonS3/latest/userguide/serv-side-encryption.html), [Reducing the cost of SSE-KMS with Amazon S3 Bucket Keys](https://docs.aws.amazon.com/AmazonS3/latest/userguide/bucket-key.html), [Configuring an S3 Bucket Key for new objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/configuring-bucket-key.html), [Security best practices](https://docs.aws.amazon.com/AmazonS3/latest/userguide/security-best-practices.html)
- Amazon EBS User Guide: [Amazon EBS encryption](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-encryption.html), [Encryption by default](https://docs.aws.amazon.com/ebs/latest/userguide/encryption-by-default.html), [Share an Amazon EBS snapshot](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-modifying-snapshot-permissions.html)
- Amazon RDS User Guide: [Encrypting Amazon RDS resources](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Overview.Encryption.html), [Sharing a DB snapshot](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_ShareSnapshot.html), [Password management with Secrets Manager](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/rds-secrets-manager.html)
- AWS Secrets Manager User Guide: [Rotate secrets](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotating-secrets.html), [Managed rotation](https://docs.aws.amazon.com/secretsmanager/latest/userguide/rotate-secrets_managed.html), [Replicate secrets across Regions](https://docs.aws.amazon.com/secretsmanager/latest/userguide/create-manage-multi-region-secrets.html), [Use Secrets Manager secrets in Parameter Store](https://docs.aws.amazon.com/secretsmanager/latest/userguide/integrating_parameterstore.html)
- AWS Systems Manager User Guide, [Managing parameter tiers](https://docs.aws.amazon.com/systems-manager/latest/userguide/parameter-store-advanced-parameters.html)
- AWS Certificate Manager User Guide: [What is ACM?](https://docs.aws.amazon.com/acm/latest/userguide/acm-overview.html), [Services integrated with ACM](https://docs.aws.amazon.com/acm/latest/userguide/acm-services.html), [Exportable public certificates](https://docs.aws.amazon.com/acm/latest/userguide/acm-exportable-certificates.html)
- AWS CloudHSM User Guide, [What is AWS CloudHSM?](https://docs.aws.amazon.com/cloudhsm/latest/userguide/introduction.html)
