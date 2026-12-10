---
title: "Issuing Your Own JWTs with Spring Security: Token Generation, Verification Filter, and Refresh Tokens"
description: "Implementing JWT issuing and verification yourself with Spring Security: token generation, a verification filter, refresh tokens, and security configuration, plus the limits of this approach that matter in 2026."
sourceHash: "6e29cece2a2d"
---

> **Written in 2021**: this post shows how to issue and verify JWTs yourself, and the frontend example keeps the token in `localStorage`, where any XSS can steal it. For new projects, have the API verify tokens issued by an IdP with Spring Security's OAuth2 Resource Server, and use a BFF for web apps that handle personal data or payments; for the trade-offs see [Authentication: Sessions, Tokens, and OAuth 2.0/OIDC](/en/post/systemdesign/authentication-session-token-oidc/) in the System Design series. For algorithm attacks and key rotation of JWTs see [JWT, JWS, and JWK Explained](/en/post/security/jose-jwt-jwk/), and for binding a token to a key see [DPoP in Practice](/en/post/security/dpop-proof-of-possession/).

## Overview

JSON Web Token (JWT) is an open standard (RFC 7519) that defines a compact, self-contained way to transmit information securely between parties. JWTs are widely used for authentication and authorization in modern web applications, and suit distributed systems and microservice architectures in particular.

### Core characteristics of JWT

- **Stateless**: the server does not need to store session information
- **Scalable**: suits distributed and microservice environments
- **Cross-origin support**: works for cross-origin requests
- **Self-contained**: the token carries all the necessary user information
- **Digital signature**: ensures the token's integrity and authenticity

### JWT structure

A JWT has three parts separated by dots (.):

```
Header.Payload.Signature
```

1. **Header**: contains the token type and the signing algorithm
2. **Payload**: contains claims, that is, user information and other data
3. **Signature**: used to verify that the token has not been tampered with

### Standard claims in the payload (RFC 7519 registered claims)

RFC 7519 section 4.1 pre-registers 7 claim names, deliberately only 3 letters long to keep tokens short. In the spec these 7 are **all optional (OPTIONAL)**; which ones are required is decided by the application or higher-level protocol that uses the JWT. For example, the OpenID Connect ID Token requires `iss`, `sub`, `aud`, `exp`, and `iat`.

| Claim | Full name | Type | Meaning | What the verifier should do |
|---|---|---|---|---|
| `iss` | Issuer | StringOrURI | Who issued this token, for example `https://auth.example.com` | Confirm it is a trusted issuer; with several issuers, also use it to decide which key verifies the signature |
| `sub` | Subject | StringOrURI | The subject this token describes, usually the user ID | Must be unique under the same `iss` (or globally unique). Use a stable ID that is never reassigned, not a value that can change, such as an email |
| `aud` | Audience | StringOrURI, or an array of them | Who this token is meant for, for example `order-service` | **When `aud` is present, the recipient must confirm it is on the list and reject the token otherwise**, so a token meant for service A cannot be used against service B |
| `exp` | Expiration Time | NumericDate | Expiry time; at or after this moment the token must not be accepted | Reject if now >= `exp`; a few minutes of clock skew (leeway) may be allowed |
| `nbf` | Not Before | NumericDate | Activation time; the token must not be accepted before it | Reject if now < `nbf`; clock skew may likewise be allowed |
| `iat` | Issued At | NumericDate | Issue time | Used to judge the token's age, for example "require a new login if it was issued more than 24 hours ago". The spec itself does not say what to reject based on it |
| `jti` | JWT ID | String (case-sensitive) | Unique identifier of this token | Used for replay protection or a revocation blacklist (see "JWT blacklist (JTI blacklist)" later in this post); generate it so that the chance of collision is negligible, for example a UUID |

Two types need special attention:

- **NumericDate**: the number of **seconds** since 1970-01-01T00:00:00Z (UTC), not milliseconds, and it may have a fractional part. Stuffing `System.currentTimeMillis()` straight into `exp` makes the token expire more than fifty thousand years from now. Use methods such as jjwt's `expiration(Date)`, and the library converts to seconds automatically
- **StringOrURI**: any string is allowed, but **if it contains a colon `:`, it must be a valid URI**

A real payload looks like this:

```json
{
  "iss": "https://auth.example.com",
  "sub": "10086",
  "aud": ["order-service", "payment-service"],
  "exp": 1795334400,
  "nbf": 1795333500,
  "iat": 1795333500,
  "jti": "5f0c3a8e-2d4b-4c1e-9a7f-6b2e8d1c4a90",
  "roles": ["USER"]
}
```

`exp - iat` = 900 seconds, which is a 15-minute lifetime. The last claim, `roles`, is not a standard claim; it is a private claim, described below.

Besides these 7 registered claims, RFC 7519 defines two more kinds of claims:

- **Public claims**: names meant to be shared by everyone. Register them in the IANA "JSON Web Token Claims" registry, or use a name that cannot collide (for example a URI such as `https://example.com/claims/tenant`). OpenID Connect's `email`, `name`, and so on are already registered there
- **Private claims**: names agreed privately between issuer and recipient, such as `roles` above. Because they are unregistered and may collide, they are suitable only inside your own system

The payload is only Base64URL-encoded and **not encrypted**; anyone who has the token can decode and read it, so do not put sensitive data such as passwords or national ID numbers in it.

Setting and validating these claims with jjwt 0.12:

