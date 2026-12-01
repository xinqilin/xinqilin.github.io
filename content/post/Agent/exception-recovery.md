---
title: "例外處理與復原：模型服務故障時，agent 該怎麼失敗"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 5-1：從模型服務故障時重試疊加、助手沉默、恢復後重複發訊息出發，說明失敗的分類、只在一層重試、有副作用的動作只做一次、截斷的回答不當成答案，以及護欄失敗時不放行"
categories: ["Agent"]
tags: ["AI Agent", "Error Handling", "Resilience", "Spring AI", "Agentic Design Patterns", "On-call"]
---

> **Agent 系列** Part 5-1｜上一篇：[A2A](/post/agent/a2a/)｜下一篇：[Human-in-the-loop](/post/agent/human-in-the-loop/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-2 Agent 迴圈與 ReAct](/post/agent/agent-loop/)、[Part 2-3 平行化](/post/agent/parallelization/)。故事接在 [Part 4-3 A2A](/post/agent/a2a/) 之後，只看概念可以略過。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/a2a/)的最後，平台組列了一張月底的故障清單，其中最嚴重的一次發生在凌晨：

```diagram
title: 模型服務故障的那二十二分鐘
actors: H 值班工程師 | A 事故助手 | M 模型 API
H -> A: 錯誤率又升了，看一下
  03:12 order 的事故進行到第二個小時。
A -> M: 第 18 輪
M --> A: 529 overloaded [danger]
A -> M: 重試
M --> A: 529 overloaded [danger]
  SDK 自己會重試兩次，平台組外面又包了一層重試三次：這一輪實際送出了 12 個請求。
note A: 處理執行緒卡在重試裡 [danger]
  頻道裡一片沉默，沒有任何「助手目前無法使用」的提示。值班工程師以為助手還在查。
H -> A: 03:25 還在嗎？
note A: 03:34 恢復，從頭重做 [danger]
  排隊的訊息一起被處理。被中斷的那一輪從頭重做：時間線上同一個發現寫了兩次，頻道裡同一則建議發了三次。
```

這一晚暴露了三件事：

- **重試疊加**：每一層都覺得自己該重試，乘起來的請求量在服務恢復的瞬間又打了上去
- **失敗是沉默的**：助手沒有說它不行了，值班工程師等了二十分鐘
- **重做有副作用**：寫時間線、發訊息這些動作，在從頭重做時又做了一次

這一篇談 agent 的例外處理與復原：先分清楚是什麼失敗，再決定重試、降級、還是交給人；以及 agent 特有的難處：它的「失敗」不一定會拋出例外。

## 最簡單的做法與它的極限

第一版的做法是每個呼叫模型的地方都包一層 try-catch 加重試。這是開頭那晚的寫法，它的問題正好是那三件事：

- **重試沒有分類**：429、529、400 一律重試；400 永遠不會成功，529 在服務過載時重試只會更糟
- **重試沒有協調**：SDK、平台組的包裝、上游的排程，每一層各自重試
- **重試的單位太大**：一輪 agent 迴圈包含好幾次模型呼叫與工具執行，整輪重試就是整輪重做

## 核心機制

### 先分類：不是每種失敗都該重試

| 類型 | 例子 | 處理 |
|---|---|---|
| 暫時性的服務錯誤 | 429 rate limit、500、529 overloaded、逾時 | 有限次數的重試，遵守伺服器的指示 |
| 永久性的錯誤 | 400 請求格式、401 金鑰、403 權限 | 不重試，告警給人 |
| 回答不完整 | 被 `max_tokens` 截斷、填滿 context window、拒絕回答 | 不當成答案；調整後重來或改走別條路 |
| 工具執行失敗 | 查詢逾時、參數錯誤 | 把錯誤交給模型，讓它修正或換方法 |
| 看似合理的錯誤答案 | 推論錯了，但格式完全正常 | 不是例外，靠 [Reflection](/post/agent/reflection/) 與評估 |

Claude API 的錯誤文件把幾個細節說得很清楚：

