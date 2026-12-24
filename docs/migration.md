# 指南遷移對照

來源為 2026-12-09 讀取的 `~/.claude/guides/`。技能安裝時會攜帶同目錄的 `references/`。

| 原始檔名 | 新位置 | 適用時機 | 待處理事項 |
| --- | --- | --- | --- |
| `agent-workflow.md` | [開發工作流](../skills/development-workflow/SKILL.md)、[規範](../AGENTS.md)、[hooks](claude-hooks.md) | 新需求、臭蟲、資安及提交前 | 新裝置核對審查技能可用性 |
| `azure-webjob.md` | [azure-webjob.md](../skills/development-workflow/references/azure-webjob.md) | WebJob 日誌、排程、部署診斷 | 在受影響站台核對 Azure 設定 |
| `bdd-browser-testing.md` | [bdd-browser-testing.md](../skills/development-workflow/references/bdd-browser-testing.md) | worktree 瀏覽器驗收 | 核對各環境 BDD 工具、loopback 及登入 |
| `codegraph.md` | [codegraph.md](../skills/development-workflow/references/codegraph.md) | repo 有索引且需查程式 | 在新裝置確認 MCP 或 CLI |
| `design-patterns.md` | [design-patterns.md](../skills/development-workflow/references/design-patterns.md) | 新增／重構 | 依專案現況決定模式 |
| `dto-conversion.md` | [dto-conversion.md](../skills/development-workflow/references/dto-conversion.md) | DTO 欄位轉換 | 依專案序列化與 mapper 設定驗證 |
| `redmine-waf.md` | [redmine-waf.md](../skills/development-workflow/references/redmine-waf.md) | 經授權的 Redmine 寫入 | 確認新裝置的工單指南及站台行為 |
| `security.md` | [security.md](../skills/development-workflow/references/security.md) | 匿名端點、資安修正及審查 | 在各 repo 核對 scanner、SDK 與指令 |
| `testing.md` | [testing.md](../skills/development-workflow/references/testing.md) | 後端與 Angular 邏輯變動 | 依 repo 確認 runner 和設定 |
| `worktree.md` | [worktree.md](../skills/development-workflow/references/worktree.md) | 建立、切換及移除 worktree | 在其他 agent 驗證原生流程 |

## 核對差異

- `~/.codex/AGENTS.md` 的 SQL 規範已納入共用檔。Redmine 本機撰寫指令轉為條件式整合，缺本機指南時依實際可用的 Redmine 技能。RTK、Claude 子代理模型偏好、Orca、Herdr 各自在原環境管理。Claude 選裝的 post-edit 可接替原有排版 hook。
- 原指南要求首次提交前並行做審查，全域 Claude 指令另要求交付前覆核。共用規範保留兩個時點。Hook 觸發範圍見 [核對紀錄](claude-hooks.md)。
- Claude 官方 `code-review` 有安裝紀錄但在全域設定明示停用。Codex 有 `code-review:code-review`，ISO 技能原位於 Claude 使用者技能目錄，v0.2.9 起併入本插件的 `skills/iso27001-secure-code-review/`，兩個 agent 共用。`security-guidance` 提供背景審查，能否獨立叫用 `security-review` 依執行環境確認。
- 第三方套件清單技能原為獨立插件 `third-party-package-report@third-party-package-plugins`（來源 `zokmi/third-party-package-report-skill` v1.2.0），v0.2.11 起以原名 `generating-third-party-package-report` 併入本插件，內容未改。安裝本版後移除舊插件，避免同名技能並存；舊 repo 的 manifest 分發測試不再適用，改由本 repo 的測試核對技能附檔。
- v0.2.12 的第三方套件收集腳本新增 `skipped`、`warnings` 與 NuGet 套件欄位 `resolvedVersions`、`metaUnresolved`。退出碼 1 仍輸出 JSON，請先處理略過的檔案再重跑。退出碼 3 表示未預期錯誤，沒有 JSON，請檢查 stderr。
- ISO 技能 v0.2.10 起報告的 OWASP 編號改用 2025 版（例如 Injection 由 A03 改為 A05），比對新舊報告時需留意編號意義不同。同版另外擴充檢核項（第 4 項加 SSRF，第 5 項加安全事件未記錄與例外 fail-open）並調整風險分級，舊版通過的程式碼重審時可能出現新缺失，原因是檢核範圍變大，不一定是程式碼改變。
- Claude 使用原生 worktree，其他 agent 依其工作區與專案規範。BDD 舊指南提及的未提交本機腳本與舊服務地址已移除，改用實際安裝的 BDD 技能與本輪環境。
- `agent-orchestration`、`/agent_run`、`agent_guard.py` 已停止使用。舊 `agent-workflow` plugin 於 2026-11-18 移除，舊角色及狀態機只供歷史追溯。


