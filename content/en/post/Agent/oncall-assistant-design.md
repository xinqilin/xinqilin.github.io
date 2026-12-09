---
title: "Designing an On-Call Incident Assistant: In What Order Would You Add This Year's Patterns If You Started Over"
description: "Agent series Part 6-2: a team moved every pattern over on day one and shut it down a week later; the order for designing the incident assistant from scratch, the signal to advance at each step, the day-one rules, and the identity copied with the config."
sourceHash: "8835f977af81"
---

> **Agent series** Part 6-2 | Previous: [Dissecting a Coding Agent](/en/post/agent/coding-agent/) | Last post in the series | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 5-3 Guardrails and Safety](/en/post/agent/guardrails/), [Part 5-4 Evaluation and Observability](/en/post/agent/evaluation-observability/), [Part 6-1 Dissecting a Coding Agent](/en/post/agent/coding-agent/). The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/coding-agent/), the platform team wanted to answer one question: if you started over, in what order should the patterns from this year be added? The question quickly became concrete: the payments team wanted an incident assistant too. Their first approach was to move the platform team's whole setup over:

```diagram
title: Every pattern moved over on day one
actors: P Payments team | A Copied agent | H On-call eng
P -> A: Move it all over
  The payments team copied the platform team's whole architecture: orchestrator, three specialist agents, MCP, lesson store, reflection. All of it went live in the first week.
A -> H: Root cause: DB lock [danger]
  On the first incident, the assistant gave its conclusion with great confidence. The actual cause was a timeout in the payment provider's API.
H -> A: Which step decided?
  The on-call engineer wanted to know how the conclusion was reached.
note A: Nobody can say [danger]
  Five agents, more than forty tools, no trace, and no eval set. The lesson store still held the platform team's lessons, such as "connection pool full, check slow queries first".
note P: Everything off in week two [danger]
```

Every pattern the payments team moved over was right for the platform team. The problem was the way they moved them:

- **They moved the solutions, not the problems**: each of the platform team's patterns was added to solve one specific incident; the payments team did not have those incidents, but it had incidents of its own
- **They could not see**: with no eval set and no trace, when something went wrong there was no telling which agent, which tool, or which lesson was at fault
- **They moved someone else's experience**: the lessons in the store came from the platform team's systems, and on the payments team's systems they only pulled the investigation off course

This is the last post in the series. The platform team wrote a design for the payments team: the order in which these patterns should be added, what signal to look for before moving to the next step, and which rules must be enforced from day one.

## The simplest approach and its limits

There are two extremes, and the payments team nearly went down both:

- **Everything at once**: this is the opening story. Every component can fail, and when one does, there is no way to tell which
- **One big prompt with all the tools**: it looks simple, but it hands every decision on the spectrum in [Part 0](/en/post/agent/what-is-an-agent/) to the model, and there is nowhere to measure anything

The advice in Anthropic's "Building effective agents" lies between the two: **find the simplest solution first and add complexity only when needed**, which may mean not building an agent at all; agentic systems usually trade latency and cost for better performance, so think about when that trade-off is worth it. They say it again in the conclusion: add complexity only when it **demonstrably improves outcomes**.

"Demonstrably" is the key word. Without an eval set you cannot show that any pattern improved the outcome, so the first item in the order is not writing the agent.

## Core mechanism

### Step 0: decide what it will not do

Before writing a single line of agent code, the platform team had the payments team finish three things:

- **Scope**: the first version is read-only and suggest-only; any action that touches production needs human approval, and the incident commander decides what to do. This is the line drawn in Part 0, and it has not changed since
- **Eval set**: pick 20 to 50 of the payments team's own past incidents and write down the root cause from each postmortem. Anthropic's evals article warns that evals get harder to build the later you start; early product requirements turn naturally into test cases, and if you wait you have to reverse-engineer the success criteria from a live system ([Part 5-4](/en/post/agent/evaluation-observability/))
- **Risk inventory**: list the untrusted content the assistant will read, the private data it can reach, and the channels it can use to communicate externally (A, B, and C in [Part 5-3](/en/post/agent/guardrails/))

