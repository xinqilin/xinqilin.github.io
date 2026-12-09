---
title: "Detecting and Fixing JPA N+1 Queries"
description: "Why the JPA N+1 problem happens and how to detect it, when to use JOIN FETCH, EntityGraph, or BatchSize, and the in-memory pagination trap when a collection fetch is combined with paging, with a decision tree and a comparison table."
sourceHash: "d88e1f8df7ad"
---

> Applies to: Spring Boot 3 and later (Hibernate 6 and later). For the full pagination approach, see [Spring Data JPA Pageable Pagination](/en/post/database/jpa-pagination/).

## What the N+1 problem is

After one SQL statement loads N `Order` rows, accessing the `items` of each `Order` makes Hibernate issue one more SQL statement per order to fetch its `OrderItem` rows, N+1 statements in total:

```
SELECT * FROM orders WHERE user_id = 1;        -- 1 query
SELECT * FROM order_items WHERE order_id = 10; -- N queries (one per Order)
SELECT * FROM order_items WHERE order_id = 11;
SELECT * FROM order_items WHERE order_id = 12;
...
```

The root cause is that `@OneToMany` is `LAZY` by default: the query fires only when the collection property is accessed, and accessing it inside a loop turns into N queries.

```java
@Entity
public class Order {
    @Id Long id;

    @OneToMany(mappedBy = "order", fetch = FetchType.LAZY)
    private List<OrderItem> items; // LAZY by default
}
```

```java
// Service layer: triggers N+1
List<Order> orders = orderRepository.findByUserId(userId);
orders.forEach(o -> process(o.getItems())); // Each getItems() call fires one SQL statement
```

```diagram
title: 3 orders, 4 SQL statements
actors: S OrderService | H Hibernate | DB MySQL
S -> H: findByUserId(1)
  The service loads all orders of user 1.
H -> DB: SELECT orders
  Hibernate issues the 1st SQL statement and gets 3 Order rows back. items is LAZY, so it is not loaded yet.
H --> S: 3 Orders
  The service gets the order list and starts processing it one by one with forEach.
S -> H: getItems()
  The first order's items are accessed, and the collection triggers its query at this very moment.
H -> DB: order_id = 10
  The 2nd SQL statement: fetch the OrderItem rows of order 10.
H -> DB: order_id = 11
  The loop moves to the next order, the 3rd statement. Every extra order costs one more database round trip.
H -> DB: order_id = 12 [danger]
  3 orders issue 1 + 3 SQL statements. With N orders it is N + 1, and the code looks as if it queried only once.
H -> DB: JOIN FETCH, 1 query [ok]
  Every fix cuts round trips: JOIN FETCH and @EntityGraph load Order and OrderItem together in one SQL statement; @BatchSize merges the N queries into a few IN queries.
```

---

## How to detect it

### Option 1: Hibernate Statistics

```yaml
spring:
  jpa:
    properties:
      hibernate:
        generate_statistics: true
logging:
  level:
    org.hibernate.stat: DEBUG
```

After startup, the log shows this at the end of every request:

```
Session Metrics {
  1234567 nanoseconds spent acquiring 1 JDBC connections;
  ...
  20 flushes as part of pre-partial-flush operations;
  52 JDBC statements executed
}
```

52 SQL statements from a single request is clearly abnormal.

### Option 2: P6Spy / datasource-proxy

Add `datasource-proxy` to intercept and count every SQL statement. It suits asserting the SQL count in a test environment:

```groovy
// build.gradle
testImplementation 'net.ttddyy:datasource-proxy:1.9'
```

```java
@Test
void should_loadOrdersWithItems_inSingleQuery() {
    QueryCountHolder.clear();

    List<Order> orders = orderRepository.findWithItemsByUserId(1L);
    orders.forEach(o -> assertThat(o.getItems()).isNotEmpty());

    QueryCount count = QueryCountHolder.getGrandTotal();
    assertThat(count.getSelect()).isEqualTo(1); // Only 1 SELECT allowed
}
```

