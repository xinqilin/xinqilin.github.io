---
title: "設計 on-call 事故助手：如果從頭來過，這一年的模式要照什麼順序加上去"
date: 2026-11-30
draft: false
author: Bill.Lin
description: "Agent 系列 Part 6-2：從另一個團隊第一天就搬進全部模式、一週後關掉出發，整理事故助手從頭設計的順序、每一步往下走的訊號、第一天就要強制的規則，以及複製設定時一起複製的身分"
categories: ["Agent"]
tags: ["AI Agent", "System Design", "On-call", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 6-2｜上一篇：[拆解 coding agent](/post/agent/coding-agent/)｜系列最終篇｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 5-3 護欄與安全](/post/agent/guardrails/)、[Part 5-4 評估與可觀測性](/post/agent/evaluation-observability/)、[Part 6-1 拆解 coding agent](/post/agent/coding-agent/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/coding-agent/)的最後，平台組想回答：如果從頭來過，這一年加上去的模式應該照什麼順序？這個問題很快就變得具體：金流組也想要一個事故助手。他們的第一個做法，是把平台組的整套搬過去：

```diagram
title: 第一天就搬進全部的模式
actors: P 金流組 | A 複製來的助手 | H 值班工程師
P -> A: 整套搬過來
  金流組複製了平台組的整個架構：協調者、三個專家代理、MCP、教訓庫、反思，第一週就全部上線。
A -> H: 根因是資料庫鎖 [danger]
  第一次事故，助手很有把握地給出結論。實際的原因是金流供應商的 API 逾時。
H -> A: 是哪一步判斷的？
  值班工程師想知道這個結論是怎麼來的。
note A: 沒有人說得出來 [danger]
  五個代理、四十幾個工具，沒有 trace，也沒有評估集。教訓庫裡還是平台組的教訓，例如「連線池滿了，先查慢查詢」。
note P: 第二週全部關掉 [danger]
```

金流組搬過去的每一個模式，在平台組那裡都是對的。問題出在搬的方式：

- **搬了解法，沒有搬問題**：平台組的每一個模式，都是為了解決某一次事故才加上去的；金流組沒有那些事故，卻有自己的事故
- **看不見**：沒有評估集、沒有 trace，出錯時不知道是哪一個代理、哪一個工具、哪一條教訓
- **搬了別人的經驗**：教訓庫裡的教訓來自平台組的系統，在金流組的系統上只會把調查帶偏

這是系列的最後一篇。平台組替金流組寫了一份設計：這些模式應該照什麼順序加上去、每一步要看到什麼訊號才往下走，以及哪些規則從第一天就必須是強制的。

## 最簡單的做法與它的極限

有兩個極端，金流組都差點走過：

- **一次搬齊**：就是開頭那樣。每一個元件都可能出錯，出錯時無從分辨
- **一個大 prompt 加上所有工具**：看起來簡單，但它把 [Part 0](/post/agent/what-is-an-agent/) 光譜上的所有決定都交給了模型，也沒有任何地方可以量

Anthropic 在〈Building effective agents〉裡的建議，剛好是兩者之間的路：**先找最簡單的解法，只在需要時增加複雜度**，這可能代表根本不需要 agent；agent 系統通常是用延遲和成本換取更好的表現，要想清楚這個取捨什麼時候划算。他們在結語又說了一次：只在複雜度**能證明改善了結果**時才增加它。

「能證明」是關鍵。沒有評估集，就無法證明任何一個模式改善了結果，所以順序裡的第一件事不是寫 agent。

## 核心機制

### 第零步：先決定它不做什麼

在寫任何一行 agent 的程式之前，平台組要金流組先完成三件事：

- **範圍**：第一版只讀、只建議；任何會動到正式環境的操作都要人核准，處置由事故指揮官決定。這是 Part 0 就定下的界線，到現在都沒變
- **評估集**：從金流組自己過去的事故裡挑 20 到 50 個，寫下事故檢討的根因。Anthropic 的評估文章提醒，評估越晚建越難建；早期產品需求可以自然地轉成測試案例，拖久了就得從上線中的系統反推成功的標準（[Part 5-4](/post/agent/evaluation-observability/)）
- **風險盤點**：列出助手會讀到的不可信內容、能碰到的私有資料、能對外溝通的管道（[Part 5-3](/post/agent/guardrails/) 的 A、B、C）

### 順序，以及往下走的訊號

