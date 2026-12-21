---
title: "Distributed ID Generation: The Snowflake Algorithm and Implementation"
description: "How a Twitter Snowflake distributed ID is laid out and generated, with basic, lock-free, and enterprise Java implementations, Spring Boot, JPA, and Micrometer integration, clock rollback handling, alternatives such as Leaf and UidGenerator, and where it fits."
sourceHash: "ab6a570fc953"
---

> For concepts and how to choose (UUIDv7, Snowflake, or the segment mode), see [Part 4-4 Distributed IDs](/en/post/systemdesign/distributed-id/) in the System Design series; this post covers the implementation details of Snowflake.

## Overview

Generating globally unique IDs is a key challenge in distributed systems. Unlike a monolith, which can rely on the database's auto-increment primary key, a distributed system has to balance concurrency across many nodes, high availability, performance, and ordering. Twitter's open-source Snowflake algorithm offers an elegant solution to this problem.

## Core challenges of distributed IDs

### Limits of traditional approaches

#### The UUID approach
```java
/**
 * Traditional UUID generator
 * Pros: generated locally, no network dependency, high performance
 * Cons: unordered, large storage footprint, a poor primary key
 */
public class UUIDGenerator {
    
    public static String generateUUID() {
        return UUID.randomUUID().toString();
        // Example: 550e8400-e29b-41d4-a716-446655440000
    }
    
    public static String generateCompactUUID() {
        return UUID.randomUUID().toString().replace("-", "");
        // Example: 550e8400e29b41d4a716446655440000
    }
}
```

#### The database auto-increment approach
```java
/**
 * Database auto-increment ID approach
 * Pros: monotonically increasing, simple to implement
 * Cons: single point of failure, performance bottleneck, hard to scale horizontally
 */
@Entity
@Table(name = "id_generator")
public class DatabaseIdGenerator {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @Column(name = "stub", unique = true)
    private String stub = "a";
    
    // getter/setter
}

@Repository
public interface IdGeneratorRepository extends JpaRepository<DatabaseIdGenerator, Long> {
    
    @Modifying
    @Query("DELETE FROM DatabaseIdGenerator")
    void clearAll();
}
```

### Design goals for distributed IDs

1. **Global uniqueness**: IDs are unique across the whole distributed environment
2. **High availability**: IDs can still be generated when parts of the system fail
3. **High performance**: fast generation under high concurrency
4. **Increasing order**: generated IDs follow time order
5. **Scalability**: scales out horizontally, and the number of nodes can change dynamically

## The Snowflake algorithm in depth

### Core idea

The Snowflake algorithm builds each ID from a 64-bit long integer, laid out as follows:

```
+----------+-------+----------+----------+
| 1bit     | 41bit | 10bit    | 12bit    |
| Sign     | Time  | Machine  | Sequence |
+----------+-------+----------+----------+
```

### The bit layout in detail

#### 1. Sign bit (1 bit)
- Always 0, so the generated ID is positive
- Avoids being treated as a negative number in some systems

#### 2. Timestamp (41 bit)
```java
/**
 * Timestamp calculation
 * 41 bits can represent 2^41 - 1 = 2,199,023,255,551 milliseconds
 * That is about 69.7 years
 */
public class TimestampCalculator {
    
    // Epoch (2015-01-01)
    private static final long EPOCH = 1420041600000L;
    
    public static long calculateTimestamp() {
        return System.currentTimeMillis() - EPOCH;
    }
    
    public static long getMaxTimestamp() {
        return (1L << 41) - 1;
    }
    
    public static double getMaxYears() {
        long maxMillis = getMaxTimestamp();
        return maxMillis / (1000.0 * 60 * 60 * 24 * 365);
    }
}
```

#### 3. Machine ID (10 bit)
```java
/**
 * Machine ID management
 * 10 bits support 2^10 = 1024 nodes
 * Usually split into a 5-bit datacenter ID + a 5-bit worker ID
 */
public class MachineIdManager {
    
    private static final long DATACENTER_ID_BITS = 5L;
    private static final long WORKER_ID_BITS = 5L;
    
    public static final long MAX_DATACENTER_ID = (1L << DATACENTER_ID_BITS) - 1;
    public static final long MAX_WORKER_ID = (1L << WORKER_ID_BITS) - 1;
    
    public static void validateDatacenterId(long datacenterId) {
        if (datacenterId > MAX_DATACENTER_ID || datacenterId < 0) {
            throw new IllegalArgumentException(
                String.format("Datacenter ID must be between 0 and %d", MAX_DATACENTER_ID)
            );
        }
    }
    
    public static void validateWorkerId(long workerId) {
        if (workerId > MAX_WORKER_ID || workerId < 0) {
            throw new IllegalArgumentException(
                String.format("Worker ID must be between 0 and %d", MAX_WORKER_ID)
            );
        }
    }
}
```

#### 4. Sequence (12 bit)
```java
/**
 * Sequence management
 * 12 bits can produce 2^12 = 4096 distinct IDs within the same millisecond
 */
public class SequenceManager {
    
    private static final long SEQUENCE_BITS = 12L;
    public static final long MAX_SEQUENCE = (1L << SEQUENCE_BITS) - 1;
    
    private long sequence = 0L;
    private long lastTimestamp = -1L;
    
    public synchronized long nextSequence(long timestamp) {
        if (timestamp == lastTimestamp) {
            sequence = (sequence + 1) & MAX_SEQUENCE;
            if (sequence == 0) {
                // Sequence overflow, wait for the next millisecond
                timestamp = waitForNextMillis(lastTimestamp);
            }
        } else {
            sequence = 0L;
        }
        
        lastTimestamp = timestamp;
        return sequence;
    }
    
    private long waitForNextMillis(long lastTimestamp) {
        long timestamp = System.currentTimeMillis();
        while (timestamp <= lastTimestamp) {
            timestamp = System.currentTimeMillis();
        }
        return timestamp;
    }
}
```

## Core implementation

### Basic version

```java
/**
 * Basic Snowflake implementation
 * Provides basic distributed ID generation
 */
public class BasicSnowflakeIdGenerator {
    
    // Epoch (2015-01-01)
    private final long epoch = 1420041600000L;
    
    // Bits per part
    private final long workerIdBits = 5L;
    private final long datacenterIdBits = 5L;
    private final long sequenceBits = 12L;
    
    // Maximum values
    private final long maxWorkerId = ~(-1L << workerIdBits);
    private final long maxDatacenterId = ~(-1L << datacenterIdBits);
    private final long sequenceMask = ~(-1L << sequenceBits);
    
    // Shift amounts
    private final long workerIdShift = sequenceBits;
    private final long datacenterIdShift = sequenceBits + workerIdBits;
    private final long timestampLeftShift = sequenceBits + workerIdBits + datacenterIdBits;
    
    // Configuration
    private final long workerId;
    private final long datacenterId;
    
    // State
    private long sequence = 0L;
    private long lastTimestamp = -1L;
    
    public BasicSnowflakeIdGenerator(long workerId, long datacenterId) {
        if (workerId > maxWorkerId || workerId < 0) {
            throw new IllegalArgumentException(
                String.format("Worker ID can't be greater than %d or less than 0", maxWorkerId)
            );
        }
        if (datacenterId > maxDatacenterId || datacenterId < 0) {
            throw new IllegalArgumentException(
                String.format("Datacenter ID can't be greater than %d or less than 0", maxDatacenterId)
            );
        }
        this.workerId = workerId;
        this.datacenterId = datacenterId;
    }
    
    /**
     * Generates the next ID (thread-safe)
     */
    public synchronized long nextId() {
        long timestamp = timeGen();
        
        // Clock rollback detection
        if (timestamp < lastTimestamp) {
            throw new RuntimeException(
                String.format("Clock moved backwards. Refusing to generate id for %d milliseconds", 
                    lastTimestamp - timestamp)
            );
        }
        
        // Sequence handling within the same millisecond
        if (lastTimestamp == timestamp) {
            sequence = (sequence + 1) & sequenceMask;
            if (sequence == 0) {
                // Sequence overflow, wait for the next millisecond
                timestamp = tilNextMillis(lastTimestamp);
            }
        } else {
            // Different millisecond, reset the sequence
            sequence = 0L;
        }
        
        lastTimestamp = timestamp;
        
        // Assemble the 64-bit ID
        return ((timestamp - epoch) << timestampLeftShift)
                | (datacenterId << datacenterIdShift)
                | (workerId << workerIdShift)
                | sequence;
    }
    
    /**
     * Waits for the next millisecond
     */
    protected long tilNextMillis(long lastTimestamp) {
        long timestamp = timeGen();
        while (timestamp <= lastTimestamp) {
            timestamp = timeGen();
        }
        return timestamp;
    }
    
    /**
     * Gets the current timestamp
     */
    protected long timeGen() {
        return System.currentTimeMillis();
    }
    
    /**
     * Parses a Snowflake ID
     */
    public SnowflakeIdInfo parseId(long id) {
        long timestamp = ((id >> timestampLeftShift) & ((1L << 41) - 1)) + epoch;
        long datacenterId = (id >> datacenterIdShift) & ((1L << datacenterIdBits) - 1);
        long workerId = (id >> workerIdShift) & ((1L << workerIdBits) - 1);
        long sequence = id & sequenceMask;
        
        return new SnowflakeIdInfo(timestamp, datacenterId, workerId, sequence);
    }
    
    /**
     * Carrier for Snowflake ID information
     */
    public static class SnowflakeIdInfo {
        private final long timestamp;
        private final long datacenterId;
        private final long workerId;
        private final long sequence;
        
        public SnowflakeIdInfo(long timestamp, long datacenterId, long workerId, long sequence) {
            this.timestamp = timestamp;
            this.datacenterId = datacenterId;
            this.workerId = workerId;
            this.sequence = sequence;
        }
        
        // Getter methods
        public long getTimestamp() { return timestamp; }
        public long getDatacenterId() { return datacenterId; }
        public long getWorkerId() { return workerId; }
        public long getSequence() { return sequence; }
        
        @Override
        public String toString() {
            return String.format(
                "SnowflakeIdInfo{timestamp=%d (%s), datacenterId=%d, workerId=%d, sequence=%d}",
                timestamp, new Date(timestamp), datacenterId, workerId, sequence
            );
        }
    }
}
```