```java
Instant now = Instant.now();

String token = Jwts.builder()
        .issuer("https://auth.example.com")
        .subject(String.valueOf(userId))
        .audience().add("order-service").and()
        .issuedAt(Date.from(now))
        .notBefore(Date.from(now))
        .expiration(Date.from(now.plus(Duration.ofMinutes(15))))
        .id(UUID.randomUUID().toString())
        .claim("roles", List.of("USER"))          // private claim
        .signWith(key)
        .compact();

Claims claims = Jwts.parser()
        .verifyWith(key)
        .requireIssuer("https://auth.example.com")  // iss mismatched or missing -> InvalidClaimException
        .requireAudience("order-service")           // aud does not include order-service -> InvalidClaimException
        .clockSkewSeconds(60)                       // exp and nbf allow 60 seconds of clock skew
        .build()
        .parseSignedClaims(token)                   // exp and nbf are checked by jjwt automatically
        .getPayload();
```

When parsing, jjwt **automatically checks** `exp` and `nbf` (throwing `ExpiredJwtException` and `PrematureJwtException` respectively), but it **does not automatically check** `iss` and `aud`; you have to specify them yourself with `requireIssuer` and `requireAudience`. Of the standard claims, the `JwtUtil` later on sets only `sub`, `iat`, and `exp` (plus the private claim `roles`); if the token will be used by several services, add `iss` and `aud` and check them when parsing.

## Spring Boot integration

### 1. Dependencies

#### Maven dependencies

```xml
<properties>
    <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
    <java.version>17</java.version>
    <maven.compiler.source>17</maven.compiler.source>
    <maven.compiler.target>17</maven.compiler.target>
    <jjwt.version>0.12.3</jjwt.version>
</properties>

<!-- Spring Boot Starters -->
<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-web</artifactId>
</dependency>

<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-security</artifactId>
</dependency>

<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-data-jpa</artifactId>
</dependency>

<dependency>
    <groupId>org.springframework.boot</groupId>
    <artifactId>spring-boot-starter-validation</artifactId>
</dependency>

<!-- JWT Library (use the latest version) -->
<dependency>
    <groupId>io.jsonwebtoken</groupId>
    <artifactId>jjwt-api</artifactId>
    <version>${jjwt.version}</version>
</dependency>

<dependency>
    <groupId>io.jsonwebtoken</groupId>
    <artifactId>jjwt-impl</artifactId>
    <version>${jjwt.version}</version>
    <scope>runtime</scope>
</dependency>

<dependency>
    <groupId>io.jsonwebtoken</groupId>
    <artifactId>jjwt-jackson</artifactId>
    <version>${jjwt.version}</version>
    <scope>runtime</scope>
</dependency>
```

#### Gradle dependencies

```gradle
dependencies {
    implementation 'org.springframework.boot:spring-boot-starter-web'
    implementation 'org.springframework.boot:spring-boot-starter-security'
    implementation 'org.springframework.boot:spring-boot-starter-data-jpa'
    implementation 'org.springframework.boot:spring-boot-starter-validation'
    
    implementation 'io.jsonwebtoken:jjwt-api:0.12.3'
    runtimeOnly 'io.jsonwebtoken:jjwt-impl:0.12.3'
    runtimeOnly 'io.jsonwebtoken:jjwt-jackson:0.12.3'
}
```

### 2. Data model

#### Authentication request DTO

```java
package com.example.jwt.dto;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public class AuthenticationRequest {
    
    @NotBlank(message = "Username must not be blank")
    @Size(min = 3, max = 50, message = "Username length must be between 3 and 50 characters")
    private String username;
    
    @NotBlank(message = "Password must not be blank")
    @Size(min = 6, max = 100, message = "Password length must be between 6 and 100 characters")
    private String password;
    
    // Constructors
    public AuthenticationRequest() {}
    
    public AuthenticationRequest(String username, String password) {
        this.username = username;
        this.password = password;
    }
    
    // Getters and Setters
    public String getUsername() {
        return username;
    }
    
    public void setUsername(String username) {
        this.username = username;
    }
    
    public String getPassword() {
        return password;
    }
    
    public void setPassword(String password) {
        this.password = password;
    }
}
```

#### Authentication response DTO

```java
package com.example.jwt.dto;

import com.fasterxml.jackson.annotation.JsonProperty;

public class AuthenticationResponse {
    
    @JsonProperty("access_token")
    private final String accessToken;
    
    @JsonProperty("token_type")
    private final String tokenType = "Bearer";
    
    @JsonProperty("expires_in")
    private final long expiresIn;
    
    @JsonProperty("refresh_token")
    private String refreshToken;
    
    public AuthenticationResponse(String accessToken, long expiresIn) {
        this.accessToken = accessToken;
        this.expiresIn = expiresIn;
    }
    
    public AuthenticationResponse(String accessToken, long expiresIn, String refreshToken) {
        this.accessToken = accessToken;
        this.expiresIn = expiresIn;
        this.refreshToken = refreshToken;
    }
    
    // Getters
    public String getAccessToken() {
        return accessToken;
    }
    
    public String getTokenType() {
        return tokenType;
    }
    
    public long getExpiresIn() {
        return expiresIn;
    }
    
    public String getRefreshToken() {
        return refreshToken;
    }
}
```

#### User entity

