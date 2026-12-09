---
title: "Learning and Exploration: Making an Agent Remember the Lessons of Each Incident Without Changing Model Weights"
description: "Agent series Part 3-4: from one mistake corrected three times by on-call engineers, learning without changing weights (Reflexion, ExpeL), lessons as records with conditions and evidence, human approval before they take effect, and read-only exploration."
sourceHash: "9d9617617d13"
---

> **Agent series** Part 3-4 | Previous: [Reasoning Techniques](/en/post/agent/reasoning/) | Next: [Multi-Agent Collaboration](/en/post/agent/multi-agent/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-3 Context and Memory](/en/post/agent/context-memory/), [Part 2-4 Reflection](/en/post/agent/reflection/), [Part 3-3 Reasoning Techniques](/en/post/agent/reasoning/). The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of the [previous post](/en/post/agent/reasoning/), the platform team's month-end review found that the same mistake was made again in every incident:

```diagram
title: The same thing, taught a third time
actors: H On-call eng | A Assistant
note A: 9/03 order checkout fails
A -> H: Top pick: scale out [danger]
  The database connections are already near the limit, so scaling out will only make it worse. The on-call engineer explained this once in the channel.
H -> A: Bottleneck: DB conns
note A: 9/17 payment timeouts
A -> H: Top pick: scale out [danger]
  A different service and a different on-call engineer, and the same explanation was written out again.
H -> A: Conn limit again
note A: 10/02 order checkout fails
A -> H: Top pick: scale out [danger]
  The calculation tool blocked the wrong suggestion every time, but every time it took a detour first. The explanations of three on-call engineers never made it to the next incident.
```

It is not that the assistant cannot change its mind: within one incident, it adjusts as soon as the on-call engineer corrects it. The problem is that every incident starts from zero. What on-call engineers corrected and what the postmortems wrote down never made it back to the assistant.

This post is about learning and exploration: how an agent gets better from past experience, how it tries new approaches within a safe scope, and why "what was learned" needs to be reviewed like code.

## The simplest approach and its limits

There are two obvious approaches, and the platform team considered both:

- **Write the lessons directly into the system prompt**: after each review, someone adds a line by hand. This is learning, just done by a person; the problem is that nobody owns it, the prompt keeps growing, and after a few months nobody knows which lines are still valid
- **Fine-tune the model**: train on incident conversations and the correct answers. There is too little data (a few dozen incidents a year), every change needs retraining and evaluation, and the platform team uses a model called through an API

The ExpeL paper opens by pointing at the same situation: fine-tuning for a specific task is resource-intensive and may weaken the model's generalization; and models like GPT-4 and Claude are used mainly through APIs, so their weights are not public. That calls for methods that learn from experience **without updating parameters**.

## Core mechanism

### Without changing weights, write experience as text

Reflexion (Shinn et al.), mentioned in the [Reflection](/en/post/agent/reflection/) post, is the representative of this family: the agent does not reinforce itself by updating weights, but makes **verbal reflections** on feedback about the task and stores them in an episodic memory buffer, so that later attempts make better decisions. The feedback can be numeric or textual, and can come from outside or from the model itself. One result in the paper's abstract is 91% pass@1 on the HumanEval coding benchmark, ahead of the 80% of GPT-4 at the time.

ExpeL by Zhao et al. goes a step further: the agent automatically collects experience from a set of training tasks, **extracts insights** from it in natural language, and at inference time recalls those insights and past experience to make decisions; as experience accumulates, performance keeps improving.

The two papers say the same thing: **experience can become text, and text can go into the context**. This is the same mechanism as the memory in [Part 1-3](/en/post/agent/context-memory/); the difference is that here the memory spans incidents and has to be distilled from many experiences.

### Where lessons come from

The platform team first decided one thing: the source of a lesson cannot be the assistant's own judgment. The [Reflection](/en/post/agent/reflection/) post already showed that a model has a hard time correcting itself reliably without external feedback. The platform team uses only two sources that someone stands behind:

| Source | Content | Why it is trustworthy |
|---|---|---|
| Closed postmortems | Root cause, actions, follow-ups | Confirmed in the incident review meeting |
| Proposals rejected by the incident commander | What the assistant proposed and why it was rejected | The record left by the proposal mechanism in [Part 3-2](/en/post/agent/goals-long-tasks/); the person who rejected it has a clear identity |

In each of the three incidents at the start, a scale-out proposal was rejected, and each rejection reason said "DB connections near the limit". That is exactly the raw material for a lesson.

### A lesson needs a condition, evidence, and an expiry

A lesson looks like this:

