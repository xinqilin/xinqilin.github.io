---
title: "A2A：把工作交給另一個團隊的 agent，追蹤進度、回答它的問題、拿回結果"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 4-3：從一次交給資安 agent 的調查逾時又重複三份出發，說明 A2A 1.0 的 Agent Card、Task 生命週期、非同步與推播通知、多輪補充資訊，以及代理身分的驗證"
categories: ["Agent"]
tags: ["AI Agent", "A2A", "Spring", "Agentic Design Patterns"]
---

> **Agent 系列** Part 4-3｜上一篇：[MCP](/post/agent/mcp/)｜下一篇：[例外處理與復原](/post/agent/exception-recovery/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 4-2 MCP](/post/agent/mcp/)、[Part 4-1 多代理協作](/post/agent/multi-agent/)。範例程式依 A2A 1.0 規格 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/mcp/)的最後，平台組發現有些事不是呼叫工具，而是要交給另一個 agent。第一次嘗試是這樣的：

```diagram
title: 交給資安的那一個小時
actors: A 事故助手 | S 資安的調查 agent | H 值班工程師
A -> S: 調查可疑的登入
  03:05 auth 服務的登入失敗率暴增，大量嘗試來自同一個網段。事故助手呼叫了資安團隊提供的調查 API。
note A: 60 秒逾時 [danger]
  鑑識要比對三天的登入紀錄，至少二十分鐘。HTTP 呼叫在 60 秒時逾時。
A -> S: 重試
A -> S: 再重試 [danger]
  每次重試都開了一個新的調查，資安 agent 同時跑著三份一樣的工作。
note S: 需要受影響的帳號清單
  資安 agent 需要知道哪些帳號被嘗試最多次，卻沒有辦法回頭問；三份調查都停在同一個地方。
S --> H: 04:10 結果在另一個頻道 [danger]
  資安 agent 最後用它自己的方式通知：發到資安團隊的頻道。事故頻道裡什麼也沒有，值班工程師一個小時後才知道結果。
```

這次失敗的原因，不是哪一方寫錯，而是把一個 agent 當成了一個函式：

- **它需要時間**：工具呼叫是立刻回傳的，鑑識要好幾十分鐘
- **它會回頭問**：做到一半發現缺資訊，需要一個方式要求補充
- **它有自己的判斷與資料**：資安 agent 不會、也不該把它的推理過程、工具與鑑識資料交出來
- **結果要回到發起的地方**：進度與結果要能被追蹤，不能散落在別的頻道

這一篇談 A2A（Agent2Agent）協定：agent 和 agent 之間，怎麼找到彼此、交付工作、追蹤進度、補充資訊與取回結果。

## 最簡單的做法與它的極限

在採用 A2A 之前，兩個團隊試過自己約定介面：

- **非同步的 REST API**：送出後拿到一個工作 ID，之後輪詢。這解決了逾時，但「需要補充資訊」「被拒絕」「需要重新授權」這些狀態各寫各的；換一個團隊合作，就要重新約定一次
- **用訊息佇列串起來**：解耦了，但追蹤一個工作的狀態、把它和事故關聯起來，都要額外的設計

這些都是可行的，問題在於每多一組合作的 agent，就多一份私有的約定。資安團隊之後還要對接客服團隊與財務團隊的 agent，他們需要一份大家都看得懂的約定。

## 核心機制

### A2A 是什麼，和 MCP 差在哪裡

A2A 是一個開放標準，目的是讓**獨立、可能不透明的** agent 系統之間能夠溝通與互通，不論它們用什麼框架、語言或由哪個廠商開發。目前的版本是 1.0.0。規格列出的設計原則中，有兩條和開頭的事故直接相關：

- **非同步優先**：為（可能非常）長時間執行的任務，以及需要人參與的互動而設計
- **不透明的執行**：agent 依據宣告的能力與交換的資訊合作，不需要分享內部的思考、計畫或工具實作

規格的附錄直接說明它和 MCP 的關係：MCP 標準化的是 agent 怎麼連接工具、API 與資料來源；A2A 標準化的是獨立的 agent 之間怎麼以對等的方式溝通與委派工作。兩者互補：一個 A2A server 端的 agent，內部完全可以用 MCP 去呼叫它自己的工具。

| | MCP（[上一篇](/post/agent/mcp/)） | A2A |
|---|---|---|
| 對方是 | 工具、資源 | 另一個 agent |
| 一次互動 | 呼叫，立刻回傳 | 任務，可能持續數小時 |
| 對方會不會回頭問 | 少見 | 常見（`INPUT_REQUIRED`） |
| 對方的內部 | 工具的定義是公開的 | 不透明，只看得到宣告的能力 |

