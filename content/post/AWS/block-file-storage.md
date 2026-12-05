---
title: "區塊與檔案儲存：EBS 的類型與快照、instance store、EFS、四種 FSx，以及 Storage Gateway"
date: 2026-12-05
draft: false
author: Bill.Lin
description: "AWS SAA 系列 Part 4-2：從倉庫的 Windows 檔案伺服器故障說起，整理 EBS 的類型與快照、instance store、EFS 與四種 FSx 怎麼選，以及用 Storage Gateway 連接地端"
categories: ["AWS"]
tags: ["AWS", "SAA-C03", "Amazon EBS", "Amazon EFS", "Amazon FSx"]
---

> **AWS SAA 系列** Part 4-2｜上一篇：[S3](/post/aws/s3-storage/)｜[系列地圖](/post/aws/saa-exam-map/#系列地圖)
>
> 建議先讀：[4-1 S3](/post/aws/s3-storage/)、[2-2 DNS、邊緣與混合連線](/post/aws/dns-edge-hybrid/)（倉儲業者的機房與專線）。區塊、檔案、物件三種儲存的取捨見 System Design 系列的 [檔案與物件儲存](/post/systemdesign/object-storage/)。

## 精華

2-2 收購的倉儲業者，三座倉庫的出貨標籤範本、揀貨單、每天的出貨 Excel，全放在桃園機房一台 Windows 檔案伺服器的共用資料夾，用公司的 AD 帳號控制權限。這台伺服器跑了八年。

```diagram
title: 倉庫的檔案伺服器倒下的那天
actors: W 倉庫人員 | F 機房檔案伺服器 | O 網路工程師 | X FSx
W -> F: 開啟出貨標籤範本
  每天早上七點，三座倉庫同時開始揀貨，第一件事是從共用資料夾開啟當天的出貨清單與標籤範本。
note F: RAID 兩顆硬碟同時故障 [danger]
  伺服器的 RAID 5 陣列有一顆硬碟上週就壞了，換新的硬碟還在路上；今天早上第二顆也壞了，整個陣列無法讀取。
F --> W: 找不到網路路徑 [danger]
note W: 改用手寫標籤 [danger]
  最近一次完整的備份是上週五的磁帶，還鎖在另一個地點的保險箱。三座倉庫改用手寫標籤，出貨量掉到平常的三成。
O -> X: 建立 Multi-AZ 檔案系統 [ok]
  修正：改用 FSx for Windows File Server，Multi-AZ 部署，加入原本的 AD。共用資料夾的權限照舊，伺服器硬體與 Windows 的修補交給 AWS。
note X: 每日自動備份 [ok]
W -> X: 經專線開啟共用資料夾 [ok]
  倉庫經過 2-2 的 Direct Connect 存取。一個 AZ 故障時，FSx 自動切換到另一個 AZ 的檔案伺服器。
```

- **區塊、檔案、物件三選一**：給單一執行個體當磁碟用 EBS；多台機器共用目錄用 EFS 或 FSx；大量檔案靠 HTTP 存取用 S3
- **EBS 綁在一個 AZ**：要搬到其他 AZ 或 Region，先建快照
- **gp3 是預設選擇**：效能與容量分開買；極高 IOPS 或極低延遲用 io2；大量循序讀寫用 st1 或 sc1
- **Instance store 最快也最脆弱**：停止、休眠、終止或磁碟故障，資料就沒了
- **EFS 給 Linux，FSx for Windows 給 Windows**：Lustre 給 HPC，ONTAP 給多協定的企業 NAS，OpenZFS 給 ZFS 與 Linux 檔案伺服器
- **Storage Gateway 讓地端繼續用熟悉的介面**：檔案共用、iSCSI 磁碟區、虛擬磁帶，資料存在 AWS

## 重點

### EBS 的類型

| 類型 | 大小 | 最大 IOPS | 最大輸送量 | 開機磁碟 | 適合 |
|---|---|---|---|---|---|
| gp3 | 1 GiB - 64 TiB | 80,000 | 2,000 MiB/s | 可以 | 預設；大部分工作負載 |
| gp2 | 1 GiB - 16 TiB | 16,000 | 250 MiB/s | 可以 | 舊的通用型 |
| io2（Block Express） | 4 GiB - 64 TiB | 256,000 | 4,000 MiB/s | 可以 | 需要極高 IOPS、穩定低延遲的資料庫 |
| io1 | 4 GiB - 16 TiB | 64,000 | 1,000 MiB/s | 可以 | 舊的高 IOPS 型 |
| st1（HDD） | 125 GiB - 16 TiB | 500 | 500 MiB/s | 不行 | 大量循序讀寫：日誌處理、資料倉儲 |
| sc1（HDD） | 125 GiB - 16 TiB | 250 | 250 MiB/s | 不行 | 很少存取的冷資料，最便宜 |

上限會隨著 AWS 更新而提高，考題裡常見較舊的數字（例如 gp3 的 16,000 IOPS）；記住相對關係比記數字重要。

**gp2 與 gp3 的差別是常考點**：

- **gp2** 的效能跟著容量走：每 GiB 3 IOPS，最少 100、最多 16,000。小於 1 TiB 的磁碟區可以用 I/O credit 突發到 3,000 IOPS，credit 用完就掉回基準值
- **gp3** 不論大小都有 3,000 IOPS 與 125 MiB/s 的基準，不靠突發；需要更多就另外購買 IOPS 與輸送量，不必為了效能買大容量

### EBS 的特性

- **在一個 AZ**：磁碟區與執行個體必須在同一個 AZ，資料預設存在那個 AZ 裡
- **Multi-Attach**：只有 io1、io2（與新的 io2a）支援，同一個 AZ 最多 16 台 Nitro 執行個體；要用叢集檔案系統，XFS、EXT4 這種一般的檔案系統不能多台同時寫
- **Elastic Volumes**：不必卸載、不必重開機，就能加大容量、換類型、調整效能；不能縮小，24 小時內最多改 4 次
- **加密**：見 1-2，既有的未加密磁碟區要透過快照加密

### EBS 快照

- **增量**：第一個快照是完整的，之後只存有變動的區塊；存在你看不到的 S3 裡，自動複製到 Region 內所有 AZ
- **跨 AZ、跨 Region**：從快照建立磁碟區時可以選任何 AZ；也可以把快照複製到其他 Region 或分享給其他帳號
- **從快照建立的磁碟區要初始化**：資料區塊第一次被讀到時才從 S3 下載，所以剛建好的磁碟區 I/O 延遲較高。**Fast Snapshot Restore** 讓磁碟區一建好就完整初始化
- **Archive tier**：保存 90 天以上、很少用到的快照，儲存費最多省 75%；會轉成完整快照，最少放 90 天，還原最多要 72 小時
- **Recycle Bin**：誤刪的快照、磁碟區、AMI，在保留期間內可以救回來
- **Data Lifecycle Manager**：自動建立、保留、刪除快照與 AMI；跨帳號、更多服務的集中備份用 AWS Backup（7-2）

### Instance store

實體連在主機上的暫存磁碟，延遲最低、IOPS 最高，而且費用包含在執行個體裡。重開機資料還在；**停止、休眠、終止，或底層磁碟故障，資料就沒了**。適合快取、暫存檔、緩衝區，或自己在多個節點間複製資料的系統。

### EFS

- **NFS**（v4.0、v4.1），**只給 Linux**，Windows 執行個體不支援
- **Regional**（建議）跨多個 AZ 保存；**One Zone** 只在一個 AZ，比較便宜
- **容量自動伸縮**，不必預先配置；可以同時被大量的 EC2、ECS、EKS、Lambda 掛載
- **儲存類別**：Standard、Infrequent Access、Archive；生命週期預設 30 天沒存取轉到 IA、90 天轉到 Archive
- **輸送量模式**：Elastic（建議，依用量自動調整）、Provisioned、Bursting
- **效能模式**：一律用 General Purpose；Max I/O 是上一代的模式，不支援 Elastic 與 One Zone
- **Access point**：替每個應用程式指定進入的目錄與 POSIX 身分
- **複寫**：複製到另一個 Region 或 AZ，大部分檔案系統的 RPO 是 15 分鐘

### 四種 FSx

| | 協定 | 適合 | 重點 |
|---|---|---|---|
| FSx for Windows File Server | SMB | Windows 應用程式、共用資料夾 | 加入 Microsoft AD；Single-AZ 或 Multi-AZ；用 VSS 做備份 |
| FSx for Lustre | Lustre | HPC、機器學習、影像算圖 | 可以連結 S3，把 S3 的物件當成檔案讀，再把結果寫回 S3；scratch（暫存、便宜）或 persistent（長期） |
| FSx for NetApp ONTAP | NFS、SMB、iSCSI、NVMe | 從地端 NetApp 搬上來、同一份資料多種協定 | SnapMirror 複寫；不常用的資料自動分層到便宜的儲存 |
| FSx for OpenZFS | NFS | 從 ZFS 或 Linux 檔案伺服器搬上來 | 快照、複製 |

### Storage Gateway

在地端放一台虛擬機（或硬體設備），讓地端的應用程式繼續用原本的介面，資料存在 AWS：

| 類型 | 地端看到的 | 資料存在 | 適合 |
|---|---|---|---|
| S3 File Gateway | NFS／SMB 的檔案共用 | S3（一個檔案一個物件），地端有快取 | 把檔案存到 S3，之後用 S3 的生命週期、分析服務處理 |
| Volume Gateway（cached） | iSCSI 磁碟區 | 主要資料在 S3，常用的部分快取在地端 | 擴充地端的容量 |
| Volume Gateway（stored） | iSCSI 磁碟區 | 完整資料在地端，非同步備份到 AWS | 地端要低延遲存取全部資料，AWS 當備份 |
| Tape Gateway | 虛擬磁帶櫃 | S3，可以封存到 Glacier 類別 | 取代實體磁帶，備份軟體不必改 |

FSx File Gateway（讓地端以低延遲存取 FSx for Windows）已經不開放給新客戶，現在的建議是直接透過專線或 VPN 存取 FSx。

## 考試怎麼問

| 題目的情境 | 答案的方向 |
|---|---|
| 一般用途的磁碟，要便宜又要穩定的效能 | gp3 |
| 資料庫需要極高 IOPS、穩定的低延遲 | io2 Block Express |
| 大量循序讀寫，例如日誌、資料倉儲，成本低 | st1 |
| 很少存取的冷資料，最便宜的區塊儲存 | sc1 |
| gp2 平常正常，尖峰時 IOPS 掉下來 | I/O credit 用完；改 gp3 並配置足夠的 IOPS |
| 暫存、快取，資料遺失可以接受，要最高效能 | Instance store |
| 把 EBS 磁碟區搬到另一個 AZ 或 Region | 快照，再從快照建立（或複製到其他 Region） |
| 從快照建立的磁碟區一開始很慢 | Fast Snapshot Restore |
| 長期保存很少用的快照，降低成本 | EBS Snapshots Archive |
| 多台 Linux 執行個體跨 AZ 共用檔案 | EFS |
| Windows 應用程式的共用檔案、要整合 AD | FSx for Windows File Server |
| HPC 要高速處理 S3 上的資料 | FSx for Lustre（連結 S3） |
| 同一份資料要 NFS、SMB、iSCSI 存取，或從 NetApp 搬上來 | FSx for NetApp ONTAP |
| 地端用檔案共用的方式把資料存到 S3 | S3 File Gateway |
| 取代實體磁帶，不改備份軟體 | Tape Gateway |
| 多台執行個體同時寫同一個區塊磁碟 | io2 Multi-Attach（加叢集檔案系統） |

常見的陷阱：

- **把 EBS 直接掛到另一個 AZ 的執行個體**：不行，要透過快照
- **用 st1 或 sc1 當開機磁碟**：不支援
- **把資料庫放在 instance store 又沒有複製**：停機就沒了
- **讓 Windows 執行個體掛 EFS**：EFS 只支援 Linux
- **為了 IOPS 把 gp2 加大到幾 TB**：gp3 可以直接買 IOPS，不必買多餘的容量
- **把 FSx for Lustre 當成一般的檔案共用**：它是給高效能運算的

## 架構

| 決定 | 原因 | 代價 |
|---|---|---|
| 倉庫的共用資料夾搬到 FSx for Windows File Server，Multi-AZ，加入原本的 AD | 一台伺服器的硬碟壞了，三座倉庫就停擺；Multi-AZ 連 AZ 故障都能切換 | Multi-AZ 比 Single-AZ 貴；倉庫的存取要經過專線 |
| FSx 每日自動備份，保留 30 天 | 誤刪檔案能還原到前一天 | 備份的儲存費 |
| 倉庫掃描的紙本簽單，經 S3 File Gateway 存到 S3 | 倉庫人員照樣存到網路磁碟機，資料進 S3 後套用 4-1 的生命週期與 Object Lock | 每座倉庫多一台 Gateway 虛擬機要維護 |
| 倉儲業者的磁帶備份改成 Tape Gateway，封存到 Deep Archive | 備份軟體不必換，也不再有保險箱裡的實體磁帶 | 還原要等 Deep Archive 的取回時間 |
| 3-1 的路線規劃服務：根磁碟用 gp3，路網快取放在 gp3 的資料磁碟 | 效能與容量分開買，不必為了 IOPS 買大磁碟 | 無 |
| 路線規劃的 AMI 開啟 Fast Snapshot Restore | 暖池用完、要從 AMI 開新機器時，磁碟區不用等初始化 | 依 AZ 與時數計費，只對常用的 AMI 開 |
| 每晚 Spot 跑的路線重算，中間結果放 instance store | 最快，而且中斷就重算這一批，資料遺失無妨 | 程式要假設磁碟隨時可能消失 |
| 報表服務的 Fargate task 共用 EFS 存放產生中的 PDF | 多個 task 要讀寫同一批暫存檔 | EFS 的延遲比本機磁碟高 |
| 不用 FSx for Lustre、ONTAP | 沒有 HPC，也沒有 NetApp | 無 |

## 練習題

### 1. 極高 IOPS 的資料庫（領域 3）

一個自行管理在 EC2 上的交易資料庫，需要每秒 200,000 次 IOPS、穩定的次毫秒延遲。應該用哪種 EBS 磁碟區？

- A. gp3
- B. io2 Block Express
- C. st1
- D. gp2，加大到 16 TiB

<details>
<summary>答案與解析</summary>

**答案：B**

io2 Block Express 最高 256,000 IOPS，為需要穩定低延遲的關鍵資料庫設計。

- A：gp3 的上限低於 200,000 IOPS
- C：st1 是 HDD，IOPS 極低
- D：gp2 最多 16,000 IOPS

</details>

### 2. 尖峰時變慢的磁碟（領域 3）

一台 EC2 使用 200 GiB 的 gp2 磁碟區。平常效能正常，但每天晚上的批次工作跑了一陣子之後，IOPS 掉到約 600，批次變得很慢。最省錢的修正是？

- A. 把 gp2 加大到 2 TiB
- B. 改成 gp3，配置批次需要的 IOPS
- C. 改成 io2
- D. 改成 st1

<details>
<summary>答案與解析</summary>

**答案：B**

200 GiB 的 gp2 基準是 600 IOPS，平常靠 I/O credit 突發到 3,000；批次跑久了 credit 用完，就掉回基準。gp3 不論大小都有 3,000 IOPS 的基準，不夠還能另外買，而且通常比 gp2 便宜。

- A：可以提高基準，但多買了用不到的容量
- C：io2 比 gp3 貴，這個需求用不到
- D：HDD 不適合隨機 I/O

</details>

### 3. 可以遺失的暫存資料（領域 3）

一個影像處理工作在 EC2 上暫存大量中間檔，需要最高的讀寫效能。工作中斷時可以從頭重跑，中間檔遺失沒關係。成本要低。應該把中間檔放在哪裡？

- A. io2 磁碟區
- B. Instance store
- C. EFS
- D. S3

<details>
<summary>答案與解析</summary>

**答案：B**

Instance store 實體連在主機上，延遲最低、效能最高，費用包含在執行個體裡；資料會遺失，但這個情境可以接受。

- A：效能好，但要額外付費
- C、D：經過網路，延遲比本機磁碟高

</details>

### 4. Linux 的共用檔案（領域 2）

一個內容管理系統跑在三個 AZ 的 Linux EC2 上，所有執行個體都要讀寫同一批上傳的檔案，使用一般的檔案系統操作。容量會持續成長，不想預先配置。應該用什麼？

- A. 每台執行個體各掛一個 EBS 磁碟區，用 rsync 同步
- B. EFS（Regional），所有執行個體掛載
- C. io2 Multi-Attach
- D. FSx for Windows File Server

<details>
<summary>答案與解析</summary>

**答案：B**

EFS 是 NFS 檔案系統，可以同時被多個 AZ 的執行個體掛載，容量自動伸縮。

- A：同步有延遲與衝突，維運負擔大
- C：Multi-Attach 只限同一個 AZ，也需要叢集檔案系統
- D：適合 Windows 與 SMB，Linux 用 EFS 比較直接

</details>

### 5. Windows 的共用資料夾（領域 2）

公司要把地端的 Windows 檔案伺服器搬到 AWS。使用者用 AD 帳號登入，權限設定在 NTFS 上；搬完之後要能承受一個 AZ 故障。應該用什麼？

- A. EFS
- B. FSx for Windows File Server，Multi-AZ，加入公司的 AD
- C. S3 File Gateway
- D. 一台 EC2 Windows Server 加上 EBS

<details>
<summary>答案與解析</summary>

**答案：B**

FSx for Windows File Server 提供 SMB 與 AD 整合，Multi-AZ 部署在 AZ 故障時自動切換。

- A：EFS 不支援 Windows
- C：資料存在 S3，地端的閘道仍是單點，而且不是要搬到 AWS
- D：要自己管理 Windows 與高可用，單一執行個體也撐不過 AZ 故障

</details>

### 6. HPC 處理 S3 上的資料（領域 3）

一個基因分析工作每週要處理 S3 上數百 TB 的資料，運算叢集需要極高的平行讀取效能。處理完的結果寫回 S3，叢集與檔案系統用完就刪掉。應該用什麼？

- A. EFS
- B. FSx for Lustre，scratch 部署，連結到 S3 bucket
- C. FSx for NetApp ONTAP
- D. 在每個節點掛 EBS，先把資料複製進去

<details>
<summary>答案與解析</summary>

**答案：B**

FSx for Lustre 為 HPC 設計，可以把 S3 的物件當成檔案讀，再把結果寫回 S3；scratch 部署適合短期的處理，成本較低。

- A：EFS 的平行效能不如 Lustre，也沒有 S3 的連結
- C：ONTAP 是企業 NAS，不是為 HPC 設計
- D：要自己搬資料，數百 TB 的複製很慢

</details>

### 7. 地端的檔案與磁帶（領域 3，選兩個）

一家公司的地端有兩個需求：一、部門人員繼續用網路磁碟機存放文件，但文件要存在 S3，以便套用生命週期；二、取代實體磁帶備份，不想更換備份軟體。應該部署哪兩種 Storage Gateway？（選兩個）

- A. S3 File Gateway
- B. Tape Gateway
- C. Volume Gateway（stored）
- D. FSx File Gateway
- E. Volume Gateway（cached）

<details>
<summary>答案與解析</summary>

**答案：A、B**

S3 File Gateway 提供 NFS／SMB 共用，每個檔案存成 S3 的物件；Tape Gateway 提供虛擬磁帶櫃，備份軟體照舊使用。

- C、E：Volume Gateway 提供的是 iSCSI 磁碟區，AWS 那端存的是磁碟區的區塊與 EBS 快照，不是一個檔案一個物件，不能直接套用 S3 的生命週期
- D：存到的是 FSx，不是 S3；而且已不開放給新客戶

</details>

### 8. 搬到另一個 AZ（領域 2）

一台 EC2 在 AZ A，掛著一個存有資料的 EBS 磁碟區。公司要在 AZ B 開一台新的執行個體，使用同樣的資料。應該怎麼做？

- A. 卸載磁碟區，再掛到 AZ B 的執行個體
- B. 建立磁碟區的快照，在 AZ B 從快照建立新的磁碟區，再掛上去
- C. 開啟 Multi-Attach，讓 AZ B 的執行個體也掛上
- D. 用 Elastic Volumes 修改磁碟區的 AZ

<details>
<summary>答案與解析</summary>

**答案：B**

EBS 磁碟區只能掛在同一個 AZ 的執行個體；快照存在 Region 層級，可以在任何 AZ 建立新的磁碟區。

- A：不能跨 AZ 掛載
- C：Multi-Attach 只限同一個 AZ
- D：Elastic Volumes 改的是大小、類型與效能，不能改 AZ

</details>

資料存放的地方都安排好了，剩下最重要的那一塊：訂單、運單、帳務都在關聯式資料庫裡，它要怎麼在 AWS 上做到高可用？下一篇：[關聯式資料庫](/post/aws/relational-databases/)。

## 參考資料

- Amazon EBS User Guide：[Amazon EBS volume types](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volume-types.html)、[General Purpose SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html)、[Provisioned IOPS SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/provisioned-iops.html)、[Throughput Optimized HDD and Cold HDD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/hdd-vols.html)、[Amazon EBS volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes.html)、[Multi-Attach](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volumes-multi.html)、[Modify a volume using Elastic Volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-modify-volume.html)、[Amazon EBS snapshots](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-snapshots.html)、[How snapshots work](https://docs.aws.amazon.com/ebs/latest/userguide/how_snapshots_work.html)、[Archive snapshots](https://docs.aws.amazon.com/ebs/latest/userguide/snapshot-archive.html)、[Fast snapshot restore](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-fast-snapshot-restore.html)、[Recycle Bin](https://docs.aws.amazon.com/ebs/latest/userguide/recycle-bin.html)、[Data Lifecycle Manager](https://docs.aws.amazon.com/ebs/latest/userguide/snapshot-lifecycle.html)、[Initialize volumes](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-initialize.html)
- Amazon EC2 User Guide，[Instance store](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/InstanceStorage.html)
- Amazon EFS User Guide：[What is Amazon EFS?](https://docs.aws.amazon.com/efs/latest/ug/whatisefs.html)、[Features](https://docs.aws.amazon.com/efs/latest/ug/features.html)、[Lifecycle management](https://docs.aws.amazon.com/efs/latest/ug/lifecycle-management-efs.html)、[Performance](https://docs.aws.amazon.com/efs/latest/ug/performance.html)、[Access points](https://docs.aws.amazon.com/efs/latest/ug/efs-access-points.html)、[Replication](https://docs.aws.amazon.com/efs/latest/ug/efs-replication.html)
- Amazon FSx：[FSx for Windows File Server](https://docs.aws.amazon.com/fsx/latest/WindowsGuide/what-is.html)、[FSx for Lustre](https://docs.aws.amazon.com/fsx/latest/LustreGuide/what-is.html)、[FSx for NetApp ONTAP](https://docs.aws.amazon.com/fsx/latest/ONTAPGuide/what-is-fsx-ontap.html)、[FSx for OpenZFS](https://docs.aws.amazon.com/fsx/latest/OpenZFSGuide/what-is-fsx.html)
- AWS Storage Gateway：[S3 File Gateway](https://docs.aws.amazon.com/filegateway/latest/files3/what-is-file-s3.html)、[Volume Gateway](https://docs.aws.amazon.com/storagegateway/latest/vgw/WhatIsStorageGateway.html)、[Tape Gateway](https://docs.aws.amazon.com/storagegateway/latest/tgw/WhatIsStorageGateway.html)、[FSx File Gateway](https://docs.aws.amazon.com/filegateway/latest/filefsxw/what-is-file-fsxw.html)
