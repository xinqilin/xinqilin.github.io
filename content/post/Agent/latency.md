---
title: "延遲：先拆開一次等待花在哪裡，再決定要縮短哪一段"
date: 2026-12-12
draft: false
author: Bill.Lin
description: "Agent 系列 Part 5-6：從一次助手到第 95 秒才說出第一句話的事故出發，拆開 prefill、decode 與 agent 迴圈的輪數，說明串流、平行預查、結論先寫、effort、快取與 fast mode 各自縮短哪一段時間"
categories: ["Agent"]
tags: ["AI Agent", "Latency", "Prompt Caching", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 5-6｜上一篇：[成本與資源](/post/agent/cost-resources/)｜下一篇：[拆解 coding agent](/post/agent/coding-agent/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-2 Agent 迴圈與 ReAct](/post/agent/agent-loop/)、[Part 3-3 推理技術](/post/agent/reasoning/)、[Part 5-5 成本與資源](/post/agent/cost-resources/)；程式沿用 [Part 1-1 工具使用](/post/agent/tool-use/)與 Part 5-5 的類別。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/cost-resources/)的最後，帳單回到了三個月前的水準。兩週後的事故檢討會上，值班工程師提出另一個問題：助手變便宜了，但它太慢了。他把那天凌晨的事故頻道截圖貼出來：

```diagram
title: 第一句話，在第 95 秒才出現
actors: E 值班工程師 | C 協調者 | M 模型 API | T 工具
note E: 02:40 告警響了
  手機跳出 SEV2 告警：支付服務的錯誤率升到 6%。值班工程師打開事故頻道，等著看助手的第一句話。
C -> T: 先查三種證據
  協調者照上一篇的做法，在呼叫模型之前先查錯誤 log、部署紀錄與錯誤率。三個查詢一個接一個跑，花了 21 秒。
pause E: 頻道一片空白
  這段時間頻道裡什麼都沒有。值班工程師不知道助手是在查資料，還是已經掛了。
C -> M: 第 1 輪：該查什麼
  告警裡有「是否回滾？」，協調者依 Part 3-3 的規則把整次調查都設成高 effort。第一輪光是思考就花了 9 秒。
M --> C: 查 GC 與連線池
  模型在同一輪要求兩個工具，協調者一個接一個執行。
note C: 第 2 到 5 輪：想、查、再想
  每一輪都要等模型想完才開始查，工具也一個接一個執行。四輪的思考加上所有工具，又是 34 秒。
C -> M: 第 6 輪：寫結論
  證據夠了，協調者請模型寫結論。報告有 1,400 個 token，最可能的原因寫在最後一段。
M --> C: 寫了 25 秒
  報告要整份寫完，協調者才會把它貼到頻道。
C --> E: 第 95 秒一次貼出 [danger]
  這時值班工程師已經自己查到 02:31 的那次部署，正在回滾。助手的結論是對的，只是晚到了。
```

結論是對的，問題出在時間：

- **看不到進度**：95 秒裡頻道一片空白
- **最重要的一句話放在最後**：最可能的原因寫在報告最後一段，要等整份寫完才看得到
- **沒有人知道時間花在哪**：trace 記了每次呼叫的總時間，但沒有拆開模型在想、在寫、還是在等工具

這一篇談延遲：一次等待由哪幾段組成，哪些能真的縮短，哪些只是讓人不必乾等，哪些要用錢或品質去換。

## 最簡單的做法與它的極限

會議上第一個提議是全部換成最快的模型。Claude 的模型總覽裡，Haiku 5.5 的相對延遲是「最快」，Opus 5.5 是「中等」。但文件同時提醒，實際的延遲取決於 prompt 長度、輸出長度與思考的 effort。換成小模型，[Part 3-3](/post/agent/reasoning/) 那次沒算連線數的擴容建議可能會再出現；而且小模型如果要多跑幾輪才查得完，整次調查不一定比較快。

第二個提議是付錢：Opus 5.5 有 fast mode。但沒有人知道那 95 秒裡，有多少是 fast mode 能加速的部分。

和上一篇談成本一樣，平台組先量，再決定要動哪一段。

## 核心機制

