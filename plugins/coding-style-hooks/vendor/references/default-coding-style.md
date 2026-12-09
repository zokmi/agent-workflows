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

# 預設程式碼規範

## 共通規範

- 以名稱表達業務語意，異動外部契約前先核對呼叫方。公開介面及欄位的說明依專案規範撰寫。
- YAML 依語言套用規則。`typescript` 同樣適用於 Node.js 後端。團隊可在本文記錄工具、例外及其理由。
- C# 與 TypeScript 的命名檢查排除建置輸出與生成檔。新增排除路徑時記錄範圍與理由。

## 前端

以專案本機固定版本的 Prettier 排版，沿用專案的 `.prettierrc` 與 `.prettierignore`。以 ESLint 檢查已有的專案規則。

### TypeScript 命名

| 對象 | 理由 | 符合 | 需調整 |
| --- | --- | --- | --- |
| 類別、介面與型別 | 從名稱辨識型別宣告 | `OrderSummary` | `orderSummary`（型別） |
| 一般變數、函式及參數 | 沿用 JavaScript 的常見慣例 | `orderCount`、`loadOrders` | `order_count`、`LoadOrders` |
| 頂層 `const` | 標示模組範圍的常數宣告 | `MAX_RETRIES`、`maxRetries` | `MaxRetries` |
| 布林變數 | 使名稱可以作為判斷式閱讀 | `isReady`、`hasOrders`、`canRetry`、`shouldRefresh` | `ready`、`isready` |

型別感知 ESLint 先套用布林前綴，再判斷頂層 `const` 的允許格式。

TypeScript 由型別感知 ESLint 檢查可推論的布林型別；輕量檢查只涵蓋可從宣告確定是布林的情形。變數名稱是否準確描述業務語意，以及外部介面是否允許改名，仍由團隊審查。[typescript-eslint 命名規則](https://typescript-eslint.io/rules/naming-convention/)

## 後端

公開 API 與 DTO 欄位異動前核對外部契約。DTO 欄位層級轉換集中於宣告式轉換器或共用 mapper。

### C# 命名

| 對象 | 理由 | 符合 | 需調整 |
| --- | --- | --- | --- |
| 型別、方法、屬性及事件 | 與 .NET 常見命名一致 | `OrderService`、`GetOrder` | `orderService`、`get_order` |
| 介面 | 讓呼叫端辨識契約型別 | `IOrderService` | `OrderService`（介面） |
| 私有欄位 | 在方法內辨識物件狀態 | `_orderStore` | `orderStore`（欄位） |
| 明寫 `async` 的方法及區域函式 | 讓呼叫端從名稱看出非同步意圖 | `GetOrderAsync` | `GetOrder`（非同步方法） |
| 參數與區域變數 | 延續 .NET 的區域識別字慣例 | `orderId` | `OrderId`（參數） |

C# 初始嚴重度採警告，便於團隊逐步調整既有程式碼。

C# 輕量檢查依原始碼中可確定的宣告判斷。沒有 `async` 修飾詞的 `Task` 回傳方法、跨檔案的符號關係與框架要求的特殊命名，由團隊在審查時依契約確認；完整檢查可由 `dotnet format` 補查支援的樣式診斷。[.NET 命名規則](https://learn.microsoft.com/en-us/dotnet/fundamentals/code-analysis/style-rules/naming-rules)

## 資料庫

- 記錄專案使用的 SQL 方言、縮排、關鍵字大小寫，以及表、欄位和索引的命名慣例。沿用既有資料庫物件名稱及契約。
- SQL migration 依專案 `AGENTS.md` 的資料保留要求審查，驗證適用的首次建立、空舊表升級、非空舊表資料保留與回滾，以及升級後重跑。
- SQL 排版、命名和 migration 驗收依專案流程核對。`coding-style check` 的自動命名檢查涵蓋 C# 和 TypeScript。
