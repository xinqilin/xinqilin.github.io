---
title: "Parallelization: Run Independent Steps at the Same Time, and Use Multiple Judgments to Raise Confidence"
description: "Agent series Part 2-3: starting from a database alert whose queries ran one after another for forty seconds while the evidence was wiped midway, this post covers sectioning and voting, and why timeouts, partial results, load, and a parallel guardrail must merge before publishing."
sourceHash: "097dda954feb"
---

> **Agent series** Part 2-3 | Previous: [Routing](/en/post/agent/routing/) | Next: [Reflection](/en/post/agent/reflection/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-2 The Agent Loop and ReAct](/en/post/agent/agent-loop/). The story continues from [Part 2-2 Routing](/en/post/agent/routing/); if you only want the concepts, you can skip it. The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of the [previous post](/en/post/agent/routing/), database alerts got their own flow: check the connection pool, check slow queries, check lock waits, check recent schema changes, then write a summary. The summary quality is good. The problem is that it takes forty seconds.

Forty seconds does not sound long, until one night at 3 a.m.:

```diagram
title: Four unrelated queries waited in line for forty seconds
actors: H On-call eng | S Assistant app | T Platform tools
S -> T: Check pool
  03:00:00 A DbConnectionPoolSaturated alert for order arrives, and the database flow starts querying one step at a time.
T --> S: 30/30 full (9 s)
S -> T: Check slow queries
T --> S: Report query (12 s)
note H: 03:00:20 Restart the pool first [danger]
  The on-call engineer cannot wait for the summary and restarts order's connection pool. This is step one in the runbook, and it usually does work.
S -> T: Check lock waits
T --> S: No lock waits [danger]
  The third query ran after the restart, so it saw a wiped scene.
S -> T: Check schema changes
T --> S: New index last night
S -> H: Summary: no locks [danger]
  03:00:41 The summary reaches the channel. Looking at the database's own records afterward, the real cause was lock waits: last night's index change made the report query hold its locks longer.
```

This incident exposed more than slowness. The four queries ran one after another, and each saw the database at a different moment: the connection pool as of 03:00:09, the lock waits as of 03:00:29, with a restart in between. The summary read them as one snapshot of a single moment, so its conclusion was bound to be wrong.

The four queries have no dependency on each other, so there is no reason for them to queue. This post is about parallelization: running steps that have no dependency at the same time, and a second use, doing the same thing several times and taking a majority vote to raise confidence.

## The simplest approach and its limits

The simplest approach is what we have now: run the steps in sequence. It does have advantages. The code is the most intuitive, failures are easy to trace, and the load on downstream systems is the lowest, with only one query at a time.

The limits are just as clear:

- **Latency is the sum of every step**: four queries at 9 + 12 + 8 + 6 seconds, plus a dozen or so seconds to write the summary
- **The data comes from different moments**: an incident scene changes fast, the later a query runs the further its data is from the alert, and someone may act on the system in the meantime
- **The waiting time gets spent on something else**: on-call engineers do not wait idly, they follow the runbook and act first, and that may destroy exactly the scene that has not been queried yet

## Core mechanism

### Two kinds of parallelization

In "Building effective agents", Anthropic splits parallelization into two kinds:

- **Sectioning**: break a task into independent subtasks, run them at the same time, and let the program aggregate the results
- **Voting**: run the same task several times to get diverse outputs, then aggregate them into one conclusion

It applies when subtasks can run in parallel for speed, or when multiple perspectives or attempts are needed to raise confidence in the result. They also note that for a complex task with multiple considerations, having a separate LLM call handle each consideration usually works better than handling them all in one call, because each call can focus on one aspect.

### Sectioning: four queries leave at the same time

The four queries in the database flow are tool calls, not LLM calls, so parallelizing them needs only ordinary concurrent code:

```mermaid
flowchart LR
    A[Alert] --> P[Connection pool]
    A --> Q[Slow queries]
    A --> L[Lock waits]
    A --> C[Schema changes]
    P --> J[Join<br/>each item has its own timeout]
    Q --> J
    L --> J
    C --> J
    J --> M[Model writes summary]
```

