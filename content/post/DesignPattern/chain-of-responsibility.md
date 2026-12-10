---
title: "Chain of Responsibility — 責任鏈模式：讓多個物件有機會處理請求"
author: Bill.Lin
date: 2018-08-07T22:37:08+08:00
draft: false
tags: ["Design Pattern", "Behavioral", "Chain of Responsibility"]
description: "責任鏈模式讓請求沿處理者鏈傳遞，每個處理者自行決定處理或往下傳，避免發送者與接收者耦合。附 Java 範例、Servlet Filter、Spring 攔截器與 ClassLoader 案例，以及用處理者清單取代繼承式鏈。"
categories: ["DesignPattern"]
aliases:
  - /post/DesignPattern/ChainOfResponsibility/
  - /post/architecture/chainofresponsibility/
---

## 1. 意圖

將請求沿著處理者鏈依序傳遞，每個處理者決定自己是否處理，或繼續往下傳。

## 2. UML 類圖

```mermaid
classDiagram
    class Handler {
        <<abstract>>
        #next Handler
        +setNext(Handler)
        +handle(request)*
    }
    class ConcreteHandlerA {
        +handle(request)
    }
    class ConcreteHandlerB {
        +handle(request)
    }
    Handler <|-- ConcreteHandlerA
    Handler <|-- ConcreteHandlerB
    Handler --> Handler : next
```

## 3. 何時用 / 何時別用

**用**：
- 超過一個物件可能處理同一請求，且處理者在執行期才決定（審批流、過濾管道）
- 需要動態組裝或重排處理者順序
- 不想讓發送者知道具體由誰處理

**別用**：
- 每個請求必須保證被處理——責任鏈可能讓請求靜默消失
- 處理者固定且少（2-3 個），直接 if/else 更清楚
- 鏈很長時效能敏感的熱路徑

## 4. Java 範例

```java
// 審批請求：金額超過閾值就往上傳
public abstract class Approver {
    private Approver next;

    public Approver setNext(Approver next) {
        this.next = next;
        return next;
    }

    public final void approve(long amount) {
        if (canApprove(amount)) {
            doApprove(amount);
        } else if (next != null) {
            next.approve(amount);
        } else {
            throw new IllegalStateException("No approver for amount: " + amount);
        }
    }

    protected abstract boolean canApprove(long amount);
    protected abstract void doApprove(long amount);
}

public class TeamLead extends Approver {
    @Override protected boolean canApprove(long amount) { return amount <= 1_000; }
    @Override protected void doApprove(long amount) {
        System.out.println("TeamLead approved: " + amount);
    }
}

public class Manager extends Approver {
    @Override protected boolean canApprove(long amount) { return amount <= 10_000; }
    @Override protected void doApprove(long amount) {
        System.out.println("Manager approved: " + amount);
    }
}

public class Director extends Approver {
    @Override protected boolean canApprove(long amount) { return true; }
    @Override protected void doApprove(long amount) {
        System.out.println("Director approved: " + amount);
    }
}

// 組裝鏈
Approver chain = new TeamLead();
chain.setNext(new Manager()).setNext(new Director());

chain.approve(500);     // TeamLead approved: 500
chain.approve(5_000);   // Manager approved: 5000
chain.approve(50_000);  // Director approved: 50000
```

## 5. JDK / Spring 真實案例

**ClassLoader 親委派**：`ClassLoader.loadClass()` 先委派給 parent，parent 找不到才自己載入，這就是責任鏈的「先傳再自處理」變體。

**Servlet FilterChain**：`jakarta.servlet.Filter.doFilter(request, response, chain)`（Servlet 5 之前的套件是 `javax.servlet`）呼叫 `chain.doFilter()` 把控制權傳到下一個 Filter，Spring Security 整個過濾器堆疊就是此模式的實作。

**Spring HandlerInterceptor**：`preHandle()` 回傳 `false` 即中斷鏈，`true` 則繼續傳遞，等同於有條件的責任鏈。

這些案例其實是兩種變體。簽核範例是「第一個能處理的勝出」：處理了就停，其餘節點不會碰到請求。`FilterChain` 和 `HandlerInterceptor` 則是「每一節都處理，再決定要不要往下傳」，適合記錄、驗證這類橫切關注點。後者最常見的錯誤是在某個 Filter 裡忘了呼叫 `chain.doFilter()`：請求停在那裡，後面的 Filter 和 Controller 都不會執行，使用者只拿到一個空白的 200 回應。

## 6. 與相近 Pattern 的差異

| 維度 | Chain of Responsibility | Command |
|------|------------------------|---------|
| 目的 | 路由請求，找到能處理的那個 | 封裝請求為物件，支援 undo/queue |
| 接收者 | 鏈中的某一個（或無人）處理 | 明確指定 Receiver |
| 請求流向 | 沿鏈傳遞，可在任意節點停止 | 直接由 Invoker 呼叫 Command |

## 7. 現代 Java 取代方案

處理者不需要彼此持有 `next`，可以改成一個依序嘗試的清單：每個處理者能處理就回傳結果，不能就回傳 `Optional.empty()`，第一個有結果的就停下。

```java
List<Function<Long, Optional<String>>> approvers = List.of(
    amount -> amount <= 1_000  ? Optional.of("TeamLead approved: " + amount) : Optional.empty(),
    amount -> amount <= 10_000 ? Optional.of("Manager approved: " + amount)  : Optional.empty(),
    amount -> Optional.of("Director approved: " + amount)
);

String result = approvers.stream()
        .map(approver -> approver.apply(5_000L))
        .flatMap(Optional::stream)
        .findFirst()   // Stream 是惰性的：Manager 處理後就停，Director 不會被呼叫
        .orElseThrow(() -> new IllegalStateException("No approver"));
```

順序與成員都放在清單裡，可以由設定或執行期決定，處理者之間也不必互相知道。要注意的是，用 `Function.andThen` 串起來的是管線（pipeline）：每一節都會執行，不能中途停下或拒絕，那比較接近 Decorator，不是責任鏈。

## 8. 參考資料

- GoF *Design Patterns* (1994), ch.5 Chain of Responsibility
- Oracle Docs — [ClassLoader.loadClass](https://docs.oracle.com/en/java/docs/api/java.base/java/lang/ClassLoader.html)
- Spring Security Reference — Filter Chain
