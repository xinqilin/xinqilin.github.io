---
title: "Spring Boot 3 + Virtual Threads in Practice"
description: "How Project Loom virtual threads work, how to enable them in Spring Boot 3.2 and later, the pinning problem and the ThreadLocal trap with the ReentrantLock and ScopedValue fixes, and how to monitor virtual threads with jcmd and Micrometer."
sourceHash: "199df7d79ccd"
---

> Applies to Java 21 and later and Spring Boot 3.2 and later. From JDK 24, `synchronized` no longer causes pinning; each section notes where versions differ.

## What virtual threads are

Java 21 officially introduced virtual threads (Project Loom) so that **I/O-bound** applications can get close to asynchronous throughput without changing the synchronous coding style.

### Carrier threads vs virtual threads: M:N scheduling

```
OS Thread (Carrier Thread) [N of them]
    │
    ├── Virtual Thread 1  (running)
    ├── Virtual Thread 2  (waiting for I/O, unmounted)
    └── Virtual Thread 3  (waiting for I/O, unmounted)
```

- **Platform thread (traditional)**: 1:1 with an OS thread, each taking ~1MB of stack, so the limit is a few thousand.
- **Virtual thread**: M:N; many virtual threads map onto a few carrier threads (usually as many as CPU cores).
- When a virtual thread hits blocking I/O, the JVM **automatically unmounts it from the carrier thread**, so the carrier thread can keep running other virtual threads; when the I/O completes, the virtual thread is mounted again.

This lets you create one virtual thread per HTTP request without worrying about running out of OS threads.

---

## Enabling it in Spring Boot 3.2+

### Option 1: yaml configuration (simplest)

```yaml
spring:
  threads:
    virtual:
      enabled: true
```

Spring Boot automatically switches `TomcatProtocolHandler` to use a `VirtualThreadExecutor`, so Tomcat gives each request its own virtual thread. The same setting also moves Boot's auto-configured `applicationTaskExecutor` (the default for `@Async`) and its scheduler to virtual threads; thread pool settings such as `spring.task.execution.pool.*` stop having any effect.

### Option 2: an Executor only for your own tasks

```java
@Configuration
public class ThreadConfig {

    @Bean(name = "virtualThreadExecutor")
    public Executor virtualThreadExecutor() {
        return Executors.newVirtualThreadPerTaskExecutor();
    }
}
```

This bean does not make Tomcat run requests on virtual threads; it only affects the places that name it explicitly (`@Async("virtualThreadExecutor")` or your own `submit`). Also, as soon as the context has any `Executor` bean, Boot stops auto-configuring `applicationTaskExecutor`; if you already enabled option 1, you do not need this bean.

### Verifying it works

After startup, take a thread dump in text format with `jcmd`; the header line of a virtual thread carries a `virtual` marker:

```bash
jcmd <pid> Thread.dump_to_file /tmp/threads.txt
grep -c '" virtual' /tmp/threads.txt   # number of virtual threads
```

Or look in the log: Spring Boot prints `tomcat-handler-x` with a virtual thread marker.

---

## Performance characteristics

| Scenario | Virtual thread effect |
|------|-------------------|
| JDBC queries (blocking) | Throughput improves, because the carrier thread is not idle during I/O waits; but the bottleneck moves to the connection pool (see Trap 3) |
| HTTP client (`RestClient`) | Same as above |
| CPU-bound work (matrix math, image processing) | **No gain, even a regression**, because the carrier thread is already busy, so there is no chance to "unmount" |
| Sleep / pure waiting | Can run in huge numbers in parallel, with far less memory than platform threads |

**Rule of thumb**: virtual threads solve the problem of "wasting an OS thread while a thread waits on I/O"; they do not speed up CPU computation.

---

## Trap 1: the pinning problem

### What pinning is

In the following two cases, a virtual thread **pins** its carrier thread, so the carrier thread cannot serve other virtual threads:

1. **Blocking inside a `synchronized` block / method** (JDK 21-23 only)
2. **Blocking during a native method or FFM call** (for example, native code that calls back into Java, which then blocks)

