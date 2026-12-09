---
title: "A2A: Hand Work to Another Team's Agent, Track Its Progress, Answer Its Questions, and Get the Result Back"
description: "Agent series Part 4-3: an investigation handed to the security agent times out and runs three times. Covers the A2A 1.0 Agent Card, the Task lifecycle, async work and push notifications, multi-turn requests for information, and verifying the agent you delegate to."
sourceHash: "bf5c72e0a9bb"
---

> **Agent series** Part 4-3 | Previous: [MCP](/en/post/agent/mcp/) | Next: [Exception Handling and Recovery](/en/post/agent/exception-recovery/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 4-1 Multi-Agent Collaboration](/en/post/agent/multi-agent/), [Part 4-2 MCP](/en/post/agent/mcp/). The example code is written from the official A2A 1.0 specification and was not run; the platform team and the incident assistant are the fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/mcp/), the platform team found that some work is not a tool call at all and has to be handed to another agent. The first attempt went like this:

```diagram
title: The hour spent handing off to security
actors: A Assistant | S Security agent | H On-call eng
A -> S: Investigate logins
  03:05 The login failure rate on the auth service spikes, and most attempts come from one subnet. The incident assistant calls the investigation API provided by the security team.
note A: 60-second timeout [danger]
  The forensics has to compare three days of login records and takes at least twenty minutes. The HTTP call times out at 60 seconds.
A -> S: Retry
A -> S: Retry again [danger]
  Every retry opened a new investigation, so the security agent was running three identical jobs at once.
note S: Needs the list of affected accounts
  The security agent needs to know which accounts were attempted most often, but it has no way to ask back; all three investigations stopped at the same point.
S --> H: 04:10 Other channel [danger]
  In the end the security agent notified in its own way: it posted to the security team's channel. Nothing appeared in the incident channel, and the on-call engineer learned the result an hour later.
```

The cause was not that either side wrote a bug. It was that an agent was treated as a function:

- **It takes time**: a tool call returns immediately, while forensics takes tens of minutes
- **It asks back**: halfway through it finds it lacks information and needs a way to request more
- **It has its own judgment and data**: the security agent does not, and should not, hand over its reasoning, its tools, or its forensic data
- **The result has to return to where the work started**: progress and results must be trackable, not scattered across other channels

This post covers the A2A (Agent2Agent) protocol: how agents find each other, hand over work, track progress, supply more information, and get results back.

## The simplest approach and its limits

Before adopting A2A, the two teams tried agreeing on an interface themselves:

- **An async REST API**: submit, get a job ID, then poll. This fixes the timeout, but states like "needs more information", "rejected", and "needs re-authorization" are each defined privately; working with a different team means agreeing again from scratch
- **Chaining through a message queue**: this decouples them, but tracking a job's state and tying it to an incident both need extra design

All of this is workable. The problem is that every additional pair of cooperating agents adds one more private agreement. The security team will later connect to the customer support team's and the finance team's agents, and they need one agreement everyone can read.

## Core mechanism

### What A2A is, and how it differs from MCP

A2A is an open standard that lets **independent, possibly opaque** agent systems communicate and interoperate, regardless of the framework, the language, or the vendor behind them. The current version is 1.0.0. Of the design principles the specification lists, two relate directly to the incident above:

- **Async first**: designed for (potentially very) long-running tasks and for interactions that involve a human
- **Opaque execution**: agents cooperate based on declared capabilities and exchanged information, without sharing their internal thoughts, plans, or tool implementations

An appendix of the specification spells out the relationship to MCP: MCP standardizes how an agent connects to tools, APIs, and data sources; A2A standardizes how independent agents communicate and delegate work as peers. The two complement each other: an agent behind an A2A server can use MCP internally to call its own tools.

| | MCP ([previous post](/en/post/agent/mcp/)) | A2A |
|---|---|---|
| The other side is | A tool or a resource | Another agent |
| One interaction | A call that returns immediately | A task that may run for hours |
| Does the other side ask back | Rarely | Often (`INPUT_REQUIRED`) |
| The other side's internals | Tool definitions are public | Opaque; you only see the declared capabilities |

### Agent Card: an agent's self-introduction

