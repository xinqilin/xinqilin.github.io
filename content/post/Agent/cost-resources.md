---
title: "成本與資源：先量 token 花在哪，再用快取、模型分工與預算把它降下來"
date: 2026-11-30
draft: false
author: Bill.Lin
description: "Agent 系列 Part 5-5：從一次事故用掉四十萬 token、帳單翻倍出發，說明怎麼量 token 花在哪、prompt caching、依角色選模型、共享證據、依嚴重度給預算，以及 Denial of Wallet"
categories: ["Agent"]
tags: ["AI Agent", "Cost Optimization", "Prompt Caching", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 5-5｜上一篇：[評估與可觀測性](/post/agent/evaluation-observability/)｜下一篇：[拆解 coding agent](/post/agent/coding-agent/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 5-4 評估與可觀測性](/post/agent/evaluation-observability/)、[Part 4-1 多代理協作](/post/agent/multi-agent/)、[Part 3-3 推理技術](/post/agent/reasoning/)；程式沿用 [Part 1-1 工具使用](/post/agent/tool-use/)與 [Part 1-2 Agent 迴圈與 ReAct](/post/agent/agent-loop/)的寫法。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/evaluation-observability/)的最後，財務部門問平台組：這個月的帳單，為什麼是三個月前的兩倍？平台組打開 trace，挑了前一天的一次事故，從頭看它的 token 花在哪裡：

```diagram
title: 一次事故，三份同樣的 log
actors: C 協調者 | D 資料庫專家 | R 執行環境專家
note C: 用最大的模型分類告警
  分類告警只需要選一個標籤，用的卻是和撰寫結論同一個最大的模型。
C -> D: 查連線池
  協調者委派資料庫專家。專家的第一步，是查最近 30 分鐘的錯誤 log。
C -> R: 查 GC 與記憶體
  執行環境專家的第一步，也是查同一段錯誤 log。
note D: 同一段 log 讀了三次 [danger]
  協調者在委派之前自己也查過一次。三份一樣的 log，各自進了三個 context。
D --> C: 報告
  資料庫專家把查到的結果交回協調者。
R --> C: 報告
  執行環境專家也交回結果，協調者再把兩份報告合起來寫結論。
note C: 每一輪都重送整份前綴 [danger]
  每一輪呼叫，system prompt 和工具定義都整份重送，沒有快取。這次事故一共用了大約 40 萬個輸入 token。
```

這次事故的結論是對的，但花的錢有一大半沒有換到任何東西：

- **簡單的事用最大的模型**：分類告警和撰寫結論用同一個模型
- **同樣的資料讀了好幾次**：三個 context 各讀一次同一段 log
- **不變的內容每一輪都重送**：system prompt 和工具定義每次呼叫都重新計費

這一篇談成本與資源：怎麼知道錢花在哪裡，哪些可以省而不影響結論，哪些省了會有代價，以及成本本身怎麼變成一種攻擊面。

## 最簡單的做法與它的極限

最直覺的做法，是全面換成便宜的模型，或把 effort 全部調低。這兩個做法都省得到錢，但問題是**不知道會失去什麼**：分類告警換小模型可能完全沒差，判斷該不該擴容的取捨換小模型，可能就會重演 [Part 3-3](/post/agent/reasoning/) 那次沒算連線數的建議。

另一個極端是設一個每月的硬上限，用完就停。這會讓助手在月底某次大事故的中途突然不見。

省錢要像任何效能調校一樣：**先量，找到花最多的地方，一次改一件，用[評估](/post/agent/evaluation-observability/)確認品質沒有變差**。

## 核心機制

### 先量：token 花在哪

Spring AI 的 `gen_ai.client.token.usage` 指標依模型、操作等維度分類，但沒有「角色」，看不出是分類、協調者還是專家花的。平台組在每次呼叫後，依角色記錄 token（程式在後面），一週後的分布大致是：

