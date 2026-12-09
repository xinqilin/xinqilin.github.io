---
title: "Block and File Storage: EBS Types and Snapshots, Instance Store, EFS, the Four FSx Systems, and Storage Gateway"
description: "AWS SAA series Part 4-2: starting from a warehouse Windows file server failure, this post covers EBS volume types and snapshots, instance store, how to choose between EFS and the four FSx file systems, and how Storage Gateway connects on-premises sites to AWS."
sourceHash: "ae532cb74f1e"
---

> **AWS SAA series** Part 4-2 | Previous: [S3](/en/post/aws/s3-storage/) | [Series map](/en/post/aws/saa-exam-map/#series-map)
>
> Read first: [4-1 S3](/en/post/aws/s3-storage/) and [2-2 DNS, Edge, and Hybrid Connectivity](/en/post/aws/dns-edge-hybrid/) (the acquired warehousing company's data center and its dedicated line). For the trade-offs between block, file, and object storage, see [File and Object Storage](/en/post/systemdesign/object-storage/) in the System Design series.

## In brief

In 2-2, the logistics platform acquired a warehousing company. Its shipping label templates, pick lists, and daily shipping Excel files for three warehouses all sit in a shared folder on one Windows file server in the Taoyuan data center, with permissions controlled by the company's AD accounts. That server has been running for eight years.

```diagram
title: The day the warehouse file server went down
actors: W Warehouse staff | F DC file server | O Engineer | X FSx
W -> F: Open label template
  Every morning at 7:00, all three warehouses start picking at once. The first thing they do is open the day's shipping list and label templates from the shared folder.
note F: Two RAID disks failed together [danger]
  One disk in the server's RAID 5 array failed last week, and the replacement is still on its way. This morning a second disk failed, and the whole array became unreadable.
F --> W: Path not found [danger]
note W: Switch to handwritten labels [danger]
  The latest full backup is last Friday's tape, locked in a safe at another site. The three warehouses switch to handwritten labels, and shipping volume drops to 30% of normal.
O -> X: Create Multi-AZ FS [ok]
  The fix: move to FSx for Windows File Server, deployed Multi-AZ and joined to the existing AD. Share permissions stay the same, and AWS takes over the server hardware and Windows patching.
note X: Automatic daily backups [ok]
W -> X: Open the share over the dedicated line [ok]
  The warehouses connect through the Direct Connect link from 2-2. When one AZ fails, FSx fails over to the file server in the other AZ automatically.
```

- **Block, file, or object**: use EBS as a disk for a single instance; use EFS or FSx for a directory shared by many machines; use S3 for large numbers of files accessed over HTTP
- **EBS is tied to one AZ**: to move it to another AZ or Region, create a snapshot first
- **gp3 is the default choice**: you buy performance and capacity separately; use io2 for very high IOPS or very low latency; use st1 or sc1 for large sequential reads and writes
- **Instance store is the fastest and the most fragile**: stop, hibernate, terminate, or a disk failure, and the data is gone
- **EFS is for Linux, FSx for Windows is for Windows**: Lustre is for HPC, ONTAP is for multiprotocol enterprise NAS, and OpenZFS is for ZFS and Linux file servers
- **Storage Gateway lets on-premises sites keep their familiar interfaces**: file shares, iSCSI volumes, and virtual tapes, with the data stored in AWS

## Key ideas

### EBS volume types

| Type | Size | Max IOPS | Max throughput | Boot volume | Best for |
|---|---|---|---|---|---|
| gp3 | 1 GiB - 64 TiB | 80,000 | 2,000 MiB/s | Yes | The default; most workloads |
| gp2 | 1 GiB - 16 TiB | 16,000 | 250 MiB/s | Yes | The older general purpose type |
| io2 (Block Express) | 4 GiB - 64 TiB | 256,000 | 4,000 MiB/s | Yes | Databases that need very high IOPS and consistent low latency |
| io1 | 4 GiB - 16 TiB | 64,000 | 1,000 MiB/s | Yes | The older high-IOPS type |
| st1 (HDD) | 125 GiB - 16 TiB | 500 | 500 MiB/s | No | Large sequential reads and writes: log processing, data warehouses |
| sc1 (HDD) | 125 GiB - 16 TiB | 250 | 250 MiB/s | No | Rarely accessed cold data, the cheapest |

The limits rise as AWS updates them, and exam questions often use older figures (for example, 16,000 IOPS for gp3). The relative ranking matters more than the numbers.

**The difference between gp2 and gp3 is a favorite exam topic**:

- **gp2** performance follows capacity: 3 IOPS per GiB, minimum 100 and maximum 16,000. A volume smaller than 1 TiB can burst to 3,000 IOPS using I/O credits, and drops back to the baseline when the credits run out
- **gp3** has a baseline of 3,000 IOPS and 125 MiB/s at any size, with no bursting; if you need more, you buy IOPS and throughput separately, so you do not have to buy a larger volume just for performance

### EBS characteristics

- **Within one AZ**: a volume and its instance must be in the same AZ, and the data is stored in that AZ by default
- **Multi-Attach**: supported only by io1 and io2 (and the newer io2a), up to 16 Nitro instances in the same AZ; you need a cluster file system, because ordinary file systems such as XFS and EXT4 cannot be written by several machines at once
- **Elastic Volumes**: you can increase capacity, change the type, and adjust performance without detaching the volume or rebooting; you cannot shrink it, and you can modify a volume at most 4 times in 24 hours
- **Encryption**: see 1-2; to encrypt an existing unencrypted volume, go through a snapshot

### EBS snapshots

- **Incremental**: the first snapshot is a full copy, and later ones store only the blocks that changed; they are stored in an S3 you cannot see, and automatically replicated across all AZs in the Region
- **Cross-AZ and cross-Region**: when you create a volume from a snapshot you can choose any AZ; you can also copy the snapshot to another Region or share it with another account
- **A volume created from a snapshot must be initialized**: a data block is downloaded from S3 only when it is first read, so a freshly created volume has higher I/O latency. **Fast Snapshot Restore** fully initializes the volume as soon as it is created
- **Archive tier**: for snapshots you keep for 90 days or more and rarely use, it saves up to 75% on storage cost; the snapshot becomes a full snapshot, stays at least 90 days, and takes up to 72 hours to restore
- **Recycle Bin**: snapshots, volumes, and AMIs that were deleted by mistake can be recovered during the retention period
- **Data Lifecycle Manager**: automatically creates, retains, and deletes snapshots and AMIs; for centralized backup across accounts and more services, use AWS Backup (7-2)

### Instance store

Temporary disks physically attached to the host, with the lowest latency and the highest IOPS, and the cost is included in the instance price. Data survives a reboot, but **if you stop, hibernate, or terminate the instance, or the underlying disk fails, the data is gone**. It suits caches, scratch files, buffers, or systems that replicate data across nodes themselves.

### EFS

- **NFS** (v4.0, v4.1), **Linux only**; Windows instances are not supported
- **Regional** (recommended) stores data across multiple AZs; **One Zone** uses a single AZ and is cheaper
- **Capacity scales automatically** with no provisioning, and a file system can be mounted by a large number of EC2 instances, ECS tasks, EKS pods, and Lambda functions at the same time
- **Storage classes**: Standard, Infrequent Access, Archive; by default the lifecycle moves files to IA after 30 days without access and to Archive after 90 days
- **Throughput modes**: Elastic (recommended, adjusts automatically to usage), Provisioned, Bursting
- **Performance modes**: always use General Purpose; Max I/O is the previous generation's mode and does not support Elastic or One Zone
- **Access point**: sets the entry directory and the POSIX identity for each application
- **Replication**: copies to another Region or AZ; for most file systems the RPO is 15 minutes

### The four FSx systems

| | Protocol | Best for | Key ideas |
|---|---|---|---|
| FSx for Windows File Server | SMB | Windows applications, shared folders | Joins Microsoft AD; Single-AZ or Multi-AZ; uses VSS for backups |
| FSx for Lustre | Lustre | HPC, machine learning, video rendering | Can link to S3, reading S3 objects as files and writing results back to S3; scratch (temporary, cheap) or persistent (long-term) |
| FSx for NetApp ONTAP | NFS, SMB, iSCSI, NVMe | Migrating from on-premises NetApp, one data set over several protocols | SnapMirror replication; automatically tiers infrequently used data to cheaper storage |
| FSx for OpenZFS | NFS | Migrating from ZFS or Linux file servers | Snapshots, clones |

### Storage Gateway

You place a virtual machine (or a hardware appliance) on-premises so that on-premises applications keep using their existing interface while the data is stored in AWS:

| Type | What the on-premises side sees | Where the data is stored | Best for |
|---|---|---|---|
| S3 File Gateway | An NFS/SMB file share | S3 (one object per file), with a cache on-premises | Storing files in S3, then processing them with S3 lifecycle rules and analytics services |
| Volume Gateway (cached) | An iSCSI volume | Primary data in S3, with frequently used data cached on-premises | Extending on-premises capacity |
| Volume Gateway (stored) | An iSCSI volume | The full data set on-premises, backed up asynchronously to AWS | Low-latency access to all data on-premises, with AWS as the backup |
| Tape Gateway | A virtual tape library | S3, and it can archive to the Glacier classes | Replacing physical tapes without changing the backup software |

FSx File Gateway (low-latency on-premises access to FSx for Windows) is no longer available to new customers; the current recommendation is to access FSx directly over a dedicated line or VPN.

## How the exam asks

| What the question describes | Where the answer points |
|---|---|
| A general-purpose disk that must be cheap with steady performance | gp3 |
| A database that needs very high IOPS and consistent low latency | io2 Block Express |
| Large sequential reads and writes, such as logs or a data warehouse, at low cost | st1 |
| Rarely accessed cold data, the cheapest block storage | sc1 |
| gp2 is fine normally, but IOPS drops at peak | I/O credits ran out; switch to gp3 and provision enough IOPS |
| Scratch data or cache where data loss is acceptable and you need the highest performance | Instance store |
| Move an EBS volume to another AZ or Region | A snapshot, then create the volume from it (or copy it to another Region) |
| A volume created from a snapshot is slow at first | Fast Snapshot Restore |
| Keep rarely used snapshots for a long time and cut cost | EBS Snapshots Archive |
| Several Linux instances share files across AZs | EFS |
| Shared files for Windows applications, with AD integration | FSx for Windows File Server |
| HPC that must process data on S3 at high speed | FSx for Lustre (linked to S3) |
| One data set accessed over NFS, SMB, and iSCSI, or migrating from NetApp | FSx for NetApp ONTAP |
| On-premises sites store data to S3 through a file share | S3 File Gateway |
| Replace physical tapes without changing the backup software | Tape Gateway |
| Several instances write to the same block disk at once | io2 Multi-Attach (plus a cluster file system) |

Common traps:

- **Attaching an EBS volume directly to an instance in another AZ**: not possible; go through a snapshot
- **Using st1 or sc1 as a boot volume**: not supported
- **Putting a database on instance store with no replication**: when the instance stops, the data is gone
- **Mounting EFS on a Windows instance**: EFS supports Linux only
- **Growing a gp2 volume to several TB for IOPS**: with gp3 you can buy IOPS directly instead of paying for unused capacity
- **Treating FSx for Lustre as a general file share**: it is built for high-performance computing

## Architecture

| Decision | Why | Cost |
|---|---|---|
| Move the warehouse shared folder to FSx for Windows File Server, Multi-AZ, joined to the existing AD | When one server's disk failed, three warehouses stopped; Multi-AZ can fail over even when an AZ fails | Multi-AZ costs more than Single-AZ; warehouse access goes through the dedicated line |
| Automatic daily FSx backups, kept for 30 days | Accidentally deleted files can be restored to the previous day | Backup storage cost |
| Scanned paper delivery slips from the warehouses go to S3 through S3 File Gateway | Warehouse staff keep saving to a network drive, and once the data is in S3, the 4-1 lifecycle rules and Object Lock apply | One more Gateway virtual machine to maintain at each warehouse |
| Switch the warehousing company's tape backups to Tape Gateway, archived to Deep Archive | No need to change the backup software, and no more physical tapes in a safe | Restores wait for the Deep Archive retrieval time |
| The 3-1 route planning service: gp3 for the root volume, and the road network cache on a gp3 data volume | Performance and capacity are bought separately, so no oversized disk for IOPS | None |
| Turn on Fast Snapshot Restore for the route planning AMI | When the warm pool runs out and a new machine launches from the AMI, the volume does not wait for initialization | Billed per AZ per hour, so enable it only for frequently used AMIs |
| The nightly Spot route recalculation keeps intermediate results on instance store | The fastest option, and if the instance is interrupted the batch is recalculated, so losing the data does no harm | The program must assume the disk can vanish at any time |
| The report service's Fargate tasks share EFS for the PDFs being generated | Several tasks must read and write the same temporary files | EFS latency is higher than a local disk |
| No FSx for Lustre or ONTAP | There is no HPC workload and no NetApp | None |

## Practice questions

### 1. A database with very high IOPS (Domain 3)

A self-managed transactional database on EC2 needs 200,000 IOPS and consistent sub-millisecond latency. Which EBS volume type should it use?

- A. gp3
- B. io2 Block Express
- C. st1
- D. gp2, grown to 16 TiB

<details>
<summary>Answer and explanation</summary>

**Answer: B**

io2 Block Express supports up to 256,000 IOPS and is designed for critical databases that need consistent low latency.

- A: The gp3 limit is below 200,000 IOPS
- C: st1 is HDD, with very low IOPS
- D: gp2 tops out at 16,000 IOPS

</details>

### 2. A disk that slows down at peak (Domain 3)

An EC2 instance uses a 200 GiB gp2 volume. Performance is normal most of the time, but after the nightly batch job has run for a while, IOPS drops to about 600 and the batch becomes very slow. What is the most cost-effective fix?

- A. Grow the gp2 volume to 2 TiB
- B. Switch to gp3 and provision the IOPS the batch needs
- C. Switch to io2
- D. Switch to st1

<details>
<summary>Answer and explanation</summary>

**Answer: B**

The baseline of a 200 GiB gp2 volume is 600 IOPS, and normally it bursts to 3,000 using I/O credits; once the batch runs long enough to use up the credits, it falls back to the baseline. gp3 has a baseline of 3,000 IOPS at any size, you can buy more if that is not enough, and it is usually cheaper than gp2.

- A: It would raise the baseline, but you would pay for capacity you do not use
- C: io2 costs more than gp3 and this requirement does not need it
- D: HDD is a poor fit for random I/O

</details>

### 3. Scratch data that can be lost (Domain 3)

An image processing job stores a large number of intermediate files on EC2 and needs the highest read and write performance. If the job is interrupted it can rerun from the start, so losing the intermediate files is fine. Cost must be low. Where should the intermediate files go?

- A. Instance store
- B. An io2 volume
- C. EFS
- D. S3

<details>
<summary>Answer and explanation</summary>

**Answer: A**

Instance store is physically attached to the host, with the lowest latency and the highest performance, and its cost is included in the instance price; the data can be lost, but that is acceptable in this scenario.

- B: Good performance, but it costs extra
- C, D: They go over the network, so latency is higher than a local disk

</details>

### 4. Shared files for Linux (Domain 2)

A content management system runs on Linux EC2 instances across three AZs. All instances must read and write the same uploaded files using ordinary file system operations. Capacity will keep growing, and the team does not want to provision it in advance. What should they use?

- A. One EBS volume per instance, synced with rsync
- B. io2 Multi-Attach
- C. EFS (Regional), mounted on all instances
- D. FSx for Windows File Server

<details>
<summary>Answer and explanation</summary>

**Answer: C**

EFS is an NFS file system that instances in multiple AZs can mount at the same time, and its capacity scales automatically.

- A: Syncing has delays and conflicts, and the operational burden is high
- B: Multi-Attach works only within one AZ and also needs a cluster file system
- D: It suits Windows and SMB; for Linux, EFS is the more direct choice

</details>

### 5. A Windows shared folder (Domain 2)

A company is moving its on-premises Windows file server to AWS. Users sign in with AD accounts and permissions are set on NTFS; after the move, the system must survive the failure of one AZ. What should they use?

- A. EFS
- B. One EC2 Windows Server with EBS
- C. S3 File Gateway
- D. FSx for Windows File Server, Multi-AZ, joined to the company's AD

<details>
<summary>Answer and explanation</summary>

**Answer: D**

FSx for Windows File Server provides SMB and AD integration, and a Multi-AZ deployment fails over automatically when an AZ fails.

- A: EFS does not support Windows
- B: You would manage Windows and high availability yourself, and a single instance cannot survive an AZ failure
- C: The data is stored in S3, the on-premises gateway is still a single point of failure, and the goal is not to keep the files on-premises

</details>

### 6. HPC on data in S3 (Domain 3)

A genomics analysis job processes hundreds of TB of data in S3 every week, and the compute cluster needs extremely high parallel read performance. Results are written back to S3, and the cluster and file system are deleted when the job finishes. What should they use?

- A. FSx for Lustre, scratch deployment, linked to the S3 bucket
- B. EFS
- C. FSx for NetApp ONTAP
- D. EBS attached to every node, with the data copied in first

<details>
<summary>Answer and explanation</summary>

**Answer: A**

FSx for Lustre is designed for HPC. It can read S3 objects as files and write results back to S3, and a scratch deployment suits short-lived processing at lower cost.

- B: EFS has less parallel performance than Lustre and no link to S3
- C: ONTAP is an enterprise NAS, not designed for HPC
- D: You would have to move the data yourself, and copying hundreds of TB is slow

</details>

### 7. On-premises files and tapes (Domain 3, choose two)

A company has two on-premises needs. First, department staff keep using a network drive for documents, but the documents must be stored in S3 so that lifecycle rules apply. Second, replace physical tape backups without changing the backup software. Which two types of Storage Gateway should they deploy? (Choose two.)

- A. S3 File Gateway
- B. Volume Gateway (stored)
- C. Tape Gateway
- D. FSx File Gateway
- E. Volume Gateway (cached)

<details>
<summary>Answer and explanation</summary>

**Answer: A, C**

S3 File Gateway provides an NFS/SMB share and stores each file as an S3 object; Tape Gateway provides a virtual tape library, and the backup software keeps working as before.

- B, E: Volume Gateway provides iSCSI volumes, and what AWS stores is the volume's blocks and EBS snapshots, not one object per file, so S3 lifecycle rules cannot be applied directly
- D: The data goes to FSx, not S3, and it is no longer available to new customers

</details>

### 8. Moving to another AZ (Domain 2)

An EC2 instance in AZ A has an EBS volume attached that holds data. The company wants to launch a new instance in AZ B that uses the same data. What should they do?

- A. Detach the volume and attach it to the instance in AZ B
- B. Turn on Multi-Attach so the instance in AZ B can attach it too
- C. Create a snapshot of the volume, create a new volume from the snapshot in AZ B, and attach it
- D. Use Elastic Volumes to change the volume's AZ

<details>
<summary>Answer and explanation</summary>

**Answer: C**

An EBS volume can attach only to instances in the same AZ; a snapshot is stored at the Region level, so you can create a new volume from it in any AZ.

- A: You cannot attach across AZs
- B: Multi-Attach works only within the same AZ
- D: Elastic Volumes changes size, type, and performance, not the AZ

</details>

With the storage in place, the most important piece remains: orders, waybills, and accounting all live in a relational database, so how does it reach high availability on AWS? Next: [Relational Databases](/en/post/aws/relational-databases/).

## References

- Amazon EBS User Guide: [Amazon EBS volume types](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volume-types.html), [General Purpose SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html), [Provisioned IOPS SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/provisioned-iops.html), [Throughput Optimized HDD and Cold HDD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/hdd-vols.html), [Amazon EBS volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes.html), [Multi-Attach](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes-multi.html), [Modify a volume using Elastic Volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-modify-volume.html), [Amazon EBS snapshots](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-snapshots.html), [How snapshots work](https://docs.aws.amazon.com/ebs/latest/userguide/how_snapshots_work.html), [Archive snapshots](https://docs.aws.amazon.com/ebs/latest/userguide/snapshot-archive.html), [Fast snapshot restore](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-fast-snapshot-restore.html), [Recycle Bin](https://docs.aws.amazon.com/ebs/latest/userguide/recycle-bin.html), [Data Lifecycle Manager](https://docs.aws.amazon.com/ebs/latest/userguide/snapshot-lifecycle.html), [Initialize volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-initialize.html)
- Amazon EC2 User Guide, [Instance store](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/InstanceStorage.html)
- Amazon EFS User Guide: [What is Amazon EFS?](https://docs.aws.amazon.com/efs/latest/ug/whatisefs.html), [Features](https://docs.aws.amazon.com/efs/latest/ug/features.html), [Lifecycle management](https://docs.aws.amazon.com/efs/latest/ug/lifecycle-management-efs.html), [Performance](https://docs.aws.amazon.com/efs/latest/ug/performance.html), [Access points](https://docs.aws.amazon.com/efs/latest/ug/efs-access-points.html), [Replication](https://docs.aws.amazon.com/efs/latest/ug/efs-replication.html)
- Amazon FSx: [FSx for Windows File Server](https://docs.aws.amazon.com/fsx/latest/WindowsGuide/what-is.html), [FSx for Lustre](https://docs.aws.amazon.com/fsx/latest/LustreGuide/what-is.html), [FSx for NetApp ONTAP](https://docs.aws.amazon.com/fsx/latest/ONTAPGuide/what-is-fsx-ontap.html), [FSx for OpenZFS](https://docs.aws.amazon.com/fsx/latest/OpenZFSGuide/what-is-fsx.html)
- AWS Storage Gateway: [S3 File Gateway](https://docs.aws.amazon.com/filegateway/latest/files3/what-is-file-s3.html), [Volume Gateway](https://docs.aws.amazon.com/storagegateway/latest/vgw/WhatIsStorageGateway.html), [Tape Gateway](https://docs.aws.amazon.com/storagegateway/latest/tgw/WhatIsStorageGateway.html), [FSx File Gateway](https://docs.aws.amazon.com/filegateway/latest/filefsxw/what-is-file-fsxw.html)