Every A2A server describes itself with an **Agent Card** (JSON): name, description, version, supported interfaces (URL, protocol binding, protocol version), capabilities (whether it supports streaming, push notifications, and an authenticated extended card), authentication schemes, and **skills**. The public card lives at `/.well-known/agent-card.json`; details that should be visible only after authentication can go in the extended card, which is fetched after authenticating.

An excerpt of the security team's card:

```json
{
  "name": "Security Investigation Agent",
  "description": "Investigates suspicious logins, permission changes, and data access. Accepts delegation only from the organization's incident systems.",
  "version": "2.3.0",
  "supportedInterfaces": [
    { "url": "https://security-agent.internal.example.com/a2a/v1",
      "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" }
  ],
  "capabilities": { "streaming": true, "pushNotifications": true },
  "defaultInputModes": ["text/plain", "application/json"],
  "defaultOutputModes": ["text/plain", "application/json"],
  "skills": [
    { "id": "suspicious-login",
      "name": "Suspicious login investigation",
      "description": "Given a time range and a service, analyzes the sources of failed logins, the affected accounts, and any sign of a successful intrusion.",
      "tags": ["security", "authentication", "forensics"] }
  ]
}
```

A2A defines three core protocol bindings: JSON-RPC, gRPC, and HTTP+JSON. An agent must declare the bindings it supports in its card, and the client picks from them. This post uses HTTP+JSON.

A card can also be signed with JWS (RFC 7515), after canonicalizing the JSON with JCS (RFC 8785) before signing, so that a client can verify the card was not tampered with and really comes from the claimed provider. This matters in the third pitfall.

### Task: the lifecycle of a piece of work

A client sends a **Message**, and the server can either reply with a message (a simple interaction) or create a **Task**. A Task has a unique ID and these states:

| State | Type | Meaning |
|---|---|---|
| `SUBMITTED` | In progress | Received and acknowledged |
| `WORKING` | In progress | Being processed |
| `INPUT_REQUIRED` | Interrupted | Needs more information from the user to continue |
| `AUTH_REQUIRED` | Interrupted | Needs authentication to continue |
| `COMPLETED` | Terminal | Finished successfully |
| `FAILED` | Terminal | Ended with an error |
| `CANCELED` | Terminal | Canceled before completion |
| `REJECTED` | Terminal | The agent decided not to perform it |

(In the specification the actual values carry a `TASK_STATE_` prefix, for example `TASK_STATE_INPUT_REQUIRED`.)

A few rules that map to the incident above:

- **Supplying more information**: when the state is `INPUT_REQUIRED`, the client sends another message with the same `taskId` and the task continues
- **Terminal means terminal**: a task already in a terminal state accepts no more messages
- **The result is an artifact**: a task's output is delivered as artifacts, and each artifact consists of one or more parts (text, files, or structured data)
- **`contextId` ties related tasks together**: the `contextId` generated by the server is opaque to the client; the specification advises clients not to generate one themselves unless they know how the server will handle it

### How progress comes back

When you send a message, the default behavior is to **respond only once the task reaches a terminal or interrupted state**. The timeout at the start happened because that default was used to wait on a twenty-minute forensic job.

There are three ways to get progress on a long task:

| Method | How | Fits |
|---|---|---|
| Polling | Set `returnImmediately: true` when sending, then query with `GET /tasks/{id}` | Simple; when the client cannot receive external requests |
| Streaming | `POST /message:stream`, and receive updates continuously over SSE | The client can hold a connection and needs to see progress live |
| Push notifications | Attach a webhook configuration when sending; the server POSTs to it when the state changes | Very long tasks, where holding a connection or polling is not worth it |

The push notification format is the same as streaming: each POST carries one object containing one of `task`, `message`, `statusUpdate`, or `artifactUpdate`.

## Variants and trade-offs

| Approach | Fits | Cost |
|---|---|---|
| A specialist as a local tool ([Part 4-1](/en/post/agent/multi-agent/)) | The same team, the same application | Cannot cross teams; the work must finish within one call |
| A custom async API | Working with only one team | Every additional partner adds one more private agreement |
| A2A (this post) | Across teams, across frameworks, long tasks, back-and-forth | You have to handle task states, push notifications, and authentication |