- **529 `overloaded_error`**：API 因為所有使用者的高流量而暫時過載
- **429 不一定是速率限制**：也可能是用量達到每月的支出上限；這種 429 沒有 `retry-after`，在恢復之前會一直失敗
- **500 是否重試，看 `x-should-retry`**：回應帶 `x-should-retry: false` 就不要重試
- **SDK 預設最多重試兩次**（總共三次）：有 `x-should-retry` 就照它；否則重試連線錯誤、逾時、408、409、429 與 500 以上的狀態。等待時間有 `retry-after` 就照它，否則用 0.5 到 8 秒的指數退避

「回答不完整」那一列是 agent 特有的：HTTP 回應是 200，模型也確實回答了，但 `stop_reason` 告訴你它沒有正常結束。Claude 的文件列出幾種情況：`max_tokens` 表示達到上限、要提高上限或接著產生；`model_context_window_exceeded` 表示回應填滿了 context window，要當成被截斷；`refusal` 表示模型拒絕回答，可以讀 `stop_details`，改用備援的模型重試。

### 只在一層重試

Google《Site Reliability Engineering》談連鎖故障時，對重試有幾條很具體的建議：

- **一律用隨機化的指數退避**：重試沒有隨機分散，一個小擾動就會讓重試在同一時間湧上（逾時、重試與 jitter 的完整說明見 System Design 系列的 [Timeout、Retry、Backoff 與 Jitter](/post/systemdesign/timeout-retry-backoff/)）
- **限制每個請求的重試次數**，並考慮整個程序的**重試預算**，例如每分鐘最多重試 60 次，超過就直接失敗
- **不要在多層重試**：每一層都重試，最上層的一個請求，到最底層會變成各層嘗試次數的乘積。書中的例子是三層各重試 3 次（4 次嘗試），一個使用者動作在資料庫上變成 64 次嘗試

開頭那晚就是這個乘法：SDK 的 3 次嘗試，乘上平台組包裝的 4 次，一輪對話 12 個請求。平台組拿掉了自己的那一層，只保留 SDK 的重試（Spring AI 的 Anthropic 選項 `maxRetries` 預設為 2，和 SDK 一致），另外加上兩個 SDK 不管的東西：

- **每一輪的時間上限**：一輪對話最多 90 秒，超過就放棄這一輪並告訴值班工程師
- **連續失敗就降級**：連續 3 輪失敗，進入降級模式 5 分鐘，期間不再呼叫模型。這就是 circuit breaker 的開啟狀態；完整的狀態轉換見 System Design 系列的 [Circuit Breaker 與 Bulkhead](/post/systemdesign/circuit-breaker-bulkhead/)

### 降級，而不是沉默

降級模式不是「助手停機」，而是**不經過模型的版本**：事故助手的工具大多是普通的程式，不需要模型也能執行。值班工程師在頻道裡問問題時，降級模式直接回覆：

- 助手目前無法使用，原因與預計重試的時間
- 這個事故的告警原始資訊、最近一小時的部署、[Routing](/post/agent/routing/) 對應的 runbook 連結
- 時間線上最近的 5 則發現

這些資訊沒有經過整理，但比沉默好得多。另一個常見的選擇是**備援模型**：主要的模型不可用時改用另一個模型。平台組只在唯讀的摘要上用備援模型；建議類的回答在降級期間停用，因為 prompt 與評估都是針對主要模型調整的，換了模型，建議的品質沒有經過驗證。

### 工具的錯誤交給模型

工具失敗和模型失敗不一樣：查詢逾時、參數不對，這些模型多半能自己處理（換個參數、換個工具、或在結論裡寫明「沒查到」）。Spring AI 預設的 `DefaultToolExecutionExceptionProcessor` 就是這樣做的：工具拋出的 `RuntimeException`，訊息會送回給模型；checked exception 與 `Error` 則一律往外拋。要讓所有工具錯誤都往外拋，可以設定 `spring.ai.tools.throw-exception-on-error=true`。MCP 規範也有同樣的區分：工具執行的錯誤以 `isError: true` 回傳，讓模型能自我修正。

平台組的規則是：工具的錯誤訊息要寫給模型看，說清楚發生什麼事、能不能重試；不要把整段 stack trace 丟回去（裡面可能有連線字串，也浪費 context）。

