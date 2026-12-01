---
title: "Prompt Chaining：把一個寫不好的大 prompt，拆成幾個檢查得到的步驟"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 2-1：從一份把錯誤猜測寫成根因的事故報告草稿出發，說明 prompt chaining 怎麼拆步驟、步驟之間用結構化資料交接、用程式檢查關卡，以及失敗時如何停下來交給人"
categories: ["Agent"]
tags: ["AI Agent", "Prompt Chaining", "Workflow", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 2-1｜上一篇：[知識檢索 RAG](/post/agent/rag/)｜下一篇：[Routing](/post/agent/routing/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 0 Agent 是什麼](/post/agent/what-is-an-agent/)。故事接在 [Part 1-4 知識檢索 RAG](/post/agent/rag/) 之後，只看概念可以略過。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/rag/)的最後，平台組發現檢索的品質卡在報告本身：一半的事故報告沒有根因，有些只有一行「已重啟，恢復正常」。他們決定讓助手在事故結束後，根據事故時間線起草報告，再交給值班工程師修改。

第一份草稿，寫的就是[上一篇](/post/agent/rag/)開頭那次 checkout 對帳批次的事故：

```diagram
title: 一個 prompt 寫出來的事故報告
actors: H 值班工程師 | S 助手程式 | M 模型
H -> S: 事故結束，起草報告
  03:10 checkout 的逾時錯誤已經消失十幾分鐘，值班工程師請助手依報告範本起草。
S -> M: 範本、時間線、整段對話
  一個 prompt 裡放了報告範本的六個章節、事故時間線，以及頻道裡一百多則對話，要求一次寫完。
M --> S: 一份通順的草稿
note M: 根因：金流供應商不穩定 [danger]
  草稿讀起來很完整，根因卻寫成金流。那是助手在 02:15 的第一個猜測，在對話裡被提了好幾次，後來才被排除。
S --> H: 草稿
pause H: 逐段對照時間線
  工程師還發現兩個問題：「後續行動」整節沒寫；摘要說 02:20 已處置，時間線上的處置是 02:52。
H -> S: 改了四十分鐘 [danger]
  比自己從頭寫還久。
```

草稿的每一句話單獨看都合理，問題在於沒有人知道它是在哪一步出錯的：是讀時間線時把猜測當成事實，還是寫根因時挑錯了證據，還是寫摘要時抄錯了時間？整份草稿是一次輸出，只能整份重看。

這一篇談的是 prompt chaining：把一個大任務拆成固定的幾個步驟，每一步只做一件事，步驟之間由程式檢查。它是 Part 2 的第一個 workflow 模式：流程由程式決定，模型只負責其中幾步。

## 最簡單的做法與它的極限

拆步驟之前，平台組先試著把那一個 prompt 寫好。這不是繞遠路：Claude 的提示指南提到，現在的模型配合 adaptive thinking，大部分多步驟推理都能在一次呼叫裡完成；明確拆成多次 API 呼叫，主要是在你需要**檢查中間結果**，或需要**強制特定的流程結構**時才有價值。

他們加了幾條規則：「根因只能根據時間線上已確認的事實」「每一節都要寫，沒有內容就寫『無』」「時間一律照時間線」。第二份草稿好了很多，但還剩下三個問題：

- **錯了也不知道錯在哪**：根因還是偶爾會選錯，但他們看不到模型「認定了哪些事實」，只能看到最後的結論
- **程式插不進去**：「時間要和時間線一致」「不能出現密碼」這種事，用程式檢查又快又準，但一次呼叫裡沒有地方放程式
- **改一條規則，要重看整份**：每調整一次 prompt，就得把六個章節全部重新檢查一遍

這三件事，正是拆成多個步驟能解決的。

## 核心機制

### 一連串的呼叫，中間有關卡

Anthropic 在〈Building effective agents〉裡對 prompt chaining 的定義是：把任務分解成一連串步驟，每一次 LLM 呼叫處理前一次的輸出；可以在任何中間步驟加上程式檢查（他們稱為 gate），確保流程還在正軌上。它適合能乾淨地拆成**固定子任務**的工作，用延遲換取準確度：每一次呼叫都變成比較簡單的任務。

這個想法更早的來源是 Wu 等人在 CHI 2022 發表的〈AI Chains〉。他們讓一步的輸出成為下一步的輸入，在 20 人的使用者研究裡發現，串接不只提升了結果的品質，也明顯提升了系統的透明度與可控性。其中一個觀察對工程師特別有意義：使用者會像寫單元測試一樣，**單獨測試鏈裡的某一段**，來找出意外輸出的原因。

### 平台組的報告鏈

他們把起草報告拆成四步，其中一步完全不用模型：

