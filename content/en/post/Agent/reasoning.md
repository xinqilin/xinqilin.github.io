---
title: "Reasoning Techniques: How Long the Model Thinks, How It Thinks, and What It Should Not Think Through"
description: "Agent series Part 3-3: starting from a scale-out recommendation that never checked the database connection count, this post covers chain-of-thought, adaptive thinking and effort, handing calculations to code, and working through each option in turn."
sourceHash: "a242f67144a4"
---

> **Agent series** Part 3-3 | Previous: [Goals, Priorities, and Long Tasks](/en/post/agent/goals-long-tasks/) | Next: [Learning and Exploration](/en/post/agent/learning-exploration/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 2-2 Routing](/en/post/agent/routing/), [Part 3-2 Goals, Priorities, and Long Tasks](/en/post/agent/goals-long-tasks/). The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/goals-long-tasks/), the platform team found that the assistant is shallow on questions that need a trade-off: it lists the options, writes one line of pros and cons for each, and gives a conclusion. This incident is a typical case:

```diagram
title: "Scale out is fastest", but nobody checked connections
actors: H On-call eng | A Assistant | T Platform tools
H -> A: Which one next?
  02:10 The order service's checkout failure rate is 25%, and rate limiting is already on. The on-call engineer asks: tighten the rate limit further, scale out, or roll back. Which one next?
A --> H: Scale out, fastest [danger]
  The answer arrives within three seconds: one line of pros and cons for each of the three options, concluding that scaling out is the fastest and lowest risk.
H -> T: Check DB connection limit
T --> H: max_connections 500
note H: 12 pods x 30 = 360
  There are 12 pods right now, each with a pool of 30, plus 100 connections from other services, so 460 connections are already in use.
note H: 18 pods exceeds 500 [danger]
  Scaling out would push the connection count past the database limit. New pods could not get connections, and the extra connections would slow the database down.
```

The on-call engineer overturned the recommendation with thirty seconds of multiplication. A review afterward showed that the assistant did have tools for reading configuration and database parameters. It just did not use them: the question was treated as one to "answer", not one that "needs calculation".

This post is about reasoning techniques: how to get the model to think more, and more systematically, when it needs to, and which parts it should not be left to think through at all.

## The simplest approach and its limits

Behind that three-second answer was this setting: to keep conversations in the channel fast, the platform team set the chat model to low effort, so it thinks less and answers quickly. For questions like "what is the error rate right now" or "when was the last deployment", that setting is a good fit.

The problem is that the same setting also applied to questions like "rate limit, scale out, or roll back: which one?" Claude's documentation notes that effort affects all output tokens, and that lower effort also means fewer, leaner tool calls; the missing look at the connection settings is tied to this setting. The intuitive fix is to raise effort so it thinks longer. That does help, but the platform team soon found it was not enough:

- **Thinking longer, the numbers can still be wrong**: the model estimates the connection count in its own thinking, using the defaults it assumes rather than the service's actual settings
- **Thinking longer, the comparison can still be incomplete**: it thinks through scaling out in great detail, but does not put the same effort into working out how many orders the rate limit would block
- **Raising it everywhere costs too much**: simple questions also get slower and more expensive

Reasoning techniques have to answer three questions: **how long to think, how to think, and what not to think about**.

## Core mechanism

### Make the model write out the intermediate steps

In "Chain-of-Thought Prompting" (2022), Wei et al. found that having the model produce a series of intermediate reasoning steps before answering clearly improves performance on arithmetic, commonsense, and symbolic reasoning. Prompting a 540B model with just eight examples that include their reasoning reached what was then the state of the art on the GSM8K math word problems.

That idea is now built into the models. Take Claude: the latest models use adaptive thinking, where the model evaluates each request and decides for itself whether to think and how much. Developers express how much effort they are willing to spend with **effort** (from low to max), which affects all output tokens: thinking, the answer, and the arguments of tool calls. Defaults differ by model (Claude Opus 5.5 defaults to medium, most models to high). The documentation recommends comparing different effort levels on your own evaluation data and lowering it wherever quality does not change, rather than carrying over the settings of an older model. As an example, the Claude Fable 5.2 guidance says max is mainly for measuring the model's ceiling; it is slower and more expensive than xhigh, and the gain is often small. Thinking content also counts toward `max_tokens`, so reserve enough budget when you raise effort.

### How much to think depends on how hard the question is

In "Scaling LLM Test-Time Compute Optimally", Snell et al. studied how much extra inference-time compute can improve results. Their conclusion: how well each method works depends critically on the difficulty of the question. Allocating inference-time compute per question by difficulty is more than 4 times as efficient as plain best-of-N. In a comparison at equal compute, for questions where a smaller model has some nonzero success rate, spending extra inference-time compute can beat a model 14 times larger.

