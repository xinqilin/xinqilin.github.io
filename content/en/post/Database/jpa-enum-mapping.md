---
title: "JPA Enum Mapping: STRING vs ORDINAL, AttributeConverter, and Lessons Learned"
description: "Should a JPA Enum column store the name or the ordinal? Compares STRING and ORDINAL in @Enumerated, a custom AttributeConverter, and a generic converter, and covers status history tracking, indexing, query optimization, testing, and pitfalls."
sourceHash: "eb4145527b4a"
---

## Overview

In enterprise application development, an Enum is an ideal way to represent a finite set of states, such as order status, user role, or review status. This post covers how to handle Enum types effectively in JPA/Hibernate, including the mapping strategies, performance considerations, and practical scenarios.

## Basic Enum mapping

### 1. The @Enumerated annotation

JPA provides the `@Enumerated` annotation for Enum mapping and supports two strategies:

#### EnumType.ORDINAL (numeric mapping)

```java
// Define the status enum
public enum OrderStatus {
    PENDING,    // 0
    CONFIRMED,  // 1
    SHIPPED,    // 2
    DELIVERED,  // 3
    CANCELLED   // 4
}

// Use it in the entity class
@Entity
@Table(name = "orders")
public class Order {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @Enumerated(EnumType.ORDINAL)
    @Column(name = "status", nullable = false)
    private OrderStatus status = OrderStatus.PENDING;
    
    // Other properties...
}
```

**Database storage**:
```sql
CREATE TABLE orders (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    status TINYINT NOT NULL DEFAULT 0,
    -- other columns
);

-- Stored values: 0=PENDING, 1=CONFIRMED, 2=SHIPPED, 3=DELIVERED, 4=CANCELLED
```

#### EnumType.STRING (string mapping)

```java
@Entity
@Table(name = "orders")
public class Order {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @Enumerated(EnumType.STRING)
    @Column(name = "status", length = 20, nullable = false)
    private OrderStatus status = OrderStatus.PENDING;
    
    // Other properties...
}
```

**Database storage**:
```sql
CREATE TABLE orders (
    id BIGINT PRIMARY KEY AUTO_INCREMENT,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    -- other columns
);

-- Stored values: 'PENDING', 'CONFIRMED', 'SHIPPED', 'DELIVERED', 'CANCELLED'
```

### 2. Comparing the mapping strategies

| Property | ORDINAL | STRING |
|------|---------|--------|
| **Storage space** | Small (1-4 bytes) | Large (string length) |
| **Readability** | Poor (numbers) | Good (text) |
| **Risk when reordering** | High (breaking) | None |
| **Adding constants** | Append only | Anywhere |
| **Database queries** | Fast | Slower |
| **Debugging** | Hard | Easy |

**Recommendation**: use `EnumType.STRING` in production, because it is easier to maintain and more readable.

## Advanced Enum handling

### 1. Custom Enum values

When you need more meaningful database values, you can add custom properties to the Enum:

```java
public enum OrderStatus {
    PENDING("PND", "Order pending"),
    CONFIRMED("CNF", "Order confirmed"),
    SHIPPED("SHP", "Item shipped"),
    DELIVERED("DLV", "Item delivered"),
    CANCELLED("CXL", "Order canceled");
    
    private final String code;
    private final String description;
    
    OrderStatus(String code, String description) {
        this.code = code;
        this.description = description;
    }
    
    public String getCode() {
        return code;
    }
    
    public String getDescription() {
        return description;
    }
    
    // Look up an Enum by code
    public static OrderStatus fromCode(String code) {
        return Arrays.stream(values())
            .filter(status -> status.code.equals(code))
            .findFirst()
            .orElseThrow(() -> new IllegalArgumentException("Unknown order status code: " + code));
    }
    
    // Get all codes
    public static List<String> getAllCodes() {
        return Arrays.stream(values())
            .map(OrderStatus::getCode)
            .collect(Collectors.toList());
    }
}
```

### 2. Custom AttributeConverter

Use the `@Converter` annotation from JPA 2.1 to implement a custom conversion:

```java
@Converter(autoApply = true)
public class OrderStatusConverter implements AttributeConverter<OrderStatus, String> {
    
    @Override
    public String convertToDatabaseColumn(OrderStatus orderStatus) {
        if (orderStatus == null) {
            return null;
        }
        return orderStatus.getCode();
    }
    
    @Override
    public OrderStatus convertToEntityAttribute(String code) {
        if (code == null || code.isEmpty()) {
            return null;
        }
        return OrderStatus.fromCode(code);
    }
}
```

**Using it in the entity class**:
```java
@Entity
@Table(name = "orders")
public class Order {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @Convert(converter = OrderStatusConverter.class)
    @Column(name = "status", length = 3, nullable = false)
    private OrderStatus status = OrderStatus.PENDING;
    
    // Other properties...
}
```

**Resulting database storage**:
```sql
-- Stored values: 'PND', 'CNF', 'SHP', 'DLV', 'CXL'
INSERT INTO orders (status) VALUES ('PND');
```

### 3. A generic Enum converter

Create a generic base class for Enum converters:

```java
public interface CodedEnum {
    String getCode();
    
    static <T extends Enum<T> & CodedEnum> T fromCode(Class<T> enumClass, String code) {
        return Arrays.stream(enumClass.getEnumConstants())
            .filter(e -> e.getCode().equals(code))
            .findFirst()
            .orElseThrow(() -> new IllegalArgumentException(
                "Unknown " + enumClass.getSimpleName() + " code: " + code));
    }
}

// Generic converter base class
public abstract class CodedEnumConverter<T extends Enum<T> & CodedEnum> 
    implements AttributeConverter<T, String> {
    
    private final Class<T> enumClass;
    
    protected CodedEnumConverter(Class<T> enumClass) {
        this.enumClass = enumClass;
    }
    
    @Override
    public String convertToDatabaseColumn(T attribute) {
        return attribute != null ? attribute.getCode() : null;
    }
    
    @Override
    public T convertToEntityAttribute(String dbData) {
        return dbData != null ? CodedEnum.fromCode(enumClass, dbData) : null;
    }
}
```

**Concrete implementation**:
```java
// Implement the CodedEnum interface
public enum Priority implements CodedEnum {
    LOW("L"), MEDIUM("M"), HIGH("H"), URGENT("U");
    
    private final String code;
    
    Priority(String code) {
        this.code = code;
    }
    
    @Override
    public String getCode() {
        return code;
    }
}

// Concrete converter
@Converter(autoApply = true)
public class PriorityConverter extends CodedEnumConverter<Priority> {
    public PriorityConverter() {
        super(Priority.class);
    }
}
```

## Complex scenarios

### 1. Designing a multi-state Enum

Design an Enum that carries the state transition logic:

```java
public enum OrderStatus implements CodedEnum {
    
    DRAFT("DFT", "Draft", Set.of()),
    PENDING("PND", "Pending", Set.of(DRAFT)),
    CONFIRMED("CNF", "Confirmed", Set.of(PENDING)),
    PAID("PAD", "Paid", Set.of(CONFIRMED)),
    SHIPPED("SHP", "Shipped", Set.of(PAID)),
    DELIVERED("DLV", "Delivered", Set.of(SHIPPED)),
    CANCELLED("CXL", "Canceled", Set.of(DRAFT, PENDING, CONFIRMED, PAID)),
    REFUNDED("RFD", "Refunded", Set.of(PAID, SHIPPED, DELIVERED));
    
    private final String code;
    private final String description;
    private final Set<OrderStatus> allowedPreviousStatuses;
    
    OrderStatus(String code, String description, Set<OrderStatus> allowedPreviousStatuses) {
        this.code = code;
        this.description = description;
        this.allowedPreviousStatuses = allowedPreviousStatuses;
    }
    
    @Override
    public String getCode() {
        return code;
    }
    
    public String getDescription() {
        return description;
    }
    
    // Check whether a status transition is valid
    public boolean canTransitionFrom(OrderStatus currentStatus) {
        return allowedPreviousStatuses.contains(currentStatus);
    }
    
    // Get the statuses that can be transitioned to
    public Set<OrderStatus> getNextPossibleStatuses() {
        return Arrays.stream(values())
            .filter(status -> status.canTransitionFrom(this))
            .collect(Collectors.toSet());
    }
    
    // Check whether this is a final status
    public boolean isFinalStatus() {
        return this == DELIVERED || this == CANCELLED || this == REFUNDED;
    }
    
    // Check whether it can be canceled
    public boolean isCancellable() {
        return CANCELLED.canTransitionFrom(this);
    }
}
```

