---
csharp:
  naming:
    - symbols:
        kinds: [interface]
      style: pascal_case
      prefix: I
      severity: warning
    - symbols:
        kinds: [class, struct, enum, delegate, namespace]
      style: pascal_case
      severity: warning
    - symbols:
        kinds: [method, local_function]
        modifiers: [async]
      style: pascal_case
      suffix: Async
      severity: warning
    - symbols:
        kinds: [method, property, event]
      style: pascal_case
      severity: warning
    - symbols:
        kinds: [field]
        accessibilities: [private]
      style: camel_case
      prefix: _
      severity: warning
    - symbols:
        kinds: [parameter, local]
      style: camel_case
      severity: warning
  exclude: ["**/obj/**", "**/bin/**", "**/*.g.cs", "**/*.g.i.cs", "**/*.Designer.cs", "**/*.generated.cs"]
typescript:
  naming:
    - selector: typeLike
      format: [PascalCase]
    - selector: variable
      types: [boolean]
      format: [PascalCase]
      prefix: [is, has, can, should]
    - selector: variable
      modifiers: [const, global]
      format: [camelCase, UPPER_CASE]
    - selector: variable
      format: [camelCase]
    - selector: [function, method, parameter]
      format: [camelCase]
  exclude: ["**/node_modules/**", "**/dist/**", "**/coverage/**", "**/*.generated.ts", "**/*.d.ts"]
---

# 預設命名規範

## C#

| 對象 | 理由 | 符合 | 需調整 |
| --- | --- | --- | --- |
| 型別、方法、屬性及事件 | 與 .NET 常見命名一致 | `OrderService`、`GetOrder` | `orderService`、`get_order` |
| 介面 | 讓呼叫端辨識契約型別 | `IOrderService` | `OrderService`（介面） |
| 私有欄位 | 在方法內辨識物件狀態 | `_orderStore` | `orderStore`（欄位） |
| 明寫 `async` 的方法及區域函式 | 讓呼叫端從名稱看出非同步意圖 | `GetOrderAsync` | `GetOrder`（非同步方法） |
| 參數與區域變數 | 延續 .NET 的區域識別字慣例 | `orderId` | `OrderId`（參數） |

## TypeScript

| 對象 | 理由 | 符合 | 需調整 |
| --- | --- | --- | --- |
| 類別、介面與型別 | 從名稱辨識型別宣告 | `OrderSummary` | `orderSummary`（型別） |
| 一般變數、函式及參數 | 沿用 JavaScript 的常見慣例 | `orderCount`、`loadOrders` | `order_count`、`LoadOrders` |
| 頂層 `const` | 標示模組範圍的常數宣告 | `MAX_RETRIES`、`maxRetries` | `MaxRetries` |
| 布林變數 | 使名稱可以作為判斷式閱讀 | `isReady`、`hasOrders`、`canRetry`、`shouldRefresh` | `ready`、`isready` |

## 自動檢查範圍

C# 輕量檢查依原始碼中可確定的宣告判斷。沒有 `async` 修飾詞的 `Task` 回傳方法、跨檔案的符號關係與框架要求的特殊命名，由團隊在審查時依契約確認；完整檢查可由 `dotnet format` 補查支援的樣式診斷。[.NET 命名規則](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/style-rules/naming-rules)

TypeScript 由型別感知 ESLint 檢查可推論的布林型別；輕量檢查只涵蓋可從宣告確定是布林的情形。變數名稱是否準確描述業務語意，以及外部介面是否允許改名，仍由團隊審查。[typescript-eslint 命名規則](https://typescript-eslint.io/rules/naming-convention/)

## 決策紀錄

- C# 初始嚴重度採警告，便於團隊逐步調整既有程式碼。
- TypeScript 布林變數先套用布林前綴。型別感知 ESLint 先檢查型別條件，再檢查頂層 `const` 的允許格式（camelCase 或 UPPER_CASE）。
- 建置輸出與生成檔從命名檢查排除。團隊可在專案規則記錄額外的排除路徑與理由。
