---
title: "JWT, JWS, and JWK Explained: The JOSE Family, Claim Validation, and Key Rotation"
description: "How JWS, JWE, JWK, and JWT divide the work in the JOSE family, how to validate the header and claims such as iss, aud, and jti, the RFC 8725 attacks, kid-based key rotation, and when to pick JWT over an opaque token."
sourceHash: "c94e9696ff28"
---

## Scenario and problem

Every request to the order API of a talk platform carries a JWT. The first version of the code handled it like this: split the token on `.`, Base64-decode the middle part, and read `sub` as the user ID. It ran for a year without incident, until a security review asked a few questions:

- Who signed this token? If anyone can build their own payload, would you accept it as is?
- The authorization server (IdP) issues tokens to the order API, the payment API, and the back office. Would a token issued for the payment API pass when sent to the order API?
- Where does the public key for verifying signatures come from? The IdP rotates keys next month: does the API need downtime for a config change?
- After login, the user gets an ID token. What happens if the frontend mistakenly sends it as an access token?

```diagram
title: What a JWT has to pass at the API
row: C Client | API Orders API
row: IDP Auth server | ATK Attacker
step: Issuance
  The authorization server signs the JWT with its own private key, and the kid in the header says which key was used.
IDP -> C: signed JWT
note IDP: private-key signature, kid = k-2026-11
step: Call with the token
  The client sends the JWT to the order API in the Authorization header. The API does not need a database lookup: if the signature verifies, it can trust the contents.
C -> API: Bearer JWT
step: Find the public key by kid
  The API fetches the list of public keys from the IdP's public JWKS endpoint and uses the kid to pick the matching one. The list is cached, not fetched on every request.
API -> IDP: fetch JWKS
note API: cache the key list
step: Check each item
  Before verifying the signature, confirm that alg is in your own allowed list. After the signature passes, check that iss is a trusted issuer, aud includes you, exp has not passed, and typ is an access token. Reject on any mismatch.
note API: alg, signature, iss, aud, exp, typ [ok]
step: Key rotation
  The new public key was published in the JWKS well before use. Only after every verifier's cache has refreshed does the IdP start signing with it, and new tokens carry the new kid. If the cache does not have this kid yet, the API refetches the JWKS once, but that is only a fallback and cannot replace the order "publish first, switch later".
IDP -> C: new key
API -> IDP: refetch
step: The attacker's token
  Someone changes alg to none, sends a token meant for the payment API to the order API, or sends an ID token as an access token. All of these must be stopped by the checks in the previous step.
ATK -> API: forged token [danger]
note ATK: self-signed, meant for others [danger]
```

The answers to these questions are not in the JWT's contents but in how the verifier verifies it. This post starts from the whole JOSE family, explains which header and claim should be checked by whom and by what rule, how public keys are published and rotated, and finally weighs when to use a JWT and when to use an opaque token.

The definitions of the seven registered claims and basics such as NumericDate being seconds rather than milliseconds are already covered in [Issuing Your Own JWTs with Spring Security](/en/post/security/jwt-spring-security/), so this post does not repeat them and focuses on validation.

## The JOSE family: five specs, one job each

JWT is often treated as a single thing, but it is a combination of a series of IETF JOSE (JSON Object Signing and Encryption) specs:

| Spec | RFC | Responsible for |
|---|---|---|
| JWS (JSON Web Signature) | 7515 | How to sign a piece of content, and the signed format |
| JWE (JSON Web Encryption) | 7516 | How to encrypt a piece of content, and the encrypted format |
| JWK (JSON Web Key) | 7517 | How to represent a key in JSON; several keys form a JWK Set |
| JWA (JSON Web Algorithms) | 7518 | Which algorithm and parameters each name such as `RS256`, `ES256`, and `A256GCM` stands for |
| JWT (JSON Web Token) | 7519 | The format of a set of claims, and how to put them in a JWS or JWE |

One-line division of labor: **a JWT is the content, JWS and JWE are the envelope, JWK is the key, and JWA is the table of key and lock models**.

What people usually call a "JWT" is almost always "a JWT carried in a JWS and represented in Compact Serialization":

```
base64url(header) . base64url(payload) . base64url(signature)
```

