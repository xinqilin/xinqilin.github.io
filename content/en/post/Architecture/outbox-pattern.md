---
title: "Outbox Pattern: Saving Data and Events in One Local Transaction"
description: "Why dual-writing to a database and Kafka breaks, and how the Outbox Pattern fixes it with one local transaction. Covers a Polling publisher, Debezium CDC, at-least-once delivery with idempotent consumers, and Spring Modulith's built-in support."
sourceHash: "fb222e280615"
---

> This post covers how to implement an Outbox (Polling, Debezium CDC, Spring Modulith). For where the Outbox sits in a cross-service flow and how it works with a Saga, see [Part 7-3 Sagas and the Outbox Pattern](/en/post/systemdesign/saga-outbox/) in the System Design series.

## The problem: dual-write

In a microservice, one business operation often needs to:

1. Write to the database (persist the order)
2. Publish an event to Kafka (notify downstream services)

These two actions **cannot share one ACID transaction** (the database and Kafka are two different resource managers):

```java
// Dangerous dual-write: the two operations are not atomic
@Transactional
public void createOrder(CreateOrderCommand cmd) {
    Order order = orderRepository.save(new Order(cmd));  // DB write succeeds
    kafkaTemplate.send("order.created", new OrderCreatedEvent(order)); // What if this fails?
    // The DB has committed, but the Kafka event was not sent → downstream never learns about this order
}
```

### Possible failure scenarios

```
Scenario A: DB succeeds, Kafka fails
  → the order exists, but downstream never got the event; the data is inconsistent

Scenario B: Kafka succeeds, DB rolls back
  → downstream processed an order that does not exist

Scenario C: the application crashes between the two operations
  → same as scenario A or B
```

```diagram
title: Write to the database, and publish an event
row: S Order service | DB Database
row: K Kafka | D Downstream
step: One operation, two systems
  Creating an order means writing to the database and also publishing an order.created event to notify downstream. The database and Kafka are two different resource managers, so they cannot share one ACID transaction.
S -> DB: write order
S -> K: order.created
K -> D: notify
step: Scenario A: database succeeds, Kafka fails
  The order is committed, but the event is never sent. Downstream never learns about this order, and the two sides stay inconsistent from then on.
S -> DB: committed [ok]
S -> K: send failed [danger]
note D: Never got the order [danger]
step: Scenario B: Kafka succeeds, database rolls back
  The event has been sent, but the database transaction rolled back. Downstream processed an order that does not exist.
S -> K: sent
K -> D: process order
S -> DB: rolled back [danger]
note D: The order never existed [danger]
step: Scenario C: crash between the two steps
  The application crashes between the two actions. The result is scenario A or B, depending on which step it stopped at.
note S: Crash between steps [danger]
step: Outbox: write in the same transaction
  Write the event and the order in the same database transaction, so the database's ACID guarantees they succeed or fail together. A separate publisher then sends the event to Kafka asynchronously.
S -> DB: order + event [ok]
note DB: Same transaction [ok]
DB -> K: Publisher relays
K -> D: notify
```

---

## The Outbox Pattern solution

The core idea: **write the event record in the same DB transaction as the business data**, so the DB's ACID guarantees make the two atomic. A separate publisher then publishes the event to Kafka asynchronously.

```
┌──────────────────────────────────────────────────────┐
│  Same DB transaction                                 │
│                                                      │
│  INSERT INTO orders (...)                            │
│  INSERT INTO outbox_events (payload, status='PENDING')│
│                                                      │
└──────────────────────────────────────────────────────┘
          │
          │ Separate publisher (asynchronous)
          ▼
    ┌───────────┐       ┌─────────────────┐
    │  outbox   │──────►│  Kafka Topic    │
    │  events   │       │  order.created  │
    └───────────┘       └─────────────────┘
```

---

## Database schema

