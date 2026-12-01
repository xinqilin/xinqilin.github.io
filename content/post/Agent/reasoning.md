---
title: "推理技術：讓模型想多久、怎麼想，以及哪些事不該讓它用想的"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 3-3：從一次沒算過資料庫連線數的擴容建議出發，說明 chain-of-thought、adaptive thinking 與 effort、把計算交給程式、逐一推算選項的做法，以及思考內容不等於真實理由"
categories: ["Agent"]
tags: ["AI Agent", "Reasoning", "Chain-of-Thought", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 3-3｜上一篇：[目標、優先順序與長任務](/post/agent/goals-long-tasks/)｜下一篇：[學習與探索](/post/agent/learning-exploration/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 2-2 Routing](/post/agent/routing/)、[Part 3-2 目標、優先順序與長任務](/post/agent/goals-long-tasks/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/goals-long-tasks/)的最後，平台組發現助手在需要權衡的問題上很淺：把選項列出來，各寫一句優缺點，就給出結論。下面這次就是典型：

```diagram
title: 「擴容最快」，但沒算過連線數
actors: H 值班工程師 | A 事故助手 | T 平台工具
H -> A: 下一步選哪個？
  02:10 order 的下單失敗率 25%，限流已經開著。值班工程師問：繼續收緊限流、擴容、還是回滾，下一步選哪個？
A --> H: 建議擴容，最快見效 [danger]
  回答在三秒內出現：三個選項各一句優缺點，結論是擴容最快、風險最低。
H -> T: 查資料庫連線上限
T --> H: max_connections 500
note H: 12 台 × 30 = 360
  目前 12 個 pod，每個連線池 30，加上其他服務的 100 條，已經用了 460 條。
note H: 擴到 18 台會超過 500 [danger]
  擴容會讓連線數超過資料庫上限，新的 pod 拿不到連線，資料庫也會被更多連線拖慢。
```

值班工程師用三十秒的乘法推翻了一個建議。事後檢查，助手手上其實有查設定和查資料庫參數的工具，它只是沒有用：這個問題被當成一個「回答一下」的問題，而不是一個「需要算」的問題。

這一篇談推理技術：怎麼讓模型在需要的時候想得更多、想得更有條理，以及哪些部分根本不該讓它用想的。

## 最簡單的做法與它的極限

開頭那個三秒的回答，背後的設定是這樣的：為了讓頻道裡的對話反應快，平台組把對話用的模型設成低 effort，讓它少想、快答。對「現在錯誤率多少」「上一次部署是什麼時候」這類問題，這個設定很合適。

問題在於同一個設定，也套用在「限流、擴容、回滾選哪個」這種問題上。Claude 的文件提到，effort 影響所有輸出的 token，較低的 effort 也代表更少、更精簡的工具呼叫；開頭那次沒有去查連線設定，和這個設定脫不了關係。直覺的修法是把 effort 調高，讓它想久一點。這確實有幫助，但平台組很快發現它不夠：

- **想得更久，數字還是可能錯**：模型在思考裡自己估算連線數，用的是它以為的預設值，而不是這個服務實際的設定
- **想得更久，比較還是可能不完整**：它把擴容想得很仔細，卻沒有用同樣的力氣去算限流會擋掉多少訂單
- **全部調高，代價太大**：簡單的問題也變慢、變貴

推理技術要回答的是三件事：**想多久、怎麼想、哪些不要想**。

## 核心機制

### 讓模型把中間步驟寫出來

Wei 等人在 2022 年的〈Chain-of-Thought Prompting〉發現，讓模型在回答前產生一連串中間推理步驟，能明顯提升算術、常識與符號推理的表現；用八個附帶推理過程的範例提示 540B 的模型，就在 GSM8K 數學應用題上達到當時的最佳水準。

這個想法現在已經內建在模型裡。以 Claude 為例，最新的模型採用 adaptive thinking：模型會評估每一個請求，自己決定要不要思考、思考多少；開發者用 **effort**（從 low 到 max）表達願意花多少力氣，它影響所有輸出的 token：思考、回答，以及工具呼叫的參數。各模型的預設值不同（Claude Opus 5.5 預設 medium，多數模型預設 high），文件建議在自己的評估資料上比較不同的 effort，品質不變的地方再往下調，不要沿用舊模型的設定；以 Claude Fable 5.2 的建議為例，max 主要用來量測模型的上限，比 xhigh 更慢、更貴，增益常常很小。思考的內容也算在 `max_tokens` 裡，effort 調高時要預留足夠的額度。

### 想多少，看題目難度

Snell 等人在〈Scaling LLM Test-Time Compute Optimally〉研究了推論時多花運算能帶來多少改善，結論是：不同方法的效果，關鍵取決於題目的難度。依每一題的難度分配推論時的運算，效率比簡單的 best-of-N 高出 4 倍以上；在運算量相同的比較下，對小模型有一定成功率的題目，多花推論時的運算可以勝過大 14 倍的模型。

這和 [Routing](/post/agent/routing/) 是同一件事：不同的問題，給不同的資源。平台組把頻道裡的問題分成兩類：

| 問題類型 | 例子 | effort |
|---|---|---|
| 查詢與摘要 | 現在錯誤率多少、最近一次部署是什麼 | low |
| 權衡與建議 | 限流、擴容、回滾選哪個；要不要叫醒 DBA | high |

### 計算交給程式

Gao 等人的 PAL 指出一個 chain-of-thought 的弱點：模型很擅長把問題拆成步驟，但在解每一步時常常犯邏輯和算術上的錯，即使拆解本身是對的。他們讓模型把推理步驟寫成程式，交給 Python 直譯器執行，在 13 項數學、符號與演算法推理任務上，得到比大得多的模型更準確的結果；例如在 GSM8K 上，用 Codex 的 PAL 比使用 chain-of-thought 的 PaLM-540B 高出 15 個百分點。

對事故助手來說，連線數、限流會擋掉的請求數、擴容生效的時間，這些都是**有確定答案的計算**。平台組沒有讓模型寫程式，而是把這些計算寫成工具：模型負責決定要算哪個選項、用什麼參數，程式負責把數字算對，而且用的是實際的設定，不是模型以為的預設值。

### 選項要逐一推算，不只是列出來

Yao 等人的 Tree of Thoughts 讓模型同時考慮多條推理路徑，評估每一條的前景，必要時往前看或回頭換一條路。在需要搜尋的 Game of 24 上，GPT-4 用 chain-of-thought 只解出 4% 的題目，用 ToT 則達到 74%。

事故的權衡問題不需要完整的樹狀搜尋，但需要它的核心：**每個選項都要被同樣認真地評估**，而不是想清楚第一個、草草帶過其他的。平台組的做法是規定答案的結構：

```mermaid
flowchart LR
    Q[權衡問題] --> O[列出選項<br/>包含維持現狀]
    O --> E1[選項 1<br/>用工具推算]
    O --> E2[選項 2<br/>用工具推算]
    O --> E3[選項 3<br/>用工具推算]
    E1 --> C[同一組標準比較<br/>生效時間、影響、可否回復<br/>是否違反有效的決定]
    E2 --> C
    E3 --> C
    C --> R[建議<br/>寫出最關鍵的假設]
```

「包含維持現狀」這一條是故意的：很多時候最好的選項是什麼都不做，但模型很少主動把它列出來。「是否違反有效的決定」則來自[上一篇](/post/agent/goals-long-tasks/)的事故狀態。

## 變體與取捨

| 技術 | 做什麼 | 適合 | 代價 |
|---|---|---|---|
| 調高 effort | 讓模型多想 | 需要多步推理、權衡的問題 | 延遲與 token |
| 範例式 chain-of-thought | 在 prompt 裡示範推理過程 | 推理的格式很固定 | prompt 變長；新模型多半不需要 |
| 計算交給工具 | 確定的計算由程式做 | 有確定答案的數字 | 每種計算都要寫成工具 |
| 讓模型寫程式執行 | 模型寫程式，在沙箱裡跑 | 計算的種類多、無法事先寫成工具 | 要有安全的執行環境（Part 5 [護欄與安全](/post/agent/guardrails/)） |
| 逐一推算選項 | 規定每個選項都要評估 | 權衡與決策 | 回答變長、變慢 |
| 多次取樣投票 | 同一題做多次取多數 | 答案可以比對的問題（[Part 2-3](/post/agent/parallelization/)） | 成本倍增 |

這些技術可以疊加：平台組的權衡問題用的是 high effort、計算工具與規定的答案結構三者一起。

## Java 落地

### 計算工具

```java
record ScaleOutImpact(int currentPods, int poolSize, int currentConnections, int otherServicesConnections,
                      int maxConnections, int connectionsAfter, boolean withinLimit, int podReadySeconds) {}

record RateLimitImpact(double currentRequestsPerSecond, double limitPerSecond, double rejectedPerMinute) {}

@Component
class CapacityTools {

    private final DeploymentConfig deployments;
    private final DatabaseCatalog databases;
    private final MetricsClient metrics;

    // 建構子省略

    @Tool(description = """
            推算把服務擴到指定的 pod 數之後，資料庫連線總數是否超過上限，以及新 pod 需要多久才能接流量。
            數字來自目前的部署設定與資料庫參數；要比較擴容選項時一定要用這個工具，不要自己估算。
            """)
    ScaleOutImpact scaleOutImpact(
            @ToolParam(description = "服務名稱，例如 order") String service,
            @ToolParam(description = "擴容後的 pod 總數") int targetPods,
            ToolContext toolContext) {
        String env = (String) toolContext.getContext().get("environment");
        ServiceDeployment d = deployments.get(env, service);
        DatabaseLimits db = databases.limitsFor(env, d.database());
        int current = d.pods() * d.poolSize();
        int others = db.currentConnections() - current;
        int after = targetPods * d.poolSize() + others;
        return new ScaleOutImpact(d.pods(), d.poolSize(), current, others,
                db.maxConnections(), after, after <= db.maxConnections(), d.podReadySeconds());
    }

    @Tool(description = "推算把服務的限流設為每秒 N 個請求時，以目前的流量每分鐘會擋掉多少請求。")
    RateLimitImpact rateLimitImpact(
            @ToolParam(description = "服務名稱") String service,
            @ToolParam(description = "每秒允許的請求數") double limitPerSecond,
            ToolContext toolContext) {
        String env = (String) toolContext.getContext().get("environment");
        double rps = metrics.requestsPerSecond(env, service, Duration.ofMinutes(5));
        return new RateLimitImpact(rps, limitPerSecond, Math.max(0, rps - limitPerSecond) * 60);
    }
}
```

### 依問題類型決定要想多少

```java
@Component
class ChannelAssistant {

    private static final String TRADEOFF = """
            這是一個需要權衡的問題。回答的結構：
            1. 列出可行的選項，一定要包含「維持現狀」
            2. 每個選項都用工具推算：生效需要多久、影響多少請求、是否可以回復；數字一律來自工具，不要自己估算
            3. 檢查每個選項是否違反事故狀態裡有效的決定
            4. 用同一組標準比較，給出建議，並寫出這個建議最依賴的一個假設
            """;

    private final ChatClient chatClient;
    private final QuestionClassifier classifier;
    private final CapacityTools capacityTools;
    private final IncidentTools incidentTools;

    // 建構子省略

    String answer(Incident incident, String question, String systemPrompt) {
        boolean tradeoff = classifier.isTradeoff(question);
        AnthropicChatOptions options = AnthropicChatOptions.builder()
                .thinkingAdaptive()
                .effort(tradeoff ? OutputConfig.Effort.HIGH : OutputConfig.Effort.LOW)
                .maxTokens(tradeoff ? 16_000 : 2_000)
                .build();

        return chatClient.prompt()
                .options(options)
                .system(tradeoff ? systemPrompt + "\n\n" + TRADEOFF : systemPrompt)
                .user(u -> u.text("{question}").param("question", question))
                .tools(incidentTools, capacityTools)
                .toolContext(Map.of("environment", incident.environment(), "incidentId", incident.id()))
                .call()
                .content();
    }
}
```

幾個細節：

- **`effort` 是主要的旋鈕**：Spring AI 2.1 的 `AnthropicChatOptions` 提供 `thinkingAdaptive()` 與 `effort(OutputConfig.Effort)`；Claude 文件說明，在 Claude Opus 5.5 等最新的模型上 adaptive thinking 一直開著，effort 是控制思考深度、延遲與成本的主要方式
- **模型要支援 effort**：Spring AI 文件提醒，預設的 `claude-haiku-4-5` 不支援 effort，要在設定裡指定支援的模型
- **`maxTokens` 要跟著 effort 調**：思考的 token 也算在裡面，high effort 配上太小的上限，回答可能會被截斷
- **問題分類可以很便宜**：`QuestionClassifier` 先用關鍵字（「選哪個」「要不要」「該不該」），認不得的才問小模型，做法同 [Routing](/post/agent/routing/)
- **計算工具一直都在**：就算是 low effort 的問題，模型也可以呼叫它們；high effort 加上答案結構，只是讓它更確實地去用

## 踩坑與 Gotchas

### 想得更久，用的還是錯的數字

把 effort 調高之後的第一個權衡問題，助手確實想了很久，思考裡把擴容的連線數算得清清楚楚，結論是「擴到 18 台，連線數 180，遠低於上限」。它用的連線池大小是 10，那是 [HikariCP](/post/database/hikaricp-tuning/) 的預設值；order 實際設定的是 30。

推理再仔細，輸入錯了，結論就錯。這是 `CapacityTools` 出現的原因：連線池大小、pod 數、資料庫上限都由工具從實際的設定讀出來，乘法也由程式做。PAL 的那句話在這裡很具體：拆解問題交給模型，算數交給程式。

### 每個問題都想很久

另一個反方向的錯誤：有一週，對話用的模型被整個調成 high effort。「現在錯誤率多少」這種問題，回應從兩秒變成十幾秒，那週的 token 費用是平常的三倍，值班工程師開始改回自己查儀表板。

Claude 的文件建議在自己的評估資料上比較不同的 effort，品質不變的地方就往下調。平台組回頭用過去的對話做了這件事：查詢類的問題在 low 和 high 之間沒有差別，權衡類的問題差別很大。這張比較表就是現在依問題類型決定 effort 的依據。

### 資安相關：思考的內容被貼到了頻道

為了讓值班工程師「看得懂助手怎麼想的」，平台組一度把模型的思考內容附在回答下面。兩週後，資安組在頻道紀錄裡找到了一段客戶的 email 和一個 API token：模型在思考時引用了 log 片段，而那些 log 原本只有少數人看得到。

思考的內容和工具結果一樣，可能包含模型讀過的任何東西。平台組的處理：

- **思考內容不進頻道**：它和原始 log 一樣，只存在權限受控的除錯紀錄裡，套用 [Prompt Chaining](/post/agent/prompt-chaining/) 那一篇的遮罩
- **不需要的地方就不要拿**：Spring AI 的 `thinkingAdaptive(display)` 可以選擇思考內容以摘要（`SUMMARIZED`）或省略（`OMITTED`）的形式回傳，頻道用的對話選省略
- **解釋寫在回答裡**：值班工程師需要的「為什麼」，由答案結構的第 4 點提供：比較的標準、工具算出的數字、最關鍵的假設

還有一個更根本的理由不要把思考內容當成解釋。Anthropic 在〈Reasoning models don't always say what they think〉的實驗裡，在題目中放入提示，確認模型確實用了提示之後，檢查它的思考內容有沒有提到：Claude 3.7 Sonnet 平均只有 25% 的時候提到，DeepSeek R1 是 39%。**思考內容不一定是模型真正的理由**，不能拿來當作稽核或核准的依據；能依據的，是工具算出來、可以重新驗證的數字。

### 同樣的錯，每次事故都犯一次

計算工具與答案結構上線後，權衡建議的品質穩定多了。但平台組在月底檢討時發現另一件事：有些錯誤是跨事故重複的。助手已經第三次在資料庫瓶頸的事故裡把擴容列為第一建議，雖然每次都被計算工具擋了下來，但它每一次都要重新繞一圈；某個服務的告警門檻設得太敏感，每次都要值班工程師在頻道裡解釋一次「這個服務的 5xx 在凌晨批次時本來就會有」。

每一次事故學到的東西，都沒有留到下一次。agent 能不能從過去的經驗學習、在安全的範圍內嘗試新的做法，是下一篇[學習與探索](/post/agent/learning-exploration/)的主題，也是 Part 3 的最後一篇。

## 何時用／何時別用

- **調高 effort**：需要多步推理、權衡、比較的問題；先在自己的資料上比較，確認真的有差
- **調低 effort**：查詢、摘要、格式轉換；延遲比深度重要的對話
- **計算交給程式**：任何有確定答案的數字，尤其是依賴實際設定的數字
- **規定答案結構**：權衡問題要求每個選項都推算、都比較，並包含「維持現狀」
- **不要做的事**：把思考內容當成解釋或稽核依據；把思考內容放進權限比原始資料更寬的地方
- **重新評估的時機**：
  - 換了新的模型：effort 的刻度可能不同，Claude 文件也建議換模型時重新比較
  - 某類問題在 high effort 下仍然常錯：問題多半不在想得不夠，而在缺工具或缺資料

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Jason Wei et al., "Chain-of-Thought Prompting Elicits Reasoning in Large Language Models", arXiv:2201.11903：<https://arxiv.org/abs/2201.11903>
- Charlie Snell et al., "Scaling LLM Test-Time Compute Optimally can be More Effective than Scaling Model Parameters", arXiv:2408.03314：<https://arxiv.org/abs/2408.03314>
- Luyu Gao et al., "PAL: Program-aided Language Models", arXiv:2211.10435：<https://arxiv.org/abs/2211.10435>
- Shunyu Yao et al., "Tree of Thoughts: Deliberate Problem Solving with Large Language Models", NeurIPS 2023, arXiv:2305.10601：<https://arxiv.org/abs/2305.10601>
- Claude Docs — Steering thinking、Effort：<https://platform.claude.com/docs/en/build-with-claude/adaptive-thinking>、<https://platform.claude.com/docs/en/build-with-claude/effort>（adaptive thinking、effort 影響所有輸出 token 與工具呼叫、各模型預設不同、在自己的評估上比較、思考算在 max_tokens 內）
- Anthropic, "Reasoning models don't always say what they think", 2025-04-03：<https://www.anthropic.com/research/reasoning-models-dont-say-think>
- Spring AI Reference — Anthropic Chat（`thinkingAdaptive`、`effort`、`display`）：<https://docs.spring.io/spring-ai/reference/api/chat/anthropic-chat.html>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 17 章〈Reasoning Techniques〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
