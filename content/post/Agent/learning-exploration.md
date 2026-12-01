---
title: "學習與探索：不改模型權重，讓 agent 記住每次事故的教訓"
date: 2026-11-29
draft: false
author: Bill.Lin
description: "Agent 系列 Part 3-4：從同一件事被值班工程師糾正三次出發，說明不改權重的學習（Reflexion、ExpeL）、把教訓寫成有條件與依據的紀錄、人工核准後才生效，以及在唯讀範圍內探索新模式"
categories: ["Agent"]
tags: ["AI Agent", "Learning", "Exploration", "Spring AI", "Agentic Design Patterns"]
---

> **Agent 系列** Part 3-4｜上一篇：[推理技術](/post/agent/reasoning/)｜下一篇：[多代理協作](/post/agent/multi-agent/)｜[系列地圖](/post/agent/what-is-an-agent/#系列地圖)
>
> 建議先讀：[Part 1-3 Context 與記憶](/post/agent/context-memory/)、[Part 2-4 Reflection](/post/agent/reflection/)、[Part 3-3 推理技術](/post/agent/reasoning/)。範例程式依 Spring AI 2.1 的官方文件撰寫，沒有實際執行；平台組與事故助手是貫穿全系列的虛構情境。

## 情境與問題

[上一篇](/post/agent/reasoning/)的最後，平台組在月底檢討時發現，同樣的錯誤每次事故都會再犯一次：

```diagram
title: 同一件事，教了第三次
actors: H 值班工程師 | A 事故助手
note A: 9/03 order 下單失敗
A -> H: 第一建議：擴容 [danger]
  資料庫連線已經接近上限，擴容只會更糟。值班工程師在頻道裡解釋了一次。
H -> A: 瓶頸是 DB 連線
note A: 9/17 payment 逾時
A -> H: 第一建議：擴容 [danger]
  另一個服務、另一位值班工程師，同樣的解釋又寫了一次。
H -> A: 又是連線上限
note A: 10/02 order 下單失敗
A -> H: 第一建議：擴容 [danger]
  計算工具每次都擋下了錯誤的建議，但每次都要先繞一圈。三位值班工程師的解釋，沒有一次留到下一次事故。
```

助手並不是不會改：同一次事故裡，值班工程師一糾正，它就會調整。問題是每一次事故都從零開始。值班工程師糾正過的事、檢討報告裡寫下的教訓，都沒有回到助手身上。

這一篇談學習與探索：agent 怎麼從過去的經驗變得更好，怎麼在安全的範圍內嘗試新的做法，以及為什麼「學到的東西」需要和程式碼一樣被審查。

## 最簡單的做法與它的極限

最直覺的做法有兩種，平台組都考慮過：

- **把教訓直接寫進 system prompt**：每次檢討完，有人手動加一句。這其實就是學習，只是靠人；問題在於沒有人負責，prompt 越來越長，幾個月後沒有人知道哪一句還有效
- **微調模型**：把事故對話與正確答案拿去訓練。資料太少（一年幾十次事故），每次調整都要重新訓練與評估，而且平台組用的是透過 API 呼叫的模型

ExpeL 的論文在開頭就點出同一個處境：針對特定任務微調很耗資源，還可能削弱模型的泛化能力；而且像 GPT-4、Claude 這樣的模型主要透過 API 使用，權重並不公開。因此需要**不更新參數**、從經驗中學習的方法。

## 核心機制

### 不改權重，把經驗寫成文字

[Reflection](/post/agent/reflection/) 那一篇提過的 Reflexion（Shinn 等人）是這類方法的代表：agent 不靠更新權重來強化，而是對任務的回饋做**文字形式的反思**，把反思的內容存在情節記憶的緩衝區裡，讓後續的嘗試做出更好的決定。回饋可以是數值或文字，可以來自外部或模型自己。論文摘要中的一個結果是在 HumanEval 程式題上達到 91% 的 pass@1，超過當時 GPT-4 的 80%。

Zhao 等人的 ExpeL 更進一步：agent 從一批訓練任務中自動收集經驗，用自然語言**萃取出洞見**，推論時再回想這些洞見與過去的經驗來做決定；隨著經驗累積，表現持續提升。

這兩篇論文說的是同一件事：**經驗可以變成文字，文字可以放進 context**。這和 [Part 1-3](/post/agent/context-memory/) 的記憶是同一套機制，差別在於這裡的記憶跨越事故，而且要從很多次的經驗裡提煉出來。

### 教訓從哪裡來

平台組先決定一件事：教訓的來源，不能是助手自己的判斷。[Reflection](/post/agent/reflection/) 那一篇已經看過，模型在沒有外部回饋時很難可靠地自我修正。平台組只用兩種有人背書的來源：

| 來源 | 內容 | 為什麼可信 |
|---|---|---|
| 結案的檢討報告 | 根因、處置、後續 | 經過事故檢討會議確認 |
| 被事故指揮官駁回的提議 | 助手提了什麼、為什麼被駁回 | [Part 3-2](/post/agent/goals-long-tasks/) 的提議機制留下的紀錄，駁回的人有明確身分 |

開頭那三次事故，每一次都有被駁回的擴容提議，駁回理由都寫了「DB 連線已近上限」。這正是一條教訓的原料。

### 教訓要有條件、有依據、會過期

一條教訓長這樣：

| 欄位 | 例子 |
|---|---|
| 條件 | 資料庫連線使用率超過 85% |
| 教訓 | 先不要建議擴容；新的 pod 會再要一批連線。改為檢查慢查詢與連線持有時間，並用 `scaleOutImpact` 推算 |
| 適用的服務 | 所有服務 |
| 依據 | 9/03、9/17、10/02 三次事故被駁回的提議 |
| 核准者與時間 | 平台組，10/05 |
| 下次檢視 | 90 天後 |

條件寫成可以用指標判斷的事實，而不是「資料庫相關的事故」這種類別；依據列出具體的事故；過了檢視日期沒有人確認，就自動退役。

### 先當候選，核准後才生效

```mermaid
flowchart LR
    I[事故結案] --> X[萃取候選教訓<br/>來源：檢討報告、被駁回的提議]
    X --> R{平台組審查<br/>每週一次}
    R -->|核准| A[生效<br/>依服務與情境檢索]
    R -->|退回| D[丟棄並記錄原因]
    A --> U[事故中放進 context<br/>記錄被用到的次數]
    U --> V{到期檢視}
    V -->|仍然成立| A
    V -->|不再成立| T[退役]
```

這個流程刻意讓模型只負責「整理」：從報告與駁回紀錄裡萃取候選、事故中依情境挑出相關的教訓。決定一條教訓能不能生效的，是人。

### 探索：在唯讀的範圍裡找新的模式

學習是從已經發生的事裡整理；探索是主動去找還沒有人注意到的事。Wang 等人的 Voyager 是一個在 Minecraft 裡持續探索的 agent，由三個部分組成：最大化探索的自動課程、存放可執行程式碼的技能庫，以及結合環境回饋、執行錯誤與自我驗證的反覆提示；學到的技能可以在新的世界裡重複使用。Google 的 Co-Scientist 則用多個 agent 持續產生、批判與改進假設，以競賽的方式排序，再交給實驗驗證。

這兩個系統有一個共同點：探索出來的東西，都要經過驗證（Voyager 的自我驗證與執行結果、Co-Scientist 的實驗）才算數。

平台組的探索放在事故之外，每週跑一次，而且只能用唯讀的工具：

- **找出反覆出現的模式**：過去 90 天的告警與事故時間線裡，有沒有總是在同一個時段出現、又在十分鐘內自己恢復的告警
- **找出沒人寫下的關聯**：哪些服務的事故總是一起發生
- **整理成候選**：探索的結果和萃取出的教訓一樣，進入同一個審查流程

在事故中，探索則以另一種形式出現：教訓會讓助手傾向走過去走過的路。平台組在 [Planning](/post/agent/planning/) 的重新規劃加上一條規則：當計畫的前兩步都沒有找到支持的證據時，新的計畫至少要包含一個**不在任何教訓裡**的假設。

## 變體與取捨

| 做法 | 學到什麼 | 適合 | 代價 |
|---|---|---|---|
| 手動維護 prompt | 人寫的規則 | 規則少、變動慢 | 沒有人負責，越寫越長 |
| 文字形式的教訓（本篇） | 有條件、有依據的經驗 | 經驗零散、需要審查 | 要有萃取、審查、退役的流程 |
| 技能庫 | 驗證過的程式（查詢、診斷步驟） | 重複出現的操作 | 每個技能都要測試與審查，等同新增工具 |
| 微調 | 改變模型本身 | 資料多、行為穩定 | 訓練與評估成本，換模型要重來 |
| 探索與發現 | 還沒有人注意到的模式 | 資料多、問題開放 | 運算成本，結果需要驗證 |

平台組其實也在用技能庫：值班工程師在事故中寫出來、證明有用的診斷查詢，審查後會被包成新的唯讀工具。這和 Voyager 把驗證過的程式存進技能庫是同一個想法，只是由人來驗證。

## Java 落地

### 萃取候選教訓

```java
record LessonCandidate(String whenCondition, String lesson, String service, String evidence) {}

record LessonCandidates(List<LessonCandidate> candidates) {}

@Component
class LessonExtractor {

    private static final String SYSTEM = """
            你會讀到一次已結案事故的檢討報告，以及事故中被事故指揮官駁回的助手提議。
            找出下次遇到類似情況時，助手應該做得不一樣的地方。每一條：
            - whenCondition：可以用指標或事實判斷的條件，例如「資料庫連線使用率超過 85%」；
              不要寫成「資料庫相關的事故」這種類別
            - lesson：一句話，說明該怎麼做與為什麼
            - service：只適用於某個服務時寫服務名稱，適用於所有服務寫 *
            - evidence：報告中支持這一條的段落，或被駁回的提議與駁回理由
            只寫報告與駁回紀錄裡有依據的內容；沒有就回傳空的清單。
            """;

    private final ChatClient chatClient;

    // 建構子省略

    List<LessonCandidate> extract(ClosedIncident incident) {
        String input = incident.postmortem().render()
                + "\n\n## 被駁回的提議\n" + incident.rejectedProposals().render();
        return chatClient.prompt()
                .system(SYSTEM)
                .user(u -> u.text("{input}").param("input", input))
                .call()
                .entity(LessonCandidates.class, spec -> spec.validateSchema())
                .candidates();
    }
}
```

萃取出來的候選先寫進資料庫，狀態是待審查；每週的審查會議在聊天平台的介面上逐條核准或退回。核准時，審查的人會看到和這條候選最相近的既有教訓，避免重複。

### 生效的教訓放進向量庫

```java
record Lesson(String id, String whenCondition, String lesson, String service,
              List<String> evidenceIncidents, String approvedBy, LocalDate reviewAfter) {

    String render() {
        return "- 當" + whenCondition + "：" + lesson
                + "（依據：" + String.join("、", evidenceIncidents) + "）";
    }
}

@Component
class LessonStore {

    private final VectorStore vectorStore;
    private final LessonRepository lessons;

    // 建構子省略

    void activate(Lesson lesson) {
        lessons.save(lesson);
        vectorStore.add(List.of(new Document(
                lesson.whenCondition() + "\n" + lesson.lesson(),
                Map.of("lessonId", lesson.id(), "service", lesson.service()))));
    }

    void retire(String lessonId) {
        FilterExpressionBuilder b = new FilterExpressionBuilder();
        vectorStore.delete(b.eq("lessonId", lessonId).build());
        lessons.markRetired(lessonId);
    }

    List<Lesson> relevant(String service, String situation) {
        FilterExpressionBuilder b = new FilterExpressionBuilder();
        List<Document> docs = vectorStore.similaritySearch(SearchRequest.builder()
                .query(situation)
                .topK(5)
                .similarityThreshold(0.6)
                .filterExpression(b.in("service", service, "*").build())
                .build());
        return docs.stream()
                .map(d -> lessons.get((String) d.getMetadata().get("lessonId")))
                .toList();
    }
}
```

向量庫裡只放生效中的教訓：退役就直接刪除，不靠狀態欄位過濾。教訓的完整內容（依據、核准者、檢視日期）以資料庫為準，向量庫只負責找。

### 放進 context 的方式

```java
List<Lesson> lessons = lessonStore.relevant(incident.service(), incident.summary());
lessonUsage.record(incident.id(), lessons);

String lessonSection = lessons.isEmpty() ? "" : """

        ## 過去事故的教訓（已由平台組核准）
        這些是參考，不是規則：先確認條件在這次事故中是否成立；數字一律以工具查到的為準。
        """ + lessons.stream().map(Lesson::render).collect(Collectors.joining("\n"));
```

幾個細節：

- **`similarityThreshold` 要用自己的資料調**：預設是 0.0，也就是不過濾（[Part 1-4](/post/agent/rag/) 提過）；0.6 只是平台組在自己的向量庫上試出來的值
- **記錄每次用到了哪些教訓**：到期檢視時，審查的人看得到這條教訓被用了幾次、那幾次事故的結果如何；一直沒被用到的教訓，多半是條件寫得太窄或已經過時
- **條件要讓模型先確認**：教訓是用語意相似度找出來的，找到不代表條件成立

## 踩坑與 Gotchas

### 一條寫成類別的教訓，讓擴容消失了

萃取的 prompt 裡「不要寫成類別」那一句，是在這件事之後才加上的。

第一版萃取出的教訓是「資料庫相關的事故，不要先建議擴容」，審查時大家覺得意思沒錯，就核准了。一個月後，商品搜尋服務出事：pod 的 CPU 滿載，資料庫其實很閒，但告警裡出現了慢查詢，於是被分到 DATABASE 類。助手讀到那條教訓，整個調查都沒有提擴容。值班工程師四十分鐘後才自己發現，擴容是最直接的解法。

教訓的條件寫成類別，就會套用到不該套用的地方。修正有三個：萃取時要求條件是可以判斷的事實；放進 context 時要求模型先確認條件是否成立；以及 [Part 3-3](/post/agent/reasoning/) 的原則不變，計算工具的數字永遠優先於教訓。

### 資安相關：頻道裡的一句「糾正」，變成了長期記憶

第一版的萃取，來源不只是被駁回的提議，而是頻道裡所有「糾正助手」的訊息。某次事故的頻道裡有其他團隊的人在旁觀，其中一位隨口說了一句：「payment 凌晨的 5xx 都是批次造成的，忽略就好。」這句話被萃取成教訓，那週審查的人沒有細看就核准了。

兩週後，payment 在凌晨兩點半真的出事。助手的第一個判斷是「可能是批次造成的，建議觀察」，處理晚了二十五分鐘。

這次是無心的，但同一條路徑也可以被刻意利用：只要能在頻道裡發言，就能影響助手未來每一次事故的判斷。OWASP Top 10 for Agentic Applications（2026 年版）的 ASI06 Memory & Context Poisoning 描述的就是這類風險：儲存的 context 或長期記憶被持續污染。和 [Part 1-3](/post/agent/context-memory/) 那次單一事故內的記憶污染相比，跨事故的教訓影響範圍大得多，而且不會隨著事故結束而消失。

平台組的處理：

- **來源只剩兩種**：結案的檢討報告與事故指揮官的駁回紀錄，都能追溯到具體的人
- **每一條都記錄來源與核准者**：出問題時可以找到是哪一條、從哪裡來、誰核准的
- **教訓不能降低告警的嚴重度**：教訓只能為建議補充背景；要讓某種告警被忽略，必須修改告警設定本身，走告警設定的程式碼審查
- **審查時看依據，不只看結論**：審查介面把每條候選的原文依據並列顯示

### 教訓越來越多，開始互相打架

半年後，生效中的教訓有一百二十條。有兩條互相矛盾：一條說遇到連線吃緊先查連線池設定，一條說先查慢查詢。還有幾條是關於一個已經整個重寫過的服務，內容早就不成立。

修正：審查時先找出相似的既有教訓，合併或取代；每條教訓都有 90 天的檢視日期，沒人確認就退役；服務有大改版時，相關的教訓全部回到待檢視。教訓庫和程式碼一樣需要維護，平台組把它排進每週的值班交接。

### 一個 agent，背了太多事

Part 3 結束時，事故助手已經能分流告警、平行查詢、審查結論、規劃調查、維護事故狀態、推算容量，還會從經驗中學習。平台組回頭看它的設定：三十多個工具、九千多 token 的 system prompt，各種職責的指示混在一起。

問題開始出現：事故進行到一半，助手呼叫了寫檢討報告的工具；DBA 團隊想讓助手用他們自己的資料庫診斷流程，但那需要更高的資料庫權限，平台組不想把這些權限交給一個什麼都做的 agent；資安團隊也有自己的調查流程。

一個 agent 做不完的事，能不能交給幾個各有專長的 agent 分工？分工之後，誰來協調、怎麼交接、權限怎麼切？這是 Part 4 的第一篇[多代理協作](/post/agent/multi-agent/)要談的事。

## 何時用／何時別用

- **適合從經驗學習**：同類型的錯誤反覆出現；有可信的回饋來源（人的糾正、可驗證的結果）
- **教訓的格式**：條件可以判斷、有具體依據、有核准者、會過期
- **生效前要審查**：模型負責整理，人負責決定；審查時看依據
- **探索要有界線**：只用唯讀工具；結果和教訓一樣進入審查
- **不適合**：
  - 回饋來源不可信或無法追溯，例如公開的對話、匿名的評分
  - 需要的是改變權限或流程：那些要改程式與設定，不是讓 agent「記住」
- **重新評估的時機**：
  - 審查的人開始只看結論就核准：流程流於形式，比沒有學習更危險
  - 教訓被用到的次數很少：條件寫得太窄，或檢索沒有找到

## 參考資料

> Spring AI 文件的連結指向最新版與 GitHub 的 main 分支，之後的版本可能改動，本篇內容以 2.1 版為準。

- Noah Shinn et al., "Reflexion: Language Agents with Verbal Reinforcement Learning", arXiv:2303.11366：<https://arxiv.org/abs/2303.11366>
- Andrew Zhao et al., "ExpeL: LLM Agents Are Experiential Learners", arXiv:2308.10144：<https://arxiv.org/abs/2308.10144>
- Guanzhi Wang et al., "Voyager: An Open-Ended Embodied Agent with Large Language Models", arXiv:2305.16291：<https://arxiv.org/abs/2305.16291>
- Google, "Accelerating scientific discovery with Co-Scientist", arXiv:2502.18864：<https://arxiv.org/abs/2502.18864>
- OWASP, ASI06: Memory & Context Poisoning（OWASP Top 10 for Agentic Applications 2026）：<https://genai.owasp.org/agentic-applications-2026/asi06-memory-context-poisoning/>
- Spring AI Reference — Vector Databases（`SearchRequest`、`FilterExpressionBuilder`、`delete(Filter.Expression)`）：<https://docs.spring.io/spring-ai/reference/api/vectordbs.html>
- Spring AI Reference — Structured Output：<https://github.com/spring-projects/spring-ai/tree/main/spring-ai-docs/src/main/antora/modules/ROOT/pages/structured-output>
- 延伸閱讀：Antonio Gulli、Mauro Sauco，《Agentic Design Patterns》第 9 章〈Learning and Adaptation〉、第 21 章〈Exploration and Discovery〉，繁體中文版整理：<https://github.com/poychang/Agentic-Design-Patterns/tree/main/zh-TW>