Latency goes from the sum of four items to the slowest of the four, 12 seconds, and the four results are nearly a snapshot of one moment. The point of sectioning is not "leaving at the same time" but the **join**: who to wait for, how long, and what to do when they do not arrive. The platform team's rule is that each item has its own timeout; when time is up, stop waiting for it, but record explicitly that "this item has no data", and that fact must not be missing from the input handed to the model.

Sectioning also works on LLM calls. For example, for a post-incident review, the platform team has three calls check the same timeline from three angles, "time correlation", "error types", and "blast radius", each focused on one aspect, and then merges the results into one list.

The model can also parallelize by itself: a model like Claude can ask for several tool calls in a single response ([Part 1-1](/en/post/agent/tool-use/)). But then the model decides whether to parallelize. The four queries in the database flow are fixed, so the program runs them in parallel directly, without waiting for the model to think of it.

### Voting: make the same judgment three times

Some judgments have asymmetric costs. If "suggest a rollback" is wrong, the on-call engineer may actually roll back a version that was fine. For this kind of judgment, the platform team has three calls judge independently, and a suggestion is made only when two or more agree.

The idea is the same as self-consistency by Wang et al.: sample multiple different reasoning paths for the same problem, then pick the most consistent answer. On benchmarks of arithmetic and commonsense reasoning such as GSM8K, they got clear improvements over a single reasoning path (the abstract lists +17.9% on GSM8K). Anthropic's voting examples are closer to engineering practice: have several different prompts review the same piece of code for vulnerabilities, or use different vote thresholds to balance false positives against false negatives.

The platform team chose the latter: the three prompts each start from different evidence (the order of deployment time and error onset, whether the error types relate to this change, whether the impact is limited to the service in this deployment), rather than running one prompt three times.

## Variants and trade-offs

| Approach | What you get | Cost |
|---|---|---|
| Sequential | Simple code, lowest load | Latency adds up; data from different moments |
| Sectioning (tools) | Latency is the maximum; snapshot of one moment | More load on downstream systems at once |
| Sectioning (LLM) | Each call focuses on one aspect | More calls and tokens; aggregation logic to write |
| Voting (same prompt, several times) | Fewer random errors | Double the cost; shared blind spots do not go away |
| Voting (different prompts) | Multiple angles, adjustable threshold | Every prompt must be designed and maintained |

There are also several join strategies:

- **Wait for all**: when the summary needs every item
- **Per-item timeout, missing items marked explicitly**: the platform team's choice, which prefers one missing item to waiting too long
- **Use the first to return**: when you ask several sources the same thing and need only one answer (for example, asking two replicas for the same value)

## In Java

### Sectioning: virtual threads with a timeout for each query

```java
record Finding(String name, String result, boolean missing) {

    static Finding ok(String name, Object result) {
        return new Finding(name, String.valueOf(result), false);
    }

    static Finding missing(String name, String reason) {
        return new Finding(name, "No data: " + reason, true);
    }
}

@Component
class DatabaseFlow implements TriageFlow {

    private static final long QUERY_TIMEOUT_SECONDS = 15;

    private final DatabaseDiagnostics db;
    private final ExecutorService executor; // Executors.newVirtualThreadPerTaskExecutor()
    private final ChatClient chatClient;

    // constructor omitted

    public AlertRoute route() {
        return AlertRoute.DATABASE;
    }

    public TriageResult run(Alert alert) {
        String service = alert.service();
        List<CompletableFuture<Finding>> queries = List.of(
                query("connection pool", () -> db.connectionPool(service)),
                query("slow queries", () -> db.slowQueries(service)),
                query("lock waits", () -> db.lockWaits(service)),
                query("schema changes", () -> db.recentSchemaChanges(service)));

        List<Finding> findings = queries.stream().map(CompletableFuture::join).toList();

        String summary = chatClient.prompt()
                .system("""
                        Write a summary from the database diagnostic results below. Items marked
                        "No data" must be listed in the conclusion as not yet verified, and must
                        not be inferred as "no problem found".
                        """)
                .user(u -> u.text("{findings}").param("findings", render(findings)))
                .call()
                .content();
        return TriageResult.summary(summary);
    }

    private CompletableFuture<Finding> query(String name, Supplier<Object> query) {
        return CompletableFuture.supplyAsync(() -> Finding.ok(name, query.get()), executor)
                .completeOnTimeout(Finding.missing(name, "query timed out"), QUERY_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .exceptionally(e -> Finding.missing(name, "query failed"));
    }

    private static String render(List<Finding> findings) {
        return findings.stream()
                .map(f -> "## " + f.name() + "\n" + f.result())
                .collect(Collectors.joining("\n\n"));
    }
}
```

