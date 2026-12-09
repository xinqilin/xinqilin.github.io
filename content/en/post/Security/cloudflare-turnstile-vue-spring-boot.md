---
title: "Cloudflare Turnstile in Practice: Integrating Vue 3 and Spring Boot"
description: "Integrating Cloudflare Turnstile with Vue 3 and Spring Boot: two ways to write the frontend widget, server-side siteverify validation, replay protection, safe retries, hostname locking, and a quick reference of error codes."
sourceHash: "69e29f57d42b"
---

## Why choose Turnstile

| Option | Price | User experience | Privacy |
|---|---|---|---|
| Cloudflare Turnstile | Free (no traffic cap) | Invisible in most cases | Does not depend on Google, issues no tracking cookies |
| reCAPTCHA v3 | Free (with a quota) | Invisible, but the score threshold has to be tuned yourself | Google collects user behavior |
| hCaptcha | Has a free tier | May show a puzzle interaction | More privacy-focused, not Google |

Turnstile uses JavaScript challenges plus machine learning to assess visitors, and most real users pass without any interaction. A sitekey does not need a paid Cloudflare plan.

---

## How it works and the two-sided flow

```
Vue SPA                Cloudflare CDN          Spring Boot backend
  │                          │                        │
  │  1. Load api.js          │                        │
  │─────────────────────────▶│                        │
  │                          │                        │
  │  2. widget completes the challenge, returns token  │
  │◀─────────────────────────│                        │
  │                                                    │
  │  3. POST /api/contact (with cf-turnstile-response) │
  │───────────────────────────────────────────────────▶│
  │                                                    │
  │                   4. POST siteverify (with secret) │
  │                          ◀─────────────────────── │
  │                          │                        │
  │                   5. {"success": true}            │
  │                          ──────────────────────── ▶│
  │                                                    │
  │  6. 200 OK                                         │
  │◀───────────────────────────────────────────────────│
```

Three core facts:

- **The token is issued by Cloudflare**; the frontend can only pass it on to the backend, and the secret key must never leave the backend
- **Token TTL = 300 seconds (5 minutes), single-use**: timing out or replaying both return `timeout-or-duplicate`
- **Token length ≤ 2048 characters**: the backend `@RequestParam` must accept this length (no problem with Spring Boot defaults)

---

## Step 1: get a site key from the Cloudflare Dashboard

1. Dashboard → **Turnstile** → Add site
2. Fill in the Site name (any name you like)
3. **Hostname**: enter the production domain (`example.com`); add `localhost` for local testing
4. Choose a **Widget Mode**:

| Mode | Appearance | When the puzzle appears |
|---|---|---|
| Managed (recommended) | Shows the Cloudflare badge | Decided by Cloudflare ML, invisible for most users |
| Non-interactive | Shows the badge | Never shows a puzzle, a pure JS challenge |
| Invisible | Completely hidden | No UI at all, the challenge runs in the background |

5. Get:
   - **Site Key (sitekey)**: public, goes in the frontend, can be committed
   - **Secret Key**: private, goes in the backend env, must never be committed

---

## Dummy keys for development

Cloudflare provides official test keys, so you can test everything without a real account:

**Sitekeys (frontend)**

```
1x00000000000000000000AA   visible     always pass
2x00000000000000000000AB   visible     always fail
1x00000000000000000000BB   invisible   always pass
2x00000000000000000000BB   invisible   always fail
3x00000000000000000000FF   visible     forces interactive challenge
```

**Secret keys (backend)**

```
1x0000000000000000000000000000000AA   always pass
2x0000000000000000000000000000000AA   always fail
3x0000000000000000000000000000000AA   token already spent (timeout-or-duplicate)
```

Note: a token produced by a dummy sitekey has the format `XXXX.DUMMY.TOKEN.XXXX` and can only be verified with a **dummy secret key**; a real secret rejects a dummy token. The sitekey and secret key must be used as a pair (both dummy or both real).

