---
name: workflow-config
description: 在 Claude Code 和 Codex 之間比對、預覽、同步及回復共用開發規範，核對舊 checkout 引用，保留個人偏好與 SQL 例外。
---

# 共用規範管理

在兩端從本技能安裝位置執行 `node "<技能目錄>/bin/workflow-config.mjs" <命令>`，使用 Node.js 20 以上。預設讀取家目錄下的 `.claude/CLAUDE.md` 和 `.codex/AGENTS.md`。隔離測試可加 `--home <既有且可信任的絕對目錄>`。只在本人控制的本機目錄使用，先停止其他寫入程式。

1. 執行 `status` 或 `compare`。兩者共用 JSON 報告，`version` 是[同包政策](references/AGENTS.md)的 SHA-256，`aligned` 表示兩端均已採用本版。核對兩端狀態與 `localSql`。若有既存 `sql-data-preservation` 區塊，即使引用共用政策也先按控制項檢查全表清除、授權、警告、規避手法、空表與非空表、THROW、交易回復、保留、重跑與追溯。缺少要求或出現可疑放寬語句時以 `conflict` 阻擋兩端同步，用 `compare` 查看 `sqlIssues`（`unverified` 表示無法核對完整版本，須人工判讀）。只接受本版完整 SQL 章節（可省章節標題）或已知舊版完整條文，其他寫法即使更嚴格也會阻擋，須人工核對。通過後保留整段且略過共用 SQL 章節，須另行確認例外至少同樣嚴格。區塊外的私人設定與其他重複規則不會改動。
2. 執行 `sync --dry-run`，核對 `changes` 和政策本文。對可管理的目標，`diff.added` 和 `diff.modified` 列出新版一、二級標題，位置變動亦算修改。`diff.removed` 只列舊版自 1 起的章節序號，不回顯私人標題與本文。引用、已內嵌或衝突的目標沒有寫入計畫，不產生 diff。未管理為 `missing`，將追加區塊。完整舊版為 `outdated`，只更新 `workflow-config` 標記間的政策。`current` 或 Claude 已透過單行 `@~/.../agent-workflows/AGENTS.md` 引用同版的 `imported` 均維持原狀。未標記的完整同版政策顯示為 embedded，同標題異版須人工合併。只比對家目錄內符合此格式的引用，不追蹤多層引用或遠端 Git。`stale-import`、`unverified-import`、`conflict` 均阻擋同步。先人工核對 checkout、破損標記或手動修改，再預覽。
3. 取得寫入授權後執行 `sync`。保存回傳的 `backup` 識別碼，重跑 `compare` 並開新會話。只在有變更時備份原文到 `~/.workflow-config/<識別碼>.json`，此目錄含私人資料，不可提交或上傳。兩端逐檔替換，遇錯嘗試還原已寫入項目。中斷後先檢查現況與備份。
4. 需要回復時只用本人保存的識別碼。先執行 `rollback --backup <識別碼> --dry-run`，核對清單並取得授權後移除 `--dry-run` 執行。同步後再編輯過的檔案會阻擋回復。原本不存在的檔案會移除，目錄與備份保留。

結束碼 0 表示命令完成，唯讀健檢須另看 `blocked` 與 `aligned`。結束碼 2 表示參數、路徑、讀寫或衝突錯誤。只接受一般 UTF-8 指令檔，單檔上限 1 MiB。不處理外掛啟停、Hook、代理記憶和專案指令。

## 插件更新後

在新版執行 `agent-roster compare`，其 `workflowConfig` 與本技能共用唯讀判斷。遇到 `preview-sync` 先跑 `node bin/workflow-config.mjs sync --dry-run`，確認備份與授權才同步，再重跑健檢。遇到 `inspect` 先查私人修改、匯入來源或讀取失敗，不覆蓋原檔。