### Option 3: @DataJpaTest + SQL assertions

```java
@DataJpaTest
@AutoConfigureTestDatabase(replace = NONE)
class OrderRepositoryTest {

    @Autowired
    private OrderRepository orderRepository;

    @Autowired
    private EntityManager em;

    @Test
    void no_n_plus_1_on_findWithItems() {
        SessionFactory sf = em.getEntityManagerFactory().unwrap(SessionFactory.class);
        Statistics stats = sf.getStatistics();
        stats.setStatisticsEnabled(true);
        stats.clear();

        orderRepository.findWithItemsByUserId(1L);

        assertThat(stats.getPrepareStatementCount()).isLessThanOrEqualTo(2);
    }
}
```

---

## Three fixes

### Fix 1: JOIN FETCH (JPQL)

```java
@Repository
public interface OrderRepository extends JpaRepository<Order, Long> {

    @Query("SELECT o FROM Order o JOIN FETCH o.items WHERE o.userId = :uid")
    List<Order> findWithItemsByUserId(@Param("uid") Long uid);

    // Multi-level associations
    @Query("SELECT o FROM Order o " +
           "JOIN FETCH o.items i " +
           "JOIN FETCH i.product " +
           "WHERE o.userId = :uid")
    List<Order> findWithItemsAndProducts(@Param("uid") Long uid);
}
```

A note on `DISTINCT`: when an Order has several OrderItems, the JOIN makes the same Order appear several times. Hibernate 5 needs `DISTINCT` to deduplicate at the Java level; since Hibernate 6, duplicates caused by `JOIN FETCH` are always removed in memory automatically, and the official documentation says explicitly that `DISTINCT` should no longer be used for this. Its only remaining effect is to add `DISTINCT` to the SQL, which makes the database do an extra deduplication, so none of the queries above use it.

**Limitation**: it cannot be combined with `Pageable` paging, because the paging is done in memory rather than in the database (see the trap below).

### Fix 2: @EntityGraph

```java
// Option 1: declare it directly on the Repository method
@EntityGraph(attributePaths = {"items", "items.product"})
List<Order> findByUserId(Long userId);

// Option 2: define a named graph on the Entity
@NamedEntityGraph(
    name = "Order.withItems",
    attributeNodes = @NamedAttributeNode(value = "items", subgraph = "items.product"),
    subgraphs = @NamedSubgraph(name = "items.product", attributeNodes = @NamedAttributeNode("product"))
)
@Entity
public class Order { ... }

// Repository
@EntityGraph("Order.withItems")
List<Order> findByUserId(Long userId);
```

`@EntityGraph` is essentially the same as `JOIN FETCH`, but it keeps the Repository interface cleaner and suits reusing the same fetch strategy across several methods.

### Fix 3: @BatchSize (Hibernate only)

```java
@Entity
public class Order {
    @OneToMany(mappedBy = "order")
    @BatchSize(size = 30)
    private List<OrderItem> items;
}
```

Instead of one SQL statement per Order, Hibernate now loads the items of 30 Orders at a time:

```sql
-- Originally 100 statements (N=100)
SELECT * FROM order_items WHERE order_id IN (1,2,...,30);
SELECT * FROM order_items WHERE order_id IN (31,32,...,60);
-- ...
-- Only 4 left (ceiling(100/30)=4)
```

**Pros**: no change to the Repository methods, and JPQL queries stay simple; works with paging.  
**Cons**: Hibernate only, so it stops working with another JPA implementation; it needs 2 or more queries (not a JOIN).

---

## Slice vs Page: the cost of the COUNT query