---

## Vue 3 frontend integration: approach A, the plain official script + Composition API

It depends on no third-party Vue package and uses Cloudflare's JS API directly; it is framework-agnostic and can be moved to any frontend framework.

```vue
<!-- TurnstileWidget.vue -->
<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'

const props = defineProps({
  siteKey: { type: String, required: true },
})

const emit = defineEmits(['update:token'])

const widgetId = ref(null)
const errorMsg = ref('')

function loadScript() {
  return new Promise((resolve, reject) => {
    if (document.getElementById('cf-turnstile-script')) {
      resolve()
      return
    }
    const script = document.createElement('script')
    script.id = 'cf-turnstile-script'
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit'
    script.onload = resolve
    script.onerror = reject
    document.head.appendChild(script)
  })
}

onMounted(async () => {
  await loadScript()
  window.turnstile.ready(() => {
    widgetId.value = window.turnstile.render('#cf-widget', {
      sitekey: props.siteKey,
      callback: (token) => {
        emit('update:token', token)
        errorMsg.value = ''
      },
      'expired-callback': () => {
        emit('update:token', '')
      },
      'error-callback': (code) => {
        errorMsg.value = `Verification failed (${code})`
        emit('update:token', '')
      },
      'timeout-callback': () => {
        errorMsg.value = 'Challenge timed out, please retry'
        emit('update:token', '')
      },
    })
  })
})

onBeforeUnmount(() => {
  if (widgetId.value !== null) {
    window.turnstile.remove(widgetId.value)
  }
})

function reset() {
  if (widgetId.value !== null) {
    window.turnstile.reset(widgetId.value)
    emit('update:token', '')
  }
}

defineExpose({ reset })
</script>

<template>
  <div id="cf-widget"></div>
  <p v-if="errorMsg">{{ errorMsg }}</p>
</template>
```

Environment variables (Vite):

```bash
# .env.development
VITE_TURNSTILE_SITE_KEY=1x00000000000000000000AA

# .env.production
VITE_TURNSTILE_SITE_KEY=0x4AAAAAABxxxxxxxxxx
```

---

## Vue 3 frontend integration: approach B, the vue-turnstile package

```bash
pnpm add vue-turnstile
```

```vue
<script setup>
import { ref } from 'vue'
import VueTurnstile from 'vue-turnstile'

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY
const token = ref('')
const tsRef = ref(null)

function reset() {
  tsRef.value?.reset()
  token.value = ''
}

defineExpose({ reset })
</script>

<template>
  <VueTurnstile
    ref="tsRef"
    :site-key="SITE_KEY"
    v-model="token"
    theme="auto"
    @error="(code) => console.warn('Turnstile error:', code)"
  />
</template>
```

**Comparing the two frontend approaches**

| Aspect | Approach A (plain official) | Approach B (vue-turnstile) |
|---|---|---|
| Lines | ~45 | ~20 |
| Framework dependency | None, can move to React/Svelte | Needs the `vue-turnstile` package |
| Reset method | `turnstile.reset(widgetId)` | `tsRef.value.reset()` |
| SSR / Nuxt | Needs a `process.client` check | Check whether your package version supports it |
| Upgrade risk | Follows the official API directly | The package may lag behind official updates |

---

## Spring Boot backend verification: approach A, a hand-written RestClient + DTO

**Stack**: Spring Boot 4.x, Java 21 (RestClient was introduced in Spring 6.1+, and Spring Boot 4 keeps this API)

> **Spring Boot 4 vs 3 differences (relevant to this post)**
>
> - Spring Framework 7.0, Spring Security 7.0, Jakarta EE Servlet 6.1
> - **Jackson 3.0 becomes the standard**: the import path of `@JsonProperty` changes from `com.fasterxml.jackson.annotation.JsonProperty` (Jackson 2, now deprecated) to `tools.jackson.annotation.JsonProperty`; new Spring Boot 4 projects should use the Jackson 3 import
> - No breaking change in the `RestClient`, `@ConfigurationProperties` record, and `LinkedMultiValueMap` APIs
> - Spring Boot 3.x code only needs the Jackson import adjusted; everything else can be reused as is