### The order, and the signal to move on

| Stage | What to add | What signal to wait for before moving on | Related posts |
|---|---|---|---|
| 0 | Scope, eval set, risk inventory, day-one mandatory rules | You have 20 or more tasks of your own; the mandatory rules are written as tests | [Part 0](/en/post/agent/what-is-an-agent/), [5-3](/en/post/agent/guardrails/), [5-4](/en/post/agent/evaluation-observability/) |
| 1 | A single agent: task-oriented read-only tools, a loop limit, trace, token logging by role, channel messages sent only once | The eval has a baseline score, and you have read the failed runs | [1-1](/en/post/agent/tool-use/), [1-2](/en/post/agent/agent-loop/), [5-1](/en/post/agent/exception-recovery/), [5-5](/en/post/agent/cost-resources/) |
| 2 | Incident state and timeline, the commander's decisions | An incident runs past an hour, and a decision is overturned after a shift change | [1-3](/en/post/agent/context-memory/), [3-2](/en/post/agent/goals-long-tasks/) |
| 3 | Turn the fixed-flow parts into workflows: triage, report chaining, parallel checks | One class of alert always takes the same path | [2-1](/en/post/agent/prompt-chaining/), [2-2](/en/post/agent/routing/), [2-3](/en/post/agent/parallelization/) |
| 4 | Reinforce the failure types the eval shows: checks on external evidence, calculation tools, retrieval of past reports | The eval failures cluster in one class | [2-4](/en/post/agent/reflection/), [3-3](/en/post/agent/reasoning/), [1-4](/en/post/agent/rag/), [3-1](/en/post/agent/planning/) |
| 5 | Division of labor: specialist agents, MCP, A2A | The context does not fit; there are so many tools that the wrong one gets picked; the tool or agent belongs to another team | [4-1](/en/post/agent/multi-agent/), [4-2](/en/post/agent/mcp/), [4-3](/en/post/agent/a2a/) |
| 6 | The first action that changes production: human approval, resumable waiting | The same remediation keeps being suggested and a human carries it out every time | [5-2](/en/post/agent/human-in-the-loop/) |
| 7 | Learning: human-endorsed lessons | The same thing has been taught a third time | [3-4](/en/post/agent/learning-exploration/) |

The "signal" in each row is not a date but an event or a number. If you have not seen the signal, you stay at that stage; most of the payments team's incidents are of one type, so they may never need stage 5.

Four principles stand behind this order:

- **Make it visible before making it smart**: trace and eval are needed at stage 1. In the opening story, the biggest problem was not that the conclusion was wrong but that nobody knew where it went wrong
- **Read-only before acting**: actions that change production go in stage 6. The difference seen when [Part 6-1](/en/post/agent/coding-agent/) dissected a coding agent: when it gets something wrong, it can recover with checkpoints and git, while most of the incident assistant's actions cannot be undone
- **Hard-code what can be hard-coded**: on the Part 0 spectrum, a workflow is more predictable than an agent; Anthropic also says that for well-defined tasks, workflows offer predictability and consistency. Stage 3 takes the parts that are now well understood back from the agent
- **Division of labor and learning come last**: they cost the most and are the hardest to trace when they fail. The token cost and coordination problems of multi-agent were covered in [Part 4-1](/en/post/agent/multi-agent/); the risk of a poisoned lesson store was covered in [Part 3-4](/en/post/agent/learning-exploration/)

### Mandatory from day one

[Part 6-1](/en/post/agent/coding-agent/) split rules into two kinds: non-deterministic ones (written in the prompt, which the model usually follows) and deterministic ones (enforced by code, effective every time). Most behavior should be left to the model's judgment, but a few rules must be deterministic from day one:

| Rule | Why it cannot wait | Source |
|---|---|---|
| Every tool is labeled with a risk category; for an agent that has all three, tools that communicate externally or change state must need human approval | The first tool you add may already complete all three | [5-3](/en/post/agent/guardrails/) |
| When a safety check fails, block; do not let it through | The first timeout will let something leak | [5-1](/en/post/agent/exception-recovery/) |
| Prompt and tool content stay out of the trace | The first debugging session will tempt someone to turn it on | [5-4](/en/post/agent/evaluation-observability/) |
| The alert entry point verifies the source and has an hourly spend cap | The first misconfiguration will burn a week of budget | [5-5](/en/post/agent/cost-resources/) |
| Every role names its model explicitly | A default quietly becomes the most expensive one | [5-5](/en/post/agent/cost-resources/) |
| The assistant has its own identity and least privilege | See the security pitfall below | [4-1](/en/post/agent/multi-agent/), [4-2](/en/post/agent/mcp/) |

## Variants and trade-offs

The order is not fixed. The platform team wrote down several situations in the design document that change it:

| The team's situation | Adjustment |
|---|---|
| Runbooks and past incident reports are thorough | Retrieval ([RAG](/en/post/agent/rag/) at stage 4) can move up to right after stage 1 |
| Almost all incidents are of one type | Stopping at the stage 3 workflow may be enough |
| The tools are already provided over MCP by another team | Connect through MCP from stage 1, but restrict the tool list with an allowlist |
| Few people are on call and nobody is available to approve at night | Delay stage 6; if no one can handle an approval in time, do not let it propose the action |
| Regulation requires every decision to be traceable | The stage 2 timeline and the stage 1 trace must be built earlier and more completely than on other teams |

The biggest trade-off is speed. Growing in order, the payments team needs two or three months before it has an assistant that "looks like the platform team's"; moving everything at once, they had it in the first week, and shut it down in the second.

## In Java

### The full stage 1 assembly

```java
record IncidentAssistant(ChatClient client, IncidentTools tools,
                         AnthropicChatOptions options, TokenLedger ledger) {

    ChatResponse call(List<Message> conversation, String environment) {
        ChatResponse response = client.prompt()
                .messages(conversation)
                .options(options)
                .tools(tools)
                .toolContext(Map.of("environment", environment))
                .call()
                .chatResponse();
        ledger.record(Role.COORDINATOR, response);
        return response;
    }

    Prompt prompt(List<Message> conversation, String environment) {   // used when resuming after approval (Part 5-2)
        return new Prompt(conversation, ToolCallingChatOptions.builder()
                .toolCallbacks(ToolCallbacks.from(tools))
                .toolContext(Map.of("environment", environment))
                .build());
    }
}

@Component
class IncidentAssistantFactory {

    private final ChatClient client;
    private final ModelPolicy modelPolicy;
    private final TokenLedger ledger;

    IncidentAssistantFactory(ChatClient.Builder builder, ToolCallingManager toolCallingManager,
                             ModelPolicy modelPolicy, TokenLedger ledger) {
        this.client = builder
                .defaultSystem(SystemPrompts.INVESTIGATOR)      // only static content, so it can be cached
                .defaultAdvisors(ToolCallingAdvisor.builder().toolCallingManager(toolCallingManager).build())
                .build();
        this.modelPolicy = modelPolicy;
        this.ledger = ledger;
    }

    IncidentAssistant create(IncidentData data, Clock clock) {
        IncidentTools tools = new IncidentTools(data.metrics(), data.deploys(), data.logs(), data.catalog(), clock);
        return new IncidentAssistant(client, tools, modelPolicy.optionsFor(Role.COORDINATOR), ledger);
    }
}
```