### High-performance version

```java
/**
 * High-performance Snowflake implementation
 * Lock-free design for better concurrent performance
 */
public class HighPerformanceSnowflakeIdGenerator {
    
    private final long epoch = 1420041600000L;
    private final long workerIdBits = 5L;
    private final long datacenterIdBits = 5L;
    private final long sequenceBits = 12L;
    
    private final long maxWorkerId = ~(-1L << workerIdBits);
    private final long maxDatacenterId = ~(-1L << datacenterIdBits);
    private final long sequenceMask = ~(-1L << sequenceBits);
    
    private final long workerIdShift = sequenceBits;
    private final long datacenterIdShift = sequenceBits + workerIdBits;
    private final long timestampLeftShift = sequenceBits + workerIdBits + datacenterIdBits;
    
    private final long workerId;
    private final long datacenterId;
    
    // AtomicLong makes it lock-free
    private final AtomicLong sequenceAndTimestamp = new AtomicLong(0L);
    
    public HighPerformanceSnowflakeIdGenerator(long workerId, long datacenterId) {
        if (workerId > maxWorkerId || workerId < 0) {
            throw new IllegalArgumentException("Invalid worker ID");
        }
        if (datacenterId > maxDatacenterId || datacenterId < 0) {
            throw new IllegalArgumentException("Invalid datacenter ID");
        }
        this.workerId = workerId;
        this.datacenterId = datacenterId;
    }
    
    public long nextId() {
        while (true) {
            long current = sequenceAndTimestamp.get();
            long currentTimestamp = current >>> 12;
            long currentSequence = current & sequenceMask;
            
            long newTimestamp = System.currentTimeMillis();
            
            if (newTimestamp < currentTimestamp) {
                throw new RuntimeException("Clock moved backwards");
            }
            
            long newSequence;
            if (newTimestamp == currentTimestamp) {
                newSequence = (currentSequence + 1) & sequenceMask;
                if (newSequence == 0) {
                    // Wait for the next millisecond
                    newTimestamp = waitForNextMillis(currentTimestamp);
                }
            } else {
                newSequence = 0L;
            }
            
            long newValue = (newTimestamp << 12) | newSequence;
            
            if (sequenceAndTimestamp.compareAndSet(current, newValue)) {
                return ((newTimestamp - epoch) << timestampLeftShift)
                        | (datacenterId << datacenterIdShift)
                        | (workerId << workerIdShift)
                        | newSequence;
            }
        }
    }
    
    private long waitForNextMillis(long lastTimestamp) {
        long timestamp = System.currentTimeMillis();
        while (timestamp <= lastTimestamp) {
            timestamp = System.currentTimeMillis();
        }
        return timestamp;
    }
}
```

### Enterprise version

```java
/**
 * Enterprise Snowflake implementation
 * Includes enterprise features such as monitoring, configuration, and fault tolerance
 */
@Component
@Slf4j
public class EnterpriseSnowflakeIdGenerator implements IdGenerator {
    
    private final SnowflakeConfig config;
    private final SnowflakeMetrics metrics;
    private final ClockService clockService;
    
    private final long epoch;
    private final long workerId;
    private final long datacenterId;
    
    // Shift and mask constants
    private final long sequenceMask = 0xFFF; // 12 bits
    private final long workerIdShift = 12L;
    private final long datacenterIdShift = 17L;
    private final long timestampLeftShift = 22L;
    
    // State management
    private final AtomicLong lastTimestampAndSequence = new AtomicLong(0);
    private final Object lock = new Object();
    
    public EnterpriseSnowflakeIdGenerator(
            SnowflakeConfig config, 
            SnowflakeMetrics metrics,
            ClockService clockService) {
        this.config = config;
        this.metrics = metrics;
        this.clockService = clockService;
        this.epoch = config.getEpoch();
        this.workerId = config.getWorkerId();
        this.datacenterId = config.getDatacenterId();
        
        validateConfiguration();
        log.info("Snowflake ID Generator initialized: workerId={}, datacenterId={}", 
                workerId, datacenterId);
    }
    
    @Override
    public long generateId() {
        return generateId(GenerationContext.DEFAULT);
    }
    
    public long generateId(GenerationContext context) {
        long startTime = System.nanoTime();
        
        try {
            long id = doGenerateId();
            metrics.recordGeneration(System.nanoTime() - startTime, true);
            
            if (context.isLoggingEnabled()) {
                log.debug("Generated ID: {} for context: {}", id, context);
            }
            
            return id;
        } catch (Exception e) {
            metrics.recordGeneration(System.nanoTime() - startTime, false);
            log.error("Failed to generate ID", e);
            throw e;
        }
    }
    
    private long doGenerateId() {
        while (true) {
            long currentValue = lastTimestampAndSequence.get();
            long lastTimestamp = currentValue >>> 12;
            long lastSequence = currentValue & sequenceMask;
            
            long currentTimestamp = getCurrentTimestamp();
            
            // Clock rollback handling
            if (currentTimestamp < lastTimestamp) {
                handleClockBackwards(lastTimestamp, currentTimestamp);
                continue;
            }
            
            long sequence;
            if (currentTimestamp == lastTimestamp) {
                sequence = (lastSequence + 1) & sequenceMask;
                if (sequence == 0) {
                    // Sequence exhausted, wait for the next millisecond
                    currentTimestamp = waitForNextMillis(lastTimestamp);
                    metrics.recordSequenceOverflow();
                }
            } else {
                sequence = 0L;
            }
            
            long newValue = (currentTimestamp << 12) | sequence;
            
            if (lastTimestampAndSequence.compareAndSet(currentValue, newValue)) {
                return buildId(currentTimestamp, sequence);
            }
        }
    }
    
    private long buildId(long timestamp, long sequence) {
        return ((timestamp - epoch) << timestampLeftShift)
                | (datacenterId << datacenterIdShift)
                | (workerId << workerIdShift)
                | sequence;
    }
    
    private long getCurrentTimestamp() {
        return clockService.currentTimeMillis();
    }
    
    private void handleClockBackwards(long lastTimestamp, long currentTimestamp) {
        long timeDiff = lastTimestamp - currentTimestamp;
        metrics.recordClockBackwards(timeDiff);
        
        if (timeDiff <= config.getMaxClockBackwardsMs()) {
            log.warn("Clock moved backwards by {} ms, waiting...", timeDiff);
            try {
                Thread.sleep(timeDiff + 1);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new RuntimeException("Interrupted while waiting for clock", e);
            }
        } else {
            throw new ClockBackwardsException(
                String.format("Clock moved backwards by %d ms, exceeds max allowed %d ms",
                    timeDiff, config.getMaxClockBackwardsMs())
            );
        }
    }
    
    private long waitForNextMillis(long lastTimestamp) {
        long timestamp = getCurrentTimestamp();
        while (timestamp <= lastTimestamp) {
            timestamp = getCurrentTimestamp();
        }
        return timestamp;
    }
    
    private void validateConfiguration() {
        if (workerId > 31 || workerId < 0) {
            throw new IllegalArgumentException("Worker ID must be between 0 and 31");
        }
        if (datacenterId > 31 || datacenterId < 0) {
            throw new IllegalArgumentException("Datacenter ID must be between 0 and 31");
        }
    }
    
    /**
     * ID parsing
     */
    public IdComponents parseId(long id) {
        long timestamp = ((id >> timestampLeftShift) & 0x1FFFFFFFFFFL) + epoch;
        long datacenterId = (id >> datacenterIdShift) & 0x1F;
        long workerId = (id >> workerIdShift) & 0x1F;
        long sequence = id & sequenceMask;
        
        return new IdComponents(timestamp, datacenterId, workerId, sequence);
    }
    
    /**
     * Health check
     */
    public HealthStatus getHealthStatus() {
        try {
            long testId = generateId(GenerationContext.HEALTH_CHECK);
            return HealthStatus.healthy()
                    .withDetail("lastGeneratedId", testId)
                    .withDetail("workerId", workerId)
                    .withDetail("datacenterId", datacenterId)
                    .build();
        } catch (Exception e) {
            return HealthStatus.unhealthy()
                    .withException(e)
                    .build();
        }
    }
    
    // Inner classes and interface definitions
    public static class GenerationContext {
        public static final GenerationContext DEFAULT = new GenerationContext(false);
        public static final GenerationContext HEALTH_CHECK = new GenerationContext(true);
        
        private final boolean loggingEnabled;
        
        public GenerationContext(boolean loggingEnabled) {
            this.loggingEnabled = loggingEnabled;
        }
        
        public boolean isLoggingEnabled() { return loggingEnabled; }
    }
    
    public static class IdComponents {
        private final long timestamp;
        private final long datacenterId;
        private final long workerId;
        private final long sequence;
        
        public IdComponents(long timestamp, long datacenterId, long workerId, long sequence) {
            this.timestamp = timestamp;
            this.datacenterId = datacenterId;
            this.workerId = workerId;
            this.sequence = sequence;
        }
        
        // Getters omitted
    }
    
    public static class ClockBackwardsException extends RuntimeException {
        public ClockBackwardsException(String message) {
            super(message);
        }
    }
}

/**
 * Clock service interface
 */
public interface ClockService {
    long currentTimeMillis();
}

@Component
public class SystemClockService implements ClockService {
    @Override
    public long currentTimeMillis() {
        return System.currentTimeMillis();
    }
}

/**
 * Testable clock service
 */
@Component
@Profile("test")
public class TestableClockService implements ClockService {
    private final AtomicLong currentTime = new AtomicLong(System.currentTimeMillis());
    
    @Override
    public long currentTimeMillis() {
        return currentTime.get();
    }
    
    public void setCurrentTime(long time) {
        currentTime.set(time);
    }
    
    public void advanceTime(long millis) {
        currentTime.addAndGet(millis);
    }
}
```

## Spring Boot integration

### Auto-configuration

