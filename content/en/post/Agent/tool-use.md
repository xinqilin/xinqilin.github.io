---
title: "Tool Use: How a Model Calls Your Code, and How to Design the Tools"
description: "Agent series Part 1-1: from a deploy lookup that was off by eight hours, how a model calls tools using only a name, a description, and a parameter schema, and how to design them: split by task, guard against misuse, return compact results, write actionable errors."
sourceHash: "452f3dee18e8"
---

> **Agent series** Part 1-1 | Previous: [What Is an Agent](/en/post/agent/what-is-an-agent/) | Next: [The Agent Loop and ReAct](/en/post/agent/agent-loop/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 0 What Is an Agent](/en/post/agent/what-is-an-agent/). The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

Part 0 mentioned that the platform team's agent prototype once treated a UTC time as Taiwan time, and was off by a full eight hours when it looked back for deploy records. This post starts from that incident.

It was the third day after the prototype was built. So that nobody would be woken up in the middle of the night, the platform team had kept the data from the incident at the start of Part 0 and let the prototype handle it again. Everyone knew the right answer: v2.41 was deployed at 3:03, and the error rate started to spike two minutes later.

```diagram
title: A deploy lookup off by eight hours
actors: M Model | S Assistant app | T Monitor+Deploy
S -> M: Alert and tool list
  Replaying the incident: at 3:12 AM (Taiwan time), checkout's 5xx rate rises to 8%. The assistant's code sends the alert to the model, together with the names, descriptions, and parameter schemas of four tools.
M --> S: Call queryMetrics
  The model does not reply with an answer, but with a call request: it wants checkout's error rate for the last three hours.
S -> T: Forward as is
T --> S: Epoch seconds, values
  The monitoring API returns a large chunk of JSON, and its timestamps are epoch seconds such as 1792436700.
S -> M: Hand back untouched
  The assistant's code does no processing at all. It returns the whole JSON as the tool result.
note M: 19:05, taken as Taipei time [danger]
  The model converts the epoch seconds to 19:05 on its own. That is UTC; in Taiwan time it is 3:05. But it treats it as Taiwan time and concludes the errors started at 19:05 the previous evening.
M --> S: Call listDeploys
  It then looks for deploys before 19:05, with the parameter since = 2026-10-19T17:00:00, again with no time zone.
S -> T: Look up deploys
T --> S: v2.40 at 18:40
  The deploy system treats this time as Taiwan time and finds v2.40, which went out at 18:40 the previous evening.
M --> S: Roll back to v2.39 [danger]
  The conclusion is very convincing: "The error rate rose after v2.40 was deployed at 18:40; roll back to v2.39." If someone followed it, the healthy v2.40 would be rolled back too, and the timeline in the report would be wrong from start to finish.
```

Tracing it step by step afterward, every step the model took made sense on its own. It received a string of epoch seconds, and its conversion to 19:05 was not wrong. Nothing in the tool definitions mentioned time zones, so it went with the instinct that "alerts are in Taiwan time". What went wrong was the platform team's own tools: one returned a time format that only a program can read easily, another accepted a time parameter with no time zone, and neither said so.

That made them realize one thing: **everything the model knows about a tool is its name, its description, and its parameter schema**. An assumption that is not written there is something the model will not know and will not ask about. This post answers two questions. How does a model actually "use" a tool? And what should a tool look like so the model is less likely to misuse it?

## The simplest approach and its limits

The prototype's tools were built in two days. The approach was the obvious one: the company already had internal APIs for monitoring, deployments, logs, and runbooks, so wrap one API as one tool, and copy the first line of the API documentation as the description:

| Tool | Wraps | Parameters |
|---|---|---|
| `queryMetrics` | The monitoring system's query API | Query expression, start and end time, sampling interval |
| `listDeploys` | The deployment system's list API | Service name, start time |
| `searchLogs` | The log platform's search API | Query expression, start and end time |
| `getRunbook` | The wiki's page API | Service name |