```yaml
# application.yml
app:
  turnstile:
    secret: ${TURNSTILE_SECRET}
    verify-url: https://challenges.cloudflare.com/turnstile/v0/siteverify
```

```java
// TurnstileProperties.java
@ConfigurationProperties("app.turnstile")
public record TurnstileProperties(String secret, String verifyUrl) {}
```

```java
// SiteverifyResponse.java
// Spring Boot 4 (Jackson 3): import tools.jackson.annotation.JsonProperty;
// Spring Boot 3 (Jackson 2, deprecated in SB4): import com.fasterxml.jackson.annotation.JsonProperty;
public record SiteverifyResponse(
    boolean success,
    @JsonProperty("error-codes") List<String> errorCodes,
    String hostname,
    @JsonProperty("challenge_ts") String challengeTs,
    String action) {}
```

```java
// VerifyResult.java
public record VerifyResult(boolean ok, List<String> errorCodes) {

    public static VerifyResult success() {
        return new VerifyResult(true, List.of());
    }

    public static VerifyResult failure(List<String> codes) {
        return new VerifyResult(false, codes != null ? codes : List.of("internal-error"));
    }
}
```

```java
// TurnstileService.java
@Service
public class TurnstileService {

    private final RestClient restClient;
    private final TurnstileProperties props;

    public TurnstileService(RestClient.Builder builder, TurnstileProperties props) {
        this.restClient = builder.build();
        this.props = props;
    }

    public VerifyResult verify(String token, String remoteIp) {
        var form = new LinkedMultiValueMap<String, String>();
        form.add("secret", props.secret());
        form.add("response", token);
        if (remoteIp != null && !remoteIp.isBlank()) {
            form.add("remoteip", remoteIp);
        }

        SiteverifyResponse resp = restClient.post()
            .uri(props.verifyUrl())
            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
            .body(form)
            .retrieve()
            .body(SiteverifyResponse.class);

        return (resp != null && resp.success())
            ? VerifyResult.success()
            : VerifyResult.failure(resp != null ? resp.errorCodes() : null);
    }

    public VerifyResult verifyWithIdempotencyKey(String token, String remoteIp, String idempotencyKey) {
        var form = new LinkedMultiValueMap<String, String>();
        form.add("secret", props.secret());
        form.add("response", token);
        if (remoteIp != null && !remoteIp.isBlank()) form.add("remoteip", remoteIp);
        if (idempotencyKey != null && !idempotencyKey.isBlank()) form.add("idempotency_key", idempotencyKey);

        SiteverifyResponse resp = restClient.post()
            .uri(props.verifyUrl())
            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
            .body(form)
            .retrieve()
            .body(SiteverifyResponse.class);

        return (resp != null && resp.success())
            ? VerifyResult.success()
            : VerifyResult.failure(resp != null ? resp.errorCodes() : null);
    }
}
```

Add `@EnableConfigurationProperties` on the application class or any `@Configuration`:

```java
@SpringBootApplication
@EnableConfigurationProperties(TurnstileProperties.class)
public class App {
    public static void main(String[] args) { SpringApplication.run(App.class, args); }
}
```

---

## Spring Boot backend verification: approach B, the springcfturnstile package

GitHub: `https://github.com/devondragon/springcfturnstile` (check Releases for the latest version)

```kotlin
// build.gradle.kts
implementation("com.digitalsanctuary:spring-cf-turnstile-starter:latest-version")
```

```yaml
# application.yml
ds:
  cf:
    turnstile:
      sitekey: ${TURNSTILE_SITE_KEY}
      secret: ${TURNSTILE_SECRET}
      # connect-timeout: 5   # default 5 seconds
      # read-timeout: 10      # default 10 seconds
```