```java
/**
 * Snowflake configuration properties
 */
@ConfigurationProperties(prefix = "snowflake")
@Data
public class SnowflakeProperties {
    
    /**
     * Whether to enable the Snowflake ID generator
     */
    private boolean enabled = true;
    
    /**
     * Worker ID (0-31)
     */
    private long workerId = 0;
    
    /**
     * Datacenter ID (0-31)
     */
    private long datacenterId = 0;
    
    /**
     * Epoch (milliseconds)
     */
    private long epoch = 1420041600000L; // 2015-01-01
    
    /**
     * Maximum allowed clock rollback (milliseconds)
     */
    private long maxClockBackwardsMs = 5;
    
    /**
     * Whether to enable metrics
     */
    private boolean metricsEnabled = true;
    
    /**
     * Worker ID auto-discovery configuration
     */
    private WorkerIdDiscovery workerIdDiscovery = new WorkerIdDiscovery();
    
    @Data
    public static class WorkerIdDiscovery {
        /**
         * Whether to enable auto-discovery
         */
        private boolean enabled = false;
        
        /**
         * Discovery strategy: ip, zookeeper, redis, database
         */
        private String strategy = "ip";
        
        /**
         * ZooKeeper configuration
         */
        private String zookeeperConnect;
        
        /**
         * Redis configuration
         */
        private String redisConnect;
        
        /**
         * Database configuration
         */
        private String databaseUrl;
    }
}

/**
 * Snowflake auto-configuration class
 */
@Configuration
@EnableConfigurationProperties(SnowflakeProperties.class)
@ConditionalOnProperty(prefix = "snowflake", name = "enabled", havingValue = "true", matchIfMissing = true)
@Slf4j
public class SnowflakeAutoConfiguration {
    
    @Bean
    @ConditionalOnMissingBean
    public ClockService clockService() {
        return new SystemClockService();
    }
    
    @Bean
    @ConditionalOnMissingBean
    public SnowflakeMetrics snowflakeMetrics(MeterRegistry meterRegistry) {
        return new MicrometerSnowflakeMetrics(meterRegistry);
    }
    
    @Bean
    @ConditionalOnMissingBean
    public WorkerIdProvider workerIdProvider(SnowflakeProperties properties) {
        if (properties.getWorkerIdDiscovery().isEnabled()) {
            return createDiscoveryBasedProvider(properties.getWorkerIdDiscovery());
        } else {
            return new StaticWorkerIdProvider(
                properties.getWorkerId(), 
                properties.getDatacenterId()
            );
        }
    }
    
    @Bean
    @ConditionalOnMissingBean
    public SnowflakeConfig snowflakeConfig(
            SnowflakeProperties properties,
            WorkerIdProvider workerIdProvider) {
        
        WorkerIdInfo workerIdInfo = workerIdProvider.getWorkerIdInfo();
        
        return SnowflakeConfig.builder()
                .workerId(workerIdInfo.getWorkerId())
                .datacenterId(workerIdInfo.getDatacenterId())
                .epoch(properties.getEpoch())
                .maxClockBackwardsMs(properties.getMaxClockBackwardsMs())
                .build();
    }
    
    @Bean
    @Primary
    public IdGenerator snowflakeIdGenerator(
            SnowflakeConfig config,
            SnowflakeMetrics metrics,
            ClockService clockService) {
        
        log.info("Initializing Snowflake ID Generator with workerId={}, datacenterId={}", 
                config.getWorkerId(), config.getDatacenterId());
        
        return new EnterpriseSnowflakeIdGenerator(config, metrics, clockService);
    }
    
    @Bean
    @ConditionalOnProperty(prefix = "snowflake", name = "metrics-enabled", havingValue = "true")
    public SnowflakeHealthIndicator snowflakeHealthIndicator(IdGenerator idGenerator) {
        return new SnowflakeHealthIndicator((EnterpriseSnowflakeIdGenerator) idGenerator);
    }
    
    private WorkerIdProvider createDiscoveryBasedProvider(SnowflakeProperties.WorkerIdDiscovery discovery) {
        switch (discovery.getStrategy().toLowerCase()) {
            case "ip":
                return new IpBasedWorkerIdProvider();
            case "zookeeper":
                return new ZookeeperWorkerIdProvider(discovery.getZookeeperConnect());
            case "redis":
                return new RedisWorkerIdProvider(discovery.getRedisConnect());
            case "database":
                return new DatabaseWorkerIdProvider(discovery.getDatabaseUrl());
            default:
                throw new IllegalArgumentException("Unknown worker ID discovery strategy: " + discovery.getStrategy());
        }
    }
}

/**
 * Snowflake configuration
 */
@Data
@Builder
public class SnowflakeConfig {
    private final long workerId;
    private final long datacenterId;
    private final long epoch;
    private final long maxClockBackwardsMs;
}

/**
 * Worker ID provider interface
 */
public interface WorkerIdProvider {
    WorkerIdInfo getWorkerIdInfo();
}

@Data
@AllArgsConstructor
public class WorkerIdInfo {
    private final long workerId;
    private final long datacenterId;
}

/**
 * Static worker ID provider
 */
public class StaticWorkerIdProvider implements WorkerIdProvider {
    private final WorkerIdInfo workerIdInfo;
    
    public StaticWorkerIdProvider(long workerId, long datacenterId) {
        this.workerIdInfo = new WorkerIdInfo(workerId, datacenterId);
    }
    
    @Override
    public WorkerIdInfo getWorkerIdInfo() {
        return workerIdInfo;
    }
}

/**
 * Worker ID provider based on the IP address
 */
public class IpBasedWorkerIdProvider implements WorkerIdProvider {
    
    @Override
    public WorkerIdInfo getWorkerIdInfo() {
        try {
            String hostAddress = InetAddress.getLocalHost().getHostAddress();
            long workerId = Math.abs(hostAddress.hashCode()) % 32;
            long datacenterId = Math.abs(hostAddress.hashCode() / 32) % 32;
            
            return new WorkerIdInfo(workerId, datacenterId);
        } catch (UnknownHostException e) {
            throw new RuntimeException("Failed to get local host address", e);
        }
    }
}
```

### REST API integration

```java
/**
 * REST controller for ID generation
 */
@RestController
@RequestMapping("/api/v1/ids")
@Slf4j
public class IdGenerationController {
    
    private final IdGenerator idGenerator;
    private final SnowflakeMetrics metrics;
    
    public IdGenerationController(IdGenerator idGenerator, SnowflakeMetrics metrics) {
        this.idGenerator = idGenerator;
        this.metrics = metrics;
    }
    
    /**
     * Generates a single ID
     */
    @GetMapping("/generate")
    public ResponseEntity<IdResponse> generateId() {
        long id = idGenerator.generateId();
        return ResponseEntity.ok(new IdResponse(id));
    }
    
    /**
     * Generates IDs in batch
     */
    @PostMapping("/generate/batch")
    public ResponseEntity<BatchIdResponse> generateBatch(@RequestBody BatchIdRequest request) {
        int count = Math.min(request.getCount(), 1000); // Cap the batch size
        List<Long> ids = new ArrayList<>();
        
        for (int i = 0; i < count; i++) {
            ids.add(idGenerator.generateId());
        }
        
        return ResponseEntity.ok(new BatchIdResponse(ids));
    }
    
    /**
     * Parses an ID
     */
    @GetMapping("/parse/{id}")
    public ResponseEntity<IdParseResponse> parseId(@PathVariable long id) {
        if (idGenerator instanceof EnterpriseSnowflakeIdGenerator) {
            EnterpriseSnowflakeIdGenerator snowflakeGenerator = 
                (EnterpriseSnowflakeIdGenerator) idGenerator;
            
            EnterpriseSnowflakeIdGenerator.IdComponents components = 
                snowflakeGenerator.parseId(id);
            
            return ResponseEntity.ok(new IdParseResponse(
                id,
                components.getTimestamp(),
                components.getDatacenterId(),
                components.getWorkerId(),
                components.getSequence()
            ));
        } else {
            return ResponseEntity.badRequest().build();
        }
    }
    
    /**
     * Gets generator statistics
     */
    @GetMapping("/stats")
    public ResponseEntity<StatsResponse> getStats() {
        return ResponseEntity.ok(new StatsResponse(
            metrics.getGeneratedCount(),
            metrics.getFailureCount(),
            metrics.getAverageGenerationTime(),
            metrics.getClockBackwardsCount()
        ));
    }
    
    // DTO classes
    @Data
    @AllArgsConstructor
    public static class IdResponse {
        private long id;
    }
    
    @Data
    public static class BatchIdRequest {
        private int count = 1;
    }
    
    @Data
    @AllArgsConstructor
    public static class BatchIdResponse {
        private List<Long> ids;
    }
    
    @Data
    @AllArgsConstructor
    public static class IdParseResponse {
        private long id;
        private long timestamp;
        private long datacenterId;
        private long workerId;
        private long sequence;
    }
    
    @Data
    @AllArgsConstructor
    public static class StatsResponse {
        private long generatedCount;
        private long failureCount;
        private double averageGenerationTime;
        private long clockBackwardsCount;
    }
}
```

### JPA integration

```java
/**
 * JPA integration for the Snowflake ID generator
 */
@Component
public class SnowflakeIdValueGenerator implements IdentifierGenerator {
    
    private final IdGenerator idGenerator;
    
    public SnowflakeIdValueGenerator(IdGenerator idGenerator) {
        this.idGenerator = idGenerator;
    }
    
    @Override
    public Serializable generate(SharedSessionContractImplementor session, Object object) {
        return idGenerator.generateId();
    }
}

/**
 * Entity that uses the custom ID generator
 */
@Entity
@Table(name = "orders")
public class Order {
    
    @Id
    @GeneratedValue(generator = "snowflake")
    @GenericGenerator(name = "snowflake", strategy = "com.example.id.SnowflakeIdValueGenerator")
    private Long id;
    
    @Column(nullable = false)
    private String orderNumber;
    
    @Column(nullable = false)
    private BigDecimal amount;
    
    @CreationTimestamp
    private LocalDateTime createdAt;
    
    // constructors, getters, setters
}

/**
 * Repository based on Snowflake IDs
 */
@Repository
public interface OrderRepository extends JpaRepository<Order, Long> {
    
    /**
     * Query by ID range (relies on the time ordering of Snowflake IDs)
     */
    @Query("SELECT o FROM Order o WHERE o.id BETWEEN :startId AND :endId")
    List<Order> findByIdRange(@Param("startId") long startId, @Param("endId") long endId);
    
    /**
     * Query by time range (by parsing the timestamp in the Snowflake ID)
     */
    default List<Order> findByTimeRange(LocalDateTime start, LocalDateTime end) {
        // The timestamp-to-Snowflake-ID conversion logic still needs to be implemented
        long startId = convertTimestampToSnowflakeId(start);
        long endId = convertTimestampToSnowflakeId(end);
        return findByIdRange(startId, endId);
    }
    
    private long convertTimestampToSnowflakeId(LocalDateTime dateTime) {
        // Timestamp conversion logic
        long timestamp = dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        return (timestamp - 1420041600000L) << 22; // Smallest ID that has only the timestamp part
    }
}
```

