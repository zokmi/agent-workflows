# Claude hooks 核對紀錄

2026-12-09 核對全域 `settings.json`、對應 JavaScript 與已啟用的 `security-guidance` 2.0.23。各 agent 執行 [共用審查要求](../AGENTS.md)。

| 來源 | 觸發 | 實際檢查與差異 |
| --- | --- | --- |
| `commit-number-guard.js` | PreToolUse，Bash，`if: Bash(*git*commit*)` | 分支末段為可帶 # 的 1～6 位純數字時，比對訊息開頭單號。不同或缺少會 ask。無分支單號但訊息有單號時附提醒並放行，兩邊皆無時 ask。無法解析訊息（如 `-F`、`--no-edit`）不介入。 |
| `commit-review-gate.js` | 同上 | 只對 `feature/*` 與符合 `^\d+(?:$|[-_])` 的分支檢查。從本對話第一次辨識到改檔起，辨識三項審查的 Skill 呼叫或 slash 指令；缺項 deny。熱修與 BDD 審核仍由共用規範要求。 |
| `push-review-guard.js` | PreToolUse，Bash，`if: Bash(*git*push*)` | 掃最後一次辨識到的改檔後有無 `code-review`，`hotfix/*` 另查 `security-review`，缺少 ask。排除刪除、`--tags` 及 `--dry-run` 等已辨識形式。 |
| `worktree-remove-guard.js` | PreToolUse，`Bash\|ExitWorktree`，程式內判斷是否 remove | 比較 worktree 中被忽略的 `.bdd/`、`.superpowers/` 檔案在主 checkout 是否存在且大小相同。遇缺件或大小不同以 exit 2 擋下。同大小異內容仍需人工比對。 |
| `security-guidance` | SessionStart 初始化、UserPromptSubmit、PostToolUse、Stop | 改檔工具後做樣式提示。符合 matcher 與 if 的 Bash／PowerShell commit、push 及 Bash `gt` 可啟動操作後的背景審查。全域 `ENABLE_STOP_REVIEW=0` 停用停止時的審查；`ENABLE_COMMIT_REVIEW` 預設開啟，仍受插件內部條件與環境影響。 |

Commit gate 對子代理 commit、未辨識改檔、讀不到 transcript、明確略過前綴及錯誤有放行條件。略過限使用者明確授權。兩個審查 hook 辨識 Edit／Write／MultiEdit／NotebookEdit、可寫 Task／Agent 與 Workflow；審查期間的 Task／Agent 例外由 transcript 推斷。Shell 直接改檔可能漏掉。呼叫訊號涵蓋整個對話，未確認審查完成、候選版本或發現處置。命令解析可用字面 `-C`，不展開 shell 變數，也不模擬 `cd` 後 CWD。

新增開發 hook 時加 matcher 或 `if`；目前 worktree guard 遇 Bash 仍會啟動程序後才判斷子命令。移植須核對事件、工具名、transcript、權限決策及路徑的差異。可先依候選版審查證據做人工閘門。原 hook 測試可在來源機執行 `node --test ~/.claude/hooks/commit-review-gate.test.js`。


## coding-style-hooks 選裝行為

前端排版使用前端套件或工作區內精確安裝的 Prettier。請先完成專案導入，設定適用的 `.prettierrc` 與 `.prettierignore`。 [Prettier 導入步驟](../skills/coding-style/references/project-init.md#前端預設使用-prettier)

只在確認可信任的工作區從其目錄以 `--scope local` 選裝插件。命令型 hooks 以本機帳號權限在 Claude 的 Bash 沙箱外執行。`claude -p` 與 Agent SDK 不會顯示工作區信任提示。啟用前請確認專案、工具及其設定均可信任，包括已安裝的 ESLint、Prettier 及 .NET 工具。C# 提交檢查在暫存快照中執行 .NET 還原，可能連線至已設定的套件來源。 [工作區信任](https://code.claude.com/docs/en/hooks#workspace-trust) · [Bash 沙箱範圍](https://code.claude.com/docs/en/sandboxing#what-runs-outside-the-sandbox) · [插件安裝範圍](https://code.claude.com/docs/en/plugins/cli-reference#plugin-install)

Hook 以 Claude 啟動目錄為基準，在 Git 工作區內也涵蓋同一儲存庫登記的 worktree。`git -C` 指向另一個儲存庫時略過檢查，指回同一工作根時仍適用提交檢查。

| Hook | 觸發 | 範圍 |
| --- | --- | --- |
| `post-edit.mjs` | PostToolUse，`Edit\|Write\|MultiEdit` | 使用專案已安裝的 Prettier 排版，C# 用 `dotnet format whitespace`。只檢查 C# 新增或修改行的命名。專案模式對適用的 TypeScript／HTML 執行 ESLint，通用模式用輕量命名檢查。診斷回饋於工具結果。 |
| `commit-gate.mjs` | PreToolUse，Bash，`if: Bash(*git*commit*)` | 專案模式由索引檢查版控規範、已暫存產物與程式碼。檢出確認的 error 或同步漂移時拒絕提交，warning 只回報。C# 提交檢查適用主對話；有 `agent_id` 的子代理與隊友略過 C# 檢查，仍檢查適用的 TypeScript、HTML 和同步。 |

索引缺少專案規範時以通用模式放行。專案模式即使沒有相關的已暫存程式碼，也會核對產物。工具缺少、逾時、設定或快照無法讀取時回報未完成的檢查。其餘檢查若已確認有 error 或同步漂移，仍會拒絕。`git commit -a`、指定路徑、互動式提交，或在同一指令先更新索引再提交等形式，當次放行並提示改成分開暫存及提交。先用 `git diff --cached` 核對候選，再用一般 `git commit` 讓索引檢查生效。

編輯後的 ESLint 快取位於當前 Git worktree 根的 `.eslintcache`，即使多個 worktree 共用依賴也各自建立快取。首次導入時檢查此路徑已加入 `.gitignore`。安裝時依正式切換步驟移除重疊的 `auto-format.js` 設定。 [正式環境切換](migration.md#claude-hooks-正式環境切換)