```java
package com.example.jwt.entity;

import jakarta.persistence.*;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.userdetails.UserDetails;

import java.time.LocalDateTime;
import java.util.*;
import java.util.stream.Collectors;

@Entity
@Table(name = "users")
public class User implements UserDetails {
    
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long id;
    
    @NotBlank
    @Column(unique = true, nullable = false)
    private String username;
    
    @NotBlank
    @Email
    @Column(unique = true, nullable = false)
    private String email;
    
    @NotBlank
    @Column(nullable = false)
    private String password;
    
    @Column(name = "first_name")
    private String firstName;
    
    @Column(name = "last_name")
    private String lastName;
    
    @Column(name = "enabled")
    private boolean enabled = true;
    
    @Column(name = "account_non_expired")
    private boolean accountNonExpired = true;
    
    @Column(name = "credentials_non_expired")
    private boolean credentialsNonExpired = true;
    
    @Column(name = "account_non_locked")
    private boolean accountNonLocked = true;
    
    @Column(name = "created_at")
    private LocalDateTime createdAt = LocalDateTime.now();
    
    @Column(name = "updated_at")
    private LocalDateTime updatedAt = LocalDateTime.now();
    
    @ElementCollection(targetClass = Role.class, fetch = FetchType.EAGER)
    @Enumerated(EnumType.STRING)
    @CollectionTable(name = "user_roles")
    private Set<Role> roles = new HashSet<>();
    
    // Constructors
    public User() {}
    
    public User(String username, String email, String password) {
        this.username = username;
        this.email = email;
        this.password = password;
        this.roles.add(Role.USER);
    }
    
    // UserDetails interface implementation
    @Override
    public Collection<? extends GrantedAuthority> getAuthorities() {
        return roles.stream()
                .map(role -> new SimpleGrantedAuthority("ROLE_" + role.name()))
                .collect(Collectors.toList());
    }
    
    @Override
    public String getPassword() {
        return password;
    }
    
    @Override
    public String getUsername() {
        return username;
    }
    
    @Override
    public boolean isAccountNonExpired() {
        return accountNonExpired;
    }
    
    @Override
    public boolean isAccountNonLocked() {
        return accountNonLocked;
    }
    
    @Override
    public boolean isCredentialsNonExpired() {
        return credentialsNonExpired;
    }
    
    @Override
    public boolean isEnabled() {
        return enabled;
    }
    
    // Getters and Setters
    public Long getId() { return id; }
    public void setId(Long id) { this.id = id; }
    
    public void setUsername(String username) { this.username = username; }
    
    public String getEmail() { return email; }
    public void setEmail(String email) { this.email = email; }
    
    public void setPassword(String password) { this.password = password; }
    
    public String getFirstName() { return firstName; }
    public void setFirstName(String firstName) { this.firstName = firstName; }
    
    public String getLastName() { return lastName; }
    public void setLastName(String lastName) { this.lastName = lastName; }
    
    public Set<Role> getRoles() { return roles; }
    public void setRoles(Set<Role> roles) { this.roles = roles; }
    
    public LocalDateTime getCreatedAt() { return createdAt; }
    public LocalDateTime getUpdatedAt() { return updatedAt; }
    
    @PreUpdate
    public void preUpdate() {
        this.updatedAt = LocalDateTime.now();
    }
}

enum Role {
    USER, ADMIN, MODERATOR
}
```

### 3. JWT utility class

```java
package com.example.jwt.util;

import io.jsonwebtoken.*;
import io.jsonwebtoken.io.Decoders;
import io.jsonwebtoken.security.Keys;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.stereotype.Component;

import javax.crypto.SecretKey;
import java.util.Date;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;

@Component
public class JwtUtil {
    
    private static final Logger logger = LoggerFactory.getLogger(JwtUtil.class);
    
    @Value("${jwt.secret}")
    private String jwtSecret;
    
    @Value("${jwt.expiration}")
    private long jwtExpiration;
    
    @Value("${jwt.refresh-expiration}")
    private long refreshExpiration;
    
    // Private claim: tells access tokens and refresh tokens apart
    private static final String TOKEN_USE_CLAIM = "token_use";
    private static final String TOKEN_USE_ACCESS = "access";
    private static final String TOKEN_USE_REFRESH = "refresh";
    
    /**
     * Extract the username from the token
     */
    public String extractUsername(String token) {
        return extractClaim(token, Claims::getSubject);
    }
    
    /**
     * Extract the expiration time from the token
     */
    public Date extractExpiration(String token) {
        return extractClaim(token, Claims::getExpiration);
    }
    
    /**
     * Extract the jti (the token's unique identifier) from the token
     */
    public String extractJti(String token) {
        return extractClaim(token, Claims::getId);
    }
    
    /**
     * Extract a specific claim from the token
     */
    public <T> T extractClaim(String token, Function<Claims, T> claimsResolver) {
        final Claims claims = extractAllClaims(token);
        return claimsResolver.apply(claims);
    }
    
    /**
     * Extract all claims from the token
     */
    private Claims extractAllClaims(String token) {
        try {
            return Jwts.parser()
                    .verifyWith(getSignInKey())
                    .build()
                    .parseSignedClaims(token)
                    .getPayload();
        } catch (ExpiredJwtException e) {
            logger.warn("JWT token expired: {}", e.getMessage());
            throw e;
        } catch (UnsupportedJwtException e) {
            logger.warn("Unsupported JWT token: {}", e.getMessage());
            throw e;
        } catch (MalformedJwtException e) {
            logger.warn("Malformed JWT token: {}", e.getMessage());
            throw e;
        } catch (IllegalArgumentException e) {
            logger.warn("JWT claims string is empty: {}", e.getMessage());
            throw e;
        }
    }
    
    /**
     * Check whether the token has expired
     */
    public boolean isTokenExpired(String token) {
        try {
            return extractExpiration(token).before(new Date());
        } catch (ExpiredJwtException e) {
            return true;
        }
    }
    
    /**
     * Generate an access token
     */
    public String generateAccessToken(UserDetails userDetails) {
        Map<String, Object> claims = new HashMap<>();
        claims.put("roles", userDetails.getAuthorities());
        return createToken(claims, userDetails.getUsername(), jwtExpiration, TOKEN_USE_ACCESS);
    }
    
    /**
     * Generate a refresh token
     */
    public String generateRefreshToken(UserDetails userDetails) {
        return createToken(new HashMap<>(), userDetails.getUsername(), refreshExpiration, TOKEN_USE_REFRESH);
    }
    
    /**
     * Create a token
     */
    private String createToken(Map<String, Object> claims, String subject, long expiration, String tokenUse) {
        Date now = new Date();
        Date expiryDate = new Date(now.getTime() + expiration);
        
        return Jwts.builder()
                .claims(claims)
                .claim(TOKEN_USE_CLAIM, tokenUse)
                .id(UUID.randomUUID().toString())
                .subject(subject)
                .issuedAt(now)
                .expiration(expiryDate)
                .signWith(getSignInKey())
                .compact();
    }
    
    /**
     * Validate a token
     */
    public boolean validateToken(String token, UserDetails userDetails) {
        try {
            final String username = extractUsername(token);
            return (username.equals(userDetails.getUsername()) && !isTokenExpired(token));
        } catch (JwtException | IllegalArgumentException e) {
            logger.warn("JWT token validation failed: {}", e.getMessage());
            return false;
        }
    }
    
    /**
     * Validate the token format and signature
     */
    public boolean validateToken(String token) {
        try {
            Jwts.parser()
                    .verifyWith(getSignInKey())
                    .build()
                    .parseSignedClaims(token);
            return true;
        } catch (JwtException | IllegalArgumentException e) {
            logger.warn("JWT token validation failed: {}", e.getMessage());
            return false;
        }
    }
    
    /**
     * Whether this is an access token (only access tokens may call the API)
     */
    public boolean isAccessToken(String token) {
        return hasTokenUse(token, TOKEN_USE_ACCESS);
    }
    
    /**
     * Whether this is a refresh token (only refresh tokens may be exchanged for a new access token)
     */
    public boolean isRefreshToken(String token) {
        return hasTokenUse(token, TOKEN_USE_REFRESH);
    }
    
    private boolean hasTokenUse(String token, String expected) {
        try {
            return expected.equals(extractClaim(token, claims -> claims.get(TOKEN_USE_CLAIM, String.class)));
        } catch (JwtException | IllegalArgumentException e) {
            return false;
        }
    }
    
    /**
     * Get the signing key
     */
    private SecretKey getSignInKey() {
        byte[] keyBytes = Decoders.BASE64.decode(jwtSecret);
        return Keys.hmacShaKeyFor(keyBytes);
    }
    
    /**
     * Get the lifetime of an access token (in milliseconds)
     */
    public long getExpirationTime() {
        return jwtExpiration;
    }
    
    /**
     * Check whether the token needs refreshing (less than 30 minutes left)
     */
    public boolean shouldRefreshToken(String token) {
        try {
            Date expiration = extractExpiration(token);
            Date now = new Date();
            long timeLeft = expiration.getTime() - now.getTime();
            return timeLeft < (30 * 60 * 1000); // 30 minutes
        } catch (Exception e) {
            return false;
        }
    }
}
```