## Monitoring and metrics

### Micrometer integration

```java
/**
 * Snowflake metrics collector
 */
public interface SnowflakeMetrics {
    void recordGeneration(long durationNanos, boolean success);
    void recordSequenceOverflow();
    void recordClockBackwards(long backwardsMs);
    
    long getGeneratedCount();
    long getFailureCount();
    double getAverageGenerationTime();
    long getClockBackwardsCount();
}

@Component
public class MicrometerSnowflakeMetrics implements SnowflakeMetrics {
    
    private final Counter generatedCounter;
    private final Counter failureCounter;
    private final Timer generationTimer;
    private final Counter sequenceOverflowCounter;
    private final Counter clockBackwardsCounter;
    private final Gauge clockBackwardsGauge;
    
    private final AtomicLong clockBackwardsCount = new AtomicLong(0);
    
    public MicrometerSnowflakeMetrics(MeterRegistry meterRegistry) {
        this.generatedCounter = Counter.builder("snowflake.id.generated")
                .description("Total number of generated IDs")
                .register(meterRegistry);
        
        this.failureCounter = Counter.builder("snowflake.id.generation.failures")
                .description("Total number of ID generation failures")
                .register(meterRegistry);
        
        this.generationTimer = Timer.builder("snowflake.id.generation.time")
                .description("Time taken to generate an ID")
                .register(meterRegistry);
        
        this.sequenceOverflowCounter = Counter.builder("snowflake.sequence.overflow")
                .description("Total number of sequence overflows")
                .register(meterRegistry);
        
        this.clockBackwardsCounter = Counter.builder("snowflake.clock.backwards")
                .description("Total number of clock backwards events")
                .register(meterRegistry);
        
        this.clockBackwardsGauge = Gauge.builder("snowflake.clock.backwards.count")
                .description("Current count of clock backwards events")
                .register(meterRegistry, clockBackwardsCount, AtomicLong::get);
    }
    
    @Override
    public void recordGeneration(long durationNanos, boolean success) {
        if (success) {
            generatedCounter.increment();
        } else {
            failureCounter.increment();
        }
        generationTimer.record(durationNanos, TimeUnit.NANOSECONDS);
    }
    
    @Override
    public void recordSequenceOverflow() {
        sequenceOverflowCounter.increment();
    }
    
    @Override
    public void recordClockBackwards(long backwardsMs) {
        clockBackwardsCounter.increment();
        clockBackwardsCount.incrementAndGet();
    }
    
    @Override
    public long getGeneratedCount() {
        return (long) generatedCounter.count();
    }
    
    @Override
    public long getFailureCount() {
        return (long) failureCounter.count();
    }
    
    @Override
    public double getAverageGenerationTime() {
        return generationTimer.mean(TimeUnit.MILLISECONDS);
    }
    
    @Override
    public long getClockBackwardsCount() {
        return clockBackwardsCount.get();
    }
}
```

### Health check

```java
/**
 * Snowflake health indicator
 */
@Component
public class SnowflakeHealthIndicator implements HealthIndicator {
    
    private final EnterpriseSnowflakeIdGenerator idGenerator;
    
    public SnowflakeHealthIndicator(EnterpriseSnowflakeIdGenerator idGenerator) {
        this.idGenerator = idGenerator;
    }
    
    @Override
    public Health health() {
        try {
            Health.Builder builder = new Health.Builder();
            
            // Test ID generation
            long testId = idGenerator.generateId();
            EnterpriseSnowflakeIdGenerator.IdComponents components = 
                idGenerator.parseId(testId);
            
            builder.up()
                    .withDetail("status", "UP")
                    .withDetail("lastGeneratedId", testId)
                    .withDetail("workerId", components.getWorkerId())
                    .withDetail("datacenterId", components.getDatacenterId())
                    .withDetail("timestamp", new Date(components.getTimestamp()))
                    .withDetail("sequence", components.getSequence());
            
            return builder.build();
            
        } catch (Exception e) {
            return Health.down()
                    .withDetail("status", "DOWN")
                    .withDetail("error", e.getMessage())
                    .withException(e)
                    .build();
        }
    }
}
```

## Enterprise use cases

### Order system

```java
/**
 * Order service based on Snowflake IDs
 */
@Service
@Transactional
@Slf4j
public class OrderService {
    
    private final IdGenerator idGenerator;
    private final OrderRepository orderRepository;
    private final OrderEventPublisher eventPublisher;
    
    public OrderService(
            IdGenerator idGenerator,
            OrderRepository orderRepository,
            OrderEventPublisher eventPublisher) {
        this.idGenerator = idGenerator;
        this.orderRepository = orderRepository;
        this.eventPublisher = eventPublisher;
    }
    
    /**
     * Creates an order
     */
    public Order createOrder(CreateOrderRequest request) {
        // Generate the order ID
        long orderId = idGenerator.generateId();
        
        // Generate the order number (a friendly format based on the ID)
        String orderNumber = generateOrderNumber(orderId);
        
        Order order = Order.builder()
                .id(orderId)
                .orderNumber(orderNumber)
                .customerId(request.getCustomerId())
                .amount(request.getAmount())
                .status(OrderStatus.PENDING)
                .items(request.getItems())
                .build();
        
        order = orderRepository.save(order);
        
        // Publish the event
        eventPublisher.publishOrderCreated(order);
        
        log.info("Created order: id={}, orderNumber={}, amount={}", 
                orderId, orderNumber, request.getAmount());
        
        return order;
    }
    
    /**
     * Creates orders in batch (high-concurrency scenario)
     */
    public List<Order> createOrdersBatch(List<CreateOrderRequest> requests) {
        List<Order> orders = requests.parallelStream()
                .map(this::createOrder)
                .collect(Collectors.toList());
        
        log.info("Created {} orders in batch", orders.size());
        return orders;
    }
    
    /**
     * Finds orders by time range (relies on the time ordering of Snowflake IDs)
     */
    public List<Order> findOrdersByTimeRange(LocalDateTime start, LocalDateTime end) {
        long startId = convertTimestampToMinSnowflakeId(start);
        long endId = convertTimestampToMaxSnowflakeId(end);
        
        return orderRepository.findByIdBetween(startId, endId);
    }
    
    /**
     * Generates a friendly order number
     */
    private String generateOrderNumber(long orderId) {
        // Format: ORD + yyyyMMdd + last 8 digits of the ID
        LocalDate today = LocalDate.now();
        String dateStr = today.format(DateTimeFormatter.ofPattern("yyyyMMdd"));
        String idSuffix = String.valueOf(orderId % 100000000); // Take the last 8 digits
        
        return String.format("ORD%s%08d", dateStr, Long.parseLong(idSuffix));
    }
    
    private long convertTimestampToMinSnowflakeId(LocalDateTime dateTime) {
        long timestamp = dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        return ((timestamp - 1420041600000L) << 22); // Smallest possible ID
    }
    
    private long convertTimestampToMaxSnowflakeId(LocalDateTime dateTime) {
        long timestamp = dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        return ((timestamp - 1420041600000L) << 22) | 0x3FFFFF; // Largest possible ID
    }
}

/**
 * Order event publisher
 */
@Component
public class OrderEventPublisher {
    
    private final ApplicationEventPublisher eventPublisher;
    
    public OrderEventPublisher(ApplicationEventPublisher eventPublisher) {
        this.eventPublisher = eventPublisher;
    }
    
    public void publishOrderCreated(Order order) {
        OrderCreatedEvent event = new OrderCreatedEvent(this, order);
        eventPublisher.publishEvent(event);
    }
    
    public static class OrderCreatedEvent extends ApplicationEvent {
        private final Order order;
        
        public OrderCreatedEvent(Object source, Order order) {
            super(source);
            this.order = order;
        }
        
        public Order getOrder() {
            return order;
        }
    }
}
```

### User tracking