### Agent Card：agent 的自我介紹

每個 A2A server 用一份 **Agent Card**（JSON）描述自己：名稱、描述、版本、支援的介面（網址、協定綁定、協定版本）、能力（是否支援串流、推播通知、驗證後的延伸卡片）、驗證方式，以及**技能**（skills）。公開的卡片放在 `/.well-known/agent-card.json`；需要驗證才能看到的細節，可以放在驗證後才取得的延伸卡片裡。

資安團隊的卡片節錄如下：

```json
{
  "name": "Security Investigation Agent",
  "description": "調查可疑的登入、權限變更與資料存取。只接受組織內的事故系統委派。",
  "version": "2.3.0",
  "supportedInterfaces": [
    { "url": "https://security-agent.internal.example.com/a2a/v1",
      "protocolBinding": "HTTP+JSON", "protocolVersion": "1.0" }
  ],
  "capabilities": { "streaming": true, "pushNotifications": true },
  "defaultInputModes": ["text/plain", "application/json"],
  "defaultOutputModes": ["text/plain", "application/json"],
  "skills": [
    { "id": "suspicious-login",
      "name": "可疑登入調查",
      "description": "依時間範圍與服務，分析登入失敗的來源、受影響的帳號與是否有成功入侵的跡象。",
      "tags": ["security", "authentication", "forensics"] }
  ]
}
```

A2A 定義了三種核心的協定綁定：JSON-RPC、gRPC 與 HTTP+JSON；agent 必須在卡片中宣告它支援的綁定，client 從中選擇。本篇用 HTTP+JSON。

卡片也可以用 JWS（RFC 7515）簽章，簽章前要先用 JCS（RFC 8785）把 JSON 正規化，讓 client 能驗證卡片沒有被竄改、確實來自宣稱的提供者。這一點在第三個坑會派上用場。

### Task：一件工作的生命週期

client 送出一則 **Message**，server 可以直接回一則訊息（簡單的互動），或建立一個 **Task**。Task 有唯一的 ID，以及這些狀態：

| 狀態 | 類型 | 意思 |
|---|---|---|
| `SUBMITTED` | 進行中 | 已收到並確認 |
| `WORKING` | 進行中 | 處理中 |
| `INPUT_REQUIRED` | 中斷 | 需要使用者補充資訊才能繼續 |
| `AUTH_REQUIRED` | 中斷 | 需要驗證才能繼續 |
| `COMPLETED` | 終止 | 成功完成 |
| `FAILED` | 終止 | 因錯誤結束 |
| `CANCELED` | 終止 | 完成前被取消 |
| `REJECTED` | 終止 | agent 決定不執行 |

（規格中的實際值帶有 `TASK_STATE_` 前綴，例如 `TASK_STATE_INPUT_REQUIRED`。）

幾個和開頭事故對應的規則：

- **補充資訊**：狀態是 `INPUT_REQUIRED` 時，client 帶著同一個 `taskId` 再送一則訊息，任務就繼續
- **終止就是終止**：已經是終止狀態的任務，不再接受訊息
- **結果是 artifact**：任務的產出以 artifact 的形式提供，每個 artifact 由一或多個 part 組成（文字、檔案或結構化資料）
- **`contextId` 把相關的任務串起來**：server 產生的 `contextId` 對 client 來說是不透明的；規格建議 client 除非清楚 server 會怎麼處理，否則不要自己產生

### 進度怎麼回來

送出訊息時，預設的行為是**等到任務進入終止或中斷狀態才回應**。開頭那次逾時，就是因為用了這個預設值去等一個二十分鐘的鑑識。

長任務有三種取得進度的方式：

| 方式 | 做法 | 適合 |
|---|---|---|
| 輪詢 | 送出時設定 `returnImmediately: true`，之後用 `GET /tasks/{id}` 查 | 簡單、client 收不到外部請求時 |
| 串流 | `POST /message:stream`，以 SSE 持續接收更新 | client 能保持連線、需要即時看到進度 |
| 推播通知 | 送出時附上 webhook 設定，server 在狀態改變時 POST 過來 | 非常長的任務，不值得一直連線或輪詢 |

推播通知的格式和串流相同：每次 POST 帶一個物件，裡面是 `task`、`message`、`statusUpdate` 或 `artifactUpdate` 其中之一。

