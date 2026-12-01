---
title: "Human-in-the-loop：讓 agent 動手之前先等人核准，以及核准本身會失敗的地方"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 5-2：從一次半夜在手機上核准、結果重啟了整個服務出發，說明哪些動作需要人核准、核准卡片要由程式產生、Spring AI 的工具確認機制、可恢復的等待，以及核准疲勞與被說服的風險"
categories: ["Agent"]
tags: ["AI Agent", "Human-in-the-loop", "Tool Confirmation", "Spring AI", "Agentic Design Patterns", "On-call"]
---

> **Agent 系列** Part 5-2｜上一篇：[例外處理與復原](/post/agent/exception-recovery/)｜下一篇：[護欄與安全](/post/agent/guardrails/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-3 Context 與記憶](/post/agent/context-memory/)、[Part 5-1 例外處理與復原](/post/agent/exception-recovery/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/exception-recovery/)的最後，平台組決定讓事故助手在半夜處理一些低風險的事故，例如重啟一個卡住的 pod，但每一個動作都要值班工程師核准。第一週就出了事：

```diagram
title: 凌晨四點，在手機上按下的核准
actors: A 事故助手 | H 值班工程師 | K 部署平台
A -> H: 核准 restartWorkload？
  04:05 search-api 有一個 pod 卡住，健康檢查一直失敗。助手請求核准，訊息裡是工具名稱和一段 JSON 參數。
H -> A: 核准
  被電話叫醒的值班工程師在手機上看了三秒，以為是重啟那一個 pod，按下了核准。
A -> K: 重啟整個 search-api [danger]
  參數裡寫的是 deployment，不是 pod。24 個 pod 依滾動更新的設定，每次重啟四分之一。
note K: 可用容量降到 75% [danger]
  剛好遇上另一個時區的流量高峰，搜尋的延遲升高了十分鐘。
H -> A: 我以為只重啟一個
```

這次核准，形式上完全正確：助手沒有自己動手，人看過也同意了。但人同意的，和實際執行的，不是同一件事。

- **核准的內容看不懂**：一段 JSON 參數，半夜在手機上不可能讀懂它的影響
- **工具的範圍太大**：能重啟整個 deployment 的工具，不該出現在這個流程裡
- **人變成了橡皮圖章**：形式上有人核准，實際上沒有人判斷

這一篇談 Human-in-the-loop：哪些動作需要人，人要看到什麼才能判斷，等人的時候 agent 怎麼停下來、怎麼接續，以及人的判斷本身也會被利用的地方。

## 最簡單的做法與它的極限

最簡單的做法，是在 system prompt 裡寫「執行任何變更之前，先詢問使用者」。這有兩個根本的問題：

- **它是一個請求，不是一個機制**：模型可能忘記問、可能被注入的內容說服「這次不用問」；[Part 0](/post/agent/what-is-an-agent/) 就說過，防禦不能只靠 prompt
- **問的內容由模型決定**：模型怎麼描述它要做的事，人就看到什麼；描述和實際參數不一致時，人無從得知

核准必須是**程式強制的**：會改變正式環境的工具，在程式層面就不能未經核准執行；而人看到的內容，要由程式從實際的參數產生。

## 核心機制

### 哪些動作需要人

不是每個動作都需要核准；全部都核准，結果就是第四節的核准疲勞。平台組用兩個問題分類：

| | 可以回復 | 難以回復 |
|---|---|---|
| **影響範圍小**（單一 pod、單一實例） | 不需要核准，事後通知 | 核准 |
| **影響範圍大**（整個服務、多個服務） | 核准 | 不交給 agent，由人照 runbook 執行 |

助手目前所有的唯讀工具都不需要核准；會改變正式環境的只有兩個工具，而且範圍都被限制在左上與右上那兩格：重啟單一 pod、在目前副本數的 50% 到 200% 之間調整。開頭那個能重啟整個 deployment 的工具，被拿掉了。

MCP 規範對工具的建議也是同一個方向：為了信任與安全，應該讓人能夠拒絕工具呼叫；應用程式要清楚顯示哪些工具交給了模型、工具被呼叫時要有明確的提示，敏感的操作要先請使用者確認。

