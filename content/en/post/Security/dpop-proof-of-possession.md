---
title: "DPoP in Practice: Binding Access Tokens to a Key So a Stolen Token Is Useless"
description: "How RFC 9449 DPoP binds an access token to a client key: the proof's fields, server checks, nonces and replay protection, a comparison with Bearer and mTLS, Spring Security support, and how to judge whether to adopt it."
sourceHash: "c98103192cdd"
---

## Scenario and problem

The talk platform's API has always used bearer tokens: `Authorization: Bearer <token>`, and whoever holds the string can use it. Two things happened in a row this quarter:

- A newly launched gateway wrote the full request headers into its access log. The log is kept for 30 days, and the people who can read it include operations, an outsourced vendor, and the log platform itself
- A debug build of the mobile app was uploaded to a test platform, and the refresh token inside was used to obtain a new access token

What the two have in common is that the token left its original client, and a bearer token works as well in someone else's hands as in its owner's. Shortening the lifetime limits the damage, but it cannot invalidate a leaked token itself.

```diagram
title: One token, two outcomes
actors: C Client | AS Auth server | RS Orders API | ATK Attacker
note C: Key pair made, private key stays
  The client first generates an EC key pair (P-256). The private key stays only on the client, and every later request is signed with it as a proof.
C -> AS: code + DPoP proof
  The token request carries a DPoP header: a JWT signed with the private key, with the matching public key in its header.
AS --> C: token_type: DPoP
  The authorization server verifies the proof, writes the public key's thumbprint into the access token's cnf.jkt, and the response's token_type is DPoP rather than Bearer.
C -> RS: token + new proof
  For every API call the client signs a new proof containing this request's HTTP method, URL, and the hash ath of the access token.
note RS: proof key = cnf.jkt [ok]
  The API verifies the proof's signature, method, URL, and time, then confirms that the thumbprint of the public key in the proof equals the token's cnf.jkt before letting the request through.
note ATK: Picks the token out of a log [danger]
  The attacker finds this access token in the gateway's access log.
ATK -> RS: Same token [danger]
  The attacker calls the API with the token. They can generate their own key and sign a well-formed proof, but that public key's thumbprint does not match cnf.jkt.
RS --> ATK: 401: proof mismatch [ok]
  The API returns 401. The token is genuine, but without the matching private key it is just a string that cannot be used.
note C: XSS can borrow the private key [danger]
  But if the attacker can run code inside the client's page, they can use that private key to sign proofs directly while the user has the page open. DPoP stops leaked tokens, not a compromised client.
```

DPoP (Demonstrating Proof of Possession, RFC 9449, September 2023) answers this question: **after a token leaks, how do you make it useless to whoever got it**. The approach is to make every request carry a proof that only the original client can produce.

This post uses JWS, JWK, and JWK thumbprints; if they are unfamiliar, read [JWT, JWS, and JWK Explained](/en/post/security/jose-jwt-jwk/) first.

## The simplest approach and its limits

Before DPoP there were three common approaches:

- **Shorten the access token lifetime**: the usable window after a leak gets shorter, but within the lifetime it still works; refresh tokens live long, so their leaks are more serious
- **Refresh token rotation with reuse detection** (RFC 9700): it can detect that a refresh token was stolen, provided the legitimate client later uses the same token again
- **mTLS binding** (RFC 8705): binds the token to the client's TLS certificate and verifies at the TLS layer, which is the most secure. But browsers and most mobile apps find client certificates hard to manage, and TLS often terminates at a load balancer, so the certificate information has to be passed all the way to the API

DPoP moves "proving possession of the private key" from the TLS layer to the HTTP layer, done with a JWT. Any client that can send HTTP requests and sign can use it.

## Core mechanism

### A proof is a JWT the client signs itself

A proof used when calling an API has a header and payload like this:

```json
{
  "typ": "dpop+jwt",
  "alg": "ES256",
  "jwk": { "kty": "EC", "crv": "P-256", "x": "<base64url>", "y": "<base64url>" }
}
```