The signing input is the ASCII string of the first two parts (including the dot between them), so the header is also protected by the signature: changing any single character of the header breaks the signature. The payload is only Base64URL-encoded, so **anyone can read it**. To keep the content confidential you need JWE, whose compact format has five parts: header, encrypted content key, IV, ciphertext, and authentication tag. In practice access tokens rarely use JWE, because the simpler approach is not to put data that should not be public into the token at all.

Another point that is often overlooked: **a JWT is not the same as an access token**. The same format is used in many places:

| Purpose | Who signs | Who verifies |
|---|---|---|
| Access token (RFC 9068) | Authorization server | Resource server (API) |
| ID token (OpenID Connect) | Authorization server | The client, to confirm who the user is |
| Client assertion (`private_key_jwt`) | The client | Authorization server, in place of a client secret |
| DPoP proof (RFC 9449) | The client | Authorization server and API |

The format is the same and the structure is similar, so a verifier that does not tell "which kind of JWT this is" may accept one kind as another. The `typ` and "mutually exclusive validation rules" below deal with exactly this.

## Header: decides how to verify, and is also an attack entry point

The header tells the verifier "which algorithm and which key" to use to verify this token. The problem is that the header is part of the token, so **its content is chosen by whoever sends the token**. The verifier must first decide what it accepts, and then compare the header against that, instead of doing what the header says.

| Parameter | Meaning | How the verifier should treat it |
|---|---|---|
| `alg` | Signature algorithm, required | Compare against your own allowlist and reject if it is not on it; never accept `none` |
| `typ` | Media type of the whole JWT | Used to tell token kinds apart: an access token is `at+jwt`, a DPoP proof is `dpop+jwt` |
| `kid` | Key identifier, format not specified | Use it only as a lookup key; never use it to build SQL or a file path |
| `cty` | Media type of the payload | Only used for nested JWTs (signed first, then encrypted) |
| `crit` | Extension parameters the recipient must understand | If any entry is not recognized, the whole token must be rejected |
| `jku`, `x5u` | A URL saying where the public key or certificate is | Do not fetch it; the public key source should be your own configured issuer and `jwks_uri` |
| `jwk`, `x5c` | Puts the public key or certificate chain directly in the header | A regular access token should not trust it; a DPoP proof is the exception, see below |

The last two rows deserve some thought. If the verifier uses "whatever public key the header gives", an attacker only has to generate a key pair, sign a payload with the private key, and put the public key in the header, and the signature will of course verify. A signature only proves that "this token was signed by some private key"; **trust comes from whom that key belongs to**, and that information must come from outside the token: a pre-configured issuer and the JWKS it publishes.

The DPoP proof is the counterexample: its header carries a `jwk` by design, and the verifier does verify the signature with that public key. It is safe because DPoP does not establish identity through this public key; it checks whether the key's thumbprint matches the value bound in the access token. This is expanded in [the DPoP post](/en/post/security/dpop-proof-of-possession/).

## Claims: every one needs someone to validate it

The seven registered claims of RFC 7519 are all optional in the spec; which ones are required is decided by the protocol on top. For an access token, the required set under RFC 9068 is `iss`, `exp`, `aud`, `sub`, `client_id`, `iat`, and `jti`, and the header `typ` is also required, with the value recommended to be `at+jwt` (the full media type is `application/at+jwt`).

From the verifier's point of view, each claim corresponds to a question to answer:

| Claim | Question to answer | Validation rule | Common mistake |
|---|---|---|---|
| `iss` | Who signed it? | Compare verbatim with the configured issuer; the signing key must belong to this issuer | A trailing `/` makes the comparison fail; comparing only a domain prefix |
| `aud` | Who is it for? | Must include your own identifier; it may be a string or an array | Not validated at all, so a token for the payment API also works on the order API |
| `exp` | Still valid? | The current time must be before `exp`, with a small clock skew allowed | A skew of several minutes effectively extends the token's lifetime |
| `nbf` | In effect yet? | The current time must not be before `nbf` | Issuer and verifier clocks are out of sync |
| `iat` | How long ago was it signed? | The spec does not require rejecting based on it; an application may use it to limit token age | Adding a fixed number of seconds to `iat` as the expiry and ignoring `exp` |
| `sub` | About whom? | Stable and unique under the same `iss` | Using email as `sub`, so a user who changes email becomes a different person |
| `jti` | Which token is it? | Record seen values when you need replay protection or revocation | Recording `jti` without an expiry, so storage grows without bound |
| `client_id` | Which application obtained it? | Check it when features must be restricted per client | Treating `client_id` as the user's identity |
| `scope` | What kind of actions are allowed? | Compare with the permission the endpoint needs | Thinking that having a scope grants access to every record |
| `cnf` | Which key is it bound to? | When bound, require the requester to prove possession of that private key | Having `cnf` but still accepting Bearer-style requests |

