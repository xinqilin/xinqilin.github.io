---
title: "Exception Handling and Recovery: How an Agent Should Fail When the Model Service Is Down"
description: "Agent series Part 5-1: a model outage with stacked retries, a silent assistant, and duplicate messages. Covers classifying failures, retrying at one layer, side effects done once, truncated answers, and failing closed when a guardrail fails."
sourceHash: "9ca61010f2a3"
---

> **Agent series** Part 5-1 | Previous: [A2A](/en/post/agent/a2a/) | Next: [Human-in-the-Loop](/en/post/agent/human-in-the-loop/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-2 The Agent Loop and ReAct](/en/post/agent/agent-loop/), [Part 2-3 Parallelization](/en/post/agent/parallelization/). The story continues from [Part 4-3 A2A](/en/post/agent/a2a/); skip it if you only want the concepts. The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/a2a/), the platform team drew up a list of month-end failures. The worst one happened in the early morning:

```diagram
title: Twenty-two minutes of model outage
actors: H On-call eng | A Assistant | M Model API
H -> A: Error rate up again?
  03:12 The order incident is in its second hour.
A -> M: Round 18
M --> A: 529 overloaded [danger]
A -> M: Retry
M --> A: 529 overloaded [danger]
  The SDK retries twice by itself, and the platform team wrapped another layer of three retries around it: this round actually sent 12 requests.
note A: Thread stuck in retries [danger]
  The channel is silent, with no "the assistant is unavailable" notice. The on-call engineer assumes the assistant is still investigating.
H -> A: 03:25 Still there?
note A: 03:34 Back, redo from scratch [danger]
  The queued messages are processed together. The interrupted round starts over from scratch: the same finding is written twice on the timeline, and the same suggestion is posted three times in the channel.
```

That night exposed three problems:

- **Stacked retries**: every layer thought it should retry, and the multiplied request volume hit the service again the moment it recovered
- **The failure was silent**: the assistant never said it was down, and the on-call engineer waited twenty minutes
- **Redoing has side effects**: actions such as writing the timeline and posting messages were performed again when the round restarted from scratch

This post covers exception handling and recovery for agents: first work out what kind of failure it is, then decide whether to retry, degrade, or hand it to a human. It also covers what is specific to agents: their "failures" do not always throw an exception.

## The simplest approach and its limits

The first version wrapped every place that calls the model in a try-catch with a retry. That is how it was written on the night above, and its problems are exactly those three:

- **Retries are not classified**: 429, 529, and 400 are all retried; a 400 never succeeds, and retrying a 529 while the service is overloaded only makes it worse
- **Retries are not coordinated**: the SDK, the platform team's wrapper, and the upstream scheduler each retry on their own
- **The unit of retry is too big**: one agent loop round contains several model calls and tool executions, so retrying the whole round means redoing the whole round

## Core mechanism

### Classify first: not every failure should be retried

| Type | Examples | Handling |
|---|---|---|
| Transient service error | 429 rate limit, 500, 529 overloaded, timeout | Retry a limited number of times, and follow the server's instructions |
| Permanent error | 400 request format, 401 key, 403 permission | Do not retry; alert a human |
| Incomplete answer | Truncated by `max_tokens`, context window filled, refusal | Do not treat it as an answer; adjust and retry, or take another path |
| Tool execution failure | Query timeout, bad arguments | Give the error to the model so it can fix it or change approach |
| Plausible wrong answer | The reasoning is wrong but the format is perfectly normal | Not an exception; rely on [Reflection](/en/post/agent/reflection/) and evaluation |

The Claude API error documentation spells out a few details:

- **529 `overloaded_error`**: the API is temporarily overloaded by high traffic across all users
- **A 429 is not always a rate limit**: it can also mean usage reached the monthly spend limit; that kind of 429 has no `retry-after` and keeps failing until the limit is lifted
- **Whether to retry a 500 depends on `x-should-retry`**: if the response carries `x-should-retry: false`, do not retry
- **The SDK retries at most twice by default** (three attempts in total): if `x-should-retry` is present it follows it; otherwise it retries connection errors, timeouts, 408, 409, 429, and statuses of 500 and above. For the wait it follows `retry-after` if present, otherwise exponential backoff from 0.5 to 8 seconds

The "incomplete answer" row is specific to agents: the HTTP response is 200 and the model did answer, but `stop_reason` tells you it did not finish normally. The Claude documentation lists several cases: `max_tokens` means the limit was reached, so raise the limit or continue generating; `model_context_window_exceeded` means the response filled the context window and should be treated as truncated; `refusal` means the model declined to answer, and you can read `stop_details` and retry with a fallback model.

### Retry at one layer only

In its discussion of cascading failures, Google's *Site Reliability Engineering* gives several concrete recommendations on retries:

- **Always use randomized exponential backoff**: without random spreading, a small disturbance makes retries surge at the same moment (for a full treatment of timeouts, retries, and jitter, see [Timeout, Retry, Backoff, and Jitter](/en/post/systemdesign/timeout-retry-backoff/) in the System Design series)
- **Limit the number of retries per request**, and consider a process-wide **retry budget**, for example at most 60 retries per minute, beyond which requests fail immediately
- **Do not retry at multiple layers**: if every layer retries, one request at the top becomes the product of the attempts at each layer by the time it reaches the bottom. The book's example is three layers each retrying 3 times (4 attempts), which turns one user action into 64 attempts on the database

The night above was this multiplication: the SDK's 3 attempts times the 4 from the platform team's wrapper gave 12 requests for one round. The platform team removed their own layer and kept only the SDK's retries (Spring AI's Anthropic option `maxRetries` defaults to 2, matching the SDK), and added two things the SDK does not handle:

- **A time limit per round**: one round of conversation takes at most 90 seconds; beyond that, give up the round and tell the on-call engineer
- **Degrade on consecutive failures**: after 3 consecutive failed rounds, enter degraded mode for 5 minutes, during which the model is not called. This is the open state of a circuit breaker; for the full state transitions, see [Circuit Breaker and Bulkhead](/en/post/systemdesign/circuit-breaker-bulkhead/) in the System Design series

### Degrade, do not go silent

Degraded mode does not mean "the assistant is down". It is a **version that does not go through the model**: most of the incident assistant's tools are ordinary code that runs without a model. When the on-call engineer asks a question in the channel, degraded mode replies directly with:

- That the assistant is currently unavailable, with the reason and the time of the next retry
- The raw alert information for this incident, the deployments from the last hour, and the links to the runbooks that [Routing](/en/post/agent/routing/) maps to
- The 5 most recent findings on the timeline

This information is unprocessed, but much better than silence. Another common option is a **fallback model**: when the primary model is unavailable, use a different one. The platform team uses a fallback model only for read-only summaries; recommendation-type answers are disabled during degradation, because the prompts and evaluations were tuned for the primary model, and with a different model the quality of recommendations has not been verified.

### Tool errors go to the model

A tool failure is different from a model failure: for a query timeout or a bad argument, the model can usually handle it itself (change the argument, switch tools, or write "not found" in its conclusion). Spring AI's default `DefaultToolExecutionExceptionProcessor` works this way: the message of a `RuntimeException` thrown by a tool is sent back to the model, while checked exceptions and `Error` are always rethrown. To make all tool errors propagate, set `spring.ai.tools.throw-exception-on-error=true`. The MCP specification makes the same distinction: tool execution errors are returned with `isError: true` so the model can correct itself.

The platform team's rule is that tool error messages are written for the model to read: say what happened and whether it can be retried, and do not throw back a whole stack trace (it may contain connection strings, and it wastes context).

### Side effects happen exactly once

In one agent loop round, the model may call several tools. If the round fails midway and is redone from scratch, the tools that already ran will run again. Redoing a read-only tool is only waste; redoing a tool with side effects (writing the timeline, posting a message, proposing a decision) is a duplicate.

The platform team handles this in two layers:

- **Move the most important side effect out of the model's loop**: the reply posted to the channel is no longer a tool the model calls, but is sent by code when the round ends, keyed by the chat platform's message ID, so it is sent only once
- **Keep a ledger for the remaining side-effect tools**: within the same round, a second call with the same tool and the same arguments directly returns the first call's result

The second layer has a limit: when the model redoes the work, its wording may differ from the first time, and the ledger only stops exactly identical calls. This is why the first layer matters more: if code can do a side effect, do not hand it to the model.

## Variants and trade-offs

| Approach | What it handles | Cost |
|---|---|---|
| SDK built-in retry | Transient service errors | Cannot coordinate with other layers |
| Time limit per round | A stuck loop | Slow but successful answers are abandoned |
| Degraded mode | Long model outages | A path that bypasses the model must be maintained |
| Fallback model | Primary model unavailable | Different behavior, needs separate evaluation |
| Side-effect ledger | Duplicates caused by redoing | Only stops exactly identical calls |
| Make the whole agent loop a recoverable workflow | Process restarts, long interruptions | Every step must be persisted, high complexity |

The last row is the more thorough approach: persist every model call and tool execution, and resume from where it was interrupted after a restart. The platform team has not gone that far, because one round of the incident assistant usually takes less than a minute; the human approval in the next post may wait several minutes, and that is when it becomes necessary.

## In Java

### Handling one round of conversation