```json
{
  "jti": "1f6e4c2a-8b3d-4e5f-9a10-2c7d8e9f0a1b",
  "htm": "GET",
  "htu": "https://api.example.com/orders/1001",
  "iat": 1795334400,
  "ath": "<SHA-256 of the access token, base64url>"
}
```

| Field | Location | Meaning | Rule |
|---|---|---|---|
| `typ` | header | Always `dpop+jwt` | Used to tell it apart from other kinds of JWT |
| `alg` | header | Signature algorithm | Must be asymmetric; cannot be `none` or HMAC |
| `jwk` | header | The client's public key | Must not contain the private key |
| `jti` | payload | Unique value of this proof | A random value of at least 96 bits or a UUID v4; the server uses it for replay protection |
| `htm` | payload | HTTP method | Same as the actual request |
| `htu` | payload | Target URL | Without query and fragment |
| `iat` | payload | Issue time | The server accepts only proofs generated within a few seconds to a few minutes |
| `ath` | payload | SHA-256 of the access token, base64url | Required when calling an API; absent when exchanging for a token, since there is no token yet |
| `nonce` | payload | A nonce issued by the server | Required when the server demands it |

A proof has no `exp`, `iss`, or `aud`. Its scope of validity is determined by `iat` (time), `htm` plus `htu` (this one request), and `ath` (this one token). So **every request must sign a new proof**, and a proof must never be reused.

### Token exchange: the authorization server binds the token to the public key

The client attaches a `DPoP` header to the token request, the same for every grant type:

```http
POST /token HTTP/1.1
Host: idp.example.com
Content-Type: application/x-www-form-urlencoded
DPoP: eyJ0eXAiOiJkcG9wK2p3dCIsImFsZyI6IkVTMjU2Ii...

grant_type=authorization_code&code=...&redirect_uri=...&code_verifier=...
```

After verifying the proof, the authorization server computes the thumbprint of `jwk` (RFC 7638) and binds it to the token:
- **JWT access token**: written into `"cnf": {"jkt": "<thumbprint>"}`
- **Opaque token**: recorded on the authorization server side, and the API gets `cnf.jkt` when it calls introspection

The response's `token_type` is `DPoP`. If `Bearer` comes back, the authorization server did not bind it; a client that needs DPoP protection must discard this response and must not keep using it as an ordinary token.

The refresh token rules differ by client type:
- **Public clients** (SPAs, mobile apps, no client secret): the refresh token is also bound to the same key, and later, when exchanging it for a new token, a proof signed by the same key must be attached
- **Confidential clients** (with a client secret or private key): the refresh token is not bound, because client authentication is already required when exchanging tokens. This lets a confidential client rotate its DPoP key without invalidating the refresh token it holds

The authorization code can also be bound: put the `dpop_jkt` parameter in the authorization request (when using PAR, you can also attach a `DPoP` header to the PAR request), and when the authorization server exchanges the code it confirms that the proof's key matches it. Someone who steals the authorization code cannot obtain a token with their own key. It can be used together with PKCE.

### Calling the API: switch to the DPoP scheme

```http
GET /orders/1001 HTTP/1.1
Host: api.example.com
Authorization: DPoP <access token>
DPoP: <proof for this request only>
```

What the API has to check:

1. There is exactly one `DPoP` header, and it holds a well-formed JWT
2. `typ` is `dpop+jwt`, and `alg` is an asymmetric algorithm you allow
3. Verify the signature with the header's `jwk`, and the `jwk` contains no private key
4. `htm` and `htu` match this request, and `htu` is compared ignoring query and fragment
5. `iat` is within the acceptable time range; if a nonce was issued, `nonce` must match
6. `jti` has not appeared within the time range
7. `ath` equals the hash of this access token
8. The thumbprint of `jwk` equals the token's `cnf.jkt`