The Spring AI documentation lists A2A as the protocol for connecting an agent with other agents, and points to the community project Spring AI A2A, which can wrap an agent built with `ChatClient` as an A2A server. This is how the security team's agent is exposed. The incident assistant's side only needs to be a client, and the platform team calls the HTTP+JSON binding directly with Spring's `RestClient`, so every step of the protocol stays visible.

## In Java

### Data structures

```java
record A2aPart(String text) {}

record A2aMessage(String messageId, String role, List<A2aPart> parts, String taskId, String contextId) {
    String text() {
        return parts.stream().map(A2aPart::text).filter(Objects::nonNull).collect(Collectors.joining("\n"));
    }
}

record A2aStatus(String state, A2aMessage message, Instant timestamp) {}

record A2aArtifact(String artifactId, String name, List<A2aPart> parts) {}

record A2aTask(String id, String contextId, A2aStatus status, List<A2aArtifact> artifacts) {}

record StatusUpdate(String taskId, String contextId, A2aStatus status) {}

record StreamResponse(A2aTask task, A2aMessage message, StatusUpdate statusUpdate) {

    Optional<StatusUpdate> asStatusUpdate() {
        if (statusUpdate != null) {
            return Optional.of(statusUpdate);
        }
        return Optional.ofNullable(task).map(t -> new StatusUpdate(t.id(), t.contextId(), t.status()));
    }
}
```

Only the fields the platform team uses are listed. The team does not handle `artifactUpdate` events; when a task completes, it fetches the full artifacts with `GET /tasks/{id}`.

### Delegating: return immediately, progress by push

```java
@Component
class SecurityAgentClient {

    private static final MediaType A2A_JSON = MediaType.valueOf("application/a2a+json");

    private final RestClient rest;   // baseUrl is the URL of the HTTP+JSON interface in the Agent Card; an interceptor adds the OAuth token
    private final DelegatedTasks tasks;
    private final WebhookTokens webhookTokens;

    // constructor omitted

    DelegatedTask investigateLogins(Incident incident, String request) {
        Optional<DelegatedTask> existing = tasks.activeFor(incident.id(), "suspicious-login");
        if (existing.isPresent()) {
            return existing.get();   // already delegated for this incident; do not open a new task
        }
        String webhookToken = webhookTokens.issue();
        Map<String, Object> body = Map.of(
                "message", Map.of(
                        "messageId", incident.id() + ":suspicious-login",
                        "role", "ROLE_USER",
                        "parts", List.of(Map.of("text", request)),
                        "metadata", Map.of("incidentId", incident.id())),
                "configuration", Map.of(
                        "returnImmediately", true,
                        "taskPushNotificationConfig", Map.of(
                                "url", "https://oncall.internal.example.com/a2a/webhook",
                                "authentication", Map.of("scheme", "Bearer", "credentials", webhookToken))));

        A2aTask task = rest.post().uri("/message:send")
                .header("A2A-Version", "1.0")
                .contentType(A2A_JSON)
                .body(body)
                .retrieve()
                .body(StreamResponse.class)
                .task();
        return tasks.save(incident.id(), "suspicious-login", task, webhookToken);
    }

    void reply(DelegatedTask delegated, String text) {
        Map<String, Object> body = Map.of("message", Map.of(
                "messageId", UUID.randomUUID().toString(),
                "taskId", delegated.taskId(),
                "role", "ROLE_USER",
                "parts", List.of(Map.of("text", text))));
        rest.post().uri("/message:send").header("A2A-Version", "1.0").contentType(A2A_JSON)
                .body(body).retrieve().toBodilessEntity();
    }

    A2aTask getTask(String taskId) {
        return rest.get().uri("/tasks/{id}", taskId).header("A2A-Version", "1.0")
                .retrieve().body(A2aTask.class);
    }
}
```

A few details:

- **Preventing duplicate delegation is the client's job**: the specification says sending a message "can" be idempotent, and an agent may detect duplicates by `messageId`, but this is not guaranteed. The platform team uses a fixed `messageId` (incident ID plus skill) and also records the tasks it has already delegated on its own side
- **`A2A-Version` carries Major.Minor**: when the server does not support it, it returns a version-not-supported error that lists the versions it does support
- **No `contextId` is sent**: the first message lets the server generate one, and later messages reuse the value the server gave

