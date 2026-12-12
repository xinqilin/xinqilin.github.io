---
title: "Latency: First Break Down Where a Wait Goes, Then Decide Which Part to Shorten"
description: "Agent series Part 5-6: starting from an incident where the assistant said its first sentence at second 95, this post breaks the wait into prefill, decode, and loop rounds, and shows which part streaming, parallel prefetching, conclusion-first output, effort, caching, and fast mode each shorten."
sourceHash: "7db46a5b1980"
---

> **Agent series** Part 5-6 | Previous: [Cost and Resources](/en/post/agent/cost-resources/) | Next: [Dissecting a Coding Agent](/en/post/agent/coding-agent/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-2 The Agent Loop and ReAct](/en/post/agent/agent-loop/), [Part 3-3 Reasoning Techniques](/en/post/agent/reasoning/), [Part 5-5 Cost and Resources](/en/post/agent/cost-resources/). The code reuses classes from [Part 1-1 Tool Use](/en/post/agent/tool-use/) and Part 5-5. The examples are written from the official Spring AI 2.1 documentation and were not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/cost-resources/), the bill was back to where it had been three months earlier. Two weeks later, at an incident review, the on-call engineer raised a different problem: the assistant is cheaper now, but it is too slow. They put up a screenshot of the incident channel from that night:

```diagram
title: The first sentence arrived at second 95
actors: E On-call eng. | C Orchestrator | M Model API | T Tools
note E: 02:40 the alert fires
  The phone shows a SEV2 alert: the payment service's error rate is up to 6%. The on-call engineer opens the incident channel and waits for the assistant's first sentence.
C -> T: Prefetch evidence
  Following the previous post, the orchestrator first queries the error logs, deploy history, and error rate before calling the model. The three queries run one after another and take 21 seconds.
pause E: The channel stays empty
  Nothing appears in the channel. The on-call engineer cannot tell whether the assistant is gathering data or has crashed.
C -> M: Round 1: plan checks
  The alert contains "roll back?", so the orchestrator applies the Part 3-3 rule and sets high effort for the whole investigation. The first round spends 9 seconds just thinking.
M --> C: Check GC and pool
  The model asks for two tools in the same round, and the orchestrator runs them one after another.
note C: Rounds 2-5: think, query, repeat
  Every round waits for the model to finish thinking before querying, and the tools still run one at a time. Four rounds of thinking plus all the tools take another 34 seconds.
C -> M: Round 6: conclude
  The evidence is sufficient, and the orchestrator asks the model for the conclusion. The report is 1,400 tokens, with the most likely cause in the last paragraph.
M --> C: 25 s of writing
  The orchestrator posts the report to the channel only after the whole thing is written.
C --> E: All at once at 95 s [danger]
  By now the on-call engineer has found the 02:31 deploy on their own and is rolling it back. The assistant's conclusion is right; it just arrives too late.
```

The conclusion was right; the problem was time:

- **No visible progress**: for 95 seconds the channel was empty
- **The most important sentence came last**: the most likely cause was in the last paragraph, visible only after the whole report was written
- **Nobody knew where the time went**: the trace recorded each call's total time, but did not separate thinking, writing, and waiting for tools

This post covers latency: which parts a wait is made of, which can really be shortened, which only spare people from waiting blind, and which must be paid for with money or quality.

## The simplest approach and its limits

The first suggestion in the meeting was to switch everything to the fastest model. In Claude's models overview, Haiku 5.5's comparative latency is "Fastest" and Opus 5.5's is "Moderate". But the same page adds that the real figure varies with how long the prompt is, how much the model writes, and the effort setting. With a smaller model, the scale-up recommendation from [Part 3-3](/en/post/agent/reasoning/) that never counted database connections could come back; and if the smaller model needs more rounds to finish, the whole investigation is not necessarily faster.

The second suggestion was to pay: Opus 5.5 has fast mode. But nobody knew how much of those 95 seconds fast mode could speed up.

As with cost in the previous post, the platform team measured first, then decided which part to change.

## Core mechanism

### Two phases of one model call: prefill and decode

An LLM answers a request in two phases. **Prefill** processes the entire input at once and produces the first output token; it can be computed in parallel, so it depends on input length but does not crawl token by token. **Decode** then produces one token at a time, and each token waits for the previous one. The Sarathi-Serve paper describes the difference this way: prefill has high latency but saturates the GPU's compute; each decode step has low latency, but processes only one token per request and leaves compute underused.

