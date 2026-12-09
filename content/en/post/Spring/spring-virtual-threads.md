---
title: "Spring Boot 3 + Virtual Threads in Practice"
description: "How Project Loom virtual threads work, how to enable them in Spring Boot 3.2 and later, the pinning problem and the ThreadLocal trap with the ReentrantLock and ScopedValue fixes, and how to monitor virtual threads with jcmd and Micrometer."
sourceHash: "3bc9275046e0"
---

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

Spring Boot automatically switches `TomcatProtocolHandler` to use a `VirtualThreadExecutor`, so Tomcat gives each request its own virtual thread.

### Option 2: configure an Executor manually

```java
@Configuration
public class ThreadConfig {

    @Bean(name = "virtualThreadExecutor")
    public Executor virtualThreadExecutor() {
        return Executors.newVirtualThreadPerTaskExecutor();
    }
}
```

### Verifying it works

After startup, check with `jcmd`:

```bash
jcmd <pid> Thread.dump_to_file -format=json /tmp/threads.json
# A thread with virtual=true is a virtual thread
```

Or look in the log: Spring Boot prints `tomcat-handler-x` with a virtual thread marker.

---

## Performance characteristics

| Scenario | Virtual thread effect |
|------|-------------------|
| JDBC queries (blocking) | Throughput improves a lot, because the carrier thread is not idle during I/O waits |
| HTTP client (`RestClient`) | Same as above |
| CPU-bound work (matrix math, image processing) | **No gain, even a regression**, because the carrier thread is already busy, so there is no chance to "unmount" |
| Sleep / pure waiting | Can run in huge numbers in parallel, with far less memory than platform threads |

**Rule of thumb**: virtual threads solve the problem of "wasting an OS thread while a thread waits on I/O"; they do not speed up CPU computation.

---

## Trap 1: the pinning problem

### What pinning is

In the following two cases, a virtual thread **pins** its carrier thread, so the carrier thread cannot serve other virtual threads:

1. **Blocking inside a `synchronized` block / method**
2. **Calling a native method**

```java
// Dangerous: synchronized + blocking I/O = pinning
public synchronized String fetchData() {
    return restClient.get().uri("/api/data").retrieve().body(String.class); // I/O
}
```

If many requests enter this method at the same time, all carrier threads get pinned and throughput collapses.

### Fix: use ReentrantLock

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

`ReentrantLock` does not cause pinning; a virtual thread waiting for the lock can be unmounted from its carrier thread normally.

### Detecting pinning

Add a JVM flag to print a warning when pinning happens:

```bash
-Djdk.tracePinnedThreads=full
```

---

## Trap 2: ThreadLocal leaks

### The problem

In a traditional platform thread pool, if a `ThreadLocal` value is not cleared before the thread goes back to the pool, the next request may read the stale value. Virtual threads are lighter, but each one still has its own `ThreadLocal` map, so creating virtual threads without limit and storing large objects in them causes the same memory problems.

```java
// Bad: every virtual thread puts a UserContext into the ThreadLocal
ThreadLocal<UserContext> USER_CTX = new ThreadLocal<>();

// Correct: always clear it after use
USER_CTX.set(ctx);
try {
    doWork();
} finally {
    USER_CTX.remove(); // Required
}
```

### Java 21 preview: ScopedValue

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

Java 21 has it as a preview, and Java 23 has finalized it.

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
| Third-party libraries that use `synchronized` heavily | Prone to pinning; wait for the library to upgrade |
| Heavy use of native method calls | Same as above |
| Scenarios that need precise control over parallelism | The virtual-thread-per-task model has no bounded pool; use a Semaphore to limit concurrency |

---

## Monitoring

### jcmd thread dump

```bash
# Take a thread dump in JSON format, including virtual thread information
jcmd <pid> Thread.dump_to_file -format=json /tmp/threads.json

# Count virtual threads
cat /tmp/threads.json | jq '[.threadDump.threads[] | select(.virtual == true)] | length'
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
| `synchronized` pinning | Not an issue | Needs attention |
| Good fit for | CPU-bound | I/O-bound |

---

## Summary

- **Enabling takes one line of yaml**, with almost no change to existing synchronous code.
- **Pinning is the biggest risk**: audit the code for `synchronized` combined with I/O, and replace it with `ReentrantLock`.
- **Clear your ThreadLocals**, or migrate to `ScopedValue` (Java 21+).
- Keep CPU-bound tasks on `ForkJoinPool` or a dedicated platform thread pool; do not mix them.
