---
title: "The Agent Loop and ReAct: How the Loop Runs, When It Stops, and How to Wrap Up"
description: "Agent series Part 1-2: starting from an alert that four minutes of queries could not resolve, this post covers the agent loop and ReAct (thought, action, observation), stop conditions (steps, time, tokens, repetition), and how to wrap up when the loop stops."
sourceHash: "ecf4d20a0a81"
---

> **Agent series** Part 1-2 | Previous: [Tool Use](/en/post/agent/tool-use/) | Next: [Context and Memory](/en/post/agent/context-memory/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-1 Tool Use](/en/post/agent/tool-use/). The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

The pitfalls section of Part 0 mentioned a loop that would not stop during the assistant's first week in production. Back then the platform team lowered the cap on tool calls and called it done; this post goes back and works out what actually happened.

At 1:40 a.m. that night, the alert came from the settlement service:

```diagram
title: Four minutes, 20-plus queries, and the answer was "cannot tell"
actors: H On-call eng | S Assistant app | M Model
S -> M: Alert and tool list
  At 1:40 a.m., the 5xx rate of the settlement service climbs to 4%. The service runs a batch job every 15 minutes, so its error rate jumps periodically anyway.
pause H: Waiting for the summary
  The on-call engineer is already awake, with the alert open on a phone, waiting for the assistant's summary.
M --> S: Check 30-min errors
  The model first queries the error rate of the last 30 minutes, trying to find when the errors started to rise.
S -> M: Sawtooth, no start
  The 30 minutes contain two spikes that line up exactly with the batch schedule, so there is no clear starting point.
M --> S: Try 60 minutes
  The model decides the data is too short and widens the range to 60 minutes.
S -> M: Still a sawtooth
  There are two more spikes, with exactly the same shape.
note M: Then 120, 180 min, and deploys [danger]
  Next it widens the range to 120 and 180 minutes, with deploy history queries in between, and gets the same sawtooth every time. The framework's caps are 40 calls per tool and 150 in total, so it is nowhere near triggering them.
M --> S: Cannot tell [danger]
  After four minutes and 20-plus tool calls, the model's conclusion is "cannot tell".
S -> H: Unclear, after 4 min [danger]
  By the time the summary arrives, the on-call engineer has already been looking at the dashboard on their own for three minutes.
```

When the platform team went through the call log afterward, all they could see was a list of tool names and arguments: `errorRateSeries(30)`, `errorRateSeries(60)`, `deploysSince(...)`, `errorRateSeries(120)`, and so on. They could not tell why the model queried that way. They also could not say where the four minutes went: was the model slow, were the tools slow, or were there simply too many rounds?

The fix in Part 0 was to lower the cap on tool calls and let the model wrap up when it was exceeded. That stopped the runaway behavior, but it did not answer some more basic questions. What exactly happens, round by round, inside `call()`? When should the loop stop? When it stops, what does the on-call engineer get? To answer these, you have to take the loop out of the framework and look at it.

## The simplest approach and its limits

The simplest approach is what they were already using: `call()` on `ChatClient` with tools, the framework runs the loop, and the only stop condition is the cap on tool calls. That was enough for most incidents, but the next two weeks brought a few more problems:

- **A count does not bound time**: one night the log platform slowed down and each `errorLogSummary` call took 40 seconds. The model made only five calls, well within the cap, yet the summary arrived four minutes later. What the on-call engineer cares about is how many minutes until the summary, not how many calls were made
- **Working around the cap**: after `errorRateSeries` hit its per-tool cap of 3 calls, the model switched to `connectionPoolUsage` and `deploysSince` and kept querying until it hit the total cap of 12. Every per-tool cap held, and the loop still used all 12 calls
- **No control over how it stops**: when the cap is hit, the framework returns an error result to the model, and how to wrap up is then up to the model. Sometimes the answer is thorough; sometimes it is a single line, "query limit reached, cannot tell"
- **No visible reasons**: the call log shows what was done but not why. To this day nobody can say clearly what went wrong on the settlement night

These problems have one root cause: when to stop and how to wrap up are part of the loop, but the loop is not in their hands.