```java
/**
 * User behavior tracking system based on Snowflake IDs
 */
@Service
@Slf4j
public class UserTrackingService {
    
    private final IdGenerator idGenerator;
    private final UserActionRepository actionRepository;
    private final RedisTemplate<String, Object> redisTemplate;
    
    public UserTrackingService(
            IdGenerator idGenerator,
            UserActionRepository actionRepository,
            RedisTemplate<String, Object> redisTemplate) {
        this.idGenerator = idGenerator;
        this.actionRepository = actionRepository;
        this.redisTemplate = redisTemplate;
    }
    
    /**
     * Records a user action
     */
    @Async
    public CompletableFuture<Void> trackUserAction(UserActionRequest request) {
        long actionId = idGenerator.generateId();
        
        UserAction action = UserAction.builder()
                .id(actionId)
                .userId(request.getUserId())
                .actionType(request.getActionType())
                .resource(request.getResource())
                .timestamp(Instant.now())
                .metadata(request.getMetadata())
                .sessionId(request.getSessionId())
                .userAgent(request.getUserAgent())
                .ipAddress(request.getIpAddress())
                .build();
        
        // Save to the database asynchronously
        actionRepository.save(action);
        
        // Update real-time statistics (Redis)
        updateRealTimeStats(action);
        
        log.debug("Tracked user action: id={}, userId={}, type={}", 
                actionId, request.getUserId(), request.getActionType());
        
        return CompletableFuture.completedFuture(null);
    }
    
    /**
     * Batch tracking (high-throughput scenario)
     */
    @Async
    public CompletableFuture<Void> trackUserActionsBatch(List<UserActionRequest> requests) {
        List<UserAction> actions = requests.parallelStream()
                .map(request -> {
                    long actionId = idGenerator.generateId();
                    return UserAction.builder()
                            .id(actionId)
                            .userId(request.getUserId())
                            .actionType(request.getActionType())
                            .resource(request.getResource())
                            .timestamp(Instant.now())
                            .metadata(request.getMetadata())
                            .build();
                })
                .collect(Collectors.toList());
        
        // Batch save
        actionRepository.saveAll(actions);
        
        // Batch update statistics
        actions.forEach(this::updateRealTimeStats);
        
        log.info("Tracked {} user actions in batch", actions.size());
        
        return CompletableFuture.completedFuture(null);
    }
    
    /**
     * Queries a user's action trail
     */
    public List<UserAction> getUserActionTrail(Long userId, LocalDateTime start, LocalDateTime end) {
        // Use the time ordering of Snowflake IDs for an efficient query
        long startId = convertTimestampToSnowflakeIdRange(start).getFirst();
        long endId = convertTimestampToSnowflakeIdRange(end).getSecond();
        
        return actionRepository.findByUserIdAndIdBetween(userId, startId, endId);
    }
    
    private void updateRealTimeStats(UserAction action) {
        String key = "user_stats:" + action.getUserId() + ":" + 
                     LocalDate.now().format(DateTimeFormatter.ofPattern("yyyyMMdd"));
        
        redisTemplate.opsForHash().increment(key, "total_actions", 1);
        redisTemplate.opsForHash().increment(key, action.getActionType().name(), 1);
        redisTemplate.expire(key, Duration.ofDays(7));
    }
    
    private Pair<Long, Long> convertTimestampToSnowflakeIdRange(LocalDateTime dateTime) {
        long timestamp = dateTime.atZone(ZoneId.systemDefault()).toInstant().toEpochMilli();
        long baseId = (timestamp - 1420041600000L) << 22;
        return Pair.of(baseId, baseId | 0x3FFFFF);
    }
}

@Entity
@Table(name = "user_actions", indexes = {
    @Index(name = "idx_user_id_id", columnList = "userId,id"),
    @Index(name = "idx_action_type", columnList = "actionType"),
    @Index(name = "idx_timestamp", columnList = "timestamp")
})
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class UserAction {
    
    @Id
    private Long id; // Snowflake ID
    
    @Column(nullable = false)
    private Long userId;
    
    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private ActionType actionType;
    
    @Column(nullable = false)
    private String resource;
    
    @Column(nullable = false)
    private Instant timestamp;
    
    @Column(columnDefinition = "TEXT")
    private String metadata;
    
    private String sessionId;
    private String userAgent;
    private String ipAddress;
}

public enum ActionType {
    LOGIN, LOGOUT, VIEW_PAGE, CLICK_BUTTON, SUBMIT_FORM, 
    PURCHASE, SEARCH, DOWNLOAD, UPLOAD, SHARE
}
```

### Distributed lock

```java
/**
 * Distributed lock based on Snowflake IDs
 */
@Component
@Slf4j
public class SnowflakeDistributedLock {
    
    private final IdGenerator idGenerator;
    private final RedisTemplate<String, Object> redisTemplate;
    private final StringRedisTemplate stringRedisTemplate;
    
    public SnowflakeDistributedLock(
            IdGenerator idGenerator,
            RedisTemplate<String, Object> redisTemplate,
            StringRedisTemplate stringRedisTemplate) {
        this.idGenerator = idGenerator;
        this.redisTemplate = redisTemplate;
        this.stringRedisTemplate = stringRedisTemplate;
    }
    
    /**
     * Acquires the distributed lock
     */
    public DistributedLockResult acquireLock(String lockKey, Duration timeout) {
        long lockId = idGenerator.generateId();
        String lockValue = String.valueOf(lockId);
        
        long startTime = System.currentTimeMillis();
        long timeoutMs = timeout.toMillis();
        
        while (System.currentTimeMillis() - startTime < timeoutMs) {
            Boolean acquired = stringRedisTemplate.opsForValue()
                    .setIfAbsent(lockKey, lockValue, timeout);
            
            if (Boolean.TRUE.equals(acquired)) {
                log.debug("Acquired lock: key={}, id={}", lockKey, lockId);
                return DistributedLockResult.success(lockKey, lockId);
            }
            
            try {
                Thread.sleep(50); // Wait briefly, then retry
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return DistributedLockResult.failure("Interrupted while waiting for lock");
            }
        }
        
        return DistributedLockResult.failure("Failed to acquire lock within timeout");
    }
    
    /**
     * Releases the distributed lock
     */
    public boolean releaseLock(String lockKey, long lockId) {
        String script = 
                "if redis.call('get', KEYS[1]) == ARGV[1] then " +
                "    return redis.call('del', KEYS[1]) " +
                "else " +
                "    return 0 " +
                "end";
        
        Long result = stringRedisTemplate.execute(
                new DefaultRedisScript<>(script, Long.class),
                Collections.singletonList(lockKey),
                String.valueOf(lockId)
        );
        
        boolean released = result != null && result == 1;
        if (released) {
            log.debug("Released lock: key={}, id={}", lockKey, lockId);
        }
        
        return released;
    }
    
    /**
     * Runs business logic under the distributed lock
     */
    public <T> T executeWithLock(String lockKey, Duration timeout, Supplier<T> business) {
        DistributedLockResult lockResult = acquireLock(lockKey, timeout);
        if (!lockResult.isSuccess()) {
            throw new DistributedLockException("Failed to acquire lock: " + lockResult.getErrorMessage());
        }
        
        try {
            return business.get();
        } finally {
            releaseLock(lockKey, lockResult.getLockId());
        }
    }
    
    @Data
    @AllArgsConstructor
    public static class DistributedLockResult {
        private final boolean success;
        private final String lockKey;
        private final long lockId;
        private final String errorMessage;
        
        public static DistributedLockResult success(String lockKey, long lockId) {
            return new DistributedLockResult(true, lockKey, lockId, null);
        }
        
        public static DistributedLockResult failure(String errorMessage) {
            return new DistributedLockResult(false, null, 0, errorMessage);
        }
    }
    
    public static class DistributedLockException extends RuntimeException {
        public DistributedLockException(String message) {
            super(message);
        }
    }
}
```

## Other distributed ID solutions

### Meituan Leaf

```java
/**
 * Meituan Leaf segment mode implementation
 * Solves the Snowflake clock rollback problem
 */
@Service
@Slf4j
public class LeafSegmentIdGenerator implements IdGenerator {
    
    private final SegmentRepository segmentRepository;
    private final Map<String, SegmentBuffer> segmentBuffers = new ConcurrentHashMap<>();
    private final ScheduledExecutorService updateExecutor = Executors.newScheduledThreadPool(5);
    
    public LeafSegmentIdGenerator(SegmentRepository segmentRepository) {
        this.segmentRepository = segmentRepository;
        initializeSegments();
    }
    
    @Override
    public long generateId() {
        return generateId("default");
    }
    
    public long generateId(String bizType) {
        SegmentBuffer buffer = segmentBuffers.get(bizType);
        if (buffer == null) {
            throw new IllegalArgumentException("Unknown business type: " + bizType);
        }
        
        return buffer.nextId();
    }
    
    private void initializeSegments() {
        List<SegmentAllocation> allocations = segmentRepository.findAll();
        for (SegmentAllocation allocation : allocations) {
            SegmentBuffer buffer = new SegmentBuffer(allocation);
            segmentBuffers.put(allocation.getBizType(), buffer);
            
            // Asynchronous update mechanism
            updateExecutor.scheduleWithFixedDelay(
                () -> buffer.asyncUpdateSegment(segmentRepository),
                0, 1, TimeUnit.MINUTES
            );
        }
    }
    
    /**
     * Segment buffer
     */
    public static class SegmentBuffer {
        private final String bizType;
        private volatile Segment currentSegment;
        private volatile Segment nextSegment;
        private final AtomicBoolean isUpdating = new AtomicBoolean(false);
        
        public SegmentBuffer(SegmentAllocation allocation) {
            this.bizType = allocation.getBizType();
            this.currentSegment = new Segment(allocation);
        }
        
        public long nextId() {
            while (true) {
                if (currentSegment.hasRemaining()) {
                    return currentSegment.nextId();
                }
                
                synchronized (this) {
                    if (nextSegment != null) {
                        currentSegment = nextSegment;
                        nextSegment = null;
                        continue;
                    } else {
                        throw new RuntimeException("No available segment for " + bizType);
                    }
                }
            }
        }
        
        public void asyncUpdateSegment(SegmentRepository repository) {
            if (currentSegment.reachUpdateThreshold() && isUpdating.compareAndSet(false, true)) {
                try {
                    SegmentAllocation newAllocation = repository.getNextSegment(bizType);
                    nextSegment = new Segment(newAllocation);
                    log.debug("Updated segment for {}: {}", bizType, newAllocation);
                } catch (Exception e) {
                    log.error("Failed to update segment for " + bizType, e);
                } finally {
                    isUpdating.set(false);
                }
            }
        }
    }
    
    /**
     * Segment
     */
    public static class Segment {
        private final long start;
        private final long end;
        private final AtomicLong current;
        private final int step;
        
        public Segment(SegmentAllocation allocation) {
            this.start = allocation.getCurrentValue();
            this.step = allocation.getStep();
            this.end = start + step - 1;
            this.current = new AtomicLong(start);
        }
        
        public boolean hasRemaining() {
            return current.get() <= end;
        }
        
        public long nextId() {
            long id = current.getAndIncrement();
            if (id > end) {
                throw new RuntimeException("Segment exhausted");
            }
            return id;
        }
        
        public boolean reachUpdateThreshold() {
            return current.get() >= start + step * 0.9; // Trigger an update at 90% usage
        }
    }
}

@Entity
@Table(name = "leaf_alloc")
@Data
public class SegmentAllocation {
    
    @Id
    private String bizType;
    
    @Column(name = "max_id")
    private Long currentValue;
    
    private Integer step;
    
    @Column(name = "update_time")
    private LocalDateTime updateTime;
    
    private String description;
}

@Repository
public interface SegmentRepository extends JpaRepository<SegmentAllocation, String> {
    
    @Modifying
    @Query("UPDATE SegmentAllocation s SET s.currentValue = s.currentValue + s.step, " +
           "s.updateTime = CURRENT_TIMESTAMP WHERE s.bizType = :bizType")
    int updateMaxId(@Param("bizType") String bizType);
    
    @Transactional
    default SegmentAllocation getNextSegment(String bizType) {
        int updated = updateMaxId(bizType);
        if (updated == 0) {
            throw new RuntimeException("Failed to update segment for " + bizType);
        }
        return findById(bizType).orElseThrow();
    }
}
```

