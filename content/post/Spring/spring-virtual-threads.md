---
title: "Spring Boot 3 + Virtual Threads 實戰"
author: Bill.Lin
date: 2024-01-15
draft: false
description: "Project Loom Virtual Threads 的運作原理、Spring Boot 3.2 起的啟用方式，以及 Pinning 問題與 ThreadLocal 的陷阱和對應寫法"
categories: ["Spring"]
tags: ["Java", "Virtual Threads", "Project Loom", "Spring Boot", "Concurrency"]
aliases:
  - /post/backend/spring-virtual-threads/
---

> 適用版本：Java 21 以上、Spring Boot 3.2 以上。JDK 24 起 `synchronized` 不再造成 pinning，版本差異在各節標出。

## 什麼是 Virtual Threads

Java 21 正式引入 Virtual Threads（Project Loom），目的是讓 **I/O-bound** 的應用在不改變同步程式碼風格的前提下，獲得接近非同步的吞吐量。

### Carrier Thread vs Virtual Thread — M:N 調度

```
OS Thread (Carrier Thread) [N 條]
    │
    ├── Virtual Thread 1  (執行中)
    ├── Virtual Thread 2  (等待 I/O，已卸載)
    └── Virtual Thread 3  (等待 I/O，已卸載)
```

- **Platform Thread（傳統）**：1:1 對應 OS thread，每條佔 ~1MB stack，數量上限約數千條。
- **Virtual Thread**：M:N，大量 virtual threads 映射到少量 carrier threads（通常等於 CPU cores）。
- 當 virtual thread 遇到阻塞 I/O，JVM **自動將它從 carrier thread 卸載（unmount）**，carrier thread 可繼續處理其他 virtual threads；I/O 完成後再重新掛載（mount）。

這讓你可以為每個 HTTP 請求建立一條 virtual thread，而不用擔心耗盡 OS threads。

---

## 在 Spring Boot 3.2+ 啟用

### 方式一：yaml 設定（最簡單）

```yaml
spring:
  threads:
    virtual:
      enabled: true
```

Spring Boot 會自動將 `TomcatProtocolHandler` 改用 `VirtualThreadExecutor`，Tomcat 每個請求分配一條 virtual thread。同一個設定也讓 Boot 自動設定的 `applicationTaskExecutor`（`@Async` 預設用它）與排程器改用 virtual threads；`spring.task.execution.pool.*` 這類執行緒池設定隨之失效。

### 方式二：只給自己的工作用的 Executor

```java
@Configuration
public class ThreadConfig {

    @Bean(name = "virtualThreadExecutor")
    public Executor virtualThreadExecutor() {
        return Executors.newVirtualThreadPerTaskExecutor();
    }
}
```

這個 bean 不會讓 Tomcat 的請求跑在 virtual thread 上，只影響明確指定它的地方（`@Async("virtualThreadExecutor")` 或自己 `submit`）。另外，context 裡只要有任何 `Executor` bean，Boot 就不再自動設定 `applicationTaskExecutor`；已經用方式一啟用的話，不需要這個 bean。

### 確認生效

啟動後用 `jcmd` 取文字格式的 thread dump，virtual thread 的標題行帶有 `virtual` 標記：

```bash
jcmd <pid> Thread.dump_to_file /tmp/threads.txt
grep -c '" virtual' /tmp/threads.txt   # virtual thread 的數量
```

或在 log 中觀察，Spring Boot 會印出 `tomcat-handler-x` 的 virtual thread 字樣。

---

## 效能特性

| 情境 | Virtual Thread 效果 |
|------|-------------------|
| JDBC 查詢（blocking）| 吞吐量提升，因 I/O 等待期間 carrier thread 不閒置；但瓶頸會移到連線池（見陷阱三） |
| HTTP client（`RestClient`）| 同上 |
| CPU 密集（矩陣運算、影像處理）| **無效甚至退化**，因 carrier thread 本來就在用，不存在「卸載」機會 |
| Sleep / 純等待 | 可大量並行，記憶體佔用遠低於 platform threads |

**經驗法則**：Virtual threads 解決的是「執行緒等待 I/O 時浪費 OS thread」的問題，不是加速 CPU 計算。

---

## 陷阱一：Pinning 問題

### 什麼是 Pinning

Virtual thread 在以下兩種情況會**釘住（pin）** carrier thread，使 carrier thread 無法服務其他 virtual threads：

1. **`synchronized` 區塊 / 方法內發生阻塞**（只有 JDK 21-23）
2. **native method 或 FFM 呼叫期間阻塞**（例如 native 程式回呼 Java 後阻塞）

JDK 24 起（JEP 491），virtual thread 在 `synchronized` 內阻塞時可以卸載，第 1 點不再成立；第 2 點仍然存在。另一種較少見的情況是等其他執行緒完成類別初始化（例如兩條 virtual thread 同時第一次用到同一個類別），JDK 24、25 仍會 pin，JDK 26 起在常見的初始化路徑上可以卸載（JDK-8369238），其他情況仍會 pin。