| 角色 | 占輸入 token | 觀察 |
|---|---|---|
| 分類告警 | 4% | 用的是最大的模型 |
| 協調者 | 28% | 其中七成是每輪重送的 system prompt 與工具定義 |
| 專家代理 | 61% | 其中約一半是重查協調者已經查過的資料 |
| 撰寫報告、評審 | 7% | 評估時的評審呼叫占了大部分 |

這張表（故事中的數字）決定了先做什麼：協調者的重送和專家的重查，加起來就超過一半。

### 第一個槓桿：快取不變的前綴

Claude 的 prompt caching 會快取請求的**前綴**。快取的順序是 tools、system、messages，形成一個階層：某一層有變動，那一層和之後的所有層都會失效；修改工具定義（名稱、描述、參數）會讓整個快取失效。

| 項目 | 價格（相對於一般輸入 token） |
|---|---|
| 寫入快取，5 分鐘 | 1.25 倍 |
| 寫入快取，1 小時 | 2 倍 |
| 讀取快取 | 0.1 倍；Claude Opus 5.5 與 Sonnet 5.5 是 0.05 倍 |

快取預設存活 5 分鐘，每次被使用就重新計時，不另外收費。這些倍數會和 Batch API 的折扣疊加。

agent 迴圈幾乎是快取的理想情境：同一次調查裡，每一輪都帶著同一份 system prompt 和工具定義，而且間隔通常只有幾秒。以協調者為例（故事中的數字），固定前綴大約 8,000 token、一次事故呼叫 20 次：

- **沒有快取**：8,000 × 20 = 160,000 個 token，全部以一般價格計費
- **有快取**：第一次寫入 8,000 × 1.25 = 10,000，之後 19 次讀取 8,000 × 19 × 0.05 = 7,600，合計約等於 17,600 個一般 token

同樣的內容，前綴的部分大約只剩一成。這是唯一一個**不影響輸出品質**的槓桿，所以最先做。

有兩個限制要知道：

- **最小長度**：Claude Opus 5.5、Sonnet 5.5、Haiku 5.5 等模型，前綴至少要 512 token 才會被快取；短於這個長度不會報錯，只是不快取。分類告警的 prompt 很短，快取對它沒有幫助
- **平行的請求**：快取要等第一個回應開始之後才能被讀到；同時送出的平行請求，彼此用不到對方寫入的快取

### 第二個槓桿：不要重查已經查過的

[Part 4-1](/post/agent/multi-agent/) 讓每個專家有自己的 context，是為了讓它們專注、不被彼此的推論帶偏。但「各自的 context」不代表「各自重查同樣的原始資料」。

平台組讓協調者在委派之前，先把三種基本證據（錯誤 log 摘要、部署紀錄、錯誤率）查一次，放進委派內容；專家需要更細的資料（例如某個時間點的完整 stack trace）時才自己查。

這有一個代價：專家看到同一份證據摘要，獨立性會降低一些。平台組的折衷是只共享**原始資料的摘要**，不共享協調者的推論或假設。

### 第三個槓桿：對的模型做對的事

原書（Antonio Gulli、Mauro Sauco 的《Agentic Design Patterns》第 16 章）把這種做法稱為資源感知的最佳化：依任務的難度、預算與時間，在準確但昂貴的模型和快速便宜的模型之間選擇。2026-11-30 查證的 Claude 定價（每百萬 token）：

| 模型 | 輸入 | 輸出 | 適合 |
|---|---|---|---|
| Claude Opus 5.5 | $4 | $20 | 協調者的結論、需要取捨的判斷 |
| Claude Sonnet 5.5 | $2 | $10 | 專家代理的調查 |
| Claude Haiku 5.5 | $0.10（prompt 在 10 萬 token 以內） | $0.50 | 分類、抽取、路由 |