### 2. Integrating business logic

Integrate the status transition logic in the service layer:

```java
@Service
@Transactional
public class OrderService {
    
    @Autowired
    private OrderRepository orderRepository;
    
    @Autowired
    private OrderStatusHistoryService statusHistoryService;
    
    public void updateOrderStatus(Long orderId, OrderStatus newStatus, String reason) {
        Order order = orderRepository.findById(orderId)
            .orElseThrow(() -> new EntityNotFoundException("Order not found: " + orderId));
        
        OrderStatus currentStatus = order.getStatus();
        
        // Validate the status transition
        if (!newStatus.canTransitionFrom(currentStatus)) {
            throw new IllegalStateException(String.format(
                "Cannot transition from %s to %s", 
                currentStatus.getDescription(), 
                newStatus.getDescription()
            ));
        }
        
        // Update the status
        order.setStatus(newStatus);
        order.setLastModified(LocalDateTime.now());
        
        // Record the status change history
        statusHistoryService.recordStatusChange(orderId, currentStatus, newStatus, reason);
        
        // Trigger the related business logic
        handleStatusChange(order, currentStatus, newStatus);
        
        orderRepository.save(order);
    }
    
    private void handleStatusChange(Order order, OrderStatus from, OrderStatus to) {
        switch (to) {
            case CONFIRMED:
                // Send the confirmation email
                emailService.sendOrderConfirmation(order);
                break;
            case SHIPPED:
                // Send the shipping notification
                emailService.sendShippingNotification(order);
                // Decrease stock
                inventoryService.decreaseStock(order.getItems());
                break;
            case DELIVERED:
                // Send the delivery notification
                emailService.sendDeliveryNotification(order);
                break;
            case CANCELLED:
                // Restore stock
                inventoryService.restoreStock(order.getItems());
                // Process the refund
                if (from == OrderStatus.PAID) {
                    paymentService.processRefund(order);
                }
                break;
        }
    }
    
    // Query by multiple statuses
    public List<Order> findOrdersByStatuses(Set<OrderStatus> statuses) {
        return orderRepository.findByStatusIn(statuses);
    }
    
    // Get orders that can be acted on
    public List<Order> findOrdersReadyForShipping() {
        return orderRepository.findByStatus(OrderStatus.PAID);
    }
}
```

### 3. Tracking status history

Create a status change history table:

```java
@Entity
@Table(name = "order_status_history")
public class OrderStatusHistory {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @Column(name = "order_id", nullable = false)
    private Long orderId;
    
    @Convert(converter = OrderStatusConverter.class)
    @Column(name = "from_status", length = 3)
    private OrderStatus fromStatus;
    
    @Convert(converter = OrderStatusConverter.class)
    @Column(name = "to_status", length = 3, nullable = false)
    private OrderStatus toStatus;
    
    @Column(name = "reason", length = 500)
    private String reason;
    
    @Column(name = "changed_by")
    private String changedBy;
    
    @Column(name = "changed_at", nullable = false)
    private LocalDateTime changedAt;
    
    // Constructors, getters, setters...
}
```

### 4. Repository query methods

```java
@Repository
public interface OrderRepository extends JpaRepository<Order, Long> {
    
    // Basic status queries
    List<Order> findByStatus(OrderStatus status);
    
    List<Order> findByStatusIn(Collection<OrderStatus> statuses);
    
    List<Order> findByStatusNot(OrderStatus status);
    
    // Compound queries
    List<Order> findByStatusAndCreatedAtBetween(
        OrderStatus status, 
        LocalDateTime start, 
        LocalDateTime end
    );
    
    // Statistics query
    @Query("SELECT o.status, COUNT(o) FROM Order o GROUP BY o.status")
    List<Object[]> countOrdersByStatus();
    
    // Custom query
    @Query("SELECT o FROM Order o WHERE o.status IN :statuses AND o.totalAmount > :minAmount")
    List<Order> findHighValueOrdersByStatuses(
        @Param("statuses") Collection<OrderStatus> statuses,
        @Param("minAmount") BigDecimal minAmount
    );
    
    // Native SQL query
    @Query(value = "SELECT * FROM orders WHERE status IN :statusCodes AND DATE(created_at) = CURDATE()", 
           nativeQuery = true)
    List<Order> findTodayOrdersByStatusCodes(@Param("statusCodes") Collection<String> statusCodes);
}
```