### 一次模型呼叫的兩段：prefill 與 decode

LLM 回應一個請求分成兩個階段。**prefill** 一次處理整段輸入，產生第一個輸出 token；這一段可以平行計算，所以和輸入長度有關，卻不必一個字一個字慢慢來。**decode** 接著一次產生一個 token，每個 token 都要等前一個產生之後才能算。Sarathi-Serve 的論文這樣描述兩者的差別：prefill 延遲高、但能把 GPU 的算力吃滿；decode 每一步延遲低，但每個請求一次只處理一個 token，算力用不滿。

對應的兩個指標，DistServe 的論文用得很清楚：**TTFT**（time to first token，第一個 token 出來要多久）對應 prefill，**TPOT**（time per output token，之後每個 token 要多久）對應 decode。

後端工程師可以把它想成一次會串流結果的資料庫查詢：第一列回來之前，要先解析、規劃、掃描（prefill，和要讀的資料量有關）；之後一列一列傳回來（decode，和要傳的列數有關）。所以一次呼叫的時間大致是：

> 排隊 + prefill（沒有被快取的輸入）+ 輸出的 token 數 × 每個 token 的時間

decode 能一個一個算得下去，是因為前面每個 token 算過的 key 與 value 會留在 **KV cache** 裡重複使用，不必每產生一個 token 就把整段歷史重算一次。vLLM 的論文指出，每個請求的 KV cache 很大，而且會隨長度動態變化，記憶體管理得不好，能同時批次處理的請求數就會受限。這是模型服務端的事，用 API 的人碰不到；但它解釋了為什麼長 context 不只是慢，也是服務端昂貴的資源。

用 API 的人能碰到的，是跨請求的那一半：[上一篇](/post/agent/cost-resources/)為了省錢開的 prompt caching。Claude 文件沒有說明它的內部實作，只說明效果：快取讓重複的前綴不必再處理，對長文件通常能改善 TTFT；5 分鐘與 1 小時兩種快取對延遲的效果相同。

思考也算在 decode 裡。adaptive thinking 產生的 thinking token 是輸出 token，在文字之前產生。Claude 5 之後的模型，`display` 預設是 `omitted`：伺服器不串流思考的內容，只送簽章，所以文字會比 `summarized` 更早開始串流。但文件也寫得很清楚，思考的 token 照樣計費，**省下的是延遲，不是成本**；而且思考本身還是要做完，文字才會出來。

所以「第一個 token」和「第一段看得到的文字」是兩個時間。中間差的，就是模型思考的時間。

### 一次調查：乘上輪數

agent 迴圈把上面那一式重複好幾次，中間再夾著工具：

> 一次調查 ≈ 呼叫模型前的準備 + 每一輪的（排隊 + prefill + 輸出 token 數 × 每個 token 的時間）+ 每一輪之後的工具

思考的 token 算在每一輪的輸出裡。輪數越多，排隊與 prefill 付的次數就越多；輸出越長，decode 那一項就越大。

平台組在每一輪的開始、第一個 token、第一段文字、結束各記一個時間點，拆開開頭那 95 秒（故事中的數字）：

| 段落 | 時間 | 觀察 |
|---|---|---|
| 呼叫模型前的三種證據 | 21 秒 | 三個查詢依序執行，最慢的一個 9 秒 |
| 6 輪的思考與等第一個 token | 31 秒 | 整次調查都用高 effort，查證據的輪次也想很久 |
| 輪與輪之間的工具 | 18 秒 | 模型一次要兩個工具，迴圈一個接一個執行 |
| 寫結論 | 25 秒 | 1,400 個 token，最可能的原因在最後一段 |

prefill 本身不是主角：協調者的前綴有快取，每輪等第一個 token 大約 1 秒。真正的大塊是**依序執行的工具**（39 秒）、**思考**（約 25 秒）與**寫報告**（25 秒）。

### 先講清楚：要縮短的是哪一個時間

同樣是「快」，值班工程師在意的其實有三個時間：