Haiku 5.5 的輸入價格是 Opus 5.5 的四十分之一。分類告警從 Opus 換成 Haiku，那 4% 幾乎就歸零了。

更進一步的是**串接**（cascade）：先用便宜的模型，不夠好時才交給貴的。Chen 等人的 FrugalGPT 把降低 LLM 成本的方法分成三類：調整 prompt、近似 LLM、LLM 串接；他們的串接方法學習對不同的查詢使用哪些模型組合，在實驗中能以最多降低 98% 的成本達到最好的單一模型（例如 GPT-4）的表現，或在相同成本下把準確率提高 4%。

平台組的串接很簡單：Haiku 分類的結果是 `OTHER`（[Part 2-2](/post/agent/routing/) 的「不確定」類別）時，交給 Sonnet 再分類一次。

### 第四個槓桿：預算，以及用完時怎麼辦

[Part 1-2](/post/agent/agent-loop/) 的 `LoopBudget` 限制了單次調查的步數、時間與 token。平台組現在依事故的嚴重度給不同的預算，而且預算用完不是停止，而是**降級**：收尾、交出目前的結論，之後只回答指揮官直接問的問題。原書也提到同樣的原則：偏好的資源不可用時，切換到較便宜的選項來維持服務，而不是完全失敗。

不需要即時回應的單次呼叫，還可以用 Claude 的 Message Batches API：成本降低 50%，大多數批次在一小時內完成，最長 24 小時。這適合 [Part 5-4](/post/agent/evaluation-observability/) 評估裡的評審呼叫，不適合 agent 迴圈本身：迴圈的每一步都要等上一步的回應，不能等上一小時。

## 變體與取捨

| 槓桿 | 省多少 | 代價 |
|---|---|---|
| 快取前綴 | 重複的前綴大約只剩一成 | 前綴要穩定；寫入比一般輸入貴 25% |
| 共享證據 | 專家的重查 | 專家的獨立性降低；協調者要決定共享什麼 |
| 小模型做簡單的事 | 依價差，可以很多 | 品質風險，一定要用評估確認 |
| 降低 effort | 思考與工具呼叫都會變少 | 困難的問題可能想得不夠 |
| 依嚴重度給預算 | 成本有上限 | 預算用完時只能給出較粗的結論 |
| Batch API | 50% | 延遲最長 24 小時；只適合不需要即時回應的單次呼叫 |

順序很重要：先做不影響品質的（快取、去掉重查），再做有取捨的（換模型、降 effort、預算），而有取捨的每一項都要先跑評估。

## Java 落地

### 每個角色明確指定模型

```java
enum Role { CLASSIFIER, CLASSIFIER_FALLBACK, COORDINATOR, SPECIALIST, JUDGE }

@Component
class ModelPolicy {

    private static final AnthropicCacheOptions AGENT_LOOP_CACHE = AnthropicCacheOptions.builder()
            .strategy(AnthropicCacheStrategy.CONVERSATION_HISTORY)
            .build();

    AnthropicChatOptions optionsFor(Role role) {
        return switch (role) {
            case CLASSIFIER -> AnthropicChatOptions.builder()
                    .model("claude-haiku-5-5").maxTokens(300).build();
            case CLASSIFIER_FALLBACK -> AnthropicChatOptions.builder()
                    .model("claude-sonnet-5-5").maxTokens(300).build();
            case SPECIALIST -> AnthropicChatOptions.builder()
                    .model("claude-sonnet-5-5").maxTokens(4_000)
                    .cacheOptions(AGENT_LOOP_CACHE).build();
            case COORDINATOR -> AnthropicChatOptions.builder()
                    .model("claude-opus-5-5").maxTokens(8_000)
                    .thinkingAdaptive()
                    .cacheOptions(AGENT_LOOP_CACHE).build();
            case JUDGE -> AnthropicChatOptions.builder()
                    .model("claude-sonnet-5-5").maxTokens(1_000).build();
        };
    }
}
```