### Baidu UidGenerator

```java
/**
 * Baidu UidGenerator cache implementation
 * Solves the Snowflake performance problem
 */
@Component
@Slf4j
public class CachedUidGenerator implements IdGenerator {
    
    private final UidGeneratorConfig config;
    private final RingBuffer ringBuffer;
    private final ScheduledExecutorService scheduleExecutor;
    
    public CachedUidGenerator(UidGeneratorConfig config) {
        this.config = config;
        this.ringBuffer = new RingBuffer(config.getBufferSize());
        this.scheduleExecutor = Executors.newSingleThreadScheduledExecutor(
            r -> new Thread(r, "CachedUidGenerator-producer")
        );
        
        // Start the background producer
        startBufferProducer();
    }
    
    @Override
    public long generateId() {
        try {
            return ringBuffer.take();
        } catch (Exception e) {
            log.error("Failed to take UID from buffer", e);
            throw new RuntimeException("Failed to generate UID", e);
        }
    }
    
    private void startBufferProducer() {
        scheduleExecutor.scheduleWithFixedDelay(this::fillBuffer, 0, 1, TimeUnit.SECONDS);
    }
    
    private void fillBuffer() {
        try {
            ringBuffer.fillWithMutex(() -> {
                long uid = generateUidDirectly();
                log.debug("Generated UID for buffer: {}", uid);
                return uid;
            });
        } catch (Exception e) {
            log.error("Failed to fill buffer", e);
        }
    }
    
    private long generateUidDirectly() {
        // Generate the UID directly, similar to the Snowflake algorithm
        long timestamp = System.currentTimeMillis();
        return ((timestamp - config.getEpoch()) << config.getTimestampBits())
                | (config.getWorkerId() << config.getWorkerIdBits())
                | getSequence();
    }
    
    private long getSequence() {
        // Simplified sequence generation logic
        return System.nanoTime() % 4096;
    }
    
    /**
     * Ring buffer
     */
    public static class RingBuffer {
        private final long[] slots;
        private final int size;
        private final AtomicLong cursor = new AtomicLong(0);
        private final Object mutex = new Object();
        
        public RingBuffer(int size) {
            this.size = size;
            this.slots = new long[size];
        }
        
        public long take() {
            long index = cursor.getAndIncrement() % size;
            long uid = slots[(int) index];
            if (uid == 0) {
                throw new RuntimeException("Buffer is empty");
            }
            return uid;
        }
        
        public void fillWithMutex(Supplier<Long> uidSupplier) {
            synchronized (mutex) {
                for (int i = 0; i < size; i++) {
                    if (slots[i] == 0) {
                        slots[i] = uidSupplier.get();
                    }
                }
            }
        }
    }
    
    @Data
    @ConfigurationProperties(prefix = "uid-generator")
    public static class UidGeneratorConfig {
        private long epoch = 1420041600000L;
        private int timestampBits = 28;
        private int workerIdBits = 22;
        private int sequenceBits = 13;
        private long workerId = 1;
        private int bufferSize = 8192;
    }
}
```

## Testing strategy

### Unit tests

```java
/**
 * Unit tests for the Snowflake ID generator
 */
@ExtendWith(MockitoExtension.class)
class SnowflakeIdGeneratorTest {
    
    @Mock
    private ClockService clockService;
    
    @Mock
    private SnowflakeMetrics metrics;
    
    private SnowflakeConfig config;
    private EnterpriseSnowflakeIdGenerator generator;
    
    @BeforeEach
    void setUp() {
        config = SnowflakeConfig.builder()
                .workerId(1)
                .datacenterId(1)
                .epoch(1420041600000L)
                .maxClockBackwardsMs(5)
                .build();
        
        generator = new EnterpriseSnowflakeIdGenerator(config, metrics, clockService);
    }
    
    @Test
    @DisplayName("Should generate unique IDs")
    void shouldGenerateUniqueIds() {
        // Given
        when(clockService.currentTimeMillis()).thenReturn(1420041700000L);
        
        // When
        Set<Long> generatedIds = IntStream.range(0, 1000)
                .mapToLong(i -> generator.generateId())
                .boxed()
                .collect(Collectors.toSet());
        
        // Then
        assertThat(generatedIds).hasSize(1000);
    }
    
    @Test
    @DisplayName("Should generate increasing sequence numbers within the same millisecond")
    void shouldGenerateIncreasingSequenceInSameMillisecond() {
        // Given
        when(clockService.currentTimeMillis()).thenReturn(1420041700000L);
        
        // When
        List<Long> ids = IntStream.range(0, 10)
                .mapToLong(i -> generator.generateId())
                .boxed()
                .collect(Collectors.toList());
        
        // Then
        List<Long> sequences = ids.stream()
                .map(id -> id & 0xFFF) // Extract the sequence number
                .collect(Collectors.toList());
        
        assertThat(sequences).isStrictlyIncreasing();
    }
    
    @Test
    @DisplayName("Should parse the ID components correctly")
    void shouldCorrectlyParseIdComponents() {
        // Given
        when(clockService.currentTimeMillis()).thenReturn(1420041700000L);
        long id = generator.generateId();
        
        // When
        EnterpriseSnowflakeIdGenerator.IdComponents components = generator.parseId(id);
        
        // Then
        assertThat(components.getTimestamp()).isEqualTo(1420041700000L);
        assertThat(components.getWorkerId()).isEqualTo(1);
        assertThat(components.getDatacenterId()).isEqualTo(1);
        assertThat(components.getSequence()).isEqualTo(0);
    }
    
    @Test
    @DisplayName("Should throw when the clock moves backwards")
    void shouldThrowExceptionOnClockBackwards() {
        // Given
        when(clockService.currentTimeMillis())
                .thenReturn(1420041700000L)  // First call
                .thenReturn(1420041699000L); // Second call (clock rollback)
        
        // When & Then
        generator.generateId(); // First call succeeds
        
        assertThatThrownBy(() -> generator.generateId())
                .isInstanceOf(EnterpriseSnowflakeIdGenerator.ClockBackwardsException.class)
                .hasMessageContaining("Clock moved backwards");
    }
    
    @Test
    @DisplayName("Should wait for the next millisecond when the sequence overflows")
    void shouldWaitForNextMillisecondOnSequenceOverflow() {
        // Given
        when(clockService.currentTimeMillis())
                .thenReturn(1420041700000L) // Initial time
                .thenReturn(1420041700001L); // Next millisecond
        
        // Simulate a sequence that is about to overflow
        // Generate 4095 IDs (sequence 0-4094)
        IntStream.range(0, 4095).forEach(i -> generator.generateId());
        
        // When
        long overflowId = generator.generateId(); // This should trigger the wait for the next millisecond
        
        // Then
        EnterpriseSnowflakeIdGenerator.IdComponents components = generator.parseId(overflowId);
        assertThat(components.getTimestamp()).isEqualTo(1420041700001L);
        assertThat(components.getSequence()).isEqualTo(0); // New millisecond, sequence reset
    }
    
    @Test
    @DisplayName("Should record generation metrics")
    void shouldRecordGenerationMetrics() {
        // Given
        when(clockService.currentTimeMillis()).thenReturn(1420041700000L);
        
        // When
        generator.generateId();
        
        // Then
        verify(metrics).recordGeneration(anyLong(), eq(true));
    }
}

/**
 * Performance tests
 */
@ExtendWith(MockitoExtension.class)
class SnowflakePerformanceTest {
    
    private EnterpriseSnowflakeIdGenerator generator;
    
    @BeforeEach
    void setUp() {
        SnowflakeConfig config = SnowflakeConfig.builder()
                .workerId(1)
                .datacenterId(1)
                .epoch(1420041600000L)
                .maxClockBackwardsMs(5)
                .build();
        
        generator = new EnterpriseSnowflakeIdGenerator(
                config, 
                new NoOpSnowflakeMetrics(), 
                new SystemClockService()
        );
    }
    
    @Test
    @DisplayName("Single-thread performance test")
    void singleThreadPerformanceTest() {
        int iterations = 100_000;
        
        long startTime = System.nanoTime();
        
        for (int i = 0; i < iterations; i++) {
            generator.generateId();
        }
        
        long endTime = System.nanoTime();
        long durationMs = (endTime - startTime) / 1_000_000;
        
        double idsPerSecond = (iterations * 1000.0) / durationMs;
        
        log.info("Single thread performance: {} IDs/second", String.format("%.2f", idsPerSecond));
        
        // Should reach at least 100,000 IDs per second
        assertThat(idsPerSecond).isGreaterThan(100_000);
    }
    
    @Test
    @DisplayName("Multi-thread concurrency test")
    void multiThreadConcurrencyTest() throws InterruptedException {
        int threadCount = 10;
        int idsPerThread = 10_000;
        
        ExecutorService executor = Executors.newFixedThreadPool(threadCount);
        CountDownLatch latch = new CountDownLatch(threadCount);
        Set<Long> allIds = Collections.synchronizedSet(new HashSet<>());
        
        long startTime = System.nanoTime();
        
        for (int i = 0; i < threadCount; i++) {
            executor.submit(() -> {
                try {
                    Set<Long> threadIds = new HashSet<>();
                    for (int j = 0; j < idsPerThread; j++) {
                        threadIds.add(generator.generateId());
                    }
                    allIds.addAll(threadIds);
                } finally {
                    latch.countDown();
                }
            });
        }
        
        latch.await();
        executor.shutdown();
        
        long endTime = System.nanoTime();
        long durationMs = (endTime - startTime) / 1_000_000;
        
        int totalIds = threadCount * idsPerThread;
        double idsPerSecond = (totalIds * 1000.0) / durationMs;
        
        log.info("Multi-thread performance: {} IDs/second", String.format("%.2f", idsPerSecond));
        
        // Verify uniqueness
        assertThat(allIds).hasSize(totalIds);
        
        // Multi-thread throughput should be higher
        assertThat(idsPerSecond).isGreaterThan(200_000);
    }
    
    private static class NoOpSnowflakeMetrics implements SnowflakeMetrics {
        @Override
        public void recordGeneration(long durationNanos, boolean success) {}
        @Override
        public void recordSequenceOverflow() {}
        @Override
        public void recordClockBackwards(long backwardsMs) {}
        @Override
        public long getGeneratedCount() { return 0; }
        @Override
        public long getFailureCount() { return 0; }
        @Override
        public double getAverageGenerationTime() { return 0; }
        @Override
        public long getClockBackwardsCount() { return 0; }
    }
}
```