| 時間 | 值班工程師的感受 | 目標（故事中的數字） |
|---|---|---|
| 第一個反應 | 助手有沒有在做事 | 3 秒內 |
| 第一句結論 | 最可能的原因與建議，可以開始行動 | p90 在 45 秒內 |
| 完整報告 | 證據與排除的可能，給事後檢討 | 不設目標，只看有沒有變慢 |

第一個時間只要讓等待**看得見**；第二個時間才需要**真的縮短**；第三個時間只要不變慢就好。把目標拆開，才知道每個槓桿該用在哪裡。

### 第一個槓桿：讓等待看得見

Claude 的延遲文件裡，串流是三個建議做法之一，它的效果被定位在**感覺上**的反應速度。這個用詞很準確：模型產生每個 token 的速度沒變，總時間也沒變，改變的是值班工程師什麼時候開始讀。

工具執行的時間，模型沒有在寫任何字，串流幫不上忙。但迴圈自己知道正在執行哪個工具，程式可以直接在頻道裡更新一行狀態：「正在查：部署紀錄」。這不需要呼叫模型，第一個反應因此從 95 秒變成不到 1 秒。

### 第二個槓桿：少等工具，少跑一輪

[Part 2-3](/post/agent/parallelization/) 讓資料庫流程的四個查詢同時出發，延遲從加總變成最慢的那一項。上一篇加上的三種證據預查，卻是一個接一個跑的。改成同時執行之後，21 秒變成最慢的那一項 9 秒。

模型在同一輪要求兩個工具時也一樣：Claude 可以在一次回應裡要求好幾個工具（[Part 1-1](/post/agent/tool-use/)），但要不要同時執行，由迴圈的程式決定。平台組的迴圈原本用 for 迴圈依序執行，現在唯讀的工具同時執行；會改變狀態的工具維持依序，而且本來就要等人核准（[Part 5-2](/post/agent/human-in-the-loop/)）。

每少一輪，就少一次「等第一個 token」和一段思考。預查放進第一輪的輸入，本來就是為了讓模型不必花一輪去要這些資料。

### 第三個槓桿：少寫一點，先寫重要的

回到 decode 那一項：寫結論的 25 秒，幾乎就是 1,400 個 token 乘上每個 token 的時間，報告短一半，這段時間大約也少一半。Claude 文件的建議也是減少輸出：直接要求精簡；要限制長度時，用段落數或句數比用字數準，原因是模型計算的單位是 token。

平台組改了兩件事：

- **結論先寫**：最後一輪的 prompt 規定第一行就是「最可能的原因與建議處置」，一句話；接著才是證據與排除的可能。總長度沒有變多少，但第一句結論在串流的前幾秒就出現了
- **思考只用在需要的那一輪**：Part 3-3 的規則是「涉及取捨的問題用高 effort」，原本套用在整次調查上。現在查證據的輪次用低 effort，只有寫建議的那一輪用高 effort。Claude 的 thinking 文件也把調低 effort 列為降低延遲的第一步：effort 影響的是整個回應的長度，思考只是其中一部分

第二件事有代價。Claude 的快取文件說明，改變 `effort` 可能讓訊息部分的快取失效，有些模型連工具與 system 的快取也會失效。所以 effort 不要每一輪來回切換：平台組只在最後一輪改一次，代價是那一輪的前綴要重新處理一次。

### 第四個槓桿：快取的另一半好處

上一篇為了省錢開的快取，對延遲也有幫助，而且前綴越長越明顯。延遲上要額外注意的是**快取過期**：快取預設存活 5 分鐘，兩次提問的間隔超過 5 分鐘，下一次就要從頭處理整段前綴。Claude 文件建議，在延遲重要、後續請求可能超過 5 分鐘才送出時，使用 1 小時的快取（寫入的價格是一般輸入的 2 倍）；文件也提供「預熱」：在使用者真正提問之前，先送一個 `max_tokens: 0` 的請求把前綴寫進快取，降低第一次互動的 TTFT。

### 付錢買速度：fast mode

Claude Opus 5.5 有 fast mode：同一個模型換成較快的執行方式，能力不變，每秒輸出的 token 最多快 2.5 倍。2026-12-12 查證的文件內容：