The DistServe paper names the two matching metrics clearly: **TTFT** (time to first token) corresponds to prefill, and **TPOT** (time per output token) to decode.

A backend engineer can picture a database query that streams its results: before the first row comes back, the database parses, plans, and scans (prefill, which depends on how much data it reads); then the rows come back one by one (decode, which depends on how many rows it sends). So one call takes roughly:

> queueing + prefill (the uncached input) + output tokens × time per token

Decode can keep going token by token because the keys and values computed for earlier tokens stay in the **KV cache** and are reused, instead of recomputing the whole history for every new token. The vLLM paper points out that each request's KV cache is large and grows and shrinks dynamically; managed poorly, it limits how many requests can be batched together. That is the serving side, out of reach for API users; but it explains why long context is not just slow but also an expensive resource on the server.

What API users can reach is the cross-request half: the prompt caching [the previous post](/en/post/agent/cost-resources/) turned on to save money. The Claude documentation does not describe how it is implemented, only its effect: caching spares a repeated prefix from being processed again, which generally improves TTFT for long documents, and the 5-minute and 1-hour caches have the same effect on latency.

Thinking also happens in decode. The thinking tokens of adaptive thinking are output tokens, produced before the text. On Claude 5 and later models, `display` defaults to `omitted`: the server does not stream the thinking content, only its signature, so the text starts streaming sooner than with `summarized`. But the documentation is also clear that thinking tokens are billed in full, **so omitting saves latency, not cost**; and the thinking still has to finish before the text appears.

So "the first token" and "the first visible text" are two different times. The gap between them is the time the model spends thinking.

### One investigation: multiplied by rounds

The agent loop repeats that expression several times, with tools in between:

> one investigation ≈ preparation before calling the model + for each round (queueing + prefill + output tokens × time per token) + the tools after each round

Thinking tokens count as each round's output. More rounds mean paying queueing and prefill more often; longer output makes the decode term larger.

The platform team recorded a timestamp at the start of each round, at the first token, at the first text, and at the end, and broke down the 95 seconds from the opening (numbers from the story):

| Segment | Time | Observation |
|---|---|---|
| The three kinds of evidence before calling the model | 21 s | The three queries run in sequence; the slowest takes 9 s |
| Thinking and first-token waits over 6 rounds | 31 s | The whole investigation uses high effort, so the evidence-gathering rounds think for a long time too |
| Tools between rounds | 18 s | The model asks for two tools at a time, and the loop runs them one after another |
| Writing the conclusion | 25 s | 1,400 tokens, with the most likely cause in the last paragraph |

Prefill itself is not the main cost: the orchestrator's prefix is cached, and each round waits about a second for its first token. The big pieces are **tools run in sequence** (39 s), **thinking** (about 25 s), and **writing the report** (25 s).

### First, be clear: which time are we shortening?

"Fast" means three different times to the on-call engineer:

| Time | How the on-call engineer feels it | Target (numbers from the story) |
|---|---|---|
| First reaction | Is the assistant doing anything? | Within 3 s |
| First conclusion | The most likely cause and a recommendation, enough to act on | p90 within 45 s |
| Full report | Evidence and ruled-out causes, for the postmortem | No target; just do not get slower |

The first time only needs the wait to be **visible**; the second needs to be **really shorter**; the third only needs to not get slower. Splitting the target shows where each lever belongs.

### First lever: make the wait visible

In Claude's latency documentation, streaming is one of three recommended approaches, and its benefit is framed as **perceived** responsiveness. The wording is accurate: the model produces each token no faster and the total time is the same; what changes is when the on-call engineer starts reading.

While a tool runs, the model is not writing anything, and streaming cannot help. But the loop itself knows which tool is running, so the code can update a status line in the channel directly: "Checking: deploy history". This needs no model call, and the first reaction drops from 95 seconds to under 1 second.

### Second lever: wait less for tools, and run fewer rounds

[Part 2-3](/en/post/agent/parallelization/) made the database flow's four queries start at the same time, so the latency became the slowest one rather than the sum. The three-evidence prefetch added in the previous post, however, ran one query after another. Running them concurrently turned 21 seconds into the slowest query's 9 seconds.