This is the same idea as [Routing](/en/post/agent/routing/): different questions get different resources. The platform team sorted the questions in the channel into two types:

| Question type | Example | effort |
|---|---|---|
| Lookup and summary | What is the error rate now, what was the latest deployment | low |
| Trade-off and recommendation | Rate limit, scale out, or roll back; whether to wake the DBA | high |

### Hand the calculation to code

PAL by Gao et al. points out a weakness of chain-of-thought: the model is good at breaking a problem into steps, but often makes logic and arithmetic mistakes when solving each step, even when the decomposition is right. They had the model write its reasoning steps as a program and ran it with a Python interpreter. On 13 math, symbolic, and algorithmic reasoning tasks, this gave more accurate results than much larger models; for example, on GSM8K, PAL with Codex beat PaLM-540B using chain-of-thought by 15 percentage points.

For the incident assistant, the connection count, the number of requests a rate limit would block, and the time until a scale-out takes effect are all **calculations with a definite answer**. The platform team did not have the model write code. They wrote these calculations as tools: the model decides which option to compute and with what parameters, and the code gets the numbers right, using the actual configuration rather than the defaults the model assumes.

### Work through each option, not just list them

The Tree of Thoughts paper by Yao et al. has the model consider multiple reasoning paths at once, evaluate how promising each one is, and look ahead or backtrack to another path when needed. On Game of 24, which requires search, GPT-4 with chain-of-thought solved only 4% of the tasks, while ToT reached 74%.

Incident trade-offs do not need a full tree search, but they do need its core idea: **every option must be evaluated with the same care**, rather than thinking the first one through and skimming over the rest. The platform team's approach is to prescribe the structure of the answer:

```mermaid
flowchart LR
    Q[Trade-off question] --> O[List options<br/>including the status quo]
    O --> E1[Option 1<br/>compute with tools]
    O --> E2[Option 2<br/>compute with tools]
    O --> E3[Option 3<br/>compute with tools]
    E1 --> C[Compare on the same criteria<br/>time to effect, impact, reversible or not<br/>violates a decision in force]
    E2 --> C
    E3 --> C
    C --> R[Recommendation<br/>state the most critical assumption]
```

"Including the status quo" is deliberate: often the best option is to do nothing, but the model rarely lists it on its own. "Violates a decision in force" comes from the incident state in [the previous post](/en/post/agent/goals-long-tasks/).

## Variants and trade-offs

| Technique | What it does | Suited for | Cost |
|---|---|---|---|
| Raise effort | Make the model think more | Questions that need multi-step reasoning or trade-offs | Latency and tokens |
| Example-based chain-of-thought | Demonstrate the reasoning in the prompt | A reasoning format that is very fixed | Longer prompt; newer models mostly do not need it |
| Hand calculations to tools | Code does the deterministic calculations | Numbers with a definite answer | Every kind of calculation must be written as a tool |
| Have the model write code and run it | The model writes code and runs it in a sandbox | Many kinds of calculation, which cannot be written as tools in advance | Needs a safe execution environment (Part 5 [Guardrails and Safety](/en/post/agent/guardrails/)) |
| Work through each option | Require every option to be evaluated | Trade-offs and decisions | Longer, slower answers |
| Majority vote over multiple samples | Ask the same question several times and take the majority | Questions whose answers can be compared ([Part 2-3](/en/post/agent/parallelization/)) | Cost multiplies |

These techniques can be stacked: the platform team's trade-off questions use high effort, calculation tools, and the prescribed answer structure together.

## In Java

### The calculation tools

