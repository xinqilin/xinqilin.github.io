---
title: "Security"
description: "應用程式安全的實作：JWT 與 JOSE、DPoP、TLS 憑證信任與 openssl 排錯、Cloudflare Turnstile，搭配 Spring Security；身分驗證與授權的設計在 System Design 系列"
---

這個分類放安全機制的實作；從系統設計角度看安全（身分驗證、授權、加密、濫用防護）寫在 System Design 系列的 Part 8。

## 相關系列文章

- [身分驗證：Session、Token 與 OAuth 2.0／OIDC](/post/systemdesign/authentication-session-token-oidc/)（System Design 系列 Part 8-1）
- [授權模型與 OWASP API Top 10](/post/systemdesign/authorization-owasp-api-top10/)（System Design 系列 Part 8-2）
- [BOLA 穿過 BFF 之後：微服務之間怎麼傳遞「誰在呼叫、代表誰」](/post/systemdesign/identity-propagation/)（System Design 系列 Part 8-3，服務之間的 mTLS 與 token exchange）
- [傳輸與資料加密及 Secrets 管理](/post/systemdesign/encryption-secrets/)（System Design 系列 Part 8-4）
- [濫用防護：對付會調整策略的對手](/post/systemdesign/abuse-prevention/)（System Design 系列 Part 8-5，依風險要求 Turnstile 驗證；伺服器端驗證的寫法在本分類的 [Cloudflare Turnstile 實戰](/post/security/cloudflare-turnstile-vue-spring-boot/)）
- [護欄與安全](/post/agent/guardrails/)（Agent 系列 Part 5-3，LLM agent 的 prompt injection 與資料外洩）

## 預計撰寫（尚未排定時間）

- OAuth2 搭配 Spring Security 實戰
- OWASP Top 10 for Java 後端（SQL Injection、XSS、SSRF）
- Spring Boot Actuator 安全設定（避免 /env 洩漏 secrets）
