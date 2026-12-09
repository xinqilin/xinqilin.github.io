---
title: "Cost and Resources: Measure Where Tokens Go, Then Cut Them with Caching, Model Division of Labor, and Budgets"
description: "Agent series Part 5-5: starting from an incident that used about 400,000 tokens and doubled the bill, how to measure where tokens go, prompt caching, choosing models by role, sharing evidence, severity-based budgets, and Denial of Wallet."
sourceHash: "3f4f27f3815d"
---

> **Agent series** Part 5-5 | Previous: [Evaluation and Observability](/en/post/agent/evaluation-observability/) | Next: [Dissecting a Coding Agent](/en/post/agent/coding-agent/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 3-3 Reasoning Techniques](/en/post/agent/reasoning/), [Part 4-1 Multi-Agent Collaboration](/en/post/agent/multi-agent/), [Part 5-4 Evaluation and Observability](/en/post/agent/evaluation-observability/). The code follows the style of [Part 1-1 Tool Use](/en/post/agent/tool-use/) and [Part 1-2 The Agent Loop and ReAct](/en/post/agent/agent-loop/). The examples are written from the official Spring AI 2.1 documentation and were not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/evaluation-observability/), finance asked the platform team: why is this month's bill twice what it was three months ago? The platform team opened the trace, picked one incident from the day before, and followed where its tokens went from the start:

```diagram
title: One incident, three copies of the same log
actors: C Orchestrator | D DB specialist | R Runtime spec.
note C: Largest model classifies alerts
  Classifying an alert only needs one label, yet it uses the same largest model that writes the conclusion.
C -> D: Check conn pool
  The orchestrator delegates to the database specialist. The specialist's first step is to query the error log of the last 30 minutes.
C -> R: Check GC and memory
  The runtime specialist's first step is also to query the same error log.
note D: Same log read three times [danger]
  The orchestrator had already queried it once before delegating. Three identical copies of the log, each in its own context.
D --> C: Report
  The database specialist hands its findings back to the orchestrator.
R --> C: Report
  The runtime specialist hands back its findings too, and the orchestrator merges the two reports into a conclusion.
note C: Full prefix resent every round [danger]
  On every call, the system prompt and tool definitions are resent in full, with no caching. This incident used about 400,000 input tokens in total.
```

The conclusion of this incident was right, but more than half of the money bought nothing:

- **The largest model for simple work**: classifying an alert and writing the conclusion use the same model
- **The same data read several times**: three contexts each read the same log
- **Unchanging content resent every round**: the system prompt and tool definitions are billed again on every call

This post is about cost and resources: how to know where the money goes, what can be saved without affecting the conclusion, what has a price when you save it, and how cost itself becomes an attack surface.

## The simplest approach and its limits

The most intuitive approach is to switch everything to a cheaper model, or to turn effort down everywhere. Both save money, but the problem is that **you do not know what you lose**: swapping a small model into alert classification may change nothing, while swapping it into the trade-off about whether to scale out may repeat the recommendation in [Part 3-3](/en/post/agent/reasoning/) that did not count connections.

The other extreme is a hard monthly cap that stops the assistant when it is used up. That makes the assistant disappear in the middle of a big incident at the end of the month.

Saving money should work like any performance tuning: **measure first, find where the most goes, change one thing at a time, and use [evaluation](/en/post/agent/evaluation-observability/) to confirm quality has not dropped**.

## Core mechanism

### Measure first: where the tokens go

Spring AI's `gen_ai.client.token.usage` metric is broken down by dimensions such as model and operation, but it has no "role", so you cannot tell whether the classifier, the orchestrator, or a specialist spent the tokens. After each call, the platform team records tokens by role (code later in the post). A week later the distribution looks roughly like this:

| Role | Share of input tokens | Observation |
|---|---|---|
| Alert classification | 4% | Uses the largest model |
| Orchestrator | 28% | 70% of it is the system prompt and tool definitions resent every round |
| Specialist agents | 61% | About half of it is re-querying data the orchestrator already queried |
| Report writing, judge | 7% | Judge calls during evaluation account for most of it |

This table (numbers from the story) decides what to do first: the orchestrator's resending and the specialists' re-querying together are more than half.

### First lever: cache the unchanging prefix

Claude's prompt caching caches the **prefix** of a request. The caching order is tools, system, messages, which forms a hierarchy: when one level changes, that level and every level after it are invalidated; changing a tool definition (name, description, parameters) invalidates the whole cache.