每次呼叫都用 `.options(modelPolicy.optionsFor(role))` 帶上，和 [Part 3-3](/post/agent/reasoning/) 帶 options 的寫法相同。3-3 依問題決定 effort 的邏輯不變，只是協調者的設定多了模型與快取。

Spring AI 的 `AnthropicCacheStrategy` 有五種：`NONE`（預設）、`SYSTEM_ONLY`、`TOOLS_ONLY`、`SYSTEM_AND_TOOLS`、`CONVERSATION_HISTORY`。agent 迴圈每一輪都重送整段對話，所以用 `CONVERSATION_HISTORY`，連同對話一起快取；Anthropic 一個請求最多 4 個快取斷點，Spring AI 會自己計算，到上限就不再加。`AnthropicCacheOptions` 另有 `cacheToolResults` 選項，搭配 `CONVERSATION_HISTORY` 時，會把快取斷點放在最後一個工具結果上，讓工具的輸出在下一輪也能被快取。

### 依角色記錄 token

```java
@Component
class TokenLedger {

    private final MeterRegistry registry;

    // 建構子省略

    void record(Role role, ChatResponse response) {
        Usage usage = response.getMetadata().getUsage();   // 工具迴圈裡每一次模型呼叫的總和
        long cacheRead = Objects.requireNonNullElse(usage.getCacheReadInputTokens(), 0L);
        long cacheWrite = Objects.requireNonNullElse(usage.getCacheWriteInputTokens(), 0L);
        count(role, "input", usage.getPromptTokens() - cacheRead - cacheWrite);   // promptTokens 已含快取的部分
        count(role, "output", usage.getCompletionTokens());
        count(role, "cache_read", cacheRead);
        count(role, "cache_write", cacheWrite);
    }

    private void count(Role role, String kind, long tokens) {
        registry.counter("incident.assistant.tokens", "role", role.name(), "kind", kind).increment(tokens);
    }
}
```

快取讀取與寫入的 token 數，用 Spring AI 2.0 加進 `Usage` 的 `getCacheReadInputTokens()` 與 `getCacheWriteInputTokens()` 取得。不要轉型 `getNativeUsage()`：`ChatClient` 的工具迴圈跑過不只一次模型呼叫時，`Usage` 是各次的總和，原生的物件沒辦法合併，這時會是 `null`；協調者和專家幾乎每一輪都會用工具。另外，2.0.3 起 Anthropic 的 `getPromptTokens()` 已經包含快取讀寫的 token，所以記 `input` 時要扣掉，不然會重複計算。四種 token 的價格不同，所以分開記，金額在儀表板上用定價換算。`cache_read` 長期是零，就代表快取沒有生效（踩坑會遇到）。

### 委派時附上已經查過的證據

```java
record EvidenceSnapshot(ErrorLogSummary errors, DeploySearch deploys, ErrorRateSeries errorRate) {

    String render() {
        return """
                ## 協調者已經查過的資料（不要重查同一個時間範圍；需要更細的資料時再查）
                錯誤 log：%s
                部署：%s
                錯誤率：%s
                """.formatted(errors, deploys, errorRate);
    }
}
```

`ErrorLogSummary`、`DeploySearch`、`ErrorRateSeries` 是 [Part 1-1](/post/agent/tool-use/) 工具回傳的 record，本來就是精簡過的摘要。`Delegation` 多了一個 `EvidenceSnapshot` 欄位，`render()` 把它接在事故狀態之後。只放查詢的結果，不放協調者的假設。

### 每小時的花費上限

```java
@Component
class SpendGuard {

    private final JdbcClient jdbc;
    private final long hourlyLimitMicros;

    // 建構子省略

    boolean allowNewInvestigation() {
        long spent = jdbc.sql("""
                        select coalesce(sum(cost_micros), 0) from llm_spend
                        where at > now() - interval '1 hour'
                        """)
                .query(Long.class)
                .single();
        return spent < hourlyLimitMicros;
    }

    void record(Role role, String model, long costMicros) {
        jdbc.sql("insert into llm_spend (at, role, model, cost_micros) values (now(), ?, ?, ?)")
                .params(role.name(), model, costMicros)
                .update();
    }
}
```