## Performance optimization

### 1. Index design

```sql
-- Index on the status column
CREATE INDEX idx_orders_status ON orders(status);

-- Composite index
CREATE INDEX idx_orders_status_created ON orders(status, created_at);

-- Partial index (for specific statuses)
CREATE INDEX idx_orders_active_status ON orders(status) 
WHERE status IN ('PND', 'CNF', 'PAD', 'SHP');
```

### 2. Query optimization

```java
@Service
public class OrderQueryService {
    
    // Dynamic queries with Specification
    public Page<Order> findOrdersWithCriteria(OrderSearchCriteria criteria, Pageable pageable) {
        return orderRepository.findAll(Specification
            .where(hasStatus(criteria.getStatuses()))
            .and(createdBetween(criteria.getStartDate(), criteria.getEndDate()))
            .and(hasCustomer(criteria.getCustomerId())), 
            pageable);
    }
    
    private static Specification<Order> hasStatus(Set<OrderStatus> statuses) {
        return (root, query, cb) -> 
            statuses == null || statuses.isEmpty() ? 
            cb.conjunction() : 
            root.get("status").in(statuses);
    }
    
    // Cache frequently used statistics
    @Cacheable("orderStatusStats")
    public Map<OrderStatus, Long> getOrderStatusStatistics() {
        List<Object[]> results = orderRepository.countOrdersByStatus();
        return results.stream()
            .collect(Collectors.toMap(
                row -> (OrderStatus) row[0], 
                row -> (Long) row[1]
            ));
    }
}
```

### 3. Caching strategy

```java
@Service
public class OrderStatusCacheService {
    
    private final Cache<String, List<Order>> orderCache;
    
    public OrderStatusCacheService() {
        this.orderCache = Caffeine.newBuilder()
            .maximumSize(1000)
            .expireAfterWrite(Duration.ofMinutes(5))
            .build();
    }
    
    public List<Order> getCachedOrdersByStatus(OrderStatus status) {
        return orderCache.get(status.getCode(), 
            code -> orderRepository.findByStatus(status));
    }
    
    @EventListener
    public void handleOrderStatusChanged(OrderStatusChangedEvent event) {
        // Evict the related cache entries
        orderCache.invalidate(event.getOldStatus().getCode());
        orderCache.invalidate(event.getNewStatus().getCode());
    }
}
```

## Testing strategy

### 1. Unit tests

```java
@ExtendWith(MockitoExtension.class)
class OrderServiceTest {
    
    @Mock
    private OrderRepository orderRepository;
    
    @Mock
    private OrderStatusHistoryService statusHistoryService;
    
    @InjectMocks
    private OrderService orderService;
    
    @Test
    void testValidStatusTransition() {
        // Given
        Order order = createOrderWithStatus(OrderStatus.PENDING);
        when(orderRepository.findById(1L)).thenReturn(Optional.of(order));
        
        // When
        orderService.updateOrderStatus(1L, OrderStatus.CONFIRMED, "Customer confirmed");
        
        // Then
        assertEquals(OrderStatus.CONFIRMED, order.getStatus());
        verify(statusHistoryService).recordStatusChange(
            eq(1L), eq(OrderStatus.PENDING), eq(OrderStatus.CONFIRMED), eq("Customer confirmed"));
    }
    
    @Test
    void testInvalidStatusTransition() {
        // Given
        Order order = createOrderWithStatus(OrderStatus.DELIVERED);
        when(orderRepository.findById(1L)).thenReturn(Optional.of(order));
        
        // When & Then
        assertThatThrownBy(() -> 
            orderService.updateOrderStatus(1L, OrderStatus.PENDING, "Invalid transition"))
            .isInstanceOf(IllegalStateException.class)
            .hasMessageContaining("Cannot transition from");
    }
    
    @Test
    void testOrderStatusEnumProperties() {
        // Test the status transition logic
        assertTrue(OrderStatus.CONFIRMED.canTransitionFrom(OrderStatus.PENDING));
        assertFalse(OrderStatus.PENDING.canTransitionFrom(OrderStatus.DELIVERED));
        
        // Test final statuses
        assertTrue(OrderStatus.DELIVERED.isFinalStatus());
        assertFalse(OrderStatus.PENDING.isFinalStatus());
        
        // Test cancelable statuses
        assertTrue(OrderStatus.PENDING.isCancellable());
        assertFalse(OrderStatus.DELIVERED.isCancellable());
    }
}
```

