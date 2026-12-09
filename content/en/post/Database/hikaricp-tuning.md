---
title: "HikariCP Connection Pool Tuning"
description: "How to size the HikariCP pool (maximum-pool-size) and derive its other core parameters, how max-lifetime relates to MySQL wait_timeout, and how to set up leak detection and Actuator monitoring, with sizing formulas, recommended values per workload, and fixes for common errors."
sourceHash: "e59897ae3934"
---

## Why you need a connection pool

Opening a MySQL connection involves:

1. The TCP three-way handshake
2. The MySQL authentication protocol (handshake and login packets)
3. SSL negotiation (if enabled)

Each connection takes about 5-30 ms. Under high concurrency, opening a new connection for every request makes that latency the bottleneck. A connection pool opens a fixed number of connections up front and reuses them, which removes this overhead.

Another angle: **the MySQL server limits the number of connections** (`max_connections`, default 151). A pool lets many application threads share a small number of database connections.

```diagram
title: What the pool solves, and how it fails
row: T Requests | DB MySQL
row: P Pool | X Slow API
step: A new connection per request
  Without a pool, every request opens a new MySQL connection: the TCP three-way handshake, MySQL authentication, and one more negotiation if SSL is on, about 5 to 30 ms each time. MySQL also limits the number of connections, 151 by default.
T => DB: New connection [danger]
note DB: max_connections 151
step: Build a batch, reuse it
  The pool opens a fixed number of connections up front (for example maximum-pool-size 10). Threads borrow one and return it when done. This saves the cost of opening connections and lets many threads share a small number of database connections.
T -> P: Borrow
P -> DB: 10 conns [ok]
step: A slow API call inside a transaction
  A @Transactional method calls an external API that may take 30 seconds. During that time there is no database work, yet the transaction holds the connection the whole time. readOnly = true makes no difference.
T -> X: Wait 30 s [danger]
note P: 1 connection held [danger]
step: The pool is exhausted
  When enough requests do this, all 10 connections are held and new requests have to queue. After waiting past connection-timeout (30,000 ms), they throw Connection is not available.
T => P: Queue for one [danger]
note P: All 10 borrowed [danger]
note T: Time out after 30 s [danger]
step: MySQL drops idle connections
  On cloud MySQL, wait_timeout is often set to 5 to 10 minutes, and MySQL closes connections that sit idle too long. If max-lifetime is not shorter than that, the pool still thinks the connection is valid, and whoever borrows it gets Communications link failure.
DB --> P: Drop idle conn [danger]
note P: Thinks it is alive [danger]
```

---

## Core HikariCP parameters

```yaml
spring:
  datasource:
    hikari:
      maximum-pool-size: 10       # Maximum number of connections in the pool
      minimum-idle: 5             # Minimum number of idle connections to keep
      connection-timeout: 30000   # Longest wait (ms) for a connection from the pool; throws an exception when exceeded
      idle-timeout: 600000        # Longest time (ms) an idle connection stays in the pool, 10 minutes
      max-lifetime: 1800000       # Longest time (ms) a connection stays in the pool, 30 minutes
      leak-detection-threshold: 60000  # Logs a warning if a borrowed connection is not returned within this time (ms)
      pool-name: HikariPool-Main
```

Spring Boot uses kebab-case settings. HikariCP's own property names (the `HikariConfig` setters, and the settings printed in DEBUG logs) are camelCase. They map as follows:

| Spring Boot (`spring.datasource.hikari.*`) | HikariCP property |
|---|---|
| `maximum-pool-size` | `maximumPoolSize` |
| `minimum-idle` | `minimumIdle` |
| `connection-timeout` | `connectionTimeout` |
| `idle-timeout` | `idleTimeout` |
| `max-lifetime` | `maxLifetime` |
| `leak-detection-threshold` | `leakDetectionThreshold` |
| `pool-name` | `poolName` |

---

## The maximumPoolSize formula

The formula the HikariCP docs recommend (based on PostgreSQL benchmarks, and it works for MySQL too):

