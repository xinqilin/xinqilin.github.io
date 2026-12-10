---
title: "Spring Data JPA Pageable Pagination: Specification Queries, Slice, and Keyset Deep Paging"
description: "Implementing pagination with Spring Data JPA Pageable: dynamic queries with Specification, pagination DTOs, and a layered design, plus the performance problem of deep OFFSET paging and how Slice and keyset pagination solve it."
sourceHash: "0a1918c1afc0"
---

> Applies to: Spring Boot 3 and later (`jakarta.persistence`, Hibernate 6 and later). This is a long post. If you only want to fix pagination performance on large data sets, jump straight to [OFFSET pagination performance and alternatives](#offset-pagination-performance-and-alternatives); for the trap of JOIN FETCH combined with paging, see [Detecting and Fixing JPA N+1 Queries](/en/post/database/jpa-n-plus-1/).

## Overview

When you work with large amounts of data, paginated queries are indispensable. The Spring Data JPA `Pageable` interface carries the pagination parameters, and `Specification` builds the dynamic conditions. This post goes from the basic setup to a layered Service and Controller implementation, and then covers the performance problem of deep OFFSET paging and its alternatives.

### Core concepts

- **Pageable**: the pagination parameter interface; it defines the page size, page number, and sort rules
- **Page**: the pagination result interface; it holds the data and the paging information
- **Specification**: the query specification interface, used to build query conditions dynamically
- **Criteria API**: the standard type-safe query API of JPA

### Architectural advantages

1. **Type safety**: the Criteria API provides compile-time checking
2. **Dynamic queries**: SQL is built dynamically from the conditions
3. **Automatic counting**: a COUNT query is run automatically to compute the total
4. **Flexible sorting**: multi-column sorting is supported
5. **Performance optimization**: various optimization strategies are supported

## Basic configuration

### 1. Dependency setup

```xml
<!-- Spring Boot Starter Data JPA -->
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-data-jpa</artifactId>
</dependency>

<!-- Spring Boot Starter Web -->
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-web</artifactId>
</dependency>

<!-- Database Driver (MySQL as an example) -->
<dependency>
    <groupId>com.mysql</groupId>
    <artifactId>mysql-connector-j</artifactId>
    <scope>runtime</scope>
</dependency>

<!-- Spring Boot Starter Validation -->
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-validation</artifactId>
</dependency>
```

### 2. Entity class definition

```java
package com.example.pagination.entity;

import jakarta.persistence.*;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Email;
import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import java.time.LocalDateTime;

@Entity
@Table(name = "users", indexes = {
    @Index(name = "idx_username", columnList = "username"),
    @Index(name = "idx_email", columnList = "email"),
    @Index(name = "idx_status", columnList = "status"),
    @Index(name = "idx_created_at", columnList = "created_at")
})
public class User {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @NotBlank
    @Column(unique = true, nullable = false, length = 50)
    private String username;
    
    @NotBlank
    @Email
    @Column(unique = true, nullable = false, length = 100)
    private String email;
    
    @Column(name = "first_name", length = 50)
    private String firstName;
    
    @Column(name = "last_name", length = 50)
    private String lastName;
    
    @Enumerated(EnumType.STRING)
    @Column(nullable = false)
    private UserStatus status = UserStatus.ACTIVE;
    
    @Column(name = "age")
    private Integer age;
    
    @Column(name = "city", length = 100)
    private String city;
    
    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private LocalDateTime createdAt;
    
    @UpdateTimestamp
    @Column(name = "updated_at", nullable = false)
    private LocalDateTime updatedAt;
    
    // Constructors
    public User() {}
    
    public User(String username, String email, String firstName, String lastName) {
        this.username = username;
        this.email = email;
        this.firstName = firstName;
        this.lastName = lastName;
    }
    
    // Getters and Setters
    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    
    public String getEmail() { return email; }
    public void setEmail(String email) { this.email = email; }
    
    public String getFirstName() { return firstName; }
    public void setFirstName(String firstName) { this.firstName = firstName; }
    
    public String getLastName() { return lastName; }
    public void setLastName(String lastName) { this.lastName = lastName; }
    
    public UserStatus getStatus() { return status; }
    public void setStatus(UserStatus status) { this.status = status; }
    
    public Integer getAge() { return age; }
    public void setAge(Integer age) { this.age = age; }
    
    public String getCity() { return city; }
    public void setCity(String city) { this.city = city; }
    
    public LocalDateTime getCreatedAt() { return createdAt; }
    public LocalDateTime getUpdatedAt() { return updatedAt; }
}

enum UserStatus {
    ACTIVE, INACTIVE, SUSPENDED, DELETED
}
```

### 3. Repository interface

```java
package com.example.pagination.repository;

import com.example.pagination.entity.User;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import java.time.LocalDateTime;
import java.util.List;

@Repository
public interface UserRepository extends JpaRepository<User, Long>, JpaSpecificationExecutor<User> {
    
    // Basic paged query
    Page<User> findByStatus(UserStatus status, Pageable pageable);
    
    // Paged query with multiple conditions
    Page<User> findByStatusAndAgeGreaterThan(UserStatus status, Integer age, Pageable pageable);
    
    // Paged fuzzy query
    Page<User> findByUsernameContainingIgnoreCase(String username, Pageable pageable);
    
    // Time range query
    Page<User> findByCreatedAtBetween(LocalDateTime start, LocalDateTime end, Pageable pageable);
    
    // Custom paged query
    @Query("SELECT u FROM User u WHERE u.city = :city AND u.age BETWEEN :minAge AND :maxAge")
    Page<User> findByCityAndAgeBetween(@Param("city") String city, 
                                       @Param("minAge") Integer minAge, 
                                       @Param("maxAge") Integer maxAge, 
                                       Pageable pageable);
    
    // Paged native SQL query
    @Query(value = "SELECT * FROM users u WHERE u.email LIKE %:emailDomain%", 
           countQuery = "SELECT COUNT(*) FROM users u WHERE u.email LIKE %:emailDomain%",
           nativeQuery = true)
    Page<User> findByEmailDomain(@Param("emailDomain") String emailDomain, Pageable pageable);
    
    // Projection query (select only some columns)
    @Query("SELECT new com.example.pagination.dto.UserSummaryDto(u.id, u.username, u.email, u.status) " +
           "FROM User u WHERE u.status = :status")
    Page<UserSummaryDto> findUserSummariesByStatus(@Param("status") UserStatus status, Pageable pageable);
}
```

## Dynamic queries with Specification

### 1. Basic Specifications

```java
package com.example.pagination.specification;

import com.example.pagination.entity.User;
import com.example.pagination.entity.UserStatus;
import org.springframework.data.jpa.domain.Specification;

import jakarta.persistence.criteria.*;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

public class UserSpecification {
    
    /**
     * Fuzzy query by username
     */
    public static Specification<User> usernameContains(String username) {
        return (root, query, criteriaBuilder) -> {
            if (username == null || username.trim().isEmpty()) {
                return criteriaBuilder.conjunction();
            }
            return criteriaBuilder.like(
                criteriaBuilder.lower(root.get("username")), 
                "%" + username.toLowerCase() + "%"
            );
        };
    }
    
    /**
     * Fuzzy query by email
     */
    public static Specification<User> emailContains(String email) {
        return (root, query, criteriaBuilder) -> {
            if (email == null || email.trim().isEmpty()) {
                return criteriaBuilder.conjunction();
            }
            return criteriaBuilder.like(
                criteriaBuilder.lower(root.get("email")), 
                "%" + email.toLowerCase() + "%"
            );
        };
    }
    
    /**
     * Query by status
     */
    public static Specification<User> statusEquals(UserStatus status) {
        return (root, query, criteriaBuilder) -> {
            if (status == null) {
                return criteriaBuilder.conjunction();
            }
            return criteriaBuilder.equal(root.get("status"), status);
        };
    }
    
    /**
     * Query by age range
     */
    public static Specification<User> ageBetween(Integer minAge, Integer maxAge) {
        return (root, query, criteriaBuilder) -> {
            List<Predicate> predicates = new ArrayList<>();
            
            if (minAge != null) {
                predicates.add(criteriaBuilder.greaterThanOrEqualTo(root.get("age"), minAge));
            }
            if (maxAge != null) {
                predicates.add(criteriaBuilder.lessThanOrEqualTo(root.get("age"), maxAge));
            }
            
            return criteriaBuilder.and(predicates.toArray(new Predicate[0]));
        };
    }
    
    /**
     * Query by city
     */
    public static Specification<User> cityEquals(String city) {
        return (root, query, criteriaBuilder) -> {
            if (city == null || city.trim().isEmpty()) {
                return criteriaBuilder.conjunction();
            }
            return criteriaBuilder.equal(root.get("city"), city);
        };
    }
    
    /**
     * Query by creation time range
     */
    public static Specification<User> createdAtBetween(LocalDateTime startDate, LocalDateTime endDate) {
        return (root, query, criteriaBuilder) -> {
            List<Predicate> predicates = new ArrayList<>();
            
            if (startDate != null) {
                predicates.add(criteriaBuilder.greaterThanOrEqualTo(root.get("createdAt"), startDate));
            }
            if (endDate != null) {
                predicates.add(criteriaBuilder.lessThanOrEqualTo(root.get("createdAt"), endDate));
            }
            
            return criteriaBuilder.and(predicates.toArray(new Predicate[0]));
        };
    }
    
    /**
     * Compound query - by multiple conditions
     */
    public static Specification<User> withFilters(String username, String email, 
                                                  UserStatus status, Integer minAge, 
                                                  Integer maxAge, String city) {
        return Specification.where(usernameContains(username))
                .and(emailContains(email))
                .and(statusEquals(status))
                .and(ageBetween(minAge, maxAge))
                .and(cityEquals(city));
    }
    
    /**
     * Advanced query - supports OR conditions
     */
    public static Specification<User> searchByKeyword(String keyword) {
        return (root, query, criteriaBuilder) -> {
            if (keyword == null || keyword.trim().isEmpty()) {
                return criteriaBuilder.conjunction();
            }
            
            String likePattern = "%" + keyword.toLowerCase() + "%";
            
            return criteriaBuilder.or(
                criteriaBuilder.like(criteriaBuilder.lower(root.get("username")), likePattern),
                criteriaBuilder.like(criteriaBuilder.lower(root.get("email")), likePattern),
                criteriaBuilder.like(criteriaBuilder.lower(root.get("firstName")), likePattern),
                criteriaBuilder.like(criteriaBuilder.lower(root.get("lastName")), likePattern),
                criteriaBuilder.like(criteriaBuilder.lower(root.get("city")), likePattern)
            );
        };
    }
}
```

### 2. A dynamic Specification builder

```java
package com.example.pagination.specification;

import org.springframework.data.jpa.domain.Specification;

import jakarta.persistence.criteria.CriteriaBuilder;
import jakarta.persistence.criteria.Predicate;
import jakarta.persistence.criteria.Root;
import java.util.ArrayList;
import java.util.List;

public class DynamicSpecificationBuilder<T> {
    
    private List<Specification<T>> specifications = new ArrayList<>();
    
    public DynamicSpecificationBuilder<T> with(String field, String operation, Object value) {
        if (value != null) {
            specifications.add(createSpecification(field, operation, value));
        }
        return this;
    }
    
    public DynamicSpecificationBuilder<T> with(Specification<T> specification) {
        if (specification != null) {
            specifications.add(specification);
        }
        return this;
    }
    
    public Specification<T> build() {
        if (specifications.isEmpty()) {
            return null;
        }
        
        Specification<T> result = specifications.get(0);
        for (int i = 1; i < specifications.size(); i++) {
            result = Specification.where(result).and(specifications.get(i));
        }
        return result;
    }
    
    private Specification<T> createSpecification(String field, String operation, Object value) {
        return (root, query, criteriaBuilder) -> {
            switch (operation.toLowerCase()) {
                case "eq":
                case "equals":
                    return criteriaBuilder.equal(root.get(field), value);
                    
                case "ne":
                case "not_equals":
                    return criteriaBuilder.notEqual(root.get(field), value);
                    
                case "gt":
                case "greater_than":
                    return criteriaBuilder.greaterThan(root.get(field), (Comparable) value);
                    
                case "gte":
                case "greater_than_or_equal":
                    return criteriaBuilder.greaterThanOrEqualTo(root.get(field), (Comparable) value);
                    
                case "lt":
                case "less_than":
                    return criteriaBuilder.lessThan(root.get(field), (Comparable) value);
                    
                case "lte":
                case "less_than_or_equal":
                    return criteriaBuilder.lessThanOrEqualTo(root.get(field), (Comparable) value);
                    
                case "like":
                case "contains":
                    return criteriaBuilder.like(
                        criteriaBuilder.lower(root.get(field)), 
                        "%" + value.toString().toLowerCase() + "%"
                    );
                    
                case "starts_with":
                    return criteriaBuilder.like(
                        criteriaBuilder.lower(root.get(field)), 
                        value.toString().toLowerCase() + "%"
                    );
                    
                case "ends_with":
                    return criteriaBuilder.like(
                        criteriaBuilder.lower(root.get(field)), 
                        "%" + value.toString().toLowerCase()
                    );
                    
                case "in":
                    if (value instanceof List) {
                        return root.get(field).in((List<?>) value);
                    }
                    return criteriaBuilder.equal(root.get(field), value);
                    
                case "is_null":
                    return criteriaBuilder.isNull(root.get(field));
                    
                case "is_not_null":
                    return criteriaBuilder.isNotNull(root.get(field));
                    
                default:
                    throw new IllegalArgumentException("Unsupported operation: " + operation);
            }
        };
    }
}
```

## DTOs and pagination request handling

### 1. Pagination request DTO

```java
package com.example.pagination.dto;

import com.example.pagination.entity.UserStatus;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.Max;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;

import java.time.LocalDateTime;

public class UserPageRequest {
    
    @Min(value = 0, message = "Page number must not be less than 0")
    private int page = 0;
    
    @Min(value = 1, message = "Page size must not be less than 1")
    @Max(value = 100, message = "Page size must not exceed 100")
    private int size = 20;
    
    private String sortBy = "id";
    private String sortDirection = "DESC";
    
    // Query conditions
    private String username;
    private String email;
    private UserStatus status;
    private Integer minAge;
    private Integer maxAge;
    private String city;
    private String keyword; // keyword search
    private LocalDateTime startDate;
    private LocalDateTime endDate;
    
    // Constructors
    public UserPageRequest() {}
    
    public UserPageRequest(int page, int size) {
        this.page = page;
        this.size = size;
    }
    
    /**
     * Converts to a Pageable object
     */
    public Pageable toPageable() {
        Sort.Direction direction = Sort.Direction.fromString(sortDirection);
        Sort sort = Sort.by(direction, sortBy);
        return PageRequest.of(page, size, sort);
    }
    
    /**
     * Checks whether there are any query conditions
     */
    public boolean hasFilters() {
        return username != null || email != null || status != null ||
               minAge != null || maxAge != null || city != null ||
               keyword != null || startDate != null || endDate != null;
    }
    
    // Getters and Setters
    public int getPage() { return page; }
    public void setPage(int page) { this.page = page; }
    
    public int getSize() { return size; }
    public void setSize(int size) { this.size = size; }
    
    public String getSortBy() { return sortBy; }
    public void setSortBy(String sortBy) { this.sortBy = sortBy; }
    
    public String getSortDirection() { return sortDirection; }
    public void setSortDirection(String sortDirection) { this.sortDirection = sortDirection; }
    
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    
    public String getEmail() { return email; }
    public void setEmail(String email) { this.email = email; }
    
    public UserStatus getStatus() { return status; }
    public void setStatus(UserStatus status) { this.status = status; }
    
    public Integer getMinAge() { return minAge; }
    public void setMinAge(Integer minAge) { this.minAge = minAge; }
    
    public Integer getMaxAge() { return maxAge; }
    public void setMaxAge(Integer maxAge) { this.maxAge = maxAge; }
    
    public String getCity() { return city; }
    public void setCity(String city) { this.city = city; }
    
    public String getKeyword() { return keyword; }
    public void setKeyword(String keyword) { this.keyword = keyword; }
    
    public LocalDateTime getStartDate() { return startDate; }
    public void setStartDate(LocalDateTime startDate) { this.startDate = startDate; }
    
    public LocalDateTime getEndDate() { return endDate; }
    public void setEndDate(LocalDateTime endDate) { this.endDate = endDate; }
}
```

### 2. Pagination response DTO

```java
package com.example.pagination.dto;

import org.springframework.data.domain.Page;

import java.util.List;

public class PageResponse<T> {
    
    private List<T> content;
    private int page;
    private int size;
    private long totalElements;
    private int totalPages;
    private boolean first;
    private boolean last;
    private boolean hasNext;
    private boolean hasPrevious;
    private int numberOfElements;
    
    // Constructors
    public PageResponse() {}
    
    public PageResponse(Page<T> page) {
        this.content = page.getContent();
        this.page = page.getNumber();
        this.size = page.getSize();
        this.totalElements = page.getTotalElements();
        this.totalPages = page.getTotalPages();
        this.first = page.isFirst();
        this.last = page.isLast();
        this.hasNext = page.hasNext();
        this.hasPrevious = page.hasPrevious();
        this.numberOfElements = page.getNumberOfElements();
    }
    
    public static <T> PageResponse<T> of(Page<T> page) {
        return new PageResponse<>(page);
    }
    
    // Getters and Setters
    public List<T> getContent() { return content; }
    public void setContent(List<T> content) { this.content = content; }
    
    public int getPage() { return page; }
    public void setPage(int page) { this.page = page; }
    
    public int getSize() { return size; }
    public void setSize(int size) { this.size = size; }
    
    public long getTotalElements() { return totalElements; }
    public void setTotalElements(long totalElements) { this.totalElements = totalElements; }
    
    public int getTotalPages() { return totalPages; }
    public void setTotalPages(int totalPages) { this.totalPages = totalPages; }
    
    public boolean isFirst() { return first; }
    public void setFirst(boolean first) { this.first = first; }
    
    public boolean isLast() { return last; }
    public void setLast(boolean last) { this.last = last; }
    
    public boolean isHasNext() { return hasNext; }
    public void setHasNext(boolean hasNext) { this.hasNext = hasNext; }
    
    public boolean isHasPrevious() { return hasPrevious; }
    public void setHasPrevious(boolean hasPrevious) { this.hasPrevious = hasPrevious; }
    
    public int getNumberOfElements() { return numberOfElements; }
    public void setNumberOfElements(int numberOfElements) { this.numberOfElements = numberOfElements; }
}
```

### 3. User summary DTO

```java
package com.example.pagination.dto;

import com.example.pagination.entity.UserStatus;

public class UserSummaryDto {
    
    private Long id;
    private String username;
    private String email;
    private UserStatus status;
    
    // Constructors
    public UserSummaryDto() {}
    
    public UserSummaryDto(Long id, String username, String email, UserStatus status) {
        this.id = id;
        this.username = username;
        this.email = email;
        this.status = status;
    }
    
    // Getters and Setters
    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    
    public String getUsername() { return username; }
    public void setUsername(String username) { this.username = username; }
    
    public String getEmail() { return email; }
    public void setEmail(String email) { this.email = email; }
    
    public UserStatus getStatus() { return status; }
    public void setStatus(UserStatus status) { this.status = status; }
}
```

## Service layer implementation

### 1. User service interface

```java
package com.example.pagination.service;

import com.example.pagination.dto.PageResponse;
import com.example.pagination.dto.UserPageRequest;
import com.example.pagination.dto.UserSummaryDto;
import com.example.pagination.entity.User;
import com.example.pagination.entity.UserStatus;
import org.springframework.data.domain.Page;

public interface UserService {
    
    /**
     * Paged user query
     */
    PageResponse<User> findUsers(UserPageRequest request);
    
    /**
     * Keyword search for users
     */
    PageResponse<User> searchUsers(String keyword, UserPageRequest request);
    
    /**
     * Paged user summary query by status
     */
    PageResponse<UserSummaryDto> findUserSummariesByStatus(UserStatus status, UserPageRequest request);
    
    /**
     * Advanced search
     */
    PageResponse<User> advancedSearch(UserPageRequest request);
}
```

### 2. User service implementation

```java
package com.example.pagination.service.impl;

import com.example.pagination.dto.PageResponse;
import com.example.pagination.dto.UserPageRequest;
import com.example.pagination.dto.UserSummaryDto;
import com.example.pagination.entity.User;
import com.example.pagination.entity.UserStatus;
import com.example.pagination.repository.UserRepository;
import com.example.pagination.service.UserService;
import com.example.pagination.specification.DynamicSpecificationBuilder;
import com.example.pagination.specification.UserSpecification;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional(readOnly = true)
public class UserServiceImpl implements UserService {
    
    @Autowired
    private UserRepository userRepository;
    
    @Override
    public PageResponse<User> findUsers(UserPageRequest request) {
        Pageable pageable = request.toPageable();
        
        if (!request.hasFilters()) {
            // No filter conditions, just run the paged query
            Page<User> page = userRepository.findAll(pageable);
            return PageResponse.of(page);
        }
        
        // With filter conditions, use a Specification
        Specification<User> spec = UserSpecification.withFilters(
            request.getUsername(),
            request.getEmail(),
            request.getStatus(),
            request.getMinAge(),
            request.getMaxAge(),
            request.getCity()
        );
        
        Page<User> page = userRepository.findAll(spec, pageable);
        return PageResponse.of(page);
    }
    
    @Override
    public PageResponse<User> searchUsers(String keyword, UserPageRequest request) {
        Pageable pageable = request.toPageable();
        Specification<User> spec = UserSpecification.searchByKeyword(keyword);
        
        Page<User> page = userRepository.findAll(spec, pageable);
        return PageResponse.of(page);
    }
    
    @Override
    public PageResponse<UserSummaryDto> findUserSummariesByStatus(UserStatus status, UserPageRequest request) {
        Pageable pageable = request.toPageable();
        Page<UserSummaryDto> page = userRepository.findUserSummariesByStatus(status, pageable);
        return PageResponse.of(page);
    }
    
    @Override
    public PageResponse<User> advancedSearch(UserPageRequest request) {
        Pageable pageable = request.toPageable();
        
        // Use the dynamic Specification builder
        DynamicSpecificationBuilder<User> builder = new DynamicSpecificationBuilder<>();
        
        builder.with("username", "contains", request.getUsername())
               .with("email", "contains", request.getEmail())
               .with("status", "equals", request.getStatus())
               .with("age", "gte", request.getMinAge())
               .with("age", "lte", request.getMaxAge())
               .with("city", "equals", request.getCity())
               .with("createdAt", "gte", request.getStartDate())
               .with("createdAt", "lte", request.getEndDate());
        
        // If there is a keyword, add the keyword search
        if (request.getKeyword() != null && !request.getKeyword().trim().isEmpty()) {
            builder.with(UserSpecification.searchByKeyword(request.getKeyword()));
        }
        
        Specification<User> spec = builder.build();
        Page<User> page = userRepository.findAll(spec, pageable);
        return PageResponse.of(page);
    }
}
```

## Controller layer implementation

### 1. User controller

```java
package com.example.pagination.controller;

import com.example.pagination.dto.PageResponse;
import com.example.pagination.dto.UserPageRequest;
import com.example.pagination.dto.UserSummaryDto;
import com.example.pagination.entity.User;
import com.example.pagination.entity.UserStatus;
import com.example.pagination.service.UserService;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/users")
@CrossOrigin(origins = "*", maxAge = 3600)
public class UserController {
    
    @Autowired
    private UserService userService;
    
    /**
     * Paged user query
     */
    @GetMapping
    public ResponseEntity<PageResponse<User>> getUsers(@Valid UserPageRequest request) {
        PageResponse<User> response = userService.findUsers(request);
        return ResponseEntity.ok(response);
    }
    
    /**
     * Keyword search for users
     */
    @GetMapping("/search")
    public ResponseEntity<PageResponse<User>> searchUsers(
            @RequestParam String keyword,
            @Valid UserPageRequest request) {
        
        PageResponse<User> response = userService.searchUsers(keyword, request);
        return ResponseEntity.ok(response);
    }
    
    /**
     * Advanced search
     */
    @PostMapping("/advanced-search")
    public ResponseEntity<PageResponse<User>> advancedSearch(@Valid @RequestBody UserPageRequest request) {
        PageResponse<User> response = userService.advancedSearch(request);
        return ResponseEntity.ok(response);
    }
    
    /**
     * Query user summaries by status
     */
    @GetMapping("/summaries")
    public ResponseEntity<PageResponse<UserSummaryDto>> getUserSummaries(
            @RequestParam UserStatus status,
            @Valid UserPageRequest request) {
        
        PageResponse<UserSummaryDto> response = userService.findUserSummariesByStatus(status, request);
        return ResponseEntity.ok(response);
    }
    
    /**
     * Paged query with path parameters
     */
    @GetMapping("/page/{page}/size/{size}")
    public ResponseEntity<PageResponse<User>> getUsersWithPathParams(
            @PathVariable int page,
            @PathVariable int size,
            @RequestParam(required = false) String sortBy,
            @RequestParam(required = false) String sortDirection) {
        
        UserPageRequest request = new UserPageRequest(page, size);
        if (sortBy != null) request.setSortBy(sortBy);
        if (sortDirection != null) request.setSortDirection(sortDirection);
        
        PageResponse<User> response = userService.findUsers(request);
        return ResponseEntity.ok(response);
    }
}
```

### 2. Pagination configuration controller

```java
package com.example.pagination.controller;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import org.springframework.data.web.SortDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.HashMap;
import java.util.Map;

@RestController
@RequestMapping("/api/config")
public class PageConfigController {
    
    /**
     * Uses the Pageable parameter that Spring resolves automatically
     */
    @GetMapping("/users")
    public ResponseEntity<Map<String, Object>> getUsersWithSpringPageable(
            @PageableDefault(page = 0, size = 20) 
            @SortDefault(sort = "id", direction = Sort.Direction.DESC) 
            Pageable pageable) {
        
        Map<String, Object> result = new HashMap<>();
        result.put("page", pageable.getPageNumber());
        result.put("size", pageable.getPageSize());
        result.put("sort", pageable.getSort().toString());
        
        return ResponseEntity.ok(result);
    }
    
    /**
     * Dynamic sort field validation
     */
    @GetMapping("/users/validated")
    public ResponseEntity<Pageable> getValidatedPageable(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(defaultValue = "20") int size,
            @RequestParam(defaultValue = "id") String sortBy,
            @RequestParam(defaultValue = "DESC") String sortDirection) {
        
        // Validate the sort field
        String[] allowedSortFields = {"id", "username", "email", "createdAt", "updatedAt"};
        boolean isValidSortField = false;
        for (String field : allowedSortFields) {
            if (field.equals(sortBy)) {
                isValidSortField = true;
                break;
            }
        }
        
        if (!isValidSortField) {
            sortBy = "id"; // default sort field
        }
        
        Sort.Direction direction = Sort.Direction.fromString(sortDirection);
        Sort sort = Sort.by(direction, sortBy);
        Pageable pageable = PageRequest.of(page, size, sort);
        
        return ResponseEntity.ok(pageable);
    }
}
```

## OFFSET pagination performance and alternatives

`Page<T>` is implemented with `LIMIT ? OFFSET ?` by default, and the larger the OFFSET, the worse the performance (MySQL has to scan and discard the first N rows).

### Using Slice<T> instead of Page<T>

`Slice<T>` does not issue a `COUNT(*)` query, which suits "load more" and other scenarios that do not need the total page count:

```java
public interface UserRepository extends JpaRepository<User, Long> {
    Slice<User> findByStatus(String status, Pageable pageable);
}

// Service layer
Slice<User> slice = userRepository.findByStatus("ACTIVE", PageRequest.of(0, 20));
boolean hasMore = slice.hasNext(); // whether there is a next page
List<User> content = slice.getContent();
```

### Optimizing the COUNT query with a custom countQuery

`Page` needs the total, so Spring Data derives a count query from the `@Query`. The built-in derivation only handles simple queries; when a native SQL query is more complex, put JSqlParser on the classpath, or write one yourself with `countQuery` as `findByEmailDomain` does above, keeping only the conditions the count needs.

`countQuery` only affects the count query. If the data query does a `JOIN FETCH` on a collection (for example `LEFT JOIN FETCH u.roles`) together with `Pageable`, Hibernate loads all the data first and paginates in memory (warning HHH90003004), and `countQuery` cannot change that. When you need to load a collection together with the page, page the ids first and then load by id; see [the in-memory pagination trap in Detecting and Fixing JPA N+1 Queries](/en/post/database/jpa-n-plus-1/#trap-entitygraph--pageable--in-memory-pagination).

### Keyset (cursor) pagination

The best fix for deep paging (for example page 10000): filter with `WHERE` on the sort key of the last row of the previous page, which avoids the OFFSET scan:

```java
// Use id as the cursor (needs an index)
@Query("SELECT u FROM User u WHERE u.id > :lastId AND u.status = :status ORDER BY u.id ASC")
List<User> findNextPage(@Param("lastId") Long lastId,
                        @Param("status") String status,
                        Pageable pageable);
```

| Approach | COUNT query | Deep paging performance | Page jumping |
|------|-----------|-----------|---------|
| `Page<T>` | Yes | Poor | Supported |
| `Slice<T>` | No | Poor (still uses OFFSET) | Not supported |
| Keyset / Cursor | No | Excellent (O(log n)) | Not supported |

## Performance optimization tips

### 1. Database index optimization

```sql
-- Create indexes on frequently queried columns
CREATE INDEX idx_users_username ON users(username);
CREATE INDEX idx_users_email ON users(email);
CREATE INDEX idx_users_created_at ON users(created_at);
CREATE INDEX idx_users_city_status ON users(city, status);

-- Composite indexes speed up multi-condition queries (a composite index that starts with status already covers status-only queries, so no single-column index is needed)
CREATE INDEX idx_users_status_age ON users(status, age);
CREATE INDEX idx_users_city_age_status ON users(city, age, status);

-- The query below needs (status, created_at): equality first, then the sort column, so it reads in index order and stops after 20 rows.
-- age > 25 is a range condition; placed before created_at it would break the order, so it is filtered while reading
CREATE INDEX idx_users_status_created_at ON users(status, created_at);

-- Analyze the query execution plan: in MySQL, the Extra column should not show Using filesort
EXPLAIN SELECT * FROM users WHERE status = 'ACTIVE' AND age > 25 ORDER BY created_at DESC LIMIT 20;
```

### 2. Limiting pagination parameters

Spring Boot can also set these directly with `spring.data.web.pageable.default-page-size` and `spring.data.web.pageable.max-page-size`; register your own resolver only when you need finer control:

```java
package com.example.pagination.config;

import org.springframework.context.annotation.Configuration;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.data.web.PageableHandlerMethodArgumentResolver;
import org.springframework.data.web.config.EnableSpringDataWebSupport;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

import java.util.List;

@Configuration
@EnableSpringDataWebSupport
public class PaginationConfig implements WebMvcConfigurer {
    
    @Override
    public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
        PageableHandlerMethodArgumentResolver resolver = new PageableHandlerMethodArgumentResolver();
        
        // Set the default pagination parameters
        resolver.setFallbackPageable(PageRequest.of(0, 20));
        
        // Set the maximum page size
        resolver.setMaxPageSize(100);
        
        // Page numbers start at 0 (set it to true to start at 1)
        resolver.setOneIndexedParameters(false);
        
        resolvers.add(resolver);
    }
}
```

### 3. Cache optimization

```java
package com.example.pagination.service.impl;

import org.springframework.cache.annotation.Cacheable;
import org.springframework.stereotype.Service;

@Service
public class CachedUserService {
    
    @Autowired
    private UserRepository userRepository;
    
    /**
     * Caches the results of popular queries
     */
    // The key must include the sort, or different sorts of the same page get the same cache entry
    @Cacheable(value = "userPages", key = "#status + '_' + #pageable.pageNumber + '_' + #pageable.pageSize + '_' + #pageable.sort")
    public Page<User> findUsersByStatusCached(UserStatus status, Pageable pageable) {
        return userRepository.findByStatus(status, pageable);
    }
    
    /**
     * Caches the total count query
     */
    @Cacheable(value = "userCounts", key = "#status")
    public long countUsersByStatus(UserStatus status) {
        return userRepository.countByStatus(status);
    }
}
```

Both caches go stale as soon as users are added or updated: the page contents and the total can change. Give them a TTL (for example `spring.cache.redis.time-to-live` with Redis), or clear them on writes with `@CacheEvict(value = {"userPages", "userCounts"}, allEntries = true)`, depending on how stale the data may be.

### 4. Native SQL pagination: query the rows and the total separately

`@Query` only works on a repository interface; on a method of a `@Service` it does nothing (and without a method body it does not compile). With native SQL pagination, the rows and the total are two queries, and the total can be cached separately. Add two methods to the earlier `UserRepository` (the previous section's `countUsersByStatus` uses `countByStatus` too):

```java
package com.example.pagination.repository;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import java.util.List;

public interface UserRepository extends JpaRepository<User, Long>, JpaSpecificationExecutor<User> {
    
    // Query methods shown earlier are omitted
    
    /**
     * Query the current page's rows with native SQL
     */
    @Query(value = """
        SELECT u.* FROM users u 
        WHERE u.status = :status 
        ORDER BY u.id DESC 
        LIMIT :limit OFFSET :offset
        """, nativeQuery = true)
    List<User> findUsersWithNativeQuery(
        @Param("status") String status,
        @Param("limit") int limit,
        @Param("offset") long offset
    );
    
    long countByStatus(UserStatus status);
}
```

```java
package com.example.pagination.service.impl;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.stereotype.Service;

import java.util.List;

@Service
public class OptimizedUserService {
    
    private final UserRepository userRepository;
    
    public OptimizedUserService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }
    
    public Page<User> findUsersByStatus(UserStatus status, Pageable pageable) {
        // Query only the current page's rows
        List<User> users = userRepository.findUsersWithNativeQuery(
            status.name(),
            pageable.getPageSize(),
            pageable.getOffset()
        );
        
        // Query the total separately (it can use the previous section's countUsersByStatus cache)
        long total = userRepository.countByStatus(status);
        
        return new PageImpl<>(users, pageable, total);
    }
}
```

## Practical examples

### 1. Paginating e-commerce orders

```java
package com.example.pagination.example;

import com.example.pagination.entity.Order;
import com.example.pagination.entity.OrderStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.web.bind.annotation.*;

import java.math.BigDecimal;
import java.time.LocalDateTime;
import java.util.List;

// Order entity
@Entity
@Table(name = "orders")
public class Order {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long orderId;
    
    @Column(name = "customer_id")
    private String customerId;
    
    @Column(name = "total_amount")
    private BigDecimal totalAmount;
    
    @Enumerated(EnumType.STRING)
    private OrderStatus status;
    
    @CreationTimestamp
    @Column(name = "created_at")
    private LocalDateTime createdAt;
    
    // Getters and Setters...
}

// Repository interface
public interface OrderRepository extends JpaRepository<Order, Long>, JpaSpecificationExecutor<Order> {
    
    Page<Order> findByCustomerId(String customerId, Pageable pageable);
    
    Page<Order> findByStatusAndCreatedAtBetween(
        OrderStatus status, 
        LocalDateTime startDate, 
        LocalDateTime endDate, 
        Pageable pageable
    );
}

// Order Specification
public class OrderSpecification {
    
    public static Specification<Order> hasCustomerId(String customerId) {
        return (root, query, cb) -> 
            customerId == null ? cb.conjunction() : cb.equal(root.get("customerId"), customerId);
    }
    
    public static Specification<Order> hasStatus(OrderStatus status) {
        return (root, query, cb) -> 
            status == null ? cb.conjunction() : cb.equal(root.get("status"), status);
    }
    
    public static Specification<Order> amountBetween(BigDecimal minAmount, BigDecimal maxAmount) {
        return (root, query, cb) -> {
            if (minAmount == null && maxAmount == null) return cb.conjunction();
            
            if (minAmount != null && maxAmount != null) {
                return cb.between(root.get("totalAmount"), minAmount, maxAmount);
            } else if (minAmount != null) {
                return cb.greaterThanOrEqualTo(root.get("totalAmount"), minAmount);
            } else {
                return cb.lessThanOrEqualTo(root.get("totalAmount"), maxAmount);
            }
        };
    }
    
    public static Specification<Order> createdBetween(LocalDateTime start, LocalDateTime end) {
        return (root, query, cb) -> {
            if (start == null && end == null) return cb.conjunction();
            
            if (start != null && end != null) {
                return cb.between(root.get("createdAt"), start, end);
            } else if (start != null) {
                return cb.greaterThanOrEqualTo(root.get("createdAt"), start);
            } else {
                return cb.lessThanOrEqualTo(root.get("createdAt"), end);
            }
        };
    }
}

// Controller implementation
@RestController
@RequestMapping("/api/orders")
public class OrderController {
    
    @Autowired
    private OrderRepository orderRepository;
    
    /**
     * Paged order query
     */
    @GetMapping
    public ResponseEntity<Page<Order>> getOrders(
            @RequestParam(required = false) String customerId,
            @RequestParam(required = false) OrderStatus status,
            @RequestParam(required = false) BigDecimal minAmount,
            @RequestParam(required = false) BigDecimal maxAmount,
            @RequestParam(required = false) LocalDateTime startDate,
            @RequestParam(required = false) LocalDateTime endDate,
            Pageable pageable) {
        
        Specification<Order> spec = Specification
            .where(OrderSpecification.hasCustomerId(customerId))
            .and(OrderSpecification.hasStatus(status))
            .and(OrderSpecification.amountBetween(minAmount, maxAmount))
            .and(OrderSpecification.createdBetween(startDate, endDate));
        
        Page<Order> orders = orderRepository.findAll(spec, pageable);
        return ResponseEntity.ok(orders);
    }
    
    /**
     * Customer order query
     */
    @GetMapping("/customer/{customerId}")
    public ResponseEntity<Page<Order>> getCustomerOrders(
            @PathVariable String customerId,
            @PageableDefault(size = 10, sort = "createdAt", direction = Sort.Direction.DESC) 
            Pageable pageable) {
        
        Page<Order> orders = orderRepository.findByCustomerId(customerId, pageable);
        return ResponseEntity.ok(orders);
    }
}
```

### 2. Paginating statistics reports

```java
package com.example.pagination.example;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDate;

// Statistics DTO
public class OrderStatistics {
    private String customerId;
    private String customerName;
    private Long orderCount;
    private BigDecimal totalAmount;
    private LocalDate lastOrderDate;
    
    public OrderStatistics(String customerId, String customerName, 
                          Long orderCount, BigDecimal totalAmount, LocalDate lastOrderDate) {
        this.customerId = customerId;
        this.customerName = customerName;
        this.orderCount = orderCount;
        this.totalAmount = totalAmount;
        this.lastOrderDate = lastOrderDate;
    }
    
    // Getters and Setters...
}

// Repository statistics query
public interface OrderStatisticsRepository extends JpaRepository<Order, Long> {
    
    @Query("""
        SELECT new com.example.pagination.example.OrderStatistics(
            o.customerId, 
            c.name,
            COUNT(o.orderId),
            SUM(o.totalAmount),
            MAX(CAST(o.createdAt AS LocalDate))
        )
        FROM Order o 
        JOIN Customer c ON o.customerId = c.customerId
        WHERE o.createdAt BETWEEN :startDate AND :endDate
        GROUP BY o.customerId, c.name
        HAVING COUNT(o.orderId) >= :minOrderCount
        """)
    Page<OrderStatistics> findOrderStatistics(
        @Param("startDate") LocalDateTime startDate,
        @Param("endDate") LocalDateTime endDate,
        @Param("minOrderCount") Long minOrderCount,
        Pageable pageable
    );
}

// Statistics report controller
@RestController
@RequestMapping("/api/reports")
public class ReportController {
    
    @Autowired
    private OrderStatisticsRepository statisticsRepository;
    
    @GetMapping("/customer-statistics")
    public ResponseEntity<Page<OrderStatistics>> getCustomerStatistics(
            @RequestParam LocalDate startDate,
            @RequestParam LocalDate endDate,
            @RequestParam(defaultValue = "1") Long minOrderCount,
            @PageableDefault(size = 20, sort = "totalAmount", direction = Sort.Direction.DESC)
            Pageable pageable) {
        
        LocalDateTime startDateTime = startDate.atStartOfDay();
        LocalDateTime endDateTime = endDate.atTime(23, 59, 59);
        
        Page<OrderStatistics> statistics = statisticsRepository.findOrderStatistics(
            startDateTime, endDateTime, minOrderCount, pageable
        );
        
        return ResponseEntity.ok(statistics);
    }
}
```

## Test implementation

### 1. Unit tests

```java
package com.example.pagination.service;

import com.example.pagination.dto.PageResponse;
import com.example.pagination.dto.UserPageRequest;
import com.example.pagination.entity.User;
import com.example.pagination.entity.UserStatus;
import com.example.pagination.repository.UserRepository;
import com.example.pagination.service.impl.UserServiceImpl;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;

import java.util.Arrays;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
public class UserServiceTest {
    
    @Mock
    private UserRepository userRepository;
    
    @InjectMocks
    private UserServiceImpl userService;
    
    private List<User> testUsers;
    
    @BeforeEach
    public void setUp() {
        User user1 = new User("john", "john@example.com", "John", "Doe");
        User user2 = new User("jane", "jane@example.com", "Jane", "Smith");
        testUsers = Arrays.asList(user1, user2);
    }
    
    @Test
    public void testFindUsersWithoutFilters() {
        // Given
        UserPageRequest request = new UserPageRequest(0, 10);
        Pageable pageable = PageRequest.of(0, 10);
        Page<User> page = new PageImpl<>(testUsers, pageable, testUsers.size());
        
        when(userRepository.findAll(pageable)).thenReturn(page);
        
        // When
        PageResponse<User> result = userService.findUsers(request);
        
        // Then
        assertEquals(2, result.getContent().size());
        assertEquals(0, result.getPage());
        assertEquals(10, result.getSize());
        assertEquals(2, result.getTotalElements());
        
        verify(userRepository).findAll(pageable);
        verify(userRepository, never()).findAll(any(Specification.class), any(Pageable.class));
    }
    
    @Test
    public void testFindUsersWithFilters() {
        // Given
        UserPageRequest request = new UserPageRequest(0, 10);
        request.setUsername("john");
        request.setStatus(UserStatus.ACTIVE);
        
        Pageable pageable = PageRequest.of(0, 10);
        Page<User> page = new PageImpl<>(Arrays.asList(testUsers.get(0)), pageable, 1);
        
        when(userRepository.findAll(any(Specification.class), eq(pageable))).thenReturn(page);
        
        // When
        PageResponse<User> result = userService.findUsers(request);
        
        // Then
        assertEquals(1, result.getContent().size());
        assertEquals("john", result.getContent().get(0).getUsername());
        
        verify(userRepository).findAll(any(Specification.class), eq(pageable));
        verify(userRepository, never()).findAll(pageable);
    }
    
    @Test
    public void testSearchUsers() {
        // Given
        String keyword = "john";
        UserPageRequest request = new UserPageRequest(0, 10);
        Pageable pageable = PageRequest.of(0, 10);
        Page<User> page = new PageImpl<>(Arrays.asList(testUsers.get(0)), pageable, 1);
        
        when(userRepository.findAll(any(Specification.class), eq(pageable))).thenReturn(page);
        
        // When
        PageResponse<User> result = userService.searchUsers(keyword, request);
        
        // Then
        assertEquals(1, result.getContent().size());
        verify(userRepository).findAll(any(Specification.class), eq(pageable));
    }
}
```

### 2. Integration tests

```java
package com.example.pagination.integration;

import com.example.pagination.entity.User;
import com.example.pagination.entity.UserStatus;
import com.example.pagination.repository.UserRepository;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureWebMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

@SpringBootTest
@AutoConfigureWebMvc
@ActiveProfiles("test")
@Transactional
public class UserControllerIntegrationTest {
    
    @Autowired
    private WebApplicationContext webApplicationContext;
    
    @Autowired
    private UserRepository userRepository;
    
    @Autowired
    private ObjectMapper objectMapper;
    
    private MockMvc mockMvc;
    
    @BeforeEach
    public void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(webApplicationContext).build();
        
        // Create test data
        for (int i = 1; i <= 50; i++) {
            User user = new User("user" + i, "user" + i + "@example.com", "User", String.valueOf(i));
            user.setAge(20 + (i % 40));
            user.setCity(i % 2 == 0 ? "Taipei" : "Kaohsiung");
            user.setStatus(i % 3 == 0 ? UserStatus.INACTIVE : UserStatus.ACTIVE);
            userRepository.save(user);
        }
    }
    
    @Test
    public void testGetUsersWithDefaultPagination() throws Exception {
        mockMvc.perform(get("/api/users"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content").isArray())
                .andExpect(jsonPath("$.page").value(0))
                .andExpect(jsonPath("$.size").value(20))
                .andExpect(jsonPath("$.totalElements").value(50))
                .andExpected(jsonPath("$.totalPages").value(3));
    }
    
    @Test
    public void testGetUsersWithCustomPagination() throws Exception {
        mockMvc.perform(get("/api/users")
                        .param("page", "1")
                        .param("size", "10")
                        .param("sortBy", "username")
                        .param("sortDirection", "ASC"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content").isArray())
                .andExpect(jsonPath("$.page").value(1))
                .andExpect(jsonPath("$.size").value(10))
                .andExpect(jsonPath("$.content.length()").value(10));
    }
    
    @Test
    public void testGetUsersWithFilters() throws Exception {
        mockMvc.perform(get("/api/users")
                        .param("status", "ACTIVE")
                        .param("city", "Taipei")
                        .param("minAge", "25")
                        .param("maxAge", "35"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content").isArray());
    }
    
    @Test
    public void testSearchUsers() throws Exception {
        mockMvc.perform(get("/api/users/search")
                        .param("keyword", "user1"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.content").isArray());
    }
}
```

## Common problems and solutions

### 1. Performance problems

```java
// Problem: paged queries over a large data set are slow
// Solution: use a covering index and cursor pagination

@Repository
public class OptimizedRepository {
    
    @PersistenceContext
    private EntityManager entityManager;
    
    /**
     * Uses cursor pagination to avoid the OFFSET performance problem
     */
    public List<User> findUsersWithCursor(Long lastId, int limit) {
        return entityManager.createQuery(
            "SELECT u FROM User u WHERE u.id > :lastId ORDER BY u.id ASC", 
            User.class)
            .setParameter("lastId", lastId)
            .setMaxResults(limit)
            .getResultList();
    }
    
    // Query the data and the total separately: see OptimizedUserService in section 4 of the performance tips
}
```

### 2. Memory problems

```java
// Problem: a large result set causes an out-of-memory error
// Solution: use streaming queries and projections
// UserProjection is a record with just id, username and email

// Add two methods to the UserRepository from earlier
public interface UserRepository extends JpaRepository<User, Long>, JpaSpecificationExecutor<User> {
    
    // The existing query methods are omitted
    
    /**
     * Selects only the necessary columns
     */
    @Query("SELECT new com.example.dto.UserProjection(u.id, u.username, u.email) FROM User u")
    Page<UserProjection> findUserProjections(Pageable pageable);
    
    /**
     * Streaming query: the caller must consume and close the Stream inside a transaction
     */
    @QueryHints(@QueryHint(name = "org.hibernate.fetchSize", value = "500"))
    @Query("SELECT new com.example.dto.UserProjection(u.id, u.username, u.email) FROM User u")
    Stream<UserProjection> streamUserProjections();
}

@Service
public class StreamingService {
    
    private final UserRepository userRepository;
    
    public StreamingService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }
    
    /**
     * Streams a large data set
     */
    @Transactional(readOnly = true)
    public void processLargeDataset() {
        try (Stream<UserProjection> stream = userRepository.streamUserProjections()) {
            stream.forEach(this::processUser);
        }
    }
    
    private void processUser(UserProjection user) {
        // Process one row at a time
    }
}
```

`@QueryHints` comes from `org.springframework.data.jpa.repository` and `@QueryHint` from `jakarta.persistence`. A repository method that returns a `Stream` must be called inside a transaction, or Spring Data throws an exception. The `Stream` itself does not guarantee that the JPA provider or JDBC driver fetches in batches; whether rows really arrive in batches depends on the fetch-size hint and the driver's support. With MySQL Connector/J, for example, the whole result set is read into memory by default, and the fetch size hint only fetches in batches when the connection sets `useCursorFetch=true`.

### 3. Concurrency problems

```java
// Problem: rows inserted while the user is paging push later rows onto the next page, causing duplicates
// Approach: record the query time (snapshot) on the first page, then have every later page see only rows with createdAt <= snapshot
// Limit: this only blocks new rows; if existing rows are updated or deleted, pages can still shift

@Service
public class ConsistentPaginationService {
    
    /**
     * Uses createdAt to exclude rows added during paging (not a database-level snapshot)
     */
    public Page<User> findUsersConsistently(UserPageRequest request, LocalDateTime snapshot) {
        Specification<User> spec = UserSpecification.withFilters(
            request.getUsername(),
            request.getEmail(),
            request.getStatus(),
            request.getMinAge(),
            request.getMaxAge(),
            request.getCity()
        ).and((root, query, cb) -> 
            cb.lessThanOrEqualTo(root.get("createdAt"), snapshot)
        );
        
        return userRepository.findAll(spec, request.toPageable());
    }
}
```

## Summary

Pick the pagination approach by what the screen needs:

| Screen need | Use | Cost |
|---|---|---|
| Show the total count and page numbers, allow page jumping | `Page<T>` | One extra `COUNT(*)` every time; for complex queries, use `countQuery` to keep only the conditions the count needs |
| "Load more" or infinite scroll, no total needed | `Slice<T>` | No `COUNT(*)`, but it still uses OFFSET, so deep paging is just as slow |
| Users page very deep | Keyset | No page jumping; the sort key needs an index |

Three more rules:

- A `JOIN FETCH` on a collection combined with `Pageable` makes Hibernate load all the data and paginate in memory (warning HHH90003004). Page the ids first, then load by id; see [Detecting and Fixing JPA N+1 Queries](/en/post/database/jpa-n-plus-1/#trap-entitygraph--pageable--in-memory-pagination)
- Cap the page size (the `setMaxPageSize(100)` above), or a single request with `size=100000` can read the whole table
- Combine dynamic conditions with `Specification`, and do not add a condition when its value is empty

### Quick reference of common patterns

```java
// Basic pagination
PageRequest.of(page, size, Sort.by("fieldName").descending())

// Combining Specifications
Specification.where(spec1).and(spec2).or(spec3)

// Dynamic conditions
if (condition != null) {
    spec = spec.and(customSpec(condition));
}

// Custom sorting
Sort.by(Sort.Order.desc("field1"), Sort.Order.asc("field2"))

// Projection query
@Query("SELECT new dto.UserDto(u.id, u.name) FROM User u")
Page<UserDto> findUserDtos(Pageable pageable);
```

## References

- [Spring Data JPA Official Documentation](https://spring.io/projects/spring-data-jpa)
- [Jakarta Persistence Specification](https://jakarta.ee/specifications/persistence/) (the Criteria API is part of this specification)
- [Spring Data Web Support](https://docs.spring.io/spring-data/commons/reference/repositories/core-extensions.html#core.web) (`Pageable` parameter resolution and `PageableHandlerMethodArgumentResolver`)
- [Hibernate Performance Guide](https://hibernate.org/orm/documentation/)
- [Database Indexing Best Practices](https://use-the-index-luke.com/)
- Further reading: [Indexes and B+Trees](/en/post/systemdesign/index-btree/) (the index principle behind keyset pagination), [Transactions and Isolation Levels](/en/post/systemdesign/transaction-isolation/) (the transaction boundary of `@Transactional`)