```java
@Component
class ChannelTurnHandler {

    private static final Duration TURN_DEADLINE = Duration.ofSeconds(90);

    private final IncidentAssistant assistant;
    private final AssistantAvailability availability;
    private final DegradedResponder degraded;
    private final ChannelPoster poster;

    // constructor omitted

    void handle(ChatMessage message) {
        String turnId = message.id();   // the chat platform's message ID; unchanged when the same message is redelivered
        if (availability.isDegraded()) {
            poster.postOnce(turnId, message.incidentId(), degraded.reply(message));
            return;
        }
        try {
            ChatResponse response = assistant.respond(message, turnId, TURN_DEADLINE);
            availability.recordSuccess();
            poster.postOnce(turnId, message.incidentId(), render(response));
        } catch (RuntimeException e) {
            availability.recordFailure(e);
            poster.postOnce(turnId, message.incidentId(),
                    "The assistant did not finish this round (" + describe(e) + ").\n\n" + degraded.reply(message));
        }
    }

    private String render(ChatResponse response) {
        ChatGenerationMetadata meta = response.getResult().getMetadata();
        return switch (meta.getFinishReasonCategory()) {
            case COMPLETED -> response.getResult().getOutput().getText();
            case TRUNCATED -> "The answer was cut off midway and was not sent. Please split the question into smaller parts, or ask again later.";
            case FILTERED -> "The model declined to answer this question (" + meta.getFinishReason() + ").";
            default -> "The assistant did not produce a complete answer (" + meta.getFinishReason() + ").";
        };
    }
}
```

`getFinishReasonCategory()` is how Spring AI maps each provider's finish reasons to common categories: `COMPLETED`, `TRUNCATED` (cut off by the length or token limit), `TOOL_CALL`, `FILTERED` (safety filter or model refusal), and so on; the original name is still available through `getFinishReason()`.

`AssistantAvailability` records the number of consecutive failures and enters 5-minute degraded mode at 3; it counts only transient service errors, and permanent errors such as 400 and 401 alert the platform team directly.

### Send exactly once

```java
@Component
class ChannelPoster {

    private final JdbcClient jdbc;
    private final IncidentChannel channel;

    // constructor omitted

    void postOnce(String turnId, String incidentId, String text) {
        int inserted = jdbc.sql("""
                        insert into channel_replies (turn_id, incident_id) values (?, ?)
                        on conflict (turn_id) do nothing
                        """)
                .param(turnId).param(incidentId)
                .update();
        if (inserted == 1) {
            channel.post(incidentId, text);
        }
    }
}
```

Write first, then send: for the same `turnId`, only the caller whose insert succeeds first sends. If the process dies after the insert but before the send, that reply is lost; the platform team accepts this trade-off, because a missed message can be asked for again, while a duplicate recommendation causes confusion. (`on conflict do nothing` is PostgreSQL syntax; MySQL can use `insert ignore`.)

### A ledger for tools with side effects

```java
@Component
class SideEffectLedger {

    private final JdbcClient jdbc;

    // constructor omitted

    String once(String turnId, String tool, String arguments, Supplier<String> action) {
        String key = turnId + "|" + tool + "|" + sha256(arguments);
        Optional<String> previous = jdbc.sql("select result from side_effects where effect_key = ?")
                .param(key)
                .query(String.class)
                .optional();
        if (previous.isPresent()) {
            return previous.get();
        }
        String result = action.get();
        jdbc.sql("insert into side_effects (effect_key, result) values (?, ?)")
                .param(key).param(result)
                .update();
        return result;
    }
}
```

```java
@Tool(description = "Write a confirmed finding to the incident timeline.")
String recordFinding(@ToolParam(description = "The content of the finding, including the time and the evidence") String finding,
                     ToolContext toolContext) {
    String turnId = (String) toolContext.getContext().get("turnId");
    String incidentId = (String) toolContext.getContext().get("incidentId");
    return ledger.once(turnId, "recordFinding", finding, () -> timeline.record(incidentId, finding));
}
```

Messages for the same incident are processed in order, and two rounds never run at the same time, so the ledger does not handle concurrent writes.

## Pitfalls and gotchas

### At the moment of recovery, we knocked it over again ourselves

Before the outer retry was removed, there was one more detail: the platform team's wrapper used a fixed 2-second retry interval with no randomization. When the service recovered at 03:34, the messages queued over more than twenty minutes, plus the retries for each message, arrived in the same second and immediately got a batch of 429s. For the platform team, the outage was extended by another five minutes.

This is the situation the Google SRE book describes: without random spreading, one disturbance makes retries surge together and amplify themselves. The fix is the three changes above: keep only the SDK's retries (which have exponential backoff), a time limit per round, and degrade on consecutive failures. Messages queued during degradation are answered by degraded mode first after recovery, instead of all rushing to call the model.

### The truncated recommendation

In one incident, the assistant's answer stopped here: "Recommend rolling order-service back to v41; before rolling back". The on-call engineer saw only the first half and started the rollback. The second half was meant to say "first confirm whether the v42 schema change is backward compatible", and the answer was that it is not.