## Core mechanism: the loop, ReAct, and stop conditions

### The loop itself

Take the framework apart, and `call()` does only this:

```text
history = [system prompt, alert]
repeat:
    response = callModel(history, toolList)
    if the response has no tool calls: return the response text, done
    run each tool the response asked for
    history += [response, the result of each tool]
```

It is a plain while loop. [The previous post](/en/post/agent/tool-use/) looked at one round trip; an agent just repeats that round trip until the model stops asking for tools. The hard part is not the loop. It is two other things: on what basis the model decides the next step in each round, and when and how the loop should end.

### ReAct: give a reason before every step

The platform team started with the smallest possible change: the system prompt asks the model to "state in one sentence what you want to confirm before every tool call", and that sentence goes into the log.

Replaying the settlement incident, the reasons in the log looked like this: "no clear starting point, widen the time range and look again", the same meaning four times in a row, with "may be related to a deploy, check deploy history" in between. Not once did it consider that these spikes might be normal. And the first paragraph of the settlement runbook says: "The batch job every 15 minutes causes 5xx spikes; below 5% is normal." The model kept assuming the problem was "I can't find the starting point", so it never opened the runbook.

The fix uses the rule from [the previous post](/en/post/agent/tool-use/): data that is needed every time is fetched by code up front and put into the prompt. The runbook is now sent in the first round together with the alert. Replaying again, the model reached its conclusion in two rounds: "spike times match the batch job, and the 4% peak is below the runbook's 5% threshold; recommend observing".

This pattern of "write a reason, take an action, read the result, write the next reason" has a name: **ReAct** (Reasoning + Acting). It comes from a 2022 paper by Yao et al. At the time there was no native tool calling, so the approach was to teach the model with few-shot examples to output text like this:

```text
Thought: I need to know what X is first
Action: search[X]
Observation: (the program runs the search and pastes the result back)
Thought: X is ... next I need to look up Y
Action: lookup[Y]
...
Action: finish[answer]
```

The program parses the `Action` line to run it, then feeds the result back as an `Observation`. The paper experimented with PaLM-540B, and several results are still useful today:

- **Reasoning can guide action**: on ALFWorld and WebShop, two decision-making tasks that need many steps, ReAct with only one or two examples beat imitation learning and reinforcement learning methods trained on task data by 34 and 10 percentage points in success rate, respectively
- **The frequency of thinking can vary**: for knowledge-intensive tasks such as question answering and fact checking, think before every step; for decision-making tasks with many actions, let the model decide when it needs to think
- **Grounding in external data means fewer hallucinations**: in the HotpotQA error analysis on sampled cases, 56% of the failures of CoT, which reasons without acting, were hallucinations; none of ReAct's failures were
- **But ReAct has its own way of failing**: 47% of its failures were reasoning errors, and one common pattern is **repeatedly generating earlier thoughts and actions and failing to escape the loop**; another 23% were searches that returned nothing useful, and once the model is led astray it rarely recovers

The last two points almost describe the settlement night: the tool returned a sawtooth with no visible starting point (no useful information), so the model repeated the same query again and again (could not escape the loop). One of the combined methods the paper finally proposes is to have ReAct fall back to another method (CoT with multiple samples and voting, CoT-SC) when it cannot answer within a fixed number of steps (7 for HotpotQA). In other words, **stop conditions and a fallback have been part of ReAct since the day it was proposed**.

### What ReAct looks like today

The 2022 version of ReAct relied on parsing text, and today it is mostly replaced by native tool calling: `Action` becomes a structured tool call, `Observation` becomes a tool result, and there is no string parsing. `Thought` takes two forms. One is what the platform team did: ask the model to write a one-sentence reason before a tool call. The other is the model's built-in reasoning, such as interleaved thinking in the Anthropic documentation, which lets the model think between tool calls within the same turn and decide the next step after reading each tool result.

The skeleton of the loop has not changed. What changed is that the program no longer needs to teach the model "how to call"; it only needs to decide "how long to keep calling".

### Stop conditions and wrapping up