A few points need more explanation:

**`iss` and the key must match**. RFC 8725 requires: when a token has `iss`, the verifier must confirm that the key used for the signature belongs to that issuer. Reading `iss` only after "the signature passed" is not enough. In a system that trusts several IdPs at once, a token signed by A's key with `iss` set to B would be treated as issued by B. The correct order is: `iss` (or configuration) decides which JWKS to use first, and then that JWKS verifies the signature.

**In practice, always validate `aud`**. RFC 8725 says: when the same issuer issues tokens to several audiences, `aud` must be present and must be checked. A company's internal IdP almost always serves several APIs at once, so the conclusion is to always validate it.

**`scope` is not data permission**. A scope says "which kind of actions this client may perform on behalf of the user", such as `orders:read`. It does not mean this user can read every order; object-level authorization still has to be checked inside the API, see [Authorization Models and the OWASP API Top 10](/en/post/systemdesign/authorization-owasp-api-top10/).

**The cost of `jti`**. `jti` is just a unique value. For it to work, the verifier has to record the values it has seen, at least until that token's `exp`. Multiple API instances need to share this record, which calls for shared storage such as Redis, adding one lookup per request. So for most access tokens the `jti` is only used for auditing and revocation lists; only scenarios that need per-use replay protection, such as DPoP proofs and one-time client assertions, actually look it up.

**`cnf` makes a token no longer usable by whoever picks it up**. RFC 7800 defines the `cnf` (confirmation) claim, which describes "the holder of this token must be able to prove possession of a particular key". DPoP puts `jkt` in it, which is the key's thumbprint.

**Validation rules for different kinds of JWT must be mutually exclusive**. RFC 8725 recommends making sure a token of kind A can never pass the validation for kind B. The most direct method is `typ`: access tokens use `at+jwt`, and RFC 9068 requires an API to accept only `at+jwt` or `application/at+jwt` and reject everything else. The `aud` of an ID token is the client's `client_id`, not the API's identifier, so as long as the API validates `aud`, it is also stopped at that check.

## JWK and JWKS: how public keys are published and rotated

### What a public key looks like

```json
{
  "kty": "EC",
  "crv": "P-256",
  "x": "<X coordinate, 32 bytes, base64url>",
  "y": "<Y coordinate, 32 bytes, base64url>",
  "kid": "k-2026-11",
  "use": "sig",
  "alg": "ES256"
}
```

| Parameter | Meaning |
|---|---|
| `kty` | Key type: `RSA`, `EC`, `OKP` (Ed25519 and others), `oct` (symmetric key); required |
| `crv`, `x`, `y` / `n`, `e` | Key material, depending on `kty` |
| `kid` | Identifier, free-form; should be unique within one JWKS |
| `use` | `sig` (signing) or `enc` (encryption) |
| `alg` | The algorithm this key is intended to be used with |
| `x5c` | The corresponding X.509 certificate chain, in standard Base64 rather than base64url |

Putting several public keys into `{"keys": [...]}` gives you a JWK Set (JWKS). The authorization server tells everyone where to fetch it through `jwks_uri` in the discovery document (`/.well-known/openid-configuration`, or `/.well-known/oauth-authorization-server` from RFC 8414). A verifier only needs to be configured with the issuer; everything else comes from the discovery document, which is how Spring Security's `issuer-uri` works. For the concepts of certificate chains and trust lists, compare [Web Certificate Trust Illustrated](/post/security/web-certificate-trust/).

### Rotation: publish first, switch next, remove last

Keys must be replaced periodically, and also be replaceable in an emergency if one leaks. `kid` lets the old and new keys coexist:

1. **Publish**: add the new public key to the JWKS and keep the old one. At this point no token has been signed with the new key yet
2. **Wait for caches to refresh**: wait until every verifier's JWKS cache has expired. Spring Security caches in memory for 5 minutes by default, but if a CDN or gateway sits in between, the cache can last longer, so go by the longest layer
3. **Switch**: start signing with the new private key; the `kid` of new tokens points to the new key
4. **Remove**: only after every token signed by the old key has expired, that is, after the maximum lifetime of an access token has passed, remove the old public key from the JWKS

Reversing the order causes trouble: if you sign with the new key first, the verifier's cache does not have this `kid` yet, and every new token fails verification. Many libraries refetch the JWKS once when they meet an unknown `kid`, but there is usually a rate limit, so do not bet correctness on that behavior.

Emergency replacement (a leaked private key) goes the opposite way: remove the stolen public key from the JWKS immediately, accept that every token signed with it becomes invalid together, and that users must log in again. Removal only affects later fetches: the old public key in a verifier's cache (including a CDN in between) stays valid until it expires, so wait for it to expire or actively clear the caches at every layer.

### JWK thumbprint: a key's fingerprint

RFC 7638 defines how to compute a stable fingerprint for a public key: take only the required members, sort them by name, strip all whitespace, hash (usually SHA-256), and finally represent the result in base64url.

| `kty` | Members used in the computation (in order) |
|---|---|
| `RSA` | `e`, `kty`, `n` |
| `EC` | `crv`, `kty`, `x`, `y` |
| `OKP` (RFC 8037) | `crv`, `kty`, `x` |
| `oct` | `k`, `kty` |

Optional fields such as `kid`, `use`, and `alg` do not take part in the computation, so the same key has the same thumbprint no matter how detailed its description is. There are two common uses:
- **As the `kid`**: no separate numbering is needed; the key itself determines the identifier
- **Binding a token**: DPoP puts this thumbprint in the access token's `cnf.jkt`, and when the API receives a request it compares it with the thumbprint of the public key in the proof

## Known attacks and the matching validation rules

RFC 8725 (JWT Best Current Practices, 2020) collects attacks that have actually happened. Set against the header and claims above:

| Attack | How it happens | Defense |
|---|---|---|
| `alg: none` | Change the algorithm to `none` and drop the signature; the verifier follows the header and skips verification | The verifier fixes the allowed algorithms and does not accept `none` |
| RS256 swapped to HS256 | The verifier verifies RS256 with an RSA public key; the attacker changes it to HS256 and signs using the public RSA key as the HMAC secret, which passes if the library switches algorithms based on the header | Pair each key with only one algorithm; do not let the header decide which algorithm to verify with |
| Weak HMAC secret | The HS256 secret is a memorable string, and an attacker with one token can brute-force it offline | Use a random value of sufficient length for symmetric keys, not a password someone can remember |
| `kid` injection | The verifier uses `kid` to query a database or read a file, and the attacker puts SQL or `../` in `kid` | Use `kid` only as a lookup key, and reject if not found |
| Trusting the key named in the header | The verifier fetches the public key from `jku` or `x5u`, or uses `jwk` directly, so the attacker can sign with their own key | Public keys come only from the configured issuer; fetching from `jku` also becomes SSRF |
| Cross-service substitution | A token meant for the payment API is used against the order API | Validate `aud` |
| Cross-kind confusion | An ID token or another kind of JWT is used as an access token | Tell them apart with `typ`; validation rules for different kinds are mutually exclusive |
| Compress before encrypt | JWE content is compressed and then encrypted, and the ciphertext length leaks the content | Do not compress content that will be encrypted |

The revision of RFC 8725, `draft-ietf-oauth-rfc8725bis`, is currently draft -10 (2026-08-21), has been sent to the RFC Editor, and is not yet published. It adds a few new threats and countermeasures, such as limiting the decompressed size of JWE, limiting hash iteration counts, checking the kind of JWT format so that different formats are not confused with each other, and raising the library requirement for `none` to MUST NOT. Until it is published, go by RFC 8725.

## In Java: validating JWTs with Spring Security

The examples below use Spring Boot 4.2 (Spring Security 7.2).

### Basic setup: issuer, audience, and algorithm

```yaml
spring:
  security:
    oauth2:
      resourceserver:
        jwt:
          issuer-uri: https://idp.example.com
          audiences: https://api.example.com/orders
```