From JDK 24 (JEP 491), a virtual thread that blocks inside `synchronized` can unmount, so point 1 no longer holds; point 2 still does. A rarer case is waiting for another thread to finish initializing a class (for example, two virtual threads using the same class for the first time at once): JDK 24 and 25 still pin there, and from JDK 26 the wait can unmount on common initialization paths (JDK-8369238), while other cases still pin.

```java
// Dangerous: synchronized + blocking I/O = pinning
public synchronized String fetchData() {
    return restClient.get().uri("/api/data").retrieve().body(String.class); // I/O
}
```

If many requests enter this method at the same time, all carrier threads get pinned and throughput collapses.

### Fix (JDK 21-23): use ReentrantLock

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

`ReentrantLock` does not cause pinning; a virtual thread waiting for the lock can be unmounted from its carrier thread normally. On JDK 24 and later, there is no need to rewrite `synchronized` because of pinning.

### Detecting pinning

On JDK 21-23 you can add a JVM flag that prints a stack trace when pinning happens (not needed from JDK 24); every version can use the JFR event `jdk.VirtualThreadPinned`, which by default records pinning that lasts longer than 20 ms:

```bash
# JDK 21-23
-Djdk.tracePinnedThreads=full

# JDK 21 and later: record 60 seconds of JFR and list the pinning events
jcmd <pid> JFR.start name=pin duration=60s filename=/tmp/pin.jfr
jfr print --events jdk.VirtualThreadPinned /tmp/pin.jfr
```

---

## Trap 2: ThreadLocal as a cache

### The problem

In a platform thread pool, threads are reused, so a `ThreadLocal` that is not cleared lets the next request read the previous request's value. Virtual threads are never pooled: each task gets a new thread, and its `ThreadLocal` values are collected with it, so stale values do not happen on virtual threads.

The real problem is the count. A `ThreadLocal` is often used as a per-thread cache, for example for a `SimpleDateFormat`, which is expensive and not thread-safe: a pool of 200 threads builds 200 of them and reuses them; with one virtual thread per request, every request builds a new one and throws it away after one use, so the cache does nothing, and tens of thousands of live threads hold tens of thousands of copies. An `InheritableThreadLocal` is copied into every child thread, so its cost grows with the thread count too.

```java
// Not suited to virtual threads: a ThreadLocal used as a per-thread cache builds a new copy for every request
private static final ThreadLocal<SimpleDateFormat> FORMAT =
        ThreadLocal.withInitial(() -> new SimpleDateFormat("yyyy-MM-dd"));

// Use an immutable object that can be shared instead
private static final DateTimeFormatter FORMAT = DateTimeFormatter.ofPattern("yyyy-MM-dd");
```

Request-scoped data (such as a `UserContext`) can still live in a `ThreadLocal`; the same code may also run on a platform thread pool, so keep calling `remove()` in a `finally` block. New code can use `ScopedValue` below instead.

### ScopedValue (final in Java 25)

`ScopedValue` is the successor to `ThreadLocal`, designed for virtual threads:

```java
// ScopedValue is immutable and is cleared automatically when the scope ends
static final ScopedValue<UserContext> USER_CTX = ScopedValue.newInstance();

ScopedValue.where(USER_CTX, new UserContext("alice"))
    .run(() -> {
        // Readable within this scope
        UserContext ctx = USER_CTX.get();
        doWork(ctx);
    });
// Cleared automatically when the scope ends, no finally needed
```

Java 21 to 24 have it as a preview (it needs `--enable-preview`); Java 25 made it final (JEP 506).

---

## Trap 3: the bottleneck moves to the connection pool

With platform threads, Tomcat's 200 threads (the `server.tomcat.threads.max` default) were also a throttle: at most 200 requests reached the service layer at once. With one virtual thread per request, that throttle is gone, and the number of requests handled at once is limited only by the number of connections (`server.tomcat.max-connections`, 8192 by default).

All of those requests end up queuing in front of the HikariCP pool. The pool has only 10 connections by default, and a request that cannot get one fails after `connection-timeout` (30 seconds by default); the pressure that used to queue in Tomcat now queues in the pool, where thread counts no longer show it.

- For the database and downstream services, limit concurrency explicitly with a `Semaphore` or the pool size; do not assume virtual threads made the downstream faster too
- For how to size the pool and its timeouts, see [HikariCP Connection Pool Tuning](/en/post/database/hikaricp-tuning/)