When Anthropic describes agents in "Building effective agents", it makes two points: at each step the agent must get ground truth from the environment (such as tool results) to assess progress, and stop conditions (such as a maximum number of iterations) maintain control. The platform team organized the stop conditions into this table:

| Condition | What it protects | Note |
|---|---|---|
| The model stops requesting tools | The normal exit | The only case that needs no wrap-up |
| Step cap | Infinite loops | The simplest, but not directly related to time or cost |
| Time limit | The on-call engineer can't wait | Reserve time for the wrap-up; each tool call also needs its own timeout |
| Token budget | Cost | Every round resends the whole history, so cumulative tokens grow faster and faster with the number of rounds |
| Repetition detection | ReAct's failure to escape the loop | You must define what counts as "repeated"; see the pitfalls below |
| External cancellation | Work that is no longer needed | For example, the alert resolved itself |

The part of the table that is easiest to overlook is not in the first row: **what to do after stopping**. Throwing an exception leaves the on-call engineer with nothing; letting the loop end silently may leave them with a single line, "cannot tell". The platform team's approach is to call the model one more time, tell it why the loop stopped and not to call any more tools, and ask it to write a conclusion from the evidence it has, marking what has not been verified:

```mermaid
flowchart TD
    A[Alert and runbook] --> M{Call model}
    M -->|No tool calls| D[Send conclusion]
    M -->|Requests tools| T[Run tools, add results to history]
    T --> C{Steps, time, tokens, repetition, cancellation}
    C -->|Still within budget| M
    C -->|Any condition met| W[Wrap up: state the stop reason, ask the model to write a conclusion from current evidence]
    W --> D
```

Wrapping up turns "stopped" from a failure into a useful result: the on-call engineer gets "what is confirmed, what is possible, what has not been checked", not an exception.

## Variants and trade-offs

### Who runs the loop

| Approach | What you get | What you pay |
|---|---|---|
| The framework's built-in loop (the `ToolCallingAdvisor` that `ChatClient` attaches automatically) | A few lines of code to use it; the framework handles observability and the advisor chain | The only stop condition is the framework's cap on tool calls |
| Extend `ToolCallingAdvisor` and override the hooks before and after each round | Keeps the framework's chain and lets you insert your own logic in every round; the Spring AI documentation lists budget control and approval gates as uses of this style | You have to learn the advisor lifecycle |
| Write the loop yourself (`ChatModel` plus `ToolCallingManager`) | You see every round and can stop it, and the logic is plain to read | The documentation warns that turning off `ToolCallingAdvisor` and running the loop yourself loses the observability and advisor composition it provides, which you must add back |

The platform team chose the third. Not because it is the best, but because they needed to write it by hand once to learn what the framework had been doing for them. Once the stop conditions settle, moving them into an advisor hook is not too late.

### Whether to write out the reasons

- **Ask the model to write out its reasons**: the trajectory becomes readable, and debugging and auditing depend on it; this is how the settlement problem was found. The cost is some extra tokens and latency at each step
- **Rely on the model's built-in reasoning**: you don't design a format, but how much you can see depends on the provider and model version; some return only a summary and some return nothing by default. If observability depends on it, re-check whenever you change models
- **Think at every step, or only sometimes**: following the ReAct paper's experience, verification-style tasks suit thinking at every step; tasks with many actions where each step is simple can let the model decide

### Which stop conditions to use

A step cap is the simplest, but it has no direct relation to "how long the on-call engineer waited" or "how much it cost"; time and token budgets are what users actually care about, at the cost of more metering. Repetition detection can catch ReAct's failure to escape the loop, but it misjudges legitimate repetition, such as checking the error rate once a minute after a rollback. There are also coarse and fine definitions of repetition: matching only the call's name and arguments is the simplest; matching the result as well is more precise, since the same arguments with a changed result mean new information and should not count as repetition, at the cost of the loop keeping the last result of each call. Both have blind spots, though: on the settlement night every query used a different number of minutes, so exact matching could not catch it, and what really stopped it were the step and time limits. In practice, the platform team's combination is: the step cap as the last safety net, time as the main budget, tokens to prevent runaway cost, and repetition detection to catch "the same call for the third time".