| Item | Price (relative to regular input tokens) |
|---|---|
| Cache write, 5 minutes | 1.25x |
| Cache write, 1 hour | 2x |
| Cache read | 0.1x; 0.05x for Claude Opus 5.5 and Sonnet 5.5 |

A cache entry lives for 5 minutes by default, and the timer restarts each time it is used, at no extra charge. These multipliers stack with the Batch API discount.

An agent loop is almost the ideal case for caching: within one investigation, every round carries the same system prompt and tool definitions, and the gap between rounds is usually a few seconds. Take the orchestrator (numbers from the story), with a fixed prefix of about 8,000 tokens and 20 calls per incident:

- **Without caching**: 8,000 × 20 = 160,000 tokens, all billed at the regular price
- **With caching**: the first call writes 8,000 × 1.25 = 10,000, and the next 19 reads cost 8,000 × 19 × 0.05 = 7,600, for a total equal to about 17,600 regular tokens

For the same content, the prefix part falls to about a tenth. This is the only lever that **does not affect output quality**, so it comes first.

Two limits to know about:

- **Minimum length**: for models such as Claude Opus 5.5, Sonnet 5.5, and Haiku 5.5, the prefix must be at least 512 tokens to be cached; a shorter one does not raise an error, it is just not cached. The alert-classification prompt is short, so caching does not help it
- **Parallel requests**: a cache entry can be read only after the first response has started; parallel requests sent at the same time cannot use each other's cache writes

### Second lever: do not re-query what has been queried

[Part 4-1](/en/post/agent/multi-agent/) gave each specialist its own context so that they stay focused and are not led astray by each other's reasoning. But "each has its own context" does not mean "each re-queries the same raw data".

The platform team has the orchestrator query the three basic kinds of evidence (error log summary, deploy records, error rate) once before delegating, and put them into the delegation; a specialist queries on its own only when it needs finer data (for example, the full stack trace at a certain point in time).

This has a price: when specialists see the same evidence summary, their independence drops somewhat. The platform team's compromise is to share only a **summary of the raw data**, never the orchestrator's reasoning or hypotheses.

### Third lever: the right model for the right job