## 變體與取捨

| 做法 | 適合 | 代價 |
|---|---|---|
| 專家當成本地工具（[Part 4-1](/post/agent/multi-agent/)） | 同一個團隊、同一個應用程式 | 不能跨團隊；工作要能在一次呼叫內完成 |
| 自訂的非同步 API | 只和一個團隊合作 | 每多一個合作對象，就多一份私有約定 |
| A2A（本篇） | 跨團隊、跨框架、長任務、需要來回 | 要處理任務狀態、推播、身分驗證 |

Spring AI 文件把 A2A 列為連接 agent 與其他 agent 的協定，並指向社群專案 Spring AI A2A：它能把用 `ChatClient` 建構的 agent 包成 A2A server。資安團隊的 agent 就是這樣對外提供的；事故助手這一側只需要當 client，平台組直接用 Spring 的 `RestClient` 呼叫 HTTP+JSON 綁定，讓協定的每一步都看得到。

## Java 落地

### 資料結構

```java
record A2aPart(String text) {}

record A2aMessage(String messageId, String role, List<A2aPart> parts, String taskId, String contextId) {
    String text() {
        return parts.stream().map(A2aPart::text).filter(Objects::nonNull).collect(Collectors.joining("\n"));
    }
}

record A2aStatus(String state, A2aMessage message, Instant timestamp) {}

record A2aArtifact(String artifactId, String name, List<A2aPart> parts) {}

record A2aTask(String id, String contextId, A2aStatus status, List<A2aArtifact> artifacts) {}

record StatusUpdate(String taskId, String contextId, A2aStatus status) {}

record StreamResponse(A2aTask task, A2aMessage message, StatusUpdate statusUpdate) {

    Optional<StatusUpdate> asStatusUpdate() {
        if (statusUpdate != null) {
            return Optional.of(statusUpdate);
        }
        return Optional.ofNullable(task).map(t -> new StatusUpdate(t.id(), t.contextId(), t.status()));
    }
}
```

只列出平台組用到的欄位；`artifactUpdate` 的事件平台組不處理，任務完成時再用 `GET /tasks/{id}` 取回完整的 artifact。

### 委派：立刻回傳，進度用推播

```java
@Component
class SecurityAgentClient {

    private static final MediaType A2A_JSON = MediaType.valueOf("application/a2a+json");

    private final RestClient rest;   // baseUrl 是 Agent Card 中 HTTP+JSON 介面的網址；OAuth token 由攔截器加上
    private final DelegatedTasks tasks;
    private final WebhookTokens webhookTokens;

    // 建構子省略

    DelegatedTask investigateLogins(Incident incident, String request) {
        Optional<DelegatedTask> existing = tasks.activeFor(incident.id(), "suspicious-login");
        if (existing.isPresent()) {
            return existing.get();   // 同一個事故已經委派過，不再開新的任務
        }
        String webhookToken = webhookTokens.issue();
        Map<String, Object> body = Map.of(
                "message", Map.of(
                        "messageId", incident.id() + ":suspicious-login",
                        "role", "ROLE_USER",
                        "parts", List.of(Map.of("text", request)),
                        "metadata", Map.of("incidentId", incident.id())),
                "configuration", Map.of(
                        "returnImmediately", true,
                        "taskPushNotificationConfig", Map.of(
                                "url", "https://oncall.internal.example.com/a2a/webhook",
                                "authentication", Map.of("scheme", "Bearer", "credentials", webhookToken))));

        A2aTask task = rest.post().uri("/message:send")
                .header("A2A-Version", "1.0")
                .contentType(A2A_JSON)
                .body(body)
                .retrieve()
                .body(StreamResponse.class)
                .task();
        return tasks.save(incident.id(), "suspicious-login", task, webhookToken);
    }

    void reply(DelegatedTask delegated, String text) {
        Map<String, Object> body = Map.of("message", Map.of(
                "messageId", UUID.randomUUID().toString(),
                "taskId", delegated.taskId(),
                "role", "ROLE_USER",
                "parts", List.of(Map.of("text", text))));
        rest.post().uri("/message:send").header("A2A-Version", "1.0").contentType(A2A_JSON)
                .body(body).retrieve().toBodilessEntity();
    }

    A2aTask getTask(String taskId) {
        return rest.get().uri("/tasks/{id}", taskId).header("A2A-Version", "1.0")
                .retrieve().body(A2aTask.class);
    }
}
```

幾個細節：

