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
