---
title: "Prompt Chaining: Splitting One Unwritable Prompt into Steps You Can Check"
description: "Agent series Part 2-1: starting from a draft incident report that wrote a wrong guess as the root cause, how prompt chaining splits the work into steps, hands off structured data between them, checks each gate in code, and stops for a human when a step fails."
sourceHash: "4a28d7ec6afa"
---

> **Agent series** Part 2-1 | Previous: [Retrieval with RAG](/en/post/agent/rag/) | Next: [Routing](/en/post/agent/routing/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 0 What Is an Agent](/en/post/agent/what-is-an-agent/). The story continues from [Part 1-4 Retrieval with RAG](/en/post/agent/rag/); skip it if you only want the concepts. The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of [the previous post](/en/post/agent/rag/), the platform team found that retrieval quality was stuck on the reports themselves: half of the incident reports had no root cause, and some said only "restarted, back to normal". They decided to have the assistant draft a report from the incident timeline after each incident, and hand it to the on-call engineer to edit.

The first draft was for the checkout reconciliation batch incident from the start of [the previous post](/en/post/agent/rag/):

```diagram
title: An incident report written by one prompt
actors: H On-call eng | S Assistant app | M Model
H -> S: Draft the report
  03:10 The checkout timeout errors have been gone for over ten minutes, and the on-call engineer asks the assistant to draft a report from the report template.
S -> M: One big prompt
  One prompt holds the six sections of the report template, the incident timeline, and more than a hundred messages from the channel, and asks for everything in one go.
M --> S: A fluent draft
note M: Root cause: payment provider unstable [danger]
  The draft reads as complete, but the root cause is the payment provider. That was the assistant's first guess at 02:15, raised many times in the chat and ruled out later.
S --> H: Draft
pause H: Checks it against the timeline
  The engineer also finds two more problems: the "follow-ups" section is missing entirely, and the summary says the mitigation was at 02:20 while the timeline says 02:52.
H -> S: 40 minutes of edits [danger]
  Longer than writing it from scratch.
```

Every sentence in the draft looks reasonable on its own. The problem is that nobody can tell which step went wrong: did it treat a guess as a fact while reading the timeline, pick the wrong evidence while writing the root cause, or copy the wrong time while writing the summary? The whole draft is a single output, so the only option is to re-read all of it.

This post is about prompt chaining: split a big task into a fixed set of steps, give each step one job, and have code check between the steps. It is the first workflow pattern in Part 2: code decides the flow, and the model handles only some of the steps.

## The simplest approach and its limits

Before splitting into steps, the platform team first tried to write that one prompt better. This is not a detour: Claude's prompting guide notes that with adaptive thinking, current models can do most multi-step reasoning in a single call; splitting into several API calls is mainly worth it when you need to **inspect intermediate results** or **enforce a specific flow structure**.

They added a few rules: "the root cause may only be based on confirmed facts on the timeline", "every section must be written; write 'None' when there is nothing", and "times always follow the timeline". The second draft was much better, but three problems remained:

- **Wrong, and no way to tell where**: the root cause was still occasionally wrong, but they could not see which facts the model had "decided on", only the final conclusion
- **No place for code**: checks like "times must match the timeline" and "no passwords may appear" are fast and exact in code, but a single call has nowhere to put code
- **One rule changed, the whole thing re-read**: every prompt tweak meant re-checking all six sections

These three are exactly what splitting into steps solves.

## Core mechanism

### A series of calls, with gates in between

In "Building effective agents", Anthropic defines prompt chaining as decomposing a task into a sequence of steps, where each LLM call processes the output of the previous one; you can add programmatic checks (which they call a gate) at any intermediate step to make sure the process is still on track. It fits work that can be cleanly decomposed into **fixed subtasks**, and it trades latency for accuracy: each call becomes an easier task.

An earlier source of the idea is "AI Chains" by Wu et al., published at CHI 2022. They made one step's output the next step's input, and in a user study with 20 participants found that chaining not only improved the quality of the results but also markedly improved the system's transparency and controllability. One observation matters especially to engineers: users **tested a single segment of the chain on its own**, like writing a unit test, to find the cause of an unexpected output.

### The platform team's report chain

They split the report drafting into four steps, one of which uses no model at all:

```mermaid
flowchart LR
    IN[Timeline<br/>channel chat] --> A[1 Extract facts<br/>model]
    A --> GA{Gate<br/>time, kind}
    GA --> B[2 Find root cause<br/>model]
    B --> GB{Gate<br/>evidence, ruled out}
    GB --> C[3 Write sections<br/>model]
    C --> GC{Gate<br/>sections, time}
    GC --> D[4 Mask sensitive data<br/>code]
    D --> OUT[Draft]
    GA -.fail.-> H[Stop and<br/>hand to a human]
    GB -.fail.-> H
    GC -.fail.-> H
```

1. **Extract facts**: read the timeline and the chat, list every event, and label each with a time and a kind: confirmed fact, hypothesis, or action. This is the only step that reads the raw chat
2. **Find root cause**: read only the fact list from step 1, write the root cause, cite which facts serve as evidence, and say for each hypothesis whether it was ruled out or is still unresolved
3. **Write sections**: read the fact list and the root cause, and write the sections according to the template
4. **Mask sensitive data**: use code to find passwords, tokens, and emails, and replace them with masks

The problems in that first draft each have a gate in this chain that blocks them: "payment provider unstable" is labeled a hypothesis in step 1; the gate for step 2 requires that evidence be confirmed facts only, and that every hypothesis say whether it was ruled out; the gate for step 3 checks that every time in the text appears in the fact list.

### Hand off structured data between steps

A chain is only as reliable as the data passed between its steps. If step 1 outputs a block of prose, step 2 has to understand it all over again, and code cannot check it. The platform team made every step output a fixed structure (a Java record), so what gets handed off is fields, not an essay:

```text
F3  2026-11-12T02:15+08:00  HYPOTHESIS  checkout calls to the payment provider time out
F5  2026-11-12T02:50+08:00  CONFIRMED   after the reconciliation batch started at 02:00, the checkout connection pool was full at 30/30
F6  2026-11-12T02:52+08:00  ACTION      paused the reconciliation batch (approved by the on-call engineer)
```

With fields, a gate is ordinary code: can the time be parsed, does it fall within the incident window, is every ID the root cause cites `CONFIRMED`.

### When a gate fails

Once a gate blocks, there are three options, and the platform team uses them in this order:

- **Retry once with the error**: append the problems the gate found to the prompt and run the step again, like the error messages in [Part 1-1](/en/post/agent/tool-use/) that the model can understand
- **Stop and hand to a human**: if it still fails after the retry, stop at that step and give the intermediate results completed so far to the on-call engineer. The intermediate results are useful in themselves: a cleaned-up fact list is much easier to fix than a complete but wrong draft
- **Never quietly continue**: the point of a gate is to stop errors. If a wrong input flows on to the next step, every later step builds on it

## Variants and trade-offs

| Approach | Fits | Cost |
|---|---|---|
| A single call | The task is simple, or the model can do it in one pass | Intermediate results are invisible, and code has nowhere to go |
| A fixed chain | The steps can be listed in advance, and the intermediate results need checking | More calls, so more latency and cost |
| A chain with conditional branches | A failed gate needs a correction route | The flow gets complex, and there are more paths to test |
| Agent | The steps depend on the situation | Unpredictable and hard to verify step by step ([Part 0](/en/post/agent/what-is-an-agent/)) |

A few common combinations:

- **A different model for each step**: extracting facts is extraction work, so a smaller, cheaper model will do; finding the root cause needs reasoning, so use the strongest model
- **A model as the gate**: some checks cannot be written as code, such as "is the root cause description really supported by the evidence". Claude's prompting guide notes that the most common chain is self-correction: generate a draft, have the model review it against criteria, then revise based on the review. [Part 2-4 Reflection](/en/post/agent/reflection/) covers this in detail
- **Gates the framework provides**: whether the output matches a schema can be left to the framework (next section); only semantic checks need to be written yourself

## In Java

### The output structure of each step

```java
enum FactKind { CONFIRMED, HYPOTHESIS, ACTION }

record Fact(String id, String at, FactKind kind, String statement) {}

record IncidentFacts(List<Fact> facts) {

    Map<String, Fact> byId() {
        return facts.stream().collect(Collectors.toMap(Fact::id, Function.identity()));
    }

    String render() {
        return facts.stream()
                .map(f -> "%s  %s  %s  %s".formatted(f.id(), f.at(), f.kind(), f.statement()))
                .collect(Collectors.joining("\n"));
    }
}

record RuledOut(String factId, String reason) {}

record RootCause(String statement, List<String> evidence, List<RuledOut> ruledOut, List<String> unresolved) {

    String render() {
        return "Root cause: " + statement + "\nEvidence: " + evidence + "\nRuled out: " + ruledOut + "\nUnresolved: " + unresolved;
    }
}

record ReportSections(String summary, String impact, String timeline,
                      String rootCause, String resolution, String followUps) {}
```