- `issuer-uri`: finds `jwks_uri` from the discovery document, verifies signatures with the public keys there, and checks that `iss` must equal this value
- `audiences`: checks that `aud` must include this value
- Algorithm allowlist: the Spring Security docs say that `NimbusJwtDecoder` trusts only RS256 by default. When the IdP uses another algorithm, list it explicitly with the builder's `jwsAlgorithms(...)`, see the code in the next section. In the docs, Boot's `jws-algorithms` property is demonstrated together with `jwk-set-uri`; before using it together with `issuer-uri`, confirm that your version applies it

The default validator also checks `exp` and `nbf` (allowing 60 seconds of clock skew), and that `typ` must be `JWT` or absent.

### When the IdP issues `at+jwt`

Starting with Spring Security 7.0, the whole `JwtValidators.createDefault...` family adds `JwtTypeValidator.jwt()`, which accepts only a `typ` of `JWT` or no `typ`. If the IdP issues access tokens with `typ: at+jwt` per RFC 9068, the default setup rejects them, and you need to switch to the RFC 9068 validator (available since 6.5):

```java
@Configuration
class JwtConfig {

    private static final String ISSUER = "https://idp.example.com";

    @Bean
    JwtDecoder jwtDecoder() {
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withIssuerLocation(ISSUER)
                .jwsAlgorithms(algorithms -> algorithms.add(SignatureAlgorithm.ES256))
                .build();
        decoder.setJwtValidator(JwtValidators.createAtJwtValidator()
                .issuer(ISSUER)
                .audience("https://api.example.com/orders")
                .clientId("orders-web")
                .build());
        return decoder;
    }
}
```

The Javadoc of `AtJwtBuilder` states that to comply with RFC 9068, at least `issuer`, `audience`, and `clientId` must all be specified, and the example in the official docs has all three. `clientId(...)` requires every token's `client_id` to equal the specified value; when one API serves several clients, the builder's validators are indexed by claim name, so you can replace the `client_id` one with `validators(...)`.

Once you declare your own `JwtDecoder` bean, Spring Boot no longer builds validators from the YAML `issuer-uri` and `audiences`, so the `iss` and `aud` checks must be configured yourself as above. On 6.5, you also need to add `.validateTypes(false)` when building the decoder, otherwise Nimbus checks `typ` by its own rules first; from 7.0 this is the default.

### Caching the JWKS

By default each instance caches the public key list in its own memory for 5 minutes. To use a shared cache, add `.cache(...)` to the builder, and keep the validator setup as it was:

```java
// Replaces jwtDecoder() in JwtConfig from the previous section
@Bean
JwtDecoder jwtDecoder(CacheManager cacheManager) {
    NimbusJwtDecoder decoder = NimbusJwtDecoder.withIssuerLocation(ISSUER)
            .jwsAlgorithms(algorithms -> algorithms.add(SignatureAlgorithm.ES256))
            .cache(cacheManager.getCache("jwks"))
            .build();
    decoder.setJwtValidator(JwtValidators.createAtJwtValidator()
            .issuer(ISSUER)
            .audience("https://api.example.com/orders")
            .clientId("orders-web")
            .build());
    return decoder;
}
```

- **Always set a TTL**: after switching to a shared cache, the expiry is decided by that cache's own configuration, no longer 5 minutes. A cache without a TTL (for example `ConcurrentMapCacheManager`, or a Redis cache without `time-to-live`) never expires, and public keys the IdP has removed stay on the API side forever
- **The cache must exist**: `getCache` returns `null` when the cache does not exist and cannot be created, so first confirm that the `jwks` cache is configured
- Whichever you use, the cache time is the minimum you must wait when rotating keys, and also how long the old public key remains valid after an emergency replacement

### Computing a key's thumbprint

The JOSE library underlying Spring Security is Nimbus JOSE + JWT:

```java
ECKey key = new ECKeyGenerator(Curve.P_256).generate();
Base64URL jkt = key.toPublicJWK().computeThumbprint();   // SHA-256 by default
```

`computeThumbprint()` picks the members and sorts them by the rules of RFC 7638, and the result is the value DPoP puts into `cnf.jkt`.

## JWT or opaque token?