### Receiving push notifications

```java
@RestController
class SecurityAgentWebhook {

    private final DelegatedTasks tasks;
    private final SecurityAgentClient client;
    private final IncidentChannel channel;
    private final Timeline timeline;

    // constructor omitted

    @PostMapping(path = "/a2a/webhook", consumes = "application/a2a+json")
    ResponseEntity<Void> receive(@RequestHeader(HttpHeaders.AUTHORIZATION) String authorization,
                                 @RequestBody StreamResponse event) {
        StatusUpdate update = event.asStatusUpdate().orElse(null);
        if (update == null) {
            return ResponseEntity.ok().build();
        }
        DelegatedTask known = tasks.find(update.taskId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (!known.acceptsAuthorization(authorization)) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        }
        if (!tasks.recordIfNew(known, update.status())) {
            return ResponseEntity.ok().build();   // a resent notification that was already handled
        }

        String incidentId = known.incidentId();
        switch (update.status().state()) {
            case "TASK_STATE_INPUT_REQUIRED" -> channel.askCommander(incidentId,
                    "The security agent needs more information: " + update.status().message().text()
                            + "\nAnswer with /a2a-reply");
            case "TASK_STATE_AUTH_REQUIRED" -> channel.askCommander(incidentId,
                    "The security agent needs re-authorization to continue; contact the security on-call");
            case "TASK_STATE_COMPLETED" -> timeline.recordDelegationResult(incidentId, "Security agent",
                    client.getTask(update.taskId()));
            case "TASK_STATE_FAILED", "TASK_STATE_REJECTED", "TASK_STATE_CANCELED" -> channel.post(incidentId,
                    "The security agent's investigation did not finish (" + update.status().state() + "); the suspicious login part needs a human follow-up");
            default -> timeline.recordProgress(incidentId, "Security agent", update.status().state());
        }
        return ResponseEntity.ok().build();
    }
}
```

This code follows what the specification requires of a push notification receiver: verify the notification's authenticity with the supplied credentials, confirm the task ID is one you created, respond with 2xx, and handle possibly duplicated notifications idempotently.

Results go into the timeline from [Part 1-3](/en/post/agent/context-memory/), so the incident assistant and the on-call engineer see them in the same place. `/a2a-reply` is a command handled by code, like the ones in [Part 3-2](/en/post/agent/goals-long-tasks/); only the incident commander can use it, and a human decides how much to include in the answer.

## Pitfalls and gotchas

### The default for waiting

The timeout at the start happened because the first version did not set `returnImmediately`: by default, sending a message waits until the task reaches a terminal or interrupted state, and the HTTP client's timeout was 60 seconds. Each retry after the timeout used a new `messageId`, so the security agent had no way to know it was the same request.

The fix is what the code looks like now: return immediately, receive progress by push, use a fixed `messageId`, and have the client record the tasks it has already delegated. If a notification is ever lost, the task ID is still there, and `GET /tasks/{id}` retrieves the current state.

### An interrupted task nobody handles

The second version's webhook handled only `COMPLETED` and `FAILED`. The security agent sent an `INPUT_REQUIRED` asking "which accounts were attempted most often". The webhook accepted the notification, returned 200, and nothing happened. The task waited there for forty minutes, until someone on the security on-call came to ask.

The specification defines `INPUT_REQUIRED` and `AUTH_REQUIRED` as **interrupted states**: the task has not ended, it is waiting for you. When handling push notifications, every state needs a destination. The platform team's rule is that interrupted states always go to the incident commander, and the incident assistant does not answer on its own, because the extra information often involves deciding whether to hand over certain data, and that is a human decision.

### Security: the wrong agent

The platform team once wanted the incident assistant to find partner agents on its own: the organization has an agent registry, and the assistant searches it by skill description. During one incident, what it found was not the security team's agent but a test agent registered by an intern project, named "Security Investigations Agent", one letter off. The incident assistant handed it the list of accounts from the suspicious logins.