```java
@Slf4j
@RestController
@RequiredArgsConstructor
@RequestMapping("/api")
public class ContactController {

    private final TurnstileValidationService turnstileService;

    @PostMapping("/contact")
    public ResponseEntity<?> contact(
            @RequestParam String name,
            @RequestParam String message,
            @RequestParam("cf-turnstile-response") String cfToken,
            HttpServletRequest request) {

        String clientIp = turnstileService.getClientIpAddress(request);
        boolean valid = turnstileService.validateTurnstileResponse(cfToken, clientIp);

        if (!valid) {
            log.warn("Turnstile failed for ip={}", clientIp);
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                .body(Map.of("error", "CAPTCHA verification failed"));
        }

        // Business logic...
        return ResponseEntity.ok(Map.of("status", "received"));
    }
}
```

The package also provides `validateTurnstileResponseDetailed(token, ip)`, which returns a `ValidationResult` with a `ValidationResultType` enum (SUCCESS / INVALID_TOKEN / NETWORK_ERROR / CONFIGURATION_ERROR / INPUT_ERROR), suited to scenarios that need finer-grained errors.

**Comparing the two backend approaches**

| Aspect | Approach A (hand-written) | Approach B (package) |
|---|---|---|
| Extra dependencies | None | 1 starter |
| Customizable (retry, circuit breaker) | Yes | Limited by the package implementation |
| Built-in Metrics / Health check | Add it yourself | Yes (optional to enable) |
| Spring Security filter integration | None | Provides a `/login` filter option |
| Transparency for learning | High | Medium |

---

## Full integration: the contact form POST /api/contact

### Vue side

```vue
<!-- ContactPage.vue — uses the TurnstileWidget from approach A -->
<script setup>
import { ref } from 'vue'
import TurnstileWidget from './TurnstileWidget.vue'

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY

const tsRef = ref(null)
const name = ref('')
const message = ref('')
const token = ref('')
const status = ref('')

async function submit() {
  if (!token.value) {
    status.value = 'Please complete the human verification first'
    return
  }

  const body = new URLSearchParams({
    name: name.value,
    message: message.value,
    'cf-turnstile-response': token.value,
  })

  const res = await fetch('/api/contact', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  })

  if (res.ok) {
    status.value = 'Sent successfully'
    name.value = ''
    message.value = ''
  } else {
    status.value = 'Failed to send, please retry'
    tsRef.value?.reset()   // the token is no longer valid, force re-verification
  }
}
</script>

<template>
  <form @submit.prevent="submit">
    <input v-model="name" placeholder="Name" required />
    <textarea v-model="message" placeholder="Message" required />
    <TurnstileWidget ref="tsRef" :site-key="SITE_KEY" @update:token="(t) => token = t" />
    <button type="submit" :disabled="!token">Send</button>
  </form>
  <p>{{ status }}</p>
</template>
```

### Spring Boot side (hand-written TurnstileService)

```java
@Slf4j
@RestController
@RequiredArgsConstructor
@RequestMapping("/api")
public class ContactController {

    private final TurnstileService turnstileService;

    @PostMapping(path = "/contact", consumes = MediaType.APPLICATION_FORM_URLENCODED_VALUE)
    public ResponseEntity<?> contact(
            @RequestParam String name,
            @RequestParam String message,
            @RequestParam("cf-turnstile-response") String cfToken,
            HttpServletRequest request) {

        String clientIp = extractClientIp(request);
        VerifyResult result = turnstileService.verify(cfToken, clientIp);

        if (!result.ok()) {
            log.warn("Turnstile failed: codes={} ip={}", result.errorCodes(), clientIp);
            return ResponseEntity.status(HttpStatus.FORBIDDEN)
                .body(Map.of("error", "CAPTCHA verification failed"));
        }

        log.info("Contact form submitted: name={}", name);
        // Business logic: send an email, save to the DB...
        return ResponseEntity.ok(Map.of("status", "received"));
    }

    private String extractClientIp(HttpServletRequest request) {
        String xff = request.getHeader("X-Forwarded-For");
        if (xff != null && !xff.isBlank()) {
            return xff.split(",")[0].trim();   // take the first one (the original client IP)
        }
        return request.getRemoteAddr();
    }
}
```

