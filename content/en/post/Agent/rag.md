---
title: "Retrieval with RAG: Finding the Incident Report That Actually Matches Among Two Hundred"
description: "Agent series Part 1-4: starting from a 2 a.m. incident where similarity search returned the wrong reports, this post covers RAG chunking, embeddings, BM25 hybrid retrieval, and rank fusion, compares a fixed pipeline with agent-driven retrieval, and adds permission filtering."
sourceHash: "87c8a36cdbcc"
---

> **Agent series** Part 1-4 | Previous: [Context and Memory](/en/post/agent/context-memory/) | Next: [Prompt Chaining](/en/post/agent/prompt-chaining/) | [Series map](/en/post/agent/what-is-an-agent/#series-map)
>
> Read first: [Part 1-1 Tool Use](/en/post/agent/tool-use/) and [Part 1-3 Context and Memory](/en/post/agent/context-memory/). The example code follows the official Spring AI 2.1 documentation and was not run; the platform team and the incident assistant are a fictional scenario that runs through the whole series.

## Scenario and problem

At the end of the [previous post](/en/post/agent/context-memory/), the platform team wanted the assistant to consult past incident reports, but more than two hundred reports cannot all fit in the context. They built a first version of similar-incident search: convert each report to a vector and store it, and when an alert arrives, use the alert text to find the three most similar reports and put them in the investigation's context.

In the second week after launch, at 2 a.m., the feature was used in earnest for the first time:

```diagram
title: None of the top three reports was the right one
actors: H On-call eng | A Assistant | R Report archive
A -> R: Find similar
  02:15 Timeout errors on checkout surge, and the log is full of HikariPool-1 - Connection is not available. The assistant runs a similarity search on the archive using the alert summary and the error message.
R --> A: Top 3: payment
  All three results are incidents where checkout timed out calling a third-party payment provider; their wording is closest to this one. Last month's connection pool incident on order ranked 11th and did not make it into the context.
A --> H: Check provider [danger]
  Following the mitigations in those three reports, the assistant suggests first checking the payment provider's status.
pause H: Check status page, contact provider
  The on-call engineer spends twenty minutes confirming that payments are fine.
H -> R: Searches HikariPool by hand
R --> H: order pool incident [ok]
  Searching directly for HikariPool from the error message, the first hit is last month's order incident: a batch job filled the connection pool overnight, and the fix was to pause the schedule.
note H: 02:50 Finds the reconciliation batch job [ok]
  checkout also has a newly deployed reconciliation batch job that runs overnight. After it is paused, the timeout errors disappear within five minutes.
```

Looking back, the answer was in the archive all along, with the error message matching word for word. The on-call engineer used the plainest keyword search and found it at once; the assistant used the "smarter" semantic search and found three reports with similar wording and completely different causes.

This post is about knowledge retrieval (Retrieval-Augmented Generation, RAG): how to find, in a pile of documents, the passages that are really relevant to the problem at hand, put them in the context, and have the model answer from them.

## The simplest approach and its limits

Before reaching for a vector database, the platform team had actually tried three simpler approaches:

- **Put everything in the context**: when the knowledge base is small, this is the right answer. In its post introducing Contextual Retrieval, Anthropic says outright that if the knowledge base is under 200,000 tokens (about 500 pages), you can put the whole thing in the prompt without RAG, and use prompt caching to cut cost and latency. But two hundred reports at about two thousand tokens each add up to more than 400,000 tokens, and even if they fit, the [previous post](/en/post/agent/context-memory/) showed that the longer the context, the less reliable it gets
- **Filter by service name**: the approach at the end of the previous post. The payment service alone has forty reports, and the report that mattered this time belongs to another service, order
- **Keyword search on the wiki**: this is what the on-call engineer used, and it is very precise for proper nouns like `HikariPool`. But different people word the same thing differently in their reports: "connection pool depleted", "could not get a DB connection", "connection pool exhausted". Search with one of these and you miss the other two

That last point is exactly the problem semantic search is meant to solve, and the reason they built the first version. But the first version used only semantic search, and in doing so gave up the one thing keyword search does best.

## Core mechanism

### Retrieve, insert, generate

The name RAG comes from the 2020 NeurIPS paper by Lewis et al. They call the knowledge a model remembers in its parameters parametric memory, and an external, queryable document index (a vector index of Wikipedia in the paper) non-parametric memory, and let the model use both when generating. The paper also points out two problems with parametric memory alone: it is hard to say where an answer came from, and hard to update the knowledge. Both matter to the incident assistant: a suggestion should say "based on which report", and reports are added every week.

The flow has two phases:

- **Indexing (offline)**: split documents into pieces (chunks), turn each chunk into a vector with an embedding model, and store the vectors in a vector database
- **Querying (online)**: turn the question into a vector too, find the few nearest chunks, and put them in the prompt together with the question

An embedding places texts with similar meanings close together in vector space, so "connection pool exhausted" and "could not get a DB connection" can be found from each other even with no words in common. Vector databases usually speed this up with an approximate nearest neighbor index such as HNSW: it organizes vectors into a multi-layer proximity graph and narrows in layer by layer from the top, trading a little accuracy for search time close to logarithmic.

### Why semantic search got it wrong

Back to the opening. This alert said "checkout timeout errors surge" plus one line of Hikari error message. In vector space, what stands out is the topic: "checkout" and "timeout", and the three payment-timeout reports are the most similar to it on those topics. For an exact string like `HikariPool-1 - Connection is not available`, the embedding only picks up a vague signal that it has something to do with database connections.

Anthropic makes the same point in the same post: embeddings are good at capturing semantic relationships but can miss exact matches that matter, while BM25, a ranking function based on lexical matching, is especially effective for unique identifiers and technical terms.

BM25 builds on TF-IDF: the more often a term appears in this document and the rarer it is across the whole collection, the higher the score; on top of that come document length normalization and a saturation function so that term frequency does not add score without limit. `HikariPool` appears in only a handful of the two hundred reports, so its weight is high, which is why the engineer hit the right report at once. For full-text search engines such as Elasticsearch and OpenSearch, the default relevance ranking is BM25.

### Hybrid retrieval and rank fusion

Each of the two retrieval methods has blind spots, so the approach is to query both and merge the results. The catch is that the two scores cannot be added directly: BM25 scores have no upper bound, while vector similarity usually falls between 0 and 1.

A common solution is Reciprocal Rank Fusion (RRF), from the 2009 SIGIR paper by Cormack et al. It ignores scores and looks only at ranks:

```text
score(d) = Σ 1 / (k + rank_i(d))      summed over every ranking i, k = 60
```

A document ranked high in both lists gets a high score; one that appears in only one list still has a chance. The paper fixed k at 60 after preliminary experiments and never tuned it again, and in practice most people simply keep it.

Applied to the opening example: the order connection pool report ranks 11th in semantic search and 1st in keyword search; the three payment reports rank in the top three in semantic search but are not near the top in keyword search (none of them contains HikariPool). After fusion, the order report is ranked first.

### Keep the context when chunking

The unit of retrieval is a chunk, not a whole report. If chunks are too large, one chunk mixes several topics and its vector gets blurry; if they are too small, a chunk loses its context. A section of an incident report might read only:

```text
Mitigation: pause the schedule; report queries read from the read replica.
```

Read alone, this does not say which service, what cause, or when. Anthropic's Contextual Retrieval addresses exactly this: before indexing, have a model write a 50 to 100 token description for each chunk that places it within the whole document, prepend it to the chunk, and then build the embedding and BM25 index. In their experiments (top 20 chunks), contextual embeddings alone reduced the retrieval failure rate by 35%, adding contextual BM25 reduced it by 49%, and adding reranking reduced it by 67%.

Incident reports have a fixed format, so the platform team used a cheaper approach: chunk by section and prepend to each chunk a header built from the report's fields, with no extra model call:

```text
[INC-1027 | order | 2026-10-26 | root cause: report job filled the connection pool | section: Mitigation]
Mitigation: pause the schedule; report queries read from the read replica.
```

Only documents with no fixed format (design docs, meeting notes) need a model to write that description.

### Fixed pipeline, or leave it to the agent

Everything above is about "how to find". There is another question: "who decides whether to search, and what to search for":

- **Fixed-pipeline RAG**: every time, retrieve first with the user's question, then put the results in the prompt. The first version worked this way, using the alert text as the query
- **Agent-driven RAG**: make retrieval a tool ([Part 1-1](/en/post/agent/tool-use/)), and let the model decide whether to search, what words to search with, and whether to rephrase and search again

What the engineer did in the opening was the second kind: the first query found nothing, so they searched again with the most distinctive word in the error message. A fixed pipeline cannot do that; it runs the same query once. The cost is a few more loop iterations, and the budgets from [Part 1-2](/en/post/agent/agent-loop/) apply just the same.

```mermaid
flowchart LR
    Q[Model decides the query] --> V[Vector search<br/>top 30 chunks]
    Q --> K[BM25 search<br/>top 30 chunks]
    P[Permission filter<br/>decided by code] --> V
    P --> K
    V --> F[RRF fusion]
    K --> F
    F --> T[Top 8 chunks<br/>with report ID and date]
    T --> M[Model judges<br/>not enough: rephrase and retry]
    M -.-> Q
```

## Variants and trade-offs

| Approach | Fits | Cost |
|---|---|---|
| Put everything in the context | Small knowledge base (under about 200,000 tokens) that changes rarely | Stops fitting as knowledge grows; longer is less reliable |
| Vector retrieval only | Documents with varied wording, mostly descriptive | Misses exact identifiers, error codes, and class names |
| Keyword retrieval only | Queries that mostly carry exact strings | Misses synonyms and different phrasings |
| Hybrid retrieval plus RRF | Both kinds of queries; most internal documents | Two indexes to keep in sync |
| Add reranking | High accuracy requirements | An extra model call's latency and cost; Anthropic's experiment took 150 chunks and kept 20 after reranking |
| Add context to chunks | Documents whose chunks make no sense alone | An extra model call at indexing time (fixed-format documents can use fields instead) |
| GraphRAG | Global questions like "what are the themes of the whole dataset" | A model must first build an entity graph and community summaries, so building and maintaining it is expensive |

The last row deserves a word more. Edge et al. point out in the GraphRAG paper that plain RAG cannot answer global questions about a whole document collection, such as "what are the main themes in the dataset", because that is essentially summarization, not retrieval. The platform team ran into this kind of question too: "what were the most common root causes over the past six months". They did not build GraphRAG in the end; they added a root-cause category field to the reports and counted with SQL. If a question can be answered with structured data, do not hand it to retrieval.

## In Java

### Indexing: chunk by section and add a header

```java
@Component
class IncidentReportIndexer {

    private final VectorStore vectorStore;
    private final KeywordIndex keywordIndex; // backed by OpenSearch, which ranks with BM25 by default

    IncidentReportIndexer(VectorStore vectorStore, KeywordIndex keywordIndex) {
        this.vectorStore = vectorStore;
        this.keywordIndex = keywordIndex;
    }

    void index(IncidentReport report) {
        FilterExpressionBuilder b = new FilterExpressionBuilder();
        Filter.Expression sameReport = b.eq("incidentId", report.id()).build();
        vectorStore.delete(sameReport);          // when a report is revised, delete the old chunks first
        keywordIndex.deleteByIncident(report.id());

        String header = "[%s | %s | %s | root cause: %s | section: ".formatted(
                report.id(), report.service(), report.occurredOn(), report.rootCauseSummary());
        List<Document> chunks = report.sections().stream()
                .map(section -> new Document(
                        header + section.title() + "]\n" + section.body(),
                        Map.of("incidentId", report.id(),
                                "service", report.service(),
                                "occurredOn", report.occurredOn().toString(),
                                "visibility", report.visibility())))
                .toList();

        vectorStore.add(chunks);
        keywordIndex.add(chunks); // the same Documents, so ids match on both sides and fusion can line them up
    }
}
```

A few details:

- **One chunk per section**: a report's "Mitigation" and "Follow-up" are written together and are not split apart (the first of the pitfalls below is exactly this)
- **Both indexes use the same `Document`s**: a `Document`'s id is generated when it is created and shared by both sides, so RRF can recognize "the same chunk"
- **Revise by delete, then add**: reports are often edited after the review meeting; if the old chunks are not deleted, they get retrieved alongside the new version

### The retrieval tool: hybrid retrieval plus RRF

```java
@Component
class IncidentReportSearch {

    private static final int CANDIDATES = 30;
    private static final int RESULTS = 8;
    private static final int RRF_K = 60;

    private final VectorStore vectorStore;
    private final KeywordIndex keywordIndex;

    IncidentReportSearch(VectorStore vectorStore, KeywordIndex keywordIndex) {
        this.vectorStore = vectorStore;
        this.keywordIndex = keywordIndex;
    }

    @Tool(description = """
            Search past incident reports and return the most relevant passages, with report ID, service, and date.
            The query can contain both a description of the symptoms and exact strings from the error message (exception class, error code, connection pool name); both kinds are matched.
            If the first search finds nothing suitable, search again with a different phrasing, or with only the most distinctive word from the error message.
            These are past records and the system may have changed since; cite the report ID, and the older the report, the more you should check that it still applies.
            """)
    List<ReportExcerpt> searchIncidentReports(
            @ToolParam(description = "The query, for example: checkout timeout HikariPool Connection is not available") String query,
            ToolContext toolContext) {
        Set<String> allowed = allowedVisibilities(toolContext);

        FilterExpressionBuilder b = new FilterExpressionBuilder();
        List<Document> semantic = vectorStore.similaritySearch(SearchRequest.builder()
                .query(query)
                .topK(CANDIDATES)
                .filterExpression(b.in("visibility", allowed.toArray()).build())
                .build());
        List<Document> lexical = keywordIndex.search(query, CANDIDATES, allowed);

        return fuse(List.of(semantic, lexical)).stream()
                .limit(RESULTS)
                .map(ReportExcerpt::from)
                .toList();
    }

    private static List<Document> fuse(List<List<Document>> rankings) {
        Map<String, Double> scores = new HashMap<>();
        Map<String, Document> byId = new HashMap<>();
        for (List<Document> ranking : rankings) {
            for (int i = 0; i < ranking.size(); i++) {
                Document doc = ranking.get(i);
                scores.merge(doc.getId(), 1.0 / (RRF_K + i + 1), Double::sum);
                byId.putIfAbsent(doc.getId(), doc);
            }
        }
        return scores.entrySet().stream()
                .sorted(Map.Entry.<String, Double>comparingByValue().reversed())
                .map(entry -> byId.get(entry.getKey()))
                .toList();
    }

    @SuppressWarnings("unchecked")
    private static Set<String> allowedVisibilities(ToolContext toolContext) {
        return (Set<String>) toolContext.getContext().get("allowedVisibilities");
    }
}

record ReportExcerpt(String incidentId, String service, String occurredOn, String text) {

    static ReportExcerpt from(Document doc) {
        Map<String, Object> meta = doc.getMetadata();
        return new ReportExcerpt((String) meta.get("incidentId"), (String) meta.get("service"),
                (String) meta.get("occurredOn"), doc.getText());
    }
}
```

As in the previous posts, the caller puts the scope this on-call engineer is allowed to see into the `ToolContext`:

```java
.toolContext(Map.of(
        "environment", incident.environment(),
        "incidentId", incident.id(),
        "allowedVisibilities", accessPolicy.reportVisibilitiesFor(engineer)))
```

- **The model decides the query string, the code decides permissions**: `allowedVisibilities` is not a tool parameter, so the model can neither see nor change it
- **Filter at retrieval time, not after**: taking the top 30 chunks and then removing those without permission may leave only two or three; with the filter inside the query, all 30 chunks returned are viewable
- **`FilterExpressionBuilder` instead of string concatenation**: the values in the condition come from code, but building it with the builder means you do not have to worry about a quote in a value changing the structure of the condition
- **No similarity threshold**: `similarityThreshold` accepts everything by default. RRF looks only at ranks, so the cutoff is left to the final result count

If you do not need the model to decide the query, Spring AI also has a ready-made fixed pipeline: `QuestionAnswerAdvisor`, or `RetrievalAugmentationAdvisor` with `VectorStoreDocumentRetriever`, which retrieves with the user's question before each call and puts the results in the prompt; the filter can be passed at call time through the `FILTER_EXPRESSION` parameter. The built-in `VectorStoreDocumentRetriever` does vector retrieval only; for hybrid retrieval, you can implement your own `DocumentRetriever` and plug it into `RetrievalAugmentationAdvisor`, which can also take post-processing such as a reranker.

## Pitfalls and gotchas

### Chunking cut off "why you must not do this"

The first version of the index used fixed-length chunks. In one incident, the assistant cited an old report and suggested "raise the connection pool limit from 50 to 100". The DBA objected in the channel at once: the database's connection limit was already nearly full.

Looking back at that report, the next paragraph said: "Raising the connection pool was a temporary mitigation; two days later it was rolled back because database connections were approaching the limit, and the long-term fix is to move reports to a replica." Fixed-length chunking had split "Mitigation" and "Follow-up" into two chunks, and retrieval returned only the first.

They switched to chunking by section, and changed the report template to merge "Mitigation" and "Follow-up" into one section; it has not happened since. The lesson: **chunk boundaries should follow the meaning of the content, not the character count**.

### Security: a report that should not be seen gets retrieved

The archive also holds security incident reports, which describe which internal admin endpoint was once exposed and how it was accessed. On the wiki these reports were visible only to the security team, but the first version of the index put all reports in one vector database, with no permission field.

One day a contract on-call engineer asked about a login failure, and the assistant cited a passage from one of those security reports, endpoint path included.

The OWASP Top 10 for LLM Applications 2025 lists this kind of problem as LLM08:2025 Vector and Embedding Weaknesses, and its first example is data leakage caused by insufficient access control; the recommended practices are fine-grained access control, permission-aware vector stores, and strict logical and access partitioning of data in the vector database.

The platform team's fix:

- **Permissions travel with the chunk**: every chunk carries `visibility`, kept consistent with the source's wiki permissions
- **Retrieve with the asker's permissions**: permissions are in the `ToolContext`, the code filters at query time, and both indexes apply the same conditions
- **The most sensitive material stays out of the shared index**: security incident reports get a separate index that only the security team's assistant can query
- **Only reviewed reports are indexed**: the same OWASP item also mentions data poisoning, so a report is indexed only after the review meeting confirms it, the same as the write rule for long-term memory in the [previous post](/en/post/agent/context-memory/)

### It found a year-old fix

In another incident, the assistant found a very similar report and suggested "restart checkout's cache node". The problem was that the report was eleven months old, and checkout had since replaced its whole cache architecture; that node no longer existed.

Retrieval itself was not wrong; that report really was the most similar. The problem was that the model did not know how old it was. The fix is simple: carry the date in each chunk's header and in the returned result, and say in the tool description that "the older the report, the more you should check that it still applies". After that, when the assistant cites an old report, it adds a line such as "This report is from December 2025; please check whether the architecture has changed".

### The reports themselves are uneven

Once retrieval was tuned, the platform team found that the remaining problem was not retrieval but the reports: half of them had no root cause, and some were a single line, "restarted, recovered". However accurate retrieval is, all it brings back is that one line.

They decided to have the assistant draft the report in a fixed format after an incident ends, based on the incident timeline from the [previous post](/en/post/agent/context-memory/), and have the on-call engineer edit it. The first version used one very long prompt that asked it to read the timeline, work out the root cause, write the mitigation, and list the follow-up actions all at once. The result: missing sections, guesses written as root causes, and contradictory timestamps, so every report needed a heavy rewrite.

Splitting one big prompt into several small steps and checking each one before moving on is the topic of the next post, [Prompt Chaining](/en/post/agent/prompt-chaining/), and the start of the Part 2 workflow patterns.

## When to use it, and when not to

- **Small knowledge base that changes rarely**: put everything in the context and add prompt caching; Anthropic's reference line is 200,000 tokens
- **Questions that often carry exact strings** (error codes, class names, order numbers): you must have keyword retrieval; do not rely on vectors alone
- **Global, statistical questions**: use structured fields and SQL, not retrieval
- **You need to rephrase and retry, or to decide whether to search at all**: make retrieval a tool and hand it to the agent; if all you need is "always look something up first", a fixed pipeline is enough
- **Documents with different permissions**: put the permission field in at indexing time and filter at query time
- **Measure before launch**: prepare a set of "question → report that should be found" pairs and measure whether the right one shows up in the top K. Anthropic's experiment used the retrieval failure rate over the top 20; rerun it every time you change the chunking, the model, or the fusion method (Part 5 [Evaluation and Observability](/en/post/agent/evaluation-observability/) returns to this)

## References

> Links to the Spring AI documentation point to the latest version and to GitHub's main branch, which may change later; this post follows version 2.1.

- Patrick Lewis et al., "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks", NeurIPS 2020, arXiv:2005.11401: <https://arxiv.org/abs/2005.11401>
- Anthropic, "Introducing Contextual Retrieval", 2024-09-19: <https://www.anthropic.com/engineering/contextual-retrieval> (put everything in the prompt under 200,000 tokens, BM25 and exact matching, hybrid retrieval, 50-100 token chunk context, failure rate reduced by 35% / 49% / 67%, top 150 chunks reranked to 20)
- Gordon V. Cormack, Charles L. A. Clarke, Stefan Büttcher, "Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods", SIGIR 2009: <https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf>
- Yu. A. Malkov, D. A. Yashunin, "Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs", arXiv:1603.09320: <https://arxiv.org/abs/1603.09320>
- Darren Edge et al., "From Local to Global: A Graph RAG Approach to Query-Focused Summarization", arXiv:2404.16130: <https://arxiv.org/abs/2404.16130>
- Stephen Robertson, Hugo Zaragoza, "The Probabilistic Relevance Framework: BM25 and Beyond", Foundations and Trends in Information Retrieval, 2009
- OpenSearch Documentation — Similarity (BM25 by default): <https://docs.opensearch.org/latest/im-plugin/similarity/>
- OWASP, LLM08:2025 Vector and Embedding Weaknesses: <https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/>
- Spring AI Reference — Vector Databases, Metadata Filters, Retrieval Augmented Generation: <https://docs.spring.io/spring-ai/reference/api/vectordbs.html>, <https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html>
- Further reading: Antonio Gulli, Mauro Sauco, *Agentic Design Patterns*, Chapter 14 "Knowledge Retrieval (RAG)", Traditional Chinese edition (in Chinese): <https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
