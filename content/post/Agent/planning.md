---
title: "Planning：先想清楚要查什麼、按什麼順序查、查到什麼就停"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 3-1：從一次查了十二步仍不知道延遲卡在哪一段的推播告警出發，說明 agent 在行動前先擬計畫、每一步後重新規劃，比較邊走邊想與先規劃的取捨，並用程式檢查計畫的權限"
categories: ["Agent"]
tags: ["AI Agent", "Planning", "Plan-and-Execute", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 3-1｜上一篇：[Reflection](/post/agent/reflection/)｜下一篇：[目標、優先順序與長任務](/post/agent/goals-long-tasks/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-2 Agent 迴圈與 ReAct](/post/agent/agent-loop/)、[Part 2-2 Routing](/post/agent/routing/)。故事接在 [Part 2-4 Reflection](/post/agent/reflection/) 之後，只看概念可以略過。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/reflection/)的最後，審查者在通用 agent 的調查紀錄上，最常提出的問題是「調查順序有問題」。這些是 [Routing](/post/agent/routing/) 認不得、分到 `OTHER` 的告警，交給 [Part 1-2](/post/agent/agent-loop/) 那個邊想邊做的 agent 處理。

典型的一次是這樣的：

```diagram
title: 十二步之後，還不知道延遲卡在哪一段
actors: H 值班工程師 | A 事故助手 | T 平台工具
A -> T: 查 notification 的 log
  22:10 告警：推播平均延遲 15 分鐘。這個告警名稱不在對照表裡，分到 OTHER，交給通用 agent。
T --> A: 沒有明顯錯誤
A -> T: 查錯誤率、CPU、記憶體
T --> A: 都正常
A -> T: 查最近的部署
T --> A: 三天內沒有部署
note A: 第 9 步：查資料庫連線池
  每一步單獨看都合理，但每一步都在問「哪裡壞了」，從來沒有先問延遲發生在哪一段。
A -> T: 查上游 order 的錯誤率
T --> A: 正常
note A: 第 12 步：預算用完 [danger]
  收尾的結論是「各項指標正常，無法判斷原因」。
H -> T: 查訊息佇列的消費延遲
T --> H: 一個 partition 停住了 [ok]
  值班工程師第一個想法就是：推播延遲，先看訊息卡在生產端、佇列，還是消費端。消費者群組裡有一個 partition 從 21:40 就沒有再被消費。
```

值班工程師和 agent 的差別，不在於誰比較會用工具，而在於第一步之前的那個念頭：**延遲問題要先切段**。有了這個念頭，後面該查什麼、按什麼順序查，幾乎就決定了；沒有它，每一步都只能看著上一步的結果，決定下一步往哪裡走。

這一篇談 planning：讓 agent 在動手之前先擬一份計畫，執行的過程中再依結果修改它。這也是這個系列第一次把「怎麼做」交給模型決定，而不只是「下一步做什麼」。

## 最簡單的做法與它的極限

最簡單的做法，就是 [Part 1-2](/post/agent/agent-loop/) 的 ReAct 迴圈：想一步、做一步、看結果。它的優點是彈性：每一步都根據最新的觀察決定，不會被一份過時的計畫綁住。

它的極限在開頭那次事故裡都看得到：

- **沒有全局**：每一步都只看上一步的結果，容易在同一個層次上打轉，例如一直在「這個服務的哪個指標壞了」裡找
- **順序隨機**：先查什麼取決於模型當下想到什麼，昂貴的查詢可能排在便宜的前面，關鍵的查詢可能排在預算之外
- **人看不懂它要做什麼**：值班工程師只能看到一連串的工具呼叫，看不到這些呼叫背後的意圖，也就無法在第三步就說「不對，先看佇列」

另一個極端是平台組熟悉的 workflow：順序完全寫死。但分到 `OTHER` 的告警，正是 workflow 沒有預先寫好路徑的那些。他們需要的是兩者之間的東西：每一次都由模型擬定，但先擬好、讓人看得到、可以修改的路徑。

## 核心機制

### 先擬計畫，再執行

Wang 等人在 ACL 2023 的 Plan-and-Solve 研究過「只說一步一步想」的不足：零樣本的 chain-of-thought 有三種常見錯誤，其中之一是**漏掉步驟**。他們的做法是先擬一份計畫，把整個任務拆成較小的子任務，再依計畫逐一執行，在十個資料集上都明顯勝過單純的「一步一步想」。

對事故助手來說，計畫的單位不是工具呼叫，而是**問題**。一份好的調查計畫長這樣：