Access tokens and refresh tokens are signed with the same key, so the signature and expiry alone cannot tell them apart. Without a distinction, a 15-minute access token can be sent to `/api/auth/refresh` to get new tokens, and a refresh token can be used as a Bearer token to call the API directly. So `createToken` adds a `token_use` claim (`access` or `refresh`): the filter accepts only `access`, and `refreshToken()` accepts only `refresh`. The claim is not named `typ` because `typ` in RFC 7519 section 5.1 is a JOSE header parameter; `token_use` is a private claim name, which section 4.3 leaves to the issuer and the verifier to agree on. Every token also carries a random `jti`, and the blacklist uses it as the key.

### 4. JWT request filter

```java
package com.example.jwt.filter;

import com.example.jwt.service.CustomUserDetailsService;
import com.example.jwt.service.TokenBlacklistService;
import com.example.jwt.util.JwtUtil;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;

@Component
public class JwtAuthenticationFilter extends OncePerRequestFilter {
    
    private static final Logger logger = LoggerFactory.getLogger(JwtAuthenticationFilter.class);
    
    private static final String BEARER_PREFIX = "Bearer ";
    private static final String AUTHORIZATION_HEADER = "Authorization";
    
    @Autowired
    private JwtUtil jwtUtil;
    
    @Autowired
    private CustomUserDetailsService userDetailsService;
    
    @Autowired
    private TokenBlacklistService tokenBlacklistService;
    
    @Override
    protected void doFilterInternal(HttpServletRequest request, 
                                    HttpServletResponse response, 
                                    FilterChain filterChain) throws ServletException, IOException {
        
        try {
            String jwt = getJwtFromRequest(request);
            
            // valid signature and expiry, token_use is access, jti not blacklisted (a logged-out token is rejected here)
            if (StringUtils.hasText(jwt) && jwtUtil.validateToken(jwt) && jwtUtil.isAccessToken(jwt)
                    && !tokenBlacklistService.isTokenBlacklisted(jwtUtil.extractJti(jwt))) {
                String username = jwtUtil.extractUsername(jwt);
                
                // Check whether the SecurityContext already holds authentication
                if (username != null && SecurityContextHolder.getContext().getAuthentication() == null) {
                    UserDetails userDetails = userDetailsService.loadUserByUsername(username);
                    
                    if (jwtUtil.validateToken(jwt, userDetails)) {
                        UsernamePasswordAuthenticationToken authentication = 
                            new UsernamePasswordAuthenticationToken(
                                userDetails, null, userDetails.getAuthorities());
                        
                        authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                        SecurityContextHolder.getContext().setAuthentication(authentication);
                        
                        logger.debug("Set the security context for user '{}'", username);
                    }
                }
            }
        } catch (Exception e) {
            logger.error("Cannot set user authentication: {}", e.getMessage());
        }
        
        filterChain.doFilter(request, response);
    }
    
    /**
     * Extract the JWT token from the request
     */
    private String getJwtFromRequest(HttpServletRequest request) {
        String bearerToken = request.getHeader(AUTHORIZATION_HEADER);
        
        if (StringUtils.hasText(bearerToken) && bearerToken.startsWith(BEARER_PREFIX)) {
            return bearerToken.substring(BEARER_PREFIX.length());
        }
        
        return null;
    }
    
    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) throws ServletException {
        String path = request.getRequestURI();
        // Exclude paths that do not need JWT validation
        return path.startsWith("/api/auth/") || 
               path.startsWith("/swagger-ui/") || 
               path.startsWith("/v3/api-docs/") ||
               path.equals("/health") ||
               path.equals("/favicon.ico");
    }
}
```