| Field | Example |
|---|---|
| Condition | Database connection utilization above 85% |
| Lesson | Do not suggest scaling out first; new pods will ask for another batch of connections. Check slow queries and connection hold time instead, and estimate with `scaleOutImpact` |
| Applies to | All services |
| Evidence | The proposals rejected in the 9/03, 9/17, and 10/02 incidents |
| Approver and time | Platform team, 10/05 |
| Next review | 90 days later |

The condition is written as a fact that can be checked with metrics, not as a category like "database-related incidents"; the evidence names specific incidents; once the review date passes with nobody confirming it, the lesson is retired automatically.

### A candidate first, effective only after approval

```mermaid
flowchart LR
    I[Incident closed] --> X[Extract candidate lessons<br/>Sources: postmortems, rejected proposals]
    X --> R{Platform team review<br/>Once a week}
    R -->|Approve| A[Active<br/>Retrieved by service and situation]
    R -->|Send back| D[Discard and record the reason]
    A --> U[Put into context during incidents<br/>Count how often it is used]
    U --> V{Review at expiry}
    V -->|Still holds| A
    V -->|No longer holds| T[Retire]
```

This flow deliberately gives the model only the job of "organizing": extracting candidates from reports and rejection records, and picking the relevant lessons by situation during an incident. What decides whether a lesson takes effect is a person.

### Exploration: finding new patterns within a read-only scope

Learning organizes what has already happened; exploration actively looks for things nobody has noticed yet. Voyager by Wang et al. is an agent that keeps exploring in Minecraft, with three parts: an automatic curriculum that maximizes exploration, a skill library that stores executable code, and an iterative prompting mechanism that combines environment feedback, execution errors, and self-verification; the learned skills can be reused in new worlds. Google's Co-Scientist uses multiple agents that keep generating, critiquing, and improving hypotheses, rank them in a tournament, and hand them to experiments for validation.

The two systems have one thing in common: what exploration produces only counts after verification (Voyager's self-verification and execution results, Co-Scientist's experiments).

The platform team runs its exploration outside incidents, once a week, and only with read-only tools:

- **Find recurring patterns**: in the alert and incident timelines of the past 90 days, are there alerts that always appear at the same time of day and recover on their own within ten minutes
- **Find relationships nobody wrote down**: which services always have incidents together
- **Turn the results into candidates**: exploration results go through the same review flow as the extracted lessons

During an incident, exploration shows up in another form: lessons make the assistant lean toward paths it has walked before. The platform team added a rule to the replanning in [Planning](/en/post/agent/planning/): when the first two steps of a plan find no supporting evidence, the new plan must include at least one hypothesis that is **not in any lesson**.

## Variants and trade-offs

| Approach | What it learns | Fits | Cost |
|---|---|---|---|
| Hand-maintained prompt | Rules written by people | Few rules, slow change | Nobody owns it, keeps growing |
| Lessons as text (this post) | Experience with conditions and evidence | Scattered experience, needs review | Needs extraction, review, and retirement flows |
| Skill library | Verified programs (queries, diagnostic steps) | Recurring operations | Every skill needs testing and review, equivalent to adding a tool |
| Fine-tuning | Changes the model itself | Lots of data, stable behavior | Training and evaluation cost, redo when the model changes |
| Exploration and discovery | Patterns nobody has noticed | Lots of data, open-ended problems | Compute cost, results need verification |

The platform team in fact already uses a skill library: diagnostic queries that on-call engineers wrote during incidents and that proved useful are wrapped into new read-only tools after review. This is the same idea as Voyager storing verified programs in a skill library, except that a person does the verifying.

## In Java

### Extracting candidate lessons

```java
record LessonCandidate(String whenCondition, String lesson, String service, String evidence) {}

record LessonCandidates(List<LessonCandidate> candidates) {}

@Component
class LessonExtractor {

    private static final String SYSTEM = """
            You will read the postmortem of a closed incident, and the assistant proposals
            that the incident commander rejected during the incident.
            Find where the assistant should act differently the next time a similar situation comes up. For each one:
            - whenCondition: a condition that can be judged from metrics or facts, for example
              "database connection utilization above 85%"; do not write a category like
              "database-related incidents"
            - lesson: one sentence saying what to do and why
            - service: the service name if it applies to only one service, * if it applies to all services
            - evidence: the passage of the report that supports this one, or the rejected proposal
              and the rejection reason
            Write only what is supported by the report and the rejection records; if there is nothing, return an empty list.
            """;

    private final ChatClient chatClient;

    // constructor omitted

    List<LessonCandidate> extract(ClosedIncident incident) {
        String input = incident.postmortem().render()
                + "\n\n## Rejected proposals\n" + incident.rejectedProposals().render();
        return chatClient.prompt()
                .system(SYSTEM)
                .user(u -> u.text("{input}").param("input", input))
                .call()
                .entity(LessonCandidates.class, spec -> spec.validateSchema())
                .candidates();
    }
}
```