```java
record ScaleOutImpact(int currentPods, int poolSize, int currentConnections, int otherServicesConnections,
                      int maxConnections, int connectionsAfter, boolean withinLimit, int podReadySeconds) {}

record RateLimitImpact(double currentRequestsPerSecond, double limitPerSecond, double rejectedPerMinute) {}

@Component
class CapacityTools {

    private final DeploymentConfig deployments;
    private final DatabaseCatalog databases;
    private final MetricsClient metrics;

    // constructor omitted

    @Tool(description = """
            Computes whether the total number of database connections exceeds the limit after the service is scaled out to the given number of pods, and how long a new pod needs before it can take traffic.
            The numbers come from the current deployment configuration and database parameters; always use this tool when comparing scale-out options, and do not estimate on your own.
            """)
    ScaleOutImpact scaleOutImpact(
            @ToolParam(description = "Service name, for example order") String service,
            @ToolParam(description = "Total number of pods after scaling out") int targetPods,
            ToolContext toolContext) {
        String env = (String) toolContext.getContext().get("environment");
        ServiceDeployment d = deployments.get(env, service);
        DatabaseLimits db = databases.limitsFor(env, d.database());
        int current = d.pods() * d.poolSize();
        int others = db.currentConnections() - current;
        int after = targetPods * d.poolSize() + others;
        return new ScaleOutImpact(d.pods(), d.poolSize(), current, others,
                db.maxConnections(), after, after <= db.maxConnections(), d.podReadySeconds());
    }

    @Tool(description = "Computes how many requests per minute are blocked at current traffic if the service's rate limit is set to N requests per second.")
    RateLimitImpact rateLimitImpact(
            @ToolParam(description = "Service name") String service,
            @ToolParam(description = "Allowed requests per second") double limitPerSecond,
            ToolContext toolContext) {
        String env = (String) toolContext.getContext().get("environment");
        double rps = metrics.requestsPerSecond(env, service, Duration.ofMinutes(5));
        return new RateLimitImpact(rps, limitPerSecond, Math.max(0, rps - limitPerSecond) * 60);
    }
}
```

### Deciding how much to think by question type

```java
@Component
class ChannelAssistant {

    private static final String TRADEOFF = """
            This is a question that needs a trade-off. Structure of the answer:
            1. List the feasible options, and always include "keep the status quo"
            2. Compute every option with tools: how long it takes to take effect, how many requests it affects, whether it can be reversed; the numbers must always come from tools, do not estimate on your own
            3. Check whether each option violates a decision in force in the incident state
            4. Compare them on the same criteria, give a recommendation, and state the one assumption this recommendation depends on most
            """;

    private final ChatClient chatClient;
    private final QuestionClassifier classifier;
    private final CapacityTools capacityTools;
    private final IncidentTools incidentTools;

    // constructor omitted

    String answer(Incident incident, String question, String systemPrompt) {
        boolean tradeoff = classifier.isTradeoff(question);
        AnthropicChatOptions options = AnthropicChatOptions.builder()
                .thinkingAdaptive()
                .effort(tradeoff ? OutputConfig.Effort.HIGH : OutputConfig.Effort.LOW)
                .maxTokens(tradeoff ? 16_000 : 2_000)
                .build();

        return chatClient.prompt()
                .options(options)
                .system(tradeoff ? systemPrompt + "\n\n" + TRADEOFF : systemPrompt)
                .user(u -> u.text("{question}").param("question", question))
                .tools(incidentTools, capacityTools)
                .toolContext(Map.of("environment", incident.environment(), "incidentId", incident.id()))
                .call()
                .content();
    }
}
```

A few details:

- **`effort` is the main knob**: `AnthropicChatOptions` in Spring AI 2.1 provides `thinkingAdaptive()` and `effort(OutputConfig.Effort)`. The Claude documentation explains that on the latest models such as Claude Opus 5.5, adaptive thinking is always on, and effort is the main way to control thinking depth, latency, and cost
- **The model must support effort**: the Spring AI documentation warns that the default `claude-haiku-4-5` does not support effort, so specify a supported model in the configuration
- **`maxTokens` has to follow effort**: thinking tokens count toward it, and with high effort and too small a limit, the answer may be cut off
- **Question classification can be cheap**: `QuestionClassifier` tries keywords first ("which one", "should we", "or not"), and only asks a small model for what it does not recognize, the same approach as [Routing](/en/post/agent/routing/)
- **The calculation tools are always available**: even for a low-effort question the model can call them; high effort plus the answer structure just makes it use them more reliably

## Pitfalls and gotchas

### Thinking longer, still using the wrong numbers

On the first trade-off question after raising effort, the assistant really did think for a long time. Its thinking worked out the scale-out connection count in detail, and concluded "scaling to 18 pods gives 180 connections, far below the limit". The pool size it used was 10, the [HikariCP](/en/post/database/hikaricp-tuning/) default; order is actually configured with 30.

However careful the reasoning, if the input is wrong, the conclusion is wrong. That is why `CapacityTools` exists: the pool size, pod count, and database limit are all read from the actual configuration by the tools, and the multiplication is done by code. The PAL lesson is concrete here: leave the decomposition of the problem to the model, and the arithmetic to code.

### Thinking hard about every question

The opposite mistake: one week, the chat model was set to high effort across the board. For a question like "what is the error rate now", the response went from two seconds to more than ten, that week's token bill was three times the usual, and on-call engineers started going back to checking the dashboard themselves.