### 5. Spring Security configuration

```java
package com.example.jwt.config;

import com.example.jwt.filter.JwtAuthenticationFilter;
import com.example.jwt.service.CustomUserDetailsService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.AuthenticationProvider;
import org.springframework.security.authentication.dao.DaoAuthenticationProvider;
import org.springframework.security.config.annotation.authentication.configuration.AuthenticationConfiguration;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.Arrays;

@Configuration
@EnableWebSecurity
@EnableMethodSecurity(prePostEnabled = true)
public class SecurityConfig {
    
    @Autowired
    private CustomUserDetailsService userDetailsService;
    
    @Autowired
    private JwtAuthenticationFilter jwtAuthenticationFilter;
    
    @Autowired
    private JwtAuthenticationEntryPoint jwtAuthenticationEntryPoint;
    
    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder(12);
    }
    
    @Bean
    public AuthenticationProvider authenticationProvider() {
        DaoAuthenticationProvider authProvider = new DaoAuthenticationProvider();
        authProvider.setUserDetailsService(userDetailsService);
        authProvider.setPasswordEncoder(passwordEncoder());
        return authProvider;
    }
    
    @Bean
    public AuthenticationManager authenticationManager(AuthenticationConfiguration config) throws Exception {
        return config.getAuthenticationManager();
    }
    
    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http
            .csrf(AbstractHttpConfigurer::disable)
            .cors(cors -> cors.configurationSource(corsConfigurationSource()))
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(authz -> authz
                // Public endpoints
                .requestMatchers(
                    "/api/auth/**",
                    "/swagger-ui/**",
                    "/v3/api-docs/**",
                    "/health",
                    "/favicon.ico"
                ).permitAll()
                // Admin endpoints
                .requestMatchers("/api/admin/**").hasRole("ADMIN")
                // All other endpoints require authentication
                .anyRequest().authenticated()
            )
            .exceptionHandling(ex -> ex.authenticationEntryPoint(jwtAuthenticationEntryPoint))
            .authenticationProvider(authenticationProvider())
            .addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);
        
        return http.build();
    }
    
    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        CorsConfiguration configuration = new CorsConfiguration();
        configuration.setAllowedOriginPatterns(Arrays.asList("*"));
        configuration.setAllowedMethods(Arrays.asList("GET", "POST", "PUT", "DELETE", "OPTIONS"));
        configuration.setAllowedHeaders(Arrays.asList("*"));
        configuration.setAllowCredentials(true);
        
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", configuration);
        return source;
    }
}
```

### 6. Authentication controller

```java
package com.example.jwt.controller;

import com.example.jwt.dto.AuthenticationRequest;
import com.example.jwt.dto.AuthenticationResponse;
import com.example.jwt.service.AuthenticationService;
import jakarta.validation.Valid;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/auth")
@CrossOrigin(origins = "*", maxAge = 3600)
public class AuthController {
    
    @Autowired
    private AuthenticationService authenticationService;
    
    /**
     * User login
     */
    @PostMapping("/login")
    public ResponseEntity<AuthenticationResponse> login(
            @Valid @RequestBody AuthenticationRequest request) {
        
        AuthenticationResponse response = authenticationService.authenticate(request);
        return ResponseEntity.ok(response);
    }
    
    /**
     * Refresh a token
     */
    @PostMapping("/refresh")
    public ResponseEntity<AuthenticationResponse> refreshToken(
            @RequestHeader("Authorization") String refreshToken) {
        
        AuthenticationResponse response = authenticationService.refreshToken(refreshToken);
        return ResponseEntity.ok(response);
    }
    
    /**
     * Logout: the access token in Authorization, the refresh token as is in X-Refresh-Token (no Bearer prefix); both are revoked
     */
    @PostMapping("/logout")
    public ResponseEntity<Void> logout(@RequestHeader("Authorization") String token,
                                       @RequestHeader(value = "X-Refresh-Token", required = false) String refreshToken) {
        authenticationService.logout(token, refreshToken);
        return ResponseEntity.ok().build();
    }
    
    /**
     * Validate token validity
     */
    @GetMapping("/validate")
    public ResponseEntity<Boolean> validateToken(@RequestHeader("Authorization") String token) {
        boolean isValid = authenticationService.validateToken(token);
        return ResponseEntity.ok(isValid);
    }
}
```

### 7. Authentication service

