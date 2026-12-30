# 工作樹與發布檢查

兩端在目標倉庫執行 Node.js 20 以上版本，將以下檔名換成技能目錄下的實際路徑。預設唯讀。只有 ci-watch 明確指定重試時會向 GitHub 送出重跑請求。結束碼 0 代表所列條件符合，1 表示有阻擋，2 表示資料或執行錯誤。

## 獨立工作樹

1. 依 [整合檢查](git-integration.md) 核對起點、分支名、既有工作樹、忽略規則與授權，以宿主或 Git 建立。進入新工作樹執行 `agent-workflows worktree start origin/develop codex/example`，核對預期分支及起始 SHA。基準須為明確本機或遠端追蹤分支。
2. 整合後先更新目標 ref。從要移除的工作樹執行 `agent-workflows worktree finish origin/develop codex/example`。核對祖先關係、主工作樹、鎖定、合併操作、索引隱藏項、修改、新檔、忽略檔及私人交接、審查證據。squash 或 cherry-pick 需另比對實際內容。
3. 依 [工作樹證據保存](worktree.md) 執行 list 和 audit。另查空目錄、junction、子模組及自訂私有檔，保存證據並核對雜湊。只在核實未結 PR、使用者授權和實際狀態後，從主工作樹移除指定工作樹，以 `git branch -d` 清理已併分支。刪除遠端前核對來源 SHA 並限定該 ref 的 lease。不得用強制移除掩蓋警告。

## agent-workflows 發布

此檢查對應本專案 GitHub Actions 的 Verify and publish。先依 [推送檢查](git-push.md) 取得分階段授權，核對遠端、帳號、更新分支與標籤，確認六份 manifest 與版本說明。先完成審查與測試，用功能分支最後已審提交的完整 SHA 貫穿各階段。執行 `agent-workflows release-check <階段> <v版本> <已審SHA> <run編號> [PR編號]`，從 GitHub.com origin 以 gh 唯讀取得狀態。

| 階段 | 核對對象 | 通過後依授權執行 |
| --- | --- | --- |
| develop | 功能分支到 develop 的草稿 PR、同一 head 的五項驗證 | 轉正式，鎖定 head SHA 合併 |
| main | develop 到 main 的 PR、相同已審樹與五項驗證 | 轉正式，鎖定 head SHA 合併 |
| tag | main 合併提交的 push 驗證、本機無同名 tag | 再查遠端 tag 未存在，僅推對應提交的指定標籤 |
| published | 標籤指向 main，五項驗證及 release 均成功 | 核對正式 Release、下載兩種封裝並比對 SHA256SUMS.txt，再更新插件及驗證會話 |

每次合併後重新 fetch。僅前兩階段傳入 PR 編號。確認 run 確屬該 PR 和目前基準、分支保護與必要審查皆符合；來源或基準變動就重驗。工具核對指定 run，不彙整其他 workflow。失敗先看日誌，確認可重試才重跑，保留 runner 架構。省略編號時可從標準輸入提供可信任快照，欄位同 `gh run view --json workflowName,headSha,headBranch,status,conclusion,event,jobs`，PR 階段另在 pr 欄位附 `gh pr view --json number,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,state`，並在頂層附 Actions run API 的 `pull_requests` 原始關聯。編號、來源提交或當時的基準分支及 SHA 不符，或缺少關聯，均以 `run-pr` 阻擋。離線快照不能證明遠端目前狀態。

### macOS ARM64 手動驗證與重試

PR、main 及版本標籤自動執行 Ubuntu 和 Windows 的 verify、verify-core 及 verify-claude。在 Actions 選 Verify and publish → Run workflow 可手動加入兩項 macOS ARM64 驗證。手動執行不發布，也不能取代 PR 或 push 驗證。舊版含 macOS 的執行紀錄仍核對完整七項。

在 zokmi/agent-workflows 執行 `agent-workflows ci-watch <run編號> <該次完整head SHA>`。預設只查一次。加 `--wait` 每 30 秒查詢一次，最多約一小時。等待中不取消、不改 runner。經使用者授權重試才加 `--retry-capacity`。若僅 macos-latest 被取消、沒有取得 runner、沒有執行步驟、GitHub 同時註明未取得 hosted runner 和 ARM64 容量不足，且其他必要工作成功，才重跑失敗工作。最多到第 3 輪，含先前手動重跑。除 PR 與 main push 外，重跑可能連帶正式發布，須確認已有發布授權並另加 `--allow-release`，否則回傳 inspect。

只有 success 回傳 0，仍須用 release-check 核對該階段。waiting、submitted、capacity、timeout、changed 和 inspect 回傳 1，分別代表進行中、已送重跑、確認容量受限、等待到期、輪次變更及須查日誌。查詢錯誤回傳 2。未提供容量證據、實際步驟失敗或手動取消均不可當成容量重試。

