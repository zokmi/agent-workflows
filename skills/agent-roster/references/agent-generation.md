# 4. 產生

1. 從技能根目錄讀取 `references/templates/<範本>.md`，依 [catalog.md](catalog.md) 的佔位符表填值，移除所有未填的佔位符。完成的檔案不得殘留 `{{`。
2. 專案層級範本只能填入探測得到且附 repo 內路徑佐證的事實。探測不到的檢查項整項刪除，不得以其他專案的經驗補上。
3. 唯讀範本以 `tools` 白名單排除 Edit、Write、NotebookEdit 與寫入型 MCP 工具。範本保留 Bash 以讀取 Git 差異與執行測試，Bash 仍能改檔，只靠本文約束。向使用者說明時，稱為「不授予檔案寫入工具」，不要稱為完全唯讀。含 Bash 的範本不符合[一般或資安替代審查的嚴格唯讀要求](review-capabilities.md#審查能力與會話時效)。
4. 輸出語言與 `model` 依使用者的全域或專案指令。沒有指定時，語言沿用對話語言，並省略 `model` 行。
5. 產出不得含憑證、真實客戶資料、工單內文、主機位址或個人信箱。
6. `{{PROJECT_NAME}}`、`{{SCOPE_PATHS}}` 等會進入 frontmatter 的值，移除冒號接空白、井號與開頭的括號或引號；無法改寫時，以雙引號包住整個 description 並跳脫內部引號。
7. 準備安裝至 Claude Code 時，先把候選檔寫到暫存目錄，檔名為 `<name>.md`。依序執行 `agent-roster stamp <候選檔>`、`agent-roster validate <候選檔>`；validate 未通過就修正後重新蓋章，不得進入預覽。validate 會擋下 `name`、`description`、`tools`、`model` 以外或重複的 frontmatter 行、含引號或反斜線的 `tools`，以及唯讀範本缺少 `tools` 或含白名單以外工具的情況。唯讀範本只允許 Read、Grep、Glob、Bash、LSP、WebFetch、WebSearch，以及名稱含讀取動詞且不含寫入動詞的 MCP 工具。再用 `agent-roster status <候選檔> <目的地>` 取得狀態。status 以退出碼 1 表示 Newer 或 Conflict，串接指令時不可忽略。