### 2. Integration tests

```java
@SpringBootTest
@TestPropertySource(properties = "spring.jpa.hibernate.ddl-auto=create-drop")
class OrderStatusIntegrationTest {
    
    @Autowired
    private OrderService orderService;
    
    @Autowired
    private OrderRepository orderRepository;
    
    @Test
    @Transactional
    void testCompleteOrderWorkflow() {
        // Create the order
        Order order = createTestOrder();
        order = orderRepository.save(order);
        
        // Confirm the order
        orderService.updateOrderStatus(order.getId(), OrderStatus.CONFIRMED, "Auto-confirmed");
        
        // Pay
        orderService.updateOrderStatus(order.getId(), OrderStatus.PAID, "Paid by credit card");
        
        // Ship
        orderService.updateOrderStatus(order.getId(), OrderStatus.SHIPPED, "Shipped by carrier");
        
        // Deliver
        orderService.updateOrderStatus(order.getId(), OrderStatus.DELIVERED, "Signed for by customer");
        
        // Verify the final status
        Order finalOrder = orderRepository.findById(order.getId()).orElseThrow();
        assertEquals(OrderStatus.DELIVERED, finalOrder.getStatus());
    }
    
    @Test
    void testDatabaseEnumPersistence() {
        // Test that the Enum value is stored and read back correctly
        Order order = createTestOrder();
        order.setStatus(OrderStatus.CONFIRMED);
        order = orderRepository.save(order);
        
        // Clear the JPA cache
        orderRepository.flush();
        entityManager.clear();
        
        // Read it again
        Order reloadedOrder = orderRepository.findById(order.getId()).orElseThrow();
        assertEquals(OrderStatus.CONFIRMED, reloadedOrder.getStatus());
    }
}
```

## Best practices and recommendations

### 1. Design principles

```java
// ✅ Good practice: use meaningful names and descriptions
public enum UserRole implements CodedEnum {
    ADMIN("ADM", "System administrator", Set.of("*")),
    MANAGER("MGR", "Department manager", Set.of("USER_MANAGE", "REPORT_VIEW")),
    USER("USR", "Regular user", Set.of("PROFILE_EDIT"));
    
    private final String code;
    private final String description;
    private final Set<String> permissions;
    
    // Constructor and methods...
}

// ❌ Avoid: enums that are too terse or unclear
public enum Status {
    A, B, C, D  // unclear meaning
}
```

### 2. Version management strategy

```java
// An Enum design that stays backward compatible
public enum OrderStatus implements CodedEnum {
    
    // New versions can safely add new statuses
    PENDING("PND", "Pending"),
    CONFIRMED("CNF", "Confirmed"),
    SHIPPED("SHP", "Shipped"),
    DELIVERED("DLV", "Delivered"),
    CANCELLED("CXL", "Canceled"),
    
    // New statuses (backward compatible)
    PARTIAL_SHIPPED("PSH", "Partially shipped"),  // added in v2.0
    RETURNED("RET", "Returned");                  // added in v2.1
    
    // A safety net for unknown statuses
    public static OrderStatus fromCodeSafely(String code, OrderStatus defaultValue) {
        try {
            return fromCode(code);
        } catch (IllegalArgumentException e) {
            logger.warn("Encountered unknown order status code: {}, using default: {}", code, defaultValue);
            return defaultValue;
        }
    }
}
```

### 3. Internationalization support

```java
@Component
public class OrderStatusI18nService {
    
    @Autowired
    private MessageSource messageSource;
    
    public String getLocalizedDescription(OrderStatus status, Locale locale) {
        String key = "order.status." + status.name().toLowerCase();
        return messageSource.getMessage(key, null, status.getDescription(), locale);
    }
    
    public Map<OrderStatus, String> getAllLocalizedStatuses(Locale locale) {
        return Arrays.stream(OrderStatus.values())
            .collect(Collectors.toMap(
                status -> status,
                status -> getLocalizedDescription(status, locale)
            ));
    }
}
```

## Monitoring and maintenance

### 1. Monitoring the status distribution