```
maximumPoolSize = (core_count * 2) + effective_spindle_count
```

- `core_count`: the number of physical CPU cores
- `effective_spindle_count`: the number of spinning-disk heads (use 1 for an SSD)

**Example**: an 8-core CPU with an SSD gives `(8 * 2) + 1 = 17`. Lowering it to 10-15 after measuring is a common choice.

This formula estimates how many requests the database can process in parallel. To work out how many connections the application actually needs, use Little's Law (connections in use at once = transactions per second x the time each transaction holds a connection). The derivation is in the System Design series: [Latency, Throughput, and p99](/en/post/systemdesign/latency-throughput/).

### Why bigger is not better

- More connections mean more internal mutex contention in the DB server
- Too many connections can lower the DB's query throughput
- Benchmarks keep showing that a small pool (10-20) beats a large one (100+) on throughput

### Adjusting for specific workloads

| Workload | Suggested maximumPoolSize |
|------|---------------------|
| Web API (8 cores, SSD) | 10-17 |
| Batch jobs (highly concurrent workers) | Depends on the worker count, usually 20-50 |
| Reporting system (long-running queries) | 5-10 (avoid filling up the DB connections) |
| Microservices (multiple Pods) | A small pool per Pod; the total must not exceed DB max_connections x 0.8 |

---

## max-lifetime vs MySQL wait_timeout

This is the most common root cause of production incidents.

### The problem

MySQL closes a connection once it has been idle longer than `wait_timeout` (default 8 hours, but cloud MySQL/RDS often sets it to 5-10 minutes).

If HikariCP's `max-lifetime >= wait_timeout`, MySQL has already closed the connection, but HikariCP still thinks it is valid. When the next request borrows this "dead connection", it throws:

```
com.mysql.cj.jdbc.exceptions.CommunicationsException: Communications link failure
The last packet successfully received from the server was N milliseconds ago.
```

### The fix

```yaml
# MySQL wait_timeout (usually 300s = 5 minutes on cloud)
# max-lifetime must be smaller than wait_timeout, leaving some buffer
spring:
  datasource:
    hikari:
      max-lifetime: 240000  # 4 minutes, if wait_timeout is 5 minutes
```

**Check MySQL wait_timeout**:

```sql
SHOW VARIABLES LIKE 'wait_timeout';
-- Variable_name | Value
-- wait_timeout  | 28800  (seconds, = 8 hours, the default)
```

### Full protection settings

```yaml
spring:
  datasource:
    hikari:
      max-lifetime: 1800000         # 30 min (when DB wait_timeout is 1h or more)
      keepalive-time: 600000        # 10 min, sends a keepalive query periodically so the connection is not dropped
```

`keepalive-time` makes HikariCP periodically take an idle connection out of the pool, ping it, and put it back, so the database or a network device in between does not close it. The ping uses JDBC4's `Connection.isValid()`. For drivers that support JDBC4, such as MySQL Connector/J, **do not set** `connection-test-query`; the HikariCP docs strongly recommend setting it only for older drivers that do not support JDBC4.

---

## Leak detection

When `leak-detection-threshold` is set, HikariCP logs the full stack trace of where a connection was borrowed if it is not returned within that time:

```
WARN  c.z.h.p.ProxyLeakTask - Connection leak detection triggered for ...
	at com.example.service.ReportService.generateReport(ReportService.java:45)
	at ...
```

This shows you right away which line of code caused the problem.

### Common causes of leaks

```java
// Leak example: calling a slow external API inside @Transactional
@Transactional
public ReportDto generateReport(Long userId) {
    User user = userRepository.findById(userId).orElseThrow();
    // The DB connection is still held by the transaction here
    ExternalData data = slowExternalApiClient.fetch(userId); // may take 30 seconds
    // The DB connection is held the whole time without doing any DB work
    return buildReport(user, data);
}
```

**The fix**: move the external API call outside the `@Transactional` scope.