- **加速的是輸出**：好處集中在每秒輸出的 token 數，**不是 TTFT**；搭配串流最明顯
- **價格**：Opus 5.5 是每百萬 token 輸入 $8、輸出 $40，一般速度的兩倍；快取的價格倍數疊加在上面
- **獨立的速率限制**：超過時回傳 `429`；如果選擇退回一般速度，兩種速度**不共用快取**，退回的那次會是快取未命中
- **不能搭配**：Batch API 與 Priority Tier

套回開頭的拆解，fast mode 只能加速 25 秒的寫報告與約 25 秒的思考，碰不到 39 秒的工具。寫這篇時，Spring AI 文件列出的 Anthropic 選項裡也沒有 `speed`。平台組把它留到前面四個槓桿做完之後再評估。

## 變體與取捨

| 槓桿 | 縮短哪一段 | 代價 |
|---|---|---|
| 串流與程式發的狀態 | 感覺上的等待；總時間不變 | 草稿在檢查之前就被看到（踩坑會遇到） |
| 平行預查、同時執行唯讀工具 | 工具的時間取最慢的一項 | 同一時刻對下游的壓力變大；只限唯讀 |
| 結論先寫、精簡輸出 | 第一句結論、寫報告的時間 | 寫短了可能漏掉判斷需要的證據；第一行可能和結論不一致（踩坑會遇到） |
| 依輪次調 effort | 思考的時間 | 能力換時間；改 effort 可能讓快取失效 |
| 1 小時快取、預熱 | 間隔久之後的 TTFT | 寫入貴一倍；預熱也要付寫入費 |
| 換成較小的模型 | 每輪的 TTFT 與輸出速度 | 品質風險；輪數變多可能更慢 |
| fast mode | 輸出速度，不含 TTFT | 價格兩倍；獨立的速率限制；退回時快取未命中 |
| Message threads（beta） | 長對話每輪的 TTFT：只送新的訊息 | beta；不適用零資料保留（ZDR）；對話只能往後加，要改寫先前的訊息就得開新的 thread |

原則和上一篇一樣：先做不影響品質的（串流、平行、快取），再做有取捨的（輸出格式、effort、換模型、fast mode），有取捨的每一項都要先跑 [Part 5-4](/post/agent/evaluation-observability/) 的評估，確認結論的品質沒有變差。

## Java 落地

### 量三個時間

Spring AI 的 `gen_ai.client.operation` 觀測量的是 `call` 或 `stream` 方法完成所花的時間，也就是一次呼叫的總時間；沒有第一個 token 或第一段文字的指標。值班工程師感受到的時間又是從告警進來開始算，所以平台組自己記：

```java
@Component
class LatencyMeter {

    private final Timer firstReaction;
    private final Timer firstConclusion;
    private final Timer fullReport;

    LatencyMeter(MeterRegistry registry) {
        this.firstReaction = timer(registry, "incident.assistant.first_reaction");
        this.firstConclusion = timer(registry, "incident.assistant.first_conclusion");
        this.fullReport = timer(registry, "incident.assistant.full_report");
    }

    void reacted(Incident incident) { record(firstReaction, incident); }

    void concluded(Incident incident) { record(firstConclusion, incident); }

    void reported(Incident incident) { record(fullReport, incident); }

    private static void record(Timer timer, Incident incident) {
        timer.record(Duration.between(incident.alertReceivedAt(), Instant.now()));   // 從告警進來開始算
    }

    private static Timer timer(MeterRegistry registry, String name) {
        return Timer.builder(name)
                .publishPercentileHistogram()                    // 看 p90，不是平均
                .maximumExpectedValue(Duration.ofMinutes(5))     // 預設只到 1 分鐘（踩坑會遇到）
                .register(registry);
    }
}
```

三個時間都以告警進來的時間為起點，不以單次呼叫為起點，因為值班工程師從手機響起就開始等了。`reacted()` 在狀態行第一次貼出時呼叫，另外兩個在下面串流結論的程式裡。

### 預查改成同時執行