| 階段 | 加什麼 | 什麼訊號出現才往下走 | 對應的篇章 |
|---|---|---|---|
| 0 | 範圍、評估集、風險盤點、第一天的強制規則 | 有自己的 20 個以上任務；強制規則都寫成了測試 | [Part 0](/post/agent/what-is-an-agent/)、[5-3](/post/agent/guardrails/)、[5-4](/post/agent/evaluation-observability/) |
| 1 | 單一 agent：任務導向的唯讀工具、迴圈上限、trace、依角色記錄 token、頻道訊息只發一次 | 評估有了基準分數，並且讀過失敗的紀錄 | [1-1](/post/agent/tool-use/)、[1-2](/post/agent/agent-loop/)、[5-1](/post/agent/exception-recovery/)、[5-5](/post/agent/cost-resources/) |
| 2 | 事故狀態與時間線、指揮官的決定 | 事故超過一小時、換班後決定被推翻 | [1-3](/post/agent/context-memory/)、[3-2](/post/agent/goals-long-tasks/) |
| 3 | 流程固定的部分改成 workflow：分流、報告的串接、平行的檢查 | 某一類告警總是走同一條路 | [2-1](/post/agent/prompt-chaining/)、[2-2](/post/agent/routing/)、[2-3](/post/agent/parallelization/) |
| 4 | 針對評估的失敗類型補強：外部證據的檢查、計算工具、過去報告的檢索 | 評估的失敗集中在某一類 | [2-4](/post/agent/reflection/)、[3-3](/post/agent/reasoning/)、[1-4](/post/agent/rag/)、[3-1](/post/agent/planning/) |
| 5 | 分工：專家代理、MCP、A2A | context 裝不下；工具多到選錯；工具或代理屬於別的團隊 | [4-1](/post/agent/multi-agent/)、[4-2](/post/agent/mcp/)、[4-3](/post/agent/a2a/) |
| 6 | 第一個會改變正式環境的動作：人工核准、可恢復的等待 | 同一種處置一再被建議，每次都由人照做 | [5-2](/post/agent/human-in-the-loop/) |
| 7 | 學習：有人背書的教訓 | 同一件事被教了第三次 | [3-4](/post/agent/learning-exploration/) |

每一列的「訊號」都不是時間，而是事件或數字。沒有看到訊號，就停在這一階段；金流組的事故大多是同一種類型，他們很可能永遠不需要第五階段。

這個順序背後有四個原則：

- **先看得見，再變聰明**：trace 和評估在第一階段就要有。開頭那次，最大的問題不是結論錯了，而是不知道錯在哪
- **先唯讀，再動手**：會改變正式環境的動作放在第六階段。[Part 6-1](/post/agent/coding-agent/) 拆 coding agent 時看到的差別：它做錯了能用 checkpoint 和 git 復原，事故助手的動作大多不能
- **能寫死的先寫死**：Part 0 的光譜上，workflow 比 agent 更可預測；Anthropic 也說，定義清楚的任務用 workflow 能得到可預測性與一致性。第三階段就是把已經看清楚的部分從 agent 手上拿回來
- **分工和學習放最後**：它們的成本最高，出錯時也最難追。多代理的 token 成本與協調問題在 [Part 4-1](/post/agent/multi-agent/) 談過；教訓庫被污染的風險在 [Part 3-4](/post/agent/learning-exploration/) 談過

### 從第一天就是強制的

[Part 6-1](/post/agent/coding-agent/) 把規則分成兩種：非決定性的（寫在 prompt 裡，模型通常會照做）和決定性的（由程式強制，每次都生效）。大部分的行為應該交給模型判斷，但有幾條從第一天就必須是決定性的：

| 規則 | 為什麼不能等 | 出處 |
|---|---|---|
| 工具都標示風險類別；三種都有的 agent，對外與改變狀態的工具必須要人核准 | 第一個工具加上去時就可能湊齊三項 | [5-3](/post/agent/guardrails/) |
| 安全相關的檢查失敗時擋下，不放行 | 第一次逾時就會漏出去 | [5-1](/post/agent/exception-recovery/) |
| prompt 與工具內容不進 trace | 第一次除錯就會有人想打開 | [5-4](/post/agent/evaluation-observability/) |
| 告警入口驗證來源，有每小時的花費上限 | 第一次設定錯誤就會燒掉一週的預算 | [5-5](/post/agent/cost-resources/) |
| 每個角色明確指定模型 | 預設值會悄悄變成最貴的那個 | [5-5](/post/agent/cost-resources/) |
| 助手有自己的身分與最小權限 | 見下面的資安踩坑 | [4-1](/post/agent/multi-agent/)、[4-2](/post/agent/mcp/) |