A few details:

- **Virtual threads**: all four queries wait on I/O, so `Executors.newVirtualThreadPerTaskExecutor()` saves you from worrying about the thread pool size. Declare the executor as a bean, and Spring calls its `close()` on shutdown
- **`completeOnTimeout` only stops waiting**: it completes the future with a default value, but the query behind it keeps running. To really stop the query, set a timeout on the query side (for example, the JDBC query timeout)
- **Say what is missing**: `Finding.missing` becomes "No data: query timed out", and the system prompt says explicitly that it must not be read as no problem (the pitfall below is exactly this)

### Voting: three angles, two votes to count

```java
record RollbackVote(boolean rollback, String reason) {}

@Component
class RollbackAdvisor {

    private static final List<String> ANGLES = List.of(
            "Look at timing only: did the error rate start rising after the deployment finished, with a reasonable gap?",
            "Look at error types only: are the newly appearing exceptions related to the code changed in this deployment?",
            "Look at scope only: do the errors appear only on the service and version in this deployment?");

    private final ChatClient chatClient;
    private final ExecutorService executor;

    // constructor omitted

    Optional<String> suggest(Evidence evidence) {
        List<CompletableFuture<RollbackVote>> votes = ANGLES.stream()
                .map(angle -> CompletableFuture.supplyAsync(() -> chatClient.prompt()
                        .system("Decide whether to suggest rolling back the most recent deployment. " + angle + " Vote false when the evidence is insufficient.")
                        .user(u -> u.text("{evidence}").param("evidence", evidence.render()))
                        .call()
                        .entity(RollbackVote.class), executor))
                .toList();

        List<RollbackVote> results = votes.stream().map(CompletableFuture::join).toList();
        long yes = results.stream().filter(RollbackVote::rollback).count();
        if (yes < 2) {
            return Optional.empty();
        }
        return Optional.of(results.stream()
                .map(v -> (v.rollback() ? "For: " : "Against: ") + v.reason())
                .collect(Collectors.joining("\n")));
    }
}
```

The reasons for all three votes go into the suggestion, including the dissenting one. When the on-call engineer sees "two for, one against: errors also appear on payment, which was not deployed", they know better what to confirm first than if they saw only "rollback suggested".

## Pitfalls and gotchas

### Parallel queries pile onto a database that is already in trouble

In the second week after parallelization went live, the order database's CPU hit 95%, and the alert re-fired every minute. Each time, the database flow sent four diagnostic queries to the same database at once, and the lock-wait query is not cheap on its own. The database team asked in the channel: "Who keeps querying performance_schema right now?"

The diagnostic tool had become one source of the load. There are three fixes:

- **Run once per incident**: the dedup that [Part 1-2](/en/post/agent/agent-loop/) did for alert storms also applies to every flow
- **Limit concurrency per target**: for the same database, at most two diagnostic queries at a time, and the rest queue
- **Run diagnostic queries on a read-only replica or a lightweight system view**: avoid touching the primary whenever possible

LLM calls have the same problem. Voting turns one alert into three calls, so when alerts pile up, the request volume in a short window spikes. The Claude API rate limit is implemented as a token bucket, and the documentation specifically warns that a limit of 60 requests per minute may be enforced as 1 request per second, so a short burst can trigger a rate limit error. Parallelization makes bursts more likely.

### The item that timed out became "no problem found"

In the first version of parallelization, a query that timed out returned an empty list. Once, the lock-wait query timed out because the database was too busy, the model received "lock waits: []", and the summary said "no lock waits found", exactly the same conclusion as the incident at the start.