```java
// 危險：synchronized + 阻塞 I/O = pinning
public synchronized String fetchData() {
    return restClient.get().uri("/api/data").retrieve().body(String.class); // I/O
}
```

若有大量請求同時進入此方法，carrier threads 全部被 pin，吞吐量崩潰。

### 解法（JDK 21-23）：改用 ReentrantLock

```java
private final ReentrantLock lock = new ReentrantLock();

public String fetchData() {
    lock.lock();
    try {
        return restClient.get().uri("/api/data").retrieve().body(String.class);
    } finally {
        lock.unlock();
    }
}
```

`ReentrantLock` 不會造成 pinning，virtual thread 等待鎖時可正常從 carrier thread 卸載。升到 JDK 24 以上，就不必為了 pinning 改寫 `synchronized`。

### 偵測 Pinning

JDK 21-23 可加上 JVM flag，遇到 pinning 時印出 stack trace（JDK 24 起不再需要）；各版本都能用 JFR 的 `jdk.VirtualThreadPinned` 事件，預設記錄被 pin 超過 20 ms 的情況：

```bash
# JDK 21-23
-Djdk.tracePinnedThreads=full

# JDK 21 以上：錄 60 秒 JFR，列出 pinning 事件
jcmd <pid> JFR.start name=pin duration=60s filename=/tmp/pin.jfr
jfr print --events jdk.VirtualThreadPinned /tmp/pin.jfr
```

---

## 陷阱二：把 ThreadLocal 當快取

### 問題描述

Platform thread pool 裡的 thread 會被重複使用，`ThreadLocal` 沒清掉，下一個請求就可能讀到上一個請求的值。Virtual thread 不會被放進 pool 重複使用：每個任務一條新的 thread，結束後連同它的 `ThreadLocal` 一起被回收，所以「讀到舊值」在 virtual thread 上不會發生。

真正的問題是數量。`ThreadLocal` 常被拿來當每條 thread 的快取，例如昂貴又不是執行緒安全的 `SimpleDateFormat`：在 200 條 thread 的 pool 裡只建 200 份、一直重用；換成每個請求一條 virtual thread，每個請求都會新建一份、用一次就丟，快取完全失效，同時存在幾萬條 thread 時還會有幾萬份。`InheritableThreadLocal` 在建立子 thread 時會複製一份，成本也跟著 thread 數放大。

```java
// 不適合 virtual thread：把 ThreadLocal 當成每條 thread 的快取，每個請求都新建一份
private static final ThreadLocal<SimpleDateFormat> FORMAT =
        ThreadLocal.withInitial(() -> new SimpleDateFormat("yyyy-MM-dd"));

// 改用不可變、可以共用的物件
private static final DateTimeFormatter FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd");
```

請求範圍的資料（例如 `UserContext`）放在 `ThreadLocal` 仍然可以；同一段程式碼也可能跑在 platform thread pool 上，所以照樣在 `finally` 裡 `remove()`。新程式碼可以改用下面的 `ScopedValue`。

### ScopedValue（Java 25 正式）

`ScopedValue` 是 `ThreadLocal` 的繼任者，設計給 virtual threads：

```java
// ScopedValue 是不可變的，在 scope 結束後自動清除
static final ScopedValue<UserContext> USER_CTX = ScopedValue.newInstance();

ScopedValue.where(USER_CTX, new UserContext("alice"))
    .run(() -> {
        // 在此 scope 內可讀取
        UserContext ctx = USER_CTX.get();
        doWork(ctx);
    });
// scope 結束後自動清除，無需 finally
```

Java 21 到 24 是 preview（需要 `--enable-preview`），Java 25 正式釋出（JEP 506）。

---

## 陷阱三：瓶頸移到連線池

用 platform threads 時，Tomcat 的 200 條執行緒（`server.tomcat.threads.max` 預設值）同時也是限流閥：最多 200 個請求同時進到 service 層。改成每個請求一條 virtual thread 後，這道閥門消失了，同時處理的請求只受連線數限制（`server.tomcat.max-connections` 預設 8192）。

這些請求最後都擠到 HikariCP 連線池前面排隊。連線池預設只有 10 條連線，等不到連線的請求會在 `connection-timeout`（預設 30 秒）後失敗；原本在 Tomcat 排隊的壓力，換成在連線池排隊，而且更難從執行緒數看出來。

- 對資料庫與下游服務，用 `Semaphore` 或連線池大小明確限制並行數，不要以為 virtual threads 讓下游也變快了
- 連線池大小與逾時的估算方式，見 [HikariCP 連線池調校](/post/database/hikaricp-tuning/)

---

## 實戰範例：Controller + Service 含阻塞 I/O