```java
@Component
public class OrderStatusMetrics {
    
    private final MeterRegistry meterRegistry;
    private final OrderRepository orderRepository;
    
    public OrderStatusMetrics(MeterRegistry meterRegistry, OrderRepository orderRepository) {
        this.meterRegistry = meterRegistry;
        this.orderRepository = orderRepository;
        
        // Register the metric
        Gauge.builder("orders.by.status")
            .description("Order status distribution")
            .tag("status", "all")
            .register(meterRegistry, this, OrderStatusMetrics::getTotalOrderCount);
    }
    
    @EventListener
    public void handleOrderStatusChanged(OrderStatusChangedEvent event) {
        // Record the number of status transitions
        Counter.builder("order.status.transitions")
            .description("Number of order status transitions")
            .tag("from", event.getOldStatus().getCode())
            .tag("to", event.getNewStatus().getCode())
            .register(meterRegistry)
            .increment();
    }
    
    private double getTotalOrderCount() {
        return orderRepository.count();
    }
}
```

### 2. Performance monitoring

```java
@Aspect
@Component
public class OrderStatusPerformanceAspect {
    
    @Around("execution(* com.example.service.OrderService.updateOrderStatus(..))")
    public Object measureStatusUpdate(ProceedingJoinPoint joinPoint) throws Throwable {
        Timer.Sample sample = Timer.start(meterRegistry);
        try {
            return joinPoint.proceed();
        } finally {
            sample.stop(Timer.builder("order.status.update.duration")
                .description("Order status update duration")
                .register(meterRegistry));
        }
    }
}
```

## Summary

Handling Enums in JPA is an important skill in enterprise application development. From this post we learned:

### Key points

1. **Choose an appropriate mapping strategy**: in production, use `EnumType.STRING` or a custom converter
2. **Design an extensible Enum**: think about future needs and support state transition logic
3. **Performance optimization**: use indexes, caching, and query optimization sensibly
4. **Complete tests**: cover both the state transition logic and persistence
5. **Monitoring and maintenance**: set up appropriate monitoring

### Practical recommendations

- For simple statuses, use the basic `@Enumerated(EnumType.STRING)`
- For complex business logic, implement the `CodedEnum` interface and a custom converter
- Build state transition rules and a history tracking mechanism
- Consider internationalization and backward compatibility
- Apply appropriate monitoring and performance optimization strategies

Handling Enum types correctly not only makes the code more readable and maintainable, but also keeps the data consistent and the business logic correct.

## Lessons learned

### `EnumType.STRING` vs `EnumType.ORDINAL`
`ORDINAL` (the default) stores the enum index (0, 1, 2...). Once the enum order changes, all existing data maps to the wrong constants, with no compile-time error. **Always use `STRING` in production**.

### PostgreSQL Native Enum
PostgreSQL has a native `CREATE TYPE status AS ENUM (...)` type. Hibernate 6 supports it through `@JdbcTypeCode(SqlTypes.NAMED_ENUM)`, but a Flyway migration needs special care with the order in which enum values are added (PostgreSQL enum values can only be added at the end or at a specified position, and cannot be removed).

## Version history

| Version | Change |
|------|------|
| JPA 2.0 | `@Enumerated(EnumType.STRING/ORDINAL)` |
| Hibernate 6.0 | More flexible `AttributeConverter`; `@JdbcTypeCode` supports DB native enums |
| Spring Data JPA 3.0 | Integrated with Hibernate 6, better automatic conversion |

## Comparing the alternatives

| Option | Pros | Cons |
|------|------|------|
| `@Enumerated(STRING)` | Simple, readable | No constraint on the DB side, any string can be stored |
| `AttributeConverter` | Fully custom mapping (including abbreviations) | Convert/revert must be hand-written |
| PostgreSQL native enum | Strong constraint at the DB level | Not portable, more complex migration |

## References

- [JPA 2.2 Specification](https://jcp.org/en/jsr/detail?id=338)
- [Hibernate ORM Documentation](https://hibernate.org/orm/documentation/)
- [Spring Data JPA Reference](https://docs.spring.io/spring-data/jpa/docs/current/reference/html/)
- [Java Enum Best Practices](https://docs.oracle.com/javase/tutorial/java/javaOO/enum.html)
- [Database Design Patterns](https://martinfowler.com/eaaCatalog/)