```sql
CREATE TABLE outbox_events (
    id             BIGINT PRIMARY KEY AUTO_INCREMENT,
    aggregate_type VARCHAR(64)  NOT NULL,  -- e.g. 'Order'
    aggregate_id   VARCHAR(64)  NOT NULL,  -- e.g. '12345'
    event_type     VARCHAR(128) NOT NULL,  -- e.g. 'OrderCreatedEvent'
    payload        JSON         NOT NULL,
    status         ENUM('PENDING', 'SENT') DEFAULT 'PENDING',
    created_at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at        DATETIME,
    INDEX idx_status_created (status, created_at)
);
```

The composite index on `status` + `created_at` lets the Polling publisher run `WHERE status = 'PENDING' ORDER BY created_at` efficiently.

---

## Writing to the outbox in the business layer

```java
@Service
public class OrderService {

    private final OrderRepository orderRepository;
    private final OutboxEventRepository outboxRepository;
    private final ObjectMapper objectMapper;

    @Transactional
    public Order createOrder(CreateOrderCommand cmd) {
        Order order = new Order(cmd.userId(), cmd.productId(), cmd.quantity());
        Order saved = orderRepository.save(order);

        // Write to the outbox in the same transaction
        String payload = objectMapper.writeValueAsString(
            new OrderCreatedPayload(saved.getId(), saved.getUserId(), saved.getProductId())
        );
        OutboxEvent event = new OutboxEvent(
            "Order",
            String.valueOf(saved.getId()),
            "OrderCreatedEvent",
            payload
        );
        outboxRepository.save(event);

        return saved;
    }
}
```

```java
@Entity
@Table(name = "outbox_events")
public class OutboxEvent {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;

    private String aggregateType;
    private String aggregateId;
    private String eventType;

    @Column(columnDefinition = "JSON")
    private String payload;

    @Enumerated(EnumType.STRING)
    private EventStatus status = EventStatus.PENDING;

    private LocalDateTime createdAt = LocalDateTime.now();
    private LocalDateTime sentAt;

    protected OutboxEvent() {}

    public OutboxEvent(String aggregateType, String aggregateId,
                       String eventType, String payload) {
        this.aggregateType = aggregateType;
        this.aggregateId = aggregateId;
        this.eventType = eventType;
        this.payload = payload;
    }

    public void markSent() {
        this.status = EventStatus.SENT;
        this.sentAt = LocalDateTime.now();
    }
}

enum EventStatus { PENDING, SENT }
```

---

## Publisher option 1: Polling (simple)

```java
@Component
public class OutboxPollingPublisher {

    private final OutboxEventRepository outboxRepository;
    private final KafkaTemplate<String, String> kafkaTemplate;

    @Scheduled(fixedDelay = 5000)  // run every 5 seconds
    @Transactional
    public void publishPendingEvents() {
        List<OutboxEvent> events = outboxRepository
            .findTop100ByStatusOrderByCreatedAtAsc(EventStatus.PENDING);

        for (OutboxEvent event : events) {
            String topic = resolveTopicName(event.getEventType());
            try {
                // send() is asynchronous: mark SENT only after Kafka acknowledges, and always wait with a timeout
                kafkaTemplate.send(topic, event.getAggregateId(), event.getPayload())
                    .get(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted while publishing outbox event for " + event.getAggregateId(), e);
            } catch (ExecutionException | TimeoutException e) {
                // Throw so the whole batch rolls back: events already sent in it go back to PENDING and are sent again next time (at-least-once)
                throw new IllegalStateException("Failed to publish outbox event for " + event.getAggregateId(), e);
            }
            event.markSent();
            outboxRepository.save(event);
        }
    }

    private String resolveTopicName(String eventType) {
        return switch (eventType) {
            case "OrderCreatedEvent" -> "order.created";
            case "OrderCancelledEvent" -> "order.cancelled";
            default -> throw new IllegalArgumentException("Unknown event type: " + eventType);
        };
    }
}
```

```java
@Repository
public interface OutboxEventRepository extends JpaRepository<OutboxEvent, Long> {
    List<OutboxEvent> findTop100ByStatusOrderByCreatedAtAsc(EventStatus status);
}
```

**Drawbacks**: polling adds latency (up to 5 seconds), and frequent polling puts extra load on the DB.

---

## Publisher option 2: Debezium CDC (low latency)

Debezium watches the MySQL binlog and fires as soon as `outbox_events` gets a new record, so no polling is needed.