### Integration tests

```java
/**
 * Spring Boot integration tests
 */
@SpringBootTest
@TestPropertySource(properties = {
        "snowflake.enabled=true",
        "snowflake.worker-id=1",
        "snowflake.datacenter-id=1",
        "snowflake.metrics-enabled=true"
})
class SnowflakeIntegrationTest {
    
    @Autowired
    private IdGenerator idGenerator;
    
    @Autowired
    private SnowflakeHealthIndicator healthIndicator;
    
    @Autowired
    private TestRestTemplate restTemplate;
    
    @Test
    @DisplayName("Should auto-configure the Snowflake generator")
    void shouldAutoConfigureSnowflakeGenerator() {
        assertThat(idGenerator).isNotNull();
        assertThat(idGenerator).isInstanceOf(EnterpriseSnowflakeIdGenerator.class);
    }
    
    @Test
    @DisplayName("Health check should return UP")
    void healthCheckShouldReturnUp() {
        Health health = healthIndicator.health();
        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(health.getDetails()).containsKey("lastGeneratedId");
    }
    
    @Test
    @DisplayName("REST API should work")
    void restApiShouldWork() {
        // Test single ID generation
        ResponseEntity<Map> response = restTemplate.getForEntity(
                "/api/v1/ids/generate", Map.class);
        
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).containsKey("id");
        
        // Test batch ID generation
        Map<String, Object> request = Map.of("count", 10);
        ResponseEntity<Map> batchResponse = restTemplate.postForEntity(
                "/api/v1/ids/generate/batch", request, Map.class);
        
        assertThat(batchResponse.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(batchResponse.getBody()).containsKey("ids");
        
        @SuppressWarnings("unchecked")
        List<Integer> ids = (List<Integer>) batchResponse.getBody().get("ids");
        assertThat(ids).hasSize(10);
    }
    
    @Test
    @DisplayName("Should generate JPA entity IDs correctly")
    void shouldHandleJpaEntityIdGeneration() {
        // This test needs a JPA entity configured with the Snowflake ID generator
        // The concrete implementation depends on the actual entity class
    }
}

/**
 * Load tests
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class SnowflakeLoadTest {
    
    @Autowired
    private TestRestTemplate restTemplate;
    
    @Test
    @DisplayName("High-concurrency load test")
    void highConcurrencyLoadTest() throws InterruptedException {
        int threadCount = 50;
        int requestsPerThread = 200;
        
        ExecutorService executor = Executors.newFixedThreadPool(threadCount);
        CountDownLatch latch = new CountDownLatch(threadCount);
        AtomicInteger successCount = new AtomicInteger(0);
        AtomicInteger errorCount = new AtomicInteger(0);
        
        long startTime = System.currentTimeMillis();
        
        for (int i = 0; i < threadCount; i++) {
            executor.submit(() -> {
                try {
                    for (int j = 0; j < requestsPerThread; j++) {
                        try {
                            ResponseEntity<Map> response = restTemplate.getForEntity(
                                    "/api/v1/ids/generate", Map.class);
                            if (response.getStatusCode().is2xxSuccessful()) {
                                successCount.incrementAndGet();
                            } else {
                                errorCount.incrementAndGet();
                            }
                        } catch (Exception e) {
                            errorCount.incrementAndGet();
                        }
                    }
                } finally {
                    latch.countDown();
                }
            });
        }
        
        latch.await();
        executor.shutdown();
        
        long endTime = System.currentTimeMillis();
        long durationMs = endTime - startTime;
        
        int totalRequests = threadCount * requestsPerThread;
        double requestsPerSecond = (totalRequests * 1000.0) / durationMs;
        
        log.info("Load test results:");
        log.info("Total requests: {}", totalRequests);
        log.info("Successful requests: {}", successCount.get());
        log.info("Failed requests: {}", errorCount.get());
        log.info("Duration: {} ms", durationMs);
        log.info("Requests per second: {}", String.format("%.2f", requestsPerSecond));
        
        // Success rate should exceed 99%
        double successRate = (successCount.get() * 100.0) / totalRequests;
        assertThat(successRate).isGreaterThan(99.0);
        
        // Should handle at least 1000 requests per second
        assertThat(requestsPerSecond).isGreaterThan(1000);
    }
}
```

## Best practices and caveats

### Configuration best practices

```yaml
# application.yml
snowflake:
  enabled: true
  # Worker ID configuration
  worker-id-discovery:
    enabled: true
    strategy: ip  # ip, zookeeper, redis, database
  
  # Clock rollback handling
  max-clock-backwards-ms: 5
  
  # Metrics
  metrics-enabled: true
  
  # Epoch (set it to the time the system goes live)
  epoch: 1640995200000  # 2022-01-01

# Actuator health check
management:
  health:
    snowflake:
      enabled: true
  endpoints:
    web:
      exposure:
        include: health,metrics,prometheus
```

### Production deployment guide

```java
/**
 * Production configuration class
 */
@Configuration
@Profile("production")
@Slf4j
public class ProductionSnowflakeConfiguration {
    
    /**
     * Worker ID provider for production
     */
    @Bean
    @Primary
    public WorkerIdProvider productionWorkerIdProvider() {
        return new ZookeeperWorkerIdProvider("zk1:2181,zk2:2181,zk3:2181");
    }
    
    /**
     * Clock service for production (with NTP sync check)
     */
    @Bean
    @Primary
    public ClockService productionClockService() {
        return new NtpAwareClockService();
    }
    
    /**
     * Metrics collection for production (with more metrics)
     */
    @Bean
    @Primary
    public SnowflakeMetrics productionSnowflakeMetrics(
            MeterRegistry meterRegistry,
            @Value("${spring.application.name}") String applicationName) {
        return new EnhancedSnowflakeMetrics(meterRegistry, applicationName);
    }
}

/**
 * NTP-aware clock service
 */
@Slf4j
public class NtpAwareClockService implements ClockService {
    
    private final AtomicLong lastNtpCheck = new AtomicLong(0);
    private final long ntpCheckInterval = TimeUnit.HOURS.toMillis(1); // Check once an hour
    
    @Override
    public long currentTimeMillis() {
        long now = System.currentTimeMillis();
        
        // Periodically check the NTP sync status
        if (now - lastNtpCheck.get() > ntpCheckInterval) {
            if (lastNtpCheck.compareAndSet(lastNtpCheck.get(), now)) {
                checkNtpSync();
            }
        }
        
        return now;
    }
    
    private void checkNtpSync() {
        try {
            // A real implementation should check the system's NTP sync status
            ProcessBuilder pb = new ProcessBuilder("timedatectl", "status");
            Process process = pb.start();
            // Parse the output to check the NTP sync status
            log.info("NTP sync status checked");
        } catch (Exception e) {
            log.warn("Failed to check NTP sync status", e);
        }
    }
}

/**
 * ZooKeeper worker ID provider
 */
@Slf4j
public class ZookeeperWorkerIdProvider implements WorkerIdProvider {
    
    private final String connectString;
    private final CuratorFramework curator;
    private final String workerPath = "/snowflake/workers";
    
    public ZookeeperWorkerIdProvider(String connectString) {
        this.connectString = connectString;
        this.curator = CuratorFrameworkFactory.newClient(
                connectString,
                new ExponentialBackoffRetry(1000, 3)
        );
        this.curator.start();
        
        try {
            this.curator.blockUntilConnected(10, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("Failed to connect to ZooKeeper", e);
        }
    }
    
    @Override
    public WorkerIdInfo getWorkerIdInfo() {
        try {
            // Make sure the path exists
            curator.create()
                    .creatingParentsIfNeeded()
                    .forPath(workerPath);
            
            // Create an ephemeral sequential node
            String actualPath = curator.create()
                    .withMode(CreateMode.EPHEMERAL_SEQUENTIAL)
                    .forPath(workerPath + "/worker-", getLocalHostInfo().getBytes());
            
            // Extract the worker ID from the path
            String nodeName = actualPath.substring(actualPath.lastIndexOf('/') + 1);
            String sequence = nodeName.substring("worker-".length());
            long workerId = Long.parseLong(sequence) % 32;
            long datacenterId = (Long.parseLong(sequence) / 32) % 32;
            
            log.info("Assigned worker ID: {}, datacenter ID: {} (ZooKeeper path: {})",
                    workerId, datacenterId, actualPath);
            
            return new WorkerIdInfo(workerId, datacenterId);
            
        } catch (Exception e) {
            throw new RuntimeException("Failed to get worker ID from ZooKeeper", e);
        }
    }
    
    private String getLocalHostInfo() {
        try {
            InetAddress address = InetAddress.getLocalHost();
            return address.getHostName() + ":" + address.getHostAddress();
        } catch (UnknownHostException e) {
            return "unknown:" + System.currentTimeMillis();
        }
    }
}
```

### Monitoring and alerting