```java
void onAlert(Alert alert) {
    Incident incident = incidents.findOrOpen(alert);   // 同一服務、同一類告警，30 分鐘內歸到同一個事故
    if (!incident.isNew()) {
        incident.attach(alert);                        // 不另外開一次調查
        return;
    }
    if (!spendGuard.allowNewInvestigation()) {
        channel.post(incident.id(), "助手這一小時的用量已達上限，這次事故請依 runbook 處理；平台組已收到通知。");
        alerts.notifyPlatformTeam("spend-limit", incident.id());
        return;
    }
    investigations.start(incident);
}
```

花費記在資料庫而不是記憶體，因為助手跑在多個實例上；上限只擋**新的**調查，進行中的事故不受影響。

## 踩坑與 Gotchas

### 開頭那次：三份同樣的 log

改動照「先免費、後取捨」的順序分三次上線，每次都跑 [Part 5-4](/post/agent/evaluation-observability/) 的評估：

- **快取**：評估分數不變；協調者的輸入 token 以等價成本計，降到原本的三成左右
- **共享證據**：評估分數不變；專家的輸入 token 少了將近一半
- **分類改用 Haiku、`OTHER` 交給 Sonnet**：分類的任務全部通過；分類的成本幾乎歸零

一個月後的帳單，回到了三個月前的水準。這些數字是故事裡的，但順序是重點：每一步都先確定品質沒變，才做下一步。

### 快取命中率是零

快取上線一週，`cache_read` 一直是零，`cache_write` 卻每次都有：每次呼叫都在付 1.25 倍的寫入費，卻從來沒讀到。

原因有兩個。第一個是 system prompt 的開頭有一行「現在時間：2026-11-20T03:14:07+08:00；事故編號：INC-2291」。Claude 的文件說明，快取是對到斷點為止的整段前綴計算雜湊，斷點之前任何一個區塊改變，下一次請求的雜湊就不同。每次呼叫的時間都不一樣，前綴也就每次都不一樣。修正方法是把會變的資訊移到 user message，system prompt 只放不變的內容。

第二個原因花了更久才找到：[Part 4-2](/post/agent/mcp/) 接上的 MCP 伺服器，每次列出的工具順序不固定。工具定義在快取階層的最上層，改變工具定義會讓整個快取失效，順序不同也是不同的前綴。平台組在把 MCP 工具交給模型之前，先依名稱排序。

文件也提醒：如果 `cache_creation_input_tokens` 和 `cache_read_input_tokens` 都是 0，通常代表 prompt 沒達到最小長度。

### 預算用在了最不該省的時候

依嚴重度分預算之前，所有事故用同一個預算。某次 SEV1 的大範圍故障持續了兩個小時，助手在第四十分鐘用完預算，停止回應。那正是指揮官最需要整理時間線的時候。

最長的事故往往就是最重要的事故，用同一個上限去切，切到的剛好是最不該省的地方。現在的規則：

- **預算依嚴重度**：SEV1 的上限是 SEV3 的十倍
- **用完時降級，不停止**：保留收尾的額度，交出目前的結論；之後只回答指揮官直接問的問題，改用較小的模型
- **預算用完要通知人**：平台組收到通知後，可以手動提高這次事故的預算

### 資安相關：一個小時三千則告警

某天凌晨，一個新上線的壓力測試工具設定錯誤，把告警的 webhook 當成目標，一小時內送出了三千則格式正確的告警。每一則都觸發一次分類和一次調查。等到早上有人發現時，那一小時的花費超過了平常一整週。