The book (Chapter 16 of Antonio Gulli and Mauro Sauco's *Agentic Design Patterns*) calls this approach resource-aware optimization: choose between an accurate but expensive model and a fast, cheap one according to the task's difficulty, budget, and time. Claude pricing as verified on 2026-11-30 (per million tokens):

| Model | Input | Output | Fits |
|---|---|---|---|
| Claude Opus 5.5 | $4 | $20 | The orchestrator's conclusion, judgments that need trade-offs |
| Claude Sonnet 5.5 | $2 | $10 | Specialist agents' investigations |
| Claude Haiku 5.5 | $0.10 (prompt within 100,000 tokens) | $0.50 | Classification, extraction, routing |

Haiku 5.5's input price is one fortieth of Opus 5.5's. Move alert classification from Opus to Haiku and that 4% nearly drops to zero.

A step further is a **cascade**: use the cheap model first, and hand over to the expensive one only when it is not good enough. Chen et al.'s FrugalGPT divides the ways to reduce LLM cost into three kinds: adapting the prompt, approximating the LLM, and LLM cascades. Their cascade method learns which combination of models to use for different queries, and in experiments it matched the best single model (for example GPT-4) with up to 98% lower cost, or improved accuracy by 4% at the same cost.

The platform team's cascade is simple: when Haiku's classification result is `OTHER` (the "unsure" category from [Part 2-2](/en/post/agent/routing/)), Sonnet classifies it again.

### Fourth lever: a budget, and what to do when it runs out

The `LoopBudget` from [Part 1-2](/en/post/agent/agent-loop/) limits the steps, time, and tokens of a single investigation. The platform team now gives different budgets by incident severity, and when a budget runs out, the assistant does not stop but **degrades**: it wraps up, hands over its current conclusion, and from then on answers only questions the incident commander asks directly. The book states the same principle: when the preferred resource is unavailable, switch to a cheaper option to keep the service going instead of failing completely.

A single call that does not need an immediate response can also use Claude's Message Batches API: cost is 50% lower, most batches finish within an hour, and the maximum is 24 hours. This suits the judge calls in the [Part 5-4](/en/post/agent/evaluation-observability/) evaluation, and does not suit the agent loop itself: every step of the loop waits for the previous response and cannot wait an hour.

## Variants and trade-offs

| Lever | How much it saves | Cost |
|---|---|---|
| Cache the prefix | The repeated prefix falls to about a tenth | The prefix must be stable; a write costs 25% more than regular input |
| Share evidence | The specialists' re-queries | Specialists are less independent; the orchestrator has to decide what to share |
| Small model for simple work | Depends on the price gap; can be a lot | Quality risk; always confirm with evaluation |
| Lower effort | Both thinking and tool calls drop | Hard problems may get too little thought |
| Budget by severity | Cost has a ceiling | When the budget runs out, the conclusion can only be coarser |
| Batch API | 50% | Latency up to 24 hours; only for single calls that do not need an immediate response |

The order matters: do the ones that do not affect quality first (caching, removing re-queries), then the ones with trade-offs (switching models, lowering effort, budgets), and run an evaluation before each of the ones with trade-offs.

## In Java

### Specify a model for each role explicitly

```java
enum Role { CLASSIFIER, CLASSIFIER_FALLBACK, COORDINATOR, SPECIALIST, JUDGE }

@Component
class ModelPolicy {

    private static final AnthropicCacheOptions AGENT_LOOP_CACHE = AnthropicCacheOptions.builder()
            .strategy(AnthropicCacheStrategy.CONVERSATION_HISTORY)
            .build();

    AnthropicChatOptions optionsFor(Role role) {
        return switch (role) {
            case CLASSIFIER -> AnthropicChatOptions.builder()
                    .model("claude-haiku-5-5").maxTokens(300).build();
            case CLASSIFIER_FALLBACK -> AnthropicChatOptions.builder()
                    .model("claude-sonnet-5-5").maxTokens(300).build();
            case SPECIALIST -> AnthropicChatOptions.builder()
                    .model("claude-sonnet-5-5").maxTokens(4_000)
                    .cacheOptions(AGENT_LOOP_CACHE).build();
            case COORDINATOR -> AnthropicChatOptions.builder()
                    .model("claude-opus-5-5").maxTokens(8_000)
                    .thinkingAdaptive()
                    .cacheOptions(AGENT_LOOP_CACHE).build();
            case JUDGE -> AnthropicChatOptions.builder()
                    .model("claude-sonnet-5-5").maxTokens(1_000).build();
        };
    }
}
```

Every call passes these with `.options(modelPolicy.optionsFor(role))`, the same way [Part 3-3](/en/post/agent/reasoning/) passes options. The logic in 3-3 that decides effort by problem is unchanged; the orchestrator's settings just gain a model and caching.

Spring AI's `AnthropicCacheStrategy` has five values: `NONE` (the default), `SYSTEM_ONLY`, `TOOLS_ONLY`, `SYSTEM_AND_TOOLS`, and `CONVERSATION_HISTORY`. An agent loop resends the whole conversation every round, so it uses `CONVERSATION_HISTORY`, which caches the conversation along with the rest; Anthropic allows at most 4 cache breakpoints per request, Spring AI counts them itself, and stops adding once it reaches the limit. `AnthropicCacheOptions` also has a `cacheToolResults` option; combined with `CONVERSATION_HISTORY`, it puts the cache breakpoint on the last tool result, so a tool's output can be cached in the next round too.

### Record tokens by role

```java
@Component
class TokenLedger {

    private final MeterRegistry registry;

    // constructor omitted

    void record(Role role, ChatResponse response) {
        Usage usage = response.getMetadata().getUsage();   // the sum of every model call inside the tool loop
        long cacheRead = Objects.requireNonNullElse(usage.getCacheReadInputTokens(), 0L);
        long cacheWrite = Objects.requireNonNullElse(usage.getCacheWriteInputTokens(), 0L);
        count(role, "input", usage.getPromptTokens() - cacheRead - cacheWrite);   // promptTokens already includes the cached part
        count(role, "output", usage.getCompletionTokens());
        count(role, "cache_read", cacheRead);
        count(role, "cache_write", cacheWrite);
    }

    private void count(Role role, String kind, long tokens) {
        registry.counter("incident.assistant.tokens", "role", role.name(), "kind", kind).increment(tokens);
    }
}
```

Get the cache read and write token counts with `getCacheReadInputTokens()` and `getCacheWriteInputTokens()`, which Spring AI 2.0 added to `Usage`. Do not cast `getNativeUsage()`: when the `ChatClient` tool loop has made more than one model call, `Usage` is the sum of all of them, and native objects cannot be merged, so it is `null` in that case; the orchestrator and the specialists use tools on almost every round. Also, since 2.0.3 Anthropic's `getPromptTokens()` already includes the cache read and write tokens, so they must be subtracted when recording `input`, or they are counted twice. The four kinds of token have different prices, so they are recorded separately, and the dashboard converts them to money using the price list. A `cache_read` that stays at zero for a long time means caching is not working (see the pitfalls).

### Attach the evidence already queried when delegating

```java
record EvidenceSnapshot(ErrorLogSummary errors, DeploySearch deploys, ErrorRateSeries errorRate) {

    String render() {
        return """
                ## Data the orchestrator has already checked (do not re-query the same time range; query again only when you need finer data)
                Error log: %s
                Deploys: %s
                Error rate: %s
                """.formatted(errors, deploys, errorRate);
    }
}
```

`ErrorLogSummary`, `DeploySearch`, and `ErrorRateSeries` are the records returned by the [Part 1-1](/en/post/agent/tool-use/) tools, which are already condensed summaries. `Delegation` gains an `EvidenceSnapshot` field, and `render()` appends it after the incident state. Only query results go in, never the orchestrator's hypotheses.

### An hourly spending limit

```java
@Component
class SpendGuard {

    private final JdbcClient jdbc;
    private final long hourlyLimitMicros;

    // constructor omitted

    boolean allowNewInvestigation() {
        long spent = jdbc.sql("""
                        select coalesce(sum(cost_micros), 0) from llm_spend
                        where at > now() - interval '1 hour'
                        """)
                .query(Long.class)
                .single();
        return spent < hourlyLimitMicros;
    }

    void record(Role role, String model, long costMicros) {
        jdbc.sql("insert into llm_spend (at, role, model, cost_micros) values (now(), ?, ?, ?)")
                .params(role.name(), model, costMicros)
                .update();
    }
}
```

```java
void onAlert(Alert alert) {
    Incident incident = incidents.findOrOpen(alert);   // same service, same type of alert within 30 minutes goes to the same incident
    if (!incident.isNew()) {
        incident.attach(alert);                        // do not start another investigation
        return;
    }
    if (!spendGuard.allowNewInvestigation()) {
        channel.post(incident.id(), "The assistant has reached its usage limit for this hour. Handle this incident by the runbook; the platform team has been notified.");
        alerts.notifyPlatformTeam("spend-limit", incident.id());
        return;
    }
    investigations.start(incident);
}
```

Spending is recorded in the database rather than in memory, because the assistant runs on multiple instances; the limit blocks only **new** investigations, and incidents already in progress are unaffected.

## Pitfalls and gotchas

### The one from the opening: three copies of the same log

The changes went out in three steps in the order "free first, trade-offs later", and each one ran the [Part 5-4](/en/post/agent/evaluation-observability/) evaluation:

- **Caching**: evaluation scores unchanged; the orchestrator's input tokens, counted at equivalent cost, fell to about 30% of the original
- **Shared evidence**: evaluation scores unchanged; the specialists' input tokens fell by nearly half
- **Haiku for classification, `OTHER` handed to Sonnet**: every classification task passed; classification cost dropped to nearly zero

A month later, the bill was back to its level from three months before. These numbers are from the story, but the order is the point: each step confirmed that quality had not changed before the next one began.

### The cache hit ratio is zero

A week after caching went live, `cache_read` stayed at zero while `cache_write` was there every time: every call paid the 1.25x write fee and never read anything back.

There were two causes. The first was a line at the start of the system prompt: "Current time: 2026-11-20T03:14:07+08:00; incident ID: INC-2291". Claude's documentation explains that the cache hashes the whole prefix up to the breakpoint, so if any block before the breakpoint changes, the next request's hash is different. The time differs on every call, so the prefix differed on every call. The fix is to move the changing information into the user message and keep only unchanging content in the system prompt.

The second cause took longer to find: the MCP server connected in [Part 4-2](/en/post/agent/mcp/) listed its tools in a different order each time. Tool definitions are at the top of the cache hierarchy, and changing them invalidates the whole cache; a different order is a different prefix too. The platform team now sorts the MCP tools by name before handing them to the model.

The documentation also warns: if `cache_creation_input_tokens` and `cache_read_input_tokens` are both 0, the prompt usually did not reach the minimum length.

### The budget ran out at the worst time

Before budgets were split by severity, all incidents used the same budget. One widespread SEV1 outage lasted two hours, and the assistant used up its budget at minute forty and stopped responding. That was exactly when the incident commander most needed a timeline.

The longest incident is often the most important one, and cutting everything with the same cap cut exactly where saving matters least. The rules now:

- **Budget by severity**: the SEV1 cap is ten times the SEV3 cap
- **Degrade when it runs out, do not stop**: keep a reserve for wrapping up and hand over the current conclusion; after that, answer only questions the incident commander asks directly, using a smaller model
- **Notify a human when the budget runs out**: after getting the notification, the platform team can raise the budget for this incident by hand

### Security: three thousand alerts in an hour

Early one morning, a newly deployed load-testing tool was misconfigured to target the alert webhook, and sent three thousand well-formed alerts in one hour. Each one triggered a classification and an investigation. By the time someone noticed in the morning, that hour's spending was more than a normal full week.

This time it was a misconfiguration, but the same path with an attacker on the other end is LLM10 Unbounded Consumption in the OWASP Top 10 for LLM Applications 2025: the application allows users to run excessive, uncontrolled inference, with risks such as denial of service, economic loss, model theft, and degraded service quality. Denial of Wallet is part of it: it exploits the pay-per-use billing of cloud AI services, triggering operations in volume so that the provider bears costs it cannot afford. OWASP's mitigations include rate limiting and quotas, dynamic management of resource allocation, and continuous monitoring with anomaly detection.

What the platform team did:

- **Authenticate the webhook source**: alerts must carry the monitoring system's signature, and a bad signature is rejected outright
- **Merge alerts first**: the same service and the same type of alert within 30 minutes go to one incident, with a single investigation (the `onAlert` above)
- **An hourly spending limit**: `SpendGuard` blocks new investigations and notifies the platform team; incidents in progress are unaffected
- **An anomaly alert on token rate**: if tokens per minute exceed five times normal, alert the platform team

### Looking back over the year

By now the incident assistant has every pattern this series has covered: tools, loop, memory, retrieval, chaining, routing, parallelization, reflection, planning, goals, reasoning, learning, multi-agent, MCP, A2A, recovery, human approval, guardrails, evaluation, cost control. Each one was added because of one particular incident.

Other teams often ask the platform team: if you built an agent from scratch, what should come first? To answer, we first look at an agent that everyone uses every day and that is already heavily used, and at how it combines these patterns. Next post: [Dissecting a Coding Agent](/en/post/agent/coding-agent/).

## When to use it, and when not to

- **Always do**:
  - Record tokens by role so you know where the money goes
  - Turn on caching for a stable prefix; put changing content after the prefix
  - Specify a model for each role explicitly, and do not rely on defaults
  - Entry points triggered from outside must authenticate, merge, and rate-limit, and have a spending limit
- **Run an evaluation before doing**:
  - Switching to a smaller model
  - Lowering effort
  - Sharing evidence with specialists
- **Budget principles**: allocate by importance; when it runs out, degrade and notify a human, and do not stop silently
- **When to reassess**:
  - `cache_read` stays at zero for a long time: the prefix is not stable
  - One role's cost suddenly rises: look at the trace first, then decide whether to change models
  - When pricing changes: recompute the model choice for every role

## References

> The Spring AI documentation links point to the latest version and to GitHub's main branch, which may change in later versions; this post follows version 2.1.

- Claude Docs, Prompt caching (the tools → system → messages hierarchy and invalidation rules, price multipliers, 5-minute lifetime that restarts on use, minimum length, parallel requests, cache usage fields, pricing verified on 2026-11-30): <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
- Claude Docs, Batch processing (50% lower cost, most batches finish within an hour, 24-hour limit): <https://platform.claude.com/docs/en/build-with-claude/batch-processing>
- Spring AI Reference, Anthropic Prompt Caching (`AnthropicCacheOptions`, the five `AnthropicCacheStrategy` values, `cacheToolResults`): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/models/anthropic/prompt-caching.adoc>
- Spring AI Reference, Response Metadata (usage in a tool loop is the sum of all calls, `getNativeUsage()` is `null` in that case, unified cache fields): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/chatclient/response-metadata.adoc>
- Spring AI, Upgrading to 2.0 (`ToolCallingAdvisor` accumulates usage; since 2.0.3 Anthropic's `getPromptTokens()` includes cache tokens): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/upgrading/spring-ai-2-0.adoc>
- Lingjiao Chen, Matei Zaharia, James Zou, "FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance", arXiv:2305.05176: <https://arxiv.org/abs/2305.05176>
- OWASP Top 10 for LLM Applications 2025, LLM10: Unbounded Consumption (Denial of Wallet, rate limiting, resource allocation, monitoring): <https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/>
- Further reading: Antonio Gulli and Mauro Sauco, *Agentic Design Patterns*, Chapter 16 "Resource-Aware Optimization", Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