### 有副作用的動作，只做一次

一輪 agent 迴圈裡，模型可能呼叫好幾個工具。如果在中途失敗、整輪重做，前面已經執行過的工具會再執行一次。唯讀的工具重做只是浪費；有副作用的工具（寫時間線、發訊息、提議決定）重做就是重複。

平台組的處理分兩層：

- **最重要的副作用移出模型的迴圈**：發到頻道的回覆，不再是模型呼叫的工具，而是一輪結束時由程式發送，以聊天平台的訊息 ID 為鍵，只發一次
- **剩下的副作用工具記帳**：同一輪裡同樣的工具、同樣的參數，第二次呼叫直接回傳第一次的結果

第二層有一個限制：模型重做時，措辭可能和第一次不同，帳本只擋得住完全相同的呼叫。這也是為什麼第一層更重要：能由程式做的副作用，就不要交給模型。

## 變體與取捨

| 做法 | 處理什麼 | 代價 |
|---|---|---|
| SDK 內建重試 | 暫時性的服務錯誤 | 無法和其他層協調 |
| 每一輪的時間上限 | 卡住的迴圈 | 慢但會成功的回答被放棄 |
| 降級模式 | 模型長時間不可用 | 要維護一條不經過模型的路徑 |
| 備援模型 | 主要模型不可用 | 行為不同，需要另外評估 |
| 副作用記帳 | 重做造成的重複 | 只擋得住完全相同的呼叫 |
| 把整個 agent 迴圈做成可恢復的工作流程 | 程序重啟、長時間的中斷 | 每一步都要持久化，複雜度高 |

最後一列是更徹底的做法：每一次模型呼叫與工具執行都持久化，重啟後從中斷的地方接續。平台組目前沒有走到這一步，因為事故助手的一輪通常不到一分鐘；下一篇的人工核准，等待時間可能是好幾分鐘，那時就需要了。

## Java 落地

### 一輪對話的處理

```java
@Component
class ChannelTurnHandler {

    private static final Duration TURN_DEADLINE = Duration.ofSeconds(90);

    private final IncidentAssistant assistant;
    private final AssistantAvailability availability;
    private final DegradedResponder degraded;
    private final ChannelPoster poster;

    // 建構子省略

    void handle(ChatMessage message) {
        String turnId = message.id();   // 聊天平台的訊息 ID；同一則訊息重送時不變
        if (availability.isDegraded()) {
            poster.postOnce(turnId, message.incidentId(), degraded.reply(message));
            return;
        }
        try {
            ChatResponse response = assistant.respond(message, turnId, TURN_DEADLINE);
            availability.recordSuccess();
            poster.postOnce(turnId, message.incidentId(), render(response));
        } catch (RuntimeException e) {
            availability.recordFailure(e);
            poster.postOnce(turnId, message.incidentId(),
                    "助手這一輪沒有完成（" + describe(e) + "）。\n\n" + degraded.reply(message));
        }
    }

    private String render(ChatResponse response) {
        ChatGenerationMetadata meta = response.getResult().getMetadata();
        return switch (meta.getFinishReasonCategory()) {
            case COMPLETED -> response.getResult().getOutput().getText();
            case TRUNCATED -> "回答在中途被截斷，沒有送出。請把問題拆小，或稍後再問一次。";
            case FILTERED -> "模型拒絕回答這個問題（" + meta.getFinishReason() + "）。";
            default -> "助手沒有產生完整的回答（" + meta.getFinishReason() + "）。";
        };
    }
}
```

`getFinishReasonCategory()` 是 Spring AI 把各家供應商的結束原因對應到共同分類的方式：`COMPLETED`、`TRUNCATED`（長度或 token 上限截斷）、`TOOL_CALL`、`FILTERED`（安全過濾或模型拒絕）等；原始的名稱仍可用 `getFinishReason()` 取得。

`AssistantAvailability` 記錄連續失敗的次數，達到 3 次就進入 5 分鐘的降級模式；它只計算暫時性的服務錯誤，400 與 401 這類永久性錯誤直接告警給平台組。