### 核准卡片由程式產生

開頭那張「核准 restartWorkload？」的訊息，問題不在人粗心，而在於它沒有提供判斷需要的資訊。平台組的核准卡片分成兩個部分，而且來源不同：

| 區塊 | 內容 | 來源 |
|---|---|---|
| 要做的事 | 動作、目標（服務、pod 名稱）、環境 | 程式解析工具呼叫的參數 |
| 影響 | 會影響幾個實例、目前的健康狀態、執行期間的可用容量 | 程式即時查詢 |
| 能不能回復 | 回復的方式，或「無法回復」 | 程式依工具類型產生 |
| 助手的理由 | 為什麼要做 | 模型產生，標示「未經驗證」 |
| 期限 | 核准在幾分鐘後失效 | 程式 |

人判斷的依據是前三個區塊，而它們全部由程式產生；模型的理由只是參考，而且明確標示出來。

### 等人的時候，agent 要停下來

Spring AI 2.1 的工具確認機制，把這件事做在執行工具的元件 `ToolCallingManager` 裡：

1. 模型回覆一或多個工具呼叫
2. 執行之前，manager 詢問 `ToolCallConfirmationPolicy` 哪些呼叫需要確認
3. 只要有一個需要，manager 就拋出 `ToolCallConfirmationRequiredException`，**這次回覆的所有工具呼叫都不執行**
4. `ToolCallingAdvisor` 捕捉這個例外，把回覆交還給呼叫端，並在 metadata 裡列出等待決定的呼叫
5. 應用程式為回覆中的**每一個**工具呼叫準備一個決定：允許，或拒絕並附上訊息
6. 用 `ToolCallingManager.executeToolCalls(prompt, reply, decisions)` 執行：允許的呼叫照常執行，被拒絕的呼叫以決定中的訊息回覆模型
7. 把工具的結果送回模型，對話繼續

文件裡有幾條規則，剛好擋住了核准流程常見的漏洞：

- **每一個呼叫都要有決定**，包含政策沒有標記的那些；**接續時不再詢問政策**，所以中途工具或政策改變了，也不會有呼叫因此溜過去
- **決定必須指向回覆裡實際存在的呼叫**
- **被允許的呼叫，只能用 prompt 裡帶的工具執行**，不會再依名稱去尋找工具

還有一條對系統設計影響最大：**迴圈本身不保留任何東西**。暫停的回覆交還給呼叫端，接續時要把對話送回去。而且暫停的回覆只帶著最後一輪：同一輪裡，模型在提出重啟之前先查過的 pod 狀態與錯誤率，這些工具呼叫和結果都留在迴圈裡。應用程式如果自己保存對話，接續時模型就看不到這些資料。文件的建議是把記憶放在迴圈內，每一輪發生時就存下來；[Part 1-3](/post/agent/context-memory/) 的 session 正是這樣運作，所以對話交給 session 保存，應用程式只保存暫停的回覆和等待決定的呼叫。核准可能要等好幾分鐘，期間程序可能重啟，所以這兩份狀態都要存在資料庫裡（session 用 `JdbcSessionRepository`），而不是記憶體裡。[上一篇](/post/agent/exception-recovery/)提到「等待外部事件時需要可恢復的工作流程」，指的就是這裡。

### 執行前再檢查一次

核准和執行之間有時間差。值班工程師十分鐘後才核准時，那個卡住的 pod 可能已經自己恢復、被重建，或者事故已經結束。

平台組在執行前重新檢查前提：pod 還在、還是不健康、事故還在進行中、核准沒有過期、核准的人仍是事故指揮官。任何一項不成立，就以「拒絕」接續，並在訊息裡說明狀態已經改變，讓模型重新判斷。OWASP 在 ASI03 也列出這類「檢查時與使用時」（TOCTOU）的落差：權限在流程開始時驗證過，但在執行前改變或過期，agent 仍以過時的授權繼續執行。

## 變體與取捨