```java
EvidenceSnapshot prefetch(Alert alert) throws InterruptedException {
    String service = alert.service();
    String since = alert.firedAt().minus(Duration.ofHours(6)).toString();
    try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
        Future<ErrorLogSummary> errors = executor.submit(() -> incidentTools.errorLogSummary(service, 30, false));
        Future<DeploySearch> deploys = executor.submit(() -> incidentTools.deploysSince(service, since));
        Future<ErrorRateSeries> errorRate = executor.submit(() -> incidentTools.errorRateSeries(service, 60));
        return new EvidenceSnapshot(orNull(errors), orNull(deploys), orNull(errorRate));
    }
}

private static <T> T orNull(Future<T> future) throws InterruptedException {
    try {
        return future.get();
    } catch (ExecutionException e) {
        return null;                      // 這一項失敗或逾時，另外兩項照用
    }
}
```

`IncidentTools` 是 Part 1-1 的工具類別，三個方法本來就各自有逾時；`EvidenceSnapshot` 是上一篇委派給專家時附上的那份證據，現在也放進協調者的第一輪。一項失敗不影響另外兩項；`render()` 多了一個判斷，把 `null` 的項目寫成「沒有資料：查詢失敗」。這是 Part 2-3 的規則：缺的資料不能默默少掉，也不能讓模型當成查了沒有問題。

### 結論先寫，一邊寫一邊貼

最後一輪不帶工具，只寫結論；system prompt 多了一段格式規定：

```text
第一行：最可能的原因與建議的處置，一句話，例如「最可能是 02:31 的部署，建議回滾」。
接著用三到五點列出支持的證據，最後列出已經排除的可能。
```

寫的過程串流到頻道。先貼一則「整理結論中」的訊息，之後最多每秒更新一次：

```java
private static final Duration FIRST_TEXT_TIMEOUT = Duration.ofSeconds(40);   // 包含思考的時間
private static final Duration BETWEEN_CHUNKS_TIMEOUT = Duration.ofSeconds(10);

String streamConclusion(Incident incident, Prompt prompt) {
    String messageId = channel.post(incident.id(), "整理結論中…");
    AtomicBoolean first = new AtomicBoolean(true);

    Flux<String> partials = chatModel.stream(prompt)
            .mapNotNull(response -> response.getResult() == null ? null : response.getResult().getOutput().getText())
            .filter(text -> !text.isEmpty())
            .timeout(Mono.delay(FIRST_TEXT_TIMEOUT),
                    chunk -> Mono.delay(BETWEEN_CHUNKS_TIMEOUT),
                    Flux.error(new ConclusionTimeoutException(incident.id())))
            .doOnNext(text -> {
                if (first.compareAndSet(true, false)) {
                    latency.concluded(incident);      // 結論的第一行正在出現
                }
            })
            .scan("", String::concat)
            .skip(1)
            .cache();

    String full = partials
            .sample(Duration.ofSeconds(1))                                  // 頻道的 API 有速率限制
            .publishOn(Schedulers.boundedElastic())                         // 頻道的 API 是阻塞呼叫
            .doOnNext(draft -> channel.editAsPlainText(messageId, outputGuard.redactByRules(draft) + " …"))
            .then(partials.last())
            .block();

    channel.edit(messageId, outputGuard.verify(full));                     // 規則加模型檢查，失敗時擋下
    latency.reported(incident);
    return full;
}
```

幾個細節：

- **`timeout` 是兩段的**：Reactor 的 `timeout` 量的是「第一個元素」與「每兩個元素之間」的間隔，每收到一個元素就重新計時，**不是**整個串流的期限。第一段文字之前包含模型思考的時間，所以給得比較寬；之後每段之間給 10 秒。整次調查的時間上限仍然由 [Part 1-2](/post/agent/agent-loop/) 的 `LoopBudget` 管
- **`sample` 加上 `then(partials.last())`**：`cache()` 讓串流只呼叫一次模型；草稿最多每秒更新一次，最後一次完整的內容在所有草稿更新之後才寫入，不會被晚到的草稿蓋掉；頻道 API 是阻塞呼叫，所以先 `publishOn(Schedulers.boundedElastic())`，不佔用 Reactor 的 parallel 執行緒
- **草稿和定稿走不同的檢查**：草稿每秒更新，只跑不需要模型的規則比對，並且用純文字顯示；完整的內容才跑 [Part 5-1](/post/agent/exception-recovery/) 那道會呼叫模型的輸出護欄（原因在踩坑）
- **逾時時降級**：`ConclusionTimeoutException` 由外層接住，照 [Part 5-1](/post/agent/exception-recovery/) 的做法把已經查到的證據先貼出來，而不是沉默