### The chain itself

```java
@Service
class PostmortemDrafter {

    private final ChatClient chatClient;
    private final IncidentTimeline timeline;
    private final IncidentChannel channel;
    private final SecretRedactor redactor;

    // constructor omitted

    PostmortemDraft draft(Incident incident) {
        String materials = redactor.redact(
                "<timeline>\n" + timeline.render(incident.id()) + "\n</timeline>\n"
                + "<chat>\n" + channel.transcript(incident.id()) + "\n</chat>");

        try {
            IncidentFacts facts = step("Extract facts", EXTRACT_FACTS, materials,
                    IncidentFacts.class, f -> FactChecks.check(f, incident));

            RootCause rootCause = step("Find root cause", FIND_ROOT_CAUSE, facts.render(),
                    RootCause.class, rc -> RootCauseChecks.check(rc, facts));

            ReportSections sections = step("Write sections", WRITE_SECTIONS,
                    facts.render() + "\n\n" + rootCause.render(),
                    ReportSections.class, s -> SectionChecks.check(s, facts));

            return PostmortemDraft.ready(redactor.redact(sections));
        } catch (ChainStepFailed failed) {
            return PostmortemDraft.needsHuman(failed.step(), failed.problems(), failed.lastOutput());
        }
    }

    private <T> T step(String name, String system, String input, Class<T> type,
                       Function<T, List<String>> check) {
        T output = call(system, input, type);
        List<String> problems = check.apply(output);
        if (problems.isEmpty()) {
            return output;
        }
        T retried = call(system, input + "\n\nThe previous output had these problems, please fix them:\n- "
                + String.join("\n- ", problems), type);
        List<String> remaining = check.apply(retried);
        if (!remaining.isEmpty()) {
            throw new ChainStepFailed(name, remaining, retried);
        }
        return retried;
    }

    private <T> T call(String system, String input, Class<T> type) {
        return chatClient.prompt()
                .system(system)
                .user(u -> u.text("{input}").param("input", input))
                .call()
                .entity(type, spec -> spec.validateSchema());
    }
}
```

A few details:

- **`validateSchema()` handles format, gates handle semantics**: Spring AI 2.1's `validateSchema()` checks the output against the JSON schema derived from the record, and on a mismatch it appends the errors to the prompt and calls again, by default up to 3 more times. It guarantees the object has the right shape, but it does not know a rule like "the root cause cannot cite a hypothesis"; that is the gate's job
- **Raw data goes only into the first step**: step 2 reads only the fact list, and step 3 reads only the fact list and the root cause. The later the step, the less input it gets and the more structured that input is
- **Mask twice**: once before sending to the model, and once more before publishing (the reason is in the pitfalls below)
- **Pass input as a parameter**: chat content may contain curly braces, so it goes in through the `{input}` parameter and is never treated as part of the prompt template

### Gates are ordinary code

```java
final class RootCauseChecks {

    static List<String> check(RootCause rootCause, IncidentFacts facts) {
        Map<String, Fact> byId = facts.byId();
        List<String> problems = new ArrayList<>();

        for (String id : rootCause.evidence()) {
            Fact fact = byId.get(id);
            if (fact == null || fact.kind() != FactKind.CONFIRMED) {
                problems.add("Root cause evidence " + id + " is not a confirmed fact; cite CONFIRMED facts only");
            }
        }

        Set<String> accounted = new HashSet<>(rootCause.unresolved());
        rootCause.ruledOut().forEach(r -> accounted.add(r.factId()));
        facts.facts().stream()
                .filter(f -> f.kind() == FactKind.HYPOTHESIS && !accounted.contains(f.id()))
                .forEach(f -> problems.add("Hypothesis " + f.id() + " (" + f.statement() + ") is not marked as ruled out or unresolved"));

        return problems;
    }
}
```

The error messages are written for the model and for people: on a retry they are appended to the prompt, and when the chain stops they appear in the message handed to the on-call engineer.

## Pitfalls and gotchas

### Step 3 read the raw chat, and the guesses came back

In the first version of the chain, step 3 got the whole chat in addition to the fact list, on the grounds that it would "make the report's wording closer to what happened". Then one report's "impact" section said "multiple customers reported payment failures". That sentence came from an unverified secondhand remark in the chat, and the fact list did not contain it at all.