```yaml
# Start the Debezium connector with docker-compose
version: "3"
services:
  kafka-connect:
    image: debezium/connect:2.4
    environment:
      BOOTSTRAP_SERVERS: kafka:9092
      GROUP_ID: debezium-connect
      CONFIG_STORAGE_TOPIC: debezium_connect_configs
      OFFSET_STORAGE_TOPIC: debezium_connect_offsets
```

```json
// POST /connectors — create the Outbox connector
{
  "name": "outbox-connector",
  "config": {
    "connector.class": "io.debezium.connector.mysql.MySqlConnector",
    "database.hostname": "mysql",
    "database.port": "3306",
    "database.user": "debezium",
    "database.password": "dbz",
    "database.server.id": "184054",
    "topic.prefix": "myapp",
    "schema.history.internal.kafka.bootstrap.servers": "kafka:9092",
    "schema.history.internal.kafka.topic": "schema-changes.myapp",
    "table.include.list": "mydb.outbox_events",
    "transforms": "outbox",
    "transforms.outbox.type": "io.debezium.transforms.outbox.EventRouter",
    "transforms.outbox.table.field.event.key": "aggregate_id",
    "transforms.outbox.table.field.event.type": "event_type",
    "transforms.outbox.route.by.field": "aggregate_type"
  }
}
```

Debezium's EventRouter transform automatically:

- Picks the target Kafka topic from `aggregate_type` (`Order` → `outbox.event.Order`)
- Uses `aggregate_id` as the Kafka message key (events of the same aggregate stay ordered)
- Needs no `status` update in the DB after publishing; the offset is stored in Kafka

---

## At-least-once semantics and idempotency

The Outbox Pattern guarantees **at-least-once delivery**:

```
Publisher sends the event → Kafka acknowledges → update the outbox status to SENT
                                ↑
                      If the publisher crashes here,
                      the next poll resends the same event
```

Consumers must be **idempotent**:

```java
@KafkaListener(topics = "order.created")
public void handleOrderCreated(OrderCreatedEvent event) {
    // Idempotency check by event ID (or aggregate_id + event_type)
    if (processedEventRepository.existsById(event.getId())) {
        return; // Already processed, ignore the duplicate
    }
    inventoryService.reserve(event.getProductId(), event.getQuantity());
    processedEventRepository.save(new ProcessedEvent(event.getId()));
}
```

---

## Spring Modulith built-in support

Spring Modulith provides an Outbox mechanism out of the box:

```java
// Publish an application event (no direct Kafka call)
@Service
public class OrderService {

    private final ApplicationEventPublisher events;

    @Transactional
    public Order createOrder(CreateOrderCommand cmd) {
        Order order = orderRepository.save(...);
        events.publishEvent(new OrderCreatedEvent(order.getId())); // Spring event
        return order;
    }
}
```

```java
// Subscribe in another module; Spring Modulith writes the outbox automatically
@ApplicationModuleListener
public void onOrderCreated(OrderCreatedEvent event) {
    kafkaTemplate.send("order.created", event.toPayload());
}
```

Spring Modulith records events in the `application_module_events` table and guarantees at-least-once publishing, so you do not write the Outbox table or the publisher by hand.

---

## Comparing options

| Option | Complexity | Latency | Fits when |
|------|--------|------|---------|
| Polling publisher | Low | Seconds | Low traffic, latency is acceptable |
| Debezium CDC | Medium | Milliseconds | High throughput, low-latency needs |
| Spring Modulith | Low (framework does it) | Seconds | Existing Spring Modulith projects |
| 2PC (XA transaction) | High | High | Almost never used, poor performance |
| Saga | High | Medium | Complex multi-step flows |

---

## Summary

- **Dual-write is an anti-pattern in distributed systems**: a DB and an MQ cannot be made atomic.
- The Outbox Pattern uses the DB's ACID guarantees to make "business data + event record" atomic, then publishes asynchronously.
- Polling is simple to implement; CDC (Debezium) has low latency. Each fits different cases.
- Consumers must be idempotent, because at-least-once delivery can deliver duplicates.