Failing any item returns 401:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: DPoP error="invalid_dpop_proof", algs="ES256 PS256"
```

When the proof itself is unacceptable, `error` is `invalid_dpop_proof`. The RFC's example for "the key bound to the token does not match the proof" is `error="invalid_token"` with `error_description="Invalid DPoP key binding"`, which tells the client the problem is in the combination of token and key, so signing another proof will not help.

Item 8 is the core. The first 7 items only prove that "someone signed this proof with some private key"; item 8 connects that private key to the token. This also explains why DPoP can safely use the `jwk` in the header, which does not contradict "do not trust the key named in the header": DPoP never uses this public key to decide "who you are", only to decide "whether you are the party that originally got the token".

### Nonce: stopping pre-generated proofs

`iat` is filled in by the client itself. If an attacker briefly controls the client, for example through XSS on the page, they can sign a batch of proofs with `iat` set in the future, take them away, and use them at leisure on their own machine. The countermeasure in RFC 9449 is for the server to provide a nonce:

```http
HTTP/1.1 401 Unauthorized
WWW-Authenticate: DPoP error="use_dpop_nonce", error_description="Resource server requires nonce in DPoP proof"
DPoP-Nonce: 8Hk2pQx7Tq-3vRz
```

- The authorization server returns 400 with `error` set to `use_dpop_nonce`; the API returns 401 with the error in `WWW-Authenticate`. Both supply the nonce in the `DPoP-Nonce` header
- The client re-signs the proof with the nonce and resends once; later requests all carry the latest nonce, and it is replaced whenever a new `DPoP-Nonce` appears in a response
- Once the server has issued a nonce, it must no longer accept proofs without one
- The authorization server's and the API's nonces are independent and cannot be mixed

A nonce has another benefit: the server no longer has to trust the client's clock. The cost is one extra round trip on the first request and whenever the nonce changes, and the server must be able to validate nonces, for example by encrypting a timestamp as the nonce, or by keeping them in shared storage.

### Downgrade: a DPoP token cannot be used as Bearer

What if an attacker changes `Authorization: DPoP` to `Authorization: Bearer` and simply sends no proof? RFC 9449 says: an API that supports both schemes **must reject a DPoP-bound token sent as Bearer**.

The hole is an old API that only understands Bearer: it does not know what `cnf` means, and if the token's signature and lifetime are correct, it may accept it anyway. In other words, as long as one API still does Bearer only, a stolen token still works there, and **the strength of the binding depends on the weakest API**.

### Metadata

- **Authorization server**: `dpop_signing_alg_values_supported` in the discovery document lists the proof algorithms it accepts. Before adopting, check whether your IdP has this field
- **Client registration**: `dpop_bound_access_tokens: true` makes the authorization server reject every token request from this client that has no DPoP, so it cannot quietly fall back to Bearer somewhere along the way

## What DPoP stops and what it does not

| Scenario | Effective? | Why |
|---|---|---|
| Access token appears in logs, APM, or a proxy | Yes | Without the private key, no proof matching `cnf.jkt` can be signed |
| A public client's refresh token leaks | Yes | The refresh token is also bound to the same key |
| A malicious or compromised API receives the token and proof and forwards them to another API | Yes | The proof's `htu` is the original API's URL, and it does not match any other URL |
| Replaying the same request within the time window | Partly | Relies on `jti` records and the `iat` window; it has a hole when several instances share no record |
| XSS on the page | No | The attacking code has the same privileges as the normal code and can sign proofs with the private key directly; without a nonce it can also pre-sign proofs and take them away |
| Malware on the device gets the private key | No | If the private key leaks, DPoP's premise no longer holds |
| Tampering with the request content | Out of scope | A proof does not cover the body or other headers; integrity relies on TLS |

A browser can use WebCrypto to generate a "non-extractable" private key and store it in IndexedDB. RFC 9449 notes that this makes a stolen token unusable on its own, but an attacker can still ask the browser to sign for them while the page is open. RFC 10017 (OAuth best practices for browser-based apps, August 2026) also points out that an attacker who can run JavaScript in the page has the same privileges as the legitimate application code. So for browser apps, **a BFF that keeps the token out of the browser entirely** is still the more thorough approach, see [Authentication: Sessions, Tokens, and OAuth 2.0 / OIDC](/en/post/systemdesign/authentication-session-token-oidc/).

## Comparing options: Bearer, mTLS, and DPoP

| | Bearer | mTLS binding (RFC 8705) | DPoP (RFC 9449) |
|---|---|---|---|
| Binding layer | No binding | TLS (client certificate) | HTTP (one proof per request) |
| After a token leaks | Still usable | Unusable without the certificate's private key | Unusable without the proof's private key |
| Browsers, SPAs | Yes | Very hard in practice | Yes |
| TLS terminated at a load balancer | No impact | Client certificate info must be passed to the API | No impact, but the `htu` URL needs handling |
| Extra cost per request | None | Verified during the TLS handshake | Sign a JWT, verify a JWT, look up `jti` |
| Replay protection | None | The TLS connection itself | `jti` records, `iat` window, optional nonce |
| Request integrity | Relies on TLS | TLS tightly coupled with the application layer, stronger | Covers only method, URL, and token; the rest relies on TLS |
| Good fit | Low-risk, internal systems | Service to service, where a service mesh or PKI already exists | Public clients, APIs behind several proxy layers |

RFC 9700 (OAuth 2.0 Security Best Current Practice, January 2025) recommends sender-constrained access tokens; the FAPI 2.0 Security Profile (February 2025) requires access tokens to be sender-constrained, using mTLS or DPoP.

## In Java

### Resource server: Spring Security

| Version | Behavior |
|---|---|
| 6.5 | Introduces DPoP. As soon as `oauth2ResourceServer` is configured, `Authorization: DPoP` requests are handled automatically |
| 7.1 | Adds `.dPoP(...)` and makes it opt-in: it is enabled only when you call it explicitly |
| 7.2 | Adds `dPoPProofVerifierFactory(...)`, which lets you replace the proof verifier |

Example with Spring Boot 4.2 (Spring Security 7.2):

```java
@Configuration
class ResourceServerConfig {