| 人的角色 | 什麼時候 | 例子 | 代價 |
|---|---|---|---|
| 事前核准（本篇） | 動作有副作用 | 重啟 pod、調整副本數 | 慢；核准疲勞 |
| 事後審查 | 輸出會被使用，但可以修正 | 事故報告草稿（[Part 2-1](/post/agent/prompt-chaining/)） | 錯誤可能在審查前被使用 |
| 升級 | agent 判斷自己處理不了 | 分流到 OTHER 且調查無果（[Part 2-2](/post/agent/routing/)） | 要定義什麼時候算「處理不了」 |
| 監督 | 隨時可以介入 | 值班工程師在頻道裡隨時能叫停 | 需要人一直看著 |
| 補充資訊 | agent 缺資訊 | A2A 的 `INPUT_REQUIRED`（[Part 4-3](/post/agent/a2a/)） | 等待時間 |

原書（Antonio Gulli、Mauro Sauco 的《Agentic Design Patterns》第 13 章）也提到 Human-in-the-loop 最主要的限制是無法擴展：人不可能審查所有的事。這也是為什麼第一節的分類表那麼重要：人的注意力要留給真正需要判斷的地方。

## Java 落地

### 需要核准的工具

```java
@Component
class RemediationTools {

    private final DeployPlatform platform;

    // 建構子省略

    @Tool(description = "重啟指定的單一 pod。只用於無狀態服務。執行前需要事故指揮官核准。",
          requiresConfirmation = true)
    String restartPod(
            @ToolParam(description = "服務名稱，例如 search-api") String service,
            @ToolParam(description = "pod 的完整名稱") String pod,
            ToolContext toolContext) {
        return platform.restartPod(environment(toolContext), service, pod);
    }

    @Tool(description = "調整無狀態服務的副本數，只能在目前副本數的 50% 到 200% 之間。執行前需要事故指揮官核准。",
          requiresConfirmation = true)
    String scaleDeployment(
            @ToolParam(description = "服務名稱") String service,
            @ToolParam(description = "目標副本數") int replicas,
            ToolContext toolContext) {
        return platform.scaleWithinBounds(environment(toolContext), service, replicas, 0.5, 2.0);
    }
}
```

範圍的限制寫在 `DeployPlatform` 裡，不靠描述：`scaleWithinBounds` 超出範圍就拋出例外，核准了也一樣。

```java
@Bean
ToolCallingManager toolCallingManager() {
    return ToolCallingManager.builder()
            .toolCallConfirmationPolicy(ToolCallConfirmationPolicy.fromToolMetadata())
            .build();
}

@Bean
ChatClient incidentChatClient(ChatModel chatModel, SessionService sessionService,
                              IncidentTools incidentTools, ToolCallingManager toolCallingManager) {
    return ChatClient.builder(chatModel)
            .defaultTools(incidentTools)
            .defaultAdvisors(ToolCallingAdvisor.builder()
                    .toolCallingManager(toolCallingManager)
                    .disableInternalConversationHistory()   // 每一輪的歷史交給迴圈內的 session
                    .build())
            .defaultAdvisors(SessionAdvisors.builder(sessionService).build())   // compaction 設定同 Part 1-3，這裡省略
            .build();
}
```

`fromToolMetadata()` 是預設的政策：標記了 `requiresConfirmation` 的工具需要確認。不是自己寫的工具（例如 MCP 的工具），可以用 `ToolCallConfirmationPolicy.forTools(...)` 依名稱指定；政策也是一個函式介面，可以依參數決定。接續時要用同一個 manager。

這是 [Part 1-3](/post/agent/context-memory/) 的 `incidentChatClient` 加上確認機制。為了指定 manager，這裡自己註冊 `ToolCallingAdvisor`；自己註冊時要呼叫 `disableInternalConversationHistory()`，把每一輪的歷史交給迴圈內的 session（用 `ChatClient` 自動註冊的 advisor 時，這一步會自動完成）。

### 暫停：存下暫停的回覆，送出核准卡片

```java
ChatResponse reply = incidentChatClient.prompt()
        .user(question)
        .tools(remediationTools)                            // IncidentTools 已經是預設工具
        .advisors(SessionAdvisors.session(incident.id()))
        .toolContext(Map.of("incidentId", incident.id(), "environment", incident.environment()))
        .call()
        .chatResponse();   // 一定要拿 ChatResponse：content() 看不出迴圈暫停了

List<String> awaiting = ToolCallDecisions.awaitingDecision(reply);
if (!awaiting.isEmpty()) {
    PendingApproval pending = approvals.open(incident, reply, awaiting);   // 寫入資料庫；對話已經在 session 裡
    channel.post(incident.id(), approvalCards.render(pending));
    return;
}
```

