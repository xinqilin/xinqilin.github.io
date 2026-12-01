---
title: "Agent 迴圈與 ReAct：迴圈怎麼跑、什麼時候停、停下來怎麼收尾"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 1-2：從一次查了四分鐘仍無法判斷的告警出發，拆解 agent 迴圈與 ReAct 的思考、行動、觀察，說明步數、時間、token 與重複偵測等停止條件，以及停下來時如何收尾"
categories: ["Agent"]
tags: ["AI Agent", "ReAct", "Agent Loop", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 1-2｜上一篇：[工具使用](/post/agent/tool-use/)｜下一篇：[Context 與記憶](/post/agent/context-memory/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-1 工具使用](/post/agent/tool-use/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

Part 0 的踩坑裡提過，助手上線第一週有一次停不下來的迴圈。那一次平台組調低了呼叫次數的上限就收工了；這一篇回頭把它查清楚。

那天凌晨 1:40，告警來自結算服務 settlement：

```diagram
title: 四分鐘、二十幾次查詢，結論是「無法判斷」
actors: H 值班工程師 | S 助手程式 | M 模型
S -> M: 告警與工具清單
  凌晨 1:40，結算服務 settlement 的 5xx 升到 4%。這個服務每 15 分鐘跑一次批次，錯誤率本來就會週期性跳動。
pause H: 等助手的摘要
  值班工程師已經醒了，手機上開著告警，等著助手送來摘要。
M --> S: 查 30 分鐘錯誤率
  模型先查最近 30 分鐘的錯誤率，想找出錯誤從什麼時候開始升。
S -> M: 鋸齒狀，看不出起點
  30 分鐘裡有兩個尖峰，剛好對上批次的時間，看不出明確的起點。
M --> S: 改查 60 分鐘
  模型判斷資料不夠長，把範圍拉大到 60 分鐘。
S -> M: 還是鋸齒狀
  多了兩個尖峰，形狀一模一樣。
note M: 再查 120、180 分鐘和部署紀錄 [danger]
  接著它把範圍拉到 120、180 分鐘，中間穿插查部署紀錄，拿到的都是同樣的鋸齒。框架的上限是單一工具 40 次、合計 150 次，離觸發還很遠。
M --> S: 無法判斷 [danger]
  四分鐘、二十幾次工具呼叫之後，模型的結論是「無法判斷」。
S -> H: 四分鐘後：無法判斷 [danger]
  摘要送到時，值班工程師已經自己打開 dashboard 看了三分鐘。
```

事後翻呼叫紀錄，平台組只看得到一串工具名稱和參數：`errorRateSeries(30)`、`errorRateSeries(60)`、`deploysSince(...)`、`errorRateSeries(120)`……看不出模型為什麼要這樣查。四分鐘花在哪裡也說不清楚：是模型回應慢、工具慢，還是單純輪數太多？

Part 0 的修法是調低呼叫次數上限，超過時讓模型收尾。這擋住了失控，卻沒有回答幾個更根本的問題：`call()` 裡面一輪一輪到底發生了什麼？什麼時候該停？停下來的時候，值班的人會拿到什麼？要回答這些，得把那個迴圈從框架裡拿出來看。

## 最簡單的做法與它的極限

最簡單的做法，就是他們一直在用的：`ChatClient` 的 `call()` 加上工具，迴圈交給框架，停止條件只有呼叫次數上限。大部分事故這樣就夠了，但接下來兩週又出了幾次狀況：

- **次數管不到時間**：有一晚 log 平台變慢，`errorLogSummary` 每次要 40 秒。模型只呼叫了五次，完全在上限內，摘要卻在四分鐘後才送到。值班的人在乎的是幾分鐘拿到摘要，不是呼叫了幾次
- **繞著上限走**：`errorRateSeries` 撞到單一工具 3 次的上限後，模型改用 `connectionPoolUsage` 和 `deploysSince` 繼續查，直到撞上合計 12 次的上限才停。每個工具的上限都守住了，整體還是查滿了 12 次
- **停下來的樣子無法控制**：撞到上限時，框架回一個錯誤結果給模型，接下來怎麼收尾由模型自己決定。有時寫得很完整，有時只有一句「已達查詢上限，無法判斷」
- **看不到理由**：呼叫紀錄只有「做了什麼」，沒有「為什麼這樣做」，settlement 那晚的問題到現在還是沒人說得清楚

這幾個問題有同一個根源：什麼時候停、停下來怎麼收尾，本來就是迴圈的一部分，但迴圈不在他們手上。

## 核心機制：迴圈、ReAct 與停止條件

### 迴圈本身

把框架拆開來看，`call()` 裡面做的事情只有這些：

```text
歷史 = [system prompt, 告警]
重複：
    回應 = 呼叫模型(歷史, 工具清單)
    如果回應裡沒有工具呼叫：回傳回應的文字，結束
    逐一執行回應裡要求的工具
    歷史 += [回應, 每個工具的結果]
```

就是一個 while 迴圈。[上一篇](/post/agent/tool-use/)看過其中一輪的來回；agent 不過是把這個來回一直重複，直到模型不再要求工具為止。真正難的部分不在迴圈，而在兩件事：每一輪模型憑什麼決定下一步，以及迴圈該在什麼時候、用什麼方式結束。

### ReAct：每一步先說理由

平台組先做了一件最小的事：在 system prompt 裡要求模型「每次呼叫工具前，先用一句話說明你想確認什麼」，再把這句話記進 log。

重播 settlement 那晚的事故，log 裡的理由是這樣的：「看不出明確的起點，拉長時間範圍再看一次」，同樣的意思連續出現了四次；中間穿插「可能和部署有關，查一下部署紀錄」。它從頭到尾沒有考慮過一件事：這些尖峰可能本來就是正常的。而 settlement 的 runbook 第一段就寫著：「每 15 分鐘的批次會造成 5xx 尖峰，低於 5% 屬正常」。模型一直認定問題出在「找不到起點」，所以從來沒有去翻 runbook。

修法用的是[上一篇](/post/agent/tool-use/)的規則：每次都需要的資料，由程式先查好放進 prompt。runbook 改成在第一輪就跟著告警一起送進去。再重播一次，模型兩輪就下了結論：「尖峰時間與批次吻合，峰值 4% 低於 runbook 的 5% 門檻，建議觀察」。

這個「先寫理由、再採取行動、看完結果再寫下一個理由」的做法，有一個名字：**ReAct**（Reasoning + Acting）。它出自 Yao 等人 2022 年的論文，提出時還沒有原生的 tool calling，做法是用 few-shot 範例教模型輸出這樣的文字：

```text
Thought: 我需要先知道 X 是什麼
Action: search[X]
Observation: （程式執行搜尋後，把結果貼回來）
Thought: X 是……接下來要查 Y
Action: lookup[Y]
...
Action: finish[答案]
```

程式解析 `Action` 那一行去執行，再把結果當成 `Observation` 接回去。論文用 PaLM-540B 做實驗，幾個結果到今天仍然有參考價值：

- **推理能引導行動**：在 ALFWorld 和 WebShop 這兩個需要多步操作的決策任務上，只給一到兩個範例的 ReAct，成功率比用任務資料訓練出來的模仿學習與強化學習方法，分別高出 34 與 10 個百分點
- **想的頻率可以不同**：在問答、事實查核這類知識密集的任務，每一步都先想再做；在動作很多的決策任務，讓模型自己決定什麼時候需要想
- **接上外部資料，幻覺變少**：在 HotpotQA 的抽樣錯誤分析裡，只推理不行動的 CoT，失敗案例有 56% 是幻覺；ReAct 的失敗案例裡沒有一例是幻覺
- **但 ReAct 有自己的失敗方式**：它的失敗有 47% 屬於推理錯誤，其中一個常見模式是**反覆產生前面的想法和動作，跳不出迴圈**；另外 23% 是搜尋沒拿到有用的資訊，模型被帶偏之後很難回到正軌

最後兩點，幾乎就是 settlement 那晚的描述：工具回傳的鋸齒看不出起點（沒拿到有用的資訊），模型就一再重複同樣的查詢（跳不出迴圈）。論文最後提出的組合方法之一，就是 ReAct 在固定步數內（HotpotQA 設 7 步）答不出來時，退回改用另一種方法（多次取樣的 CoT 再投票，CoT-SC）回答。換句話說，**停止條件與退路，從 ReAct 提出的那天起就是它的一部分**。

### 今天的 ReAct 長什麼樣子

2022 年的 ReAct 靠解析文字，今天大多被原生的 tool calling 取代：`Action` 變成結構化的工具呼叫，`Observation` 變成工具結果，不必再解析字串。`Thought` 則有兩種形式：一種是像平台組這樣，要求模型在工具呼叫前寫一句理由；另一種是模型內建的推理，例如 Anthropic 文件中的 interleaved thinking，讓模型在同一輪的工具呼叫之間思考，讀完每個工具結果再決定下一步。

迴圈的骨架沒有變。變的是，程式不再需要教模型「怎麼呼叫」，只需要決定「呼叫到什麼時候」。

### 停止條件與收尾

Anthropic 在〈Building effective agents〉裡描述 agent 時提到兩件事：每一步都要從環境取得真實的回饋（例如工具結果）來評估進度，以及加上停止條件（例如最大迭代次數）來維持控制。平台組把停止條件整理成這張表：

| 條件 | 保護什麼 | 注意 |
|---|---|---|
| 模型不再要求工具 | 正常出口 | 唯一不需要收尾的情況 |
| 步數上限 | 無窮迴圈 | 最簡單，但和時間、成本都沒有直接關係 |
| 時間上限 | 值班的人等不了 | 要預留收尾的時間；單次工具呼叫也要有自己的 timeout |
| token 預算 | 成本 | 每一輪都重送整段歷史，累計的 token 隨輪數加速成長 |
| 重複偵測 | ReAct 跳不出迴圈的模式 | 要定義什麼才算「重複」，見後面的踩坑 |
| 外部取消 | 已經不需要的工作 | 例如告警自己解除了 |

表裡最容易被忽略的是第一欄以外的那個動作：**停下來之後做什麼**。直接丟出例外，值班的人什麼都拿不到；讓迴圈默默結束，可能只拿到一句「無法判斷」。平台組的做法是多呼叫模型一次，告訴它為什麼停、不要再呼叫工具，請它用目前已有的證據寫出結論，並標出哪些還沒有查證：

```mermaid
flowchart TD
    A[告警與 runbook] --> M{呼叫模型}
    M -->|沒有工具呼叫| D[送出結論]
    M -->|要求工具| T[執行工具，結果加進歷史]
    T --> C{步數、時間、token、重複、取消}
    C -->|還在預算內| M
    C -->|任一條件成立| W[收尾：說明停止原因，請模型用現有證據寫結論]
    W --> D
```

收尾讓「停下來」從失敗變成一種有用的結果：值班的人拿到的是「已確認什麼、可能是什麼、還沒查什麼」，而不是一個例外。

## 變體與取捨

### 迴圈由誰來跑

| 做法 | 換到 | 付出 |
|---|---|---|
| 框架內建迴圈（`ChatClient` 自動掛上的 `ToolCallingAdvisor`） | 幾行程式就能用，觀測與 advisor 鏈都由框架處理 | 停止條件只有框架提供的呼叫次數上限 |
| 繼承 `ToolCallingAdvisor`，覆寫每一輪前後的 hook | 保留框架的鏈，又能在每一輪插入自己的邏輯；Spring AI 文件把預算控制、核准閘門都列為這種寫法的用途 | 要熟悉 advisor 的生命週期 |
| 自己寫迴圈（`ChatModel` 加 `ToolCallingManager`） | 每一輪都看得到、停得下來，邏輯一目了然 | 文件提醒：關掉 `ToolCallingAdvisor` 自己跑迴圈，會失去它提供的觀測與 advisor 組合，要自己補上 |

平台組選了第三種。不是因為它最好，而是他們需要先親手寫一次，才知道框架替他們做了什麼。等停止條件穩定下來，再搬進 advisor 的 hook 裡也不遲。

### 理由要不要寫出來

- **要求模型寫出理由**：軌跡變得可讀，除錯和稽核都靠它，settlement 的問題就是這樣找到的。代價是每一步多一些 token 與延遲
- **交給模型內建的推理**：不用自己設計格式，但看得到多少取決於供應商與模型版本，有些只回傳摘要，有些預設完全不回傳。依賴它做觀測，換模型時要重新確認
- **每一步都想，或偶爾想**：照 ReAct 論文的經驗，查證型的任務適合每一步都想；動作很多、每一步都很單純的任務，可以讓模型自己決定

### 停止條件用哪幾個

步數上限最簡單，但它和「值班的人等了多久」「花了多少錢」都沒有直接關係；時間與 token 預算才是使用者真正在意的東西，代價是需要更多計量。重複偵測能抓到 ReAct 跳不出迴圈的模式，但會誤判合理的重複，例如回滾之後每分鐘查一次錯誤率。重複的定義也有粗細之分：只比對呼叫的名稱與參數最簡單；連結果一起比對更精確，參數相同但結果變了，代表有新資訊，不該算重複，代價是迴圈要保留每個呼叫上次的結果。不過兩種都有盲點：settlement 那晚每次查詢的分鐘數都不同，精確比對抓不到，真正擋得住它的是步數與時間。實務上，平台組的組合是：步數當最後一道保險、時間是主要的預算、token 用來防成本失控、重複偵測抓「同樣的呼叫出現第三次」。

## Java 落地：自己寫一次迴圈

Spring AI 2.0 起，`ChatModel.call()` 不再自己執行工具：回應裡有工具呼叫時，原樣交還給呼叫端，由呼叫端決定要不要執行、要不要再呼叫模型。自己寫迴圈就從這裡開始，用到的元件有：

- **`ToolCallingManager`**：依模型的要求執行工具，回傳加上了工具呼叫與結果的對話歷史。Spring Boot 會自動設定一個
- **`response.hasToolCalls()`**：這一輪模型有沒有要求工具
- **`getOutput().getToolCalls()`**：每個要求的工具名稱與參數，可以在執行前檢查
- **`getMetadata().getUsage()`**：這一輪用了多少 token

先把預算寫成設定：

```java
record LoopBudget(int maxSteps, Duration timeLimit, Duration wrapUpReserve, int maxTokens) {}

record Investigation(String conclusion, String stopReason, int steps, int tokens) {}
```

迴圈本身：

```java
@Service
class IncidentInvestigator {

    private static final Logger log = LoggerFactory.getLogger(IncidentInvestigator.class);

    private static final String SYSTEM = """
            你是 on-call 助手。用工具查證據，找出最可能的原因並提出處置建議。
            每次呼叫工具前，先用一句話說明你想確認什麼。
            資料看不出結論時直接說，並列出已經排除的可能，不要一再擴大查詢範圍。
            你不能執行任何變更，只能提出建議。
            """;

    private final ChatModel chatModel;
    private final ToolCallingManager toolCallingManager;
    private final ToolCallback[] tools;
    private final RunbookRepository runbooks;
    private final LoopBudget budget;

    IncidentInvestigator(ChatModel chatModel, ToolCallingManager toolCallingManager,
                         IncidentTools incidentTools, RunbookRepository runbooks, LoopBudget budget) {
        this.chatModel = chatModel;
        this.toolCallingManager = toolCallingManager;
        this.tools = ToolCallbacks.from(incidentTools);
        this.runbooks = runbooks;
        this.budget = budget;
    }

    Investigation investigate(Alert alert, BooleanSupplier resolved) {
        ChatOptions options = ToolCallingChatOptions.builder()
                .toolCallbacks(tools)
                .toolContext(Map.of("environment", alert.environment()))
                .build();
        // 每次都需要的 runbook 由程式先放進來，不等模型想到才查
        String firstMessage = alert.summary() + "\n\n這個服務的 runbook：\n" + runbooks.findByService(alert.service());
        Prompt prompt = new Prompt(List.of(new SystemMessage(SYSTEM), new UserMessage(firstMessage)), options);

        Instant stopAt = Instant.now().plus(budget.timeLimit()).minus(budget.wrapUpReserve());
        Map<String, Integer> callCounts = new HashMap<>();
        int tokens = 0;

        for (int step = 1; ; step++) {
            ChatResponse response = chatModel.call(prompt);
            tokens += totalTokens(response);
            AssistantMessage output = response.getResult().getOutput();
            List<String> calls = output.getToolCalls().stream().map(c -> c.name() + c.arguments()).toList();
            log.info("incident={} step={} thought={} calls={} tokens={}", alert.id(), step, output.getText(), calls, tokens);

            if (!response.hasToolCalls()) {
                return new Investigation(output.getText(), null, step, tokens);
            }

            // 名稱與參數字串完全相同，才算同一個呼叫
            boolean looping = false;
            for (String call : calls) {
                looping |= callCounts.merge(call, 1, Integer::sum) >= 3;
            }

            ToolExecutionResult result = toolCallingManager.executeToolCalls(prompt, response);
            prompt = new Prompt(result.conversationHistory(), options);

            String stopReason = resolved.getAsBoolean() ? "告警已經解除"
                    : looping ? "同樣的查詢已經做了三次"
                    : step >= budget.maxSteps() ? "已經查了 " + step + " 輪"
                    : Instant.now().isAfter(stopAt) ? "時間快到了"
                    : tokens >= budget.maxTokens() ? "token 預算用完了"
                    : null;
            if (stopReason != null) {
                return wrapUp(prompt, options, stopReason, step, tokens);
            }
        }
    }

    private Investigation wrapUp(Prompt prompt, ChatOptions options, String reason, int steps, int tokens) {
        List<Message> messages = new ArrayList<>(prompt.getInstructions());
        messages.add(new UserMessage("""
                停止調查：%s。不要再呼叫任何工具。
                根據目前拿到的資料寫出結論，分成「已確認」「可能」「尚未查證」三段。
                """.formatted(reason)));
        ChatResponse response = chatModel.call(new Prompt(messages, options));
        String text = response.getResult().getOutput().getText();
        if (response.hasToolCalls() || text == null || text.isBlank()) {
            text = "助手在預算內沒有寫出結論，請參考呼叫紀錄。停止原因：" + reason;
        }
        return new Investigation(text, reason, steps, tokens + totalTokens(response));
    }

    private static int totalTokens(ChatResponse response) {
        Integer total = response.getMetadata().getUsage().getTotalTokens();
        return total == null ? 0 : total;
    }
}
```

幾個設計上的選擇：

- **停止條件放在執行工具之後檢查**：這時歷史裡的每個工具呼叫都已經有對應的結果，對話處於完整的狀態，收尾時直接接著問就好，不用處理「模型要求了、但我們沒有執行」的呼叫
- **收尾時不動工具定義**：收尾沿用同一組 `options`，讓請求的格式和前面每一輪一致，只用文字要求模型不要再呼叫工具；萬一它還是呼叫了，就退回一段固定的說明，不讓值班的人什麼都拿不到
- **時間預留收尾**：`stopAt` 是時間上限減去收尾預留的時間；單次的模型呼叫和工具呼叫，則靠各自的 HTTP client timeout 擋住，迴圈只在兩輪之間檢查
- **token 是每一輪的累計**：每一輪的 prompt token 都包含整段歷史，加總起來就是這次調查實際付出的成本
- **每一輪都記下理由**：`output.getText()` 是模型在工具呼叫前寫的那句話。依模型與供應商不同，這段文字可能是空的，例如理由放在不回傳內容的推理區塊裡；換模型時要重新確認 log 裡還看得到它

## 踩坑與 Gotchas

自己掌控迴圈之後，settlement 那種狀況沒有再發生。新的問題，出在停止條件本身。

### 重複偵測停掉了回滾後的觀察

第一版的重複偵測很單純：同一個工具、同樣的參數出現第二次就停。上線三天後，一次回滾核准之後，助手照設計繼續盯著錯誤率，每分鐘呼叫一次 `errorRateSeries(10)`。第二次呼叫就被判定為重複，迴圈收尾，觀察提前結束了。那次回滾其實沒有完全解決問題，錯誤率在五分鐘後又升了上來，是值班的人自己發現的。

他們做了兩個修正。第一，回頭想想，回滾後每分鐘查一次錯誤率、異常才通知，這件事根本不需要模型決定下一步。觀察改成一段固定的程式，錯誤率再升高時才重新叫起 agent。這和 Part 0 月底的結論是同一件事：路徑固定的部分，交還給 workflow。第二，門檻從第二次放寬到第三次：ReAct 論文描述的那種反覆產生同樣動作的模式，不會只重複一次，而偶爾重查一次確認，是合理的行為。

### 收尾也要時間

第一版的時間上限是 90 秒，沒有預留收尾。某次調查在第 88 秒停下，接著的收尾呼叫要帶上整段歷史，花了 25 秒，摘要在第 113 秒才送到。另一次是 `connectionPoolUsage` 底層的監控 API 沒有回應，一次呼叫就卡了 70 秒，迴圈只在兩輪之間檢查時間，根本來不及反應。

修法就是現在程式裡的兩件事：`stopAt` 預留 20 秒給收尾，每個工具底層的 HTTP client 都設上自己的 timeout。教訓是：時間上限是給使用者的承諾，迴圈裡每一個會花時間的步驟都要算進去，包括「停下來」這個動作本身。

### 資安相關：告警風暴

某天下午，上游的身分驗證服務故障，五分鐘內湧進六十個告警。每個告警都啟動一次調查，六十個迴圈同時在跑。十分鐘內用掉的 token 超過平常一整週；模型供應商開始回傳速率限制的錯誤，真正關鍵的那一個告警，它的調查也被一起拖慢。

事後檢討時有人指出，這不只是成本問題：只要能讓服務噴出大量 5xx，例如對公開的 API 灌大量異常請求，就等於能替平台組刷模型的帳單。OWASP 把這類風險列為 LLM10:2025 Unbounded Consumption，其中一種就是針對按量計費的 Denial of Wallet，建議的防護包括速率限制與配額、timeout 與節流。平台組的處理是：

- **一個事故只跑一次調查**：同一個服務、同一段時間內的告警合併成一個事故，只啟動一個迴圈
- **全域的並行上限與每日 token 配額**：超過時不再啟動 agent，改送 Part 0 那支固定流程的摘要
- **單次調查的預算是最後一道防線**：每個迴圈的 token 預算擋住的是單一調查失控；整體的用量要靠上面兩條

### 越後面的輪次越慢

整理一個月的 log 時，平台組注意到一個現象：同一次調查裡，越後面的輪次，模型回應得越慢。第 8 輪送出的 prompt token 是第 1 輪的六倍：每一輪都把前面所有的工具結果再送一次，歷史越長，模型要讀的越多。token 預算擋得住成本，擋不住這個趨勢。

要處理它，得決定哪些歷史值得留下、哪些可以摘要或丟掉，以及跨越多次調查時，哪些東西該記住。這是下一篇要談的 [context 與記憶](/post/agent/context-memory/)。

## 何時用／何時別用

平台組對迴圈的結論：

- **用框架內建的迴圈**：工具少、都是唯讀、呼叫次數上限就夠用，也不需要在每一輪之間介入
- **自己掌控迴圈**（覆寫 hook 或自己寫）：需要時間或 token 預算、每一輪的紀錄、收尾、取消，或是在某些工具執行前插入人工核准（Part 5 [Human-in-the-loop](/post/agent/human-in-the-loop/)）
- **要求模型寫出理由**：開發、除錯與需要稽核時；成本敏感、模型已有內建推理時，可以只在 log 裡保留，或拿掉
- **停止條件至少要有**：步數上限當保險、時間上限當承諾，以及停下來之後的收尾
- **重新評估的時機**：
  - 迴圈常常撞到上限：先懷疑工具與 prompt，不是上限太低。settlement 的問題出在 runbook 沒進到 context，不在步數
  - 收尾產出的結論，品質和正常結束的差不多：上限可以再收緊，省下時間與成本
  - 軌跡總是走同樣幾步：把那一段改成 workflow
  - 每一輪的 token 急速成長：開始管理 context（下一篇）

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Shunyu Yao et al., "ReAct: Synergizing Reasoning and Acting in Language Models", ICLR 2023, arXiv:2210.03629：<https://arxiv.org/abs/2210.03629>（Thought／Action／Observation 格式、ALFWorld 與 WebShop 的成功率、想的頻率、HotpotQA 錯誤分析、步數內答不出時改用 CoT-SC）
- Anthropic, "Building effective agents", 2024-12-19：<https://www.anthropic.com/engineering/building-effective-agents>（每一步從環境取得真實回饋、以最大迭代次數等停止條件維持控制）
- Claude API Docs — Extended thinking：<https://platform.claude.com/docs/en/build-with-claude/extended-thinking>（interleaved thinking：在工具呼叫之間思考）
- Spring AI Reference — ChatModel Tool Calling：<https://docs.spring.io/spring-ai/reference/api/tools/chatmodel-tool-calling.html>（2.0 起 `ChatModel` 不執行工具、`ToolCallingManager` 手動迴圈）
- Spring AI Reference — Tool Calling：<https://docs.spring.io/spring-ai/reference/api/tools.html>（`ToolCallingAdvisor` 與 hook、自己跑迴圈的取捨）
- Spring AI Reference — Usage：<https://docs.spring.io/spring-ai/reference/api/usage-handling.html>（`getMetadata().getUsage()`）
- OWASP, LLM10:2025 Unbounded Consumption：<https://genai.owasp.org/llmrisk/llm102025-unbounded-consumption/>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 17 章〈Reasoning Techniques〉的 ReAct 一節，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