### 長事故用一小時的快取

SEV1 與 SEV2 的事故，協調者的快取改用一小時：Spring AI 的 `AnthropicCacheOptions` 可以用 `messageTypeTtl` 依訊息類型設定 `AnthropicCacheTtl.ONE_HOUR`。文件也提醒，工具定義的快取 TTL 取的是 `MessageType.SYSTEM` 的設定。SEV3 維持 5 分鐘：這類事故很少有人隔了幾分鐘以上才回來追問，多付的寫入費換不到什麼。

## 踩坑與 Gotchas

### 開頭那次：95 秒

改動分三次上線，每次都跑 Part 5-4 的評估，用過去的事故重播：

- **狀態訊息與串流**：評估分數不變；第一個反應從 95 秒變成不到 1 秒
- **平行預查、同時執行唯讀工具**：評估分數不變；工具的時間從 39 秒變成 22 秒
- **結論先寫、依輪次調 effort**：第一版掉了兩題。兩個「該建議擴容」的事故，第一句寫成了「建議回滾」，列證據時才改口。原因是第一版把所有輪次都調成低 effort，連寫建議的最後一輪也是，模型還沒想清楚就先寫下第一行。平台組把最後一輪改回高 effort，並把「第一行的建議必須和最後的建議一致」加進評分，之後評估分數回到原本的水準

用開頭那次事故重播，第一句結論出現在第 38 秒，完整報告在第 52 秒（故事中的數字）。值班工程師的評語是：至少現在第一句話出現時，他還沒開始自己查。

### 平均 20 秒，p90 卻超過一分鐘

上線一週後，儀表板上「第一句結論」的平均是 20 秒，看起來很好。但值班工程師還是說偶爾很慢。

第一個問題在儀表板本身：p90 一直剛好停在 60 秒附近。Micrometer 的文件說明，timer 的百分位數直方圖預設只涵蓋 1 毫秒到 1 分鐘；超過一分鐘的值都落在最上面那一格，而 Prometheus 的 `histogram_quantile` 碰到落在最上面那一格的百分位數，只能回報它下面那條邊界，也就是 60 秒。`maximumExpectedValue` 拉到 5 分鐘之後，p90 變成 74 秒。

第二個問題是慢的那些事故有共同點：都是拖了半小時以上的長事故，而且慢的都是指揮官隔了一段時間才追問的那一題。原因有兩個：

- **對話越來越長**：長事故的對話累積到十幾萬 token，沒有快取的部分越長，等第一個 token 就越久
- **快取過期**：指揮官和其他團隊開會、隔了 5 分鐘以上才回來追問，快取已經過期，整段前綴都要重新處理

修正是上面那段「長事故用一小時的快取」，加上 [Part 1-3](/post/agent/context-memory/) 的清除舊工具結果：時間線已經整理成結構化筆記的工具輸出，就不必一直留在對話裡。兩項修正之後，第一句結論的 p90 降到 43 秒。教訓是延遲要看百分位數。這次讓平均變好的是平行與串流，讓 p90 變好的卻是快取的存活時間與對話長度，兩者是不同的原因，要分開查。

### 串流開了，第一句話還是要等

串流上線後，簡單的事故第一句話幾秒就出現；但涉及取捨的事故，「整理結論中」之後還是會安靜二、三十秒，才開始出字。第一版的 `FIRST_TEXT_TIMEOUT` 只有 15 秒，好幾次在模型還在思考時就判定逾時、重試，反而讓等待變成兩倍。

原因就在核心機制那一段：最後一輪用的是高 effort，模型要先想完才開始寫，而 `omitted` 只是不串流思考的內容，思考本身沒有變短。平台組做了兩件事：第一段文字的逾時依 effort 設定，高 effort 給 40 秒；思考的期間，狀態行顯示「正在比較回滾與擴容」，讓值班工程師知道它在做什麼。