## Claude hooks 正式環境切換

1. 在正式安裝前核對目前 Claude 全域與專案設定的重疊項，將結果交使用者確認。舊 `auto-format.js` 的 PostToolUse 排版與新插件的 `post-edit` 重疊。原有提交單號、提交審查、push 審查、worktree 檢查與 `security-guidance` 按各自用途保留。 [Hook 核對紀錄](claude-hooks.md)
2. 取得同意後，先將 `~/.claude/settings.json` 備份為 `~/.claude/settings.json.bak-coding-style`，再移除 `auto-format.js` 的 PostToolUse 設定，保留腳本。
3. 正式發布後，依 README 預覽兩個 agent 的技能升級並核對重跑為 `Unchanged`。確認技能與 CLI 可用後，在每個確認可信任、要啟用 hooks 的工作區執行 `claude plugin install coding-style-hooks@zokmi-workflows --scope local`，並從該工作區開新會話。若先前使用使用者範圍安裝，先以 `claude plugin uninstall coding-style-hooks@zokmi-workflows --scope user` 移除該安裝。 [安裝與驗證](../README.md#插件安裝)
4. 合併後依使用者指示將主 checkout fast-forward 到核准版本，讓全域 `CLAUDE.md` 匯入新版 AGENTS。

## worktree-env-hooks 正式環境切換

1. 核對 `~/.claude/settings.json` 中與插件同用途的舊設定，交使用者確認：SessionStart 的 `prune-angular-webpack-cache.js`、`link-worktree-node-modules.js`，PostToolUse `EnterWorktree` 的 `link-worktree-node-modules.js`，PreToolUse `Bash|PowerShell|ExitWorktree` 的 `worktree-remove-guard.js`。
2. 取得同意後，先將 `~/.claude/settings.json` 備份為 `~/.claude/settings.json.bak-worktree-env`，再執行 `claude plugin install worktree-env-hooks@zokmi-workflows --scope user`，然後移除上述舊設定，保留腳本以便回復。插件 hook 與舊設定不可同時啟用，否則連結與修剪會各執行兩次。
3. 開新會話確認：`/hooks` 列出插件的 SessionStart、PostToolUse、PreToolUse 項目；在任一含 worktree 的專案執行 `node <插件路徑>/hooks/link-node-modules.mjs --dry-run`，結果與舊腳本一致。
4. 回復時解除安裝插件，從備份還原 `settings.json`。

## review-gate-hooks 正式環境切換

1. 核對 `~/.claude/settings.json` 中 PreToolUse `Bash` 的舊設定，交使用者確認：`commit-number-guard.js`、`commit-review-gate.js`（`if: Bash(*git*commit*)`）與 `push-review-guard.js`（`if: Bash(*git*push*)`）。
2. 取得同意後，先將 `~/.claude/settings.json` 備份為 `~/.claude/settings.json.bak-review-gate`，再執行 `claude plugin install review-gate-hooks@zokmi-workflows --scope user`，然後移除上述三項舊設定，保留腳本以便回復。插件 hook 與舊設定不可同時啟用，否則同一次 commit／push 會被問兩次。
3. 開新會話確認 `/hooks` 在 Bash 和 PowerShell 下都列出插件的三支 PreToolUse。於暫存倉庫的新功能分支改檔後，分別用兩種工具執行 `git commit --dry-run -m "#123 測試"`，確認缺審查時被擋下並列出缺項。
4. 全域指令（例如 `~/.claude/CLAUDE.md`）提到舊腳本路徑時，改指向插件。回復時解除安裝插件，從備份還原 `settings.json`。
