---
title: "Planning: Decide What to Check, in What Order, and When to Stop"
description: "Agent series Part 3-1: from a push alert where twelve steps never found the slow stage, this post covers drafting a plan before acting, replanning after each step, the trade-offs against thinking as you go, and checking the plan's permissions in code."
sourceHash: "92f5bcbb02cd"
---

> **Agent series** Part 3-1 | Previous: [Reflection](/en/post/agent/reflection/) | Next: [Goals, Priorities, and Long Tasks](/en/post/agent/goals-long-tasks/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-2 The Agent Loop and ReAct](/en/post/agent/agent-loop/), [Part 2-2 Routing](/en/post/agent/routing/). The story picks up after [Part 2-4 Reflection](/en/post/agent/reflection/); skip it if you only want the concepts. The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/reflection/), the most common complaint reviewers had about the general-purpose agent's investigation records was "the order of the investigation is wrong". These were alerts that [Routing](/en/post/agent/routing/) did not recognize and sent to `OTHER`, handed to the think-and-act agent from [Part 1-2](/en/post/agent/agent-loop/).

A typical run looked like this:

```diagram
title: After twelve steps, still no idea which stage is slow
actors: H On-call eng | A Assistant | T Platform tools
A -> T: Read notification log
  22:10 alert: average push latency is 15 minutes. The alert name is not in the mapping table, so it goes to OTHER and to the general-purpose agent.
T --> A: No obvious errors
A -> T: Errors, CPU, memory
T --> A: All normal
A -> T: Recent deployments
T --> A: No deploy in 3 days
note A: Step 9: check the DB connection pool
  Each step makes sense on its own, but every step asks "what is broken?". None of them first asks which stage the latency happens in.
A -> T: Upstream order errors
T --> A: Normal
note A: Step 12: budget used up [danger]
  The closing conclusion is "all metrics normal, cannot determine the cause".
H -> T: Queue consumer lag
T --> H: One partition is stuck [ok]
  The on-call engineer's first thought was: for push latency, first see whether messages are stuck at the producer, in the queue, or at the consumer. One partition in the consumer group had not been consumed since 21:40.
```

What separates the on-call engineer from the agent is not who is better with tools. It is the thought before the first step: **a latency problem must first be cut into stages**. With that thought, what to check next and in what order is almost decided. Without it, every step can only look at the previous result and decide where to go next.

This post is about planning: have the agent draft a plan before it acts, then revise the plan as results come in. It is also the first time in this series that "how to do it" is left to the model, and not only "what to do next".

## The simplest approach and its limits

The simplest approach is the ReAct loop from [Part 1-2](/en/post/agent/agent-loop/): think one step, act one step, look at the result. Its strength is flexibility: every step is decided from the latest observation, so it is never tied to a stale plan.

Its limits are all visible in the incident above:

- **No big picture**: each step looks only at the previous result, so it easily circles at one level, for example keeping on asking "which metric of this service is broken"
- **Random order**: what gets checked first depends on what the model thinks of at that moment. An expensive query may come before a cheap one, and the key query may land outside the budget
- **Humans cannot see what it is doing**: the on-call engineer sees only a string of tool calls, not the intent behind them, and so cannot say at step 3, "No, look at the queue first"

The opposite extreme is the workflow the platform team knows well, with the order fully hard-coded. But the alerts that go to `OTHER` are exactly the ones for which no path was written in advance. What they need sits between the two: a path drafted by the model every time, but drafted first, visible to people, and open to edits.

## Core mechanism

### Plan first, then execute

Wang et al., in Plan-and-Solve (ACL 2023), studied what falls short when you only say "think step by step": zero-shot chain-of-thought has three common kinds of error, one of which is **missing steps**. Their method is to draft a plan first, break the whole task into smaller subtasks, and then execute them one by one according to the plan. It clearly beat plain "think step by step" on ten datasets.

For the incident assistant, the unit of a plan is not a tool call but a **question**. A good investigation plan looks like this:

```text
Hypotheses: push latency happens (1) before the producer sends (2) in the queue (3) while the consumer processes

1. Which stage does the latency happen in?
   Check: producer send time vs queue write time vs consumer completion time
   Found: if the latency is concentrated in one stage, check only that stage afterwards
2. In the queue: is it a general backlog or a specific partition?
   Check: consumer lag of each partition
   Found: if a specific partition is stuck, check that partition's consumer state
3. At the consumer: is processing slow, or is the consumer not running?
   Check: consumer count, processing time, error logs
```