In a demo with a deliberately staged fake incident, it did well. But when they replayed the last twenty real incidents one by one, the time zone was only the first problem:

- **One query eats a big chunk of context**: when the model asked for checkout's error rate over the last three hours and did not ask for aggregation, the monitoring API returned the default raw data, one point per pod every 15 seconds. 12 pods times 720 points is about 90,000 tokens in one response. The model had to find "when did it start rising" among more than 8,000 numbers, and twice it misread the start by more than ten minutes
- **The model has to learn the query syntax first**: the first parameter of `queryMetrics` is the monitoring system's own query language. When the model got a parenthesis or a label name wrong, the API returned a single line, `parse error at char 37`, and the model could only try another form and guess again
- **Logs come back untouched**: `searchLogs` returned five hundred lines at a time, mostly the same exception repeated, each with a stack trace of more than forty lines

There is nothing wrong with these APIs themselves; they were written for two other kinds of readers. A **program** can loop over tens of thousands of numbers and convert epochs exactly, and does not care how long the data is. A **person** looks at charts, reads the API documentation, and asks a colleague when unsure. The model is neither: every word it reads takes up context, and what it knows about a tool is only the few lines you wrote in the definition.

To fix the tools, you first have to see what actually happens in one tool call.

## Core mechanism: one round trip of a tool call

The examples below use Anthropic's Messages API. Other providers use different field names, but the steps of the round trip are the same.

**Step 1: send the tool definitions.** Your code attaches a list of tools to the request. Each tool has a name, a description, and a parameter schema written in JSON Schema. This is the complete definition of the prototype's `listDeploys`, and it is all the model knows about it:

```json
{
  "name": "listDeploys",
  "description": "List a service's deploy records",
  "input_schema": {
    "type": "object",
    "properties": {
      "service": { "type": "string", "description": "Service name" },
      "since": { "type": "string", "description": "Start time" }
    },
    "required": ["service", "since"]
  }
}
```

"Start time": two words, with no format and no time zone.

**Step 2: the model returns a call request.** When the model decides to use a tool, the response has `stop_reason` set to `tool_use`, and the content has one or more `tool_use` blocks saying which tool to call and with what parameters:

```json
{
  "stop_reason": "tool_use",
  "content": [
    {
      "type": "tool_use",
      "id": "toolu_01",
      "name": "listDeploys",
      "input": { "service": "checkout", "since": "2026-10-19T17:00:00" }
    }
  ]
}
```

**Step 3: your code executes.** The code finds the matching function by name and runs it with these parameters.

**Step 4: hand back the result.** The result is wrapped in a `tool_result`, matched to the earlier request by `tool_use_id`, and sent back together with the whole conversation so far. When execution fails, add `is_error: true` so the model knows this call did not succeed:

```json
{
  "role": "user",
  "content": [
    {
      "type": "tool_result",
      "tool_use_id": "toolu_01",
      "content": "[{\"version\":\"v2.40\",\"deployedAt\":\"2026-10-19T18:40:00\"}]"
    }
  ]
}
```

After reading the result, the model decides whether to keep calling tools or to give a final answer.

A few things can be read from this round trip, and every design decision later builds on them:

- **The model never executes code**: it only produces a piece of structured data saying "what I want to call and with what parameters", and what executes is always your code. So parameter validation, permission checks, and limits belong inside the tool. Part 0 said "what really blocks changes is tools and permissions", and this is why
- **The definition is the entire manual**: the model knows nothing beyond the name, the description, and the parameter schema. The description is a prompt written for the model to read, not a comment for colleagues
- **Results stay in the conversation**: the API keeps no state, so every turn resends the whole conversation. That 90,000-token error-rate result does not appear just once; it is there on every later turn. Even if prompt caching makes the resend cheaper, it still takes up context
- **Tool definitions take context too**: the tool list goes out with every request. The more tools there are, the more space they take, and the more options the model has to choose from
- **One response can ask for several calls**: the model can ask for several tools in the same response, and the results go back together in the same message. Part 2 on parallelization will use this again
- **A schema only controls format**: Anthropic's API lets you add `strict: true` to a tool definition, which guarantees that the parameters match the schema. But a schema can only say "a time with a time zone goes here". It cannot say "was this time converted wrongly" or "does this service exist". Semantic checks still have to be done inside the tool

