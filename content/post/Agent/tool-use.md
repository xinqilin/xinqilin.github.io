---
title: "工具使用：模型怎麼呼叫你的程式，工具又該怎麼設計"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 1-1：從一次差了八小時的部署查詢，看模型如何只憑名稱、描述與參數格式呼叫工具，以及工具該怎麼以任務切分、防呆、精簡回傳並寫出能照著修正的錯誤訊息"
categories: ["Agent"]
tags: ["AI Agent", "Tool Calling", "LLM", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 1-1｜上一篇：[Agent 是什麼](/post/agent/what-is-an-agent/)｜下一篇：[Agent 迴圈與 ReAct](/post/agent/agent-loop/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 0 Agent 是什麼](/post/agent/what-is-an-agent/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

Part 0 提過，平台組的 agent 原型有一次把 UTC 時間當成台灣時間，往前找部署紀錄時整整差了八小時。這一篇從那一次說起。

那是原型做好的第三天。為了不在半夜吵醒任何人，平台組把 Part 0 開頭那次事故的資料留了下來，讓原型重新處理一次。正確答案大家都知道：3:03 部署了 v2.41，兩分鐘後錯誤率開始飆升。

```diagram
title: 差了八小時的部署查詢
actors: M 模型 | S 助手程式 | T 監控與部署系統
S -> M: 告警與工具清單
  重播那次事故：凌晨 3:12（台灣時間），checkout 的 5xx 升到 8%。助手程式把告警，連同四個工具的名稱、描述與參數格式，一起送給模型。
M --> S: 呼叫 queryMetrics
  模型回的不是答案，而是一個呼叫請求：它要查 checkout 最近三小時的錯誤率。
S -> T: 原樣轉給監控 API
T --> S: epoch 秒與數值
  監控 API 回了一大包 JSON，裡面的時間是 1792436700 這種 epoch 秒。
S -> M: 原封不動交回
  助手程式沒有做任何加工，直接把整包 JSON 當成工具結果交回去。
note M: 換算成 19:05，當成台灣時間 [danger]
  模型自己把 epoch 換算成 19:05。這是 UTC，換成台灣時間是 3:05；它卻當成台灣時間，認定錯誤從前一天晚上 19:05 就開始了。
M --> S: 呼叫 listDeploys
  它接著查 19:05 之前的部署，參數是 since = 2026-10-19T17:00:00，同樣沒有時區。
S -> T: 查部署紀錄
T --> S: 18:40 部署 v2.40
  部署系統把這個時間當成台灣時間，找到前一天晚上 18:40 上線的 v2.40。
M --> S: 建議回滾到 v2.39 [danger]
  結論寫得很有說服力：「18:40 部署 v2.40 之後錯誤率上升，建議回滾到 v2.39」。照做的話，沒有問題的 v2.40 會被一起退掉，而報告裡的時間線從頭到尾都是錯的。
```

事後逐步追查，模型的每一步單獨看都說得通。它拿到一串 epoch 秒，換算出來的 19:05 也沒有算錯；工具定義裡沒有一個字提到時區，它就照著「告警是台灣時間」的直覺往下走。真正出錯的，是平台組自己寫的工具：一個回傳只有程式才好讀的時間格式，一個接受不帶時區的時間參數，而且兩個都沒有說明。

這讓他們意識到一件事：**模型對一個工具的全部認識，只有它的名稱、描述和參數格式**。沒寫進去的假設，模型不會知道，也不會問。這一篇要回答兩個問題：模型到底是怎麼「使用」工具的？工具要長成什麼樣子，模型才不容易用錯？

## 最簡單的做法與它的極限

原型的工具是兩天內做出來的。做法很直覺：公司內部本來就有監控、部署、log 和 runbook 的 API，那就一個 API 包成一個工具，描述直接抄 API 文件的第一行：

| 工具 | 包的是 | 參數 |
|---|---|---|
| `queryMetrics` | 監控系統的查詢 API | 查詢語句、起訖時間、取樣間隔 |
| `listDeploys` | 部署系統的列表 API | 服務名稱、起始時間 |
| `searchLogs` | log 平台的搜尋 API | 查詢語句、起訖時間 |
| `getRunbook` | wiki 的頁面 API | 服務名稱 |

拿一個刻意安排的假事故做 demo 時，它表現得很好。但當他們把過去二十次真實事故逐一重播，時區只是第一個問題：

- **一次查詢吃掉一大塊 context**：模型查 checkout 最近三小時的錯誤率時，沒有要求彙總，監控 API 就照預設回傳每個 pod、每 15 秒一點的原始資料。12 個 pod 乘上 720 個點，一次回傳大約九萬個 token。模型要從八千多個數字裡找出「從什麼時候開始升」，有兩次把起點看錯了十幾分鐘
- **模型得先學會查詢語法**：`queryMetrics` 的第一個參數是監控系統自己的查詢語言。模型寫錯括號或標籤名稱時，API 只回一行 `parse error at char 37`，模型只能換個寫法再猜一次
- **log 原封不動**：`searchLogs` 一次回傳五百行，大部分是同一個例外重複出現，每一行都帶著四十幾行的 stack trace

這些 API 本身沒有錯，只是它們是寫給另外兩種讀者的。**程式**可以用迴圈掃過幾萬個數字、精確換算 epoch，不在乎資料有多長；**人**會看圖表、會去讀 API 文件，不確定時會問同事。模型兩者都不是：它讀進來的每一個字都佔 context，而它對工具的了解，只有你寫在定義裡的那幾行。

要把工具改好，得先看清楚一次工具呼叫裡到底發生了什麼。

## 核心機制：一次工具呼叫的來回

下面用 Anthropic 的 Messages API 當例子。其他供應商的欄位名稱不同，但來回的步驟是一樣的。

**第一步，送出工具定義。** 你的程式在請求裡附上工具清單，每個工具有名稱、描述，以及用 JSON Schema 寫的參數格式。這是原型 `listDeploys` 的完整定義，也是模型對它僅有的認識：

```json
{
  "name": "listDeploys",
  "description": "列出服務的部署紀錄",
  "input_schema": {
    "type": "object",
    "properties": {
      "service": { "type": "string", "description": "服務名稱" },
      "since": { "type": "string", "description": "起始時間" }
    },
    "required": ["service", "since"]
  }
}
```

「起始時間」四個字，沒說格式，也沒說時區。

**第二步，模型回傳呼叫請求。** 模型決定要用工具時，回應的 `stop_reason` 是 `tool_use`，內容裡有一個或多個 `tool_use` 區塊，寫著要呼叫哪個工具、帶什麼參數：

```json
{
  "stop_reason": "tool_use",
  "content": [
    {
      "type": "tool_use",
      "id": "toolu_01",
      "name": "listDeploys",
      "input": { "service": "checkout", "since": "2026-10-19T17:00:00" }
    }
  ]
}
```

**第三步，你的程式執行。** 程式依名稱找到對應的函式，用這些參數執行。

**第四步，交回結果。** 結果包成 `tool_result`，用 `tool_use_id` 對應到剛才的請求，連同前面整段對話一起送回去。執行失敗時加上 `is_error: true`，讓模型知道這次沒有成功：

```json
{
  "role": "user",
  "content": [
    {
      "type": "tool_result",
      "tool_use_id": "toolu_01",
      "content": "[{\"version\":\"v2.40\",\"deployedAt\":\"2026-10-19T18:40:00\"}]"
    }
  ]
}
```

模型讀完結果，再決定要繼續呼叫工具，還是給出最後的回答。

從這個來回可以讀出幾件事，後面所有的設計都建立在這上面：

- **模型從不執行程式**：它只產生一段「想呼叫什麼、帶什麼參數」的結構化資料，執行的永遠是你的程式。所以參數驗證、權限檢查、上限都該寫在工具裡。Part 0 說「真正擋住變更的是工具與權限」，原因就在這裡
- **定義就是全部的說明書**：名稱、描述、參數格式以外的事，模型一概不知。描述是寫給模型讀的 prompt，不是給同事看的註解
- **結果會一直留在對話裡**：API 不保存狀態，每一輪都要把整段對話重送一次。那份九萬 token 的錯誤率不是只出現一次，之後每一輪都在；就算 prompt caching 讓重送變便宜，它仍然佔著 context
- **工具定義也佔 context**：工具清單隨每次請求送出。工具越多，佔得越多，模型要挑的選項也越多
- **一次可以要求多個呼叫**：模型可以在同一個回應裡要求好幾個工具，結果要放在同一則訊息裡一起交回，Part 2 平行化會再用到
- **Schema 只管得了格式**：Anthropic 的 API 可以在工具定義加上 `strict: true`，保證參數一定符合 schema。但 schema 只能說「這裡要一個帶時區的時間」，說不了「這個時間是不是換算錯了」或「這個服務存不存在」。語意上的檢查，還是要在工具裡做

## 變體與取捨：工具要切多細

看懂這個來回之後，平台組開始重新設計工具。第一個爭論是粒度：

| 切法 | 例子 | 換到 | 付出 |
|---|---|---|---|
| 一對一包 API | `queryMetrics(查詢語句, 起, 訖, 間隔)` | 開發最快，什麼都查得到 | 模型要懂查詢語法；結果又大又生；一個判斷要走好幾步 |
| 以任務為單位 | `errorRateSeries(服務, 分鐘)`，回傳基準值、峰值與開始上升的時間 | 一次拿到判斷需要的東西，很難用錯 | 彈性小，新的問題要寫新的工具 |
| 通用執行 | `runSql(sql)`、執行 shell | 什麼都做得到 | 權限面積最大，Part 0 第二週那次全表掃描就是這樣來的 |

Anthropic 在〈Writing effective tools for agents〉裡說得很直接：工具不是越多越好，常見的錯誤就是把既有的 API 端點直接包成工具。他們建議讓工具對應「一個人拿到同樣的資源時，會怎麼拆解這件事」，例如不要做讀出整份 log 的 `read_logs`，改做只回傳相關幾行的 `search_logs`。

平台組回頭問自己：值班工程師打開 dashboard 時，想知道的是什麼？不是八千多個數字，而是「平常多少、現在多少、從什麼時候開始」。這三件事就成了新工具 `errorRateSeries` 的回傳內容。

粒度之外，還有幾個取捨要做：

- **讓參數難以用錯**：時區問題有兩種修法。一是要求參數帶時區，並在工具裡驗證；二是乾脆把參數改成「往回查幾分鐘」，時區問題就不存在了，代價是查不了過去某一段特定時間。Anthropic 在〈Building effective agents〉提到類似的經驗：模型在切換目錄之後常把相對路徑用錯，他們把工具改成一律要求絕對路徑，之後模型就用得毫無差錯。他們把這種做法稱為 poka-yoke，也就是防呆。平台組兩種都用：錯誤率一律看「最近幾分鐘」；部署紀錄需要指定時間點，就要求帶時區
- **回傳要多詳細**：Anthropic 建議讓工具接受一個參數，選擇精簡或詳細的回應；在他們的例子裡，精簡版只用了約三分之一的 token。代價是精簡版會拿掉一些 ID，模型如果需要這些 ID 做下一次呼叫，就得再查一次詳細版。平台組的 log 工具預設只給每種例外的第一行，需要時才附完整 stack trace 與 traceId
- **回傳的格式**：JSON、Markdown 還是 XML？Anthropic 的看法是沒有通用解，效果會隨任務和模型而不同，要用自己的評估來決定（Part 5 [評估與可觀測性](/post/agent/evaluation-observability/)）。比格式更要緊的是內容：時間帶時區、數字帶單位、ID 換成看得懂的名稱。Anthropic 也觀察到，把沒有意義的 UUID 換成有語意的名稱，能明顯減少模型在檢索任務中的幻覺
- **工具的數量**：每多一個工具，就多一份每次都要送出的定義，也多一個讓模型選錯的機會。工具多了以後，可以用共同的前綴把它們分組，例如 `metrics_`、`deploy_`；Anthropic 提到，命名用前綴還是後綴，對他們的評估結果有不小的影響，要用自己的評估決定（Part 4 [MCP](/post/agent/mcp/) 會遇到上百個工具的情況）

## Java 落地：重新設計後的工具

Spring AI 把整個來回藏在 `call()` 裡，先對照一下它替你做了哪些事：

- **產生工具定義**：`@Tool` 方法的名稱預設就是工具名稱，`description` 成為描述，方法參數產生 JSON Schema。每個參數預設都是必填，要用 `@ToolParam(required = false)` 才是選填。Spring AI 文件特別提醒：參數標成必填、模型卻沒辦法知道它的值時，模型會自己編一個
- **轉換結果**：回傳值由 `DefaultToolCallResultConverter` 用 Jackson 轉成 JSON 字串交給模型，所以可以直接回傳 record
- **傳遞程式端的資料**：工具方法可以多帶一個 `ToolContext` 參數。裡面的資料由程式放進去、只給工具使用，**不會送給模型**
- **處理例外**：工具拋出 `RuntimeException` 時，預設把例外訊息當成工具結果交回模型，讓它有機會修正；checked exception 則會直接往外拋
- **跑迴圈**：`ToolCallingAdvisor` 負責「呼叫模型、執行工具、交回結果」的循環，下一篇會自己把它寫一次

下面是上線一個月後的版本。原型的 `queryMetrics` 和 `searchLogs` 都拿掉了，換成以任務為單位的工具；有幾個看起來多餘的細節，是上線後踩坑才加的，後面會一一講到：

```java
@Component
class IncidentTools {

    private static final ZoneId TAIPEI = ZoneId.of("Asia/Taipei");
    private static final int MAX_ERROR_GROUPS = 10;

    private final MetricsClient metrics;
    private final DeployHistory deploys;
    private final ErrorLogSearch logs;
    private final ServiceCatalog catalog;

    IncidentTools(MetricsClient metrics, DeployHistory deploys, ErrorLogSearch logs, ServiceCatalog catalog) {
        this.metrics = metrics;
        this.deploys = deploys;
        this.logs = logs;
        this.catalog = catalog;
    }

    @Tool(description = """
            查詢服務最近幾分鐘的 5xx 比例：每分鐘一點，加上基準值、峰值與開始上升的時間。
            用來判斷錯誤從什麼時候開始，以及是突然飆升還是慢慢爬升。時間都是台灣時間（+08:00）。
            """)
    ErrorRateSeries errorRateSeries(
            @ToolParam(description = "服務名稱，用告警裡 service 欄位的值，例如 checkout") String service,
            @ToolParam(description = "往回查幾分鐘，1 到 180") int minutes,
            ToolContext toolContext) {
        requireKnown(service);
        Instant to = Instant.now();
        Instant from = to.minus(Duration.ofMinutes(Math.max(1, Math.min(minutes, 180))));
        List<MetricPoint> points = metrics.errorRatePerMinute(environment(toolContext), service, from, to);
        // 基準值、峰值與開始上升時間的計算省略；所有時間都用 format() 轉成 +08:00
        return ErrorRateSeries.of(service, format(from), format(to), points);
    }

    @Tool(description = """
            列出服務在指定時間之後的部署紀錄：版本、前一個版本與部署時間（台灣時間）。
            懷疑錯誤和上版有關時使用；起始時間通常取 errorRateSeries 的 risingSince 往前一小時。
            """)
    DeploySearch deploysSince(
            @ToolParam(description = "服務名稱，用告警裡 service 欄位的值，例如 checkout") String service,
            @ToolParam(description = "起始時間，ISO-8601 並帶時區，例如 2026-11-29T02:00:00+08:00") String since,
            ToolContext toolContext) {
        requireKnown(service);
        Instant from = parseWithOffset(since);
        List<Deploy> found = deploys.since(environment(toolContext), service, from).stream()
                .map(d -> new Deploy(d.version(), d.previousVersion(), format(d.deployedAt())))
                .toList();
        return new DeploySearch(format(from), found);
    }

    @Tool(description = """
            依例外類型彙整服務最近幾分鐘的錯誤 log，依次數排序，最多 10 種，每種附一筆範例。
            範例預設只有第一行；detailed 為 true 時附上完整 stack trace 與 traceId，但會多佔很多 context。
            """)
    ErrorLogSummary errorLogSummary(
            @ToolParam(description = "服務名稱，用告警裡 service 欄位的值，例如 checkout") String service,
            @ToolParam(description = "往回查幾分鐘，1 到 60") int minutes,
            @ToolParam(description = "是否附上完整 stack trace 與 traceId", required = false) Boolean detailed,
            ToolContext toolContext) {
        requireKnown(service);
        Instant from = Instant.now().minus(Duration.ofMinutes(Math.max(1, Math.min(minutes, 60))));
        List<ErrorGroup> groups = logs.groupByException(
                environment(toolContext), service, from, Boolean.TRUE.equals(detailed));
        int omitted = Math.max(0, groups.size() - MAX_ERROR_GROUPS);
        String note = omitted == 0 ? null
                : "另有 " + omitted + " 種較少見的例外沒有列出；先依上面的例外判斷，需要時縮短 minutes 再查";
        return new ErrorLogSummary(format(from), groups.stream().limit(MAX_ERROR_GROUPS).toList(), note);
    }

    // connectionPoolUsage、runbook 的寫法相同，省略

    private void requireKnown(String service) {
        if (!catalog.exists(service)) {
            throw new IllegalArgumentException(
                    "找不到服務 " + service + "。請用告警裡 service 欄位的值，例如 checkout");
        }
    }

    private static Instant parseWithOffset(String value) {
        try {
            return OffsetDateTime.parse(value).toInstant();
        } catch (DateTimeParseException e) {
            throw new IllegalArgumentException(
                    "since 要是帶時區的 ISO-8601 時間，例如 2026-11-29T02:00:00+08:00；收到的是 " + value);
        }
    }

    private static String environment(ToolContext toolContext) {
        return (String) toolContext.getContext().get("environment");
    }

    private static String format(Instant instant) {
        return instant.atZone(TAIPEI).toOffsetDateTime().truncatedTo(ChronoUnit.SECONDS).toString();
    }
}
```

回傳給模型的 record 只放判斷需要的欄位，時間一律是帶時區的字串：

```java
record ErrorRateSeries(String service, String from, String to,
                       double baselinePercent, double peakPercent,
                       String risingSince, List<Point> perMinute) {}

record Point(String at, double percent) {}

record DeploySearch(String searchedFrom, List<Deploy> deploys) {}

record Deploy(String version, String previousVersion, String deployedAt) {}

record ErrorLogSummary(String searchedFrom, List<ErrorGroup> groups, String note) {}
```

呼叫的地方多了一行 `toolContext`，環境由告警決定，不經過模型：

```java
String advice = chatClient.prompt()
        .system("""
                你是 on-call 助手。用工具查證據，找出最可能的原因並提出處置建議。
                你不能執行任何變更，只能提出建議。
                """)
        .user(alert.summary())
        .tools(incidentTools)
        .toolContext(Map.of("environment", alert.environment()))
        .call()
        .content();
```

對照原型，每一處修改都對應到一個問題：

- **給結論，不給原始資料**：`errorRateSeries` 最多 180 個點加上三個摘要欄位，原本九萬 token 的回傳，現在大約兩千個。模型不用再自己從八千多個數字裡找起點
- **時間不讓模型換算**：所有時間都由 `format()` 轉成 `+08:00` 的字串，而且是工具自己轉好的字串，不交給 Jackson 的日期設定決定
- **回報實際查了什麼**：`searchedFrom`、`from`、`to` 寫出工具實際查詢的區間。如果原型的 `listDeploys` 回報「查詢區間從 2026-10-19T17:00 開始」，模型就有機會發現這是前一天
- **截斷時說清楚**：`errorLogSummary` 最多列 10 種例外，超過就在 `note` 說明還有多少、可以怎麼縮小範圍，而不是默默砍掉
- **描述寫「什麼時候用」**：`deploysSince` 的描述寫了使用時機，也指名它和 `errorRateSeries` 的關係。〈Building effective agents〉建議，好的工具定義通常包含使用範例、邊界情況、輸入格式要求，以及和其他工具的界線
- **拿掉查詢語法**：模型不用再寫監控系統的查詢語言。代價是遇到沒有對應工具的指標，助手就查不到，只能回報「缺少這項資料」。平台組接受這個代價：與其讓它亂查，不如讓它說不知道

## 踩坑與 Gotchas

重新設計的工具跟著 Part 0 那個月一起上線。Part 0 講的是迴圈、權限與評估出的問題；上面程式裡那幾個看起來多餘的細節，則是工具這一層踩出來的。

### 錯誤訊息讓模型原地打轉

剛上線時，`deploysSince` 直接呼叫 `OffsetDateTime.parse(since)`。某天凌晨，模型傳來的是 `2026-11-03 02:00`：中間用空白，也沒有時區。`parse` 拋出 `DateTimeParseException`，Spring AI 照預設把例外訊息交回模型：

```text
Text '2026-11-03 02:00' could not be parsed at index 10
```

模型看不出問題在哪。它改傳 `2026/11/03 02:00`，又改傳 epoch 秒，三次都失敗，最後寫下「無法取得部署紀錄」，在缺少部署資料的情況下下了結論。

修法就是程式裡的 `parseWithOffset`：把例外換成一句模型可以照著修的話，附上正確的範例。改完之後，模型傳錯格式時，下一次呼叫幾乎都會改對。Anthropic 的建議也是如此：錯誤回應要清楚說出具體、可以照做的修正方式，而不是丟出看不懂的錯誤碼或 traceback。`requireKnown` 是同樣的想法：與其只回「not found」，不如告訴模型正確的值要從哪裡拿。

### 查錯了環境

剛上線時，每個工具都還有一個 `environment` 參數，描述寫著「環境名稱，prod 或 staging」。某天晚上正式環境的告警響起，log 裡剛好有一行 `fallback to staging config`。模型把 `environment` 填成 `staging`，查到的錯誤率一切正常，於是寫下「錯誤率正常，可能是告警誤報」。值班的人差一點就回去睡了。

回頭看，這正是 Spring AI 文件提醒的情況：參數是必填，模型卻沒有可靠的方式知道它的值，就只能自己找一個填上。而要查哪個環境，在告警送進來的那一刻就決定了，根本不需要模型判斷。修法是把 `environment` 從參數裡拿掉，改由程式放進 `ToolContext`。

規則是：**參數只放需要模型判斷的東西**。環境、租戶、使用者身分這些程式本來就知道的值，不要交給模型填。這同時也是資安上的保護：模型填不到的參數，就不會被一段注入的文字操弄。

### 加到第十四個工具

上線一個月，其他團隊陸續貢獻工具：SRE 組的 `serviceHealth`、CDN 流量、feature flag 狀態、Kubernetes pod 狀態……工具清單從原本的五個長到十四個。

問題出在 `serviceHealth`。它依 SRE 組自己的門檻回傳 healthy、degraded 或 down。有一次 5xx 升到 3%，還沒到 SRE 組定義的 degraded，模型先呼叫了 `serviceHealth`，看到 healthy，就沒有再去看錯誤率的細節。兩個工具做的是相近的事，給的結論卻不一樣，模型只能挑一個相信。

Anthropic 的文章也提到，太多或功能重疊的工具，會讓 agent 偏離有效率的做法。平台組的處理是：

- **重疊的只留一個**：`serviceHealth` 從助手的工具清單拿掉，SRE 組在 dashboard 上照常使用
- **描述裡寫清楚分工**：每個工具都寫「什麼時候用」，相近的工具在描述裡互相指名
- **定期看呼叫紀錄**：從來沒被呼叫的工具拿掉，常被選錯的改寫描述

### 資安相關：錯誤訊息帶出了內部資訊

某次讀取副本故障，`connectionPoolUsage` 底層的 HTTP client 拋出例外，訊息裡夾帶了監控 API 的錯誤回應：內部主機名稱、查詢語句，還有一段 stack trace。預設的例外處理把整段交給模型，模型又把主機名稱寫進摘要，貼到了有外包廠商成員的值班頻道。

沒有密碼外洩，但內部架構跟著出去了。而且在出現在摘要之前，這段訊息就已經先送到了模型供應商。

修法是換掉預設的 `ToolExecutionExceptionProcessor`，只讓自己寫給模型看的訊息通過：

```java
@Bean
ToolExecutionExceptionProcessor toolExecutionExceptionProcessor() {
    return exception -> {
        Throwable cause = exception.getCause();
        if (cause instanceof Error error) {
            throw error;
        }
        if (cause instanceof IllegalArgumentException invalid) {
            return invalid.getMessage(); // requireKnown、parseWithOffset 寫給模型的訊息
        }
        log.warn("tool execution failed", exception);
        return "這個工具暫時無法使用。請改用其他工具，或在結論中註明缺少這項資料。";
    };
}
```

這次之後，平台組對工具的輸入與輸出都改用同一個態度：

- **例外訊息會原封不動送給模型**：等於送到模型供應商，也可能出現在輸出裡。只回傳你寫給模型看的訊息，其他細節留在自己的 log。OWASP 把這類風險列為 LLM02:2025 Sensitive Information Disclosure
- **模型給的參數是不可信的輸入**：模型的輸出可能被注入的內容影響，Part 0 那行 log 就是例子。參數要像使用者輸入一樣驗證：服務名稱比對白名單、數值設上下限，絕對不要拼進 SQL 或查詢語法。OWASP LLM05:2025 Improper Output Handling 建議把模型當成一般使用者看待、採取零信任，資料庫操作一律用參數化查詢。原型的 `queryMetrics` 讓模型自己寫查詢語法，拿掉它也順便收掉了這個風險
- **寫入類的工具先不給**：助手到現在仍然沒有任何會改變正式環境的工具。真的需要時要人核准，Part 5 [Human-in-the-loop](/post/agent/human-in-the-loop/) 再談

## 何時用／何時別用

一個月下來，平台組把工具設計整理成幾條規則：

- **先問要不要做成工具**：每次都要查的資料（例如告警一進來一定要看錯誤率），由程式先查好放進 prompt 就好；只有「查不查、查什麼」取決於中間結果時，才做成工具
- **以任務為單位**：一個工具對應值班工程師的一個動作，不要把 API 一對一包進來
- **參數只放需要模型判斷的**：環境、租戶、身分走 `ToolContext`；容易填錯的參數，改設計讓它填不錯，例如改成相對時間或列舉值
- **回傳給結論，不給原始資料**：摘要優先，時間帶時區、數字帶單位，並回報實際查詢的範圍；截斷時說明還有多少、怎麼縮小
- **錯誤訊息寫給模型看**：說清楚哪裡錯、正確的長什麼樣子；內部細節留在自己的 log
- **重新評估的時機**：
  - 模型總是連續呼叫好幾個工具才湊出一個答案：考慮合併成一個
  - 某個工具從來沒被呼叫，或常被用錯：改寫描述，或拿掉
  - 工具清單長到十幾個、開始互相重疊：整理、分組，或考慮拆成多個 agent（Part 4 [多代理協作](/post/agent/multi-agent/)）

工具做好了，但 `call()` 裡那個迴圈怎麼跑、什麼時候停，對平台組來說還是黑盒子。Part 0 第一週那個查了二十幾次還停不下來的迴圈，下一篇 [Agent 迴圈與 ReAct](/post/agent/agent-loop/) 會自己動手寫一次。

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Anthropic, "Writing effective tools for agents — with agents", 2025-09-11：<https://www.anthropic.com/engineering/writing-tools-for-agents>（不要一對一包 API、工具重疊、命名空間、精簡與詳細回應、截斷與錯誤訊息、描述的寫法）
- Anthropic, "Building effective agents", 2024-12-19：<https://www.anthropic.com/engineering/building-effective-agents>（附錄二 Prompt engineering your tools：工具定義的內容、poka-yoke 與絕對路徑的例子）
- Claude API Docs — Tool use：<https://platform.claude.com/docs/en/agents-and-tools/tool-use/overview>（`tool_use`、`tool_result`、`is_error`、平行呼叫、`strict: true`）
- Spring AI Reference — Tool Calling：<https://docs.spring.io/spring-ai/reference/api/tools.html>（`@Tool`、`@ToolParam`、JSON Schema 與必填參數、`ToolContext`、結果轉換、例外處理）
- OWASP, LLM02:2025 Sensitive Information Disclosure：<https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/>
- OWASP, LLM05:2025 Improper Output Handling：<https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 5 章〈Tool Use〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
