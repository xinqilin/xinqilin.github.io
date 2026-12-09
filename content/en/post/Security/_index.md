---
title: "Security"
description: "Hands-on application security: JWT and JOSE, DPoP, TLS certificate trust and openssl troubleshooting, and Cloudflare Turnstile, with Spring Security; the design of authentication and authorization is in the System Design series."
---

This category holds the implementation of security mechanisms; security from a system design point of view (authentication, authorization, encryption, abuse prevention) is in Part 8 of the System Design series.

## Related series posts

- [Authentication: Sessions, Tokens, and OAuth 2.0/OIDC](/en/post/systemdesign/authentication-session-token-oidc/) (System Design series Part 8-1)
- [Authorization Models and the OWASP API Top 10](/en/post/systemdesign/authorization-owasp-api-top10/) (System Design series Part 8-2)
- [After BOLA Gets Past the BFF: How Microservices Pass Along Who Is Calling and for Whom](/en/post/systemdesign/identity-propagation/) (System Design series Part 8-3: mTLS and token exchange between services)
- [Encryption in Transit and at Rest, and Secrets Management](/en/post/systemdesign/encryption-secrets/) (System Design series Part 8-4)
- [Abuse Prevention: Against Adversaries Who Adapt](/en/post/systemdesign/abuse-prevention/) (System Design series Part 8-5: requiring Turnstile by risk; the server-side verification code is in [Cloudflare Turnstile in practice](/en/post/security/cloudflare-turnstile-vue-spring-boot/) in this category)
- [Guardrails and Safety](/en/post/agent/guardrails/) (Agent series Part 5-3: prompt injection and data leaks in LLM agents)

## Planned (not yet scheduled)

- OAuth2 with Spring Security in practice
- OWASP Top 10 for Java backends (SQL injection, XSS, SSRF)
- Securing Spring Boot Actuator (keeping /env from leaking secrets)
