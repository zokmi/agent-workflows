# 提交與推送

Claude Code 與 Codex 都從 [delivery-review](../../delivery-review/SKILL.md) 的候選輸出讀取 `branchPolicy.issue`。分支末段接受 1～6 位數字，可帶前置 # 及以連字號或底線分隔的說明。例如 `6587-grid`、`feature/#6587_fix`、`hotfix/6587` 均對應 `#6587`。八位日期、年/月/日以連字號或底線分隔的日期、版本號或無法判定時不得猜測。單號與風險分開判定，`codex/6587-grid` 可取得編號，若屬新功能仍須明示 `--feature`。

- 逐項核對提交、推送、開 PR、更新工單的授權及專案前置條件。工單或分支規則有例外時按有效專案指令處理。從目前分支解析明確單號，不能從日期、其他分支或歷史範例猜測。要求單號但無法判定時暫緩提交。
- 先看 `git diff --cached --name-status`、`git diff --cached --check` 與實際索引內容，排除機密、個人交接、測試資料及無關工作。執行同包 [交付審查](../../delivery-review/SKILL.md)，確認提交範圍等同已審候選。不得因 Hook 未攔截而跳過。
- 依 [整合檢查](git-integration.md) 核對分支來源。分別識別 PR 目標與推送目的地。核對 remote 名稱、實際 push URL 的主機與組織、目的倉庫、來源 SHA 和完整 refspec。留意多個 push URL、pushInsteadOf 和預設推送設定。只顯示已去除使用者資訊、查詢參數和機密的結果。
- 核對目前 Git 傳輸使用的帳號及權限。GitHub CLI 可用 `gh api user --jq .login` 核對已授權的 API 帳號，另核對 SSH 身分或 HTTPS 認證來源。commit 作者和 CLI 帳號都不能單獨證明 Git 推送身分。帳號或目標不符時暫停，不切換全域帳號。
- 確認遠端目的 ref 的現況與 fast-forward 條件，分支保護及權限有疑義時先釐清。只有取得推送授權後才使用明確的 `git push <remote> <source-sha>:refs/heads/<branch>`。不要附帶其他分支、標籤、刪除或強制覆寫。失敗時先核對遠端結果再決定下一步。
- 成功後以遠端查詢比對目的 ref 的 SHA，回報倉庫、分支、提交及未完成事項。未授權推送時只提供檢查結論。