## In Java: writing the loop yourself

Since Spring AI 2.0, `ChatModel.call()` no longer executes tools itself: when the response contains tool calls, it hands them back to the caller as they are, and the caller decides whether to execute them and whether to call the model again. Writing your own loop starts from there. The components involved are:

- **`ToolCallingManager`**: executes the tools the model asked for and returns the conversation history with the tool calls and results added. Spring Boot configures one automatically
- **`response.hasToolCalls()`**: whether the model asked for tools in this round
- **`getOutput().getToolCalls()`**: the name and arguments of each requested tool, which you can inspect before executing
- **`getMetadata().getUsage()`**: how many tokens this round used

First, write the budget as configuration:

```java
record LoopBudget(int maxSteps, Duration timeLimit, Duration wrapUpReserve, int maxTokens) {}

record Investigation(String conclusion, String stopReason, int steps, int tokens) {}
```

The loop itself:

```java
@Service
class IncidentInvestigator {

    private static final Logger log = LoggerFactory.getLogger(IncidentInvestigator.class);

    private static final String SYSTEM = """
            You are an on-call assistant. Use tools to gather evidence, find the most likely cause, and propose a remediation.
            Before each tool call, state in one sentence what you want to confirm.
            If the data does not support a conclusion, say so and list the possibilities you have ruled out; do not keep widening the query range.
            You cannot make any changes; you can only make recommendations.
            """;

    private final ChatModel chatModel;
    private final ToolCallingManager toolCallingManager;
    private final ToolCallback[] tools;
    private final RunbookRepository runbooks;
    private final LoopBudget budget;

    IncidentInvestigator(ChatModel chatModel, ToolCallingManager toolCallingManager,
                         IncidentTools incidentTools, RunbookRepository runbooks, LoopBudget budget) {
        this.chatModel = chatModel;
        this.toolCallingManager = toolCallingManager;
        this.tools = ToolCallbacks.from(incidentTools);
        this.runbooks = runbooks;
        this.budget = budget;
    }

    Investigation investigate(Alert alert, BooleanSupplier resolved) {
        ChatOptions options = ToolCallingChatOptions.builder()
                .toolCallbacks(tools)
                .toolContext(Map.of("environment", alert.environment()))
                .build();
        // The runbook is needed every time, so the code puts it in up front instead of waiting for the model to think of it
        String firstMessage = alert.summary() + "\n\nRunbook for this service:\n" + runbooks.findByService(alert.service());
        Prompt prompt = new Prompt(List.of(new SystemMessage(SYSTEM), new UserMessage(firstMessage)), options);

        Instant stopAt = Instant.now().plus(budget.timeLimit()).minus(budget.wrapUpReserve());
        Map<String, Integer> callCounts = new HashMap<>();
        int tokens = 0;

        for (int step = 1; ; step++) {
            ChatResponse response = chatModel.call(prompt);
            tokens += totalTokens(response);
            AssistantMessage output = response.getResult().getOutput();
            List<String> calls = output.getToolCalls().stream().map(c -> c.name() + c.arguments()).toList();
            log.info("incident={} step={} thought={} calls={} tokens={}", alert.id(), step, output.getText(), calls, tokens);

            if (!response.hasToolCalls()) {
                return new Investigation(output.getText(), null, step, tokens);
            }

            // Only an identical name and argument string counts as the same call
            boolean looping = false;
            for (String call : calls) {
                looping |= callCounts.merge(call, 1, Integer::sum) >= 3;
            }

            ToolExecutionResult result = toolCallingManager.executeToolCalls(prompt, response);
            prompt = new Prompt(result.conversationHistory(), options);

            String stopReason = resolved.getAsBoolean() ? "the alert has resolved"
                    : looping ? "the same query has run three times"
                    : step >= budget.maxSteps() ? "already ran " + step + " rounds"
                    : Instant.now().isAfter(stopAt) ? "time is almost up"
                    : tokens >= budget.maxTokens() ? "the token budget is used up"
                    : null;
            if (stopReason != null) {
                return wrapUp(prompt, options, stopReason, step, tokens);
            }
        }
    }

    private Investigation wrapUp(Prompt prompt, ChatOptions options, String reason, int steps, int tokens) {
        List<Message> messages = new ArrayList<>(prompt.getInstructions());
        messages.add(new UserMessage("""
                Stop the investigation: %s. Do not call any more tools.
                Write a conclusion from the data you have so far, in three sections: "Confirmed", "Possible", and "Not yet verified".
                """.formatted(reason)));
        ChatResponse response = chatModel.call(new Prompt(messages, options));
        String text = response.getResult().getOutput().getText();
        if (response.hasToolCalls() || text == null || text.isBlank()) {
            text = "The assistant did not write a conclusion within budget; see the call log. Stop reason: " + reason;
        }
        return new Investigation(text, reason, steps, tokens + totalTokens(response));
    }

    private static int totalTokens(ChatResponse response) {
        Integer total = response.getMetadata().getUsage().getTotalTokens();
        return total == null ? 0 : total;
    }
}
```