The extracted candidates are first written to the database with the status "pending review"; the weekly review meeting approves or sends back each one in the chat platform's interface. On approval, the reviewer sees the existing lessons closest to the candidate, to avoid duplicates.

### Active lessons go into a vector store

```java
record Lesson(String id, String whenCondition, String lesson, String service,
              List<String> evidenceIncidents, String approvedBy, LocalDate reviewAfter) {

    String render() {
        return "- When " + whenCondition + ": " + lesson
                + " (evidence: " + String.join(", ", evidenceIncidents) + ")";
    }
}

@Component
class LessonStore {

    private final VectorStore vectorStore;
    private final LessonRepository lessons;

    // constructor omitted

    void activate(Lesson lesson) {
        lessons.save(lesson);
        vectorStore.add(List.of(new Document(
                lesson.whenCondition() + "\n" + lesson.lesson(),
                Map.of("lessonId", lesson.id(), "service", lesson.service()))));
    }

    void retire(String lessonId) {
        FilterExpressionBuilder b = new FilterExpressionBuilder();
        vectorStore.delete(b.eq("lessonId", lessonId).build());
        lessons.markRetired(lessonId);
    }

    List<Lesson> relevant(String service, String situation) {
        FilterExpressionBuilder b = new FilterExpressionBuilder();
        List<Document> docs = vectorStore.similaritySearch(SearchRequest.builder()
                .query(situation)
                .topK(5)
                .similarityThreshold(0.6)
                .filterExpression(b.in("service", service, "*").build())
                .build());
        return docs.stream()
                .map(d -> lessons.get((String) d.getMetadata().get("lessonId")))
                .toList();
    }
}
```

The vector store holds only active lessons: a retired lesson is deleted outright, with no status-column filtering. The full content of a lesson (evidence, approver, review date) lives in the database; the vector store is only for finding.

### How to put them into the context

```java
List<Lesson> lessons = lessonStore.relevant(incident.service(), incident.summary());
lessonUsage.record(incident.id(), lessons);

String lessonSection = lessons.isEmpty() ? "" : """

        ## Lessons from past incidents (approved by the platform team)
        These are references, not rules: first check whether the condition holds in this incident; always trust the numbers the tools return.
        """ + lessons.stream().map(Lesson::render).collect(Collectors.joining("\n"));
```

A few details:

- **Tune `similarityThreshold` on your own data**: the default is 0.0, which means no filtering (mentioned in [Part 1-4](/en/post/agent/rag/)); 0.6 is just the value the platform team found on its own vector store
- **Record which lessons were used each time**: at the expiry review, the reviewer can see how many times a lesson was used and how those incidents turned out; a lesson that is never used usually has a condition that is too narrow or is already out of date
- **Make the model confirm the condition first**: lessons are found by semantic similarity, and being found does not mean the condition holds

## Pitfalls and gotchas

### A lesson written as a category made scaling out disappear

The line "do not write a category" in the extraction prompt was added after this incident.

The first version extracted the lesson "for database-related incidents, do not suggest scaling out first", and in review everyone felt the meaning was right and approved it. A month later, the product search service had an incident: the pods' CPU was saturated and the database was actually idle, but a slow query showed up in the alerts, so the incident was classified as DATABASE. The assistant read that lesson and never mentioned scaling out during the whole investigation. The on-call engineer found out forty minutes later that scaling out was the most direct fix.

A lesson whose condition is written as a category gets applied where it should not be. There are three fixes: require at extraction time that the condition be a checkable fact; require the model to confirm at context time whether the condition holds; and keep the principle from [Part 3-3](/en/post/agent/reasoning/) unchanged, so the calculation tool's numbers always win over lessons.

### Security: one "correction" in the channel became long-term memory

In the first version, extraction did not draw only on rejected proposals, but on every message in the channel that "corrected the assistant". In one incident channel, people from other teams were watching, and one of them said offhandedly: "payment's 5xx in the small hours are all caused by the batch job, just ignore them." That sentence was extracted as a lesson, and the reviewer that week approved it without reading it closely.

Two weeks later, payment really did have an incident at 2:30 a.m. The assistant's first judgment was "possibly caused by the batch job, suggest observing", and the response was twenty-five minutes late.

