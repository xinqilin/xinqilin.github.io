---
title: "知識檢索 RAG：從兩百份事故報告裡，找出真正相似的那一份"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 1-4：從一次相似度搜尋找錯事故報告的凌晨出發，說明 RAG 的切塊、embedding、BM25 混合檢索與排名融合，比較固定管線與交給 agent 決定的檢索，以及權限過濾"
categories: ["Agent"]
tags: ["AI Agent", "RAG", "Hybrid Search", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 1-4｜上一篇：[Context 與記憶](/post/agent/context-memory/)｜下一篇：[Prompt Chaining](/post/agent/prompt-chaining/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-3 Context 與記憶](/post/agent/context-memory/)、[Part 1-1 工具使用](/post/agent/tool-use/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/context-memory/)的最後，平台組想讓助手參考過去的事故報告，但兩百多份報告不可能全部塞進 context。他們做了第一版的相似事故搜尋：把每份報告轉成向量存起來，告警進來時，用告警內容找出最像的三份，放進調查的 context。

上線第二週的凌晨，這個功能第一次被認真用上：

```diagram
title: 最像的三份報告，都不是要找的那一份
actors: H 值班工程師 | A 事故助手 | R 事故報告庫
A -> R: 找相似的過去事故
  02:15 checkout 的逾時錯誤暴增，log 裡大量出現 HikariPool-1 - Connection is not available。助手用告警摘要和錯誤訊息，到報告庫做相似度搜尋。
R --> A: 前三名：金流逾時
  回來的三份都是 checkout 呼叫第三方金流逾時的事故，用字和這次最像。上個月 order 的連線池事故排在第 11 名，沒有進到 context。
A --> H: 建議先查金流供應商 [danger]
  助手依這三份報告的處置，建議先確認金流供應商的狀態。
pause H: 查金流狀態頁、聯絡供應商
  值班工程師花了二十分鐘確認：金流一切正常。
H -> R: 自己搜尋 HikariPool
R --> H: order 連線池事故 [ok]
  用錯誤訊息裡的 HikariPool 直接搜尋，第一筆就是上個月 order 的事故：批次作業在凌晨佔滿連線池，處置是暫停排程。
note H: 02:50 找到同時段的對帳批次 [ok]
  checkout 凌晨也有一支新上線的對帳批次。暫停之後，逾時錯誤在五分鐘內消失。
```

事後回頭看，答案明明就在報告庫裡，連錯誤訊息都一字不差。值班工程師用最土的關鍵字搜尋，一次就找到；助手用「比較聰明」的語意搜尋，卻找到三份用字很像、原因完全不同的報告。

這一篇談的是知識檢索（Retrieval-Augmented Generation，RAG）：怎麼從一堆文件裡找出和眼前問題真正相關的片段，放進 context，讓模型根據它們回答。

## 最簡單的做法與它的極限

在動用向量資料庫之前，平台組其實試過三種更簡單的做法：

- **全部放進 context**：這在知識量不大時是正確答案。Anthropic 在介紹 Contextual Retrieval 的文章裡直接建議：知識庫小於 20 萬 token（大約 500 頁）時，可以把整個知識庫放進 prompt，不需要 RAG，再用 prompt caching 降低成本與延遲。但兩百多份報告、每份兩千 token 左右，加起來超過 40 萬 token；就算塞得下，[上一篇](/post/agent/context-memory/)也看到了，context 越長越不可靠
- **依服務名稱篩選**：上一篇最後的做法。payment 一個服務就有四十份報告，而且這次真正相關的報告屬於另一個服務 order
- **wiki 的關鍵字搜尋**：值班工程師用的就是它，對 `HikariPool` 這種專有名詞非常準。但同一件事，不同人寫報告的用字不一樣：「連線池耗盡」「拿不到 DB 連線」「connection pool exhausted」，用其中一個詞搜，找不到另外兩種寫法

最後一點正是語意搜尋想解決的問題，也是他們做第一版的理由。只是第一版只用了語意搜尋，又丟掉了關鍵字搜尋最擅長的事。

## 核心機制

### 檢索、放入、生成

RAG 這個名稱來自 Lewis 等人 2020 年在 NeurIPS 發表的論文。他們把模型參數裡記住的知識稱為參數式記憶，把外部可查詢的文件索引（論文裡是 Wikipedia 的向量索引）稱為非參數式記憶，讓模型在生成時兩者並用。論文也點出單靠參數式記憶的兩個問題：很難說明答案的出處，也很難更新知識。這兩點對事故助手都很實際：建議要能附上「依據哪一份報告」，而報告每週都在增加。

流程分成兩段：

- **建索引（離線）**：把文件切成片段（chunk），每段用 embedding 模型轉成向量，存進向量資料庫
- **查詢（線上）**：把問題也轉成向量，找出距離最近的幾段，連同問題一起放進 prompt

embedding 會把意思相近的文字放在向量空間裡相近的位置，所以「連線池耗盡」和「拿不到 DB 連線」即使沒有共同的字，也能被找到。向量資料庫通常用近似最近鄰索引來加速，例如 HNSW：它把向量組成多層的鄰近圖，從上層往下逐層逼近，以少量的準確度換取接近對數等級的搜尋時間。

### 為什麼語意搜尋找錯了

回到開頭。這次告警的內容是「checkout 逾時錯誤暴增」加上一行 Hikari 的錯誤訊息。在向量空間裡，最突出的是「checkout」「逾時」這些主題，三份金流逾時的報告在這些主題上和它最像。`HikariPool-1 - Connection is not available` 這種精確的字串，embedding 只會把它當成「和資料庫連線有關」的模糊訊號。

Anthropic 在同一篇文章裡也指出這一點：embedding 擅長捕捉語意關係，卻可能漏掉關鍵的精確比對；BM25 這種詞彙比對的排序函數，對唯一識別碼和技術名詞特別有效。

BM25 建立在 TF-IDF 上：一個詞在這份文件出現得越多、在整個文件集裡越少見，分數越高；再加上文件長度的正規化，以及讓詞頻不會無限加分的飽和函數。`HikariPool` 在兩百份報告裡只出現在少數幾份，所以它的權重很高，這就是工程師一搜就中的原因。Elasticsearch、OpenSearch 這類全文檢索引擎，預設的相關度排序就是 BM25。

### 混合檢索與排名融合

兩種檢索各有盲點，做法是兩個都查，再把結果合併。問題在於兩邊的分數不能直接相加：BM25 的分數沒有上限，向量相似度通常落在 0 到 1 之間。

常見的解法是 Reciprocal Rank Fusion（RRF），出自 Cormack 等人 2009 年在 SIGIR 的論文。它不看分數，只看名次：

```text
score(d) = Σ 1 / (k + rank_i(d))      對每一個排序結果 i 加總，k = 60
```

一份文件在兩邊都排得前面，分數就高；只在一邊出現，也還有機會。論文裡的 k 在初步實驗中定為 60 之後就沒再調過，實務上也多半直接沿用。

套到開頭的例子：order 的連線池報告在語意搜尋排第 11 名，在關鍵字搜尋排第 1 名；三份金流報告在語意搜尋排前三，關鍵字搜尋裡卻不在前段（報告裡沒有 HikariPool）。融合之後，order 的報告排到了第一位。

### 切塊時保留脈絡

檢索的單位是片段，不是整份報告。片段切得太大，一段裡混了好幾件事，向量變得模糊；切得太小，片段失去了脈絡。事故報告裡有一段可能只寫著：

```text
處置：暫停排程，報表查詢改讀 read replica。
```

單看這一段，不知道是哪個服務、什麼原因、什麼時候。Anthropic 的 Contextual Retrieval 處理的就是這個問題：在建索引前，讓模型為每個片段產生 50 到 100 token 的說明，描述這段在整份文件裡的位置，接在片段前面，再做 embedding 和 BM25 索引。他們的實驗（取前 20 個片段）裡，只做 contextual embedding 讓檢索失敗率降低 35%，加上 contextual BM25 降低 49%，再加上 reranking 降低 67%。

事故報告有固定的格式，平台組用了更便宜的做法：依章節切塊，每一段前面加上從報告欄位組出來的標頭，不必再呼叫模型：

```text
[INC-1027｜order｜2026-10-26｜根因：報表排程佔滿連線池｜章節：處置]
處置：暫停排程，報表查詢改讀 read replica。
```

沒有固定格式的文件（設計文件、會議紀錄），才需要讓模型去寫這段說明。

### 固定管線，還是交給 agent

上面講的都是「怎麼找」。還有一個問題是「誰決定要找、找什麼」：

- **固定管線的 RAG**：每次都先用使用者的問題檢索，再把結果放進 prompt。第一版就是這樣，用告警內容當查詢
- **交給 agent 的 RAG**：把檢索做成一個工具（[Part 1-1](/post/agent/tool-use/)），由模型決定要不要查、用什麼字查、要不要換個說法再查一次

開頭那位工程師做的事，就是第二種：第一次查詢沒找到，換成錯誤訊息裡最特別的字再查一次。固定管線做不到這件事，它只會用同一個查詢查一次。代價是多了幾輪迴圈，[Part 1-2](/post/agent/agent-loop/) 的預算一樣適用。

```mermaid
flowchart LR
    Q[模型決定查詢] --> V[向量檢索<br/>前 30 段]
    Q --> K[BM25 檢索<br/>前 30 段]
    P[權限過濾<br/>程式決定] --> V
    P --> K
    V --> F[RRF 融合]
    K --> F
    F --> T[前 8 段<br/>附報告編號與日期]
    T --> M[模型判斷<br/>不夠就換字再查]
    M -.-> Q
```

## 變體與取捨

| 做法 | 適合 | 代價 |
|---|---|---|
| 全部放進 context | 知識量小（約 20 萬 token 以下）且變動不頻繁 | 知識變多就裝不下；越長越不可靠 |
| 只用向量檢索 | 用字多變、以描述為主的文件 | 漏掉精確的識別碼、錯誤碼、類別名稱 |
| 只用關鍵字檢索 | 查詢多半帶著精確的字串 | 同義詞、不同寫法找不到 |
| 混合檢索加 RRF | 兩種查詢都有，大多數內部文件 | 兩套索引要同步維護 |
| 再加 reranking | 對準確度要求高 | 多一次模型呼叫的延遲與成本；Anthropic 的實驗是先取 150 段，重排後留 20 段 |
| 片段加上脈絡 | 片段單獨看不懂的文件 | 建索引時多一次模型呼叫（固定格式的文件可用欄位代替） |
| GraphRAG | 「整個資料集的主題是什麼」這類全域問題 | 要先用模型建出實體圖與社群摘要，建置與維護成本高 |

最後一列值得多說一句。Edge 等人在 GraphRAG 論文裡指出，一般的 RAG 回答不了針對整個文件集的全域問題，例如「資料集的主要主題是什麼」，因為那本質上是摘要，而不是檢索。平台組也遇過這類問題：「過去半年最常見的根因是什麼」。他們最後沒有做 GraphRAG，而是在報告裡加上根因分類的欄位，用 SQL 統計。能用結構化資料回答的問題，就不要交給檢索。

## Java 落地

### 建索引：依章節切塊，加上標頭

```java
@Component
class IncidentReportIndexer {

    private final VectorStore vectorStore;
    private final KeywordIndex keywordIndex; // 背後是 OpenSearch，預設以 BM25 排序

    IncidentReportIndexer(VectorStore vectorStore, KeywordIndex keywordIndex) {
        this.vectorStore = vectorStore;
        this.keywordIndex = keywordIndex;
    }

    void index(IncidentReport report) {
        FilterExpressionBuilder b = new FilterExpressionBuilder();
        Filter.Expression sameReport = b.eq("incidentId", report.id()).build();
        vectorStore.delete(sameReport);          // 報告改版時先刪掉舊的片段
        keywordIndex.deleteByIncident(report.id());

        String header = "[%s｜%s｜%s｜根因：%s｜章節：".formatted(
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
        keywordIndex.add(chunks); // 同一批 Document，兩邊的 id 一致，融合時才對得起來
    }
}
```

幾個細節：

- **一個章節一段**：報告的「處置」和「後續」寫在一起，不會被切開（下面踩坑的第一個就是這件事）
- **兩個索引用同一批 `Document`**：`Document` 的 id 在建立時產生，兩邊共用，RRF 才能認出「同一段」
- **改版先刪再加**：報告在檢討會議後常常會修改，舊版的片段不刪，就會和新版同時被找出來

### 檢索工具：混合檢索加 RRF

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
            搜尋過去的事故報告，回傳最相關的段落，附報告編號、服務與日期。
            query 可以同時放症狀描述與錯誤訊息裡的精確字串（例外類別、錯誤碼、連線池名稱），兩種都會被比對。
            第一次沒找到合適的結果時，換一種說法或只用錯誤訊息裡最特別的字再查一次。
            這些是過去的紀錄，系統可能已經改過；引用時寫出報告編號，越舊的報告越要確認是否仍然適用。
            """)
    List<ReportExcerpt> searchIncidentReports(
            @ToolParam(description = "查詢內容，例如：checkout 逾時 HikariPool Connection is not available") String query,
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

呼叫端和前幾篇一樣，把這次提問的值班工程師能看的範圍放進 `ToolContext`：

```java
.toolContext(Map.of(
        "environment", incident.environment(),
        "incidentId", incident.id(),
        "allowedVisibilities", accessPolicy.reportVisibilitiesFor(engineer)))
```

- **查詢字串由模型決定，權限由程式決定**：`allowedVisibilities` 不是工具參數，模型看不到也改不了
- **過濾在檢索時做，不是檢索完再刪**：先取前 30 段再刪掉沒權限的，可能只剩兩三段；過濾條件放進查詢，取回的 30 段都是能看的
- **`FilterExpressionBuilder` 而不是拼字串**：條件裡的值來自程式，但用 builder 組，就不必擔心值裡的引號改變了條件的結構
- **不設相似度門檻**：`similarityThreshold` 預設接受全部。RRF 只看名次，門檻交給最後的筆數

如果不需要讓模型決定查詢，Spring AI 也有現成的固定管線：`QuestionAnswerAdvisor` 或 `RetrievalAugmentationAdvisor` 搭配 `VectorStoreDocumentRetriever`，每次呼叫前用使用者的問題檢索，結果放進 prompt；過濾條件可以在呼叫時用 `FILTER_EXPRESSION` 參數傳入。內建的 `VectorStoreDocumentRetriever` 只做向量檢索；要混合檢索，可以自己實作 `DocumentRetriever` 接上 `RetrievalAugmentationAdvisor`，它也能再接 reranker 這類後處理。

## 踩坑與 Gotchas

### 切塊切掉了「為什麼不能這樣做」

第一版的索引用固定長度切塊。某次事故，助手引用一份舊報告，建議「把連線池上限從 50 調到 100」。DBA 在頻道裡立刻反對：資料庫的連線數上限早就快滿了。

回頭看那份報告，下一段其實寫著：「調高連線池是暫時處置，兩天後因為資料庫連線數逼近上限而回退，長期解法是把報表改讀 replica。」固定長度的切塊剛好把「處置」和「後續」切成兩段，檢索只找回前一段。

改成依章節切塊，並且在報告範本裡把「處置」和「後續」合成同一節，之後就沒有再發生。教訓是：**切塊的邊界要跟著內容的語意走**，不是跟著字數走。

### 資安相關：不該被看到的報告被檢索出來

報告庫裡也有資安事故的報告，裡面寫著哪個內部管理端點曾經暴露、用什麼方式被存取。這些報告在 wiki 上只有資安組看得到，但第一版的索引把所有報告都放進同一個向量資料庫，沒有任何權限欄位。

某天一位外包的值班工程師問了一個登入失敗的問題，助手引用了其中一份資安報告的段落，連端點路徑都在裡面。

OWASP Top 10 for LLM Applications 2025 把這類問題列在 LLM08:2025 Vector and Embedding Weaknesses，第一個例子就是存取控制不足造成的資料外洩；建議的做法是細粒度的存取控制、具備權限意識的向量儲存，以及在向量資料庫裡對資料做嚴格的邏輯與存取分區。

平台組的修正：

- **權限跟著片段走**：每一段都帶著 `visibility`，來源和 wiki 的權限一致
- **用提問者的權限檢索**：權限放在 `ToolContext`，由程式在查詢時過濾，兩個索引套用同一組條件
- **最敏感的不進共用索引**：資安事故報告另外建一個索引，只有資安組的助手查得到
- **只收審過的報告**：OWASP 同一項也提到資料投毒，報告必須經過檢討會議確認才會建索引，和[上一篇](/post/agent/context-memory/)長期記憶的寫入規則一樣

### 找到的是一年前的做法

另一次事故，助手找到一份很相似的報告，建議「重啟 checkout 的快取節點」。問題是那份報告是十一個月前寫的，checkout 在那之後已經換掉了整個快取架構，那個節點早就不存在。

檢索本身沒有錯，那份報告確實最相似。問題在於模型不知道它有多舊。修正很簡單：每一段的標頭和回傳結果都帶上日期，工具描述也寫明「越舊的報告越要確認是否仍然適用」。這之後，助手在引用舊報告時會加上一句「此報告為 2025 年 12 月，請確認架構是否已變更」。

### 報告本身寫得參差不齊

檢索調好之後，平台組發現剩下的問題不在檢索，而在報告：有一半的報告沒有根因，有些只有一行「已重啟，恢復正常」。檢索再準，找回來的也只是這一行。

他們決定讓助手在事故結束後，根據[上一篇](/post/agent/context-memory/)的事故時間線，依固定格式起草報告，再由值班工程師修改。第一版用一個很長的 prompt，一次要求它讀時間線、整理根因、寫處置、列後續行動。結果漏章節、把猜測寫成根因、時間點前後矛盾，每一份都要大改。

把一個大 prompt 拆成幾個小步驟、每一步檢查過再往下，是下一篇 [Prompt Chaining](/post/agent/prompt-chaining/) 的主題，也是 Part 2 workflow 模式的開始。

## 何時用／何時別用

- **知識量小、變動不頻繁**：全部放進 context，加上 prompt caching；Anthropic 給的參考線是 20 萬 token
- **問題常帶著精確字串**（錯誤碼、類別名稱、訂單編號）：一定要有關鍵字檢索，不要只靠向量
- **全域、統計類的問題**：用結構化欄位和 SQL，不要用檢索
- **需要換字重查、或要決定查不查**：把檢索做成工具交給 agent；只需要「每次都先查一下」，用固定管線就好
- **有權限差異的文件**：權限欄位要在建索引時就放進去，在查詢時過濾
- **上線前先量**：準備一組「問題 → 應該找到的報告」，量前 K 筆裡有沒有找到。Anthropic 的實驗用的是前 20 筆的召回失敗率，每次調整切塊、模型或融合方式都重跑一次（Part 5 [評估與可觀測性](/post/agent/evaluation-observability/)會再談）

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Patrick Lewis et al., "Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks", NeurIPS 2020, arXiv:2005.11401：<https://arxiv.org/abs/2005.11401>
- Anthropic, "Introducing Contextual Retrieval", 2024-09-19：<https://www.anthropic.com/engineering/contextual-retrieval>（20 萬 token 以下直接放進 prompt、BM25 與精確比對、混合檢索、片段脈絡 50-100 token、失敗率降低 35% / 49% / 67%、前 150 段重排為 20 段）
- Gordon V. Cormack, Charles L. A. Clarke, Stefan Büttcher, "Reciprocal Rank Fusion outperforms Condorcet and individual Rank Learning Methods", SIGIR 2009：<https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf>
- Yu. A. Malkov, D. A. Yashunin, "Efficient and robust approximate nearest neighbor search using Hierarchical Navigable Small World graphs", arXiv:1603.09320：<https://arxiv.org/abs/1603.09320>
- Darren Edge et al., "From Local to Global: A Graph RAG Approach to Query-Focused Summarization", arXiv:2404.16130：<https://arxiv.org/abs/2404.16130>
- Stephen Robertson, Hugo Zaragoza, "The Probabilistic Relevance Framework: BM25 and Beyond", Foundations and Trends in Information Retrieval, 2009
- OpenSearch Documentation — Similarity（預設 BM25）：<https://docs.opensearch.org/latest/im-plugin/similarity/>
- OWASP, LLM08:2025 Vector and Embedding Weaknesses：<https://genai.owasp.org/llmrisk/llm082025-vector-and-embedding-weaknesses/>
- Spring AI Reference — Vector Databases、Metadata Filters、Retrieval Augmented Generation：<https://docs.spring.io/spring-ai/reference/api/vectordbs.html>、<https://docs.spring.io/spring-ai/reference/api/retrieval-augmented-generation.html>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 14 章〈Knowledge Retrieval (RAG)〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