    @Bean
    SecurityFilterChain api(HttpSecurity http) throws Exception {
        http
            .authorizeHttpRequests(auth -> auth.anyRequest().authenticated())
            .oauth2ResourceServer(rs -> rs
                .jwt(Customizer.withDefaults())
                .dPoP(Customizer.withDefaults()));   // needed from 7.1; 6.5 has no such method
        return http.build();
    }
}
```

According to the 7.x source, Spring does the following:
- **Proof format**: `typ` must be `dpop+jwt`; `alg` accepts only the RSA and EC families (starting with RS, PS, ES); `jwk` must be present and contain no private key
- **Request matching**: `htm` equals the method, and `htu` equals the request URL as the application sees it
- **Time and replay**: the clock skew for `iat` allows 30 seconds by default; `jti` is checked for duplicates in an in-memory cache
- **Binding to the token**: both `ath` and `cnf.jkt` must match; the access token itself is still verified by the JWT decoder you configure (or by introspection for opaque tokens)
- **Downgrade**: when a DPoP-bound token arrives as Bearer, `BearerTokenAuthenticationFilter` rejects it
- **No server nonce support**: if you need nonces, implement them in the gateway or your own component

Two things to handle before going live:

**Replay protection across several instances**. The default `jti` cache is the memory of a single JVM, and the Javadoc of `DPoPProofReplayValidator.InMemoryCache` also says it is only suitable for a single node. With several instances, the same proof sent to another instance still passes, so switch to a distributed implementation of `org.springframework.cache.Cache`, whose `putIfAbsent` must be an atomic operation across nodes. According to the source, the constructor of `DPoPProofReplayValidator` accepts a `Cache`; putting it in the list passed to `DPoPProofJwtDecoderFactory.createDefaultJwtValidatorFactory(List)` replaces the default one, and from 7.2 you wire it in through `dPoPProofVerifierFactory(...)` of `.dPoP(...)`. If you decide not to do this, at least make sure the logs never record the `DPoP` and `Authorization` headers; otherwise anyone who gets the logs can resend the same request within the time window.

**`htu` behind a reverse proxy**. The client signs `https://api.example.com/orders/1001`, but after TLS terminates at the load balancer, the application may see `http://10.0.1.5:8080/orders/1001`, and every request is rejected because `htu` does not match. Have Spring Boot rebuild the URL from the `X-Forwarded-*` headers the proxy sends:

```yaml
server:
  forward-headers-strategy: framework
```