---

## Example: Controller + Service with blocking I/O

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
        // Each request runs on its own virtual thread, so no carrier thread is occupied while waiting on the DB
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
        // Two I/O calls: the DB and an external HTTP call. Both can block in a virtual thread without wasting a carrier
        Order order = orderRepository.findById(id)
            .orElseThrow(() -> new EntityNotFoundException("Order not found: " + id));
        InventoryInfo inventory = inventoryClient.getStock(order.getProductId());
        return new OrderDto(order, inventory);
    }
}
```

With `spring.threads.virtual.enabled: true`, Tomcat runs each request on its own virtual thread; when `orderRepository.findById` blocks on JDBC, the carrier thread automatically serves other requests.

---

## When not to use virtual threads

| Case | Reason |
|------|------|
| CPU-bound tasks (FFT, image compression) | No I/O waits, so nothing can be "unmounted"; it only adds scheduling overhead |
| Third-party libraries that use `synchronized` heavily (JDK 21-23) | Prone to pinning; upgrading to JDK 24 solves it |
| Heavy use of native method calls | Blocking during the call still pins |
| Scenarios that need precise control over parallelism | The virtual-thread-per-task model has no bounded pool; use a Semaphore to limit concurrency |

---

## Monitoring

### jcmd thread dump

```bash
# JSON format: threads are grouped by container; list each container and its thread count
jcmd <pid> Thread.dump_to_file -format=json /tmp/threads.json
jq -r '.threadDump.threadContainers[] | "\(.threadCount)\t\(.container)"' /tmp/threads.json
```

### JVM metrics (Micrometer)

```yaml
management:
  metrics:
    enable:
      jvm: true
```

- `jvm.threads.live`: currently live platform threads (virtual threads are not counted here)
- Watch CPU utilization: with virtual threads, CPU utilization should be higher

---

## Platform threads vs virtual threads

| Aspect | Platform Thread | Virtual Thread |
|------|----------------|----------------|
| Creation cost | High (OS syscall, ~1ms) | Low (pure JVM, ~1μs) |
| Stack size | ~1MB (default) | Starts at ~KB, grows and shrinks dynamically |
| Maximum count | Thousands (OS limit) | Millions (memory limit) |
| Behavior on blocking I/O | Holds the OS thread | Unmounted automatically |
| Debugging tool support | Full | Fully supported since Java 21 |
| `synchronized` pinning | Not an issue | Needs attention on JDK 21-23; solved from 24 |
| Good fit for | CPU-bound | I/O-bound |

---

## Summary

- **Enabling takes one line of yaml**, with almost no change to existing synchronous code.
- **Watch for pinning on JDK 21-23**: audit the code for `synchronized` combined with I/O, and replace it with `ReentrantLock`; from JDK 24 only native/FFM calls pin.
- **The bottleneck moves to the connection pool**: Tomcat no longer throttles, so limit concurrency toward downstream systems with a `Semaphore` or the pool size.
- **Do not use a ThreadLocal as a per-thread cache**: clear request-scoped data after use, and use `ScopedValue` (final in Java 25) in new code.
- Keep CPU-bound tasks on `ForkJoinPool` or a dedicated platform thread pool; do not mix them.

## References

- [JEP 444: Virtual Threads](https://openjdk.org/jeps/444)
- [JEP 491: Synchronize Virtual Threads without Pinning](https://openjdk.org/jeps/491)
- [JEP 506: Scoped Values](https://openjdk.org/jeps/506)
- [Oracle Java SE 21 Core Libraries: Virtual Threads](https://docs.oracle.com/en/java/javase/21/core/virtual-threads.html) (Don't Cache Expensive Reusable Objects in Thread-Local Variables)
- [JDK-8369238: Allow virtual thread preemption on some common class initialization paths](https://bugs.openjdk.org/browse/JDK-8369238)
- [Spring Boot Reference: Virtual threads](https://docs.spring.io/spring-boot/reference/features/spring-application.html)
- [Spring Boot Reference: Task Execution and Scheduling](https://docs.spring.io/spring-boot/reference/features/task-execution-and-scheduling.html)