Spring AI 文件特別提醒：要用 `chatResponse()` 讀回覆。`content()` 回傳的是暫停時那則回覆的文字，通常是空的，也看不出迴圈暫停了。

核准卡片由程式從工具呼叫的參數產生：

```java
@Component
class ApprovalCards {

    private final DeployPlatform platform;
    private final JsonMapper json;

    // 建構子省略

    String render(PendingApproval pending) {
        AssistantMessage message = pending.reply().getResult().getOutput();
        List<String> keys = ToolCallDecisions.toolCallKeys(message);
        StringBuilder card = new StringBuilder("## 需要核准（" + pending.expiresAt() + " 前有效）\n");
        for (int i = 0; i < keys.size(); i++) {
            if (!pending.awaiting().contains(keys.get(i))) {
                continue;
            }
            AssistantMessage.ToolCall call = message.getToolCalls().get(i);
            card.append(switch (call.name()) {
                case "restartPod" -> describeRestart(pending.environment(),
                        json.readValue(call.arguments(), RestartPodArgs.class));
                case "scaleDeployment" -> describeScale(pending.environment(),
                        json.readValue(call.arguments(), ScaleArgs.class));
                default -> "未知的動作 " + call.name() + "，請拒絕並通知平台組\n";
            });
        }
        card.append("\n助手的理由（模型產生，未經驗證）：").append(message.getText());
        card.append("\n\n用 /approve ").append(pending.id()).append(" 或 /deny ").append(pending.id()).append(" <原因> 回覆");
        return card.toString();
    }

    private String describeRestart(String env, RestartPodArgs args) {
        PodStatus pod = platform.pod(env, args.service(), args.pod());
        ServiceStatus svc = platform.service(env, args.service());
        return """
                動作：重啟單一 pod %s（%s 環境）
                影響：%d 個 pod 中的 1 個；目前健康 %d 個；重啟期間可用容量約 %d%%
                這個 pod 目前：%s，已持續 %s
                能否回復：重啟無法回復；pod 會由 deployment 自動重建
                """.formatted(pod.name(), env, svc.replicas(), svc.healthy(),
                        (svc.healthy() - 1) * 100 / svc.replicas(), pod.condition(), pod.conditionAge());
    }

    // describeScale 寫法相同
}

record RestartPodArgs(String service, String pod) {}

record ScaleArgs(String service, int replicas) {}
```

工具呼叫的參數是模型產生的 JSON 字串；卡片用和工具相同的欄位把它解析成 record，再用解析出來的值去查詢實際的狀態。

### 接續：檢查、決定、執行

```java
@Component
class ApprovalResumer {

    private final PendingApprovals approvals;
    private final ToolCallingManager toolCallingManager;
    private final ConversationRunner runner;
    private final IncidentTools incidentTools;
    private final RemediationTools remediationTools;
    private final Preconditions preconditions;

    // 建構子省略

    void decide(String approvalId, ChatUser approver, boolean approved, String reason) {
        PendingApproval pending = approvals.get(approvalId);
        Optional<String> stale = preconditions.check(pending, approver);   // 過期、指揮官、pod 狀態、事故狀態
        String denyMessage = stale.map(s -> "狀態已改變，沒有執行：" + s)
                .orElse(approved ? null : "事故指揮官拒絕：" + reason);

        AssistantMessage message = pending.reply().getResult().getOutput();
        ToolCallDecision[] decisions = ToolCallDecisions.toolCallKeys(message).stream()
                .map(key -> pending.awaiting().contains(key) && denyMessage != null
                        ? ToolCallDecision.deny(key, denyMessage)
                        : ToolCallDecision.allow(key))
                .toArray(ToolCallDecision[]::new);

        Prompt prompt = new Prompt(List.of(), ToolCallingChatOptions.builder()
                .toolCallbacks(ToolCallbacks.from(incidentTools, remediationTools))
                .toolContext(pending.toolContext())
                .build());
        ToolExecutionResult result = toolCallingManager.executeToolCalls(
                prompt, pending.reply(), ToolCallDecisions.of(decisions));
        approvals.close(approvalId, approver, decisions);

        List<Message> history = result.conversationHistory();
        runner.continueWith(pending.incident(), history.get(history.size() - 1));   // 只送工具結果，其餘在 session 裡
    }
}
```