A few design choices:

- **Stop conditions are checked after the tools run**: at that point every tool call in the history has a matching result and the conversation is in a complete state, so the wrap-up can simply continue from there, with no need to handle calls that "the model requested but we did not execute"
- **The wrap-up does not touch the tool definitions**: it reuses the same `options`, so the request has the same shape as every earlier round, and only the text asks the model not to call tools; if it calls one anyway, we fall back to a fixed message so the on-call engineer never gets nothing
- **Time reserves room for the wrap-up**: `stopAt` is the time limit minus the time reserved for wrapping up; a single model call or tool call is bounded by its own HTTP client timeout, and the loop checks only between rounds
- **Tokens are cumulative across rounds**: the prompt tokens of each round include the whole history, so the sum is the actual cost of the investigation
- **Every round logs its reason**: `output.getText()` is the sentence the model wrote before the tool call. Depending on the model and provider, this text may be empty, for example when the reason sits in a reasoning block that is not returned; when you change models, re-check that it is still visible in the log

## Pitfalls and gotchas

After taking control of the loop, nothing like the settlement incident happened again. The new problems came from the stop conditions themselves.

### Repetition detection stopped the post-rollback watch

The first version of repetition detection was simple: stop when the same tool with the same arguments appears a second time. Three days after launch, after a rollback was approved, the assistant kept watching the error rate as designed, calling `errorRateSeries(10)` once a minute. The second call was judged a repetition, the loop wrapped up, and the watch ended early. That rollback had not fully fixed the problem; the error rate rose again five minutes later, and the on-call engineer was the one who noticed.

They made two fixes. First, thinking it over, checking the error rate once a minute after a rollback and notifying only on an anomaly does not need a model to decide the next step at all. The watch became a fixed piece of code that wakes the agent again only when the error rate rises. This is the same conclusion as at the end of Part 0's month: the parts with a fixed path go back to a workflow. Second, the threshold went from the second occurrence to the third: the pattern the ReAct paper describes, repeatedly generating the same action, does not stop at one repeat, while an occasional re-check to confirm is reasonable behavior.

### Wrapping up takes time too

The time limit in the first version was 90 seconds, with no room reserved for wrapping up. One investigation stopped at second 88, and the wrap-up call that followed had to carry the whole history and took 25 seconds, so the summary arrived at second 113. In another case, the monitoring API under `connectionPoolUsage` stopped responding and a single call hung for 70 seconds; the loop checks time only between rounds, so it had no chance to react.

The fix is the two things now in the code: `stopAt` reserves 20 seconds for the wrap-up, and the HTTP client under every tool has its own timeout. The lesson: a time limit is a promise to the user, and every step in the loop that takes time must be counted, including the act of stopping itself.

### Security: an alert storm

One afternoon, an upstream authentication service failed, and sixty alerts poured in within five minutes. Each alert started an investigation, so sixty loops ran at once. In ten minutes they used more tokens than a normal week; the model provider started returning rate-limit errors, and the investigation of the one alert that really mattered was slowed down with the rest.

