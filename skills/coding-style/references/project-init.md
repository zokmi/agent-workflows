# 專案導入 project-init

1. **固定導入基準。** 在目標 Git worktree 核對根目錄、目前分支、HEAD、導入基準與工作樹狀態。保留使用者原有的 staged／unstaged 變更。依專案原有分支流程安排導入。
2. **唯讀盤點。** 從目標工作目錄執行 `coding-style project-init-scan`，記錄專案與套件邊界、C#／TypeScript 命名分布、現有 `.editorconfig` 階層、ESLint flat config 與 lint scripts、是否已有型別感知 ESLint，以及 ignore／生成目錄候選。用實際檔案核對盤點，保留原有排除、編譯及排版設定。
3. **擬稿並請使用者確認。** 提出 `docs/coding-style.md` 的 YAML 與 Markdown 本文，列出團隊決策、來源、理由及範例。團隊預設用 `extends: false` 連同完整命名規則與 exclude 固定基準。選擇繼承時只寫差異。循既有命名分布設定規則，C# 初始嚴重度為 `warning`。確認後才儲存 Markdown 和同步。
4. **同步並比較 C# 排版。** 先執行 `coding-style sync --dry-run` 核對產物與匯入範例，再執行 `coding-style sync` 並檢視 diff。對有 C# 的專案，在一次性專案副本中保留原相對路徑、適用的 EditorConfig 階層與同版 .NET SDK。選一個已有的 C# 檔，以原有設定執行一次 `dotnet format whitespace <檔案目錄> --folder --include <檔名>`，保存輸出檔的位元組。還原該檔至同一份原始內容，在副本套用生成後的 `.editorconfig`，以相同參數再執行一次。兩次均須成功，並比較輸出檔位元組。遇到差異先查明生效的 EditorConfig 段落及原因。缺工具或沒有樣本時記錄原因。核對根目錄 `.eslintcache` 已納入 `.gitignore`，需要時補規則並驗證 `git check-ignore -- .eslintcache`。
5. **另外取得 ESLint 匯入的同意。** 先展示隔離副本中的匯入差異與 ESLint 報告，再請使用者確認，取得同意後才修改實際專案的 ESLint 設定。依 `sync` 輸出選擇匯入方式，沿用既有 TypeScript parser／plugins。僅在既有 ESLint 已提供型別資訊的設定使用 `codingStyleNaming({ typed: true })`。若同時套用布林命名與頂層常數規則，布林前綴優先。
6. **建立既有違規基準線。** 在隔離副本跑實際專案 ESLint 取得導入日期、以規則分組的既有違規檔案與每組數量。於 ESLint flat config 中，在生成的命名區塊之後，僅以仍有既有命名違規的精確檔案路徑把 `@typescript-eslint/naming-convention` 降為 `warn`。用相對於對應設定的檔名，含 glob 特殊字元時按 ESLint 的路徑規則跳脫。原有 ESLint 規則與其嚴重度維持有效，導入過程保留既有違規。基準線上的檔案有新增命名違規時也會產生警告。修正檔案後從清單移出。新檔與搬移到新路徑的檔案維持 `error`，勿以目錄萬用字元擴大例外。
7. **接入專案指令並驗證。** 在根目錄 `AGENTS.md` 加一行指向 `docs/coding-style.md`，沒有 `AGENTS.md` 時改在 `CLAUDE.md` 加入。建議使用者同步既有的其他 AI 指令檔。執行 `coding-style status`、`coding-style sync --check` 和 `coding-style check`，核對規則來源、產物、舊檔警告、新檔錯誤及不受命名降級影響的原有 ESLint error。記錄執行結果與仍須人工追蹤的項目。

無 ESLint 的套件可另外評估導入所需的依賴、設定與工作量。`EnforceCodeStyleInBuild` 與專案 CI 的檢查步驟也留待團隊選擇。