### 發送只做一次

```java
@Component
class ChannelPoster {

    private final JdbcClient jdbc;
    private final IncidentChannel channel;

    // 建構子省略

    void postOnce(String turnId, String incidentId, String text) {
        int inserted = jdbc.sql("""
                        insert into channel_replies (turn_id, incident_id) values (?, ?)
                        on conflict (turn_id) do nothing
                        """)
                .param(turnId).param(incidentId)
                .update();
        if (inserted == 1) {
            channel.post(incidentId, text);
        }
    }
}
```

先寫入、再發送：同一個 `turnId` 只有第一次寫入成功的那一方會發送。如果寫入後、發送前程序就掛了，這一則回覆會遺失；平台組接受這個取捨，因為漏一則可以再問，重複的建議則會造成混亂。（`on conflict do nothing` 是 PostgreSQL 的語法，MySQL 可以用 `insert ignore`。）

### 有副作用的工具記帳

```java
@Component
class SideEffectLedger {

    private final JdbcClient jdbc;

    // 建構子省略

    String once(String turnId, String tool, String arguments, Supplier<String> action) {
        String key = turnId + "|" + tool + "|" + sha256(arguments);
        Optional<String> previous = jdbc.sql("select result from side_effects where effect_key = ?")
                .param(key)
                .query(String.class)
                .optional();
        if (previous.isPresent()) {
            return previous.get();
        }
        String result = action.get();
        jdbc.sql("insert into side_effects (effect_key, result) values (?, ?)")
                .param(key).param(result)
                .update();
        return result;
    }
}
```

```java
@Tool(description = "把一則已確認的發現寫進事故時間線。")
String recordFinding(@ToolParam(description = "發現的內容，包含時間與依據") String finding,
                     ToolContext toolContext) {
    String turnId = (String) toolContext.getContext().get("turnId");
    String incidentId = (String) toolContext.getContext().get("incidentId");
    return ledger.once(turnId, "recordFinding", finding, () -> timeline.record(incidentId, finding));
}
```

同一個事故的訊息依序處理，不會有兩輪同時執行，所以帳本沒有處理並行寫入。

## 踩坑與 Gotchas

### 服務恢復的那一刻，自己又把它打掛了

拿掉外層重試之前，還有一個細節：平台組的包裝用的是固定 2 秒的重試間隔，沒有隨機化。03:34 服務恢復時，二十多分鐘裡排隊的訊息、加上每一則訊息的重試，在同一秒湧上，立刻收到了一批 429。對平台組來說，故障又延長了五分鐘。

這是 Google SRE 書中描述的情況：重試沒有隨機分散，一個擾動就會讓重試同時湧上並且自我放大。修正就是前面的三件事：只保留 SDK 的重試（它有指數退避）、每輪的時間上限、連續失敗就降級。降級期間排隊的訊息，恢復後由降級模式先回覆，不會全部擠去呼叫模型。

### 被截斷的建議

某次事故中，助手的回答停在這裡：「建議將 order-service 回滾到 v41，回滾之前」。值班工程師只看到前半句，就開始回滾。後半句原本要說的是「先確認 v42 的 schema 變更是否可以向下相容」，而答案是不行。

這一輪的 `stop_reason` 是 `max_tokens`：那天平台組剛把權衡問題的 effort 調高（[Part 3-3](/post/agent/reasoning/)），思考用掉了大部分的額度，回答只剩一半。HTTP 是 200，程式沒有檢查結束原因，就把半句話發了出去。

修正就是 `render` 裡的那個 switch：只有 `COMPLETED` 才發送內容，其他情況發送說明。被截斷的建議比沒有建議更危險。

### 資安相關：護欄失敗時，訊息照樣發出去

[Part 2-3](/post/agent/parallelization/) 的護欄檢查的是輸入裡有沒有夾帶指令；之後平台組又加了第二道護欄，檢查的是輸出：助手的回覆發到頻道之前，先檢查有沒有敏感資訊（token、密碼、個人資料）。這道檢查本身也呼叫模型。