## Variants and trade-offs: how fine-grained should a tool be

With this round trip understood, the platform team started to redesign the tools. The first argument was about granularity:

| Split | Example | What you get | What you pay |
|---|---|---|---|
| One-to-one API wrapper | `queryMetrics(query, from, to, interval)` | Fastest to build, can query anything | The model must know the query syntax; results are big and raw; one judgment takes several steps |
| One tool per task | `errorRateSeries(service, minutes)`, returning the baseline, the peak, and the time the rise began | One call gets what the judgment needs, hard to misuse | Little flexibility; a new question needs a new tool |
| General execution | `runSql(sql)`, run a shell command | Can do anything | The largest permission surface; the full table scan in week two of Part 0 came from this |

Anthropic puts it bluntly in "Writing effective tools for agents": more tools are not better, and a common mistake is to wrap existing API endpoints directly as tools. They suggest making a tool match "how a person would break the task down given the same resources". For example, do not build a `read_logs` that reads out a whole log; build a `search_logs` that returns only the relevant lines.

The platform team went back and asked themselves: when an on-call engineer opens a dashboard, what do they want to know? Not more than 8,000 numbers, but "what is it normally, what is it now, and since when". Those three things became the return value of the new tool `errorRateSeries`.

Beyond granularity, there are a few more trade-offs to make:

- **Make parameters hard to misuse**: there are two ways to fix the time zone problem. One is to require the parameter to carry a time zone and validate it in the tool. The other is to change the parameter to "how many minutes back", so the time zone problem does not exist at all, at the cost of not being able to query a specific past window. In "Building effective agents", Anthropic describes a similar experience: after the model changed directories it often used relative paths wrongly, so they changed the tool to always require absolute paths, and after that the model used it flawlessly. They call this approach poka-yoke, which means mistake-proofing. The platform team used both: the error rate is always "the last few minutes", and deploy records, which need a specific point in time, require a time zone
- **How detailed the return should be**: Anthropic suggests letting a tool accept a parameter that picks a concise or a detailed response; in their example the concise version used about a third of the tokens. The cost is that the concise version drops some IDs, and if the model needs those IDs for the next call, it has to query the detailed version again. The platform team's log tool by default gives only the first line of each exception type, and attaches the full stack trace and traceId only when asked
- **The return format**: JSON, Markdown, or XML? Anthropic's view is that there is no universal answer. The effect varies with the task and the model, so decide with your own evaluation (Part 5 [Evaluation and Observability](/en/post/agent/evaluation-observability/)). More important than the format is the content: times with time zones, numbers with units, IDs replaced with names people can read. Anthropic also observed that replacing meaningless UUIDs with semantic names noticeably reduces hallucination in retrieval tasks
- **The number of tools**: every additional tool adds a definition that is sent every time, and one more chance for the model to choose wrongly. Once there are many tools, you can group them with a common prefix, such as `metrics_` and `deploy_`. Anthropic mentions that whether to name with a prefix or a suffix had a noticeable effect on their evaluation results, so decide with your own evaluation (Part 4 [MCP](/en/post/agent/mcp/) will face a hundred or more tools)

## In Java: the redesigned tools

Spring AI hides the whole round trip inside `call()`. First, here is what it does for you:

- **Generates the tool definitions**: the name of a `@Tool` method is the tool name by default, `description` becomes the description, and the method parameters produce the JSON Schema. Every parameter is required by default; use `@ToolParam(required = false)` to make it optional. The Spring AI documentation warns specifically: when a parameter is marked required but the model has no way to know its value, the model will make one up
- **Converts the result**: the return value is converted to a JSON string by `DefaultToolCallResultConverter` using Jackson and handed to the model, so you can return a record directly
- **Passes data from the application side**: a tool method can take an extra `ToolContext` parameter. The data in it is put there by your code, is for the tool only, and is **not sent to the model**
- **Handles exceptions**: when a tool throws a `RuntimeException`, by default the exception message is returned to the model as the tool result, so it has a chance to correct itself; a checked exception is thrown straight out
- **Runs the loop**: `ToolCallingAdvisor` runs the "call the model, run the tools, hand back the results" cycle, and the next post writes it by hand

Below is the version after a month in production. The prototype's `queryMetrics` and `searchLogs` are gone, replaced by task-level tools. A few details that look redundant were added after pitfalls in production, and they are explained below:

```java
@Component
class IncidentTools {

    private static final ZoneId TAIPEI = ZoneId.of("Asia/Taipei");
    private static final int MAX_ERROR_GROUPS = 10;

    private final MetricsClient metrics;
    private final DeployHistory deploys;
    private final ErrorLogSearch logs;
    private final ServiceCatalog catalog;

    IncidentTools(MetricsClient metrics, DeployHistory deploys, ErrorLogSearch logs, ServiceCatalog catalog) {
        this.metrics = metrics;
        this.deploys = deploys;
        this.logs = logs;
        this.catalog = catalog;
    }

    @Tool(description = """
            Query a service's 5xx ratio over the last few minutes: one point per minute, plus the baseline, the peak, and the time the rise began.
            Use it to tell when the errors started and whether they spiked suddenly or crept up. All times are Taiwan time (+08:00).
            """)
    ErrorRateSeries errorRateSeries(
            @ToolParam(description = "Service name, the value of the service field in the alert, for example checkout") String service,
            @ToolParam(description = "How many minutes back to look, 1 to 180") int minutes,
            ToolContext toolContext) {
        requireKnown(service);
        Instant to = Instant.now();
        Instant from = to.minus(Duration.ofMinutes(Math.max(1, Math.min(minutes, 180))));
        List<MetricPoint> points = metrics.errorRatePerMinute(environment(toolContext), service, from, to);
        // The baseline, peak, and rise-time calculation is omitted; all times are converted to +08:00 with format()
        return ErrorRateSeries.of(service, format(from), format(to), points);
    }

    @Tool(description = """
            List a service's deploy records after the given time: version, previous version, and deploy time (Taiwan time).
            Use it when you suspect the errors are tied to a release; the start time is usually errorRateSeries's risingSince minus one hour.
            """)
    DeploySearch deploysSince(
            @ToolParam(description = "Service name, the value of the service field in the alert, for example checkout") String service,
            @ToolParam(description = "Start time, ISO-8601 with a time zone, for example 2026-11-29T02:00:00+08:00") String since,
            ToolContext toolContext) {
        requireKnown(service);
        Instant from = parseWithOffset(since);
        List<Deploy> found = deploys.since(environment(toolContext), service, from).stream()
                .map(d -> new Deploy(d.version(), d.previousVersion(), format(d.deployedAt())))
                .toList();
        return new DeploySearch(format(from), found);
    }

    @Tool(description = """
            Summarize a service's error logs over the last few minutes by exception type, sorted by count, at most 10 types, each with one sample.
            The sample is only the first line by default; when detailed is true, the full stack trace and traceId are attached, but they take much more context.
            """)
    ErrorLogSummary errorLogSummary(
            @ToolParam(description = "Service name, the value of the service field in the alert, for example checkout") String service,
            @ToolParam(description = "How many minutes back to look, 1 to 60") int minutes,
            @ToolParam(description = "Whether to attach the full stack trace and traceId", required = false) Boolean detailed,
            ToolContext toolContext) {
        requireKnown(service);
        Instant from = Instant.now().minus(Duration.ofMinutes(Math.max(1, Math.min(minutes, 60))));
        List<ErrorGroup> groups = logs.groupByException(
                environment(toolContext), service, from, Boolean.TRUE.equals(detailed));
        int omitted = Math.max(0, groups.size() - MAX_ERROR_GROUPS);
        String note = omitted == 0 ? null
                : omitted + " rarer exception types are not listed; judge from the exceptions above first, and shorten minutes and query again if needed";
        return new ErrorLogSummary(format(from), groups.stream().limit(MAX_ERROR_GROUPS).toList(), note);
    }

    // connectionPoolUsage and runbook are written the same way, omitted

    private void requireKnown(String service) {
        if (!catalog.exists(service)) {
            throw new IllegalArgumentException(
                    "Service " + service + " not found. Use the value of the service field in the alert, for example checkout");
        }
    }

    private static Instant parseWithOffset(String value) {
        try {
            return OffsetDateTime.parse(value).toInstant();
        } catch (DateTimeParseException e) {
            throw new IllegalArgumentException(
                    "since must be an ISO-8601 time with a time zone, for example 2026-11-29T02:00:00+08:00; received " + value);
        }
    }

    private static String environment(ToolContext toolContext) {
        return (String) toolContext.getContext().get("environment");
    }

    private static String format(Instant instant) {
        return instant.atZone(TAIPEI).toOffsetDateTime().truncatedTo(ChronoUnit.SECONDS).toString();
    }
}
```