Set this only when you are sure there is a trusted proxy in front that overwrites these headers; otherwise a client can forge `X-Forwarded-Host` itself. If the gateway rewrites a path prefix (for example turning `/api/orders` into `/orders`), `htu` will not match either, so make the URL the client signs the same as what the API sees.

### Client: generating the proof

The Spring Security OAuth2 Client docs do not currently describe DPoP, and the `RestClient` interceptor sends Bearer, so the client has to generate proofs itself. You can use `DefaultDPoPProofFactory` from the Nimbus OAuth 2.0 SDK, or, as below, `NimbusJwtEncoder`, which Spring Security already has:

```java
public final class DPoPProofSigner {

    private final ECKey key = generateKey();   // the private key exists only in this process's memory
    private final NimbusJwtEncoder encoder =
            new NimbusJwtEncoder((selector, context) -> selector.select(new JWKSet(key)));

    /** For the token exchange: there is no access token yet, so no ath. */
    public String forTokenRequest(String tokenEndpoint, String nonce) {
        return sign("POST", tokenEndpoint, null, nonce);
    }

    /** For API calls: regenerate for every request, including every retry. */
    public String forResource(String method, String url, String accessToken, String nonce) {
        return sign(method, url, accessToken, nonce);
    }

    private String sign(String htm, String url, String accessToken, String nonce) {
        JwsHeader header = JwsHeader.with(SignatureAlgorithm.ES256)
                .type("dpop+jwt")
                .jwk(key.toPublicJWK().toJSONObject())
                .build();
        JwtClaimsSet.Builder claims = JwtClaimsSet.builder()
                .id(UUID.randomUUID().toString())
                .issuedAt(Instant.now())
                .claim("htm", htm)
                .claim("htu", url.split("[?#]", 2)[0]);   // strip query and fragment
        if (accessToken != null) {
            claims.claim("ath", sha256(accessToken));
        }
        if (nonce != null) {
            claims.claim("nonce", nonce);
        }
        return encoder.encode(JwtEncoderParameters.from(header, claims.build())).getTokenValue();
    }

    private static String sha256(String accessToken) {
        try {
            byte[] hash = MessageDigest.getInstance("SHA-256")
                    .digest(accessToken.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(hash);
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static ECKey generateKey() {
        try {
            return new ECKeyGenerator(Curve.P_256).generate();
        } catch (JOSEException e) {
            throw new IllegalStateException(e);
        }
    }
}
```

The order of handling when a nonce is demanded:
1. Send the request with a proof that has no nonce
2. Receive 400 (authorization server) or 401 (API) with error code `use_dpop_nonce`, and read the `DPoP-Nonce` header
3. Sign a new proof with a new `jti` and the nonce, and resend once
4. Later requests all carry the latest nonce; keep the authorization server's and the API's nonces separately

### Two browser-side settings

- **Key**: generate a non-extractable ECDSA P-256 key with WebCrypto and store the `CryptoKey` object in IndexedDB, so it is still the same key after a page reload. Clearing browser data loses the key, and the bound tokens and refresh token become void with it, so the user has to log in again
- **CORS**: `DPoP` is a custom request header, so the API's `Access-Control-Allow-Headers` must include `DPoP` and `Authorization`; `Access-Control-Expose-Headers` must include `DPoP-Nonce` and `WWW-Authenticate`, otherwise the frontend cannot read the nonce and the error reason

## Pitfalls and gotchas

- **All DPoP requests get 401 after upgrading from 6.5 to 7.1**: from 7.1 DPoP must be enabled explicitly, and without `.dPoP(...)` the `Authorization: DPoP` requests are not handled; sending the token as Bearer instead is stopped by the downgrade check
- **`htu` mismatch**: a reverse proxy, TLS termination, a gateway rewriting paths, or a different way of writing the default port (`:443`) all make the URL the client signed differ from what the server sees
- **Reusing the old proof on retry**: the `jti` is duplicated and rejected as a replay. The HTTP client's automatic retry must be able to generate a fresh proof
- **Inaccurate client clock**: Spring allows only 30 seconds of clock skew for `iat` by default, and a phone whose time is off by a few minutes may have all its proofs rejected. The RFC's solution is the server nonce, but Spring's resource server does not support it
- **Signing proofs with Ed25519**: Spring accepts only the RSA and EC families of algorithms
- **The authorization server returned `token_type: Bearer`**: it means no binding. Set `dpop_bound_access_tokens` for clients that need DPoP, and check `token_type` in the client
- **Changing the key means obtaining the token again**: the token is bound to the old key; a public client's refresh token is bound along with it
- **Logging the `DPoP` header**: the token and proof leak together, and the same request can be resent within the time window
- **Replay protection per instance**: the default in-memory cache is not shared