In the postmortem, someone pointed out that this is not only a cost problem: anyone who can make the service emit a flood of 5xx, for example by sending large numbers of malformed requests to a public API, can run up the platform team's model bill. OWASP lists this class of risk as LLM10:2025 Unbounded Consumption, where one variant is Denial of Wallet against pay-per-use billing, and the recommended defenses include rate limits and quotas, timeouts, and throttling. The platform team's response:

- **One investigation per incident**: alerts for the same service within the same time window merge into one incident, and only one loop starts
- **A global concurrency cap and a daily token quota**: past them, no more agents start, and the summary from Part 0's fixed flow is sent instead
- **The per-investigation budget is the last line of defense**: each loop's token budget stops a single investigation from running away; overall usage depends on the two measures above

### Later rounds are slower

While going through a month of logs, the platform team noticed something: within one investigation, the later the round, the slower the model's response. The prompt sent in round 8 had six times the tokens of round 1: every round resends all the earlier tool results, and the longer the history, the more the model has to read. A token budget can hold down cost, but it cannot stop this trend.

Dealing with it means deciding which history is worth keeping and which can be summarized or dropped, and what should be remembered across multiple investigations. That is the subject of the next post, [Context and Memory](/en/post/agent/context-memory/).

## When to use it, and when not to

The platform team's conclusions about the loop:

- **Use the framework's built-in loop** when there are few tools, all read-only, the cap on tool calls is enough, and you don't need to step in between rounds
- **Control the loop yourself** (override the hooks or write it yourself) when you need a time or token budget, a record of every round, wrap-up, cancellation, or human approval before certain tools run (Part 5, [Human-in-the-Loop](/en/post/agent/human-in-the-loop/))
- **Ask the model to write out its reasons** during development, debugging, and when you need auditing; when cost is a concern and the model already has built-in reasoning, you can keep them only in the log, or drop them
- **Stop conditions should at least include**: a step cap as insurance, a time limit as the promise, and a wrap-up after stopping
- **When to reassess**:
  - The loop often hits the cap: suspect the tools and the prompt first, not a cap that is too low. The settlement problem was that the runbook never reached the context, not the number of steps
  - The wrap-up conclusions are about as good as those from a normal finish: the cap can be tightened further, saving time and cost
  - The trajectory always takes the same few steps: turn that part into a workflow
  - Tokens per round grow sharply: start managing context (the next post)

## References

> The Spring AI documentation links point to the latest version and to the GitHub main branch, which may change later; this post is based on version 2.1.

- Shunyu Yao et al., "ReAct: Synergizing Reasoning and Acting in Language Models", ICLR 2023, arXiv:2210.03629: <https://arxiv.org/abs/2210.03629> (the Thought/Action/Observation format, success rates on ALFWorld and WebShop, the frequency of thinking, the HotpotQA error analysis, falling back to CoT-SC when no answer is found within the step limit)
- Anthropic, "Building effective agents", 2024-12-19: <https://www.anthropic.com/engineering/building-effective-agents> (ground truth from the environment at each step, maintaining control with stop conditions such as a maximum number of iterations)
- Claude API Docs, Extended thinking: <https://platform.claude.com/docs/en/build-with-claude/extended-thinking> (interleaved thinking: thinking between tool calls)
- Spring AI Reference, ChatModel Tool Calling: <https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html> (since 2.0 `ChatModel` does not execute tools; manual loop with `ToolCallingManager`)
- Spring AI Reference, Tool Calling: <https://docs.spring.io/spring-ai/reference/api/tools.html> (`ToolCallingAdvisor` and hooks, trade-offs of running the loop yourself)
- Spring AI Reference, Usage: <https://docs.spring.io/spring-ai/reference/api/usage-handling.html> (`getMetadata().getUsage()`)
- OWASP, LLM10:2025 Unbounded Consumption: <https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/>
- Further reading: Antonio Gulli and Mauro Sauco, "Agentic Design Patterns", Chapter 17 "Reasoning Techniques", the ReAct section; Traditional Chinese edition (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