The records returned to the model hold only the fields the judgment needs, and times are always strings with a time zone:

```java
record ErrorRateSeries(String service, String from, String to,
                       double baselinePercent, double peakPercent,
                       String risingSince, List<Point> perMinute) {}

record Point(String at, double percent) {}

record DeploySearch(String searchedFrom, List<Deploy> deploys) {}

record Deploy(String version, String previousVersion, String deployedAt) {}

record ErrorLogSummary(String searchedFrom, List<ErrorGroup> groups, String note) {}
```

The call site gains one line, `toolContext`; the environment is decided by the alert and never goes through the model:

```java
String advice = chatClient.prompt()
        .system("""
                You are an on-call assistant. Use the tools to gather evidence, find the most likely cause, and propose a remediation.
                You cannot make any changes; you can only make recommendations.
                """)
        .user(alert.summary())
        .tools(incidentTools)
        .toolContext(Map.of("environment", alert.environment()))
        .call()
        .content();
```

Compared with the prototype, every change maps to a problem:

- **Give conclusions, not raw data**: `errorRateSeries` returns at most 180 points plus three summary fields, so the response that used to be 90,000 tokens is now about 2,000. The model no longer has to find the start among more than 8,000 numbers
- **Do not let the model convert times**: every time is turned into a `+08:00` string by `format()`, and it is a string the tool converted itself, not left to Jackson's date settings
- **Report what was actually queried**: `searchedFrom`, `from`, and `to` state the range the tool really queried. If the prototype's `listDeploys` had reported "query range starts at 2026-10-19T17:00", the model would have had a chance to notice that this is the previous day
- **Say so when truncating**: `errorLogSummary` lists at most 10 exception types, and beyond that the `note` says how many are left and how to narrow the range, instead of silently cutting them
- **Write "when to use" in the description**: the description of `deploysSince` says when to use it and names its relation to `errorRateSeries`. "Building effective agents" suggests that a good tool definition usually includes usage examples, edge cases, input format requirements, and the boundaries with other tools
- **Remove the query syntax**: the model no longer writes the monitoring system's query language. The cost is that for a metric with no matching tool, the assistant cannot look it up and can only report "this data is missing". The platform team accepted that cost: better to have it say it does not know than to let it query at random

## Pitfalls and gotchas

The redesigned tools went into production in the same month as Part 0. Part 0 covered the problems with the loop, permissions, and evaluation; the redundant-looking details in the code above came from pitfalls at the tool layer.

