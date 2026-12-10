---
title: "Singleton — 單例模式：確保唯一實例"
author: Bill.Lin
date: 2018-08-06T23:05:44+08:00
draft: false
tags: ["Design Pattern", "Creational", "Singleton"]
description: "GoF Singleton 模式三種主流實作比較：Enum、Holder、DCL，以及何時該選哪一種，並說明 Spring Bean Singleton 與 GoF 的本質差異"
categories: ["DesignPattern"]
aliases:
  - /post/architecture/singleton/
---

## 1. 意圖

確保一個類別在整個 JVM 中只存在一個實例，並提供全域存取點。精確地說，是每個 class loader 一個實例：同一個類別被不同的 class loader 載入會是不同的類別，各有各的實例（應用伺服器、OSGi 都會遇到）。

## 2. UML 類圖

```mermaid
classDiagram
    class Singleton {
        -Singleton instance$
        -Singleton()
        +getInstance()$ Singleton
    }
```

## 3. 何時用 / 何時別用

**用**：
- 需要全域唯一狀態的資源管理器（Connection Pool、ConfigRegistry）
- 重量級物件初始化一次即可（載入設定檔、建立 thread pool）

**別用**：
- 帶可變共享狀態的業務邏輯 — 難以測試、造成隱式耦合
- 可以用 DI 容器管理生命週期的場景（Spring 已處理）
- 需要子類化或實作多態的情境

## 4. Java 範例

三種主流寫法，依推薦順序排列。

**Enum 單例（首選）**

```java
public enum AppConfig {
    INSTANCE;

    private final Properties props = new Properties();

    AppConfig() {
        try (var in = getClass().getResourceAsStream("/app.properties")) {
            if (in != null) props.load(in);
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    public String get(String key) {
        return props.getProperty(key);
    }
}
```

Enum 的 JVM 保證讓它天生防止反射攻擊與序列化漏洞。它也不是 eager 的：enum 常數是 static 欄位，在 enum 類別第一次被使用時才初始化（JLS 12.4.1），所以不需要為了延遲建立而改用 Holder。

**Bill Pugh Holder（需要繼承其他類別或非 enum 型別時）**

```java
public final class RegistryService {

    private RegistryService() {}

    private static final class Holder {
        static final RegistryService INSTANCE = new RegistryService();
    }

    public static RegistryService getInstance() {
        return Holder.INSTANCE;
    }
}
```

依賴類別載入機制（class loader 保證 `<clinit>` 的原子性），不需要 `synchronized`，也不需要 `volatile`。`Holder` 在 `getInstance()` 第一次被呼叫時才初始化，所以同樣是延遲建立；選它的理由不在延遲，而在 enum 不能繼承其他類別（隱含繼承 `Enum`），需要單例繼承某個父類別，或要以一般類別的 API 對外提供時，才用 Holder。

**Double-Checked Locking（初始化可能失敗、需要重試時）**

```java
public final class HeavyResource {

    private static volatile HeavyResource instance;

    private HeavyResource() {
        // 模擬昂貴初始化
    }

    public static HeavyResource getInstance() {
        if (instance == null) {
            synchronized (HeavyResource.class) {
                if (instance == null) {
                    instance = new HeavyResource();
                }
            }
        }
        return instance;
    }
}
```

`volatile` 不可省略：它禁止 JIT 將物件發布前的部分初始化指令重排到 `instance = ...` 之後。

選 DCL 而不是 Holder 的理由：Holder 的建立寫在 `<clinit>`，一旦拋出例外，這個類別就被標記為初始化失敗，之後每次存取都是 `NoClassDefFoundError`，再也沒有重試的機會（JLS 12.4.2）；DCL 的建構子失敗時 `instance` 仍是 `null`，下一次呼叫會重試。建立時需要執行期才知道的參數，或要能在測試中重設實例時，也只能用 DCL 這類寫法。

## 5. JDK / Spring 真實案例

| 案例 | 說明 |
|------|------|
| `java.lang.Runtime` | `Runtime.getRuntime()` — Eager Singleton，`Runtime` 類別初始化時建立 |
| `java.util.logging.LogManager` | `LogManager.getLogManager()` — Eager Singleton，`private static final` 欄位在類別初始化時建立，沒有 Holder 類別 |
| Spring `ApplicationContext` | Spring Bean 的 `scope=singleton` 是**容器層**單例，由 IoC 容器管理，與 GoF Singleton（class 層）不同：多個容器可以有多個實例 |

> **GoF Singleton vs Spring Singleton 的本質差異**：GoF 在類別層強制唯一，無法繞過；Spring Singleton 是容器內唯一，可以透過 `new` 繞過，也可以在不同 `ApplicationContext` 中各建一份。

## 6. 與相近 Pattern 的差異

| | Singleton | Monostate | Registry |
|---|---|---|---|
| 實例數量 | 1 | 多個但共享靜態狀態 | 可多個，統一管理 |
| 取得方式 | `getInstance()` | `new` 即可 | `Registry.get(key)` |
| 測試難度 | 難（全域狀態） | 難 | 較易（可替換） |
| 適用 | 重量級全域資源 | 不推薦 | 多種類型的全域實例 |

## 7. 現代 Java 取代方案

在 Spring Boot 應用中，直接讓 Spring 管理 Bean 的生命週期：

```java
@Component  // 預設 scope=singleton
public class ConfigService {
    // Spring 保證容器內唯一，且支援 DI、AOP、測試替換
}
```

若無 DI 框架，Enum Singleton（Effective Java Item 3）是類別層單例的現代標準寫法。

`Cloneable` 介面**不應實作在 Singleton 類別上**——根本不要打開複製的大門，而非覆寫 `clone()` 拋例外（Effective Java Item 13）。

## 8. 參考資料

- GoF Design Patterns (1994), Ch. 3 Creational Patterns
- Effective Java 3rd Ed., Item 3 — Enforce the singleton property with a private constructor or an enum type
- Effective Java 3rd Ed., Item 13 — Override clone judiciously
- Java Concurrency in Practice (Goetz, 2006), §16.2 Publication and the JMM