第二道護欄沿用了第一道的逾時規則：護欄沒有回來，就照樣發布，只加上「未通過內容檢查」的標示。開頭那晚，護欄的呼叫同樣收到了 529，那一輪的回覆照樣發了出去，而它剛好引用了一段 log，裡面有一個服務帳號的 token。

對注入的檢查來說，「發布但標示」是可以接受的：讀的人看到標示，會對內容多一分懷疑。對敏感資訊的檢查來說卻不行：內容一發出去就已經洩漏了，標示什麼也擋不住。這是典型的「失敗時放行」（fail open）。OWASP LLM Top 10 的 LLM02 Sensitive Information Disclosure 談的正是模型輸出洩漏敏感資訊；這道護欄就是為了擋這件事而存在，它失敗時放行，等於沒有護欄。

平台組改成「失敗時擋下」（fail closed）：

- **護欄無法執行，就不發送原文**：改為發送降級模式的回覆，或只發送不含原始資料的摘要
- **先跑不需要模型的檢查**：token、金鑰格式、email 這類有固定格式的敏感資訊，用規則比對，不依賴模型；模型的檢查是第二道
- **護欄的失敗要告警**：護欄連續失敗，代表所有的回覆都在走降級的路徑，平台組要知道

原則很簡單：任何安全相關的檢查，失敗時的預設行為都是擋下，而不是放行。

### 下一步：讓 agent 動手之前，先等人點頭

這些修正之後，助手在故障時會說清楚自己的狀態，恢復後也不再重複。平台組開始討論下一步：半夜的低風險事故，例如某個無狀態服務的 pod 卡住，能不能讓助手自己重啟，而不是叫醒值班工程師？

到目前為止，助手的所有動作都是唯讀的。第一個會改變正式環境的動作，需要人核准；而等人核准可能要好幾分鐘，期間程序可能重啟、事故可能變化、核准的人可能看不懂要核准什麼。這是下一篇 [Human-in-the-loop](/post/agent/human-in-the-loop/) 要談的事。

## 何時用／何時別用

- **一定要做的**：
  - 分類失敗，只對暫時性的錯誤重試
  - 只在一層重試，用有隨機化的指數退避
  - 檢查結束原因，不把截斷或拒絕的回應當成答案
  - 失敗要讓使用者知道，不要沉默
  - 安全相關的檢查失敗時擋下
- **視情況做的**：
  - 降級模式：agent 是值班流程的一部分、沉默的代價高時
  - 副作用記帳：有寫入類的工具時
  - 備援模型：有能力另外評估備援模型的行為時
  - 可恢復的工作流程：一輪 agent 迴圈很長，或會等待外部事件（例如人工核准）時
- **重新評估的時機**：
  - 降級模式一個月觸發好幾次：檢查供應商的可用性與自己的速率限制，考慮備援
  - 截斷的比例上升：effort、`max_tokens` 與 context 的大小需要一起調整

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Claude Docs — Errors（529 overloaded、429 與支出上限、`x-should-retry`、SDK 預設重試兩次與退避方式）：<https://platform.claude.com/docs/en/api/errors>
- Claude Docs — Handling stop reasons（`max_tokens`、`model_context_window_exceeded`、`refusal`）：<https://platform.claude.com/docs/en/build-with-claude/handling-stop-reasons>
- Google, *Site Reliability Engineering*, Chapter 22 "Addressing Cascading Failures"（隨機化指數退避、每個請求的重試上限、重試預算、不要在多層重試）：<https://sre.google/sre-book/addressing-cascading-failures/>
- Spring AI Reference — Tools, Exception Handling（`DefaultToolExecutionExceptionProcessor`、`spring.ai.tools.throw-exception-on-error`）：<https://docs.spring.io/spring-ai/reference/api/tools.html>
- Spring AI Reference — ChatClient Responses, Finish Reason Categories：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/chatclient/responses.adoc>
- MCP Specification 2026-07-28 — Tools, Error Handling（`isError`）：<https://modelcontextprotocol.io/specification/2026-07-28/server/tools>
- OWASP Top 10 for LLM Applications 2025 — LLM02: Sensitive Information Disclosure：<https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 12 章〈Exception Handling and Recovery〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
