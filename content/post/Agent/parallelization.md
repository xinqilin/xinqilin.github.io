---
title: "平行化：沒有依賴的步驟同時跑，以及用多次判斷提高把握"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 2-3：從一次排隊查了四十秒、現場卻在中途被清掉的資料庫告警出發，說明分段平行與投票兩種平行化，以及逾時、部分結果、壓力與平行護欄必須在發布前會合"
categories: ["Agent"]
tags: ["AI Agent", "Parallelization", "Workflow", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 2-3｜上一篇：[Routing](/post/agent/routing/)｜下一篇：[Reflection](/post/agent/reflection/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-2 Agent 迴圈與 ReAct](/post/agent/agent-loop/)。故事接在 [Part 2-2 Routing](/post/agent/routing/) 之後，只看概念可以略過。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/routing/)的最後，資料庫類的告警有了自己的流程：查連線池、查慢查詢、查鎖等待、查最近的 schema 變更，再寫摘要。摘要的品質很好，問題是要等四十秒。

四十秒聽起來不長，直到某天凌晨：

```diagram
title: 四個互不相干的查詢，排隊排了四十秒
actors: H 值班工程師 | S 助手程式 | T 平台工具
S -> T: 查連線池
  03:00:00 order 的 DbConnectionPoolSaturated 告警進來，資料庫流程開始依序查詢。
T --> S: 30/30 滿載（9 秒）
S -> T: 查慢查詢
T --> S: 一支報表查詢（12 秒）
note H: 03:00:20 先重啟連線池 [danger]
  值班工程師等不及摘要，先重啟了 order 的連線池。這是 runbook 上的第一步，平常也確實有效。
S -> T: 查鎖等待
T --> S: 沒有鎖等待 [danger]
  第三個查詢在重啟之後才執行，看到的是被清空的現場。
S -> T: 查 schema 變更
T --> S: 昨晚新增一個索引
S -> H: 摘要：未發現鎖等待 [danger]
  03:00:41 摘要送到頻道。事後從資料庫的紀錄看，真正的原因就是鎖等待：昨晚的索引變更讓報表查詢持有鎖的時間變長了。
```

這次事故暴露的不只是慢。四個查詢一個接一個，每一個看到的都是不同時間點的資料庫：連線池是 03:00:09 的樣子，鎖等待是 03:00:29 的樣子，中間還隔了一次重啟。摘要把它們當成同一個時刻的快照來解讀，結論自然是錯的。

這四個查詢彼此之間沒有任何依賴，沒有理由排隊。這一篇談平行化：讓沒有依賴的步驟同時進行，以及另一種用法，把同一件事做好幾次，用多數決提高把握。

## 最簡單的做法與它的極限

最簡單的做法就是現在這樣，依序執行。它不是沒有優點：程式最直覺，出錯時很好追，對下游系統的壓力也最小，一次只有一個查詢。

極限也很明顯：

- **延遲是每一步相加**：四個查詢 9 + 12 + 8 + 6 秒，再加上寫摘要的十幾秒
- **資料來自不同時間點**：事故現場變化很快，越晚查的資料離告警越遠，中途還可能有人動手處理
- **等待的時間會被拿去做別的事**：值班工程師不會乾等，他們會照 runbook 先動手，而那可能正好破壞了還沒查的現場

## 核心機制

### 兩種平行化

Anthropic 在〈Building effective agents〉把平行化分成兩種：

- **分段（sectioning）**：把任務拆成彼此獨立的子任務，同時執行，再由程式彙整
- **投票（voting）**：把同一個任務做好幾次，取得多樣的輸出，再彙整成一個結論

適用的情況是：子任務可以平行以換取速度，或需要多個角度、多次嘗試來提高結果的可信度。他們也提到，面對有多個考量的複雜任務，讓每一個考量由各自的 LLM 呼叫處理，通常比一次處理全部更好，因為每次呼叫都能專注在一個面向上。

### 分段：四個查詢同時出發

資料庫流程的四個查詢是工具呼叫，不是 LLM 呼叫，平行化只需要一般的並行程式：

```mermaid
flowchart LR
    A[告警] --> P[連線池]
    A --> Q[慢查詢]
    A --> L[鎖等待]
    A --> C[schema 變更]
    P --> J[會合<br/>每一項各自有逾時]
    Q --> J
    L --> J
    C --> J
    J --> M[模型寫摘要]
```

