---
name: coding-style
description: 載入及檢查 C# 與 TypeScript 的命名規範，初始化個人規範、同步專案產物，或在既有 Git 專案逐步導入規範時使用。
---

# 程式碼風格

從目標工作目錄執行 `node "<本技能目錄>/bin/coding-style.mjs" <命令>`。以下用 `coding-style` 表示這個完整指令。CLI 需要 Node.js 20 以上。請從自身安裝來源定位技能目錄，並依下列工作流程使用 CLI。

實作前讀取 Git 根目錄的 `docs/coding-style.md`，用 `coding-style status` 確認有效規則及其來源。通用模式使用內建與個人規範，由輕量檢查器辨識可確定的宣告。專案模式同時使用專案現有的 ESLint 檢查及適用規範。

| 操作 | 命令與用途 |
| --- | --- |
| `init` | 以問答建立或更新個人規範。先核對要寫入的路徑，再請使用者回答是否寫入、C# 命名嚴重度與私有欄位前綴。現有檔案只更新確認的設定。 |
| `status` | 唯讀列出模式、規範檔、各規則的來源與行號，以及產物同步狀態。 |
| `check [檔案…] [--full] [--json]` | 讀取工作目錄版本。省略檔名時，檢查已暫存、未暫存及未忽略新檔的聯集。非 Git 目錄須明確指定檔案。使用 `--` 傳入以連字號開頭的檔名。加 `--full` 時另用 `dotnet format` 補查可執行的樣式診斷。 |
| `sync [--check\|--dry-run]` | 根據專案規範更新根目錄 `.editorconfig` 的受管理區塊及既有 flat config 旁的 `eslint.naming.generated.js`。先用 `--dry-run` 預覽，再執行 `sync`。以唯讀的 `--check` 驗證產物和規範一致。ESLint 匯入依 CLI 印出的相容範例另行加入。 |
| `project-init` | 由 agent 執行 [專案導入流程](references/project-init.md)。前端預設導入專案本機固定版本的 Prettier。透過唯讀 CLI `project-init-scan` 盤點，並在寫入規範及修改 ESLint 匯入前分別取得確認。 |

`check` 的結束碼 0 代表成功或僅警告，1 代表發現 error，2 代表用法、設定或執行錯誤。`sync --check` 用 1 表示產物需同步。讀取輸出中的工具略過或失敗說明，交付時據實記錄檢查範圍。正式審查前執行 `check`，處理 error 後重跑並確認同步。Claude 選裝的提交閘門依索引檢查，請在提交前核對暫存差異。

## 規範來源

`內建預設 → ~/.config/agent-workflows/coding-style.md → <Git 根>/docs/coding-style.md`

同鍵由右側覆寫，其餘規則合併。設定 `CODING_STYLE_USER_FILE` 可指定個人規範路徑。團隊專案預設在 frontmatter 設 `extends: false` 並列出完整規則及排除清單。確認採繼承時，專案檔只列差異。沿用 [內建規範範例](references/default-coding-style.md) 的結構。Frontmatter 僅接受受支援的欄位、兩格空白縮排、純量及指定層級的對映和清單。Glob 建議加引號。錨點、別名、標籤、多行純量與行內物件均會報錯。Markdown 本文記錄規則理由和決策。