Every step states three things: the question to answer, what to check it with, and what to do depending on the result. The third matters most. It makes the plan more than a to-do list: it is a decision tree thought out in advance.

### Replan while executing

A plan is a hypothesis, not a script. After the first step, you may find the latency is all in the queue. After the second, you may already have the stuck partition, and the remaining steps are unnecessary. The platform team's approach: after each step, let the model look at the results so far and choose one of three options:

- **Continue**: do the next step of the original plan
- **Revise**: rewrite the remaining steps based on the new findings
- **Finish**: enough is known to draw a conclusion, so stop

```mermaid
flowchart LR
    A[Alert] --> P[Draft plan<br/>hypotheses and steps]
    P --> V{Code check<br/>read-only tools only}
    V --> S[Post to incident channel]
    S --> E[Run next step<br/>inner loop, max 3 rounds]
    E --> D{Re-evaluate}
    D -->|continue| E
    D -->|revise remaining steps| V
    D -->|finish| C[Conclusion]
    D -->|steps used up| W[Wrap up<br/>Part 1-2]
```

### The plan is written for humans

A plan has one more unexpected use: it is a statement of intent that people can read. The platform team posts the plan to the incident channel before executing it. The on-call engineer often spots a problem within seconds, such as "step 1 is not needed, that service had no deploy today", and replies with an edit. That is much cheaper than watching a string of tool calls and correcting the agent only after it goes the wrong way.

## Variants and trade-offs

How far apart planning and execution sit is the main trade-off of this pattern:

| Approach | How it works | What you get | Cost |
|---|---|---|---|
| ReAct ([Part 1-2](/en/post/agent/agent-loop/)) | Decide each step after seeing the result | Most flexible | No big picture; easy to circle |
| Plan first, replan step by step | Draft a plan; after each step decide to continue, revise, or finish | Big picture, and room to adjust | One extra planning call per step |
| Plan everything, then execute | Produce all the tool calls first, then run them at once | Fewer calls, fewer tokens | Cannot adjust to results |
| Orchestrator-workers | A central model dynamically breaks out subtasks, hands them to other models, and merges the results | When subtasks cannot be predicted in advance | High coordination cost (Part 4 [Multi-Agent Collaboration](/en/post/agent/multi-agent/)) |

The representative of the third row is ReWOO by Xu et al.: separate reasoning from observation, plan all the tool calls and the dependencies between them first, then execute, and merge at the end. It avoids resending the whole history on every round, reaching 5x token efficiency on HotpotQA with 4% higher accuracy, and it is also more robust when tools fail. The cost is that the plan is fixed before any result is seen. In an incident investigation, the result of the first step often decides what the second should check, so the platform team chose the second row. But for fixed, mutually independent checks such as "every morning, check the certificates and quotas of all services", the third row fits better.

The fourth row is the orchestrator-workers pattern described by Anthropic. Its shape is much like parallelization; the key difference is that the subtasks are not defined in advance but decided by a central model from the input. It is the starting point of multi-agent collaboration, left to [Multi-Agent Collaboration](/en/post/agent/multi-agent/) in Part 4.

## In Java

### The plan structure and its check

```java
record PlanStep(String question, List<String> tools, String doneWhen) {}

record InvestigationPlan(List<String> hypotheses, List<PlanStep> steps) {

    String render() {
        StringBuilder sb = new StringBuilder("Hypotheses: " + String.join("; ", hypotheses) + "\n");
        for (int i = 0; i < steps.size(); i++) {
            PlanStep s = steps.get(i);
            sb.append(i + 1).append(". ").append(s.question())
              .append(" (").append(String.join(", ", s.tools())).append(")")
              .append(" -> ").append(s.doneWhen()).append("\n");
        }
        return sb.toString();
    }
}

enum Decision { CONTINUE, REVISE, FINISH }

record Replan(Decision decision, List<PlanStep> remainingSteps, String conclusion) {}

record StepResult(PlanStep step, String finding) {}
```

The model produces the plan, but code decides whether it can run:

```java
private List<PlanStep> validated(List<PlanStep> steps) {
    List<PlanStep> allowed = new ArrayList<>();
    for (PlanStep step : steps) {
        List<String> unknown = step.tools().stream().filter(t -> !readOnlyToolNames.contains(t)).toList();
        if (unknown.isEmpty()) {
            allowed.add(step);
        } else {
            log.warn("plan step dropped: {} uses {}", step.question(), unknown);
        }
    }
    return allowed;
}
```