這次是設定錯誤，但同樣的路徑換成攻擊者，就是 OWASP Top 10 for LLM Applications 2025 的 LLM10 Unbounded Consumption：應用程式允許使用者進行過量、不受控制的推論，帶來服務阻斷、經濟損失、模型被竊取與服務品質下降等風險。其中的 Denial of Wallet，就是利用雲端 AI 服務按使用量計費的特性，大量觸發操作，讓提供者承擔無法負擔的成本。OWASP 的緩解措施包括：速率限制與配額、動態管理資源分配，以及持續監控與異常偵測。

平台組的處理：

- **webhook 要驗證來源**：告警必須帶著監控系統的簽章，簽章不對直接拒絕
- **告警先歸併**：同一服務、同一類告警，30 分鐘內歸到同一個事故，只開一次調查（上面的 `onAlert`）
- **每小時的花費上限**：`SpendGuard` 擋住新的調查，並通知平台組；進行中的事故不受影響
- **token 速率的異常告警**：每分鐘的 token 用量超過平常的五倍，就告警給平台組

### 回頭看這一年

到這裡，事故助手已經有了這個系列談過的所有模式：工具、迴圈、記憶、檢索、串接、路由、平行、反思、規劃、目標、推理、學習、多代理、MCP、A2A、復原、人工核准、護欄、評估、成本控制。每一個都是因為某一次事故才加上去的。

平台組常被別的團隊問：如果從頭做一個 agent，哪些要先做？要回答這個問題，先看一個大家每天都在用、也已經被大量使用的 agent，看它怎麼把這些模式組合起來。下一篇，[拆解 coding agent](/post/agent/coding-agent/)。

## 何時用／何時別用

- **一定要做的**：
  - 依角色記錄 token，知道錢花在哪
  - 穩定的前綴就開快取；會變的內容放在前綴之後
  - 每個角色明確指定模型，不依賴預設值
  - 外部觸發的入口要驗證、歸併、限速，並有花費上限
- **要先跑評估再做的**：
  - 換成較小的模型
  - 降低 effort
  - 共享證據給專家
- **預算的原則**：依重要性分配；用完時降級並通知人，不要無聲地停止
- **重新評估的時機**：
  - `cache_read` 長期為零：前綴不穩定
  - 某個角色的成本突然上升：先看 trace，再決定要不要換模型
  - 定價改變時：重新算一次各角色的模型選擇

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Claude Docs — Prompt caching（tools → system → messages 的階層與失效規則、價格倍數、5 分鐘存活並在使用時重新計時、最小長度、平行請求、快取的 usage 欄位、2026-11-30 查證的定價）：<https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
- Claude Docs — Batch processing（成本降低 50%、大多數一小時內完成、24 小時期限）：<https://platform.claude.com/docs/en/build-with-claude/batch-processing>
- Spring AI Reference — Anthropic Prompt Caching（`AnthropicCacheOptions`、五種 `AnthropicCacheStrategy`、`cacheToolResults`）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/models/anthropic/prompt-caching.adoc>
- Spring AI Reference — Response Metadata（工具迴圈的 usage 是各次呼叫的總和、此時 `getNativeUsage()` 為 `null`、統一的快取欄位）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/chatclient/response-metadata.adoc>
- Spring AI — Upgrading to 2.0（`ToolCallingAdvisor` 累計 usage；2.0.3 起 Anthropic 的 `getPromptTokens()` 包含快取 token）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/upgrading/spring-ai-2-0.adoc>
- Lingjiao Chen, Matei Zaharia, James Zou, "FrugalGPT: How to Use Large Language Models While Reducing Cost and Improving Performance", arXiv:2305.05176：<https://arxiv.org/abs/2305.05176>
- OWASP Top 10 for LLM Applications 2025 — LLM10: Unbounded Consumption（Denial of Wallet、速率限制、資源分配、監控）：<https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 16 章〈Resource-Aware Optimization〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
