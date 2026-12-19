# 工作樹與發布檢查

兩端在目標倉庫執行 Node.js 20 以上版本，將以下檔名換成技能目錄下的實際路徑。工具不自動提交、刪除、合併、推送或改動遠端。結束碼 0 代表所列條件符合，1 表示有阻擋，2 表示資料或執行錯誤。

## 獨立工作樹

1. 依 [整合檢查](git-integration.md) 核對起點、分支名、既有工作樹、忽略規則與授權，以宿主或 Git 建立。進入新工作樹執行 `node bin/worktree.mjs start origin/develop codex/example`，核對預期分支及起始 SHA。基準須為明確本機或遠端追蹤分支。
2. 整合後先更新目標 ref。從要移除的工作樹執行 `node bin/worktree.mjs finish origin/develop codex/example`。核對祖先關係、主工作樹、鎖定、合併操作、索引隱藏項、修改、新檔、忽略檔及私人交接、審查證據。squash 或 cherry-pick 需另比對實際內容。
3. 依 [工作樹證據保存](worktree.md) 執行 list 和 audit。另查空目錄、junction、子模組及自訂私有檔，保存證據並核對雜湊。只在核實未結 PR、使用者授權和實際狀態後，從主工作樹移除指定工作樹，以 `git branch -d` 清理已併分支。刪除遠端前核對來源 SHA 並限定該 ref 的 lease。不得用強制移除掩蓋警告。

## agent-workflows 發布

此檢查對應本專案 GitHub Actions 的 Verify and publish。先依 [推送檢查](git-push.md) 取得分階段授權，核對遠端、帳號、更新分支與標籤，確認六份 manifest 與版本說明。先完成審查與測試，用功能分支最後已審提交的完整 SHA 貫穿各階段。執行 `node bin/release-check.mjs <階段> <v版本> <已審SHA> <run編號> [PR編號]`，從 GitHub.com origin 以 gh 唯讀取得狀態。

| 階段 | 核對對象 | 通過後依授權執行 |
| --- | --- | --- |
| develop | 功能分支到 develop 的草稿 PR、同一 head 的七項驗證 | 轉正式，鎖定 head SHA 合併 |
| main | develop 到 main 的 PR、相同已審樹與七項驗證 | 轉正式，鎖定 head SHA 合併 |
| tag | main 合併提交的 push 驗證、本機無同名 tag | 再查遠端 tag 未存在，僅推對應提交的指定標籤 |
| published | 標籤指向 main，七項驗證及 release 均成功 | 核對正式 Release、下載兩種封裝並比對 SHA256SUMS.txt，再更新插件及驗證會話 |

每次合併後重新 fetch。僅前兩階段傳入 PR 編號。確認 run 確屬該 PR 和目前基準、分支保護與必要審查皆符合；來源或基準變動就重驗。工具核對指定 run，不彙整其他 workflow。失敗先看日誌，確認可重試才重跑，保留 runner 架構。省略編號時可從標準輸入提供可信任快照，欄位同 `gh run view --json workflowName,headSha,headBranch,status,conclusion,event,jobs`，PR 階段另在 pr 欄位附 `gh pr view --json number,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,state`，並在頂層附 Actions run API 的 `pull_requests` 原始關聯。編號、來源提交或當時的基準分支及 SHA 不符，或缺少關聯，均以 `run-pr` 阻擋。離線快照不能證明遠端目前狀態。