### Plan, execute, replan

```java
@Service
class PlannedInvestigator {

    private static final int MAX_STEPS = 6;

    private final ChatClient chatClient;
    private final ToolCallback[] readOnlyTools;   // ToolCallbacks.from(incidentTools)
    private final Set<String> readOnlyToolNames;
    private final IncidentChannel channel;

    // constructor omitted

    Investigation investigate(Alert alert) {
        InvestigationPlan plan = chatClient.prompt()
                .system(PLAN) // list hypotheses; each step gives the question, the tool names to use, and what to do depending on the result
                .user(u -> u.text("<alert>\n{alert}\n</alert>\nAvailable tools: {tools}")
                        .param("alert", alert.trustedFields())
                        .param("tools", String.join(", ", readOnlyToolNames)))
                .call()
                .entity(InvestigationPlan.class, spec -> spec.validateSchema());

        Deque<PlanStep> pending = new ArrayDeque<>(validated(plan.steps()));
        channel.post(alert.id(), "Investigation plan:\n" + plan.render());

        List<StepResult> done = new ArrayList<>();
        while (!pending.isEmpty() && done.size() < MAX_STEPS) {
            PlanStep step = pending.poll();
            done.add(new StepResult(step, runStep(alert, step)));

            Replan next = chatClient.prompt()
                    .system(REPLAN) // based on the results so far, choose CONTINUE, REVISE, or FINISH
                    .user(u -> u.text("<plan>\n{plan}\n</plan>\n<results>\n{results}\n</results>")
                            .param("plan", plan.render())
                            .param("results", render(done)))
                    .call()
                    .entity(Replan.class, spec -> spec.validateSchema());

            switch (next.decision()) {
                case FINISH -> {
                    return Investigation.concluded(next.conclusion(), done);
                }
                case REVISE -> {
                    pending.clear();
                    pending.addAll(validated(next.remainingSteps()));
                    channel.post(alert.id(), "Revised plan:\n" + renderSteps(pending));
                }
                case CONTINUE -> { }
            }
        }
        return Investigation.wrapUp(done); // wrap up as in Part 1-2: confirmed, possible, not yet verified
    }

    private String runStep(Alert alert, PlanStep step) {
        ToolCallback[] tools = Arrays.stream(readOnlyTools)
                .filter(t -> step.tools().contains(t.getToolDefinition().name()))
                .toArray(ToolCallback[]::new);
        return chatClient.prompt()
                .system("Answer only the one question the user asks. Verify it with tools, and state the numbers and times you found.")
                .user(u -> u.text("<alert>\n{alert}\n</alert>\nQuestion: {question}")
                        .param("alert", alert.trustedFields())
                        .param("question", step.question()))
                .tools(tools)
                .toolContext(Map.of("environment", alert.environment()))
                .call()
                .content();
    }
}
```

A few details:

- **Each step gets only the tools its plan names**: `runStep` filters by the tool names written in the step, so the model sees no other tools in that step ([Part 1-1](/en/post/agent/tool-use/) noted that fewer tools means fewer wrong picks). This `ChatClient` must not set `defaultTools`: in Spring AI, `.tools(...)` is added on top of the default tools, not in place of them
- **The plan is posted first**: the on-call engineer's replies in the channel are used as input to the next replan (code omitted)
- **Two layers of budget**: the whole plan has at most 6 steps; the number of tool calls inside each step is limited by the tool call limits set in [Part 0](/en/post/agent/what-is-an-agent/)
- **The wrap-up reuses [Part 1-2](/en/post/agent/agent-loop/)**: when the steps run out, it still splits into three parts: confirmed, possible, and not yet verified

## Pitfalls and gotchas

### The plan is too detailed and fails at step one

The first version of the planning prompt asked to "list every tool to call, with its parameters". The model handed back a detailed fifteen-step plan in which the metric name in step 1 did not exist at all and the time range in step 4 was made up. The plan broke at the first step, and every later step had to be redone.

The fix was to raise the plan one level: each step is a **question** to answer and the **tool names** to use, and the parameters are left until that step runs, when the earlier results are known. The value of a plan is in its order and direction, not in its details. This matches the conclusion on tool design in [Part 1-1](/en/post/agent/tool-use/): describe the task at the right height.

### The plan becomes a script that never changes