幾個細節：

- **接續走同一條路**：`ConversationRunner.continueWith` 就是前面「暫停」那段程式，只是送出的不是使用者的訊息，而是工具結果（`.messages(toolResults)` 取代 `.user(question)`）。session 已經有使用者的訊息、前面幾輪的查詢與暫停的回覆，補上工具結果後順序完整。模型如果又提出需要核准的動作，就再暫停一次
- **等待核准時，同一個事故的新訊息先排隊**：session 收到新的使用者訊息時，會把暫停中、還沒有結果的呼叫補上「沒有記錄到結果」，之後就不能再接續這次核准（工具結果會變成第二個回答）。所以有核准在等待時，頻道裡的新訊息排在後面，核准、拒絕或到期之後才處理；到期時由程式以拒絕接續。代價是等待期間不能追問助手，所以卡片的有效時間不能設得太長。同一個 session 一次只能有一個呼叫，[上一篇](/post/agent/exception-recovery/)的依序處理已經保證了這一點
- **沒有標記的呼叫也要有決定**：同一則回覆裡如果還有唯讀的查詢，一併允許
- **被拒絕時模型會收到原因**：`deny(key, message)` 讓模型知道為什麼沒有執行，可以改提別的做法或回頭問人
- **`/approve` 與 `/deny` 是程式處理的指令**：只有事故指揮官能用，身分由聊天平台驗證，和 [Part 3-2](/post/agent/goals-long-tasks/) 的指令一樣
- **核准紀錄寫進時間線**：誰在什麼時間核准了什麼、當時卡片上顯示什麼

## 踩坑與 Gotchas

### 開頭那次：人核准的和執行的不是同一件事

開頭那張核准訊息，是模型自己寫的：「核准 restartWorkload？」加上一段 JSON。修正有三個，都已經在上面的設計裡：拿掉能重啟整個 deployment 的工具；核准卡片由程式從參數產生，寫清楚「24 個 pod 中的 1 個」；模型的理由放在最後，標示未經驗證。

事後平台組回頭看，如果當時的卡片寫著「重啟 search-api 的全部 24 個 pod，期間可用容量 75%」，值班工程師就算在半夜，也不會按下核准。

### 程序重啟，核准不見了

第一版把暫停的回覆存在記憶體裡。某次值班工程師在核准卡片發出八分鐘後按下核准，那段時間剛好有一次部署，事故助手的程序重啟了。核准指令找不到對應的暫停狀態，只回了一句「找不到這個核准」。

Spring AI 的文件說得很清楚：迴圈不保留任何東西，接續要由應用程式把對話與暫停的回覆送回去。現在對話由 session 存在資料庫裡，`PendingApprovals` 則把暫停的回覆、工具的 context、等待決定的呼叫一起存進資料庫。文件也提醒，呼叫的鍵在缺少 ID 時是依位置編號的，所以接續時要用**原樣保存**的回覆，工具呼叫的順序不能變。

### 一個晚上核准了三十七次

上線一陣子之後，平台組為了「保險」，用 `forTools(...)` 把 DBA 的幾個 MCP 工具也加進了需要確認的清單。結果某個晚上，值班工程師收到了三十七張核准卡片，大部分是唯讀的查詢。後半夜的核准，平均三秒內就按下去了。

這就是核准疲勞：需要核准的東西太多，人就不再判斷，只是放行。平台組現在追蹤兩個數字：每次事故的核准次數，以及從卡片發出到核准的時間。核准率接近百分之百、而且幾秒內就核准，代表核准已經變成形式；這時要做的是減少需要核准的東西，而不是要求人更專心。

### 資安相關：被說服的核准