This has the same shape as the `IncidentAssistantFactory` used for evaluation in [Part 5-4](/en/post/agent/evaluation-observability/). The platform team's version adds the `RemediationTools` from [Part 5-2](/en/post/agent/human-in-the-loop/), so that the eval can see the actions the assistant proposes; it also adds the session from [Part 1-3](/en/post/agent/context-memory/), because once there are tools that pause, the queries made before a pause within the same turn have to be kept by the in-loop session. Stage 1 has only these: one `ChatClient`, a set of read-only tools, the confirmation mechanism from [Part 5-2](/en/post/agent/human-in-the-loop/) (no tool needs approval yet, but the mechanism is in place), and token logging by role. Production passes in the real data sources and `Clock.systemUTC()`; the eval passes in recorded data and a fixed clock; everything else is identical.

### Day-one mandatory rules written as tests

```java
class DayOneRulesTest {

    @Test
    void contentNeverGoesIntoTraces() {
        YamlPropertiesFactoryBean yaml = new YamlPropertiesFactoryBean();
        yaml.setResources(new ClassPathResource("application.yaml"), new ClassPathResource("application-prod.yaml"));
        Properties prod = yaml.getObject();
        for (String key : List.of(
                "spring.ai.chat.observations.log-prompt",
                "spring.ai.chat.observations.log-completion",
                "spring.ai.chat.client.observations.log-prompt",
                "spring.ai.chat.client.observations.log-completion",
                "spring.ai.tools.observations.include-content")) {
            assertThat(prod.getProperty(key, "false")).as(key).isEqualTo("false");
        }
    }

    @Test
    void everyRoleHasAnExplicitModel() {
        ModelPolicy policy = new ModelPolicy();
        for (Role role : Role.values()) {
            assertThat(policy.optionsFor(role).getModel()).as(role.name()).isNotBlank();
        }
    }
}
```

These two checks do not need to start Spring: one reads the production config files directly (later files override earlier ones), and the other calls the `ModelPolicy` from [Part 5-5](/en/post/agent/cost-resources/) directly. The path where a deployment overrides settings with environment variables is blocked separately, by the deployment platform's config checks.

This test sits next to the `RuleOfTwoTest` from [Part 5-3](/en/post/agent/guardrails/) and the `ClockUsageTest` from [Part 6-1](/en/post/agent/coding-agent/), and it is the code version of the "mandatory from day one" table in the design document. A design document goes out of date; a test does not: if someone changes the config, the build fails, and the failure message says which rule it was.

## Pitfalls and gotchas

### The opening story: starting over from step 0

After shutting down the copied assistant, the payments team started over from step 0 following the design. They picked 24 incidents from the past six months and wrote down the root causes; the stage 1 assistant had a single agent and seven read-only tools.

In the eval two weeks later, the stage 1 assistant already did better on their own 24 tasks than the copied full system: the most common mistake of that system was applying the platform team's lessons to the payments team's incidents. Over the next three months they added only the stage 2 incident state and the stage 3 triage. Specialist agents, MCP, A2A, and the lesson store have still not been added, because they have not seen the signal that calls for them.

### The borrowed eval set

The payments team first tried to save effort by using the platform team's eval set as it was. The stage 1 assistant scored well on it, but after launch it pointed the wrong way in the first incident involving a payment provider [timeout](/en/post/systemdesign/timeout-retry-backoff/): the platform team's eval set had no incidents of the "external provider" class at all.

The advice quoted in [Part 5-4](/en/post/agent/evaluation-observability/) is to start from **real failures**, and "real" means your own system and your own incidents. A borrowed eval set measures whether the assistant does the right thing on someone else's system.

### Security: the copied config copied the identity too

A week after the copied assistant was shut down, the DBA team saw, in the audit log of the MCP server, the "platform team incident assistant" querying the payments team's database lock waits in the early morning. The platform team had no incident that night.

The trace led back to this: when the payments team copied the config files, they also copied the MCP connection config and service credentials from [Part 4-2](/en/post/agent/mcp/). Their assistant connected to the DBA's MCP server with the platform team's identity, and the server saw a valid credential. The copied assistant was off, but another test environment was still running with the same config.