```text
假設：推播延遲發生在 (1) 生產端送出前 (2) 佇列中 (3) 消費端處理時

1. 延遲發生在哪一段？
   查：生產端送出時間 vs 佇列寫入時間 vs 消費完成時間
   查到：如果延遲集中在某一段，後面只查那一段
2. 佇列中：是整體堆積，還是特定 partition？
   查：各 partition 的消費延遲（lag）
   查到：特定 partition 停住，就查該 partition 的消費者狀態
3. 消費端：處理變慢，還是消費者沒有在跑？
   查：消費者數量、處理時間、錯誤 log
```

每一步都寫明三件事：要回答的問題、用什麼查、查到什麼結果就怎麼走。第三件事最重要，它讓計畫不只是一張待辦清單，而是一棵事先想好的決策樹。

### 一邊執行，一邊重新規劃

計畫是假設，不是劇本。查完第一步，可能就發現延遲全在佇列；查完第二步，可能已經找到停住的 partition，後面的步驟就不需要了。平台組的做法是：每執行完一步，就讓模型看著目前為止的結果，在三個選項裡選一個：

- **繼續**：照原計畫做下一步
- **修改**：根據新的發現，改寫剩下的步驟
- **完成**：已經足以下結論，停止

```mermaid
flowchart LR
    A[告警] --> P[擬定計畫<br/>假設與步驟]
    P --> V{程式檢查<br/>只能用唯讀工具}
    V --> S[張貼到事故頻道]
    S --> E[執行下一步<br/>小迴圈，最多三輪]
    E --> D{重新判斷}
    D -->|繼續| E
    D -->|修改剩下的步驟| V
    D -->|完成| C[結論]
    D -->|步數用完| W[收尾<br/>Part 1-2]
```

### 計畫寫給人看

計畫還有一個意外的用處：它是一份人看得懂的意圖說明。平台組把計畫在執行前就貼到事故頻道。值班工程師常常在幾秒內就看出問題，例如「第一步不用查，那個服務今天沒有部署」，直接回覆修改。這比看著一連串工具呼叫、等它走錯再糾正，便宜得多。

## 變體與取捨

規劃和執行之間要隔多遠，是這個模式最主要的取捨：

| 做法 | 怎麼運作 | 換到 | 代價 |
|---|---|---|---|
| ReAct（[Part 1-2](/post/agent/agent-loop/)） | 每一步都看結果再決定 | 最有彈性 | 沒有全局；容易打轉 |
| 先規劃、逐步重新規劃 | 擬計畫，每步之後決定繼續、修改或完成 | 有全局，也能調整 | 每一步多一次規劃呼叫 |
| 一次規劃完再執行 | 先產生全部的工具呼叫，再一次執行 | 呼叫次數少、token 省 | 無法依結果調整 |
| Orchestrator-workers | 中央的模型動態拆出子任務，交給其他模型執行再彙整 | 子任務事先無法預測時 | 協調成本高（Part 4 [多代理協作](/post/agent/multi-agent/)） |

第三列的代表是 Xu 等人的 ReWOO：把推理和觀察分開，先規劃出所有的工具呼叫與它們之間的依賴，再執行，最後彙整。它避免了每一輪都重送整段歷史，在 HotpotQA 上達到 5 倍的 token 效率，準確度還提升了 4%；工具失敗時也比較穩健。代價是計畫在看到任何結果之前就定了。對事故調查來說，第一步的結果往往決定第二步該查什麼，所以平台組選了第二列；但像「每天早上檢查所有服務的憑證與配額」這種步驟固定、彼此獨立的檢查，第三列更合適。

第四列是 Anthropic 描述的 orchestrator-workers：和平行化的形狀很像，關鍵差別在於子任務不是事先定義的，而是由中央的模型依輸入決定。它是多代理協作的起點，留到 Part 4 的[多代理協作](/post/agent/multi-agent/)。

## Java 落地

### 計畫的結構與檢查

```java
record PlanStep(String question, List<String> tools, String doneWhen) {}

record InvestigationPlan(List<String> hypotheses, List<PlanStep> steps) {

    String render() {
        StringBuilder sb = new StringBuilder("假設：" + String.join("；", hypotheses) + "\n");
        for (int i = 0; i < steps.size(); i++) {
            PlanStep s = steps.get(i);
            sb.append(i + 1).append(". ").append(s.question())
              .append("（").append(String.join("、", s.tools())).append("）")
              .append(" → ").append(s.doneWhen()).append("\n");
        }
        return sb.toString();
    }
}

enum Decision { CONTINUE, REVISE, FINISH }

record Replan(Decision decision, List<PlanStep> remainingSteps, String conclusion) {}

record StepResult(PlanStep step, String finding) {}
```