```java
package com.example.jwt.service;

import com.example.jwt.dto.AuthenticationRequest;
import com.example.jwt.dto.AuthenticationResponse;
import com.example.jwt.util.JwtUtil;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.stereotype.Service;

@Service
public class AuthenticationService {
    
    @Autowired
    private AuthenticationManager authenticationManager;
    
    @Autowired
    private CustomUserDetailsService userDetailsService;
    
    @Autowired
    private JwtUtil jwtUtil;
    
    @Autowired
    private TokenBlacklistService tokenBlacklistService;
    
    /**
     * Authenticate the user and generate tokens
     */
    public AuthenticationResponse authenticate(AuthenticationRequest request) {
        try {
            // Verify user credentials
            Authentication authentication = authenticationManager.authenticate(
                new UsernamePasswordAuthenticationToken(
                    request.getUsername(),
                    request.getPassword()
                )
            );
            
            // Load user details
            UserDetails userDetails = userDetailsService.loadUserByUsername(request.getUsername());
            
            // Generate tokens
            String accessToken = jwtUtil.generateAccessToken(userDetails);
            String refreshToken = jwtUtil.generateRefreshToken(userDetails);
            
            return new AuthenticationResponse(
                accessToken,
                jwtUtil.getExpirationTime(),
                refreshToken
            );
            
        } catch (BadCredentialsException e) {
            throw new BadCredentialsException("Invalid username or password");
        }
    }
    
    /**
     * Refresh a token
     */
    public AuthenticationResponse refreshToken(String refreshToken) {
        // Remove the Bearer prefix
        String token = refreshToken.startsWith("Bearer ") ? 
            refreshToken.substring(7) : refreshToken;
        
        // The signature, expiry and token_use must all be right: an access token cannot be exchanged for new tokens
        // A refresh token revoked at logout cannot be used either
        if (!jwtUtil.validateToken(token) || !jwtUtil.isRefreshToken(token)
                || tokenBlacklistService.isTokenBlacklisted(jwtUtil.extractJti(token))) {
            throw new RuntimeException("Invalid refresh token");
        }
        
        String username = jwtUtil.extractUsername(token);
        UserDetails userDetails = userDetailsService.loadUserByUsername(username);
        
        String newAccessToken = jwtUtil.generateAccessToken(userDetails);
        
        return new AuthenticationResponse(newAccessToken, jwtUtil.getExpirationTime());
    }
    
    /**
     * Log out and add the jti of both the access token and the refresh token to the blacklist
     * Revoking only the access token would leave the refresh token (kept by the client, or stolen) able to mint new access tokens for 7 days
     */
    public void logout(String token, String refreshToken) {
        String jwtToken = token.startsWith("Bearer ") ? 
            token.substring(7) : token;
        
        // An expired access token need not (and cannot) be parsed; skip it
        if (jwtUtil.validateToken(jwtToken)) {
            tokenBlacklistService.blacklistToken(jwtUtil.extractJti(jwtToken), jwtUtil.extractExpiration(jwtToken));
        }
        
        if (refreshToken != null && jwtUtil.validateToken(refreshToken) && jwtUtil.isRefreshToken(refreshToken)) {
            tokenBlacklistService.blacklistToken(jwtUtil.extractJti(refreshToken), jwtUtil.extractExpiration(refreshToken));
        }
    }
    
    /**
     * Validate a token
     */
    public boolean validateToken(String token) {
        String jwtToken = token.startsWith("Bearer ") ? 
            token.substring(7) : token;
        
        return jwtUtil.validateToken(jwtToken) && 
               !tokenBlacklistService.isTokenBlacklisted(jwtUtil.extractJti(jwtToken));
    }
}
```

## Configuration files

### application.yml

```yaml
# JWT configuration
jwt:
  # Use a strong secret (at least 256 bits); no default, so startup fails without JWT_SECRET and the sample key never reaches production
  secret: ${JWT_SECRET}
  # Access token expiration (15 minutes)
  expiration: 900000
  # Refresh token expiration (7 days)
  refresh-expiration: 604800000

# Spring Security configuration
spring:
  security:
    # OAuth2 configuration (optional)
    oauth2:
      client:
        registration:
          google:
            client-id: ${GOOGLE_CLIENT_ID:}
            client-secret: ${GOOGLE_CLIENT_SECRET:}
            scope: openid,profile,email

# Logging configuration
logging:
  level:
    com.example.jwt: DEBUG
    org.springframework.security: DEBUG
```

## Security best practices

### 1. Key management

```java
// Generate a secure key
public class KeyGenerator {
    public static void main(String[] args) {
        SecretKey key = Jwts.SIG.HS256.key().build();
        String encodedKey = Encoders.BASE64.encode(key.getEncoded());
        System.out.println("Generated key: " + encodedKey);
    }
}
```

### 2. Token blacklist service (logout and revocation)

```java
package com.example.jwt.service;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.RedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.time.Instant;
import java.util.Date;

@Service
public class TokenBlacklistService {
    
    @Autowired
    private RedisTemplate<String, String> redisTemplate;
    
    private static final String BLACKLIST_PREFIX = "jwt:blacklist:";
    
    /**
     * Add a token's jti to the blacklist (the key is the jti, not the whole token)
     */
    public void blacklistToken(String jti, Date expiresAt) {
        // Expire with the token's remaining validity; an already expired token need not be recorded
        Duration remaining = Duration.between(Instant.now(), expiresAt.toInstant());
        if (remaining.isNegative() || remaining.isZero()) {
            return;
        }
        redisTemplate.opsForValue().set(BLACKLIST_PREFIX + jti, "blacklisted", remaining);
    }
    
    /**
     * Check whether the jti is on the blacklist
     */
    public boolean isTokenBlacklisted(String jti) {
        String key = BLACKLIST_PREFIX + jti;
        return Boolean.TRUE.equals(redisTemplate.hasKey(key));
    }
}
```

### 3. Exception handling

```java
package com.example.jwt.exception;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class GlobalExceptionHandler {
    
    @ExceptionHandler(BadCredentialsException.class)
    public ResponseEntity<ErrorResponse> handleBadCredentials(BadCredentialsException e) {
        ErrorResponse error = new ErrorResponse(
            HttpStatus.UNAUTHORIZED.value(),
            "Authentication failed",
            e.getMessage()
        );
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(error);
    }
    
    @ExceptionHandler(JwtException.class)
    public ResponseEntity<ErrorResponse> handleJwtException(JwtException e) {
        ErrorResponse error = new ErrorResponse(
            HttpStatus.UNAUTHORIZED.value(),
            "Token error",
            e.getMessage()
        );
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(error);
    }
}

class ErrorResponse {
    private int status;
    private String error;
    private String message;
    private long timestamp;
    
    public ErrorResponse(int status, String error, String message) {
        this.status = status;
        this.error = error;
        this.message = message;
        this.timestamp = System.currentTimeMillis();
    }
    
    // Getters and Setters
    // ...
}
```