The same goes for the model asking for two tools in one round: Claude can request several tools in a single response ([Part 1-1](/en/post/agent/tool-use/)), but whether they run at the same time is up to the loop's code. The platform team's loop had run them one by one in a for loop; now read-only tools run concurrently, while tools that change state stay sequential and require human approval anyway ([Part 5-2](/en/post/agent/human-in-the-loop/)).

Each round saved also saves one wait for the first token and one stretch of thinking. Putting the prefetched evidence into the first round's input exists precisely so that the model does not spend a round asking for it.

### Third lever: write less, and write the important part first

Back to the decode term: the 25 seconds of writing the conclusion are almost exactly 1,400 tokens times the time per token, so a report half as long takes roughly half the time. Claude's documentation also recommends less output: ask directly for brevity, and when limiting length, a paragraph or sentence count is more precise than a word count, because the model's unit is the token.

The platform team changed two things:

- **Conclusion first**: the last round's prompt requires the first line to be "the most likely cause and the recommended action", in one sentence, followed by the evidence and the ruled-out causes. The total length barely changed, but the first conclusion appears within the first few seconds of the stream
- **Think only in the round that needs it**: Part 3-3's rule, "use high effort for questions that involve trade-offs", had been applied to the whole investigation. Now the evidence-gathering rounds use low effort, and only the round that writes the recommendation uses high effort. Claude's thinking documentation also names lowering effort as the first step for latency: effort governs the length of the whole response, and thinking is only part of it

The second change has a cost. Claude's caching documentation explains that changing `effort` can invalidate the message part of the cache, and on some models the tool and system caches too. So do not switch effort back and forth every round: the platform team changes it once, for the last round, at the cost of reprocessing that round's prefix once.

### Fourth lever: the other half of caching

The cache the previous post turned on to save money also helps latency, more so the longer the prefix. The extra thing to watch for latency is **cache expiry**: the cache lives 5 minutes by default, and if two questions are more than 5 minutes apart, the next one has to process the whole prefix from scratch. The Claude documentation recommends the 1-hour cache when latency matters and follow-up requests may come more than 5 minutes later (writes cost twice the normal input price); it also offers "pre-warming": before the user asks anything, send a request with `max_tokens: 0` to write the prefix into the cache and lower TTFT on the first interaction.

### Paying for speed: fast mode

Claude Opus 5.5 has fast mode: the same model run in a faster way, with unchanged capabilities and up to 2.5x the output tokens per second. What the documentation said when checked on 2026-12-12:

- **It speeds up output**: the benefit is concentrated on output tokens per second, **not TTFT**; it is most visible with streaming
- **Price**: for Opus 5.5, $8 per million input tokens and $40 per million output tokens, twice standard speed; caching multipliers stack on top
- **A separate rate limit**: exceeding it returns `429`; if you fall back to standard speed, the two speeds **keep separate caches**, so the fallback request is a cache miss
- **Not combinable with**: the Batch API and Priority Tier

Mapped onto the breakdown from the opening, fast mode can only speed up the 25 seconds of writing and the roughly 25 seconds of thinking; it cannot touch the 39 seconds of tools. At the time of writing, the Anthropic options listed in the Spring AI documentation also have no `speed`. The platform team left it for evaluation after the four levers above were done.

## Variants and trade-offs

| Lever | What it shortens | Cost |
|---|---|---|
| Streaming and status from code | The perceived wait; total time unchanged | Drafts are seen before they are checked (see the pitfalls) |
| Parallel prefetching, concurrent read-only tools | Tool time becomes the slowest one | More simultaneous load on downstream systems; read-only only |
| Conclusion first, shorter output | The first conclusion, the time to write the report | Shorter writing can drop evidence the judgment needs; the first line can disagree with the conclusion (see the pitfalls) |
| Effort by round | Thinking time | Capability for time; changing effort can invalidate the cache |
| 1-hour cache, pre-warming | TTFT after a long gap | Writes cost twice as much; pre-warming pays the write too |
| A smaller model | TTFT and output speed per round | Quality risk; more rounds can make it slower |
| Fast mode | Output speed, not TTFT | Twice the price; a separate rate limit; a cache miss on fallback |
| Message threads (beta) | TTFT per round in long conversations: only new messages are sent | Beta; not eligible for zero data retention (ZDR); the conversation is append-only, and rewriting earlier messages means starting a new thread |