The Claude documentation recommends comparing different effort levels on your own evaluation data and lowering it wherever quality does not change. The platform team went back and did this with past conversations: for lookup questions there was no difference between low and high, while for trade-off questions the difference was large. That comparison table is now the basis for choosing effort by question type.

### Security: thinking content pasted into the channel

To let on-call engineers "see how the assistant thought", the platform team once attached the model's thinking content below its answers. Two weeks later, the security team found a customer's email and an API token in the channel history: while thinking, the model had quoted log excerpts that only a few people were originally allowed to see.

Thinking content, like tool results, can contain anything the model has read. The platform team's handling:

- **Thinking content stays out of the channel**: like raw logs, it lives only in access-controlled debug records, with the masking from the [Prompt Chaining](/en/post/agent/prompt-chaining/) post applied
- **Do not fetch it where it is not needed**: `thinkingAdaptive(display)` in Spring AI lets you choose to get thinking content back as a summary (`SUMMARIZED`) or omitted (`OMITTED`); conversations in the channel use omitted
- **Put the explanation in the answer**: the "why" that on-call engineers need is provided by point 4 of the answer structure: the comparison criteria, the numbers computed by tools, and the most critical assumption

There is a more fundamental reason not to treat thinking content as an explanation. In "Reasoning models don't always say what they think", Anthropic put hints into the questions, confirmed that the model actually used a hint, and then checked whether its thinking mentioned it: Claude 3.7 Sonnet mentioned it only 25% of the time on average, and DeepSeek R1 39%. **Thinking content is not necessarily the model's real reason**, so it cannot serve as a basis for auditing or approval; what you can rely on are the numbers computed by tools, which can be verified again.

### The same mistake, once per incident

After the calculation tools and the answer structure went live, the quality of trade-off recommendations became much steadier. But at the end-of-month review, the platform team noticed something else: some mistakes repeat across incidents. For the third time, in a database bottleneck incident, the assistant listed scaling out as its first recommendation. The calculation tool stopped it each time, but it had to go around the loop again every time. And one service's alert threshold was set too sensitively, so on-call engineers had to explain in the channel every time that "this service's 5xx is normal during the early-morning batch".

What was learned in each incident was not carried over to the next. Whether an agent can learn from past experience, and try new approaches within a safe boundary, is the topic of the next post, [Learning and Exploration](/en/post/agent/learning-exploration/), the last post of Part 3.

## When to use it, and when not to

- **Raise effort**: for questions that need multi-step reasoning, trade-offs, or comparison; compare on your own data first to confirm it really makes a difference
- **Lower effort**: lookups, summaries, format conversion; conversations where latency matters more than depth
- **Hand calculations to code**: any number with a definite answer, especially numbers that depend on actual configuration
- **Prescribe the answer structure**: for trade-off questions, require every option to be computed and compared, including "keep the status quo"
- **What not to do**: treat thinking content as an explanation or an audit basis; put thinking content somewhere with broader access than the raw data
- **When to re-evaluate**:
  - You switch to a new model: the effort scale may differ, and the Claude documentation also recommends comparing again when you change models
  - A type of question is still often wrong at high effort: the problem is usually not too little thinking but a missing tool or missing data

## References

> Links to the Spring AI documentation point to the latest version and the GitHub main branch, which may change later; this post follows version 2.1.

- Jason Wei et al., "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models", arXiv:2201.11903: <https://arxiv.org/abs/2201.11903>
- Charlie Snell et al., "Scaling LLM Test-Time Compute Optimally can be More Effective than Scaling Model Parameters", arXiv:2408.03314: <https://arxiv.org/abs/2408.03314>
- Luyu Gao et al., "PAL: Program-aided Language Models", arXiv:2211.10435: <https://arxiv.org/abs/2211.10435>
- Shunyu Yao et al., "Tree of Thoughts: Deliberate Problem Solving with Large Language Models", NeurIPS 2023, arXiv:2305.10601: <https://arxiv.org/abs/2305.10601>
- Claude Docs: Steering thinking, Effort: <https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking>, <https://platform.claude.com/docs/en/build-with-claude/effort> (adaptive thinking, effort affecting all output tokens and tool calls, defaults differing by model, comparing on your own evaluations, thinking counting toward max_tokens)
- Anthropic, "Reasoning models don't always say what they think", 2025-04-03: <https://www.anthropic.com/research/reasoning-models-dont-say-think>
- Spring AI Reference: Anthropic Chat (`thinkingAdaptive`, `effort`, `display`): <https://docs.spring.io/spring-ai/reference/api/chat/anthropic-chat.html>
- Further reading: Antonio Gulli and Mauro Sauco, *Agentic Design Patterns*, Chapter 17 "Reasoning Techniques", Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