### 資安相關：串流出去的那幾秒

紅隊演練時，平台組的資安同事在一個測試服務的錯誤 log 裡放了一段文字，誘導模型在結論裡附上一張「相關圖表」，圖片網址的參數帶著 log 裡出現過的服務帳號 token。

[Part 5-1](/post/agent/exception-recovery/) 加上的第二道護欄，會在回覆發到頻道之前檢查敏感資訊；完整的結論確實被它擋了下來。但串流的第一版把每一段草稿直接用一般格式貼出，草稿根本沒有經過這道檢查：連結出現在草稿裡的那一秒，頻道就去抓圖片、產生預覽，網址連同參數送了出去。5-1 的教訓在這裡又出現一次：內容一發出去就已經洩漏了，之後才擋，什麼也擋不住。

那道護欄要呼叫模型，每秒對草稿跑一次太慢也太貴，所以不能直接搬到草稿上。

這類問題在 OWASP Top 10 for LLM Applications 2025 裡歸在 LLM05 Improper Output Handling。換成這次的情境來說：頻道會解讀 Markdown、會去抓連結，它就是模型輸出的下游；把還沒檢查的文字交給它，等於讓 log 裡的一段文字替助手決定要送什麼出去。完整的風險情境與建議做法，見文末連結的原文。

平台組的修正：

- **草稿一律純文字**：串流中的草稿不解讀 Markdown、不展開連結（上面的 `editAsPlainText`）
- **草稿先過規則**：token、金鑰、email 這類有固定格式的內容，用 5-1 那組不需要模型的規則先遮掉（`redactByRules`）
- **檢查過才換成一般格式**：完整的文字通過規則與模型兩道檢查之後，才用一般格式顯示；檢查失敗時擋下，不放行
- **處置只走核准卡片**：草稿裡就算出現「請執行某個指令」，也只是文字；任何操作都要走 Part 5-2 由程式產生的核准卡片

串流讓人更早看到輸出，也讓輸出更早**離開**系統。檢查在最後才做，就只能擋住最後的版本。

### 回頭看這一年

到這裡，事故助手已經有了這個系列談過的所有模式：工具、迴圈、記憶、檢索、串接、路由、平行、反思、規劃、目標、推理、學習、多代理、MCP、A2A、復原、人工核准、護欄、評估、成本控制，以及這一篇的延遲。每一個都是因為某一次事故才加上去的。

平台組常被別的團隊問：如果從頭做一個 agent，哪些要先做？要回答這個問題，先看一個大家每天都在用、也已經被大量使用的 agent，看它怎麼把這些模式組合起來。下一篇，[拆解 coding agent](/post/agent/coding-agent/)。

## 何時用／何時別用

- **一定要做的**：
  - 分開量第一個反應、第一句結論、完整報告三個時間，從使用者開始等的那一刻算起
  - 看百分位數，並確認直方圖的上限涵蓋得到你的慢請求
  - 有人在看的回應就串流；工具執行時由程式顯示狀態
  - 沒有依賴的唯讀查詢同時執行
- **要先跑評估再做的**：
  - 改輸出格式（結論先寫、限制長度）
  - 降低 effort，或依輪次調整 effort
  - 換成較小的模型
- **要付錢的，最後才做**：
  - fast mode：只加速輸出，不加速 TTFT，先確認時間真的花在寫字上
  - 1 小時快取與預熱：只在間隔超過 5 分鐘、而且有人在等的時候
- **不需要做的**：沒有人在等的工作（例如事後的評審呼叫）不必追求快，反過來用上一篇的 Batch API，接受更久的等待，換一半的價格
- **重新評估的時機**：
  - 第一句結論的 p90 變慢：先拆開是工具、思考還是寫字變多了
  - `cache_read` 在長事故裡掉到零：檢查快取是否過期
  - 換模型或改 effort 之後：重量三個時間，不要只看評估分數

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。Claude 文件的內容於 2026-12-12 查證。