The opposite problem: at step 2 the agent had already found the stuck partition, yet it kept following the plan to step 3, the consumer's processing time, and step 4, the broker's disk. The reason was that the replan prompt said "check whether the plan needs adjusting", and the model mostly answered "the plan is still reasonable, continue".

After changing it to an explicit three-way choice (continue, revise, finish), and writing in the prompt "choose finish when you can already answer the alert's question", the average number of steps fell from 5.8 to 3.1. Every step of the plan says what to do depending on the result, and the replan step has to actually read it.

### Security: an action that should not be there showed up in the plan

In one generated plan, step 3 was "restart the consumer group and see whether lag recovers". That is a write action. The agent has only read-only tools, so it could not actually run it. But its appearance alerted the platform team: the plan is written by the model, and every alert and log the model has read can influence it. If the agent ever gets a write tool, a plan influenced by an injection would be executed faithfully.

OWASP Top 10 for LLM Applications 2025 lists this kind of risk as LLM06:2025 Excessive Agency: functionality, permissions, or autonomy beyond what is needed. The platform team's measures:

- **Check the plan in code**: every tool a step uses must be on the read-only list, otherwise the whole step is deleted and logged; this check runs when the plan is generated and on every revision
- **Actions can only be recommendations**: a step that needs a change can appear only in the conclusion's "recommended actions", and after a human approves it, it goes to a separate reviewed flow for execution (Part 5 [Human-in-the-Loop](/en/post/agent/human-in-the-loop/))
- **Only trusted fields go into the plan's input**: as with [Routing](/en/post/agent/routing/), fields of an alert that may contain user input stay out of the planning prompt
- **The plan is public**: the plan posted in the incident channel is itself a manual check

### An incident has more than one goal

Once planning went live, the general-purpose agent's investigations became much more orderly. But in one long incident on the order service, a new kind of tug-of-war appeared between the on-call engineer and the assistant: the assistant's plan was to find the root cause, while the on-call engineer wanted orders restored first and the root cause later. And the way to restore (a restart) would wipe the evidence, as at the start of [Part 2-3](/en/post/agent/parallelization/). The incident lasted three hours, and the on-call engineer changed shift midway; the new person did not know what had already been decided.

Mitigating, preserving the evidence, finding the root cause, and notifying the affected teams are goals that conflict with each other. The longer the incident, the more it needs clear priorities and handoff. That is what the next post, [Goals, Priorities, and Long Tasks](/en/post/agent/goals-long-tasks/), is about.

## When to use it, and when not to

- **Use planning**: when the steps cannot be hard-coded in advance, but a direction can be worked out before starting, and the order affects the result or the cost
- **Let the plan be revised**: after every step, decide to continue, revise, or finish; write the plan at the level of questions, not parameters
- **Plan everything, then execute**: when the steps are independent of each other and need no earlier results, such as a fixed routine inspection
- **Do not use planning**: when the steps are fixed (use a workflow), or the task is so short that it ends in a step or two and the one planning call costs more than the investigation itself
- **When to reassess**:
  - The plan for one kind of alert is almost always the same: write it as a workflow and add it to the mapping table in [Routing](/en/post/agent/routing/)
  - Replanning almost always chooses "revise": the first plan is of poor quality, so check the planning prompt and the information it is given

## References

> Links to the Spring AI documentation point to the latest version and to the GitHub main branch, which may change in later versions; this post follows version 2.1.

- Lei Wang et al., "Plan-and-Solve Prompting: Improving Zero-Shot Chain-of-Thought Reasoning by Large Language Models", ACL 2023, arXiv:2305.04091: <https://arxiv.org/abs/2305.04091>
- Binfeng Xu et al., "ReWOO: Decoupling Reasoning from Observations for Efficient Augmented Language Models", arXiv:2305.18323: <https://arxiv.org/abs/2305.18323>
- Anthropic, "Building effective agents", 2024-12-19: <https://www.anthropic.com/engineering/building-effective-agents> (orchestrator-workers: subtasks are decided by a central model from the input)
- OWASP, LLM06:2025 Excessive Agency: <https://genai.owasp.org/llmrisk/llm062025-excessive-agency/>
- Spring AI Reference, Tool Calling: <https://docs.spring.io/spring-ai/reference/api/tools.html>
- Further reading: Antonio Gulli, Mauro Sauco, *Agentic Design Patterns*, Chapter 6 "Planning", Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