延遲從四項相加變成四項裡最慢的那一項，12 秒；四項資料也幾乎是同一個時刻的快照。分段的重點不在「同時出發」，而在**會合**：要等誰、等多久、等不到怎麼辦。平台組的規則是每一項各自有逾時，時間到了就不再等它，但會明確記錄「這一項沒有資料」，交給模型的輸入裡不能少掉這件事。

分段也可以用在 LLM 呼叫上。例如事故結束後的檢討，平台組讓三個呼叫分別從「時間關聯」「錯誤類型」「影響範圍」三個角度檢查同一份時間線，各自只專注一個面向，再合併成一份清單。

模型自己也會平行：Claude 這類模型可以在一次回應裡要求呼叫好幾個工具（[Part 1-1](/post/agent/tool-use/)）。但那是由模型決定要不要平行；資料庫流程的四個查詢是固定的，直接由程式平行執行，不必等模型想到。

### 投票：同一個判斷做三次

有些判斷的代價不對稱。「建議回滾」說錯了，值班工程師可能真的去回滾一個沒問題的版本。對這類判斷，平台組讓三個呼叫各自獨立判斷，兩票以上同意才提出建議。

這個想法和 Wang 等人的 self-consistency 相同：對同一個問題取樣多條不同的推理路徑，再選出最一致的答案。他們在 GSM8K 等算術與常識推理的基準上，相對於只取一條推理路徑，都得到明顯的提升（論文摘要列出 GSM8K +17.9%）。Anthropic 的投票例子則更接近工程上的用法：讓幾個不同的 prompt 從不同面向檢查同一段程式碼的漏洞，或用不同的票數門檻，在誤報與漏報之間取得平衡。

平台組選的是後者：三個 prompt 各自從不同證據出發（部署與錯誤開始的時間先後、錯誤類型是否和這次變更有關、影響範圍是否只限於這次部署的服務），而不是同一個 prompt 跑三次。

## 變體與取捨

| 做法 | 換到 | 代價 |
|---|---|---|
| 依序執行 | 程式簡單、壓力最小 | 延遲相加；資料來自不同時間點 |
| 分段平行（工具） | 延遲取最大值；同一時刻的快照 | 同一時間對下游的壓力變大 |
| 分段平行（LLM） | 每個呼叫只專注一個面向 | 呼叫次數與 token 變多；要寫彙整的邏輯 |
| 投票（同一個 prompt 多次） | 降低隨機的錯誤 | 成本加倍；共同的盲點不會因此消失 |
| 投票（不同 prompt） | 多個角度，門檻可調 | 每個 prompt 都要設計與維護 |

會合的策略也有幾種：

- **全部等到**：摘要需要每一項資料時
- **各自逾時，缺的明確標示**：平台組的做法，寧可少一項資料，也不要等太久
- **第一個回來就用**：同一件事問好幾個來源，只要一個答案時（例如向兩個副本查同一個值）

## Java 落地

### 分段：虛擬執行緒加上各自的逾時

```java
record Finding(String name, String result, boolean missing) {

    static Finding ok(String name, Object result) {
        return new Finding(name, String.valueOf(result), false);
    }

    static Finding missing(String name, String reason) {
        return new Finding(name, "沒有資料：" + reason, true);
    }
}

@Component
class DatabaseFlow implements TriageFlow {

    private static final long QUERY_TIMEOUT_SECONDS = 15;

    private final DatabaseDiagnostics db;
    private final ExecutorService executor; // Executors.newVirtualThreadPerTaskExecutor()
    private final ChatClient chatClient;

    // 建構子省略

    public AlertRoute route() {
        return AlertRoute.DATABASE;
    }

    public TriageResult run(Alert alert) {
        String service = alert.service();
        List<CompletableFuture<Finding>> queries = List.of(
                query("連線池", () -> db.connectionPool(service)),
                query("慢查詢", () -> db.slowQueries(service)),
                query("鎖等待", () -> db.lockWaits(service)),
                query("schema 變更", () -> db.recentSchemaChanges(service)));

        List<Finding> findings = queries.stream().map(CompletableFuture::join).toList();

        String summary = chatClient.prompt()
                .system("""
                        根據下列資料庫診斷結果寫出摘要。標示「沒有資料」的項目，
                        在結論中列為尚未查證，不可推論為「沒有發現問題」。
                        """)
                .user(u -> u.text("{findings}").param("findings", render(findings)))
                .call()
                .content();
        return TriageResult.summary(summary);
    }

    private CompletableFuture<Finding> query(String name, Supplier<Object> query) {
        return CompletableFuture.supplyAsync(() -> Finding.ok(name, query.get()), executor)
                .completeOnTimeout(Finding.missing(name, "查詢逾時"), QUERY_TIMEOUT_SECONDS, TimeUnit.SECONDS)
                .exceptionally(e -> Finding.missing(name, "查詢失敗"));
    }

    private static String render(List<Finding> findings) {
        return findings.stream()
                .map(f -> "## " + f.name() + "\n" + f.result())
                .collect(Collectors.joining("\n\n"));
    }
}
```