## Usage examples

### 1. Frontend integration

> **Security note**: to demonstrate the flow, the example below stores the access token and refresh token in `localStorage`. Any piece of injected JavaScript on the page (XSS) can read and take them. For web apps that handle personal data or payments, use a Backend for Frontend (BFF) instead: the tokens stay on the backend, and the browser holds only an HttpOnly session cookie. See [System Design series 8-1 Authentication](/en/post/systemdesign/authentication-session-token-oidc/), the section "Browser apps: keep tokens out of the browser".

```javascript
// JavaScript frontend example
class AuthService {
    constructor() {
        this.baseURL = 'http://localhost:8080/api';
        this.token = localStorage.getItem('accessToken');
    }
    
    async login(username, password) {
        try {
            const response = await fetch(`${this.baseURL}/auth/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ username, password })
            });
            
            if (response.ok) {
                const data = await response.json();
                this.token = data.access_token;
                localStorage.setItem('accessToken', this.token);
                localStorage.setItem('refreshToken', data.refresh_token);
                return data;
            } else {
                throw new Error('Login failed');
            }
        } catch (error) {
            console.error('Login error:', error);
            throw error;
        }
    }
    
    async apiCall(endpoint, options = {}) {
        const config = {
            ...options,
            headers: {
                'Authorization': `Bearer ${this.token}`,
                'Content-Type': 'application/json',
                ...options.headers
            }
        };
        
        let response = await fetch(`${this.baseURL}${endpoint}`, config);
        
        // If the token expired, try to refresh it
        if (response.status === 401) {
            await this.refreshToken();
            config.headers['Authorization'] = `Bearer ${this.token}`;
            response = await fetch(`${this.baseURL}${endpoint}`, config);
        }
        
        return response;
    }
    
    async refreshToken() {
        const refreshToken = localStorage.getItem('refreshToken');
        if (!refreshToken) {
            this.logout();
            return;
        }
        
        try {
            const response = await fetch(`${this.baseURL}/auth/refresh`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${refreshToken}`
                }
            });
            
            if (response.ok) {
                const data = await response.json();
                this.token = data.access_token;
                localStorage.setItem('accessToken', this.token);
            } else {
                this.logout();
            }
        } catch (error) {
            console.error('Token refresh failed:', error);
            this.logout();
        }
    }
    
    async logout() {
        const refreshToken = localStorage.getItem('refreshToken');
        if (this.token) {
            // Ask the server to revoke both tokens; clear the local tokens even if the request fails
            await fetch(`${this.baseURL}/auth/logout`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    ...(refreshToken ? { 'X-Refresh-Token': refreshToken } : {})
                }
            }).catch(() => {});
        }
        localStorage.removeItem('accessToken');
        localStorage.removeItem('refreshToken');
        this.token = null;
        window.location.href = '/login';
    }
}
```

### 2. Test example

```java
package com.example.jwt;

import com.example.jwt.util.JwtUtil;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.core.userdetails.User;
import org.springframework.security.core.userdetails.UserDetails;

import java.util.ArrayList;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest
public class JwtUtilTest {
    
    @Autowired
    private JwtUtil jwtUtil;
    
    @Test
    public void testGenerateAndValidateToken() {
        // Create a test user
        UserDetails userDetails = new User("testuser", "password", new ArrayList<>());
        
        // Generate a token
        String token = jwtUtil.generateAccessToken(userDetails);
        assertNotNull(token);
        
        // Validate the token
        assertTrue(jwtUtil.validateToken(token, userDetails));
        
        // Extract the username
        String extractedUsername = jwtUtil.extractUsername(token);
        assertEquals("testuser", extractedUsername);
        
        // Check that the token has not expired
        assertFalse(jwtUtil.isTokenExpired(token));
    }
}
```

## Performance optimization

### 1. Redis cache

```java
@Configuration
@EnableCaching
public class CacheConfig {
    
    @Bean
    public CacheManager cacheManager(RedisConnectionFactory connectionFactory) {
        RedisCacheConfiguration config = RedisCacheConfiguration.defaultCacheConfig()
                .entryTtl(Duration.ofMinutes(15))
                .serializeKeysWith(RedisSerializationContext.SerializationPair
                        .fromSerializer(new StringRedisSerializer()))
                .serializeValuesWith(RedisSerializationContext.SerializationPair
                        .fromSerializer(new GenericJackson2JsonRedisSerializer()));
        
        return RedisCacheManager.builder(connectionFactory)
                .cacheDefaults(config)
                .build();
    }
}
```

### 2. Asynchronous processing

```java
@Service
public class AsyncAuthService {
    
    @Async
    @EventListener
    public void handleUserLogin(UserLoginEvent event) {
        // Record the login log
        // Send notifications
        // Update user statistics
    }
}
```

## Monitoring and logging

### 1. Authentication monitoring

```java
@Component
public class AuthenticationEventListener {
    
    private static final Logger logger = LoggerFactory.getLogger(AuthenticationEventListener.class);
    
    @EventListener
    public void onAuthenticationSuccess(AuthenticationSuccessEvent event) {
        String username = event.getAuthentication().getName();
        logger.info("User {} logged in successfully", username);
    }
    
    @EventListener
    public void onAuthenticationFailure(AbstractAuthenticationFailureEvent event) {
        String username = event.getAuthentication().getName();
        logger.warn("User {} login failed: {}", username, event.getException().getMessage());
    }
}
```

### 2. Performance monitoring

```java
@Aspect
@Component
public class JwtPerformanceAspect {
    
    private static final Logger logger = LoggerFactory.getLogger(JwtPerformanceAspect.class);
    
    @Around("execution(* com.example.jwt.util.JwtUtil.*(..))")
    public Object measureExecutionTime(ProceedingJoinPoint joinPoint) throws Throwable {
        long startTime = System.currentTimeMillis();
        Object result = joinPoint.proceed();
        long endTime = System.currentTimeMillis();
        
        logger.debug("Method {} execution time: {} ms", 
                    joinPoint.getSignature().getName(), 
                    endTime - startTime);
        
        return result;
    }
}
```

## Common problems and solutions

### 1. Handling token expiry

```java
// Automatic token refresh interceptor
@Component
public class TokenRefreshInterceptor implements HandlerInterceptor {
    
    @Autowired
    private JwtUtil jwtUtil;
    
    @Override
    public boolean preHandle(HttpServletRequest request, 
                           HttpServletResponse response, 
                           Object handler) throws Exception {
        
        String token = getTokenFromRequest(request);
        
        if (token != null && jwtUtil.shouldRefreshToken(token)) {
            // Set a response header to tell the frontend to refresh the token
            response.setHeader("X-Token-Refresh-Required", "true");
        }
        
        return true;
    }
}
```

### 2. Handling cross-origin requests

```java
@Configuration
public class CorsConfig implements WebMvcConfigurer {
    
    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/**")
                .allowedOriginPatterns("*")
                .allowedMethods("GET", "POST", "PUT", "DELETE", "OPTIONS")
                .allowedHeaders("*")
                .allowCredentials(true)
                .maxAge(3600);
    }
}
```

## Summary

### Core advantages

1. **Stateless**: the server does not need to store sessions, which suits distributed systems
2. **Scalable**: supports microservice architectures and load balancing
3. **Cross-origin support**: solves the cross-origin problem of traditional sessions
4. **Security**: the digital signature ensures token integrity
5. **Flexibility**: can carry custom user information

### Best practices

1. **Use a strong key**: a random key of at least 256 bits
2. **Appropriate expiry times**: a short-lived access token plus a long-lived refresh token
3. **Token blacklist**: supports logout and emergency revocation
4. **HTTPS transport**: keeps token transmission secure
5. **Input validation**: validate all user input
6. **Error handling**: handle authentication errors gracefully
7. **Monitoring and logging**: record authentication events and exceptions

### Quick command reference

```bash
# Generate a key
openssl rand -base64 32

# Decode the JWT token
echo "eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..." | cut -d. -f2 | base64 -d

# Test the API
curl -X POST http://localhost:8080/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"password"}'

# Call the API with the token
curl -X GET http://localhost:8080/api/users \
  -H "Authorization: Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9..."
```

JWT is the standard solution for authentication in modern web applications, and a correct implementation provides a secure, scalable authentication mechanism. Remember: security should be considered from the very beginning, not added later as a feature.

## Security design best practices

### Algorithm allowlist (against alg=none attacks)
If an attacker tampers with the `alg` field in the JWT header to `none` and the server does not verify the algorithm, signature verification is skipped:

```java
// Correct: enforce the allowed algorithm when parsing
Jwts.parser()
    .verifyWith(secretKey)
    .requireAudience("my-app")
    .build()
    .parseSignedClaims(token);
// jjwt 0.12.x requires a key, which implicitly rejects alg=none
```

**Do not** use a parser configuration that allows an empty algorithm.

### JWT blacklist (JTI blacklist)
The weakness of a stateless JWT: you cannot invalidate it before it expires (for example on logout or account suspension). The fix: store revoked JTIs (JWT IDs) in Redis. The `TokenBlacklistService` above does exactly this, keyed by the jti rather than the whole token:

```java
// Add the JTI when issuing
String jti = UUID.randomUUID().toString();
String token = Jwts.builder().id(jti)...build();

// Add to the blacklist on logout (TTL set to the token's remaining lifetime)
redisTemplate.opsForValue().set("jwt:blacklist:" + jti, "1", remainingTtl, TimeUnit.SECONDS);

// Check the blacklist when validating
if (Boolean.TRUE.equals(redisTemplate.hasKey("jwt:blacklist:" + jti))) {
    throw new JwtException("Token revoked");
}
```

### Refresh token rotation
An access token should be short-lived (15 minutes), combined with a refresh token rotation strategy:
- Issue a new refresh token each time one is used (the old one becomes invalid immediately)
- Store the refresh token in an HttpOnly cookie (not localStorage, to avoid theft by XSS)
- Detect reuse of a refresh token, treat it as a token leak, and revoke all of that user's sessions

### Do not keep access tokens in localStorage
A JWT stored in `localStorage` can be read by XSS scripts. For production, we recommend:
- Access token: in memory (SPA state)
- Refresh token: an HttpOnly + SameSite=Strict cookie

```java
// Spring Boot setting for the refresh token cookie
ResponseCookie cookie = ResponseCookie.from("refresh_token", refreshToken)
    .httpOnly(true)
    .secure(true)
    .sameSite("Strict")
    .maxAge(Duration.ofDays(7))
    .path("/api/auth/refresh")   // sent only to the refresh endpoint
    .build();
response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
```

## References

- [JWT Official Website](https://jwt.io/)
- [RFC 7519 - JSON Web Token](https://tools.ietf.org/html/rfc7519)
- [Spring Security Documentation](https://spring.io/projects/spring-security)
- [JJWT Library](https://github.com/jwtk/jjwt)
- [OWASP JWT Security Guide](https://cheatsheetseries.owasp.org/cheatsheets/JSON_Web_Token_for_Java_Cheat_Sheet.html)