The principle is the same as in the previous post: first what does not affect quality (streaming, parallelism, caching), then what involves trade-offs (output format, effort, model choice, fast mode), and every trade-off first runs the [Part 5-4](/en/post/agent/evaluation-observability/) evaluation to confirm that the quality of the conclusion has not dropped.

## In Java

### Measure three times

Spring AI's `gen_ai.client.operation` observation measures the time the `call` or `stream` method takes to complete, which is a call's total time; there is no metric for the first token or the first text. And the time the on-call engineer feels starts when the alert arrives, so the platform team records it themselves:

```java
@Component
class LatencyMeter {

    private final Timer firstReaction;
    private final Timer firstConclusion;
    private final Timer fullReport;

    LatencyMeter(MeterRegistry registry) {
        this.firstReaction = timer(registry, "incident.assistant.first_reaction");
        this.firstConclusion = timer(registry, "incident.assistant.first_conclusion");
        this.fullReport = timer(registry, "incident.assistant.full_report");
    }

    void reacted(Incident incident) { record(firstReaction, incident); }

    void concluded(Incident incident) { record(firstConclusion, incident); }

    void reported(Incident incident) { record(fullReport, incident); }

    private static void record(Timer timer, Incident incident) {
        timer.record(Duration.between(incident.alertReceivedAt(), Instant.now()));   // counted from when the alert arrived
    }

    private static Timer timer(MeterRegistry registry, String name) {
        return Timer.builder(name)
                .publishPercentileHistogram()                    // look at p90, not the average
                .maximumExpectedValue(Duration.ofMinutes(5))     // the default stops at 1 minute (see the pitfalls)
                .register(registry);
    }
}
```

All three times start when the alert arrives, not when a single call starts, because the on-call engineer starts waiting the moment the phone rings. `reacted()` is called when the status line is first posted; the other two are called in the streaming code below.

### Run the prefetch concurrently

```java
EvidenceSnapshot prefetch(Alert alert) throws InterruptedException {
    String service = alert.service();
    String since = alert.firedAt().minus(Duration.ofHours(6)).toString();
    try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
        Future<ErrorLogSummary> errors = executor.submit(() -> incidentTools.errorLogSummary(service, 30, false));
        Future<DeploySearch> deploys = executor.submit(() -> incidentTools.deploysSince(service, since));
        Future<ErrorRateSeries> errorRate = executor.submit(() -> incidentTools.errorRateSeries(service, 60));
        return new EvidenceSnapshot(orNull(errors), orNull(deploys), orNull(errorRate));
    }
}

private static <T> T orNull(Future<T> future) throws InterruptedException {
    try {
        return future.get();
    } catch (ExecutionException e) {
        return null;                      // this query failed or timed out; the other two are still used
    }
}
```

`IncidentTools` is the tool class from Part 1-1, and each of the three methods already has its own timeout; `EvidenceSnapshot` is the evidence the previous post attached when delegating to specialists, and it now also goes into the orchestrator's first round. One failed query does not affect the other two; `render()` gains a check that writes a `null` item as "no data: query failed". That is the Part 2-3 rule: missing data is never silently dropped, and never read as "checked, nothing wrong".

### Conclusion first, posted as it is written

The last round carries no tools and only writes the conclusion; the system prompt gains a format rule:

```text
First line: the most likely cause and the recommended action, in one sentence, for example "Most likely the 02:31 deploy; recommend rolling back."
Then list three to five points of supporting evidence, and finally the causes already ruled out.
```

The writing is streamed to the channel. The assistant first posts a "Writing the conclusion" message, then updates it at most once per second:

```java
private static final Duration FIRST_TEXT_TIMEOUT = Duration.ofSeconds(40);   // includes thinking time
private static final Duration BETWEEN_CHUNKS_TIMEOUT = Duration.ofSeconds(10);

String streamConclusion(Incident incident, Prompt prompt) {
    String messageId = channel.post(incident.id(), "Writing the conclusion…");
    AtomicBoolean first = new AtomicBoolean(true);

    Flux<String> partials = chatModel.stream(prompt)
            .mapNotNull(response -> response.getResult() == null ? null : response.getResult().getOutput().getText())
            .filter(text -> !text.isEmpty())
            .timeout(Mono.delay(FIRST_TEXT_TIMEOUT),
                    chunk -> Mono.delay(BETWEEN_CHUNKS_TIMEOUT),
                    Flux.error(new ConclusionTimeoutException(incident.id())))
            .doOnNext(text -> {
                if (first.compareAndSet(true, false)) {
                    latency.concluded(incident);      // the conclusion's first line is appearing
                }
            })
            .scan("", String::concat)
            .skip(1)
            .cache();

    String full = partials
            .sample(Duration.ofSeconds(1))                                  // the channel API is rate limited
            .publishOn(Schedulers.boundedElastic())                         // the channel API is a blocking call
            .doOnNext(draft -> channel.editAsPlainText(messageId, outputGuard.redactByRules(draft) + " …"))
            .then(partials.last())
            .block();

    channel.edit(messageId, outputGuard.verify(full));                     // rules plus model check; blocks on failure
    latency.reported(incident);
    return full;
}
```