計畫由模型產生，但能不能執行由程式決定：

```java
private List<PlanStep> validated(List<PlanStep> steps) {
    List<PlanStep> allowed = new ArrayList<>();
    for (PlanStep step : steps) {
        List<String> unknown = step.tools().stream().filter(t -> !readOnlyToolNames.contains(t)).toList();
        if (unknown.isEmpty()) {
            allowed.add(step);
        } else {
            log.warn("plan step dropped: {} uses {}", step.question(), unknown);
        }
    }
    return allowed;
}
```

### 規劃、執行、重新規劃

```java
@Service
class PlannedInvestigator {

    private static final int MAX_STEPS = 6;

    private final ChatClient chatClient;
    private final ToolCallback[] readOnlyTools;   // ToolCallbacks.from(incidentTools)
    private final Set<String> readOnlyToolNames;
    private final IncidentChannel channel;

    // 建構子省略

    Investigation investigate(Alert alert) {
        InvestigationPlan plan = chatClient.prompt()
                .system(PLAN) // 列出假設；每一步寫問題、要用的工具名稱、查到什麼就怎麼走
                .user(u -> u.text("<alert>\n{alert}\n</alert>\n可用的工具：{tools}")
                        .param("alert", alert.trustedFields())
                        .param("tools", String.join("、", readOnlyToolNames)))
                .call()
                .entity(InvestigationPlan.class, spec -> spec.validateSchema());

        Deque<PlanStep> pending = new ArrayDeque<>(validated(plan.steps()));
        channel.post(alert.id(), "調查計畫：\n" + plan.render());

        List<StepResult> done = new ArrayList<>();
        while (!pending.isEmpty() && done.size() < MAX_STEPS) {
            PlanStep step = pending.poll();
            done.add(new StepResult(step, runStep(alert, step)));

            Replan next = chatClient.prompt()
                    .system(REPLAN) // 根據目前的結果選 CONTINUE、REVISE 或 FINISH
                    .user(u -> u.text("<plan>\n{plan}\n</plan>\n<results>\n{results}\n</results>")
                            .param("plan", plan.render())
                            .param("results", render(done)))
                    .call()
                    .entity(Replan.class, spec -> spec.validateSchema());

            switch (next.decision()) {
                case FINISH -> {
                    return Investigation.concluded(next.conclusion(), done);
                }
                case REVISE -> {
                    pending.clear();
                    pending.addAll(validated(next.remainingSteps()));
                    channel.post(alert.id(), "調整計畫：\n" + renderSteps(pending));
                }
                case CONTINUE -> { }
            }
        }
        return Investigation.wrapUp(done); // 收尾方式同 Part 1-2：已確認、可能、尚未查證
    }

    private String runStep(Alert alert, PlanStep step) {
        ToolCallback[] tools = Arrays.stream(readOnlyTools)
                .filter(t -> step.tools().contains(t.getToolDefinition().name()))
                .toArray(ToolCallback[]::new);
        return chatClient.prompt()
                .system("只回答使用者問的這一個問題，用工具查證，回答寫出查到的數字與時間。")
                .user(u -> u.text("<alert>\n{alert}\n</alert>\n問題：{question}")
                        .param("alert", alert.trustedFields())
                        .param("question", step.question()))
                .tools(tools)
                .toolContext(Map.of("environment", alert.environment()))
                .call()
                .content();
    }
}
```

幾個細節：

- **每一步只拿到它計畫要用的工具**：`runStep` 依步驟裡寫的工具名稱篩選，模型在這一步看不到其他工具（[Part 1-1](/post/agent/tool-use/) 提過，工具越少越不容易選錯）。這個 `ChatClient` 不能設定 `defaultTools`：Spring AI 的 `.tools(...)` 是附加在預設工具之上，不是取代
- **計畫先貼出去**：值班工程師在頻道裡的回覆，會被當成下一次重新規劃的輸入（程式省略）
- **兩層預算**：整份計畫最多 6 步；每一步內部的工具呼叫次數，由 [Part 0](/post/agent/what-is-an-agent/) 設定的 tool call limits 限制
- **收尾沿用 [Part 1-2](/post/agent/agent-loop/)**：步數用完時，照樣分成已確認、可能、尚未查證三段

## 踩坑與 Gotchas

### 計畫寫得太細，第一步就對不上

第一版的規劃 prompt 要求「列出每一個要呼叫的工具與參數」。模型交出了十五步的詳細計畫，其中第一步的指標名稱根本不存在，第四步的時間範圍是憑空想的。計畫在第一步就失效，後面的步驟全部要重來。