幾個細節：

- **虛擬執行緒**：四個查詢都在等 I/O，用 `Executors.newVirtualThreadPerTaskExecutor()` 就不必替執行緒池的大小傷腦筋。執行器宣告成 bean，Spring 關閉時會呼叫它的 `close()`
- **`completeOnTimeout` 只是不再等**：它讓 future 以預設值完成，背後的查詢還在跑。要真的停下查詢，得在查詢那一端設逾時（例如 JDBC 的 query timeout）
- **缺的資料要說出來**：`Finding.missing` 會變成「沒有資料：查詢逾時」，system prompt 也明講不能把它解讀成沒有問題（下面的踩坑就是這件事）

### 投票：三個角度，兩票才算數

```java
record RollbackVote(boolean rollback, String reason) {}

@Component
class RollbackAdvisor {

    private static final List<String> ANGLES = List.of(
            "只看時間：錯誤率開始上升的時間，是否在部署完成之後，而且間隔合理？",
            "只看錯誤類型：新出現的例外，是否和這次部署變更的程式有關？",
            "只看範圍：錯誤是否只出現在這次部署的服務與版本上？");

    private final ChatClient chatClient;
    private final ExecutorService executor;

    // 建構子省略

    Optional<String> suggest(Evidence evidence) {
        List<CompletableFuture<RollbackVote>> votes = ANGLES.stream()
                .map(angle -> CompletableFuture.supplyAsync(() -> chatClient.prompt()
                        .system("判斷是否應該建議回滾最近一次部署。" + angle + "證據不足時投 false。")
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
                .map(v -> (v.rollback() ? "贊成：" : "反對：") + v.reason())
                .collect(Collectors.joining("\n")));
    }
}
```

三票的理由都附在建議裡，包括反對的那一票。值班工程師看到「兩票贊成、一票反對：錯誤也出現在沒有部署的 payment 上」，會比只看到「建議回滾」更知道該先確認什麼。

## 踩坑與 Gotchas

### 平行的查詢，壓在已經出事的資料庫上

平行化上線的第二週，order 的資料庫 CPU 衝到 95%，告警每分鐘重送一次。每一次重送，資料庫流程就同時對同一個資料庫發出四個診斷查詢，其中鎖等待的查詢本身就不便宜。資料庫團隊在頻道裡問：「誰在這個時候一直查 performance_schema？」

診斷工具成了壓力的來源之一。修正有三個：

- **同一個事故只跑一次**：[Part 1-2](/post/agent/agent-loop/) 對告警風暴做的去重，也套用到每一條流程上
- **對同一個目標限制並行數**：同一個資料庫，同時最多兩個診斷查詢，其餘的排隊
- **診斷查詢走唯讀副本或輕量的系統檢視**：能不碰主庫就不碰

LLM 呼叫也有一樣的問題。投票讓一則告警變成三次呼叫，告警一多，短時間內的請求量就會衝高。Claude API 的速率限制用 token bucket 實作，文件特別提醒：每分鐘 60 次的限制可能以每秒 1 次的方式執行，短時間的爆量就可能觸發速率限制的錯誤。平行化讓爆量更容易發生。

### 逾時的那一項，變成了「沒有發現問題」