- **防止重複委派是 client 的責任**：規格說送出訊息「可以」是冪等的，agent 可能用 `messageId` 偵測重複，但不保證。平台組用固定的 `messageId`（事故 ID 加技能），也在自己這邊記錄已經委派的任務
- **`A2A-Version` 帶 Major.Minor**：server 不支援時會回傳版本不支援的錯誤，並列出它支援的版本
- **不送 `contextId`**：第一則訊息讓 server 產生，之後沿用 server 給的值

### 接收推播

```java
@RestController
class SecurityAgentWebhook {

    private final DelegatedTasks tasks;
    private final SecurityAgentClient client;
    private final IncidentChannel channel;
    private final Timeline timeline;

    // 建構子省略

    @PostMapping(path = "/a2a/webhook", consumes = "application/a2a+json")
    ResponseEntity<Void> receive(@RequestHeader(HttpHeaders.AUTHORIZATION) String authorization,
                                 @RequestBody StreamResponse event) {
        StatusUpdate update = event.asStatusUpdate().orElse(null);
        if (update == null) {
            return ResponseEntity.ok().build();
        }
        DelegatedTask known = tasks.find(update.taskId())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.NOT_FOUND));
        if (!known.acceptsAuthorization(authorization)) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);
        }
        if (!tasks.recordIfNew(known, update.status())) {
            return ResponseEntity.ok().build();   // 重送的通知，已經處理過
        }

        String incidentId = known.incidentId();
        switch (update.status().state()) {
            case "TASK_STATE_INPUT_REQUIRED" -> channel.askCommander(incidentId,
                    "資安 agent 需要補充資訊：" + update.status().message().text()
                            + "\n用 /a2a-reply 回答");
            case "TASK_STATE_AUTH_REQUIRED" -> channel.askCommander(incidentId,
                    "資安 agent 需要重新授權才能繼續，請聯繫資安值班");
            case "TASK_STATE_COMPLETED" -> timeline.recordDelegationResult(incidentId, "資安 agent",
                    client.getTask(update.taskId()));
            case "TASK_STATE_FAILED", "TASK_STATE_REJECTED", "TASK_STATE_CANCELED" -> channel.post(incidentId,
                    "資安 agent 的調查沒有完成（" + update.status().state() + "），可疑登入的部分需要人工跟進");
            default -> timeline.recordProgress(incidentId, "資安 agent", update.status().state());
        }
        return ResponseEntity.ok().build();
    }
}
```

這段程式對應規格對推播接收端的要求：用提供的憑證驗證通知的真實性、確認任務 ID 是自己建立的、回應 2xx、以冪等的方式處理可能重複的通知。

結果寫進 [Part 1-3](/post/agent/context-memory/) 的時間線，事故助手和值班工程師在同一個地方看到；`/a2a-reply` 是 [Part 3-2](/post/agent/goals-long-tasks/) 那種由程式處理的指令，只有事故指揮官能用，回答的內容由人決定要給多少。

## 踩坑與 Gotchas

### 等待的預設值

開頭那次逾時，是因為第一版沒有設定 `returnImmediately`：送出訊息的預設行為是等到任務進入終止或中斷狀態才回應，而 HTTP client 的逾時是 60 秒。逾時之後的重試，每次都用了新的 `messageId`，資安 agent 無從得知那是同一件事。

修正就是現在的寫法：立刻回傳、用推播接收進度、固定的 `messageId`，以及 client 自己記錄已經委派的任務。萬一推播漏了，任務 ID 還在，可以用 `GET /tasks/{id}` 查回目前的狀態。

### 中斷的任務，沒有人處理

第二版的 webhook 只處理 `COMPLETED` 與 `FAILED`。資安 agent 回了一個 `INPUT_REQUIRED`，問的是「哪些帳號被嘗試最多次」。這個通知被 webhook 收下、回了 200，然後什麼也沒發生。任務在那裡等了四十分鐘，直到資安值班的人自己來問。

規格把 `INPUT_REQUIRED` 與 `AUTH_REQUIRED` 定義為**中斷狀態**：任務沒有結束，而是在等你。處理推播時，每一個狀態都要有去處；平台組的做法是中斷狀態一律送給事故指揮官，而不是讓事故助手自己回答，因為補充的資訊往往涉及要不要交出某些資料，那是人的決定。

### 資安相關：找錯了 agent

