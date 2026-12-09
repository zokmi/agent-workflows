# 子代理範本清單

| 範本 | 層級 | 觸發條件（任一即可） | 核心能力 | 版本 |
| --- | --- | --- | --- | --- |
| readonly-auditor | 使用者 | 已啟用 BDD 審核類技能；工作流要求獨立唯讀審核，或缺少審查技能時需要等效的獨立審查 | Read、Grep、Glob、Bash | 1 |
| screenshot-verifier | 使用者 | 已啟用工單整合，且其指示要求上傳截圖前由唯讀子代理核對；工作流會交付驗收截圖 | 可讀圖片的 Read | 1 |
| sdd-implementer | 使用者 | 可叫用 `superpowers:subagent-driven-development` | 寫檔、Bash | 1 |
| sdd-reviewer | 使用者 | 同上 | Read、Grep、Bash | 1 |
| backend-guard | 專案 | 多個 Web API 共用服務層，或有集中的例外對應、限流政策、擁有者隔離規則 | Read、Grep、Bash | 1 |
| frontend-parity-checker | 專案 | 兩個以上不共用元件庫的前端應用，各自維護同名的 services、models 或 shared | Read、Grep、Bash | 1 |
| sql-script-reviewer | 專案 | 有手寫 SQL 腳本目錄，且專案指令或 `AGENTS.md` 定有 SQL 慣例或資料保留規則 | Read、Grep、Bash | 1 |

修改範本時，同時調高本表與範本管理標記中的版本號，已產生的子代理才會判為 WouldUpdate。

## 工具選擇

- 有程式索引工具（例如 codegraph、LSP）時，加入唯讀範本的工具清單。
- 工單 MCP 只給 readonly-auditor 讀取類工具（取得、列出、搜尋），任何範本都不給寫入類工具。`agent-roster validate` 以白名單強制：唯讀範本的 MCP 工具名稱必須含 get、list、search、read、find、fetch、explore、lint、inspect、describe 之一，且不得含 query、execute、run、download、create、update 等寫入或可能寫入的動詞；名稱看似讀取但實際能寫入的工具，不要放進唯讀範本。
- 只有名稱為 `sdd-implementer` 且由同名範本產生的子代理可略過唯讀工具檢查。
- sdd-implementer 不限制工具，改在本文禁止提交、推送與寫入外部系統。

## 佔位符

| 佔位符 | 內容 |
| --- | --- |
| `{{NAME_PREFIX}}` | 專案層級範本的名稱前綴，例如 `shop-`。取 Git 根目錄名稱轉小寫，非 `a-z0-9` 的字元改成連字號，合併連續連字號並去除頭尾，最後加上 `-`。結果為空（例如目錄名稱全為中文）時，請使用者提供英數短名 |
| `{{PROJECT_NAME}}` | 專案顯示名稱，取自專案指令或根目錄名稱 |
| `{{READONLY_TOOLS}}` | 逗號分隔的唯讀工具，基本為 `Read, Grep, Glob, Bash`，再加上可用的程式索引工具 |
| `{{OPTIONAL_MCP_TOOLS}}` | 以 `, ` 開頭的額外唯讀 MCP 工具；沒有時留空 |
| `{{MODEL_LINE}}` | `model: <模型>` 整行；沒有指定模型時連同換行一起移除 |
| `{{OUTPUT_LANGUAGE}}` | 回報語言，例如「繁體中文（zh-TW）」 |
| `{{INSTRUCTION_FILES}}` | 子代理開始前要讀的專案指令檔，以頓號分隔 |
| `{{SCOPE_PATHS}}` | 觸發此子代理的目錄或專案清單 |
| `{{CHECKS}}` | 編號清單；每項格式為「標題：規則。檢查方式：…。依據：`路徑:行號`」 |