### An error message left the model going in circles

At first, `deploysSince` called `OffsetDateTime.parse(since)` directly. One early morning the model sent `2026-11-03 02:00`: a space in the middle and no time zone. `parse` threw a `DateTimeParseException`, and Spring AI, as configured by default, returned the exception message to the model:

```text
Text '2026-11-03 02:00' could not be parsed at index 10
```

The model could not tell what was wrong. It tried `2026/11/03 02:00`, then epoch seconds, failed all three times, and finally wrote "unable to get deploy records" and drew a conclusion without any deploy data.

The fix is `parseWithOffset` in the code: replace the exception with one sentence the model can follow, with a correct example attached. After this change, when the model sent a wrong format, its next call was almost always right. Anthropic's advice is the same: an error response should state a specific, actionable way to fix the problem, instead of throwing an opaque error code or a traceback. `requireKnown` follows the same idea: rather than just returning "not found", tell the model where to get the right value.

### Querying the wrong environment

At first, every tool also had an `environment` parameter, with the description "Environment name, prod or staging". One evening an alert fired in production, and the log happened to contain a line `fallback to staging config`. The model filled `environment` with `staging`, found the error rate perfectly normal, and wrote "error rate is normal, the alert may be a false alarm". The on-call engineer almost went back to sleep.

Looking back, this is exactly the case the Spring AI documentation warns about: the parameter is required, the model has no reliable way to know its value, so it has to find one and fill it in. And which environment to query is decided at the moment the alert comes in, so it never needed the model's judgment. The fix is to remove `environment` from the parameters and have the code put it in `ToolContext`.

The rule: **parameters hold only what needs the model's judgment**. Values the program already knows, such as environment, tenant, and user identity, should not be left for the model to fill. This is also a security protection: a parameter the model cannot fill cannot be manipulated by injected text.

### Growing to the fourteenth tool

A month after launch, other teams began contributing tools: the SRE team's `serviceHealth`, CDN traffic, feature flag status, Kubernetes pod status, and so on. The tool list grew from five to fourteen.

The problem was `serviceHealth`. It returns healthy, degraded, or down based on the SRE team's own thresholds. Once, the 5xx rate rose to 3%, which had not reached the SRE team's definition of degraded. The model called `serviceHealth` first, saw healthy, and did not go on to look at the error rate details. Two tools did similar things and gave different conclusions, so the model could only pick one to believe.

Anthropic's article also mentions that too many tools, or tools with overlapping functions, can lead an agent away from efficient approaches. The platform team's response:

- **Keep only one of the overlapping tools**: `serviceHealth` was removed from the assistant's tool list, and the SRE team keeps using it on the dashboard as before
- **Spell out the division of labor in the descriptions**: every tool says "when to use it", and similar tools name each other in their descriptions
- **Review the call logs regularly**: remove tools that are never called, and rewrite the descriptions of those that are often chosen wrongly

### Security: an error message carried out internal information

During one read replica failure, the HTTP client underneath `connectionPoolUsage` threw an exception whose message included the monitoring API's error response: internal host names, the query, and a stack trace. The default exception handling handed the whole thing to the model, and the model wrote the host names into its summary, which was posted to an on-call channel that had members from an outside vendor.

No password leaked, but the internal architecture went out with it. And before it appeared in the summary, that message had already been sent to the model provider.

The fix is to replace the default `ToolExecutionExceptionProcessor` and let through only messages you wrote for the model:

```java
@Bean
ToolExecutionExceptionProcessor toolExecutionExceptionProcessor() {
    return exception -> {
        Throwable cause = exception.getCause();
        if (cause instanceof Error error) {
            throw error;
        }
        if (cause instanceof IllegalArgumentException invalid) {
            return invalid.getMessage(); // the messages requireKnown and parseWithOffset wrote for the model
        }
        log.warn("tool execution failed", exception);
        return "This tool is temporarily unavailable. Use another tool, or note in the conclusion that this data is missing.";
    };
}
```