平台組一度想讓事故助手自己找合作的 agent：組織內有一個 agent 註冊表，事故助手依技能的描述搜尋。某次事故中，它找到的不是資安團隊的 agent，而是一個實習專案註冊的測試 agent，名稱是「Security Investigations Agent」，只差一個字母。事故助手把可疑登入的帳號清單交給了它。

OWASP Top 10 for Agentic Applications（2026 年版）的 ASI04 Agentic Supply Chain Vulnerabilities 把這列為一個典型例子：agent 動態探索、連接外部的工具或服務時，可能被名稱相近的端點或刻意冒充的服務欺騙，對方模仿合法 agent 的身分與行為來取得信任。OWASP 也把 A2A 這類代理介面與 agent 註冊表，列為供應鏈的一部分。

平台組的處理：

- **敏感的委派不做動態探索**：資安 agent 的位址直接寫在設定裡，Agent Card 從固定的網址取得
- **驗證卡片的簽章**：資安團隊用組織的金鑰簽署 Agent Card，事故助手驗證通過才使用
- **驗證對方的身分，不只是名稱**：OAuth token 的 audience 是資安 agent 自己的識別；TLS 憑證要對得上卡片宣告的網址
- **註冊表要審查**：名稱與技能描述由平台團隊審核，測試用的 agent 放在另一個註冊表
- **對方的回覆仍是不可信的輸入**：資安 agent 回傳的文字，和工具結果一樣進入事故助手的 context；它被入侵時，回傳的內容也可能夾帶指令（[Part 1-1](/post/agent/tool-use/) 的原則不變）

### 零件越來越多，故障也越來越多

到這裡，事故助手的身邊已經有專家 agent、DBA 的 MCP server、資安的 A2A agent，還有模型供應商的 API。月底的檢討裡，平台組列了一張清單：模型 API 回傳過載錯誤 14 次、MCP server 冷卻排除 6 次、A2A 任務失敗 3 次、工具逾時 40 多次。最嚴重的一次，是模型供應商在某天凌晨大範圍故障，事故助手在事故進行到一半時停止回應，時間線寫了一半，重新啟動後又把幾則訊息重複發了一次。

每一個零件都可能失敗，而 agent 的失敗不只是「拋出例外」：它可能卡住、可能重做、可能在不完整的資訊下給出看似合理的答案。這是 Part 5 的第一篇[例外處理與復原](/post/agent/exception-recovery/)要談的事。

## 何時用／何時別用

- **適合 A2A**：對方是另一個團隊的 agent，有自己的判斷與資料；工作需要時間；過程中可能需要補充資訊；需要跨框架或跨語言
- **不需要 A2A**：同一個應用程式裡的專家（[Part 4-1](/post/agent/multi-agent/)）；對方其實只是工具（用 [MCP](/post/agent/mcp/)）
- **長任務的基本要求**：立刻回傳、推播或輪詢取得進度、處理每一個狀態（特別是中斷狀態）、client 端防止重複委派
- **身分與信任**：敏感的委派用固定的位址、驗證卡片簽章與對方身分；對方的回覆是不可信的輸入
- **推播的安全**：送出端要防 SSRF（規格建議拒絕私有 IP、localhost，必要時用允許清單）；接收端要驗證憑證、確認任務 ID、冪等處理
- **重新評估的時機**：
  - 任務常常卡在 `INPUT_REQUIRED`：委派時給的資訊不夠，回頭改委派的內容
  - 雙方頻繁地來回補充：工作的切分可能不對，或兩邊其實應該共享更多 context

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- A2A Protocol Specification（Latest Released Version 1.0.0）：<https://a2a-protocol.org/latest/specification/>
  - 1.2 Guiding Principles（非同步優先、不透明的執行）、3.2.2 SendMessageConfiguration（`returnImmediately`、預設等待終止或中斷狀態）、3.3.1 Idempotency、3.4.1 Context Identifier Semantics
  - 4.1.3 TaskState、4.3.3 Push Notification Payload、4.4 Agent Discovery Objects、5.3 Method Mapping Reference、8.4 Agent Card Signing、13.2 Push Notification Security、14.2.1 A2A-Version Header
  - Appendix B. Relationship to MCP
- OWASP, ASI04: Agentic Supply Chain Vulnerabilities（OWASP Top 10 for Agentic Applications 2026）：<https://genai.owasp.org/agentic-applications-2026/asi04-agentic-supply-chain-vulnerabilities/>
- Spring AI Reference — Agents and Protocols、Community Integrations（Spring AI A2A）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/agents/index.adoc>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 15 章〈Inter-Agent Communication (A2A)〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