```mermaid
flowchart LR
    IN[時間線<br/>頻道對話] --> A[1 整理事實<br/>模型]
    A --> GA{關卡<br/>時間、種類}
    GA --> B[2 判斷根因<br/>模型]
    B --> GB{關卡<br/>證據、排除}
    GB --> C[3 撰寫章節<br/>模型]
    C --> GC{關卡<br/>章節、時間}
    GC --> D[4 遮罩敏感資料<br/>程式]
    D --> OUT[草稿]
    GA -.不通過.-> H[停下來<br/>交給人]
    GB -.不通過.-> H
    GC -.不通過.-> H
```

1. **整理事實**：讀時間線和對話，列出每一件事，標上時間與種類：已確認的事實、假設、處置。這是唯一會讀到原始對話的步驟
2. **判斷根因**：只讀第一步的事實清單，寫出根因、引用哪幾條事實當證據，並說明每一個假設是被排除了還是仍待確認
3. **撰寫章節**：讀事實清單和根因，依範本寫出各章節
4. **遮罩敏感資料**：用程式找出密碼、token、email，換成遮罩

開頭那份草稿的問題，在這條鏈裡各有一個關卡擋著：「金流供應商不穩定」在第一步會被標成假設；第二步的關卡要求證據只能是已確認的事實，而且每一個假設都要說明有沒有被排除；第三步的關卡會檢查文中出現的時間是否都在事實清單裡。

### 步驟之間用結構化資料交接

鏈的可靠度取決於步驟之間傳遞的資料。如果第一步輸出的是一段文字，第二步就得重新理解它，程式也無法檢查。平台組讓每一步都輸出固定結構（Java 的 record），交接的是欄位，不是文章：

```text
F3  2026-11-12T02:15+08:00  HYPOTHESIS  checkout 呼叫金流供應商逾時
F5  2026-11-12T02:50+08:00  CONFIRMED   對帳批次在 02:00 啟動後，checkout 連線池 30/30 滿載
F6  2026-11-12T02:52+08:00  ACTION      暫停對帳批次（值班工程師核准）
```

有了欄位，關卡就是普通的程式：時間能不能解析、有沒有落在事故期間、根因引用的編號是不是 `CONFIRMED`。

### 關卡不通過時

關卡擋下來之後有三種做法，平台組依序使用：

- **帶著錯誤重試一次**：把關卡找到的問題附在 prompt 後面，再跑一次這一步，就像 [Part 1-1](/post/agent/tool-use/) 讓模型看得懂的錯誤訊息
- **停下來交給人**：重試之後還是不通過，就停在這一步，把已經完成的中間結果交給值班工程師。中間結果本身就有用：一份整理好的事實清單，比一份錯誤的完整草稿好改得多
- **不要默默往下走**：關卡的意義在於擋住錯誤，讓錯誤的輸入流到下一步，後面每一步都會建立在它上面

## 變體與取捨

| 做法 | 適合 | 代價 |
|---|---|---|
| 一次呼叫 | 任務單純，或模型一次就能做好 | 中間結果看不到，程式插不進去 |
| 固定的鏈 | 步驟可以事先列出，中間結果需要檢查 | 呼叫次數變多，延遲與成本增加 |
| 鏈加上條件分支 | 關卡不通過時要走修正路線 | 流程變複雜，要測的路徑變多 |
| Agent | 步驟要看情況決定 | 不可預測，難以逐步驗證（[Part 0](/post/agent/what-is-an-agent/)） |

幾個常見的組合方式：

- **每一步用不同的模型**：整理事實是抽取工作，可以用較小、較便宜的模型；判斷根因需要推理，用最強的模型
- **用模型當關卡**：有些檢查寫不成程式，例如「根因的描述是否真的由證據支持」。Claude 的提示指南提到，最常見的鏈是自我修正：先產生草稿，再讓模型依標準審查，再依審查結果修改。這會在 [Part 2-4 Reflection](/post/agent/reflection/) 詳談
- **框架提供的關卡**：輸出是否符合 schema，交給框架檢查就好（下一節）；語意上的檢查才需要自己寫

## Java 落地

### 每一步的輸出結構

```java
enum FactKind { CONFIRMED, HYPOTHESIS, ACTION }

record Fact(String id, String at, FactKind kind, String statement) {}

record IncidentFacts(List<Fact> facts) {

    Map<String, Fact> byId() {
        return facts.stream().collect(Collectors.toMap(Fact::id, Function.identity()));
    }

    String render() {
        return facts.stream()
                .map(f -> "%s  %s  %s  %s".formatted(f.id(), f.at(), f.kind(), f.statement()))
                .collect(Collectors.joining("\n"));
    }
}

record RuledOut(String factId, String reason) {}

record RootCause(String statement, List<String> evidence, List<RuledOut> ruledOut, List<String> unresolved) {

    String render() {
        return "根因：" + statement + "\n證據：" + evidence + "\n已排除：" + ruledOut + "\n待確認：" + unresolved;
    }
}

record ReportSections(String summary, String impact, String timeline,
                      String rootCause, String resolution, String followUps) {}
```