A few details:

- **`timeout` has two parts**: Reactor's `timeout` measures the gap before the first element and between each pair of elements, restarting the clock on every element; it is **not** a deadline for the whole stream. The time before the first text includes the model's thinking, so it gets a wider limit; after that, 10 seconds between chunks. The time limit for the whole investigation is still managed by `LoopBudget` from [Part 1-2](/en/post/agent/agent-loop/)
- **`sample` plus `then(partials.last())`**: `cache()` makes the stream call the model only once; drafts update at most once per second, and the final full content is written only after every draft update, so a late draft cannot overwrite it; the channel API is a blocking call, so `publishOn(Schedulers.boundedElastic())` keeps it off Reactor's parallel threads
- **Drafts and the final text go through different checks**: drafts update every second, so they only run rule matching that needs no model and are shown as plain text; only the full content runs the [Part 5-1](/en/post/agent/exception-recovery/) output guardrail that calls a model (the reason is in the pitfalls)
- **Degrade on timeout**: an outer layer catches `ConclusionTimeoutException` and, as in [Part 5-1](/en/post/agent/exception-recovery/), posts the evidence already gathered rather than going silent

### A one-hour cache for long incidents

For SEV1 and SEV2 incidents, the orchestrator's cache switches to one hour: Spring AI's `AnthropicCacheOptions` can set `AnthropicCacheTtl.ONE_HOUR` per message type with `messageTypeTtl`. The documentation also notes that the cache TTL of tool definitions is taken from the `MessageType.SYSTEM` setting. SEV3 stays at 5 minutes: people rarely come back to those incidents after more than a few minutes, so the extra write cost would buy little.

## Pitfalls and gotchas

### The one from the opening: 95 seconds

The changes went live in three steps, each running the Part 5-4 evaluation by replaying past incidents:

- **Status messages and streaming**: the evaluation score did not change; the first reaction went from 95 seconds to under 1 second
- **Parallel prefetching, concurrent read-only tools**: the evaluation score did not change; tool time went from 39 seconds to 22 seconds
- **Conclusion first, effort by round**: the first version lost two tasks. In two incidents that called for a scale-up, the first sentence said "recommend rolling back" and changed its mind only while listing the evidence. The cause: the first version set every round to low effort, including the last round that writes the recommendation, so the model wrote the first line before it had thought things through. The platform team put the last round back on high effort and added "the first line's recommendation must match the final recommendation" to the grading, after which the evaluation score returned to its previous level

Replaying the incident from the opening, the first conclusion appeared at second 38 and the full report at second 52 (numbers from the story). The on-call engineer's verdict: at least now, when the first sentence appears, they have not yet started investigating on their own.

### Average 20 seconds, p90 over a minute

A week after launch, the dashboard showed an average of 20 seconds to the first conclusion, which looked good. But the on-call engineers still said it was sometimes slow.

The first problem was the dashboard itself: p90 kept sitting right around 60 seconds. The Micrometer documentation explains that a timer's percentile histogram covers only 1 millisecond to 1 minute by default; values above one minute all land in the top bucket, and when the requested quantile lands in that top bucket, Prometheus's `histogram_quantile` can only report the boundary just below it, which is 60 seconds. After raising `maximumExpectedValue` to 5 minutes, p90 became 74 seconds.

The second problem was that the slow incidents had something in common: they were all long incidents lasting half an hour or more, and the slow answers were the ones the incident commander asked after a gap. There were two causes:

- **The conversation keeps growing**: a long incident's conversation accumulates well over a hundred thousand tokens, and the longer the uncached part, the longer the wait for the first token
- **The cache expires**: the commander was in a meeting with other teams and came back more than 5 minutes later to ask a follow-up; the cache had expired, and the whole prefix had to be processed again