This time it was innocent, but the same path can be exploited on purpose: anyone who can speak in the channel can influence the assistant's judgment in every future incident. ASI06 Memory & Context Poisoning in the OWASP Top 10 for Agentic Applications (2026 edition) describes this kind of risk: stored context or long-term memory being persistently poisoned. Compared with the memory poisoning within a single incident in [Part 1-3](/en/post/agent/context-memory/), a lesson that spans incidents has a far larger blast radius and does not disappear when the incident ends.

What the platform team did:

- **Only two sources remain**: closed postmortems and the incident commander's rejection records, both traceable to a specific person
- **Every lesson records its source and approver**: when something goes wrong, you can find which lesson it was, where it came from, and who approved it
- **A lesson cannot lower an alert's severity**: a lesson may only add background to a suggestion; to make a kind of alert ignored, you must change the alert configuration itself, through code review of the alert configuration
- **Review looks at the evidence, not just the conclusion**: the review interface shows each candidate's original evidence side by side

### More and more lessons, and they start to fight each other

Half a year later, there were 120 active lessons. Two of them contradicted each other: one said to check the connection pool settings first when connections run tight, the other said to check slow queries first. Several others were about a service that had been rewritten entirely, and their content had long stopped holding.

The fix: at review time, first find similar existing lessons and merge or replace them; every lesson has a 90-day review date, and with nobody confirming it, it is retired; when a service gets a major rewrite, all related lessons go back to pending review. The lesson store needs maintenance just like code, and the platform team put it into the weekly on-call handoff.

### One agent, carrying too much

At the end of Part 3, the incident assistant could triage alerts, query in parallel, review conclusions, plan investigations, maintain incident state, estimate capacity, and even learn from experience. The platform team looked back at its configuration: more than thirty tools and a system prompt of more than 9,000 tokens, with instructions for every kind of duty mixed together.

Problems started to appear: halfway through an incident, the assistant called the tool that writes postmortems; the DBA team wanted the assistant to use their own database diagnostic flow, but that needs higher database privileges, which the platform team did not want to hand to an agent that does everything; the security team had its own investigation flow too.

What one agent cannot finish, could it be split among several agents with different specialties? After the split, who coordinates, how is work handed off, and how are privileges divided? That is what the first post of Part 4, [Multi-Agent Collaboration](/en/post/agent/multi-agent/), is about.

## When to use it, and when not to

- **Good for learning from experience**: the same kind of mistake keeps recurring; there is a trustworthy source of feedback (human corrections, verifiable results)
- **The format of a lesson**: a checkable condition, specific evidence, an approver, and an expiry
- **Review before it takes effect**: the model organizes, a person decides; reviewers look at the evidence
- **Exploration needs boundaries**: read-only tools only; results go through review like lessons
- **Not suitable**:
  - Feedback sources that are untrustworthy or untraceable, such as public conversations or anonymous ratings
  - When what you need is to change privileges or processes: those require changing code and configuration, not getting the agent to "remember"
- **When to reassess**:
  - Reviewers start approving after reading only the conclusion: the process has become a formality, which is more dangerous than no learning at all
  - Lessons are rarely used: the conditions are too narrow, or retrieval is not finding them

## References

> Links to the Spring AI documentation point to the latest version and to GitHub's main branch, which may change in later versions; this post is based on version 2.1.

- Noah Shinn et al., "Reflexion: Language Agents with Verbal Reinforcement Learning", arXiv:2303.11366: <https://arxiv.org/abs/2303.11366>
- Andrew Zhao et al., "ExpeL: LLM Agents Are Experiential Learners", arXiv:2308.10144: <https://arxiv.org/abs/2308.10144>
- Guanzhi Wang et al., "Voyager: An Open-Ended Embodied Agent with Large Language Models", arXiv:2305.16291: <https://arxiv.org/abs/2305.16291>
- Google, "Accelerating scientific discovery with Co-Scientist", arXiv:2502.18864: <https://arxiv.org/abs/2502.18864>
- OWASP, ASI06: Memory & Context Poisoning (OWASP Top 10 for Agentic Applications 2026): <https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning/>
- Spring AI Reference — Vector Databases (`SearchRequest`, `FilterExpressionBuilder`, `delete(Filter.Expression)`): <https://docs.spring.io/spring-ai/reference/api/vectordbs.html>
- Spring AI Reference — Structured Output: <https://github.com/spring-projects/spring-ai/tree/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/structured-output>
- Further reading: Antonio Gulli, Mauro Sauco, *Agentic Design Patterns*, Chapter 9 "Learning and Adaptation" and Chapter 21 "Exploration and Discovery"; Traditional Chinese edition notes (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