```java
// Page: Spring Data automatically appends a COUNT(*)
Page<Order> findByUserId(Long userId, Pageable pageable);
// Equivalent to:
// SELECT * FROM orders WHERE user_id = ? LIMIT ? OFFSET ?
// SELECT COUNT(*) FROM orders WHERE user_id = ?   <-- the extra one

// Slice: fetches one extra row to tell whether a next page exists, no COUNT
Slice<Order> findByUserId(Long userId, Pageable pageable);
```

- Need the total page count (pagination UI) → use `Page`
- Infinite scroll / only need "is there more" → use `Slice` and skip the COUNT query

For the full pagination approach (Specification, pagination DTOs, the performance problem of deep OFFSET paging, and keyset pagination), see [Spring Data JPA Pageable Pagination](/en/post/database/jpa-pagination/); for why keyset pagination is fast, see [Indexes and B+Trees](/en/post/systemdesign/index-btree/) in the System Design series.

---

## Trap: EntityGraph + Pageable = in-memory pagination

When `@EntityGraph` is combined with `Pageable`, Hibernate logs a warning:

```
HHH90003004: firstResult/maxResults specified with collection fetch; applying in memory
```

It means Hibernate **loads all the data into memory first and paginates afterwards**, which causes an OOM when the data set is large.

**The right fix**:

```java
// 1. Page the IDs first (no collection JOIN)
@Query("SELECT o.id FROM Order o WHERE o.userId = :uid")
Page<Long> findIdsByUserId(@Param("uid") Long uid, Pageable pageable);

// 2. JOIN FETCH by ID
@Query("SELECT o FROM Order o JOIN FETCH o.items WHERE o.id IN :ids")
List<Order> findWithItemsByIds(@Param("ids") List<Long> ids);

// Combine them in the service layer
Page<Long> idPage = orderRepository.findIdsByUserId(userId, pageable);
List<Order> orders = orderRepository.findWithItemsByIds(idPage.getContent());
```

`countQuery` does not solve this. It only decides how the `Page` total is computed (for example, the count does not need to JOIN the collection), while the data query still carries the collection `JOIN FETCH`, so the HHH90003004 in-memory pagination happens all the same. To avoid in-memory pagination, use the two-step query above, or drop the fetch and load the collection in batches with `@BatchSize`.

---

## Decision tree

```
Need paging?
├── Yes
│   ├── Does the collection association need JOIN FETCH?
│   │   ├── Yes → two-step query (IDs first, then JOIN FETCH)
│   │   └── No → @BatchSize + Page/Slice
│   └── No collection association → plain Page
└── No
    ├── Association depth <= 2 → JOIN FETCH / @EntityGraph
    ├── Association depth > 2 → several JOIN FETCH
    └── Do not want to change the JPQL → @BatchSize
```

---

## Summary

| Fix | Query count | Safe with paging | Readability | Best for |
|------|---------|---------|--------|---------|
| JOIN FETCH | 1 | Restricted | Medium | Small data sets, no paging |
| @EntityGraph | 1 | Same as above | High | Reused across many methods |
| @BatchSize | ceil(N/size) | Safe | High | Paging, Hibernate environments |
| Two-step query | 2 | Safe | Low | Large-data paging + JOIN FETCH |

There is no one-size-fits-all fix for N+1. Before choosing one, check whether there is paging, how much data there is, and how deep the associations go.

Further reading: how long a transaction that loads a lot of associated data at once should stay open, and how to pick the isolation level, are covered in [Transactions and Isolation Levels](/en/post/systemdesign/transaction-isolation/) in the System Design series.

## References

- Hibernate ORM — A Guide to Hibernate Query Language, Duplicate removal (since Hibernate 6, duplicate results from `join fetch` are removed automatically, so `distinct` should no longer be used): <https://github.com/hibernate/hibernate-orm/blob/main/documentation/src/main/asciidoc/querylanguage/index.adoc>
- Spring Data JPA Reference Documentation (`@EntityGraph`, `Page`, and `Slice`): <https://docs.spring.io/spring-data/jpa/reference/>