```java
/**
 * Enhanced metrics collector
 */
@Component
public class EnhancedSnowflakeMetrics implements SnowflakeMetrics {
    
    private final MeterRegistry meterRegistry;
    private final String applicationName;
    
    // Basic metrics
    private final Counter generatedCounter;
    private final Counter failureCounter;
    private final Timer generationTimer;
    
    // Advanced metrics
    private final Gauge currentQpsGauge;
    private final Counter clockBackwardsCounter;
    private final Timer clockBackwardsRecoveryTimer;
    private final DistributionSummary sequenceDistribution;
    
    // Statistics
    private final AtomicLong lastMinuteGenerated = new AtomicLong(0);
    private final AtomicLong currentQps = new AtomicLong(0);
    private final ScheduledExecutorService scheduler = Executors.newScheduledThreadPool(1);
    
    public EnhancedSnowflakeMetrics(MeterRegistry meterRegistry, String applicationName) {
        this.meterRegistry = meterRegistry;
        this.applicationName = applicationName;
        
        // Initialize metrics
        this.generatedCounter = Counter.builder("snowflake.id.generated.total")
                .description("Total number of generated IDs")
                .tag("application", applicationName)
                .register(meterRegistry);
        
        this.failureCounter = Counter.builder("snowflake.id.generation.failures.total")
                .description("Total number of ID generation failures")
                .tag("application", applicationName)
                .register(meterRegistry);
        
        this.generationTimer = Timer.builder("snowflake.id.generation.duration")
                .description("Time taken to generate an ID")
                .tag("application", applicationName)
                .register(meterRegistry);
        
        this.currentQpsGauge = Gauge.builder("snowflake.id.qps.current")
                .description("Current QPS of ID generation")
                .tag("application", applicationName)
                .register(meterRegistry, currentQps, AtomicLong::get);
        
        this.clockBackwardsCounter = Counter.builder("snowflake.clock.backwards.total")
                .description("Total number of clock backwards events")
                .tag("application", applicationName)
                .register(meterRegistry);
        
        this.clockBackwardsRecoveryTimer = Timer.builder("snowflake.clock.backwards.recovery.duration")
                .description("Time taken to recover from clock backwards")
                .tag("application", applicationName)
                .register(meterRegistry);
        
        this.sequenceDistribution = DistributionSummary.builder("snowflake.sequence.distribution")
                .description("Distribution of sequence numbers")
                .tag("application", applicationName)
                .register(meterRegistry);
        
        // Start the QPS calculation
        startQpsCalculation();
    }
    
    @Override
    public void recordGeneration(long durationNanos, boolean success) {
        if (success) {
            generatedCounter.increment();
            lastMinuteGenerated.incrementAndGet();
        } else {
            failureCounter.increment();
        }
        generationTimer.record(durationNanos, TimeUnit.NANOSECONDS);
    }
    
    @Override
    public void recordSequenceOverflow() {
        // Record sequence overflow events
        meterRegistry.counter("snowflake.sequence.overflow.total",
                "application", applicationName).increment();
    }
    
    @Override
    public void recordClockBackwards(long backwardsMs) {
        clockBackwardsCounter.increment();
        
        // Record the recovery time
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            Thread.sleep(backwardsMs + 1); // Simulate the wait
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } finally {
            sample.stop(clockBackwardsRecoveryTimer);
        }
    }
    
    public void recordSequenceNumber(long sequence) {
        sequenceDistribution.record(sequence);
    }
    
    private void startQpsCalculation() {
        scheduler.scheduleWithFixedDelay(() -> {
            long generated = lastMinuteGenerated.getAndSet(0);
            currentQps.set(generated); // IDs generated per second
        }, 1, 1, TimeUnit.SECONDS);
    }
    
    // Other methods of the interface...
    @Override
    public long getGeneratedCount() {
        return (long) generatedCounter.count();
    }
    
    @Override
    public long getFailureCount() {
        return (long) failureCounter.count();
    }
    
    @Override
    public double getAverageGenerationTime() {
        return generationTimer.mean(TimeUnit.MILLISECONDS);
    }
    
    @Override
    public long getClockBackwardsCount() {
        return (long) clockBackwardsCounter.count();
    }
}

/**
 * Alert rule configuration
 */
@Component
@ConfigurationProperties(prefix = "snowflake.alerting")
@Data
public class SnowflakeAlertingConfig {
    
    /**
     * QPS threshold alert
     */
    private long qpsThreshold = 10000;
    
    /**
     * Failure rate threshold
     */
    private double failureRateThreshold = 0.01; // 1%
    
    /**
     * Clock rollback count threshold
     */
    private long clockBackwardsThreshold = 5;
    
    /**
     * Average generation time threshold (milliseconds)
     */
    private double avgGenerationTimeThreshold = 1.0;
}

/**
 * Alert checker
 */
@Component
@Slf4j
public class SnowflakeAlertingService {
    
    private final SnowflakeMetrics metrics;
    private final SnowflakeAlertingConfig alertingConfig;
    private final ApplicationEventPublisher eventPublisher;
    
    public SnowflakeAlertingService(
            SnowflakeMetrics metrics,
            SnowflakeAlertingConfig alertingConfig,
            ApplicationEventPublisher eventPublisher) {
        this.metrics = metrics;
        this.alertingConfig = alertingConfig;
        this.eventPublisher = eventPublisher;
    }
    
    @Scheduled(fixedRate = 30000) // Check every 30 seconds
    public void checkAlerts() {
        checkFailureRate();
        checkClockBackwards();
        checkAverageGenerationTime();
    }
    
    private void checkFailureRate() {
        long totalGenerated = metrics.getGeneratedCount();
        long totalFailed = metrics.getFailureCount();
        
        if (totalGenerated > 0) {
            double failureRate = (double) totalFailed / (totalGenerated + totalFailed);
            
            if (failureRate > alertingConfig.getFailureRateThreshold()) {
                AlertEvent alert = AlertEvent.builder()
                        .type(AlertType.HIGH_FAILURE_RATE)
                        .message(String.format("Snowflake ID generation failure rate is %.2f%%, threshold is %.2f%%",
                                failureRate * 100, alertingConfig.getFailureRateThreshold() * 100))
                        .severity(AlertSeverity.WARNING)
                        .build();
                
                eventPublisher.publishEvent(alert);
            }
        }
    }
    
    private void checkClockBackwards() {
        long clockBackwardsCount = metrics.getClockBackwardsCount();
        
        if (clockBackwardsCount > alertingConfig.getClockBackwardsThreshold()) {
            AlertEvent alert = AlertEvent.builder()
                    .type(AlertType.CLOCK_BACKWARDS)
                    .message(String.format("Clock backwards events: %d, threshold: %d",
                            clockBackwardsCount, alertingConfig.getClockBackwardsThreshold()))
                    .severity(AlertSeverity.CRITICAL)
                    .build();
            
            eventPublisher.publishEvent(alert);
        }
    }
    
    private void checkAverageGenerationTime() {
        double avgTime = metrics.getAverageGenerationTime();
        
        if (avgTime > alertingConfig.getAvgGenerationTimeThreshold()) {
            AlertEvent alert = AlertEvent.builder()
                    .type(AlertType.SLOW_GENERATION)
                    .message(String.format("Average ID generation time is %.2f ms, threshold is %.2f ms",
                            avgTime, alertingConfig.getAvgGenerationTimeThreshold()))
                    .severity(AlertSeverity.WARNING)
                    .build();
            
            eventPublisher.publishEvent(alert);
        }
    }
    
    @Data
    @Builder
    public static class AlertEvent {
        private AlertType type;
        private String message;
        private AlertSeverity severity;
        private LocalDateTime timestamp = LocalDateTime.now();
    }
    
    public enum AlertType {
        HIGH_FAILURE_RATE, CLOCK_BACKWARDS, SLOW_GENERATION, HIGH_QPS
    }
    
    public enum AlertSeverity {
        INFO, WARNING, CRITICAL
    }
}
```

## Lessons learned

### Allocating worker IDs on K8s / in containers
Snowflake needs a unique worker ID (usually 10 bits = 1024 nodes). In container environments, using the last 8 bits of the container IP is a common approach, but note:
- IPs can collide (across different subnets)
- A Pod's IP changes after a restart, so two Pods may briefly use the same worker ID at the same time

Recommended approaches:
1. Allocate worker IDs with Redis `INCR`: a Pod takes a number when it starts
2. Coordinate worker ID allocation with Zookeeper/etcd

### Snowflake ID vs UUID as an InnoDB primary key

| Property | Snowflake ID | UUIDv4 | UUIDv7 |
|------|---------|--------|--------|
| Insert order | Monotonically increasing | Random | Time-ordered |
| InnoDB B+ Tree insert | Append at the tail, fast | Page splits, slow | Append at the tail, fast |
| Index fragmentation | Low | High | Low |
| Readability | Timestamp can be parsed | Not readable | Timestamp can be parsed |
| Distributed uniqueness | Worker ID needs coordination | No coordination needed | No coordination needed |

**Conclusion**: Snowflake IDs outperform UUIDv4 on MySQL InnoDB; UUIDv7 (RFC 9562, available from JDK 26 as `UUID.ofEpochMillis(...)`; earlier versions need a library) is a better standardized alternative.

## Summary

The Snowflake algorithm is a classic solution for generating unique IDs in distributed systems, with these strengths:

### Core strengths
1. **Global uniqueness**: the 64-bit layout guarantees that IDs are globally unique
2. **High performance**: generated locally with no network dependency, and supports high concurrency
3. **Time ordering**: an ID contains a timestamp, so it has a natural time order
4. **Scalability**: supports multi-datacenter, multi-node deployment

### Where it fits
1. **High-concurrency systems**: e-commerce orders, user tracking, message IDs
2. **Distributed databases**: primary key generation when sharding databases and tables
3. **Microservices**: request IDs for inter-service communication
4. **Big data systems**: event tracking, log aggregation

### Caveats
1. **Clock dependency**: system clocks must stay in sync to avoid clock rollback
2. **Node management**: worker node IDs must be allocated and managed carefully
3. **Monitoring matters**: you need solid monitoring and alerting
4. **Fault handling**: various failure cases need handling

With the full walkthrough in this post, you should be able to deploy a Snowflake distributed ID generation system in an enterprise project and tune and customize it for your specific needs.

---

## References

- [Twitter Snowflake original paper](https://github.com/twitter-archive/snowflake)
- [Meituan Leaf distributed ID generation system (in Chinese)](https://tech.meituan.com/2017/04/21/mt-leaf.html)
- [Baidu UidGenerator](https://github.com/baidu/uid-generator)
- [Spring Boot official documentation](https://spring.io/projects/spring-boot)
- [Micrometer metrics framework](https://micrometer.io/)