```java
@RestController
@RequestMapping("/orders")
public class OrderController {

    private final OrderService orderService;

    public OrderController(OrderService orderService) {
        this.orderService = orderService;
    }

    @GetMapping("/{id}")
    public OrderDto getOrder(@PathVariable Long id) {
        // 每個請求在獨立 virtual thread 執行，不佔用 carrier thread 在等 DB
        return orderService.findById(id);
    }
}
```

```java
@Service
public class OrderService {

    private final OrderRepository orderRepository;
    private final InventoryClient inventoryClient;

    public OrderService(OrderRepository orderRepository, InventoryClient inventoryClient) {
        this.orderRepository = orderRepository;
        this.inventoryClient = inventoryClient;
    }

    public OrderDto findById(Long id) {
        // 兩次 I/O：DB + 外部 HTTP，在 virtual thread 中均可阻塞，不浪費 carrier
        Order order = orderRepository.findById(id)
            .orElseThrow(() -> new EntityNotFoundException("Order not found: " + id));
        InventoryInfo inventory = inventoryClient.getStock(order.getProductId());
        return new OrderDto(order, inventory);
    }
}
```

啟用 `spring.threads.virtual.enabled: true` 後，Tomcat 每個請求跑在獨立 virtual thread，`orderRepository.findById` 阻塞 JDBC 時，carrier thread 自動服務其他請求。

---

## 何時不該用 Virtual Threads

| 情況 | 原因 |
|------|------|
| CPU 密集任務（FFT、影像壓縮）| 沒有 I/O 等待，無法「卸載」，反而增加調度開銷 |
| 大量使用 `synchronized` 的第三方函式庫（JDK 21-23）| 容易 pinning；升到 JDK 24 即可解決 |
| native method 密集呼叫 | 呼叫期間阻塞仍會 pinning |
| 需精確控制並行數的場景 | Virtual thread per task 模型不支援 bounded pool；用 Semaphore 限流 |

---

## 監控

### jcmd Thread dump

```bash
# JSON 格式：執行緒依所屬容器分組，列出每個容器與執行緒數
jcmd <pid> Thread.dump_to_file -format=json /tmp/threads.json
jq -r '.threadDump.threadContainers[] | "\(.threadCount)\t\(.container)"' /tmp/threads.json
```

### JVM Metrics（Micrometer）

```yaml
management:
  metrics:
    enable:
      jvm: true
```

- `jvm.threads.live` — 當前存活 platform threads（virtual threads 不在此計數）
- 觀察 CPU utilization：virtual threads 場景下 CPU 應有更高利用率

---

## 傳統 Threads vs Virtual Threads 比較

| 面向 | Platform Thread | Virtual Thread |
|------|----------------|----------------|
| 建立成本 | 高（OS syscall，~1ms） | 低（純 JVM，~1μs） |
| Stack 大小 | ~1MB（預設） | 初始 ~KB，動態伸縮 |
| 數量上限 | 數千（OS 限制） | 數百萬（記憶體限制） |
| I/O 阻塞行為 | 佔住 OS thread | 自動卸載 |
| 調試工具支援 | 完整 | Java 21+ 已完整支援 |
| `synchronized` pinning | 無此問題 | JDK 21-23 需注意；24 起已解決 |
| 適合場景 | CPU 密集 | I/O 密集 |

---

## 小結

- **啟用只需一行 yaml**，對現有同步程式碼幾乎零改動。
- **JDK 21-23 要注意 pinning**：盤點程式碼中 `synchronized` + I/O 的組合，替換為 `ReentrantLock`；JDK 24 起只剩 native／FFM 呼叫會 pin。
- **瓶頸會移到連線池**：Tomcat 不再限流，用 `Semaphore` 或連線池大小控制對下游的並行數。
- **不要拿 ThreadLocal 當每條 thread 的快取**：請求範圍的資料用完清除，新程式碼改用 `ScopedValue`（Java 25 正式）。
- CPU 密集任務繼續用 `ForkJoinPool` 或專用 platform thread pool，不要混用。

## 參考資料

- [JEP 444: Virtual Threads](https://openjdk.org/jeps/444)
- [JEP 491: Synchronize Virtual Threads without Pinning](https://openjdk.org/jeps/491)
- [JEP 506: Scoped Values](https://openjdk.org/jeps/506)
- [Oracle Java SE 21 Core Libraries: Virtual Threads](https://docs.oracle.com/en/java/javase/21/core/virtual-threads.html)（Don't Cache Expensive Reusable Objects in Thread-Local Variables）
- [JDK-8369238: Allow virtual thread preemption on some common class initialization paths](https://bugs.openjdk.org/browse/JDK-8369238)
- [Spring Boot Reference: Virtual threads](https://docs.spring.io/spring-boot/reference/features/spring-application.html)
- [Spring Boot Reference: Task Execution and Scheduling](https://docs.spring.io/spring-boot/reference/features/task-execution-and-scheduling.html)