This is the situation OWASP ASI03 Identity & Privilege Abuse describes: here "identity" means both the role an agent is given and the credentials that represent it (API keys, OAuth tokens, the agent's user session); inherited credentials can be used to escalate privileges. OWASP specifically points out that an agent without its own independent, managed identity falls into an "attribution gap", where least privilege cannot be applied at all. In this case the audit log named the platform team while the actor was the payments team. What the platform team and the DBA team did:

- **Each assistant has its own identity**: credentials come from each one's own secret management, and the config files hold only references, so copying a config file does not copy a credential
- **The server authorizes by identity**: the MCP specification allows the tools returned by `tools/list` to depend on authorization; the DBA's server lets each caller see only the data it serves, according to the caller's identity
- **Inventory and rotation**: the platform team's service credentials were rotated immediately; the DBA team began comparing the identities in the audit log against actual users every month

### Back to Part 0

At the retrospective in [Part 0](/en/post/agent/what-is-an-agent/), the platform team had imagined an assistant that reads alerts, queries metrics and logs, looks through runbooks, and proposes remediation, with human approval for any operation that touches production. A year later the assistant did that, but it grew in a different way than they had imagined.

What they had imagined was a smart model. In practice, most of the work is outside the model: what a tool returns, when the loop stops, what goes into the context, how to recover from an error, who can approve, which rules must be enforced by code, how you know it is getting better or worse, and where the money goes. Each pattern is the answer to a question raised by one specific incident, and the most important sentence the platform team left the payments team is on the first line of the design document: **a pattern is an answer; first make sure which problem you have.**

## When to use it, and when not to

- **When building an agent from scratch**:
  - Have the eval set and the day-one mandatory rules first, then write the agent
  - Start with a single agent and read-only tools
  - Every pattern you add needs a signal (an event or a number) behind it, and the eval must confirm that it improved the outcome
- **When borrowing from someone else's agent**:
  - Move the problems, not the solutions: look at which problem each of its patterns was added for, and whether you have that problem
  - Do not move the eval set, the lesson store, or the identity in the config
- **When you may not need an agent at all**:
  - Almost all incidents are of one type: a workflow may be enough
  - Questions that a single call plus retrieval can answer: Anthropic also says this is often enough for many applications
- **When to re-evaluate**:
  - The eval failures start to cluster in one class: move to the next stage
  - After adding a pattern the eval did not get better: take it out

## References

- Anthropic, "Building effective agents", 2024-12-19 (find the simplest solution first, add complexity only when needed; trading latency and cost for performance; predictability of workflows; add complexity only when it demonstrably improves outcomes; a single call plus retrieval is often enough): <https://www.anthropic.com/engineering/building-effective-agents>
- Anthropic, "Demystifying evals for AI agents", 2026-01-09 (the later you start, the harder evals are to build; start from real failures): <https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>
- OWASP, ASI03: Identity and Privilege Abuse (OWASP Top 10 for Agentic Applications 2026): <https://genai.owasp.org/agentic-applications-2026/asi03-identity-and-privilege-abuse/>
- MCP Specification 2026-07-28 — Tools (`tools/list` can vary by authorization): <https://modelcontextprotocol.io/specification/2026-07-28/server/tools>
- Claude Code Docs — Best practices (deterministic and non-deterministic instructions): <https://code.claude.com/docs/en/best-practices>
- Further reading: the system-side foundations of the incidents the assistant handles are in Part 6 Reliability of the System Design series: [6-1 Redundancy and Failover](/en/post/systemdesign/redundancy-failover-dr/), [6-2 Timeouts and Retries](/en/post/systemdesign/timeout-retry-backoff/), [6-3 Circuit Breaker](/en/post/systemdesign/circuit-breaker-bulkhead/), [6-4 Rate Limiting](/en/post/systemdesign/rate-limiting/), [6-5 Observability](/en/post/systemdesign/observability/)
- Further reading: Antonio Gulli and Mauro Sauco, *Agentic Design Patterns*, Traditional Chinese edition (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