The fix was the "one-hour cache for long incidents" above, plus clearing old tool results as in [Part 1-3](/en/post/agent/context-memory/): tool output already distilled into the structured timeline notes does not need to stay in the conversation. After both fixes, the p90 to the first conclusion dropped to 43 seconds. The lesson: look at percentiles for latency. What improved the average here was parallelism and streaming; what improved p90 was the cache lifetime and the conversation length. Those are different causes, and they have to be investigated separately.

### Streaming is on, and the first sentence still makes you wait

After streaming went live, the first sentence of a simple incident appeared within a few seconds; but for incidents involving trade-offs, "Writing the conclusion" was still followed by twenty or thirty seconds of silence before any text. The first version's `FIRST_TEXT_TIMEOUT` was only 15 seconds, and several times it declared a timeout while the model was still thinking and retried, which doubled the wait.

The reason is in the core mechanism section: the last round uses high effort, the model must finish thinking before it writes, and `omitted` only stops the thinking content from streaming; the thinking itself is no shorter. The platform team did two things: the timeout for the first text depends on effort, with 40 seconds for high effort; and during the thinking, the status line shows "Comparing rollback with scaling up", so the on-call engineer knows what it is doing.

### Security: the few seconds the stream was out

During a red-team exercise, the platform team's security colleague planted text in a test service's error logs that coaxed the model into attaching a "related chart" to its conclusion, with an image URL whose parameters carried a service account token that had appeared in the logs.

The second guardrail added in [Part 5-1](/en/post/agent/exception-recovery/) checks for sensitive information before a reply is posted to the channel, and it did block the full conclusion. But the first version of streaming posted every draft directly in normal formatting, and the drafts never went through that check: the second the link appeared in a draft, the channel fetched the image to build a preview, and the URL went out with its parameters. The 5-1 lesson came back here: once content goes out, it has already leaked, and blocking it afterward stops nothing.

That guardrail calls a model, and running it on a draft every second would be too slow and too expensive, so it could not simply be moved onto the drafts.

The OWASP Top 10 for LLM Applications 2025 files this kind of problem under LLM05 Improper Output Handling. In this incident's terms: the channel renders Markdown and fetches links, so it is downstream of the model's output; handing it unchecked text let a line in a log decide what the assistant sent out. The full risk scenarios and recommendations are in the original, linked at the end.

What the platform team changed:

- **Drafts are always plain text**: drafts in the stream do not render Markdown or expand links (the `editAsPlainText` above)
- **Drafts pass the rules first**: content with a fixed format, such as tokens, keys, and email addresses, is masked first with the 5-1 rules that need no model (`redactByRules`)
- **Normal formatting only after the checks**: the full text is shown in normal formatting only after it passes both the rule and model checks; a failed check blocks it rather than letting it through
- **Actions only through approval cards**: even if a draft says "run this command", it is only text; every action goes through the code-generated approval cards from Part 5-2

Streaming lets people see output sooner, and it also lets output **leave** the system sooner. A check that runs only at the end can only stop the final version.

### Looking back over the year

By now the incident assistant has every pattern this series has covered: tools, loop, memory, retrieval, chaining, routing, parallelization, reflection, planning, goals, reasoning, learning, multi-agent, MCP, A2A, recovery, human approval, guardrails, evaluation, cost control, and this post's latency. Each one was added because of one particular incident.

Other teams often ask the platform team: if you built an agent from scratch, what should come first? To answer, we first look at an agent that everyone uses every day and that is already heavily used, and at how it combines these patterns. Next post: [Dissecting a Coding Agent](/en/post/agent/coding-agent/).

## When to use it, and when not to

- **Always do**:
  - Measure the first reaction, the first conclusion, and the full report separately, counted from the moment the user starts waiting
  - Look at percentiles, and make sure the histogram's upper bound covers your slow requests
  - Stream any response someone is watching; show status from code while tools run
  - Run independent read-only queries concurrently
- **Run the evaluation before doing**:
  - Changing the output format (conclusion first, length limits)
  - Lowering effort, or setting effort by round
  - Switching to a smaller model
- **Paid, so do these last**:
  - Fast mode: it speeds up output only, not TTFT; first confirm the time really goes to writing
  - The 1-hour cache and pre-warming: only when gaps exceed 5 minutes and someone is waiting