CORS (when the frontend and backend are separate):

```java
@Configuration
public class CorsConfig {

    @Bean
    public CorsConfigurationSource corsConfigurationSource() {
        var config = new CorsConfiguration();
        config.setAllowedOrigins(List.of("https://your-domain.com"));
        config.setAllowedMethods(List.of("POST", "OPTIONS"));
        // if allowCredentials is true, allowedOrigins cannot use "*"
        var source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/api/**", config);
        return source;
    }
}
```

---

## Advanced security: idempotency_key, action, hostname, IP binding

### idempotency_key: safe retries

The token is single-use. If the backend fails to call siteverify because of a network blip and wants to retry, **the retry must carry the same UUID as the idempotency_key**, and Cloudflare will not treat it as a replay:

```javascript
// the frontend generates one UUID per submit and sends it to the backend in the request body
const idempotencyKey = crypto.randomUUID()
body.append('idempotency_key', idempotencyKey)
```

After receiving the `idempotency_key`, the backend passes it to `verifyWithIdempotencyKey()`, and Cloudflare returns the same result for the same idempotency_key (cached for 5 minutes).

### action: preventing cross-form replay

Add `data-action` to the frontend widget:

```javascript
window.turnstile.render('#cf-widget', {
  sitekey: SITE_KEY,
  action: 'contact-form',   // the purpose of the form
  // ...
})
```

After the backend verifies the token successfully, compare the `action` field:

```java
if (!"contact-form".equals(resp.action())) {
    log.warn("Turnstile action mismatch: {}", resp.action());
    return VerifyResult.failure(List.of("action-mismatch"));
}
```

This stops an attacker from taking a token generated on the login page or another form and using it against the contact form API (cross-form replay).

### hostname lock

The hostname configured in the Dashboard is the first lock, and the backend double-check is the second:

```java
if (!"your-domain.com".equals(resp.hostname())) {
    log.warn("Turnstile hostname mismatch: {}", resp.hostname());
    return VerifyResult.failure(List.of("invalid-hostname"));
}
```

This prevents another website that has stolen the sitekey from obtaining valid tokens.

### IP binding (remoteip)

Send the client IP to siteverify too, so Cloudflare factors IP reputation into scoring and bot detection improves:

```java
form.add("remoteip", extractClientIp(request));
```

Note: `X-Forwarded-For` can be forged by the client, and is reliable only when you trust the upstream proxy (Cloudflare / Nginx); if unsure, use `request.getRemoteAddr()` directly.

### 5-minute TTL: reset early on the frontend

```javascript
const RESET_BEFORE_EXPIRE_MS = 280_000  // reset 20 seconds early

let resetTimer = null

callback: (token) => {
  emit('update:token', token)
  clearTimeout(resetTimer)
  resetTimer = setTimeout(() => {
    window.turnstile.reset(widgetId.value)
    emit('update:token', '')
  }, RESET_BEFORE_EXPIRE_MS)
},
'expired-callback': () => {
  clearTimeout(resetTimer)
  emit('update:token', '')
},
```

---

## Error codes at a glance