### 鏈本身

```java
@Service
class PostmortemDrafter {

    private final ChatClient chatClient;
    private final IncidentTimeline timeline;
    private final IncidentChannel channel;
    private final SecretRedactor redactor;

    // 建構子省略

    PostmortemDraft draft(Incident incident) {
        String materials = redactor.redact(
                "<timeline>\n" + timeline.render(incident.id()) + "\n</timeline>\n"
                + "<chat>\n" + channel.transcript(incident.id()) + "\n</chat>");

        try {
            IncidentFacts facts = step("整理事實", EXTRACT_FACTS, materials,
                    IncidentFacts.class, f -> FactChecks.check(f, incident));

            RootCause rootCause = step("判斷根因", FIND_ROOT_CAUSE, facts.render(),
                    RootCause.class, rc -> RootCauseChecks.check(rc, facts));

            ReportSections sections = step("撰寫章節", WRITE_SECTIONS,
                    facts.render() + "\n\n" + rootCause.render(),
                    ReportSections.class, s -> SectionChecks.check(s, facts));

            return PostmortemDraft.ready(redactor.redact(sections));
        } catch (ChainStepFailed failed) {
            return PostmortemDraft.needsHuman(failed.step(), failed.problems(), failed.lastOutput());
        }
    }

    private <T> T step(String name, String system, String input, Class<T> type,
                       Function<T, List<String>> check) {
        T output = call(system, input, type);
        List<String> problems = check.apply(output);
        if (problems.isEmpty()) {
            return output;
        }
        T retried = call(system, input + "\n\n上一次的輸出有這些問題，請修正：\n- "
                + String.join("\n- ", problems), type);
        List<String> remaining = check.apply(retried);
        if (!remaining.isEmpty()) {
            throw new ChainStepFailed(name, remaining, retried);
        }
        return retried;
    }

    private <T> T call(String system, String input, Class<T> type) {
        return chatClient.prompt()
                .system(system)
                .user(u -> u.text("{input}").param("input", input))
                .call()
                .entity(type, spec -> spec.validateSchema());
    }
}
```

幾個細節：

- **`validateSchema()` 負責格式，關卡負責語意**：Spring AI 2.1 的 `validateSchema()` 會用 record 推導出的 JSON schema 檢查輸出，不符合時把錯誤附在 prompt 後面重新呼叫，預設最多再試 3 次。它保證拿到的物件長得對，但不知道「根因不能引用假設」這種規則，那是關卡的事
- **原始資料只進第一步**：第二步只讀事實清單，第三步只讀事實清單與根因。越後面的步驟，輸入越少、越結構化
- **遮罩做兩次**：送給模型之前遮一次，發布之前再遮一次（原因在下面的踩坑）
- **輸入用參數帶入**：對話內容可能含有大括號，用 `{input}` 參數帶入，不讓它被當成 prompt 樣板的一部分

### 關卡就是普通的程式

```java
final class RootCauseChecks {

    static List<String> check(RootCause rootCause, IncidentFacts facts) {
        Map<String, Fact> byId = facts.byId();
        List<String> problems = new ArrayList<>();

        for (String id : rootCause.evidence()) {
            Fact fact = byId.get(id);
            if (fact == null || fact.kind() != FactKind.CONFIRMED) {
                problems.add("根因的證據 " + id + " 不是已確認的事實，只能引用 CONFIRMED");
            }
        }

        Set<String> accounted = new HashSet<>(rootCause.unresolved());
        rootCause.ruledOut().forEach(r -> accounted.add(r.factId()));
        facts.facts().stream()
                .filter(f -> f.kind() == FactKind.HYPOTHESIS && !accounted.contains(f.id()))
                .forEach(f -> problems.add("假設 " + f.id() + "（" + f.statement() + "）沒有說明是已排除還是待確認"));

        return problems;
    }
}
```

錯誤訊息寫給模型看，也寫給人看：重試時它會附在 prompt 裡，停下來時它會出現在交給值班工程師的訊息裡。

## 踩坑與 Gotchas

### 第三步讀了原始對話，猜測又回來了

鏈的第一版，第三步除了事實清單，也拿到了整段對話，理由是「讓報告的文字更貼近現場」。結果一份報告的「影響」章節寫著「多位客戶反映付款失敗」，這句話來自對話裡一則沒有查證的轉述，事實清單裡根本沒有。