|  | JWT (self-contained) | Opaque token (random string) |
|---|---|---|
| How the API verifies | Verifies the signature locally, no call to the IdP | Calls the IdP's introspection (RFC 7662), usually caching the result |
| Revocation | Valid until `exp`, unless you maintain a revocation list separately | Invalid immediately once the IdP revokes it, at most one cache period late |
| Content | The payload is readable by anyone | Just a random value; only the IdP knows what it represents |
| Size | Hundreds to over a thousand bytes, carried in every request | A few dozen bytes |
| When the IdP is down | Already-issued tokens can still be verified | Introspection fails, and the API cannot verify |

How to choose:
- **Internal API, your own IdP**: a JWT with a short lifetime (5 to 15 minutes) plus a refresh token is the most common and the least work. The revocation delay equals the access token's lifetime, and you must be able to accept it
- **Immediate revocation needed, or the token goes to a third party**: use an opaque token. A third party that receives a JWT can read the data inside; an opaque token is meaningful only to the IdP
- **Both**: issue opaque tokens externally, and have the gateway exchange them with the IdP for a JWT before passing them to internal services (often called a phantom token). Outsiders cannot see the content, and internal services can still verify locally

## Pitfalls and gotchas

- **Decoding without verifying**: Base64-decoding the middle part to read `sub` means accepting any token anyone makes up. A JWT decoder on a web page only decodes; it does not mean the token is valid
- **Trailing slash on `iss`**: `https://idp.example.com` and `https://idp.example.com/` are different strings, and the configured value must match the one in the token verbatim
- **`aud` has two types**: it may be a string for a single audience and an array for several, and your own validation logic must handle both
- **All tokens rejected after upgrading to Spring Security 7**: the IdP signs `at+jwt`, and the new default validator accepts only `JWT`, see the previous section
- **Clock skew set too large**: allowing 10 minutes of skew means every token lives 10 minutes longer
- **JWKS cached by an intermediate layer**: during rotation you waited only the application's 5 minutes, but the CDN had cached it for 1 hour
- **Printing the whole token into logs**: a bearer token can be used by whoever picks it up, and access to the logging system is usually much broader than access to the API. Log only the `jti` or a hash of the token; to make a leaked token useless by itself, see [DPoP](/en/post/security/dpop-proof-of-possession/)
- **Putting personal data in the payload**: Base64URL is not encryption, and putting an email or phone number in a token hands it to every system that touches it

## When to use / when not to use

Good fit for JWT:
- Several APIs each need to verify tokens issued by the same IdP, without asking the IdP on every request
- You can accept "revocation has to wait for the token to expire", or are willing to shorten the access token lifetime to a few minutes

Not a good fit for JWT (or at least do not rely on it alone):
- You need immediate revocation, for example kicking out a user right away when an account is stolen
- The token goes to a third party and the payload has information that should not be public
- You want to replace a session with a JWT to store a lot of user state: the token keeps growing, and changing one value requires reissuing it

## References

- RFC 7515, "JSON Web Signature (JWS)"; RFC 7516, "JSON Web Encryption (JWE)"
- RFC 7517, "JSON Web Key (JWK)"; RFC 7518, "JSON Web Algorithms (JWA)"
- RFC 7519, "JSON Web Token (JWT)"
- RFC 7638, "JSON Web Key (JWK) Thumbprint"; RFC 8037, "CFRG Elliptic Curve Diffie-Hellman (ECDH) and Signatures in JSON Object Signing and Encryption (JOSE)"
- RFC 7800, "Proof-of-Possession Key Semantics for JSON Web Tokens (JWTs)"
- RFC 8725, "JSON Web Token Best Current Practices"
- draft-ietf-oauth-rfc8725bis-10, "JSON Web Token Best Current Practices" (2026-08-21, Internet-Draft, not yet published): <https://datatracker.ietf.org/doc/draft-ietf-oauth-rfc8725bis/>
- RFC 9068, "JSON Web Token (JWT) Profile for OAuth 2.0 Access Tokens"
- RFC 8414, "OAuth 2.0 Authorization Server Metadata"; RFC 7662, "OAuth 2.0 Token Introspection"
- Spring Security Reference: OAuth 2.0 Resource Server JWT, Migration to 7.0 (OAuth 2.0): <https://docs.spring.io/spring-security/reference/>
