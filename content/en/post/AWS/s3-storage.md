---
title: "S3: Storage Classes and Lifecycle, Versioning and Object Lock, Replication, Access Control, and Performance"
description: "AWS SAA series Part 4-1: starting from a lifecycle rule with no prefix filter, this post covers S3 storage classes and lifecycle rules, versioning and Object Lock, replication, presigned URLs and access control, and request performance."
sourceHash: "246d49a6aaa9"
---

> **AWS SAA series** Part 4-1 | Previous: [Containers and Serverless](/en/post/aws/containers-serverless/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [1-2 Encryption and Secrets](/en/post/aws/kms-encryption-secrets/) (S3's encryption options are covered there). For how object storage works in principle, see [File and Object Storage](/en/post/systemdesign/object-storage/) in the System Design series; this post covers only S3's options.

## In brief

The proof-of-delivery photo bucket has accumulated several hundred million photos. An engineer wants to clean out the temporary files left behind by failed uploads (all under the `tmp/` prefix) and adds a lifecycle rule that expires objects after 30 days.

```diagram
title: A lifecycle rule with no prefix
actors: E Engineer | L Lifecycle rule | B Photo bucket | C Support agent | O On-call eng.
E -> L: Add 30-day rule
  The rule's filter was supposed to be tmp/, but the engineer left it empty in the console. A rule with no filter applies to the whole bucket.
L -> B: Applies bucket-wide [danger]
note B: Photos over 30 days old expire [danger]
  Lifecycle runs asynchronously. Within a day or two of the rule taking effect, the proof-of-delivery photos older than thirty days are processed, hundreds of millions of objects in all.
C -> O: Photo not found [danger]
  Support notices first: a recipient says the parcel never arrived and asks to see the proof-of-delivery photo, and the system says the photo does not exist.
O -> B: Check object versions
  Half a year ago the bucket got versioning for an audit. In a versioned bucket, an expiration action does not delete the object. It only adds a delete marker, and the original object becomes a noncurrent version that is still there.
note B: Only delete markers were added [ok]
O -> B: Disable rule, remove markers [ok]
  The on-call engineer first disables the faulty rule, then lists every delete marker created in those two days with a script and deletes them. Once a delete marker is removed, the previous version becomes the current version again, and all the photos are back.
note B: Delivery records use Object Lock [ok]
  Without versioning, those photos would be gone for good. The fix afterward: delivery records that must be kept by law go into a bucket with Object Lock enabled, and are replicated to another account.
```

- **Pick a storage class by access frequency and retrieval time**: Standard for frequently used data; Standard-IA or Glacier Instant Retrieval for infrequent access with immediate retrieval; Glacier Flexible Retrieval when minutes to hours are acceptable; Deep Archive when half a day is acceptable; Intelligent-Tiering when the access pattern is unknown
- **Infrequent-access classes have a minimum storage duration and a minimum billable size**: deleting too early, or storing tiny objects, costs more
- **Versioning is the first line of defense against accidental deletes**: a delete only adds a delete marker; pair it with a lifecycle rule to control the cost of old versions
- **Object Lock is WORM**: in compliance mode, not even the root user can delete
- **Replication copies only objects added after it is enabled**: use Batch Replication for existing objects; delete markers are not replicated by default
- **Uploads and downloads without AWS credentials**: presigned URL
- **New buckets are private by default**: Block Public Access is on and ACLs are disabled

## Key ideas

### Basics

- **Strong consistency**: after a PUT or DELETE, reads immediately return the latest result, in every Region
- **Object size**: a single PUT is at most 5 GB; use multipart upload from about 100 MB. For the maximum size of a single object, the figure common in exam questions is 5 TB, while the current documentation says 50 TB
- **Bucket names are globally unique**, but a bucket belongs to one Region

### Storage classes

| Class | AZs | Minimum storage duration | Minimum billable size | Retrieval | Best for |
|---|---|---|---|---|---|
| Standard | 3 or more | None | None | Milliseconds, no retrieval fee | Frequent access |
| Intelligent-Tiering | 3 or more | None | None | Milliseconds (except archive tiers), no retrieval fee; a monitoring fee per object | Unknown or changing access pattern |
| Standard-IA | 3 or more | 30 days | 128 KB | Milliseconds, retrieval fee | Infrequent access, but needed immediately |
| One Zone-IA | 1 | 30 days | 128 KB | Milliseconds, retrieval fee | Infrequent access, data that can be rebuilt; lost if the AZ is destroyed |
| Glacier Instant Retrieval | 3 or more | 90 days | 128 KB | Milliseconds, retrieval fee | Archive data accessed about once a quarter |
| Glacier Flexible Retrieval | 3 or more | 90 days | | Restore first: Expedited 1-5 minutes, Standard 3-5 hours, Bulk 5-12 hours | Backups, archives retrieved occasionally |
| Glacier Deep Archive | 3 or more | 180 days | | Restore first: Standard within 12 hours, Bulk within 48 hours | Regulatory retention, almost never retrieved |
| Express One Zone | 1 | None | None | Single-digit milliseconds, uses a directory bucket | Latency-sensitive analytics and machine learning |

All classes are designed for 11 nines of durability; availability ranges from 99.99% for Standard to 99.5% for One Zone-IA.

**Intelligent-Tiering** moves objects automatically based on access history: after 30 days without access to the Infrequent Access tier, after 90 days to the Archive Instant Access tier. You can also opt in to the Archive Access and Deep Archive Access tiers (retrieval from these two must wait). Objects smaller than 128 KB are not monitored and always stay in the Frequent Access tier.

### Lifecycle

- **Transitions**: move down a "waterfall", for example Standard → Standard-IA → Glacier Instant Retrieval → Glacier Flexible Retrieval → Deep Archive, never back up
- **Expiration**: without versioning, it permanently deletes; with versioning, it adds a delete marker, and old versions are permanently deleted only with `NoncurrentVersionExpiration`, which cannot be undone
- **Filters**: by prefix, tag, or object size; with no filter, the rule applies to the whole bucket
- **Small objects**: objects smaller than 128 KB are not transitioned by default, because each object is charged a transition request fee, so moving them costs more than it saves
- **Clean up incomplete multipart uploads**: parts of an interrupted upload are billed indefinitely; remove them with a lifecycle rule
- **Asynchronous**: there is a delay between a rule taking effect and actually running

### Versioning, MFA Delete, and Object Lock

**Versioning** has three states: unversioned (the default), enabled, and suspended. Once enabled, a bucket cannot go back to unversioned, only to suspended. A delete without a version ID only adds a delete marker; a delete with a version ID permanently deletes that version.

**MFA Delete**: requires MFA to permanently delete a version or change the versioning state. Only the bucket owner's root user can enable it, and only through the CLI or API.

**Object Lock** stores objects in WORM (write once, read many) mode and requires versioning:

| | Governance mode | Compliance mode | Legal hold |
|---|---|---|---|
| Who can delete or change the settings | A user with the `s3:BypassGovernanceRetention` permission who explicitly asks to bypass | No one during the retention period, including root | No one can delete until the legal hold is removed |
| Duration | Retention period | Retention period | No expiry, until removed |
| Best for | Preventing accidental deletes while keeping an exception for administrators | Tamper-proof records required by regulation | During litigation or an investigation |

Once Object Lock is enabled, it cannot be turned off, and versioning cannot be suspended.

### Replication

- **CRR and SRR**: cross-Region or same-Region; versioning must be enabled on both source and destination; replication can cross accounts, and the replica owner can be changed to the destination account
- **Only new objects are replicated**: objects that existed before the configuration need S3 Batch Replication
- **Deletes are not always replicated**: delete markers are not replicated by default (you can turn it on); permanent deletes of a specific version are not replicated. This is exactly what lets the replica serve as a backup against accidental deletes
- **Replication Time Control (RTC)**: has an SLA, replicating most new objects within 15 minutes; suited to cases with an RPO requirement

### Access control

- **Block Public Access**: four settings, which can be enabled at the organization, account, bucket, and access point level. New buckets do not allow public access by default
- **Object Ownership**: the default is "bucket owner enforced", where ACLs are disabled and the bucket owner owns all objects; permissions are managed only through policies
- **Access point**: gives each application or team its own entry point and policy, so you avoid one bucket policy growing unmaintainable
- **Requester Pays**: the requester pays for requests and downloads; suited to sharing large datasets
- **Presigned URL**: signs a time-limited URL with your permissions so that someone without AWS credentials can upload or download. A URL signed by an IAM user lasts at most 7 days; one signed with a role stops working when the role's session expires

The Driver App uploads proof-of-delivery photos this way: it asks the order API for a presigned URL, then PUTs directly to S3, so the photo never passes through the API server:

```java
public class PhotoUploadUrlService {

    private final S3Presigner presigner;
    private final String bucket;

    public PhotoUploadUrlService(S3Presigner presigner, String bucket) {
        this.presigner = presigner;
        this.bucket = bucket;
    }

    public URL issueUploadUrl(String orderId) {
        PutObjectRequest put = PutObjectRequest.builder()
                .bucket(bucket)
                .key("photos/" + orderId + "/" + UUID.randomUUID() + ".jpg")
                .contentType("image/jpeg")
                .build();

        PutObjectPresignRequest presign = PutObjectPresignRequest.builder()
                .signatureDuration(Duration.ofMinutes(10))
                .putObjectRequest(put)
                .build();

        return presigner.presignPutObject(presign).url();
    }
}
```

### Performance and other features

- **Request rate**: at least 3,500 write requests per second per prefix (PUT, COPY, POST, DELETE); for reads (GET, HEAD), the figure common in exam questions is 5,500, while the current documentation says 11,000. Above that you get 503 Slow Down; spread objects across multiple prefixes
- **Multipart upload**: uploads a large file in parallel and retransmits only the failed part
- **Transfer Acceleration**: uploads through CloudFront edge locations to speed up long-distance transfers; the bucket name cannot contain `.`
- **Byte-range fetch**: downloads different ranges of the same object in parallel
- **Event notifications**: delivered to SNS, SQS, Lambda, or EventBridge; at least once, usually within seconds, occasionally over a minute. Do not let the triggered function write back to the same prefix of the same bucket, or you get an infinite loop
- **S3 Batch Operations**: runs one action on a list of objects, such as copy, change encryption, add tags, restore from Glacier, or invoke Lambda
- **Storage Lens**: storage usage and activity analytics across the whole organization
- **Static websites**: the S3 website endpoint does not support HTTPS; for HTTPS, put CloudFront in front (2-2)

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| Frequent access | Standard |
| Unknown or changing access pattern | Intelligent-Tiering |
| Infrequent access, needed immediately, highly available | Standard-IA |
| Infrequent access, can be rebuilt, cheapest immediate access | One Zone-IA |
| Accessed about once a quarter, millisecond retrieval | Glacier Instant Retrieval |
| Backup archive, can wait minutes to hours | Glacier Flexible Retrieval |
| Keep for 7 to 10 years, almost never retrieved, cheapest | Glacier Deep Archive |
| Prevent accidental deletes and overwrites, must be recoverable | Versioning (plus MFA Delete) |
| Regulation says no one may delete or change | Object Lock compliance mode |
| Ordinary users cannot delete, but administrators must handle exceptions | Object Lock governance mode |
| Another Region needs a copy | CRR |
| Objects from before the replication setup must also be replicated | S3 Batch Replication |
| Replication needs a time guarantee | Replication Time Control |
| Users without AWS credentials upload or download | Presigned URL |
| Global users upload large files slowly | Transfer Acceleration plus multipart upload |
| Heavy request load returns 503 | Spread objects across multiple prefixes |
| The party using the data pays the download cost | Requester Pays |
| Many teams share one bucket, the policy is too complex | Access point |

Traps:

- **Moving small files to IA or Glacier**: the minimum billable size is 128 KB, and each object also incurs a transition fee, so it can cost more
- **Transitioning to Standard-IA right after upload**: objects under 30 days old cannot transition, and deleting too early still charges the full 30 days
- **Assuming lifecycle expiration really deletes in a versioned bucket**: it only adds a delete marker, and the old versions are still billed
- **Assuming replication brings along existing objects**: it replicates only new objects
- **Assuming governance mode can never be deleted**: users with the permission can bypass it; use compliance for something that must never be deleted
- **Using One Zone-IA for the only copy of important data**: if the AZ is destroyed, it is gone
- **Expecting the S3 website endpoint to serve HTTPS**: it does not; put CloudFront in front

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Every lifecycle rule needs a prefix or tag filter; rule changes go through code review and are applied in staging first | This incident was a filter left empty in the console | Changing rules gets slower |
| The photo bucket keeps versioning; noncurrent versions are permanently deleted after 30 days | A mistaken delete can be undone for 30 days; old versions do not pile up forever | Old versions within the 30 days cost storage fees |
| Photos: transition to Glacier Instant Retrieval after 30 days, to Deep Archive after 1 year, expire after 5 years | Recipients view photos only in the first few days; disputes occasionally need a photo from within a year; the contract requires 5 years of retention | Pulling a photo from within a year costs a retrieval fee; a photo in Deep Archive takes 12 hours |
| Thumbnails (about 20 KB) go under a separate prefix with no transition | Under 128 KB, moving to an infrequent-access class costs more | Thumbnails stay in Standard |
| Delivery records (JSON and signatures) go in a separate bucket, kept 5 years in Object Lock compliance mode | They must be tamper-proof by law; even a stolen root cannot delete them | Wrong data cannot be deleted either; you can only write a correction record |
| Photos and delivery records are both replicated to a bucket in the backup account, with the replica owner changed to the backup account and delete markers not replicated | If the production account is compromised or data is deleted by mistake, the backup account still has a copy | Storage cost doubles; existing objects need one Batch Replication run |
| Block Public Access is on at the organization level, and ACLs are always disabled | No one can set a bucket to public by mistake | Content that really must be public always goes through CloudFront |
| Drivers upload directly with a presigned URL valid for 10 minutes | Photos skip the API server, saving bandwidth and compute | While a URL is leaked within its 10 minutes, someone else can upload with it |
| Photo keys start with the order number | Keys spread naturally across many prefixes, with no single hot spot | Finding photos by date needs a separate index |
| The data lake bucket uses Intelligent-Tiering | The analytics access pattern is not stable yet (6-2) | A monitoring fee per object |

## Practice questions

### 1. Archive with occasional access (Domain 4)

A hospital must keep its imaging files for 10 years. They are accessed often in the first month after upload, and after that about once or twice a year; when accessed, doctors must see them immediately. Cost must be lowest. What should the hospital do?

- A. Keep everything in Standard
- B. Upload to Standard, then use a lifecycle rule to transition to Glacier Instant Retrieval after 30 days
- C. Upload to Standard, then transition to Glacier Deep Archive after 30 days
- D. Upload directly to One Zone-IA

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Glacier Instant Retrieval is the archive class for rarely accessed data that needs millisecond retrieval, and its storage price is lower than Standard and Standard-IA.

- A: The most expensive
- C: Deep Archive takes 12 hours, so doctors cannot see the images immediately
- D: A single AZ; medical images cannot be allowed to vanish if the AZ is destroyed

</details>

### 2. Unknown access pattern (Domain 4)

A data lake holds files uploaded by various departments. Some files are read every day, some are never touched after upload, and nobody knows which are which. The company wants to cut cost automatically without slowing retrieval or incurring retrieval fees for the files that are needed. What should it use?

- A. Standard-IA
- B. Intelligent-Tiering
- C. A lifecycle rule: transition everything to Glacier Flexible Retrieval after 90 days
- D. One Zone-IA

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Intelligent-Tiering moves each object between tiers automatically based on its access history, has no retrieval fee, and keeps frequently used objects in the Frequent Access tier.

- A: Files read every day would incur large retrieval fees
- C: After 90 days, retrieval takes minutes to hours
- D: A single AZ, and it also has retrieval fees

</details>

### 3. Tamper-proof records (Domain 1)

A securities firm must keep its trading records for 7 years by law. During that time no one may modify or delete them, including system administrators and the root user of the AWS account. What should the firm do?

- A. Enable versioning and MFA Delete
- B. Enable Object Lock in compliance mode with a 7-year retention period
- C. Enable Object Lock in governance mode
- D. Deny all `s3:DeleteObject` in the bucket policy

<details>
<summary>Answer and explanation</summary>

**Answer: B**

In compliance mode, no one can overwrite or delete during the retention period, including root.

- A: Root can delete with MFA
- C: A user with the `s3:BypassGovernanceRetention` permission can bypass it
- D: An administrator can change the bucket policy

</details>

### 4. Existing objects are not replicated (Domain 2)

A company set up cross-Region replication from its Tokyo bucket to Osaka, with versioning enabled on both. Newly uploaded objects appear in Osaka, but the tens of millions of objects that existed before the setup do not. What should the company do?

- A. Recreate the replication rule
- B. Use S3 Batch Replication to replicate the existing objects
- C. Enable Replication Time Control
- D. Enable delete marker replication

<details>
<summary>Answer and explanation</summary>

**Answer: B**

Replication handles only new objects added after the setup; existing objects need Batch Replication.

- A: A recreated rule still handles only new objects
- C: RTC is a time guarantee for replicating new objects
- D: Unrelated to existing objects

</details>

### 5. Upload without credentials (Domain 1)

A mobile app lets users upload profile photos to S3. The app must not embed any AWS credentials, the upload permission must be time-limited, and the photos must not pass through the backend server. What should the company do?

- A. Make the bucket publicly writable
- B. After the backend authenticates the user, it generates a PUT presigned URL for the app, and the app uploads directly to S3
- C. Embed in the app the keys of an IAM user that has only `s3:PutObject` permission
- D. The app sends the photo to the backend, and the backend uploads it

<details>
<summary>Answer and explanation</summary>

**Answer: B**

A presigned URL is signed with the backend's permissions and has an expiry; the app gets it and uploads directly to S3.

- A: Anyone can write
- C: Keys inside the app can be extracted, and they are long-term credentials
- D: Works, but the photo passes through the backend, which violates the requirement

</details>

### 6. Large uploads from around the world (Domain 3, choose two)

A video company's bucket is in Tokyo. Partners around the world upload video files of several GB; uploads from Europe and the Americas are slow, and an interrupted upload often has to be retransmitted in full. Which two things should the company do? (Choose two.)

- A. Enable S3 Transfer Acceleration
- B. Use multipart upload
- C. Create a bucket on each continent and replicate back to Tokyo with CRR
- D. Switch to One Zone-IA
- E. Put CloudFront in front of the bucket and enable caching

<details>
<summary>Answer and explanation</summary>

**Answer: A, B**

Transfer Acceleration brings the upload in at the nearest edge location and then carries it over the AWS backbone network; multipart upload uploads a large file in parallel and retransmits only the failed parts after an interruption.

- C: Works but is complex, with extra storage and replication costs
- D: The storage class has nothing to do with upload speed
- E: Caching is for downloads

</details>

### 7. Preventing accidental deletes (Domain 2)

A bucket holds the company's design documents, and people often overwrite or delete files by accident. The company needs to restore earlier content while controlling storage cost. What should it do?

- A. Enable versioning and use a lifecycle rule to delete noncurrent versions after 90 days
- B. Use Lambda to copy the whole bucket to another bucket every day
- C. Enable Object Lock in compliance mode
- D. Enable S3 Transfer Acceleration

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Versioning makes both overwrites and deletes recoverable; the lifecycle rule removes versions older than 90 days so cost does not grow without bound.

- B: Restores at most to a day ago, and copying the whole bucket every day is expensive
- C: Compliance mode makes documents impossible to update or delete during retention, which does not fit everyday use
- D: Unrelated to accidental deletes

</details>

### 8. 503 Slow Down (Domain 3)

An analytics job reads tens of thousands of small objects per second from S3, all under the single prefix `logs/`. The job often receives 503 Slow Down. What should the company do?

- A. Switch to Glacier Instant Retrieval
- B. Spread the objects across multiple prefixes, for example by date and service name
- C. Enable Transfer Acceleration
- D. Enable versioning

<details>
<summary>Answer and explanation</summary>

**Answer: B**

S3 request rates are counted per prefix; spreading objects across multiple prefixes multiplies the total throughput.

- A: The storage class has nothing to do with the request rate limit, and adds retrieval fees
- C: It speeds up long-distance transfers
- D: Unrelated to request rate

</details>

The photos and records are in S3, but not all data suits object storage: the database needs low-latency block storage, and the acquired warehousing company still runs a Windows file server. Next: [Block and File Storage](/en/post/aws/block-file-storage/).

## References

- Amazon S3 User Guide: [What is Amazon S3?](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html), [Understanding and managing storage classes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/storage-class-intro.html), [How S3 Intelligent-Tiering works](https://docs.aws.amazon.com/AmazonS3/latest/userguide/intelligent-tiering-overview.html), [Understanding archive retrieval options](https://docs.aws.amazon.com/AmazonS3/latest/userguide/restoring-objects-retrieval-options.html), [Transitioning objects using S3 Lifecycle](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-transition-general-considerations.html), [Expiring objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/lifecycle-expire-general-considerations.html), [Uploading objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/upload-objects.html), [Multipart upload](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html), [Retaining multiple versions of objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html), [Configuring MFA delete](https://docs.aws.amazon.com/AmazonS3/latest/userguide/MultiFactorAuthenticationDelete.html), [Locking objects with Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html), [Replicating objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication.html), [What does Amazon S3 replicate?](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication-what-is-isnot-replicated.html), [Blocking public access](https://docs.aws.amazon.com/AmazonS3/latest/userguide/access-control-block-public-access.html), [Controlling ownership of objects](https://docs.aws.amazon.com/AmazonS3/latest/userguide/about-object-ownership.html), [Sharing objects with presigned URLs](https://docs.aws.amazon.com/AmazonS3/latest/userguide/using-presigned-url.html), [Optimizing performance](https://docs.aws.amazon.com/AmazonS3/latest/userguide/optimizing-performance.html), [Transfer Acceleration](https://docs.aws.amazon.com/AmazonS3/latest/userguide/transfer-acceleration.html), [Event notifications](https://docs.aws.amazon.com/AmazonS3/latest/userguide/EventNotifications.html), [S3 Batch Operations](https://docs.aws.amazon.com/AmazonS3/latest/userguide/batch-ops.html), [S3 Express One Zone](https://docs.aws.amazon.com/AmazonS3/latest/userguide/s3-express-one-zone.html), [Website endpoints](https://docs.aws.amazon.com/AmazonS3/latest/userguide/WebsiteEndpoints.html)
- AWS SDK for Java 2.x Developer Guide, [Work with Amazon S3 pre-signed URLs](https://docs.aws.amazon.com/sdk-for-java/latest/developer-guide/examples-s3-presign.html)