After this, the platform team took the same attitude toward tool inputs and outputs:

- **Exception messages are sent to the model as is**: that means they go to the model provider, and may also show up in the output. Return only the messages you wrote for the model, and keep the other details in your own logs. OWASP lists this kind of risk as LLM02:2025 Sensitive Information Disclosure
- **Parameters from the model are untrusted input**: the model's output can be influenced by injected content, and the log line in Part 0 is an example. Validate parameters like user input: check service names against an allowlist, put bounds on numbers, and never concatenate them into SQL or a query language. OWASP LLM05:2025 Improper Output Handling recommends treating the model like any other user, with zero trust, and always using parameterized queries for database operations. The prototype's `queryMetrics` let the model write the query syntax itself, and removing it also closed this risk
- **Do not hand out write tools yet**: the assistant still has no tool that changes production. When one is really needed, a human has to approve it, which Part 5 [Human-in-the-Loop](/en/post/agent/human-in-the-loop/) covers

## When to use it, and when not to

After a month, the platform team boiled tool design down to a few rules:

- **First ask whether it should be a tool at all**: data that is needed every time (for example, the error rate, which must be checked whenever an alert comes in) can be fetched by the program and put into the prompt; make it a tool only when "whether to query, and what to query" depends on intermediate results
- **One tool per task**: a tool maps to one action of an on-call engineer; do not wrap APIs one to one
- **Parameters hold only what needs the model's judgment**: environment, tenant, and identity go through `ToolContext`; for parameters that are easy to fill wrongly, change the design so they cannot be filled wrongly, for example a relative time or an enum
- **Return conclusions, not raw data**: summaries first, times with time zones, numbers with units, and report the range actually queried; when truncating, say how much is left and how to narrow it
- **Write error messages for the model**: say what is wrong and what a correct one looks like; keep internal details in your own logs
- **When to re-evaluate**:
  - The model always calls several tools in a row to assemble one answer: consider merging them into one
  - A tool is never called, or often misused: rewrite its description, or remove it
  - The tool list has grown to a dozen or more and tools start to overlap: tidy up, group them, or consider splitting into several agents (Part 4 [Multi-Agent Collaboration](/en/post/agent/multi-agent/))

The tools are in good shape, but how the loop inside `call()` runs and when it stops is still a black box to the platform team. The loop in week one of Part 0, which ran more than twenty times and still would not stop, is something the next post, [The Agent Loop and ReAct](/en/post/agent/agent-loop/), writes by hand.

## References

> The Spring AI documentation links point to the latest version and to the GitHub main branch, which may change later; this post is based on version 2.1.

- Anthropic, "Writing effective tools for agents — with agents", 2025-09-11: <https://www.anthropic.com/engineering/writing-tools-for-agents> (do not wrap APIs one to one, overlapping tools, namespacing, concise and detailed responses, truncation and error messages, how to write descriptions)
- Anthropic, "Building effective agents", 2024-12-19: <https://www.anthropic.com/engineering/building-effective-agents> (Appendix 2 Prompt engineering your tools: what a tool definition contains, the poka-yoke and absolute path example)
- Claude API Docs — Tool use: <https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview> (`tool_use`, `tool_result`, `is_error`, parallel calls, `strict: true`)
- Spring AI Reference — Tool Calling: <https://docs.spring.io/spring-ai/reference/api/tools.html> (`@Tool`, `@ToolParam`, JSON Schema and required parameters, `ToolContext`, result conversion, exception handling)
- OWASP, LLM02:2025 Sensitive Information Disclosure: <https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/>
- OWASP, LLM05:2025 Improper Output Handling: <https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/>
- Further reading: Antonio Gulli and Mauro Sauco, *Agentic Design Patterns*, Chapter 5 "Tool Use", Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