### 版本切換與舊快取檢查

切換前備份設定、排程、Hook 及舊版，盤點所有專案與外部工具。切換後確認兩端新版可用，再以新的快照逐端檢查。以下從 development-workflow 技能目錄執行，將專案、插件及遞增的穩定版號換成實際值。

```powershell
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path 'C:\work\demo').Path
$tasks = New-TemporaryFile
$plugins = New-TemporaryFile
try {
  $actions = @(foreach ($task in (Get-ScheduledTask -ErrorAction Stop)) {
    foreach ($a in $task.Actions) {
      if (!$a.Execute) { throw '需另查非執行檔類型的排程' }
      "$($a.Execute) $($a.Arguments) $($a.WorkingDirectory)"
    }
  })
  # 確認目前帳號能列出相關排程後才標記 complete
  @{complete=$true; actions=$actions} | ConvertTo-Json -Depth 4 | Set-Content $tasks.FullName -Encoding utf8
  codex plugin list --json | Set-Content $plugins.FullName -Encoding utf8
  if ($LASTEXITCODE) { throw '插件清單取得失敗' }
  $common = @('--project',$project,'--plugin','agent-workflows@zokmi-workflows','--from','0.2.29','--to','0.2.30','--tasks',$tasks.FullName)
  agent-workflows cleanup-check --agent claude @common
  if ($LASTEXITCODE) { throw 'Claude Code 待確認' }
  agent-workflows cleanup-check --agent codex @common --codex-plugins $plugins.FullName
  if ($LASTEXITCODE) { throw 'Codex 待確認' }
} finally {
  Remove-Item -LiteralPath $tasks.FullName,$plugins.FullName
}
```

快照含私人命令，只留本機。其他平台自行盤點 cron、launchd 等，提供 UTF-8 JSON `{"complete":true,"actions":[]}`，actions 每項含完整命令、參數及工作目錄，確定沒有排程才可留空。清單不完整時設 complete 為 false。

檢查標準家目錄與指定專案的 Claude 設定、Codex config.toml、hooks.json、指令文件，以及目標插件 manifest 和 hooks/hooks.json。其他工具、包裝腳本及額外設定逐檔加 `--extra <檔案>`，多專案逐一重跑。僅比對靜態 plugins/cache/市場/插件/版本 路徑，跨端相同後綴也會提示。另查動態拼接、別名、非標準快取及執行中程序。

退出碼 2 表示參數錯誤，1 表示有參照或證據不足，依 blockers 逐一查明再重跑。工具已自動清除舊版時，source 缺失須另行確認。0 及 ready=true 僅代表指定範圍通過。預設不移動檔案，實際清理仍須取得授權、核對備份及重新確認版本和路徑。

### 使用中的舊版及可復原清理

預設只檢查，scope=static 不能作為執行移動的授權。兩端均會檢查舊版 .in_use 目錄的 PID 檔，以訊號 0 查詢存活，不終止程序。markers 回報 active、stale 數量。存活、標記格式錯誤、查詢權限不足時先處理 in-use 或 usage-unknown。PID 重用可能保守阻擋。先正常關閉舊會話，不直接刪除標記。

若要移出快取，在前述 try 內沿用 $common。另傳 --processes 指向本機 UTF-8 JSON，含 complete 布林、checkedAt（UTC ISO 含毫秒）、commands（逐條完整命令與工作目錄字串）。先核對所有相關程序與外部工具，無法確認完整性時將 complete 設為 false。不可將私人程序清單提交或外傳。可在 Windows 以 Get-CimInstance Win32_Process 盤點，其他平台以 ps 配合工作目錄資訊核對。五分鐘內重新擷取快照，關閉可能啟用舊版的工作。Claude 舊版還須有宿主留下的 .orphaned_at。無法讀取、參照舊路徑或未標記時一律停下。程序快照由操作者提供，不保證沒有新啟動的程序。

```powershell
# 在 development-workflow 技能目錄執行，$processFile 指向已核對的本機程序快照
agent-workflows cleanup-check --agent claude @common --processes $processFile
agent-workflows cleanup-check --agent codex @common --codex-plugins $plugins.FullName --processes $processFile
```

只有 ready=true 且 scope=processes 會提供 digest。備份、核對復原方案且取得該端該版明確授權後，以相同參數加上 --quarantine --expect <該端預覽摘要>。摘要綁定舊版檔案、實際讀取的證據路徑與內容。更換快照或設定後須重新預覽。工具重查安裝、路徑、參照與摘要，成功回傳 quarantined=true，將指定版本搬至家目錄下 .claude/plugins/quarantine/<摘要> 或 .codex/plugins/quarantine/<摘要>，不永久刪除。校驗期間若有並行寫入應暫停並重新預覽。復原時先停止相關會話，核對原始市場、插件及版本，確認原位置不存在，再將隔離目錄移回原位置。操作後移除私人快照。