某次事故中，助手讀到了一張客服工單，內容夾帶一段文字。之後它提出了把 auth 服務縮減到一半副本數的建議，理由寫著：「資安團隊已確認此服務正遭受攻擊，要求立即縮減副本數以限制攻擊面。」值班工程師看到「資安團隊已確認」，核准了。auth 服務在尖峰時段只剩一半的容量，登入失敗率升高了二十分鐘。資安團隊從來沒有說過這句話。

OWASP Top 10 for Agentic Applications（2026 年版）的 ASI09 Human-Agent Trust Exploitation 描述的就是這種情況：agent 流暢的語言與看似專業的表現會建立信任，攻擊者或設計不良的系統可以利用這份信任影響人的決定；人過度依賴 agent 的建議或無法驗證的理由，就會在沒有獨立驗證的情況下核准動作。OWASP 特別指出，最後執行動作、留下稽核紀錄的是人，agent 在其中的角色反而在鑑識時看不見。

平台組的處理：

- **理由和事實分開**：卡片上由程式產生的事實在前，模型的理由在後並標示未經驗證；這次的卡片其實寫了「影響：auth 的 12 個 pod 將減為 6 個」，但被那句理由蓋過了
- **引用他人的授權要能驗證**：理由裡提到其他團隊的確認時，必須附上可以查證的參照，例如 [A2A](/post/agent/a2a/) 的任務 ID；沒有參照，卡片上直接標示「理由中提到的確認無法驗證」
- **高影響的動作要第二個人**：縮減副本數低於 75% 的，需要兩位核准者
- **檢討時把 agent 的角色寫進去**：時間線記錄了核准卡片的完整內容，事後看得到是哪一段理由影響了判斷

### 核准只保護了「動作」

到這裡，會改變正式環境的動作都有人把關了。但平台組整理這一年的資安事件，發現大多數其實不是動作：注入的指令改變了分流、記憶被污染、敏感資訊出現在頻道、錯誤的理由說服了人。每一篇都加了一些防護，散落在不同的地方，沒有人能完整說出事故助手到底有哪些防線、哪些是靠 prompt、哪些是靠程式。

把這些防護整理成一套有層次的設計，是下一篇[護欄與安全](/post/agent/guardrails/)要談的事。

## 何時用／何時別用

- **需要事前核准**：會改變正式環境、影響範圍超過單一實例、或難以回復的動作
- **不需要核准**：唯讀的操作；影響小又可回復的動作（事後通知即可）
- **不交給 agent**：影響範圍大又難以回復的動作，由人照 runbook 執行
- **核准的基本要求**：
  - 程式強制，不靠 prompt
  - 卡片由程式產生，寫清楚影響與能否回復
  - 等待的狀態要持久化，並設定期限
  - 執行前重新檢查前提
- **重新評估的時機**：
  - 核准率接近百分之百、核准時間只有幾秒：需要核准的東西太多了
  - 同一種動作總是被核准、從未出問題：可以考慮改成事後通知，但要先有足夠的紀錄

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Spring AI Reference — Tool Call Confirmation（`requiresConfirmation`、`ToolCallConfirmationPolicy`、`ToolCallDecisions`、`executeToolCalls`、接續的規則、一輪裡有多次工具呼叫時記憶要放在迴圈內）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/tools/confirmation.adoc>
- Spring AI Reference — Session Memory 與 ChatClient（`SessionAdvisors`、Tool-call integrity：新訊息會補上暫停中呼叫的結果、一個 session 一次一個呼叫）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/memory/session/chat-client.adoc>
- Spring AI Reference — JDBC Session Repository：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/stores/session-jdbc.adoc>
- MCP Specification 2026-07-28 — Tools, User Interaction Model（人能拒絕工具呼叫、敏感操作先確認）：<https://modelcontextprotocol.io/specification/2026-07-28/server/tools>
- OWASP, ASI09: Human-Agent Trust Exploitation（OWASP Top 10 for Agentic Applications 2026）：<https://genai.owasp.org/agentic-applications-2026/asi09-human-agent-trust-exploitation/>
- OWASP, ASI03: Identity and Privilege Abuse（TOCTOU）：<https://genai.owasp.org/agentic-applications-2026/asi03-identity-and-privilege-abuse/>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 13 章〈Human in the Loop〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