## 變體與取捨

順序不是固定的。平台組在設計文件裡寫了幾種會讓順序改變的情況：

| 團隊的情況 | 調整 |
|---|---|
| runbook 和過去的事故報告很完整 | 檢索（第四階段的 [RAG](/post/agent/rag/)）可以提早到第一階段之後 |
| 事故幾乎都是同一種類型 | 停在第三階段的 workflow，可能就夠了 |
| 工具本來就由別的團隊用 MCP 提供 | 第一階段直接用 MCP 接，但工具清單用允許清單限制 |
| 值班的人很少、夜間無人可核准 | 第六階段延後；核准沒有人能及時處理，就不要讓它提出動作 |
| 法規要求每個決定都可追溯 | 第二階段的時間線和第一階段的 trace，要比其他團隊做得更早、更完整 |

最大的取捨是速度。照順序長，金流組要兩三個月才會有一個「看起來像平台組那樣」的助手；一次搬齊，第一週就有了，但第二週就關掉了。

## Java 落地

### 第一階段的完整組裝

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

    Prompt prompt(List<Message> conversation, String environment) {   // 接續核准時用（Part 5-2）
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
                .defaultSystem(SystemPrompts.INVESTIGATOR)      // 只放不變的內容，才能被快取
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

這和 [Part 5-4](/post/agent/evaluation-observability/) 評估用的 `IncidentAssistantFactory` 是同一個形狀。平台組那份多了 [Part 5-2](/post/agent/human-in-the-loop/) 的 `RemediationTools`，評估才看得到助手提出的動作；也多了 [Part 1-3](/post/agent/context-memory/) 的 session，因為有了會暫停的工具，同一輪裡暫停前的查詢要靠迴圈內的 session 保存。第一階段只有這些：一個 `ChatClient`、一組唯讀的工具、[Part 5-2](/post/agent/human-in-the-loop/) 的確認機制（現在還沒有需要核准的工具，但機制先放好）、依角色記錄 token。正式環境傳入真實的資料來源與 `Clock.systemUTC()`，評估傳入錄下來的資料與固定的時鐘，其他完全相同。

### 第一天的強制規則寫成測試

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

這兩個檢查不需要啟動 Spring：一個直接讀正式環境的設定檔（後面的檔案覆寫前面的），一個直接呼叫 [Part 5-5](/post/agent/cost-resources/) 的 `ModelPolicy`。部署時用環境變數覆寫設定的路徑，由部署平台的設定檢查另外擋。

這個測試和 [Part 5-3](/post/agent/guardrails/) 的 `RuleOfTwoTest`、[Part 6-1](/post/agent/coding-agent/) 的 `ClockUsageTest` 放在一起，是設計文件裡「第一天就是強制的」那張表的程式版本。設計文件會過時，測試不會：有人改了設定，建置就會失敗，而失敗訊息會指出是哪一條。

## 踩坑與 Gotchas

### 開頭那次：從第零步重來

金流組關掉複製來的助手之後，照著設計從第零步重新開始。他們從過去半年的事故裡挑了 24 個，寫下根因；第一階段的助手只有一個 agent、七個唯讀工具。

兩週後的評估，第一階段的助手在他們自己的 24 個任務上，表現已經比複製來的整套系統好：那套系統最常犯的錯，是把平台組的教訓套到金流組的事故上。之後三個月，他們只加了第二階段的事故狀態和第三階段的分流。專家代理、MCP、A2A、教訓庫，到現在都還沒有加，因為還沒有看到需要它們的訊號。

### 借來的評估集

金流組一開始想省事，直接拿平台組的評估集來用。第一階段的助手在上面拿了不錯的分數，上線後卻在第一次金流供應商[逾時](/post/systemdesign/timeout-retry-backoff/)的事故裡給出了錯誤的方向：平台組的評估集裡，根本沒有「外部供應商」這一類事故。

[Part 5-4](/post/agent/evaluation-observability/) 引用的建議是從**真實的失敗**開始，而「真實」指的是自己的系統、自己的事故。借來的評估集量到的，是助手在別人的系統上會不會做對。

### 資安相關：複製的設定，連身分一起複製了

複製來的助手關掉一週後，DBA 團隊在 MCP 伺服器的稽核紀錄裡，看到「平台組事故助手」在凌晨查詢了金流組的資料庫鎖等待。平台組那天晚上沒有事故。

追查之後發現：金流組複製設定檔時，連 [Part 4-2](/post/agent/mcp/) 的 MCP 連線設定和服務憑證一起複製了。他們的助手用平台組的身分連上 DBA 的 MCP 伺服器，而伺服器看到的是一張合法的憑證。複製來的助手雖然關了，但另一個測試環境還在跑，用的是同一份設定。

這是 OWASP ASI03 Identity & Privilege Abuse 描述的情況：這裡的「身分」同時指 agent 被賦予的角色，以及代表它的認證資料（API key、OAuth token、代理使用者的 session）；繼承來的憑證可以被用來越權。OWASP 特別指出，agent 如果沒有一個獨立、受管理的身分，就會落在一個「歸屬的缺口」裡，最小權限根本無從落實。這次稽核紀錄裡寫的是平台組，做的卻是金流組。平台組與 DBA 團隊的處理：

- **每個助手有自己的身分**：憑證由各自的 secret 管理取得，設定檔裡只有參照，複製設定檔不會複製憑證
- **伺服器依身分授權**：MCP 規範允許依授權決定 `tools/list` 回傳的工具；DBA 的伺服器依呼叫者的身分，只讓它看見自己服務的資料
- **盤點與輪替**：平台組的服務憑證立刻輪替；DBA 團隊開始每月比對稽核紀錄裡的身分與實際的使用者

### 回到 Part 0

[Part 0](/post/agent/what-is-an-agent/) 的檢討會上，平台組想像過一個助手：讀告警、查指標與 log、翻 runbook、提出處置建議，動到正式環境的操作都要人核准。一年後，這個助手做到了，但它長出來的方式和當初想的不一樣。

當初想的是一個聰明的模型。實際上，大部分的工作都在模型外面：工具回傳什麼、迴圈什麼時候停、context 裡放什麼、錯了怎麼復原、誰能核准、哪條規則一定要由程式強制、怎麼知道它變好還是變差、錢花在哪裡。每一個模式都是為了回答某一次事故提出的問題，而平台組留給金流組最重要的一句話，就寫在設計文件的第一行：**模式是答案，先確定你遇到的是哪一個問題。**

## 何時用／何時別用

- **從頭做一個 agent 時**：
  - 先有評估集與第一天的強制規則，再寫 agent
  - 從單一 agent、唯讀工具開始
  - 每加一個模式，都要有一個訊號（事件或數字）支持它，並用評估確認它改善了結果
- **參考別人的 agent 時**：
  - 搬問題，不要搬解法：先看它的每個模式是為了哪個問題加上的，你有沒有那個問題
  - 不要搬評估集、教訓庫、設定檔裡的身分
- **可能根本不需要 agent 的時候**：
  - 事故幾乎都是同一種類型：workflow 可能就夠了
  - 單次呼叫加上檢索就能回答的問題：Anthropic 也說，對很多應用來說這通常就夠了
- **重新評估的時機**：
  - 評估的失敗開始集中在某一類：往下一個階段
  - 某個模式加上之後，評估沒有變好：把它拿掉

## 參考資料

- Anthropic, "Building effective agents", 2024-12-19（先找最簡單的解法、只在需要時增加複雜度；以延遲和成本換取表現；workflow 的可預測性；只在能證明改善結果時增加複雜度；單次呼叫加檢索通常就夠）：<https://www.anthropic.com/engineering/building-effective-agents>
- Anthropic, "Demystifying evals for AI agents", 2026-01-09（評估越晚越難建；從真實失敗開始）：<https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>
- OWASP, ASI03: Identity and Privilege Abuse（OWASP Top 10 for Agentic Applications 2026）：<https://genai.owasp.org/agentic-applications-2026/asi03-identity-and-privilege-abuse/>
- MCP Specification 2026-07-28 — Tools（`tools/list` 可依授權而不同）：<https://modelcontextprotocol.io/specification/2026-07-28/server/tools>
- Claude Code Docs — Best practices（決定性與非決定性的指令）：<https://code.claude.com/docs/en/best-practices>
- 延伸閱讀：助手處理的這些事故，系統這一側的基礎在 System Design 系列的 Part 6 可靠性：[6-1 備援與故障轉移](/post/systemdesign/redundancy-failover-dr/)、[6-2 Timeout 與 Retry](/post/systemdesign/timeout-retry-backoff/)、[6-3 Circuit Breaker](/post/systemdesign/circuit-breaker-bulkhead/)、[6-4 Rate Limiting](/post/systemdesign/rate-limiting/)、[6-5 Observability](/post/systemdesign/observability/)
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