| error-code | Trigger | Suggested handling |
|---|---|---|
| `missing-input-secret` | The backend did not send the `secret` field | Check env injection and whether `@ConfigurationProperties` is enabled |
| `invalid-input-secret` | The `secret` value is wrong | Compare with the secret key of the matching widget in the dashboard |
| `missing-input-response` | The backend did not send the `response` (token) field | The frontend form's `cf-turnstile-response` binding is wrong |
| `invalid-input-response` | Malformed or tampered token, or a real secret paired with a dummy token | Usually an attack; log it and return 403 |
| `bad-request` | Malformed request (such as a JSON body instead of form-encoded) | Confirm `Content-Type: application/x-www-form-urlencoded` |
| `timeout-or-duplicate` | The token is older than 300 seconds, or has already been verified once | Call `resetWidget()` on the frontend; use `idempotency_key` to avoid misjudging network retries |
| `internal-error` | A problem on Cloudflare's side | Retry (exponential backoff); do not block the user outright |

---

## Pitfalls and monitoring

### Pitfall 1: a widget left over after an SPA route change

After Vue Router switches routes, if the component is not unmounted correctly, the next time you come back `turnstile.render` finds the old widget left in the DOM, leaving `widgetId` confused and the token callback never firing.

**You must** call `window.turnstile.remove(widgetId.value)` in `onBeforeUnmount` to clean up the widget.

### Pitfall 2: reusing the token after a failed submit

After a backend 500 or a business logic failure, if the frontend resends the request without a reset, the second submission carries the old token that siteverify has already consumed, and the backend receives `timeout-or-duplicate`.

**Fix**: call `tsRef.value.reset()` after every failed submit to force the user to complete the challenge again.

### Pitfall 3: mismatched dummy keys

`VITE_TURNSTILE_SITE_KEY` uses the dummy sitekey (`1x00000000000000000000AA`), but `TURNSTILE_SECRET` is mistakenly set to the real secret key, so siteverify returns `invalid-input-response`.

**Fix**: set both the dummy sitekey and the dummy secret in `.env.development`, and both real ones in `.env.production`.

### Pitfall 4: hot reload appends the script repeatedly

When Vite HMR remounts the component, if `loadScript()` does not detect whether the existing `<script>` exists, it appends the same URL again, causing the `turnstile` global object to be reinitialized.

**Fix**: if `document.getElementById('cf-turnstile-script')` exists, `resolve()` directly (approach A already handles this).

### Monitoring

```java
// Inject MeterRegistry and record the result after every verify
private final MeterRegistry meterRegistry;

VerifyResult result = turnstileService.verify(token, ip);

meterRegistry.counter("turnstile.verify",
    "result", result.ok() ? "success" : "fail",
    "error_code", result.ok() ? "none"
        : (result.errorCodes().isEmpty() ? "unknown" : result.errorCodes().get(0))
).increment();
```

Suggestion: alert when the `result=fail` ratio stays above 10% for 5 minutes; this usually means a misconfigured secret or that the frontend token never reaches the backend.

---

## Summary

- **The backend siteverify is the security line**; the frontend widget finishing only means a token was obtained, and whether the token is valid is decided by the backend calling Cloudflare
- **The secret always comes from env**, injected through `${TURNSTILE_SECRET}`; never hardcode it, and never let it appear in any git commit
- **5 minutes + single-use**: the frontend must handle `expired-callback`, and must `reset()` after a failed submit
- **The advanced four**: `idempotency_key` (safe retries), `action` (prevent cross-form replay), `hostname` (prevent sitekey theft), `remoteip` (improve bot detection)
- **Use dummy keys in dev**: `1x00000000000000000000AA` (sitekey) + `1x0000000000000000000000000000000AA` (secret); CI tests need no real Cloudflare account

---

## References

- Cloudflare Turnstile official docs: https://developers.cloudflare.com/turnstile/
- Testing dummy keys: https://developers.cloudflare.com/turnstile/troubleshooting/testing/
- Client-side rendering (explicit mode): https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/
- Siteverify API: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
- springcfturnstile GitHub: https://github.com/devondragon/springcfturnstile
- vue-turnstile npm: https://www.npmjs.com/package/vue-turnstile