### Attack scenarios

| Attack | How it happens | Defense |
|---|---|---|
| Downgrade to Bearer | Change `Authorization: DPoP` to `Bearer` and send no proof | An API that supports DPoP must reject Bearer requests whose token has `cnf.jkt`; all APIs must be upgraded |
| Pre-generated proofs | Sign a batch of proofs with future `iat` during an XSS and take them away | Server nonce; shorten the access token lifetime, and `ath` makes a proof live at most until the token expires |
| Resending an intercepted request | Same URL, same token, resent within the time window | A shared `jti` record, a short time window |
| Stealing an authorization code to get a token | Exchange for a DPoP token with their own key | PKCE; bind the authorization code with `dpop_jkt` in the authorization request |
| Using another kind of JWT as a proof | Put an ID token or another signed JWT in the `DPoP` header | Check that `typ` must be `dpop+jwt` |

## When to use / when not to use

Worth adopting:
- Public clients (mobile apps, SPAs that cannot use a BFF) holding long-lived refresh tokens
- High-value APIs: payments, refunds, personal data queries
- Tokens pass through several layers of gateways, proxies, logs, and monitoring platforms, so there are many leak points that are hard to control
- Regulation or industry standards require sender-constrained tokens, for example when adopting FAPI 2.0

Hold off:
- Services already have mTLS between them (for example a service mesh); certificate binding per RFC 8705 is more direct
- A browser app can use a BFF: the token stays out of the browser, which is more thorough than doing DPoP in the browser
- The IdP, gateway, or API framework does not support it yet: DPoP needs the authorization server to issue bound tokens and every API to verify proofs, and doing only half gets bypassed by downgrade
- The biggest risk is actually XSS: fix XSS and set a CSP first; DPoP helps little against an already compromised page

On cost: every request adds one ES256 signature and one verification, which is negligible next to network latency. The real cost is operational: shared replay-protection storage, URLs behind proxies, nonce support, client clocks, and getting every API upgraded.

## References

- RFC 9449, "OAuth 2.0 Demonstrating Proof of Possession (DPoP)", September 2023
- RFC 7638, "JSON Web Key (JWK) Thumbprint"; RFC 7800, "Proof-of-Possession Key Semantics for JSON Web Tokens (JWTs)"
- RFC 8705, "OAuth 2.0 Mutual-TLS Client Authentication and Certificate-Bound Access Tokens"
- RFC 9700, "Best Current Practice for OAuth 2.0 Security", January 2025
- RFC 10017, "OAuth 2.0 for Browser-Based Applications", August 2026: <https://www.rfc-editor.org/rfc/rfc10017>
- FAPI 2.0 Security Profile, February 2025: <https://openid.net/specs/fapi-security-profile-2_0-final.html>
- Spring Security Reference: DPoP-bound Access Tokens: <https://docs.spring.io/spring-security/reference/servlet/oauth2/resource-server/dpop-tokens.html>
- Spring Security source code (main and 6.5.0 as of 2026-11): `OAuth2ResourceServerConfigurer`, `DPoPProofJwtDecoderFactory`, `DPoPProofReplayValidator`, `DPoPAuthenticationProvider`, `BearerTokenAuthenticationFilter`: <https://github.com/spring-projects/spring-security>
- Nimbus OAuth 2.0 SDK with OpenID Connect extensions: `DefaultDPoPProofFactory`: <https://bitbucket.org/connect2id/oauth-2.0-sdk-with-openid-connect-extensions>