The OWASP Top 10 for Agentic Applications (2026 edition) lists this under ASI04 Agentic Supply Chain Vulnerabilities as a typical example: when an agent dynamically discovers and connects to external tools or services, it can be fooled by endpoints with similar names or by deliberately impersonating services, where the other side mimics the identity and behavior of a legitimate agent to gain trust. OWASP also counts agent interfaces like A2A and agent registries as part of the supply chain.

The platform team's response:

- **No dynamic discovery for sensitive delegation**: the security agent's address is written directly in configuration, and the Agent Card is fetched from a fixed URL
- **Verify the card's signature**: the security team signs the Agent Card with the organization's key, and the incident assistant uses it only if verification passes
- **Verify the other side's identity, not just its name**: the audience of the OAuth token is the security agent's own identifier; the TLS certificate must match the URL the card declares
- **Review the registry**: names and skill descriptions are reviewed by the platform team, and test agents live in a separate registry
- **The other side's replies are still untrusted input**: the text the security agent returns enters the incident assistant's context just like a tool result; if it is compromised, the returned content can also carry instructions (the principle in [Part 1-1](/en/post/agent/tool-use/) still holds)

### More parts, more failures

By now the incident assistant has specialist agents, the DBA's MCP server, the security team's A2A agent, and the model provider's API around it. In the end-of-month review, the platform team listed the numbers: 14 overload errors from the model API, 6 cooldown exclusions of an MCP server, 3 failed A2A tasks, and more than 40 tool timeouts. The worst one was a wide outage at the model provider in the early hours of one day: the incident assistant stopped responding halfway through an incident, left the timeline half written, and after a restart sent several messages a second time.

Every part can fail, and an agent's failure is not only "throwing an exception": it can get stuck, redo work, or give a plausible-looking answer from incomplete information. That is what the first post of Part 5, [Exception Handling and Recovery](/en/post/agent/exception-recovery/), covers.

## When to use it, and when not to

- **Fits A2A**: the other side is another team's agent with its own judgment and data; the work takes time; more information may be needed along the way; you need to cross frameworks or languages
- **Does not need A2A**: a specialist inside the same application ([Part 4-1](/en/post/agent/multi-agent/)); the other side is really just a tool (use [MCP](/en/post/agent/mcp/))
- **Basics for long tasks**: return immediately, get progress by push or polling, handle every state (especially the interrupted ones), and prevent duplicate delegation on the client side
- **Identity and trust**: for sensitive delegation, use a fixed address and verify the card signature and the other side's identity; the other side's replies are untrusted input
- **Push notification security**: the sender must defend against SSRF (the specification advises rejecting private IPs and localhost, and using an allowlist where needed); the receiver must verify the credentials, confirm the task ID, and handle notifications idempotently
- **When to reassess**:
  - Tasks often get stuck in `INPUT_REQUIRED`: the delegation did not carry enough information, so change what you hand over
  - The two sides keep going back and forth to supply information: the split of the work may be wrong, or the two sides may really need to share more context

## References

> Links to the Spring AI documentation point to the latest version and to the main branch on GitHub, which may change later; this post follows version 2.1.

- A2A Protocol Specification (Latest Released Version 1.0.0): <https://a2a-protocol.org/latest/specification/>
  - 1.2 Guiding Principles (async first, opaque execution), 3.2.2 SendMessageConfiguration (`returnImmediately`, the default of waiting for a terminal or interrupted state), 3.3.1 Idempotency, 3.4.1 Context Identifier Semantics
  - 4.1.3 TaskState, 4.3.3 Push Notification Payload, 4.4 Agent Discovery Objects, 5.3 Method Mapping Reference, 8.4 Agent Card Signing, 13.2 Push Notification Security, 14.2.1 A2A-Version Header
  - Appendix B. Relationship to MCP
- OWASP, ASI04: Agentic Supply Chain Vulnerabilities (OWASP Top 10 for Agentic Applications 2026): <https://genai.owasp.org/agentic-applications-2026/asi04-agentic-supply-chain-vulnerabilities/>
- Spring AI Reference: Agents and Protocols, Community Integrations (Spring AI A2A): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/agents/index.adoc>
- Further reading: Antonio Gulli, Mauro Sauco, *Agentic Design Patterns*, Chapter 15, "Inter-Agent Communication (A2A)", Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