修正是把計畫提高一個層次：每一步是要回答的**問題**和要用的**工具名稱**，參數留到執行那一步、看到前面的結果再決定。計畫的價值在於順序和方向，不在於細節。這和 [Part 1-1](/post/agent/tool-use/) 談工具設計時的結論一樣：在對的高度描述任務。

### 計畫變成了不會改的劇本

另一個反方向的問題：第二步已經找到停住的 partition，agent 卻繼續照計畫查第三步的消費者處理時間、第四步的 broker 磁碟。原因是重新規劃的 prompt 寫的是「檢查計畫是否需要調整」，模型大多回答「計畫仍然合理，繼續」。

改成明確的三選一（繼續、修改、完成），並且在 prompt 裡寫明「已經能回答告警的問題時選完成」之後，平均步數從 5.8 降到 3.1。計畫的每一步都寫了「查到什麼就怎麼走」，重新規劃的那一步要真的去讀它。

### 資安相關：計畫裡出現了不該有的動作

一次規劃的結果裡，第三步是「重啟消費者群組，觀察 lag 是否恢復」。這是個寫入動作，而這個 agent 只有唯讀工具，所以它實際上執行不了；但它的出現讓平台組警覺：計畫是模型寫的，模型讀過的告警與 log 都可能影響它。如果有一天 agent 拿到了寫入工具，一份被注入影響的計畫就會被忠實地執行。

OWASP Top 10 for LLM Applications 2025 把這類風險列為 LLM06:2025 Excessive Agency：功能、權限或自主性超出需要。平台組的處理：

- **用程式檢查計畫**：每一步要用的工具必須在唯讀清單裡，否則整步刪除並記錄；這個檢查在計畫產生時和每次修改時都做
- **動作只能是建議**：需要變更的步驟，只能出現在結論的「建議處置」裡，由人核准後交給另一條有審核的流程執行（Part 5 [Human-in-the-loop](/post/agent/human-in-the-loop/)）
- **計畫的輸入只放可信欄位**：和 [Routing](/post/agent/routing/) 一樣，告警裡可能含有使用者輸入的欄位不進規劃的 prompt
- **計畫公開**：貼在事故頻道的計畫，本身就是一道人工的檢查

### 事故裡不只一個目標

計畫上線後，通用 agent 的調查變得有條理多了。但一次訂單服務的長事故裡，值班工程師和助手之間出現了一種新的拉扯：助手的計畫是把根因查清楚，值班工程師要的卻是先讓訂單恢復，根因之後再說；而恢復的做法（重啟）又會像 [Part 2-3](/post/agent/parallelization/) 開頭那樣清掉現場。事故持續了三個小時，中途換了一班值班工程師，新的人不知道哪些事情已經決定過了。

止血、保留現場、找根因、通知受影響的團隊，這些目標會互相衝突，事故越長，越需要明確的優先順序與交接。這是下一篇[目標、優先順序與長任務](/post/agent/goals-long-tasks/)要談的事。

## 何時用／何時別用

- **用 planning**：任務的步驟無法事先寫死，但開始之前可以想出一個方向；而且順序會影響結果或成本
- **讓計畫可以修改**：每一步之後都決定繼續、修改或完成；計畫寫到問題的層次，不寫到參數
- **一次規劃完再執行**：步驟彼此獨立、不需要看前面的結果，例如固定的巡檢
- **不要用 planning**：步驟固定（用 workflow）；或任務短到一兩步就結束，規劃的那一次呼叫比調查本身還貴
- **重新評估的時機**：
  - 某一類告警的計畫幾乎每次都一樣：把它寫成 workflow，加進 [Routing](/post/agent/routing/) 的對照表
  - 重新規劃幾乎總是選「修改」：第一次的計畫品質太差，檢查規劃的 prompt 與它拿到的資訊

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Lei Wang et al., "Plan-and-Solve Prompting: Improving Zero-Shot Chain-of-Thought Reasoning by Large Language Models", ACL 2023, arXiv:2305.04091：<https://arxiv.org/abs/2305.04091>
- Binfeng Xu et al., "ReWOO: Decoupling Reasoning from Observations for Efficient Augmented Language Models", arXiv:2305.18323：<https://arxiv.org/abs/2305.18323>
- Anthropic, "Building effective agents", 2024-12-19：<https://www.anthropic.com/engineering/building-effective-agents>（orchestrator-workers：子任務由中央模型依輸入決定）
- OWASP, LLM06:2025 Excessive Agency：<https://genai.owasp.org/llmrisk/llm062025-excessive-agency/>
- Spring AI Reference — Tool Calling：<https://docs.spring.io/spring-ai/reference/api/tools.html>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 6 章〈Planning〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