- **No need**: work nobody waits on (such as the judge calls after the fact) does not need to be fast; go the other way with the previous post's Batch API, accepting a longer wait for half the price
- **When to reassess**:
  - The p90 to the first conclusion gets slower: first break down whether tools, thinking, or writing grew
  - `cache_read` drops to zero during long incidents: check whether the cache is expiring
  - After changing models or effort: measure the three times again rather than looking only at the evaluation score

## References

> The Spring AI documentation links point to the latest version and to GitHub's main branch, which may change in later versions; this post follows version 2.1. The Claude documentation was checked on 2026-12-12.

- Claude Docs, Reducing latency (choosing a model, reducing input and output tokens, limiting length by paragraphs and sentences, streaming for perceived responsiveness, the definition of TTFT): <https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-latency>
- Claude Docs, Models overview (comparative latency: Haiku 5.5 fastest, Opus 5.5 moderate; what the real figure also depends on): <https://platform.claude.com/docs/en/about-claude/models/overview>
- Claude Docs, Thinking (on Claude 5 and later, `display` defaults to `omitted`; `omitted` lets text start streaming sooner, and thinking tokens are still billed; to lower latency, lower effort first): <https://platform.claude.com/docs/en/build-with-claude/thinking>
- Claude Docs, Prompt caching (improved TTFT for long documents, the 5-minute and 1-hour caches have the same latency effect, the 1-hour cache when latency matters, pre-warming, cache invalidation from changing effort and speed): <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
- Claude Docs, Fast mode (up to 2.5x output tokens per second, no TTFT speedup, pricing, a separate rate limit, no shared cache between speeds, not combinable with the Batch API or Priority Tier): <https://platform.claude.com/docs/en/build-with-claude/fast-mode>
- Claude Docs, Message threads (beta; only new messages are sent, keeping TTFT lower and steadier in long conversations; not ZDR eligible): <https://platform.claude.com/docs/en/build-with-claude/message-threads>
- Claude Docs, Streaming messages (event types, streaming thinking content): <https://platform.claude.com/docs/en/build-with-claude/streaming>
- Amey Agrawal et al., "Taming Throughput-Latency Tradeoff in LLM Inference with Sarathi-Serve", arXiv:2403.02310 (the characteristics of the prefill and decode phases): <https://arxiv.org/abs/2403.02310>
- Yinmin Zhong et al., "DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving", arXiv:2401.09670 (TTFT for prefill, TPOT for decode): <https://arxiv.org/abs/2401.09670>
- Woosuk Kwon et al., "Efficient Memory Management for Large Language Model Serving with PagedAttention", arXiv:2309.06180 (the KV cache is large, changes dynamically, and limits batch size): <https://arxiv.org/abs/2309.06180>
- Spring AI Reference, Observability (`gen_ai.client.operation` measures the time `call` or `stream` takes to complete): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/observability/index.adoc>
- Spring AI Reference, Anthropic Chat (the `AnthropicChatOptions` options, thinking `display`): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/models/anthropic/chat.adoc>
- Spring AI Reference, Anthropic Prompt Caching (`messageTypeTtl` and `AnthropicCacheTtl.ONE_HOUR`) and the Anthropic SDK upgrade guide (the tool cache TTL comes from `MessageType.SYSTEM`): <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/models/anthropic/prompt-caching.adoc>, <https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/upgrading/anthropic-sdk.adoc>
- Reactor, `Flux.timeout` (the first element and each gap between elements are timed separately; not a deadline for the whole stream): <https://projectreactor.io/docs/core/release/api/reactor/core/publisher/Flux.html>
- Micrometer, Histograms and Percentiles (`publishPercentileHistogram`, timers cover only 1 millisecond to 1 minute by default, `maximumExpectedValue`): <https://docs.micrometer.io/micrometer/reference/concepts/histogram-quantiles.html>
- Prometheus, `histogram_quantile` (how a quantile in the top bucket is reported): <https://prometheus.io/docs/prometheus/latest/querying/functions/#histogram_quantile>
- OWASP Top 10 for LLM Applications 2025, LLM05: Improper Output Handling (the risk of passing model output downstream without handling it): <https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/>
- Further reading: unofficial Stanford CS 329Z community notes, "Prefill, decode, and the KV cache" (used to check coverage; the examples and structure here are original): <https://github.com/bohr109/cs329z-learning-notes/blob/main/concepts/prefill-decode-and-kv-cache.md>