平行化的第一版裡，逾時的查詢回傳的是空清單。某次鎖等待的查詢因為資料庫太忙而逾時，模型拿到的是「鎖等待：[]」，摘要寫著「未發現鎖等待」，和開頭那次事故的結論一模一樣。

「查不到」和「查了沒有」是兩件不同的事。修正就是現在 `Finding.missing` 的做法：缺的資料用明確的文字標示，system prompt 規定它只能列為尚未查證。這和 [Part 1-2](/post/agent/agent-loop/) 收尾時要求「已確認、可能、尚未查證」三段是同一個原則。

### 資安相關：護欄還沒跑完，摘要已經發出去了

[上一篇](/post/agent/routing/)的注入事件之後，平台組加了一道護欄：一個獨立的呼叫檢查告警與 log 片段裡有沒有夾帶指令，有的話就在摘要上加註警告。Anthropic 的平行化例子裡正好有這種用法：一個模型處理主要任務，另一個同時篩檢不當的內容或請求，通常比讓同一個呼叫兼顧兩件事表現更好。

護欄和摘要同時跑，不增加延遲。第一版的寫法是：摘要好了就發，護欄的結果「好了再補上」。某次護欄的呼叫慢了十幾秒，一份被注入影響的摘要先發到了頻道，警告晚了十幾秒才補上，有人已經照著摘要開始處理了。

平行的護欄，一定要在**發布之前會合**：

- **兩邊都完成才發布**：摘要先好了也要等護欄
- **護欄逾時就預設不信任**：護欄沒有在時限內回來，摘要照樣發布，但加上「未通過內容檢查」的標示，而不是當作檢查通過
- **護欄的結果寫進紀錄**：之後檢討時，才知道哪些摘要是在什麼狀態下發出的

更完整的護欄設計在 Part 5 [護欄與安全](/post/agent/guardrails/)。

### 三票都同意，三票都錯

投票上線一個月後，有一次三票全數贊成回滾，值班工程師也回滾了，錯誤率卻沒有下降。事後看，三個角度拿到的是同一份證據，而那份證據裡的錯誤率時間序列只從部署前五分鐘開始，看不到錯誤其實在部署前就已經開始上升。

投票能降低隨機的錯誤，但對**共同的盲點**無能為力：三個呼叫都沒有懷疑證據本身夠不夠。他們需要的不是更多票，而是有人回頭檢查這份結論：證據的範圍夠嗎？有沒有反例沒查？結論有沒有超出證據？

讓模型檢查並修正自己（或另一個模型）的輸出，是下一篇 [Reflection](/post/agent/reflection/) 的主題，也是 Part 2 workflow 模式的最後一篇。

## 何時用／何時別用

- **分段平行**：步驟之間沒有依賴，而且延遲重要，或你需要同一時刻的快照
- **投票**：判斷的代價不對稱，值得多花幾次呼叫換取把握；用不同的角度，比同一個 prompt 跑好幾次有用
- **不要平行**：步驟之間有依賴（後一步要用前一步的結果）；下游系統已經在承受壓力；或供應商的速率限制很緊
- **平行之前先想好會合**：每一項的逾時、缺資料時怎麼表達、哪些結果必須到齊才能往下走
- **重新評估的時機**：
  - 某一項經常逾時：檢查它是否該移到唯讀副本，或改成非同步補上
  - 投票的結果幾乎總是全票一致：可能不需要投票，也可能三個角度其實是同一個角度

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Anthropic, "Building effective agents", 2024-12-19：<https://www.anthropic.com/engineering/building-effective-agents>（sectioning 與 voting、每個考量由各自的呼叫處理、平行的護欄、不同票數門檻）
- Xuezhi Wang et al., "Self-Consistency Improves Chain of Thought Reasoning in Language Models", ICLR 2023, arXiv:2203.11171：<https://arxiv.org/abs/2203.11171>
- Claude Docs — Rate limits：<https://platform.claude.com/docs/en/api/rate-limits>（token bucket、短時間爆量觸發限制）
- Spring AI Reference — Anthropic Chat（`disableParallelToolUse`）：<https://docs.spring.io/spring-ai/reference/api/chat/anthropic-chat.html>
- OpenJDK, JEP 444: Virtual Threads：<https://openjdk.org/jeps/444>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 3 章〈Parallelization〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