"Could not find out" and "looked and found nothing" are two different things. The fix is what `Finding.missing` does now: missing data is marked in explicit text, and the system prompt says it may only be listed as not yet verified. This is the same principle as the closing of [Part 1-2](/en/post/agent/agent-loop/), which asks for three parts: confirmed, likely, not yet verified.

### Security: the summary went out before the guardrail finished

After the injection incident in the [previous post](/en/post/agent/routing/), the platform team added a guardrail: a separate call checks whether the alert and log snippets contain embedded instructions, and if so, adds a warning to the summary. Anthropic's parallelization examples include exactly this use: one model handles the main task while another screens for inappropriate content or requests at the same time, which usually performs better than having one call do both.

The guardrail runs alongside the summary and adds no latency. The first version worked like this: send the summary when it is ready, and "add the guardrail result when it is ready". Once, the guardrail call was a dozen seconds slow, a summary affected by injection reached the channel first, the warning was added a dozen seconds later, and someone had already started acting on the summary.

A parallel guardrail must **join before publishing**:

- **Publish only when both are done**: even if the summary is ready first, wait for the guardrail
- **If the guardrail times out, default to untrusted**: if the guardrail does not return in time, publish the summary anyway but mark it "did not pass the content check", instead of treating it as passed
- **Write the guardrail result to the log**: so that during a later review you know which summaries went out in what state

A fuller guardrail design is in Part 5, [Guardrails and Safety](/en/post/agent/guardrails/).

### All three votes agree, and all three are wrong

A month after voting went live, all three votes once favored a rollback, and the on-call engineer rolled back, but the error rate did not drop. In hindsight, the three angles had received the same evidence, and the error-rate time series in that evidence started only five minutes before the deployment, so it could not show that errors had actually begun rising before the deployment.

Voting reduces random errors, but it is powerless against **shared blind spots**: none of the three calls doubted whether the evidence itself was sufficient. What they need is not more votes but someone who goes back and checks the conclusion: is the evidence range wide enough? Is there a counterexample nobody checked? Does the conclusion go beyond the evidence?

Having a model check and correct its own output (or another model's) is the topic of the next post, [Reflection](/en/post/agent/reflection/), the last of the Part 2 workflow patterns.

## When to use it, and when not to

- **Sectioning**: the steps have no dependency on each other, and latency matters, or you need a snapshot of one moment
- **Voting**: the cost of the judgment is asymmetric and worth a few extra calls to gain confidence; different angles help more than running the same prompt several times
- **Do not parallelize**: when steps depend on each other (a later step uses the result of an earlier one), when the downstream system is already under pressure, or when the provider's rate limit is tight
- **Design the join before parallelizing**: the timeout for each item, how to express missing data, and which results must all arrive before moving on
- **When to reassess**:
  - An item often times out: check whether it should move to a read-only replica, or be filled in asynchronously
  - Voting results are almost always unanimous: you may not need voting, or the three angles may actually be one angle

## References

> The Spring AI documentation links point to the latest version and to GitHub's main branch, which may change later; this post follows version 2.1.

- Anthropic, "Building effective agents", 2024-12-19: <https://www.anthropic.com/engineering/building-effective-agents> (sectioning and voting, one call per consideration, a parallel guardrail, different vote thresholds)
- Xuezhi Wang et al., "Self-Consistency Improves Chain of Thought Reasoning in Language Models", ICLR 2023, arXiv:2203.11171: <https://arxiv.org/abs/2203.11171>
- Claude Docs: Rate limits: <https://platform.claude.com/docs/en/api/rate-limits> (token bucket, short bursts triggering limits)
- Spring AI Reference: Anthropic Chat (`disableParallelToolUse`): <https://docs.spring.io/spring-ai/reference/api/chat/anthropic-chat.html>
- OpenJDK, JEP 444: Virtual Threads: <https://openjdk.org/jeps/444>
- Further reading: Antonio Gulli and Mauro Sauco, *Agentic Design Patterns*, Chapter 3 "Parallelization", Traditional Chinese edition (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