The gate could not catch it: the sentence has no time and is not a root cause. The fix was to remove the raw chat from step 3. The lesson: **give each step only what it needs to do its job**. Extra data does not make it more accurate; it only lets what the earlier gates blocked slip back in from the side.

### A gate too strict, and half the reports stopped at step 1

The gate for step 1 originally required every event's time to fall within the incident window. In the first week after launch, 40% of reports stopped at step 1: the reconciliation batch had gone live two days before the incident, so its time was outside the incident window, yet it was the key background for the root cause.

The cost of a gate that is too strict is that people start ignoring it. They changed it to check only "no later than the end of the incident", and started recording the pass rate of every gate. When a gate's pass rate suddenly drops, it is usually not that the model got worse, but that the gate or the template needs adjusting.

### Security: a database password showed up in the draft

In one incident, so a colleague could help confirm something, the on-call engineer pasted a JDBC connection string containing a username and password into the incident channel. Step 1 turned it into an action, and step 3 wrote it into the "resolution" section.

That report nearly got published to the wiki, and reports on the wiki get indexed by the index from [the previous post](/en/post/agent/rag/), after which anyone searching for connection pool problems might see it. The OWASP Top 10 for LLM Applications 2025 lists this kind of risk as LLM02:2025 Sensitive Information Disclosure.

What the platform team did:

- **Masking is done in code, once at each end of the chain**: mask before sending to the model so the password is not sent to the model provider; mask again before publishing to catch versions the model assembled or rewrote
- **Masking is not left to the model**: an instruction like "do not output passwords" can be ignored, and a regular expression cannot
- **A leak means rotating the password**: masking only stops it from spreading; a password that was already pasted into the channel has to be treated as leaked

### Trying to apply the same chain to every alert

Once the report chain was stable, the platform team wanted to rewrite the first round of investigation when an alert comes in the same way: check metrics, check deployments, check logs, write a summary, four steps in one chain.

Problems showed up quickly. A certificate expiry alert does not need a deployment check, but it ran that step anyway; a rule added to the prompt to make summaries of database alerts more accurate made summaries of traffic spike alerts worse. This is exactly what Anthropic mentions when describing the next pattern: without routing, optimizing for one kind of input can hurt performance on others.

Different kinds of alerts need different chains. Deciding the kind first and then handing off to the matching flow is the topic of the next post, [Routing](/en/post/agent/routing/).

## When to use it, and when not to

- **Try a single call first**: if the model can do it in one pass and you do not need to check intermediate results, do not split
- **Use chaining**: when the steps can be listed in advance and you need to see or check the intermediate results, or need to insert code between steps (validation, transformation, masking)
- **Do not use chaining**: when what to do next depends on the result of the previous step and the steps cannot be listed in advance; that is an agent's job
- **Watch the latency**: every extra step is an extra call. An incident report is not urgent and can be slow; anything the on-call engineer is waiting on needs to be costed out
- **When to reevaluate**:
  - A gate's pass rate is low: check the gate and the template before suspecting the model
  - You switched to a stronger model: try merging two steps back into one, to save a call
  - The chain starts to grow many conditional branches: consider splitting it into several chains and routing between them with [Routing](/en/post/agent/routing/)

## References

> Links to the Spring AI documentation point to the latest version and to the GitHub main branch, which may change in later versions; this post follows version 2.1.

- Anthropic, "Building effective agents", 2024-12-19: <https://www.anthropic.com/engineering/building-effective-agents> (the definition of prompt chaining, gates, trading latency for accuracy; optimizing for one kind of input under routing affects others)
- Anthropic, Claude Prompting best practices — Chain complex prompts: <https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices> (multi-step reasoning can mostly be done in a single call; split only when you need to inspect intermediate results or enforce a flow; self-correction chains)
- Tongshuang Wu, Michael Terry, Carrie J. Cai, "AI Chains: Transparent and Controllable Human-AI Interaction by Chaining Large Language Model Prompts", CHI 2022, arXiv:2110.01691: <https://arxiv.org/abs/2110.01691>
- Spring AI — Structured Output, Schema Validation & Self-Correction: <https://github.com/spring-projects/spring-ai/tree/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/structured-output> (`entity(...)`, `validateSchema()`, `StructuredOutputValidationAdvisor`)
- OWASP, LLM02:2025 Sensitive Information Disclosure: <https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/>
- Further reading: Antonio Gulli, Mauro Sauco, *Agentic Design Patterns*, Chapter 1 "Prompt Chaining", Traditional Chinese edition (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