關卡抓不到它：這句話沒有時間、也不是根因。修正是把原始對話從第三步拿掉。教訓是：**每一步只給它完成這一步所需要的東西**。多給的資料不會讓它更準，只會讓前面關卡擋下來的東西又從旁邊溜回來。

### 關卡太嚴，一半的報告停在第一步

第一步的關卡原本要求每一件事的時間都要落在事故期間內。上線第一週，四成的報告停在第一步：對帳批次是事故前兩天上線的，這件事的時間在事故期間之外，卻是根因的關鍵背景。

關卡太嚴的代價是人會開始無視它。他們改成只檢查「不得晚於事故結束」，並且開始記錄每個關卡的通過率；某個關卡的通過率突然掉下來，通常不是模型變差，而是關卡或範本該調整了。

### 資安相關：草稿裡出現了資料庫密碼

某次事故裡，值班工程師為了讓同事幫忙確認，把一段含有帳號密碼的 JDBC 連線字串貼進了事故頻道。第一步把它整理成一件處置，第三步把它寫進了「處置」章節。

這份報告差一點就被發布到 wiki，而 wiki 上的報告會被[上一篇](/post/agent/rag/)的索引收進去，從此任何人搜尋連線池問題都可能看到它。OWASP Top 10 for LLM Applications 2025 把這類風險列在 LLM02:2025 Sensitive Information Disclosure。

平台組的處理：

- **遮罩用程式做，而且在鏈的頭尾各做一次**：送給模型之前先遮，避免密碼被送到模型供應商；發布之前再遮一次，攔住模型自己組出來或改寫過的版本
- **遮罩不交給模型**：「請不要輸出密碼」這種指示可能被忽略，正規表示式不會
- **外洩就換密碼**：遮罩只能防止擴散，已經貼進頻道的密碼，要當成已經外洩處理

### 想把同一條鏈套到所有告警上

報告鏈穩定下來之後，平台組想用同樣的方式改寫告警進來時的第一輪調查：查指標、查部署、查 log、寫摘要，四步一條鏈。

問題很快就出現了。憑證到期的告警不需要查部署，卻一樣跑了查部署那一步；為了讓資料庫類告警的摘要更準而加進 prompt 的規則，讓流量暴增類告警的摘要變差了。Anthropic 在描述下一個模式時提到的正是這件事：沒有分流的話，針對一種輸入做的最佳化，可能會傷害其他輸入的表現。

不同種類的告警需要不同的鏈。先判斷種類、再交給對應的流程，是下一篇 [Routing](/post/agent/routing/) 的主題。

## 何時用／何時別用

- **先試一次呼叫**：模型一次就能做好、也不需要檢查中間結果時，不要拆
- **用 chaining**：步驟可以事先列出，而且你需要看到或檢查中間結果，或需要在步驟之間插入程式（驗證、轉換、遮罩）
- **不要用 chaining**：下一步做什麼要看前一步的結果而定，步驟無法事先列出：那是 agent 的工作
- **注意延遲**：每多一步就多一次呼叫。事故報告不急，可以慢；值班工程師在等的東西，要算清楚
- **重新評估的時機**：
  - 某個關卡的通過率很低：先檢查關卡與範本，再懷疑模型
  - 換了更強的模型：試試看把兩步合併回一步，少一次呼叫
  - 鏈開始長出很多條件分支：考慮拆成多條鏈，用 [Routing](/post/agent/routing/) 分流

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Anthropic, "Building effective agents", 2024-12-19：<https://www.anthropic.com/engineering/building-effective-agents>（prompt chaining 的定義、gate、以延遲換準確度；routing 對不同輸入的最佳化互相影響）
- Anthropic, Claude Prompting best practices — Chain complex prompts：<https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices>（多步驟推理多半可在一次呼叫內完成；需要檢查中間結果或強制流程時才拆；自我修正鏈）
- Tongshuang Wu, Michael Terry, Carrie J. Cai, "AI Chains: Transparent and Controllable Human-AI Interaction by Chaining Large Language Model Prompts", CHI 2022, arXiv:2110.01691：<https://arxiv.org/abs/2110.01691>
- Spring AI — Structured Output、Schema Validation & Self-Correction：<https://github.com/spring-projects/spring-ai/tree/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/structured-output>（`entity(...)`、`validateSchema()`、`StructuredOutputValidationAdvisor`）
- OWASP, LLM02:2025 Sensitive Information Disclosure：<https://genai.owasp.org/llmrisk/llm022025-sensitive-information-disclosure/>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 1 章〈Prompt Chaining〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