That round's `stop_reason` was `max_tokens`: that day the platform team had just raised the effort for trade-off questions ([Part 3-3](/en/post/agent/reasoning/)), thinking used most of the budget, and only half an answer was left. HTTP was 200, and the code did not check the finish reason, so it sent out the half sentence.

The fix is the switch in `render`: send the content only for `COMPLETED`, and send an explanation in every other case. A truncated recommendation is more dangerous than no recommendation.

### Security: when the guardrail failed, the message went out anyway

The guardrail in [Part 2-3](/en/post/agent/parallelization/) checks whether the input contains smuggled instructions; the platform team later added a second guardrail that checks the output: before the assistant's reply is posted to the channel, it checks for sensitive information (tokens, passwords, personal data). This check itself calls a model.

The second guardrail reused the first one's timeout rule: if the guardrail does not return, publish anyway, with only a "failed content check" label added. On the night above, the guardrail's call also received a 529, and that round's reply went out anyway; it happened to quote a log excerpt that contained a service account token.

For the injection check, "publish but label" is acceptable: readers see the label and treat the content with more suspicion. For the sensitive-information check it is not: once the content is posted it has already leaked, and a label stops nothing. This is the classic "fail open". LLM02 Sensitive Information Disclosure in the OWASP LLM Top 10 is about exactly this, model output leaking sensitive information; this guardrail exists to stop that, and if it fails open, it is as good as no guardrail.

The platform team changed it to "fail closed":

- **If the guardrail cannot run, do not send the original text**: send the degraded-mode reply instead, or only a summary that contains no raw data
- **Run the checks that do not need a model first**: sensitive information with a fixed format, such as tokens, key formats, and email addresses, is matched with rules and does not depend on a model; the model check is the second layer
- **Alert on guardrail failures**: if the guardrail fails repeatedly, every reply is going through the degraded path, and the platform team needs to know

The principle is simple: for any security-related check, the default behavior on failure is to block, not to let through.

### Next step: before the agent acts, wait for a human to nod

After these fixes, the assistant states its own status clearly during an outage and no longer repeats itself after recovery. The platform team started discussing the next step: for a low-risk incident in the middle of the night, such as a pod stuck in a stateless service, could the assistant restart it itself instead of waking the on-call engineer?

So far, all of the assistant's actions have been read-only. The first action that changes production needs human approval, and waiting for approval can take several minutes, during which the process may restart, the incident may change, and the approver may not understand what they are approving. That is what the next post, [Human-in-the-Loop](/en/post/agent/human-in-the-loop/), covers.

## When to use it, and when not to

- **Always do**:
  - Classify failures, and retry only transient errors
  - Retry at one layer only, with randomized exponential backoff
  - Check the finish reason, and do not treat a truncated or refused response as an answer
  - Let the user know about a failure instead of staying silent
  - Block when a security-related check fails
- **Do depending on the situation**:
  - Degraded mode: when the agent is part of the on-call process and silence is costly
  - Side-effect ledger: when there are tools that write
  - Fallback model: when you can evaluate the fallback model's behavior separately
  - Recoverable workflow: when one agent loop round is long, or waits for external events (such as human approval)
- **When to reassess**:
  - Degraded mode triggers several times a month: check the provider's availability and your own rate limits, and consider a fallback
  - The share of truncated answers rises: effort, `max_tokens`, and the context size need to be tuned together

## References

> Links to the Spring AI documentation point to the latest version and to the GitHub main branch, which may change later; this post follows version 2.1.

- Claude Docs, Errors (529 overloaded, 429 and spend limits, `x-should-retry`, the SDK's default of two retries and its backoff): <https://platform.claude.com/docs/en/api/errors>
- Claude Docs, Handling stop reasons (`max_tokens`, `model_context_window_exceeded`, `refusal`): <https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons>
- Google, *Site Reliability Engineering*, Chapter 22 "Addressing Cascading Failures" (randomized exponential backoff, a per-request retry limit, retry budgets, no retries at multiple layers): <https://sre.google/sre-book/addressing-cascading-failures/>
- Spring AI Reference, Tools, Exception Handling (`DefaultToolExecutionExceptionProcessor`, `spring.ai.tools.throw-exception-on-error`): <https://docs.spring.io/spring-ai/reference/api/tools.html>
- Spring AI Reference, ChatClient Responses, Finish Reason Categories: <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/chatclient/responses.adoc>
- MCP Specification 2026-07-28, Tools, Error Handling (`isError`): <https://modelcontextprotocol.io/specification/2026-07-28/server/tools>
- OWASP Top 10 for LLM Applications 2025, LLM02: Sensitive Information Disclosure: <https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/>
- Further reading: Antonio Gulli and Mauro Sauco, *Agentic Design Patterns*, Chapter 12 "Exception Handling and Recovery", Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