```java
// Correct: call the external API first, then use TransactionTemplate for a transaction that covers only the DB work
public ReportDto generateReport(Long userId) {
    ExternalData data = slowExternalApiClient.fetch(userId); // not inside a transaction
    return transactionTemplate.execute(status -> {
        User user = userRepository.findById(userId).orElseThrow();
        return buildReport(user, data);
    });
}
```

Do not write the DB part as an `@Transactional` method in the same class and call it from `generateReport`: by default `@Transactional` works through a proxy, a call inside the same object does not go through the proxy, and no transaction is opened at all. If you want the annotation, put that part in a public method on another bean.

---

## Monitoring: Spring Actuator + Micrometer

```yaml
management:
  endpoints:
    web:
      exposure:
        include: health, metrics, prometheus
  metrics:
    tags:
      application: ${spring.application.name}
```

Key metrics:

| Metric | Meaning | Alert threshold |
|--------|------|--------|
| `hikaricp.connections.active` | Connections currently in use | Close to maximumPoolSize |
| `hikaricp.connections.pending` | Threads waiting for a connection | > 0 (the pool is full) |
| `hikaricp.connections.idle` | Idle connections | Too many means the pool is too large |
| `hikaricp.connections.timeout.total` | Number of wait timeouts | > 0, investigate immediately |
| `hikaricp.connections.acquire` | Average time to get a connection from the pool | > 10ms, worth a look |

```bash
# Check the current number of active connections
curl -s http://localhost:8080/actuator/metrics/hikaricp.connections.active | jq '.measurements[0].value'

# Check the threads that are pending (waiting)
curl -s http://localhost:8080/actuator/metrics/hikaricp.connections.pending | jq '.measurements[0].value'
```

### Prometheus + Grafana alert rule

```yaml
# alert.yml
- alert: HikariConnectionPoolExhausted
  expr: hikaricp_connections_pending{application="my-service"} > 0
  for: 30s
  labels:
    severity: warning
  annotations:
    summary: "HikariCP connection pool is full"
```

---

## Recommended values by workload

| Workload | maxPoolSize | minIdle | connTimeout | maxLifetime |
|------|-------------|---------|-------------|-------------|
| Spring MVC web (8 cores) | 10 | 5 | 30s | 30min |
| Batch jobs (highly concurrent) | 30 | 10 | 60s | 30min |
| Reporting system (long queries) | 5 | 2 | 60s | 30min |
| Cloud MySQL (wait_timeout=5min) | 10 | 5 | 30s | **4min** |

---

## Common errors

### `Connection is not available, request timed out after 30000ms`

- **Cause**: the pool is full and every connection is in use.
- **Diagnosis**: check whether `hikaricp.connections.active` has reached `maximumPoolSize`; enable `leak-detection-threshold` to find who is not returning connections.
- **Fix**: raise `maximumPoolSize` (first confirm the DB can take it), or find the long-running transactions.
- **Related**: when a connection cannot be obtained, the upstream timeouts and retries decide whether the incident spreads. See the System Design series: [Timeout, Retry, Backoff, and Jitter](/en/post/systemdesign/timeout-retry-backoff/).

### `Communications link failure`

- **Cause**: MySQL closed an idle connection, and HikariCP still tried to use it.
- **Fix**: lower `max-lifetime` (below MySQL `wait_timeout`), or set `keepalive-time`.

### `@Transactional(readOnly = true)` still holds a connection

`readOnly = true` is only a hint to the JDBC driver. It does not skip the step of getting a connection. Calling a slow external API inside a `@Transactional` method still holds a DB connection for a long time.

## References

- HikariCP README, Configuration (`keepaliveTime` pings idle connections with JDBC4 `isValid()` or `connectionTestQuery`; for drivers that support JDBC4, setting `connectionTestQuery` is strongly discouraged): <https://github.com/brettwooldridge/HikariCP>
- HikariCP Wiki, About Pool Sizing: <https://github.com/brettwooldridge/HikariCP/wiki/About-Pool-Sizing>