- Claude Docs — Reducing latency（選擇模型、減少輸入與輸出的 token、以段落與句數限制長度、串流改善感覺上的反應速度、TTFT 的定義）：<https://platform.claude.com/docs/en/test-and-evaluate/strengthen-guardrails/reduce-latency>
- Claude Docs — Models overview（相對延遲：Haiku 5.5 最快、Opus 5.5 中等；實際快慢還受哪些因素影響）：<https://platform.claude.com/docs/en/about-claude/models/overview>
- Claude Docs — Thinking（Claude 5 之後 `display` 預設為 `omitted`；`omitted` 讓文字更早開始串流，思考的 token 照樣計費；要降低延遲先調低 effort）：<https://platform.claude.com/docs/en/build-with-claude/thinking>
- Claude Docs — Prompt caching（改善長文件的 TTFT、5 分鐘與 1 小時快取對延遲的效果相同、延遲重要時使用 1 小時快取、預熱、改變 effort 與 speed 造成的快取失效）：<https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
- Claude Docs — Fast mode（最多 2.5 倍的每秒輸出 token、不加速 TTFT、價格、獨立的速率限制、不同速度不共用快取、不能搭配 Batch API 與 Priority Tier）：<https://platform.claude.com/docs/en/build-with-claude/fast-mode>
- Claude Docs — Message threads（beta；只送新的訊息、讓長對話的 TTFT 較低而穩定；不適用 ZDR）：<https://platform.claude.com/docs/en/build-with-claude/message-threads>
- Claude Docs — Streaming messages（事件類型、思考內容的串流）：<https://platform.claude.com/docs/en/build-with-claude/streaming>
- Amey Agrawal et al., "Taming Throughput-Latency Tradeoff in LLM Inference with Sarathi-Serve", arXiv:2403.02310（prefill 與 decode 兩個階段的特性）：<https://arxiv.org/abs/2403.02310>
- Yinmin Zhong et al., "DistServe: Disaggregating Prefill and Decoding for Goodput-optimized Large Language Model Serving", arXiv:2401.09670（TTFT 對應 prefill、TPOT 對應 decode）：<https://arxiv.org/abs/2401.09670>
- Woosuk Kwon et al., "Efficient Memory Management for Large Language Model Serving with PagedAttention", arXiv:2309.06180（KV cache 很大且動態變化，限制批次大小）：<https://arxiv.org/abs/2309.06180>
- Spring AI Reference — Observability（`gen_ai.client.operation` 量的是 `call` 或 `stream` 完成的時間）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/observability/index.adoc>
- Spring AI Reference — Anthropic Chat（`AnthropicChatOptions` 的選項、thinking 的 `display`）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/models/anthropic/chat.adoc>
- Spring AI Reference — Anthropic Prompt Caching（`messageTypeTtl` 與 `AnthropicCacheTtl.ONE_HOUR`）與 Anthropic SDK 升級指南（工具快取的 TTL 取 `MessageType.SYSTEM`）：<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/integrations/models/anthropic/prompt-caching.adoc>、<https://github.com/spring-projects/spring-ai/blob/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/upgrading/anthropic-sdk.adoc>
- Reactor — `Flux.timeout`（第一個元素與每兩個元素之間各自計時，不是整個串流的期限）：<https://projectreactor.io/docs/core/release/api/reactor/core/publisher/Flux.html>
- Micrometer — Histograms and Percentiles（`publishPercentileHistogram`、timer 預設只涵蓋 1 毫秒到 1 分鐘、`maximumExpectedValue`）：<https://docs.micrometer.io/micrometer/reference/concepts/histogram-quantiles.html>
- Prometheus — `histogram_quantile`（百分位數落在最上面一格時怎麼回報）：<https://prometheus.io/docs/prometheus/latest/querying/functions/#histogram_quantile>
- OWASP Top 10 for LLM Applications 2025 — LLM05: Improper Output Handling（模型輸出未經處理就交給下游的風險）：<https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/>
- 延伸閱讀：Stanford CS 329Z 非官方社群筆記〈Prefill, decode, and the KV cache〉（本篇用來確認涵蓋範圍，例子與段落為原創）：<https://github.com/bohr109/cs329z-learning-notes/blob/main/concepts/prefill-decode-and-kv-cache.md>
